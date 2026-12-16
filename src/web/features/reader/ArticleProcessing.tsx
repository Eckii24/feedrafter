import { useEffect, useRef, useState } from 'react';
import { HttpError, isAbort, mutation, request } from '../../lib/api';
import { dateTimeText, durationText, relativeTime } from '../../lib/format';
import { ChevronIcon } from '../../lib/icons';
import { actionText, errorText, stateText } from '../../lib/labels';

type Task = { id: string; action: string; generation: number; state: string; errorCode: string | null; scoreTargetId: string | null; createdAt?: string; startedAt?: string | null; endedAt?: string | null };
type History = { eligibility: 'eligible' | 'ineligible' | 'already_started' | 'unavailable'; retryFailedTaskId?: string | null; tasks: Task[] };
type Admission = { kind: string };
const activeStates = ['queued', 'running', 'retry_wait', 'waiting_dependency'];
const attentionStates = ['needs_input', 'paused_auth', 'paused_budget'];

/**
 * "Verlauf": collapsed by default, its summary line names the processing state (amber when it needs a look).
 * Open, it lists open problems, the retry actions and the event history, newest first: every run of every step
 * (content, category, tags, each score, summary, formatting, Karakeep) with its time and duration, a repeated
 * request as an event of its own, and the import at the end.
 */
export function ArticleProcessing({ articleId, importedAt, online, token, scores }: { articleId: string; importedAt?: string; online: boolean; token: number; scores: { id: string; name: string }[] }) {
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
  // Needs a look: work runs, something failed or waits for input, or a retry is offered. Shown in the summary line.
  const attention = !!history && (latest.some(task => ['failed', 'needs_input', 'paused_auth'].includes(task.state)) || !!pipelineCandidate || !!history.retryFailedTaskId);
  const button = 'inline-flex min-h-11 items-center justify-center rounded-lg border border-slate-300 bg-surface px-3 text-sm font-medium text-brand-800 hover:bg-brand-50 disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-9';
  const process = <button type="button" className={button} disabled={!online || busy} onClick={() => void act('/processing', {}, null, { ok: 'Verarbeitung angenommen. Das Ergebnis erscheint, sobald sie fertig ist.', rejected: 'Verarbeitung abgelehnt', unconfirmed: 'Verarbeitung nicht bestätigt. Sie läuft eventuell schon.', kinds: { queued: 'Verarbeitung angenommen. Das Ergebnis erscheint, sobald sie fertig ist.' } })}>{busy ? 'Startet…' : 'Artikel verarbeiten'}</button>;
  // Newest first: the server lists the tasks in the order they were created.
  const steps = [...(history?.tasks ?? [])].reverse();
  /** When the event happened: its start, else (still waiting) when it was asked for. */
  const at = (task: Task) => task.startedAt ?? task.createdAt ?? null;
  const time = (value: string | null | undefined) => value ? <time dateTime={value} title={relativeTime(value)} className="w-30 shrink-0 text-xs tabular-nums text-slate-500">{dateTimeText(value)}</time> : <span className="w-30 shrink-0" />;
  return <section aria-labelledby={`processing-${articleId}`}>
    <details className="group">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1.5 text-sm sm:min-h-9 [&::-webkit-details-marker]:hidden">
        <span aria-hidden="true" className="text-slate-500 transition-transform group-open:rotate-90"><ChevronIcon /></span>
        <h3 id={`processing-${articleId}`} className="font-semibold text-slate-900">Verlauf</h3>
        <span role="status" aria-live="polite" className={`min-w-0 truncate ${attention ? 'font-medium text-amber-800' : 'text-slate-500'}`}>· {summary}</span>
      </summary>
      <div className="space-y-3 pt-1 pb-1 pl-6.5 text-sm">
        {(problems.length > 0 || status) && <div className="text-slate-700">
          {problems.length > 0 && <ul className="list-disc pl-5 text-amber-900">{problems.map(task => <li key={task.id}>{taskName(task)}: {errorText(task.errorCode, true)}</li>)}</ul>}
          {status && <p className="mt-1">{status}</p>}
        </div>}
        {!online && <p className="text-slate-600">Offline: Verarbeitung und Status sind nicht verfügbar.</p>}
        {(history?.eligibility === 'eligible' || history?.retryFailedTaskId || pipelineCandidate) && <div className="flex flex-wrap gap-2">
          {history?.eligibility === 'eligible' && process}
      {history?.retryFailedTaskId && <button type="button" className={button} disabled={!online || busy || fenced(history.retryFailedTaskId)} onClick={() => void act('/processing/retry', { failedTaskId: history.retryFailedTaskId }, history.retryFailedTaskId ?? null, { ok: 'Neuer Abruf angenommen. Das Ergebnis erscheint, sobald er fertig ist.', rejected: 'Neuer Abruf abgelehnt', unconfirmed: 'Neuer Abruf nicht bestätigt. Er läuft eventuell schon; prüfe den Verlauf.' })}>Inhalt erneut abrufen</button>}
      {pipelineCandidate && <button type="button" className={button} disabled={!online || busy || fenced(pipelineCandidate.id)} onClick={() => void act('/pipeline/retry', { failedTaskId: pipelineCandidate.id }, pipelineCandidate.id, { ok: 'Wiederholung angenommen. Das Ergebnis erscheint, sobald sie fertig ist.', rejected: 'Wiederholung abgelehnt', unconfirmed: 'Wiederholung nicht bestätigt. Sie läuft eventuell schon; prüfe den Verlauf.' })}>Kategorie und Bewertung wiederholen</button>}
        </div>}
        {[history?.retryFailedTaskId, pipelineCandidate?.id].some(id => fenced(id)) && <p className="text-xs text-slate-500">Gesperrt, bis ein neuer Versuch im Verlauf erscheint.</p>}
        {history?.retryFailedTaskId && <p className="text-xs text-slate-500">Ein neuer Abruf sendet den Inhalt erneut an externe KI-Dienste; der letzte Versuch hat das eventuell schon getan.</p>}
        {pipelineCandidate && <p className="text-xs text-slate-500">Eine Wiederholung sendet den Inhalt in neuen Anfragen an externe KI-Dienste und kann erneut Kosten verursachen.</p>}
        {history?.eligibility === 'ineligible' && <p className="text-slate-600">Nur Artikel und Videos mit Adresse können verarbeitet werden.</p>}
        {history?.eligibility === 'unavailable' && <p className="text-slate-600">Die KI-Verarbeitung ist auf diesem Server ausgeschaltet.</p>}
        {history && <ol aria-label="Ereignisse" className="divide-y divide-slate-200 border-y border-slate-200">{steps.map(task => <li key={task.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 py-1.5">
          {time(at(task))}
          <span className="font-medium text-slate-900">{taskName(task)}{task.generation > 1 && <span className="font-normal text-slate-500"> · {task.generation}. Durchlauf</span>}</span>
          <span className={task.state === 'failed' ? 'text-red-800' : task.state === 'succeeded' ? 'text-slate-600' : 'text-slate-700'}>{stateText(task.state)}{task.errorCode && <> · {errorText(task.errorCode)}</>}</span>
          {task.endedAt && durationText(at(task), task.endedAt) && <span className="text-xs text-slate-500">Dauer {durationText(at(task), task.endedAt)}</span>}
        {scoreRetry(task) && <button type="button" className={`${button} ml-auto px-2`} disabled={!online || busy || fenced(task.id)} onClick={() => void act('/scores/retry', { failedTaskId: task.id }, task.id, { ok: 'Neue Bewertung angenommen. Das Ergebnis erscheint, sobald sie fertig ist.', rejected: 'Neue Bewertung abgelehnt', unconfirmed: 'Neue Bewertung nicht bestätigt. Sie läuft eventuell schon; prüfe den Verlauf.', kinds: { not_eligible: 'Neue Bewertung nicht möglich; der Verlauf hat sich eventuell geändert.' } })}>Bewertung wiederholen</button>}
        </li>)}
          {importedAt && <li className="flex flex-wrap items-center gap-x-2 gap-y-1 py-1.5">{time(importedAt)}<span className="font-medium text-slate-900">Importiert</span></li>}
          {!steps.length && <li className="py-1.5 text-slate-600">Noch keine Verarbeitungsschritte.</li>}
        </ol>}
        {steps.some(task => task.action === 'scores' && task.state === 'failed') && <p className="text-xs text-slate-500">„Bewertung wiederholen“ sendet den Inhalt erneut an externe KI-Dienste und kann Kosten verursachen.</p>}
      </div>
    </details>
  </section>;
}
