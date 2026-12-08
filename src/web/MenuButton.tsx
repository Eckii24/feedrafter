import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { MoreIcon } from './icons';

export type MenuItem = { label: string; onSelect(): void; disabled?: boolean; hint?: string };

/**
 * A "⋯" button with a dropdown menu (menu button pattern): arrow keys move between the items, Escape or a click
 * outside closes it and returns the focus to the button. Items close the menu before they run.
 */
export function MenuButton({ label, items, children }: { label: string; items: MenuItem[]; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const entries = useRef<(HTMLButtonElement | null)[]>([]);
  useEffect(() => {
    if (!open) return;
    entries.current.find(entry => entry && !entry.disabled)?.focus();
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : !root.current?.contains(event.target as Node)) {
        setOpen(false);
        if (event instanceof KeyboardEvent) button.current?.focus();
      }
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', close); };
  }, [open]);
  function move(event: ReactKeyboardEvent) {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const enabled = entries.current.filter((entry): entry is HTMLButtonElement => !!entry && !entry.disabled);
    const index = enabled.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? enabled.length - 1
      : (index + (event.key === 'ArrowDown' ? 1 : -1) + enabled.length) % enabled.length;
    enabled[next]?.focus();
  }
  return <div ref={root} className="relative">
    <button ref={button} type="button" aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open} aria-controls={id} onClick={() => setOpen(value => !value)}
      className={`grid size-11 shrink-0 place-items-center rounded-lg sm:size-9 ${open ? 'bg-slate-200 text-slate-900' : 'text-slate-600 hover:bg-slate-100'}`}>
      {children ?? <MoreIcon />}
    </button>
    {open && <div id={id} role="menu" aria-label={label} onKeyDown={move}
      className="absolute right-0 top-full z-30 mt-1 w-[min(20rem,calc(100vw-2rem))] rounded-xl bg-surface p-1 shadow-lg ring-1 ring-slate-200">
      {items.map((item, index) => <button key={item.label} ref={node => { entries.current[index] = node; }} type="button" role="menuitem" disabled={item.disabled}
        aria-label={item.label} aria-describedby={item.hint ? `${id}-hint-${index}` : undefined}
        onClick={() => { setOpen(false); button.current?.focus(); item.onSelect(); }}
        className="flex min-h-11 w-full flex-col items-start justify-center rounded-lg px-3 py-1.5 text-left text-sm text-slate-900 hover:bg-slate-100 focus:bg-slate-100 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-9">
        <span className="font-medium">{item.label}</span>
        {item.hint && <span id={`${id}-hint-${index}`} className="text-xs text-slate-500">{item.hint}</span>}
      </button>)}
    </div>}
  </div>;
}
