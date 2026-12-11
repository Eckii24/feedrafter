import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { Article } from '../../lib/api';
import { ArticleScores, type ListScoreResult } from './ArticleScores';
import { dateText } from '../../lib/format';
import type { Filters, OnFilter, ScoreOption } from './data';
import { BookmarkIcon, ChevronIcon, MailCheckIcon, MailIcon, MailOpenIcon, SendIcon, SparklesIcon, StarIcon } from '../../lib/icons';
import { ArticleMenu, readingListTitle, removeReadingListTitle, type ReadingListAction } from './ArticleMenu';
import { SourceIcon } from './SourceIcon';
import type { ScoreThresholds } from '../../../shared/grouping';
import { useWide } from './media';

type Props = {
  article: Article; expanded: boolean;
  /** Prefix for element IDs when the same article is shown more than once (grouped by tag). */
  domId?: string; online: boolean; busy: boolean; sourceName: string; sourceIcon: string | null; filters: Filters; onFilter: OnFilter;
  scores: ListScoreResult[] | undefined; scoresFailed: boolean; definitions: ScoreOption[]; thresholds: ScoreThresholds;
  onToggle(id: string): void; onRead(article: Article): void; onFavorite(article: Article): void; onMail(article: Article): void;
  /** Selection mode: a checkbox replaces the read toggle and a click on the row selects it instead of opening it. */
  selecting: boolean; selected: boolean; onSelect(article: Article, selected: boolean): void;
  /** The article's vote or a summary request (from the action menu) changed what its detail shows. */
  onChanged(article: Article): void;
  readingList?: ReadingListAction;
  /** The detail, rendered while expanded. Narrow screens hand it the row actions (favourite, mail, reading list) to show at its top. */
  children?: (actions: ReactNode) => ReactNode;
};

// 44 px touch targets, 36 px with a pointer; focus uses the global :focus-visible outline.
const action = 'inline-flex size-11 shrink-0 items-center justify-center rounded-lg disabled:cursor-not-allowed disabled:opacity-50 sm:size-9';
const quiet = `${action} hover:bg-slate-100 disabled:hover:bg-transparent`;

/** Filter chip: a separate button next to the title (never inside the expand button) that toggles one list filter. */
function FilterChip({ label, aria, pressed, disabled, tone, ring, onClick }: { label: string; aria: string; pressed: boolean; disabled: boolean; tone: string; ring: string; onClick(): void }) {
  return <button type="button" aria-label={aria} aria-pressed={pressed} title={pressed ? 'Filter entfernen' : aria} disabled={disabled} onClick={onClick}
    className="inline-flex min-h-11 max-w-full min-w-0 items-center rounded px-0.5 text-left disabled:opacity-70 sm:min-h-7">
    <span className={`min-w-0 wrap-anywhere rounded-md px-1.5 py-0.5 text-xs font-medium ${tone} ${pressed ? 'ring-2 ring-current' : `ring-1 ${ring}`}`}>{label}</span>
  </button>;
}

/** Height of the sticky app header: the row header counts as gone once it slides under it. */
const appHeader = 60;

/**
 * True while an expanded article is being read past its header: the header is above the viewport (under the app header)
 * and the article itself still on screen. Then the row actions float at the bottom edge.
 */
function useScrolledPast(active: boolean, header: RefObject<HTMLElement | null>, item: RefObject<HTMLElement | null>) {
  const [past, setPast] = useState(false);
  useEffect(() => {
    const top = header.current; const body = item.current;
    if (!active || !top || !body || typeof IntersectionObserver === 'undefined') { setPast(false); return; }
    let gone = false; let shown = true;
    const watchHeader = new IntersectionObserver(([entry]) => { if (entry) gone = !entry.isIntersecting && entry.boundingClientRect.top < appHeader; setPast(gone && shown); }, { rootMargin: `-${appHeader}px 0px 0px 0px` });
    const watchItem = new IntersectionObserver(([entry]) => { if (entry) shown = entry.isIntersecting; setPast(gone && shown); }, { rootMargin: `-${appHeader}px 0px -96px 0px` });
    watchHeader.observe(top); watchItem.observe(body);
    return () => { watchHeader.disconnect(); watchItem.disconnect(); setPast(false); };
  }, [active, header, item]);
  return past;
}

/** Small state icon for the compact meta line on narrow screens, where the action buttons sit in the detail. */
function Status({ label, tone, children }: { label: string; tone: string; children: ReactNode }) {
  return <span role="img" aria-label={label} className={`inline-flex shrink-0 [&_svg]:size-3.5 ${tone}`}>{children}</span>;
}

/**
 * One list row: the read toggle (a selection box in selection mode), the clickable title area (aria-expanded) and the
 * actions: favourite, mail and the reading list on wide screens, always the "Weitere Aktionen" menu. When expanded, the detail
 * follows below a divider; the accent stripe spans title and detail.
 * Narrow screens get a compact row: one plain meta line with state icons and scores as dots behind the title; favourite,
 * mail and the reading list sit in the menu and at the top of the detail, the filters live there and in the filter panel.
 * While an expanded article is scrolled past its header, its actions float at the bottom edge of the screen.
 */
export function ArticleRow({ article, domId = article.id, expanded, online, busy, sourceName, sourceIcon, filters, onFilter, scores, scoresFailed, definitions, thresholds, onToggle, onRead, onFavorite, onMail, selecting, selected, onSelect, onChanged, readingList, children }: Props) {
  const panelId = `article-panel-${domId}`;
  const titleId = `article-title-${domId}`;
  const title = article.title || 'Ohne Titel';
  const disabled = !online || busy;
  const sourceSelected = !!article.sourceId && filters.sources.includes(article.sourceId);
  const date = dateText(article.publishedAt || article.importedAt);
  const scoresUnavailable = !scores && (!online || scoresFailed);
  const wide = useWide();
  const header = useRef<HTMLDivElement>(null);
  const item = useRef<HTMLLIElement>(null);
  const floating = useScrolledPast(expanded, header, item);
  // Outcome of a menu action, shown below the row for a while.
  const [notice, setNotice] = useState('');
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 10000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  const menu = (className = '') => <ArticleMenu article={article} online={online} busy={busy} withRowActions={!wide} onFavorite={onFavorite} onMail={onMail} readingList={readingList}
    onNotice={setNotice} onChanged={() => onChanged(article)} className={className} />;
  const readButton = <button type="button" aria-label="Als gelesen markieren" aria-describedby={titleId} aria-pressed={article.isRead} disabled={disabled} onClick={() => onRead(article)}
    title={article.isRead ? 'Gelesen – als ungelesen markieren' : 'Ungelesen – als gelesen markieren'}
    className={`${quiet} ${article.isRead ? 'text-slate-500' : 'text-orange-600'}`}>
    {article.isRead ? <MailOpenIcon /> : <MailIcon />}
  </button>;
  const actions = <>
    <button type="button" aria-label="Favorit" aria-describedby={titleId} aria-pressed={article.isFavorite} disabled={disabled} onClick={() => onFavorite(article)}
      title={article.isFavorite ? 'Aus Favoriten entfernen' : 'Zu Favoriten hinzufügen'}
      className={`${quiet} ${article.isFavorite ? 'text-amber-600' : 'text-slate-500'}`}>
      <StarIcon filled={article.isFavorite} />
    </button>
    {article.mailState === 'sent'
      ? <span title="Versendet" className={`${action} text-slate-500`}><MailCheckIcon /><span className="sr-only">Versendet</span></span>
      : <button type="button" aria-label="Für Mail" aria-describedby={titleId} aria-pressed={article.mailState === 'selected'} disabled={disabled} onClick={() => onMail(article)}
          title={article.mailState === 'selected' ? 'Für Mail vorgemerkt – Auswahl aufheben' : 'Für Mail vormerken'}
          className={article.mailState === 'selected' ? `${action} bg-primary text-white hover:bg-primary-hover` : `${quiet} text-slate-500`}>
          <SendIcon />
        </button>}
    {readingList && (readingList.state === 'none'
      ? <button type="button" aria-label={readingListTitle.none} aria-describedby={titleId} disabled={disabled || readingList.busy || !readingList.canSave} onClick={() => readingList.onSave(article)}
          title={readingList.hint ?? readingListTitle.none} className={`${quiet} text-slate-500`}>
          <BookmarkIcon />
        </button>
      : readingList.onRemove
        ? <button type="button" aria-label={removeReadingListTitle} title={removeReadingListTitle} aria-describedby={titleId} disabled={disabled || readingList.busy}
            onClick={() => readingList.onRemove?.(article)} className={`${quiet} text-brand-700`}><BookmarkIcon filled /></button>
        : <span role="img" aria-label={readingListTitle[readingList.state]} title={readingListTitle[readingList.state]}
            className={`${action} ${readingList.state === 'saved' ? 'text-brand-700' : readingList.state === 'pending' ? 'animate-pulse text-brand-600' : 'text-amber-600'}`}>
            <BookmarkIcon filled={readingList.state !== 'uncertain'} />
          </span>)}
  </>;
  return <li className={`border-b border-l-4 border-b-slate-200 last:border-b-0 ${expanded ? 'border-l-brand-600 bg-brand-50/40' : selected ? 'border-l-brand-300 bg-brand-50/60' : 'border-l-transparent bg-surface'}`} ref={item} data-article-id={article.id}>
    <div ref={header} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start sm:items-center">
      {selecting
        ? <label title={selected ? 'Auswahl aufheben' : 'Auswählen'} className="flex w-11 cursor-pointer items-start justify-center self-stretch pt-3 sm:items-center sm:pt-0">
          <input type="checkbox" checked={selected} onChange={event => onSelect(article, event.target.checked)} aria-describedby={titleId}
            aria-label="Auswählen" className="size-5 cursor-pointer accent-brand-700" />
        </label>
        : <div className="flex w-11 items-start justify-center self-stretch pt-1 sm:w-12 sm:items-center sm:pt-0">{readButton}</div>}
      <div className="min-w-0 pt-2 sm:pr-4 sm:pb-2">
        {wide ? <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
          {article.sourceId ? <button type="button" aria-label={`Nach Quelle filtern: ${sourceName}`} aria-pressed={sourceSelected} title={sourceSelected ? 'Quellenfilter entfernen' : 'Nach dieser Quelle filtern'} disabled={!online}
            onClick={() => { if (article.sourceId) onFilter({ sources: [article.sourceId] }); }}
            className={`inline-flex min-h-7 min-w-0 items-center gap-1.5 rounded px-1 text-left font-medium text-brand-700 underline decoration-brand-200 underline-offset-2 hover:bg-brand-100 disabled:opacity-70 ${sourceSelected ? 'bg-brand-100' : ''}`}>
            <SourceIcon key={sourceIcon ?? ''} src={sourceIcon} /><span className="min-w-0 wrap-anywhere">{sourceName}</span>
          </button> : <span className="inline-flex min-h-7 items-center gap-1.5 font-medium"><SourceIcon src={null} />{sourceName}</span>}
          <span aria-hidden="true">·</span><span>{date}</span>
          {article.category && <FilterChip label={article.category.label} aria={`Nach Kategorie filtern: ${article.category.label}`} pressed={filters.categories.includes(article.category.id)} disabled={!online} tone="bg-brand-50 text-brand-800" ring="ring-brand-100" onClick={() => onFilter({ categories: [article.category!.id] })} />}
          {article.hasSummary && <FilterChip label="Zusammenfassung" aria="Nach Zusammenfassung filtern" pressed={filters.summary === 'with'} disabled={!online} tone="bg-sky-50 text-sky-800" ring="ring-sky-200" onClick={() => onFilter({ summary: 'with' })} />}
          {article.hasFeedback && <FilterChip label="Feedback" aria="Nach Feedback filtern" pressed={filters.feedback === 'with'} disabled={!online} tone="bg-emerald-50 text-emerald-900" ring="ring-emerald-200" onClick={() => onFilter({ feedback: 'with' })} />}
        </div> : <div className="flex min-w-0 items-center gap-1.5 text-xs text-slate-500">
          <SourceIcon key={sourceIcon ?? ''} src={sourceIcon} />
          <span className="min-w-0 truncate font-medium text-slate-600">{sourceName}</span>
          <span aria-hidden="true">·</span><span className="shrink-0">{date}</span>
          {article.category && <><span aria-hidden="true">·</span><span className="min-w-0 shrink-[3] truncate text-brand-800">{article.category.label}</span></>}
          <span className="ml-auto flex shrink-0 items-center gap-1 pl-1">
            {article.hasSummary && <Status label="Mit Zusammenfassung" tone="text-sky-700"><SparklesIcon /></Status>}
            {article.isFavorite && <Status label="Favorit" tone="text-amber-600"><StarIcon filled /></Status>}
            {article.mailState === 'selected' && <Status label="Für Mail vorgemerkt" tone="text-brand-700"><SendIcon /></Status>}
            {article.mailState === 'sent' && <Status label="Versendet" tone="text-slate-500"><MailCheckIcon /></Status>}
            {readingList && readingList.state !== 'none' && <Status label={readingListTitle[readingList.state]} tone={readingList.state === 'uncertain' ? 'text-amber-600' : 'text-brand-700'}><BookmarkIcon filled={readingList.state !== 'uncertain'} /></Status>}
          </span>
        </div>}
        <button type="button" {...selecting ? { 'aria-pressed': selected } : { 'aria-expanded': expanded, 'aria-controls': panelId }} onClick={() => selecting ? onSelect(article, !selected) : onToggle(article.id)}
          className="block min-h-11 w-full min-w-0 cursor-pointer pb-2 text-left sm:min-h-8 sm:pb-0">
          <span className={`mt-0.5 block break-words text-[0.98rem] leading-snug sm:mt-1 ${article.isRead ? 'font-normal text-slate-500' : 'font-semibold text-slate-900'}`}>
            <span id={titleId}>{title}</span>
            {!wide && <>{' '}<ArticleScores dots scores={scores} definitions={definitions} thresholds={thresholds} unavailable={scoresUnavailable} /></>}
          </span>
          {wide && <span className="mt-2 flex flex-wrap items-center gap-1.5">
            <ArticleScores scores={scores} definitions={definitions} thresholds={thresholds} unavailable={scoresUnavailable} />
          </span>}
        </button>
      </div>
      {/* Selection mode: the row only selects; its actions return afterwards. */}
      <div className="flex items-center gap-0.5 pt-1 pr-1 sm:pt-0 sm:pr-3">
        {!selecting && <>{wide && actions}{menu()}</>}
      </div>
    </div>
    {notice && <p role="status" className="mx-3 -mt-1 mb-2 rounded-md bg-slate-100 px-3 py-1.5 text-sm text-slate-700 sm:mr-5 sm:ml-12">{notice}</p>}
    {expanded && <section id={panelId} aria-labelledby={titleId} className="mr-3 ml-3 border-t border-slate-300 pb-3 sm:mr-5 sm:ml-12">
      {children?.(wide ? null : actions)}
    </section>}
    {floating && <div role="toolbar" aria-label="Aktionen für den geöffneten Artikel"
      className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-surface/95 pb-[env(safe-area-inset-bottom)] shadow-[0_-4px_12px_rgba(15,23,42,0.12)] backdrop-blur">
      <div className="mx-auto flex max-w-5xl items-center gap-0.5 px-3 py-2 sm:px-6">
        <button type="button" onClick={() => header.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })} title="Zum Anfang des Artikels"
          className="min-h-11 min-w-0 flex-1 truncate rounded-lg px-1 text-left text-sm font-medium text-slate-900 hover:bg-slate-100 sm:min-h-9">{title}</button>
        {readButton}{wide && actions}{menu()}
        <button type="button" aria-label="Artikel einklappen" title="Einklappen" onClick={() => { onToggle(article.id); header.current?.scrollIntoView({ block: 'nearest' }); }}
          className={`${quiet} text-slate-600`}><span className="-rotate-90"><ChevronIcon /></span></button>
      </div>
    </div>}
  </li>;
}
