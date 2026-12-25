import asyncio
import io
import json
import stat
import zipfile
import httpx
import pytest
from app.hermes import HermesError
from app.skill_batches import inspect_archive,archive_location
from tests.test_studio import client,setup,FakeHermes

SHA='a'*40
ALPHA='---\nname: alpha\ndescription: Alpha skill\n---\n\n# Alpha\n'
BETA='---\nname: beta\n---\n\n# Beta\n'

def archive(files=None,revision=SHA):
    buffer=io.BytesIO()
    with zipfile.ZipFile(buffer,'w') as z:
        z.comment=revision.encode()
        for path,content in (files or {'skills/alpha/SKILL.md':ALPHA,'skills/alpha/references/help.md':'Help','skills/beta/SKILL.md':BETA}).items():
            z.writestr('repo-main/'+path,content)
    return buffer.getvalue()

def test_archive_discovery_pins_all_skills_and_never_extracts():
    revision,skills=inspect_archive(archive(),'owner','repo')
    assert revision==SHA and [s['name'] for s in skills]==['alpha','beta']
    assert skills[0]['content']==ALPHA
    assert skills[0]['files']==['SKILL.md','references/help.md']
    assert skills[0]['source']==f'https://github.com/owner/repo/tree/{SHA}/skills/alpha'
    assert archive_location('https://github.com/owner/repo')[3]=='https://codeload.github.com/owner/repo/zip/HEAD'
    assert archive_location('https://github.com/owner/repo/tree/branch/name')[3].endswith('/zip/branch%2Fname')

@pytest.mark.parametrize('ref',['main','branch/name'])
def test_repository_subdirectory_resolves_ref_and_preserves_support_files(client,monkeypatch,ref):
    from app.skill_batches import ArchiveNotFound
    _,agents,_=setup(client)
    requests=[]
    async def download(url):
        requests.append(url)
        from urllib.parse import quote
        if not url.endswith('/zip/'+quote(ref,safe='')):
            raise ArchiveNotFound('HTTP 404',422)
        return archive({'skills/alpha/SKILL.md':ALPHA,'skills/alpha/scripts/run.py':'print(1)',
                        'elsewhere/beta/SKILL.md':BETA})
    monkeypatch.setattr('app.skill_batches.download_archive',download)
    source='https://github.com/owner/repo/tree/'+ref+'/skills'
    response=client.post('/api/skills/repository/preview',json={'agent_id':agents[0]['id'],'source':source})
    assert response.status_code==200,response.text
    batch=response.json()
    assert batch['source']==source and batch['revision']==SHA
    assert len(batch['items'])==1 and batch['items'][0]['name']=='alpha'
    assert batch['items'][0]['files']==['SKILL.md','scripts/run.py']
    assert batch['items'][0]['source']==f'https://github.com/owner/repo/tree/{SHA}/skills/alpha'
    assert len(requests)==2

def test_repository_ref_failure_does_not_fallback_on_other_http_errors(monkeypatch):
    from app.skill_batches import repository_archive
    requests=[]
    async def download(url):
        requests.append(url)
        raise HermesError('HTTP 403',422)
    monkeypatch.setattr('app.skill_batches.download_archive',download)
    with pytest.raises(HermesError,match='403'):
        asyncio.run(repository_archive('https://github.com/owner/repo/tree/main/skills'))
    assert len(requests)==1

def test_repository_missing_ref_still_reports_404(monkeypatch):
    from app.skill_batches import repository_archive,ArchiveNotFound
    async def download(url): raise ArchiveNotFound('HTTP 404',422)
    monkeypatch.setattr('app.skill_batches.download_archive',download)
    with pytest.raises(ArchiveNotFound,match='404'):
        asyncio.run(repository_archive('https://github.com/owner/repo/tree/missing/skills'))

@pytest.mark.parametrize('data',[
    b'bad zip',archive({'../escape/SKILL.md':ALPHA}),archive({'README.md':'empty'}),archive(revision='not-a-sha'),
])
def test_invalid_archives_rejected(data):
    with pytest.raises(HermesError): inspect_archive(data,'a','b')

def test_symlink_skill_is_rejected():
    buffer=io.BytesIO()
    with zipfile.ZipFile(buffer,'w') as z:
        z.comment=SHA.encode();info=zipfile.ZipInfo('repo/skill/SKILL.md')
        info.external_attr=(stat.S_IFLNK|0o777)<<16;z.writestr(info,'../other.md')
    with pytest.raises(HermesError): inspect_archive(buffer.getvalue(),'a','b')

def test_skill_over_100_kb_is_discovered_with_support_files():
    content=ALPHA+'x'*105146
    revision,skills=inspect_archive(archive({'skills/alpha/SKILL.md':content,
        'skills/alpha/scripts/run.py':'print(1)'}),'owner','repo','skills')
    assert revision==SHA and len(skills)==1
    assert skills[0]['content']==content
    assert skills[0]['files']==['SKILL.md','scripts/run.py']

def discover(client,monkeypatch,files=None):
    _,agents,_=setup(client)
    async def download(url): return archive(files)
    monkeypatch.setattr('app.skill_batches.download_archive',download)
    response=client.post('/api/skills/repository/preview',json={'agent_id':agents[0]['id'],'source':'https://github.com/owner/repo'})
    assert response.status_code==200,response.text
    return response.json(),agents[0]

def tick(client): asyncio.run(client.app.state.skill_batches.tick())

def fake_installer(monkeypatch,fail=False,lose=False):
    original=FakeHermes.skill;request=FakeHermes.request
    async def skill(self,profile,action,identifier,enabled=True):
        if action=='install':
            self.calls.append(('batch.install',profile,identifier))
            if lose: raise HermesError('Submission timeout',503,True)
            name='alpha' if identifier.endswith('/alpha') else 'beta'
            self.custom_skills[(self.connection['id'],profile,name)]={'content':ALPHA if name=='alpha' else BETA,'category':None}
            return {'ok':True,'name':'action-'+name}
        return await original(self,profile,action,identifier,enabled)
    async def status(self,service,method,path,body=None,profile=None):
        if path.startswith('/api/actions/'):
            return {'running':False,'exit_code':1 if fail else 0,'lines':['SECRET log must not appear']}
        return await request(self,service,method,path,body,profile)
    monkeypatch.setattr(FakeHermes,'skill',skill);monkeypatch.setattr(FakeHermes,'request',status)

def test_bulk_install_requires_review_and_valid_selection(client,monkeypatch):
    batch,_=discover(client,monkeypatch)
    url='/api/skills/repository/'+batch['id']+'/install'
    assert client.post(url,json={'item_ids':[batch['items'][0]['id']]}).status_code==422
    assert client.post(url,json={'item_ids':['invented'],'reviewed':True}).status_code==422
    assert not any(c[0]=='batch.install' for c in FakeHermes.calls)

def test_bulk_install_is_verified_persistent_and_not_resubmitted(client,monkeypatch):
    batch,agent=discover(client,monkeypatch)
    fake_installer(monkeypatch)
    url='/api/skills/repository/'+batch['id']+'/install'
    payload={'item_ids':[i['id'] for i in batch['items']],'reviewed':True}
    assert client.post(url,json=payload).status_code==200
    assert client.post(url,json=payload).status_code==409
    tick(client)
    assert client.get('/api/skills/repository/'+batch['id']).json()['items'][0]['status']=='running'
    # Recreate the manager as after a Studio restart; action identity remains in SQLite.
    from app.skill_batches import SkillBatches
    client.app.state.skill_batches=SkillBatches(client.app.state.db,FakeHermes)
    for _ in range(6): tick(client)
    result=client.get('/api/skills/repository/'+batch['id']).json()
    assert result['status']=='completed' and result['counts']=={'installed':2}
    assert len([c for c in FakeHermes.calls if c[0]=='batch.install'])==2
    assert 'SECRET' not in json.dumps(result)
    history=client.get('/api/agents/'+agent['id']+'/skill-batches').json()
    assert history[0]['id']==batch['id']

def test_existing_and_duplicate_names_are_not_overwritten(client,monkeypatch):
    files={'existing/SKILL.md':'---\nname: test-skill\n---\nExisting','one/SKILL.md':ALPHA,'two/SKILL.md':ALPHA,'beta/SKILL.md':BETA}
    batch,_=discover(client,monkeypatch,files)
    assert sorted(i['status'] for i in batch['items'])==['available','conflict','conflict','existing']
    url='/api/skills/repository/'+batch['id']+'/install'
    existing=next(i for i in batch['items'] if i['status']=='existing')
    assert client.post(url,json={'item_ids':[existing['id']],'reviewed':True}).status_code==422

def test_primary_skills_are_selected_instead_of_translations_and_variants(client,monkeypatch):
    files={'skills/alpha/SKILL.md':ALPHA,'docs/ja-JP/skills/alpha/SKILL.md':ALPHA,
           '.agents/skills/alpha/SKILL.md':ALPHA,'pi/core/skills/alpha/SKILL.md':ALPHA,
           'skills/beta/SKILL.md':BETA,'docs/zh-CN/skills/beta/SKILL.md':BETA}
    batch,_=discover(client,monkeypatch,files)
    assert batch['counts']=={'available':2,'duplicate':4}
    available=[i for i in batch['items'] if i['status']=='available']
    assert {i['path'] for i in available}=={'skills/alpha/SKILL.md','skills/beta/SKILL.md'}
    url='/api/skills/repository/'+batch['id']+'/install'
    duplicate=next(i for i in batch['items'] if i['status']=='duplicate')
    assert client.post(url,json={'item_ids':[duplicate['id']],'reviewed':True}).status_code==422
    assert client.post(url,json={'item_ids':[i['id'] for i in available],'reviewed':True}).status_code==200

def test_existing_discoveries_are_refreshed_when_reopened(client,monkeypatch):
    batch,_=discover(client,monkeypatch,{'skills/alpha/SKILL.md':ALPHA,'docs/skills/alpha/SKILL.md':ALPHA})
    with client.app.state.db.connect() as tx:
        tx.execute('UPDATE skill_batch_items SET status=? WHERE batch_id=?',('conflict',batch['id']))
    response=client.get('/api/skills/repository/'+batch['id'])
    assert response.json()['counts']=={'available':1,'duplicate':1}
    assert client.app.state.db.one('SELECT status FROM skill_batch_items WHERE batch_id=? AND path=?',
        (batch['id'],'skills/alpha/SKILL.md'))['status']=='available'

def test_multiple_primary_directories_with_same_name_remain_in_conflict():
    from app.skill_batches import repository_skill_statuses
    items=[{'name':'alpha','path':path} for path in ('skills/alpha/SKILL.md','skills/other/SKILL.md')]
    assert repository_skill_statuses(items,set())==['conflict','conflict']
    assert repository_skill_statuses(items,{'alpha'})==['existing','existing']

@pytest.mark.parametrize('fail,lose,expected',[(True,False,'failed'),(False,True,'unknown')])
def test_native_failures_and_unknown_acceptance_are_not_retried(client,monkeypatch,fail,lose,expected):
    batch,_=discover(client,monkeypatch)
    fake_installer(monkeypatch,fail,lose)
    item=batch['items'][0]
    assert client.post('/api/skills/repository/'+batch['id']+'/install',json={'item_ids':[item['id']],'reviewed':True}).status_code==200
    for _ in range(5): tick(client)
    result=client.get('/api/skills/repository/'+batch['id']).json()
    assert result['status']=='completed_with_errors'
    assert result['items'][0]['status']==expected
    assert result['items'][1]['status']=='skipped'
    assert len([c for c in FakeHermes.calls if c[0]=='batch.install'])==1

def test_discovery_is_invalidated_for_archived_profile(client,monkeypatch):
    batch,agent=discover(client,monkeypatch)
    with client.app.state.db.connect() as tx: tx.execute('UPDATE agents SET archived_at=? WHERE id=?',('archived',agent['id']))
    assert client.post('/api/skills/repository/'+batch['id']+'/install',json={'item_ids':[batch['items'][0]['id']],'reviewed':True}).status_code==409

def test_poll_failure_keeps_action_identity_without_reinstalling(client,monkeypatch):
    batch,_=discover(client,monkeypatch);fake_installer(monkeypatch)
    client.post('/api/skills/repository/'+batch['id']+'/install',json={'item_ids':[batch['items'][0]['id']],'reviewed':True})
    tick(client)
    original=FakeHermes.request
    async def unavailable(self,*args,**kwargs): raise HermesError('Dashboard temporairement indisponible.',503)
    monkeypatch.setattr(FakeHermes,'request',unavailable);tick(client)
    result=client.get('/api/skills/repository/'+batch['id']).json()['items'][0]
    assert result['status']=='running' and result['action_name']=='action-alpha'
    assert 'indisponible' in result['diagnostic']
    monkeypatch.setattr(FakeHermes,'request',original);tick(client)
    assert client.get('/api/skills/repository/'+batch['id']).json()['items'][0]['status']=='installed'
    assert len([c for c in FakeHermes.calls if c[0]=='batch.install'])==1

def test_wrong_installed_content_is_not_reported_as_verified(client,monkeypatch):
    batch,_=discover(client,monkeypatch);fake_installer(monkeypatch)
    client.post('/api/skills/repository/'+batch['id']+'/install',json={'item_ids':[batch['items'][0]['id']],'reviewed':True})
    tick(client)
    for key,value in FakeHermes.custom_skills.items(): value['content']='Unexpected content'
    tick(client)
    result=client.get('/api/skills/repository/'+batch['id']).json()['items'][0]
    assert result['status']=='failed' and 'ne correspond pas' in result['diagnostic']

def test_repository_over_20_mib_downloads_full_archive_with_scripts(client,monkeypatch):
    _,agents,_=setup(client)
    script='print("support script")\n'
    data=archive({'skills/alpha/SKILL.md':ALPHA,
                  'skills/alpha/scripts/run.py':script,
                  'skills/alpha/references/help.md':'Help',
                  'assets/large.bin':b'x'*(21*1024*1024)})
    assert len(data)>20*1024*1024
    requests=[]
    def respond(request):
        requests.append(str(request.url))
        return httpx.Response(200,content=data)
    original=httpx.AsyncClient
    monkeypatch.setattr('app.skill_batches.httpx.AsyncClient',lambda **kwargs:original(
        **kwargs,transport=httpx.MockTransport(respond)))
    response=client.post('/api/skills/repository/preview',json={
        'agent_id':agents[0]['id'],'source':'https://github.com/owner/repo'})
    assert response.status_code==200,response.text
    batch=response.json()
    assert batch['revision']==SHA and len(batch['items'])==1
    item=batch['items'][0]
    assert item['content']==ALPHA and item['status']=='available'
    assert item['files']==['SKILL.md','scripts/run.py','references/help.md']
    assert item['source']==f'https://github.com/owner/repo/tree/{SHA}/skills/alpha'
    assert requests==['https://codeload.github.com/owner/repo/zip/HEAD']

def test_discover_and_queue_over_200_skills_and_2_mib_markdown(client,monkeypatch):
    files={f'skills/skill-{i}/SKILL.md':f'---\nname: skill-{i}\n---\n'+('x'*11000)
           for i in range(201)}
    files['skills/skill-0/scripts/run.py']='print("support script")\n'
    assert sum(len(content.encode()) for content in files.values())>2*1024*1024
    batch,_=discover(client,monkeypatch,files)
    assert len(batch['items'])==201
    assert all(item['status']=='available' for item in batch['items'])
    item=next(item for item in batch['items'] if item['name']=='skill-0')
    assert 'scripts/run.py' in item['files']
    response=client.post('/api/skills/repository/'+batch['id']+'/install',json={
        'item_ids':[item['id'] for item in batch['items']],'reviewed':True})
    assert response.status_code==200,response.text
    assert response.json()['counts']=={'queued':201}
