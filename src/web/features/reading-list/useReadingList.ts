import { useEffect, useRef, useState } from 'react';
import { HttpError, mutation, request, type Article, type KarakeepState } from '../../lib/api';
import type { ReadingListBackend, ReadingListConfig } from '../../../shared/reading-list';

type Task = { id: string; articleId: string; state: string; outcome: string | null; nextStep: string | null };
type Entry = { taskId?: string; task?: Task; error?: string; invalid?: boolean };
const terminal = (state: string) => !['queued', 'running', 'paused_auth'].includes(state);

export function suitableKarakeepUrl(value: string | null): boolean {
  if (!value || value.length > 4000 || value !== value.trim() || value.includes('\\') || Array.from(value).some(c => c.charCodeAt(0) <= 32 || c.charCodeAt(0) === 127)) return false;
  try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) && !!url.hostname && !url.username && !url.password; } catch { return false; }
}

/**
 * The list row, expanded detail and bulk bar share save status. Only Karakeep polls a task.
 */
export function useReadingList(online: boolean, onSaved: (id: string, backend: ReadingListBackend, saved: boolean) => void, onError: (message: string) => void) {
  const [config, updateConfig] = useState<ReadingListConfig | null>(null);
  const [configError, setConfigError] = useState(false);
  const [configRevision, setConfigRevision] = useState(0);
  const configVersion = useRef(0);
  // A GET started while saving must not replace the confirmed backend with an older one.
  const setConfig = (next: ReadingListConfig) => { configVersion.current++; updateConfig(next); setConfigError(false); };
  const backend = config?.backend;
  const available = backend === 'native' || !!config?.karakeepAvailable;
  const reloadConfig = () => setConfigRevision(n => n + 1);
  const [entries, setEntries] = useState<Record<string, Entry>>({});
  const [submitting, setSubmitting] = useState<Record<string, boolean>>({});
  const pending = useRef(new Set<string>());
  const activeTasks = JSON.stringify(Object.entries(entries).filter(([, value]) => value.taskId && (!value.task || !terminal(value.task.state))).map(([id, value]) => [id, value.taskId]));

  useEffect(() => {
    if (!online) return;
    const version = configVersion.current;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && version === configVersion.current;
    request<ReadingListConfig>('/api/v1/reading-list', { signal: controller.signal }).then(result => { if (current()) { updateConfig(result); setConfigError(false); } }).catch(() => { if (current()) setConfigError(true); });
    return () => controller.abort();
  }, [online, configRevision]);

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
  async function change(id: string, saved: boolean): Promise<boolean> {
    if (!backend || !available || !online || !navigator.onLine || pending.current.has(id)) return false;
    pending.current.add(id); setSubmitting(current => ({ ...current, [id]: true }));
    try {
      const result = await request<{ taskId?: string }>(`/api/v1/articles/${encodeURIComponent(id)}/reading-list`, saved ? mutation('POST', { backend }) : mutation('DELETE'));
      if (result.taskId) setEntries(current => ({ ...current, [id]: { ...current[id], taskId: result.taskId, error: undefined } }));
      onSaved(id, backend, saved);
      return true;
    } catch (error) {
      if (error instanceof HttpError && error.status === 409) {
        reloadConfig();
        onError('Die Leselisten-Einstellung hat sich geändert. Bitte versuche es erneut.');
      } else if (backend === 'native') {
        onError(saved ? 'Speichern in der Leseliste nicht bestätigt.' : 'Entfernen aus der Leseliste nicht bestätigt.');
      } else {
        if (error instanceof HttpError && error.status === 503) updateConfig(current => current && { ...current, karakeepAvailable: false });
        setEntries(current => ({ ...current, [id]: { ...current[id], invalid: error instanceof HttpError && error.status === 422, error: error instanceof HttpError && error.status === 503 ? 'Karakeep ist nicht erreichbar.' : error instanceof HttpError && error.status === 422 ? 'Der Artikel hat keine geeignete Original-URL.' : 'Anfrage nicht bestätigt. Bitte in Karakeep nachsehen; ein erneuter Klick nutzt den bestehenden Auftrag.' } }));
      }
      return false;
    } finally { pending.current.delete(id); setSubmitting(current => ({ ...current, [id]: false })); }
  }

  async function addUrl(url: string) {
    if (!backend || !available || !online || !navigator.onLine) throw new Error('Die Leseliste ist nicht verfügbar.');
    try {
      const result = await request<{ articleId: string; backend: ReadingListBackend; taskId?: string }>('/api/v1/reading-list/urls', mutation('POST', { backend, url }));
      if (result.taskId) setEntries(current => ({
        ...current, [result.articleId]: { ...current[result.articleId], taskId: result.taskId, error: undefined },
      }));
      return result.backend;
    } catch (error) {
      if (error instanceof HttpError) {
        if (error.status === 400) throw new Error('Gib eine gültige öffentliche HTTP- oder HTTPS-Adresse ohne Zugangsdaten ein.', { cause: error });
        if (error.status === 409) {
          reloadConfig();
          throw new Error('Die Leselisten-Einstellung hat sich geändert. Bitte versuche es erneut.', { cause: error });
        }
        if (error.status === 503) throw new Error('Karakeep ist nicht verfügbar.', { cause: error });
      }
      throw new Error('Speichern nicht bestätigt. Bitte versuche es erneut.', { cause: error });
    }
  }

  /** This session's knowledge wins over the state the list was loaded with. */
  function stateOf(article: Pick<Article, 'id' | 'karakeepState' | 'readingListState'>): KarakeepState {
    if (backend === 'native') return article.readingListState ?? 'none';
    const task = entries[article.id]?.task;
    if (task) return task.state === 'succeeded' ? 'saved' : terminal(task.state) ? 'uncertain' : 'pending';
    if (entries[article.id]?.taskId) return 'pending';
    return article.karakeepState ?? 'none';
  }
  function canSave(article: Pick<Article, 'id' | 'url' | 'karakeepState' | 'readingListState'>): boolean {
    return available && stateOf(article) === 'none' && (backend === 'native' || (suitableKarakeepUrl(article.url) && !entries[article.id]?.invalid));
  }
  return { config, setConfig, configError, reloadConfig, backend, available, entries, submitting, addUrl, save: (id: string) => change(id, true), remove: (id: string) => change(id, false), stateOf, canSave };
}
export type ReadingListApi = ReturnType<typeof useReadingList>;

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
