import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { MoreIcon } from './icons';

/** A menu command. `pressed` makes it a checkbox item (favourite, outbox). */
export type MenuItem = { label: string; onSelect(): void; disabled?: boolean; hint?: string; icon?: ReactNode; pressed?: boolean; tone?: string };
/** One icon button of a row; the label is its accessible name and tooltip. */
export type MenuRowItem = { label: string; icon: ReactNode; onSelect(): void; pressed?: boolean; disabled?: boolean; tone?: string };
export type MenuEntry = ({ kind?: 'item' } & MenuItem)
  | { kind: 'link'; label: string; href: string; icon?: ReactNode }
  /** A state without an action, e.g. "Versendet". */
  | { kind: 'note'; label: string; icon?: ReactNode; tone?: string }
  /** Several icon buttons in one line, e.g. the article's thumbs up and down. */
  | { kind: 'row'; label: string; items: MenuRowItem[] }
  | { kind: 'separator' };

const entry = 'flex min-h-11 w-full items-center gap-3 rounded-lg px-3 py-1.5 text-left text-sm text-slate-900 hover:bg-slate-100 focus:bg-slate-100 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-9';
const focusable = '[role^="menuitem"]:not([disabled])';

/**
 * A "⋯" button with a dropdown menu (menu button pattern): arrow keys move between the entries (also along a row),
 * Escape or a click outside closes it and returns the focus to the button. Entries close the menu before they run.
 * The menu is rendered into the document body at the button's position, so a clipping list or a blurred bar
 * does not cut it off; it opens upwards when there is no room below.
 */
export function MenuButton({ label, items, children, className = '', onOpen }: { label: string; items: MenuEntry[]; children?: ReactNode; className?: string; onOpen?(): void }) {
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<{ top: number; right: number; up: boolean } | null>(null);
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  // Position below the button, or above it when the menu would leave the viewport; follows scrolling.
  useLayoutEffect(() => {
    if (!open) { setPlace(null); return; }
    function measure() {
      const anchor = button.current?.getBoundingClientRect();
      if (!anchor) return;
      const height = menu.current?.offsetHeight ?? 0;
      const up = anchor.bottom + 4 + height > window.innerHeight && anchor.top - 4 - height >= 0;
      setPlace({ top: up ? anchor.top - 4 - height : anchor.bottom + 4, right: Math.max(8, window.innerWidth - anchor.right), up });
    }
    measure();
    window.addEventListener('scroll', measure, true);
    window.addEventListener('resize', measure);
    return () => { window.removeEventListener('scroll', measure, true); window.removeEventListener('resize', measure); };
  }, [open, items.length]);

  // The first entry takes the focus once the menu is placed (it is invisible before).
  const placed = place !== null;
  useEffect(() => {
    if (open && placed) menu.current?.querySelector<HTMLElement>(focusable)?.focus({ preventScroll: true });
  }, [open, placed]);
  useEffect(() => {
    if (!open) return;
    const close = (event: Event) => {
      const inside = event.target instanceof Node && (button.current?.contains(event.target) || menu.current?.contains(event.target));
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : !inside) {
        setOpen(false);
        if (event instanceof KeyboardEvent) button.current?.focus();
      }
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', close); };
  }, [open]);

  function move(event: ReactKeyboardEvent) {
    const all = [...(menu.current?.querySelectorAll<HTMLElement>(focusable) ?? [])];
    const index = all.indexOf(document.activeElement as HTMLElement);
    let next: number;
    if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = all.length - 1;
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      // Up and down skip the other buttons of the same row.
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const row = all[index]?.closest('[data-menu-row]');
      next = index;
      do next = (next + step + all.length) % all.length; while (row && next !== index && all[next]!.closest('[data-menu-row]') === row);
    } else if ((event.key === 'ArrowRight' || event.key === 'ArrowLeft') && all[index]?.closest('[data-menu-row]')) {
      next = Math.min(all.length - 1, Math.max(0, index + (event.key === 'ArrowRight' ? 1 : -1)));
      if (all[next]!.closest('[data-menu-row]') !== all[index]!.closest('[data-menu-row]')) next = index;
    } else return;
    event.preventDefault();
    all[next]?.focus();
  }
  function run(action: () => void) { setOpen(false); button.current?.focus(); action(); }

  const list = open && <div ref={menu} id={id} role="menu" aria-label={label} onKeyDown={move}
    style={place ? { top: place.top, right: place.right } : { top: 0, right: 8, visibility: 'hidden' }}
    className="fixed z-50 max-h-[calc(100vh-1rem)] w-[min(18rem,calc(100vw-1rem))] overflow-y-auto rounded-xl bg-surface p-1 text-slate-900 shadow-lg ring-1 ring-slate-200">
    {items.map((item, index) => {
      const key = `${item.kind ?? 'item'}-${index}`;
      if (item.kind === 'separator') return <div key={key} role="separator" className="mx-2 my-1 border-t border-slate-200" />;
      if (item.kind === 'note') return <div key={key} className={`${entry} cursor-default hover:bg-transparent ${item.tone ?? 'text-slate-500'}`}>{item.icon}<span className="font-medium">{item.label}</span></div>;
      if (item.kind === 'link') return <a key={key} role="menuitem" href={item.href} target="_blank" rel="noopener noreferrer" onClick={() => setOpen(false)} className={entry}>
        {item.icon && <span className="text-brand-700">{item.icon}</span>}<span className="font-medium">{item.label}</span>
      </a>;
      if (item.kind === 'row') return <div key={key} role="group" aria-label={item.label} data-menu-row="" className="flex items-center gap-1 px-1 py-0.5">
        {item.items.map(button => <button key={button.label} type="button" role="menuitemcheckbox" aria-checked={!!button.pressed} aria-label={button.label} title={button.label} disabled={button.disabled}
          onClick={() => run(button.onSelect)}
          className={`grid min-h-11 flex-1 place-items-center rounded-lg focus:outline-none disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-9 ${button.pressed ? 'bg-primary text-white hover:bg-primary-hover' : `hover:bg-slate-100 focus:bg-slate-100 ${button.tone ?? 'text-slate-600'}`}`}>
          {button.icon}
        </button>)}
      </div>;
      return <button key={key} type="button" role={item.pressed === undefined ? 'menuitem' : 'menuitemcheckbox'} aria-checked={item.pressed} disabled={item.disabled}
        aria-label={item.label} aria-describedby={item.hint ? `${id}-hint-${index}` : undefined} onClick={() => run(item.onSelect)} className={entry}>
        {item.icon && <span className={item.tone ?? 'text-slate-500'}>{item.icon}</span>}
        <span className="flex min-w-0 flex-col">
          <span className="font-medium">{item.label}</span>
          {item.hint && <span id={`${id}-hint-${index}`} className="text-xs text-slate-500">{item.hint}</span>}
        </span>
      </button>;
    })}
  </div>;

  return <>
    <button ref={button} type="button" aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => { if (!open) onOpen?.(); setOpen(!open); }}
      className={`grid size-11 shrink-0 place-items-center rounded-lg sm:size-9 ${open ? 'bg-slate-200 text-slate-900' : 'text-slate-600 hover:bg-slate-100'} ${className}`}>
      {children ?? <MoreIcon />}
    </button>
    {list && createPortal(list, document.body)}
  </>;
}
