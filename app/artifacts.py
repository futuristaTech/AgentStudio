"""Results stay available independently of workflow and execution history."""
import asyncio
import logging
import os
import re
import tempfile
import zipfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

import httpx
from fastapi import HTTPException
from fastapi.responses import FileResponse
from starlette.background import BackgroundTask

from app.db import now, uid
from app.inventory import sync_profiles
from app.service import required

log = logging.getLogger(__name__)


def install_artifacts(app, db, settings, adapter, cleanup):
    cfg = settings.get('storage', {})
    hermes = settings.get('hermes', {})
    root = Path(cfg.get('results_path', Path(db.path).parent / 'results')).resolve()
    limit = int(cfg.get('max_file_size_mb',100))*1024**2
    total = int(cfg.get('max_execution_size_mb',500))*1024**2
    lock = asyncio.Lock()

    def path(item):
        target = root / item['execution_id'] / item['id']
        if not re.fullmatch(r'[a-f0-9]{32}', item['execution_id']) or target.resolve() != target:
            raise HTTPException(400,'Chemin de résultat invalide.')
        return target

    def records(identifier):
        return db.rows('SELECT * FROM artifacts WHERE execution_id=? ORDER BY name',(identifier,))

    async def save(identifier, name, chunks):
        if any(f['name']==name for f in records(identifier)):
            return
        item = dict(execution_id=identifier,id=uid(),name=name,size=0,created_at=now())
        target = path(item)
        target.parent.mkdir(parents=True,exist_ok=True)
        used = sum(f['size'] for f in records(identifier))
        try:
            with target.open('xb') as stream:
                async for data in chunks:
                    item['size'] += len(data)
                    if item['size'] > limit or item['size']+used > total:
                        raise HTTPException(413,'Quota de stockage de l’exécution dépassé.')
                    stream.write(data)
            if name.endswith('.zip') and not zipfile.is_zipfile(target):
                raise HTTPException(502,'Archive distante invalide.')
            required(db,'executions',identifier)
            db.insert('artifacts',item)
        except BaseException:
            target.unlink(missing_ok=True)
            raise

    async def content(text):
        yield text.encode()

    @app.post('/api/executions/{identifier}/artifacts/sync')
    async def sync(identifier: str):
        async with lock:
            execution = required(db,'executions',identifier)
            if execution['status'] not in ('completed','failed','interrupted','cancelled'):
                raise HTTPException(409,'Attendez la fin de l’exécution.')
            for row in db.rows('''SELECT d.id,d.reference FROM deliverables d JOIN attempts a ON a.id=d.attempt_id
                                WHERE a.execution_id=? AND d.kind='result' ''',(identifier,)):
                await save(identifier, row['id']+'.md', content(row['reference']))
            # Optional, independently authenticated export bridge. Never follow URLs supplied by a model.
            base = hermes.get('export_url','').rstrip('/')
            if hermes.get('enabled') and base:
                token = hermes.get('export_token')
                if not token:
                    raise HTTPException(503,'Jeton de transfert manquant.')
                async with httpx.AsyncClient(headers={'Authorization':'Bearer '+token},trust_env=False,
                                             timeout=60,follow_redirects=False) as client:
                    for run in db.rows("""SELECT r.remote_id FROM hermes_runs r JOIN attempts a ON a.id=r.attempt_id
                        WHERE a.execution_id=? AND r.connection_id='configured' AND a.status='completed'""",(identifier,)):
                        remote = run['remote_id']
                        if not re.fullmatch(r'[A-Za-z0-9_-]{1,160}',remote):
                            raise HTTPException(422,'Identifiant distant invalide.')
                        try:
                            async with client.stream('GET',base+'/runs/'+remote+'/results.zip') as response:
                                response.raise_for_status()
                                await save(identifier,remote+'.zip',response.aiter_bytes(65536))
                        except httpx.HTTPError:
                            raise HTTPException(502,'Transfert indisponible. Réessayez la synchronisation.')
            with db.connect() as tx:
                tx.execute('INSERT OR IGNORE INTO result_sync VALUES (?)',(identifier,))
            return records(identifier)

    @app.get('/api/executions/{identifier}/artifacts')
    async def listing(identifier: str):
        return records(identifier)

    @app.get('/api/artifacts')
    async def library():
        return db.rows('SELECT * FROM artifacts ORDER BY created_at DESC')

    @app.get('/api/artifacts/{identifier}')
    async def metadata(identifier: str):
        return required(db,'artifacts',identifier)

    @app.get('/api/artifacts/{identifier}/download')
    async def download(identifier: str):
        item = required(db,'artifacts',identifier)
        if not path(item).is_file():
            raise HTTPException(404,'Fichier absent.')
        return FileResponse(path(item),filename=item['name'],media_type='application/octet-stream')

    @app.get('/api/executions/{identifier}/download')
    def archive(identifier: str):
        items = records(identifier)
        if not items:
            raise HTTPException(404,'Aucun résultat.')
        with tempfile.NamedTemporaryFile(delete=False) as tmp:
            name = Path(tmp.name)
        try:
            with zipfile.ZipFile(name,'w') as bundle:
                for item in items:
                    bundle.write(path(item),item['name'])
            return FileResponse(name,filename='results.zip',media_type='application/zip',background=BackgroundTask(name.unlink))
        except BaseException:
            name.unlink(missing_ok=True)
            raise

    @app.delete('/api/artifacts/{identifier}')
    async def delete(identifier: str):
        purge_one(required(db,'artifacts',identifier))
        return {'ok':True}

    def purge_one(item):
        path(item).unlink(missing_ok=True)
        with db.connect() as tx:
            tx.execute('DELETE FROM artifacts WHERE id=?',(item['id'],))

    def purge(identifier):
        for item in records(identifier):
            purge_one(item)
    app.state.purge_results = purge

    async def maintain():
        next_sync = 0
        while True:
            try:
                clock = asyncio.get_running_loop().time()
                if clock >= next_sync:
                    next_sync = clock + max(30,int(hermes.get('sync_interval_seconds',300)))
                    if hermes.get('enabled') and hermes.get('auto_sync'):
                        await sync_profiles(db,adapter)
                    cleanup()
                    days = int(cfg.get('retention_days',0))
                    if days > 0:
                        cutoff = (datetime.now(timezone.utc)-timedelta(days=days)).isoformat()
                        for item in db.rows('SELECT * FROM artifacts WHERE created_at<?',(cutoff,)):
                            purge_one(item)
                if cfg.get('auto_download'):
                    for row in db.rows("""SELECT id FROM executions WHERE status='completed'
                            AND id NOT IN (SELECT execution_id FROM result_sync) ORDER BY created_at LIMIT 50"""):
                        try:
                            await sync(row['id'])
                        except (OSError,HTTPException):
                            log.warning('Could not export execution %s',row['id'])
            except Exception:
                log.exception('Maintenance failed')
            await asyncio.sleep(30)
    return maintain
