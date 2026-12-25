"""Discover Hermes profiles without creating or mutating any remote resource."""
import asyncio
import re
from app.db import dump, now, uid
from app.hermes import HermesError

def profiles_list(response):
    profiles=response.get('profiles') if isinstance(response,dict) else response
    if not isinstance(profiles,list):
        raise HermesError('Format de l’inventaire des profils Hermes inattendu.')
    seen=set()
    for profile in profiles:
        name=profile.get('name') if isinstance(profile,dict) else None
        if not isinstance(name,str) or not re.fullmatch(r'[a-zA-Z0-9_-]{1,80}',name) or name in seen:
            raise HermesError('Inventaire des profils Hermes invalide ou dupliqué.')
        seen.add(name)
    return profiles

async def sync_profiles(db, adapter):
    result={'created':0,'updated':0,'errors':[]}
    semaphore=asyncio.Semaphore(4)
    for connection in db.rows('SELECT * FROM connections ORDER BY created_at'):
        client=adapter(connection)
        try:
            profiles=profiles_list(await client.profiles())
        except HermesError as exc:
            result['errors'].append({'connection_id':connection['id'],'connection_name':connection['name'],'error':str(exc)})
            continue
        async def inspect(profile):
            metadata={key:profile.get(key) for key in ('name','display_name','description','model','provider','skill_count','is_default')}
            try:
                async with semaphore:
                    await asyncio.wait_for(client.verify_profile(profile['name']),timeout=6)
                metadata['runtime_available']=True
            except (HermesError,TimeoutError) as exc:
                metadata['runtime_available']=False
                metadata['runtime_error']=str(exc) or 'Vérification du profil expirée.'
            return profile,metadata
        records=await asyncio.gather(*(inspect(profile) for profile in profiles))
        # Nothing is removed on a missing profile or a disconnected service.
        with db.connect() as tx:
            tx.execute('BEGIN IMMEDIATE')
            for profile,metadata in records:
                if tx.execute('SELECT 1 FROM excluded_profiles WHERE connection_id=? AND profile=?',(connection['id'],profile['name'])).fetchone():
                    continue
                existing=tx.execute('SELECT * FROM agents WHERE connection_id=? AND profile=?',(connection['id'],profile['name'])).fetchone()
                timestamp=now()
                if existing:
                    # Local display names, overrides, instructions and archive choices belong to Studio.
                    tx.execute('UPDATE agents SET hermes_metadata_json=?,hermes_synced_at=? WHERE id=?',
                        (dump(metadata),timestamp,existing['id']))
                    result['updated']+=1
                else:
                    identifier=uid()
                    name=profile.get('display_name') or ('Agent par défaut' if profile['name']=='default' else profile['name'])
                    db.insert('agents',dict(id=identifier,connection_id=connection['id'],profile=profile['name'],name=name,
                        description=profile.get('description') or '',model='',instructions='',hermes_metadata_json=dump(metadata),
                        hermes_synced_at=timestamp,created_at=timestamp,updated_at=timestamp),tx)
                    db.audit('agent.discover',identifier,{'connection_id':connection['id'],'profile':profile['name']},tx)
                    result['created']+=1
    return result
