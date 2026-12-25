import yaml
from argon2 import PasswordHasher
from fastapi.testclient import TestClient
from app.main import create_app
from app.hermes import Hermes


def test_gateway_web(tmp_path, monkeypatch):
    cfg = tmp_path / 'config.yaml'
    cfg.write_text(yaml.safe_dump({'authentication': {
        'mode':'local', 'session':{'secret':'x'*48},
        'local':{'username':'admin','password_hash':PasswordHasher().hash('long-test-password')}
    }}))
    monkeypatch.setenv('STUDIO_CONFIG',str(cfg))
    for k in ('STUDIO_ALLOWED_ORIGINS','HERMES_API_KEY','HERMES_DASHBOARD_TOKEN'):
        monkeypatch.setenv(k,'')
    path='/api/settings/hermes'
    db=str(tmp_path/'studio.db')
    def login(c):
        c.headers['X-Studio-Request']='1'
        assert c.post('/api/login',json={'username':'admin','password':'long-test-password'}).status_code==200
    async def health(self):
        assert self.probe and self.connection['api_key']=='sensitive-value'
        return {}
    monkeypatch.setattr(Hermes,'health',health)
    body={'agent_url':'https://gateway.example.org','api_key':'sensitive-value'}
    with TestClient(create_app(db,start_scheduler=False)) as c:
        assert c.get(path).status_code==401
        login(c)
        assert c.post(path+'/test',json=body).status_code==200
        assert not c.get(path).json()['enabled']
        assert c.put(path,json=body).status_code==200
        assert 'sensitive-value' not in c.get(path).text+c.get('/api/state').text
        assert b'sensitive-value' not in (tmp_path/'studio.db.hermes.enc').read_bytes()
        assert c.put(path,json={'agent_url':'https://other.example.org'}).status_code==422
        assert c.put(path,json={'agent_url':body['agent_url'],'name':'Updated'}).status_code==200
    with TestClient(create_app(db,start_scheduler=False)) as c:
        login(c)
        assert c.get('/api/connections').json()[0]['name']=='Updated'
        assert c.get(path).json()['has_key']
        assert c.delete(path).status_code==200
        assert c.get('/api/connections').json()==[]
    with TestClient(create_app(db,start_scheduler=False)) as c:
        login(c)
        assert not c.get(path).json()['enabled']
