from app.web_hermes import install_gateway
from app.settings import load, check_password, install_google
from app.lifecycle import install_lifecycle
from app.artifacts import install_artifacts
from fastapi.responses import RedirectResponse
import asyncio
import base64
import fcntl
import hashlib
import hmac
import json
import os
import secrets
import sqlite3
import time
from contextlib import asynccontextmanager, suppress
from pathlib import Path
from urllib.parse import quote
from fastapi import FastAPI, HTTPException, Request, Response, Header
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from fastapi.exceptions import RequestValidationError
from app.db import Database, uid, now, dump
from app.hermes import Hermes, HermesError, validate_destination, secret_name
from app.models import Login, Connection, Agent, Project, Task, Workflow, Launch, Control, SkillAction, CustomSkill, ControlDecision
from app.custom_skills import skill_markdown
from app.agent_management import create_agent, update_instructions
from app.scheduler import Scheduler, TERMINAL
from app.service import Studio, required, project_path
from app.bootstrap import provision_connection
from app.inventory import sync_profiles
from app.model_management import install_model_routes, catalog
from app.assistant import install_assistant_routes
from app.activity import present_event
from app.questions import install_question_routes, public as public_question, names as agent_names
from app.skill_batches import SkillBatches, install_skill_batch_routes

ROOT = Path(__file__).parent.parent

def create_app(database_path=None, adapter=Hermes, start_scheduler=True):
    settings = load()
    if not settings and os.getenv('STUDIO_MANAGED_HERMES')=='true':
        settings={'storage':{'results_path':'/results','auto_download':True}}
    auth = settings.get('authentication', {})
    session = auth.get('session', {})
    ttl = int(session.get('expiration_hours',12))*3600
    secure = session.get('secure_cookie',os.getenv('STUDIO_SECURE_COOKIE','false')=='true')
    db = Database(database_path or os.getenv('STUDIO_DATABASE','data/studio.sqlite3'))
    studio, scheduler = Studio(db), Scheduler(db, adapter)
    skill_batches=SkillBatches(db,adapter)
    password = os.getenv('STUDIO_PASSWORD','')
    signing_key = session.get('secret',os.getenv('STUDIO_SESSION_SECRET','')).encode() or secrets.token_bytes(32)

    @asynccontextmanager
    async def lifespan(app):
        if not auth and (not password or len(password)<12):
            raise RuntimeError('Configurer STUDIO_PASSWORD (12 caractères minimum).')
        lock = open(db.path+'.scheduler.lock','w')
        try:
            fcntl.flock(lock, fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:
            lock.close()
            raise RuntimeError('Un seul processus Agent Studio est autorisé pour cette base.')
        h = settings.get('hermes', {})
        if h.get('enabled'):
            with db.connect() as tx:
                tx.execute('''INSERT INTO connections(id,name,agent_url,dashboard_url,agent_secret_env,dashboard_secret_env,created_at,updated_at)
                    VALUES('configured',?,?,?,'HERMES_API_KEY','HERMES_DASHBOARD_TOKEN',?,?)
                    ON CONFLICT(id) DO UPDATE SET name=excluded.name,agent_url=excluded.agent_url,
                    dashboard_url=excluded.dashboard_url,updated_at=excluded.updated_at''',
                    (h.get('name','Hermes'),h['agent_url'].rstrip('/'),h.get('dashboard_url','').rstrip('/'),now(),now()))
        elif os.getenv('STUDIO_MANAGED_HERMES')=='true':
            provision_connection(db,os.getenv('STUDIO_HERMES_AGENT_URL','http://hermes:8642'),
                os.getenv('STUDIO_HERMES_DASHBOARD_URL','http://hermes-dashboard:9120'))
        job = asyncio.create_task(scheduler.loop()) if start_scheduler else None
        batch_job = asyncio.create_task(skill_batches.loop()) if start_scheduler else None
        maintenance = asyncio.create_task(maintain()) if settings and start_scheduler else None
        yield
        if maintenance:
            maintenance.cancel()
            with suppress(asyncio.CancelledError):
                await maintenance
        if batch_job:
            batch_job.cancel()
            with suppress(asyncio.CancelledError):
                await batch_job
        if job:
            job.cancel()
            with suppress(asyncio.CancelledError):
                await job
        await scheduler.close()
        lock.close()

    app = FastAPI(title='Agent Studio',version='1.0.0',lifespan=lifespan,docs_url=None,redoc_url=None,openapi_url=None)
    app.state.db, app.state.scheduler = db, scheduler
    app.state.skill_batches=skill_batches
    if auth:
        install_gateway(app,db,settings,signing_key)
    cleanup = install_lifecycle(app,db,settings)
    maintain = install_artifacts(app,db,settings,adapter,cleanup)
    install_skill_batch_routes(app,skill_batches)
    submit_test=install_model_routes(app,db,adapter,scheduler)
    install_question_routes(app,db,adapter,scheduler,studio,submit_test)
    install_assistant_routes(app,db,adapter,scheduler)

    @app.exception_handler(RequestValidationError)
    async def invalid_request(request, exc):
        # Validation input can include a provider key; never echo submitted values.
        return JSONResponse({'detail':[{'loc':e['loc'],'msg':e['msg'],'type':e['type']} for e in exc.errors()]},422)

    def valid_cookie(token):
        try:
            stamp, nonce, signature = token.split('.')
            content = stamp+'.'+nonce
            age = time.time()-int(stamp)
            return 0 <= age < ttl and hmac.compare_digest(hmac.new(signing_key,content.encode(),hashlib.sha256).hexdigest(),signature)
        except (ValueError,AttributeError):
            return False

    @app.middleware('http')
    async def security(request, call_next):
        if request.url.path.startswith('/api/') and request.url.path not in ('/api/login','/api/auth/login','/api/auth/options','/api/auth/google','/api/auth/google/callback'):
            if not valid_cookie(request.cookies.get('studio_session','')):
                return JSONResponse({'detail':'Authentification requise.'},401)
        if request.method not in ('GET','HEAD','OPTIONS'):
            origin = request.headers.get('origin')
            expected = str(request.base_url).rstrip('/')
            if origin and origin!=expected:
                return JSONResponse({'detail':'Origine refusée.'},403)
            if request.headers.get('sec-fetch-site')=='cross-site':
                return JSONResponse({'detail':'Requête intersite refusée.'},403)
            if request.headers.get('x-studio-request')!='1':
                return JSONResponse({'detail':'En-tête de protection requis.'},403)
            if int(request.headers.get('content-length','0'))>1000000:
                return JSONResponse({'detail':'Requête trop volumineuse.'},413)
        response = await call_next(request)
        response.headers['X-Content-Type-Options']='nosniff'
        response.headers['X-Frame-Options']='DENY'
        response.headers['Referrer-Policy']='same-origin'
        response.headers['Cache-Control']='no-store'
        response.headers['Content-Security-Policy']="default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
        return response

    @app.exception_handler(ValueError)
    async def bad_value(request, exc):
        return JSONResponse({'detail':str(exc)},422)

    @app.exception_handler(sqlite3.IntegrityError)
    async def conflict(request, exc):
        return JSONResponse({'detail':'Contrainte de cohérence : objet déjà existant ou référence invalide.'},409)

    @app.exception_handler(HermesError)
    async def hermes_error(request, exc):
        return JSONResponse({'detail':str(exc),'uncertain':exc.uncertain},exc.status)

    failed_logins = {}

    @app.get('/api/auth/options')
    async def options():
        return {'mode':auth.get('mode','local')}

    @app.get('/api/auth/me')
    async def me():
        return {'role':'admin'}

    @app.post('/api/auth/login')
    @app.post('/api/login')
    async def login(body: Login, request: Request):
        ip=request.client.host if request.client else 'local'
        history=[t for t in failed_logins.get(ip,[]) if time.time()-t<300]
        failed_logins[ip]=history
        if len(history)>=10:
            raise HTTPException(429,'Trop de tentatives. Réessayer dans cinq minutes.')
        history.append(time.time())
        accepted = (await asyncio.to_thread(check_password,auth,body.username,body.password)
                    if auth else bool(password) and secrets.compare_digest(body.password.encode(),password.encode()))
        if not accepted:
            raise HTTPException(401,'Mot de passe incorrect.')
        failed_logins.pop(ip,None)
        return issue()

    def issue(redirect=False):
        content=str(int(time.time()))+'.'+secrets.token_hex(16)
        token=content+'.'+hmac.new(signing_key,content.encode(),hashlib.sha256).hexdigest()
        result=RedirectResponse('/',303) if redirect else JSONResponse({'ok':True})
        result.set_cookie('studio_session',token,httponly=True,samesite='strict',max_age=ttl, secure=secure)
        return result

    if auth.get('mode') in ('google','both'):
        install_google(app,settings,issue)

    @app.post('/api/auth/logout')
    @app.post('/api/logout')
    async def logout():
        response=JSONResponse({'ok':True})
        response.delete_cookie('studio_session')
        return response

    @app.get('/health')
    async def health():
        return {'status':'ok','service':'agent-studio'}

    @app.get('/api/config')
    async def public_config():
        return {'authentication':auth.get('mode','local'),
                'hermes_enabled':bool(settings.get('hermes',{}).get('enabled') or (not auth and db.one('SELECT 1 FROM connections'))),
                'storage':settings.get('storage',{}), 'workflows':settings.get('workflows',{}),
                'history':settings.get('history',{})}

    @app.get('/api/connections')
    async def list_connections():
        if auth and not settings.get('hermes',{}).get('enabled'):
            return []
        return db.rows('SELECT id,name,agent_url,dashboard_url,health_json,created_at,updated_at FROM connections')

    @app.get('/api/state')
    async def state():
        return dict(configured=bool(auth),projects=db.rows('SELECT * FROM projects ORDER BY created_at DESC'),
            agents=db.rows('SELECT * FROM agents ORDER BY name'),workflows=db.rows('SELECT * FROM workflows ORDER BY created_at DESC'),
            versions=db.rows('SELECT * FROM workflow_versions ORDER BY number DESC'),
            executions=db.rows('SELECT * FROM executions ORDER BY created_at DESC LIMIT 100'),
            tasks=db.rows('SELECT * FROM tasks WHERE agent_id IS NOT NULL ORDER BY created_at DESC LIMIT 500'),
            connections=await list_connections(),
            limits=dict(preview_lines=settings.get('workflows',{}).get('preview_lines',3),parallelism=scheduler.limit,project_root=os.getenv('STUDIO_PROJECT_ROOT','/opt/data/agent-studio/projects'),
                test_double=adapter is not Hermes,
                orchestration='Ordonnanceur Agent Studio',events='Consultation des états Hermes ; SSE local avec reprise.'))

    @app.post('/api/connections')
    async def connection(body: Connection):
        if auth:
            raise HTTPException(409,'Utilisez Paramètres → Connexion Hermes.')
        data=body.model_dump()
        data['agent_url']=validate_destination(body.agent_url)
        data['dashboard_url']=validate_destination(body.dashboard_url) if body.dashboard_url else ''
        secret_name(body.agent_secret_env)
        secret_name(body.dashboard_secret_env)
        data.update(id=uid(),created_at=now(),updated_at=now())
        with db.connect() as tx:
            db.insert('connections',data,tx)
            db.audit('connection.create',data['id'],db=tx)
        return {'id':data['id']}

    @app.post('/api/connections/{identifier}/check')
    async def check_connection(identifier: str):
        conn=required(db,'connections',identifier)
        client=adapter(conn)
        results={}
        for name, operation in [('agent',client.health),('dashboard',client.profiles),
            ('kanban',lambda: client.request('dashboard','GET','/api/plugins/kanban/orchestration'))]:
            try:
                result=await operation()
                results[name]={'available':True,'data':result}
            except HermesError as exc:
                results[name]={'available':False,'error':str(exc)}
        with db.connect() as tx:
            tx.execute('UPDATE connections SET health_json=?,updated_at=? WHERE id=?',(dump(results),now(),identifier))
            db.audit('connection.check',identifier,db=tx)
        return results

    @app.get('/api/connections/{identifier}/profiles')
    async def profiles(identifier: str):
        return await adapter(required(db,'connections',identifier)).profiles()

    @app.get('/api/connections/{identifier}/profile-skills')
    async def profile_skills(identifier: str, profile: str='default'):
        import re
        if not re.fullmatch(r'[a-zA-Z0-9_-]{1,80}',profile):
            raise ValueError('Profil invalide.')
        data=await adapter(required(db,'connections',identifier)).skills(profile)
        if not isinstance(data,list) or any(not isinstance(s,dict) or not isinstance(s.get('name'),str) for s in data):
            raise HermesError('Format du catalogue de compétences inattendu.')
        return data

    @app.get('/api/connections/{identifier}/models')
    async def models(identifier: str, profile: str='default'):
        return await catalog(adapter(required(db,'connections',identifier)),profile)

    inventory_lock=asyncio.Lock()

    @app.post('/api/inventory/sync')
    async def sync_inventory():
        if not await list_connections():
            return {'created':0,'updated':0,'errors':[]}
        async with inventory_lock:
            return await sync_profiles(db,adapter)

    @app.post('/api/agents')
    async def add_agent(body: Agent):
        return await create_agent(db,adapter,body)

    @app.put('/api/agents/{identifier}/instructions')
    async def instructions(identifier: str, request: Request):
        item=required(db,'agents',identifier)
        payload=await request.json()
        content=payload.get('content')
        if not isinstance(content,str) or len(content)>100000:
            raise ValueError('Instructions invalides.')
        return await update_instructions(db,adapter,identifier,content)

    @app.get('/api/agents/{identifier}/instructions')
    async def read_instructions(identifier: str):
        agent=required(db,'agents',identifier)
        data=await adapter(required(db,'connections',agent['connection_id'])).request('dashboard','GET',
            '/api/profiles/'+quote(agent['profile'],safe='')+'/soul')
        if not isinstance(data,dict) or not isinstance(data.get('content'),str):
            raise HermesError('Format du SOUL.md Hermes inattendu.')
        with db.connect() as tx:
            tx.execute('UPDATE agents SET instructions=? WHERE id=?',(data['content'],identifier))
        return data

    @app.get('/api/agents/{identifier}/memory')
    async def memory(identifier: str):
        item=required(db,'agents',identifier)
        return await adapter(required(db,'connections',item['connection_id'])).request('dashboard','GET',
            '/api/memory?profile='+quote(item['profile'],safe=''))

    @app.get('/api/agents/{identifier}/skills')
    async def skills(identifier: str):
        item=required(db,'agents',identifier)
        data=await adapter(required(db,'connections',item['connection_id'])).skills(item['profile'])
        if not isinstance(data,list) or any(not isinstance(s,dict) or not isinstance(s.get('name'),str) for s in data):
            raise HermesError('Format du catalogue de compétences inattendu.')
        with db.connect() as tx:
            tx.execute("UPDATE skill_installations SET status='not_reported',updated_at=? WHERE agent_id=?",(now(),identifier))
            for skill in data:
                name=skill.get('name')
                if not isinstance(name,str): continue
                old=tx.execute('SELECT id FROM skills WHERE connection_id=? AND name=?',(item['connection_id'],name)).fetchone()
                sid=old[0] if old else uid()
                if not old:
                    db.insert('skills',dict(id=sid,connection_id=item['connection_id'],name=name,source=skill.get('provenance'),
                        ref=skill.get('version'),metadata_json=dump(skill),created_at=now(),updated_at=now()),tx)
                else:
                    tx.execute('UPDATE skills SET source=?,ref=?,metadata_json=?,updated_at=? WHERE id=?',
                        (skill.get('provenance'),skill.get('version'),dump(skill),now(),sid))
                tx.execute('INSERT INTO skill_installations (id,skill_id,agent_id,enabled,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT(skill_id,agent_id) DO UPDATE SET enabled=excluded.enabled,status=excluded.status,updated_at=excluded.updated_at',
                    (uid(),sid,identifier,int(skill.get('enabled',True)),'verified',now(),now()))
        return data

    @app.post('/api/skills/custom')
    async def custom_skill(body: CustomSkill):
        agent=required(db,'agents',body.agent_id)
        if agent['archived_at']:
            raise HTTPException(409,'Ce profil est archivé dans Studio.')
        content=skill_markdown(body)
        client=adapter(required(db,'connections',agent['connection_id']))
        existing=await client.skills(agent['profile'])
        if not isinstance(existing,list) or any(not isinstance(s,dict) or not isinstance(s.get('name'),str) for s in existing):
            raise HermesError('Le catalogue ne peut pas être vérifié avant la création.')
        if any(s['name']==body.name for s in existing):
            raise HTTPException(409,'Une compétence porte déjà ce nom dans Hermes. Choisissez un autre nom.')
        details={'name':body.name,'profile':agent['profile'],'category':body.category}
        db.audit('skill.create.intent',body.agent_id,details)
        try:
            await client.create_skill(agent['profile'],body.name,content,body.category)
        except HermesError as exc:
            db.audit('skill.create.unknown' if exc.uncertain else 'skill.create.failed',body.agent_id,details)
            raise
        db.audit('skill.create.accepted',body.agent_id,details)
        warning=None
        try:
            catalog=await skills(body.agent_id)
            saved=await client.skill(agent['profile'],'content',body.name)
            verified=any(s['name']==body.name for s in catalog) and isinstance(saved,dict) and saved.get('content')==content
            if not verified:
                warning='Hermes a confirmé la création, mais la relecture ne correspond pas encore au fichier attendu. Actualisez le catalogue.'
        except HermesError:
            verified=False
            warning='Hermes a confirmé la création. Sa vérification est temporairement indisponible ; actualisez le catalogue avant de réessayer.'
        db.audit('skill.create.verified' if verified else 'skill.create.verification_pending',body.agent_id,details)
        return {'created':True,'verified':verified,'name':body.name,'agent_id':body.agent_id,'warning':warning}

    @app.post('/api/skills/actions')
    async def skill_action(body: SkillAction):
        agent=required(db,'agents',body.agent_id)
        client=adapter(required(db,'connections',agent['connection_id']))
        db.audit('skill.'+body.action+'.intent',body.agent_id,{'identifier':body.identifier})
        result=await client.skill(agent['profile'],body.action,body.identifier,body.enabled)
        db.audit('skill.'+body.action+'.accepted',body.agent_id,{'identifier':body.identifier})
        # Install/uninstall spawn an asynchronous Hermes action. Never report success prematurely.
        return dict(result=result,verification_required=body.action in ('install','uninstall'))

    @app.get('/api/agents/{identifier}/actions/{action_name}')
    async def action_status(identifier: str, action_name: str):
        agent=required(db,'agents',identifier)
        return await adapter(required(db,'connections',agent['connection_id'])).request('dashboard','GET',
            '/api/actions/'+quote(action_name,safe='')+'/status')

    @app.post('/api/projects')
    async def add_project(body: Project):
        data=body.model_dump()
        data.update(id=uid(),path=project_path(body.path),created_at=now(),updated_at=now())
        with db.connect() as tx:
            db.insert('projects',data,tx)
            db.audit('project.create',data['id'],db=tx)
        return data

    @app.post('/api/projects/{identifier}/tasks')
    async def add_task(identifier: str, body: Task):
        project=required(db,'projects',identifier)
        agent=required(db,'agents',body.agent_id)
        if project['archived_at'] or agent['archived_at']:
            raise ValueError('Projet ou agent archivé.')
        data=body.model_dump()
        data.update(id=uid(),project_id=identifier,status='draft',created_at=now(),updated_at=now())
        with db.connect() as tx:
            db.insert('tasks',data,tx)
            db.audit('task.create',data['id'],db=tx)
        return data

    @app.get('/api/projects/{identifier}/tasks')
    async def project_tasks(identifier: str):
        required(db,'projects',identifier)
        return db.rows('SELECT * FROM tasks WHERE project_id=? AND agent_id IS NOT NULL ORDER BY created_at DESC',(identifier,))

    @app.get('/api/tasks/{identifier}/history')
    async def task_history(identifier: str):
        required(db,'tasks',identifier)
        return db.rows('SELECT DISTINCT e.* FROM executions e JOIN attempts a ON a.execution_id=e.id WHERE a.task_id=? ORDER BY e.created_at DESC',(identifier,))

    @app.post('/api/tasks/{identifier}/launch')
    async def launch_task(identifier: str, idempotency_key: str = Header(default='')):
        if auth and not settings.get('hermes',{}).get('enabled'):
            raise HTTPException(409,'Configurez Hermes avant de lancer une exécution.')
        task=required(db,'tasks',identifier)
        return studio.launch(None,[task['project_id']],{},idempotency_key,identifier)

    @app.post('/api/workflows')
    async def add_workflow(body: Workflow):
        return studio.workflow(body)

    @app.put('/api/workflows/{identifier}')
    async def update_workflow(identifier: str, body: Workflow):
        return studio.workflow(body,identifier)

    @app.post('/api/workflows/validate')
    async def validate_workflow(body: Workflow):
        studio.check(body)
        return {'ok':True}

    @app.get('/api/workflows/{identifier}/executions')
    async def workflow_executions(identifier: str):
        required(db,'workflows',identifier)
        return db.rows('SELECT e.*,v.number AS version_number FROM executions e JOIN workflow_versions v ON v.id=e.version_id WHERE v.workflow_id=? ORDER BY e.created_at DESC LIMIT 100',(identifier,))

    @app.post('/api/workflows/{identifier}/duplicate')
    async def duplicate_workflow(identifier: str):
        old=required(db,'workflows',identifier)
        data=json.loads(old['draft_json'])
        data['name']+=' (copie)'
        return studio.workflow(Workflow.model_validate(data))

    @app.post('/api/workflows/{identifier}/publish')
    async def publish(identifier: str):
        return studio.publish(identifier)

    @app.post('/api/versions/{identifier}/launch')
    async def launch_workflow(identifier: str, body: Launch, idempotency_key: str = Header(default='')):
        if auth and not settings.get('hermes',{}).get('enabled'):
            raise HTTPException(409,'Configurez Hermes avant de lancer une exécution.')
        return studio.launch(identifier,body.project_ids,body.parameters,idempotency_key)

    @app.post('/api/workflows/{identifier}/archive')
    async def archive_workflow(identifier: str):
        return await archive('workflows',identifier)

    @app.post('/api/archive/{kind}/{identifier}')
    async def archive(kind: str, identifier: str):
        if kind not in ('agents','projects','workflows'):
            raise HTTPException(404)
        required(db,kind,identifier)
        with db.connect() as tx:
            tx.execute(f'UPDATE {kind} SET archived_at=?,updated_at=? WHERE id=?',(now(),now(),identifier))
            db.audit(kind+'.archive',identifier,db=tx)
        return {'ok':True,'scope':'studio_only'}

    @app.get('/api/executions/{identifier}')
    async def execution_detail(identifier: str):
        item=required(db,'executions',identifier)
        agents=agent_names(db)
        version=db.one('SELECT * FROM workflow_versions WHERE id=?',(item['version_id'],)) if item['version_id'] else None
        snapshot=db.one('SELECT version_json FROM execution_snapshots WHERE execution_id=?',(identifier,))
        if snapshot:
            version=json.loads(snapshot['version_json'])
        return dict(execution=item,definition=json.loads(version['definition_json']) if version else None,version_number=version['number'] if version else None,
            control_tasks=db.rows('SELECT * FROM tasks WHERE execution_id=? AND agent_id IS NULL AND step_key IS NOT NULL',(identifier,)),
            control_approvals=db.rows('SELECT c.*,t.step_key,t.project_id FROM control_approvals c JOIN tasks t ON t.id=c.task_id WHERE c.execution_id=? ORDER BY c.created_at',(identifier,)),
            projects=db.rows('SELECT p.* FROM projects p JOIN execution_projects ep ON ep.project_id=p.id WHERE ep.execution_id=?',(identifier,)),
            attempts=db.rows('SELECT a.*,t.name,t.project_id,t.step_key,g.name AS agent_name FROM attempts a JOIN tasks t ON a.task_id=t.id JOIN agents g ON a.agent_id=g.id WHERE a.execution_id=? ORDER BY a.created_at',(identifier,)),
            runs=db.rows('SELECT r.* FROM hermes_runs r JOIN attempts a ON a.id=r.attempt_id WHERE a.execution_id=?',(identifier,)),
            sessions=db.rows('SELECT DISTINCT s.*,x.attempt_id FROM hermes_sessions s JOIN attempt_sessions x ON x.session_id=s.id JOIN attempts a ON a.id=x.attempt_id WHERE a.execution_id=?',(identifier,)),
            approvals=db.rows('SELECT p.* FROM approvals p JOIN attempts a ON a.id=p.attempt_id WHERE a.execution_id=?',(identifier,)),
            deliverables=db.rows('SELECT d.* FROM deliverables d JOIN attempts a ON a.id=d.attempt_id WHERE a.execution_id=?',(identifier,)),
            questions=[public_question(q,agents) for q in db.rows('SELECT * FROM agent_questions WHERE execution_id=? ORDER BY created_at',(identifier,))],
            live_attempts=[a for a,task in scheduler.streams.items() if not task.done()],
            # Raw Hermes events are filtered here too: rows stored before filtering may contain private traces.
            events=[e for e in map(present_event,db.rows('SELECT * FROM (SELECT * FROM events WHERE execution_id=? ORDER BY seq DESC LIMIT 500) ORDER BY seq',(identifier,))) if e])

    @app.get('/api/executions/{identifier}/events')
    async def execution_events(identifier: str, request: Request, after: int = 0):
        required(db,'executions',identifier)
        try:
            cursor=max(after,int(request.headers.get('last-event-id','0')))
        except ValueError:
            raise HTTPException(400,'Curseur invalide.')
        async def stream():
            nonlocal cursor
            while not await request.is_disconnected():
                for event in db.rows('SELECT * FROM events WHERE execution_id=? AND seq>? ORDER BY seq LIMIT 100',(identifier,cursor)):
                    cursor=event['seq']
                    event=present_event(event)
                    if not event:
                        continue
                    yield f'id: {cursor}\nevent: studio\ndata: {dump(event)}\n\n'
                yield ': keepalive\n\n'
                await asyncio.sleep(2)
        return StreamingResponse(stream(),media_type='text/event-stream',headers={'X-Accel-Buffering':'no'})

    @app.get('/api/sessions/{identifier}/messages')
    async def session_messages(identifier: str):
        session=required(db,'hermes_sessions',identifier)
        return await adapter(required(db,'connections',session['connection_id'])).request('agent','GET',
            '/api/sessions/'+quote(session['remote_id'],safe='')+'/messages',profile=session['profile'])

    @app.post('/api/attempts/{identifier}/control')
    async def control(identifier: str, body: Control):
        attempt=required(db,'attempts',identifier)
        task,agent,project,execution,conn,step=scheduler.context(attempt)
        run=db.one('SELECT * FROM hermes_runs WHERE attempt_id=?',(identifier,))
        if not run:
            raise HTTPException(409,'Aucun run distant connu ; réconciliation requise.')
        payload={}
        if body.action=='steer':
            if not body.input.strip(): raise ValueError('Instruction requise.')
            payload={'input':body.input}
        elif body.action=='approval':
            payload={'choice':body.choice}
            if body.request_id: payload['request_id']=body.request_id
        db.audit('run.'+body.action+'.intent',identifier,{'request_id':body.request_id})
        result=await adapter(conn).control(agent['profile'],run['remote_id'],body.action,payload)
        db.audit('run.'+body.action+'.accepted',identifier)
        if body.action=='stop': scheduler.state(attempt,'stopping')
        if body.action=='approval':
            with db.connect() as tx:
                tx.execute("UPDATE approvals SET status=?,updated_at=? WHERE attempt_id=? AND kind='hermes' AND status='pending' AND (? IS NULL OR remote_request_id=?)",(body.choice,now(),identifier,body.request_id,body.request_id))
        return result

    @app.post('/api/approvals/{identifier}/{choice}')
    async def local_approval(identifier: str, choice: str):
        if choice not in ('once','deny'): raise ValueError('Choix invalide.')
        approval=required(db,'approvals',identifier)
        if approval['kind']!='studio' or approval['status']!='pending':
            raise HTTPException(409,'Validation non disponible.')
        attempt=required(db,'attempts',approval['attempt_id'])
        execution=required(db,'executions',attempt['execution_id'])
        if attempt['status']!='waiting_human' or execution.get('stop_requested_at'):
            raise HTTPException(409,'Cette tentative n’attend plus de validation humaine.')
        with db.connect() as tx:
            tx.execute('UPDATE approvals SET status=?,updated_at=? WHERE id=?',(choice,now(),identifier))
            tx.execute('UPDATE attempts SET status=?,updated_at=? WHERE id=?',('approved' if choice=='once' else 'cancelled',now(),attempt['id']))
            tx.execute('UPDATE tasks SET status=?,updated_at=? WHERE id=?',('queued' if choice=='once' else 'cancelled',now(),attempt['task_id']))
            db.audit('approval.'+choice,identifier,db=tx)
        return {'ok':True}

    @app.post('/api/control-approvals/{identifier}/{choice}')
    async def control_approval(identifier: str, choice: str, body: ControlDecision):
        if choice not in ('approved','rejected'):
            raise ValueError('Choix invalide.')
        approval=required(db,'control_approvals',identifier)
        execution=required(db,'executions',approval['execution_id'])
        if approval['status']!='pending' or execution['stop_requested_at']:
            raise HTTPException(409,'Cette validation n’est plus en attente.')
        task=required(db,'tasks',approval['task_id'])
        output=task['output'] or ''
        if body.answer.strip():
            output=(output+'\n\n## Réponse à la validation\n'+approval['question']+'\n'+body.answer.strip()).strip()
        with db.connect() as tx:
            tx.execute('UPDATE control_approvals SET status=?,answer=?,updated_at=? WHERE id=?',(choice,body.answer.strip() or None,now(),identifier))
            tx.execute("UPDATE tasks SET status='completed',branch=?,output=?,updated_at=? WHERE id=?",(choice,output,now(),task['id']))
            db.audit('control.approval.'+choice,identifier,db=tx)
        return {'ok':True}

    @app.post('/api/executions/{identifier}/stop')
    async def stop_execution(identifier: str):
        required(db,'executions',identifier)
        with db.connect() as tx:
            tx.execute("UPDATE executions SET status='stopping',stop_requested_at=?,updated_at=? WHERE id=?",(now(),now(),identifier))
            tx.execute("UPDATE attempts SET status='cancelled',updated_at=? WHERE execution_id=? AND status IN ('queued','approved','waiting_human','waiting_answer')",(now(),identifier))
            consulted=[dict(q) for q in tx.execute("SELECT * FROM agent_questions WHERE execution_id=? AND status='routing' AND responder_run_id IS NOT NULL",(identifier,))]
            tx.execute("UPDATE agent_questions SET status='cancelled',updated_at=? WHERE execution_id=? AND status IN ('pending_human','routing')",(now(),identifier))
            tx.execute("UPDATE tasks SET status='cancelled',updated_at=? WHERE execution_id=? AND status='waiting_answer'",(now(),identifier))
            tx.execute("UPDATE approvals SET status='cancelled',updated_at=? WHERE kind='studio' AND status='pending' AND attempt_id IN (SELECT id FROM attempts WHERE execution_id=? AND status='cancelled')",(now(),identifier))
            tx.execute("UPDATE tasks SET status='cancelled',updated_at=? WHERE execution_id=? AND agent_id IS NULL AND step_key IS NOT NULL AND status IN ('queued','waiting_human')",(now(),identifier))
            tx.execute("UPDATE control_approvals SET status='cancelled',updated_at=? WHERE execution_id=? AND status='pending'",(now(),identifier))
            db.audit('execution.stop.intent',identifier,db=tx)
        failures=[]
        for question in consulted:
            responder=db.one('SELECT * FROM agents WHERE id=?',(question['responder_agent_id'],))
            try: await adapter(required(db,'connections',responder['connection_id'])).control(responder['profile'],question['responder_run_id'],'stop',{})
            except (HermesError,HTTPException) as exc: failures.append(str(exc))
        for attempt in db.rows('SELECT * FROM attempts WHERE execution_id=?',(identifier,)):
            if attempt['status'] not in TERMINAL:
                try: await control(attempt['id'],Control(action='stop'))
                except (HermesError,HTTPException) as exc: failures.append(str(exc))
        scheduler.aggregate()
        return {'ok':not failures,'errors':failures}

    @app.post('/api/attempts/{identifier}/retry')
    async def retry(identifier: str):
        if auth and not settings.get('hermes',{}).get('enabled'):
            raise HTTPException(409,'Configurez Hermes avant de lancer une exécution.')
        attempt=required(db,'attempts',identifier)
        task,agent,project,execution,conn,step=scheduler.context(attempt)
        if agent['archived_at'] or db.one('SELECT 1 FROM execution_snapshots WHERE execution_id=?',(execution['id'],)) or db.one('SELECT 1 FROM workflow_versions v JOIN workflows w ON w.id=v.workflow_id WHERE v.id=? AND w.archived_at IS NOT NULL',(execution['version_id'],)):
            raise HTTPException(409,'Agent ou workflow indisponible.')
        latest=db.one('SELECT MAX(number) AS n FROM attempts WHERE task_id=?',(task['id'],))['n']
        if attempt['status'] not in ('failed','interrupted','cancelled') or latest!=attempt['number']:
            raise HTTPException(409,'Seule la dernière tentative terminée peut être relancée. Les issues inconnues exigent une réconciliation.')
        # Continuations after an answered question resume the same try: they are not counted.
        tries=db.one('SELECT COUNT(*) AS n FROM attempts WHERE task_id=? AND question_id IS NULL',(task['id'],))['n']
        if tries>=step.get('max_attempts',5):
            raise HTTPException(409,'Limite de tentatives atteinte dans cette version.')
        with db.connect() as tx:
            result=studio.add_attempt(tx,task,execution['id'])
            tx.execute("UPDATE executions SET status='queued',stop_requested_at=NULL,updated_at=? WHERE id=?",(now(),execution['id']))
            tx.execute("UPDATE tasks SET status='queued',updated_at=? WHERE id=?",(now(),task['id']))
            # Only tasks blocked by prerequisites are eligible for re-evaluation.
            tx.execute("UPDATE attempts SET status='queued',updated_at=? WHERE execution_id=? AND status='blocked'",(now(),execution['id']))
            tx.execute("UPDATE tasks SET status='queued',updated_at=? WHERE execution_id=? AND status='blocked'",(now(),execution['id']))
            # A control step is re-evaluated from what its prerequisites produce after the retry.
            tx.execute("UPDATE tasks SET status='queued',error=NULL,updated_at=? WHERE execution_id=? AND agent_id IS NULL AND step_key IS NOT NULL AND status IN ('cancelled','failed')",(now(),execution['id']))
            db.audit('attempt.retry',result['id'],db=tx)
        return result

    @app.get('/api/audit')
    async def audit():
        return db.rows('SELECT * FROM audit ORDER BY created_at DESC LIMIT 200')

    app.mount('/assets',StaticFiles(directory=ROOT/'static'),name='static')

    @app.get('/')
    async def index():
        return FileResponse(ROOT/'static'/'index.html')

    @app.get('/editor')
    async def editor():
        page=ROOT/'static'/'editor'/'index.html'
        if not page.exists():
            raise HTTPException(503,'Éditeur non compilé : exécuter npm ci puis npm run build dans frontend/.')
        return FileResponse(page)

    return app
