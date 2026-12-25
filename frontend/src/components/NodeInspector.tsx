import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { connect, connectionProblem, stepsUsingAgent } from "@/lib/graph";
import { BRANCHES, BRANCH_LABELS, type Agent, type IREdge, type IRNode, type Project, type StudioState, type WorkflowIR } from "@/lib/types";
import type { Issue } from "@/lib/validation";
import Icon from "./workflow/Icon";
import { NODE_META } from "./workflow/meta";
import { Modal } from "./workflow/ui";

type Change = (ir: WorkflowIR, mergeKey?: string) => void;

const stepName = (n: IRNode) => n.label || NODE_META[n.type].title;

export function agentModel(agent: Agent): string | null {
  if (agent.model) return agent.model;
  try {
    return (JSON.parse(agent.hermes_metadata_json || "{}") as { model?: string }).model || null;
  } catch {
    return null;
  }
}

function IssueList({ issues }: { issues: Issue[] }) {
  if (!issues.length) return null;
  return (
    <ul className="space-y-1">
      {issues.map((i, index) => (
        <li key={index} className={`flex gap-2 rounded-md p-2 text-xs ${i.severity === "error" ? "bg-red-50 text-red-800" : "bg-amber-50 text-amber-900"}`}>
          <Icon name={i.severity === "error" ? "error" : "warning"} size={14} className="mt-px" />
          <span>{i.message}</span>
        </li>
      ))}
    </ul>
  );
}

function Connections({ ir, node, onChange, onNotice, onSelectNode }: { ir: WorkflowIR; node: IRNode; onChange: Change; onNotice: (m: string) => void; onSelectNode: (id: string) => void }) {
  const incoming = ir.edges.filter((e) => e.target === node.id);
  const name = (id: string) => {
    const n = ir.nodes.find((x) => x.id === id);
    return n ? stepName(n) : id;
  };
  const remove = (edge: IREdge) => onChange({ ...ir, edges: ir.edges.filter((e) => e.id !== edge.id) });
  const others = ir.nodes.filter((n) => n.id !== node.id);

  function add(link: { source: string; target: string; branch?: string | null }) {
    const next = connect(ir, link);
    if ("error" in next) onNotice(next.error);
    else onChange(next);
  }
  const row = (edge: IREdge, peer: string) => (
    <li key={edge.id} className="flex items-center gap-1 rounded bg-slate-50 py-0.5 pl-2 pr-0.5 text-xs">
      <button className="min-w-0 flex-1 truncate text-left text-slate-800 hover:underline" title={name(peer)} onClick={() => onSelectNode(peer)}>{name(peer)}</button>
      <button className="icon-btn hover:text-red-700" aria-label={`Supprimer la connexion avec ${name(peer)}`} title="Supprimer la connexion" onClick={() => remove(edge)}><Icon name="x" size={12} /></button>
    </li>
  );
  const outgoing = (branch: string | null) => ir.edges.filter((e) => e.source === node.id && (branch === null || e.branch === branch));
  return (
    <details className="fold" open>
      <summary>Connexions</summary>
      <div className="space-y-3 border-t border-slate-200 p-3">
        {node.type !== "trigger" && (
          <div>
            <div className="field-label">Entrées</div>
            {incoming.length === 0 && <p className="text-xs text-slate-500">Aucune entrée.</p>}
            <ul className="space-y-1">{incoming.map((e) => row(e, e.source))}</ul>
            <select aria-label="Ajouter une entrée" className="input mt-1 py-1 text-xs" value="" onChange={(e) => {
              const source = ir.nodes.find((n) => n.id === e.target.value);
              if (source) add({ source: source.id, target: node.id, branch: BRANCHES[source.type]?.[0] ?? null });
            }}>
              <option value="">Ajouter une entrée…</option>
              {others.map((n) => {
                const problem = connectionProblem(ir, { source: n.id, target: node.id, branch: BRANCHES[n.type]?.[0] ?? null });
                return <option key={n.id} value={n.id} disabled={!!problem}>{stepName(n)}{BRANCHES[n.type] ? ` (${BRANCH_LABELS[BRANCHES[n.type]![0]]})` : ""}{problem ? " — indisponible" : ""}</option>;
              })}
            </select>
          </div>
        )}
        {node.type !== "output" && (BRANCHES[node.type] ?? [null]).map((branch) => (
          <div key={branch ?? "out"}>
            <div className="field-label">{branch ? `Branche « ${BRANCH_LABELS[branch]} »` : "Sorties"}</div>
            {outgoing(branch).length === 0 && <p className="text-xs text-slate-500">Non reliée.</p>}
            <ul className="space-y-1">{outgoing(branch).map((e) => row(e, e.target))}</ul>
            <select aria-label={branch ? `Relier la branche ${BRANCH_LABELS[branch]}` : "Relier à une étape"} className="input mt-1 py-1 text-xs" value="" onChange={(e) => e.target.value && add({ source: node.id, target: e.target.value, branch })}>
              <option value="">Relier à une étape…</option>
              {others.map((n) => {
                const problem = connectionProblem(ir, { source: node.id, target: n.id, branch });
                return <option key={n.id} value={n.id} disabled={!!problem}>{stepName(n)}{problem ? " — indisponible" : ""}</option>;
              })}
            </select>
          </div>
        ))}
      </div>
    </details>
  );
}

/** Creates a Hermes profile: it exists outside this draft, so it is explicit and not part of undo. */
function AgentDialog({ state, source, onClose, onCreated }: { state: StudioState; source?: Agent; onClose: () => void; onCreated: (agent: Agent) => void }) {
  const [name, setName] = useState(source ? `${source.name} (copie)` : "");
  const [profile, setProfile] = useState(source ? `${source.profile}-copie` : "");
  const [description, setDescription] = useState(source?.description ?? "");
  const [instructions, setInstructions] = useState("");
  const [connection, setConnection] = useState(source?.connection_id ?? state.connections[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const created = await api<Agent>("/agents", {
        method: "POST",
        json: { connection_id: connection, profile, name, description, instructions, create_remote: true, ...(source ? { source_profile: source.profile } : {}) },
      });
      onCreated(created);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title={source ? "Dupliquer le profil de l’agent" : "Créer un agent"} onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <p className="text-xs text-slate-600">{source ? `Crée dans Hermes un nouveau profil copié de « ${source.profile} », sans historique ni canaux. Il sera affecté à cette étape seulement.` : "Crée un nouveau profil dans Hermes. Son modèle et ses compétences se règlent ensuite dans la page Agents."}</p>
        {state.connections.length > 1 && (
          <label className="block"><span className="field-label">Connexion Hermes</span>
            <select className="input" value={connection} onChange={(e) => setConnection(e.target.value)}>{state.connections.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
          </label>
        )}
        {!state.connections.length && <p role="alert" className="rounded-md bg-red-50 p-2 text-xs text-red-900">Aucune connexion Hermes : ajoutez-en une dans <a className="underline" href="/#settings">Paramètres</a>.</p>}
        <label className="block"><span className="field-label">Nom dans Agent Studio</span><input className="input" required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label className="block"><span className="field-label">Nom du profil Hermes</span><input className="input font-mono text-xs" required pattern="[a-zA-Z0-9][a-zA-Z0-9_\-]{0,63}" value={profile} onChange={(e) => setProfile(e.target.value)} /><span className="field-hint">64 caractères maximum ; commence par une lettre ou un chiffre. Les majuscules sont converties en minuscules.</span></label>
        <label className="block"><span className="field-label">Spécialité</span><input className="input" value={description} onChange={(e) => setDescription(e.target.value)} /></label>
        {!source && <label className="block"><span className="field-label">Instructions du profil (SOUL.md)</span><textarea className="input h-24 font-mono text-xs" value={instructions} onChange={(e) => setInstructions(e.target.value)} /></label>}
        {error && <p role="alert" className="whitespace-pre-wrap break-words rounded-md bg-red-50 p-2 text-xs text-red-900">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn" onClick={onClose}>Annuler</button>
          <button className="btn btn-primary" disabled={busy || !connection}>{busy ? "Création dans Hermes…" : "Créer dans Hermes"}</button>
        </div>
      </form>
    </Modal>
  );
}

/** The profile's SOUL.md lives in Hermes: reading is on demand and saving acts right away, for every workflow. */
function SoulEditor({ agent, shared }: { agent: Agent; shared: number }) {
  const [open, setOpen] = useState(false);
  const [content, setContent] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open || content !== null) return;
    let active = true;
    api<{ content: string }>(`/agents/${agent.id}/instructions`).then(
      (d) => { if (active) { setContent(d.content); setDraft(d.content); } },
      (e) => { if (active) setStatus({ text: `Lecture impossible : ${e.message}`, error: true }); },
    );
    return () => { active = false; };
  }, [open, content, agent.id]);
  async function save() {
    setBusy(true);
    try {
      await api(`/agents/${agent.id}/instructions`, { method: "PUT", json: { content: draft } });
      setContent(draft);
      setStatus({ text: "Enregistré dans Hermes." });
    } catch (e) {
      setStatus({ text: `Échec : ${(e as Error).message}. Votre texte reste dans le champ.`, error: true });
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="fold bg-white" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Instructions du profil (SOUL.md)</summary>
      <div className="space-y-2 border-t border-slate-200 p-3">
        <p className="text-xs text-amber-900">S’applique immédiatement dans Hermes, à tous les workflows utilisant ce profil{shared > 1 ? ` (dont ${shared} étapes ici)` : ""}. Cette action n’est pas couverte par Annuler.</p>
        {content === null && !status && <p className="text-xs text-slate-500">Lecture depuis Hermes…</p>}
        {content !== null && <textarea aria-label="Instructions du profil" className="input h-32 font-mono text-xs" value={draft} onChange={(e) => { setDraft(e.target.value); setStatus(null); }} />}
        {status && <p role="status" className={`text-xs ${status.error ? "text-red-700" : "text-emerald-700"}`}>{status.text}</p>}
        {content !== null && <button className="btn btn-sm" disabled={busy || draft === content} onClick={() => void save()}>{busy ? "Enregistrement…" : "Enregistrer dans Hermes"}</button>}
      </div>
    </details>
  );
}

/** Stored in the step, so the published version decides: editing the draft never changes a running execution. */
function QuestionRouting({ node, state, agentId, set }: { node: IRNode; state: StudioState; agentId?: string; set: (patch: Record<string, unknown>, key: string) => void }) {
  const mode = node.config.question_mode === "agent" ? "agent" : "human";
  const responderId = node.config.question_agent_id as string | undefined;
  const responders = state.agents.filter((a) => a.id !== agentId && (!a.archived_at || a.id === responderId));
  const name = `question-mode-${node.id}`;
  return (
    <fieldset className="space-y-2 rounded-md border border-slate-200 p-3">
      <legend className="px-1 text-xs font-semibold text-slate-800">Qui répond aux questions ?</legend>
      <p className="text-xs text-slate-600">Si l’agent manque d’une information, il pose une question et l’étape attend la réponse avant de reprendre dans la même session Hermes.</p>
      <label className="flex items-start gap-2 text-sm">
        <input type="radio" className="mt-0.5" name={name} checked={mode === "human"} onChange={() => set({ question_mode: "human", question_agent_id: undefined }, "question-mode")} />
        <span>Une personne dans l’interface<span className="field-hint">La question apparaît dans le détail de l’exécution ; l’étape attend votre réponse.</span></span>
      </label>
      <label className="flex items-start gap-2 text-sm">
        <input type="radio" className="mt-0.5" name={name} checked={mode === "agent"} onChange={() => set({ question_mode: "agent" }, "question-mode")} />
        <span>Un autre agent<span className="field-hint">Il reçoit la question et le contexte utile ; sa réponse est renvoyée à l’agent de l’étape. En cas d’échec, la question revient à une personne.</span></span>
      </label>
      {mode === "agent" && (
        <div>
          <label className="field-label" htmlFor={`question-agent-${node.id}`}>Agent qui répond</label>
          <select id={`question-agent-${node.id}`} className="input" value={responderId ?? ""} aria-invalid={!responderId} onChange={(e) => set({ question_agent_id: e.target.value || undefined }, "question-agent")}>
            <option value="">Choisir un agent…</option>
            {responders.map((a) => <option key={a.id} value={a.id}>{a.name}{a.archived_at ? " (archivé)" : ""}</option>)}
          </select>
          {!responderId && <span className="field-hint text-red-700">Obligatoire pour publier.</span>}
          <span className="field-hint">L’agent de l’étape ne peut pas se répondre à lui-même. Une réponse d’agent n’autorise jamais l’exécution d’un outil : les autorisations restent demandées à une personne.</span>
        </div>
      )}
    </fieldset>
  );
}

function AgentSection({ ir, node, state, onChange, onStateChange }: { ir: WorkflowIR; node: IRNode; state: StudioState; onChange: Change; onStateChange: () => Promise<void> }) {
  const agentId = node.config.agent_id as string | undefined;
  const agent = state.agents.find((a) => a.id === agentId);
  const shared = stepsUsingAgent(ir, agentId);
  const [dialog, setDialog] = useState<"new" | "copy" | null>(null);
  const available = state.agents.filter((a) => !a.archived_at || a.id === agentId);
  const set = (patch: Record<string, unknown>, key: string) =>
    onChange({ ...ir, nodes: ir.nodes.map((n) => (n.id === node.id ? { ...n, config: { ...n.config, ...patch } } : n)) }, `node:${node.id}:${key}`);
  const model = agent && agentModel(agent);
  const projects: Project[] = state.projects.filter((p) => !p.archived_at || p.id === node.config.target);

  return (
    <>
      <div>
        <label className="field-label" htmlFor="step-agent">Agent affecté</label>
        <select id="step-agent" className="input" value={agent ? agent.id : ""} onChange={(e) => { if (e.target.value === "__new__") setDialog("new"); else if (e.target.value) set({ agent_id: e.target.value }, "agent"); }}>
          <option value="" disabled>Choisir un agent…</option>
          {available.map((a) => <option key={a.id} value={a.id}>{a.name}{a.archived_at ? " (archivé)" : ""}</option>)}
          <option value="__new__">+ Créer un agent</option>
        </select>
      </div>
      <div>
        <label className="field-label" htmlFor="step-instructions">Instructions de l’étape</label>
        <textarea id="step-instructions" className="input h-32 font-mono text-xs" value={String(node.config.instructions ?? "")} onChange={(e) => set({ instructions: e.target.value }, "instructions")} />
        <span className="field-hint">Le travail demandé ici. Elles complètent les instructions durables du profil et ne concernent que cette étape.</span>
      </div>

      {agent && (
        <section aria-label="Propriétés de l’agent" className="space-y-3 rounded-md border border-indigo-200 bg-indigo-50/40 p-3">
          <div>
            <div className="flex items-center gap-1.5 text-xs font-semibold text-indigo-900"><Icon name="bot" size={14} /> Propriétés de l’agent</div>
            <p className="mt-0.5 text-xs text-slate-600">Partagées : elles appartiennent au profil Hermes, pas à ce workflow.</p>
          </div>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
            <dt className="text-slate-500">Profil</dt><dd className="min-w-0 break-words font-mono text-slate-800">{agent.profile}</dd>
            <dt className="text-slate-500">Modèle</dt><dd className="min-w-0 break-words text-slate-800">{model ?? "Modèle du profil"}</dd>
            {agent.description && <><dt className="text-slate-500">Spécialité</dt><dd className="min-w-0 break-words text-slate-800">{agent.description}</dd></>}
          </dl>
          {shared.length > 1 && (
            <div role="note" className="rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-amber-950">
              <p>Ce profil sert à {shared.length} étapes : {shared.map(stepName).join(", ")}. Modifier le profil les affecte toutes, et elles s’exécutent l’une après l’autre car un profil ne traite qu’une étape à la fois.</p>
              <button className="btn btn-sm mt-2" onClick={() => setDialog("copy")}><Icon name="copy" size={12} /> Dupliquer pour cette étape</button>
            </div>
          )}
          <SoulEditor key={agent.id} agent={agent} shared={shared.length} />
          <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs"><a className="text-indigo-700 underline" href="/#models">Changer le modèle</a><a className="text-indigo-700 underline" href="/#agents">Compétences et fiche de l’agent</a></p>
          <p className="text-xs text-slate-600">La mémoire et les outils sont ceux du profil dans Hermes : ils ne se règlent pas par étape.</p>
        </section>
      )}

      <QuestionRouting node={node} state={state} agentId={agentId} set={set} />

      <details className="fold">
        <summary>Réglages avancés de l’étape</summary>
        <div className="space-y-3 border-t border-slate-200 p-3">
          <label className="block"><span className="field-label">Entrées attendues</span><textarea className="input h-16 text-xs" value={String(node.config.inputs ?? "")} onChange={(e) => set({ inputs: e.target.value }, "inputs")} /></label>
          <label className="block"><span className="field-label">Sorties attendues</span><textarea className="input h-16 text-xs" value={String(node.config.outputs ?? "")} onChange={(e) => set({ outputs: e.target.value }, "outputs")} /></label>
          <label className="block"><span className="field-label">Projet ciblé</span>
            <select className="input" value={String(node.config.target ?? "*")} onChange={(e) => set({ target: e.target.value }, "target")}>
              <option value="*">Tous les projets du lancement</option>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="min-w-0"><span className="field-label">Tentatives max.</span><input type="number" min={1} max={5} step={1} className="input" value={Number(node.config.max_attempts ?? 1)} onChange={(e) => set({ max_attempts: Number(e.target.value) }, "attempts")} /></label>
            <label className="min-w-0"><span className="field-label">Durée max. (s)</span><input type="number" min={30} max={86400} step={1} className="input" value={Number(node.config.timeout_seconds ?? 3600)} onChange={(e) => set({ timeout_seconds: Number(e.target.value) }, "timeout")} /></label>
          </div>
          <span className="field-hint">Les nouvelles tentatives restent à déclencher : elles ne repartent jamais seules, pour éviter de répéter des écritures.</span>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-0.5" checked={!!node.config.human_validation} onChange={(e) => set({ human_validation: e.target.checked }, "human")} />
            <span>Demander une validation avant de démarrer<span className="field-hint">Un refus annule cette étape et interrompt l’exécution. Pour choisir un chemin selon la décision, utilisez plutôt un bloc Validation humaine.</span></span>
          </label>
        </div>
      </details>

      {dialog && (
        <AgentDialog
          state={state}
          source={dialog === "copy" ? agent : undefined}
          onClose={() => setDialog(null)}
          onCreated={(created) => {
            setDialog(null);
            void onStateChange().then(() => set({ agent_id: created.id }, "agent"));
          }}
        />
      )}
    </>
  );
}

export function EdgeInspector({ ir, edgeId, onChange }: { ir: WorkflowIR; edgeId: string; onChange: Change }) {
  const edge = ir.edges.find((e) => e.id === edgeId);
  if (!edge) return null;
  const source = ir.nodes.find((n) => n.id === edge.source);
  const target = ir.nodes.find((n) => n.id === edge.target);
  const branches = source && BRANCHES[source.type];
  return (
    <div className="space-y-3 p-4">
      <div className="pr-8 text-sm font-semibold text-slate-900">Connexion</div>
      <p className="text-sm text-slate-700">{source ? stepName(source) : edge.source} <Icon name="link" size={14} className="mx-1 inline" /> {target ? stepName(target) : edge.target}</p>
      {branches && (
        <div>
          <label className="field-label" htmlFor="edge-branch">Branche</label>
          <select id="edge-branch" className="input" value={edge.branch ?? ""} onChange={(e) => onChange({ ...ir, edges: ir.edges.map((x) => (x.id === edge.id ? { ...x, branch: e.target.value } : x)) })}>
            {branches.map((b) => <option key={b} value={b}>{BRANCH_LABELS[b]}</option>)}
          </select>
        </div>
      )}
      <button className="btn" onClick={() => onChange({ ...ir, edges: ir.edges.filter((e) => e.id !== edge.id) })}><Icon name="trash" size={14} /> Supprimer</button>
    </div>
  );
}

export default function NodeInspector({ ir, node, state, issues, onChange, onDelete, onDuplicate, onNotice, onSelectNode, onStateChange }: {
  ir: WorkflowIR;
  node: IRNode;
  state: StudioState;
  issues: Issue[];
  onChange: Change;
  onDelete: () => void;
  onDuplicate: () => void;
  onNotice: (message: string) => void;
  onSelectNode: (id: string) => void;
  onStateChange: () => Promise<void>;
}) {
  const setNode = (patch: Partial<IRNode>, key: string) => onChange({ ...ir, nodes: ir.nodes.map((n) => (n.id === node.id ? { ...n, ...patch } : n)) }, `node:${node.id}:${key}`);
  const setConfig = (patch: Record<string, unknown>, key: string) => setNode({ config: { ...node.config, ...patch } }, key);
  const meta = NODE_META[node.type];
  const inputs = ir.edges.filter((e) => e.target === node.id).length;

  return (
    <div className="space-y-4 p-4">
      <div className="flex items-start gap-2.5 pr-7">
        <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-md ${meta.tile}`}><Icon name={meta.icon} /></span>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold text-slate-900">{meta.title}</div>
          <p className="text-xs text-slate-600">{meta.hint}</p>
        </div>
        {node.type !== "trigger" && (
          <div className="flex shrink-0">
            <button className="icon-btn" title="Dupliquer l’étape" aria-label="Dupliquer l’étape" onClick={onDuplicate}><Icon name="copy" size={14} /></button>
            <button className="icon-btn hover:text-red-700" title="Supprimer l’étape" aria-label="Supprimer l’étape" onClick={onDelete}><Icon name="trash" size={14} /></button>
          </div>
        )}
      </div>

      <IssueList issues={issues} />

      <div>
        <label className="field-label" htmlFor="step-label">Nom de l’étape</label>
        <input id="step-label" className="input" value={node.label} onChange={(e) => setNode({ label: e.target.value }, "label")} />
      </div>

      {node.type === "agent" && <AgentSection ir={ir} node={node} state={state} onChange={onChange} onStateChange={onStateChange} />}

      {node.type === "condition" && (
        <>
          <div>
            <label className="field-label" htmlFor="condition-mode">Le texte reçu…</label>
            <select id="condition-mode" className="input" value={(node.config.mode as string) ?? "contains"} onChange={(e) => setConfig({ mode: e.target.value }, "mode")}>
              <option value="contains">contient</option>
              <option value="not_contains">ne contient pas</option>
            </select>
          </div>
          <div>
            <label className="field-label" htmlFor="condition-value">Valeur à rechercher</label>
            <input id="condition-value" className="input" value={(node.config.value as string) ?? ""} onChange={(e) => setConfig({ value: e.target.value }, "value")} />
            <span className="field-hint">Recherche du texte exact dans la sortie des étapes précédentes, sans distinction de casse. Si le test est vrai, le chemin « Oui » est suivi. Sans texte reçu, l’étape échoue au lieu de choisir une branche.</span>
          </div>
        </>
      )}

      {node.type === "approval" && (
        <div>
          <label className="field-label" htmlFor="approval-message">Question posée</label>
          <input id="approval-message" className="input" value={(node.config.message as string) ?? ""} onChange={(e) => setConfig({ message: e.target.value }, "message")} />
          <span className="field-hint">L’exécution attend votre décision. Une réponse libre pourra y être jointe et transmise aux agents suivants.</span>
        </div>
      )}

      {node.type === "aggregate" && <p className="text-xs text-slate-600">Attend la fin de toutes ses entrées ({inputs} reliée{inputs > 1 ? "s" : ""}), puis réunit leurs résultats, chacun sous le nom de son étape.</p>}
      {node.type === "trigger" && <p className="text-xs text-slate-600">Démarre l’exécution avec la demande saisie au lancement, sur chaque projet choisi.</p>}
      {node.type === "output" && <p className="text-xs text-slate-600">Réunit le texte reçu et marque la fin de ce chemin.</p>}

      <Connections ir={ir} node={node} onChange={onChange} onNotice={onNotice} onSelectNode={onSelectNode} />
      <p className="text-[11px] text-slate-500">Identifiant : <code>{node.id}</code></p>
    </div>
  );
}
