import { useState, type DragEvent } from "react";
import { agentModel } from "@/components/NodeInspector";
import type { Agent, NodeType } from "@/lib/types";
import Icon from "./Icon";
import { BLOCK_MIME, NODE_META, NODE_ORDER } from "./meta";

function normalize(text: string) {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

export default function BlocksPanel({ library, hasTrigger, onAdd }: { library: Agent[]; hasTrigger: boolean; onAdd: (type: NodeType, agentId: string | null) => void }) {
  const [query, setQuery] = useState("");
  const q = normalize(query.trim());
  const blocks = NODE_ORDER.filter((t) => !q || normalize(`${NODE_META[t].title} ${NODE_META[t].hint}`).includes(q));
  const agents = library.filter((a) => !q || normalize(`${a.name} ${a.profile} ${a.description}`).includes(q));
  const drag = (e: DragEvent, type: NodeType, agentId?: string) => {
    e.dataTransfer.setData(BLOCK_MIME, JSON.stringify({ type, agentId }));
    e.dataTransfer.effectAllowed = "copy";
  };
  return (
    <div className="flex h-full flex-col">
      <div className="p-3 pb-2">
        <label className="relative block">
          <span className="sr-only">Rechercher un bloc ou un agent</span>
          <Icon name="search" size={14} className="absolute left-2 top-2.5 text-slate-500" />
          <input className="input pl-7" placeholder="Rechercher un bloc ou un agent…" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-auto px-3 pb-3">
        <section>
          <h3 className="section-title mb-1.5">Blocs</h3>
          <p className="mb-2 text-xs text-slate-500">Cliquez pour ajouter, ou glissez sur le canvas.</p>
          <ul className="space-y-1">
            {blocks.map((t) => {
              const locked = t === "trigger" && hasTrigger;
              return (
                <li key={t}>
                  <button
                    draggable={!locked}
                    onDragStart={(e) => drag(e, t)}
                    disabled={locked}
                    onClick={() => onAdd(t, null)}
                    title={locked ? "Un workflow ne peut avoir qu’un seul déclencheur." : undefined}
                    className="flex w-full items-start gap-2.5 rounded-md border border-slate-200 bg-white p-2 text-left hover:border-indigo-300 hover:bg-indigo-50/40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-600 disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:border-slate-200 disabled:hover:bg-white"
                  >
                    <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded ${NODE_META[t].tile}`}><Icon name={NODE_META[t].icon} size={14} /></span>
                    <span className="min-w-0">
                      <span className="block text-sm font-medium text-slate-900">{NODE_META[t].title}</span>
                      <span className="block text-xs text-slate-600">{locked ? "Déjà présent : un seul par workflow." : NODE_META[t].hint}</span>
                    </span>
                  </button>
                </li>
              );
            })}
            {blocks.length === 0 && <li className="text-xs text-slate-500">Aucun bloc correspondant.</li>}
          </ul>
        </section>
        <section>
          <h3 className="section-title mb-1.5">Agents disponibles</h3>
          {library.length === 0 && <p className="text-xs text-slate-500">Aucun agent associé. <a className="text-indigo-700 underline" href="/#agents">Ouvrir la page Agents</a>, ou créez-en un depuis une étape Agent.</p>}
          {library.length > 0 && agents.length === 0 && <p className="text-xs text-slate-500">Aucun agent correspondant.</p>}
          <ul className="space-y-1">
            {agents.map((a) => (
              <li key={a.id}>
                <button draggable onDragStart={(e) => drag(e, "agent", a.id)} onClick={() => onAdd("agent", a.id)} title={a.description || a.name} className="flex w-full items-center gap-2.5 rounded-md border border-slate-200 bg-white p-2 text-left hover:border-indigo-300 hover:bg-indigo-50/40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-600">
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded bg-indigo-50 text-indigo-700"><Icon name="bot" size={14} /></span>
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium text-slate-900">{a.name}</span>
                    <span className="block truncate text-xs text-slate-600">{a.description || agentModel(a) || a.profile}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
