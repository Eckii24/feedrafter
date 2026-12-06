import { useEffect, useRef, useState, type FormEvent } from 'react';
import { mutation, request } from './api';
import { readerBody, sortKeyOf, type ReaderDefaults, type ReaderRead } from './settings-logic';
import { field, input, NoteText, offlineNotice, primary, secondary, SettingHelp, useFocusRestore, type Note } from './settings-ui';

type Score = { id: string; name: string; active: boolean; deletedAt: string | null };
type Loaded = { reader: ReaderDefaults; halfLifeDays: number; scores: Score[] };
type ReaderForm = { read?: ReaderRead; sortKey?: string; direction?: ReaderDefaults['direction'] };

const reads: [ReaderRead, string][] = [['unread', 'Ungelesen'], ['all', 'Alle'], ['read', 'Gelesen'], ['favorites', '★ Favoriten']];
const message = (e: unknown) => e instanceof Error ? e.message : 'Anfrage fehlgeschlagen';

/**
 * Reader defaults (filter, sort, direction) and the vote half-life. Everything loads together; each
 * block saves on its own. A read that started before or during a save never replaces the saved value.
 */
export function GeneralSettings({ online, onHalfLifeSaved }: { online: boolean; onHalfLifeSaved: () => void }) {
  const [data, setData] = useState<Loaded | null>(null);
  const [form, setForm] = useState<ReaderForm>({});
  const [halfLifeDraft, setHalfLifeDraft] = useState<string | undefined>();
  const [error, setError] = useState('');
  const [notes, setNotes] = useState<{ reader?: Note; halfLife?: Note }>({});
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const saves = useRef(0);
  const readerSave = useRef<HTMLButtonElement>(null);
  const halfLifeSave = useRef<HTMLButtonElement>(null);
  const focus = useFocusRestore(busy);
  const ready = !!data && !error;
  const locked = !online || !navigator.onLine || busy || !ready;

  useEffect(() => {
    if (!online) return;
    let active = true;
    const generation = saves.current;
    // Odd generations mean a save is in flight; neither its concurrent nor older reads may update the form.
    const current = () => active && generation % 2 === 0 && generation === saves.current;
    Promise.all([
      request<ReaderDefaults>('/api/v1/settings/reader'),
      request<{ halfLifeDays: number }>('/api/v1/settings/preferences'),
      request<{ items: Score[] }>('/api/v1/scores'),
    ]).then(([reader, preferences, scores]) => {
      if (current()) { setData({ reader, halfLifeDays: preferences.halfLifeDays, scores: scores.items }); setError(''); }
    }).catch(e => { if (current()) setError(message(e)); });
    return () => { active = false; };
  }, [online, retry]);

  /** Runs one save with the focus and read guards; `send` throws on failure and applies the confirmed value on success. */
  async function write(event: FormEvent<HTMLFormElement>, block: 'reader' | 'halfLife', button: HTMLButtonElement | null, send: () => Promise<void>) {
    event.preventDefault();
    if (locked) return;
    saves.current++;
    focus.start(event.currentTarget);
    setBusy(true); setNotes(current => ({ ...current, [block]: undefined }));
    try { await send(); }
    catch (e) { setNotes(current => ({ ...current, [block]: { tone: 'error', text: message(e) } })); }
    finally { saves.current++; setBusy(false); focus.finish(button); }
  }

  const scores = (data?.scores ?? []).filter(score => score.active && !score.deletedAt);
  const saved = data?.reader;
  const sortOptions = ['date', 'title', ...scores.map(score => `score:${score.id}`)];
  const savedKey = saved ? sortKeyOf(saved) : 'date';
  const read = form.read ?? saved?.read ?? 'unread';
  const sortKey = form.sortKey ?? (sortOptions.includes(savedKey) ? savedKey : 'date');
  const direction = form.direction ?? saved?.direction ?? 'desc';
  const halfLife = halfLifeDraft ?? String(data?.halfLifeDays ?? '');

  return <div className="space-y-8">
    {!online && <p role="status" className={offlineNotice}>Offline. Einstellungen sind nicht änderbar.</p>}
    {error && <div className="flex flex-wrap items-center gap-3"><p role="alert" className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-800 ring-1 ring-red-200">{error}</p>
      {online && <button type="button" onClick={() => setRetry(r => r + 1)} className={secondary}>Erneut laden</button>}</div>}

    <section aria-labelledby="reader-defaults-heading" className="space-y-3">
      <div>
        <h2 id="reader-defaults-heading" className="text-lg font-semibold text-slate-900">Standardansicht der Artikelliste</h2>
        <p className="mt-1 text-sm text-slate-600">Diese Vorgaben gelten, wenn der Reader geöffnet oder neu geladen wird. Filter und Sortierung, die du direkt in der Liste änderst, bleiben nur bis zum nächsten Neuladen erhalten.</p>
      </div>
      <form className="space-y-4" onSubmit={event => void write(event, 'reader', readerSave.current, async () => {
        const stored = await request<ReaderDefaults>('/api/v1/settings/reader', mutation('PUT', readerBody(read, sortKey, direction)));
        setData(current => current && { ...current, reader: stored }); setForm({});
        setNotes(current => ({ ...current, reader: { tone: 'ok', text: 'Standardansicht gespeichert. Sie gilt ab dem nächsten Öffnen oder Neuladen des Readers.' } }));
      })}>
        <div className="grid gap-4 sm:grid-cols-3">
          <div className={field}>
            <SettingHelp topic="Standard-Filter" beside={<label htmlFor="reader-default-read">Standard-Filter</label>}>
              Legt fest, welche Artikel beim Öffnen angezeigt werden. „Favoriten“ zeigt alle markierten Artikel, unabhängig davon, ob sie gelesen wurden.
            </SettingHelp>
            <select id="reader-default-read" value={read} disabled={locked} onChange={event => setForm(current => ({ ...current, read: event.target.value as ReaderRead }))} className={input}>
              {reads.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </div>
          <div className={field}>
            <SettingHelp topic="Standard-Sortierung" beside={<label htmlFor="reader-default-sort">Standard-Sortierung</label>}>
              Sortiert die gesamte Trefferliste nach Datum, Titel oder einer aktiven Bewertung. Artikel ohne die gewählte Bewertung stehen am Ende.
            </SettingHelp>
            <select id="reader-default-sort" value={sortKey} disabled={locked} onChange={event => setForm(current => ({ ...current, sortKey: event.target.value }))} className={input}>
              <option value="date">Datum</option><option value="title">Titel</option>
              {scores.map(score => <option key={score.id} value={`score:${score.id}`}>Bewertung: {score.name}</option>)}
            </select>
          </div>
          <div className={field}>
            <SettingHelp topic="Richtung" beside={<label htmlFor="reader-default-direction">Richtung</label>}>
              Absteigend: neueste Artikel, Z–A oder höchste Werte zuerst. Aufsteigend kehrt die Reihenfolge um.
            </SettingHelp>
            <select id="reader-default-direction" value={direction} disabled={locked} onChange={event => setForm(current => ({ ...current, direction: event.target.value as ReaderDefaults['direction'] }))} className={input}>
              <option value="desc">Absteigend</option><option value="asc">Aufsteigend</option>
            </select>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button ref={readerSave} type="submit" disabled={locked} className={primary}>Standardansicht speichern</button>
          <NoteText note={notes.reader} />
        </div>
      </form>
    </section>

    <section aria-labelledby="half-life-heading" className="space-y-3">
      <div>
        <h2 id="half-life-heading" className="text-lg font-semibold text-slate-900">Gewichtung von Stimmen</h2>
        <p className="mt-1 text-sm text-slate-600">Stimmen verlieren mit der Zeit an Gewicht: nach der Halbwertszeit zählt eine Stimme nur noch halb. Das wirkt auf die Gewichte von Quellen und Schlagwörtern.</p>
      </div>
      <form className="flex flex-wrap items-end gap-3" onSubmit={event => void write(event, 'halfLife', halfLifeSave.current, async () => {
        const value = Number(halfLife);
        if (!halfLife.trim() || !Number.isFinite(value) || value <= 0) throw new Error('Die Halbwertszeit muss größer als null sein.');
        const result = await request<{ halfLifeDays: number }>('/api/v1/settings/preferences', mutation('PATCH', { halfLifeDays: value }));
        setData(current => current && { ...current, halfLifeDays: result.halfLifeDays }); setHalfLifeDraft(undefined); onHalfLifeSaved();
        setNotes(current => ({ ...current, halfLife: { tone: 'ok', text: 'Halbwertszeit gespeichert.' } }));
      })}>
        <div className={`${field} w-full sm:w-72`}>
          <SettingHelp topic="Halbwertszeit der Stimmen" beside={<label htmlFor="preference-half-life">Halbwertszeit der Stimmen (Tage)</label>}>
            Bei 90 Tagen zählt eine Stimme nach 90 Tagen halb und nach 180 Tagen zu einem Viertel. Ein kleinerer Wert gibt neueren Stimmen mehr Einfluss gegenüber älteren. Der manuelle Ausgleich nimmt nicht ab.
          </SettingHelp>
          <input id="preference-half-life" type="number" min="0" step="any" required value={halfLife} disabled={locked} onChange={event => setHalfLifeDraft(event.target.value)} className={input} />
        </div>
        <button ref={halfLifeSave} type="submit" disabled={locked} className={primary}>Halbwertszeit speichern</button>
        <div className="basis-full"><NoteText note={notes.halfLife} /></div>
      </form>
    </section>
  </div>;
}
