import { useEffect, useRef, useState } from 'react';
import { HttpError, request } from './api';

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
    try { localStorage.setItem(retryFenceKey(failedTaskId), 'pending'); } catch { setStatus('Pipeline retry unavailable: could not safely record the request.'); return; }
    pending.current = true; setBusy(true); setStatus(''); setHistory(null);
    try {
      const result = await request<Admission>(`/api/v1/articles/${encodeURIComponent(articleId)}/pipeline/retry`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ failedTaskId }) });
      if (result.kind === 'not_eligible') localStorage.removeItem(retryFenceKey(failedTaskId));
      if (alive.current) setStatus(result.kind === 'admitted' ? 'Pipeline retry admitted. Admission does not mean processing succeeded.' : `Pipeline retry not eligible or not admitted: ${result.kind}.`);
    } catch (error) {
      if (alive.current) setStatus(error instanceof HttpError && error.status >= 400 && error.status < 500 && error.status !== 408 ? `Pipeline retry rejected: ${error.message}` : 'Could not confirm pipeline retry. It may have started; check processing history before taking further action.');
    } finally { pending.current = false; if (alive.current) { setBusy(false); setRevision(value => value + 1); } }
  }
  async function submit() {
    if (!online || !navigator.onLine || pending.current || history?.eligibility !== 'eligible') return;
    pending.current = true; setBusy(true); setStatus(''); setHistory(null);
    try {
      const result = await request<Admission>(`/api/v1/articles/${encodeURIComponent(articleId)}/processing`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      if (alive.current) setStatus(result.kind === 'admitted' ? 'Processing admitted. Admission does not mean processing succeeded.' : `Processing result: ${result.kind}. Previous failures are not retried.`);
    } catch (error) {
      if (alive.current) setStatus(error instanceof HttpError && error.status >= 400 && error.status < 500 && error.status !== 408
        ? `Processing request rejected: ${error.message}`
        : 'Could not confirm processing request. It may have started; previous failures are not retried.');
    } finally { pending.current = false; if (alive.current) { setBusy(false); setRevision(value => value + 1); } }
  }
  async function retry() {
    const failedTaskId = history?.retryFailedTaskId;
    if (!online || !navigator.onLine || pending.current || !failedTaskId || retryFenced(failedTaskId)) return;
    try { localStorage.setItem(retryFenceKey(failedTaskId), 'pending'); } catch { setStatus('Preparation retry unavailable: could not safely record the request.'); return; }
    pending.current = true; setBusy(true); setStatus('');
    try {
      const result = await request<Admission>(`/api/v1/articles/${encodeURIComponent(articleId)}/processing/retry`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ failedTaskId }) });
      if (result.kind === 'not_eligible') localStorage.removeItem(retryFenceKey(failedTaskId));
      if (alive.current) setStatus(result.kind === 'admitted' ? 'Retry admitted. Admission does not mean processing succeeded.' : `Retry result: ${result.kind}.`);
    } catch (error) {
      if (alive.current) setStatus(error instanceof HttpError && error.status >= 400 && error.status < 500 && error.status !== 408
        ? `Retry request rejected: ${error.message}`
        : 'Could not confirm retry request. It may have started; check processing history before taking further action.');
    } finally { pending.current = false; if (alive.current) { setHistory(value => value ? { ...value, retryFailedTaskId: null } : null); setBusy(false); setRevision(value => value + 1); } }
  }
  async function retryScore(failedTaskId: string) {
    if (!online || !navigator.onLine || pending.current || retryFenced(failedTaskId)) return;
    // Persist before dispatch: a lost response or page close must not permit a duplicate.
    try { localStorage.setItem(retryFenceKey(failedTaskId), 'pending'); } catch { setStatus('Score retry unavailable: could not safely record the request.'); return; }
    pending.current = true; setBusy(true); setStatus('');
    try {
      const result = await request<{ result: 'ok' | 'not_eligible' }>(`/api/v1/articles/${encodeURIComponent(articleId)}/scores/retry`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ failedTaskId }) });
      if (result.result === 'not_eligible') localStorage.removeItem(retryFenceKey(failedTaskId));
      if (alive.current) setStatus(result.result === 'ok' ? 'Score retry admitted. Admission does not mean processing succeeded.' : 'Score retry not eligible; processing history may have changed.');
    } catch (error) {
      if (alive.current) setStatus(error instanceof HttpError && error.status >= 400 && error.status < 500 && error.status !== 408 ? `Score retry rejected: ${error.message}` : 'Could not confirm score retry. It may have started; check processing history before taking further action.');
    } finally { pending.current = false; if (alive.current) { setBusy(false); setRevision(value => value + 1); } }
  }
  const latest = history?.tasks.filter(task => !history.tasks.some(other => other.action === task.action && other.scoreTargetId === task.scoreTargetId && other.generation > task.generation)) ?? [];
  const summary = !online ? 'Offline' : pollError ? 'Status unavailable' : !history ? 'Loading status…' : latest.some(task => task.state === 'failed') ? 'Processing failed' : latest.some(task => ['needs_input', 'paused_budget', 'paused_auth'].includes(task.state)) ? 'Processing needs attention' : latest.some(task => ['queued', 'running', 'retry_wait', 'waiting_dependency'].includes(task.state)) ? 'Processing in progress' : latest.length ? 'Processing finished' : 'Not processed';
  return <section aria-label="Article processing"><h3>Article processing</h3>
    <div role="status" aria-live="polite"><p>{summary}</p>{status && <p>{status}</p>}</div>
    <details className="processing-logs"><summary>Processing controls and history</summary>
    <p>Prepare and classify this article. Processing may use configured external services. Long content may be classified and tagged using excerpts; the status does not identify which results used them. Previous failures are not retried by this action.</p>
    <button disabled={!online || busy || history?.eligibility !== 'eligible'} onClick={() => void submit()}>{busy ? 'Starting…' : 'Process article'}</button>
    {history?.retryFailedTaskId && <><p>Retrying starts a new preparation attempt. A new AI request may send article content to configured external services. The previous attempt may already have sent content.</p><button disabled={!online || busy || retryFenced(history.retryFailedTaskId)} onClick={() => void retry()}>Retry failed preparation</button>{retryFenced(history.retryFailedTaskId) && <span> Retry locked until a newer attempt appears in processing history.</span>}</>}
    {pipelineCandidate && <><p>Retrying the failed pipeline may send article content to configured external services in fresh provider requests. Previous attempts may already have sent content. The server checks eligibility.</p><button disabled={!online || busy || retryFenced(pipelineCandidate.id)} onClick={() => void retryPipeline()}>Retry failed pipeline</button>{retryFenced(pipelineCandidate.id) && <span> Retry locked until a newer attempt appears in processing history.</span>}</>}
    {!online && <p>Offline. Processing and status updates are unavailable.</p>}
    {history?.eligibility === 'ineligible' && <p>First-time processing requires an article or video with a URL.</p>}
    {history?.eligibility === 'unavailable' && <p>Manual processing is unavailable on this server.</p>}
    {history?.eligibility === 'already_started' && <p>Processing has already started or content exists. This action cannot retry previous failures.</p>}
    {history?.tasks.some(task => task.action === 'scores' && task.state === 'failed' && task.scoreTargetId && !history.tasks.some(other => other.action === 'scores' && other.scoreTargetId === task.scoreTargetId && other.generation > task.generation)) && <p>Retrying a failed score may start a new AI request and send article content to external services. The previous attempt may already have sent content. Eligibility is checked by the server.</p>}
    <div>{history && history.tasks.length > 0 && <ul>{history.tasks.map(task => <li key={task.id}>{task.action}: {task.state}{task.errorCode && ` · ${task.errorCode}`} · generation {task.generation}{task.scoreTargetId && ` · score ${scores.find(score => score.id === task.scoreTargetId)?.name.trim() || 'Unknown score'}`}{task.action === 'scores' && task.state === 'failed' && task.scoreTargetId && !history.tasks.some(other => other.action === 'scores' && other.scoreTargetId === task.scoreTargetId && other.generation > task.generation) && <> <button disabled={!online || busy || retryFenced(task.id)} onClick={() => void retryScore(task.id)}>Retry failed score</button>{retryFenced(task.id) && <span> Retry locked: admission could not yet be reconciled. A newer attempt must appear in processing history before another retry is safe.</span>}</>}</li>)}</ul>}</div>
    <p>Execution logs are unavailable.</p></details>
  </section>;
}
