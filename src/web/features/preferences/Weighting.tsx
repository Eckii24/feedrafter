import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { mutation, request } from '../../lib/api';
import { dateText, signedContribution } from '../../lib/format';
import type { PreferenceKind } from './preferences';
import { PreferenceExplanation } from './PreferenceExplanation';

type Vote = { articleId: string; title: string | null; value: -1 | 0 | 1; votedAt: string; contribution: number };
type Votes = { items: Vote[]; truncated: boolean };

const toggle = 'inline-flex min-h-11 items-center rounded-lg border border-slate-300 bg-surface px-3 text-sm font-medium text-brand-800 hover:bg-brand-50 disabled:cursor-not-allowed disabled:opacity-50';
const removeButton = 'min-h-11 shrink-0 rounded-lg border border-slate-300 bg-surface px-3 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 sm:min-h-9';

function Marker({ value }: { value: Vote['value'] }) {
  if (value === 1) return <span role="img" aria-label="Mehr davon">👍</span>;
  if (value === -1) return <span role="img" aria-label="Weniger davon">👎</span>;
  return <span className="text-slate-600">neutral</span>;
}

/** The own votes on one target: newest first, each removable. Mount it to load; unmount to hide. */
function VoteList({ kind, id, name, online, disabled, toggleRef, onChanged }: {
  kind: PreferenceKind; id: string; name: string; online: boolean; disabled: boolean;
  toggleRef: { current: HTMLButtonElement | null }; onChanged(): void | Promise<void>;
}) {
  const [votes, setVotes] = useState<Votes | null>(null);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const sequence = useRef(0);
  const list = useRef<HTMLUListElement>(null);
  /** Row index whose button had the focus; restored once the list and the parent are idle again. */
  const refocus = useRef<number | null>(null);

  const load = useCallback(async () => {
    const current = ++sequence.current;
    try {
      const result = await request<Votes>(`/api/v1/preferences/${kind}/${encodeURIComponent(id)}/votes`);
      if (current === sequence.current) { setVotes(result); setError(''); }
    } catch {
      if (current === sequence.current) setError('Stimmen konnten nicht geladen werden.');
    }
  }, [kind, id]);
  useEffect(() => {
    if (online) void load();
    return () => { sequence.current++; };
  }, [online, load]);
  useEffect(() => {
    if (refocus.current === null || busy || disabled || !votes) return;
    const buttons = list.current?.querySelectorAll('button') ?? [];
    (buttons[Math.min(refocus.current, buttons.length - 1)] ?? toggleRef.current)?.focus();
    refocus.current = null;
  }, [votes, busy, disabled, toggleRef]);

  async function removeVote(vote: Vote, index: number) {
    if (busy || disabled || !online) return;
    setBusy(true); setError(''); setStatus('');
    refocus.current = index;
    try {
      await request(`/api/v1/articles/${encodeURIComponent(vote.articleId)}/feedback/${kind}/${encodeURIComponent(id)}`, mutation('DELETE', {}));
      setStatus(`Stimme für „${vote.title || 'Ohne Titel'}“ entfernt.`);
      await Promise.all([load(), onChanged()]);
    } catch {
      setError('Entfernen nicht bestätigt. Bitte prüfen.');
      await load();
    } finally { setBusy(false); }
  }

  return <div className="space-y-2">
    {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
    <p role="status" className={status ? 'text-sm text-emerald-800' : 'sr-only'}>{status}</p>
    {!votes ? !error && <p role="status" className="text-sm text-slate-600">Stimmen werden geladen…</p>
      : votes.items.length === 0 ? <p className="text-sm text-slate-600">Keine Stimmen.</p>
      : <ul ref={list} aria-label={`Stimmen für ${name}`} className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-surface px-3">
        {votes.items.map((vote, index) => <li key={vote.articleId} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 py-1">
          <div className="min-w-0">
            <p className="wrap-anywhere text-sm font-medium text-slate-900">{vote.title || 'Ohne Titel'}</p>
            <p className="text-xs text-slate-600"><Marker value={vote.value} /> · <time dateTime={vote.votedAt}>{dateText(vote.votedAt)}</time> · Beitrag <span className="tabular-nums">{signedContribution(vote.contribution)}</span></p>
          </div>
          <button type="button" disabled={disabled || busy || !online} aria-label={`Entfernen: Stimme für ${vote.title || 'Ohne Titel'}`} onClick={() => void removeVote(vote, index)} className={removeButton}>Entfernen</button>
        </li>)}
      </ul>}
    {votes?.truncated && <p className="text-xs text-slate-600">Nur die neuesten 500 Stimmen sind aufgelistet.</p>}
  </div>;
}

/**
 * "Ausgleich bearbeiten" inside the entry's form, next to its name and the save button.
 * `field` is the offset input; it is only mounted while expanded. A hidden draft is flagged, so it is not forgotten.
 */
export function OffsetToggle({ field, dirty }: { field: ReactNode; dirty: boolean }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return <div className="space-y-2">
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(value => !value)} className={toggle}>Ausgleich bearbeiten</button>
      {dirty && !open && <span className="text-xs font-medium text-amber-800">Ausgleich ungespeichert</span>}
    </div>
    {open && <div id={id} className="max-w-xs">{field}</div>}
  </div>;
}

/**
 * The own votes on an entry, hidden until requested. Render it as a block of its own
 * beside the entry's form: nothing in here is saved by the form's save button.
 */
export function Votes({ kind, id, name, votes, online, disabled, onChanged }: {
  kind: PreferenceKind; id: string; name: string; votes: number; online: boolean; disabled: boolean; onChanged(): void | Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const button = useRef<HTMLButtonElement>(null);
  return <div className="space-y-2">
    {votes > 0 || open
      ? <button ref={button} type="button" aria-expanded={open} aria-controls={listId} disabled={!online} onClick={() => setOpen(value => !value)} className={toggle}>Stimmen anzeigen ({votes})</button>
      : <p className="text-sm text-slate-600">Keine Stimmen</p>}
    {open && <div id={listId}><VoteList kind={kind} id={id} name={name} online={online} disabled={disabled} toggleRef={button} onChanged={onChanged} /></div>}
    <PreferenceExplanation key={`${kind}:${id}`} kind={kind} id={id} online={online} />
  </div>;
}
