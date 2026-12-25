// Mirrors validate_graph and Step in app/models.py (errors the API refuses) and app/scheduler.py (what a run would really do).

import { hasPath } from "./graph";
import { BRANCHES, BRANCH_LABELS, NODE_TITLES, type Agent, type IRNode, type WorkflowIR } from "./types";

export type Severity = "error" | "warning";

export interface Issue {
  severity: Severity;
  code: string;
  message: string;
  nodeId?: string;
  edgeId?: string;
}

const nameOf = (n: IRNode) => `« ${n.label || NODE_TITLES[n.type]} »`;

/** Nodes left once everything with a resolvable order is removed: they sit on or behind a cycle. */
function cycleNodes(ir: WorkflowIR): string[] {
  const ids = new Set(ir.nodes.map((n) => n.id));
  const edges = ir.edges.filter((e) => ids.has(e.source) && ids.has(e.target));
  const incoming = new Map(ir.nodes.map((n) => [n.id, 0]));
  for (const e of edges) incoming.set(e.target, incoming.get(e.target)! + 1);
  const ready = ir.nodes.filter((n) => incoming.get(n.id) === 0).map((n) => n.id);
  const done = new Set<string>();
  while (ready.length) {
    const id = ready.pop()!;
    done.add(id);
    for (const e of edges) {
      if (e.source !== id) continue;
      incoming.set(e.target, incoming.get(e.target)! - 1);
      if (incoming.get(e.target) === 0) ready.push(e.target);
    }
  }
  return ir.nodes.filter((n) => !done.has(n.id)).map((n) => n.id);
}

export function validateWorkflow(ir: WorkflowIR, agents?: Agent[]): Issue[] {
  const issues: Issue[] = [];
  const error = (code: string, message: string, ref: { nodeId?: string; edgeId?: string } = {}) => issues.push({ severity: "error", code, message, ...ref });
  const warn = (code: string, message: string, ref: { nodeId?: string; edgeId?: string } = {}) => issues.push({ severity: "warning", code, message, ...ref });

  const nodes = new Map(ir.nodes.map((n) => [n.id, n]));

  if (!ir.name.trim()) error("name", "Donnez un nom au workflow.");
  if (ir.name.length > 100) error("name", "Le nom du workflow est limité à 100 caractères.");
  if (!ir.nodes.length) error("no-steps", "Ajoutez au moins une étape.");
  if (nodes.size !== ir.nodes.length) error("node-ids", "Plusieurs étapes portent le même identifiant.");

  const triggers = ir.nodes.filter((n) => n.type === "trigger");
  if (triggers.length > 1) error("trigger", `Le workflow ne peut avoir qu’un seul déclencheur (${triggers.length} trouvés).`, { nodeId: triggers[1].id });

  for (const n of ir.nodes) {
    if (!n.label.trim()) error("label", `Une étape ${NODE_TITLES[n.type]} n’a pas de nom.`, { nodeId: n.id });
    if (n.type === "agent") {
      const agentId = n.config.agent_id as string | undefined;
      const agent = agents?.find((a) => a.id === agentId);
      if (!agentId) error("agent-missing", `L’étape ${nameOf(n)} n’a pas d’agent affecté.`, { nodeId: n.id });
      else if (agents && !agent) error("agent-unknown", `L’étape ${nameOf(n)} référence un agent inconnu (${agentId}).`, { nodeId: n.id });
      else if (agent?.archived_at) error("agent-archived", `L’étape ${nameOf(n)} utilise l’agent archivé « ${agent.name} ».`, { nodeId: n.id });
      if (!String(n.config.instructions ?? "").trim()) error("instructions", `L’étape ${nameOf(n)} n’a pas d’instructions.`, { nodeId: n.id });
      if (n.config.question_mode === "agent") {
        const responderId = n.config.question_agent_id as string | undefined;
        const responder = agents?.find((a) => a.id === responderId);
        if (!responderId) error("responder-missing", `L’étape ${nameOf(n)} : choisissez l’agent qui répond aux questions.`, { nodeId: n.id });
        else if (responderId === agentId) error("responder-self", `L’étape ${nameOf(n)} : un agent ne peut pas répondre à ses propres questions.`, { nodeId: n.id });
        else if (agents && !responder) error("responder-unknown", `L’étape ${nameOf(n)} : l’agent répondant est inconnu (${responderId}).`, { nodeId: n.id });
        else if (responder?.archived_at) error("responder-archived", `L’étape ${nameOf(n)} : l’agent répondant « ${responder.name} » est archivé.`, { nodeId: n.id });
      }
    }
    if (n.type === "condition" && !n.config.value) error("condition-value", `La condition ${nameOf(n)} n’a pas de valeur à rechercher.`, { nodeId: n.id });
  }

  const seen = new Set<string>();
  for (const e of ir.edges) {
    const source = nodes.get(e.source);
    const target = nodes.get(e.target);
    if (!source || !target) {
      error("edge-unknown", `La connexion ${e.id} référence une étape inexistante.`, { edgeId: e.id, nodeId: source?.id ?? target?.id });
      continue;
    }
    if (seen.has(`${e.source}>${e.target}`)) error("edge-double", `${nameOf(source)} et ${nameOf(target)} sont reliées deux fois.`, { edgeId: e.id, nodeId: source.id });
    seen.add(`${e.source}>${e.target}`);
    if (target.type === "trigger") error("edge-trigger", `Une connexion entre dans le déclencheur depuis ${nameOf(source)}.`, { edgeId: e.id, nodeId: source.id });
    if (source.type === "output") error("edge-output", `La sortie ${nameOf(source)} a une étape suivante : une sortie doit terminer le chemin.`, { edgeId: e.id, nodeId: source.id });
    const allowed = BRANCHES[source.type];
    if (allowed && !allowed.includes(e.branch ?? "")) error("edge-branch", `Une connexion quittant ${nameOf(source)} n’indique pas de branche valide.`, { edgeId: e.id, nodeId: source.id });
  }

  const cycle = cycleNodes(ir);
  if (cycle.length) error("cycle", `Le graphe contient une boucle (${cycle.map((id) => nameOf(nodes.get(id)!)).join(", ")}) : le moteur exige un graphe sans cycle.`, { nodeId: cycle[0] });

  if (ir.nodes.length && !ir.nodes.some((n) => n.type === "agent")) error("no-agent", "Ajoutez au moins une étape Agent : sans elle, le lancement est refusé.");

  const outgoing = (id: string) => ir.edges.filter((e) => e.source === id);
  const incoming = (id: string) => ir.edges.filter((e) => e.target === id);
  for (const n of ir.nodes) {
    for (const branch of BRANCHES[n.type] ?? []) {
      if (!outgoing(n.id).some((e) => e.branch === branch)) {
        warn("branch-open", `La branche « ${BRANCH_LABELS[branch]} » de ${nameOf(n)} n’est reliée à aucune étape : si elle est prise, ce chemin s’arrête là.`, { nodeId: n.id });
      }
    }
    if (n.type === "aggregate" && incoming(n.id).length < 2) warn("aggregate-single", `L’agrégation ${nameOf(n)} a moins de deux entrées : elle n’a rien à regrouper.`, { nodeId: n.id });
    if (n.type === "condition" && !incoming(n.id).length) warn("condition-input", `La condition ${nameOf(n)} n’a pas d’entrée : sans texte à tester, elle échouera.`, { nodeId: n.id });
  }

  // A target project narrows where a step exists: the server refuses a launch when a dependency is missing there.
  for (const e of ir.edges) {
    const source = nodes.get(e.source);
    const target = nodes.get(e.target);
    if (source?.type === "agent" && (source.config.target ?? "*") !== "*" && (target?.type !== "agent" || target.config.target !== source.config.target)) {
      warn("target-mismatch", `${nameOf(source)} ne vise qu’un projet, mais ${target ? nameOf(target) : "l’étape suivante"} n’y est pas limitée : le lancement sera refusé sur les autres projets.`, { nodeId: source.id });
    }
  }

  if (!cycle.length && ir.nodes.length) {
    const trigger = triggers[0];
    const outputs = ir.nodes.filter((n) => n.type === "output");
    if (!trigger) warn("trigger-missing", "Aucun déclencheur : les étapes sans entrée démarrent dès le lancement.");
    if (!outputs.length) warn("output-missing", "Aucune sortie : le résultat de l’exécution reste celui de chaque étape.");
    for (const n of ir.nodes) {
      if (n.type === "trigger") {
        if (ir.nodes.length > 1 && !outgoing(n.id).length) warn("trigger-open", "Le déclencheur n’est relié à aucune étape.", { nodeId: n.id });
        continue;
      }
      if (trigger && !hasPath(ir, trigger.id, n.id)) {
        // The scheduler starts any step without pending inputs, so this one would still run.
        warn("unreachable", `L’étape ${nameOf(n)} n’est pas accessible depuis le déclencheur : elle démarrerait quand même, sans attendre les autres étapes.`, { nodeId: n.id });
      }
      if (outputs.length && n.type !== "output" && !BRANCHES[n.type] && !outgoing(n.id).length) {
        warn("no-output-path", `L’étape ${nameOf(n)} ne mène à aucune sortie.`, { nodeId: n.id });
      }
    }
  }

  return issues.sort((a, b) => Number(a.severity === "warning") - Number(b.severity === "warning"));
}

export const hasErrors = (issues: Issue[]) => issues.some((i) => i.severity === "error");

/** A draft without agent step can be saved; only its launch would be refused. */
export const blocksSave = (issues: Issue[]) => issues.some((i) => i.severity === "error" && i.code !== "no-agent");

export function issuesByNode(issues: Issue[]): Record<string, Severity> {
  const out: Record<string, Severity> = {};
  for (const i of issues) if (i.nodeId && out[i.nodeId] !== "error") out[i.nodeId] = i.severity;
  return out;
}
