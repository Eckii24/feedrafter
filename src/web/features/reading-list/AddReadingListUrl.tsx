import { useState } from 'react';
import type { ReadingListApi } from './useReadingList';

export function AddReadingListUrl({ online, readingList, onSaved }: {
  online: boolean;
  readingList: Pick<ReadingListApi, 'addUrl'>;
  onSaved: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const enabled = online;

  return <div className="space-y-2">
    <button type="button" className="inline-flex min-h-11 w-full items-center gap-2 rounded-lg bg-primary px-3 text-sm font-semibold text-white hover:bg-primary-hover disabled:opacity-50 sm:min-h-9"
      aria-label="Link zur Leseliste hinzufügen" title="Link zur Leseliste hinzufügen" aria-expanded={open} aria-controls="reading-list-url-form" disabled={!enabled || busy} onClick={() => setOpen(value => !value)}>
      <span aria-hidden="true">＋</span>Hinzufügen
    </button>
    <form id="reading-list-url-form" hidden={!open} className="space-y-2 rounded-lg bg-surface p-3 ring-1 ring-slate-200" onSubmit={async event => {
      event.preventDefault();
      if (!enabled || busy || !url.trim()) return;
      setBusy(true); setError(''); setStatus('');
      try {
        await readingList.addUrl(url.trim());
        setUrl('');
        setStatus('Link in der Leseliste gespeichert.');
        onSaved();
      } catch (error) {
        setError(error instanceof Error ? error.message : 'Speichern nicht bestätigt.');
      } finally { setBusy(false); }
    }}>
      <label htmlFor="reading-list-url" className="block text-sm font-medium">Webadresse (URL)</label>
      <div className="flex flex-wrap gap-2">
        <input id="reading-list-url" type="url" required maxLength={4000} placeholder="https://…" value={url}
          disabled={!enabled || busy} aria-describedby="reading-list-url-hint" aria-invalid={!!error}
          className="min-h-11 min-w-0 flex-1 rounded-lg border border-slate-300 px-3" onChange={event => { setUrl(event.target.value); setError(''); setStatus(''); }} />
        <button type="submit" disabled={!enabled || busy} className="min-h-11 rounded-lg bg-primary px-3 text-sm font-medium text-white disabled:opacity-50 sm:min-h-9">Link speichern</button>
      </div>
      <p id="reading-list-url-hint" className="text-sm text-slate-600">Der Link bekommt ein Lesezeichen. Bei aktiver Verarbeitung werden Text, Aufbereitung und, wenn möglich, eine Zusammenfassung angefordert. Das kann Modellkosten verursachen.</p>
    </form>
    {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
    {status && <p role="status" className="text-sm text-slate-600">{status}</p>}
  </div>;
}
