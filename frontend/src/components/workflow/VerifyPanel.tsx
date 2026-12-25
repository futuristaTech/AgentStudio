import type { Issue } from "@/lib/validation";
import Icon from "./Icon";

export type ServerCheck = { state: "idle" | "checking" | "ok" | "rejected" | "unavailable"; detail?: string };

export default function VerifyPanel({ issues, server, onPick, onClose, onRecheck }: {
  issues: Issue[]; server: ServerCheck; onPick: (issue: Issue) => void; onClose: () => void; onRecheck: () => void;
}) {
  const errors = issues.filter((i) => i.severity === "error");
  const warnings = issues.filter((i) => i.severity === "warning");
  const group = (title: string, items: Issue[], explain: string) =>
    items.length > 0 && (
      <section>
        <h3 className="section-title">{title} ({items.length})</h3>
        <p className="mb-1.5 mt-0.5 text-xs text-slate-500">{explain}</p>
        <ul className="space-y-1">
          {items.map((issue, i) => (
            <li key={`${issue.code}-${i}`}>
              <button onClick={() => onPick(issue)} disabled={!issue.nodeId && !issue.edgeId && issue.code !== "name"} className={`flex w-full gap-2 rounded-md border p-2 text-left text-xs enabled:hover:shadow-sm ${issue.severity === "error" ? "border-red-200 bg-red-50 text-red-900" : "border-amber-200 bg-amber-50 text-amber-950"}`}>
                <Icon name={issue.severity === "error" ? "error" : "warning"} size={14} className="mt-px" />
                <span className="min-w-0 break-words">{issue.message}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>
    );
  return (
    <div role="region" aria-label="Vérification du workflow" className="flex max-h-full flex-col rounded-lg border border-slate-200 bg-white shadow-lg">
      <div className="flex items-center justify-between border-b border-slate-200 px-3 py-2">
        <h2 className="text-sm font-semibold text-slate-900">Vérification</h2>
        <button className="icon-btn" aria-label="Fermer la vérification" onClick={onClose}><Icon name="x" /></button>
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-auto p-3">
        {issues.length === 0 && (
          <p className="flex items-center gap-2 text-sm text-emerald-800"><Icon name="check" /> Aucun problème détecté dans le graphe.</p>
        )}
        {group("Erreurs", errors, "Elles empêchent le lancement et, sauf absence d’agent, l’enregistrement.")}
        {group("Avertissements", warnings, "Le lancement reste possible : vérifiez que c’est bien voulu.")}
        <div className="border-t border-slate-200 pt-2 text-xs" role="status">
          {server.state === "checking" && <p className="flex items-center gap-1.5 text-slate-600"><Icon name="loader" size={12} className="animate-spin motion-reduce:animate-none" /> Contrôle par le serveur…</p>}
          {server.state === "ok" && <p className="flex items-center gap-1.5 text-emerald-800"><Icon name="check" size={12} /> Le schéma du serveur accepte ce brouillon.</p>}
          {server.state === "rejected" && <div className="rounded-md bg-red-50 p-2 text-red-900"><p className="font-medium">Refusé par le serveur :</p><p className="mt-0.5 whitespace-pre-wrap break-words">{server.detail}</p></div>}
          {server.state === "unavailable" && (
            <p className="text-slate-600">Contrôle du serveur indisponible : seul le contrôle local a été effectué. <button className="underline" onClick={onRecheck}>Réessayer</button></p>
          )}
          {server.state === "idle" && errors.length > 0 && <p className="text-slate-600">Le contrôle du serveur aura lieu une fois les erreurs corrigées.</p>}
          {server.state === "idle" && errors.length === 0 && <button className="underline" onClick={onRecheck}>Contrôler par le serveur</button>}
        </div>
      </div>
    </div>
  );
}
