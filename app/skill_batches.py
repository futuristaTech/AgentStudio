"""Read public GitHub archives; install a reviewed selection through native Hermes.

Archives are never extracted or executed. Each install is pinned to the archive's
commit, queued durably and confirmed by action status AND installed SKILL.md.
"""
import asyncio
import io
import json
import re
import stat
import zipfile
from collections import Counter
from pathlib import PurePosixPath
from urllib.parse import quote, urlsplit
import httpx
from fastapi import HTTPException
from pydantic import Field
from app.db import dump, now, uid
from app.hermes import HermesError, github_source
from app.models import Model
from app.service import required

MAX_EXPANDED=100*1024*1024

class ArchiveNotFound(HermesError):
    """A tree URL may contain a subdirectory after its branch or tag."""

class Repository(Model):
    agent_id: str
    source: str=Field(min_length=1,max_length=2048)

class BatchSelection(Model):
    item_ids: list[str]=Field(min_length=1)
    reviewed: bool=False

def repository_skill_statuses(skills,installed):
    names=Counter(s['name'] for s in skills)
    primary={}
    for skill in skills:
        parts=PurePosixPath(skill['path']).parts
        if len(parts)==3 and parts[0]=='skills' and parts[-1]=='SKILL.md':
            primary.setdefault(skill['name'],[]).append(skill['path'])
    statuses=[]
    for skill in skills:
        name=skill['name']
        if name in installed:
            status='existing'
        elif names[name]==1:
            status='available'
        elif len(primary.get(name,[]))==1:
            status='available' if skill['path']==primary[name][0] else 'duplicate'
        else:
            status='conflict'
        statuses.append(status)
    return statuses

def archive_location(source):
    source=github_source(source)
    parts=urlsplit(source).path.strip('/').split('/')
    owner,repo=parts[:2]
    ref='/'.join(parts[3:]) if len(parts)>2 else 'HEAD'
    return source,owner,repo,f'https://codeload.github.com/{owner}/{repo}/zip/{quote(ref,safe="")}'

async def download_archive(url):
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(40,connect=8),trust_env=False,follow_redirects=False) as client:
            async with client.stream('GET',url) as response:
                if response.status_code!=200:
                    error=ArchiveNotFound if response.status_code==404 else HermesError
                    raise error('Archive GitHub inaccessible. Vérifier le dépôt public et la référence (HTTP '+str(response.status_code)+').',422)
                data=bytearray()
                async for chunk in response.aiter_bytes():
                    data.extend(chunk)
                return bytes(data)
    except httpx.HTTPError as exc:
        raise HermesError('Téléchargement de l’archive GitHub indisponible. Réessayer la découverte.',503) from exc

async def repository_archive(source):
    source,owner,repo,url=archive_location(source)
    parts=urlsplit(source).path.strip('/').split('/')[3:]
    try:
        return source,owner,repo,await download_archive(url),''
    except ArchiveNotFound as original:
        # Prefer the longest existing ref, preserving branch names containing '/'.
        for split in range(len(parts)-1,0,-1):
            ref='/'.join(parts[:split])
            directory='/'.join(parts[split:])
            url=f'https://codeload.github.com/{owner}/{repo}/zip/{quote(ref,safe="")}'
            try:
                return source,owner,repo,await download_archive(url),directory
            except ArchiveNotFound:
                continue
        raise original

def inspect_archive(data,owner,repo,subdirectory=''):
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            revision=archive.comment.decode('ascii')
            if not re.fullmatch(r'[0-9a-f]{40}',revision):
                raise ValueError('Archive sans révision vérifiable.')
            entries=archive.infolist()
            if len(entries)>20000 or sum(e.file_size for e in entries)>MAX_EXPANDED:
                raise ValueError('Archive trop volumineuse une fois décompressée.')
            roots=set();paths={}
            for entry in entries:
                path=PurePosixPath(entry.filename)
                if path.is_absolute() or '..' in path.parts or '\\' in entry.filename:
                    raise ValueError('Chemin non autorisé dans l’archive.')
                roots.add(path.parts[0])
                relative='/'.join(path.parts[1:])
                if not relative or entry.is_dir(): continue
                if relative in paths: raise ValueError('Chemin dupliqué dans l’archive.')
                paths[relative]=entry
            if len(roots)!=1: raise ValueError('Racine de l’archive invalide.')
            skills=[]
            for path,entry in sorted(paths.items()):
                if subdirectory and not path.startswith(subdirectory+'/'): continue
                if PurePosixPath(path).name!='SKILL.md': continue
                if any(p in ('.git','node_modules','.venv') for p in PurePosixPath(path).parts): continue
                if stat.S_ISLNK(entry.external_attr>>16):
                    raise ValueError('SKILL.md lié : '+path)
                content=archive.read(entry).decode('utf-8')
                if not content.strip(): continue
                directory=str(PurePosixPath(path).parent)
                directory='' if directory=='.' else directory
                front=content.split('---',2)[1] if content.startswith('---\n') and content.count('---')>=2 else ''
                match=re.search(r'^name:\s*[\'\"]?([a-z][a-z0-9_-]*)[\'\"]?\s*$',front,re.M)
                name=match.group(1) if match else (PurePosixPath(directory).name or repo)
                if not re.fullmatch(r'[a-z][a-z0-9_-]{0,63}',name):
                    raise ValueError('Nom de compétence non reconnu : '+path)
                location='/'.join(p for p in (directory,'SKILL.md') if p)
                source=f'https://github.com/{owner}/{repo}/tree/{revision}'+('/'+directory if directory else '')
                files=[p[len(directory)+1:] if directory else p for p in paths if not directory or p.startswith(directory+'/')]
                skills.append(dict(name=name,path=path,source=source,content=content,files=files))
            if not skills: raise ValueError('Aucun SKILL.md trouvé dans ce dépôt.')
            return revision,skills
    except (ValueError,UnicodeError,zipfile.BadZipFile,RuntimeError,KeyError) as exc:
        raise HermesError('Découverte impossible : '+str(exc),422) from exc

class SkillBatches:
    def __init__(self,db,adapter):
        self.db,self.adapter=db,adapter
        self.lock=asyncio.Lock()

    def detail(self,identifier):
        batch=required(self.db,'skill_batches',identifier)
        batch['items']=self.db.rows('SELECT * FROM skill_batch_items WHERE batch_id=? ORDER BY path',(identifier,))
        # Refresh unsubmitted discoveries created before primary versions were recognized.
        if batch['status']=='discovered':
            installed={i['name'] for i in batch['items'] if i['status']=='existing'}
            statuses=repository_skill_statuses(batch['items'],installed)
            changes=[(item,status) for item,status in zip(batch['items'],statuses) if item['status']!=status]
            if changes:
                with self.db.connect() as tx:
                    for item,status in changes:
                        tx.execute('UPDATE skill_batch_items SET status=?,updated_at=? WHERE id=?',(status,now(),item['id']))
                        item['status']=status
        for item in batch['items']: item['files']=json.loads(item.pop('files_json'))
        batch['counts']=dict(Counter(i['status'] for i in batch['items']))
        return batch

    def client(self,batch):
        agent=required(self.db,'agents',batch['agent_id'])
        return self.adapter(required(self.db,'connections',agent['connection_id'])),agent['profile']

    async def discover(self,body):
        agent=required(self.db,'agents',body.agent_id)
        if agent['archived_at']: raise HTTPException(409,'Profil archivé.')
        source,owner,repo,data,directory=await repository_archive(body.source)
        revision,skills=await asyncio.to_thread(inspect_archive,data,owner,repo,directory)
        client=self.adapter(required(self.db,'connections',agent['connection_id']))
        installed={s['name'] for s in await client.skills(agent['profile'])}
        statuses=repository_skill_statuses(skills,installed)
        identifier=uid()
        with self.db.connect() as tx:
            self.db.insert('skill_batches',dict(id=identifier,agent_id=body.agent_id,source=source,revision=revision,status='discovered',created_at=now(),updated_at=now()),tx)
            for skill,status in zip(skills,statuses):
                files=skill.pop('files')
                self.db.insert('skill_batch_items',dict(id=uid(),batch_id=identifier,**skill,files_json=dump(files),status=status,updated_at=now()),tx)
            self.db.audit('skills.repository.discovered',identifier,{'source':source,'revision':revision,'count':len(skills)},tx)
        return self.detail(identifier)

    async def start(self,identifier,body):
        if not body.reviewed: raise HTTPException(422,'Confirmer la vérification de la source et des aperçus.')
        async with self.lock:
            batch=self.detail(identifier)
            if batch['status']!='discovered': raise HTTPException(409,'Ce lot est déjà lancé ; consulter son suivi.')
            selected=set(body.item_ids)
            available={i['id'] for i in batch['items'] if i['status']=='available'}
            if not selected or not selected<=available: raise HTTPException(422,'Sélection invalide : compétence existante ou en conflit.')
            agent=required(self.db,'agents',batch['agent_id'])
            if agent['archived_at']: raise HTTPException(409,'Profil archivé.')
            if self.db.one('SELECT id FROM skill_batches WHERE agent_id=? AND status=?',(batch['agent_id'],'installing')):
                raise HTTPException(409,'Une installation de dépôt est déjà active pour ce profil.')
            with self.db.connect() as tx:
                for item in batch['items']:
                    if item['status']=='available':
                        tx.execute('UPDATE skill_batch_items SET status=?,updated_at=? WHERE id=?',('queued' if item['id'] in selected else 'skipped',now(),item['id']))
                tx.execute('UPDATE skill_batches SET status=?,updated_at=? WHERE id=?',('installing',now(),identifier))
                self.db.audit('skills.repository.install.intent',identifier,{'items':sorted(selected)},tx)
        return self.detail(identifier)

    def state(self,item,status,diagnostic=None,action_name=None):
        with self.db.connect() as tx:
            tx.execute('UPDATE skill_batch_items SET status=?,diagnostic=?,action_name=COALESCE(?,action_name),updated_at=? WHERE id=?',(status,diagnostic,action_name,now(),item['id']))

    async def advance(self,batch):
        items=self.db.rows('SELECT * FROM skill_batch_items WHERE batch_id=? ORDER BY path',(batch['id'],))
        item=next((i for i in items if i['status'] in ('submitting','running')),None) or next((i for i in items if i['status']=='queued'),None)
        if not item:
            status='completed_with_errors' if any(i['status'] in ('failed','unknown') for i in items) else 'completed'
            with self.db.connect() as tx: tx.execute('UPDATE skill_batches SET status=?,updated_at=? WHERE id=?',(status,now(),batch['id']))
            return
        client,profile=self.client(batch)
        try:
            if item['status']=='submitting':
                self.state(item,'unknown','Réponse d’installation non conservée. Vérifier Hermes avant une nouvelle demande.')
                return
            if item['status']=='queued':
                agent=required(self.db,'agents',batch['agent_id'])
                if agent['archived_at']:
                    self.state(item,'failed','Profil archivé.');return
                if any(s['name']==item['name'] for s in await client.skills(profile)):
                    self.state(item,'existing','Compétence déjà présente, conservée.');return
                self.state(item,'submitting')
                result=await client.skill(profile,'install',item['source'])
                if not isinstance(result,dict) or result.get('ok') is not True or not isinstance(result.get('name'),str):
                    self.state(item,'unknown','Hermes n’a pas fourni d’identifiant d’action exploitable.');return
                self.state(item,'running',action_name=result['name']);return
            result=await client.request('dashboard','GET','/api/actions/'+quote(item['action_name'],safe='')+'/status')
            if not isinstance(result,dict):
                self.state(item,'unknown','Réponse de suivi invalide ; aucune relance automatique.');return
            if result.get('running') is True: return
            if result.get('running') is not False or result.get('exit_code') is None:
                self.state(item,'unknown','État de l’action indisponible ; aucune relance automatique.');return
            if result['exit_code']!=0:
                self.state(item,'failed','Hermes a refusé ou échoué l’installation. Consulter son journal d’action.');return
            content=await client.skill(profile,'content',item['name'])
            if not isinstance(content,dict) or content.get('content','').strip()!=item['content'].strip():
                self.state(item,'failed','L’action est terminée mais le contenu installé ne correspond pas à l’aperçu.');return
            self.state(item,'installed')
            self.db.audit('skills.repository.item.verified',item['id'],{'name':item['name'],'revision':batch['revision']})
        except HermesError as exc:
            if item['status']=='queued':
                current=self.db.one('SELECT status FROM skill_batch_items WHERE id=?',(item['id'],))
                self.state(item,'unknown' if exc.uncertain or current['status']=='submitting' else 'failed',str(exc))
            elif exc.status==404:
                self.state(item,'unknown','Action ou contenu distant introuvable ; vérifier Hermes avant de réessayer.')
            else:
                # Read failures retain the action identity and remain visible.
                self.state(item,'running',str(exc))

    async def tick(self):
        async with self.lock:
            for batch in self.db.rows('SELECT * FROM skill_batches WHERE status=?',('installing',)):
                await self.advance(batch)

    async def loop(self):
        while True:
            try: await self.tick()
            except Exception:
                import logging
                logging.getLogger(__name__).exception('Skill batch reconciliation failed')
            await asyncio.sleep(2)

def install_skill_batch_routes(app,manager):
    @app.post('/api/skills/repository/preview')
    async def discover(body: Repository): return await manager.discover(body)

    @app.post('/api/skills/repository/{identifier}/install')
    async def start(identifier: str,body: BatchSelection): return await manager.start(identifier,body)

    @app.get('/api/skills/repository/{identifier}')
    async def detail(identifier: str): return manager.detail(identifier)

    @app.get('/api/agents/{identifier}/skill-batches')
    async def history(identifier: str):
        required(manager.db,'agents',identifier)
        return manager.db.rows('SELECT * FROM skill_batches WHERE agent_id=? ORDER BY created_at DESC LIMIT 10',(identifier,))
