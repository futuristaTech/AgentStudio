import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import FlowGraph, { type FlowHandle, type Selection } from "@/components/FlowGraph";
import NodeInspector, { EdgeInspector } from "@/components/NodeInspector";
import { api, ApiError } from "@/lib/api";
import { demoWorkflow } from "@/lib/demo";
import { fingerprint, fromApi, toApi } from "@/lib/convert";
import { addStep, duplicateSteps, emptyWorkflow, isEmptyWorkflow, removeSteps } from "@/lib/graph";
import { commit, createHistory, redo, undo, type History } from "@/lib/history";
import { tidyLayout } from "@/lib/layout";
import { diffWorkflow, isDiffEmpty } from "@/lib/irDiff";
import type { ApiDefinition, ExecutionRow, NodeType, StudioState, VersionRow, WorkflowIR, WorkflowRow } from "@/lib/types";
import { blocksSave, hasErrors, issuesByNode, validateWorkflow, type Issue } from "@/lib/validation";
import AssistantPanel from "./AssistantPanel";
import BlocksPanel from "./BlocksPanel";
import Icon from "./Icon";
import { NODE_META } from "./meta";
import RunsView from "./RunsView";
import { Menu, MenuItem, Modal, SidePanel, useMediaQuery } from "./ui";
import VerifyPanel, { type ServerCheck } from "./VerifyPanel";

type StoredDraft = { ir: WorkflowIR; savedAt: string };
type Toast = { message: string; undoable?: boolean; id: number };
const NO_SELECTION: Selection = { nodes: [], edges: [] };

const draftKey = (id: string | null) => `agent-studio:draft:${id ?? "nouveau"}`;

function readDraft(id: string | null): StoredDraft | null {
  try {
    const raw = localStorage.getItem(draftKey(id));
    return raw ? (JSON.parse(raw) as StoredDraft) : null;
  } catch {
    return null;
  }
}
function removeDraft(id: string | null) {
  try { localStorage.removeItem(draftKey(id)); } catch {}
}

function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName));
}

const idempotencyKey = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;

function latestVersion(state: StudioState, workflowId: string): VersionRow | undefined {
  return state.versions.filter((v) => v.workflow_id === workflowId).sort((a, b) => b.number - a.number)[0];
}

export default function WorkflowWorkspace({ workflowId, initialExecution, startBlank }: { workflowId: string | null; initialExecution: string | null; startBlank: boolean }) {
  const narrow = useMediaQuery("(max-width: 900px)");

  const [id, setId] = useState<string | null>(workflowId);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [state, setState] = useState<StudioState | null>(null);
  const [history, setHistory] = useState<History<WorkflowIR> | null>(() => (workflowId ? null : createHistory(emptyWorkflow())));
  const [savedJson, setSavedJson] = useState<string | null>(() => (workflowId ? null : fingerprint(emptyWorkflow())));
  const [loadError, setLoadError] = useState<{ message: string; notFound: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [online, setOnline] = useState(true);

  const [mode, setMode] = useState<"build" | "runs">(initialExecution ? "runs" : "build");
  const [runId, setRunId] = useState<string | null>(initialExecution);
  const [selection, setSelection] = useState<Selection>(NO_SELECTION);
  const [leftTab, setLeftTab] = useState<"blocks" | "assistant">(!workflowId && !startBlank ? "assistant" : "blocks");
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);
  const [view, setView] = useState<"graph" | "list">("graph");
  const [verifyOpen, setVerifyOpen] = useState(false);
  const [server, setServer] = useState<ServerCheck>({ state: "idle" });
  const [assistantDraft, setAssistantDraft] = useState("");
  const [toast, setToast] = useState<Toast | null>(null);
  const [restore, setRestore] = useState<StoredDraft | null>(null);
  const [conflict, setConflict] = useState<WorkflowRow | null>(null);
  const [leaveTo, setLeaveTo] = useState<string | null>(null);
  const [runOpen, setRunOpen] = useState(false);
  const [runInput, setRunInput] = useState("");
  const [runProjects, setRunProjects] = useState<string[]>([]);
  const runKey = useRef(idempotencyKey());
  const [publishing, setPublishing] = useState(false);
  const [starting, setStarting] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [importError, setImportError] = useState<string | null>(null);
  const [importBusy, setImportBusy] = useState(false);

  const flow = useRef<FlowHandle>(null);
  const restorePending = useRef(false);
  const leaving = useRef(false);
  const parametersRef = useRef<HTMLDetailsElement>(null);

  const ir = history?.present ?? null;
  const dirty = !!ir && savedJson !== null && fingerprint(ir) !== savedJson;
  const agents = state?.agents;
  const issues = useMemo(() => (ir ? validateWorkflow(ir, agents) : []), [ir, agents]);
  // A workflow nobody has started yet is not a list of problems: Vérifier still gives the details.
  const untouched = !!ir && isEmptyWorkflow(ir);
  const marks = useMemo(() => (untouched ? {} : issuesByNode(issues)), [issues, untouched]);
  const errorCount = issues.filter((i) => i.severity === "error").length;
  const warningCount = untouched ? 0 : issues.length - errorCount;

  const existing = useMemo(() => {
    if (!ir) return NO_SELECTION;
    const nodes = selection.nodes.filter((nid) => ir.nodes.some((n) => n.id === nid));
    const edges = selection.edges.filter((eid) => ir.edges.some((e) => e.id === eid));
    return nodes.length === selection.nodes.length && edges.length === selection.edges.length ? selection : { nodes, edges };
  }, [ir, selection]);

  const notify = useCallback((message: string, undoable = false) => setToast({ message, undoable, id: Date.now() }), []);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), toast.undoable ? 8000 : 5000);
    return () => clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    if (narrow) { setLeftOpen(false); setRightOpen(false); setView("list"); }
    else { setLeftOpen(true); setRightOpen(true); setView("graph"); }
  }, [narrow]);

  const adoptServer = useCallback((w: WorkflowRow) => {
    const fresh = fromApi(JSON.parse(w.draft_json) as ApiDefinition);
    setId(w.id);
    setUpdatedAt(w.updated_at);
    setSavedJson(fingerprint(fresh));
    setHistory(createHistory(fresh));
    setSaveError(null);
    return fresh;
  }, []);

  const loadState = useCallback(async () => {
    try {
      const next = await api<StudioState>("/state");
      setState(next);
      return next;
    } catch (e) {
      throw e;
    }
  }, []);

  const loadWorkflow = useCallback(async () => {
    setLoadError(null);
    try {
      const next = await loadState();
      if (!workflowId) return;
      const w = next.workflows.find((x) => x.id === workflowId);
      if (!w || w.archived_at) {
        setLoadError({ message: "Ce workflow n’existe plus.", notFound: true });
        return;
      }
      const fresh = adoptServer(w);
      const stored = readDraft(workflowId);
      if (stored && fingerprint(stored.ir) !== fingerprint(fresh)) {
        restorePending.current = true;
        setRestore(stored);
      }
    } catch (e) {
      setLoadError({ message: (e as Error).message, notFound: false });
    }
  }, [workflowId, adoptServer, loadState]);

  useEffect(() => {
    void loadWorkflow();
    if (!workflowId) {
      const stored = readDraft(null);
      if (stored) { restorePending.current = true; setRestore(stored); }
    }
  }, [workflowId, loadWorkflow]);

  useEffect(() => {
    const update = () => {
      setOnline(navigator.onLine);
      if (navigator.onLine) void loadState().catch(() => {});
    };
    setOnline(navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => { window.removeEventListener("online", update); window.removeEventListener("offline", update); };
  }, [loadState]);

  // The browser keeps every unsaved edit, so a crash or a lost connection costs nothing.
  useEffect(() => {
    if (!ir || restorePending.current) return;
    if (!dirty) { removeDraft(id); return; }
    const timer = setTimeout(() => {
      try {
        localStorage.setItem(draftKey(id), JSON.stringify({ ir, savedAt: new Date().toISOString() } satisfies StoredDraft));
      } catch {}
    }, 400);
    return () => clearTimeout(timer);
  }, [ir, dirty, id]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { if (!leaving.current) { e.preventDefault(); e.returnValue = ""; } };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  useEffect(() => setServer({ state: "idle" }), [ir]);

  const change = useCallback((next: WorkflowIR, mergeKey?: string) => {
    setHistory((h) => (h ? commit(h, next, mergeKey ?? null) : h));
    setSaveError(null);
    // The toast's "Annuler" concerns one action: it must not undo a later one.
    setToast((t) => (t?.undoable ? null : t));
  }, []);
  const doUndo = useCallback(() => { setHistory((h) => (h ? undo(h) : h)); setToast((t) => (t?.undoable ? null : t)); }, []);
  const doRedo = useCallback(() => { setHistory((h) => (h ? redo(h) : h)); setToast((t) => (t?.undoable ? null : t)); }, []);

  const irRef = useRef(ir);
  irRef.current = ir;

  const select = useCallback((next: Selection) => {
    setSelection((old) => (old.nodes.join() === next.nodes.join() && old.edges.join() === next.edges.join() ? old : next));
  }, []);

  const openInspector = useCallback((nodeId?: string) => {
    if (nodeId) select({ nodes: [nodeId], edges: [] });
    setRightOpen(true);
  }, [select]);

  const addBlock = useCallback((type: NodeType, agentId: string | null, at: { x: number; y: number } | null) => {
    const current = irRef.current;
    if (!current) return;
    if (type === "trigger" && current.nodes.some((n) => n.type === "trigger")) {
      notify("Un workflow ne peut avoir qu’un seul déclencheur.");
      return;
    }
    const agent = agentId ? agents?.find((a) => a.id === agentId) : undefined;
    const position = at ?? (view === "graph" ? flow.current?.center() : undefined);
    const added = addStep(current, type, { position: position && { x: Math.round(position.x / 20) * 20, y: Math.round(position.y / 20) * 20 }, agent });
    change(added.ir);
    select({ nodes: [added.id], edges: [] });
    if (narrow) { setLeftOpen(false); setRightOpen(true); }
  }, [change, agents, narrow, notify, select, view]);

  const removeSelected = useCallback((target?: Selection) => {
    const current = irRef.current;
    const chosen = target ?? existing;
    if (!current || (!chosen.nodes.length && !chosen.edges.length)) return;
    const locked = current.nodes.find((n) => chosen.nodes.includes(n.id) && n.type === "trigger");
    const removable = chosen.nodes.filter((nid) => nid !== locked?.id);
    if (locked && !removable.length && !chosen.edges.length) {
      notify("Le déclencheur est obligatoire : il ne peut pas être supprimé.");
      return;
    }
    change(removeSteps(current, removable, chosen.edges));
    select(NO_SELECTION);
    const count = removable.length;
    notify(count ? `${count} étape${count > 1 ? "s" : ""} supprimée${count > 1 ? "s" : ""}.${locked ? " Le déclencheur est conservé." : ""}` : "Connexion supprimée.", true);
  }, [change, existing, notify, select]);

  const duplicateSelected = useCallback((ids?: string[]) => {
    const current = irRef.current;
    const chosen = ids ?? existing.nodes;
    if (!current || !chosen.length) return;
    const copied = duplicateSteps(current, chosen);
    if (!copied.ids.length) { notify("Le déclencheur ne peut pas être dupliqué."); return; }
    change(copied.ir);
    select({ nodes: copied.ids, edges: [] });
  }, [change, existing.nodes, notify, select]);

  const tidy = useCallback(() => {
    const current = irRef.current;
    if (!current) return;
    change({ ...current, nodes: tidyLayout(current.nodes, current.edges) });
    notify("Graphe réorganisé.", true);
    flow.current?.fit();
  }, [change, notify]);

  const runServerCheck = useCallback(async (draft: WorkflowIR) => {
    setServer({ state: "checking" });
    try {
      await api("/workflows/validate", { method: "POST", json: toApi(draft) });
      setServer({ state: "ok" });
    } catch (e) {
      if (e instanceof ApiError && (e.status === 422 || e.status === 404)) setServer({ state: "rejected", detail: e.message });
      else setServer({ state: "unavailable" });
    }
  }, []);

  function openVerify() {
    setVerifyOpen(true);
    if (ir && !blocksSave(issues)) void runServerCheck(ir);
  }

  const pickIssue = (issue: Issue) => {
    if (issue.code === "name") {
      document.getElementById("workflow-name")?.focus();
      return;
    }
    const edge = issue.edgeId && ir?.edges.find((e) => e.id === issue.edgeId);
    if (issue.nodeId) {
      select({ nodes: [issue.nodeId], edges: [] });
      setRightOpen(true);
      if (narrow) setVerifyOpen(false);
      flow.current?.focus([issue.nodeId]);
    } else if (edge) {
      select({ nodes: [], edges: [edge.id] });
      flow.current?.focus([edge.source, edge.target]);
    }
  };

  /** Saves the draft as it is now; edits typed while the request runs stay marked as unsaved. */
  const save = useCallback(async (overwrite = false): Promise<string | null> => {
    const sending = irRef.current;
    if (!sending || saving) return null;
    const found = validateWorkflow(sending, agents);
    if (blocksSave(found)) {
      setVerifyOpen(true);
      notify("Corrigez les erreurs avant d’enregistrer. Vos modifications restent dans le brouillon.");
      return null;
    }
    setSaving(true);
    setSaveError(null);
    try {
      if (id && !overwrite) {
        // The API has no version precondition: compare first so another tab's save is not lost silently.
        const latest = (await loadState()).workflows.find((x) => x.id === id);
        if (latest && updatedAt && latest.updated_at !== updatedAt) {
          setConflict(latest);
          return null;
        }
      }
      const w = await api<WorkflowRow>(id ? `/workflows/${id}` : "/workflows", { method: id ? "PUT" : "POST", json: toApi(sending) });
      removeDraft(id);
      setSavedJson(fingerprint(sending));
      setUpdatedAt(w.updated_at);
      setConflict(null);
      if (!id) {
        setId(w.id);
        window.history.replaceState(null, "", `#/workflows/${w.id}`);
      }
      void loadState().catch(() => {});
      return w.id;
    } catch (e) {
      setSaveError((e as Error).message);
      return null;
    } finally {
      setSaving(false);
    }
  }, [agents, id, loadState, notify, saving, updatedAt]);

  /** The server only launches immutable versions: reuses the last one when it matches the saved draft. */
  const ensureVersion = useCallback(async (workflow: string): Promise<VersionRow> => {
    const fresh = await loadState();
    const row = fresh.workflows.find((w) => w.id === workflow);
    const latest = latestVersion(fresh, workflow);
    if (latest && row && latest.definition_json === row.draft_json) return latest;
    const created = await api<VersionRow>(`/workflows/${workflow}/publish`, { method: "POST" });
    void loadState().catch(() => {});
    return created;
  }, [loadState]);

  async function publish() {
    if (publishing) return;
    setPublishing(true);
    try {
      const target = dirty || !id ? await save() : id;
      if (!target) return;
      if (hasErrors(validateWorkflow(irRef.current!, agents))) {
        setVerifyOpen(true);
        notify("Corrigez les erreurs avant de publier.");
        return;
      }
      const v = await ensureVersion(target);
      notify(`Version ${v.number} publiée : elle restera identique même si le brouillon évolue.`);
    } catch (e) {
      notify(`Publication impossible : ${(e as Error).message}`);
    } finally {
      setPublishing(false);
    }
  }

  async function launch() {
    if (starting || !ir) return;
    setRunError(null);
    if (hasErrors(issues)) {
      setRunOpen(false);
      setVerifyOpen(true);
      notify("Corrigez les erreurs avant de lancer.");
      return;
    }
    if (!runProjects.length) {
      setRunError("Choisissez au moins un projet.");
      return;
    }
    setStarting(true);
    try {
      let targetId = id;
      if (dirty || !targetId) {
        targetId = await save();
        if (!targetId) {
          setRunError("Le workflow n’a pas pu être enregistré : l’exécution n’a pas démarré. Votre demande est conservée.");
          return;
        }
      }
      const v = await ensureVersion(targetId);
      // The key is kept across retries of one launch: a lost answer cannot start a second execution.
      const r = await api<ExecutionRow>(`/versions/${v.id}/launch`, {
        method: "POST",
        json: { project_ids: runProjects, parameters: runInput.trim() ? { demande: runInput.trim() } : {} },
        headers: { "Idempotency-Key": runKey.current },
      });
      runKey.current = idempotencyKey();
      void loadState().catch(() => {});
      setRunOpen(false);
      setRunInput("");
      setToast(null);
      setRunId(r.id);
      setMode("runs");
      window.history.replaceState(null, "", `#/workflows/${targetId}?execution=${r.id}`);
    } catch (e) {
      setRunError((e as Error).message);
    } finally {
      setStarting(false);
    }
  }

  const changeRun = useCallback((next: string | null) => {
    setRunId(next);
    if (id) window.history.replaceState(null, "", next ? `#/workflows/${id}?execution=${next}` : `#/workflows/${id}`);
  }, [id]);

  function switchMode(next: "build" | "runs") {
    if (next === mode) return;
    setMode(next);
    setToast(null);
    if (id) window.history.replaceState(null, "", next === "runs" && runId ? `#/workflows/${id}?execution=${runId}` : `#/workflows/${id}`);
  }

  function leave(href: string) {
    if (dirty) setLeaveTo(href);
    else window.location.href = href;
  }

  function leaveAnyway(href: string) {
    leaving.current = true;
    window.location.href = href;
  }

  function exportJson() {
    if (!ir) return;
    downloadJson(toApi(ir), ir.name);
  }

  function downloadJson(value: unknown, name: string) {
    const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${name.trim().replace(/[^\p{L}\p{N}_-]+/gu, "-") || "workflow"}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function importJson() {
    setImportBusy(true);
    setImportError(null);
    try {
      let payload: { definition?: ApiDefinition } & ApiDefinition;
      try { payload = JSON.parse(importText); } catch (e) { throw new Error(`JSON invalide : ${(e as Error).message}`); }
      const definition = payload.definition ?? payload;
      await api("/workflows/validate", { method: "POST", json: definition });
      change(fromApi(definition));
      select(NO_SELECTION);
      setImportOpen(false);
      setImportText("");
      notify("JSON importé dans le brouillon. Enregistrez pour le conserver.", true);
      flow.current?.fit();
    } catch (e) {
      setImportError((e as Error).message);
    } finally {
      setImportBusy(false);
    }
  }

  function loadDemo() {
    change(demoWorkflow(agents?.find((a) => !a.archived_at)?.id));
    select(NO_SELECTION);
    notify("Exemple chargé dans le brouillon.", true);
    flow.current?.fit();
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('[role="dialog"]')) return;
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (mod && key === "s") { e.preventDefault(); if (mode === "build") void save(); return; }
      // Text fields keep their native shortcuts, including their own undo.
      if (isTyping(e.target) || mode !== "build") return;
      if (mod && key === "z") { e.preventDefault(); if (e.shiftKey) doRedo(); else doUndo(); }
      else if (mod && key === "y") { e.preventDefault(); doRedo(); }
      else if (mod && key === "d") { e.preventDefault(); duplicateSelected(); }
      else if (mod && key === "k") { e.preventDefault(); flow.current?.focusSearch(); }
      else if (key === "delete" || key === "backspace") { e.preventDefault(); removeSelected(); }
      else if (key === "f" && !mod) { if (existing.nodes.length) flow.current?.focus(existing.nodes); else flow.current?.fit(); }
      else if (e.code === "Digit1" && e.shiftKey) flow.current?.fit();
      else if (key === "escape") select(NO_SELECTION);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [doRedo, doUndo, duplicateSelected, existing.nodes, mode, removeSelected, save, select]);

  if (loadError) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
        <Icon name="error" size={24} className="text-red-600" />
        <p className="text-sm text-slate-800">{loadError.notFound ? "Ce workflow n’existe plus." : `Chargement impossible : ${loadError.message}`}</p>
        <div className="flex gap-2">
          {!loadError.notFound && <button className="btn btn-primary" onClick={() => void loadWorkflow()}>Réessayer</button>}
          <button className="btn" onClick={() => { window.location.href = "/#workflows"; }}>Liste des workflows</button>
        </div>
      </div>
    );
  }
  if (!ir || !history || !state) {
    return <div className="flex h-full items-center justify-center gap-2 text-sm text-slate-500"><Icon name="loader" className="animate-spin motion-reduce:animate-none" /> Chargement du workflow…</div>;
  }

  const selectedNode = existing.nodes.length === 1 ? ir.nodes.find((n) => n.id === existing.nodes[0]) : undefined;
  const selectedEdge = !existing.nodes.length && existing.edges.length === 1 ? existing.edges[0] : null;
  const empty = isEmptyWorkflow(ir);
  const agentSteps = ir.nodes.filter((n) => n.type === "agent");
  const saveLabel = saving ? "Enregistrement…" : saveError ? "Échec de l’enregistrement" : dirty ? "Modifications non enregistrées" : !id ? "Non enregistré" : "Enregistré";
  const saveTone = saveError ? "text-red-700" : dirty || !id ? "text-amber-800" : "text-slate-500";
  const activeProjects = state.projects.filter((p) => !p.archived_at);
  const lastVersion = id ? latestVersion(state, id) : undefined;
  const restoreDiff = restore ? diffWorkflow(ir, restore.ir) : null;

  const emptyCard = (
    <div className="pointer-events-auto w-full max-w-sm rounded-lg border border-slate-200 bg-white p-4 shadow-sm" data-testid="empty-state">
      <h2 className="text-sm font-semibold text-slate-900">Commencez votre workflow</h2>
      <p className="mt-0.5 text-xs text-slate-600">Le déclencheur et la sortie sont en place. Ajoutez les étapes entre les deux.</p>
      <div className="mt-3 grid gap-1.5">
        <button className="btn justify-start" onClick={() => { if (flow.current) flow.current.openAddPicker(); else { setLeftTab("blocks"); setLeftOpen(true); } }}><Icon name="plus" size={14} /> Ajouter une étape</button>
        <button className="btn justify-start" onClick={() => { setLeftTab("assistant"); setLeftOpen(true); requestAnimationFrame(() => document.getElementById("assistant-input")?.focus()); }}><Icon name="sparkles" size={14} /> Décrire avec l’IA</button>
        <button className="btn justify-start" onClick={() => { setImportError(null); setImportOpen(true); }}><Icon name="upload" size={14} /> Importer un JSON</button>
      </div>
      <button className="mt-2 text-xs text-indigo-700 underline" onClick={loadDemo}>Charger l’exemple de démonstration</button>
    </div>
  );

  const buildActions = (
    <>
      <button className="btn hidden sm:inline-flex" onClick={openVerify} data-testid="verify">
        <Icon name="check" size={14} /> Vérifier
        {errorCount > 0 && <span className="ml-0.5 rounded-full bg-red-600 px-1.5 text-[11px] font-semibold text-white" aria-label={`${errorCount} erreur${errorCount > 1 ? "s" : ""}`}>{errorCount}</span>}
        {errorCount === 0 && warningCount > 0 && <span className="ml-0.5 rounded-full bg-amber-500 px-1.5 text-[11px] font-semibold text-white" aria-label={`${warningCount} avertissement${warningCount > 1 ? "s" : ""}`}>{warningCount}</span>}
      </button>
      <button className="btn hidden sm:inline-flex" onClick={() => void save()} disabled={saving || (!dirty && !!id)} data-testid="save"><Icon name="save" size={14} /> Enregistrer</button>
    </>
  );

  return (
    <div className="flex h-full min-h-0 flex-col bg-white">
      <header className="glass relative z-20 flex h-12 shrink-0 items-center gap-1.5 border-b border-slate-200 px-2">
        <button className="icon-btn h-8 w-8" aria-label="Retour à la liste des workflows" title="Retour à la liste des workflows" onClick={() => leave("/#workflows")}><Icon name="back" /></button>
        <div className="flex min-w-0 flex-1 items-center gap-2 lg:flex-none">
          <input id="workflow-name" aria-label="Nom du workflow" maxLength={200} className="min-w-0 flex-1 rounded border border-transparent bg-transparent px-1.5 py-1 text-sm font-semibold text-slate-900 hover:border-slate-300 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 lg:w-56 lg:flex-none" value={ir.name} onChange={(e) => change({ ...ir, name: e.target.value }, "name")} placeholder="Nom du workflow" />
          <span role="status" data-testid="save-state" className={`hidden whitespace-nowrap text-xs md:inline ${saveTone}`}>{saveLabel}</span>
        </div>
        <div className="mx-auto hidden rounded-md border border-slate-200 p-0.5 text-sm sm:flex" role="tablist" aria-label="Mode">
          <button role="tab" aria-selected={mode === "build"} className={`rounded px-3 py-1 ${mode === "build" ? "bg-indigo-50 font-medium text-indigo-800" : "text-slate-600 hover:bg-slate-50"}`} onClick={() => switchMode("build")}>Construire</button>
          <button role="tab" aria-selected={mode === "runs"} disabled={!id} title={id ? undefined : "Enregistrez le workflow pour voir ses exécutions."} className={`rounded px-3 py-1 disabled:cursor-not-allowed disabled:opacity-50 ${mode === "runs" ? "bg-indigo-50 font-medium text-indigo-800" : "text-slate-600 hover:bg-slate-50"}`} onClick={() => switchMode("runs")}>Exécutions</button>
        </div>
        <div className="flex items-center gap-1">
          {mode === "build" && (
            <>
              <button className="icon-btn hidden h-8 w-8 sm:inline-flex" aria-label="Annuler" title="Annuler (Ctrl+Z)" disabled={!history.past.length} onClick={doUndo}><Icon name="undo" /></button>
              <button className="icon-btn hidden h-8 w-8 sm:inline-flex" aria-label="Rétablir" title="Rétablir (Ctrl+Y)" disabled={!history.future.length} onClick={doRedo}><Icon name="redo" /></button>
              {buildActions}
            </>
          )}
          <button className="btn btn-primary" onClick={() => { setRunError(null); setRunProjects((p) => (p.length ? p : activeProjects.length === 1 ? [activeProjects[0].id] : p)); setRunOpen(true); }} data-testid="launch"><Icon name="play" size={14} /> Lancer</button>
          <Menu label="Autres actions" icon={<Icon name="more" />}>
            {(close) => (
              <>
                <div className="sm:hidden">
                  <MenuItem icon="undo" disabled={!history.past.length} onClick={() => { doUndo(); close(); }}>Annuler</MenuItem>
                  <MenuItem icon="redo" disabled={!history.future.length} onClick={() => { doRedo(); close(); }}>Rétablir</MenuItem>
                  <MenuItem icon="check" onClick={() => { openVerify(); close(); }}>Vérifier{issues.length > 0 && ` (${issues.length})`}</MenuItem>
                  <MenuItem icon="save" disabled={saving || (!dirty && !!id)} onClick={() => { void save(); close(); }}>Enregistrer</MenuItem>
                  <MenuItem icon="graph" onClick={() => { switchMode(mode === "build" ? "runs" : "build"); close(); }} disabled={!id}>{mode === "build" ? "Voir les exécutions" : "Construire"}</MenuItem>
                  <div className="my-1 border-t border-slate-100" />
                </div>
                <MenuItem icon="upload" onClick={() => { setImportError(null); setImportOpen(true); close(); }}>Importer un JSON</MenuItem>
                <MenuItem icon="file" onClick={() => { exportJson(); close(); }}>Exporter le JSON</MenuItem>
                <MenuItem icon="save" disabled={publishing} onClick={() => { void publish(); close(); }}>Publier une version</MenuItem>
                <MenuItem icon="download" disabled={!lastVersion} hint={!lastVersion ? "Aucune version publiée pour l’instant." : undefined} onClick={() => { if (lastVersion) downloadJson(JSON.parse(lastVersion.definition_json), `${ir.name}-version-${lastVersion.number}`); close(); }}>Télécharger la dernière version{lastVersion ? ` (${lastVersion.number})` : ""}</MenuItem>
                <div className="my-1 border-t border-slate-100" />
                <MenuItem icon="settings" onClick={() => { switchMode("build"); select(NO_SELECTION); setRightOpen(true); requestAnimationFrame(() => { if (parametersRef.current) { parametersRef.current.open = true; parametersRef.current.scrollIntoView({ block: "start" }); } }); close(); }}>Paramètres du workflow</MenuItem>
                <MenuItem icon="settings" onClick={() => { close(); leave("/#settings"); }}>Paramètres de l’application</MenuItem>
              </>
            )}
          </Menu>
        </div>
      </header>

      {!online && (
        <div role="alert" className="flex items-center gap-2 border-b border-amber-300 bg-amber-50 px-3 py-1.5 text-sm text-amber-950"><Icon name="offline" /> Connexion perdue. Vos modifications sont conservées dans ce navigateur ; enregistrez dès le retour de la connexion.</div>
      )}
      {saveError && (
        <div role="alert" data-testid="save-error" className="flex flex-wrap items-center gap-2 border-b border-red-200 bg-red-50 px-3 py-1.5 text-sm text-red-900">
          <Icon name="error" />
          <span className="min-w-0 flex-1 break-words">Échec de l’enregistrement : {saveError}. Vos modifications sont conservées.</span>
          <button className="btn btn-sm" disabled={saving} onClick={() => void save()}><Icon name="refresh" size={12} /> Réessayer</button>
        </div>
      )}
      {restore && (
        <div role="alert" className="flex flex-wrap items-center gap-2 border-b border-indigo-200 bg-indigo-50 px-3 py-1.5 text-sm text-indigo-950">
          <span className="min-w-0 flex-1">Un brouillon non enregistré du {new Date(restore.savedAt).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" })} a été retrouvé{""}.{restoreDiff && isDiffEmpty(restoreDiff) ? " Il ne diffère que par la position des étapes." : ""}</span>
          <button className="btn btn-sm btn-primary" onClick={() => { const draft = restore; restorePending.current = false; setRestore(null); change(draft.ir); flow.current?.fit(); }}>Restaurer</button>
          <button className="btn btn-sm" onClick={() => { restorePending.current = false; removeDraft(id); setRestore(null); }}>Ignorer</button>
        </div>
      )}

      {mode === "runs" && id ? (
        <RunsView
          workflowId={id}
          executionId={runId}
          currentVersion={lastVersion?.number ?? null}
          draftDirty={dirty || lastVersion?.definition_json !== state.workflows.find((w) => w.id === id)?.draft_json}
          narrow={narrow}
          onExecutionChange={changeRun}
          onBuild={() => switchMode("build")}
        />
      ) : (
        <div className="relative flex min-h-0 flex-1">
          <SidePanel side="left" title="Construction" narrow={narrow} open={leftOpen} onOpenChange={setLeftOpen} storageKey="agent-studio:panel:build" defaultWidth={300}>
            <div className="flex h-full flex-col">
              <div className="flex h-10 shrink-0 items-end gap-1 border-b border-slate-200 px-2 pr-9" role="tablist" aria-label="Construction">
                {([["blocks", "Blocs", "blocks"], ["assistant", "Assistant IA", "sparkles"]] as const).map(([key, label, icon]) => (
                  <button key={key} role="tab" aria-selected={leftTab === key} onClick={() => setLeftTab(key)} className={`flex items-center gap-1.5 border-b-2 px-2 py-2 text-sm transition-colors ${leftTab === key ? (key === "assistant" ? "border-violet-600 font-medium text-violet-800" : "border-indigo-600 font-medium text-indigo-800") : "border-transparent text-slate-600 hover:text-slate-900"}`}>
                    <Icon name={icon} size={14} className={key === "assistant" ? "ai-accent" : ""} /> {label}
                  </button>
                ))}
              </div>
              <div className={`min-h-0 flex-1 ${leftTab === "blocks" ? "" : "hidden"}`}>
                <BlocksPanel library={state.agents.filter((a) => !a.archived_at)} hasTrigger={ir.nodes.some((n) => n.type === "trigger")} onAdd={(type, agentId) => addBlock(type, agentId, null)} />
              </div>
              <div className={`min-h-0 flex-1 ${leftTab === "assistant" ? "" : "hidden"}`}>
                <AssistantPanel
                  ir={ir}
                  agents={state.agents}
                  blocked={blocksSave(issues)}
                  online={online}
                  draft={assistantDraft}
                  onDraftChange={setAssistantDraft}
                  onAgentsChanged={loadState}
                  onApply={(next) => {
                    change(next);
                    select(NO_SELECTION);
                    notify("Proposition appliquée au brouillon.", true);
                    flow.current?.fit();
                  }}
                />
              </div>
            </div>
          </SidePanel>

          <div className="relative flex min-w-0 flex-1 flex-col bg-slate-100">
            {narrow && (
              <div className="flex shrink-0 items-center gap-2 overflow-x-auto border-b border-slate-200 bg-white px-2 py-1.5">
                <button className="btn btn-sm" onClick={() => setLeftOpen(true)}><Icon name="blocks" size={12} /> Construire</button>
                <button className="btn btn-sm" onClick={() => setRightOpen(true)}><Icon name="settings" size={12} /> Propriétés</button>
                <span className={`whitespace-nowrap text-xs ${saveTone}`}>{saveLabel}</span>
                <button className="btn btn-sm ml-auto" onClick={() => setView(view === "list" ? "graph" : "list")}><Icon name={view === "list" ? "graph" : "list"} size={12} /> {view === "list" ? "Graphe" : "Liste"}</button>
              </div>
            )}
            <div className="relative min-h-0 flex-1">
              {narrow && view === "list" ? (
                <div className="h-full overflow-auto" data-testid="step-list">
                  {empty && <div className="flex justify-center p-3">{emptyCard}</div>}
                  <ul className="divide-y divide-slate-100 bg-white">
                    {ir.nodes.map((n) => (
                      <li key={n.id}>
                        <button className={`flex w-full items-center gap-2.5 px-4 py-3 text-left hover:bg-slate-50 ${existing.nodes.includes(n.id) ? "bg-indigo-50" : ""}`} onClick={() => openInspector(n.id)}>
                          <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded ${NODE_META[n.type].tile}`}><Icon name={NODE_META[n.type].icon} /></span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-medium text-slate-900">{n.label || NODE_META[n.type].title}</span>
                            <span className="block truncate text-xs text-slate-600">{state.agents.find((a) => a.id === n.config.agent_id)?.name ?? NODE_META[n.type].title}</span>
                          </span>
                          {marks[n.id] && <span className={marks[n.id] === "error" ? "text-red-600" : "text-amber-600"}><Icon name={marks[n.id] === "error" ? "error" : "warning"} /><span className="sr-only">{marks[n.id] === "error" ? "Erreur" : "Avertissement"}</span></span>}
                        </button>
                      </li>
                    ))}
                  </ul>
                  <div className="p-3"><button className="btn w-full justify-center" onClick={() => { setLeftTab("blocks"); setLeftOpen(true); }}><Icon name="plus" size={14} /> Ajouter une étape</button></div>
                </div>
              ) : (
                <FlowGraph
                  ref={flow}
                  ir={ir}
                  editable
                  toolbar
                  selection={existing}
                  issues={marks}
                  agents={state.agents}
                  onChange={change}
                  onSelectionChange={select}
                  onNotice={(m) => notify(m)}
                  onConfigure={(nid) => openInspector(nid)}
                  onDuplicate={(nid) => duplicateSelected([nid])}
                  onRemove={(nid) => removeSelected({ nodes: [nid], edges: [] })}
                  onDropBlock={addBlock}
                  onTidy={tidy}
                  overlay={empty && (
                    <div className="pointer-events-none absolute inset-x-0 top-[12%] z-10 flex justify-center px-4">
                      {emptyCard}
                    </div>
                  )}
                />
              )}
              {verifyOpen && (
                <div className="absolute right-2 top-2 z-30 flex max-h-[calc(100%-1rem)] w-[min(24rem,calc(100%-1rem))] flex-col">
                  <VerifyPanel issues={issues} server={server} onPick={pickIssue} onClose={() => setVerifyOpen(false)} onRecheck={() => void runServerCheck(ir)} />
                </div>
              )}
            </div>
          </div>

          <SidePanel side="right" title="Inspecteur" narrow={narrow} open={rightOpen} onOpenChange={setRightOpen} storageKey="agent-studio:panel:inspector" defaultWidth={360}>
            <div className="h-full overflow-auto" data-testid="inspector">
              {selectedNode ? (
                <NodeInspector
                  key={selectedNode.id}
                  ir={ir}
                  node={selectedNode}
                  state={state}
                  issues={issues.filter((i) => i.nodeId === selectedNode.id)}
                  onChange={change}
                  onDelete={() => removeSelected({ nodes: [selectedNode.id], edges: [] })}
                  onDuplicate={() => duplicateSelected([selectedNode.id])}
                  onNotice={(m) => notify(m)}
                  onSelectNode={(nid) => { select({ nodes: [nid], edges: [] }); if (view === "graph") flow.current?.focus([nid]); }}
                  onStateChange={async () => { await loadState(); }}
                />
              ) : selectedEdge ? (
                <EdgeInspector ir={ir} edgeId={selectedEdge} onChange={change} />
              ) : existing.nodes.length > 1 ? (
                <div className="space-y-3 p-4">
                  <h2 className="text-sm font-semibold text-slate-900">{existing.nodes.length} étapes sélectionnées</h2>
                  <div className="flex flex-wrap gap-2">
                    <button className="btn" onClick={() => duplicateSelected()}><Icon name="copy" size={14} /> Dupliquer</button>
                    <button className="btn" onClick={() => removeSelected()}><Icon name="trash" size={14} /> Supprimer</button>
                    <button className="btn" onClick={() => flow.current?.focus(existing.nodes)}><Icon name="target" size={14} /> Recentrer</button>
                  </div>
                </div>
              ) : (
                <div className="space-y-4 p-4" data-testid="overview">
                  <h2 className="pr-8 text-sm font-semibold text-slate-900">Vue d’ensemble</h2>
                  <div>
                    <label className="field-label" htmlFor="workflow-description">Description</label>
                    <textarea id="workflow-description" className="input h-20 resize-y" value={ir.description} onChange={(e) => change({ ...ir, description: e.target.value }, "description")} placeholder="À quoi sert ce workflow ?" />
                  </div>
                  <dl className="grid grid-cols-3 gap-2 text-center">
                    {([[ir.nodes.length, "étapes"], [agentSteps.length, "étapes agent"], [new Set(agentSteps.map((n) => n.config.agent_id)).size, "agents distincts"]] as const).map(([value, label]) => (
                      <div key={label} className="rounded-md border border-slate-200 p-2"><dd className="text-lg font-semibold text-slate-900">{value}</dd><dt className="text-[11px] text-slate-600">{label}</dt></div>
                    ))}
                  </dl>
                  <button className={`flex w-full items-center gap-2 rounded-md border p-2 text-left text-sm ${errorCount ? "border-red-200 bg-red-50 text-red-900" : warningCount ? "border-amber-200 bg-amber-50 text-amber-950" : "border-emerald-200 bg-emerald-50 text-emerald-900"}`} onClick={openVerify}>
                    <Icon name={errorCount ? "error" : warningCount ? "warning" : "check"} />
                    {errorCount || warningCount ? `${errorCount} erreur${errorCount > 1 ? "s" : ""}, ${warningCount} avertissement${warningCount > 1 ? "s" : ""}` : "Aucun problème détecté"}
                  </button>
                  <details ref={parametersRef} className="fold" open>
                    <summary>Paramètres d’exécution et limites</summary>
                    <div className="space-y-2 border-t border-slate-200 p-3 text-xs text-slate-700">
                      <p><strong className="font-medium">Parallélisme :</strong> {state.limits.parallelism} exécutions Hermes au plus, sur toute l’instance. Un profil ne traite qu’une étape à la fois.</p>
                      <p><strong className="font-medium">Étapes parallèles :</strong> sur un même projet, elles s’exécutent l’une après l’autre pour éviter les écritures concurrentes. Sur des projets distincts avec des profils distincts, elles avancent en même temps.</p>
                      <p><strong className="font-medium">Tentatives et durée :</strong> elles se règlent par étape Agent, dans ses réglages avancés.</p>
                      <p><strong className="font-medium">Version :</strong> {lastVersion ? `dernière version publiée : ${lastVersion.number}.` : "aucune version publiée."} Lancer publie une nouvelle version seulement si le brouillon a changé.</p>
                    </div>
                  </details>
                  <details className="fold">
                    <summary>Raccourcis clavier</summary>
                    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 border-t border-slate-200 p-3 text-xs text-slate-700">
                      {[["Ctrl+Z / Ctrl+Y", "Annuler / rétablir"], ["Ctrl+S", "Enregistrer"], ["Ctrl+D", "Dupliquer"], ["Suppr", "Supprimer la sélection"], ["Ctrl+K", "Rechercher une étape"], ["F", "Recentrer la sélection"], ["Maj+1", "Ajuster à l’écran"], ["Maj+glisser", "Sélection multiple"], ["Ctrl+clic", "Ajouter à la sélection"], ["Flèches", "Déplacer l’étape active"]].map(([k, v]) => <div key={k} className="contents"><dt><kbd className="rounded border border-slate-300 bg-slate-50 px-1 font-sans">{k}</kbd></dt><dd>{v}</dd></div>)}
                    </dl>
                  </details>
                </div>
              )}
            </div>
          </SidePanel>
        </div>
      )}

      {toast && (
        <div role="status" className="glass animate-pop fixed left-1/2 top-14 z-50 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-3 rounded-lg border border-slate-300 border-l-indigo-600 border-l-[3px] px-3 py-2 text-sm text-slate-900 shadow-lg" data-testid="toast">
          <span className="min-w-0">{toast.message}</span>
          {toast.undoable && <button className="shrink-0 font-medium text-indigo-700 underline" onClick={() => { doUndo(); setToast(null); }}>Annuler</button>}
          <button className="shrink-0 rounded text-slate-500 hover:text-slate-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-600" aria-label="Fermer le message" onClick={() => setToast(null)}><Icon name="x" size={14} /></button>
        </div>
      )}

      {runOpen && (
        <Modal title="Lancer le workflow" onClose={() => setRunOpen(false)}>
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void launch(); }}>
            <div>
              <label htmlFor="run-input" className="field-label">Demande à transmettre au workflow</label>
              <textarea id="run-input" className="input min-h-28" value={runInput} onChange={(e) => { runKey.current = idempotencyKey(); setRunInput(e.target.value); }} onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void launch(); } }} />
              <p className="mt-1 text-xs text-slate-600">Décrivez le besoin de ce lancement. Les agents en déduisent le domaine, l’objectif, les livrables et les contraintes dans le périmètre du workflow. Sans nouvelle demande, ils utilisent son cadrage initial.</p>
            </div>
            <fieldset>
              <legend className="field-label">Projets concernés</legend>
              {activeProjects.length === 0 && <p className="rounded-md bg-amber-50 p-2 text-xs text-amber-950">Aucun projet : <a className="underline" href="/#projects">créez-en un</a> avant de lancer.</p>}
              <div className="max-h-32 space-y-1 overflow-auto">
                {activeProjects.map((p) => (
                  <label key={p.id} className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={runProjects.includes(p.id)} onChange={(e) => { runKey.current = idempotencyKey(); setRunProjects((list) => (e.target.checked ? [...list, p.id] : list.filter((x) => x !== p.id))); }} />
                    <span className="min-w-0 truncate" title={p.path}>{p.name}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            {errorCount === 0 && <p className="text-xs text-slate-600">Le lancement utilise une version immuable : {dirty || !id ? "vos modifications seront enregistrées, puis publiées." : lastVersion?.definition_json === state.workflows.find((w) => w.id === id)?.draft_json ? `la version ${lastVersion?.number} sera réutilisée.` : "le brouillon enregistré sera publié."}</p>}
            {errorCount > 0 && <p className="rounded-md bg-red-50 p-2 text-xs text-red-900">{errorCount} erreur{errorCount > 1 ? "s empêchent" : " empêche"} le lancement. Cliquez sur Lancer pour afficher la liste.</p>}
            {errorCount === 0 && warningCount > 0 && <p className="rounded-md bg-amber-50 p-2 text-xs text-amber-950">{warningCount} avertissement{warningCount > 1 ? "s" : ""} à vérifier. <button type="button" className="underline" onClick={() => { setRunOpen(false); openVerify(); }}>Voir la liste</button></p>}
            {runError && <p role="alert" className="rounded-md bg-red-50 p-2 text-xs text-red-900" data-testid="run-error">{runError}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" className="btn" onClick={() => setRunOpen(false)}>Annuler</button>
              <button className="btn btn-primary" disabled={starting} data-testid="run-confirm"><Icon name="play" size={14} /> {starting ? "Lancement…" : dirty || !id ? "Enregistrer et lancer" : "Lancer"}</button>
            </div>
          </form>
        </Modal>
      )}

      {importOpen && (
        <Modal title="Importer un JSON" wide onClose={() => setImportOpen(false)}>
          <div className="space-y-3">
            <p className="text-xs text-slate-600">Un workflow exporté depuis cet éditeur, ou une version téléchargée. Le contenu est validé par le serveur : ses agents doivent exister sur cette instance. Il remplace ensuite le brouillon ; Annuler reste possible et rien n’est enregistré sans votre action.</p>
            <label className="block text-sm"><span className="field-label">Fichier JSON (2 Mo maximum)</span>
              <input type="file" accept=".json,application/json" onChange={async (e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (!file) return;
                if (file.size > 2_000_000) { setImportError("Le fichier est limité à 2 Mo."); return; }
                setImportText(await file.text());
                setImportError(null);
              }} />
            </label>
            <div>
              <label htmlFor="import-json" className="field-label">Contenu</label>
              <textarea id="import-json" className="input min-h-56 font-mono text-xs" spellCheck={false} value={importText} onChange={(e) => { setImportText(e.target.value); setImportError(null); }} />
            </div>
            {importError && <pre role="alert" className="whitespace-pre-wrap break-words rounded-md bg-red-50 p-2 text-xs text-red-900">{importError}</pre>}
            <div className="flex justify-end gap-2">
              <button className="btn" onClick={() => setImportOpen(false)}>Fermer</button>
              <button className="btn btn-primary" disabled={importBusy || !importText.trim()} onClick={() => void importJson()}>{importBusy ? "Validation…" : "Valider et importer"}</button>
            </div>
          </div>
        </Modal>
      )}

      {leaveTo && (
        <Modal title="Modifications non enregistrées" onClose={() => setLeaveTo(null)}>
          <p className="text-sm text-slate-700">Ce workflow contient des modifications non enregistrées. Elles restent dans ce navigateur si vous quittez, jusqu’à ce que vous les restauriez ou les ignoriez.</p>
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <button className="btn" onClick={() => setLeaveTo(null)}>Rester</button>
            <button className="btn" onClick={() => leaveAnyway(leaveTo)}>Quitter sans enregistrer</button>
            <button className="btn btn-primary" data-autofocus disabled={saving} onClick={async () => { if (await save()) leaveAnyway(leaveTo); else setLeaveTo(null); }}>Enregistrer et quitter</button>
          </div>
        </Modal>
      )}

      {conflict && (
        <Modal title="Workflow modifié ailleurs" onClose={() => setConflict(null)}>
          <p className="text-sm text-slate-700">Le brouillon enregistré a changé depuis l’ouverture de cette page, par exemple dans un autre onglet.</p>
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <button className="btn" onClick={() => setConflict(null)}>Annuler</button>
            <button className="btn" onClick={() => { const w = conflict; setConflict(null); adoptServer(w); removeDraft(id); }}>Reprendre la version enregistrée</button>
            <button className="btn btn-danger" onClick={() => void save(true)}>Écraser avec mon brouillon</button>
          </div>
        </Modal>
      )}
    </div>
  );
}
