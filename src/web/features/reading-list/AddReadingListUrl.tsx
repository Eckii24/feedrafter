import { useEffect, useRef, useState } from 'react';
import type { ReadingListApi } from './useReadingList';
import { Modal } from '../settings/settings-ui';

/** "+ Hinzufügen": a centred dialog for one link; saving bookmarks it and closes the dialog. */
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
  const opener = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!status) return;
    const timer = window.setTimeout(() => setStatus(''), 6000);
    return () => window.clearTimeout(timer);
  }, [status]);
  const close = () => { setOpen(false); setError(''); setUrl(''); requestAnimationFrame(() => opener.current?.focus({ preventScroll: true })); };

  return <div className="space-y-2">
    <button ref={opener} type="button" className="inline-flex min-h-11 w-full items-center gap-2 rounded-lg bg-primary px-3 text-sm font-semibold text-white hover:bg-primary-hover disabled:opacity-50 sm:min-h-9"
      aria-label="Link zur Leseliste hinzufügen" title="Link zur Leseliste hinzufügen" aria-haspopup="dialog" disabled={!online} onClick={() => { setStatus(''); setOpen(true); }}>
      <span aria-hidden="true">＋</span>Hinzufügen
    </button>
    {status && <p role="status" className="text-sm text-slate-600">{status}</p>}
    {open && <Modal title="Link hinzufügen" onClose={close}>
      <form className="space-y-3" onSubmit={async event => {
        event.preventDefault();
        if (!online || busy || !url.trim()) return;
        setBusy(true); setError('');
        try {
          await readingList.addUrl(url.trim());
          close();
          setStatus('Link in der Leseliste gespeichert.');
          onSaved();
        } catch (error) {
          setError(error instanceof Error ? error.message : 'Speichern nicht bestätigt.');
        } finally { setBusy(false); }
      }}>
        <label htmlFor="reading-list-url" className="block text-sm font-medium">Webadresse (URL)</label>
        <input id="reading-list-url" type="url" required maxLength={4000} placeholder="https://…" value={url} autoFocus
          disabled={!online || busy} aria-describedby="reading-list-url-hint" aria-invalid={!!error}
          className="min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-surface px-3" onChange={event => { setUrl(event.target.value); setError(''); }} />
        {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
        <p id="reading-list-url-hint" className="text-sm text-slate-600">Der Link bekommt ein Lesezeichen. Titel, Quelle und Symbol werden von der Seite übernommen; bei aktiver Verarbeitung werden Text, Aufbereitung und, wenn möglich, eine Zusammenfassung angefordert. Das kann Modellkosten verursachen.</p>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={close} className="min-h-11 rounded-lg border border-slate-300 bg-surface px-4 text-sm font-medium text-slate-800 hover:bg-slate-50 sm:min-h-9">Abbrechen</button>
          <button type="submit" disabled={!online || busy} className="min-h-11 rounded-lg bg-primary px-4 text-sm font-semibold text-white disabled:opacity-50 sm:min-h-9">Link speichern</button>
        </div>
      </form>
    </Modal>}
  </div>;
}
