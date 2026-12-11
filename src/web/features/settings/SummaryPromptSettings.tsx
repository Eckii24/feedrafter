import { useEffect, useState } from 'react';
import { request } from '../../lib/api';
import { SectionHeader, SettingHelp } from './settings-ui';
import { useUnsavedChanges } from '../../lib/unsaved';

type Settings = { prompt: string; defaultPrompt: string };

/** Editable base prompt for explicitly requested summaries. Saved server-side, so it survives reloads. */
export function SummaryPromptSettings({ online }: { online: boolean }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [draft, setDraft] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  useUnsavedChanges(!!settings && draft !== settings.prompt);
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
  return <section aria-labelledby="summary-settings-heading" className="space-y-3">
    <SectionHeader id="summary-settings-heading" title="Zusammenfassung" description="Gilt für Zusammenfassungen, die du im Artikel oder per Auswahl anforderst, und für automatische ab einem Bewertungs-Score. Der Artikeltext wird dafür an den konfigurierten KI-Anbieter gesendet." />
  <form className="max-w-3xl space-y-4" onSubmit={e => { e.preventDefault(); if (draft.trim()) void save(draft); }}>
    <div className="flex flex-col gap-1 text-sm font-medium text-slate-700">
      <SettingHelp topic="Basisprompt" beside={<label htmlFor="summary-base-prompt">Basisprompt</label>}>
        Legt für künftige Anfragen fest, wie die KI zusammenfasst, etwa Sprache, Aufbau und Schwerpunkte. Gespeicherte Zusammenfassungen bleiben unverändert, bis du sie neu anforderst.
      </SettingHelp>
      <textarea id="summary-base-prompt" rows={8} maxLength={8000} required value={draft} disabled={!online || !settings || busy} onChange={e => setDraft(e.target.value)}
        className="w-full min-w-0 rounded-lg border border-slate-300 bg-surface px-3 py-2 text-sm font-normal text-slate-900 disabled:bg-slate-100" />
    </div>
    <div className="flex flex-wrap gap-2">
      <button type="submit" disabled={!online || !settings || busy || !draft.trim() || draft === settings.prompt}
        className="min-h-11 rounded-lg border border-primary bg-primary px-4 text-sm font-semibold text-white disabled:opacity-40">Speichern</button>
      <SettingHelp topic="Standard wiederherstellen" beside={<button type="button" disabled={!online || !settings || busy || settings.prompt === settings.defaultPrompt} onClick={() => settings && void save(settings.defaultPrompt)}
        className="min-h-11 rounded-lg border border-slate-300 bg-surface px-4 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50">Standard wiederherstellen</button>}>
        Speichert sofort den mitgelieferten Basisprompt und ersetzt deinen eigenen Text.
      </SettingHelp>
    </div>
    <p role="status" aria-live="polite" className="text-sm text-slate-700">{status}</p>
  </form>
  </section>;
}
