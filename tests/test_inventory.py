import json
import pytest
from app.hermes import HermesError
from tests.test_studio import client, post, FakeHermes

def connection(client,name='Hermes test'):
    return post(client,'/connections',{'name':name,'agent_url':'http://hermes:8642','dashboard_url':'http://backend:9119'})

def test_discovers_preconfigured_profiles_once_without_remote_mutations(client,monkeypatch):
    connection(client)
    async def profiles(self):
        return {'profiles':[{'name':'default','display_name':'Hermes existant','model':'remote-model','provider':'test','skill_count':12}]}
    monkeypatch.setattr(FakeHermes,'profiles',profiles)
    first=post(client,'/inventory/sync')
    agents=client.get('/api/state').json()['agents']
    assert first['created']==1 and not first['errors']
    assert agents[0]['name']=='Hermes existant'
    assert json.loads(agents[0]['hermes_metadata_json'])['model']=='remote-model'
    assert agents[0]['model']=='' # Hermes remains responsible for its configured model.
    again=post(client,'/inventory/sync')
    assert again['created']==0 and again['updated']==1
    assert client.get('/api/state').json()['agents'][0]['id']==agents[0]['id']
    assert not FakeHermes.calls # No create, update, generation, or skill installation remotely.
    assert len(client.app.state.db.rows("SELECT * FROM audit WHERE action='agent.discover'"))==1
    assert client.get('/api/agents/'+agents[0]['id']+'/skills').json()[0]['name']=='test-skill'

def test_sync_preserves_custom_agent_fields_and_archive(client):
    conn=connection(client)
    agent=post(client,'/agents',{'connection_id':conn['id'],'profile':'default','name':'Nom personnalisé','model':'override'})
    with client.app.state.db.connect() as tx:
        tx.execute('UPDATE agents SET instructions=? WHERE id=?',('Cache personnalisé',agent['id']))
    post(client,'/archive/agents/'+agent['id'])
    result=post(client,'/inventory/sync')
    assert result['created']==0
    stored=client.get('/api/state').json()['agents'][0]
    assert stored['name']=='Nom personnalisé' and stored['model']=='override'
    assert stored['instructions']=='Cache personnalisé' and stored['archived_at']

def test_profiles_can_be_browsed_when_gateway_does_not_serve_them(client,monkeypatch):
    connection(client)
    async def unavailable(self,profile):
        raise HermesError('Profil non servi par le gateway.',404)
    monkeypatch.setattr(FakeHermes,'verify_profile',unavailable)
    post(client,'/inventory/sync')
    agent=client.get('/api/state').json()['agents'][0]
    assert json.loads(agent['hermes_metadata_json'])['runtime_available'] is False
    assert client.get('/api/agents/'+agent['id']+'/skills').status_code==200

@pytest.mark.parametrize('mode',['offline','malformed','duplicate'])
def test_unavailable_or_invalid_inventory_never_erases_local_agents(client,monkeypatch,mode):
    connection(client)
    post(client,'/inventory/sync')
    before=client.get('/api/state').json()['agents']
    async def broken(self):
        if mode=='offline': raise HermesError('Dashboard indisponible.',503)
        if mode=='malformed': return {'profiles':{}}
        return {'profiles':[{'name':'default'},{'name':'default'}]}
    monkeypatch.setattr(FakeHermes,'profiles',broken)
    result=post(client,'/inventory/sync')
    assert result['errors'] and result['created']==0
    assert client.get('/api/state').json()['agents']==before

def test_same_profile_name_is_distinct_for_each_connection(client):
    first=connection(client,'Premier Hermes')
    second=connection(client,'Deuxième Hermes')
    result=post(client,'/inventory/sync')
    assert result['created']==2
    agents=client.get('/api/state').json()['agents']
    assert {a['connection_id'] for a in agents}=={first['id'],second['id']}
    assert len({a['id'] for a in agents})==2

def test_skill_refresh_updates_metadata_and_marks_unreported_installations(client,monkeypatch):
    connection(client)
    post(client,'/inventory/sync')
    agent=client.get('/api/state').json()['agents'][0]
    url='/api/agents/'+agent['id']+'/skills'
    assert client.get(url).status_code==200
    async def changed(self,profile):
        return [{'name':'test-skill','description':'Description distante mise à jour','enabled':False,'version':'v2','provenance':'agent'}]
    monkeypatch.setattr(FakeHermes,'skills',changed)
    assert client.get(url).json()[0]['enabled'] is False
    db=client.app.state.db
    skill=db.one("SELECT * FROM skills WHERE name='test-skill'")
    assert skill['ref']=='v2' and skill['source']=='agent'
    assert json.loads(skill['metadata_json'])['description']=='Description distante mise à jour'
    assert db.one('SELECT * FROM skill_installations')['enabled']==0
    async def empty(self,profile): return []
    monkeypatch.setattr(FakeHermes,'skills',empty)
    assert client.get(url).json()==[]
    assert db.one('SELECT * FROM skill_installations')['status']=='not_reported'

def test_agent_details_read_authoritative_soul_before_editing(client,monkeypatch):
    connection(client)
    post(client,'/inventory/sync')
    agent=client.get('/api/state').json()['agents'][0]
    async def request(self,service,method,path,body=None,profile=None):
        assert service=='dashboard' and method=='GET'
        assert path=='/api/profiles/default/soul'
        return {'content':'Instructions préconfigurées dans Hermes','exists':True}
    monkeypatch.setattr(FakeHermes,'request',request)
    response=client.get('/api/agents/'+agent['id']+'/instructions')
    assert response.json()['content']=='Instructions préconfigurées dans Hermes'
    assert client.app.state.db.one('SELECT * FROM agents')['instructions']==response.json()['content']
