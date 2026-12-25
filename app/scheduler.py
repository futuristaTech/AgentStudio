"""One persistent scheduler, no Kanban dispatch. Unknown outcomes retain locks."""
import asyncio
import hashlib
import json
import os
from datetime import datetime, timezone
from pathlib import PurePosixPath
from app.db import now, uid, dump
from app.hermes import Hermes, HermesError
from app.service import required, Studio
from app.model_management import catalog, ensure_selection, record_runtime, reconcile_model_test, diagnosis, ACTIVE_TESTS, watch_agent_test
from app.activity import public_event, parse_question, consultation_prompt, excerpt, QUESTION_PROTOCOL
from app import questions as agent_questions
from app.assistant import reconcile_job, ACTIVE_JOBS
from app.workflow_prompts import RUNTIME_GUIDANCE

# 'answered': the attempt ended on a question; a linked attempt continues in the same session.
TERMINAL = {'completed','failed','cancelled','interrupted','blocked','skipped','answered'}
CONSULTING = ('submitting','running')
CONSULTATION_TIMEOUT = 900
BUSY = {'submitting','unknown','running','queued_remote','waiting_for_approval','stopping','disconnected'}

class Scheduler:
    def __init__(self, db, adapter=Hermes):
        self.db, self.adapter = db, adapter
        self.limit = int(os.getenv('STUDIO_PARALLELISM','3'))
        self.lock = asyncio.Lock()
        self.streams = {}
        # Streams opened by this process: a destructive Hermes queue is never reopened after a failure.
        self.watched = set()
        self.studio = Studio(db)

    def context(self, attempt):
        task = required(self.db,'tasks',attempt['task_id'])
        agent = required(self.db,'agents',attempt['agent_id'])
        project = required(self.db,'projects',task['project_id'])
        execution = required(self.db,'executions',attempt['execution_id'])
        conn = required(self.db,'connections',agent['connection_id'])
        version = required(self.db,'workflow_versions',execution['version_id']) if execution['version_id'] else None
        definition = json.loads(version['definition_json']) if version else {}
        step = next((s for s in definition.get('steps',[]) if s['id']==task['step_key']),{})
        return task,agent,project,execution,conn,step

    def state(self, attempt, status, error=None):
        with self.db.connect() as tx:
            tx.execute('UPDATE attempts SET status=?,error=?,updated_at=? WHERE id=?',(status,error,now(),attempt['id']))
            tx.execute('UPDATE tasks SET status=?,updated_at=? WHERE id=?',(status,now(),attempt['task_id']))

    def active_jobs(self):
        return self.db.rows('SELECT * FROM assistant_jobs WHERE status IN ('+','.join('?' for _ in ACTIVE_JOBS)+')',ACTIVE_JOBS)

    def consultations(self):
        """Responder agents currently consulted for a question: they occupy their profile."""
        return self.db.rows("SELECT q.id,g.connection_id,g.profile FROM agent_questions q JOIN agents g ON g.id=q.responder_agent_id "
                            "WHERE q.status='routing' AND q.responder_status IN ('submitting','running')")

    def active_count(self):
        attempts=self.db.one("SELECT COUNT(*) AS n FROM attempts WHERE status IN ('submitting','unknown','running','queued_remote','waiting_for_approval','stopping','disconnected')")['n']
        tests=self.db.one('SELECT COUNT(*) AS n FROM model_tests WHERE status IN ('+','.join('?' for _ in ACTIVE_TESTS)+')',ACTIVE_TESTS)['n']
        return attempts+tests+len(self.active_jobs())+len(self.consultations())

    def profile_busy(self, connection, profile):
        attempt=self.db.one("SELECT 1 FROM attempts a JOIN agents g ON g.id=a.agent_id WHERE g.connection_id=? AND g.profile=? AND a.status IN ('submitting','unknown','running','queued_remote','waiting_for_approval','stopping','disconnected')",(connection,profile))
        test=self.db.one('SELECT 1 FROM model_tests WHERE connection_id=? AND profile=? AND status IN ('+','.join('?' for _ in ACTIVE_TESTS)+')',(connection,profile,*ACTIVE_TESTS))
        others=self.active_jobs()+self.consultations()
        return bool(attempt or test or any(j['connection_id']==connection and j['profile']==profile for j in others))

    def links(self, execution, project, step):
        """State of a step's incoming links: ready, wait, blocked or skipped (no link was taken)."""
        dependencies=step.get('dependencies',[])
        if not dependencies:
            return 'ready'
        taken=waiting=False
        for dep in dependencies:
            prerequisite=self.db.one('SELECT status,branch FROM tasks WHERE execution_id=? AND project_id=? AND step_key=?',(execution,project,dep))
            if not prerequisite or prerequisite['status'] in ('failed','blocked','cancelled','interrupted'):
                return 'blocked'
            if prerequisite['status']=='skipped':
                continue
            if prerequisite['status']!='completed':
                waiting=True
            elif step.get('branches',{}).get(dep) in (None,prerequisite['branch']):
                taken=True
        return 'wait' if waiting else 'ready' if taken else 'skipped'

    def received(self, execution, project, step):
        """Text of the links actually taken: the input of a control step."""
        parts=[]
        for dep in step.get('dependencies',[]):
            task=self.db.one('SELECT * FROM tasks WHERE execution_id=? AND project_id=? AND step_key=?',(execution,project,dep))
            if not task or task['status']!='completed' or step.get('branches',{}).get(dep) not in (None,task['branch']):
                continue
            text=task['output']
            if task['agent_id']:
                run=self.db.one("SELECT r.snapshot_json FROM hermes_runs r JOIN attempts a ON a.id=r.attempt_id WHERE a.task_id=? AND a.status='completed' ORDER BY a.number DESC",(task['id'],))
                text=json.loads(run['snapshot_json']).get('output') if run else None
            if text:
                parts.append((task['name'],str(text)))
        return parts

    def finish_control(self, task, status, branch=None, output=None, error=None):
        with self.db.connect() as tx:
            tx.execute('UPDATE tasks SET status=?,branch=?,output=?,error=?,updated_at=? WHERE id=?',(status,branch,output,error,now(),task['id']))
        self.db.event(task['execution_id'],None,'studio',task['id']+':'+status+':'+uid(),'step.'+status,{'step':task['step_key'],'branch':branch})

    def advance_controls(self):
        """Resolves steps without agent, repeatedly: one result can unlock the next in the same tick."""
        progressed=True
        while progressed:
            progressed=False
            for task in self.db.rows("SELECT t.*,e.version_id,e.parameters_json FROM tasks t JOIN executions e ON e.id=t.execution_id WHERE t.agent_id IS NULL AND t.step_key IS NOT NULL AND t.status='queued' AND e.stop_requested_at IS NULL ORDER BY t.created_at"):
                definition=json.loads(required(self.db,'workflow_versions',task['version_id'])['definition_json'])
                step=next(s for s in definition['steps'] if s['id']==task['step_key'])
                state=self.links(task['execution_id'],task['project_id'],step)
                if state=='wait':
                    continue
                progressed=True
                if state in ('blocked','skipped'):
                    self.finish_control(task,state,error='Prérequis non satisfait.' if state=='blocked' else None)
                    continue
                received=self.received(task['execution_id'],task['project_id'],step)
                text='\n\n'.join(content for _,content in received)
                if step['kind']=='trigger':
                    self.finish_control(task,'completed',output=task['parameters_json'])
                elif step['kind']=='aggregate':
                    self.finish_control(task,'completed',output='\n\n'.join('## '+name+'\n'+content for name,content in received))
                elif step['kind']=='output':
                    self.finish_control(task,'completed',output=text)
                elif step['kind']=='condition':
                    if not text:
                        # Deciding on nothing would silently follow a branch, notably with "ne contient pas".
                        self.finish_control(task,'failed',error='Aucun texte reçu : la condition ne peut pas être évaluée.')
                        continue
                    hit=str(step['condition_value']).lower() in text.lower()
                    if step.get('condition_mode')=='not_contains':
                        hit=not hit
                    self.finish_control(task,'completed',branch='true' if hit else 'false',output=text)
                elif step['kind']=='approval':
                    with self.db.connect() as tx:
                        self.db.insert('control_approvals',dict(id=uid(),task_id=task['id'],execution_id=task['execution_id'],
                            question=step.get('message') or 'Valider pour continuer ?',status='pending',created_at=now(),updated_at=now()),tx)
                        tx.execute("UPDATE tasks SET status='waiting_human',output=?,updated_at=? WHERE id=?",(text,now(),task['id']))

    async def tick(self):
        async with self.lock:
            self.advance_controls()
            for test in self.db.rows('SELECT * FROM model_tests WHERE status IN ('+','.join('?' for _ in ACTIVE_TESTS)+')',ACTIVE_TESTS):
                if test['agent_id'] and test['remote_id'] and test['id'] not in self.watched:
                    # After a Studio restart: follow again, and say that the interval is lost.
                    watch_agent_test(self.db,self,self.adapter(required(self.db,'connections',test['connection_id'])),test,test['remote_id'],resumed=True)
                await reconcile_model_test(self.db,self.adapter,test)
            for job in self.active_jobs():
                await reconcile_job(self.db,self.adapter,job)
            for attempt in self.db.rows("SELECT * FROM attempts WHERE status IN ('submitting','unknown','running','queued_remote','waiting_for_approval','stopping','disconnected')"):
                await self.reconcile(attempt)
            await self.advance_questions()
            for attempt in self.db.rows("SELECT * FROM attempts WHERE status IN ('queued','approved') ORDER BY created_at"):
                await self.dispatch(attempt)
            self.advance_controls()
            self.aggregate()

    def aggregate(self):
        for execution in self.db.rows("SELECT * FROM executions WHERE status NOT IN ('completed','cancelled')"):
            states = [a['status'] for a in self.db.rows('SELECT status FROM attempts a WHERE execution_id=? AND number=(SELECT MAX(number) FROM attempts b WHERE b.task_id=a.task_id AND b.execution_id=a.execution_id)',(execution['id'],))]
            if not states:
                continue
            states += [t['status'] for t in self.db.rows('SELECT status FROM tasks WHERE execution_id=? AND agent_id IS NULL AND step_key IS NOT NULL',(execution['id'],))]
            if all(s in ('completed','skipped') for s in states): status='completed'
            elif any(s in ('unknown','disconnected') for s in states): status='disconnected'
            elif execution.get('stop_requested_at'):
                status='interrupted' if all(s in TERMINAL for s in states) else 'stopping'
            elif any(s=='waiting_answer' for s in states): status='waiting_answer'
            elif any(s in ('waiting_human','waiting_for_approval') for s in states): status='waiting_for_approval'
            elif any(s in ('failed','blocked') for s in states): status='failed'
            elif any(s in ('cancelled','interrupted','stopping') for s in states): status='interrupted'
            elif any(s in BUSY for s in states): status='running'
            else: status='queued'
            with self.db.connect() as tx:
                tx.execute('UPDATE executions SET status=?,updated_at=? WHERE id=?',(status,now(),execution['id']))

    def to_human(self, question, reason):
        """The responder could not answer: the question goes back to a person, with the reason."""
        with self.db.connect() as tx:
            moved=tx.execute("UPDATE agent_questions SET status='pending_human',responder_status='failed',responder_error=?,updated_at=? "
                             "WHERE id=? AND status='routing'",(reason,now(),question['id'])).rowcount
        if moved:
            self.db.event(question['execution_id'],question['attempt_id'],'studio',question['id']+':responder-failed','question.responder_failed',
                {'question_id':question['id'],'responder_agent_id':question['responder_agent_id'],'reason':reason})

    async def advance_questions(self):
        """Routes workflow questions to the responder agent chosen in the published version."""
        for question in self.db.rows("SELECT * FROM agent_questions WHERE status='routing' ORDER BY created_at"):
            execution=required(self.db,'executions',question['execution_id'])
            if execution['stop_requested_at']:
                continue
            responder=self.db.one('SELECT * FROM agents WHERE id=?',(question['responder_agent_id'],))
            if not responder or responder['archived_at']:
                self.to_human(question,'L’agent répondant est introuvable ou archivé.')
                continue
            if (responder['connection_id'],responder['profile'])==(question['connection_id'],question['profile']):
                self.to_human(question,'Un agent ne peut pas répondre à ses propres questions.')
                continue
            conn=required(self.db,'connections',responder['connection_id'])
            adapter=self.adapter(conn)
            try:
                if question['responder_status'] is None:
                    rounds=self.db.one("SELECT COUNT(*) AS n FROM agent_questions WHERE task_id=? AND answered_by='agent'",(question['task_id'],))['n']
                    if rounds>=agent_questions.MAX_AGENT_ROUNDS:
                        self.to_human(question,f'Limite de {agent_questions.MAX_AGENT_ROUNDS} réponses d’agent atteinte pour cette étape : une personne décide.')
                        continue
                    if self.profile_busy(conn['id'],responder['profile']) or self.active_count()>=self.limit:
                        continue  # Waits for capacity like any run.
                    task=required(self.db,'tasks',question['task_id'])
                    project=required(self.db,'projects',task['project_id'])
                    version=required(self.db,'workflow_versions',execution['version_id']) if execution['version_id'] else None
                    workflow=json.loads(version['definition_json'])['name'] if version else execution['name']
                    asker=required(self.db,'agents',question['agent_id'])
                    prompt=consultation_prompt(question['question'],json.loads(question['choices_json']),question['context'],
                        asker['name'],workflow,task['name'],task['instructions'],project['name'])
                    with self.db.connect() as tx:
                        claimed=tx.execute("UPDATE agent_questions SET responder_status='submitting',responder_submitted_at=?,updated_at=? "
                                           "WHERE id=? AND status='routing' AND responder_status IS NULL",(now(),now(),question['id'])).rowcount
                    if not claimed:
                        continue
                    await adapter.verify_profile(responder['profile'])
                    result=await adapter.submit(responder['profile'],{'input':prompt},'question-'+question['id'])
                    if not isinstance(result.get('run_id'),str):
                        raise HermesError('Consultation sans identifiant de run.',502,True)
                    with self.db.connect() as tx:
                        tx.execute("UPDATE agent_questions SET responder_status='running',responder_run_id=?,updated_at=? WHERE id=? AND status='routing'",
                                   (result['run_id'],now(),question['id']))
                    self.db.event(execution['id'],question['attempt_id'],'studio',question['id']+':routed','question.routed',
                        {'question_id':question['id'],'responder_agent_id':responder['id'],'agent_name':responder['name']})
                    continue
                if question['responder_status']=='submitting':
                    # Acceptance unknown (Studio stopped mid-request): never guess, a person decides.
                    self.to_human(question,'Issue inconnue de la consultation de l’agent répondant.')
                    continue
                snapshot=await adapter.status(responder['profile'],question['responder_run_id'])
                remote=snapshot.get('status')
                if remote=='completed':
                    answer=snapshot.get('output')
                    if not isinstance(answer,str) or not answer.strip():
                        self.to_human(question,'L’agent répondant n’a renvoyé aucune réponse.')
                    elif parse_question(answer) or '<<<STUDIO_QUESTION' in answer:
                        self.to_human(question,'L’agent répondant a posé une question au lieu de répondre.')
                    else:
                        agent_questions.resume_execution(self.db,self.studio,question['id'],excerpt(answer,20000),'agent',responder['id'])
                elif remote in ('failed','cancelled','interrupted'):
                    self.to_human(question,'La consultation de l’agent répondant a échoué ('+remote+').')
                elif remote=='waiting_for_approval':
                    # A consultation never runs tools on someone's behalf: no approval is granted.
                    await adapter.control(responder['profile'],question['responder_run_id'],'stop',{})
                    self.to_human(question,'L’agent répondant a demandé l’autorisation d’exécuter un outil ; la consultation a été arrêtée.')
                elif question['responder_submitted_at'] and (datetime.now(timezone.utc)-datetime.fromisoformat(question['responder_submitted_at'])).total_seconds()>CONSULTATION_TIMEOUT:
                    await adapter.control(responder['profile'],question['responder_run_id'],'stop',{})
                    self.to_human(question,'L’agent répondant n’a pas répondu dans le délai imparti.')
            except HermesError as exc:
                self.to_human(question,'Consultation impossible : '+str(exc))

    async def dispatch(self, attempt):
        task,agent,project,execution,conn,step = self.context(attempt)
        if execution.get('stop_requested_at'):
            return
        links=self.links(execution['id'],project['id'],step)
        if links=='blocked':
            self.state(attempt,'blocked','Prérequis non satisfait.')
            return
        if links=='skipped':
            self.state(attempt,'skipped')
            return
        if links=='wait':
            return
        question=self.db.one('SELECT * FROM agent_questions WHERE id=?',(attempt['question_id'],)) if attempt.get('question_id') else None
        # A continuation resumes work already validated: it is not validated again.
        if step.get('human_validation') and attempt['status']!='approved' and not question:
            with self.db.connect() as tx:
                self.db.insert('approvals',dict(id=uid(),attempt_id=attempt['id'],kind='studio',status='pending',
                    payload_json=dump({'step':task['name']}),created_at=now(),updated_at=now()),tx)
            self.state(attempt,'waiting_human')
            return
        active = self.db.rows("SELECT a.*,g.connection_id,g.profile,p.path FROM attempts a JOIN agents g ON g.id=a.agent_id JOIN tasks t ON t.id=a.task_id JOIN projects p ON p.id=t.project_id WHERE a.status IN ('submitting','unknown','running','queued_remote','waiting_for_approval','stopping','disconnected')")
        tests=self.db.rows('SELECT * FROM model_tests WHERE status IN ('+','.join('?' for _ in ACTIVE_TESTS)+')',ACTIVE_TESTS)
        tests=tests+self.active_jobs()+self.consultations()
        if any(t['connection_id']==conn['id'] and t['profile']==agent['profile'] for t in tests):
            return
        if len(active)+len(tests)>=self.limit:
            return
        if len(active)>=self.limit:
            return
        target = PurePosixPath(project['path'])
        for other in active:
            occupied = PurePosixPath(other['path'])
            if (other['connection_id']==agent['connection_id'] and other['profile']==agent['profile']) or target.is_relative_to(occupied) or occupied.is_relative_to(target):
                return
        adapter = self.adapter(conn)
        try:
            info = await adapter.health()
            await adapter.verify_profile(agent['profile'])
            if not info['capabilities'].get('features',{}).get('run_submission'):
                raise HermesError('Les runs ne sont pas annoncés par cette instance.',409)
            prerequisites = self.db.rows("SELECT t.name,r.snapshot_json FROM tasks t JOIN attempts a ON a.task_id=t.id JOIN hermes_runs r ON r.attempt_id=a.id WHERE t.execution_id=? AND t.project_id=? AND a.status='completed'",(execution['id'],project['id']))
            context = [{'étape':r['name'],'résultat':json.loads(r['snapshot_json']).get('output')} for r in prerequisites]
            decisions = self.db.rows("SELECT t.name,c.question,c.status,c.answer FROM control_approvals c JOIN tasks t ON t.id=c.task_id WHERE c.execution_id=? AND t.project_id=? AND c.status IN ('approved','rejected')",(execution['id'],project['id']))
            workflow_context=[]
            if execution['version_id']:
                definition=json.loads(required(self.db,'workflow_versions',execution['version_id'])['definition_json'])
                workflow_context=[f"Workflow : {definition['name']}\nObjectif global : {definition.get('description','')}",
                    'Cet objectif donne le contexte. Exécuter la mission de cette étape et livrer ses sorties attendues ; les autres étapes restent distinctes.',
                    RUNTIME_GUIDANCE]
            prompt = '\n\n'.join([*workflow_context,f"Étape : {task['name']}\nMission :\n{task['instructions']}",f"Projet : {project['name']}\nRépertoire de travail autorisé : {project['path']}",
                'Respecter les fichiers existants et AGENTS.md. Ne pas modifier d’autre projet.',project['instructions'],
                'Paramètres : '+execution['parameters_json'],'Résultats précédents : '+dump(context),
                *(['Décisions humaines : '+dump(decisions)] if decisions else []),
                'Entrées attendues : '+step.get('inputs',''),'Sorties attendues : '+step.get('outputs','')])
            body = dict(input=prompt+'\n\n'+QUESTION_PROTOCOL)
            if question:
                # Same Hermes session: the agent resumes with its history and receives the answer.
                body = dict(input=agent_questions.continuation_prompt(self.db,question),session_id=question['session_id'])
            # Hermes loads its authoritative profile SOUL.md itself. Do not override
            # it with an imported Studio cache that may have become stale.
            options=await catalog(adapter,agent['profile'])
            model=agent['model'] or options.get('model')
            provider=options.get('provider')
            with self.db.connect() as tx:
                tx.execute('UPDATE attempts SET requested_model=?,requested_provider=? WHERE id=?',(model,provider,attempt['id']))
            ensure_selection(options,provider,model)
            body.update(model=model,provider=provider)
            with self.db.connect() as tx:
                claimed=tx.execute("UPDATE attempts SET status='submitting',request_json=?,submitted_at=?,updated_at=? WHERE id=? AND status IN ('queued','approved') AND NOT EXISTS (SELECT 1 FROM executions WHERE id=? AND stop_requested_at IS NOT NULL)",
                    (dump(body),now(),now(),attempt['id'],execution['id']))
                if claimed.rowcount!=1:
                    return
            await self.accept(attempt,agent,conn,body)
        except HermesError as exc:
            self.state(attempt,'unknown' if exc.uncertain else 'failed',str(exc))

    async def accept(self, attempt, agent, conn, body):
        result = await self.adapter(conn).submit(agent['profile'],body,attempt['idempotency_key'])
        if not isinstance(result.get('run_id'),str):
            raise HermesError('Réponse de soumission sans run_id. Réconciliation requise.',502,True)
        with self.db.connect() as tx:
            self.db.insert('hermes_runs',dict(id=uid(),attempt_id=attempt['id'],connection_id=conn['id'],remote_id=result['run_id'],
                profile=agent['profile'],snapshot_json=dump(result),created_at=now(),updated_at=now()),tx)
            tx.execute("UPDATE attempts SET status='queued_remote',error=NULL,updated_at=? WHERE id=?",(now(),attempt['id']))
            record_runtime(tx,'attempts',attempt['id'],result)
        self.db.event(attempt['execution_id'],attempt['id'],'studio',attempt['id']+':submitted','run.submitted',result)
        self.watch(attempt,agent,conn,result['run_id'])

    def watch(self, attempt, agent, conn, remote_id, resumed=False):
        if attempt['id'] in self.watched or not hasattr(self.adapter(conn),'events'):
            return
        # Never repeatedly reconnect to a destructive queue on a failed stream.
        self.watched.add(attempt['id'])
        self.streams[attempt['id']]=asyncio.create_task(self.capture(attempt,agent,conn,remote_id,resumed))

    def gap(self, attempt, message):
        self.db.event(attempt['execution_id'],attempt['id'],'studio',attempt['id']+':stream-gap:'+uid(),'events.gap',{'message':message})

    async def capture(self, attempt, agent, conn, remote_id, resumed=False):
        """Keeps only the public activity of a run: no reasoning, no deltas, redacted excerpts."""
        if resumed:
            self.gap(attempt,'Agent Studio a repris le suivi : les événements émis pendant l’interruption ne sont pas rejouables.')
        adapter=self.adapter(conn)
        if not hasattr(adapter,'events'):
            return
        ended=False
        try:
            async for event in adapter.events(agent['profile'],remote_id):
                entry=public_event(event)
                if not entry:
                    continue
                ended=ended or entry['kind'].startswith('run.')
                digest=hashlib.sha256(dump(event).encode()).hexdigest()
                self.db.event(attempt['execution_id'],attempt['id'],'hermes:live',remote_id+':'+digest,'activity',entry)
            if not ended:
                self.gap(attempt,'Flux en direct terminé avant la fin du run. L’état reste suivi par l’API Hermes.')
        except HermesError:
            self.gap(attempt,'Flux en direct interrompu : les événements manquants ne sont pas rejouables. L’état reste suivi par l’API Hermes.')
        finally:
            self.streams.pop(attempt['id'],None)

    async def close(self):
        loop = asyncio.get_running_loop()
        # Only streams of this loop can be awaited (tests run ticks in their own loops).
        tasks = [t for t in self.streams.values() if t.get_loop() is loop]
        for task in tasks: task.cancel()
        await asyncio.gather(*tasks,return_exceptions=True)

    async def reconcile(self, attempt):
        task,agent,project,execution,conn,step = self.context(attempt)
        adapter = self.adapter(conn)
        run = self.db.one('SELECT * FROM hermes_runs WHERE attempt_id=?',(attempt['id'],))
        try:
            if not run:
                # Replay only the identical persisted request and inside verified retention.
                age = (datetime.now(timezone.utc)-datetime.fromisoformat(attempt['submitted_at'])).total_seconds() if attempt['submitted_at'] else 1e9
                info = await adapter.health()
                idem = info['capabilities'].get('features',{}).get('runs_idempotency',{})
                if not (idem.get('durable') and idem.get('supported') and age < min(idem.get('retention_seconds',0),82800) and attempt['request_json']):
                    self.state(attempt,'unknown','Issue inconnue : aucune relance automatique hors garantie d’idempotence.')
                    return
                await self.accept(attempt,agent,conn,json.loads(attempt['request_json']))
                return
            snapshot = await adapter.status(agent['profile'],run['remote_id'])
            remote = snapshot.get('status')
            status = 'queued_remote' if remote in ('queued','started') else remote
            if status not in TERMINAL | BUSY:
                status = 'unknown'
            if status not in TERMINAL:
                self.watch(attempt,agent,conn,run['remote_id'],resumed=True)
            parsed=parse_question(snapshot.get('output')) if status=='completed' else None
            if parsed:
                status='waiting_answer'
            self.state(attempt,status,diagnosis(snapshot) if status=='failed' else None)
            with self.db.connect() as tx:
                tx.execute('UPDATE hermes_runs SET snapshot_json=?,updated_at=? WHERE id=?',(dump(snapshot),now(),run['id']))
                record_runtime(tx,'attempts',attempt['id'],snapshot)
                session = snapshot.get('session_id')
                if session:
                    tx.execute('INSERT OR IGNORE INTO hermes_sessions (id,connection_id,profile,remote_id,created_at) VALUES (?,?,?,?,?)',
                        (uid(),conn['id'],agent['profile'],session,now()))
                    sid = tx.execute('SELECT id FROM hermes_sessions WHERE connection_id=? AND profile=? AND remote_id=?',(conn['id'],agent['profile'],session)).fetchone()[0]
                    tx.execute('INSERT OR IGNORE INTO attempt_sessions VALUES (?,?)',(attempt['id'],sid))
                approval = snapshot.get('approval')
                if status=='waiting_for_approval' and approval:
                    request_id = approval.get('request_id')
                    aid = hashlib.sha256(dump([run['id'],request_id,approval]).encode()).hexdigest()
                    tx.execute('INSERT OR IGNORE INTO approvals (id,attempt_id,remote_request_id,kind,status,payload_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
                        (aid,attempt['id'],request_id,'hermes','pending',dump(approval),now(),now()))
                if parsed:
                    responder=step.get('question_agent_id') if step.get('question_mode')=='agent' else None
                    question=agent_questions.create(self.db,tx,scope='execution',agent=agent,remote_run_id=run['remote_id'],
                        session_id=session or run['remote_id'],parsed=parsed,route='agent' if responder else 'human',responder=responder,
                        execution_id=execution['id'],attempt_id=attempt['id'],task_id=task['id'])
                    tx.execute("UPDATE approvals SET status='closed',updated_at=? WHERE attempt_id=? AND status='pending'",(now(),attempt['id']))
                if status in TERMINAL:
                    tx.execute("UPDATE approvals SET status='closed',updated_at=? WHERE attempt_id=? AND status='pending'",(now(),attempt['id']))
                    if snapshot.get('output') and not tx.execute('SELECT 1 FROM deliverables WHERE attempt_id=?',(attempt['id'],)).fetchone():
                        self.db.insert('deliverables',dict(id=uid(),task_id=task['id'],attempt_id=attempt['id'],kind='result',
                            reference=snapshot['output'],metadata_json=dump({'origin':'hermes','run_id':run['remote_id']}),created_at=now()),tx)
            digest = hashlib.sha256(dump(snapshot).encode()).hexdigest()
            self.db.event(execution['id'],attempt['id'],'hermes:status',run['id']+':'+digest,'run.'+str(remote),snapshot)
            if parsed:
                self.db.event(execution['id'],attempt['id'],'studio',question['id']+':asked','question.asked',
                    {'question_id':question['id'],'route':question['route'],'responder_agent_id':question['responder_agent_id']})
                return
            if execution.get('stop_requested_at') and status not in TERMINAL and status!='stopping':
                await adapter.control(agent['profile'],run['remote_id'],'stop',{})
                self.state(attempt,'stopping')
                return
            if status not in TERMINAL and attempt['submitted_at']:
                elapsed=(datetime.now(timezone.utc)-datetime.fromisoformat(attempt['submitted_at'])).total_seconds()
                if elapsed > step.get('timeout_seconds',3600) and status!='stopping':
                    await adapter.control(agent['profile'],run['remote_id'],'stop',{})
                    self.state(attempt,'stopping','Limite de durée atteinte, arrêt demandé.')
        except HermesError as exc:
            self.state(attempt,'disconnected' if run else 'unknown',str(exc))

    async def loop(self):
        while True:
            try:
                await self.tick()
            except Exception:
                # Avoid logging arbitrary payloads or secrets. Worker health is persisted.
                self.db.event(None,None,'studio',uid(),'scheduler.error',{'message':'Erreur interne de réconciliation ; consulter les états.'})
            await asyncio.sleep(2)
