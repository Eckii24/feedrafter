import { useEffect, useRef, useState } from 'react';
import { HttpError, request } from './api';
import { actionText, errorText, stateText } from './labels';

type Task = { id: string; action: string; generation: number; state: string; errorCode: string | null; scoreTargetId: string | null; endedAt?: string | null };
type History = { eligibility: 'eligible' | 'ineligible' | 'already_started' | 'unavailable'; retryFailedTaskId?: string | null; tasks: Task[] };
type Admission = { kind: string };

export function ArticleProcessing({ articleId, online, refresh, scores }: { articleId: string; online: boolean; refresh: number; scores: { id: string; name: string }[] }) {
  const [history, setHistory] = useState<History | null>(null);
  const [status, setStatus] = useState('');
  const [pollError, setPollError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const pending = useRef(false);
  const alive = useRef(true);
  const retryFenceKey = (taskId: string) => `feedrafter:uncertain-retry:${articleId}:${taskId}`;
  const retryFenced = (taskId: string) => {
    try { return localStorage.getItem(retryFenceKey(taskId)) !== null; } catch { return true; }
  };
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    if (!online) return;
    let active = true;
    let timer = 0;
    const update = async () => {
      try {
        const value = await request<History>(`/api/v1/articles/${encodeURIComponent(articleId)}/processing`);
        if (!['eligible', 'ineligible', 'already_started', 'unavailable'].includes(value.eligibility) || !Array.isArray(value.tasks)) throw new Error('Unexpected processing response');
        if (active) { setHistory(value); setPollError(false); }
      } catch {
        if (active) { setHistory(null); setPollError(true); }
      }
      if (active) timer = window.setTimeout(() => void update(), 3000);
    };
    void update();
    return () => { active = false; window.clearTimeout(timer); };
  }, [articleId, online, refresh, revision]);
  const pipelineCandidate = history?.tasks.filter(task => ['category', 'tags'].includes(task.action) && task.state === 'failed' && task.endedAt && !history.tasks.some(other => other.action === task.action && other.generation > task.generation) && !history.tasks.some(other => ['queued', 'running', 'retry_wait', 'paused_budget', 'paused_auth', 'needs_input'].includes(other.state))).at(-1);
  async function retryPipeline() {
    if (!online || !navigator.onLine || pending.current || !pipelineCandidate || retryFenced(pipelineCandidate.id)) return;
    const failedTaskId = pipelineCandidate.id;
    try { localStorage.setItem(retryFenceKey(failedTaskId), 'pending'); } catch { setStatus('Wiederholung nicht möglich: Die Anfrage konnte nicht sicher vermerkt werden.'); return; }
    pending.current = true; setBusy(true); setStatus(''); setHistory(null);
    try {
      const result = await request<Admission>(`/api/v1/articles/${encodeURIComponent(articleId)}/pipeline/retry`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ failedTaskId }) });
      if (result.kind === 'not_eligible') localStorage.removeItem(retryFenceKey(failedTaskId));
      if (alive.current) setStatus(result.kind === 'admitted' ? 'Wiederholung angenommen. Das Ergebnis erscheint, sobald die Verarbeitung fertig ist.' : `Wiederholung nicht möglich (${result.kind}).`);
    } catch (error) {
      if (alive.current) setStatus(error instanceof HttpError && error.status >= 400 && error.status < 500 && error.status !== 408 ? `Wiederholung abgelehnt: ${error.message}` : 'Wiederholung nicht bestätigt. Sie läuft eventuell schon; prüfe den Verlauf, bevor du erneut startest.');
    } finally { pending.current = false; if (alive.current) { setBusy(false); setRevision(value => value + 1); } }
  }
  async function submit() {
    if (!online || !navigator.onLine || pending.current || history?.eligibility !== 'eligible') return;
    pending.current = true; setBusy(true); setStatus(''); setHistory(null);
    try {
      const result = await request<Admission>(`/api/v1/articles/${encodeURIComponent(articleId)}/processing`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      if (alive.current) setStatus(result.kind === 'queued' ? 'Verarbeitung angenommen und wird ausgeführt. Das Ergebnis erscheint, sobald sie fertig ist.' : `Verarbeitung nicht gestartet (${result.kind}).`);
    } catch (error) {
      if (alive.current) setStatus(error instanceof HttpError && error.status >= 400 && error.status < 500 && error.status !== 408
        ? `Verarbeitung abgelehnt: ${error.message}`
        : 'Verarbeitung nicht bestätigt. Sie läuft eventuell schon.');
    } finally { pending.current = false; if (alive.current) { setBusy(false); setRevision(value => value + 1); } }
  }
  async function retry() {
    const failedTaskId = history?.retryFailedTaskId;
    if (!online || !navigator.onLine || pending.current || !failedTaskId || retryFenced(failedTaskId)) return;
    try { localStorage.setItem(retryFenceKey(failedTaskId), 'pending'); } catch { setStatus('Wiederholung nicht möglich: Die Anfrage konnte nicht sicher vermerkt werden.'); return; }
    pending.current = true; setBusy(true); setStatus('');
    try {
      const result = await request<Admission>(`/api/v1/articles/${encodeURIComponent(articleId)}/processing/retry`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ failedTaskId }) });
      if (result.kind === 'not_eligible') localStorage.removeItem(retryFenceKey(failedTaskId));
      if (alive.current) setStatus(result.kind === 'queued' ? 'Neuer Abruf angenommen und wird ausgeführt. Das Ergebnis erscheint, sobald er fertig ist.' : `Neuer Abruf nicht möglich (${result.kind}).`);
    } catch (error) {
      if (alive.current) setStatus(error instanceof HttpError && error.status >= 400 && error.status < 500 && error.status !== 408
        ? `Neuer Abruf abgelehnt: ${error.message}`
        : 'Neuer Abruf nicht bestätigt. Er läuft eventuell schon; prüfe den Verlauf.');
    } finally { pending.current = false; if (alive.current) { setHistory(value => value ? { ...value, retryFailedTaskId: null } : null); setBusy(false); setRevision(value => value + 1); } }
  }
  async function retryScore(failedTaskId: string) {
    if (!online || !navigator.onLine || pending.current || retryFenced(failedTaskId)) return;
    // Persist before dispatch: a lost response or page close must not permit a duplicate.
    try { localStorage.setItem(retryFenceKey(failedTaskId), 'pending'); } catch { setStatus('Wiederholung nicht möglich: Die Anfrage konnte nicht sicher vermerkt werden.'); return; }
    pending.current = true; setBusy(true); setStatus('');
    try {
      const result = await request<{ result: 'ok' | 'not_eligible' }>(`/api/v1/articles/${encodeURIComponent(articleId)}/scores/retry`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ failedTaskId }) });
      if (result.result === 'not_eligible') localStorage.removeItem(retryFenceKey(failedTaskId));
      if (alive.current) setStatus(result.result === 'ok' ? 'Neue Bewertung angenommen. Das Ergebnis erscheint, sobald sie fertig ist.' : 'Neue Bewertung nicht möglich; der Verlauf hat sich eventuell geändert.');
    } catch (error) {
      if (alive.current) setStatus(error instanceof HttpError && error.status >= 400 && error.status < 500 && error.status !== 408 ? `Neue Bewertung abgelehnt: ${error.message}` : 'Neue Bewertung nicht bestätigt. Sie läuft eventuell schon; prüfe den Verlauf.');
    } finally { pending.current = false; if (alive.current) { setBusy(false); setRevision(value => value + 1); } }
  }
  const latest = history?.tasks.filter(task => !history.tasks.some(other => other.action === task.action && other.scoreTargetId === task.scoreTargetId && other.generation > task.generation)) ?? [];
  const summary = !online ? 'Offline' : pollError ? 'Status nicht verfügbar' : !history ? 'Status wird geladen…' : latest.some(task => task.state === 'failed') ? 'Verarbeitung teilweise fehlgeschlagen' : latest.some(task => ['needs_input', 'paused_auth'].includes(task.state)) ? 'Verarbeitung braucht Eingriff' : latest.some(task => task.state === 'paused_budget') ? 'Verarbeitung pausiert, wird automatisch fortgesetzt' : latest.some(task => ['queued', 'running', 'retry_wait', 'waiting_dependency'].includes(task.state)) ? 'Verarbeitung läuft' : latest.length ? 'Verarbeitung abgeschlossen' : 'Noch nicht verarbeitet';
  const problems = latest.filter(task => ['failed', 'needs_input', 'paused_auth', 'paused_budget'].includes(task.state) && task.errorCode);
  const scoreName = (id: string | null) => scores.find(score => score.id === id)?.name.trim() || 'Unbekannte Bewertung';
  const taskName = (task: Task) => task.scoreTargetId ? scoreName(task.scoreTargetId) : actionText[task.action] ?? task.action;
  return <section aria-label="Verarbeitung" className="processing"><h3>Verarbeitung</h3>
    <div role="status" aria-live="polite"><p>{summary}</p>
      {problems.length > 0 && <ul className="problems">{problems.map(task => <li key={task.id}>{taskName(task)}: {errorText(task.errorCode, true)}</li>)}</ul>}
      {status && <p>{status}</p>}</div>
    <details className="processing-logs"><summary>Verarbeitung steuern und Verlauf</summary>
    <p>Lädt den Text und bewertet ihn. Dabei wird der Inhalt an die konfigurierten externen KI-Dienste gesendet.</p>
    <button disabled={!online || busy || history?.eligibility !== 'eligible'} onClick={() => void submit()}>{busy ? 'Startet…' : 'Artikel verarbeiten'}</button>
    {history?.retryFailedTaskId && <><p>Ein neuer Abruf kann den Inhalt erneut an externe KI-Dienste senden; der letzte Versuch hat das eventuell schon getan.</p><button disabled={!online || busy || retryFenced(history.retryFailedTaskId)} onClick={() => void retry()}>Inhalt erneut abrufen</button>{retryFenced(history.retryFailedTaskId) && <span> Gesperrt, bis ein neuer Versuch im Verlauf erscheint.</span>}</>}
    {pipelineCandidate && <><p>Eine Wiederholung sendet den Inhalt in neuen Anfragen an externe KI-Dienste und kann erneut Kosten verursachen.</p><button disabled={!online || busy || retryFenced(pipelineCandidate.id)} onClick={() => void retryPipeline()}>Kategorie und Bewertung wiederholen</button>{retryFenced(pipelineCandidate.id) && <span> Gesperrt, bis ein neuer Versuch im Verlauf erscheint.</span>}</>}
    {!online && <p>Offline: Verarbeitung und Status sind nicht verfügbar.</p>}
    {history?.eligibility === 'ineligible' && <p>Nur Artikel und Videos mit Adresse können verarbeitet werden.</p>}
    {history?.eligibility === 'unavailable' && <p>Die KI-Verarbeitung ist auf diesem Server ausgeschaltet.</p>}
    {history?.eligibility === 'already_started' && <p>Die Verarbeitung wurde bereits gestartet.</p>}
    {history?.tasks.some(task => task.action === 'scores' && task.state === 'failed' && task.scoreTargetId && !history.tasks.some(other => other.action === 'scores' && other.scoreTargetId === task.scoreTargetId && other.generation > task.generation)) && <p>Eine neue Bewertung sendet den Inhalt erneut an externe KI-Dienste und kann zusätzliche Kosten verursachen.</p>}
    <div>{history && history.tasks.length > 0 && <ul>{history.tasks.map(task => <li key={task.id}>{taskName(task)}: {stateText(task.state)}{task.errorCode && ` · ${errorText(task.errorCode)}`} · Versuch {task.generation}{task.action === 'scores' && task.state === 'failed' && task.scoreTargetId && !history.tasks.some(other => other.action === 'scores' && other.scoreTargetId === task.scoreTargetId && other.generation > task.generation) && <> <button disabled={!online || busy || retryFenced(task.id)} onClick={() => void retryScore(task.id)}>Bewertung wiederholen</button>{retryFenced(task.id) && <span> Gesperrt, bis ein neuer Versuch im Verlauf erscheint.</span>}</>}</li>)}</ul>}</div>
    <p>Angezeigt wird der gespeicherte Statusverlauf; ausführliche Logs gibt es nicht.</p></details>
  </section>;
}
