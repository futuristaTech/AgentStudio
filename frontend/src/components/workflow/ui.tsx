import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import Icon from "./Icon";

export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(false);
  useEffect(() => {
    const media = window.matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [query]);
  return matches;
}

export function Modal({ title, children, onClose, wide }: { title: string; children: ReactNode; onClose: () => void; wide?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    box.current?.querySelector<HTMLElement>("[data-autofocus], textarea, input, select, button")?.focus();
    return () => previous?.focus?.();
  }, []);
  return (
    <div className="animate-fade fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`animate-pop flex max-h-[90vh] w-full flex-col rounded-xl border border-slate-300 bg-white shadow-xl ${wide ? "max-w-2xl" : "max-w-md"}`}
        onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }}
      >
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
          <h2 className="text-sm font-semibold text-slate-900">{title}</h2>
          <button className="icon-btn" aria-label="Fermer" onClick={onClose}><Icon name="x" /></button>
        </div>
        <div className="min-h-0 overflow-auto p-4">{children}</div>
      </div>
    </div>
  );
}

export function Menu({ label, icon, children }: { label: string; icon: ReactNode; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", outside);
    return () => document.removeEventListener("mousedown", outside);
  }, [open]);
  return (
    <div ref={root} className="relative" onKeyDown={(e) => { if (e.key === "Escape" && open) { e.stopPropagation(); setOpen(false); } }}>
      <button className="icon-btn h-8 w-8" aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>{icon}</button>
      {open && <div role="menu" className="animate-pop absolute right-0 top-full z-40 mt-1 w-64 rounded-lg border border-slate-300 bg-white p-1 shadow-lg">{children(() => setOpen(false))}</div>}
    </div>
  );
}

export function MenuItem({ icon, children, onClick, disabled, hint, className = "" }: { icon: Parameters<typeof Icon>[0]["name"]; children: ReactNode; onClick?: () => void; disabled?: boolean; hint?: string; className?: string }) {
  return (
    <button role="menuitem" disabled={disabled} title={hint} onClick={onClick} className={`flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-sm text-slate-800 hover:bg-slate-100 focus:bg-slate-100 focus:outline-none disabled:cursor-not-allowed disabled:text-slate-400 disabled:hover:bg-transparent ${className}`}>
      <Icon name={icon} size={14} className="mt-0.5" />
      <span className="min-w-0">{children}{hint && disabled && <span className="block text-xs font-normal text-slate-500">{hint}</span>}</span>
    </button>
  );
}

function storedWidth(key: string, fallback: number): number {
  try {
    const value = Number(localStorage.getItem(key));
    return value >= 220 && value <= 640 ? value : fallback;
  } catch {
    return fallback;
  }
}

/** A side panel: resizable and collapsible on a wide screen, a drawer on a narrow one. Content stays mounted. */
export function SidePanel({ side, title, narrow, open, onOpenChange, storageKey, defaultWidth, children }: {
  side: "left" | "right"; title: string; narrow: boolean; open: boolean; onOpenChange: (open: boolean) => void; storageKey: string; defaultWidth: number; children: ReactNode;
}) {
  const [width, setWidth] = useState(defaultWidth);
  useEffect(() => setWidth(storedWidth(storageKey, defaultWidth)), [storageKey, defaultWidth]);
  const dragging = useRef(false);

  const commit = useCallback((value: number) => {
    const next = Math.min(640, Math.max(220, Math.round(value)));
    setWidth(next);
    try { localStorage.setItem(storageKey, String(next)); } catch {}
  }, [storageKey]);

  const startDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    dragging.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return;
    const edge = e.currentTarget.parentElement!.getBoundingClientRect();
    commit(side === "left" ? e.clientX - edge.left : edge.right - e.clientX);
  };
  const onKey = (e: ReactKeyboardEvent) => {
    const grow = side === "left" ? "ArrowRight" : "ArrowLeft";
    const shrink = side === "left" ? "ArrowLeft" : "ArrowRight";
    if (e.key === grow) commit(width + 20);
    if (e.key === shrink) commit(width - 20);
  };

  if (narrow) {
    return (
      <div className={open ? "fixed inset-0 z-40" : "hidden"}>
        <div className="animate-fade absolute inset-0 bg-black/60" onClick={() => onOpenChange(false)} />
        <aside aria-label={title} className={`absolute inset-y-0 flex w-[min(92vw,420px)] flex-col border-slate-300 bg-white shadow-xl ${side === "left" ? "animate-drawer-left left-0 border-r" : "animate-drawer-right right-0 border-l"}`}>
          <div className="flex items-center justify-between border-b border-slate-200 px-3 py-2">
            <span className="text-sm font-semibold text-slate-900">{title}</span>
            <button className="icon-btn" aria-label={`Fermer ${title}`} onClick={() => onOpenChange(false)}><Icon name="x" /></button>
          </div>
          <div className="min-h-0 flex-1 overflow-hidden">{children}</div>
        </aside>
      </div>
    );
  }

  return (
    <>
      <div className={open ? "hidden" : `flex w-10 shrink-0 flex-col items-center bg-white py-2 ${side === "left" ? "border-r" : "border-l"} border-slate-200`}>
        <button className="icon-btn" aria-label={`Afficher ${title}`} title={`Afficher ${title}`} onClick={() => onOpenChange(true)}><Icon name={side === "left" ? "panelLeft" : "panelRight"} /></button>
      </div>
      <aside aria-label={title} style={{ width }} className={open ? `relative flex shrink-0 flex-col bg-white ${side === "left" ? "border-r" : "border-l"} border-slate-200` : "hidden"}>
        <button className={`icon-btn absolute top-1.5 z-10 ${side === "left" ? "right-1" : "right-1"}`} aria-label={`Masquer ${title}`} title={`Masquer ${title}`} onClick={() => onOpenChange(false)}><Icon name={side === "left" ? "panelLeft" : "panelRight"} size={14} /></button>
        <div className="min-h-0 flex-1 overflow-hidden">{children}</div>
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={`Redimensionner ${title}`}
          aria-valuenow={width}
          aria-valuemin={220}
          aria-valuemax={640}
          tabIndex={0}
          onKeyDown={onKey}
          onPointerDown={startDrag}
          onPointerMove={onDrag}
          onPointerUp={() => { dragging.current = false; }}
          className={`absolute inset-y-0 z-10 w-1.5 cursor-col-resize transition-colors hover:bg-indigo-500/50 focus-visible:bg-indigo-600 focus-visible:outline-none ${side === "left" ? "-right-0.5" : "-left-0.5"}`}
        />
      </aside>
    </>
  );
}
