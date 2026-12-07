import { useEffect, useRef, useState } from 'react';
import { HttpError, isAbort, mutation, request, type ScoreAdmission, type ScoreTask } from './api';

type Entry = { admission: ScoreAdmission; task?: ScoreTask; error?: string };

/** Explicit score-only reevaluation. Task states refresh on live updates (`token`), not on timers. */
export function ScoreReevaluation({ articleId, online, token }: { articleId: string; online: boolean; token: number }) {
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const taskIds = JSON.stringify(entries?.map(entry => entry.admission.taskId) ?? []);

  useEffect(() => {
    if (!online || !entries?.length) return;
    const controller = new AbortController();
    const admissions = new Map(entries.map(entry => [entry.admission.taskId, entry.admission]));
    for (const taskId of JSON.parse(taskIds) as string[]) {
      request<ScoreTask>(`/api/v1/processing-tasks/${encodeURIComponent(taskId)}`, { signal: controller.signal })
        .then(task => {
          const admission = admissions.get(taskId);
          if (!admission || task.id !== taskId || task.articleId !== articleId || task.action !== 'scores' || typeof task.state !== 'string' || task.generation !== admission.generation || (task.scoreTargetId !== null && task.scoreTargetId !== admission.scoreTargetId) || (task.errorCode !== null && typeof task.errorCode !== 'string')) throw new Error('Unexpected task response');
          setEntries(current => current?.map(entry => entry.admission.taskId === taskId ? { ...entry, task, error: undefined } : entry) ?? current);
        })
        .catch(e => {
          if (isAbort(e)) return;
          setEntries(current => current?.map(entry => entry.admission.taskId === taskId ? { ...entry, error: 'Status could not be confirmed.' } : entry) ?? current);
        });
    }
    return () => controller.abort();
  }, [articleId, online, token, taskIds]);

  async function submit() {
    if (!online || !navigator.onLine || pending.current) return;
    pending.current = true; setBusy(true); setEntries(null); setMessage('');
    try {
      const result = await request<{ tasks: ScoreAdmission[] }>(`/api/v1/articles/${encodeURIComponent(articleId)}/reevaluations`, mutation('POST', {}));
      if (!Array.isArray(result?.tasks) || !result.tasks.every(task => task && typeof task.taskId === 'string' && typeof task.scoreTargetId === 'string' && Number.isInteger(task.generation) && typeof task.state === 'string') || new Set(result.tasks.map(task => task.taskId)).size !== result.tasks.length) throw new Error('Unexpected admission response');
      if (!alive.current) return;
      setEntries(result.tasks.map(admission => ({ admission })));
      setMessage(result.tasks.length ? 'Anfrage angenommen. Der Status wird geprüft.' : 'Keine aktiven Bewertungen; es wurden keine Aufträge erstellt.');
    } catch (error) {
      if (!alive.current) return;
      setMessage(error instanceof HttpError && error.status >= 400 && error.status < 500 && error.status !== 408
        ? `Neubewertung abgelehnt: ${error.message}`
        : 'Neubewertung nicht bestätigt. Aufträge wurden eventuell erstellt, ihre IDs sind unbekannt. Eine neue Anfrage erzeugt neue Generationen und kann unfertige Aufträge ersetzen.');
    } finally {
      pending.current = false;
      if (alive.current) setBusy(false);
    }
  }

  return <section aria-label="Score reevaluation" className="space-y-2 text-sm text-slate-700">
    <h3 className="font-semibold text-slate-900">Bewertungen neu berechnen</h3>
    <p className="text-xs text-slate-500">Jede Anfrage erzeugt neue Generationen und kann unfertige Aufträge ersetzen. Die Ausführung braucht eine freigegebene KI-Konfiguration.</p>
    <button type="button" disabled={!online || busy} onClick={() => void submit()}
      className="inline-flex min-h-11 items-center justify-center rounded-lg border border-slate-300 bg-surface px-3 font-medium text-brand-800 hover:bg-brand-50 disabled:opacity-50">Neu bewerten</button>
    {!online && <p>Offline. Neubewertung und Statusabfrage sind nicht verfügbar.</p>}
    <div role="status" aria-live="polite">
      {message && <p>{message}</p>}
      {entries && entries.length > 0 && <ul className="space-y-1">{entries.map(({ admission, task, error }) => <li key={admission.taskId} className="break-words">
        Bewertung {task ? task.scoreTargetId ?? 'nicht verfügbar' : admission.scoreTargetId} · Generation {task?.generation ?? admission.generation} · {task ? `Zustand: ${task.state}` : 'Zustand: wird abgefragt'} · Fehlercode: {task ? task.errorCode ?? 'keiner' : 'unbekannt'}
        {task?.errorCode === 'configuration_required' && <> · KI-Konfiguration fehlt; Ausführung nicht möglich.</>}
        {error && <> · {error}{task && ' Letzter bestätigter Zustand wird angezeigt.'}</>}
      </li>)}</ul>}
    </div>
  </section>;
}
