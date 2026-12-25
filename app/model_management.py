"""Profile-scoped model configuration through the installed Hermes 0.21.5 APIs."""
import asyncio
import json
import logging
import re
from collections import deque
from datetime import datetime, timezone
from urllib.parse import quote
from fastapi import HTTPException
from pydantic import Field, SecretStr
from app.models import Model
from app.db import uid, now, dump
from app.hermes import HermesError
from app.inventory import profiles_list
from app.service import required
from app.activity import public_event, parse_question, QUESTION_PROTOCOL
from app import questions as agent_questions

logger = logging.getLogger('uvicorn.error.studio.hermes')

PROFILE = r'^[a-zA-Z0-9_-]{1,80}$'
PROBES = {'openai':'OPENAI_API_KEY','openrouter':'OPENROUTER_API_KEY',
          'xai':'XAI_API_KEY','gemini':'GEMINI_API_KEY'}
ACTIVE_TESTS = ('submitting','unknown','running','queued','started','waiting_for_approval','stopping','disconnected')
TERMINAL_TESTS = ('completed','failed','cancelled','interrupted')
ACTIVITY_LIMIT = 200
GAP = 'Flux en direct interrompu : les événements manquants ne sont pas rejouables. L’état reste suivi par l’API Hermes.'

def watch_agent_test(db, scheduler, c, test, remote_id, resumed=False):
    """Keeps the public activity of an agent test; Hermes' event queue is consumed once."""
    test_id = test['id']
    if test_id in scheduler.watched:
        return  # Never reconnect to a destructive queue from this process.
    scheduler.watched.add(test_id)
    activity = deque(json.loads(test.get('activity_json') or '[]'), maxlen=ACTIVITY_LIMIT)

    def append(entry):
        activity.append(entry)
        with db.connect() as tx:
            tx.execute('UPDATE model_tests SET activity_json=? WHERE id=?',(dump(list(activity)),test_id))

    def gap(message=GAP):
        append({'kind':'events.gap','at':now(),'message':message})

    async def capture():
        ended = False
        try:
            if resumed:
                gap('Agent Studio a repris le suivi : les événements émis pendant l’interruption ne sont pas rejouables.')
            if not hasattr(c,'events'):
                gap()
                return
            async for event in c.events(test['profile'],remote_id):
                entry = public_event(event)
                if entry:
                    ended = ended or entry['kind'].startswith('run.')
                    append(entry)
            if not ended:
                gap()
        except HermesError:
            gap()
        finally:
            scheduler.streams.pop(test_id,None)

    scheduler.streams[test_id] = asyncio.create_task(capture())

class Selection(Model):
    profile: str = Field(default='default',pattern=PROFILE)
    provider: str = Field(min_length=1,max_length=100,pattern=r'^[a-zA-Z0-9_.:-]+$')
    model: str = Field(min_length=1,max_length=250,pattern=r'^\S+$')
    confirm_expensive_model: bool = False

class AgentTestInput(Model):
    input: str = Field(min_length=1,max_length=50000)

class Credential(Model):
    profile: str = Field(default='default',pattern=PROFILE)
    provider: str = Field(min_length=1,max_length=100,pattern=r'^[a-zA-Z0-9_.:-]+$')
    api_key: SecretStr = Field(min_length=1,max_length=20000)
    label: str = Field(default='',max_length=100)

def runtime_identity(snapshot):
    """Only Hermes' served runtime is evidence; top-level model may be an alias."""
    usage=snapshot.get('usage')
    runtime = snapshot.get('runtime') or (usage.get('runtime') if isinstance(usage,dict) else {}) or {}
    if not isinstance(runtime,dict):
        return {}
    return {k:v for k in ('provider','model','route_source','model_lock')
            if isinstance((v:=runtime.get(k)),str) and len(v)<=250}

def record_runtime(tx, table, identifier, snapshot):
    runtime=runtime_identity(snapshot)
    if runtime.get('model'):
        tx.execute(f'UPDATE {table} SET actual_model=?,actual_provider=?,model_runtime_json=? WHERE id=?',
            (runtime['model'],runtime.get('provider'),dump(runtime),identifier))

def diagnosis(snapshot):
    # Classify without returning arbitrary provider errors (which can contain secrets).
    error=str(snapshot.get('error') or '').lower()
    if any(term in error for term in ('context length', 'context window', 'context_length', 'num_ctx')):
        return 'Hermes signale une erreur de contexte. Vérifier la fenêtre réelle servie par Ollama et la configuration du profil.'
    if any(term in error for term in ('timed out', 'timeout', 'deadline exceeded')):
        return 'Délai dépassé dans Hermes ou chez le fournisseur du modèle.'
    if any(term in error for term in ('connection refused', 'failed to connect', 'connecterror', 'name resolution')):
        return 'Hermes ne parvient pas à joindre le fournisseur du modèle.'
    if any(term in error for term in ('out of memory', 'insufficient memory', 'more system memory')):
        return 'Le fournisseur signale un manque de mémoire pour charger ou exécuter le modèle.'
    if 'not supported' in error and 'chatgpt account' in error:
        return 'Ce modèle n’est pas pris en charge par Codex avec ce compte ChatGPT. Choisir un autre modèle et tester son accès.'
    if 'model' in error and any(t in error for t in ('not supported','unsupported model')):
        return 'Ce modèle n’est pas pris en charge par ce fournisseur ou ce compte. Choisir un autre modèle et tester son accès.'
    if any(t in error for t in ('401','unauthorized','expired','invalid_api_key','authentication')):
        return 'Authentification refusée ou expirée ; reconnecter le fournisseur.'
    if any(t in error for t in ('model_not_found','not found','404','does not exist','unavailable model')):
        return 'Modèle indisponible pour cette connexion fournisseur.'
    return 'La tentative a échoué dans Hermes. Vérifier les accès, quotas et la disponibilité du modèle.'

async def catalog(client, profile, refresh=False, include_unconfigured=False):
    try:
        data=await client.request('dashboard','GET','/api/model/options?profile='+quote(profile,safe='')+
            '&refresh='+str(refresh).lower()+'&include_unconfigured='+str(include_unconfigured).lower())
    except HermesError as exc:
        if exc.status == 404:
            try:
                profiles=profiles_list(await client.profiles())
            except HermesError:
                raise exc
            if not any(p['name']==profile for p in profiles):
                raise HermesError(
                    f'Le profil « {profile} » n’existe pas dans Hermes. Pour le créer, cochez '
                    '« Créer le profil distant via le dashboard ». Pour associer un profil existant, '
                    'saisissez son nom exact.',404) from exc
        raise
    if not isinstance(data,dict) or not isinstance(data.get('providers'),list):
        raise HermesError('Catalogue de modèles Hermes invalide.')
    providers=[]
    for row in data['providers']:
        if not isinstance(row,dict) or not isinstance(row.get('slug'),str):
            continue
        providers.append({k:row[k] for k in ('slug','name','models','source','authenticated','warning','auth_type') if k in row})
    return {'providers':providers,'model':data.get('model'),'provider':data.get('provider'),'profile':profile}

def ensure_selection(data, provider, model):
    row=next((p for p in data['providers'] if p['slug']==provider),None)
    if not row or not row.get('authenticated'):
        raise HermesError('Fournisseur non connecté ou authentification indisponible.',409)
    if model not in row.get('models',[]):
        raise HermesError('Modèle absent du catalogue Hermes pour ce fournisseur. Actualiser les modèles.',409)
    return row

def expiration(value):
    if not value:
        return False
    try:
        stamp=float(value)
        if stamp>1e12: stamp/=1000
        return stamp < datetime.now(timezone.utc).timestamp()
    except (TypeError,ValueError):
        try:
            date=datetime.fromisoformat(str(value).replace('Z','+00:00'))
            return date.replace(tzinfo=date.tzinfo or timezone.utc)<datetime.now(timezone.utc)
        except ValueError:
            return False

def completed_test_diagnostic(test, provider, model):
    if test.get('agent_id'):
        return None
    if not model:
        return 'Test terminé, mais Hermes n’a pas communiqué le modèle effectif. La sélection n’est pas confirmée.'
    requested_provider = test['requested_provider']
    if model == test['requested_model']:
        if provider == requested_provider:
            return None
        if provider == 'custom' and requested_provider.startswith('custom:'):
            return 'Le modèle demandé a répondu. Hermes a déclaré le fournisseur « custom » sans préciser son alias. Le point de terminaison exact reste indéterminé.'
        if not provider:
            return 'Le modèle demandé a répondu. Hermes n’a pas communiqué le fournisseur effectif.'
    return 'Hermes a utilisé un modèle ou un fournisseur différent (routage ou repli). Ce test ne confirme pas l’accès à la sélection demandée.'

async def reconcile_model_test(db, adapter, test, refresh_failure=False):
    if test['status'] == 'completed':
        return {**test, 'diagnostic': completed_test_diagnostic(test, test['actual_provider'], test['actual_model'])}
    if refresh_failure and test['status']=='failed' and test['remote_id']:
        # Reclassify an existing failure from its retained remote status, never resubmit.
        try:
            c=adapter(required(db,'connections',test['connection_id']))
            snapshot=await c.status(test['profile'],test['remote_id'])
            if snapshot.get('status')=='failed':
                with db.connect() as tx:
                    tx.execute('UPDATE model_tests SET diagnostic=?,updated_at=? WHERE id=?',(diagnosis(snapshot),now(),test['id']))
                    record_runtime(tx,'model_tests',test['id'],snapshot)
        except HermesError:
            pass  # A missing remote record must not erase a known terminal outcome.
        return required(db,'model_tests',test['id'])
    if test['remote_id'] and test['status'] in ACTIVE_TESTS:
        try:
            c=adapter(required(db,'connections',test['connection_id']))
            snapshot=await c.status(test['profile'],test['remote_id'])
            status=snapshot.get('status')
            if status not in (*ACTIVE_TESTS,*TERMINAL_TESTS): status='unknown'
            diagnostic=diagnosis(snapshot) if status=='failed' else None
            runtime=runtime_identity(snapshot)
            if status == 'failed':
                logger.warning(
                    'hermes.model_test.failed test_id=%s run_id=%r profile=%s provider=%r model=%r diagnostic=%s',
                    test['id'], test['remote_id'], test['profile'], test['requested_provider'],
                    test['requested_model'], diagnostic,
                )
            if status=='completed':
                diagnostic=completed_test_diagnostic(test, runtime.get('provider'), runtime.get('model'))
            with db.connect() as tx:
                tx.execute('UPDATE model_tests SET status=?,diagnostic=?,updated_at=? WHERE id=?',
                    (status,diagnostic,now(),test['id']))
                record_runtime(tx,'model_tests',test['id'],snapshot)
                if test.get('agent_id') and isinstance(snapshot.get('session_id'),str):
                    tx.execute('UPDATE model_tests SET session_id=? WHERE id=?',(snapshot['session_id'],test['id']))
                if test.get('agent_id') and status in TERMINAL_TESTS:
                    output = snapshot.get('output')
                    if output is not None:
                        tx.execute('UPDATE model_tests SET output=? WHERE id=?',
                            (output if isinstance(output,str) else dump(output),test['id']))
                    parsed = parse_question(output) if status=='completed' else None
                    agent = tx.execute('SELECT * FROM agents WHERE id=?',(test['agent_id'],)).fetchone() if parsed else None
                    if parsed and agent:
                        # Neither active nor terminal: the profile is free while the person answers.
                        agent_questions.create(db,tx,scope='test',agent=dict(agent),remote_run_id=test['remote_id'],
                            session_id=snapshot.get('session_id') or test.get('session_id') or test['remote_id'],
                            parsed=parsed,test_id=test['id'])
                        tx.execute("UPDATE model_tests SET status='question' WHERE id=?",(test['id'],))
            if status == 'completed':
                logger.info(
                    'hermes.model_test.completed test_id=%s run_id=%r profile=%s requested_provider=%r requested_model=%r actual_provider=%r actual_model=%r diagnostic=%s',
                    test['id'], test['remote_id'], test['profile'], test['requested_provider'],
                    test['requested_model'], runtime.get('provider'), runtime.get('model'), diagnostic,
                )
        except HermesError as exc:
            with db.connect() as tx:
                tx.execute('UPDATE model_tests SET status=?,diagnostic=?,updated_at=? WHERE id=?',('disconnected',str(exc),now(),test['id']))
    return required(db,'model_tests',test['id'])

def install_model_routes(app, db, adapter, scheduler):
    def client(identifier):
        return adapter(required(db,'connections',identifier))

    @app.get('/api/connections/{identifier}/model-catalog')
    async def get_catalog(identifier: str, profile: str='default', refresh: bool=False):
        if not re.fullmatch(PROFILE,profile): raise HTTPException(422,'Profil invalide.')
        result=await catalog(client(identifier),profile,refresh,True)
        auth=await providers(identifier,profile)
        result['auth_warnings']=[p['name']+' : authentification expirée'+(' ; renouvellement possible par Hermes, accès à tester.' if p['has_refresh_token'] else ' ; reconnexion nécessaire.')
            for p in auth['oauth'] if p['expired']]
        result['tests']=db.rows('SELECT * FROM model_tests WHERE connection_id=? AND profile=? AND agent_id IS NULL ORDER BY created_at DESC LIMIT 10',(identifier,profile))
        async def refresh_diagnostic(test):
            if test['status']=='completed':
                return await reconcile_model_test(db,adapter,test)
            if test['status']=='failed' and (test.get('diagnostic') or '').startswith('La tentative a échoué dans Hermes.'):
                return await reconcile_model_test(db,adapter,test,refresh_failure=True)
            return test
        result['tests']=await asyncio.gather(*(refresh_diagnostic(test) for test in result['tests']))
        return result

    @app.put('/api/connections/{identifier}/model')
    async def set_model(identifier: str, body: Selection):
        c=client(identifier)
        ensure_selection(await catalog(c,body.profile),body.provider,body.model)
        db.audit('model.set.intent',identifier,body.model_dump())
        result=await c.request('dashboard','POST','/api/model/set',
            {'scope':'main',**body.model_dump()})
        if result.get('confirm_required'):
            return {'ok':False,'confirm_required':True,'message':'Hermes demande confirmation : ce modèle peut entraîner un coût élevé.'}
        if result.get('ok') is not True:
            raise HermesError('Hermes n’a pas confirmé la configuration du modèle.')
        provider,model=result.get('provider'),result.get('model')
        if not isinstance(provider,str) or not provider or not isinstance(model,str) or not model:
            raise HermesError('Configuration acceptée, mais référence enregistrée non confirmée. Recharger le catalogue avant de réessayer.',502,True)
        # Clear legacy local overrides on EVERY alias of this native profile.
        with db.connect() as tx:
            for a in tx.execute('SELECT * FROM agents WHERE connection_id=? AND profile=?',(identifier,body.profile)).fetchall():
                metadata=json.loads(a['hermes_metadata_json']); metadata.update(model=model,provider=provider)
                tx.execute('UPDATE agents SET model=\'\',hermes_metadata_json=?,hermes_synced_at=?,updated_at=? WHERE id=?',(dump(metadata),now(),now(),a['id']))
            db.audit('model.set',identifier,{'profile':body.profile,'provider':provider,'model':model},tx)
        return {'ok':True,'provider':provider,'model':model,'message':'Modèle enregistré dans Hermes pour les nouvelles tentatives : '+provider+' / '+model+'.'}

    async def submit_test(identifier, profile, payload, agent_id=None, shown_input=None, parent=None, question=None, locked=False):
        c=client(identifier)
        await c.verify_profile(profile)
        if not locked:
            async with scheduler.lock:
                return await submit_test(identifier,profile,payload,agent_id,shown_input,parent,question,True)
        model, provider = payload.get('model',''), payload.get('provider','')
        event = 'agent.test' if agent_id else 'model.test'
        if not question:
            if scheduler.profile_busy(identifier,profile): raise HTTPException(409,'Ce profil a déjà une tentative ou un test actif. Terminer ou arrêter cette activité avant le test.')
            if scheduler.active_count()>=scheduler.limit: raise HTTPException(409,'La limite d’exécutions simultanées est atteinte.')
        test=db.insert('model_tests',dict(id=uid(),connection_id=identifier,profile=profile,agent_id=agent_id,
            requested_model=model,requested_provider=provider,status='submitting',input=shown_input,
            session_id=payload.get('session_id'),parent_id=parent['id'] if parent else None,
            root_id=(parent['root_id'] or parent['id']) if parent else None,question_id=question['id'] if question else None,
            created_at=now(),updated_at=now()))
        db.audit(event+'.intent',test['id'],{'profile':profile,'model':model,'provider':provider,'agent_id':agent_id,
            'question_id':question['id'] if question else None})
        # Double sends are stopped before this point (single claim of the question); the key covers transport retries.
        key='question-answer-'+question['id']+'-'+test['id'] if question else event.replace('.','-')+'-'+test['id']
        try:
            result=await c.submit(profile,payload,key)
            if not isinstance(result.get('run_id'),str): raise HermesError('Résultat de test inconnu.',502,True)
            logger.info(
                'hermes.%s.submitted test_id=%s run_id=%r profile=%s provider=%r model=%r',
                event.replace('.','_'), test['id'], result['run_id'], profile, provider, model,
            )
            with db.connect() as tx:
                tx.execute('UPDATE model_tests SET remote_id=?,status=?,updated_at=? WHERE id=?',(result['run_id'],'running',now(),test['id']))
                record_runtime(tx,'model_tests',test['id'],result)
            if agent_id:
                watch_agent_test(db,scheduler,c,required(db,'model_tests',test['id']),result['run_id'])
        except HermesError as exc:
            with db.connect() as tx:
                tx.execute('UPDATE model_tests SET status=?,diagnostic=?,updated_at=? WHERE id=?',('unknown' if exc.uncertain else 'failed',str(exc),now(),test['id']))
        return required(db,'model_tests',test['id'])

    @app.post('/api/connections/{identifier}/model-tests')
    async def test_model(identifier: str, body: Selection):
        ensure_selection(await catalog(client(identifier),body.profile),body.provider,body.model)
        return await submit_test(identifier,body.profile,{'model':body.model,'provider':body.provider,
            'input':'Test de connexion au modèle. Réponds uniquement OK, sans appeler aucun outil et sans modifier aucun fichier.'})

    @app.get('/api/agents/{identifier}/tests')
    async def agent_tests(identifier: str):
        """Each test with its continuations (answers to its questions), oldest step first."""
        required(db,'agents',identifier)
        async with scheduler.lock:
            for test in db.rows('SELECT * FROM model_tests WHERE agent_id=? AND status IN ('+','.join('?' for _ in ACTIVE_TESTS)+')',(identifier,*ACTIVE_TESTS)):
                await reconcile_model_test(db,adapter,test)
            roots = db.rows('SELECT * FROM model_tests WHERE agent_id=? AND parent_id IS NULL ORDER BY created_at DESC LIMIT 10',(identifier,))
            agents = agent_questions.names(db)
            result = []
            for root in roots:
                chain = [root,*db.rows('SELECT * FROM model_tests WHERE root_id=? ORDER BY created_at',(root['id'],))]
                asked = {q['test_id']:q for q in db.rows('SELECT * FROM agent_questions WHERE test_id IN ('+','.join('?' for _ in chain)+')',
                                                        tuple(t['id'] for t in chain))}
                steps = []
                for test in chain:
                    activity = json.loads(test.pop('activity_json'))
                    steps.append({**test,'activity':activity,'stream_active':test['id'] in scheduler.streams,
                                  'question':agent_questions.public(asked[test['id']],agents) if test['id'] in asked else None})
                last = steps[-1]
                result.append({**steps[0],'status':last['status'],'latest_id':last['id'],'steps':steps})
            return result

    @app.post('/api/agents/{identifier}/tests')
    async def test_agent(identifier: str, body: AgentTestInput):
        agent=required(db,'agents',identifier)
        if agent.get('archived_at'):
            raise HTTPException(409,'Cet agent est archivé.')
        if not body.input.strip():
            raise HTTPException(422,'Saisissez des informations en entrée.')
        # The convention lets the agent ask a question; the person's input is kept apart for the history.
        return await submit_test(agent['connection_id'],agent['profile'],{'input':body.input+'\n\n'+QUESTION_PROTOCOL},
            agent['id'],shown_input=body.input)

    @app.delete('/api/connections/{identifier}/model-tests')
    async def clear_model_tests(identifier: str, profile: str='default'):
        if not re.fullmatch(PROFILE,profile): raise HTTPException(422,'Profil invalide.')
        required(db,'connections',identifier)
        async with scheduler.lock:
            with db.connect() as tx:
                deleted = tx.execute(
                    'DELETE FROM model_tests WHERE connection_id=? AND profile=? AND agent_id IS NULL AND status IN (?,?,?,?)',
                    (identifier,profile,*TERMINAL_TESTS),
                ).rowcount
                if deleted:
                    db.audit('model.test.clear',identifier,{'profile':profile,'deleted':deleted},tx)
        return {'deleted':deleted}

    @app.get('/api/model-tests/{identifier}')
    async def get_test(identifier: str):
        async with scheduler.lock:
            return await reconcile_model_test(db,adapter,required(db,'model_tests',identifier),refresh_failure=True)

    @app.post('/api/model-tests/{identifier}/stop')
    async def stop_test(identifier: str):
        test=required(db,'model_tests',identifier)
        if not test['remote_id']: raise HTTPException(409,'Issue inconnue : aucun identifiant distant disponible. Vérifier Hermes avant de relancer.')
        if test['status'] not in ACTIVE_TESTS: return test
        await client(test['connection_id']).control(test['profile'],test['remote_id'],'stop',{})
        with db.connect() as tx:
            tx.execute('UPDATE model_tests SET status=?,updated_at=? WHERE id=? AND status NOT IN (?,?,?,?)',
                ('stopping',now(),identifier,*TERMINAL_TESTS))
        return required(db,'model_tests',identifier)

    @app.get('/api/connections/{identifier}/providers')
    async def providers(identifier: str, profile: str='default'):
        if not re.fullmatch(PROFILE,profile): raise HTTPException(422,'Profil invalide.')
        c=client(identifier)
        oauth,pool=await asyncio.gather(c.request('dashboard','GET','/api/providers/oauth?profile='+quote(profile,safe='')),
            c.request('dashboard','GET','/api/credentials/pool?profile='+quote(profile,safe='')))
        result=[]
        for p in oauth.get('providers',[]):
            s=p.get('status') or {}
            result.append({**{k:p[k] for k in ('id','name','flow','cli_command','disconnectable') if k in p},
                'logged_in':bool(s.get('logged_in')),'expires_at':s.get('expires_at'),
                'expired':expiration(s.get('expires_at')),'has_refresh_token':bool(s.get('has_refresh_token')),
                'status_error':bool(s.get('error'))})
        entries=[{'provider':p['provider'],'entries':[{k:e[k] for k in ('index','label','last_status','auth_type') if k in e} for e in p.get('entries',[])]} for p in pool.get('providers',[])]
        return {'oauth':result,'credentials':entries}

    @app.post('/api/connections/{identifier}/credentials/{action}')
    async def credential(identifier: str, action: str, body: Credential):
        if action not in ('test','save'): raise HTTPException(404,'Action inconnue.')
        c=client(identifier)
        data=await catalog(c,body.profile,include_unconfigured=True)
        if body.provider not in [p['slug'] for p in data['providers']]: raise HTTPException(422,'Fournisseur absent du catalogue Hermes.')
        key=body.api_key.get_secret_value()
        if action=='test':
            if body.provider not in PROBES:
                return {'ok':False,'reachable':False,'message':'Hermes ne propose pas de sonde de clé pour ce fournisseur. Utiliser un test du modèle après connexion.'}
            result=await c.request('dashboard','POST','/api/providers/validate',{'key':PROBES[body.provider],'value':key,'profile':body.profile})
            return {'ok':result.get('ok') is True,'reachable':result.get('reachable') is True,
                'message':('Clé acceptée par le fournisseur.' if result.get('ok') and result.get('reachable') else
                    'Authentification refusée ou expirée.' if result.get('reachable') else 'Sonde non concluante ; accès au modèle non confirmé.')}
        db.audit('provider.credential.add.intent',identifier,{'profile':body.profile,'provider':body.provider})
        result=await c.request('dashboard','POST','/api/credentials/pool?profile='+quote(body.profile,safe=''),{'provider':body.provider,'api_key':key,'label':body.label})
        if result.get('ok') is not True: raise HermesError('Hermes n’a pas confirmé l’enregistrement de la clé.')
        db.audit('provider.credential.add',identifier,{'profile':body.profile,'provider':body.provider})
        return {'ok':True}

    @app.delete('/api/connections/{identifier}/credentials/{provider}/{index}')
    async def remove_credential(identifier: str, provider: str, index: int, profile: str='default'):
        if index<1 or not re.fullmatch(PROFILE,profile): raise HTTPException(422,'Référence invalide.')
        await client(identifier).request('dashboard','DELETE','/api/credentials/pool/'+quote(provider,safe='')+'/'+str(index)+'?profile='+quote(profile,safe=''))
        db.audit('provider.credential.remove',identifier,{'profile':profile,'provider':provider,'index':index})
        return {'ok':True}

    @app.post('/api/connections/{identifier}/oauth/{provider}/start')
    async def oauth_start(identifier: str, provider: str, profile: str='default'):
        if not re.fullmatch(PROFILE,profile): raise HTTPException(422,'Profil invalide.')
        available=await providers(identifier,profile)
        p=next((p for p in available['oauth'] if p['id']==provider),{})
        if p.get('flow')!='device_code': raise HTTPException(409,'Cette connexion nécessite la commande officielle Hermes affichée.')
        result=await client(identifier).request('dashboard','POST','/api/providers/oauth/'+quote(provider,safe='')+'/start?profile='+quote(profile,safe=''))
        db.audit('provider.oauth.start',identifier,{'profile':profile,'provider':provider})
        return {k:result[k] for k in ('session_id','status','user_code','verification_uri','verification_uri_complete','verification_url','expires_at','expires_in','interval') if k in result}

    @app.get('/api/connections/{identifier}/oauth/{provider}/poll/{session}')
    async def oauth_poll(identifier: str, provider: str, session: str, profile: str='default'):
        if not re.fullmatch(PROFILE,profile): raise HTTPException(422,'Profil invalide.')
        result=await client(identifier).request('dashboard','GET','/api/providers/oauth/'+quote(provider,safe='')+'/poll/'+quote(session,safe='')+'?profile='+quote(profile,safe=''))
        return {k:result[k] for k in ('session_id','status','expires_at','retryable','retry_after') if k in result}

    @app.delete('/api/connections/{identifier}/oauth-sessions/{session}')
    async def oauth_cancel(identifier: str, session: str, profile: str='default'):
        if not re.fullmatch(PROFILE,profile): raise HTTPException(422,'Profil invalide.')
        await client(identifier).request('dashboard','DELETE','/api/providers/oauth/sessions/'+quote(session,safe='')+'?profile='+quote(profile,safe=''))
        return {'ok':True}

    @app.delete('/api/connections/{identifier}/oauth/{provider}')
    async def oauth_disconnect(identifier: str, provider: str, profile: str='default'):
        if not re.fullmatch(PROFILE,profile): raise HTTPException(422,'Profil invalide.')
        result=await client(identifier).request('dashboard','DELETE','/api/providers/oauth/'+quote(provider,safe='')+'?profile='+quote(profile,safe=''))
        if result.get('ok') is not True: raise HermesError('Hermes n’a pas confirmé la déconnexion du fournisseur.')
        db.audit('provider.oauth.disconnect',identifier,{'profile':profile,'provider':provider})
        return {'ok':True}

    return submit_test
