import hashlib
import json
import os
from pathlib import PurePosixPath
from fastapi import HTTPException
from app.db import Database, uid, now, dump
from app.models import Workflow, validate_graph

def required(db, table, identifier):
    item = db.one(f'SELECT * FROM {table} WHERE id=?', (identifier,))
    if not item:
        raise HTTPException(404, 'Objet introuvable.')
    return item

def project_path(path: str):
    root = PurePosixPath(os.getenv('STUDIO_PROJECT_ROOT', '/opt/data/agent-studio/projects'))
    p = PurePosixPath(path)
    if '..' in p.parts or not p.is_absolute() or p == root or not p.is_relative_to(root) or '\\' in path or '\x00' in path:
        raise ValueError(f'Le chemin doit être un sous-répertoire absolu de {root}, sans traversée.')
    return str(p)

class Studio:
    def __init__(self, db: Database):
        self.db = db

    def check(self, definition: Workflow):
        validate_graph(definition)
        for step in definition.steps:
            if step.kind!='agent':
                if step.target!='*':
                    raise ValueError(f'L’étape {step.id} s’applique à tous les projets : seule une étape Agent peut cibler un projet.')
                continue
            agent = required(self.db, 'agents', step.agent_id)
            if agent['archived_at']:
                raise ValueError('Agent archivé.')
            if step.question_mode=='agent':
                responder = self.db.one('SELECT * FROM agents WHERE id=?', (step.question_agent_id,))
                if not responder or responder['archived_at']:
                    raise ValueError(f'L’étape {step.id} : l’agent répondant est introuvable ou archivé.')
                if (responder['connection_id'],responder['profile'])==(agent['connection_id'],agent['profile']):
                    raise ValueError(f'L’étape {step.id} : un agent ne peut pas répondre à ses propres questions.')
            if step.target!='*':
                project=required(self.db,'projects',step.target)
                if project['archived_at']:
                    raise ValueError('Projet cible archivé.')

    def workflow(self, definition: Workflow, identifier=None):
        self.check(definition)
        data = definition.model_dump()
        timestamp = now()
        with self.db.connect() as tx:
            if identifier:
                old = required(self.db, 'workflows', identifier)
                if old['archived_at']:
                    raise ValueError('Workflow archivé.')
                tx.execute('UPDATE workflows SET name=?,description=?,draft_json=?,updated_at=? WHERE id=?',
                    (data['name'],data['description'],dump(data),timestamp,identifier))
            else:
                identifier = uid()
                self.db.insert('workflows', dict(id=identifier,name=data['name'],description=data['description'],
                    draft_json=dump(data),created_at=timestamp,updated_at=timestamp),tx)
            self.db.audit('workflow.save',identifier,db=tx)
        return required(self.db,'workflows',identifier)

    def publish(self, identifier):
        workflow = required(self.db, 'workflows', identifier)
        if workflow['archived_at']:
            raise ValueError('Workflow archivé.')
        definition = Workflow.model_validate_json(workflow['draft_json'])
        validate_graph(definition)
        with self.db.connect() as tx:
            tx.execute('BEGIN IMMEDIATE')
            number = tx.execute('SELECT COALESCE(MAX(number),0)+1 FROM workflow_versions WHERE workflow_id=?',(identifier,)).fetchone()[0]
            version = self.db.insert('workflow_versions',dict(id=uid(),workflow_id=identifier,number=number,
                definition_json=dump(definition.model_dump()),created_at=now()),tx)
            # Only agent steps have rows here: the table requires an agent. The definition stays the source of truth.
            agent_steps = [s for s in definition.steps if s.kind=='agent']
            keys = {s.id:uid() for s in agent_steps}
            for s in agent_steps:
                self.db.insert('workflow_steps',dict(id=keys[s.id],version_id=version['id'],step_key=s.id,
                    agent_id=s.agent_id,definition_json=dump(s.model_dump()),created_at=now()),tx)
            for s in agent_steps:
                for dep in set(s.dependencies)&set(keys):
                    tx.execute('INSERT INTO step_dependencies VALUES (?,?)',(keys[s.id],keys[dep]))
            self.db.audit('workflow.publish',version['id'],db=tx)
        return version

    def launch(self, version_id, project_ids, parameters, key, task_id=None):
        if not key or len(key)>200:
            raise ValueError('En-tête Idempotency-Key requis, 200 caractères maximum.')
        fingerprint = hashlib.sha256(dump([version_id, sorted(set(project_ids)), parameters, task_id]).encode()).hexdigest()
        version = required(self.db,'workflow_versions',version_id) if version_id else None
        if version and required(self.db,'workflows',version['workflow_id'])['archived_at']:
            raise ValueError('Workflow archivé.')
        definition = json.loads(version['definition_json']) if version else None
        projects = [required(self.db,'projects',p) for p in set(project_ids)]
        if any(p['archived_at'] for p in projects):
            raise ValueError('Projet archivé.')
        timestamp, execution_id = now(), uid()
        with self.db.connect() as tx:
            tx.execute('BEGIN IMMEDIATE')
            old = tx.execute('SELECT * FROM executions WHERE idempotency_key=?',(key,)).fetchone()
            if old:
                if old['fingerprint'] != fingerprint:
                    raise HTTPException(409,'Clé d’idempotence déjà utilisée avec des paramètres différents.')
                return dict(old)
            execution = self.db.insert('executions',dict(id=execution_id,version_id=version_id,
                name=definition['name'] if definition else 'Tâche indépendante',status='queued',parameters_json=dump(parameters),
                idempotency_key=key,fingerprint=fingerprint,created_at=timestamp,updated_at=timestamp),tx)
            for project in projects:
                tx.execute('INSERT INTO execution_projects VALUES (?,?)',(execution_id,project['id']))
                if definition:
                    for step in definition['steps']:
                        if step['target'] not in ('*',project['id']):
                            continue
                        task = dict(id=uid(),project_id=project['id'],execution_id=execution_id,step_key=step['id'],
                            name=step['name'],instructions=step['instructions'],agent_id=step['agent_id'],status='queued',created_at=timestamp,updated_at=timestamp)
                        self.db.insert('tasks',task,tx)
                        # A task without agent is a control step: the scheduler resolves it without Hermes.
                        if step.get('kind','agent')=='agent':
                            self.add_attempt(tx,task,execution_id)
                else:
                    task = required(self.db,'tasks',task_id)
                    if task['project_id'] != project['id']:
                        raise ValueError('Projet incohérent.')
                    active = tx.execute("SELECT 1 FROM attempts WHERE task_id=? AND status NOT IN ('completed','failed','cancelled','interrupted')",(task_id,)).fetchone()
                    if active:
                        raise HTTPException(409,'Une tentative est déjà en cours ou doit être réconciliée.')
                    self.add_attempt(tx,task,execution_id)
                    tx.execute("UPDATE tasks SET status='queued',updated_at=? WHERE id=?",(timestamp,task_id))
            if not tx.execute('SELECT 1 FROM attempts WHERE execution_id=?',(execution_id,)).fetchone():
                raise ValueError('Aucune étape Agent ne cible les projets sélectionnés.')
            # Missing target prerequisites are rejected instead of being silently skipped.
            if definition:
                for project in projects:
                    present = {r[0] for r in tx.execute('SELECT step_key FROM tasks WHERE execution_id=? AND project_id=?',(execution_id,project['id']))}
                    for step in definition['steps']:
                        if step['id'] in present and not set(step['dependencies']) <= present:
                            raise ValueError('Une dépendance ne cible pas le même projet.')
            self.db.audit('execution.launch',execution_id,db=tx)
        return execution

    def add_attempt(self, tx, task, execution_id, parent=None, question=None):
        agent = required(self.db,'agents',task['agent_id'])
        if agent['archived_at']:
            raise ValueError('Agent archivé.')
        number = tx.execute('SELECT COALESCE(MAX(number),0)+1 FROM attempts WHERE task_id=?',(task['id'],)).fetchone()[0]
        return self.db.insert('attempts',dict(id=uid(),task_id=task['id'],execution_id=execution_id,agent_id=task['agent_id'],number=number,
            status='queued',idempotency_key=uid(),parent_attempt_id=parent,question_id=question,created_at=now(),updated_at=now()),tx)
