"""Read capabilities and apply only individually approved assistant resource proposals."""
import asyncio
import json
from typing import Literal
from urllib.parse import quote
from fastapi import HTTPException
from pydantic import Field, ValidationError, field_validator
from app.agent_management import create_agent, update_instructions
from app.db import dump, now
from app.hermes import HermesError
from app.inventory import profiles_list
from app.model_management import catalog, ensure_selection
from app.models import Agent, Model, Workflow, validate_graph
from app.service import required


class CreateProposal(Model):
    kind: Literal['create']
    id: str = Field(pattern=r'^new-[a-zA-Z0-9_-]{1,60}$')
    source_agent_id: str
    profile: str = Field(pattern=r'^[a-zA-Z0-9_-]{1,80}$')
    name: str = Field(min_length=1,max_length=100)
    description: str = Field(min_length=1,max_length=5000)
    instructions: str = Field(min_length=1,max_length=100000)
    reason: str = Field(min_length=1,max_length=5000)


class UpdateProposal(Model):
    kind: Literal['update']
    id: str = Field(pattern=r'^[a-zA-Z0-9_-]{1,80}$')
    agent_id: str
    instructions: str = Field(min_length=1,max_length=100000)
    reason: str = Field(min_length=1,max_length=5000)


class SkillRequirement(Model):
    target_agent_id: str
    name: str = Field(min_length=1,max_length=200)
    reason: str = Field(min_length=1,max_length=5000)


class Proposal(Model):
    summary: str = ''
    workflow: Workflow
    agent_proposals: list[CreateProposal | UpdateProposal] = Field(default_factory=list,max_length=10)
    skill_requirements: list[SkillRequirement] = Field(default_factory=list,max_length=100)

    @field_validator('workflow', mode='before')
    @classmethod
    def text_handoffs(cls, value):
        # LLMs often express handoffs as lists. The editor and scheduler store
        # text, so normalize only lists of strings at the proposal boundary.
        # Leave malformed objects, nulls and mixed lists to strict validation.
        if not isinstance(value, dict) or not isinstance(value.get('steps'), list):
            return value
        steps = []
        for step in value['steps']:
            if isinstance(step, dict):
                step = dict(step)
                for key in ('inputs', 'outputs'):
                    items = step.get(key)
                    if isinstance(items, list) and all(isinstance(item, str) for item in items):
                        step[key] = '\n'.join(items)
            steps.append(step)
        return {**value, 'steps': steps}


class Decision(Model):
    decision: Literal['approve','reject']


async def read_soul(client, profile):
    result=await client.request('dashboard','GET','/api/profiles/'+quote(profile,safe='')+'/soul')
    if not isinstance(result,dict) or not isinstance(result.get('content'),str):
        raise HermesError('Lecture des instructions Hermes impossible.')
    return result['content']


async def read_skills(client, profile):
    result=await client.skills(profile)
    if not isinstance(result,list) or any(not isinstance(s,dict) or not isinstance(s.get('name'),str) for s in result):
        raise HermesError('Format du catalogue de compétences inattendu.')
    return [{'name':s['name'],'description':str(s.get('description') or '')[:500],
             'enabled':s.get('enabled',True) is True,'required':s.get('required',False) is True} for s in result]


async def capability_inventory(db, adapter, agents):
    semaphore=asyncio.Semaphore(4)
    async def inspect(agent):
        client=adapter(required(db,'connections',agent['connection_id']))
        record={'id':agent['id'],'name':agent['name'],'profile':agent['profile'],
                'connection_id':agent['connection_id'],'description':agent['description']}
        async def read(key, operation):
            try:
                async with semaphore:
                    record[key]=await asyncio.wait_for(operation(),timeout=6)
                record[key+'_status']='verified'
            except (HermesError,TimeoutError):
                record[key+'_status']='unavailable'
        await asyncio.gather(read('skills',lambda:read_skills(client,agent['profile'])),
                             read('instructions',lambda:read_soul(client,agent['profile'])))
        return agent['id'],record
    return dict(await asyncio.gather(*(inspect(a) for a in agents)))


def validate_resources(db, data, inventory):
    try:
        proposal=Proposal.model_validate(data)
    except ValidationError as exc:
        raise ValueError('; '.join('.'.join(map(str,e['loc']))+' : '+e['msg'] for e in exc.errors()[:5])) from exc
    validate_graph(proposal.workflow)
    used={s.agent_id for s in proposal.workflow.steps if s.kind=='agent'}
    actions=[]
    aliases={}
    ids=set()
    updated=set()
    profiles=set()
    for action in proposal.agent_proposals:
        if action.id in ids:
            raise ValueError('Identifiants de propositions d’agents dupliqués.')
        ids.add(action.id)
        item=action.model_dump()
        if action.kind=='create':
            source=inventory.get(action.source_agent_id)
            if not source or action.id in inventory or action.id not in used:
                raise ValueError('Création sans source du catalogue ou sans étape associée.')
            key=(source['connection_id'],action.profile)
            if key in profiles or db.one('SELECT id FROM agents WHERE connection_id=? AND profile=?',key):
                raise ValueError('Le profil proposé existe déjà ou est proposé deux fois.')
            profiles.add(key)
            item['connection_id']=source['connection_id']
            aliases[action.id]=action.source_agent_id
        else:
            target=inventory.get(action.agent_id)
            if not target or action.agent_id not in used or action.agent_id in updated:
                raise ValueError('Amélioration sans agent du catalogue utilisé ou en double.')
            if target.get('instructions_status')!='verified':
                raise ValueError('Instructions actuelles non vérifiées : amélioration impossible à comparer.')
            updated.add(action.agent_id)
            item['before_instructions']=target['instructions']
        if not action.instructions.strip():
            raise ValueError('Instructions d’agent vides.')
        item['status']='pending'
        actions.append(item)
    for identifier in used-aliases.keys():
        agent=db.one('SELECT archived_at FROM agents WHERE id=?',(identifier,))
        if identifier not in inventory or not agent or agent['archived_at']:
            raise ValueError('Une étape référence un agent absent du catalogue.')
    skills=[]
    seen=set()
    for requirement in proposal.skill_requirements:
        key=(requirement.target_agent_id,requirement.name)
        if requirement.target_agent_id not in used or key in seen:
            raise ValueError('Compétence sans agent utilisé ou demandée en double.')
        seen.add(key)
        record=inventory.get(aliases.get(requirement.target_agent_id,requirement.target_agent_id),{})
        installed=record.get('skills_status')=='verified' and any(
            s['name']==requirement.name and s['enabled'] for s in record.get('skills',[]))
        status='unavailable' if record.get('skills_status')!='verified' else ('verified' if installed else 'missing')
        skills.append({**requirement.model_dump(),'status':status})
    return proposal.summary,proposal.workflow.model_dump(),actions,skills


def save_resources(db, job, actions=None, skills=None, workflow=None):
    with db.connect() as tx:
        tx.execute('UPDATE assistant_jobs SET agent_proposals_json=?,skill_requirements_json=?,proposal_json=?,updated_at=? WHERE id=?',
                   (dump(actions) if actions is not None else job['agent_proposals_json'],
                    dump(skills) if skills is not None else job['skill_requirements_json'],
                    dump(workflow) if workflow is not None else job['proposal_json'],now(),job['id']))
    return required(db,'assistant_jobs',job['id'])


def available_agent(db, identifier):
    agent=required(db,'agents',identifier)
    if agent['archived_at']:
        raise HTTPException(409,'Cet agent est archivé.')
    return agent


async def approve_action(db, adapter, scheduler, job, action_id, decision):
    if job['status']!='completed' or not job['proposal_json']:
        raise HTTPException(409,'La proposition n’est pas prête.')
    actions=json.loads(job['agent_proposals_json'])
    action=next((a for a in actions if a['id']==action_id),None)
    if not action:
        raise HTTPException(404,'Proposition d’agent introuvable.')
    if action['status']=='completed':
        return job  # Repeated approval never repeats a write.
    if action['status']!='pending':
        raise HTTPException(409,'Cette décision est déjà traitée ou son résultat doit être vérifié manuellement.')
    if decision=='reject':
        action['status']='rejected'
        db.audit('assistant.agent.reject',job['id'],{'action_id':action_id})
        return save_resources(db,job,actions=actions)
    agent=available_agent(db,action['source_agent_id'] if action['kind']=='create' else action['agent_id'])
    if scheduler.profile_busy(agent['connection_id'],agent['profile']):
        raise HTTPException(409,'Le profil concerné est occupé. Réessayez après sa libération.')
    client=adapter(required(db,'connections',agent['connection_id']))
    if action['kind']=='create':
        profiles=profiles_list(await client.profiles())
        if any(p['name']==action['profile'] for p in profiles) or db.one(
                'SELECT id FROM agents WHERE connection_id=? AND profile=?',(agent['connection_id'],action['profile'])):
            raise HTTPException(409,'Ce profil existe déjà. Demandez une nouvelle proposition pour le réutiliser.')
        options=await catalog(client,agent['profile'])
        model=agent['model'] or options.get('model')
        provider=options.get('provider')
        ensure_selection(options,provider,model)
    else:
        if await read_soul(client,agent['profile'])!=action['before_instructions']:
            raise HTTPException(409,'Les instructions ont changé depuis la proposition. Demandez une nouvelle comparaison.')
    # Persist before the remote write. A crash or uncertain response cannot cause an automatic replay.
    action['status']='applying'
    job=save_resources(db,job,actions=actions)
    db.audit('assistant.agent.approve',job['id'],{'action_id':action_id,'kind':action['kind']})
    try:
        if action['kind']=='create':
            created=await create_agent(db,adapter,Agent(connection_id=agent['connection_id'],profile=action['profile'],
                name=action['name'],description=action['description'],instructions=action['instructions'],
                model=model,provider=provider,create_remote=True,source_profile=agent['profile']))
            action['resolved_agent_id']=created['id']
            target=created
        else:
            await update_instructions(db,adapter,agent['id'],action['instructions'])
            target=agent
        if await read_soul(client,target['profile'])!=action['instructions']:
            raise HermesError('La relecture des instructions ne correspond pas à la proposition approuvée.',409,True)
        action['status']='completed'
        workflow=json.loads(job['proposal_json'])
        skills=json.loads(job['skill_requirements_json'])
        if action['kind']=='create':
            for step in workflow['steps']:
                if step.get('agent_id')==action_id:
                    step['agent_id']=target['id']
            for skill in skills:
                if skill['target_agent_id']==action_id:
                    skill['target_agent_id']=target['id']
                    skill['status']='missing'  # Verify the cloned profile, not just its source.
        db.audit('assistant.agent.completed',job['id'],{'action_id':action_id,'agent_id':target['id']})
        return save_resources(db,job,actions,skills,workflow)
    except Exception:
        action['status']='unknown'
        save_resources(db,job,actions=actions)
        db.audit('assistant.agent.unknown',job['id'],{'action_id':action_id})
        raise HTTPException(409,'Le résultat de la modification doit être vérifié dans Agents avant toute nouvelle tentative. Aucune répétition automatique.')


async def verify_requirements(db, adapter, job):
    if job['status']!='completed' or not job['proposal_json']:
        raise HTTPException(409,'La proposition n’est pas prête.')
    skills=json.loads(job['skill_requirements_json'])
    catalogs={}
    for skill in skills:
        identifier=skill['target_agent_id']
        if identifier.startswith('new-'):
            skill['status']='missing'
            continue
        if identifier not in catalogs:
            agent=available_agent(db,identifier)
            try:
                catalogs[identifier]=await read_skills(adapter(required(db,'connections',agent['connection_id'])),agent['profile'])
            except HermesError:
                catalogs[identifier]=None
        items=catalogs[identifier]
        skill['status']='unavailable' if items is None else ('verified' if any(
            s['name']==skill['name'] and s['enabled'] for s in items) else 'missing')
    return save_resources(db,job,skills=skills)


def install_resource_routes(app, db, adapter, scheduler):
    @app.post('/api/workflow-assistant/{identifier}/agents/{action_id}/decision')
    async def decide(identifier: str, action_id: str, body: Decision):
        async with scheduler.lock:
            return await approve_action(db,adapter,scheduler,required(db,'assistant_jobs',identifier),action_id,body.decision)

    @app.post('/api/workflow-assistant/{identifier}/skills/verify')
    async def verify(identifier: str):
        async with scheduler.lock:
            return await verify_requirements(db,adapter,required(db,'assistant_jobs',identifier))

    @app.post('/api/workflow-assistant/{identifier}/ready')
    async def ready(identifier: str):
        async with scheduler.lock:
            job=required(db,'assistant_jobs',identifier)
            actions=json.loads(job['agent_proposals_json'])
            if any(a['status']!='completed' for a in actions):
                raise HTTPException(409,'Validez les propositions d’agents ou demandez une nouvelle proposition après refus.')
            job=await verify_requirements(db,adapter,job)
            if any(s['status']!='verified' for s in json.loads(job['skill_requirements_json'])):
                raise HTTPException(409,'Des compétences requises restent à installer, activer ou vérifier dans Skills.')
            workflow=Workflow.model_validate_json(job['proposal_json'])
            validate_graph(workflow)
            for step in workflow.steps:
                if step.kind=='agent':
                    available_agent(db,step.agent_id)
            for action in actions:
                target=available_agent(db,action.get('resolved_agent_id') or action.get('agent_id'))
                client=adapter(required(db,'connections',target['connection_id']))
                if await read_soul(client,target['profile'])!=action['instructions']:
                    raise HTTPException(409,'Les instructions approuvées ont changé. Demandez une nouvelle proposition.')
            return job
