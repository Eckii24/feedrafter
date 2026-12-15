import { useEffect, useState } from 'react';
import { mutation, request } from '../../lib/api';
import type { FormattingThresholds } from '../../../shared/formatting';
import { SectionHeader, SettingHelp } from './settings-ui';
import { useUnsavedChanges } from '../../lib/unsaved';

type Settings = FormattingThresholds & { prompt: string; defaultPrompt: string; custom: boolean; defaults: FormattingThresholds };
type Draft = { prompt: string; kept: string; keptTranscript: string; added: string };

const percent = (share: number) => String(Math.round(share * 100));
const toDraft = (value: Settings): Draft => ({ prompt: value.prompt, kept: percent(value.kept), keptTranscript: percent(value.keptTranscript), added: percent(value.added) });
const field = 'min-h-11 w-24 rounded-lg border border-slate-300 bg-surface px-3 text-sm font-normal text-slate-900 disabled:bg-slate-100';

/** Instructions and faithfulness thresholds for formatting bookmarked articles; the worker reads them per request. */
export function FormattingSettings({ online }: { online: boolean }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const changed = !!settings && !!draft && JSON.stringify(draft) !== JSON.stringify(toDraft(settings));
  useUnsavedChanges(changed);
  useEffect(() => {
    if (!online) return;
    let active = true;
    request<Settings>('/api/v1/settings/formatting').then(value => { if (active) { setSettings(value); setDraft(toDraft(value)); } })
      .catch(() => { if (active) setStatus('Einstellungen der Aufbereitung konnten nicht geladen werden.'); });
    return () => { active = false; };
  }, [online]);
  const share = (text: string) => Number(text) / 100;
  const valid = !!draft && draft.prompt.trim() !== '' && [draft.kept, draft.keptTranscript].every(v => Number(v) >= 50 && Number(v) <= 100) && Number(draft.added) >= 0 && Number(draft.added) <= 50;
  async function save(body: { prompt: string | null; kept: number; keptTranscript: number; added: number }, done: string) {
    if (!online || busy) return;
    setBusy(true); setStatus('');
    try {
      const value = await request<Settings>('/api/v1/settings/formatting', mutation('PUT', body));
      setSettings(value); setDraft(toDraft(value)); setStatus(done);
    } catch (error) { setStatus(`Nicht gespeichert: ${error instanceof Error ? error.message : 'Fehler'}`); }
    finally { setBusy(false); }
  }
  const disabled = !online || !settings || busy;
  return <section aria-labelledby="formatting-settings-heading" className="space-y-3">
    <SectionHeader id="formatting-settings-heading" title="Aufbereitung" description="Gilt für die Aufbereitung von Artikeln mit Lesezeichen: Das Modell formatiert den Text als Markdown, ohne ihn inhaltlich zu ändern. Die Treue-Prüfung verwirft Antworten, die zu stark abweichen." />
    {draft && <form className="max-w-3xl space-y-4" onSubmit={e => { e.preventDefault(); if (valid) void save({ prompt: draft.prompt, kept: share(draft.kept), keptTranscript: share(draft.keptTranscript), added: share(draft.added) }, 'Einstellungen der Aufbereitung gespeichert.'); }}>
      <div className="flex flex-col gap-1 text-sm font-medium text-slate-700">
        <SettingHelp topic="Anweisungen der Aufbereitung" beside={<label htmlFor="formatting-prompt">Anweisungen</label>}>
          Wie der Text formatiert wird. Dass der Text Inhalt und keine Anweisung ist, wie Transkripte und Teile langer Texte behandelt werden und dass nur der formatierte Text zurückkommt, ergänzt die App selbst. Schon aufbereitete Texte bleiben unverändert.
        </SettingHelp>
        <textarea id="formatting-prompt" rows={8} maxLength={8000} required value={draft.prompt} disabled={disabled} onChange={e => setDraft({ ...draft, prompt: e.target.value })}
          className="w-full min-w-0 rounded-lg border border-slate-300 bg-surface px-3 py-2 text-sm font-normal text-slate-900 disabled:bg-slate-100" />
      </div>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-slate-700">Treue-Prüfung</legend>
        <div className="flex flex-wrap gap-4 text-sm text-slate-700">
          <label className="flex flex-col gap-1">Wörter behalten, mindestens (%)
            <input type="number" min={50} max={100} step={1} required value={draft.kept} disabled={disabled} onChange={e => setDraft({ ...draft, kept: e.target.value })} className={field} /></label>
          <label className="flex flex-col gap-1">bei Transkripten, mindestens (%)
            <input type="number" min={50} max={100} step={1} required value={draft.keptTranscript} disabled={disabled} onChange={e => setDraft({ ...draft, keptTranscript: e.target.value })} className={field} /></label>
          <label className="flex flex-col gap-1">neue Wörter, höchstens (%)
            <input type="number" min={0} max={50} step={1} required value={draft.added} disabled={disabled} onChange={e => setDraft({ ...draft, added: e.target.value })} className={field} /></label>
        </div>
        <p className="text-xs text-slate-500">Standard: {percent(settings!.defaults.kept)} %, {percent(settings!.defaults.keptTranscript)} % und {percent(settings!.defaults.added)} %. Strengere Werte verwerfen mehr Aufbereitungen (es gilt dann der Rohtext), lockerere lassen eher Kürzungen durch.</p>
      </fieldset>
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={disabled || !valid || !changed} className="min-h-11 rounded-lg border border-primary bg-primary px-4 text-sm font-semibold text-white disabled:opacity-40">Speichern</button>
        {changed && <button type="button" disabled={busy} onClick={() => settings && setDraft(toDraft(settings))} className="min-h-11 rounded-lg border border-slate-300 bg-surface px-4 text-sm font-medium text-slate-800 hover:bg-slate-50">Abbrechen</button>}
        <button type="button" disabled={disabled || (!settings!.custom && JSON.stringify(settings!.defaults) === JSON.stringify({ kept: settings!.kept, keptTranscript: settings!.keptTranscript, added: settings!.added }))}
          onClick={() => settings && void save({ prompt: null, ...settings.defaults }, 'Standard der Aufbereitung wiederhergestellt.')}
          className="min-h-11 rounded-lg border border-slate-300 bg-surface px-4 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50">Standard wiederherstellen</button>
      </div>
    </form>}
    <p role="status" aria-live="polite" className="text-sm text-slate-700">{status}</p>
  </section>;
}
