import { useRef, useState, type ReactNode } from 'react';
import { HttpError, mutation, request, safeLink, type Article } from '../../lib/api';
import type { ReadingListState } from '../../../shared/reading-list';
import { menuSeparator, type LayoutAction, type MenuItem } from '../../../shared/list-layout';
import { useConfirm } from '../../lib/confirm';
import { BookmarkIcon, ExternalLinkIcon, FolderIcon, MailIcon, MailOpenIcon, OutboxDoneIcon, OutboxIcon, RefreshIcon, SparklesIcon, StarIcon, TagIcon, ThumbDownIcon, ThumbUpIcon } from '../../lib/icons';
import { MenuButton, type MenuEntry } from '../../lib/MenuButton';
import type { ArticleVote } from '../preferences/VoteChips';

export const readingListTitle: Record<ReadingListState, string> = { none: 'Zur Leseliste hinzufügen', saved: 'In der Leseliste gespeichert' };
export const removeReadingListTitle = 'Aus der Leseliste entfernen';
export type ReadingListAction = { state: ReadingListState; busy: boolean; onSave(article: Article): void; onRemove(article: Article): void };

export type ArticleActionProps = {
  article: Article; online: boolean; busy: boolean;
  onRead(article: Article): void; onFavorite(article: Article): void; onOutbox(article: Article): void;
  readingList?: ReadingListAction;
  /** Outcome of an action, shown below the row. */
  onNotice(text: string): void;
  /** The article's vote or a summary request changed what its detail shows. */
  onChanged(): void;
};

/** Answer text of a recalculation request: why nothing was queued. */
function rejected(e: unknown, unavailable: string): string {
  if (e instanceof HttpError && e.status === 503) return unavailable;
  if (e instanceof HttpError && e.status >= 400 && e.status < 500) return `Abgelehnt: ${e.message}`;
  return 'Nicht bestätigt. Die Anfrage kam eventuell an; prüfe den Verlauf, bevor du sie wiederholst.';
}

// 44 px touch targets, 36 px with a pointer; focus uses the global :focus-visible outline.
export const actionClass = 'inline-flex size-11 shrink-0 items-center justify-center rounded-lg disabled:cursor-not-allowed disabled:opacity-50 sm:size-9';
const quiet = `${actionClass} hover:bg-slate-100 disabled:hover:bg-transparent`;

/**
 * Every action of one article, once: as a menu entry for "Weitere Aktionen" or as an icon button for the row, wherever the
 * list layout places it. The article's vote is read when the menu opens or, with thumbs in the row, right away.
 */
/** Name of the outbox action per state: marking, unmarking, marking again after pick-up. */
const outboxLabel = { none: 'Weitergeben', marked: 'Zum Weitergeben markiert – Markierung aufheben', done: 'Weitergegeben – erneut weitergeben' } as const;

export function useArticleActions({ article, online, busy, onRead, onFavorite, onOutbox, readingList, onNotice, onChanged }: ArticleActionProps, titleId: string) {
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
  const readLabel = article.isRead ? 'Gelesen – als ungelesen markieren' : 'Ungelesen – als gelesen markieren';
  const summaryLabel = article.hasSummary ? 'Zusammenfassung neu anfordern' : 'Zusammenfassung anfordern';
  const recalculations = {
    reevaluate: { label: 'Bewertungen neu berechnen', hint: cost, icon: <RefreshIcon />, run: () => void recalculate('reevaluations') },
    recategorize: { label: 'Kategorie neu berechnen', hint: 'Danach auch die Bewertungen; die Schlagwörter bleiben', icon: <FolderIcon />, run: () => void recalculate('category') },
    retag: { label: 'Schlagwörter neu berechnen', hint: 'Danach auch die Bewertungen; bestehende Schlagwörter bleiben', icon: <TagIcon />, run: () => void recalculate('tags') },
  } as const;

  /** The action as an entry of "Weitere Aktionen" (always icon and name, details only as tooltip); null when it does not apply to this article. */
  function entry(id: LayoutAction): MenuEntry | null {
    switch (id) {
      case 'read': return { label: article.isRead ? 'Als ungelesen markieren' : 'Als gelesen markieren', icon: article.isRead ? <MailOpenIcon /> : <MailIcon />, disabled, onSelect: () => onRead(article) };
      case 'favorite': return { label: article.isFavorite ? 'Aus Favoriten entfernen' : 'Favorit', icon: <StarIcon filled={article.isFavorite} />, tone: article.isFavorite ? 'text-amber-600' : undefined, pressed: article.isFavorite, disabled, onSelect: () => onFavorite(article) };
      case 'outbox': return { label: outboxLabel[article.outboxState], icon: article.outboxState === 'done' ? <OutboxDoneIcon /> : <OutboxIcon />,
        tone: article.outboxState === 'marked' ? 'text-brand-700' : undefined, pressed: article.outboxState === 'marked', disabled, onSelect: () => onOutbox(article) };
      case 'bookmark': return !readingList ? null : readingList.state === 'none'
        ? { label: readingListTitle.none, icon: <BookmarkIcon />, disabled: disabled || readingList.busy, onSelect: () => readingList.onSave(article) }
        : { label: removeReadingListTitle, icon: <BookmarkIcon filled />, disabled: disabled || readingList.busy, onSelect: () => readingList.onRemove(article) };
      case 'summarize': return { label: summaryLabel, icon: <SparklesIcon />, disabled: !online || working, tooltip: article.hasSummary ? cost : undefined, onSelect: () => void summarize() };
      case 'original': return link ? { kind: 'link', label: 'Externen Link öffnen', href: link, icon: <ExternalLinkIcon /> } : null;
      case 'vote': return { kind: 'row', label: 'Artikel bewerten', items: [
        { label: 'Artikel: gefällt mir', icon: <ThumbUpIcon filled={vote?.value === 1} />, pressed: vote?.value === 1, disabled: !online || working || vote === undefined, tone: 'text-emerald-700', onSelect: () => void voteArticle(1) },
        { label: 'Artikel: gefällt mir nicht', icon: <ThumbDownIcon filled={vote?.value === -1} />, pressed: vote?.value === -1, disabled: !online || working || vote === undefined, tone: 'text-red-700', onSelect: () => void voteArticle(-1) },
      ] };
      default: { const r = recalculations[id]; return { label: r.label, icon: r.icon, disabled: !online || working, tooltip: r.hint, onSelect: r.run }; }
    }
  }

  /** The action as an icon button in the row (name and tooltip; the article title describes it); null when it does not apply. */
  function button(id: LayoutAction): ReactNode {
    const plain = (key: string, label: string, icon: ReactNode, onClick: () => void, options: { pressed?: boolean; tone?: string; title?: string; off?: boolean } = {}) =>
      <button key={key} type="button" aria-label={label} aria-describedby={titleId} {...options.pressed !== undefined ? { 'aria-pressed': options.pressed } : {}} title={options.title ?? label}
        disabled={options.off ?? disabled} onClick={onClick} className={`${quiet} ${options.tone ?? 'text-slate-500'}`}>{icon}</button>;
    switch (id) {
      case 'read': return plain('read', 'Als gelesen markieren', article.isRead ? <MailOpenIcon /> : <MailIcon />, () => onRead(article), { pressed: article.isRead, title: readLabel, tone: article.isRead ? 'text-slate-500' : 'text-orange-600' });
      case 'favorite': return plain('favorite', 'Favorit', <StarIcon filled={article.isFavorite} />, () => onFavorite(article), { pressed: article.isFavorite, title: article.isFavorite ? 'Aus Favoriten entfernen' : 'Zu Favoriten hinzufügen', tone: article.isFavorite ? 'text-amber-600' : 'text-slate-500' });
      case 'outbox': return <button key="outbox" type="button" aria-label="Weitergeben" aria-describedby={titleId} aria-pressed={article.outboxState === 'marked'} disabled={disabled} onClick={() => onOutbox(article)}
        title={outboxLabel[article.outboxState]}
        className={article.outboxState === 'marked' ? `${actionClass} bg-primary text-white hover:bg-primary-hover` : `${quiet} text-slate-500`}>{article.outboxState === 'done' ? <OutboxDoneIcon /> : <OutboxIcon />}</button>;
      case 'bookmark': return !readingList ? null : readingList.state === 'none'
        ? plain('bookmark', readingListTitle.none, <BookmarkIcon />, () => readingList.onSave(article), { off: disabled || readingList.busy })
        : plain('bookmark', removeReadingListTitle, <BookmarkIcon filled />, () => readingList.onRemove(article), { off: disabled || readingList.busy, tone: 'text-brand-700' });
      case 'summarize': return plain('summarize', summaryLabel, <SparklesIcon />, () => void summarize(), { off: !online || working, tone: 'text-sky-700' });
      case 'original': return link ? <a key="original" href={link} target="_blank" rel="noopener noreferrer" aria-label="Externen Link öffnen" aria-describedby={titleId} title="Original öffnen (neuer Tab)" className={`${quiet} text-slate-500`}><ExternalLinkIcon /></a> : null;
      case 'vote': return <span key="vote" className="flex">
        {plain('up', 'Artikel: gefällt mir', <ThumbUpIcon filled={vote?.value === 1} />, () => void voteArticle(1), { pressed: vote?.value === 1, off: !online || working || vote === undefined, tone: 'text-emerald-700' })}
        {plain('down', 'Artikel: gefällt mir nicht', <ThumbDownIcon filled={vote?.value === -1} />, () => void voteArticle(-1), { pressed: vote?.value === -1, off: !online || working || vote === undefined, tone: 'text-red-700' })}
      </span>;
      default: { const r = recalculations[id]; return plain(id, r.label, r.icon, r.run, { off: !online || working, title: `${r.label} – ${r.hint}` }); }
    }
  }

  return { entry, button, loadVote };
}

/** "Weitere Aktionen": the layout's menu entries in order, separators where the layout puts them. Hidden when empty. */
export function ArticleMenu({ actions, items, className }: { actions: ReturnType<typeof useArticleActions>; items: MenuItem[]; className?: string }) {
  const entries: MenuEntry[] = [];
  for (const item of items) {
    if (item === menuSeparator) { if (entries.length && entries.at(-1)!.kind !== 'separator') entries.push({ kind: 'separator' }); continue; }
    const next = actions.entry(item);
    if (next) entries.push(next);
  }
  while (entries.at(-1)?.kind === 'separator') entries.pop();
  if (!entries.length) return null;
  return <MenuButton label="Weitere Aktionen" items={entries} onOpen={actions.loadVote} className={className} />;
}
