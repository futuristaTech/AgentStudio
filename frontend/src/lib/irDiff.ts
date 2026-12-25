// What an AI proposal changes, and how to apply it without losing the manual layout.

import { freeSpot, isFinitePosition, NEXT_COLUMN, tidyLayout } from "./layout";
import { BRANCH_LABELS, NODE_TITLES, type IREdge, type IRNode, type WorkflowIR } from "./types";

export interface WorkflowDiff {
  added: string[];
  removed: string[];
  changed: string[];
  linksAdded: string[];
  linksRemoved: string[];
  renamed: string | null;
  describedAgain: boolean;
}

const stepName = (n: IRNode) => n.label || NODE_TITLES[n.type];
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const edgeKey = (e: IREdge) => `${e.source}\u0000${e.target}\u0000${e.branch ?? ""}`;

function describeLink(e: IREdge, nodes: Map<string, IRNode>): string {
  const from = nodes.get(e.source);
  const to = nodes.get(e.target);
  const branch = e.branch ? ` (${BRANCH_LABELS[e.branch] ?? e.branch})` : "";
  return `${from ? stepName(from) : e.source}${branch} → ${to ? stepName(to) : e.target}`;
}

export function diffWorkflow(before: WorkflowIR, after: WorkflowIR): WorkflowDiff {
  const oldNodes = new Map(before.nodes.map((n) => [n.id, n]));
  const newNodes = new Map(after.nodes.map((n) => [n.id, n]));
  const oldEdges = new Set(before.edges.map(edgeKey));
  const newEdges = new Set(after.edges.map(edgeKey));
  return {
    added: after.nodes.filter((n) => !oldNodes.has(n.id)).map(stepName),
    removed: before.nodes.filter((n) => !newNodes.has(n.id)).map(stepName),
    changed: after.nodes
      .filter((n) => {
        const old = oldNodes.get(n.id);
        return old && (old.type !== n.type || old.label !== n.label || !same(old.config, n.config));
      })
      .map(stepName),
    linksAdded: after.edges.filter((e) => !oldEdges.has(edgeKey(e))).map((e) => describeLink(e, newNodes)),
    linksRemoved: before.edges.filter((e) => !newEdges.has(edgeKey(e))).map((e) => describeLink(e, oldNodes)),
    renamed: before.name !== after.name ? after.name : null,
    describedAgain: before.description !== after.description,
  };
}

export function isDiffEmpty(d: WorkflowDiff): boolean {
  return !d.renamed && !d.describedAgain && [d.added, d.removed, d.changed, d.linksAdded, d.linksRemoved].every((list) => !list.length);
}

/** Keeps every known position; only new steps get a computed place. */
export function mergeProposal(current: WorkflowIR, proposal: WorkflowIR): WorkflowIR {
  const known = new Map(current.nodes.map((n) => [n.id, n]));
  const kept = proposal.nodes.map((n) => {
    const previous = known.get(n.id)?.position;
    return { ...n, position: isFinitePosition(previous) ? previous : null };
  });
  let nodes: IRNode[];
  if (kept.filter((n) => n.position).length <= 2) {
    // Nothing worth preserving yet (new workflow): the whole proposal gets a clean layout.
    nodes = tidyLayout(kept, proposal.edges);
  } else {
    nodes = kept;
    for (let pass = 0; pass <= kept.length && nodes.some((n) => !n.position); pass++) {
      for (const n of nodes) {
        if (n.position) continue;
        const parent = proposal.edges.filter((e) => e.target === n.id).map((e) => nodes.find((p) => p.id === e.source)).find((p) => p?.position);
        // Wait for a parent placed in this pass; the last pass places whatever remains.
        if (!parent && pass < kept.length) continue;
        const anchor = parent?.position ?? { x: Math.max(...nodes.map((p) => p.position?.x ?? 0)), y: 0 };
        const position = freeSpot({ x: anchor.x + NEXT_COLUMN, y: anchor.y }, nodes);
        nodes = nodes.map((p) => (p.id === n.id ? { ...p, position } : p));
      }
    }
  }
  return { ...proposal, nodes };
}
