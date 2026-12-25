"""Control steps and the workflow assistant, against the explicit Hermes double."""
import json
import pytest
from tests.test_studio import FakeHermes, client, post, setup, tick, complete_all  # noqa: F401

def demo(agent, mode='not_contains', value='NON_CONFORME'):
    return {'name':'Livraison','steps':[
        {'id':'t','name':'Demande','kind':'trigger','position':{'x':0,'y':10.5}},
        {'id':'dev','name':'Développer','agent_id':agent,'instructions':'Coder','dependencies':['t']},
        {'id':'qa','name':'Tester','agent_id':agent,'instructions':'Tester','dependencies':['dev']},
        {'id':'sec','name':'Auditer','agent_id':agent,'instructions':'Auditer','dependencies':['dev']},
        {'id':'agg','name':'Regrouper','kind':'aggregate','dependencies':['qa','sec']},
        {'id':'cond','name':'Conforme ?','kind':'condition','condition_mode':mode,'condition_value':value,'dependencies':['agg']},
        {'id':'val','name':'Valider','kind':'approval','message':'Livrer ?','dependencies':['cond'],'branches':{'cond':'true'}},
        {'id':'fix','name':'Corrections','kind':'output','dependencies':['cond'],'branches':{'cond':'false'}},
        {'id':'ok','name':'Livrable','kind':'output','dependencies':['val'],'branches':{'val':'approved'}},
        {'id':'no','name':'Retour','kind':'output','dependencies':['val'],'branches':{'val':'rejected'}},
    ]}

def launch(client,workflow_id,project,key='cle-1'):
    version=post(client,'/workflows/'+workflow_id+'/publish')
    return post(client,'/versions/'+version['id']+'/launch',{'project_ids':[project['id']],'parameters':{'demande':'Créer'}},headers={'Idempotency-Key':key})

def statuses(client,execution):
    detail=client.get('/api/executions/'+execution['id']).json()
    states={t['step_key']:t['status'] for t in detail['control_tasks']}
    states.update({a['step_key']:a['status'] for a in detail['attempts']})
    return states,detail

def run_agents(client,output):
    """Finishes every agent step, giving each run the output chosen for its step."""
    for _ in range(12):
        tick(client)
        for snapshot in FakeHermes.snapshots.values():
            if snapshot['status']=='running':
                snapshot.update(status='completed',output=output)

def test_positions_and_kinds_survive_save_and_publish(client):
    _,agents,_=setup(client)
    saved=post(client,'/workflows',demo(agents[0]['id']))
    steps={s['id']:s for s in json.loads(saved['draft_json'])['steps']}
    assert steps['t']['position']=={'x':0.0,'y':10.5} and steps['val']['branches']=={'cond':'true'}
    version=post(client,'/workflows/'+saved['id']+'/publish')
    assert json.loads(version['definition_json'])==json.loads(saved['draft_json'])

def test_agent_receives_published_goal_and_its_step_mission(client):
    _,agents,projects=setup(client)
    data={'name':'Site de sécurité','description':'Livrer un site web responsive fonctionnel','steps':[
        {'id':'research','name':'Recherche','agent_id':agents[0]['id'],'instructions':'Chercher les textes et images','outputs':'Dossier recherche/'},
        {'id':'build','name':'Construction','agent_id':agents[0]['id'],'instructions':'Créer et vérifier les fichiers du site','dependencies':['research'],'outputs':'Site exécutable et README'},
    ]}
    saved=post(client,'/workflows',data)
    version=post(client,'/workflows/'+saved['id']+'/publish')
    changed={**data,'description':'Nouveau brouillon non publié'}
    assert client.put('/api/workflows/'+saved['id'],json=changed).status_code==200
    execution=post(client,'/versions/'+version['id']+'/launch',{'project_ids':[projects[0]['id']]},headers={'Idempotency-Key':'published-context'})
    tick(client)
    prompt=[c for c in FakeHermes.calls if c[0]=='submit'][-1][2]['input']
    assert 'Objectif global : Livrer un site web responsive fonctionnel' in prompt
    assert 'Étape : Recherche\nMission :\nChercher les textes et images' in prompt
    assert 'Nouveau brouillon non publié' not in prompt
    complete_all();tick(client);tick(client)
    prompt=[c for c in FakeHermes.calls if c[0]=='submit'][-1][2]['input']
    assert 'Étape : Construction' in prompt and 'Site exécutable et README' in prompt
    assert statuses(client,execution)[1]['execution']['status']!='completed'

def test_existing_definition_without_new_fields_stays_valid(client):
    _,agents,projects=setup(client)
    legacy={'name':'Ancien','steps':[{'id':'a','name':'A','agent_id':agents[0]['id'],'instructions':'x'},{'id':'b','name':'B','agent_id':agents[1]['id'],'instructions':'y','dependencies':['a']}]}
    saved=post(client,'/workflows',legacy)
    execution=launch(client,saved['id'],projects[0])
    run_agents(client,'fait')
    states,detail=statuses(client,execution)
    assert states=={'a':'completed','b':'completed'} and detail['control_tasks']==[]
    assert detail['execution']['status']=='completed'

@pytest.mark.parametrize('change,message',[
    (lambda d:d['steps'].append({'id':'t2','name':'T','kind':'trigger'}),'seul déclencheur'),
    (lambda d:d['steps'][0].update(dependencies=['dev']),'déclencheur'),
    (lambda d:d['steps'][6]['branches'].clear(),'branche'),
    (lambda d:d['steps'][6]['branches'].update(cond='approved'),'branche'),
    (lambda d:d['steps'].append({'id':'after','name':'A','kind':'aggregate','dependencies':['ok']}),'sortie'),
    (lambda d:d['steps'][1].update(branches={'t':'true'}),'pas de branches'),
    (lambda d:d['steps'][1].update(branches={'qa':'true'}),'hors de ses dépendances'),
    (lambda d:d['steps'][1].update(dependencies=['t','t']),'en double'),
    (lambda d:d['steps'][5].update(condition_value=''),'valeur'),
    (lambda d:d['steps'][1].pop('agent_id'),'agent'),
    (lambda d:d['steps'][1].update(instructions=' '),'instructions'),
    (lambda d:d['steps'][4].update(agent_id='x'),'agent'),
    (lambda d:d['steps'][1].update(dependencies=['t','qa']),'cycle'),
])
def test_invalid_graphs_are_refused(client,change,message):
    _,agents,_=setup(client)
    data=demo(agents[0]['id'])
    change(data)
    response=client.post('/api/workflows',json=data)
    assert response.status_code==422 and message in response.text
    assert client.post('/api/workflows/validate',json=data).status_code==422
    assert client.post('/api/workflows/validate',json=demo(agents[0]['id'])).json()=={'ok':True}

def test_control_step_cannot_target_one_project(client):
    _,agents,projects=setup(client)
    data=demo(agents[0]['id'])
    data['steps'][4]['target']=projects[0]['id']
    assert client.post('/api/workflows',json=data).status_code==422

def test_conforming_path_waits_for_human_then_finishes(client):
    _,agents,projects=setup(client)
    saved=post(client,'/workflows',demo(agents[0]['id']))
    execution=launch(client,saved['id'],projects[0])
    run_agents(client,'VERDICT : CONFORME')
    states,detail=statuses(client,execution)
    assert states['agg']=='completed' and states['cond']=='completed' and states['val']=='waiting_human'
    assert states['fix']=='skipped'
    assert detail['execution']['status']=='waiting_for_approval'
    condition=next(t for t in detail['control_tasks'] if t['step_key']=='cond')
    assert condition['branch']=='true'
    aggregate=next(t for t in detail['control_tasks'] if t['step_key']=='agg')
    assert '## Tester' in aggregate['output'] and '## Auditer' in aggregate['output']
    approval=detail['control_approvals'][0]
    assert approval['question']=='Livrer ?'
    post(client,'/control-approvals/'+approval['id']+'/approved',{'answer':'Bon pour livraison'})
    tick(client)
    states,detail=statuses(client,execution)
    assert states['ok']=='completed' and states['no']=='skipped'
    assert detail['execution']['status']=='completed'
    assert 'Bon pour livraison' in next(t for t in detail['control_tasks'] if t['step_key']=='ok')['output']
    assert client.post('/api/control-approvals/'+approval['id']+'/rejected',json={}).status_code==409

def test_non_conforming_path_skips_validation_without_asking(client):
    _,agents,projects=setup(client)
    saved=post(client,'/workflows',demo(agents[0]['id']))
    execution=launch(client,saved['id'],projects[0])
    run_agents(client,'VERDICT : NON_CONFORME')
    states,detail=statuses(client,execution)
    assert states['fix']=='completed' and states['val']=='skipped' and states['ok']=='skipped' and states['no']=='skipped'
    assert detail['control_approvals']==[] and detail['execution']['status']=='completed'

def test_rejection_follows_the_refused_branch_and_reaches_later_agents(client):
    _,agents,projects=setup(client)
    data={'name':'Revue','steps':[
        {'id':'a','name':'Rédiger','agent_id':agents[0]['id'],'instructions':'x'},
        {'id':'v','name':'Valider','kind':'approval','message':'Ok ?','dependencies':['a']},
        {'id':'pub','name':'Publier','agent_id':agents[1]['id'],'instructions':'publier','dependencies':['v'],'branches':{'v':'approved'}},
        {'id':'rev','name':'Reprendre','agent_id':agents[1]['id'],'instructions':'reprendre','dependencies':['v'],'branches':{'v':'rejected'}},
    ]}
    execution=launch(client,post(client,'/workflows',data)['id'],projects[0])
    run_agents(client,'texte')
    _,detail=statuses(client,execution)
    post(client,'/control-approvals/'+detail['control_approvals'][0]['id']+'/rejected',{'answer':'Trop long'})
    tick(client)
    states,_=statuses(client,execution)
    assert states['pub']=='skipped' and states['rev']=='queued_remote'
    prompt=[c for c in FakeHermes.calls if c[0]=='submit'][-1][2]['input']
    assert 'Trop long' in prompt and 'rejected' in prompt
    run_agents(client,'repris')
    assert statuses(client,execution)[1]['execution']['status']=='completed'

def test_failure_blocks_control_steps_and_retry_resumes(client):
    _,agents,projects=setup(client)
    data={'name':'Reprise','steps':[
        {'id':'a','name':'A','agent_id':agents[0]['id'],'instructions':'x','max_attempts':2},
        {'id':'c','name':'C','kind':'condition','condition_value':'ok','dependencies':['a']},
        {'id':'o','name':'O','kind':'output','dependencies':['c'],'branches':{'c':'true'}},
    ]}
    execution=launch(client,post(client,'/workflows',data)['id'],projects[0])
    tick(client)
    for snapshot in FakeHermes.snapshots.values():
        snapshot.update(status='failed',error='panne')
    tick(client); tick(client)
    states,detail=statuses(client,execution)
    assert states=={'a':'failed','c':'blocked','o':'blocked'} and detail['execution']['status']=='failed'
    post(client,'/attempts/'+detail['attempts'][0]['id']+'/retry')
    run_agents(client,'ok')
    states,detail=statuses(client,execution)
    assert states=={'a':'completed','c':'completed','o':'completed'} and detail['execution']['status']=='completed'

def test_condition_without_text_fails_rather_than_choosing_a_branch(client):
    _,agents,projects=setup(client)
    data={'name':'Sans texte','steps':[
        {'id':'a','name':'A','agent_id':agents[0]['id'],'instructions':'x'},
        {'id':'c','name':'C','kind':'condition','condition_mode':'not_contains','condition_value':'erreur','dependencies':['a']},
        {'id':'o','name':'O','kind':'output','dependencies':['c'],'branches':{'c':'true'}},
    ]}
    execution=launch(client,post(client,'/workflows',data)['id'],projects[0])
    run_agents(client,'')
    states,detail=statuses(client,execution)
    assert states['c']=='failed' and states['o']=='blocked'
    assert 'ne peut pas être évaluée' in next(t for t in detail['control_tasks'] if t['step_key']=='c')['error']

def test_stop_cancels_pending_human_validation(client):
    _,agents,projects=setup(client)
    saved=post(client,'/workflows',demo(agents[0]['id']))
    execution=launch(client,saved['id'],projects[0])
    run_agents(client,'CONFORME')
    approval=statuses(client,execution)[1]['control_approvals'][0]
    post(client,'/executions/'+execution['id']+'/stop')
    tick(client)
    states,detail=statuses(client,execution)
    assert states['val']=='cancelled' and detail['control_approvals'][0]['status']=='cancelled'
    assert client.post('/api/control-approvals/'+approval['id']+'/approved',json={}).status_code==409

def test_control_tasks_stay_out_of_project_pages(client):
    _,agents,projects=setup(client)
    saved=post(client,'/workflows',demo(agents[0]['id']))
    launch(client,saved['id'],projects[0])
    assert all(t['agent_id'] for t in client.get('/api/state').json()['tasks'])
    assert all(t['agent_id'] for t in client.get('/api/projects/'+projects[0]['id']+'/tasks').json())

def test_workflow_executions_lists_only_its_own(client):
    _,agents,projects=setup(client)
    first=post(client,'/workflows',demo(agents[0]['id']))
    second=post(client,'/workflows',demo(agents[0]['id']))
    execution=launch(client,first['id'],projects[0])
    listed=client.get('/api/workflows/'+first['id']+'/executions').json()
    assert [e['id'] for e in listed]==[execution['id']] and listed[0]['version_number']==1
    assert client.get('/api/workflows/'+second['id']+'/executions').json()==[]

def answer(wf,summary='Résumé'):
    return 'Voici :\n```json\n'+json.dumps({'summary':summary,'workflow':wf})+'\n```'

def ask(client,agent,**extra):
    return post(client,'/workflow-assistant',{'agent_id':agent['id'],'requirement':'Une équipe',**extra})

def finish(client,job,output,status='completed'):
    FakeHermes.snapshots[job['remote_id']].update(status=status,output=output)
    return client.get('/api/workflow-assistant/'+job['id']).json()

def test_assistant_returns_a_validated_proposal_without_saving(client):
    _,agents,_=setup(client)
    job=ask(client,agents[0],current={'name':'Actuel','steps':[]})
    assert job['status']=='running'
    submitted=[c for c in FakeHermes.calls if c[0]=='submit'][-1]
    assert 'Une équipe' in submitted[2]['input'] and agents[1]['id'] in submitted[2]['input'] and 'Actuel' in submitted[2]['input']
    done=finish(client,job,answer(demo(agents[0]['id'])))
    assert done['status']=='completed' and done['summary']=='Résumé'
    assert json.loads(done['proposal_json'])['steps'][0]['kind']=='trigger'
    assert client.get('/api/state').json()['workflows']==[]

def test_assistant_infers_design_context_from_free_text(client):
    _,agents,_=setup(client)
    requirement='Un workflow réutilisable pour comparer des fournisseurs selon le besoin du lancement'
    job=ask(client,agents[0],requirement=requirement)
    prompt=[c for c in FakeHermes.calls if c[0]=='submit'][-1][2]['input']
    assert job['status']=='running'
    assert requirement in prompt
    assert 'CADRAGE À LA CRÉATION' in prompt and 'ADAPTATION À CHAQUE LANCEMENT' in prompt
    assert 'CONTEXTE_EXECUTION' in prompt and 'critères' in prompt
    assert 'pas un inventaire vérifié' in prompt
    assert client.get('/api/state').json()['workflows']==[]

def test_assistant_converts_list_handoffs_to_editable_text(client):
    _,agents,_=setup(client)
    workflow={'name':'Développer une application','steps':[
        {'id':'spec','name':'Spécifier','agent_id':agents[0]['id'],'instructions':'Définir les critères',
         'inputs':['Demande','Contraintes\ntechniques'],'outputs':['Spécification','Tests d’acceptation']},
        {'id':'build','name':'Développer','agent_id':agents[1]['id'],'instructions':'Créer et tester',
         'dependencies':['spec'],'inputs':'Spécification','outputs':[]}]}
    job=ask(client,agents[0])
    done=finish(client,job,answer(workflow))
    assert done['status']=='completed' and done['diagnostic'] is None
    proposed=json.loads(done['proposal_json'])
    assert proposed['steps'][0]['inputs']=='Demande\nContraintes\ntechniques'
    assert proposed['steps'][0]['outputs']=='Spécification\nTests d’acceptation'
    assert proposed['steps'][1]['inputs']=='Spécification' and proposed['steps'][1]['outputs']==''
    assert client.get('/api/state').json()['workflows']==[]
    # The resulting proposal must remain valid through the editor's save route.
    saved=post(client,'/workflows',proposed)
    assert saved['name']==workflow['name']

@pytest.mark.parametrize('value',[None,{'document':'Spec'},['Spec',{'document':'Contraintes'}],['Spec',42]])
def test_assistant_still_refuses_malformed_handoffs(client,value):
    _,agents,_=setup(client)
    workflow={'name':'Équipe','steps':[{'id':'build','name':'Développer','agent_id':agents[0]['id'],
        'instructions':'Créer et tester','inputs':value}]}
    done=finish(client,ask(client,agents[0]),answer(workflow))
    assert done['status']=='failed' and done['proposal_json'] is None
    assert 'workflow.steps.0.inputs' in done['diagnostic']

def test_each_launch_receives_its_own_need_and_published_context(client):
    _,agents,projects=setup(client)
    data={'name':'Comparer des fournisseurs','description':'Comparer des offres ; périmètre : achats',
          'steps':[{'id':'analyse','name':'Analyser','agent_id':agents[0]['id'],
                    'instructions':'Comparer selon les critères du besoin','outputs':'Recommandation justifiée'}]}
    saved=post(client,'/workflows',data)
    version=post(client,'/workflows/'+saved['id']+'/publish')
    changed={**data,'description':'Brouillon hors exécution'}
    assert client.put('/api/workflows/'+saved['id'],json=changed).status_code==200
    needs=['Comparer des hébergeurs pour une boutique française',
           'Comparer des transporteurs pour des livraisons en Espagne',None]
    for index,need in enumerate(needs):
        parameters={'demande':need} if need else {}
        post(client,'/versions/'+version['id']+'/launch',
             {'project_ids':[projects[0]['id']],'parameters':parameters},
             headers={'Idempotency-Key':f'adaptation-{index}'})
        tick(client)
        prompt=[c for c in FakeHermes.calls if c[0]=='submit'][-1][2]['input']
        assert 'Objectif global : Comparer des offres ; périmètre : achats' in prompt
        assert 'Brouillon hors exécution' not in prompt
        assert 'ADAPTATION AU BESOIN DE CETTE EXÉCUTION' in prompt
        assert 'Sans nouvelle demande, pars du cadrage publié.' in prompt
        assert 'Comparer selon les critères du besoin' in prompt
        assert 'Recommandation justifiée' in prompt
        if need:
            assert need in prompt
        for other in needs:
            if other and other!=need:
                assert other not in prompt, 'aucune fuite du besoin entre les exécutions'
        complete_all()
        tick(client)

def test_standalone_task_keeps_its_own_mission(client):
    _,agents,projects=setup(client)
    task=post(client,'/projects/'+projects[0]['id']+'/tasks',
              {'name':'Tâche seule','instructions':'Corriger le menu','agent_id':agents[0]['id']})
    post(client,'/tasks/'+task['id']+'/launch',headers={'Idempotency-Key':'standalone-context'})
    tick(client)
    prompt=[c for c in FakeHermes.calls if c[0]=='submit'][-1][2]['input']
    assert 'Corriger le menu' in prompt
    assert 'ADAPTATION AU BESOIN DE CETTE EXÉCUTION' not in prompt

@pytest.mark.parametrize('output',['pas de json','{"workflow":','{"summary":"x"}'])
def test_assistant_refuses_unusable_answers(client,output):
    _,agents,_=setup(client)
    done=finish(client,ask(client,agents[0]),output)
    assert done['status']=='failed' and done['proposal_json'] is None and 'Proposition refusée' in done['diagnostic']

def test_assistant_refuses_invented_agents_and_cycles(client):
    _,agents,_=setup(client)
    done=finish(client,ask(client,agents[0]),answer(demo('agent-invente')))
    assert done['status']=='failed' and 'catalogue' in done['diagnostic']
    cyclic={'name':'C','steps':[{'id':'a','name':'A','kind':'aggregate','dependencies':['b']},{'id':'b','name':'B','kind':'aggregate','dependencies':['a']}]}
    done=finish(client,ask(client,agents[1]),answer(cyclic))
    assert done['status']=='failed' and 'cycle' in done['diagnostic']

def test_assistant_can_be_stopped_and_holds_the_profile_while_active(client):
    _,agents,projects=setup(client)
    job=ask(client,agents[0])
    assert client.post('/api/workflow-assistant',json={'agent_id':agents[0]['id'],'requirement':'Autre'}).status_code==409
    data={'name':'Attente','steps':[{'id':'a','name':'A','agent_id':agents[0]['id'],'instructions':'x'}]}
    execution=launch(client,post(client,'/workflows',data)['id'],projects[0])
    tick(client)
    assert statuses(client,execution)[0]['a']=='queued', 'une étape attend que le profil soit libre'
    assert post(client,'/workflow-assistant/'+job['id']+'/stop')['status']=='stopping'
    assert ('control',agents[0]['profile'],job['remote_id'],'stop',{}) in FakeHermes.calls
    assert client.get('/api/workflow-assistant/'+job['id']).json()['status']=='interrupted'
    tick(client)
    assert statuses(client,execution)[0]['a']=='queued_remote'

def test_assistant_reports_a_lost_connection(client):
    _,agents,_=setup(client)
    job=ask(client,agents[0])
    FakeHermes.disconnected=True
    assert client.get('/api/workflow-assistant/'+job['id']).json()['status']=='disconnected'
