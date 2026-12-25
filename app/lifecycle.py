"""Local changes only. Do not send destructive requests to Hermes."""
import sqlite3
import json
from datetime import datetime, timedelta, timezone

from fastapi import HTTPException
from pydantic import BaseModel

from app.db import now, dump
from app.scheduler import TERMINAL


class Selection(BaseModel):
    ids: list[str]
    files: bool = False


def ensure_idle(tx, identifier):
    row = tx.execute('SELECT status FROM executions WHERE id=?', (identifier,)).fetchone()
    if not row:
        raise HTTPException(404, 'Exécution introuvable.')
    states = tx.execute('SELECT status FROM attempts WHERE execution_id=?', (identifier,))
    if row[0] not in TERMINAL or any(s[0] not in TERMINAL for s in states):
        raise HTTPException(409, 'Exécution active ou à réconcilier.')


def drop_execution(tx, identifier):
    ensure_idle(tx, identifier)
    tx.execute('DELETE FROM deliverables WHERE task_id IN (SELECT id FROM tasks WHERE execution_id=?)',(identifier,))
    for table in ('agent_questions', 'events', 'control_approvals', 'execution_projects'):
        tx.execute(f'DELETE FROM {table} WHERE execution_id=?', (identifier,))
    sessions = tx.execute('SELECT session_id FROM attempt_sessions WHERE attempt_id IN (SELECT id FROM attempts WHERE execution_id=?)',(identifier,)).fetchall()
    for table in ('deliverables', 'attempt_sessions', 'hermes_runs', 'approvals'):
        tx.execute(f'DELETE FROM {table} WHERE attempt_id IN (SELECT id FROM attempts WHERE execution_id=?)', (identifier,))
    for session in sessions:
        tx.execute('DELETE FROM hermes_sessions WHERE id=? AND NOT EXISTS (SELECT 1 FROM attempt_sessions WHERE session_id=?)',(session[0],session[0]))
    tx.execute('DELETE FROM attempts WHERE execution_id=?', (identifier,))
    tx.execute('DELETE FROM tasks WHERE execution_id=?', (identifier,))
    tx.execute('DELETE FROM executions WHERE id=?', (identifier,))


def install_lifecycle(app, db, settings):
    def remove(ids, files=False, workflow=None):
        with db.connect() as tx:
            tx.execute('BEGIN IMMEDIATE')
            if workflow:
                if not tx.execute('SELECT 1 FROM workflows WHERE id=?', (workflow,)).fetchone():
                    raise HTTPException(404)
                runs = tx.execute('''SELECT e.id,v.number,v.definition_json FROM executions e
                    JOIN workflow_versions v ON e.version_id=v.id WHERE v.workflow_id=?''', (workflow,)).fetchall()
                for run in runs:
                    ensure_idle(tx, run['id'])
                    if ids is None:
                        tx.execute('INSERT INTO execution_snapshots VALUES (?,?)', (run['id'], dump(dict(run))))
                        tx.execute('UPDATE executions SET version_id=NULL WHERE id=?', (run['id'],))
                    else:
                        ids.append(run['id'])
            for identifier in set(ids or []):
                drop_execution(tx, identifier)
                db.audit('execution.delete', identifier, db=tx)
            if workflow:
                steps = 'SELECT id FROM workflow_steps WHERE version_id IN (SELECT id FROM workflow_versions WHERE workflow_id=?)'
                tx.execute(f'DELETE FROM step_dependencies WHERE step_id IN ({steps}) OR dependency_id IN ({steps})', (workflow,workflow))
                tx.execute(f'DELETE FROM workflow_steps WHERE id IN ({steps})', (workflow,))
                tx.execute('DELETE FROM workflow_versions WHERE workflow_id=?', (workflow,))
                tx.execute('DELETE FROM workflows WHERE id=?', (workflow,))
                db.audit('workflow.delete', workflow, db=tx)
        if files:
            for identifier in ids or []:
                app.state.purge_results(identifier)
        return {'ok': True}

    @app.delete('/api/workflows/{identifier}')
    async def delete_workflow(identifier: str, history: bool=False, files: bool=False):
        if files and not history:
            raise HTTPException(422, 'Sélectionnez aussi la suppression de l’historique.')
        return remove([] if history else None, files, identifier)

    @app.delete('/api/executions/{identifier}')
    async def delete_execution(identifier: str, files: bool=False):
        return remove([identifier], files)

    @app.get('/api/history/finished')
    async def finished():
        return db.rows("SELECT id,status,created_at FROM executions WHERE status IN ('completed','failed','interrupted','cancelled')")

    @app.post('/api/executions/bulk-delete')
    async def bulk(selection: Selection):
        return remove(selection.ids, selection.files)

    @app.post('/api/{kind}/{identifier}/restore')
    async def restore(kind: str, identifier: str):
        if kind not in ('agents','workflows','projects'):
            raise HTTPException(404)
        with db.connect() as tx:
            if not tx.execute(f'UPDATE {kind} SET archived_at=NULL, updated_at=? WHERE id=?', (now(),identifier)).rowcount:
                raise HTTPException(404)
            db.audit(kind+'.restore',identifier,db=tx)
        return {'ok': True}

    @app.delete('/api/agents/{identifier}')
    async def delete_agent(identifier: str):
        with db.connect() as tx:
            tx.execute('BEGIN IMMEDIATE')
            agent = tx.execute('SELECT * FROM agents WHERE id=?',(identifier,)).fetchone()
            if not agent:
                raise HTTPException(404)
            definitions = tx.execute('SELECT draft_json FROM workflows UNION ALL SELECT definition_json FROM workflow_versions')
            for definition, in definitions:
                if any(identifier in (s.get('agent_id'),s.get('question_agent_id')) for s in json.loads(definition)['steps']):
                    raise HTTPException(409, 'Agent utilisé par un workflow ou une version publiée.')
            if any(row[0] not in TERMINAL for row in tx.execute('SELECT status FROM attempts WHERE agent_id=?',(identifier,))):
                raise HTTPException(409, 'Agent en cours d’exécution.')
            tx.execute('INSERT OR IGNORE INTO excluded_profiles VALUES (?,?)',(agent['connection_id'],agent['profile']))
            tx.execute('DELETE FROM skill_installations WHERE agent_id=?',(identifier,))
            try:
                tx.execute('DELETE FROM agents WHERE id=?',(identifier,))
            except sqlite3.IntegrityError:
                raise HTTPException(409,'Agent lié à des tâches ou à des historiques. Archivez-le ou supprimez les dépendances.')
            db.audit('agent.delete',identifier,db=tx)
        return {'ok':True}

    @app.delete('/api/connections/{identifier}')
    async def delete_connection(identifier: str):
        if identifier == 'configured':
            raise HTTPException(409,'Modifier la connexion dans config.yaml.')
        with db.connect() as tx:
            if not tx.execute('DELETE FROM connections WHERE id=?',(identifier,)).rowcount:
                raise HTTPException(404)
        return {'ok':True}

    def cleanup():
        days = int(settings.get('history',{}).get('retention_days',0))
        if days > 0:
            cutoff = (datetime.now(timezone.utc)-timedelta(days=days)).isoformat()
            for item in db.rows('SELECT id FROM executions WHERE updated_at<?',(cutoff,)):
                try:
                    remove([item['id']])
                except HTTPException as error:
                    if error.status_code != 409:
                        raise
    return cleanup
