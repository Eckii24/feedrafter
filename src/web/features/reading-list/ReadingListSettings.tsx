import { useState } from 'react';
import { mutation, request } from '../../lib/api';
import type { ReadingListConfig } from '../../../shared/reading-list';
import { NoteText, primary, secondary, type Note } from '../settings/settings-ui';
import type { ReadingListApi } from './useReadingList';
import { useUnsavedChanges } from '../../lib/unsaved';

export function ReadingListSettings({ online, readingList }: { online: boolean; readingList: Pick<ReadingListApi, 'config' | 'setConfig' | 'configError' | 'reloadConfig'> }) {
  const { config, setConfig, configError, reloadConfig } = readingList;
  const [draft, setDraft] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<Note | null>(null);
  const value = draft ?? config?.karakeepMirror ?? false;
  useUnsavedChanges(!!config && draft !== null && draft !== config.karakeepMirror);

  async function save() {
    if (!online || saving || !config || value === config.karakeepMirror) return;
    setSaving(true); setNote(null);
    try {
      setConfig(await request<ReadingListConfig>('/api/v1/reading-list', mutation('PUT', { karakeepMirror: value })));
      setDraft(null);
      setNote({ tone: 'ok', text: 'Leselisten-Einstellung gespeichert.' });
    } catch { setNote({ tone: 'error', text: 'Leselisten-Einstellung nicht bestätigt.' }); }
    finally { setSaving(false); }
  }

  return <section aria-labelledby="reading-list-settings">
    <h2 id="reading-list-settings" className="text-lg font-semibold">Leseliste</h2>
    <p className="mt-1 text-sm text-slate-600">Lesezeichen werden in Feedrafter gespeichert und markieren den Artikel nicht als gelesen. Optional wird jedes neue Lesezeichen zusätzlich in Karakeep angelegt; Entfernen löscht dort nichts.</p>
    {!config && <p className="mt-2 text-sm text-slate-600">{configError ? 'Leselisten-Einstellung konnte nicht geladen werden.' : online ? 'Leselisten-Einstellung wird geladen…' : 'Leselisten-Einstellung offline nicht verfügbar.'}</p>}
    {configError && <button type="button" disabled={!online} onClick={reloadConfig} className={secondary}>Leselisten-Einstellung erneut laden</button>}
    {config && <form className="mt-3 flex flex-wrap items-center gap-3" onSubmit={event => { event.preventDefault(); void save(); }}>
      <label className="inline-flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" className="size-4" checked={value} disabled={!online || saving} aria-describedby="karakeep-mirror-hint"
          onChange={event => { setDraft(event.target.checked); setNote(null); }} />
        Lesezeichen zusätzlich in Karakeep speichern
      </label>
      <button type="submit" className={primary} disabled={!online || saving || value === config.karakeepMirror}>Leseliste speichern</button>
      {!config.karakeepAvailable && <p id="karakeep-mirror-hint" className="w-full text-sm text-slate-600">Karakeep ist in dieser Installation nicht konfiguriert; die Einstellung wirkt erst, wenn es eingerichtet ist.</p>}
    </form>}
    <NoteText note={note} />
  </section>;
}
