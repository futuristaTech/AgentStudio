import {
  applyEdgeChanges,
  applyNodeChanges,
  Background,
  BackgroundVariant,
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useNodesInitialized,
  useReactFlow,
  useStore,
  useViewport,
  type Connection,
  type Edge,
  type EdgeChange,
  type EdgeProps,
  type Node,
  type NodeChange,
  type NodeProps,
  type OnConnectEnd,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { createContext, forwardRef, memo, useCallback, useContext, useEffect, useImperativeHandle, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";
import { addStep, connect, connectionProblem, insertOnEdge, type Link } from "@/lib/graph";
import { autoLayout, isFinitePosition } from "@/lib/layout";
import { agentModel } from "./NodeInspector";
import { BRANCHES, BRANCH_LABELS, type Agent, type IRNode, type NodeType, type WorkflowIR } from "@/lib/types";
import type { Severity } from "@/lib/validation";
import Icon from "./workflow/Icon";
import { BLOCK_MIME, isWorking, NODE_META, NODE_ORDER, STATUS_META } from "./workflow/meta";

export type Selection = { nodes: string[]; edges: string[] };
const NO_SELECTION: Selection = { nodes: [], edges: [] };

export type FlowHandle = {
  focus: (ids: string[]) => void;
  fit: () => void;
  center: () => { x: number; y: number };
  openAddPicker: () => void;
  focusSearch: () => void;
};

type FlowActions = {
  editable: boolean;
  configure: (id: string) => void;
  duplicate: (id: string) => void;
  remove: (id: string) => void;
  insertOnEdge: (edgeId: string, x: number, y: number) => void;
  removeEdge: (edgeId: string) => void;
};

const Actions = createContext<FlowActions | null>(null);
const COMPACT_BELOW_ZOOM = 0.6;

type StudioData = { node: IRNode; agentName?: string; modelName?: string; status?: string; issue?: Severity };
type StudioNode = Node<StudioData, "studio">;
type EdgeData = { branch?: string | null; dimmed?: boolean; related?: boolean };

const StudioNodeView = memo(function StudioNodeView({ id, data, selected }: NodeProps<StudioNode>) {
  const actions = useContext(Actions);
  const { node, agentName, modelName, status, issue } = data;
  const meta = NODE_META[node.type];
  const branches = BRANCHES[node.type];
  const editable = !!actions?.editable;
  const title = node.label || meta.title;
  const statusMeta = status ? STATUS_META[status] : undefined;
  // Fitted on a large graph, the small text is unreadable: show only the name and state, drawn larger.
  const compact = useStore((s) => s.transform[2] < COMPACT_BELOW_ZOOM);
  return (
    <div
      data-testid={`step-${node.id}`}
      className={`studio-node group relative w-[232px] rounded-lg border bg-white shadow-sm hover:border-slate-400 ${statusMeta?.ring || "border-slate-300"} ${
        selected ? "is-selected !border-indigo-600" : issue === "error" ? "has-error" : issue === "warning" ? "has-warning" : ""
      } ${status === "skipped" ? "opacity-60" : ""}`}
    >
      {node.type !== "trigger" && <Handle type="target" position={Position.Left} isConnectable={editable} className="studio-handle" title="Entrée" />}
      {editable && (
        <div className="nodrag nopan absolute bottom-full right-0 hidden pb-1 group-focus-within:block group-hover:block">
          <div className="flex items-center gap-0.5 rounded-md border border-slate-300 bg-white p-0.5 shadow-lg">
          <button className="icon-btn" title="Configurer" aria-label={`Configurer ${title}`} onClick={() => actions?.configure(id)}><Icon name="settings" size={14} /></button>
          {node.type !== "trigger" && <button className="icon-btn" title="Dupliquer" aria-label={`Dupliquer ${title}`} onClick={() => actions?.duplicate(id)}><Icon name="copy" size={14} /></button>}
          {node.type !== "trigger" && <button className="icon-btn hover:text-red-700" title="Supprimer" aria-label={`Supprimer ${title}`} onClick={() => actions?.remove(id)}><Icon name="trash" size={14} /></button>}
          </div>
        </div>
      )}
      {compact ? (
        <div className="flex items-center gap-2 p-2.5">
          <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-md ${statusMeta?.chip ?? meta.tile}`}>
            <Icon name={statusMeta?.icon ?? meta.icon} size={24} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="line-clamp-2 break-words text-[28px] font-semibold leading-tight text-slate-900" title={title}>{title}</span>
            {statusMeta && <span className="block truncate text-[22px] font-medium text-slate-700">{statusMeta.label}</span>}
          </span>
          {issue && <span className={issue === "error" ? "text-red-600" : "text-amber-600"}><Icon name={issue === "error" ? "error" : "warning"} size={24} /></span>}
        </div>
      ) : (
      <div className="flex gap-2.5 p-2.5">
        <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-md ${meta.tile}`}><Icon name={meta.icon} /></span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-1">
            <span className="truncate text-[10px] font-medium uppercase tracking-wide text-slate-500">{meta.title}</span>
            {issue && (
              <span title={issue === "error" ? "Configuration incomplète : ce problème empêche le lancement" : "À vérifier"} className={issue === "error" ? "text-red-600" : "text-amber-600"}>
                <Icon name={issue === "error" ? "error" : "warning"} size={14} />
                <span className="sr-only">{issue === "error" ? "Configuration incomplète" : "Avertissement"}</span>
              </span>
            )}
          </div>
          <div className="truncate text-sm font-semibold text-slate-900" title={title}>{title}</div>
          {agentName && <div className="truncate text-xs text-slate-600" title={agentName}>{agentName}</div>}
          {modelName && <div className="truncate text-[11px] text-slate-500" title={modelName}>{modelName}</div>}
          {statusMeta && (
            <span className={`mt-1 inline-flex max-w-full items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium ${statusMeta.chip}`}>
              <Icon name={statusMeta.icon} size={12} className={isWorking(status) ? "animate-spin motion-reduce:animate-none" : ""} />
              <span className="truncate">{statusMeta.label}</span>
            </span>
          )}
        </div>
      </div>
      )}
      {branches && (
        <div className="border-t border-slate-100 py-1">
          {branches.map((b) => (
            <div key={b} className={`relative flex items-center justify-end pr-3.5 font-medium text-slate-600 ${compact ? "h-7 text-base" : "h-6 text-[11px]"}`}>
              {BRANCH_LABELS[b]}
              <Handle id={b} type="source" position={Position.Right} isConnectable={editable} className={`studio-handle ${b === "true" || b === "approved" ? "studio-handle-yes" : "studio-handle-no"}`} title={`Branche ${BRANCH_LABELS[b]}`} />
            </div>
          ))}
        </div>
      )}
      {!branches && node.type !== "output" && <Handle type="source" position={Position.Right} isConnectable={editable} className="studio-handle studio-handle-out" title="Sortie" />}
    </div>
  );
});

function StudioEdgeView({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, selected, markerEnd, data }: EdgeProps<Edge<EdgeData>>) {
  const actions = useContext(Actions);
  const [path, labelX, labelY] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  const [hover, setHover] = useState(false);
  const leaving = useRef<ReturnType<typeof setTimeout>>();
  const enter = () => { clearTimeout(leaving.current); setHover(true); };
  const leave = () => { leaving.current = setTimeout(() => setHover(false), 160); };
  useEffect(() => () => clearTimeout(leaving.current), []);
  const branch = data?.branch;
  const positive = branch === "true" || branch === "approved";
  const showActions = !!actions?.editable && (hover || selected);
  return (
    <>
      <g onMouseEnter={enter} onMouseLeave={leave}>
        <BaseEdge path={path} markerEnd={markerEnd} interactionWidth={24} className="studio-edge-path" style={{ strokeWidth: selected ? 2.5 : data?.related ? 2 : 1.5, stroke: selected ? "var(--accent)" : data?.related ? "#38bdf8" : "var(--edge)", opacity: data?.dimmed ? 0.3 : 1 }} />
      </g>
      {(branch || showActions) && (
        <EdgeLabelRenderer>
          <div className="nodrag nopan absolute flex items-center gap-1" style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`, pointerEvents: "all", opacity: data?.dimmed ? 0.5 : 1 }} onMouseEnter={enter} onMouseLeave={leave}>
            {branch && <span className={`rounded border bg-white px-1.5 py-px text-[11px] font-medium ${positive ? "border-emerald-300 text-emerald-800" : "border-rose-300 text-rose-800"}`}>{positive ? "✓ " : "✕ "}{BRANCH_LABELS[branch] ?? branch}</span>}
            {showActions && (
              <>
                <button className="edge-btn" title="Insérer une étape" aria-label="Insérer une étape sur cette connexion" onClick={(e) => actions?.insertOnEdge(id, e.clientX, e.clientY)}><Icon name="plus" size={12} /></button>
                <button className="edge-btn hover:text-red-700" title="Supprimer la connexion" aria-label="Supprimer cette connexion" onClick={() => actions?.removeEdge(id)}><Icon name="x" size={12} /></button>
              </>
            )}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

const nodeTypes = { studio: StudioNodeView };
const edgeTypes = { studio: StudioEdgeView };

type Picker = { x: number; y: number } & ({ mode: "add" } | { mode: "edge"; edgeId: string } | { mode: "from"; source: string; branch: string | null; at: { x: number; y: number } });

function StepPicker({ picker, canAddTrigger, onPick, onClose }: { picker: Picker; canAddTrigger: boolean; onPick: (type: NodeType) => void; onClose: () => void }) {
  const types = NODE_ORDER.filter((t) => (t === "trigger" ? canAddTrigger && picker.mode === "add" : picker.mode !== "edge" || t !== "output"));
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => first.current?.focus(), []);
  return (
    <div role="menu" aria-label="Choisir une étape" className="animate-pop nodrag nopan absolute z-20 w-64 rounded-lg border border-slate-300 bg-white p-1 shadow-lg" style={{ left: picker.x, top: picker.y }} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }}>
      <div className="flex items-center justify-between px-2 py-1 text-xs font-medium text-slate-500">
        {picker.mode === "edge" ? "Insérer une étape" : "Ajouter une étape"}
        <button className="icon-btn" aria-label="Fermer" onClick={onClose}><Icon name="x" size={14} /></button>
      </div>
      {types.map((t, i) => (
        <button key={t} ref={i === 0 ? first : undefined} role="menuitem" className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-slate-100 focus:bg-slate-100 focus:outline-none" onClick={() => onPick(t)}>
          <span className={`flex h-6 w-6 items-center justify-center rounded ${NODE_META[t].tile}`}><Icon name={NODE_META[t].icon} size={14} /></span>
          {NODE_META[t].title}
        </button>
      ))}
    </div>
  );
}

function ZoomLabel() {
  const { zoom } = useViewport();
  return <span className="w-11 shrink-0 whitespace-nowrap text-center text-xs tabular-nums text-slate-600">{Math.round(zoom * 100)} %</span>;
}

type FlowGraphProps = {
  ir: WorkflowIR;
  statuses?: Record<string, string>;
  editable?: boolean;
  selection?: Selection;
  issues?: Record<string, Severity>;
  agents?: Agent[];
  stepModels?: Record<string, string>;
  toolbar?: boolean;
  overlay?: ReactNode;
  onChange?: (ir: WorkflowIR, mergeKey?: string) => void;
  onSelectionChange?: (selection: Selection) => void;
  onNotice?: (message: string) => void;
  onConfigure?: (id: string) => void;
  onDuplicate?: (id: string) => void;
  onRemove?: (id: string) => void;
  onDropBlock?: (type: NodeType, agentId: string | null, at: { x: number; y: number } | null) => void;
  onTidy?: () => void;
};

const Canvas = forwardRef<FlowHandle, FlowGraphProps>(function Canvas(
  { ir, statuses, editable = false, selection, issues, agents, stepModels, toolbar = false, overlay, onChange, onSelectionChange, onNotice, onConfigure, onDuplicate, onRemove, onDropBlock, onTidy },
  ref,
) {
  const flow = useReactFlow<StudioNode, Edge<EdgeData>>();
  const wrapper = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const [picker, setPicker] = useState<Picker | null>(null);
  const pickerOpenedAt = useRef(-Infinity);
  const [showMap, setShowMap] = useState(true);
  const [query, setQuery] = useState("");

  const laid = useMemo(() => autoLayout(ir.nodes, ir.edges), [ir.nodes, ir.edges]);
  const selectedNodes = selection?.nodes;
  const selectedEdges = selection?.edges;

  const buildNodes = useCallback(
    (previous: StudioNode[]): StudioNode[] => {
      const known = new Map(previous.map((n) => [n.id, n]));
      return laid.map((n) => {
        const agent = n.type === "agent" ? agents?.find((a) => a.id === n.config.agent_id) : undefined;
        const modelName = stepModels?.[n.id] ?? (agent ? agentModel(agent) ?? "Modèle du profil" : undefined);
        const old = known.get(n.id);
        return {
          ...old,
          id: n.id,
          type: "studio" as const,
          position: n.position ?? { x: 0, y: 0 },
          selected: selectedNodes ? selectedNodes.includes(n.id) : old?.selected,
          data: { node: n, agentName: agent?.name, modelName, status: statuses?.[n.id], issue: issues?.[n.id] },
        };
      });
    },
    [laid, agents, statuses, issues, stepModels, selectedNodes],
  );

  const buildEdges = useCallback(
    (previous: Edge<EdgeData>[]): Edge<EdgeData>[] => {
      const known = new Map(previous.map((e) => [e.id, e]));
      const types = new Map(ir.nodes.map((n) => [n.id, n.type]));
      // Les liens d’une étape sélectionnée restent repérables dans un graphe dense.
      const related = (e: { source: string; target: string }) => !!selectedNodes?.some((id) => id === e.source || id === e.target);
      return ir.edges.map((e) => {
        const branching = BRANCHES[types.get(e.source) as NodeType];
        const branch = branching && e.branch ? e.branch : null;
        return {
          ...known.get(e.id),
          id: e.id,
          type: "studio",
          source: e.source,
          target: e.target,
          sourceHandle: branch ?? undefined,
          selected: selectedEdges ? selectedEdges.includes(e.id) : known.get(e.id)?.selected,
          markerEnd: { type: MarkerType.ArrowClosed, color: related(e) ? "#38bdf8" : "#56657d", width: 16, height: 16 },
          data: { branch, dimmed: statuses?.[e.target] === "skipped", related: related(e) },
        };
      });
    },
    [ir.edges, ir.nodes, statuses, selectedEdges, selectedNodes],
  );

  const [nodes, setNodes] = useState<StudioNode[]>(() => buildNodes([]));
  const [edges, setEdges] = useState<Edge<EdgeData>[]>(() => buildEdges([]));
  useEffect(() => setNodes(buildNodes), [buildNodes]);
  useEffect(() => setEdges(buildEdges), [buildEdges]);

  const initialized = useNodesInitialized();
  const fitted = useRef(false);
  const idsKey = useMemo(() => ir.nodes.map((n) => n.id).join("|"), [ir.nodes]);
  const fittedKey = useRef(idsKey);
  useEffect(() => {
    if (!initialized) return;
    // An editor keeps the user's viewport after the first fit; a read-only preview follows its content.
    if (!fitted.current || (!editable && fittedKey.current !== idsKey)) {
      fitted.current = true;
      fittedKey.current = idsKey;
      void flow.fitView({ padding: 0.15, maxZoom: 1 });
    }
  }, [initialized, idsKey, editable, flow]);

  const irRef = useRef(ir);
  irRef.current = ir;

  // Fitting before React Flow has measured new cards would use stale bounds: wait until they all have a size.
  const pendingView = useRef<string[] | "all" | null>(null);
  const runPendingView = useCallback(() => {
    const wanted = pendingView.current;
    if (!wanted) return;
    const ids = wanted === "all" ? irRef.current.nodes.map((n) => n.id) : wanted;
    if (!ids.every((id) => flow.getNode(id)?.measured?.width)) return;
    pendingView.current = null;
    void flow.fitView(wanted === "all" ? { padding: 0.15, maxZoom: 1, duration: 200 } : { nodes: ids.map((id) => ({ id })), padding: 0.6, maxZoom: 1, duration: 200 });
  }, [flow]);
  useEffect(runPendingView, [nodes, runPendingView]);

  // Selection flows one way: the prop drives the canvas, and only "select" changes, which React Flow emits
  // for user actions alone, go back up. Its onSelectionChange also reports prop updates, late, which would
  // make the two states chase each other forever.
  const selectionMirror = useRef<Selection>(NO_SELECTION);
  selectionMirror.current = selection ?? selectionMirror.current;
  const reportSelection = useCallback((kind: keyof Selection, changes: (NodeChange<StudioNode> | EdgeChange<Edge<EdgeData>>)[]) => {
    const selects = changes.filter((c) => c.type === "select");
    if (!selects.length) return;
    const ids = new Set(selectionMirror.current[kind]);
    for (const c of selects) {
      if (c.selected) ids.add(c.id);
      else ids.delete(c.id);
    }
    selectionMirror.current = { ...selectionMirror.current, [kind]: Array.from(ids) };
    onSelectionChange?.(selectionMirror.current);
  }, [onSelectionChange]);

  const onNodesChange = useCallback(
    (changes: NodeChange<StudioNode>[]) => {
      setNodes((current) => applyNodeChanges(changes.filter((c) => c.type !== "remove"), current));
      reportSelection("nodes", changes);
      if (!editable) return;
      // A drag only reaches the workflow when it ends, so it makes a single undo step.
      const moved = new Map<string, { x: number; y: number }>();
      for (const c of changes) if (c.type === "position" && c.dragging === false && isFinitePosition(c.position)) moved.set(c.id, c.position!);
      if (!moved.size) return;
      const current = irRef.current;
      const changed = current.nodes.some((n) => moved.has(n.id) && (n.position?.x !== moved.get(n.id)!.x || n.position?.y !== moved.get(n.id)!.y));
      if (changed) onChange?.({ ...current, nodes: current.nodes.map((n) => (moved.has(n.id) ? { ...n, position: moved.get(n.id)! } : n)) }, "move");
    },
    [editable, onChange, reportSelection],
  );

  const onEdgesChange = useCallback((changes: EdgeChange<Edge<EdgeData>>[]) => {
    setEdges((current) => applyEdgeChanges(changes.filter((c) => c.type !== "remove"), current));
    reportSelection("edges", changes);
  }, [reportSelection]);

  const tryConnect = useCallback(
    (link: Link) => {
      const next = connect(irRef.current, link);
      if ("error" in next) onNotice?.(next.error);
      else onChange?.(next);
    },
    [onChange, onNotice],
  );

  const onConnect = useCallback((c: Connection) => tryConnect({ source: c.source, target: c.target, branch: c.sourceHandle }), [tryConnect]);

  // A refused drag gives no feedback by itself: say why, or offer to create the next step on empty space.
  const onConnectEnd: OnConnectEnd = useCallback(
    (event, state) => {
      if (!editable || state.isValid || !state.fromNode) return;
      const point = "changedTouches" in event ? event.changedTouches[0] : event;
      const fromSource = state.fromHandle?.type !== "target";
      const under = document.elementFromPoint(point.clientX, point.clientY);
      const dropped = state.toNode?.id ?? under?.closest<HTMLElement>(".react-flow__node")?.dataset.id;
      if (dropped) {
        const link: Link = fromSource ? { source: state.fromNode.id, target: dropped, branch: state.fromHandle?.id } : { source: dropped, target: state.fromNode.id, branch: state.toHandle?.id };
        if (link.source === link.target && state.toHandle?.id == null && !state.toNode) return;
        tryConnect(link);
        return;
      }
      if (fromSource && under?.closest(".react-flow__pane")) {
        const box = wrapper.current!.getBoundingClientRect();
        pickerOpenedAt.current = event.timeStamp;
        setPicker({
          mode: "from",
          source: state.fromNode.id,
          branch: state.fromHandle?.id ?? null,
          at: flow.screenToFlowPosition({ x: point.clientX, y: point.clientY }),
          x: Math.min(point.clientX - box.left, box.width - 270),
          y: Math.min(point.clientY - box.top, box.height - 290),
        });
      }
    },
    [editable, flow, tryConnect],
  );

  const actions = useMemo<FlowActions>(
    () => ({
      editable,
      configure: (id) => onConfigure?.(id),
      duplicate: (id) => onDuplicate?.(id),
      remove: (id) => onRemove?.(id),
      insertOnEdge: (edgeId, x, y) => {
        const box = wrapper.current!.getBoundingClientRect();
        setPicker({ mode: "edge", edgeId, x: Math.min(x - box.left, box.width - 270), y: Math.min(y - box.top, box.height - 250) });
      },
      removeEdge: (edgeId) => {
        const current = irRef.current;
        onChange?.({ ...current, edges: current.edges.filter((e) => e.id !== edgeId) });
        onNotice?.("Connexion supprimée.");
      },
    }),
    [editable, onChange, onConfigure, onDuplicate, onNotice, onRemove],
  );

  const pick = (type: NodeType) => {
    const current = irRef.current;
    const chosen = picker;
    setPicker(null);
    if (!chosen) return;
    if (chosen.mode === "add") {
      onDropBlock?.(type, null, null);
    } else if (chosen.mode === "edge") {
      const inserted = insertOnEdge(current, chosen.edgeId, type);
      if (!inserted) return;
      onChange?.(inserted.ir);
      onSelectionChange?.({ nodes: [inserted.id], edges: [] });
    } else {
      const added = addStep(current, type, { position: chosen.at, from: { source: chosen.source, branch: chosen.branch } });
      onChange?.(added.ir);
      onSelectionChange?.({ nodes: [added.id], edges: [] });
    }
  };

  const onDrop = (event: DragEvent) => {
    const raw = event.dataTransfer.getData(BLOCK_MIME);
    if (!raw || !editable) return;
    event.preventDefault();
    const block = JSON.parse(raw) as { type: NodeType; agentId?: string };
    onDropBlock?.(block.type, block.agentId ?? null, flow.screenToFlowPosition({ x: event.clientX, y: event.clientY }));
  };

  // A caller often changes the workflow just before asking: the effect above handles that once the cards
  // are in place; the next frame covers the case where nothing changed.
  const focus = useCallback((ids: string[]) => { pendingView.current = ids; requestAnimationFrame(runPendingView); }, [runPendingView]);
  const fit = useCallback(() => { pendingView.current = "all"; requestAnimationFrame(runPendingView); }, [runPendingView]);

  // React Flow hard-codes these screen reader hints in English.
  useEffect(() => {
    const root = wrapper.current;
    const hints: [string, string][] = [
      ["react-flow__node-desc", "Entrée ou Espace pour sélectionner une étape, puis les flèches pour la déplacer."],
      ["react-flow__edge-desc", "Entrée ou Espace pour sélectionner une connexion."],
    ];
    for (const [prefix, text] of hints) {
      const hint = root?.querySelector(`[id^="${prefix}"]`);
      if (hint) hint.textContent = text;
    }
    if (root?.clientWidth && root.clientWidth < 640) setShowMap(false);
  }, []);

  useImperativeHandle(ref, () => ({
    focus,
    fit,
    center: () => {
      const box = wrapper.current!.getBoundingClientRect();
      return flow.screenToFlowPosition({ x: box.left + box.width / 2, y: box.top + box.height / 2 });
    },
    openAddPicker: () => {
      const box = wrapper.current!.getBoundingClientRect();
      setPicker({ mode: "add", x: Math.max(8, box.width / 2 - 128), y: Math.max(8, box.height - 340) });
    },
    focusSearch: () => searchInput.current?.focus(),
  }), [flow, focus, fit]);

  const results = useMemo(() => {
    const q = query.trim().toLocaleLowerCase("fr");
    if (!q) return [];
    return ir.nodes
      .filter((n) => {
        const agent = agents?.find((a) => a.id === n.config.agent_id);
        return [n.label, agent?.name, NODE_META[n.type].title].some((v) => v?.toLocaleLowerCase("fr").includes(q));
      })
      .slice(0, 8);
  }, [query, ir.nodes, agents]);

  const goTo = (id: string) => {
    onSelectionChange?.({ nodes: [id], edges: [] });
    focus([id]);
    setQuery("");
  };

  const hasTrigger = ir.nodes.some((n) => n.type === "trigger");
  const selectedForFocus = selectedNodes?.length ? selectedNodes : null;

  return (
    <Actions.Provider value={actions}>
      <div ref={wrapper} className="studio-canvas relative h-full w-full" onDragOver={(e) => { if (editable && e.dataTransfer.types.includes(BLOCK_MIME)) e.preventDefault(); }} onDrop={onDrop}>
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          onConnectEnd={onConnectEnd}
          isValidConnection={(c) => connectionProblem(irRef.current, { source: c.source, target: c.target, branch: c.sourceHandle }) === null}
          onPaneClick={(e) => {
            // Releasing a link also fires a click on the pane, which must not close the menu it just opened.
            if (e.timeStamp - pickerOpenedAt.current > 200) setPicker(null);
          }}
          connectionRadius={32}
          nodesDraggable={editable}
          nodesConnectable={editable}
          edgesFocusable
          deleteKeyCode={null}
          selectionKeyCode="Shift"
          multiSelectionKeyCode={["Control", "Meta"]}
          snapToGrid
          snapGrid={[20, 20]}
          nodeDragThreshold={3}
          minZoom={0.15}
          maxZoom={2}
          proOptions={{ hideAttribution: true }}
          colorMode="dark"
        >
          <Background variant={BackgroundVariant.Dots} gap={20} size={1.5} color="#2b3546" />
          {toolbar && showMap && <MiniMap pannable zoomable nodeColor={(n) => NODE_META[(n as StudioNode).data.node.type].minimap} nodeStrokeWidth={0} maskColor="rgba(10,13,19,.62)" style={{ width: 150, height: 100 }} className="!m-3 !border !border-slate-300 !shadow-lg" ariaLabel="Vue d’ensemble du graphe" />}
        </ReactFlow>

        {overlay}
        {picker && <StepPicker picker={picker} canAddTrigger={!hasTrigger} onPick={pick} onClose={() => setPicker(null)} />}

        {toolbar && (
          <div className={`pointer-events-none absolute inset-x-3 bottom-3 z-10 flex flex-col items-start gap-1 ${showMap ? "pr-40" : ""}`}>
            {query.trim() && (
              <div className="animate-pop pointer-events-auto w-72 max-w-full rounded-lg border border-slate-300 bg-white p-1 shadow-lg" role="listbox" aria-label="Résultats de recherche">
                {results.length === 0 && <p className="px-2 py-1.5 text-sm text-slate-500">Aucune étape trouvée.</p>}
                {results.map((n) => (
                  <button key={n.id} role="option" aria-selected={false} className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-slate-100" onClick={() => goTo(n.id)}>
                    <span className={`flex h-5 w-5 items-center justify-center rounded ${NODE_META[n.type].tile}`}><Icon name={NODE_META[n.type].icon} size={12} /></span>
                    <span className="truncate">{n.label || NODE_META[n.type].title}</span>
                  </button>
                ))}
              </div>
            )}
            <div className="glass pointer-events-auto flex max-w-full items-center gap-0.5 overflow-x-auto rounded-lg border border-slate-300 p-1 shadow-lg" role="toolbar" aria-label="Outils du canvas">
              {editable && (
                <>
                  <button className="btn-tool font-medium text-indigo-700" onClick={() => { const box = wrapper.current!.getBoundingClientRect(); setPicker(picker ? null : { mode: "add", x: Math.max(8, box.width / 2 - 128), y: Math.max(8, box.height - 340) }); }}>
                    <Icon name="plus" size={14} /> Étape
                  </button>
                  <span className="mx-0.5 h-5 w-px bg-slate-200" />
                </>
              )}
              <label className="flex items-center gap-1 px-1 text-slate-500">
                <Icon name="search" size={14} />
                <span className="sr-only">Rechercher une étape</span>
                <input
                  ref={searchInput}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && results[0]) goTo(results[0].id);
                    if (e.key === "Escape") { setQuery(""); e.currentTarget.blur(); }
                  }}
                  placeholder="Rechercher…"
                  className="w-24 bg-transparent text-xs text-slate-900 placeholder:text-slate-500 focus:outline-none"
                />
              </label>
              <span className="mx-0.5 h-5 w-px bg-slate-200" />
              <button className="icon-btn" title="Dézoomer" aria-label="Dézoomer" onClick={() => void flow.zoomOut({ duration: 120 })}><Icon name="minus" size={14} /></button>
              <ZoomLabel />
              <button className="icon-btn" title="Zoomer" aria-label="Zoomer" onClick={() => void flow.zoomIn({ duration: 120 })}><Icon name="plus" size={14} /></button>
              <button className="icon-btn" title="Ajuster à l’écran (Maj+1)" aria-label="Ajuster le graphe à l’écran" onClick={fit}><Icon name="fit" size={14} /></button>
              <button className="icon-btn" title="Recentrer la sélection (F)" aria-label="Recentrer l’étape sélectionnée" disabled={!selectedForFocus} onClick={() => selectedForFocus && focus(selectedForFocus)}><Icon name="target" size={14} /></button>
              {editable && onTidy && <button className="icon-btn" title="Réorganiser automatiquement (annulable)" aria-label="Réorganiser automatiquement" onClick={onTidy}><Icon name="layout" size={14} /></button>}
              <button className={`icon-btn ${showMap ? "text-indigo-700" : ""}`} title={showMap ? "Masquer la minimap" : "Afficher la minimap"} aria-label="Afficher ou masquer la minimap" aria-pressed={showMap} onClick={() => setShowMap((v) => !v)}><Icon name="map" size={14} /></button>
            </div>
          </div>
        )}
        {!toolbar && (
          <div className="glass absolute bottom-2 left-2 z-10 flex items-center rounded-md border border-slate-300 p-0.5 shadow-lg">
            <button className="icon-btn" title="Dézoomer" aria-label="Dézoomer" onClick={() => void flow.zoomOut({ duration: 120 })}><Icon name="minus" size={14} /></button>
            <button className="icon-btn" title="Zoomer" aria-label="Zoomer" onClick={() => void flow.zoomIn({ duration: 120 })}><Icon name="plus" size={14} /></button>
            <button className="icon-btn" title="Ajuster à l’écran" aria-label="Ajuster le graphe à l’écran" onClick={fit}><Icon name="fit" size={14} /></button>
          </div>
        )}
      </div>
    </Actions.Provider>
  );
});

const FlowGraph = forwardRef<FlowHandle, FlowGraphProps>(function FlowGraph(props, ref) {
  return (
    <ReactFlowProvider>
      <Canvas ref={ref} {...props} />
    </ReactFlowProvider>
  );
});

export default FlowGraph;
