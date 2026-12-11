import { useState } from 'react';
import { mutation, request } from '../../lib/api';
import type { ReadingListBackend, ReadingListConfig } from '../../../shared/reading-list';
import { field, input, NoteText, primary, secondary, type Note } from '../settings/settings-ui';
import type { ReadingListApi } from './useReadingList';
import { useUnsavedChanges } from '../../lib/unsaved';

export function ReadingListSettings({ online, readingList }: { online: boolean; readingList: Pick<ReadingListApi, 'config' | 'setConfig' | 'configError' | 'reloadConfig'> }) {
  const { config, setConfig, configError, reloadConfig } = readingList;
  const [draft, setDraft] = useState<ReadingListBackend | null>(null);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<Note | null>(null);
  const value = draft ?? config?.backend;
  useUnsavedChanges(!!config && draft !== null && draft !== config.backend);

  async function save() {
    if (!online || saving || !value || value === config?.backend) return;
    setSaving(true); setNote(null);
    try {
      setConfig(await request<ReadingListConfig>('/api/v1/reading-list', mutation('PUT', { backend: value })));
      setDraft(null);
      setNote({ tone: 'ok', text: 'Leselisten-Einstellung gespeichert.' });
    } catch { setNote({ tone: 'error', text: 'Leselisten-Einstellung nicht bestätigt.' }); }
    finally { setSaving(false); }
  }

  return <section aria-labelledby="reading-list-settings">
    <h2 id="reading-list-settings" className="text-lg font-semibold">Leseliste</h2>
    <p className="mt-1 text-sm text-slate-600">Die native Leseliste speichert Artikel in Feedrafter. Karakeep speichert den Link extern und markiert den Artikel als gelesen. Beim Wechsel bleiben beide Listen unverändert.</p>
    {!config && <p className="mt-2 text-sm text-slate-600">{configError ? 'Leselisten-Einstellung konnte nicht geladen werden.' : online ? 'Leselisten-Einstellung wird geladen…' : 'Leselisten-Einstellung offline nicht verfügbar.'}</p>}
    {configError && <button type="button" disabled={!online} onClick={reloadConfig} className={secondary}>Leselisten-Einstellung erneut laden</button>}
    {config && <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={event => { event.preventDefault(); void save(); }}>
      <label className={field}>Leselisten-Backend
        <select className={input} value={value} disabled={!online || saving} onChange={event => { setDraft(event.target.value as ReadingListBackend); setNote(null); }}>
          <option value="native">Nativ (Feedrafter)</option>
          <option value="karakeep">Karakeep{config.karakeepAvailable ? '' : ' (nicht verfügbar)'}</option>
        </select>
      </label>
      <button type="submit" className={primary} disabled={!online || saving || value === config.backend}>Leseliste speichern</button>
    </form>}
    <NoteText note={note} />
  </section>;
}
