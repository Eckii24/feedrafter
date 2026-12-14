import { useEffect, useRef, useState } from 'react';
import { HttpError, mutation, request, type Article, type KarakeepState } from '../../lib/api';
import type { ReadingListConfig, ReadingListState } from '../../../shared/reading-list';

/**
 * Bookmarks shared by the list row, expanded detail and bulk bar. The Karakeep mirror runs on the server;
 * its state comes with the article.
 */
export function useReadingList(online: boolean, onSaved: (id: string, saved: boolean) => void, onError: (message: string) => void) {
  const [config, updateConfig] = useState<ReadingListConfig | null>(null);
  const [configError, setConfigError] = useState(false);
  const [configRevision, setConfigRevision] = useState(0);
  const configVersion = useRef(0);
  // A GET started while saving must not replace the confirmed setting with an older one.
  const setConfig = (next: ReadingListConfig) => { configVersion.current++; updateConfig(next); setConfigError(false); };
  const reloadConfig = () => setConfigRevision(n => n + 1);
  const [submitting, setSubmitting] = useState<Record<string, boolean>>({});
  const pending = useRef(new Set<string>());

  useEffect(() => {
    if (!online) return;
    const version = configVersion.current;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && version === configVersion.current;
    request<ReadingListConfig>('/api/v1/reading-list', { signal: controller.signal }).then(result => { if (current()) { updateConfig(result); setConfigError(false); } }).catch(() => { if (current()) setConfigError(true); });
    return () => controller.abort();
  }, [online, configRevision]);

  /** Resolves true when the server confirmed the change. */
  async function change(id: string, saved: boolean): Promise<boolean> {
    if (!online || !navigator.onLine || pending.current.has(id)) return false;
    pending.current.add(id); setSubmitting(current => ({ ...current, [id]: true }));
    try {
      await request(`/api/v1/articles/${encodeURIComponent(id)}/reading-list`, saved ? mutation('POST', {}) : mutation('DELETE'));
      onSaved(id, saved);
      return true;
    } catch {
      onError(saved ? 'Speichern in der Leseliste nicht bestätigt.' : 'Entfernen aus der Leseliste nicht bestätigt.');
      return false;
    } finally { pending.current.delete(id); setSubmitting(current => ({ ...current, [id]: false })); }
  }

  async function addUrl(url: string): Promise<void> {
    if (!online || !navigator.onLine) throw new Error('Die Leseliste ist offline nicht verfügbar.');
    try {
      await request<{ articleId: string }>('/api/v1/reading-list/urls', mutation('POST', { url }));
    } catch (error) {
      if (error instanceof HttpError && error.status === 400) throw new Error('Gib eine gültige öffentliche HTTP- oder HTTPS-Adresse ohne Zugangsdaten ein.', { cause: error });
      throw new Error('Speichern nicht bestätigt. Bitte versuche es erneut.', { cause: error });
    }
  }

  function stateOf(article: Pick<Article, 'readingListState'>): ReadingListState {
    return article.readingListState ?? 'none';
  }
  return { config, setConfig, configError, reloadConfig, submitting, addUrl, save: (id: string) => change(id, true), remove: (id: string) => change(id, false), stateOf, canSave: (article: Pick<Article, 'readingListState'>) => stateOf(article) === 'none' };
}
export type ReadingListApi = ReturnType<typeof useReadingList>;

/** Status line of the Karakeep mirror for a bookmarked article; empty when it has no mirror request. */
export function karakeepStatus(state: KarakeepState | undefined): string {
  return state === 'pending' ? 'Wird zusätzlich in Karakeep gespeichert…'
    : state === 'saved' ? 'Auch in Karakeep gespeichert.'
    : state === 'uncertain' ? 'Karakeep: Ergebnis unklar. Bitte dort nachsehen; die Anfrage wird nicht automatisch wiederholt.'
    : '';
}
