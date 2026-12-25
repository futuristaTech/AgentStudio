"""Agent writes shared by explicit forms and approved assistant proposals."""
from urllib.parse import quote
from fastapi import HTTPException
from app.db import uid, now
from app.hermes import HermesError
from app.service import required


async def create_agent(db, adapter, body):
    conn=required(db,'connections',body.connection_id)
    client=adapter(conn)
    if db.one('SELECT id FROM agents WHERE connection_id=? AND profile=?',(body.connection_id,body.profile)):
        raise HTTPException(409,'Ce profil est déjà associé à un agent dans Studio.')
    data=body.model_dump(exclude={'create_remote','provider','source_profile'})
    data.update(id=uid(),created_at=now(),updated_at=now())
    db.audit('agent.import.intent' if not body.create_remote else 'profile.create.intent',data['id'],{'profile':body.profile})
    if body.create_remote:
        await client.request('dashboard','POST','/api/profiles',dict(name=body.profile,description=body.description,
            model=body.model or None,provider=body.provider,no_skills=not bool(body.source_profile),
            **({'clone_from':body.source_profile,'clone_channels':False,'clone_all':False} if body.source_profile else {})))
        await client.provision_profile_access(body.profile)
        if body.instructions:
            await client.request('dashboard','PUT','/api/profiles/'+quote(body.profile,safe='')+'/soul',{'content':body.instructions})
    else:
        # Verify execution scope even if dashboard is down. SOUL remains remote source of truth.
        await client.verify_profile(body.profile)
        if body.instructions:
            raise ValueError('Pour un profil importé, modifier ses instructions depuis sa fiche après import.')
        try:
            soul=await client.request('dashboard','GET','/api/profiles/'+quote(body.profile,safe='')+'/soul')
            data['instructions']=soul.get('content','')
        except HermesError:
            pass
    with db.connect() as tx:
        tx.execute('DELETE FROM excluded_profiles WHERE connection_id=? AND profile=?',(body.connection_id,body.profile))
        db.insert('agents',data,tx)
        db.audit('agent.create',data['id'],db=tx)
    return data


async def update_instructions(db, adapter, identifier, content):
    item=required(db,'agents',identifier)
    db.audit('profile.soul.intent',identifier)
    result=await adapter(required(db,'connections',item['connection_id'])).request(
        'dashboard','PUT','/api/profiles/'+quote(item['profile'],safe='')+'/soul',{'content':content})
    with db.connect() as tx:
        tx.execute('UPDATE agents SET instructions=?,updated_at=? WHERE id=?',(content,now(),identifier))
        db.audit('profile.soul.update',identifier,db=tx)
    return result
