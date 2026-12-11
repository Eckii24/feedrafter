import { useEffect, useRef, useState } from 'react';
import { HttpError, request, type Article, type KarakeepState } from '../../lib/api';

type Task = { id: string; articleId: string; state: string; outcome: string | null; nextStep: string | null };
type Entry = { taskId?: string; task?: Task; error?: string; invalid?: boolean };
const terminal = (state: string) => !['queued', 'running', 'paused_auth'].includes(state);

export function suitableKarakeepUrl(value: string | null): boolean {
  if (!value || value.length > 4000 || value !== value.trim() || value.includes('\\') || Array.from(value).some(c => c.charCodeAt(0) <= 32 || c.charCodeAt(0) === 127)) return false;
  try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) && !!url.hostname && !url.username && !url.password; } catch { return false; }
}

/**
 * Karakeep requests of every article touched in this session. The list row, the expanded article and bulk actions share it.
 * `onStarted` runs after the server accepted a request (it also marked the article read).
 */
export function useKarakeep(online: boolean, onStarted?: (id: string) => void) {
  const [available, setAvailable] = useState(false);
  const [entries, setEntries] = useState<Record<string, Entry>>({});
  const [submitting, setSubmitting] = useState<Record<string, boolean>>({});
  const pending = useRef(new Set<string>());
  const started = useRef(onStarted);
  started.current = onStarted;
  const activeTasks = JSON.stringify(Object.entries(entries).filter(([, value]) => value.taskId && (!value.task || !terminal(value.task.state))).map(([id, value]) => [id, value.taskId]));

  useEffect(() => {
    if (!online) return;
    let active = true;
    request<{ available: boolean }>('/api/v1/karakeep').then(result => { if (active) setAvailable(result.available === true); }).catch(() => { if (active) setAvailable(false); });
    return () => { active = false; };
  }, [online]);

  useEffect(() => {
    if (!online) return;
    let active = true;
    const timers = new Map<string, number>();
    const update = async (id: string, taskId: string) => {
      try {
        const task = await request<Task>(`/api/v1/processing-tasks/${encodeURIComponent(taskId)}`);
        if (!active) return;
        if (task.id !== taskId || task.articleId !== id) throw new Error('Unexpected task response');
        setEntries(current => ({ ...current, [id]: { ...current[id], task, error: undefined } }));
        if (terminal(task.state)) return;
      } catch {
        if (!active) return;
        setEntries(current => ({ ...current, [id]: { ...current[id], error: 'Status konnte nicht abgefragt werden; neuer Versuch, sobald du online bist.' } }));
      }
      if (active) timers.set(id, window.setTimeout(() => void update(id, taskId), 3000));
    };
    for (const [id, taskId] of JSON.parse(activeTasks) as [string, string][]) void update(id, taskId);
    return () => { active = false; for (const timer of timers.values()) window.clearTimeout(timer); };
  }, [activeTasks, online]);

  /** Resolves true when the server accepted (or reused) the request. */
  async function save(id: string): Promise<boolean> {
    if (!available || !online || !navigator.onLine || pending.current.has(id)) return false;
    pending.current.add(id); setSubmitting(current => ({ ...current, [id]: true }));
    try {
      const result = await request<{ taskId: string }>(`/api/v1/articles/${encodeURIComponent(id)}/karakeep`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      setEntries(current => ({ ...current, [id]: { ...current[id], taskId: result.taskId, error: undefined } }));
      started.current?.(id);
      return true;
    } catch (error) {
      if (error instanceof HttpError && error.status === 503) setAvailable(false);
      setEntries(current => ({ ...current, [id]: { ...current[id], invalid: error instanceof HttpError && error.status === 422, error: error instanceof HttpError && error.status === 503 ? 'Karakeep ist nicht erreichbar.' : error instanceof HttpError && error.status === 422 ? 'Der Artikel hat keine geeignete Original-URL.' : 'Anfrage nicht bestätigt. Bitte in Karakeep nachsehen; ein erneuter Klick nutzt den bestehenden Auftrag.' } }));
      return false;
    } finally { pending.current.delete(id); setSubmitting(current => ({ ...current, [id]: false })); }
  }

  /** This session's knowledge wins over the state the list was loaded with. */
  function stateOf(article: Pick<Article, 'id' | 'karakeepState'>): KarakeepState {
    const task = entries[article.id]?.task;
    if (task) return task.state === 'succeeded' ? 'saved' : terminal(task.state) ? 'uncertain' : 'pending';
    if (entries[article.id]?.taskId) return 'pending';
    return article.karakeepState ?? 'none';
  }
  /** Whether the save action applies: Karakeep is configured, the URL is suitable and nothing was requested yet. */
  function canSave(article: Pick<Article, 'id' | 'url' | 'karakeepState'>): boolean {
    return available && suitableKarakeepUrl(article.url) && !entries[article.id]?.invalid && stateOf(article) === 'none';
  }
  return { available, entries, submitting, save, stateOf, canSave };
}
export type KarakeepApi = ReturnType<typeof useKarakeep>;

/** Status line for the expanded article. */
export function karakeepStatus(state: KarakeepState, entry: Entry | undefined): string {
  const task = entry?.task;
  const text = task?.state === 'paused_auth' ? 'Karakeep-Anmeldung fehlgeschlagen. Token prüfen und den Worker neu starten; danach wird automatisch gespeichert.'
    : state === 'pending' ? 'Wird in Karakeep gespeichert…'
    : state === 'saved' ? task?.outcome === 'existing' ? 'Ist bereits in Karakeep.' : 'In Karakeep gespeichert.'
    : state === 'uncertain' ? task?.state === 'needs_input' || !task ? 'Ergebnis unklar. Bitte in Karakeep nachsehen; die Anfrage wird nicht automatisch wiederholt.' : 'Ergebnis nicht bestätigt. Bitte in Karakeep nachsehen.'
    : '';
  return `${text}${entry?.error ? ` ${entry.error}` : ''}`.trim();
}
