import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import FlowGraph, { type FlowHandle, type Selection } from "@/components/FlowGraph";
import { api } from "@/lib/api";
import { fromApi } from "@/lib/convert";
import { BRANCH_LABELS, type ActivityEntry, type AgentQuestion, type ApiStep, type ApprovalRow, type AttemptRow, type ControlApproval, type ControlTask, type EventRow, type ExecutionDetail, type ExecutionRow } from "@/lib/types";
import Icon from "./Icon";
import { isWorking, NODE_META, STATUS_META } from "./meta";
import { SidePanel } from "./ui";

const ENDED = new Set(["completed", "failed", "interrupted", "cancelled"]);
const NO_SELECTION: Selection = { nodes: [], edges: [] };

function parse<T>(text: string | null | undefined, fallback: T): T {
  try {
    return text ? (JSON.parse(text) as T) : fallback;
  } catch {
    return fallback;
  }
}

function StatusChip({ status }: { status: string }) {
  const meta = STATUS_META[status];
  if (!meta) return <span className="rounded bg-slate-100 px-1.5 py-0.5 text-xs">{status}</span>;
  return (
    <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-xs font-medium ${meta.chip}`}>
      <Icon name={meta.icon} size={12} className={isWorking(status) ? "animate-spin motion-reduce:animate-none" : ""} />
      {meta.label}
    </span>
  );
}

const when = (date: string) => new Date(date).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" });

function TextBlock({ title, text, tone = "plain", open = false }: { title: string; text: string; tone?: "plain" | "error" | "success"; open?: boolean }) {
  const colors = tone === "error" ? "border-red-200 bg-red-50 text-red-900" : tone === "success" ? "border-emerald-200 bg-emerald-50" : "border-slate-200 bg-slate-50";
  return (
    <details open={open} className={`rounded-md border text-sm ${colors}`}>
      <summary className="cursor-pointer select-none px-2.5 py-1.5 font-medium">{title}</summary>
      <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words border-t border-slate-900/10 px-2.5 py-2 font-sans text-xs">{text}</pre>
    </details>
  );
}

function ControlApprovalCard({ item, stepLabel, onDone, onError }: { item: ControlApproval; stepLabel: string; onDone: () => void; onError: (m: string) => void }) {
  const [answer, setAnswer] = useState("");
  const [sending, setSending] = useState(false);
  async function send(choice: "approved" | "rejected") {
    setSending(true);
    try {
      await api(`/control-approvals/${item.id}/${choice}`, { method: "POST", json: { answer } });
      onDone();
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setSending(false);
    }
  }
  return (
    <div className="rounded-md border border-amber-400 bg-amber-50 p-3 text-sm" data-testid="interaction">
      <div className="flex items-center gap-1.5 font-semibold text-amber-950"><Icon name="message" /> Validation humaine — {stepLabel}</div>
      <p className="mt-2 whitespace-pre-wrap break-words">{item.question}</p>
      <label className="field-label mt-3" htmlFor={`answer-${item.id}`}>Précisions ou commentaire (facultatif)</label>
      <textarea id={`answer-${item.id}`} className="input min-h-16" maxLength={20000} value={answer} disabled={sending} onChange={(e) => setAnswer(e.target.value)} />
      <div className="mt-2 flex flex-wrap gap-2">
        <button className="btn btn-primary" disabled={sending} onClick={() => void send("approved")}>Approuver</button>
        <button className="btn btn-danger" disabled={sending} onClick={() => void send("rejected")}>Refuser</button>
      </div>
    </div>
  );
}

function AttemptApprovalCard({ item, attempt, onDone, onError }: { item: ApprovalRow; attempt?: AttemptRow; onDone: () => void; onError: (m: string) => void }) {
  const [sending, setSending] = useState(false);
  const payload = parse<Record<string, unknown>>(item.payload_json, {});
  async function send(choice: "once" | "deny") {
    setSending(true);
    try {
      if (item.kind === "studio") await api(`/approvals/${item.id}/${choice}`, { method: "POST" });
      else await api(`/attempts/${item.attempt_id}/control`, { method: "POST", json: { action: "approval", choice, request_id: item.remote_request_id } });
      onDone();
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setSending(false);
    }
  }
  return (
    <div className="rounded-md border border-amber-400 bg-amber-50 p-3 text-sm" data-testid="interaction">
      <div className="flex items-center gap-1.5 font-semibold text-amber-950"><Icon name="message" /> {item.kind === "studio" ? "Validation avant démarrage" : "Approbation demandée par Hermes"} — {attempt?.name ?? "Étape"}</div>
      {item.kind === "hermes" && <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words font-sans text-xs">{JSON.stringify(payload, null, 2)}</pre>}
      <div className="mt-2 flex flex-wrap gap-2">
        <button className="btn btn-primary" disabled={sending} onClick={() => void send("once")}>Approuver</button>
        <button className="btn btn-danger" disabled={sending} onClick={() => void send("deny")}>Refuser</button>
      </div>
    </div>
  );
}

const ACTIVITY_LABELS: Record<string, string> = {
  "run.completed": "Exécution terminée",
  "run.failed": "Échec de l’exécution",
  "run.cancelled": "Exécution annulée",
  "run.interrupted": "Exécution interrompue",
  "tool.started": "Outil lancé",
  "tool.completed": "Outil terminé",
  "approval.request": "Autorisation d’outil demandée",
  "approval.responded": "Autorisation d’outil traitée",
  "subagent.start": "Sous-agent lancé",
  "subagent.complete": "Sous-agent terminé",
  "events.gap": "Flux en direct interrompu",
  "question.asked": "Question de l’agent",
  "question.routed": "Question transmise à un agent",
  "question.answered": "Réponse envoyée",
  "question.responder_failed": "Échec de l’agent répondant : retour à une personne",
  "attempt.resumed": "Reprise dans la même session Hermes",
};
const QUESTION_MODE = "Questions : convention Studio et reprise dans la même session Hermes (Hermes 0.21.5 n’expose pas l’outil clarify via /v1/runs).";
const clock = (date: string) => new Date(date).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const seconds = (value: number) => `${value.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} s`;

/** Public timeline line: built only from the server's filtered entries, never from raw Hermes payloads. */
function activityLine(event: EventRow, questions: AgentQuestion[]): { tone: string; text: string; detail?: string } | null {
  const payload = parse<ActivityEntry & Record<string, string>>(event.payload_json, {} as ActivityEntry & Record<string, string>);
  if (event.kind === "activity") {
    if (payload.kind === "message") return { tone: "message", text: `Hermes : « ${payload.text} »` };
    const failed = payload.kind === "tool.completed" && payload.failed;
    const parts = [failed ? "Outil en échec" : ACTIVITY_LABELS[payload.kind] ?? payload.kind, payload.tool, typeof payload.duration === "number" ? seconds(payload.duration) : null];
    const detail = [payload.command, payload.description, payload.preview].filter(Boolean).join("\n");
    return { tone: failed ? "error" : payload.kind.startsWith("approval.") ? "warning" : "plain", text: parts.filter(Boolean).join(" · "), detail: detail || undefined };
  }
  if (event.kind === "events.gap") return { tone: "error", text: `${ACTIVITY_LABELS["events.gap"]} — ${payload.message ?? "L’état reste suivi par l’API Hermes."}` };
  if (event.kind.startsWith("question.") || event.kind === "attempt.resumed") {
    const q = questions.find((x) => x.id === payload.question_id);
    let text = ACTIVITY_LABELS[event.kind];
    if (event.kind === "question.asked" && q) text += ` : « ${q.question} »`;
    if (event.kind === "question.routed") text += ` · ${payload.agent_name ?? q?.responder_name ?? "agent"}`;
    if (event.kind === "question.answered") text = `${payload.by === "agent" ? `Réponse de l’agent « ${payload.agent_name ?? "agent"} »` : "Réponse envoyée par une personne"}${q?.answer ? ` : « ${q.answer.length > 300 ? q.answer.slice(0, 300) + " …" : q.answer} »` : ""}`;
    if (event.kind === "question.responder_failed") text += ` (${payload.reason ?? ""})`;
    return { tone: "warning", text };
  }
  return null;
}

function ActivityTimeline({ events, questions, live }: { events: EventRow[]; questions: AgentQuestion[]; live: boolean }) {
  const lines = events.map((e) => ({ event: e, line: activityLine(e, questions) })).filter((x) => x.line);
  return (
    <section className="space-y-1.5" aria-label="Activité Hermes">
      <div className="flex items-center justify-between gap-2">
        <h4 className="section-title">Activité Hermes</h4>
        <span className={`text-[11px] font-medium ${live ? "text-emerald-700" : "text-slate-500"}`}>{live ? "● En direct" : "Suivi par l’API"}</span>
      </div>
      {!lines.length && <p className="text-xs text-slate-500">Aucune activité publique reçue pour le moment.</p>}
      <ol className="max-h-80 space-y-1 overflow-auto text-xs" data-testid="activity">
        {lines.map(({ event, line }) => {
          const at = event.kind === "activity" ? parse<ActivityEntry>(event.payload_json, {} as ActivityEntry).at : event.created_at;
          const tone = line!.tone === "error" ? "border-red-300 text-red-800" : line!.tone === "warning" ? "border-amber-400 text-amber-950" : line!.tone === "message" ? "border-violet-300 text-slate-900" : "border-slate-200 text-slate-700";
          return (
            <li key={event.seq} className={`break-words border-l-2 pl-2 ${tone}`}>
              <span className="tabular-nums text-slate-500">{at ? clock(at) : ""}</span> · {line!.text}
              {line!.detail && <details className="mt-0.5"><summary className="cursor-pointer text-slate-500">Extrait (expurgé, tronqué)</summary><pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px]">{line!.detail}</pre></details>}
            </li>
          );
        })}
      </ol>
      <p className="text-[11px] text-slate-500">Le raisonnement du modèle n’est pas affiché. Les événements manqués pendant une interruption ne sont pas rejouables.</p>
    </section>
  );
}

const drafts = new Map<string, string>();

function QuestionCard({ item, stepLabel, onDone, onError }: { item: AgentQuestion; stepLabel: string; onDone: () => void; onError: (m: string) => void }) {
  const [answer, setAnswer] = useState(() => drafts.get(item.id) ?? "");
  const [sending, setSending] = useState(false);
  const update = (value: string) => { drafts.set(item.id, value); setAnswer(value); };
  async function send() {
    if (sending || !answer.trim()) return;
    setSending(true);
    try {
      await api(`/questions/${item.id}/answer`, { method: "POST", json: { answer: answer.trim() } });
      drafts.delete(item.id);
      onDone();
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setSending(false);
    }
  }
  const head = (
    <>
      <div className="flex items-center justify-between gap-2 font-semibold"><span className="flex items-center gap-1.5"><Icon name="message" /> Question de l’agent — {stepLabel}</span><StatusChip status={item.status === "answered" ? "answered" : item.status === "cancelled" ? "cancelled" : "waiting_answer"} /></div>
      <p className="mt-1 text-xs text-slate-600">{item.agent_name}{item.route === "agent" ? ` · répondant prévu : ${item.responder_name ?? "agent"}` : " · répondant prévu : une personne"}</p>
      <p className="mt-2 whitespace-pre-wrap break-words text-sm">{item.question}</p>
      {item.context && <details className="mt-1 text-xs"><summary className="cursor-pointer text-slate-600">Message de l’agent avant sa question</summary><pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words font-sans">{item.context}</pre></details>}
    </>
  );
  if (item.status === "answered") {
    return (
      <div className="rounded-md border border-emerald-300 bg-emerald-50 p-3 text-sm" data-testid="question">
        {head}
        <div className="mt-2 border-l-2 border-emerald-500 pl-2">
          <div className="text-xs text-slate-600">{item.answered_by === "agent" ? `Réponse de l’agent « ${item.answered_by_name ?? "agent"} »` : "Réponse envoyée"}{item.answered_at ? ` · ${when(item.answered_at)}` : ""}</div>
          <p className="whitespace-pre-wrap break-words">{item.answer}</p>
        </div>
      </div>
    );
  }
  if (item.status === "cancelled") return <div className="rounded-md border border-slate-200 bg-slate-50 p-3 text-sm" data-testid="question">{head}<p className="mt-2 text-xs text-slate-600">Question annulée avec l’exécution.</p></div>;
  return (
    <div className="rounded-md border border-amber-400 bg-amber-50 p-3 text-sm" data-testid="question">
      {head}
      {item.responder_error && <p role="alert" className="mt-2 rounded border border-red-200 bg-red-50 p-2 text-xs text-red-800">L’agent « {item.responder_name ?? "répondant"} » n’a pas pu répondre : {item.responder_error} La question revient à une personne.</p>}
      <p role="status" className={`mt-2 text-xs font-medium ${item.status === "routing" ? "text-violet-800" : "text-amber-900"}`}>{item.status === "routing" ? `Transmise à l’agent « ${item.responder_name ?? "répondant"} ». En attente de sa réponse — vous pouvez répondre à sa place.` : "En attente de votre réponse."}</p>
      {item.choices.length > 0 && <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Options proposées">{item.choices.map((c) => <button key={c} type="button" className="btn btn-sm" disabled={sending} onClick={() => update(c)}>{c}</button>)}</div>}
      <form className="mt-2" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <label className="field-label" htmlFor={`question-${item.id}`}>Votre réponse</label>
        <textarea id={`question-${item.id}`} className="input min-h-16" maxLength={20000} value={answer} disabled={sending} onChange={(e) => update(e.target.value)} />
        <button className="btn btn-primary mt-2" disabled={sending || !answer.trim()}>{sending ? "Envoi…" : "Envoyer la réponse"}</button>
      </form>
    </div>
  );
}

export default function RunsView({ workflowId, executionId, currentVersion, draftDirty, narrow, onExecutionChange, onBuild }: {
  workflowId: string;
  executionId: string | null;
  currentVersion: number | null;
  draftDirty: boolean;
  narrow: boolean;
  onExecutionChange: (id: string | null) => void;
  onBuild: () => void;
}) {
  const [list, setList] = useState<ExecutionRow[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [detail, setDetail] = useState<ExecutionDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selection, setSelection] = useState<Selection>(NO_SELECTION);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [steer, setSteer] = useState("");
  const [acting, setActing] = useState(false);
  const [leftOpen, setLeftOpen] = useState(!narrow);
  const [rightOpen, setRightOpen] = useState(!narrow);
  const [view, setView] = useState<"graph" | "list">("graph");
  const flow = useRef<FlowHandle>(null);
  const activeId = useRef<string | null>(null);

  useEffect(() => { if (narrow) setView("list"); }, [narrow]);

  const loadList = useCallback(async () => {
    try {
      const rows = await api<ExecutionRow[]>(`/workflows/${workflowId}/executions`);
      setList(rows);
      setListError(null);
      return rows;
    } catch (e) {
      setListError((e as Error).message);
      return null;
    }
  }, [workflowId]);

  const load = useCallback(async (id: string) => {
    try {
      const next = await api<ExecutionDetail>(`/executions/${id}`);
      if (activeId.current !== id) return;
      setDetail(next);
      setError(null);
      return next;
    } catch (e) {
      if (activeId.current === id) setError(`Suivi interrompu : ${(e as Error).message}. Nouvelle tentative…`);
    }
  }, []);

  useEffect(() => { void loadList().then((rows) => { if (!executionId && rows?.[0]) onExecutionChange(rows[0].id); }); }, [loadList]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    activeId.current = executionId;
    setDetail(null); setError(null); setSelection(NO_SELECTION); setProjectId(null); setSteer("");
    if (!executionId) return;
    void load(executionId);
    let lastStatus = "";
    // Events make the view immediate; polling covers state changes that emit none and a dropped stream.
    const source = new EventSource(`/api/executions/${executionId}/events`);
    let queued = false;
    const refresh = () => {
      if (queued) return;
      queued = true;
      setTimeout(() => { queued = false; void load(executionId).then((next) => {
        if (next && next.execution.status !== lastStatus) {
          lastStatus = next.execution.status;
          void loadList();
        }
      }); }, 150);
    };
    source.addEventListener("studio", refresh);
    const poll = setInterval(refresh, 2500);
    return () => { source.close(); clearInterval(poll); };
  }, [executionId, load, loadList]);

  const snapshot = useMemo(() => (detail?.definition ? fromApi(detail.definition) : null), [detail?.definition]);
  const projectList = detail?.projects ?? [];
  const project = projectId ?? projectList[0]?.id ?? null;

  const latest = useMemo(() => {
    const byStep = new Map<string, AttemptRow>();
    for (const a of detail?.attempts ?? []) {
      if (a.project_id !== project || !a.step_key) continue;
      const known = byStep.get(a.step_key);
      if (!known || a.number > known.number) byStep.set(a.step_key, a);
    }
    return byStep;
  }, [detail?.attempts, project]);
  const controls = useMemo(() => new Map<string, ControlTask>((detail?.control_tasks ?? []).filter((t) => t.project_id === project).map((t) => [t.step_key, t])), [detail?.control_tasks, project]);

  const statuses = useMemo(() => {
    const out: Record<string, string> = {};
    for (const [key, a] of latest) out[key] = a.status;
    for (const [key, t] of controls) out[key] = t.status;
    return out;
  }, [latest, controls]);
  const stepModels = useMemo(() => {
    const out: Record<string, string> = {};
    for (const [key, a] of latest) {
      const model = a.actual_model ?? a.requested_model;
      if (model) out[key] = model;
    }
    return out;
  }, [latest]);

  const runs = useMemo(() => new Map((detail?.runs ?? []).map((r) => [r.attempt_id, parse<Record<string, unknown>>(r.snapshot_json, {})])), [detail?.runs]);
  const stepLabel = useCallback((key: string) => {
    const n = snapshot?.nodes.find((x) => x.id === key);
    return n ? n.label || NODE_META[n.type].title : key;
  }, [snapshot]);

  const execution = detail?.execution;
  const running = !!execution && !ENDED.has(execution.status);
  const waitingControl = (detail?.control_approvals ?? []).filter((c) => c.status === "pending");
  const waitingAttempts = (detail?.approvals ?? []).filter((a) => a.status === "pending");
  const questions = detail?.questions ?? [];
  const openQuestions = questions.filter((q) => q.status === "pending_human" || q.status === "routing");
  const waitingCount = waitingControl.length + waitingAttempts.length + openQuestions.length;
  const live = new Set(detail?.live_attempts ?? []);
  const questionStep = (q: AgentQuestion) => stepLabel(attemptOf(q.attempt_id ?? "")?.step_key ?? "");
  const attemptOf = (id: string) => detail?.attempts.find((a) => a.id === id);
  const refreshNow = () => { if (executionId) void load(executionId); setError(null); };

  const usages = Array.from(runs.values()).map((s) => s.usage as { total_tokens?: unknown; cost?: unknown } | undefined).filter((u) => u && Object.keys(u).length);
  const tokens = usages.map((u) => u!.total_tokens).filter((v): v is number => typeof v === "number");
  const costs = usages.map((u) => u!.cost).filter((v): v is number => typeof v === "number");

  const selectedId = selection.nodes[0] ?? null;
  const selected = snapshot?.nodes.find((n) => n.id === selectedId);
  const selectedAttempt = selectedId ? latest.get(selectedId) : undefined;
  const selectedControl = selectedId ? controls.get(selectedId) : undefined;
  const selectedStep: ApiStep | undefined = detail?.definition?.steps.find((s) => s.id === selectedId);
  const selectedRun = selectedAttempt ? runs.get(selectedAttempt.id) : undefined;
  const stepAttempts = (detail?.attempts ?? []).filter((a) => a.step_key === selectedId && a.project_id === project);
  const stepAttemptIds = new Set(stepAttempts.map((a) => a.id));
  // Continuations after an answer resume the same try: only fresh tries count against the limit.
  const attemptsDone = stepAttempts.filter((a) => !a.question_id).length;
  const stepQuestions = questions.filter((q) => q.attempt_id && stepAttemptIds.has(q.attempt_id));
  const stepEvents = (detail?.events ?? []).filter((e) => e.attempt_id && stepAttemptIds.has(e.attempt_id));
  const maxAttempts = selectedStep?.max_attempts ?? 1;
  const canRetry = !!selectedAttempt && ["failed", "interrupted", "cancelled"].includes(selectedAttempt.status) && attemptsDone < maxAttempts;

  function selectStep(id: string) {
    setSelection({ nodes: [id], edges: [] });
    setRightOpen(true);
    flow.current?.focus([id]);
  }

  async function act(action: () => Promise<unknown>) {
    setActing(true);
    try {
      await action();
      refreshNow();
      void loadList();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setActing(false);
    }
  }

  const stepRows = (
    <ul className="divide-y divide-slate-100 bg-white">
      {snapshot?.nodes.map((n) => (
        <li key={n.id}>
          <button className={`flex w-full items-center gap-2.5 px-4 py-3 text-left hover:bg-slate-50 ${n.id === selectedId ? "bg-indigo-50" : ""}`} onClick={() => selectStep(n.id)}>
            <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded ${NODE_META[n.type].tile}`}><Icon name={NODE_META[n.type].icon} size={14} /></span>
            <span className="min-w-0 flex-1 truncate text-sm font-medium text-slate-900">{n.label || NODE_META[n.type].title}</span>
            {statuses[n.id] && <StatusChip status={statuses[n.id]} />}
          </button>
        </li>
      ))}
    </ul>
  );

  return (
    <div className="relative flex min-h-0 flex-1">
      <SidePanel side="left" title="Exécutions" narrow={narrow} open={leftOpen} onOpenChange={setLeftOpen} storageKey="agent-studio:panel:runs" defaultWidth={280}>
        <div className="flex h-full flex-col">
          <div className="flex h-10 items-center border-b border-slate-200 px-3 text-sm font-semibold text-slate-900">Exécutions</div>
          <div className="min-h-0 flex-1 overflow-auto p-2">
            {listError && <div className="rounded-md bg-red-50 p-2 text-xs text-red-800">{listError} <button className="underline" onClick={() => void loadList()}>Réessayer</button></div>}
            {!listError && list === null && <p className="p-2 text-sm text-slate-500">Chargement…</p>}
            {list?.length === 0 && <p className="p-2 text-sm text-slate-500">Aucune exécution pour ce workflow. Utilisez le bouton Lancer.</p>}
            <ul className="space-y-1">
              {list?.map((r) => {
                const status = r.id === execution?.id ? execution.status : r.status;
                const demande = parse<Record<string, string>>(r.parameters_json, {}).demande;
                return (
                  <li key={r.id}>
                    <button onClick={() => { onExecutionChange(r.id); if (narrow) setLeftOpen(false); }} aria-current={r.id === executionId} className={`w-full rounded-md border p-2 text-left ${r.id === executionId ? "border-indigo-500 bg-indigo-50" : "border-slate-200 hover:bg-slate-50"}`}>
                      <div className="flex items-center justify-between gap-2"><StatusChip status={status} /><span className="text-[11px] text-slate-500">version {r.version_number}</span></div>
                      <div className="mt-1 truncate text-xs text-slate-800" title={demande}>{demande || "Sans demande"}</div>
                      <div className="text-[11px] text-slate-500">{when(r.created_at)}</div>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      </SidePanel>

      <div className="flex min-w-0 flex-1 flex-col bg-slate-100">
        {detail && (
          <div className="border-b border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs text-slate-800" role="note" data-testid="snapshot-banner">
            <span className="font-medium">Version publiée en lecture seule</span> — graphe réellement exécuté (version {detail.version_number}).{" "}
            {(currentVersion !== null && currentVersion !== detail.version_number) || draftDirty ? "Il diffère du brouillon en cours, qui n’est pas affecté. " : ""}
            <button className="font-medium text-indigo-700 underline" onClick={onBuild}>Revenir à Construire</button>
          </div>
        )}
        {waitingCount > 0 && (
          <button className="flex items-center gap-2 border-b border-amber-300 bg-amber-100 px-3 py-2 text-left text-sm font-medium text-amber-950" onClick={() => { setSelection(NO_SELECTION); setRightOpen(true); }}>
            <Icon name="message" /> {waitingCount} réponse{waitingCount > 1 ? "s" : ""} attendue{waitingCount > 1 ? "s" : ""} pour poursuivre l’exécution — répondre
          </button>
        )}
        {error && <div role="alert" className="border-b border-red-200 bg-red-50 px-3 py-1.5 text-sm text-red-800">{error}</div>}
        {projectList.length > 1 && (
          <div className="flex items-center gap-2 border-b border-slate-200 bg-white px-3 py-1.5 text-xs">
            <label htmlFor="run-project" className="font-medium text-slate-700">Projet affiché</label>
            <select id="run-project" className="input w-auto py-0.5 text-xs" value={project ?? ""} onChange={(e) => setProjectId(e.target.value)}>{projectList.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
          </div>
        )}
        {narrow && (
          <div className="flex items-center gap-2 border-b border-slate-200 bg-white px-2 py-1.5">
            <button className="btn btn-sm" onClick={() => setLeftOpen(true)}>Exécutions</button>
            <button className="btn btn-sm" onClick={() => setRightOpen(true)}>Détails</button>
            <button className="btn btn-sm ml-auto" onClick={() => setView(view === "list" ? "graph" : "list")}><Icon name={view === "list" ? "graph" : "list"} size={12} /> {view === "list" ? "Graphe" : "Liste"}</button>
          </div>
        )}
        <div className="relative min-h-0 flex-1">
          {!executionId && <div className="flex h-full items-center justify-center p-6 text-center text-sm text-slate-500">{list?.length === 0 ? "Aucune exécution à afficher." : "Sélectionnez une exécution."}</div>}
          {executionId && !snapshot && !error && <div className="flex h-full items-center justify-center text-sm text-slate-500">Chargement de l’exécution…</div>}
          {snapshot && narrow && view === "list" && <div className="h-full overflow-auto">{stepRows}</div>}
          {snapshot && !(narrow && view === "list") && (
            <FlowGraph
              key={detail!.execution.id}
              ref={flow}
              ir={snapshot}
              statuses={statuses}
              stepModels={stepModels}
              selection={selection}
              toolbar
              onSelectionChange={(next) => {
                setSelection((old) => (old.nodes.join() === next.nodes.join() && old.edges.join() === next.edges.join() ? old : next));
                if (next.nodes.length) setRightOpen(true);
              }}
            />
          )}
        </div>
      </div>

      <SidePanel side="right" title="Détails de l’exécution" narrow={narrow} open={rightOpen} onOpenChange={setRightOpen} storageKey="agent-studio:panel:run-details" defaultWidth={400}>
        <div className="h-full overflow-auto">
          {!detail && <p className="p-4 text-sm text-slate-500">Aucune exécution sélectionnée.</p>}
          {detail && selected && (
            <div className="space-y-3 p-4 pr-10">
              <button className="flex items-center gap-1 text-xs text-indigo-700 hover:underline" onClick={() => setSelection(NO_SELECTION)}><Icon name="left" size={12} /> Résumé de l’exécution</button>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">{NODE_META[selected.type].title}</div>
                  <h3 className="break-words text-sm font-semibold text-slate-900">{selected.label || selected.id}</h3>
                </div>
                {statuses[selected.id] && <StatusChip status={statuses[selected.id]} />}
              </div>
              {!selectedAttempt && !selectedControl && <p className="text-sm text-slate-500">Cette étape ne s’applique pas au projet affiché.</p>}
              {selectedControl?.branch && <p className="text-sm text-slate-700">Chemin suivi : <strong className="font-medium">{BRANCH_LABELS[selectedControl.branch] ?? selectedControl.branch}</strong></p>}
              {selectedControl?.error && <TextBlock title="Erreur" text={selectedControl.error} tone="error" open />}
              {selectedControl?.output && <TextBlock title="Sortie" text={selectedControl.output} open />}
              {waitingControl.filter((c) => c.step_key === selected.id && c.project_id === project).map((item) => <ControlApprovalCard key={item.id} item={item} stepLabel={stepLabel(item.step_key)} onDone={refreshNow} onError={setError} />)}
              {(detail.control_approvals ?? []).filter((c) => c.step_key === selected.id && c.project_id === project && c.status !== "pending").map((c) => <p key={c.id} className="text-sm text-slate-700">Décision : <strong className="font-medium">{c.status === "approved" ? "Approuvé" : c.status === "rejected" ? "Refusé" : "Annulée"}</strong>{c.answer ? ` — ${c.answer}` : ""}</p>)}
              {selectedAttempt && (
                <>
                  <p className="text-xs text-slate-600">{selectedAttempt.agent_name} · tentative {attemptsDone} sur {maxAttempts}{selectedAttempt.question_id ? " · reprise après réponse, même session Hermes" : ""}</p>
                  <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-md border border-slate-200 bg-slate-50 p-2 text-xs" data-testid="attempt-models">
                    <dt className="text-slate-500">Modèle demandé</dt>
                    <dd className="break-all font-mono text-slate-800">{[selectedAttempt.requested_provider, selectedAttempt.requested_model].filter(Boolean).join(" / ") || "pas encore soumis"}</dd>
                    <dt className="text-slate-500">Déclaré par Hermes</dt>
                    <dd className={selectedAttempt.actual_model ? "break-all font-mono text-violet-700" : "flex items-center gap-1 text-amber-700"}>{selectedAttempt.actual_model ? [selectedAttempt.actual_provider, selectedAttempt.actual_model].filter(Boolean).join(" / ") : <><Icon name="warning" size={12} /> non déclaré par Hermes</>}</dd>
                  </dl>
                  {typeof (selectedRun?.usage as { total_tokens?: unknown } | undefined)?.total_tokens === "number" && <p className="text-xs text-slate-600">{(selectedRun!.usage as { total_tokens: number }).total_tokens.toLocaleString("fr-FR")} tokens déclarés</p>}
                  {waitingAttempts.filter((a) => a.attempt_id === selectedAttempt.id).map((item) => <AttemptApprovalCard key={item.id} item={item} attempt={selectedAttempt} onDone={refreshNow} onError={setError} />)}
                  {stepQuestions.slice().reverse().map((q) => <QuestionCard key={q.id} item={q} stepLabel={stepLabel(selected.id)} onDone={refreshNow} onError={setError} />)}
                  {stepQuestions.length > 0 && <p className="text-[11px] text-slate-500">{QUESTION_MODE}</p>}
                  {selectedAttempt.error && <TextBlock title="Erreur" text={selectedAttempt.error} tone="error" open />}
                  {selectedAttempt.request_json && <TextBlock title="Entrée" text={parse<{ input?: string }>(selectedAttempt.request_json, {}).input ?? ""} />}
                  {typeof selectedRun?.output === "string" && selectedRun.output && !["waiting_answer", "answered"].includes(selectedAttempt.status) && <TextBlock title="Sortie" text={selectedRun.output} open />}
                  <ActivityTimeline events={stepEvents} questions={questions} live={stepAttempts.some((a) => live.has(a.id))} />
                  {["running", "queued_remote"].includes(selectedAttempt.status) && (
                    <form className="space-y-1" onSubmit={(e) => { e.preventDefault(); void act(async () => { await api(`/attempts/${selectedAttempt.id}/control`, { method: "POST", json: { action: "steer", input: steer } }); setSteer(""); }); }}>
                      <label className="field-label" htmlFor="steer">Transmettre une instruction à l’agent</label>
                      <textarea id="steer" className="input min-h-16" value={steer} onChange={(e) => setSteer(e.target.value)} />
                      <button className="btn btn-sm" disabled={acting || !steer.trim()}>Transmettre</button>
                    </form>
                  )}
                  {canRetry && <button className="btn" disabled={acting} onClick={() => void act(() => api(`/attempts/${selectedAttempt.id}/retry`, { method: "POST" }))}><Icon name="refresh" size={14} /> Relancer cette étape</button>}
                  {["failed", "interrupted", "cancelled"].includes(selectedAttempt.status) && !canRetry && <p className="text-xs text-slate-600">Relance indisponible : la limite de {maxAttempts} tentative{maxAttempts > 1 ? "s" : ""} de cette version est atteinte.</p>}
                  {["unknown", "disconnected"].includes(selectedAttempt.status) && <p className="text-xs text-slate-600">Relance indisponible : l’issue est inconnue. L’ordonnanceur continue de consulter Hermes pour éviter de répéter des écritures.</p>}
                </>
              )}
            </div>
          )}
          {detail && execution && !selected && (
            <div className="space-y-3 p-4">
              <div className="flex items-center justify-between gap-2 pr-8"><h3 className="text-sm font-semibold text-slate-900">Résumé</h3><StatusChip status={execution.status} /></div>
              <dl className="space-y-1 text-xs text-slate-700">
                <div>Lancée le {when(execution.created_at)}</div>
                <div>Projets : {projectList.map((p) => p.name).join(", ")}</div>
                <div data-testid="usage">{tokens.length ? `${tokens.reduce((a, b) => a + b, 0).toLocaleString("fr-FR")} tokens déclarés${tokens.length < runs.size ? " (partiel)" : ""}` : "Tokens non déclarés par Hermes"}{costs.length ? ` · coût déclaré ${costs.reduce((a, b) => a + b, 0).toFixed(4)} $` : ""}</div>
              </dl>
              {waitingControl.map((item) => <ControlApprovalCard key={item.id} item={item} stepLabel={stepLabel(item.step_key)} onDone={refreshNow} onError={setError} />)}
              {waitingAttempts.map((item) => <AttemptApprovalCard key={item.id} item={item} attempt={attemptOf(item.attempt_id)} onDone={refreshNow} onError={setError} />)}
              {openQuestions.map((q) => <QuestionCard key={q.id} item={q} stepLabel={questionStep(q)} onDone={refreshNow} onError={setError} />)}
              {openQuestions.length > 0 && <p className="text-[11px] text-slate-500">{QUESTION_MODE}</p>}
              {parse<Record<string, string>>(execution.parameters_json, {}).demande && <TextBlock title="Demande" text={parse<Record<string, string>>(execution.parameters_json, {}).demande} />}
              {Array.from(controls.values()).filter((t) => t.status === "completed" && t.output && detail.definition?.steps.find((s) => s.id === t.step_key)?.kind === "output").map((t) => <TextBlock key={t.id} title={`Résultat : ${stepLabel(t.step_key)}`} text={t.output!} tone="success" open />)}
              {execution.status === "completed" && (
                <p className="flex items-start gap-1.5 rounded-md border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900" data-testid="completed-note">
                  <Icon name="warning" size={14} className="mt-px" />
                  <span>« Terminé » signifie que les tentatives Hermes sont finies. Cela ne confirme pas qu’un livrable a été produit : vérifiez les sorties des étapes et le répertoire du projet.</span>
                </p>
              )}

              <section className="space-y-2 rounded-md border border-slate-200 p-3">
                <h4 className="section-title">Actions</h4>
                <button className="btn btn-sm" disabled={!running || acting || !!execution.stop_requested_at} onClick={() => void act(() => api(`/executions/${execution.id}/stop`, { method: "POST" }))}><Icon name="stop" size={12} /> Interrompre l’exécution</button>
                {!running && <p className="text-xs text-slate-600">Interrompre est indisponible : cette exécution est terminée.</p>}
                <p className="text-xs text-slate-600">Pour relancer une étape en échec, sélectionnez-la dans le graphe. Une relance crée une nouvelle tentative ; elle ne restaure pas un processus distant.</p>
                <a className="text-xs text-indigo-700 underline" href={`/#executions/${execution.id}`}>Conversations et journal détaillé</a>
              </section>

              <details className="fold" open>
                <summary>Étapes</summary>
                <div className="max-h-72 overflow-auto border-t border-slate-200">{stepRows}</div>
              </details>
            </div>
          )}
        </div>
      </SidePanel>
    </div>
  );
}
