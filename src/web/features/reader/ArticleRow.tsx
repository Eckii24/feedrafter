import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { Article } from '../../lib/api';
import { ArticleScores, type ListScoreResult } from './ArticleScores';
import { dateText, shortDateText, timeCostText } from '../../lib/format';
import type { Filters, OnFilter, ScoreOption } from './data';
import { BookmarkIcon, ChevronIcon, OutboxDoneIcon, OutboxIcon, SparklesIcon, StarIcon } from '../../lib/icons';
import { ArticleMenu, readingListTitle, useArticleActions, type ReadingListAction } from './ArticleMenu';
import { isScoreItem, scoreItem, type DeviceLayout, type LayoutAction, type LayoutInfo } from '../../../shared/list-layout';
import { SourceIcon } from './SourceIcon';
import type { ScoreThresholds } from '../../../shared/grouping';
import { useWide } from './media';

type Props = {
  article: Article; expanded: boolean;
  /** Prefix for element IDs when the same article is shown more than once (grouped by tag). */
  domId?: string; online: boolean; busy: boolean; sourceName: string; sourceIcon: string | null; filters: Filters; onFilter: OnFilter;
  scores: ListScoreResult[] | undefined; scoresFailed: boolean; definitions: ScoreOption[]; thresholds: ScoreThresholds;
  onToggle(id: string): void; onRead(article: Article): void; onFavorite(article: Article): void; onOutbox(article: Article): void;
  /** Selection mode: a checkbox replaces the read toggle and a click on the row selects it instead of opening it. */
  selecting: boolean; selected: boolean; onSelect(article: Article, selected: boolean): void;
  /** The article's vote or a summary request (from the action menu) changed what its detail shows. */
  onChanged(article: Article): void;
  readingList?: ReadingListAction;
  /** Row layout of this device (src/shared/list-layout.ts). */
  layout: DeviceLayout;
  /** Forces the wide or narrow rendering (the layout preview); by default the screen width decides. */
  wide?: boolean;
  /** The detail, rendered while expanded. It gets favourite, outbox and bookmark buttons to show at its top when the row has none of them. */
  children?: (actions: ReactNode) => ReactNode;
};

const quiet = 'inline-flex size-11 shrink-0 items-center justify-center rounded-lg hover:bg-slate-100 sm:size-9';
/** Actions the expanded detail repeats at its top when the row does not show them. */
const detailActions: LayoutAction[] = ['favorite', 'outbox', 'bookmark'];
/** Plain text items that get a "·" between them. */
const textInfos: LayoutInfo[] = ['source', 'date', 'duration', 'category'];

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
 * One list row, built from the device's layout: actions left of the information lines (the read toggle by default; a
 * selection box in selection mode), up to three lines of information with the title (the expand button) in one of them,
 * actions right of them and the "Weitere Aktionen" menu. Wide screens show filter chips; narrow ones a compact plain
 * meta line. Scores are badges with values (`scores`) or coloured dots (`scoreDots`). When expanded, the detail follows
 * below a divider; while it is scrolled past its header, the row's actions float at the bottom edge of the screen.
 */
export function ArticleRow({ article, domId = article.id, expanded, online, busy, sourceName, sourceIcon, filters, onFilter, scores, scoresFailed, definitions, thresholds, onToggle, onRead, onFavorite, onOutbox, selecting, selected, onSelect, onChanged, readingList, layout, wide: forcedWide, children }: Props) {
  const panelId = `article-panel-${domId}`;
  const titleId = `article-title-${domId}`;
  const title = article.title || 'Ohne Titel';
  const sourceSelected = !!article.sourceId && filters.sources.includes(article.sourceId);
  const date = dateText(article.publishedAt || article.importedAt);
  const scoresUnavailable = !scores && (!online || scoresFailed);
  const screenWide = useWide();
  const wide = forcedWide ?? screenWide;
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
  const actions = useArticleActions({ article, online, busy, onRead, onFavorite, onOutbox, readingList, onNotice: setNotice, onChanged: () => onChanged(article) }, titleId);
  const inRow = [...layout.left, ...layout.right];
  // Thumbs in the row show the stored vote right away; in the menu it is read when the menu opens.
  useEffect(() => { if (inRow.includes('vote')) actions.loadVote(); }, [inRow.includes('vote'), article.id, online]);
  const menu = (className = '') => <ArticleMenu actions={actions} items={layout.menu} className={className} />;
  const buttons = (ids: LayoutAction[]) => ids.map(id => actions.button(id));

  /** The single scores of a line (`score:<id>`) in its order; unknown or inactive ones skipped. */
  function singleScores(line: LayoutInfo[]): ScoreOption[] {
    return line.filter(isScoreItem).map(id => definitions.find(item => scoreItem(item.id) === id)).filter((item): item is ScoreOption => !!item);
  }
  const dotsOf = (shown: ScoreOption[]) => <ArticleScores dots scores={scores} definitions={shown} all={definitions} thresholds={thresholds} unavailable={scoresUnavailable} />;
  const badgesOf = (shown: ScoreOption[]) => <ArticleScores scores={scores} definitions={shown} all={definitions} thresholds={thresholds} unavailable={scoresUnavailable} />;
  function info(id: LayoutInfo, line: LayoutInfo[]): ReactNode {
    switch (id) {
      case 'title': {
        // Scores in the title's line belong to the expand button: dots right behind the title, badges below it. `scores`
        // are badges and `scoreDots` dots everywhere; single scores are badges on wide screens and dots on narrow ones.
        const all = line.includes('scores');
        const singles = all ? [] : singleScores(line);
        const dotted = line.includes('scoreDots') ? definitions : wide ? [] : singles;
        const badges = all ? definitions : wide ? singles : [];
        return <button key="title" type="button" {...selecting ? { 'aria-pressed': selected } : { 'aria-expanded': expanded, 'aria-controls': panelId }} onClick={() => selecting ? onSelect(article, !selected) : onToggle(article.id)}
          className="flex min-h-11 min-w-0 flex-1 basis-full cursor-pointer flex-col justify-center text-left sm:min-h-8">
          <span className={`mt-0.5 block break-words text-[0.98rem] leading-snug sm:mt-1 ${article.isRead ? 'font-normal text-slate-500' : 'font-semibold text-slate-900'}`}>
            <span id={titleId}>{title}</span>
            {dotted.length > 0 && <>{' '}{dotsOf(dotted)}</>}
          </span>
          {badges.length > 0 && <span className="mt-2 flex flex-wrap items-center gap-1.5">{badgesOf(badges)}</span>}
        </button>;
      }
      case 'scores':
        if (line.includes('title')) return null;
        return <span key="scores" className="flex flex-wrap items-center gap-1.5">{badgesOf(definitions)}</span>;
      case 'scoreDots':
        if (line.includes('title')) return null;
        return <span key="scoreDots" className="flex shrink-0 items-center">{dotsOf(definitions)}</span>;
      default: {
        // One score on its own (`score:<id>`); in the title's line it is shown with the title.
        if (!isScoreItem(id) || line.includes('title')) return null;
        const definition = definitions.find(item => scoreItem(item.id) === id);
        return definition ? <span key={id} className="flex items-center">{badgesOf([definition])}</span> : null;
      }
      case 'source':
        if (!wide) return <span key="source" className="inline-flex min-w-0 items-center gap-1.5 font-medium text-slate-600"><SourceIcon key={sourceIcon ?? ''} src={sourceIcon} /><span className="min-w-0 truncate">{sourceName}</span></span>;
        return article.sourceId ? <button key="source" type="button" aria-label={`Nach Quelle filtern: ${sourceName}`} aria-pressed={sourceSelected} title={sourceSelected ? 'Quellenfilter entfernen' : 'Nach dieser Quelle filtern'} disabled={!online}
          onClick={() => { if (article.sourceId) onFilter({ sources: [article.sourceId] }); }}
          className={`inline-flex min-h-7 min-w-0 items-center gap-1.5 rounded px-1 text-left font-medium text-brand-700 underline decoration-brand-200 underline-offset-2 hover:bg-brand-100 disabled:opacity-70 ${sourceSelected ? 'bg-brand-100' : ''}`}>
          <SourceIcon key={sourceIcon ?? ''} src={sourceIcon} /><span className="min-w-0 wrap-anywhere">{sourceName}</span>
        </button> : <span key="source" className="inline-flex min-h-7 items-center gap-1.5 font-medium"><SourceIcon src={null} />{sourceName}</span>;
      case 'date': return wide ? <span key="date" className="shrink-0">{date}</span>
        : <span key="date" className="shrink-0" title={date}>{shortDateText(article.publishedAt || article.importedAt)}</span>;
      case 'duration': {
        const text = timeCostText(article.kind, article.durationSeconds);
        const label = article.kind === 'video' ? `Videolänge ${text}` : `Lesezeit etwa ${text}`;
        return text ? <span key="duration" className="shrink-0 tabular-nums" title={label} aria-label={label}>{text}</span> : null;
      }
      case 'category':
        if (!article.category) return null;
        if (!wide) return <span key="category" className="min-w-10 shrink-[3] truncate text-brand-800">{article.category.label}</span>;
        return <FilterChip key="category" label={article.category.label} aria={`Nach Kategorie filtern: ${article.category.label}`} pressed={filters.categories.includes(article.category.id)} disabled={!online} tone="bg-brand-50 text-brand-800" ring="ring-brand-100" onClick={() => { if (article.category) onFilter({ categories: [article.category.id] }); }} />;
      case 'summaryChip': return article.hasSummary ? <FilterChip key="summaryChip" label="Zusammenfassung" aria="Nach Zusammenfassung filtern" pressed={filters.summary === 'with'} disabled={!online} tone="bg-sky-50 text-sky-800" ring="ring-sky-200" onClick={() => onFilter({ summary: 'with' })} /> : null;
      case 'feedbackChip': return article.hasFeedback ? <FilterChip key="feedbackChip" label="Feedback" aria="Nach Feedback filtern" pressed={filters.feedback === 'with'} disabled={!online} tone="bg-emerald-50 text-emerald-900" ring="ring-emerald-200" onClick={() => onFilter({ feedback: 'with' })} /> : null;
      case 'states': return <span key="states" className="ml-auto flex shrink-0 items-center gap-1 pl-1">
        {article.hasSummary && <Status label="Mit Zusammenfassung" tone="text-sky-700"><SparklesIcon /></Status>}
        {article.isFavorite && <Status label="Favorit" tone="text-amber-600"><StarIcon filled /></Status>}
        {article.outboxState === 'marked' && <Status label="Zum Weitergeben markiert" tone="text-brand-700"><OutboxIcon /></Status>}
        {article.outboxState === 'done' && <Status label="Weitergegeben" tone="text-slate-500"><OutboxDoneIcon /></Status>}
        {readingList && readingList.state !== 'none' && <Status label={readingListTitle[readingList.state]} tone="text-brand-700"><BookmarkIcon filled /></Status>}
      </span>;
    }
  }
  /** Shown as plain text: source, date and time cost; the category too on narrow screens (a chip on wide ones). */
  const plain = (id: LayoutInfo) => textInfos.includes(id) && !(wide && id === 'category');
  /** One information line: its items in order, "·" between plain texts. */
  function line(items: LayoutInfo[], index: number): ReactNode {
    const rendered: ReactNode[] = [];
    let previous: LayoutInfo | null = null;
    for (const id of items) {
      const node = info(id, items);
      if (!node) continue;
      if (previous && plain(previous) && plain(id)) rendered.push(<span key={`dot-${id}`} aria-hidden="true">·</span>);
      rendered.push(node);
      previous = id;
    }
    if (!rendered.length) return null;
    const withTitle = items.includes('title');
    return <div key={index} className={withTitle ? 'flex flex-wrap items-center gap-x-2 gap-y-1'
      : wide || items.some(id => id === 'scores' || isScoreItem(id)) ? 'flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500' : 'flex min-w-0 items-center gap-1.5 text-xs text-slate-500'}>{rendered}</div>;
  }
  const missing = detailActions.filter(id => !inRow.includes(id));
  return <li className={`border-b border-l-4 border-b-slate-200 last:border-b-0 ${expanded ? 'border-l-brand-600 bg-brand-50/40' : selected ? 'border-l-brand-300 bg-brand-50/60' : 'border-l-transparent bg-surface'}`} ref={item} data-article-id={article.id}>
    <div ref={header} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start sm:items-center">
      {selecting
        ? <label title={selected ? 'Auswahl aufheben' : 'Auswählen'} className="flex w-11 cursor-pointer items-start justify-center self-stretch pt-3 sm:items-center sm:pt-0">
          <input type="checkbox" checked={selected} onChange={event => onSelect(article, event.target.checked)} aria-describedby={titleId}
            aria-label="Auswählen" className="size-5 cursor-pointer accent-brand-700" />
        </label>
        : <div className={`flex items-start justify-center self-stretch pt-1 sm:items-center sm:pt-0 ${layout.left.length ? 'min-w-11 sm:min-w-12' : 'w-3'}`}>{buttons(layout.left)}</div>}
      <div className="min-w-0 space-y-0.5 pt-2 pb-2 sm:pr-4">{layout.lines.map(line)}</div>
      {/* Selection mode: the row only selects; its actions return afterwards. */}
      <div className="flex items-center gap-0.5 pt-1 pr-1 sm:pt-0 sm:pr-3">
        {!selecting && <>{buttons(layout.right)}{menu()}</>}
      </div>
    </div>
    {notice && <p role="status" className="mx-3 -mt-1 mb-2 rounded-md bg-slate-100 px-3 py-1.5 text-sm text-slate-700 sm:mr-5 sm:ml-12">{notice}</p>}
    {expanded && <section id={panelId} aria-labelledby={titleId} className="mr-3 ml-3 border-t border-slate-300 pb-3 sm:mr-5 sm:ml-12">
      {children?.(missing.length ? <>{buttons(missing)}</> : null)}
    </section>}
    {floating && <div role="toolbar" aria-label="Aktionen für den geöffneten Artikel"
      className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-surface/95 pb-[env(safe-area-inset-bottom)] shadow-[0_-4px_12px_rgba(15,23,42,0.12)] backdrop-blur">
      <div className="mx-auto flex max-w-5xl items-center gap-0.5 px-3 py-2 sm:px-6">
        <button type="button" onClick={() => header.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })} title="Zum Anfang des Artikels"
          className="min-h-11 min-w-0 flex-1 truncate rounded-lg px-1 text-left text-sm font-medium text-slate-900 hover:bg-slate-100 sm:min-h-9">{title}</button>
        {buttons(layout.left)}{buttons(layout.right)}{menu()}
        <button type="button" aria-label="Artikel einklappen" title="Einklappen" onClick={() => { onToggle(article.id); header.current?.scrollIntoView({ block: 'nearest' }); }}
          className={`${quiet} text-slate-600`}><span className="-rotate-90"><ChevronIcon /></span></button>
      </div>
    </div>}
  </li>;
}
