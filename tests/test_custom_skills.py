import asyncio
import json
import httpx
import pytest
from app.hermes import Hermes, HermesError
from tests.test_studio import client, post, setup, FakeHermes

def payload(agent,**overrides):
    return {'agent_id':agent['id'],'name':'revue-francaise','description':'Relit le français : "orthographe" et clarté.',
        'instructions':'# Relecture\n\nCorriger les fautes et expliquer les changements.\n','category':'personnalisees',**overrides}

def test_custom_skill_is_created_in_selected_profile_and_verified(client):
    _,agents,_=setup(client)
    data=payload(agents[1])
    result=post(client,'/skills/custom',data)
    assert result['created'] and result['verified'] and not result['warning']
    call=next(c for c in FakeHermes.calls if c[0]=='custom.create')
    assert call[1]=='tester' and call[4]=='personnalisees'
    content=call[3]
    assert json.loads(content.splitlines()[1].split(': ',1)[1])==data['name']
    assert json.loads(content.splitlines()[2].split(': ',1)[1])==data['description']
    assert content.endswith(data['instructions'])
    db=client.app.state.db
    installation=db.one('SELECT i.* FROM skill_installations i JOIN skills s ON s.id=i.skill_id WHERE i.agent_id=? AND s.name=?',(agents[1]['id'],data['name']))
    assert installation['status']=='verified'
    assert not db.rows('SELECT * FROM skill_installations WHERE agent_id=?',(agents[0]['id'],))
    assert db.rows("SELECT * FROM audit WHERE action='skill.create.verified'")

def test_custom_skill_never_overwrites_existing_skill(client):
    _,agents,_=setup(client)
    assert client.post('/api/skills/custom',json=payload(agents[0],name='test-skill')).status_code==409
    assert not any(c[0]=='custom.create' for c in FakeHermes.calls)
    post(client,'/skills/custom',payload(agents[0]))
    original=dict(FakeHermes.custom_skills)
    assert client.post('/api/skills/custom',json=payload(agents[0],instructions='Remplacement refusé.')).status_code==409
    assert FakeHermes.custom_skills==original
    assert len([c for c in FakeHermes.calls if c[0]=='custom.create'])==1

@pytest.mark.parametrize('change',[
    {'name':'../secret'}, {'name':'Uppercase'}, {'name':'.hidden'}, {'name':'a'*65},
    {'category':'../../secret'}, {'description':'a'*61}, {'description':'  '},
    {'instructions':'   '}, {'instructions':'a'*100000},
])
def test_invalid_custom_skill_is_rejected_before_remote_creation(client,change):
    _,agents,_=setup(client)
    response=client.post('/api/skills/custom',json=payload(agents[0],**change))
    assert response.status_code==422
    assert not FakeHermes.custom_skills

def test_archived_profile_cannot_receive_custom_skill(client):
    _,agents,_=setup(client)
    post(client,'/archive/agents/'+agents[0]['id'])
    assert client.post('/api/skills/custom',json=payload(agents[0])).status_code==409
    assert not FakeHermes.custom_skills

def test_successful_creation_with_disconnected_verification_is_explicit(client,monkeypatch):
    _,agents,_=setup(client)
    original=FakeHermes.skills
    calls=0
    async def disconnected(self,profile):
        nonlocal calls
        calls+=1
        if calls>1: raise HermesError('Double : catalogue déconnecté.',503)
        return await original(self,profile)
    monkeypatch.setattr(FakeHermes,'skills',disconnected)
    result=post(client,'/skills/custom',payload(agents[0]))
    assert result['created'] is True and result['verified'] is False
    assert result['warning']
    assert len(FakeHermes.custom_skills)==1
    assert client.app.state.db.rows("SELECT * FROM audit WHERE action='skill.create.verification_pending'")

def test_unknown_acceptance_is_not_retried_and_later_duplicate_is_rejected(client,monkeypatch):
    _,agents,_=setup(client)
    original=FakeHermes.create_skill
    async def lost(self,*args):
        await original(self,*args)
        raise HermesError('Double : réponse perdue.',503,True)
    monkeypatch.setattr(FakeHermes,'create_skill',lost)
    response=client.post('/api/skills/custom',json=payload(agents[0]))
    assert response.status_code==503 and response.json()['uncertain'] is True
    assert client.post('/api/skills/custom',json=payload(agents[0])).status_code==409
    assert len([c for c in FakeHermes.calls if c[0]=='custom.create'])==1

def test_custom_skill_uses_verified_dashboard_contract(monkeypatch):
    monkeypatch.setenv('HERMES_DASHBOARD_TOKEN','test-dashboard-token')
    requests=[]
    def handle(request):
        requests.append(request)
        return httpx.Response(200,json={'success':True})
    client=Hermes({'dashboard_url':'http://backend:9119','dashboard_secret_env':'HERMES_DASHBOARD_TOKEN'},httpx.MockTransport(handle))
    content='---\nname: example\ndescription: Example.\n---\n\nInstructions.\n'
    asyncio.run(client.create_skill('developer','example',content,'custom'))
    request=requests[0]
    assert request.method=='POST' and request.url.path=='/api/skills'
    assert request.headers['X-Hermes-Session-Token']=='test-dashboard-token'
    assert 'Authorization' not in request.headers
    assert json.loads(request.content)=={'name':'example','content':content,'category':'custom','profile':'developer'}
