import { useEffect, useRef, useState } from 'react';
import { HttpError, isAbort, mutation, request } from './api';
import { actionText, errorText, stateText } from './labels';

type Task = { id: string; action: string; generation: number; state: string; errorCode: string | null; scoreTargetId: string | null; endedAt?: string | null };
type History = { eligibility: 'eligible' | 'ineligible' | 'already_started' | 'unavailable'; retryFailedTaskId?: string | null; tasks: Task[] };
type Admission = { kind: string };
const activeStates = ['queued', 'running', 'retry_wait', 'waiting_dependency'];
const attentionStates = ['needs_input', 'paused_auth', 'paused_budget'];

/** Compact processing status with the frequent actions; the full history sits in a disclosure. */
export function ArticleProcessing({ articleId, online, token, scores }: { articleId: string; online: boolean; token: number; scores: { id: string; name: string }[] }) {
  const [history, setHistory] = useState<History | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const pending = useRef(false);
  const alive = useRef(true);
  const retryFenceKey = (taskId: string) => `feedrafter:uncertain-retry:${articleId}:${taskId}`;
  const retryFenced = (taskId: string) => {
    try { return localStorage.getItem(retryFenceKey(taskId)) !== null; } catch { return true; }
  };
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    if (!online) return;
    const controller = new AbortController();
    request<History>(`/api/v1/articles/${encodeURIComponent(articleId)}/processing`, { signal: controller.signal })
      .then(value => {
        if (!['eligible', 'ineligible', 'already_started', 'unavailable'].includes(value.eligibility) || !Array.isArray(value.tasks)) throw new Error('Unexpected processing response');
        setHistory(value); setLoadFailed(false);
      })
      .catch(e => { if (!isAbort(e)) { setHistory(null); setLoadFailed(true); } });
    return () => controller.abort();
  }, [articleId, online, token, reload]);

  // Every action: fence the retry in storage before dispatch; a lost response must not allow a duplicate.
  async function act(path: string, body: object, failedTaskId: string | null, labels: { ok: string; rejected: string; unconfirmed: string; kinds?: Record<string, string> }) {
    if (!online || !navigator.onLine || pending.current) return;
    if (failedTaskId) {
      if (retryFenced(failedTaskId)) return;
      try { localStorage.setItem(retryFenceKey(failedTaskId), 'pending'); } catch { setStatus('Wiederholung nicht möglich: Die Anfrage konnte nicht sicher vermerkt werden.'); return; }
    }
    pending.current = true; setBusy(true); setStatus('');
    try {
      const result = await request<Admission | { result: string }>(`/api/v1/articles/${encodeURIComponent(articleId)}${path}`, mutation('POST', body));
      const kind = 'kind' in result ? result.kind : result.result;
      if (failedTaskId && (kind === 'not_eligible' || kind === 'not_found')) localStorage.removeItem(retryFenceKey(failedTaskId));
      if (alive.current) setStatus(labels.kinds?.[kind] ?? (kind === 'queued' || kind === 'admitted' || kind === 'ok' ? labels.ok : `${labels.rejected} (${kind}).`));
    } catch (error) {
      if (alive.current) setStatus(error instanceof HttpError && error.status >= 400 && error.status < 500 && error.status !== 408 ? `${labels.rejected}: ${error.message}` : labels.unconfirmed);
    } finally { pending.current = false; if (alive.current) { setBusy(false); setReload(value => value + 1); } }
  }

  const pipelineCandidate = history?.tasks.filter(task => ['category', 'tags'].includes(task.action) && task.state === 'failed' && task.endedAt && !history.tasks.some(other => other.action === task.action && other.generation > task.generation) && !history.tasks.some(other => activeStates.includes(other.state) || attentionStates.includes(other.state))).at(-1);
  const latest = history?.tasks.filter(task => !history.tasks.some(other => other.action === task.action && other.scoreTargetId === task.scoreTargetId && other.generation > task.generation)) ?? [];
  const summary = !online ? 'Offline' : loadFailed ? 'Status nicht verfügbar' : !history ? 'Status wird geladen…' : latest.some(task => task.state === 'failed') ? 'Teilweise fehlgeschlagen' : latest.some(task => ['needs_input', 'paused_auth'].includes(task.state)) ? 'Braucht Eingriff' : latest.some(task => task.state === 'paused_budget') ? 'Pausiert, wird automatisch fortgesetzt' : latest.some(task => activeStates.includes(task.state)) ? 'Läuft' : latest.length ? 'Verarbeitung abgeschlossen' : 'Noch nicht verarbeitet';
  const problems = latest.filter(task => ['failed', 'needs_input', 'paused_auth', 'paused_budget'].includes(task.state) && task.errorCode);
  const scoreName = (id: string | null) => scores.find(score => score.id === id)?.name.trim() || 'Unbekannte Bewertung';
  const taskName = (task: Task) => task.scoreTargetId ? scoreName(task.scoreTargetId) : actionText[task.action] ?? task.action;
  const scoreRetry = (task: Task) => task.action === 'scores' && task.state === 'failed' && task.scoreTargetId && !history?.tasks.some(other => other.action === 'scores' && other.scoreTargetId === task.scoreTargetId && other.generation > task.generation);
  const fenced = (id: string | null | undefined) => !!id && retryFenced(id);
  // Prominent only while work runs, something failed, or a retry is offered; settled history stays one quiet line.
  const prominent = !!history && (latest.some(task => activeStates.includes(task.state) || ['failed', 'needs_input', 'paused_auth', 'paused_budget'].includes(task.state)) || !!pipelineCandidate || !!history.retryFailedTaskId);
  const button = 'inline-flex min-h-11 items-center justify-center rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-brand-800 hover:bg-brand-50 disabled:cursor-not-allowed disabled:opacity-50';
  const process = <button type="button" className={button} disabled={!online || busy} onClick={() => void act('/processing', {}, null, { ok: 'Verarbeitung angenommen. Das Ergebnis erscheint, sobald sie fertig ist.', rejected: 'Verarbeitung abgelehnt', unconfirmed: 'Verarbeitung nicht bestätigt. Sie läuft eventuell schon.', kinds: { queued: 'Verarbeitung angenommen. Das Ergebnis erscheint, sobald sie fertig ist.' } })}>{busy ? 'Startet…' : 'Artikel verarbeiten'}</button>;
  const history_ = <details className="group rounded-lg bg-slate-50 px-3 ring-1 ring-slate-200">
      <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm font-medium text-brand-800">Verlauf</summary>
      {history && history.tasks.length > 0 ? <ul className="space-y-2 pb-2 text-sm">{history.tasks.map(task => <li key={task.id}>
        <span className="font-medium">{taskName(task)}</span>: {stateText(task.state)}{task.errorCode && <span className="text-red-800"> · {errorText(task.errorCode)}</span>} · Versuch {task.generation}
        {scoreRetry(task) && <button type="button" className={`${button} ml-2 min-h-11 px-2`} disabled={!online || busy || fenced(task.id)} onClick={() => void act('/scores/retry', { failedTaskId: task.id }, task.id, { ok: 'Neue Bewertung angenommen. Das Ergebnis erscheint, sobald sie fertig ist.', rejected: 'Neue Bewertung abgelehnt', unconfirmed: 'Neue Bewertung nicht bestätigt. Sie läuft eventuell schon; prüfe den Verlauf.', kinds: { not_eligible: 'Neue Bewertung nicht möglich; der Verlauf hat sich eventuell geändert.' } })}>Bewertung wiederholen</button>}
        {scoreRetry(task) && <span className="block text-xs text-slate-500">Eine neue Bewertung sendet den Inhalt erneut an externe KI-Dienste und kann Kosten verursachen.</span>}
      </li>)}</ul> : <p className="py-2 text-sm text-slate-600">Noch kein Verlauf.</p>}
      <p className="pb-2 text-xs text-slate-500">Angezeigt wird der gespeicherte Statusverlauf; ausführliche Logs gibt es nicht.</p>
    </details>;
  if (!prominent) return <section aria-labelledby={`processing-${articleId}`} className="space-y-2">
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-slate-600">
      <h3 id={`processing-${articleId}`} className="sr-only">Verarbeitung</h3>
      <p role="status" aria-live="polite">{summary}{status && <span className="block text-slate-700">{status}</span>}</p>
      {history?.eligibility === 'eligible' && process}
      {history?.eligibility === 'ineligible' && <span>Nur Artikel und Videos mit Adresse können verarbeitet werden.</span>}
      {history?.eligibility === 'unavailable' && <span>Die KI-Verarbeitung ist auf diesem Server ausgeschaltet.</span>}
    </div>
    {history && history_}
  </section>;
  return <section aria-labelledby={`processing-${articleId}`} className="space-y-3">
    <h3 id={`processing-${articleId}`} className="text-sm font-semibold text-slate-900">Verarbeitung</h3>
    <div role="status" aria-live="polite" className="text-sm text-slate-700">
      <p className="font-medium">{summary}</p>
      {problems.length > 0 && <ul className="mt-1 list-disc pl-5 text-amber-900">{problems.map(task => <li key={task.id}>{taskName(task)}: {errorText(task.errorCode, true)}</li>)}</ul>}
      {status && <p className="mt-1">{status}</p>}
    </div>
    {!online && <p className="text-sm text-slate-600">Offline: Verarbeitung und Status sind nicht verfügbar.</p>}
    <div className="flex flex-wrap gap-2">
      {history?.eligibility === 'eligible' && process}
      {history?.retryFailedTaskId && <button type="button" className={button} disabled={!online || busy || fenced(history.retryFailedTaskId)} onClick={() => void act('/processing/retry', { failedTaskId: history.retryFailedTaskId }, history.retryFailedTaskId ?? null, { ok: 'Neuer Abruf angenommen. Das Ergebnis erscheint, sobald er fertig ist.', rejected: 'Neuer Abruf abgelehnt', unconfirmed: 'Neuer Abruf nicht bestätigt. Er läuft eventuell schon; prüfe den Verlauf.' })}>Inhalt erneut abrufen</button>}
      {pipelineCandidate && <button type="button" className={button} disabled={!online || busy || fenced(pipelineCandidate.id)} onClick={() => void act('/pipeline/retry', { failedTaskId: pipelineCandidate.id }, pipelineCandidate.id, { ok: 'Wiederholung angenommen. Das Ergebnis erscheint, sobald sie fertig ist.', rejected: 'Wiederholung abgelehnt', unconfirmed: 'Wiederholung nicht bestätigt. Sie läuft eventuell schon; prüfe den Verlauf.' })}>Kategorie und Bewertung wiederholen</button>}
    </div>
    {[history?.retryFailedTaskId, pipelineCandidate?.id].some(id => fenced(id)) && <p className="text-xs text-slate-500">Gesperrt, bis ein neuer Versuch im Verlauf erscheint.</p>}
    {history?.retryFailedTaskId && <p className="text-xs text-slate-500">Ein neuer Abruf sendet den Inhalt erneut an externe KI-Dienste; der letzte Versuch hat das eventuell schon getan.</p>}
    {pipelineCandidate && <p className="text-xs text-slate-500">Eine Wiederholung sendet den Inhalt in neuen Anfragen an externe KI-Dienste und kann erneut Kosten verursachen.</p>}
    {history?.eligibility === 'ineligible' && <p className="text-sm text-slate-600">Nur Artikel und Videos mit Adresse können verarbeitet werden.</p>}
    {history?.eligibility === 'unavailable' && <p className="text-sm text-slate-600">Die KI-Verarbeitung ist auf diesem Server ausgeschaltet.</p>}
    {history_}
  </section>;
}
