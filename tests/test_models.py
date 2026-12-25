import asyncio
import json
import httpx
import pytest
from app.hermes import Hermes, HermesError
from app.model_management import catalog, runtime_identity, expiration
from tests.test_studio import client, setup, post, workflow, tick, FakeHermes

def selection(profile='developer',model='test-model'):
    return {'profile':profile,'provider':'test-provider','model':model}

def test_real_catalog_replaces_agent_alias(client):
    c,agents,_=setup(client)
    r=client.get('/api/connections/'+c['id']+'/models?profile=developer').json()
    assert r['model']=='test-model'
    assert r['providers'][0]['models']==['test-model','second-model']
    assert r['providers'][0]['source']=='test-double'
    assert not any(call[2]=='/v1/models' for call in FakeHermes.calls)

def test_native_model_changes_are_scoped_and_clear_legacy_overrides(client):
    c,agents,_=setup(client)
    db=client.app.state.db
    with db.connect() as tx: tx.execute('UPDATE agents SET model=? WHERE id=?',('legacy',agents[0]['id']))
    r=client.put('/api/connections/'+c['id']+'/model',json=selection(model='second-model'))
    assert r.status_code==200,r.text
    assert r.json()['ok']
    assert db.one('SELECT model FROM agents WHERE id=?',(agents[0]['id'],))['model']==''
    assert FakeHermes.model_config[(c['id'],'developer')]==('test-provider','second-model')
    assert (c['id'],'tester') not in FakeHermes.model_config
    default=client.put('/api/connections/'+c['id']+'/model',json=selection('default'))
    assert default.json()['ok']
    assert (c['id'],'default') in FakeHermes.model_config

def test_unavailable_model_and_unconnected_provider_are_rejected(client):
    c,_,_=setup(client)
    root='/api/connections/'+c['id']
    for body in [selection(model='invented'),{'profile':'developer','provider':'openai','model':'test-openai'}]:
        assert client.put(root+'/model',json=body).status_code==409
        assert client.post(root+'/model-tests',json=body).status_code==409
    assert not FakeHermes.submissions
    assert not FakeHermes.model_config

def test_attempt_pins_requested_and_records_actual_after_fallback(client):
    c,agents,projects=setup(client)
    _,version=workflow(client,agents,steps=1)
    execution=post(client,'/versions/'+version['id']+'/launch',{'project_ids':[projects[0]['id']]},headers={'Idempotency-Key':'model-runtime'})
    tick(client)
    submitted=[call for call in FakeHermes.calls if call[0]=='submit'][0]
    assert submitted[2]['model']=='test-model'
    assert submitted[2]['provider']=='test-provider'
    client.put('/api/connections/'+c['id']+'/model',json=selection(model='second-model'))
    remote=next(iter(FakeHermes.snapshots))
    FakeHermes.snapshots[remote].update(status='completed',model='hermes-agent',runtime={'model':'fallback-model','provider':'fallback-provider','api_key':'SECRET'})
    tick(client)
    a=client.get('/api/executions/'+execution['id']).json()['attempts'][0]
    assert (a['requested_model'],a['requested_provider'])==('test-model','test-provider')
    assert (a['actual_model'],a['actual_provider'])==('fallback-model','fallback-provider')
    assert 'SECRET' not in a['model_runtime_json']

def test_test_before_save_has_durable_identity_and_releases_profile(client):
    c,agents,projects=setup(client)
    path='/connections/'+c['id']+'/model-tests'
    t=post(client,path,selection())
    assert t['status']=='running'
    assert not FakeHermes.model_config
    assert client.post('/api'+path,json=selection()).status_code==409
    _,version=workflow(client,agents,steps=1)
    execution=post(client,'/versions/'+version['id']+'/launch',{'project_ids':[projects[0]['id']]},headers={'Idempotency-Key':'model-lock'})
    tick(client)
    assert len(FakeHermes.submissions)==1
    FakeHermes.snapshots[t['remote_id']].update(status='completed',runtime={'provider':'test-provider','model':'test-model'})
    tick(client)  # test reconciles even after its UI was closed
    assert len(FakeHermes.submissions)==2
    stored=client.get('/api/model-tests/'+t['id']).json()
    assert stored['actual_model']=='test-model'
    assert stored['status']=='completed'

@pytest.mark.parametrize('error,label',[('HTTP 401 expired token SECRET','Authentification'),('model_not_found SECRET','Modèle indisponible')])
def test_failed_test_classifies_without_echoing_secrets(client,error,label):
    c,_,_=setup(client)
    t=post(client,'/connections/'+c['id']+'/model-tests',selection())
    FakeHermes.snapshots[t['remote_id']].update(status='failed',error=error)
    r=client.get('/api/model-tests/'+t['id'])
    assert label in r.json()['diagnostic']
    assert 'SECRET' not in r.text
    assert r.json()['actual_model'] is None

def test_lost_test_acceptance_does_not_submit_again(client):
    c,_,_=setup(client)
    FakeHermes.lose_acceptance=True
    t=post(client,'/connections/'+c['id']+'/model-tests',selection())
    assert t['status']=='unknown'
    tick(client);tick(client)
    assert len(FakeHermes.submissions)==1
    assert client.post('/api/connections/'+c['id']+'/model-tests',json=selection()).status_code==409

def test_credentials_only_use_native_apis_and_no_secret_storage(client):
    c,_,_=setup(client)
    data={'profile':'developer','provider':'openai','api_key':'TEST-SECRET-123','label':'Clé de test'}
    r=post(client,'/connections/'+c['id']+'/credentials/test',data)
    assert r['ok'] and r['reachable']
    assert 'SECRET' not in json.dumps(r)
    assert post(client,'/connections/'+c['id']+'/credentials/save',data)['ok']
    calls=[call for call in FakeHermes.calls if call[1]=='POST']
    assert any(call[2]=='/api/credentials/pool?profile=developer' and call[3]['api_key']=='TEST-SECRET-123' for call in calls)
    assert 'TEST-SECRET-123' not in json.dumps(client.app.state.db.rows('SELECT * FROM audit'))
    bad=client.post('/api/connections/'+c['id']+'/credentials/save',json={**data,'extra':'TEST-SECRET-123'})
    assert bad.status_code==422 and 'TEST-SECRET-123' not in bad.text

def test_oauth_expiration_and_redaction(client):
    c,_,_=setup(client)
    r=client.get('/api/connections/'+c['id']+'/providers?profile=developer')
    assert r.json()['oauth'][0]['expired'] is True
    assert 'SECRET' not in r.text and 'token_preview' not in r.text
    assert expiration(1) and expiration('2000-01-01T00:00:00Z')
    assert not expiration(None)

def test_catalog_transport_contract(monkeypatch):
    monkeypatch.setenv('HERMES_DASHBOARD_TOKEN','secret-native-test')
    seen=[]
    def handler(request):
        seen.append(request)
        assert request.headers['X-Hermes-Session-Token']=='secret-native-test'
        assert request.url.path=='/api/model/options'
        assert request.url.params['profile']=='developer'
        assert request.url.params['refresh']=='true'
        return httpx.Response(200,json={'provider':'native','model':'actual-model','providers':[{'slug':'native','models':['actual-model'],'authenticated':True,'api_key':'SECRET'}]})
    c=Hermes({'dashboard_url':'http://hermes-dashboard:9120','dashboard_secret_env':'HERMES_DASHBOARD_TOKEN'},httpx.MockTransport(handler))
    result=asyncio.run(catalog(c,'developer',refresh=True))
    assert 'SECRET' not in json.dumps(result)
    assert len(seen)==1

def test_top_level_model_is_never_treated_as_actual():
    assert runtime_identity({'model':'hermes-agent'})=={}
    assert runtime_identity({'runtime':{'model':'actual'},'usage':42})=={'model':'actual'}

@pytest.mark.parametrize('existing,inventory_available',[(False,True),(True,True),(False,False)])
def test_catalog_404_distinguishes_missing_profile_from_missing_route(monkeypatch,existing,inventory_available):
    monkeypatch.setenv('HERMES_DASHBOARD_TOKEN','secret-native-test')
    seen=[]
    def handler(request):
        seen.append(request.url.path)
        if request.url.path=='/api/profiles':
            if not inventory_available:
                return httpx.Response(503,json={'detail':'SECRET'})
            return httpx.Response(200,json={'profiles':[{'name':'default'}]+([{'name':'developpeur'}] if existing else [])})
        return httpx.Response(404,json={'detail':'SECRET'})
    c=Hermes({'dashboard_url':'http://hermes-dashboard:9120','dashboard_secret_env':'HERMES_DASHBOARD_TOKEN'},httpx.MockTransport(handler))
    with pytest.raises(HermesError) as error:
        asyncio.run(catalog(c,'developpeur'))
    assert error.value.status==404
    assert 'SECRET' not in str(error.value)
    if not existing and inventory_available:
        assert 'n’existe pas dans Hermes' in str(error.value)
        assert 'Créer le profil distant via le dashboard' in str(error.value)
    else:
        assert str(error.value)=='Hermes dashboard : HTTP 404 sur /api/model/options'
    assert seen==['/api/model/options','/api/profiles']

def test_native_expensive_warning_is_not_bypassed(client,monkeypatch):
    c,_,_=setup(client)
    original=FakeHermes.request
    async def warning(self,service,method,path,body=None,profile=None):
        if path=='/api/model/set' and not body.get('confirm_expensive_model'):
            return {'ok':False,'confirm_required':True,'confirm_message':'Expensive selection'}
        return await original(self,service,method,path,body,profile)
    monkeypatch.setattr(FakeHermes,'request',warning)
    path='/api/connections/'+c['id']+'/model'
    assert client.put(path,json=selection()).json()['confirm_required']
    assert not FakeHermes.model_config
    assert client.put(path,json={**selection(),'confirm_expensive_model':True}).json()['ok']

def test_oauth_uses_native_flow_and_never_exposes_tokens(client,monkeypatch):
    c,_,_=setup(client)
    original=FakeHermes.request
    async def oauth(self,service,method,path,body=None,profile=None):
        if '/test-oauth/start?' in path:
            return {'session_id':'session-test','verification_url':'https://example.org/device','user_code':'ABCD','access_token':'SECRET','refresh_token':'SECRET'}
        if '/test-oauth/poll/' in path:
            return {'session_id':'session-test','status':'complete','access_token':'SECRET','error_message':'SECRET'}
        if method=='DELETE': return {'ok':True}
        return await original(self,service,method,path,body,profile)
    monkeypatch.setattr(FakeHermes,'request',oauth)
    root='/api/connections/'+c['id']
    started=post(client,'/connections/'+c['id']+'/oauth/test-oauth/start?profile=developer')
    assert started['user_code']=='ABCD' and 'SECRET' not in json.dumps(started)
    r=client.get(root+'/oauth/test-oauth/poll/session-test?profile=developer')
    assert r.json()['status']=='complete' and 'SECRET' not in r.text
    assert client.delete(root+'/oauth-sessions/session-test?profile=developer').json()['ok']
    assert client.delete(root+'/oauth/test-oauth?profile=developer').json()['ok']

def test_fallback_does_not_validate_requested_model(client):
    c,_,_=setup(client)
    t=post(client,'/connections/'+c['id']+'/model-tests',selection())
    FakeHermes.snapshots[t['remote_id']].update(status='completed',runtime={'provider':'fallback','model':'other-model'})
    result=client.get('/api/model-tests/'+t['id']).json()
    assert result['actual_model']=='other-model'
    assert 'ne confirme pas' in result['diagnostic']

def test_unsupported_chatgpt_model_reclassifies_existing_failure_without_generation(client):
    c,_,_=setup(client)
    t=post(client,'/connections/'+c['id']+'/model-tests',selection())
    FakeHermes.snapshots[t['remote_id']].update(status='failed',error="HTTP 400: The 'gpt-5.5' model is not supported when using Codex with a ChatGPT account. SECRET")
    db=client.app.state.db
    with db.connect() as tx:
        tx.execute('UPDATE model_tests SET status=?,diagnostic=? WHERE id=?',('failed','La tentative a échoué dans Hermes. Vérifier les accès, quotas et la disponibilité du modèle.',t['id']))
    result=client.get('/api/connections/'+c['id']+'/model-catalog?profile=developer').json()
    assert 'pas pris en charge par Codex avec ce compte ChatGPT' in result['tests'][0]['diagnostic']
    assert 'SECRET' not in json.dumps(result)
    assert len(FakeHermes.submissions)==1
    assert result['tests'][0]['actual_model'] is None
    FakeHermes.disconnected=True
    result=client.get('/api/model-tests/'+t['id']).json()
    assert result['status']=='failed'
    assert 'compte ChatGPT' in result['diagnostic']
