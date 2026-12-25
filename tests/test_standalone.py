import io
import zipfile

import yaml
from argon2 import PasswordHasher
from fastapi.testclient import TestClient

from app.main import create_app
from tests.test_studio import client, setup, workflow, post, tick, complete_all


def test_standalone(tmp_path, monkeypatch):
    cfg = tmp_path / 'config.yaml'
    cfg.write_text(yaml.safe_dump({'authentication': {
        'mode':'local', 'session':{'secret':'x'*48},
        'local':{'username':'owner','password_hash':PasswordHasher().hash('long-test-password')}
    }}))
    monkeypatch.setenv('STUDIO_CONFIG',str(cfg))
    monkeypatch.setenv('STUDIO_ALLOWED_ORIGINS','')
    app = create_app(str(tmp_path/'new.db'),start_scheduler=False)
    with TestClient(app) as c:
        assert c.get('/api/state').status_code == 401
        c.headers['X-Studio-Request']='1'
        assert c.post('/api/login',json={'username':'other','password':'long-test-password'}).status_code==401
        post(c,'/login',{'username':'owner','password':'long-test-password'})
        assert c.get('/api/state').json()['connections'] == []
        assert not app.state.db.one("SELECT 1 FROM sqlite_master WHERE name='migrations'")
        assert c.get('/api/auth/options').json()['mode']=='local'


def test_local_lifecycle(client):
    conn,agents,projects = setup(client)
    w,v = workflow(client,agents,steps=1)
    agent = '/api/agents/'+agents[0]['id']
    assert client.delete(agent).status_code==409
    post(client,'/archive/workflows/'+w['id'])
    launch = '/versions/'+v['id']+'/launch'
    body = {'project_ids':[projects[0]['id']]}
    headers = {'Idempotency-Key':'new-run'}
    assert client.post('/api'+launch,json=body,headers=headers).status_code==422
    post(client,'/workflows/'+w['id']+'/restore')
    run = post(client,launch,body,headers=headers)
    path = '/executions/'+run['id']
    assert client.delete('/api'+path).status_code==409
    assert client.delete('/api/workflows/'+w['id']).status_code==409
    for _ in range(4):
        tick(client)
        complete_all()
    items = post(client,path+'/artifacts/sync')
    assert len(items)==1 and post(client,path+'/artifacts/sync')==items
    data = client.get('/api'+path+'/download').content
    assert zipfile.ZipFile(io.BytesIO(data)).namelist()==[items[0]['name']]
    assert client.delete('/api/workflows/'+w['id']).status_code==200
    assert client.get('/api'+path).json()['definition']['name']==w['name']
    assert client.delete('/api'+path).status_code==200
    assert client.get('/api/artifacts/'+items[0]['id']+'/download').status_code==200
    assert client.delete('/api/artifacts/'+items[0]['id']).status_code==200
    assert client.delete(agent).status_code==200
    assert not client.app.state.db.rows('PRAGMA foreign_key_check')
