import { NODE_TITLES, type NodeType } from "@/lib/types";
import type { IconName } from "./Icon";

export const NODE_META: Record<NodeType, { icon: IconName; title: string; hint: string; tile: string; dot: string; minimap: string }> = {
  trigger: { icon: "play", title: NODE_TITLES.trigger, hint: "Démarre le workflow avec la demande du lancement.", tile: "bg-emerald-50 text-emerald-700", dot: "bg-emerald-500", minimap: "#10b981" },
  agent: { icon: "bot", title: NODE_TITLES.agent, hint: "Confie un travail à un agent Hermes.", tile: "bg-violet-50 text-violet-700", dot: "bg-violet-500", minimap: "#a78bfa" },
  condition: { icon: "branch", title: NODE_TITLES.condition, hint: "Oriente vers Oui ou Non selon le texte reçu.", tile: "bg-amber-50 text-amber-700", dot: "bg-amber-500", minimap: "#f59e0b" },
  approval: { icon: "shield", title: NODE_TITLES.approval, hint: "Attend votre décision : Approuvé ou Refusé.", tile: "bg-rose-50 text-rose-700", dot: "bg-rose-500", minimap: "#f43f5e" },
  aggregate: { icon: "merge", title: NODE_TITLES.aggregate, hint: "Regroupe les résultats des étapes parallèles.", tile: "bg-sky-50 text-sky-700", dot: "bg-sky-500", minimap: "#0ea5e9" },
  output: { icon: "flag", title: NODE_TITLES.output, hint: "Termine un chemin et réunit son résultat.", tile: "bg-slate-100 text-slate-700", dot: "bg-slate-500", minimap: "#8b96aa" },
};

export const NODE_ORDER: NodeType[] = ["trigger", "agent", "condition", "approval", "aggregate", "output"];

type StatusMeta = { label: string; icon: IconName; chip: string; ring: string };

const WORKING: StatusMeta = { label: "En cours", icon: "loader", chip: "bg-blue-50 text-blue-700", ring: "border-blue-400" };
const WAITING: StatusMeta = { label: "Réponse attendue", icon: "message", chip: "bg-amber-100 text-amber-900", ring: "border-amber-500" };
const LOST: StatusMeta = { label: "Issue inconnue", icon: "warning", chip: "bg-orange-100 text-orange-900", ring: "border-orange-500" };

/** Every state the scheduler can give an attempt, a control step or an execution. */
export const STATUS_META: Record<string, StatusMeta> = {
  draft: { label: "Brouillon", icon: "clock", chip: "bg-slate-100 text-slate-600", ring: "" },
  queued: { label: "En attente", icon: "clock", chip: "bg-slate-100 text-slate-600", ring: "" },
  approved: { label: "Validée, en attente", icon: "clock", chip: "bg-slate-100 text-slate-600", ring: "" },
  submitting: { ...WORKING, label: "Soumission" },
  queued_remote: { ...WORKING, label: "Démarrage" },
  running: WORKING,
  stopping: { ...WORKING, label: "Arrêt en cours" },
  waiting_human: WAITING,
  waiting_for_approval: WAITING,
  waiting_answer: { ...WAITING, label: "Question en attente" },
  answered: { label: "Question répondue", icon: "message", chip: "bg-emerald-50 text-emerald-700", ring: "border-emerald-300" },
  completed: { label: "Terminé", icon: "check", chip: "bg-emerald-50 text-emerald-700", ring: "border-emerald-300" },
  failed: { label: "Échec", icon: "error", chip: "bg-red-50 text-red-700", ring: "border-red-400" },
  blocked: { label: "Bloqué", icon: "ban", chip: "bg-red-50 text-red-700", ring: "border-red-300" },
  skipped: { label: "Ignoré", icon: "skip", chip: "bg-slate-100 text-slate-500", ring: "" },
  cancelled: { label: "Annulé", icon: "ban", chip: "bg-slate-200 text-slate-600", ring: "" },
  interrupted: { label: "Interrompu", icon: "ban", chip: "bg-slate-200 text-slate-600", ring: "" },
  unknown: LOST,
  disconnected: { ...LOST, label: "Connexion perdue", icon: "offline" },
};

export const isWorking = (status?: string) => !!status && STATUS_META[status]?.icon === "loader";

export const BLOCK_MIME = "application/x-agent-studio-block";
