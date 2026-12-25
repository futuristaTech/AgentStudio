// Undo/redo over immutable snapshots. Rapid edits of one field merge into a single step.

export interface History<T> {
  past: T[];
  present: T;
  future: T[];
  mergeKey: string | null;
  mergedAt: number;
}

const LIMIT = 200;
const MERGE_WINDOW_MS = 800;

export function createHistory<T>(present: T): History<T> {
  return { past: [], present, future: [], mergeKey: null, mergedAt: 0 };
}

export function commit<T>(h: History<T>, next: T, mergeKey: string | null = null, now = Date.now()): History<T> {
  if (next === h.present) return h;
  const merge = mergeKey !== null && mergeKey === h.mergeKey && now - h.mergedAt < MERGE_WINDOW_MS;
  return { past: merge ? h.past : [...h.past, h.present].slice(-LIMIT), present: next, future: [], mergeKey, mergedAt: now };
}

export function undo<T>(h: History<T>): History<T> {
  if (!h.past.length) return h;
  return { past: h.past.slice(0, -1), present: h.past[h.past.length - 1], future: [h.present, ...h.future], mergeKey: null, mergedAt: 0 };
}

export function redo<T>(h: History<T>): History<T> {
  if (!h.future.length) return h;
  return { past: [...h.past, h.present], present: h.future[0], future: h.future.slice(1), mergeKey: null, mergedAt: 0 };
}
