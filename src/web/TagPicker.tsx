import { useId, useState, type Ref } from 'react';
import { HttpError, mutation, request } from './api';

export type TagRef = { id: string; label: string; archivedAt: string | null };

export const norm = (value: string) => value.trim().toLocaleLowerCase('de-DE');

/** Removes the chip's tag from a list; archived tags stay visible (marked) so they can be removed. */
export function TagChips({ tags, disabled, empty, onRemove }: { tags: TagRef[]; disabled: boolean; empty: string; onRemove(tag: TagRef): void }) {
  if (tags.length === 0) return <p className="text-sm text-slate-500">{empty}</p>;
  return <ul className="flex flex-wrap gap-2">{tags.map(tag => <li key={tag.id}
    className="inline-flex max-w-full min-w-0 items-center gap-1 rounded-full bg-brand-50 py-1 pl-3 pr-1 text-sm text-brand-900 ring-1 ring-brand-100">
    <span className="min-w-0 wrap-anywhere">{tag.label}{tag.archivedAt && <span className="text-slate-500"> (archiviert)</span>}</span>
    <button type="button" disabled={disabled} aria-label={`Schlagwort ${tag.label} entfernen`} onClick={() => onRemove(tag)}
      className="grid size-11 shrink-0 place-items-center rounded-full text-lg leading-none text-brand-800 hover:bg-brand-100 disabled:opacity-50">×</button>
  </li>)}</ul>;
}

/** Creates a tag, or reuses the active tag with that name if another tab or the worker created it first. */
export async function createTag(label: string): Promise<TagRef> {
  try {
    return await request<TagRef>('/api/v1/tags', mutation('POST', { label }));
  } catch (e) {
    if (!(e instanceof HttpError && e.status === 409)) throw e;
    const existing = (await request<{ items: TagRef[] }>('/api/v1/tags')).items.find(item => norm(item.label) === norm(label) && !item.archivedAt);
    if (!existing) throw new Error('Das Schlagwort existiert bereits und ist archiviert.', { cause: e });
    return existing;
  }
}

/**
 * Add field: suggests active tags not yet attached, or creates a new one on Enter / "neu anlegen".
 * `onPick` and `onCreate` resolve true when the change is saved; only then the field is cleared.
 * Deliberately not a <form>: callers may already sit inside one, and a nested form submits natively.
 */
export function TagPicker({ label, options, attached, disabled, inputRef, onPick, onCreate }: {
  label: string; options: TagRef[]; attached: ReadonlySet<string>; disabled: boolean; inputRef?: Ref<HTMLInputElement>;
  onPick(tag: TagRef): Promise<boolean>; onCreate(label: string): Promise<boolean>;
}) {
  const [query, setQuery] = useState('');
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const inputId = useId();
  const typed = norm(query);
  const exact = typed ? options.find(tag => norm(tag.label) === typed) : undefined;
  const suggestions = typed ? options.filter(tag => !tag.archivedAt && !attached.has(tag.id) && norm(tag.label).includes(typed)).slice(0, 8) : [];
  const createable = typed.length > 0 && !exact && query.trim().length > 0;
  const blocked = disabled || pending;

  async function run(action: () => Promise<boolean>) {
    if (blocked) return;
    setPending(true); setMessage('');
    try { if (await action()) setQuery(''); } finally { setPending(false); }
  }
  const pick = (tag: TagRef) => run(() => onPick(tag));
  const create = () => run(() => onCreate(query.trim()));
  function submit() {
    if (exact) {
      if (exact.archivedAt) { setMessage(`„${exact.label}“ ist archiviert und kann nicht hinzugefügt werden.`); return; }
      if (attached.has(exact.id)) { setMessage(`„${exact.label}“ ist bereits zugeordnet.`); return; }
      void pick(exact); return;
    }
    if (suggestions[0]) { void pick(suggestions[0]); return; }
    if (createable) void create();
  }

  return <div className="relative max-w-md">
    <label htmlFor={inputId} className="mb-1 block text-sm font-medium text-slate-700">{label}</label>
    <div className="flex gap-2">
      <input id={inputId} ref={inputRef} type="text" autoComplete="off" maxLength={200} value={query} disabled={disabled} onChange={event => setQuery(event.target.value)}
        placeholder="Suchen oder neu anlegen" aria-controls={`${inputId}-list`} aria-autocomplete="list"
        onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); submit(); } }}
        className="min-h-11 min-w-0 flex-1 rounded-lg border border-slate-300 bg-surface px-3 text-sm text-slate-900" />
      <button type="button" onClick={submit} disabled={blocked || (!suggestions.length && !createable && !exact)}
        className="min-h-11 shrink-0 rounded-lg border border-primary bg-primary px-3 text-sm font-medium text-white disabled:border-slate-300 disabled:bg-slate-200 disabled:text-slate-600">Hinzufügen</button>
    </div>
    {message && <p role="alert" className="mt-1 text-sm text-red-800">{message}</p>}
    {typed && <ul id={`${inputId}-list`} className="mt-1 divide-y divide-slate-100 overflow-hidden rounded-lg border border-slate-200 bg-surface text-sm shadow-md">
      {suggestions.map(tag => <li key={tag.id}><button type="button" disabled={blocked} onClick={() => void pick(tag)} className="flex min-h-11 w-full items-center px-3 text-left hover:bg-brand-50">{tag.label}</button></li>)}
      {createable && <li><button type="button" disabled={blocked} onClick={() => void create()} className="flex min-h-11 w-full items-center px-3 text-left text-brand-800 hover:bg-brand-50">„{query.trim()}“ neu anlegen</button></li>}
      {!suggestions.length && !createable && <li className="px-3 py-2 text-slate-500">Kein passendes Schlagwort.</li>}
    </ul>}
  </div>;
}
