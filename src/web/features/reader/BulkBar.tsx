import { useState, type ReactNode } from 'react';
import { ActionBar } from '../../lib/ActionBar';
import { HttpError, mutation, request, type Article } from '../../lib/api';
import { useConfirm } from '../../lib/confirm';
import { message } from './data';
import { BookmarkIcon, MailIcon, MailOpenIcon, SendIcon, SparklesIcon, StarIcon, XIcon } from '../../lib/icons';
import type { ReadingListApi } from '../reading-list/useReadingList';

type Props = {
  /** The selected articles; `shown` counts all on screen. */
  articles: Article[]; shown: number; online: boolean; readingList: ReadingListApi;
  onSelectAll(): void; onSelectNone(): void;
  /** Leaves the selection mode. */
  onExit(): void;
  onPatch(id: string, patch: Partial<Article>): void;
  /** Confirmation for the list status line; the selection is cleared. */
  onDone(text: string): void;
  /** Unconfirmed outcome: the caller reloads the list. */
  onError(text: string): void;
};

/** Runs `task` for every item, at most four at a time; resolves the per-item outcomes in input order. */
async function each<T, R>(items: T[], task: (item: T) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      try { results[index] = { status: 'fulfilled', value: await task(items[index]!) }; }
      catch (reason) { results[index] = { status: 'rejected', reason }; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, items.length) }, worker));
  return results;
}
const count = (n: number) => n === 1 ? '1 Artikel' : `${n} Artikel`;

/**
 * The selection mode's bar at the bottom edge: select all or none of the shown articles, act on the selection, leave the mode.
 * Each action skips articles it does not apply to (already sent mail, summary present, no Karakeep URL).
 */
export function BulkBar({ articles, shown, online, readingList, onSelectAll, onSelectNone, onExit, onPatch, onDone, onError }: Props) {
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const allFavorite = articles.length > 0 && articles.every(item => item.isFavorite);
  const mailable = articles.filter(item => item.mailState !== 'sent');
  const allMail = mailable.length > 0 && mailable.every(item => item.mailState === 'selected');
  const toSave = articles.filter(item => readingList.canSave(item));
  const toSummarize = articles.filter(item => !item.hasSummary);

  async function run(work: () => Promise<string>, failure: string) {
    if (!online || busy) return;
    setBusy(true);
    try { onDone(await work()); }
    catch (e) { onError(`${failure}; die Liste wird neu geladen: ${message(e)}`); }
    finally { setBusy(false); }
  }
  const outcome = (done: number, failed: number, text: string) => {
    if (failed && !done) throw new Error(`${count(failed)} nicht bestätigt`);
    return `${count(done)} ${text}.${failed ? ` ${count(failed)} nicht bestätigt.` : ''}`;
  };

  const setRead = (isRead: boolean) => run(async () => {
    const ids = articles.filter(item => item.isRead !== isRead).map(item => item.id);
    if (ids.length) await request('/api/v1/articles/read-state', mutation('POST', { ids, isRead }));
    for (const id of ids) onPatch(id, { isRead });
    return `${count(ids.length)} als ${isRead ? 'gelesen' : 'ungelesen'} markiert.`;
  }, 'Gelesen-Status nicht bestätigt');
  const setFavorite = () => run(async () => {
    const isFavorite = !allFavorite;
    const targets = articles.filter(item => item.isFavorite !== isFavorite);
    const results = await each(targets, async item => {
      const updated = await request<Pick<Article, 'isFavorite'>>(`/api/v1/articles/${encodeURIComponent(item.id)}`, mutation('PATCH', { isFavorite }));
      onPatch(item.id, { isFavorite: updated.isFavorite });
    });
    return outcome(results.filter(r => r.status === 'fulfilled').length, results.filter(r => r.status === 'rejected').length, isFavorite ? 'zu Favoriten hinzugefügt' : 'aus Favoriten entfernt');
  }, 'Favoriten nicht bestätigt');
  const setMail = () => run(async () => {
    const selected = !allMail;
    const targets = mailable.filter(item => (item.mailState === 'selected') !== selected);
    const results = await each(targets, async item => {
      const updated = await request<Pick<Article, 'mailState'>>(`/api/v1/articles/${encodeURIComponent(item.id)}/mail-selection`, mutation('PUT', { selected }));
      onPatch(item.id, { mailState: updated.mailState });
    });
    return outcome(results.filter(r => r.status === 'fulfilled').length, results.filter(r => r.status === 'rejected').length, selected ? 'für Mail vorgemerkt' : 'aus der Mail-Auswahl entfernt');
  }, 'Mail-Auswahl nicht bestätigt');
  const saveToReadingList = () => run(async () => {
    const results = await each(toSave, item => readingList.save(item.id));
    const done = results.filter(r => r.status === 'fulfilled' && r.value).length;
    return outcome(done, toSave.length - done, readingList.backend === 'native' ? 'in der Leseliste gespeichert' : 'an Karakeep übergeben und als gelesen markiert');
  }, 'Leseliste nicht bestätigt');
  const summarize = async () => {
    if (!await confirm({ title: 'Zusammenfassungen anfordern?', message: `Für ${count(toSummarize.length)} eine Zusammenfassung anfordern?\n\nDie Texte werden an den konfigurierten KI-Anbieter gesendet; das kann Kosten verursachen.`, confirmLabel: 'Anfordern' })) return;
    void run(async () => {
      const results = await each(toSummarize, item => request(`/api/v1/articles/${encodeURIComponent(item.id)}/summary`, mutation('POST', {})));
      const reason = (r: PromiseSettledResult<unknown>) => r.status === 'rejected' && r.reason instanceof HttpError && r.reason.body && typeof r.reason.body === 'object' ? (r.reason.body as { kind?: string }).kind : undefined;
      if (results.some(r => r.status === 'rejected' && r.reason instanceof HttpError && r.reason.status === 503)) throw new Error('Zusammenfassungen sind auf diesem Server nicht verfügbar');
      const done = results.filter(r => r.status === 'fulfilled').length;
      const missing = results.filter(r => reason(r) === 'content_missing').length;
      const confirm = results.filter(r => reason(r) === 'confirmation_required').length;
      const other = results.length - done - missing - confirm;
      return [`${count(done)}: Zusammenfassung angefordert.`, missing && `${count(missing)} ohne gespeicherten Text.`, confirm && `${count(confirm)} brauchen eine Bestätigung im Artikel.`, other && `${count(other)} nicht bestätigt.`].filter(Boolean).join(' ');
    }, 'Zusammenfassungen nicht bestätigt');
  };

  const disabled = !online || busy || articles.length === 0;
  const all = articles.length === shown;
  const choose = 'inline-flex min-h-11 items-center rounded-lg px-2 text-sm font-medium text-brand-800 hover:bg-brand-50 disabled:opacity-50';
  return <ActionBar label="Aktionen für die Auswahl">
    <div className="mr-auto flex items-center gap-1">
      <p className="pr-1 text-sm font-medium whitespace-nowrap text-slate-800">{articles.length} ausgewählt</p>
      <button type="button" disabled={busy || all} onClick={onSelectAll} aria-label="Alle auswählen" className={choose}>Alle</button>
      <button type="button" disabled={busy || articles.length === 0} onClick={onSelectNone} aria-label="Keine auswählen" className={choose}>Keine</button>
    </div>
    <Action label="Gelesen" icon={<MailOpenIcon />} disabled={disabled} onClick={() => void setRead(true)} />
    <Action label="Ungelesen" icon={<MailIcon />} disabled={disabled} onClick={() => void setRead(false)} />
    <Action label={allFavorite ? 'Favorit entfernen' : 'Favorit'} icon={<StarIcon filled={allFavorite} />} disabled={disabled} onClick={() => void setFavorite()} />
    <Action label={allMail ? 'Mail entfernen' : 'Für Mail'} icon={<SendIcon />} disabled={disabled || mailable.length === 0} onClick={() => void setMail()} />
    {readingList.available && <Action label={`Zur Leseliste${toSave.length ? ` (${toSave.length})` : ''}`} icon={<BookmarkIcon />} disabled={disabled || toSave.length === 0} onClick={() => void saveToReadingList()} />}
    <Action label={`Zusammenfassen${toSummarize.length ? ` (${toSummarize.length})` : ''}`} icon={<SparklesIcon />} disabled={disabled || toSummarize.length === 0} onClick={() => void summarize()} />
    <Action label="Auswahl beenden" icon={<XIcon />} disabled={busy} onClick={onExit} />
  </ActionBar>;
}

function Action({ label, icon, disabled, onClick }: { label: string; icon: ReactNode; disabled: boolean; onClick(): void }) {
  return <button type="button" title={label} disabled={disabled} onClick={onClick}
    className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-surface px-2.5 text-sm font-medium text-brand-800 hover:bg-brand-50 disabled:opacity-50">
    {icon}<span className="sr-only lg:not-sr-only">{label}</span>
  </button>;
}
