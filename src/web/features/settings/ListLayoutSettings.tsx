import { useEffect, useState } from 'react';
import { mutation, request } from '../../lib/api';
import { normalizeListLayout, sameListLayout, type ListLayout } from '../../../shared/list-layout';
import { LayoutEditor } from '../reader/LayoutEditor';
import { NoteText, primary, secondary, type Note } from './settings-ui';
import { useUnsavedChanges } from '../../lib/unsaved';

type Saved = { layout: ListLayout; custom: boolean };

/** The default row layout of every view that has none of its own. */
export function ListLayoutSettings({ online }: { online: boolean }) {
  const [saved, setSaved] = useState<Saved | null>(null);
  const [draft, setDraft] = useState<ListLayout | null>(null);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<Note | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!online) return;
    const controller = new AbortController();
    setFailed(false);
    request<Saved>('/api/v1/settings/list-layout', { signal: controller.signal })
      .then(result => setSaved({ layout: normalizeListLayout(result.layout), custom: result.custom })).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [online, version]);
  const value = draft ?? saved?.layout ?? null;
  const changed = !!saved && !!draft && !sameListLayout(normalizeListLayout(draft), saved.layout);
  useUnsavedChanges(changed);

  async function save(layout: ListLayout | null) {
    if (!online || saving) return;
    setSaving(true); setNote(null);
    try {
      const result = await request<Saved>('/api/v1/settings/list-layout', mutation('PUT', { layout }));
      setSaved({ layout: normalizeListLayout(result.layout), custom: result.custom }); setDraft(null);
      setNote({ tone: 'ok', text: layout ? 'Zeilenaufbau gespeichert.' : 'Eingebauter Zeilenaufbau wiederhergestellt.' });
    } catch { setNote({ tone: 'error', text: 'Zeilenaufbau nicht gespeichert.' }); }
    finally { setSaving(false); }
  }

  return <section aria-labelledby="list-layout-settings" className="space-y-3">
    <div>
      <h2 id="list-layout-settings" className="text-lg font-semibold">Listenansicht</h2>
      <p className="mt-1 text-sm text-slate-600">Was eine Artikelzeile zeigt und wo: Informationen in bis zu drei Zeilen, Aktionen links oder rechts davon, im Menü „Weitere Aktionen“ oder gar nicht, getrennt für Mobil und Desktop. Was Mobil nicht selbst festlegt, kommt vom Desktop. Gilt für alle Ansichten; eine Ansicht kann im Filterbereich einzelne Gruppen (Zeilen, Seiten, Menü) für sich ändern und erbt den Rest von hier.</p>
    </div>
    {!saved && <p className="text-sm text-slate-600">{failed ? 'Zeilenaufbau konnte nicht geladen werden.' : online ? 'Zeilenaufbau wird geladen…' : 'Zeilenaufbau offline nicht verfügbar.'}</p>}
    {failed && <button type="button" disabled={!online} onClick={() => setVersion(n => n + 1)} className={secondary}>Zeilenaufbau neu abrufen</button>}
    {value && <>
      <LayoutEditor value={value} onChange={next => { setDraft(next); setNote(null); }} disabled={!online || saving} />
      <div className="flex flex-wrap gap-2">
        <button type="button" className={primary} disabled={!online || saving || !changed} onClick={() => void save(draft && normalizeListLayout(draft))}>Zeilenaufbau speichern</button>
        {changed && <button type="button" className={secondary} disabled={saving} onClick={() => { setDraft(null); setNote(null); }}>Abbrechen</button>}
        {saved?.custom && <button type="button" className={secondary} disabled={!online || saving} onClick={() => void save(null)}>Eingebauten Aufbau wiederherstellen</button>}
      </div>
    </>}
    <NoteText note={note} />
  </section>;
}
