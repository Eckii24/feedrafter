import { useState } from 'react';
import type { ReadingListApi } from './useReadingList';

export function AddReadingListUrl({ online, readingList, onSaved }: {
  online: boolean;
  readingList: Pick<ReadingListApi, 'available' | 'addUrl'>;
  onSaved: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const enabled = online && readingList.available;

  return <div className="space-y-2">
    <button type="button" className="min-h-11 rounded-lg border border-slate-300 bg-surface px-3 font-medium disabled:opacity-50"
      aria-expanded={open} aria-controls="reading-list-url-form" disabled={!enabled || busy} onClick={() => setOpen(value => !value)}>
      Link zur Leseliste hinzufügen
    </button>
    <form id="reading-list-url-form" hidden={!open} className="space-y-2 rounded-lg bg-surface p-3" onSubmit={async event => {
      event.preventDefault();
      if (!enabled || busy || !url.trim()) return;
      setBusy(true); setError(''); setStatus('');
      try {
        const backend = await readingList.addUrl(url.trim());
        setUrl('');
        setStatus(backend === 'native' ? 'Link in der Leseliste gespeichert.' : 'Link aufgenommen. Speichern in Karakeep beauftragt.');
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
        <button type="submit" disabled={!enabled || busy} className="min-h-11 rounded-lg bg-primary px-3 font-medium text-white disabled:opacity-50">Link speichern</button>
      </div>
      <p id="reading-list-url-hint" className="text-sm text-slate-600">Die Adresse erscheint auch im Reader. Bei aktiver Verarbeitung werden der Inhalt aufbereitet und, wenn möglich, eine Zusammenfassung angefordert. Das kann Modellkosten verursachen.</p>
    </form>
    {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
    {status && <p role="status" className="text-sm text-slate-600">{status}</p>}
  </div>;
}
