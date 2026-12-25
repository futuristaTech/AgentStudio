CREATE TABLE connections (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, agent_url TEXT NOT NULL, dashboard_url TEXT NOT NULL,
 agent_secret_env TEXT NOT NULL, dashboard_secret_env TEXT NOT NULL,
 health_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE agents (
 id TEXT PRIMARY KEY, connection_id TEXT NOT NULL REFERENCES connections(id), profile TEXT NOT NULL,
 name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '', instructions TEXT NOT NULL DEFAULT '',
 archived_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, hermes_metadata_json TEXT NOT NULL DEFAULT '{}', hermes_synced_at TEXT, UNIQUE(connection_id,profile)
);
CREATE TABLE skills (
 id TEXT PRIMARY KEY, connection_id TEXT NOT NULL REFERENCES connections(id), name TEXT NOT NULL, source TEXT,
 ref TEXT, metadata_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
 UNIQUE(connection_id,name)
);
CREATE TABLE skill_installations (
 id TEXT PRIMARY KEY, skill_id TEXT NOT NULL REFERENCES skills(id), agent_id TEXT NOT NULL REFERENCES agents(id),
 enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
 UNIQUE(skill_id,agent_id)
);
CREATE TABLE projects (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', path TEXT NOT NULL UNIQUE,
 git_url TEXT, instructions TEXT NOT NULL DEFAULT '', archived_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE workflows (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', draft_json TEXT NOT NULL,
 archived_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE workflow_versions (
 id TEXT PRIMARY KEY, workflow_id TEXT NOT NULL REFERENCES workflows(id), number INTEGER NOT NULL,
 definition_json TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(workflow_id,number)
);
CREATE TRIGGER immutable_version_update BEFORE UPDATE ON workflow_versions BEGIN SELECT RAISE(ABORT,'Version immuable'); END;
CREATE TABLE workflow_steps (
 id TEXT PRIMARY KEY, version_id TEXT NOT NULL REFERENCES workflow_versions(id), step_key TEXT NOT NULL,
 agent_id TEXT NOT NULL REFERENCES agents(id), definition_json TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(version_id,step_key)
);
CREATE TABLE step_dependencies (
 step_id TEXT NOT NULL REFERENCES workflow_steps(id), dependency_id TEXT NOT NULL REFERENCES workflow_steps(id),
 PRIMARY KEY(step_id,dependency_id), CHECK(step_id<>dependency_id)
);
CREATE TABLE executions (
 id TEXT PRIMARY KEY, version_id TEXT REFERENCES workflow_versions(id), name TEXT NOT NULL, status TEXT NOT NULL,
 parameters_json TEXT NOT NULL, idempotency_key TEXT NOT NULL UNIQUE, fingerprint TEXT NOT NULL,
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL
, stop_requested_at TEXT);
CREATE TABLE execution_projects (
 execution_id TEXT NOT NULL REFERENCES executions(id), project_id TEXT NOT NULL REFERENCES projects(id),
 PRIMARY KEY(execution_id,project_id)
);
CREATE TABLE tasks (
 id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), execution_id TEXT REFERENCES executions(id),
 step_key TEXT, name TEXT NOT NULL, instructions TEXT NOT NULL, agent_id TEXT REFERENCES agents(id),
 status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
, branch TEXT, output TEXT, error TEXT);
CREATE TABLE attempts (
 id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), execution_id TEXT NOT NULL REFERENCES executions(id),
 agent_id TEXT NOT NULL REFERENCES agents(id), number INTEGER NOT NULL, status TEXT NOT NULL,
 idempotency_key TEXT NOT NULL UNIQUE, request_json TEXT, submitted_at TEXT, error TEXT,
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL, requested_model TEXT, requested_provider TEXT, actual_model TEXT, actual_provider TEXT, model_runtime_json TEXT NOT NULL DEFAULT '{}', parent_attempt_id TEXT REFERENCES attempts(id), question_id TEXT, UNIQUE(task_id,number)
);
CREATE TABLE hermes_runs (
 id TEXT PRIMARY KEY, attempt_id TEXT NOT NULL REFERENCES attempts(id), connection_id TEXT NOT NULL REFERENCES connections(id),
 remote_id TEXT NOT NULL, profile TEXT NOT NULL, snapshot_json TEXT NOT NULL DEFAULT '{}',
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(connection_id,profile,remote_id)
);
CREATE TABLE hermes_sessions (
 id TEXT PRIMARY KEY, connection_id TEXT NOT NULL REFERENCES connections(id), profile TEXT NOT NULL,
 remote_id TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(connection_id,profile,remote_id)
);
CREATE TABLE attempt_sessions (
 attempt_id TEXT NOT NULL REFERENCES attempts(id), session_id TEXT NOT NULL REFERENCES hermes_sessions(id), PRIMARY KEY(attempt_id,session_id)
);
CREATE TABLE events (
 seq INTEGER PRIMARY KEY AUTOINCREMENT, execution_id TEXT REFERENCES executions(id), attempt_id TEXT REFERENCES attempts(id),
 origin TEXT NOT NULL, dedup_key TEXT NOT NULL, kind TEXT NOT NULL, payload_json TEXT NOT NULL, created_at TEXT NOT NULL,
 UNIQUE(origin,dedup_key)
);
CREATE TABLE approvals (
 id TEXT PRIMARY KEY, attempt_id TEXT NOT NULL REFERENCES attempts(id), remote_request_id TEXT,
 kind TEXT NOT NULL, status TEXT NOT NULL, payload_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE deliverables (
 id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), attempt_id TEXT REFERENCES attempts(id),
 kind TEXT NOT NULL, reference TEXT NOT NULL, metadata_json TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE audit (
 id TEXT PRIMARY KEY, actor TEXT NOT NULL, action TEXT NOT NULL, entity_id TEXT NOT NULL,
 details_json TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX attempt_status ON attempts(status,agent_id);
CREATE INDEX task_project ON tasks(project_id,created_at);
CREATE INDEX event_execution ON events(execution_id,seq);
CREATE INDEX execution_status ON executions(status,created_at);
CREATE INDEX audit_entity ON audit(entity_id,created_at);
CREATE TABLE model_tests (
 id TEXT PRIMARY KEY, connection_id TEXT NOT NULL REFERENCES connections(id),
 profile TEXT NOT NULL, requested_model TEXT NOT NULL, requested_provider TEXT NOT NULL,
 actual_model TEXT, actual_provider TEXT, model_runtime_json TEXT NOT NULL DEFAULT '{}',
 remote_id TEXT, status TEXT NOT NULL, diagnostic TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
, agent_id TEXT REFERENCES agents(id), output TEXT, activity_json TEXT NOT NULL DEFAULT '[]', input TEXT, session_id TEXT, parent_id TEXT REFERENCES model_tests(id), root_id TEXT REFERENCES model_tests(id), question_id TEXT);
CREATE TABLE control_approvals (
 id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), execution_id TEXT NOT NULL REFERENCES executions(id),
 question TEXT NOT NULL, status TEXT NOT NULL, answer TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX control_approval_execution ON control_approvals(execution_id,status);
CREATE TABLE assistant_jobs (
 id TEXT PRIMARY KEY, connection_id TEXT NOT NULL REFERENCES connections(id), agent_id TEXT NOT NULL REFERENCES agents(id),
 profile TEXT NOT NULL, requirement TEXT NOT NULL, base_json TEXT, remote_id TEXT, status TEXT NOT NULL,
 summary TEXT, proposal_json TEXT, diagnostic TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
, inventory_json TEXT NOT NULL DEFAULT '{}', agent_proposals_json TEXT NOT NULL DEFAULT '[]', skill_requirements_json TEXT NOT NULL DEFAULT '[]', force_new_agents INTEGER NOT NULL DEFAULT 0 CHECK (force_new_agents IN (0,1)));
CREATE INDEX assistant_job_status ON assistant_jobs(status);
CREATE TABLE skill_batches (
 id TEXT PRIMARY KEY, agent_id TEXT NOT NULL REFERENCES agents(id),
 source TEXT NOT NULL, revision TEXT NOT NULL, status TEXT NOT NULL,
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE skill_batch_items (
 id TEXT PRIMARY KEY, batch_id TEXT NOT NULL REFERENCES skill_batches(id),
 name TEXT NOT NULL, path TEXT NOT NULL, source TEXT NOT NULL,
 content TEXT NOT NULL, files_json TEXT NOT NULL, status TEXT NOT NULL,
 action_name TEXT, diagnostic TEXT, updated_at TEXT NOT NULL,
 UNIQUE(batch_id,path)
);
CREATE INDEX model_tests_agent_history ON model_tests(agent_id, created_at DESC);
CREATE TABLE agent_questions (
 id TEXT PRIMARY KEY, scope TEXT NOT NULL CHECK(scope IN ('test','execution')),
 test_id TEXT REFERENCES model_tests(id), execution_id TEXT REFERENCES executions(id),
 attempt_id TEXT REFERENCES attempts(id), task_id TEXT REFERENCES tasks(id),
 agent_id TEXT NOT NULL REFERENCES agents(id), connection_id TEXT NOT NULL REFERENCES connections(id),
 profile TEXT NOT NULL, remote_run_id TEXT NOT NULL, session_id TEXT NOT NULL,
 question TEXT NOT NULL, choices_json TEXT NOT NULL DEFAULT '[]', context TEXT NOT NULL DEFAULT '',
 mode TEXT NOT NULL, route TEXT NOT NULL CHECK(route IN ('human','agent')), responder_agent_id TEXT REFERENCES agents(id),
 status TEXT NOT NULL CHECK(status IN ('pending_human','routing','answered','cancelled')),
 responder_status TEXT, responder_run_id TEXT, responder_submitted_at TEXT, responder_error TEXT,
 answer TEXT, answered_by TEXT CHECK(answered_by IN ('human','agent')), answered_by_agent_id TEXT REFERENCES agents(id),
 resume_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, answered_at TEXT,
 UNIQUE(connection_id,profile,remote_run_id)
);
CREATE INDEX agent_question_execution ON agent_questions(execution_id,created_at);
CREATE INDEX agent_question_test ON agent_questions(test_id);
CREATE INDEX agent_question_status ON agent_questions(status);
CREATE TABLE excluded_profiles(connection_id TEXT,profile TEXT,PRIMARY KEY(connection_id,profile));
CREATE TABLE execution_snapshots(execution_id TEXT PRIMARY KEY REFERENCES executions(id) ON DELETE CASCADE,version_json TEXT NOT NULL);
CREATE TABLE artifacts(id TEXT PRIMARY KEY,execution_id TEXT NOT NULL,name TEXT NOT NULL,size INTEGER NOT NULL,created_at TEXT NOT NULL, UNIQUE(execution_id,name));
PRAGMA user_version=1;
CREATE TABLE result_sync(execution_id TEXT PRIMARY KEY REFERENCES executions(id) ON DELETE CASCADE);
