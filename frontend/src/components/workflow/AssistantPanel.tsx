import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "@/lib/api";
import { fromApi, toApi } from "@/lib/convert";
import { isEmptyWorkflow } from "@/lib/graph";
import { diffWorkflow, isDiffEmpty, mergeProposal, type WorkflowDiff } from "@/lib/irDiff";
import type { Agent, ApiDefinition, AssistantJob, AssistantAgentProposal, AssistantSkillRequirement, WorkflowIR } from "@/lib/types";
import Icon from "./Icon";

type Message = { role: "user" | "assistant" | "error" | "resource-error" | "note"; text: string };
type Proposal = { id: string; summary: string; workflow: WorkflowIR; base: WorkflowIR; actions: AssistantAgentProposal[]; skills: AssistantSkillRequirement[] };

function readProposal(job: AssistantJob, base: WorkflowIR): Proposal {
  return { id: job.id, summary: job.summary ?? "", workflow: fromApi(JSON.parse(job.proposal_json!) as ApiDefinition), base,
    actions: JSON.parse(job.agent_proposals_json || "[]") as AssistantAgentProposal[],
    skills: JSON.parse(job.skill_requirements_json || "[]") as AssistantSkillRequirement[] };
}

const EXAMPLES_EMPTY = [
  "Crée-moi une équipe chargée de développer une application.",
  "Une équipe qui analyse un dépôt, détecte bugs et vulnérabilités, propose des corrections et demande ma validation.",
  "Une équipe de recherche qui compare trois sources en parallèle puis rédige une synthèse.",
];
const EXAMPLES_EDIT = [
  "Ajoute un agent de sécurité en parallèle du testeur.",
  "Ajoute une validation humaine avant la livraison.",
  "Simplifie ce workflow.",
];

function DiffList({ diff }: { diff: WorkflowDiff }) {
  const groups: [string, string[], string][] = [
    ["Étapes ajoutées", diff.added, "text-emerald-800"],
    ["Étapes modifiées", diff.changed, "text-slate-800"],
    ["Étapes supprimées", diff.removed, "text-red-800"],
    ["Connexions ajoutées", diff.linksAdded, "text-emerald-800"],
    ["Connexions supprimées", diff.linksRemoved, "text-red-800"],
  ];
  return (
    <div className="space-y-2 text-xs">
      {diff.renamed && <p>Nom : <strong className="font-medium">{diff.renamed}</strong></p>}
      {diff.describedAgain && <p>Description modifiée.</p>}
      {groups.filter(([, items]) => items.length).map(([title, items, color]) => (
        <div key={title}>
          <div className="font-medium text-slate-700">{title} ({items.length})</div>
          <ul className={`ml-3 list-disc ${color}`}>{items.map((item, i) => <li key={i} className="break-words">{item}</li>)}</ul>
        </div>
      ))}
    </div>
  );
}

const FINISHED_WITHOUT_RESULT = new Set(["failed", "cancelled", "interrupted"]);

export default function AssistantPanel({ ir, agents, blocked, online, draft, onDraftChange, onApply, onAgentsChanged }: {
  ir: WorkflowIR;
  agents: Agent[];
  blocked: boolean;
  online: boolean;
  draft: string;
  onDraftChange: (text: string) => void;
  onApply: (next: WorkflowIR) => void;
  onAgentsChanged: () => Promise<unknown>;
}) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [agentId, setAgentId] = useState("");
  const [forceNewAgents, setForceNewAgents] = useState(false);
  const [job, setJob] = useState<{ id: string; requirement: string; base: WorkflowIR; status: string } | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [stopping, setStopping] = useState(false);
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [resourceBusy, setResourceBusy] = useState(false);
  const latestIr = useRef(ir);
  latestIr.current = ir;
  const scroller = useRef<HTMLDivElement>(null);
  const usable = agents.filter((a) => !a.archived_at);
  const selected = usable.some((a) => a.id === agentId) ? agentId : usable[0]?.id ?? "";
  const busy = !!job;

  useEffect(() => { scroller.current?.scrollTo({ top: scroller.current.scrollHeight }); }, [messages, busy, proposal]);
  const say = (message: Message) => setMessages((m) => [...m, message]);

  const jobId = job?.id;
  useEffect(() => {
    if (!jobId) return;
    setElapsed(0);
    const clock = setInterval(() => setElapsed((v) => v + 1), 1000);
    return () => clearInterval(clock);
  }, [jobId]);

  // The run lives in Hermes: poll its persisted state until it ends.
  useEffect(() => {
    if (!jobId) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const current = await api<AssistantJob>(`/workflow-assistant/${jobId}`);
        if (!active) return;
        setJob((j) => (j ? { ...j, status: current.status } : j));
        if (current.status === "completed" && current.proposal_json) {
          setJob((j) => {
            if (j) setProposal(readProposal(current, j.base));
            return null;
          });
          return;
        }
        if (FINISHED_WITHOUT_RESULT.has(current.status) || current.status === "completed") {
          setJob((j) => {
            // The request goes back in the field, so a failure never costs the typed text.
            if (j) onDraftChange(j.requirement);
            return null;
          });
          if (current.status === "failed" || current.status === "completed") say({ role: "error", text: current.diagnostic ?? "Hermes n’a pas fourni de proposition." });
          else say({ role: "note", text: "Génération arrêtée dans Hermes. Votre demande est de nouveau dans le champ." });
          return;
        }
      } catch {
        // A lost connection does not stop the run: keep asking.
      }
      if (active) timer = setTimeout(() => void poll(), 2000);
    };
    timer = setTimeout(() => void poll(), 1000);
    return () => { active = false; clearTimeout(timer); };
  }, [jobId, onDraftChange]);

  async function send(text: string) {
    const requirement = text.trim();
    if (!requirement || busy || proposal) return;
    if (blocked) {
      say({ role: "note", text: "Corrigez d’abord les erreurs signalées par Vérifier : l’assistant ne peut travailler que sur un workflow valide. Votre demande reste dans le champ." });
      return;
    }
    say({ role: "user", text: requirement });
    onDraftChange("");
    const base = ir;
    try {
      const started = await api<AssistantJob>("/workflow-assistant", {
        method: "POST",
        json: { agent_id: selected, requirement, current: isEmptyWorkflow(base) ? null : toApi(base), force_new_agents: forceNewAgents },
      });
      if (FINISHED_WITHOUT_RESULT.has(started.status)) {
        onDraftChange(requirement);
        say({ role: "error", text: started.diagnostic ?? "Hermes a refusé la demande." });
        return;
      }
      setStopping(false);
      setJob({ id: started.id, requirement, base, status: started.status });
    } catch (e) {
      onDraftChange(requirement);
      say({ role: "error", text: (e as Error).message });
    }
  }

  async function stop() {
    if (!job) return;
    setStopping(true);
    try {
      await api(`/workflow-assistant/${job.id}/stop`, { method: "POST" });
    } catch (e) {
      setStopping(false);
      say({ role: "error", text: (e as Error).message });
    }
  }

  // Computed from the latest draft: a late answer is compared with what is on screen now, not with the old base.
  const merged = useMemo(() => (proposal ? mergeProposal(ir, proposal.workflow) : null), [proposal, ir]);
  const diff = useMemo(() => (merged ? diffWorkflow(ir, merged) : null), [merged, ir]);
  const editsSince = useMemo(() => (proposal && proposal.base !== ir ? diffWorkflow(proposal.base, ir) : null), [proposal, ir]);
  const stale = !!editsSince && !isDiffEmpty(editsSince);

  async function resourceRequest(path: string, json?: unknown) {
    if (!proposal || resourceBusy) return;
    setResourceBusy(true);
    try {
      const updated = await api<AssistantJob>(`/workflow-assistant/${proposal.id}${path}`, { method: "POST", json });
      setProposal(readProposal(updated, proposal.base));
      await onAgentsChanged();
    } catch (e) {
      say({ role: "resource-error", text: (e as Error).message });
      // A lost reply may follow a successful write: read the persisted result before offering another decision.
      try {
        const updated = await api<AssistantJob>(`/workflow-assistant/${proposal.id}`);
        setProposal(readProposal(updated, proposal.base));
        await onAgentsChanged();
      } catch { /* Keep the proposal; the server still prevents replay. */ }
    } finally { setResourceBusy(false); }
  }
  async function apply() {
    if (!proposal || !merged || resourceBusy) return;
    const before = latestIr.current;
    setResourceBusy(true);
    try {
      const checked = await api<AssistantJob>(`/workflow-assistant/${proposal.id}/ready`, { method: "POST" });
      const next = readProposal(checked, proposal.base);
      setProposal(next);
      await onAgentsChanged();
      if (latestIr.current !== before) {
        say({ role: "note", text: "Le brouillon a changé pendant la vérification. Examinez les différences avant d’appliquer à nouveau." });
        return;
      }
      onApply(mergeProposal(latestIr.current, next.workflow));
      say({ role: "assistant", text: `${proposal.summary || "Proposition appliquée."}\n\nWorkflow appliqué au brouillon : utilisez Annuler pour revenir sur le graphe. Les changements de profils approuvés séparément sont conservés.` });
      setProposal(null);
    } catch (e) { say({ role: "resource-error", text: (e as Error).message }); }
    finally { setResourceBusy(false); }
  }
  function discard() {
    if (!proposal || resourceBusy) return;
    say({ role: "note", text: "Proposition annulée : le workflow n’a pas changé. Les créations et améliorations de profils déjà approuvées sont conservées." });
    setProposal(null);
  }
  function retryOnCurrent() {
    if (resourceBusy) return;
    const lastRequest = [...messages].reverse().find((m) => m.role === "user")?.text;
    setProposal(null);
    if (lastRequest) onDraftChange(lastRequest);
  }

  const empty = isEmptyWorkflow(ir);
  const examples = empty ? EXAMPLES_EMPTY : EXAMPLES_EDIT;
  const canSend = !!draft.trim() && !busy && !proposal && online && !!selected;
  const pendingResources = !!proposal && (proposal.actions.some((a) => a.status !== "completed") || proposal.skills.some((s) => s.status !== "verified"));
  const agentName = (id?: string) => agents.find((a) => a.id === id)?.name ?? proposal?.actions.find((a) => a.id === id)?.name ?? id ?? "Agent";

  return (
    <div className="flex h-full flex-col">
      <div ref={scroller} className="min-h-0 flex-1 space-y-3 overflow-auto p-3" aria-live="polite">
        {messages.length === 0 && (
          <div className="space-y-2">
            <p className="text-sm text-slate-700">{empty ? "Décrivez le workflow souhaité. L’assistant privilégie vos agents et skills installés. Si nécessaire, il propose un nouvel agent ou une amélioration à valider et vous indique les skills à installer." : "Demandez une modification. Les changements du workflow et des profils seront présentés avant validation."}</p>
            {examples.map((ex) => (
              <button key={ex} onClick={() => onDraftChange(ex)} className="block w-full rounded-md border border-dashed border-slate-300 p-2 text-left text-xs text-slate-700 hover:border-violet-300 hover:bg-violet-50">{ex}</button>
            ))}
          </div>
        )}
        {messages.map((m, i) => (
          <div key={i} className={`whitespace-pre-wrap break-words rounded-lg p-2.5 text-sm ${m.role === "user" ? "ml-6 border border-indigo-200 bg-indigo-50 text-slate-900" : m.role === "error" || m.role === "resource-error" ? "border border-red-200 bg-red-50 text-red-800" : m.role === "note" ? "bg-amber-50 text-xs text-amber-950" : "mr-6 border border-violet-200 bg-violet-50 text-slate-900"}`}>
            {m.role === "error" && <div className="mb-1 font-medium">La génération a échoué</div>}
            {m.role === "resource-error" && <div className="mb-1 font-medium">Opération à vérifier</div>}
            {m.text}
            {m.role === "error" && <div className="mt-1 text-xs">Votre demande est de nouveau dans le champ : vous pouvez réessayer.</div>}
          </div>
        ))}
        {busy && (
          <div className="mr-6 rounded-lg border border-violet-200 bg-violet-50 p-2.5 text-sm text-slate-700">
            <div className="flex items-center gap-2"><Icon name="loader" className="animate-spin text-violet-700 motion-reduce:animate-none" /> {stopping ? "Arrêt demandé…" : "Conception en cours dans Hermes…"} {elapsed} s</div>
            {(job?.status === "disconnected" || job?.status === "unknown") && <p className="mt-1 text-xs text-amber-900">Hermes ne répond plus pour l’instant. La vérification continue.</p>}
            <p className="mt-1 text-xs text-slate-600">Vous pouvez continuer à modifier le graphe : rien ne sera remplacé sans votre accord.</p>
            <button className="btn btn-sm mt-2" disabled={stopping} onClick={() => void stop()}><Icon name="stop" size={12} /> Arrêter la génération</button>
          </div>
        )}
        {proposal && diff && (
          <section aria-label="Proposition de l’assistant" className="animate-pop rounded-lg border border-violet-300 bg-white p-3 shadow-lg">
            <h3 className="flex items-center gap-1.5 text-sm font-semibold text-slate-900"><Icon name="sparkles" className="text-violet-700" /> Proposition à valider</h3>
            {proposal.summary && <p className="mt-1 whitespace-pre-wrap break-words text-sm text-slate-700">{proposal.summary}</p>}
            {proposal.actions.length > 0 && <div className="mt-3 space-y-2">
              <p className="text-xs text-slate-600">Chaque décision ci-dessous modifie un profil Hermes partagé. Ces changements sont distincts de l’application du graphe et sont conservés si vous annulez ensuite le workflow.</p>
              {proposal.actions.map((action) => <article key={action.id} className="rounded border border-slate-200 p-2 text-xs">
                <h4 className="font-semibold">{action.kind === "create" ? `Créer ${action.name}` : `Améliorer ${agentName(action.agent_id)}`}</h4>
                <p className="mt-1 whitespace-pre-wrap">{action.reason}</p>
                {action.kind === "create" && <p className="mt-1">Profil : {action.profile} · Source : {agentName(action.source_agent_id)}. Reprend son modèle et ses skills.</p>}
                {action.description && <p className="mt-1">{action.description}</p>}
                {action.kind === "update" && <details className="mt-2"><summary>Instructions actuelles</summary><pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words p-2">{action.before_instructions || "(vides)"}</pre></details>}
                <details className="mt-2"><summary>Instructions proposées (SOUL.md complet)</summary><pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words p-2">{action.instructions}</pre></details>
                {action.status === "pending" ? <div className="mt-2 flex flex-wrap gap-2">
                  <button className="btn btn-sm" disabled={resourceBusy || !online} onClick={() => void resourceRequest(`/agents/${action.id}/decision`, { decision: "approve" })}>{action.kind === "create" ? "Valider et créer l’agent" : "Valider les nouvelles instructions"}</button>
                  <button className="btn btn-sm" disabled={resourceBusy || !online} onClick={() => void resourceRequest(`/agents/${action.id}/decision`, { decision: "reject" })}>Refuser</button>
                </div> : <p className="mt-2 font-medium">{action.status === "completed" ? "Modification approuvée et vérifiée." : action.status === "rejected" ? "Refusé : demandez une nouvelle proposition." : "Résultat à vérifier dans Agents. Aucune répétition automatique."}</p>}
              </article>)}
            </div>}
            {proposal.skills.length > 0 && <div className="mt-3 rounded border border-amber-200 bg-amber-50 p-2 text-xs">
              <h4 className="font-semibold">Skills nécessaires</h4>
              <ul className="mt-1 space-y-2">{proposal.skills.map((skill) => <li key={`${skill.target_agent_id}:${skill.name}`}>
                <strong>{skill.name}</strong> · {agentName(skill.target_agent_id)} : {skill.status === "verified" ? "installé et activé" : skill.status === "unavailable" ? "catalogue indisponible" : "à installer ou activer"}
                <p>{skill.reason}</p>
              </li>)}</ul>
              <p className="mt-2">Pour les skills manquants, choisissez une source et vérifiez son aperçu dans <a href="/#skills" target="_blank" rel="noreferrer" className="underline">Skills (nouvel onglet)</a>. Les noms suggérés restent à vérifier. Aucun skill n’est installé automatiquement.</p>
              <button className="btn btn-sm mt-2" disabled={resourceBusy || !online} onClick={() => void resourceRequest("/skills/verify")}>Revérifier les skills installés</button>
            </div>}
            {stale && (
              <div role="alert" className="mt-2 rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-amber-950">
                <p className="font-medium">Le workflow a changé depuis votre demande.</p>
                <p className="mt-0.5">La proposition ne tient pas compte de vos dernières modifications. Les changements ci-dessous sont calculés sur la version actuelle ; ceux absents de la proposition seraient perdus.</p>
              </div>
            )}
            <div className="mt-2 rounded-md bg-slate-50 p-2">
              {isDiffEmpty(diff) ? <p className="text-xs text-slate-600">Aucun changement par rapport au workflow actuel.</p> : <DiffList diff={diff} />}
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <button className="btn btn-primary btn-sm" onClick={() => void apply()} disabled={resourceBusy || pendingResources || !online || (isDiffEmpty(diff) && !proposal.actions.length && !proposal.skills.length)}>{resourceBusy ? "Vérification…" : stale ? "Appliquer quand même" : "Appliquer le workflow"}</button>
              {(stale || proposal.actions.length > 0 || proposal.skills.length > 0) && <button className="btn btn-sm" disabled={resourceBusy} onClick={retryOnCurrent}>Redemander sur la version actuelle</button>}
              <button className="btn btn-sm" disabled={resourceBusy} onClick={discard}>Annuler</button>
            </div>
            {pendingResources && <p className="mt-2 text-xs text-amber-900">Avant d’appliquer le workflow, validez les agents proposés et installez ou activez les skills requis, puis revérifiez leur disponibilité.</p>}
          </section>
        )}
      </div>
      <form className="space-y-2 border-t border-slate-200 p-3" onSubmit={(e) => { e.preventDefault(); void send(draft); }}>
        {usable.length === 0 ? (
          <p className="rounded-md bg-amber-50 p-2 text-xs text-amber-950">L’assistant passe par un profil Hermes : <a className="underline" href="/#agents">associez d’abord un agent</a>.</p>
        ) : (
          <label className="block"><span className="field-label">Profil qui conçoit le workflow</span>
            <select className="input py-1 text-xs" value={selected} disabled={busy} onChange={(e) => setAgentId(e.target.value)}>{usable.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
          </label>
        )}
        <label className="flex items-start gap-2 text-xs text-slate-700">
          <input type="checkbox" className="mt-0.5" checked={forceNewAgents} disabled={busy || !!proposal} onChange={(e) => setForceNewAgents(e.target.checked)} />
          <span><span className="font-medium">Créer une nouvelle équipe d’agents</span><span className="mt-1 block text-slate-500">Toutes les étapes utiliseront de nouveaux profils, à valider avant leur création. Le profil sélectionné conçoit le workflow ; les profils existants servent de sources pour le modèle et les compétences.</span></span>
        </label>
        <label htmlFor="assistant-input" className="sr-only">Votre demande à l’assistant</label>
        <textarea
          id="assistant-input"
          className="input h-20 resize-none"
          placeholder={empty ? "Décrivez le workflow souhaité…" : "Demandez une modification…"}
          value={draft}
          onChange={(e) => onDraftChange(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(draft); } }}
        />
        <div className="flex items-center justify-between gap-2">
          <p className="text-[11px] text-slate-500">{!online ? "Hors connexion : envoi indisponible." : proposal ? "Appliquez ou annulez d’abord la proposition." : "Chaque demande lance une exécution Hermes, potentiellement facturée."}</p>
          <button className="btn btn-primary btn-sm" disabled={!canSend}><Icon name="send" size={12} /> Envoyer</button>
        </div>
      </form>
    </div>
  );
}
