"""Live activity and agent questions, against explicit Hermes doubles (no model generation)."""
import asyncio
import json
import time
import pytest
from fastapi.testclient import TestClient
from app.activity import parse_question, public_event, redact, QUESTION_OPEN, QUESTION_CLOSE
from app.db import Database, now
from app.hermes import HermesError
from app.main import create_app
from tests.test_studio import FakeHermes, post, setup, tick

class StreamingHermes(FakeHermes):
    """Adds the live event stream of /v1/runs/{id}/events: a list per run, consumed once."""
    stream_events = {}
    stream_fails = set()
    async def events(self, profile, remote):
        for event in self.stream_events.pop(remote, []):
            yield event
        if remote in self.stream_fails:
            raise HermesError('Double : flux interrompu.')

@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv('STUDIO_PASSWORD', 'test-password-12345')
    monkeypatch.setenv('STUDIO_SESSION_SECRET', 'test-secret-with-adequate-length')
    FakeHermes.submissions = {}; FakeHermes.snapshots = {}; FakeHermes.calls = []
    FakeHermes.lose_acceptance = False; FakeHermes.disconnected = False
    FakeHermes.custom_skills = {}; FakeHermes.model_config = {}; FakeHermes.skills_enabled = {}; FakeHermes.souls = {}
    StreamingHermes.stream_events = {}; StreamingHermes.stream_fails = set()
    app = create_app(str(tmp_path / 'studio.sqlite3'), StreamingHermes, start_scheduler=False)
    with TestClient(app) as client:
        client.headers['X-Studio-Request'] = '1'
        assert client.post('/api/login', json={'password': 'test-password-12345'}).status_code == 200
        yield client

def asking(question='Quelle couleur pour le menu ?', choices=('Bleu', 'Vert'), before='J’ai vérifié la page d’accueil.'):
    return f'{before}\n{QUESTION_OPEN}\n' + json.dumps({'question': question, 'choices': list(choices)}, ensure_ascii=False) + f'\n{QUESTION_CLOSE}'

def finish(remote, output, status='completed'):
    FakeHermes.snapshots[remote].update(status=status, output=output)

def submits():
    return [c for c in FakeHermes.calls if c[0] == 'submit']

def chains(client, agent):
    response = client.get('/api/agents/' + agent['id'] + '/tests')
    assert response.status_code == 200, response.text
    return response.json()

def wait_activity(client, agent, count):
    for _ in range(100):
        steps = chains(client, agent)[0]['steps']
        if sum(len(s['activity']) for s in steps) >= count:
            return steps
        time.sleep(0.02)
    raise AssertionError('Activité non reçue')

LIVE = [
    {'event': 'message.delta', 'delta': 'Acc', 'timestamp': 1765493000},
    {'event': 'reasoning.available', 'text': 'PENSÉE PRIVÉE du modèle', 'timestamp': 1765493001},
    {'event': 'message.interim', 'text': 'Accordéon correct. Maintenant le mobile.', 'timestamp': 1765493002},
    {'event': 'tool.started', 'tool': 'mcp__terminal', 'preview': 'export API_KEY=sk-abcdefghijklmnop && npm test', 'timestamp': 1765493003},
    {'event': 'tool.completed', 'tool': 'mcp__terminal', 'duration': 3.31, 'error': False, 'preview': 'x' * 2000, 'timestamp': 1765493006},
    {'event': 'run.completed', 'output': 'texte final', 'timestamp': 1765493007},
]

def test_public_activity_drops_private_traces_and_redacts():
    entries = [public_event(e) for e in LIVE]
    assert entries[0] is None and entries[1] is None
    assert entries[2] == {'kind': 'message', 'at': entries[2]['at'], 'text': 'Accordéon correct. Maintenant le mobile.'}
    assert entries[3]['tool'] == 'mcp__terminal' and 'sk-abc' not in entries[3]['preview'] and '[masqué]' in entries[3]['preview']
    assert entries[4]['duration'] == 3.3 and len(entries[4]['preview']) <= 302
    assert entries[5] == {'kind': 'run.completed', 'at': entries[5]['at']}
    assert public_event({'event': 'unknown.kind', 'x': 1}) is None
    assert redact('Authorization: Bearer abcdefghijklmnopqrstuvwxyz') .count('abcdefghijklmnop') == 0
    assert redact('https://user:motdepasse@example.org/x') == 'https://user:[masqué]@example.org/x'
    assert 'ghp_' not in redact('token ghp_abcdefghijklmnopqrstuvwxyz0123')

def test_question_is_only_the_strict_final_block():
    assert parse_question(asking())['choices'] == ['Bleu', 'Vert']
    assert parse_question(asking())['context'] == 'J’ai vérifié la page d’accueil.'
    # A question mark, a FAQ or a vision prompt in the text is not a question to the user.
    assert parse_question('FAQ — Comment réserver ? Par téléphone. Que montre l’image ? Un menu.') is None
    assert parse_question(asking() + '\nSuite du travail.') is None
    assert parse_question(f'{QUESTION_OPEN}\n{{"question": "x", "autre": 1}}\n{QUESTION_CLOSE}') is None
    assert parse_question(f'{QUESTION_OPEN}\npas du json ?\n{QUESTION_CLOSE}') is None
    assert parse_question(f'{QUESTION_OPEN}\n' + json.dumps({'question': 'x', 'choices': ['a'] * 7}) + f'\n{QUESTION_CLOSE}') is None
    assert parse_question(None) is None

def test_agent_test_shows_activity_asks_and_continues_after_a_manual_answer(client):
    _, agents, _ = setup(client, profiles=('developer',))
    agent = agents[0]
    StreamingHermes.stream_events['run_1'] = list(LIVE)
    test = post(client, '/agents/' + agent['id'] + '/tests', {'input': 'Vérifie le menu.'})
    first = submits()[-1]
    assert 'STUDIO_QUESTION' in first[2]['input'] and first[2]['input'].startswith('Vérifie le menu.')
    steps = wait_activity(client, agent, 4)
    activity = steps[0]['activity']
    assert [a['kind'] for a in activity] == ['message', 'tool.started', 'tool.completed', 'run.completed']
    assert 'PENSÉE PRIVÉE' not in json.dumps(activity) and 'sk-abc' not in json.dumps(activity)
    assert steps[0]['input'] == 'Vérifie le menu.'

    finish('run_1', asking())
    chain = chains(client, agent)[0]
    assert chain['status'] == 'question'
    question = chain['steps'][0]['question']
    assert question['status'] == 'pending_human' and question['choices'] == ['Bleu', 'Vert']
    assert question['session_id'] == 'session_run_1' and question['remote_run_id'] == 'run_1' and question['test_id'] == test['id']
    assert question['mode'] == 'studio-convention'

    answered = post(client, '/questions/' + question['id'] + '/answer', {'answer': 'Bleu'})
    again = post(client, '/questions/' + question['id'] + '/answer', {'answer': 'Bleu'})
    assert answered['status'] == again['status'] == 'answered' and answered['answered_by'] == 'human'
    assert client.post('/api/questions/' + question['id'] + '/answer', json={'answer': 'Vert'}).status_code == 409
    resumed = [c for c in submits() if c[3].startswith('question-answer-')]
    assert len({c[3] for c in resumed}) == 1
    body = resumed[0][2]
    assert body['session_id'] == 'session_run_1' and 'Bleu' in body['input'] and 'ne vaut pas autorisation' in body['input']

    chain = chains(client, agent)[0]
    assert [s['status'] for s in chain['steps']] == ['answered', 'running']
    assert chain['steps'][1]['question_id'] == question['id'] and chain['steps'][1]['parent_id'] == test['id']
    finish('run_2', 'Menu bleu appliqué.')
    chain = chains(client, agent)[0]
    assert chain['status'] == 'completed' and chain['steps'][1]['output'] == 'Menu bleu appliqué.'
    # A reload reads the same persisted question and answer.
    stored = Database(client.app.state.db.path).one('SELECT * FROM agent_questions WHERE id=?', (question['id'],))
    assert stored['answer'] == 'Bleu' and stored['resume_id'] == chain['steps'][1]['id']

def test_question_marks_in_messages_and_vision_tools_do_not_block(client):
    _, agents, _ = setup(client, profiles=('developer',))
    StreamingHermes.stream_events['run_1'] = [
        {'event': 'message.interim', 'text': 'Le menu est-il lisible ? Je vérifie.'},
        {'event': 'tool.started', 'tool': 'vision_analyze', 'preview': '{"question": "Que montre cette capture ?"}'},
        {'event': 'tool.completed', 'tool': 'vision_analyze', 'duration': 1.2, 'preview': 'Un menu ?'},
        {'event': 'run.completed'}]
    post(client, '/agents/' + agents[0]['id'] + '/tests', {'input': 'Analyse la capture.'})
    wait_activity(client, agents[0], 4)
    finish('run_1', 'FAQ : Comment réserver ? Par téléphone.')
    chain = chains(client, agents[0])[0]
    assert chain['status'] == 'completed' and chain['steps'][0]['question'] is None
    assert not client.app.state.db.rows('SELECT * FROM agent_questions')

def test_stream_interruption_is_shown_and_status_still_followed(client):
    _, agents, _ = setup(client, profiles=('developer',))
    StreamingHermes.stream_events['run_1'] = [{'event': 'tool.started', 'tool': 'terminal'}]
    StreamingHermes.stream_fails.add('run_1')
    post(client, '/agents/' + agents[0]['id'] + '/tests', {'input': 'Teste.'})
    steps = wait_activity(client, agents[0], 2)
    assert steps[0]['activity'][-1]['kind'] == 'events.gap'
    finish('run_1', 'Terminé.')
    assert chains(client, agents[0])[0]['status'] == 'completed'

def launch(client, agents, **step):
    data = {'name': 'Site', 'steps': [{'id': 'design', 'name': 'Concevoir', 'agent_id': agents[0]['id'],
                                       'instructions': 'Concevoir le site', 'max_attempts': 2, **step}]}
    w = post(client, '/workflows', data)
    v = post(client, '/workflows/' + w['id'] + '/publish')
    projects = client.get('/api/state').json()['projects']
    e = post(client, '/versions/' + v['id'] + '/launch', {'project_ids': [projects[0]['id']]}, headers={'Idempotency-Key': 'k-' + w['id']})
    return w, e

def detail(client, e):
    return client.get('/api/executions/' + e['id']).json()

def kinds(d):
    return [ev['kind'] for ev in d['events']]

def test_workflow_question_answered_by_a_person_resumes_the_same_session(client):
    _, agents, _ = setup(client)
    _, e = launch(client, agents, human_validation=True)
    tick(client)
    approval = detail(client, e)['approvals'][0]
    post(client, '/approvals/' + approval['id'] + '/once')
    tick(client)
    finish('run_1', asking())
    tick(client)
    d = detail(client, e)
    assert d['execution']['status'] == 'waiting_answer'
    assert d['attempts'][0]['status'] == 'waiting_answer' and not d['deliverables']
    question = d['questions'][0]
    assert question['route'] == 'human' and question['status'] == 'pending_human'
    assert question['attempt_id'] == d['attempts'][0]['id'] and question['session_id'] == 'session_run_1'
    assert 'question.asked' in kinds(d)
    tick(client)
    assert len(submits()) == 1  # Nothing runs while the person has not answered.

    post(client, '/questions/' + question['id'] + '/answer', {'answer': 'Vert'})
    post(client, '/questions/' + question['id'] + '/answer', {'answer': 'Vert'})
    d = detail(client, e)
    assert [a['status'] for a in d['attempts']] == ['answered', 'queued']
    assert d['attempts'][1]['parent_attempt_id'] == d['attempts'][0]['id'] and d['attempts'][1]['question_id'] == question['id']
    tick(client)
    resumed = submits()[-1][2]
    assert len(submits()) == 2 and resumed['session_id'] == 'session_run_1' and 'Vert' in resumed['input']
    # The continuation is not validated again by a person.
    assert len([a for a in detail(client, e)['approvals'] if a['kind'] == 'studio']) == 1
    finish('run_2', 'Site conçu en vert.')
    tick(client)
    d = detail(client, e)
    assert d['execution']['status'] == 'completed' and len(d['deliverables']) == 1
    assert {'question.answered', 'attempt.resumed'} <= set(kinds(d))
    assert d['questions'][0]['answer'] == 'Vert' and d['questions'][0]['answered_by'] == 'human'

def test_workflow_question_answered_by_the_selected_agent(client):
    _, agents, _ = setup(client)
    _, e = launch(client, agents, question_mode='agent', question_agent_id=agents[1]['id'])
    tick(client)
    finish('run_1', asking())
    tick(client)
    question = detail(client, e)['questions'][0]
    assert question['route'] == 'agent' and question['responder_name'] == 'tester'
    tick(client)
    consultation = submits()[-1]
    assert consultation[1] == 'tester' and consultation[3] == 'question-' + question['id']
    assert 'Quelle couleur pour le menu ?' in consultation[2]['input'] and 'aucune autorité' in consultation[2]['input']
    assert 'STUDIO_QUESTION' not in consultation[2]['input']
    assert client.app.state.scheduler.profile_busy(agents[1]['connection_id'], 'tester')
    finish('run_2', 'Utilise le bleu de la charte.')
    tick(client)
    d = detail(client, e)
    q = d['questions'][0]
    assert q['status'] == 'answered' and q['answered_by'] == 'agent' and q['answered_by_name'] == 'tester'
    assert q['answer'] == 'Utilise le bleu de la charte.'
    resumed = submits()[-1]
    assert resumed[1] == 'developer' and resumed[2]['session_id'] == 'session_run_1'
    assert 'l’agent « tester »' in resumed[2]['input'] and 'ne vaut pas autorisation' in resumed[2]['input']
    assert {'question.routed', 'question.answered', 'attempt.resumed'} <= set(kinds(d))
    # The agent's answer authorizes nothing: an approval asked by the resumed run waits for a person.
    FakeHermes.snapshots['run_3'].update(status='waiting_for_approval', approval={'request_id': 'req-1', 'command': 'rm -rf build'})
    tick(client)
    d = detail(client, e)
    assert d['execution']['status'] == 'waiting_for_approval'
    assert [a['status'] for a in d['approvals'] if a['kind'] == 'hermes'] == ['pending']
    assert not [c for c in FakeHermes.calls if c[0] == 'control' and c[3] == 'approval']

@pytest.mark.parametrize('outcome,reason', [
    ({'status': 'failed', 'error': 'boom'}, 'a échoué'),
    ({'status': 'completed', 'output': asking('Et toi ?')}, 'posé une question'),
    ({'status': 'waiting_for_approval', 'approval': {'request_id': 'r'}}, 'autorisation'),
])
def test_responder_failure_returns_the_question_to_a_person(client, outcome, reason):
    _, agents, _ = setup(client)
    _, e = launch(client, agents, question_mode='agent', question_agent_id=agents[1]['id'])
    tick(client); finish('run_1', asking()); tick(client); tick(client)
    FakeHermes.snapshots['run_2'].update(outcome)
    tick(client)
    q = detail(client, e)['questions'][0]
    assert q['status'] == 'pending_human' and reason in q['responder_error']
    assert 'question.responder_failed' in kinds(detail(client, e))
    if outcome['status'] == 'waiting_for_approval':
        assert ('control', 'tester', 'run_2', 'stop', {}) in FakeHermes.calls
    post(client, '/questions/' + q['id'] + '/answer', {'answer': 'Bleu'})
    tick(client)
    assert submits()[-1][2]['session_id'] == 'session_run_1'

def test_tool_approval_is_not_a_question(client):
    _, agents, _ = setup(client)
    _, e = launch(client, agents)
    tick(client)
    FakeHermes.snapshots['run_1'].update(status='waiting_for_approval', approval={'request_id': 'req-1', 'command': 'Le fichier existe ?'})
    tick(client)
    d = detail(client, e)
    assert d['execution']['status'] == 'waiting_for_approval' and not d['questions']
    assert d['approvals'][0]['kind'] == 'hermes'

def test_routing_setting_is_validated_and_frozen_in_the_published_version(client):
    _, agents, _ = setup(client)
    base = {'id': 'design', 'name': 'Concevoir', 'agent_id': agents[0]['id'], 'instructions': 'Concevoir'}
    for change, message in (({'question_mode': 'agent'}, 'choisir l’agent'),
                            ({'question_mode': 'agent', 'question_agent_id': agents[0]['id']}, 'propres questions'),
                            ({'question_mode': 'agent', 'question_agent_id': 'absent'}, 'introuvable')):
        response = client.post('/api/workflows', json={'name': 'W', 'steps': [{**base, **change}]})
        assert response.status_code in (404, 422) and (response.status_code == 404 or message in response.text), response.text
    w, e = launch(client, agents)
    draft = json.loads(w['draft_json'])
    assert draft['steps'][0]['question_mode'] == 'human' and draft['steps'][0]['question_agent_id'] is None
    draft['steps'][0].update(question_mode='agent', question_agent_id=agents[1]['id'])
    assert client.put('/api/workflows/' + w['id'], json=draft).status_code == 200
    tick(client); finish('run_1', asking()); tick(client); tick(client)
    assert detail(client, e)['questions'][0]['route'] == 'human' and len(submits()) == 1

def test_workflow_activity_is_filtered_and_gaps_are_recorded(client):
    _, agents, _ = setup(client)
    _, e = launch(client, agents)
    tick(client)
    scheduler = client.app.state.scheduler
    db = client.app.state.db
    attempt = db.one('SELECT * FROM attempts WHERE execution_id=?', (e['id'],))
    agent = db.one('SELECT * FROM agents WHERE id=?', (attempt['agent_id'],))
    conn = db.one('SELECT * FROM connections WHERE id=?', (agent['connection_id'],))
    StreamingHermes.stream_events['run_1'] = list(LIVE[:5])
    StreamingHermes.stream_fails.add('run_1')
    asyncio.run(scheduler.capture(attempt, agent, conn, 'run_1'))
    # A row stored raw by an older version is still filtered when served.
    db.event(e['id'], attempt['id'], 'hermes:live', 'legacy-1', 'reasoning.available', {'event': 'reasoning.available', 'text': 'PRIVÉ'})
    db.event(e['id'], attempt['id'], 'hermes:live', 'legacy-2', 'tool.started', {'event': 'tool.started', 'tool': 'terminal', 'preview': 'TOKEN=abcdef123456'})
    d = detail(client, e)
    live = [json.loads(ev['payload_json']) for ev in d['events'] if ev['kind'] == 'activity']
    assert [a['kind'] for a in live] == ['message', 'tool.started', 'tool.completed', 'tool.started']
    assert 'PRIVÉ' not in json.dumps(d['events']) and 'abcdef123456' not in json.dumps(d['events'])
    assert 'events.gap' in kinds(d)

def test_stop_cancels_a_pending_question_and_retry_ignores_continuations(client):
    _, agents, _ = setup(client)
    _, e = launch(client, agents)
    tick(client); finish('run_1', asking()); tick(client)
    q = detail(client, e)['questions'][0]
    post(client, '/executions/' + e['id'] + '/stop')
    tick(client)
    d = detail(client, e)
    assert d['questions'][0]['status'] == 'cancelled' and d['attempts'][0]['status'] == 'cancelled'
    assert d['execution']['status'] == 'interrupted'
    assert client.post('/api/questions/' + q['id'] + '/answer', json={'answer': 'Bleu'}).status_code == 409
    assert client.post('/api/attempts/' + d['attempts'][0]['id'] + '/retry').status_code == 200

def test_answer_requires_a_session_and_the_studio_header(client):
    _, agents, _ = setup(client, profiles=('developer',))
    post(client, '/agents/' + agents[0]['id'] + '/tests', {'input': 'Vérifie.'})
    finish('run_1', asking())
    q = chains(client, agents[0])[0]['steps'][0]['question']
    anonymous = TestClient(client.app)
    assert anonymous.post('/api/questions/' + q['id'] + '/answer', json={'answer': 'Bleu'}).status_code in (401, 403)
    del client.headers['X-Studio-Request']
    assert client.post('/api/questions/' + q['id'] + '/answer', json={'answer': 'Bleu'}).status_code == 403
    client.headers['X-Studio-Request'] = '1'
    assert client.post('/api/questions/' + q['id'] + '/answer', json={'answer': '   '}).status_code == 422
    assert client.post('/api/questions/' + q['id'] + '/cancel').json()['status'] == 'cancelled'
    assert chains(client, agents[0])[0]['status'] == 'cancelled'
