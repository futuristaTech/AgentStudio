import yaml
from fastapi.testclient import TestClient

from app.main import create_app
from scripts.export_results import app as bridge


def test_bridge(tmp_path, monkeypatch):
    monkeypatch.setenv('STUDIO_EXPORT_ROOT',str(tmp_path))
    monkeypatch.setenv('STUDIO_EXPORT_TOKEN','x'*36)
    (tmp_path/'run.zip').write_bytes(b'example')
    with TestClient(bridge) as c:
        assert c.get('/runs/run/results.zip').status_code==401
        c.headers['Authorization']='Bearer '+'x'*36
        assert c.get('/runs/run/results.zip').content==b'example'
        assert c.get('/runs/missing/results.zip').status_code==404


def test_google_allowlist_and_external_hermes(tmp_path, monkeypatch):
    from app import settings
    class Provider:
        email = 'other@example.org'
        async def authorize_access_token(self,request):
            return {'userinfo':{'email_verified':True,'email':self.email}}
    provider = Provider()
    monkeypatch.setattr(settings.OAuth,'register',lambda *args,**kwargs:provider)
    config = tmp_path/'config.yaml'
    config.write_text(yaml.safe_dump({
        'application':{'public_url':'https://example.org'},
        'authentication':{'mode':'google','session':{'secret':'x'*48},'google':{
            'client_id':'fake','client_secret':'fake','allowed_emails':['owner@example.org']}},
        'hermes':{'enabled':True,'agent_url':'https://hermes.example.org','api_key':'fake-test-only'}
    }))
    monkeypatch.setenv('STUDIO_CONFIG',str(config))
    for name in ('STUDIO_ALLOWED_ORIGINS','HERMES_API_KEY','HERMES_DASHBOARD_TOKEN','STUDIO_TIMEOUT'):
        monkeypatch.setenv(name,'')
    with TestClient(create_app(str(tmp_path/'studio.db'),start_scheduler=False)) as c:
        assert c.get('/api/auth/google/callback').status_code==403
        assert c.post('/api/login',json={'password':'test'},headers={'X-Studio-Request':'1'}).status_code==401
        provider.email='owner@example.org'
        assert c.get('/api/auth/google/callback').status_code==200
        state=c.get('/api/state')
        assert state.json()['connections'][0]['agent_url']=='https://hermes.example.org'
        assert 'fake-test-only' not in state.text
