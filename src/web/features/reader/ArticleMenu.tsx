import { useRef, useState } from 'react';
import { HttpError, mutation, request, safeLink, type Article, type KarakeepState } from '../../lib/api';
import { useConfirm } from '../../lib/confirm';
import { BookmarkIcon, ExternalLinkIcon, MailCheckIcon, SendIcon, SparklesIcon, StarIcon, ThumbDownIcon, ThumbUpIcon } from '../../lib/icons';
import { MenuButton, type MenuEntry } from '../../lib/MenuButton';
import type { ArticleVote } from '../preferences/VoteChips';

export const readingListTitle: Record<KarakeepState, string> = { none: 'Zur Leseliste hinzufügen', pending: 'Wird in der Leseliste gespeichert…', saved: 'In der Leseliste gespeichert', uncertain: 'Leseliste: Ergebnis unklar – bitte in Karakeep nachsehen' };
export const removeReadingListTitle = 'Aus der Leseliste entfernen';
export type ReadingListAction = { state: KarakeepState; canSave: boolean; busy: boolean; hint?: string; onSave(article: Article): void; onRemove?(article: Article): void };

type Props = {
  article: Article; online: boolean; busy: boolean;
  /** Narrow screens: favourite, mail and the reading list lead the menu, the row has no room for them. */
  withRowActions: boolean;
  onFavorite(article: Article): void; onMail(article: Article): void;
  readingList?: ReadingListAction;
  /** Outcome of an action, shown below the row. */
  onNotice(text: string): void;
  /** The article's vote or a summary request changed what its detail shows. */
  onChanged(): void;
  className?: string;
};

/** Answer text of a recalculation request: why nothing was queued. */
function rejected(e: unknown, unavailable: string): string {
  if (e instanceof HttpError && e.status === 503) return unavailable;
  if (e instanceof HttpError && e.status >= 400 && e.status < 500) return `Abgelehnt: ${e.message}`;
  return 'Nicht bestätigt. Die Anfrage kam eventuell an; prüfe den Verlauf, bevor du sie wiederholst.';
}

/**
 * "Weitere Aktionen" of one article, available on the collapsed row: (narrow screens: favourite, mail, reading list,) request a
 * summary, open the original, thumbs up/down for the article; after a separator the recalculations. The article's vote
 * is read when the menu opens.
 */
export function ArticleMenu({ article, online, busy, withRowActions, onFavorite, onMail, readingList, onNotice, onChanged, className }: Props) {
  const confirm = useConfirm();
  const [vote, setVote] = useState<ArticleVote | undefined>(undefined);
  const [working, setWorking] = useState(false);
  const pending = useRef(false);
  const path = `/api/v1/articles/${encodeURIComponent(article.id)}`;
  const link = safeLink(article.url);
  const disabled = !online || busy;

  function loadVote() {
    if (!online) return;
    request<{ articleVote: ArticleVote }>(`${path}/feedback`).then(result => setVote(result.articleVote ?? null)).catch(() => setVote(undefined));
  }
  async function act(work: () => Promise<string>, failure: (e: unknown) => string) {
    if (!online || pending.current) return;
    pending.current = true; setWorking(true);
    try { onNotice(await work()); }
    catch (e) { onNotice(failure(e)); }
    finally { pending.current = false; setWorking(false); }
  }
  const voteArticle = (value: 1 | -1) => act(async () => {
    const remove = vote?.value === value;
    const next = await request<{ articleVote: ArticleVote }>(`${path}/vote`, remove ? mutation('DELETE', {}) : mutation('PUT', { value }));
    setVote(next.articleVote ?? null);
    onChanged();
    return remove ? 'Artikel-Stimme entfernt.' : `Gespeichert: Artikel ${value === 1 ? 'gefällt' : 'gefällt nicht'}.`;
  }, e => e instanceof HttpError && e.status === 400 ? `Stimme abgelehnt: ${e.message}` : 'Stimme nicht bestätigt. Bitte prüfen.');
  const recalculate = (kind: 'category' | 'tags' | 'reevaluations') => act(async () => {
    if (kind === 'reevaluations') {
      const result = await request<{ tasks: unknown[] }>(`${path}/reevaluations`, mutation('POST', {}));
      return result.tasks.length ? `${result.tasks.length === 1 ? 'Eine Bewertung wird' : `${result.tasks.length} Bewertungen werden`} neu berechnet. Das Ergebnis erscheint, sobald es fertig ist.` : 'Keine aktiven Bewertungen; nichts zu berechnen.';
    }
    const result = await request<{ kind: string }>(`${path}/reclassify`, mutation('POST', { scope: kind }));
    return result.kind === 'admitted' ? `${kind === 'category' ? 'Die Kategorie wird' : 'Die Schlagwörter werden'} neu berechnet, danach die Bewertungen. Das Ergebnis erscheint, sobald es fertig ist.`
      : result.kind === 'needs_input' ? 'Nicht möglich: Der Artikeltext wurde noch nicht aufbereitet. Starte die Verarbeitung im Verlauf.' : `Nicht möglich (${result.kind}).`;
  }, e => rejected(e, 'Die KI-Verarbeitung ist auf diesem Server ausgeschaltet.'));
  const summarize = () => act(async () => {
    const send = (confirmRetry: boolean) => request(`${path}/summary`, mutation('POST', confirmRetry ? { confirmRetry: true } : {}));
    try { await send(false); }
    catch (e) {
      const kind = e instanceof HttpError && e.body && typeof e.body === 'object' ? (e.body as { kind?: string }).kind : undefined;
      if (kind !== 'confirmation_required') throw e;
      if (!await confirm({ title: 'Zusammenfassung erneut anfordern?', message: 'Die letzte Anforderung kam eventuell schon beim Anbieter an. Eine Wiederholung sendet den Artikel erneut und kann zusätzliche Kosten verursachen.', confirmLabel: 'Erneut anfordern' })) return 'Keine neue Zusammenfassung angefordert.';
      await send(true);
    }
    onChanged();
    return 'Zusammenfassung angefordert. Sie erscheint im Artikel, sobald sie fertig ist.';
  }, e => {
    const kind = e instanceof HttpError && e.body && typeof e.body === 'object' ? (e.body as { kind?: string }).kind : undefined;
    if (kind === 'content_missing') return 'Es gibt noch keinen gespeicherten Text, der zusammengefasst werden kann.';
    if (e instanceof HttpError && e.status === 503) return 'Zusammenfassungen sind auf diesem Server nicht verfügbar (KI-Verarbeitung aus).';
    return 'Anfrage nicht bestätigt. Bitte den Status prüfen, bevor du erneut anforderst.';
  });

  const cost = 'Sendet den Artikel erneut an die KI-Dienste';
  const items: MenuEntry[] = [];
  if (withRowActions) {
    items.push({ label: article.isFavorite ? 'Aus Favoriten entfernen' : 'Favorit', icon: <StarIcon filled={article.isFavorite} />, tone: article.isFavorite ? 'text-amber-600' : undefined, pressed: article.isFavorite, disabled, onSelect: () => onFavorite(article) });
    items.push(article.mailState === 'sent' ? { kind: 'note', label: 'Per Mail versendet', icon: <MailCheckIcon /> }
      : { label: article.mailState === 'selected' ? 'Für Mail vorgemerkt' : 'Für Mail vormerken', icon: <SendIcon />, tone: article.mailState === 'selected' ? 'text-brand-700' : undefined, pressed: article.mailState === 'selected', disabled, onSelect: () => onMail(article) });
    if (readingList) items.push(readingList.state === 'none'
      ? { label: readingListTitle.none, hint: readingList.hint, icon: <BookmarkIcon />, disabled: disabled || readingList.busy || !readingList.canSave, onSelect: () => readingList.onSave(article) }
      : readingList.onRemove
        ? { label: removeReadingListTitle, icon: <BookmarkIcon filled />, disabled: disabled || readingList.busy, onSelect: () => readingList.onRemove?.(article) }
        : { kind: 'note', label: readingListTitle[readingList.state], icon: <BookmarkIcon filled={readingList.state !== 'uncertain'} />, tone: readingList.state === 'uncertain' ? 'text-amber-700' : 'text-brand-700' });
    items.push({ kind: 'separator' });
  }
  items.push({ label: article.hasSummary ? 'Zusammenfassung neu anfordern' : 'Zusammenfassung anfordern', icon: <SparklesIcon />, disabled: !online || working, hint: article.hasSummary ? cost : undefined, onSelect: () => void summarize() });
  if (link) items.push({ kind: 'link', label: 'Externen Link öffnen', href: link, icon: <ExternalLinkIcon /> });
  items.push({ kind: 'row', label: 'Artikel bewerten', items: [
    { label: 'Artikel: gefällt mir', icon: <ThumbUpIcon filled={vote?.value === 1} />, pressed: vote?.value === 1, disabled: !online || working || vote === undefined, tone: 'text-emerald-700', onSelect: () => void voteArticle(1) },
    { label: 'Artikel: gefällt mir nicht', icon: <ThumbDownIcon filled={vote?.value === -1} />, pressed: vote?.value === -1, disabled: !online || working || vote === undefined, tone: 'text-red-700', onSelect: () => void voteArticle(-1) },
  ] });
  items.push({ kind: 'separator' });
  items.push({ label: 'Bewertungen neu berechnen', disabled: !online || working, hint: cost, onSelect: () => void recalculate('reevaluations') });
  items.push({ label: 'Kategorie neu berechnen', disabled: !online || working, hint: 'Danach auch die Bewertungen; die Schlagwörter bleiben', onSelect: () => void recalculate('category') });
  items.push({ label: 'Schlagwörter neu berechnen', disabled: !online || working, hint: 'Danach auch die Bewertungen; bestehende Schlagwörter bleiben', onSelect: () => void recalculate('tags') });

  return <MenuButton label="Weitere Aktionen" items={items} onOpen={loadVote} className={className} />;
}
