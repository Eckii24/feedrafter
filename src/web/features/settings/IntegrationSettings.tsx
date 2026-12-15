import { useEffect, useState } from 'react';
import { mutation, request } from '../../lib/api';
import { useUnsavedChanges } from '../../lib/unsaved';
import { NoteText, primary, secondary, type Note } from './settings-ui';

type Mode = 'environment' | 'off' | 'settings';
type Integration = { mode: Mode; baseUrl: string | null; email?: string | null; secretSaved: boolean; active: boolean;
  environment: { configured: boolean; baseUrl: string | null; email?: string | null } };
type Status = { freshrss: Integration; karakeep: Integration; sealing: boolean; restarting: boolean };
type Draft = { mode: Mode; baseUrl: string; email: string; secret: string };
type Kind = 'freshrss' | 'karakeep';

const input = 'min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-surface px-3 text-sm text-slate-900 disabled:bg-slate-100';
const toDraft = (value: Integration): Draft => ({ mode: value.mode, baseUrl: value.baseUrl ?? value.environment.baseUrl ?? '', email: value.email ?? value.environment.email ?? '', secret: '' });
const meta: Record<Kind, { title: string; description: string; url: string; urlHint: string; secret: string }> = {
  freshrss: { title: 'FreshRSS', description: 'Quelle der Feeds (Google-Reader-API).', url: 'API-Adresse', urlHint: 'https://…/api/greader.php', secret: 'API-Passwort' },
  karakeep: { title: 'Karakeep', description: 'Spiegelung neuer Lesezeichen und einmalige Übernahme.', url: 'Adresse', urlHint: 'https://karakeep.example', secret: 'API-Token' },
};

/** Access to FreshRSS and Karakeep. Secrets are write-only; saving restarts the app and the worker within seconds. */
export function IntegrationSettings({ online }: { online: boolean }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState(false);
  const load = () => request<Status>('/api/v1/settings/integrations').then(value => { setStatus(value); setError(false); }).catch(() => setError(true));
  useEffect(() => { if (online) void load(); }, [online]);
  // While the processes restart, look again until the new access is in effect.
  useEffect(() => {
    if (!status?.restarting) return;
    const timer = setInterval(() => { void load(); }, 4000);
    return () => clearInterval(timer);
  }, [status?.restarting]);
  return <section aria-labelledby="integration-settings" className="space-y-4">
    <div>
      <h2 id="integration-settings" className="text-lg font-semibold">Integrationen</h2>
      <p className="mt-1 text-sm text-slate-600">Zugänge zu FreshRSS und Karakeep. „Aus Installation“ nutzt die Umgebungsvariablen des Servers. Passwörter und Tokens werden verschlüsselt gespeichert, sodass nur der Hintergrunddienst sie lesen kann, und nie wieder angezeigt; nach dem Speichern starten App und Hintergrunddienst neu (wenige Sekunden).</p>
    </div>
    {!status && <p className="text-sm text-slate-600">{error ? 'Integrationen konnten nicht geladen werden.' : online ? 'Integrationen werden geladen…' : 'Offline nicht verfügbar.'}</p>}
    {error && <button type="button" disabled={!online} onClick={() => void load()} className={secondary}>Erneut laden</button>}
    {status && !status.sealing && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">Der Hintergrunddienst hat noch keinen Schlüssel bereitgestellt. Neue Passwörter und Tokens lassen sich erst speichern, wenn er läuft.</p>}
    {status?.restarting && <p role="status" className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">Neue Zugänge gespeichert – App und Hintergrunddienst starten neu …</p>}
    {status && (['freshrss', 'karakeep'] as const).map(kind => <IntegrationForm key={kind} kind={kind} value={status[kind]} sealing={status.sealing} online={online} onSaved={setStatus} />)}
  </section>;
}

function IntegrationForm({ kind, value, sealing, online, onSaved }: { kind: Kind; value: Integration; sealing: boolean; online: boolean; onSaved(status: Status): void }) {
  const [draft, setDraft] = useState<Draft>(() => toDraft(value));
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<Note | null>(null);
  const base = toDraft(value);
  const changed = JSON.stringify(draft) !== JSON.stringify(base);
  useUnsavedChanges(changed);
  const m = meta[kind];
  const id = (name: string) => `${kind}-${name}`;
  const own = draft.mode === 'settings';
  const complete = !own || (draft.baseUrl.trim() !== '' && (kind === 'karakeep' || draft.email.trim() !== '') && (draft.secret !== '' ? sealing : value.secretSaved));
  async function save() {
    if (!online || saving || !changed || !complete) return;
    setSaving(true); setNote(null);
    const body = kind === 'freshrss'
      ? { mode: draft.mode, ...(own ? { baseUrl: draft.baseUrl.trim(), email: draft.email.trim() } : {}), ...(own && draft.secret ? { password: draft.secret } : {}) }
      : { mode: draft.mode, ...(own ? { baseUrl: draft.baseUrl.trim() } : {}), ...(own && draft.secret ? { token: draft.secret } : {}) };
    try {
      const next = await request<Status>(`/api/v1/settings/integrations/${kind}`, mutation('PUT', body));
      onSaved(next); setDraft(toDraft(next[kind]));
      setNote({ tone: 'ok', text: `${m.title}-Zugang gespeichert.` });
    } catch (error) { setNote({ tone: 'error', text: `Nicht gespeichert: ${error instanceof Error ? error.message : 'Fehler'}` }); }
    finally { setSaving(false); }
  }
  const disabled = !online || saving;
  const envText = value.environment.configured ? `eingerichtet${value.environment.baseUrl ? ` (${value.environment.baseUrl})` : ''}` : 'nicht eingerichtet';
  return <form aria-labelledby={id('heading')} className="max-w-3xl space-y-3 rounded-lg border border-slate-200 p-4" onSubmit={event => { event.preventDefault(); void save(); }}>
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h3 id={id('heading')} className="font-semibold">{m.title}</h3>
      <span className={`text-sm ${value.active ? 'text-green-700' : 'text-slate-500'}`}>{value.active ? 'aktiv' : 'inaktiv'}</span>
    </div>
    <p className="text-sm text-slate-600">{m.description}</p>
    <label className="flex flex-col gap-1 text-sm font-medium text-slate-700">Zugang
      <select value={draft.mode} disabled={disabled} onChange={event => { setDraft({ ...draft, mode: event.target.value as Mode }); setNote(null); }} className={`${input} sm:w-80`}>
        <option value="environment">Aus Installation – {envText}</option>
        <option value="settings">Eigener Zugang</option>
        <option value="off">Aus</option>
      </select>
    </label>
    {own && <div className="grid gap-3 sm:grid-cols-2">
      <label className="flex flex-col gap-1 text-sm font-medium text-slate-700 sm:col-span-2">{m.url}
        <input id={id('url')} type="url" required placeholder={m.urlHint} value={draft.baseUrl} disabled={disabled} autoComplete="off" onChange={event => setDraft({ ...draft, baseUrl: event.target.value })} className={input} /></label>
      {kind === 'freshrss' && <label className="flex flex-col gap-1 text-sm font-medium text-slate-700">Benutzer bzw. E-Mail
        <input type="text" required value={draft.email} disabled={disabled} autoComplete="off" onChange={event => setDraft({ ...draft, email: event.target.value })} className={input} /></label>}
      <label className="flex flex-col gap-1 text-sm font-medium text-slate-700">{m.secret}
        <input type="password" required={!value.secretSaved} value={draft.secret} disabled={disabled} autoComplete="new-password"
          placeholder={value.secretSaved ? 'gespeichert – leer lassen zum Behalten' : ''} onChange={event => setDraft({ ...draft, secret: event.target.value })} className={input} /></label>
    </div>}
    <div className="flex flex-wrap gap-2">
      <button type="submit" className={primary} disabled={disabled || !changed || !complete}>{m.title} speichern</button>
      {changed && <button type="button" className={secondary} disabled={saving} onClick={() => { setDraft(base); setNote(null); }}>Abbrechen</button>}
    </div>
    <NoteText note={note} />
  </form>;
}
