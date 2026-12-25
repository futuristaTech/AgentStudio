"""Explicit capability inventories and individually approved writes, with FakeHermes only."""
import json
import pytest
from app.hermes import HermesError
from tests.test_studio import client, setup, post, FakeHermes  # noqa: F401
from tests.test_workflow_steps import ask, finish


def proposal(agent_id, actions=None, skills=None):
    return json.dumps({'summary':'Proposition spécialisée','workflow':{'name':'Expertise','steps':[
        {'id':'expert','name':'Expertiser','agent_id':agent_id,'instructions':'Analyser et vérifier'}]},
        'agent_proposals':actions or [],'skill_requirements':skills or []})


def creation(source):
    return {'kind':'create','id':'new-expert','source_agent_id':source['id'],'profile':'expert-new',
            'name':'Expert spécialisé','description':'Expertise métier manquante',
            'instructions':'Mission spécialisée. Vérifier les preuves et les autorisations.',
            'reason':'Aucun agent ne couvre ce rôle.'}


def update(agent):
    return {'kind':'update','id':'improve-expert','agent_id':agent['id'],
            'instructions':'Instructions améliorées et règles conservées.',
            'reason':'Ajouter une vérification systématique des preuves.'}


def skill(target, name='test-skill'):
    return {'target_agent_id':target,'name':name,'reason':'Nécessaire à l’analyse'}


def resources(job):
    return json.loads(job['agent_proposals_json'])


def decide(client, job, action, decision='approve'):
    return client.post(f"/api/workflow-assistant/{job['id']}/agents/{action}/decision",json={'decision':decision})


def ready(client, job):
    return client.post(f"/api/workflow-assistant/{job['id']}/ready")


def writes():
    return [c for c in FakeHermes.calls if c[:3]==('dashboard','POST','/api/profiles') or
            (c[0]=='dashboard' and c[1]=='PUT' and c[2].endswith('/soul'))]


def test_inventory_reads_real_skills_and_instructions_without_writes(client):
    connection,agents,_=setup(client)
    FakeHermes.souls[(connection['id'],agents[0]['profile'])]='Règles actuelles distantes'
    FakeHermes.skills_enabled[(connection['id'],agents[0]['profile'],'test-skill')]=False
    job=ask(client,agents[0])
    inventory=json.loads(job['inventory_json'])
    assert inventory[agents[0]['id']]['instructions']=='Règles actuelles distantes'
    assert inventory[agents[0]['id']]['skills'][0]['enabled'] is False
    assert inventory[agents[0]['id']]['skills_status']=='verified'
    prompt=[c for c in FakeHermes.calls if c[0]=='submit'][-1][2]['input']
    assert 'Règles actuelles distantes' in prompt and 'test-skill' in prompt
    assert 'agent_proposals' in prompt and 'skill_requirements' in prompt
    assert writes()==[]


def test_reuse_installed_skills_needs_no_agent_write(client):
    _,agents,_=setup(client)
    job=finish(client,ask(client,agents[0]),proposal(agents[0]['id'],skills=[skill(agents[0]['id'])]))
    assert job['status']=='completed' and resources(job)==[]
    assert ready(client,job).status_code==200 and writes()==[]
    assert client.get('/api/state').json()['workflows']==[]


def test_new_agent_is_created_only_after_explicit_approval_and_resolves_alias(client):
    _,agents,_=setup(client)
    action=creation(agents[0])
    started=ask(client,agents[0],force_new_agents=True)
    assert started['force_new_agents']==1
    prompt=[c for c in FakeHermes.calls if c[0]=='submit'][-1][2]['input']
    assert 'OPTION UTILISATEUR PRIORITAIRE : CRÉER UNE NOUVELLE ÉQUIPE' in prompt
    job=finish(client,started,proposal(action['id'],[action],[skill(action['id'])]))
    assert job['status']=='completed' and writes()==[]
    assert ready(client,job).status_code==409
    assert client.post(f"/api/workflow-assistant/{job['id']}/agents/{action['id']}/decision",json={}).status_code==422
    approved=decide(client,job,action['id'])
    assert approved.status_code==200,approved.text
    updated=approved.json()
    created=next(a for a in client.get('/api/state').json()['agents'] if a['profile']==action['profile'])
    assert created['name']==action['name']
    assert created['instructions']==action['instructions']
    assert created['connection_id']==agents[0]['connection_id']
    assert resources(updated)[0]['resolved_agent_id']==created['id']
    assert json.loads(updated['proposal_json'])['steps'][0]['agent_id']==created['id']
    assert json.loads(updated['skill_requirements_json'])[0]['target_agent_id']==created['id']
    cloned=next(c for c in writes() if c[1]=='POST')[3]
    assert cloned['clone_from']==agents[0]['profile'] and not cloned['clone_all'] and not cloned['clone_channels']
    before=len(writes())
    assert decide(client,job,action['id']).status_code==200
    assert len(writes())==before, 'une approbation répétée ne crée pas un deuxième agent'
    assert ready(client,updated).status_code==200
    assert client.get('/api/state').json()['workflows']==[]


def test_forced_new_team_rejects_existing_agent_even_alongside_a_new_one(client):
    _,agents,_=setup(client)
    action=creation(agents[0])
    data=json.loads(proposal(action['id'],[action]))
    data['workflow']['steps'].append({'id':'reuse','name':'Réutilisé','agent_id':agents[0]['id'],
                                    'instructions':'Vérifier','dependencies':['expert']})
    job=finish(client,ask(client,agents[0],force_new_agents=True),json.dumps(data))
    assert job['status']=='failed' and job['proposal_json'] is None
    assert 'chaque étape agent' in job['diagnostic']
    assert writes()==[]


def test_forced_new_team_rejects_modifying_existing_profiles(client):
    _,agents,_=setup(client)
    job=finish(client,ask(client,agents[0],force_new_agents=True),
               proposal(agents[0]['id'],[update(agents[0])]))
    assert job['status']=='failed' and 'modifier un agent existant' in job['diagnostic']
    assert writes()==[]


def test_default_team_mode_still_reuses_agents_and_strict_option_rejects_text(client):
    _,agents,_=setup(client)
    started=ask(client,agents[0])
    assert started['force_new_agents']==0
    job=finish(client,started,proposal(agents[0]['id']))
    assert job['status']=='completed' and resources(job)==[] and writes()==[]
    response=client.post('/api/workflow-assistant',json={'agent_id':agents[0]['id'],
                         'requirement':'Une équipe','force_new_agents':'false'})
    assert response.status_code==422


def test_update_shows_authoritative_before_and_requires_approval(client):
    connection,agents,_=setup(client)
    FakeHermes.souls[(connection['id'],agents[1]['profile'])]='Règles existantes à conserver'
    job=finish(client,ask(client,agents[0]),proposal(agents[1]['id'],[update(agents[1])]))
    assert resources(job)[0]['before_instructions']=='Règles existantes à conserver'
    assert writes()==[]
    approved=decide(client,job,'improve-expert')
    assert approved.status_code==200,approved.text
    assert resources(approved.json())[0]['status']=='completed'
    assert FakeHermes.souls[(connection['id'],agents[1]['profile'])]==update(agents[1])['instructions']
    assert ready(client,job).status_code==200


def test_update_refuses_stale_instructions_without_overwriting(client):
    connection,agents,_=setup(client)
    job=finish(client,ask(client,agents[0]),proposal(agents[1]['id'],[update(agents[1])]))
    FakeHermes.souls[(connection['id'],agents[1]['profile'])]='Modification par ailleurs'
    response=decide(client,job,'improve-expert')
    assert response.status_code==409 and 'changé' in response.text
    assert writes()==[]


def test_rejection_keeps_profile_and_blocks_workflow_application(client):
    _,agents,_=setup(client)
    job=finish(client,ask(client,agents[0]),proposal(agents[1]['id'],[update(agents[1])]))
    rejected=decide(client,job,'improve-expert','reject')
    assert rejected.status_code==200 and resources(rejected.json())[0]['status']=='rejected'
    assert writes()==[] and ready(client,job).status_code==409
    assert decide(client,job,'improve-expert').status_code==409


def test_missing_skills_require_manual_install_and_fresh_verification(client):
    connection,agents,_=setup(client)
    job=finish(client,ask(client,agents[0]),proposal(agents[0]['id'],skills=[skill(agents[0]['id'],'new-skill')]))
    assert json.loads(job['skill_requirements_json'])[0]['status']=='missing'
    assert ready(client,job).status_code==409
    # The user uses the existing Skills interface; the assistant never invokes install.
    post(client,'/skills/custom',{'agent_id':agents[0]['id'],'name':'new-skill',
        'description':'Compétence ajoutée par utilisateur','instructions':'Procédure complète'})
    checked=post(client,f"/workflow-assistant/{job['id']}/skills/verify")
    assert json.loads(checked['skill_requirements_json'])[0]['status']=='verified'
    assert ready(client,job).status_code==200
    FakeHermes.skills_enabled[(connection['id'],agents[0]['profile'],'new-skill')]=False
    assert ready(client,job).status_code==409, 'vérification fraîche avant application'
    assert not any(c[0]=='skill.install' for c in FakeHermes.calls)


@pytest.mark.parametrize('invalid',['alias','source','duplicate','spoofed_before','unused'])
def test_invalid_resource_proposals_are_rejected_without_writes(client,invalid):
    _,agents,_=setup(client)
    action=creation(agents[0])
    target=action['id']
    actions=[action]
    if invalid=='alias':
        target='new-undeclared'
    elif invalid=='source':
        action['source_agent_id']='unknown'
    elif invalid=='duplicate':
        actions.append(dict(action))
    elif invalid=='spoofed_before':
        action=update(agents[1]);action['before_instructions']='Fausse base'
        actions=[action];target=agents[1]['id']
    else:
        target=agents[1]['id']
    job=finish(client,ask(client,agents[0]),proposal(target,actions))
    assert job['status']=='failed' and job['proposal_json'] is None
    assert writes()==[]


def test_unavailable_inventory_is_unknown_and_cannot_support_an_update(client,monkeypatch):
    _,agents,_=setup(client)
    original=FakeHermes.request
    async def unavailable(self,service,method,path,body=None,profile=None):
        if method=='GET' and path.endswith('/soul'):
            raise HermesError('Indisponible',503)
        return await original(self,service,method,path,body,profile)
    monkeypatch.setattr(FakeHermes,'request',unavailable)
    job=ask(client,agents[0])
    assert json.loads(job['inventory_json'])[agents[1]['id']]['instructions_status']=='unavailable'
    failed=finish(client,job,proposal(agents[1]['id'],[update(agents[1])]))
    assert failed['status']=='failed' and 'non vérifiées' in failed['diagnostic']
    assert writes()==[]


def test_lost_remote_reply_is_persisted_and_never_replayed(client,monkeypatch):
    _,agents,_=setup(client)
    action=creation(agents[0])
    job=finish(client,ask(client,agents[0]),proposal(action['id'],[action]))
    original=FakeHermes.request
    async def lost(self,service,method,path,body=None,profile=None):
        result=await original(self,service,method,path,body,profile)
        if method=='POST' and path=='/api/profiles':
            raise HermesError('Réponse perdue après création',503,True)
        return result
    monkeypatch.setattr(FakeHermes,'request',lost)
    assert decide(client,job,action['id']).status_code==409
    stored=client.get(f"/api/workflow-assistant/{job['id']}").json()
    assert resources(stored)[0]['status']=='unknown'
    count=len(writes())
    assert decide(client,job,action['id']).status_code==409
    assert len(writes())==count and ready(client,job).status_code==409


def test_remote_existing_profile_is_never_overwritten(client,monkeypatch):
    _,agents,_=setup(client)
    action=creation(agents[0])
    job=finish(client,ask(client,agents[0]),proposal(action['id'],[action]))
    async def profiles(self):
        return {'profiles':[{'name':action['profile']}]}
    monkeypatch.setattr(FakeHermes,'profiles',profiles)
    assert decide(client,job,action['id']).status_code==409 and writes()==[]


def test_skill_inventory_failure_stays_unknown_instead_of_claiming_absence(client,monkeypatch):
    _,agents,_=setup(client)
    async def unavailable(self,profile):
        raise HermesError('Catalogue indisponible',503)
    monkeypatch.setattr(FakeHermes,'skills',unavailable)
    job=finish(client,ask(client,agents[0]),proposal(agents[0]['id'],skills=[skill(agents[0]['id'])]))
    assert job['status']=='completed'
    assert json.loads(job['skill_requirements_json'])[0]['status']=='unavailable'
    assert ready(client,job).status_code==409 and writes()==[]


def test_in_flight_legacy_proposal_survives_inventory_migration(client):
    _,agents,_=setup(client)
    job=ask(client,agents[0])
    with client.app.state.db.connect() as tx:
        tx.execute("UPDATE assistant_jobs SET inventory_json='{}' WHERE id=?",(job['id'],))
    completed=finish(client,job,proposal(agents[0]['id']))
    assert completed['status']=='completed' and ready(client,completed).status_code==200


def test_changed_instructions_after_approval_block_application(client):
    connection,agents,_=setup(client)
    job=finish(client,ask(client,agents[0]),proposal(agents[1]['id'],[update(agents[1])]))
    assert decide(client,job,'improve-expert').status_code==200
    FakeHermes.souls[(connection['id'],agents[1]['profile'])]='Nouvelle modification externe'
    assert ready(client,job).status_code==409
