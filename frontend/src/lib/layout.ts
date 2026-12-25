import type { IREdge, IRNode } from "./types";

const COL = 260;
const ROW = 120;

/** JSON cannot represent NaN/Infinity: both would silently become null. */
export function isFinitePosition(position: IRNode["position"]): position is { x: number; y: number } {
  return !!position && Number.isFinite(position.x) && Number.isFinite(position.y);
}

/** Layered layout: column = longest path from a root. Keeps existing positions. */
export function autoLayout(nodes: IRNode[], edges: IREdge[]): IRNode[] {
  if (nodes.every((n) => isFinitePosition(n.position))) return nodes;
  const preds = new Map<string, string[]>();
  for (const e of edges) preds.set(e.target, [...(preds.get(e.target) ?? []), e.source]);

  const depth = new Map<string, number>();
  const visit = (id: string, seen = new Set<string>()): number => {
    if (depth.has(id)) return depth.get(id)!;
    if (seen.has(id)) return 0;
    seen.add(id);
    const d = Math.max(-1, ...(preds.get(id) ?? []).map((p) => visit(p, seen))) + 1;
    depth.set(id, d);
    return d;
  };
  nodes.forEach((n) => visit(n.id));

  const perCol = new Map<number, IRNode[]>();
  for (const n of nodes) perCol.set(depth.get(n.id)!, [...(perCol.get(depth.get(n.id)!) ?? []), n]);

  return nodes.map((n) => {
    if (isFinitePosition(n.position)) return n;
    const col = depth.get(n.id)!;
    const siblings = perCol.get(col)!;
    const i = siblings.indexOf(n);
    return { ...n, position: { x: col * COL, y: (i - (siblings.length - 1) / 2) * ROW } };
  });
}

const TIDY_COL = 320;
const TIDY_ROW = 190;
export const CARD_WIDTH = 232;
export const CARD_HEIGHT = 112;
export const NEXT_COLUMN = TIDY_COL;

function layers(nodes: IRNode[], edges: IREdge[]): Map<string, number> {
  const known = new Set(nodes.map((n) => n.id));
  const preds = new Map<string, string[]>();
  for (const e of edges) {
    if (known.has(e.source) && known.has(e.target)) preds.set(e.target, [...(preds.get(e.target) ?? []), e.source]);
  }
  const depth = new Map<string, number>();
  const visit = (id: string, seen: Set<string>): number => {
    if (depth.has(id)) return depth.get(id)!;
    if (seen.has(id)) return 0;
    seen.add(id);
    const d = Math.max(-1, ...(preds.get(id) ?? []).map((p) => visit(p, seen))) + 1;
    seen.delete(id);
    depth.set(id, d);
    return d;
  };
  nodes.forEach((n) => visit(n.id, new Set()));
  return depth;
}

/** Explicit "Réorganiser" action: repositions every node, column by column, near its predecessors. */
export function tidyLayout(nodes: IRNode[], edges: IREdge[]): IRNode[] {
  const depth = layers(nodes, edges);
  const columns = new Map<number, IRNode[]>();
  for (const n of nodes) columns.set(depth.get(n.id)!, [...(columns.get(depth.get(n.id)!) ?? []), n]);

  const y = new Map<string, number>();
  const branchRank = (b?: string | null) => (b === "false" || b === "rejected" ? 1 : 0);
  for (const col of Array.from(columns.keys()).sort((a, b) => a - b)) {
    const wanted = columns.get(col)!.map((n, index) => {
      const incoming = edges.filter((e) => e.target === n.id && y.has(e.source));
      const ideal = incoming.length ? incoming.reduce((sum, e) => sum + y.get(e.source)!, 0) / incoming.length : 0;
      return { n, index, ideal, rank: incoming.length ? branchRank(incoming[0].branch) : 0 };
    });
    wanted.sort((a, b) => a.ideal - b.ideal || a.rank - b.rank || a.index - b.index);
    const placed: number[] = [];
    for (const w of wanted) placed.push(placed.length ? Math.max(w.ideal, placed[placed.length - 1] + TIDY_ROW) : w.ideal);
    const shift = wanted.reduce((sum, w, i) => sum + w.ideal - placed[i], 0) / wanted.length;
    wanted.forEach((w, i) => y.set(w.n.id, placed[i] + shift));
  }
  return nodes.map((n) => ({ ...n, position: { x: depth.get(n.id)! * TIDY_COL, y: Math.round(y.get(n.id)! / 10) * 10 } }));
}

/** Moves a wanted position down until it no longer covers an existing card. */
export function freeSpot(wanted: { x: number; y: number }, nodes: IRNode[]): { x: number; y: number } {
  const spot = { ...wanted };
  const overlaps = () =>
    nodes.some((n) => isFinitePosition(n.position) && Math.abs(n.position.x - spot.x) < CARD_WIDTH + 16 && Math.abs(n.position.y - spot.y) < CARD_HEIGHT + 16);
  for (let i = 0; i < 200 && overlaps(); i++) spot.y += 40;
  return spot;
}
