from tests.test_studio import client, setup, post, FakeHermes
import asyncio
import httpx
import pytest
from app.hermes import Hermes, HermesError

def test_essential_skill_is_marked_required_and_cannot_be_disabled(monkeypatch):
    monkeypatch.setenv('HERMES_DASHBOARD_TOKEN','test-token')
    requests=[]
    def handler(request):
        requests.append(request)
        return httpx.Response(200,json=[{'name':'hermes-agent','enabled':True},{'name':'developpement','enabled':True}])
    hermes=Hermes({'dashboard_url':'http://hermes-dashboard:9120','dashboard_secret_env':'HERMES_DASHBOARD_TOKEN'},httpx.MockTransport(handler))
    skills=asyncio.run(hermes.skills('developpeur'))
    assert skills[0]['required'] is True
    assert skills[1]['required'] is False
    with pytest.raises(HermesError,match='obligatoire') as error:
        asyncio.run(hermes.skill('developpeur','toggle','hermes-agent',False))
    assert error.value.status==409
    assert len(requests)==1

def test_profile_skill_choices_are_read_without_association(client):
    connection,_,_=setup(client)
    db=client.app.state.db
    before=len(db.rows('SELECT * FROM agents'))
    result=client.get('/api/connections/'+connection['id']+'/profile-skills?profile=default')
    assert result.status_code==200
    assert result.json()[0]['name']=='test-skill'
    assert len(db.rows('SELECT * FROM agents'))==before
    assert client.get('/api/connections/'+connection['id']+'/profile-skills?profile=../default').status_code==422

def test_new_profile_uses_native_configuration_clone_without_all_state(client):
    connection,_,_=setup(client)
    agent=post(client,'/agents',{'connection_id':connection['id'],'profile':'new-specialist','name':'Spécialiste','create_remote':True,'source_profile':'default'})
    call=next(c for c in FakeHermes.calls if c[:3]==('dashboard','POST','/api/profiles'))
    assert call[3]['clone_from']=='default'
    assert call[3]['clone_all'] is False and call[3]['clone_channels'] is False
    assert call[3]['no_skills'] is False
    assert ('profile.access','new-specialist') in FakeHermes.calls
    assert 'source_profile' not in agent
    before=len(FakeHermes.calls)
    assert client.post('/api/agents',json={'connection_id':connection['id'],'profile':'new-specialist','name':'Doublon','create_remote':True,'source_profile':'default'}).status_code==409
    assert len(FakeHermes.calls)==before

def test_association_never_clones_or_creates_a_remote_profile(client):
    connection,_,_=setup(client)
    FakeHermes.calls=[]
    post(client,'/agents',{'connection_id':connection['id'],'profile':'remote-specialist','name':'Existant'})
    assert not any(c[:3]==('dashboard','POST','/api/profiles') for c in FakeHermes.calls)
    assert not any(c[0]=='profile.access' for c in FakeHermes.calls)

def test_title_cased_profile_is_canonical_before_all_remote_operations(client):
    connection,_,_=setup(client)
    FakeHermes.calls=[]
    agent=post(client,'/agents',{'connection_id':connection['id'],'profile':' Orchestrateur ',
        'name':'Orchestrateur','create_remote':True,'source_profile':'Default','instructions':'Instructions du profil'})
    assert agent['profile']=='orchestrateur' and agent['name']=='Orchestrateur'
    create=next(c for c in FakeHermes.calls if c[:3]==('dashboard','POST','/api/profiles'))
    assert create[3]['name']=='orchestrateur' and create[3]['clone_from']=='default'
    assert ('profile.access','orchestrateur') in FakeHermes.calls
    assert any(c[:3]==('dashboard','PUT','/api/profiles/orchestrateur/soul') for c in FakeHermes.calls)
    before=len(FakeHermes.calls)
    response=client.post('/api/agents',json={'connection_id':connection['id'],'profile':'ORCHESTRATEUR','name':'Doublon','create_remote':True})
    assert response.status_code==409 and len(FakeHermes.calls)==before

@pytest.mark.parametrize('profile',['-profil','_profil','a'*65])
def test_invalid_hermes_profile_is_rejected_before_remote_creation(client,profile):
    connection,_,_=setup(client)
    before=len(FakeHermes.calls)
    response=client.post('/api/agents',json={'connection_id':connection['id'],'profile':profile,'name':'Invalide','create_remote':True})
    assert response.status_code==422 and len(FakeHermes.calls)==before

def test_new_profile_access_uses_server_secret_without_exposing_it(monkeypatch):
    monkeypatch.setenv('HERMES_API_KEY','test-gateway-key-for-new-profile')
    monkeypatch.setenv('HERMES_DASHBOARD_TOKEN','test-dashboard-token')
    calls=[]
    def handler(request):
        import json
        calls.append(request)
        assert request.method=='PUT' and request.url.path=='/api/env'
        assert json.loads(request.content)=={'key':'API_SERVER_KEY','value':'test-gateway-key-for-new-profile','profile':'developpeur'}
        assert request.headers['X-Hermes-Session-Token']=='test-dashboard-token'
        return httpx.Response(200,json={'ok':True})
    hermes=Hermes({'dashboard_url':'http://hermes-dashboard:9120','dashboard_secret_env':'HERMES_DASHBOARD_TOKEN','agent_secret_env':'HERMES_API_KEY'},httpx.MockTransport(handler))
    assert asyncio.run(hermes.provision_profile_access('developpeur')) is None
    with pytest.raises(HermesError):
        asyncio.run(hermes.provision_profile_access('default'))
    monkeypatch.delenv('HERMES_API_KEY')
    with pytest.raises(HermesError):
        asyncio.run(hermes.provision_profile_access('other'))
    assert len(calls)==1
