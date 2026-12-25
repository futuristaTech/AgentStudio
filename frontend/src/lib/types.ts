// The editor works on nodes and edges; convert.ts maps them to the API's steps and dependencies.

export type NodeType = "trigger" | "agent" | "condition" | "approval" | "aggregate" | "output";

export interface IRNode {
  id: string;
  type: NodeType;
  label: string;
  config: Record<string, unknown>;
  position?: { x: number; y: number } | null;
}

export interface IREdge {
  id: string;
  source: string;
  target: string;
  branch?: string | null;
}

export interface WorkflowIR {
  name: string;
  description: string;
  nodes: IRNode[];
  edges: IREdge[];
}

/** Mirrors Step in app/models.py. */
/** Who answers a question asked by a step's agent: a person in the UI, or another agent. */
export type QuestionMode = "human" | "agent";

export interface ApiStep {
  id: string;
  name: string;
  kind?: NodeType;
  agent_id?: string | null;
  instructions?: string;
  inputs?: string;
  outputs?: string;
  dependencies?: string[];
  branches?: Record<string, string>;
  target?: string;
  human_validation?: boolean;
  max_attempts?: number;
  timeout_seconds?: number;
  question_mode?: QuestionMode;
  question_agent_id?: string | null;
  condition_mode?: "contains" | "not_contains";
  condition_value?: string;
  message?: string;
  position?: { x: number; y: number } | null;
}

export interface ApiDefinition {
  name: string;
  description?: string;
  steps: ApiStep[];
}

export interface Agent {
  id: string;
  connection_id: string;
  profile: string;
  name: string;
  description: string;
  model: string;
  archived_at: string | null;
  hermes_metadata_json?: string;
}

export interface Project {
  id: string;
  name: string;
  path: string;
  archived_at: string | null;
}

export interface WorkflowRow {
  id: string;
  name: string;
  description: string;
  draft_json: string;
  archived_at: string | null;
  updated_at: string;
}

export interface VersionRow {
  id: string;
  workflow_id: string;
  number: number;
  definition_json: string;
  created_at: string;
}

export interface StudioState {
  agents: Agent[];
  projects: Project[];
  workflows: WorkflowRow[];
  versions: VersionRow[];
  connections: { id: string; name: string }[];
  limits: { parallelism: number; project_root: string; test_double: boolean };
}

export interface ExecutionRow {
  id: string;
  name: string;
  status: string;
  version_id: string | null;
  version_number?: number;
  parameters_json: string;
  stop_requested_at?: string | null;
  created_at: string;
}

export interface AttemptRow {
  id: string;
  task_id: string;
  name: string;
  project_id: string;
  step_key: string | null;
  agent_name: string;
  number: number;
  status: string;
  error: string | null;
  request_json: string | null;
  requested_model: string | null;
  requested_provider: string | null;
  actual_model: string | null;
  actual_provider: string | null;
  parent_attempt_id?: string | null;
  question_id?: string | null;
}

/** Public timeline entry built by the server from Hermes events: filtered, redacted and truncated. */
export interface ActivityEntry {
  kind: string;
  at: string;
  text?: string;
  tool?: string;
  duration?: number;
  failed?: boolean;
  preview?: string;
  command?: string;
  description?: string;
  choice?: string | null;
  message?: string;
}

export interface EventRow {
  seq: number;
  attempt_id: string | null;
  origin: string;
  kind: string;
  payload_json: string;
  created_at: string;
}

export interface AgentQuestion {
  id: string;
  scope: "test" | "execution";
  attempt_id: string | null;
  task_id: string | null;
  agent_id: string;
  agent_name: string | null;
  session_id: string;
  question: string;
  choices: string[];
  context: string;
  mode: string;
  mode_label: string;
  route: QuestionMode;
  responder_agent_id: string | null;
  responder_name: string | null;
  status: "pending_human" | "routing" | "answered" | "cancelled";
  responder_status: string | null;
  responder_error: string | null;
  answer: string | null;
  answered_by: "human" | "agent" | null;
  answered_by_name: string | null;
  resume_id: string | null;
  created_at: string;
  answered_at: string | null;
}

export interface ControlTask {
  id: string;
  step_key: string;
  project_id: string;
  status: string;
  branch: string | null;
  output: string | null;
  error: string | null;
}

export interface ControlApproval {
  id: string;
  task_id: string;
  step_key: string;
  project_id: string;
  question: string;
  status: string;
  answer: string | null;
}

export interface ApprovalRow {
  id: string;
  attempt_id: string;
  remote_request_id: string | null;
  kind: "studio" | "hermes";
  status: string;
  payload_json: string;
}

export interface ExecutionDetail {
  execution: ExecutionRow;
  definition: ApiDefinition | null;
  version_number: number | null;
  projects: Project[];
  attempts: AttemptRow[];
  runs: { attempt_id: string; snapshot_json: string }[];
  approvals: ApprovalRow[];
  control_tasks: ControlTask[];
  control_approvals: ControlApproval[];
  questions?: AgentQuestion[];
  events?: EventRow[];
  live_attempts?: string[];
}

export interface AssistantJob {
  id: string;
  status: string;
  summary: string | null;
  proposal_json: string | null;
  diagnostic: string | null;
  agent_proposals_json: string;
  skill_requirements_json: string;
}

export interface AssistantAgentProposal {
  id: string;
  kind: "create" | "update";
  status: "pending" | "applying" | "completed" | "rejected" | "unknown";
  agent_id?: string;
  source_agent_id?: string;
  resolved_agent_id?: string;
  profile?: string;
  name?: string;
  description?: string;
  reason: string;
  instructions: string;
  before_instructions?: string;
}

export interface AssistantSkillRequirement {
  target_agent_id: string;
  name: string;
  reason: string;
  status: "verified" | "missing" | "unavailable";
}

export const BRANCHES: Partial<Record<NodeType, string[]>> = {
  condition: ["true", "false"],
  approval: ["approved", "rejected"],
};

export const BRANCH_LABELS: Record<string, string> = { true: "Oui", false: "Non", approved: "Approuvé", rejected: "Refusé" };

export const NODE_TITLES: Record<NodeType, string> = {
  trigger: "Déclencheur",
  agent: "Agent",
  condition: "Condition",
  approval: "Validation humaine",
  aggregate: "Agrégation",
  output: "Sortie",
};
