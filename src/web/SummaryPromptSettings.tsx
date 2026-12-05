import { useEffect, useState } from 'react';
import { request } from './api';

type Settings = { prompt: string; defaultPrompt: string };

/** Editable base prompt for explicitly requested summaries. Saved server-side, so it survives reloads. */
export function SummaryPromptSettings({ online }: { online: boolean }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [draft, setDraft] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!online) return;
    let active = true;
    request<Settings>('/api/v1/settings/summary').then(value => { if (active) { setSettings(value); setDraft(value.prompt); } })
      .catch(() => { if (active) setStatus('Basisprompt konnte nicht geladen werden.'); });
    return () => { active = false; };
  }, [online]);
  async function save(prompt: string) {
    if (!online || busy) return;
    setBusy(true); setStatus('');
    try {
      const value = await request<Settings>('/api/v1/settings/summary', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt }) });
      setSettings(value); setDraft(value.prompt); setStatus('Basisprompt gespeichert.');
    } catch (error) { setStatus(`Nicht gespeichert: ${error instanceof Error ? error.message : 'Fehler'}`); }
    finally { setBusy(false); }
  }
  return <form className="summary-settings" onSubmit={e => { e.preventDefault(); if (draft.trim()) void save(draft); }}>
    <p>Gilt für Zusammenfassungen, die du im Artikel ausdrücklich anforderst. Beim Import wird nichts zusammengefasst. Der Artikeltext wird dafür an den konfigurierten KI-Anbieter gesendet.</p>
    <label>Basisprompt<textarea rows={6} maxLength={8000} required value={draft} disabled={!online || !settings || busy} onChange={e => setDraft(e.target.value)} /></label>
    <div className="actions">
      <button type="submit" disabled={!online || !settings || busy || !draft.trim() || draft === settings.prompt}>Speichern</button>
      <button type="button" disabled={!online || !settings || busy || settings.prompt === settings.defaultPrompt} onClick={() => settings && void save(settings.defaultPrompt)}>Standard wiederherstellen</button>
    </div>
    <p role="status" aria-live="polite">{status}</p>
  </form>;
}
