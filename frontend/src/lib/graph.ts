// Pure edits of the workflow graph. Every function returns a new value and never touches positions it does not own.

import { freeSpot, isFinitePosition, NEXT_COLUMN } from "./layout";
import { BRANCHES, BRANCH_LABELS, NODE_TITLES, type Agent, type IRNode, type NodeType, type WorkflowIR } from "./types";

let seq = 0;
export function newId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}${(seq++).toString(36)}`;
}

export const emptyWorkflow = (): WorkflowIR => ({
  name: "Nouveau workflow",
  description: "",
  nodes: [
    { id: "trigger", type: "trigger", label: "Demande", config: {}, position: { x: 0, y: 0 } },
    { id: "output", type: "output", label: "Résultat", config: {}, position: { x: 640, y: 0 } },
  ],
  edges: [],
});

/** "Empty" means nothing beyond the default trigger and output. */
export function isEmptyWorkflow(ir: WorkflowIR): boolean {
  return ir.edges.length === 0 && ir.nodes.length <= 2 && ir.nodes.every((n) => n.type === "trigger" || n.type === "output");
}

export function hasPath(ir: WorkflowIR, from: string, to: string): boolean {
  const seen = new Set<string>();
  const pending = [from];
  while (pending.length) {
    const id = pending.pop()!;
    if (id === to) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const e of ir.edges) if (e.source === id) pending.push(e.target);
  }
  return false;
}

export type Link = { source: string; target: string; branch?: string | null };

/** Why a link is refused, in words shown to the user; null when it is allowed. */
export function connectionProblem(ir: WorkflowIR, link: Link): string | null {
  const source = ir.nodes.find((n) => n.id === link.source);
  const target = ir.nodes.find((n) => n.id === link.target);
  if (!source || !target) return "Choisissez deux étapes existantes.";
  if (source.id === target.id) return "Une étape ne peut pas être reliée à elle-même.";
  if (source.type === "output") return "Une sortie termine le workflow : elle ne peut pas avoir d’étape suivante.";
  if (target.type === "trigger") return "Le déclencheur démarre le workflow : il ne peut pas recevoir de connexion.";
  const allowed = BRANCHES[source.type];
  if (allowed && !allowed.includes(link.branch ?? "")) return `Reliez la branche ${allowed.map((b) => `« ${BRANCH_LABELS[b]} »`).join(" ou ")}.`;
  // One dependency per pair of steps in the API: both branches of a condition cannot lead to the same step.
  if (ir.edges.some((e) => e.source === source.id && e.target === target.id)) return "Ces deux étapes sont déjà reliées.";
  if (hasPath(ir, target.id, source.id)) return "Cette connexion créerait une boucle : le moteur exécute un graphe sans cycle.";
  return null;
}

export function connect(ir: WorkflowIR, link: Link): WorkflowIR | { error: string } {
  const error = connectionProblem(ir, link);
  if (error) return { error };
  const source = ir.nodes.find((n) => n.id === link.source)!;
  return { ...ir, edges: [...ir.edges, { id: newId("e"), source: link.source, target: link.target, branch: BRANCHES[source.type] ? link.branch : null }] };
}

function stepConfig(type: NodeType, agent?: Agent): Record<string, unknown> {
  if (type === "agent") return { agent_id: agent?.id, instructions: "", inputs: "", outputs: "", target: "*", human_validation: false, max_attempts: 1, timeout_seconds: 3600 };
  if (type === "condition") return { mode: "contains", value: "" };
  if (type === "approval") return { message: "Valider pour continuer ?" };
  return {};
}

export type AddOptions = {
  position?: { x: number; y: number };
  agent?: Agent;
  from?: { source: string; branch?: string | null };
};

export function addStep(ir: WorkflowIR, type: NodeType, options: AddOptions = {}): { ir: WorkflowIR; id: string } {
  const id = newId(type);
  const source = options.from && ir.nodes.find((n) => n.id === options.from!.source);
  const positioned = ir.nodes.filter((n) => isFinitePosition(n.position));
  const rightmost = positioned.reduce((max, n) => Math.max(max, n.position!.x), 0);
  const wanted = options.position ?? (source?.position ? { x: source.position.x + NEXT_COLUMN, y: source.position.y } : { x: rightmost + NEXT_COLUMN, y: 0 });
  const node: IRNode = { id, type, label: options.agent?.name ?? NODE_TITLES[type], config: stepConfig(type, options.agent), position: freeSpot(wanted, ir.nodes) };
  let next: WorkflowIR = { ...ir, nodes: [...ir.nodes, node] };
  if (options.from) {
    const linked = connect(next, { source: options.from.source, target: id, branch: options.from.branch });
    if (!("error" in linked)) next = linked;
  }
  return { ir: next, id };
}

/** Splits a link: the step before keeps its branch, the new step continues on its first branch. */
export function insertOnEdge(ir: WorkflowIR, edgeId: string, type: NodeType): { ir: WorkflowIR; id: string } | null {
  const edge = ir.edges.find((e) => e.id === edgeId);
  if (!edge || type === "trigger" || type === "output") return null;
  const from = ir.nodes.find((n) => n.id === edge.source)?.position;
  const to = ir.nodes.find((n) => n.id === edge.target)?.position;
  const position = from && to ? { x: Math.round((from.x + to.x) / 2), y: Math.round((from.y + to.y) / 2) } : undefined;
  const added = addStep({ ...ir, edges: ir.edges.filter((e) => e.id !== edgeId) }, type, { position });
  return {
    id: added.id,
    ir: {
      ...added.ir,
      edges: [
        ...added.ir.edges,
        { id: newId("e"), source: edge.source, target: added.id, branch: edge.branch ?? null },
        { id: newId("e"), source: added.id, target: edge.target, branch: BRANCHES[type]?.[0] ?? null },
      ],
    },
  };
}

/** Copies steps and the links between them. A copied agent step keeps the same agent. */
export function duplicateSteps(ir: WorkflowIR, ids: string[]): { ir: WorkflowIR; ids: string[] } {
  const copies = new Map<string, string>();
  const nodes: IRNode[] = [];
  const all = [...ir.nodes];
  for (const n of ir.nodes) {
    if (!ids.includes(n.id) || n.type === "trigger") continue;
    const id = newId(n.type);
    copies.set(n.id, id);
    const wanted = { x: (n.position?.x ?? 0) + 40, y: (n.position?.y ?? 0) + 40 };
    const node: IRNode = { ...n, id, label: `${n.label || NODE_TITLES[n.type]} (copie)`, config: { ...n.config }, position: freeSpot(wanted, all) };
    nodes.push(node);
    all.push(node);
  }
  const edges = ir.edges
    .filter((e) => copies.has(e.source) && copies.has(e.target))
    .map((e) => ({ ...e, id: newId("e"), source: copies.get(e.source)!, target: copies.get(e.target)! }));
  return { ir: { ...ir, nodes: [...ir.nodes, ...nodes], edges: [...ir.edges, ...edges] }, ids: Array.from(copies.values()) };
}

/** The first trigger stays: removing it would silently change how the workflow starts. */
export function removeSteps(ir: WorkflowIR, ids: string[], edgeIds: string[] = []): WorkflowIR {
  const gone = new Set(ir.nodes.filter((n) => ids.includes(n.id) && n.type !== "trigger").map((n) => n.id));
  return {
    ...ir,
    nodes: ir.nodes.filter((n) => !gone.has(n.id)),
    edges: ir.edges.filter((e) => !gone.has(e.source) && !gone.has(e.target) && !edgeIds.includes(e.id)),
  };
}

export function stepsUsingAgent(ir: WorkflowIR, agentId: string | undefined): IRNode[] {
  return agentId ? ir.nodes.filter((n) => n.type === "agent" && n.config.agent_id === agentId) : [];
}
