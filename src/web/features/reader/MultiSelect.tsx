import { useEffect, useId, useRef, useState } from 'react';

export type MultiOption = { id: string; label: string };

const collator = new Intl.Collator('de');

/**
 * Compact multi-select for a filter: a button that names the selection and opens a checklist.
 * Long lists get a search field; the checklist closes on Escape or a click outside.
 */
export function MultiSelect({ label, allText, options, selected, onChange }: {
  label: string; allText: string; options: MultiOption[]; selected: string[]; onChange(ids: string[]): void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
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

  const byId = new Map(options.map(option => [option.id, option]));
  const chosen = selected.map(value => byId.get(value)?.label ?? 'Unbekannt');
  const summary = chosen.length === 0 ? allText : chosen.length === 1 ? chosen[0]! : `${chosen.length} ausgewählt`;
  const needle = query.trim().toLocaleLowerCase('de');
  // Selected entries first, then the rest by label.
  const shown = [...options].filter(option => !needle || option.label.toLocaleLowerCase('de').includes(needle))
    .sort((a, b) => Number(selected.includes(b.id)) - Number(selected.includes(a.id)) || collator.compare(a.label, b.label));
  const toggle = (value: string) => onChange(selected.includes(value) ? selected.filter(item => item !== value) : [...selected, value]);

  return <div ref={root} className="relative flex min-w-0 flex-col gap-1 text-xs font-medium text-slate-600">
    <span id={`${id}-label`}>{label}</span>
    <button ref={button} type="button" aria-expanded={open} aria-controls={`${id}-list`} aria-labelledby={`${id}-label ${id}-value`} onClick={() => setOpen(value => !value)}
      className="flex min-h-11 w-full min-w-0 items-center justify-between gap-2 rounded-lg border border-slate-300 bg-surface px-2.5 text-left text-sm font-normal text-slate-900 sm:min-h-9">
      <span id={`${id}-value`} className="truncate">{summary}</span><span aria-hidden="true" className="text-slate-500">▾</span>
    </button>
    {open && <div id={`${id}-list`} data-no-pull="" className="absolute inset-x-0 top-full z-20 mt-1 min-w-[14rem] rounded-lg bg-surface p-2 shadow-lg ring-1 ring-slate-200">
      {options.length > 8 && <input type="search" aria-label={`${label} durchsuchen`} value={query} onChange={event => setQuery(event.target.value)} placeholder="Suchen…"
        className="mb-2 min-h-11 w-full rounded-md border border-slate-300 px-2 text-sm font-normal text-slate-900 sm:min-h-9" />}
      <ul role="group" aria-label={label} className="max-h-64 overflow-y-auto overscroll-contain">
        {shown.map(option => <li key={option.id}>
          <label className="flex min-h-11 cursor-pointer items-center gap-2 rounded px-1.5 text-sm font-normal text-slate-900 hover:bg-slate-50 sm:min-h-9">
            <input type="checkbox" className="size-4 shrink-0 accent-brand-700" checked={selected.includes(option.id)} onChange={() => toggle(option.id)} />
            <span className="min-w-0 wrap-anywhere">{option.label}</span>
          </label>
        </li>)}
        {shown.length === 0 && <li className="px-1.5 py-2 text-sm font-normal text-slate-500">Keine Treffer.</li>}
      </ul>
      {selected.length > 0 && <button type="button" onClick={() => onChange([])} className="mt-2 min-h-11 w-full rounded-md text-sm font-medium text-brand-800 hover:bg-brand-50 sm:min-h-9">Auswahl aufheben</button>}
    </div>}
  </div>;
}
