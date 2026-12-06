import { useEffect, useState } from 'react';
import { HttpError, isAbort, mutation, request } from './api';

type Target = { type: 'tag' | 'source'; id: string; label: string; detached: boolean; value: -1 | 0 | 1 | null; votedAt: string | null };
type Direction = -1 | 1;
const key = (target: Target) => `${target.type}:${target.id}`;
const directionText: Record<Exclude<Target['value'], null>, string> = { 1: 'Mehr davon', [-1]: 'Weniger davon', 0: 'Neutral' };
const voteText = (value: Target['value']) => value === null ? 'nicht bewertet' : directionText[value];
const choice = 'inline-flex min-h-11 items-center justify-center rounded-lg border px-3 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50';

/** Feedback on tags and source for this article. Targets are preselected; one save per direction. */
export function FeedbackPicker({ articleId, online, onFeedbackChanged }: { articleId: string; online: boolean; onFeedbackChanged(): void }) {
  const [direction, setDirection] = useState<Direction | null>(null);
  const [targets, setTargets] = useState<Target[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  useEffect(() => {
    setDirection(null); setSelected([]); setError(''); setStatus('');
    if (!online) return;
    const controller = new AbortController();
    request<{ targets: Target[] }>(`/api/v1/articles/${encodeURIComponent(articleId)}/feedback`, { signal: controller.signal })
      .then(result => setTargets(result.targets))
      .catch(e => { if (!isAbort(e)) setTargets([]); });
    return () => controller.abort();
  }, [articleId, online]);

  async function load(): Promise<Target[]> {
    const result = await request<{ targets: Target[] }>(`/api/v1/articles/${encodeURIComponent(articleId)}/feedback`);
    setTargets(result.targets);
    return result.targets;
  }
  async function choose(value: Direction) {
    if (busy) return;
    if (direction === value) { setDirection(null); return; }
    setBusy(true); setError(''); setStatus('');
    try {
      const loaded = await load();
      setDirection(value);
      setSelected(loaded.filter(target => !target.detached).map(key));
    } catch (e) {
      if (!isAbort(e)) setError('Feedback-Ziele konnten nicht geladen werden.');
    } finally { setBusy(false); }
  }
  async function save() {
    if (direction === null || busy || !online) return;
    setBusy(true); setError(''); setStatus('');
    try {
      const chosen = targets.filter(target => selected.includes(key(target))).map(({ type, id }) => ({ type, id }));
      const result = await request<{ targets: Target[] }>(`/api/v1/articles/${encodeURIComponent(articleId)}/feedback`, mutation('POST', { value: direction, targets: chosen }));
      setTargets(result.targets); onFeedbackChanged(); setDirection(null); setSelected([]); setStatus(`Gespeichert: ${directionText[direction]}.`);
    } catch (e) {
      setError(e instanceof HttpError && e.status === 400 ? `Feedback abgelehnt: ${e.message}` : 'Feedback nicht bestätigt. Ziele neu laden, um es zu prüfen.');
    } finally { setBusy(false); }
  }
  async function remove(target: Target) {
    if (busy) return;
    setBusy(true); setError(''); setStatus('');
    try {
      await request(`/api/v1/articles/${encodeURIComponent(articleId)}/feedback/${target.type === 'tag' ? 'tags' : 'sources'}/${target.id}`, mutation('DELETE', {}));
      await load(); onFeedbackChanged(); setStatus(`Stimme für „${target.label}“ entfernt.`);
    } catch { setError('Entfernen nicht bestätigt. Ziele neu laden, um es zu prüfen.'); }
    finally { setBusy(false); }
  }
  const voted = targets.filter(target => target.value !== null);
  const options: [Direction, string][] = [[1, '👍 Mehr davon'], [-1, '👎 Weniger davon']];
  return <section aria-labelledby="feedback-heading" className="space-y-3">
    <h3 id="feedback-heading" className="text-sm font-semibold text-slate-900">Feedback</h3>
    <div className="flex flex-wrap gap-2">
      {options.map(([value, label]) => <button key={value} type="button" disabled={!online || busy} aria-pressed={direction === value} onClick={() => void choose(value)}
        className={`${choice} ${direction === value ? 'border-brand-700 bg-brand-700 text-white' : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'}`}>{label}</button>)}
    </div>
    {!online && <p role="status" className="text-sm text-slate-600">Feedback nur online möglich.</p>}
    {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
    <p role="status" className="text-sm text-emerald-800">{status}</p>
    {direction !== null && <div className="rounded-lg bg-slate-50 p-3 ring-1 ring-slate-200">
      <p className="text-sm text-slate-700">Gilt für (vorausgewählt; antippen zum Ändern):</p>
      {targets.length === 0 ? <p className="mt-1 text-sm text-slate-600">Keine Ziele vorhanden.</p> :
        <div className="mt-2 flex flex-wrap gap-2">{targets.map(target => {
          const on = selected.includes(key(target));
          return <button key={key(target)} type="button" aria-pressed={on} disabled={busy} onClick={() => setSelected(current => on ? current.filter(item => item !== key(target)) : [...current, key(target)])}
            className={`${choice} rounded-full ${on ? 'border-brand-700 bg-brand-100 text-brand-900' : 'border-slate-300 bg-white text-slate-500'}`}>
            <span className="text-xs uppercase text-slate-500">{target.type === 'source' ? 'Quelle' : 'Tag'}</span> {target.label}{target.detached && <span className="text-xs text-slate-500"> (entfernt)</span>}
          </button>;
        })}</div>}
      <div className="mt-3 flex gap-2">
        <button type="button" disabled={!online || busy || selected.length === 0} onClick={() => void save()} className={`${choice} border-brand-700 bg-brand-700 text-white`}>Speichern</button>
        <button type="button" disabled={busy} onClick={() => setDirection(null)} className={`${choice} border-slate-300 bg-white text-slate-800`}>Abbrechen</button>
      </div>
    </div>}
    {voted.length > 0 && <div>
      <p className="text-sm font-medium text-slate-700">Bisherige Stimmen</p>
      <ul className="mt-1 divide-y divide-slate-100 text-sm">{voted.map(target => <li key={key(target)} className="flex items-center justify-between gap-2 py-1">
        <span className="min-w-0 truncate">{target.type === 'source' ? 'Quelle' : 'Tag'}: {target.label}{target.detached && ' (entfernt)'} · {voteText(target.value)}</span>
        <button type="button" disabled={!online || busy} onClick={() => void remove(target)} className={`${choice} shrink-0 border-slate-300 bg-white px-2 text-slate-700`}>Stimme entfernen</button>
      </li>)}</ul>
    </div>}
  </section>;
}
