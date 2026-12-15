import { useEffect, useRef, useState, type ReactNode } from 'react';
import { PencilIcon, SlidersIcon } from '../../lib/icons';
import type { ReaderView } from './filters';

type Props = {
  views: ReaderView[]; activeId: string | null; counts: Record<string, number | null>; online: boolean;
  /** Top of the sidebar: adding a link. */
  add: ReactNode;
  onSelect(view: ReaderView): void;
  /** Opens the filter panel to edit the active view, or to save the current filters as a new view. */
  onEdit(): void; onNew(): void;
  /** Opens or closes the filter panel (sorting, grouping, conditions); `filterCount` active filters. */
  onFilter(): void; filterOpen: boolean; filterCount: number;
};

const count = (n: number | null | undefined) => n === null || n === undefined ? '' : n > 999 ? '999+' : String(n);

/** Saved views as a list with article counts, the active one marked; "+ Hinzufügen" on top. */
function SidebarContent({ views, activeId, counts, online, add, onSelect, onEdit, onNew, onFilter, filterOpen, filterCount }: Props) {
  return <div className="space-y-4">
    {add}
    <section aria-labelledby="sidebar-views-heading" className="space-y-1">
      <div className="flex items-center justify-between px-2">
        <h2 id="sidebar-views-heading" className="text-xs font-semibold tracking-wide text-slate-500 uppercase">Listen</h2>
        <span className="flex items-center">
          {activeId && <button type="button" aria-label="Ansicht bearbeiten" title="Ansicht bearbeiten" onClick={onEdit}
            className="grid size-11 shrink-0 place-items-center rounded-lg text-slate-500 hover:bg-slate-200/60 sm:size-8"><PencilIcon /></button>}
          <button type="button" id="sidebar-filter" aria-expanded={filterOpen} aria-controls="filter-panel" onClick={onFilter} title="Filter, Sortierung und Gruppierung"
            className="inline-flex min-h-11 items-center gap-1 rounded-lg px-2 text-sm font-medium text-brand-800 hover:bg-brand-50 sm:min-h-8">
            <SlidersIcon />Filter{filterCount > 0 && <span className="rounded-full bg-primary px-1.5 text-xs text-white">{filterCount}</span>}
          </button>
          <button type="button" onClick={onNew} disabled={!online} title="Aktuelle Filter als neue Ansicht speichern"
            className="min-h-11 rounded-lg px-2 text-sm font-medium text-brand-800 hover:bg-brand-50 disabled:opacity-50 sm:min-h-8">＋ Neu</button>
        </span>
      </div>
      {views.length > 0 && <div role="group" aria-label="Ansichten" className="flex flex-col gap-0.5">
        {views.map(view => {
          const active = view.id === activeId;
          const n = count(counts[view.id]);
          return <div key={view.id} className={`group flex items-center rounded-lg ${active ? 'bg-brand-100' : 'hover:bg-slate-200/60'}`}>
            <button type="button" aria-pressed={active} aria-describedby={n ? `view-count-${view.id}` : undefined} onClick={() => onSelect(view)}
              className={`flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-lg px-2.5 text-left text-sm sm:min-h-9 ${active ? 'font-semibold text-brand-900' : 'font-medium text-slate-700'}`}>
              <span className="min-w-0 flex-1 truncate">{view.name}</span>
            </button>
            {n && <span id={`view-count-${view.id}`} className="shrink-0 px-2.5 text-xs tabular-nums text-slate-500"><span className="sr-only">Anzahl: </span>{n}</span>}
          </div>;
        })}
      </div>}
    </section>
  </div>;
}

/** Desktop: a sticky column left of the list. Hidden below `lg`; there the drawer below takes over. */
export function Sidebar(props: Props) {
  return <aside aria-label="Seitenleiste" className="sticky top-16 hidden max-h-[calc(100vh-4rem)] w-60 shrink-0 self-start overflow-y-auto py-4 lg:block">
    <SidebarContent {...props} />
  </aside>;
}

/**
 * Mobile: the same content in a panel from the left. It follows the finger while it is dragged in from the screen edge
 * (`drag`: how far, in px) or swiped back to the left; Escape and the backdrop close it; focus returns to the opener.
 */
export function SidebarDrawer({ open, drag, onClose, ...props }: Props & { open: boolean; drag: number | null; onClose(): void }) {
  const panel = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(null);
  const swipe = useRef<{ x: number; y: number; dx: number } | null>(null);
  const [back, setBack] = useState(0);
  useEffect(() => {
    if (!open) return;
    opener.current = document.activeElement;
    (panel.current?.querySelector<HTMLElement>('[aria-pressed="true"]') ?? panel.current?.querySelector<HTMLElement>('button'))?.focus({ preventScroll: true });
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', escape);
    return () => { window.removeEventListener('keydown', escape); (opener.current as HTMLElement | null)?.focus?.({ preventScroll: true }); };
  }, [open]);
  useEffect(() => { if (!open) setBack(0); }, [open]);
  if (!open && drag === null) return null;
  const width = panel.current?.offsetWidth ?? 320;
  // Closed and dragged: the panel slides in with the finger. Open: a swipe to the left pulls it back out.
  const shift = !open ? Math.min(0, (drag ?? 0) - width) : Math.min(0, back);
  const moving = drag !== null || back !== 0;
  return <div className="fixed inset-0 z-40 lg:hidden" data-no-pull="">
    <div aria-hidden="true" className="absolute inset-0 bg-slate-900/40 transition-opacity" style={{ opacity: Math.max(0, 1 + shift / width) }} onClick={onClose} />
    <div ref={panel} role="dialog" aria-modal="true" aria-label="Listen" style={{ transform: `translateX(${shift}px)` }}
      onTouchStart={event => { const t = event.touches[0]; if (open && t) swipe.current = { x: t.clientX, y: t.clientY, dx: 0 }; }}
      onTouchMove={event => {
        const t = event.touches[0]; const s = swipe.current;
        if (!t || !s) return;
        s.dx = t.clientX - s.x;
        if (Math.abs(t.clientY - s.y) > Math.abs(s.dx) && back === 0) { swipe.current = null; return; }
        setBack(Math.min(0, s.dx));
      }}
      onTouchEnd={() => { const s = swipe.current; swipe.current = null; if (s && s.dx < -80) onClose(); setBack(0); }}
      className={`absolute inset-y-0 left-0 w-[min(20rem,85vw)] overflow-y-auto bg-slate-100 p-3 shadow-xl ${moving ? '' : 'transition-transform duration-200'}`}>
      <div className="mb-2 flex justify-end">
        <button type="button" aria-label="Listen schließen" onClick={onClose} className="grid size-11 place-items-center rounded-lg text-slate-600 hover:bg-slate-200"><span aria-hidden="true">×</span></button>
      </div>
      <SidebarContent {...props} onSelect={view => { props.onSelect(view); onClose(); }} onEdit={() => { onClose(); props.onEdit(); }} onNew={() => { onClose(); props.onNew(); }} onFilter={() => { onClose(); props.onFilter(); }} />
    </div>
  </div>;
}

/**
 * Edge swipe for the drawer: a touch that starts within 24 px of the left screen edge and moves mostly sideways drags the
 * drawer in; released after 80 px it opens, otherwise it slides back. Only below `lg`, where the sidebar is a drawer.
 */
export function useEdgeSwipe(enabled: boolean, onOpen: () => void): number | null {
  const [drag, setDrag] = useState<number | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let start: { x: number; y: number } | null = null;
    let dragging = false;
    let dx = 0;
    const down = (event: TouchEvent) => {
      const t = event.touches[0];
      start = t && t.clientX <= 24 && window.innerWidth < 1024 ? { x: t.clientX, y: t.clientY } : null;
      dragging = false; dx = 0;
    };
    const move = (event: TouchEvent) => {
      const t = event.touches[0];
      if (!start || !t) return;
      dx = t.clientX - start.x;
      if (!dragging) {
        if (Math.abs(t.clientY - start.y) > Math.abs(dx)) { start = null; return; }
        if (dx < 10) return;
        dragging = true;
      }
      setDrag(Math.max(0, dx));
    };
    const up = () => {
      if (dragging && dx > 80) onOpen();
      start = null; dragging = false; setDrag(null);
    };
    window.addEventListener('touchstart', down, { passive: true });
    window.addEventListener('touchmove', move, { passive: true });
    window.addEventListener('touchend', up);
    window.addEventListener('touchcancel', up);
    return () => { window.removeEventListener('touchstart', down); window.removeEventListener('touchmove', move); window.removeEventListener('touchend', up); window.removeEventListener('touchcancel', up); };
  }, [enabled]);
  return drag;
}
