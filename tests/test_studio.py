"""Explicit Hermes doubles; these tests do not launch model generation."""
import asyncio
import json
import sqlite3
from datetime import datetime, timedelta, timezone
import httpx
import pytest
from fastapi.testclient import TestClient
from app.main import create_app
from app.db import Database, dump
from app.hermes import Hermes, HermesError, github_source

class FakeHermes:
    submissions = {}
    snapshots = {}
    calls = []
    lose_acceptance = False
    disconnected = False
    custom_skills = {}
    model_config = {}
    skills_enabled = {}
    souls = {}
    def __init__(self, connection): self.connection=connection
    async def health(self):
        return {'health':{'version':'0.21.5'},'capabilities':{'features':{'run_submission':True,'runs_idempotency':{'supported':True,'durable':True,'retention_seconds':86400}}}}
    async def verify_profile(self, profile): return {'profile':profile}
    async def provision_profile_access(self, profile):
        self.calls.append(('profile.access',profile))
    async def profiles(self): return {'profiles':[{'name':'default'}]}
    async def request(self, service, method, path, body=None, profile=None):
        self.calls.append((service,method,path,body))
        from urllib.parse import urlsplit, parse_qs
        parts=urlsplit(path)
        selected=parse_qs(parts.query).get('profile',['default'])[0]
        key=(self.connection['id'],selected)
        if parts.path.startswith('/api/profiles/') and parts.path.endswith('/soul'):
            from urllib.parse import unquote
            soul_key=(self.connection['id'],unquote(parts.path.split('/')[3]))
            if method=='PUT':
                self.souls[soul_key]=body['content']
                return {'ok':True}
            return {'content':self.souls.get(soul_key,'')}
        if parts.path=='/api/profiles' and method=='POST':
            if body.get('clone_from'):
                source=body['clone_from']
                self.model_config[(self.connection['id'],body['name'])]=self.model_config.get((self.connection['id'],source),('test-provider','test-model'))
                for (connection,p,name),value in list(self.custom_skills.items()):
                    if connection==self.connection['id'] and p==source:
                        self.custom_skills[(connection,body['name'],name)]=dict(value)
            return {'ok':True,'name':body['name'],'model_set':False}
        if parts.path=='/api/model/options':
            provider,model=self.model_config.get(key,('test-provider','test-model'))
            return {'provider':provider,'model':model,'providers':[
                {'slug':'test-provider','name':'Test Provider','models':['test-model','second-model'], 'authenticated':True,'source':'test-double'},
                {'slug':'openai','name':'Test OpenAI','models':['test-openai'],'authenticated':False,'source':'test-double'}]}
        if parts.path=='/api/model/set':
            self.model_config[(self.connection['id'],body['profile'])]=(body['provider'],body['model'])
            return {'ok':True,'provider':body['provider'],'model':body['model']}
        if parts.path=='/api/providers/oauth':
            return {'providers':[{'id':'test-oauth','name':'Test OAuth','flow':'device_code','disconnectable':True,
                'status':{'logged_in':True,'expires_at':'2000-01-01T00:00:00Z','token_preview':'SECRET-PREVIEW','has_refresh_token':False}}]}
        if parts.path=='/api/credentials/pool':
            return {'providers':[]} if method=='GET' else {'ok':True}
        if parts.path=='/api/providers/validate': return {'ok':True,'reachable':True,'message':'SECRET-REMOTE-MESSAGE'}
        return {'content':''}
    async def skills(self, profile):
        return [{'name':'test-skill','enabled':self.skills_enabled.get((self.connection['id'],profile,'test-skill'),True),'description':'Double explicite','provenance':'hub'}]+[
            {'name':name,'description':'Compétence personnalisée (double)','enabled':self.skills_enabled.get((self.connection['id'],profile,name),True),'provenance':'agent','category':value['category']}
            for (connection,p,name),value in self.custom_skills.items() if connection==self.connection['id'] and p==profile]
    async def create_skill(self, profile, name, content, category=None):
        key=(self.connection['id'],profile,name)
        if key in self.custom_skills: raise HermesError('Compétence déjà existante.',409)
        self.calls.append(('custom.create',profile,name,content,category))
        self.custom_skills[key]={'content':content,'category':category}
        return {'success':True,'skill_md':'/explicit-test-double/'+name+'/SKILL.md'}
    async def skill(self, profile, action, identifier, enabled=True):
        key=(self.connection['id'],profile,identifier)
        if action=='toggle':
            self.skills_enabled[key]=enabled
            return {'ok':True,'name':identifier,'enabled':enabled}
        if action=='content' and key in self.custom_skills:
            return {'name':identifier,'content':self.custom_skills[key]['content']}
        return {'status':'pending','action':'test-action'}
    async def submit(self, profile, body, key):
        if key not in self.submissions:
            remote='run_'+str(len(self.submissions)+1)
            self.submissions[key]={'run_id':remote,'status':'started'}
            self.snapshots[remote]={'run_id':remote,'status':'running','session_id':'session_'+remote}
        self.calls.append(('submit',profile,body,key))
        if self.lose_acceptance:
            type(self).lose_acceptance=False
            raise HermesError('Double : acceptation perdue.',503,True)
        return self.submissions[key]
    async def status(self, profile, remote):
        if self.disconnected: raise HermesError('Double : connexion perdue.',503)
        return self.snapshots[remote]
    async def control(self, profile, remote, action, body):
        self.calls.append(('control',profile,remote,action,body))
        if action=='stop': self.snapshots[remote]['status']='interrupted'
        if action=='approval': self.snapshots[remote]['status']='running'
        return {'ok':True}

@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv('STUDIO_PASSWORD','test-password-12345')
    monkeypatch.setenv('STUDIO_SESSION_SECRET','test-secret-with-adequate-length')
    FakeHermes.submissions={}; FakeHermes.snapshots={}; FakeHermes.calls=[]
    FakeHermes.lose_acceptance=False; FakeHermes.disconnected=False
    FakeHermes.custom_skills={}
    FakeHermes.model_config={}
    FakeHermes.skills_enabled={}
    FakeHermes.souls={}
    app=create_app(str(tmp_path/'studio.sqlite3'),FakeHermes,start_scheduler=False)
    with TestClient(app) as client:
        client.headers['X-Studio-Request']='1'
        assert client.post('/api/login',json={'password':'test-password-12345'}).status_code==200
        yield client

def post(client,path,data=None,**kwargs):
    response=client.post('/api'+path,json=data,**kwargs)
    assert response.status_code==200,response.text
    return response.json()

def setup(client, profiles=('developer','tester')):
    connection=post(client,'/connections',{'name':'Double Hermes','agent_url':'http://hermes:8642','dashboard_url':'http://backend:9119'})
    agents=[post(client,'/agents',{'name':p,'profile':p,'connection_id':connection['id']}) for p in profiles]
    projects=[post(client,'/projects',{'name':p,'path':'/opt/data/agent-studio/projects/'+p}) for p in ('site1','site2')]
    return connection,agents,projects

def workflow(client,agents,steps=2,human=False):
    data={'name':'Créer un site vitrine','steps':[
        {'id':'design','name':'Concevoir','agent_id':agents[0]['id'],'instructions':'Concevoir le site','human_validation':human,'max_attempts':3},
        {'id':'develop','name':'Développer','agent_id':agents[1]['id'],'instructions':'Créer les fichiers','dependencies':['design'],'max_attempts':3},
        {'id':'test','name':'Tester','agent_id':agents[-1]['id'],'instructions':'Vérifier les fichiers','dependencies':['develop'],'max_attempts':3}
    ][:steps]}
    w=post(client,'/workflows',data)
    return w,post(client,'/workflows/'+w['id']+'/publish')

def tick(client):
    asyncio.run(client.app.state.scheduler.tick())

def complete_all():
    for snapshot in FakeHermes.snapshots.values():
        snapshot.update(status='completed',output='Résultat du double explicitement identifié',usage={'total_tokens':42})

def test_acceptance_multiple_projects_followup_and_restart(client):
    connection,agents,projects=setup(client,profiles=('concepteur','developpeur','testeur'))
    catalog=client.get('/api/agents/'+agents[1]['id']+'/skills').json()
    assert catalog[0]['name']=='test-skill'
    post(client,'/skills/actions',{'agent_id':agents[1]['id'],'action':'install','identifier':'https://github.com/example/skills/tree/main/web'})
    w,v=workflow(client,agents,steps=3)
    launch={'project_ids':[p['id'] for p in projects],'parameters':{'brief':'Deux sites'}}
    e=post(client,'/versions/'+v['id']+'/launch',launch,headers={'Idempotency-Key':'acceptance'})
    assert len(client.get('/api/executions/'+e['id']).json()['attempts'])==6
    for _ in range(8): tick(client); complete_all()
    tick(client)
    detail=client.get('/api/executions/'+e['id']).json()
    assert detail['execution']['status']=='completed'
    assert len(detail['sessions'])==6 and len(detail['deliverables'])==6
    assert len(FakeHermes.submissions)==6
    assert all('Répertoire de travail autorisé' in call[2]['input'] for call in FakeHermes.calls if call[0]=='submit')
    task=post(client,'/projects/'+projects[0]['id']+'/tasks',{'name':'Modifier le menu','instructions':'Ajouter Contact au menu','agent_id':agents[1]['id']})
    second=post(client,'/tasks/'+task['id']+'/launch',headers={'Idempotency-Key':'followup'})
    tick(client);complete_all();tick(client)
    assert client.get('/api/executions/'+second['id']).json()['execution']['status']=='completed'
    assert len(client.get('/api/state').json()['projects'])==2
    assert len(client.get('/api/tasks/'+task['id']+'/history').json())==1
    assert len(client.get('/api/projects/'+projects[0]['id']+'/tasks').json())==4
    reopened=Database(client.app.state.db.path)
    assert len(reopened.rows('SELECT * FROM projects'))==2
    assert len(reopened.rows('SELECT * FROM executions'))==2
    assert reopened.rows('SELECT * FROM audit')
    assert len(reopened.rows('SELECT * FROM hermes_sessions'))==7

def test_graph_and_immutable_versions(client):
    _,agents,_=setup(client)
    cyclic={'name':'Cycle','steps':[{'id':'a','name':'A','agent_id':agents[0]['id'],'instructions':'A','dependencies':['b']},{'id':'b','name':'B','agent_id':agents[0]['id'],'instructions':'B','dependencies':['a']}]}
    assert client.post('/api/workflows',json=cyclic).status_code==422
    cyclic['steps'][1]['dependencies']=['missing']
    assert client.post('/api/workflows',json=cyclic).status_code==422
    w,v=workflow(client,agents)
    with pytest.raises(sqlite3.IntegrityError):
        with client.app.state.db.connect() as db: db.execute('UPDATE workflow_versions SET number=10 WHERE id=?',(v['id'],))
    original=v['definition_json']
    definition=json.loads(w['draft_json']);definition['name']='Nouvelle définition'
    assert client.put('/api/workflows/'+w['id'],json=definition).status_code==200
    assert client.app.state.db.one('SELECT * FROM workflow_versions WHERE id=?',(v['id'],))['definition_json']==original

def test_launch_idempotency(client):
    _,agents,projects=setup(client)
    _,v=workflow(client,agents)
    body={'project_ids':[projects[0]['id']]}
    first=post(client,'/versions/'+v['id']+'/launch',body,headers={'Idempotency-Key':'same'})
    again=post(client,'/versions/'+v['id']+'/launch',body,headers={'Idempotency-Key':'same'})
    assert first['id']==again['id']
    assert client.post('/api/versions/'+v['id']+'/launch',json={'project_ids':[projects[1]['id']]},headers={'Idempotency-Key':'same'}).status_code==409

def test_profile_and_project_concurrency_and_dependencies(client):
    _,agents,projects=setup(client)
    _,v=workflow(client,agents)
    e=post(client,'/versions/'+v['id']+'/launch',{'project_ids':[p['id'] for p in projects]},headers={'Idempotency-Key':'concurrency'})
    tick(client)
    assert len(FakeHermes.submissions)==1 # same profile, two projects
    complete_all();tick(client)
    assert len(FakeHermes.submissions)==3 # independent projects, different profiles
    rows=client.app.state.db.rows('SELECT * FROM attempts WHERE execution_id=?',(e['id'],))
    assert sum(r['status']=='queued' for r in rows)==1

def test_lost_acceptance_replay_and_expiry(client):
    _,agents,projects=setup(client)
    _,v=workflow(client,agents,steps=1)
    e=post(client,'/versions/'+v['id']+'/launch',{'project_ids':[projects[0]['id']]},headers={'Idempotency-Key':'lost'})
    FakeHermes.lose_acceptance=True
    tick(client)
    attempt=client.app.state.db.one('SELECT * FROM attempts WHERE execution_id=?',(e['id'],))
    assert attempt['status']=='unknown'
    restarted=create_app(client.app.state.db.path,FakeHermes,start_scheduler=False)
    asyncio.run(restarted.state.scheduler.tick())
    assert len(FakeHermes.submissions)==1
    assert client.app.state.db.one('SELECT * FROM attempts WHERE id=?',(attempt['id'],))['status']=='queued_remote'
    assert client.post('/api/attempts/'+attempt['id']+'/retry').status_code==409
    # Simulate a separately lost acceptance outside the guaranteed retention.
    db=client.app.state.db
    with db.connect() as tx:
        tx.execute('DELETE FROM hermes_runs WHERE attempt_id=?',(attempt['id'],))
        tx.execute("UPDATE attempts SET status='unknown',submitted_at=? WHERE id=?",((datetime.now(timezone.utc)-timedelta(days=2)).isoformat(),attempt['id']))
    before=len(FakeHermes.calls)
    tick(client)
    assert len(FakeHermes.calls)==before
    assert db.one('SELECT status FROM attempts WHERE id=?',(attempt['id'],))['status']=='unknown'

def test_disconnect_preserves_locks_and_recovers(client):
    _,agents,projects=setup(client)
    _,v=workflow(client,agents,steps=1)
    e=post(client,'/versions/'+v['id']+'/launch',{'project_ids':[p['id'] for p in projects]},headers={'Idempotency-Key':'disconnect'})
    tick(client);FakeHermes.disconnected=True;tick(client)
    assert len(FakeHermes.submissions)==1
    assert client.get('/api/executions/'+e['id']).json()['execution']['status']=='disconnected'
    FakeHermes.disconnected=False;complete_all();tick(client)
    assert len(FakeHermes.submissions)==2

def test_approvals_stop_retry_and_sessions(client):
    _,agents,projects=setup(client)
    _,v=workflow(client,agents,steps=1,human=True)
    e=post(client,'/versions/'+v['id']+'/launch',{'project_ids':[projects[0]['id']]},headers={'Idempotency-Key':'approval'})
    tick(client)
    detail=client.get('/api/executions/'+e['id']).json()
    assert not FakeHermes.submissions
    post(client,'/approvals/'+detail['approvals'][0]['id']+'/once')
    tick(client)
    remote=next(iter(FakeHermes.snapshots))
    FakeHermes.snapshots[remote].update(status='waiting_for_approval',approval={'request_id':'approve-tool-1','command':'test'})
    tick(client)
    detail=client.get('/api/executions/'+e['id']).json()
    a=detail['attempts'][0]
    post(client,'/attempts/'+a['id']+'/control',{'action':'approval','choice':'once','request_id':'approve-tool-1'})
    assert FakeHermes.calls[-1][-1]=={'choice':'once','request_id':'approve-tool-1'}
    post(client,'/attempts/'+a['id']+'/control',{'action':'steer','input':'Nouvelle consigne'})
    post(client,'/executions/'+e['id']+'/stop');tick(client)
    assert client.get('/api/executions/'+e['id']).json()['execution']['status']=='interrupted'
    retried=post(client,'/attempts/'+a['id']+'/retry')
    assert retried['number']==2
    assert client.app.state.db.rows('SELECT * FROM attempt_sessions')

def test_event_dedup_and_security(client):
    db=client.app.state.db
    db.event(None,None,'test','same-id','test',{'value':1})
    db.event(None,None,'test','same-id','test',{'value':1})
    assert len(db.rows('SELECT * FROM events'))==1
    assert client.post('/api/connections',json={'name':'x','agent_url':'http://169.254.169.254','dashboard_url':'http://backend:9119'}).status_code==422
    assert client.post('/api/projects',json={'name':'x','path':'/opt/data/agent-studio/projects/../secret'}).status_code==422
    assert client.post('/api/projects',json={'name':'x','path':'/etc'}).status_code==422
    assert client.post('/api/projects',json={'name':'x','path':'/opt/data/agent-studio/projects/x'},headers={'Origin':'https://evil.example'}).status_code==403
    assert 'Content-Security-Policy' in client.get('/').headers
    client.cookies.clear()
    assert client.get('/api/state').status_code==401

def test_verified_agent_and_dashboard_contracts(monkeypatch):
    monkeypatch.setenv('HERMES_API_KEY','test-agent-secret')
    monkeypatch.setenv('HERMES_DASHBOARD_TOKEN','test-dashboard-secret')
    calls=[]
    def handler(request):
        calls.append(request)
        if request.url.path=='/health': return httpx.Response(200,json={'version':'0.21.5'})
        return httpx.Response(200,json={'features':{},'run_id':'run_1'})
    hermes=Hermes({'agent_url':'http://hermes:8642','dashboard_url':'http://backend:9119',
        'agent_secret_env':'HERMES_API_KEY','dashboard_secret_env':'HERMES_DASHBOARD_TOKEN'},httpx.MockTransport(handler))
    asyncio.run(hermes.health())
    asyncio.run(hermes.submit('developer',{'input':'test'},'attempt-1'))
    req=calls[-1]
    assert req.url.path=='/p/developer/v1/runs'
    assert req.headers['Authorization']=='Bearer test-agent-secret'
    assert req.headers['Idempotency-Key']=='attempt-1'
    asyncio.run(hermes.skill('developer','toggle','web',False))
    req=calls[-1]
    assert req.headers['X-Hermes-Session-Token']=='test-dashboard-secret'
    assert 'Authorization' not in req.headers
    assert json.loads(req.content)=={'name':'web','enabled':False,'profile':'developer'}
    asyncio.run(hermes.skill('developer','preview','https://github.com/example/skills/tree/commit/path'))
    assert calls[-1].url.params['profile']=='developer'
    for url in ['https://github.com.evil/x/y','http://github.com/a/b','https://github.com/a/b/tree/main/../x','https://user@github.com/a/b']:
        with pytest.raises(ValueError): github_source(url)

def test_github_skill_file_links_are_normalized_to_directory():
    assert github_source(' https://github.com/jakubkrehel/skills/blob/main/skills/better-interface/SKILL.md ')== 'https://github.com/jakubkrehel/skills/tree/main/skills/better-interface'
    assert github_source('https://github.com/a/b/')=='https://github.com/a/b'
    for url in ['https://github.com/a/b/blob/main/README.md','https://github.com/a/b/blob/main/../SKILL.md','https://github.com/a/b/blob/main/skills/x/SKILL.md?raw=1']:
        with pytest.raises(ValueError): github_source(url)

def test_skill_install_is_not_reported_as_verified(client):
    _,agents,_=setup(client)
    result=post(client,'/skills/actions',{'agent_id':agents[0]['id'],'action':'install','identifier':'https://github.com/example/skills'})
    assert result['verification_required'] is True

def test_launch_archived_project_rejected(client):
    _,agents,projects=setup(client)
    _,v=workflow(client,agents)
    post(client,'/archive/projects/'+projects[0]['id'])
    assert client.post('/api/versions/'+v['id']+'/launch',json={'project_ids':[projects[0]['id']]},headers={'Idempotency-Key':'archived'}).status_code==422

def test_stop_during_preflight_never_submits(client):
    _,agents,projects=setup(client)
    _,v=workflow(client,agents,steps=1)
    e=post(client,'/versions/'+v['id']+'/launch',{'project_ids':[projects[0]['id']]},headers={'Idempotency-Key':'stop-preflight'})
    class StopDuringPreflight(FakeHermes):
        async def health(self):
            with client.app.state.db.connect() as tx:
                tx.execute('UPDATE executions SET stop_requested_at=? WHERE id=?',(datetime.now(timezone.utc).isoformat(),e['id']))
                tx.execute("UPDATE attempts SET status='cancelled' WHERE execution_id=?",(e['id'],))
            return await super().health()
    client.app.state.scheduler.adapter=StopDuringPreflight
    tick(client)
    assert not FakeHermes.submissions
    assert client.get('/api/executions/'+e['id']).json()['attempts'][0]['status']=='cancelled'

def test_stop_with_unknown_acceptance_is_durable(client):
    _,agents,projects=setup(client)
    _,v=workflow(client,agents,steps=1)
    e=post(client,'/versions/'+v['id']+'/launch',{'project_ids':[projects[0]['id']]},headers={'Idempotency-Key':'stop-unknown'})
    FakeHermes.lose_acceptance=True
    tick(client)
    result=post(client,'/executions/'+e['id']+'/stop')
    assert result['ok'] is False # no remote id yet; stop intent must not disappear
    tick(client);tick(client);tick(client)
    assert len(FakeHermes.submissions)==1
    assert any(c[0]=='control' and c[3]=='stop' for c in FakeHermes.calls)
    assert client.get('/api/executions/'+e['id']).json()['execution']['status']=='interrupted'

def test_stopped_human_validation_cannot_restart_work(client):
    _,agents,projects=setup(client)
    _,v=workflow(client,agents,steps=1,human=True)
    e=post(client,'/versions/'+v['id']+'/launch',{'project_ids':[projects[0]['id']]},headers={'Idempotency-Key':'stopped-human'})
    tick(client)
    approval=client.get('/api/executions/'+e['id']).json()['approvals'][0]
    post(client,'/executions/'+e['id']+'/stop')
    assert client.post('/api/approvals/'+approval['id']+'/once').status_code==409
    tick(client)
    assert not FakeHermes.submissions
    assert client.get('/api/executions/'+e['id']).json()['execution']['status']=='interrupted'
