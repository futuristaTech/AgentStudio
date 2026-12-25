"""Questions asked by an agent: storage, answers and resumption in the same Hermes session."""
import json
from fastapi import HTTPException
from pydantic import Field
from app.activity import MODE, MODE_LABEL, resume_prompt
from app.db import now, uid, dump
from app.hermes import HermesError
from app.models import Model
from app.service import required

OPEN = ('pending_human', 'routing')
# A task stops consulting agents after this many agent answers: a person decides.
MAX_AGENT_ROUNDS = 3

class Answer(Model):
    answer: str = Field(min_length=1, max_length=20000)

def names(db):
    return {a['id']: a['name'] for a in db.rows('SELECT id,name FROM agents')}

def public(row, agents):
    """API form of a question: no raw remote payload, only what the UI shows."""
    return {**{k: row[k] for k in ('id', 'scope', 'test_id', 'execution_id', 'attempt_id', 'task_id', 'agent_id', 'session_id',
                                    'remote_run_id', 'question', 'context', 'mode', 'route', 'responder_agent_id', 'status',
                                    'responder_status', 'responder_error', 'answer', 'answered_by', 'answered_by_agent_id',
                                    'resume_id', 'created_at', 'updated_at', 'answered_at')},
            'choices': json.loads(row['choices_json']), 'mode_label': MODE_LABEL,
            'agent_name': agents.get(row['agent_id']), 'responder_name': agents.get(row['responder_agent_id']),
            'answered_by_name': agents.get(row['answered_by_agent_id'])}

def create(db, tx, *, scope, agent, remote_run_id, session_id, parsed, route='human', responder=None, **links):
    """Idempotent per remote run: reconciling the same run twice keeps one question."""
    tx.execute('INSERT OR IGNORE INTO agent_questions (id,scope,test_id,execution_id,attempt_id,task_id,agent_id,connection_id,profile,'
               'remote_run_id,session_id,question,choices_json,context,mode,route,responder_agent_id,status,created_at,updated_at) '
               'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
               (uid(), scope, links.get('test_id'), links.get('execution_id'), links.get('attempt_id'), links.get('task_id'),
                agent['id'], agent['connection_id'], agent['profile'], remote_run_id, session_id, parsed['question'],
                dump(parsed['choices']), parsed['context'], MODE, route, responder, 'routing' if route == 'agent' else 'pending_human',
                now(), now()))
    return dict(tx.execute('SELECT * FROM agent_questions WHERE connection_id=? AND profile=? AND remote_run_id=?',
                           (agent['connection_id'], agent['profile'], remote_run_id)).fetchone())

def claim(tx, question_id, answer, by, agent_id=None):
    """Single winner: a double click or a reconnection cannot answer twice."""
    return tx.execute("UPDATE agent_questions SET status='answered',answer=?,answered_by=?,answered_by_agent_id=?,answered_at=?,updated_at=? "
                      "WHERE id=? AND status IN ('pending_human','routing')",
                      (answer, by, agent_id, now(), now(), question_id)).rowcount == 1

def resume_execution(db, studio, question_id, answer, by, agent_id=None):
    """Answers a workflow question and queues a continuation attempt in the same session."""
    with db.connect() as tx:
        if not claim(tx, question_id, answer, by, agent_id):
            return False
        question = dict(tx.execute('SELECT * FROM agent_questions WHERE id=?', (question_id,)).fetchone())
        tx.execute("UPDATE attempts SET status='answered',updated_at=? WHERE id=?", (now(), question['attempt_id']))
        task = dict(tx.execute('SELECT * FROM tasks WHERE id=?', (question['task_id'],)).fetchone())
        attempt = studio.add_attempt(tx, task, question['execution_id'], parent=question['attempt_id'], question=question_id)
        tx.execute('UPDATE agent_questions SET resume_id=? WHERE id=?', (attempt['id'], question_id))
        tx.execute("UPDATE tasks SET status='queued',updated_at=? WHERE id=?", (now(), task['id']))
        db.audit('question.answer', question_id, {'by': by, 'agent_id': agent_id, 'attempt_id': attempt['id']}, tx)
    responder = names(db).get(agent_id) if agent_id else None
    db.event(question['execution_id'], question['attempt_id'], 'studio', question_id + ':answered', 'question.answered',
             {'question_id': question_id, 'by': by, 'agent_id': agent_id, 'agent_name': responder})
    db.event(question['execution_id'], attempt['id'], 'studio', question_id + ':resumed', 'attempt.resumed',
             {'question_id': question_id, 'parent_attempt_id': question['attempt_id'], 'session_id': question['session_id']})
    return True

def continuation_prompt(db, question):
    responder = names(db).get(question['answered_by_agent_id']) if question['answered_by'] == 'agent' else None
    return resume_prompt(question['question'], question['answer'], responder)

def install_question_routes(app, db, adapter, scheduler, studio, submit_test):
    @app.get('/api/questions/{identifier}')
    async def get_question(identifier: str):
        return public(required(db, 'agent_questions', identifier), names(db))

    @app.post('/api/questions/{identifier}/answer')
    async def answer_question(identifier: str, body: Answer):
        text = body.answer.strip()
        if not text:
            raise HTTPException(422, 'Saisissez une réponse.')
        async with scheduler.lock:
            question = required(db, 'agent_questions', identifier)
            if question['status'] == 'answered':
                # The same answer sent again (double click, reconnection) is the same request.
                if question['answered_by'] == 'human' and question['answer'] == text:
                    return public(question, names(db))
                raise HTTPException(409, 'Cette question a déjà reçu une réponse.')
            if question['status'] not in OPEN:
                raise HTTPException(409, 'Cette question n’attend plus de réponse.')
            if question['scope'] == 'execution':
                execution = required(db, 'executions', question['execution_id'])
                if execution['stop_requested_at']:
                    raise HTTPException(409, 'L’exécution a été arrêtée.')
                responder_run = question['responder_run_id'] if question['status'] == 'routing' else None
                if not resume_execution(db, studio, identifier, text, 'human'):
                    raise HTTPException(409, 'Cette question a déjà reçu une réponse.')
                if responder_run and question['responder_agent_id']:
                    # A person took over: the consultation is no longer needed.
                    responder = db.one('SELECT * FROM agents WHERE id=?', (question['responder_agent_id'],))
                    try:
                        await adapter(required(db, 'connections', responder['connection_id'])).control(responder['profile'], responder_run, 'stop', {})
                    except HermesError:
                        pass
                    with db.connect() as tx:
                        tx.execute("UPDATE agent_questions SET responder_status='superseded' WHERE id=?", (identifier,))
                return public(required(db, 'agent_questions', identifier), names(db))
            test = required(db, 'model_tests', question['test_id'])
            if scheduler.profile_busy(question['connection_id'], question['profile']):
                raise HTTPException(409, 'Ce profil a déjà une activité en cours. Réessayez quand elle sera terminée.')
            if scheduler.active_count() >= scheduler.limit:
                raise HTTPException(409, 'La limite d’exécutions simultanées est atteinte. Réessayez dans un instant.')
            with db.connect() as tx:
                if not claim(tx, identifier, text, 'human'):
                    raise HTTPException(409, 'Cette question n’attend plus de réponse.')
            question = required(db, 'agent_questions', identifier)
            try:
                continuation = await submit_test(test['connection_id'], test['profile'],
                    {'input': continuation_prompt(db, question), 'session_id': question['session_id']},
                    test['agent_id'], parent=test, question=question, locked=True)
            except HermesError as exc:
                continuation = {'status': 'failed', 'diagnostic': str(exc)}
            with db.connect() as tx:
                if continuation['status'] == 'failed':
                    # Hermes refused the continuation: the question is open again, answer kept visible as a draft.
                    tx.execute("UPDATE agent_questions SET status='pending_human',answer=NULL,answered_by=NULL,answered_at=NULL,"
                               "responder_error=?,updated_at=? WHERE id=?",
                               ('La reprise a été refusée par Hermes : ' + (continuation['diagnostic'] or 'erreur inconnue.'), now(), identifier))
                else:
                    tx.execute('UPDATE agent_questions SET resume_id=?,updated_at=? WHERE id=?', (continuation['id'], now(), identifier))
                    tx.execute("UPDATE model_tests SET status='answered',updated_at=? WHERE id=? AND status='question'", (now(), test['id']))
                    db.audit('question.answer', identifier, {'by': 'human', 'test_id': continuation['id']}, tx)
            if continuation['status'] == 'failed':
                raise HTTPException(502, 'Hermes a refusé la reprise ; la question reste ouverte.')
            return public(required(db, 'agent_questions', identifier), names(db))

    @app.post('/api/questions/{identifier}/cancel')
    async def cancel_question(identifier: str):
        async with scheduler.lock:
            question = required(db, 'agent_questions', identifier)
            if question['scope'] != 'test':
                raise HTTPException(409, 'Arrêtez l’exécution pour abandonner une question de workflow.')
            with db.connect() as tx:
                done = tx.execute("UPDATE agent_questions SET status='cancelled',updated_at=? WHERE id=? AND status IN ('pending_human','routing')",
                                  (now(), identifier)).rowcount
                if done:
                    tx.execute("UPDATE model_tests SET status='cancelled',updated_at=? WHERE id=? AND status='question'", (now(), question['test_id']))
                    db.audit('question.cancel', identifier, db=tx)
            return public(required(db, 'agent_questions', identifier), names(db))
