import type { ReactNode } from 'react';
import { safeLink, type Article } from './api';
import { ArticleScores, type ListScoreResult } from './ArticleScores';
import { dateText } from './format';
import type { Filters, OnFilter, ScoreOption } from './data';
import { BookmarkIcon, ExternalLinkIcon, MailCheckIcon, MailIcon, MailOpenIcon, SendIcon, StarIcon } from './icons';
import type { KarakeepState } from './api';
import { SourceIcon } from './SourceIcon';

type Props = {
  article: Article; expanded: boolean; online: boolean; busy: boolean; sourceName: string; sourceIcon: string | null; filters: Filters; onFilter: OnFilter;
  scores: ListScoreResult[] | undefined; scoresFailed: boolean; definitions: ScoreOption[];
  onToggle(id: string): void; onRead(article: Article): void; onFavorite(article: Article): void; onMail(article: Article): void;
  selected: boolean; onSelect(article: Article, selected: boolean): void;
  /** Absent while Karakeep is not configured: the row then shows no Karakeep action. */
  karakeep?: { state: KarakeepState; canSave: boolean; busy: boolean; onSave(article: Article): void };
  children?: ReactNode;
};

const karakeepTitle: Record<KarakeepState, string> = { none: 'In Karakeep speichern', pending: 'Wird in Karakeep gespeichert…', saved: 'In Karakeep gespeichert', uncertain: 'Karakeep-Ergebnis unklar – bitte in Karakeep nachsehen' };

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

/**
 * One list row: selection box, clickable title area (aria-expanded) plus icon actions for read, favorite, mail, Karakeep and
 * the original. When expanded, the detail follows below a divider; the accent stripe spans title and detail.
 */
export function ArticleRow({ article, expanded, online, busy, sourceName, sourceIcon, filters, onFilter, scores, scoresFailed, definitions, onToggle, onRead, onFavorite, onMail, selected, onSelect, karakeep, children }: Props) {
  const panelId = `article-panel-${article.id}`;
  const titleId = `article-title-${article.id}`;
  const link = safeLink(article.url);
  const title = article.title || 'Ohne Titel';
  const disabled = !online || busy;
  const sourceSelected = !!article.sourceId && filters.sources.includes(article.sourceId);
  return <li className={`border-b border-l-4 border-b-slate-200 last:border-b-0 ${expanded ? 'border-l-brand-600 bg-brand-50/40' : selected ? 'border-l-transparent bg-brand-50/30' : 'border-l-transparent bg-white'}`} data-article-id={article.id}>
    <div className="grid grid-cols-[auto_minmax(0,1fr)] sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:items-center">
      <label title={selected ? 'Auswahl aufheben' : 'Auswählen'} className="flex w-11 cursor-pointer items-start justify-center pt-2.5 sm:items-center sm:pt-0">
        <input type="checkbox" checked={selected} onChange={event => onSelect(article, event.target.checked)} aria-describedby={titleId}
          aria-label="Auswählen" className="size-5 cursor-pointer accent-brand-700" />
      </label>
      <div className="min-w-0 pr-4 pb-2 sm:py-2">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
          {article.sourceId ? <button type="button" aria-label={`Nach Quelle filtern: ${sourceName}`} aria-pressed={sourceSelected} title={sourceSelected ? 'Quellenfilter entfernen' : 'Nach dieser Quelle filtern'} disabled={!online}
            onClick={() => { if (article.sourceId) onFilter({ sources: [article.sourceId] }); }}
            className={`inline-flex min-h-11 min-w-0 items-center gap-1.5 rounded px-1 text-left font-medium text-brand-700 underline decoration-brand-200 underline-offset-2 hover:bg-brand-100 disabled:opacity-70 sm:min-h-7 ${sourceSelected ? 'bg-brand-100' : ''}`}>
            <SourceIcon key={sourceIcon ?? ''} src={sourceIcon} /><span className="min-w-0 wrap-anywhere">{sourceName}</span>
          </button> : <span className="inline-flex min-h-11 items-center gap-1.5 font-medium sm:min-h-7"><SourceIcon src={null} />{sourceName}</span>}
          <span aria-hidden="true">·</span><span>{dateText(article.publishedAt || article.importedAt)}</span>
          {article.category && <FilterChip label={article.category.label} aria={`Nach Kategorie filtern: ${article.category.label}`} pressed={filters.categories.includes(article.category.id)} disabled={!online} tone="bg-brand-50 text-brand-800" ring="ring-brand-100" onClick={() => onFilter({ categories: [article.category!.id] })} />}
          {article.kind === 'video' && <FilterChip label="Video" aria="Nach Videos filtern" pressed={filters.kind === 'video'} disabled={!online} tone="bg-violet-50 text-violet-800" ring="ring-violet-200" onClick={() => onFilter({ kind: 'video' })} />}
          {article.hasSummary && <FilterChip label="Zusammenfassung" aria="Nach Zusammenfassung filtern" pressed={filters.summary === 'with'} disabled={!online} tone="bg-sky-50 text-sky-800" ring="ring-sky-200" onClick={() => onFilter({ summary: 'with' })} />}
          {article.hasFeedback && <FilterChip label="Feedback" aria="Nach Feedback filtern" pressed={filters.feedback === 'with'} disabled={!online} tone="bg-emerald-50 text-emerald-900" ring="ring-emerald-200" onClick={() => onFilter({ feedback: 'with' })} />}
        </div>
        <button type="button" aria-expanded={expanded} aria-controls={panelId} onClick={() => onToggle(article.id)}
          className="block min-h-11 w-full min-w-0 cursor-pointer text-left sm:min-h-8">
        <span id={titleId} className={`mt-1 block break-words text-[0.98rem] leading-snug ${article.isRead ? 'font-normal text-slate-500' : 'font-semibold text-slate-900'}`}>{title}</span>
        <span className="mt-2 flex flex-wrap items-center gap-1.5">
          <ArticleScores scores={scores} definitions={definitions} unavailable={!scores && (!online || scoresFailed)} />
        </span>
        </button>
      </div>
      <div className="col-span-2 flex items-center justify-end gap-0.5 px-3 pb-2 sm:col-span-1 sm:pr-3 sm:pb-0">
        <button type="button" aria-label="Als gelesen markieren" aria-describedby={titleId} aria-pressed={article.isRead} disabled={disabled} onClick={() => onRead(article)}
          title={article.isRead ? 'Gelesen – als ungelesen markieren' : 'Ungelesen – als gelesen markieren'}
          className={`${quiet} ${article.isRead ? 'text-slate-500' : 'text-orange-600'}`}>
          {article.isRead ? <MailOpenIcon /> : <MailIcon />}
        </button>
        <button type="button" aria-label="Favorit" aria-describedby={titleId} aria-pressed={article.isFavorite} disabled={disabled} onClick={() => onFavorite(article)}
          title={article.isFavorite ? 'Aus Favoriten entfernen' : 'Zu Favoriten hinzufügen'}
          className={`${quiet} ${article.isFavorite ? 'text-amber-600' : 'text-slate-500'}`}>
          <StarIcon filled={article.isFavorite} />
        </button>
        {article.mailState === 'sent'
          ? <span title="Versendet" className={`${action} text-slate-500`}><MailCheckIcon /><span className="sr-only">Versendet</span></span>
          : <button type="button" aria-label="Für Mail" aria-describedby={titleId} aria-pressed={article.mailState === 'selected'} disabled={disabled} onClick={() => onMail(article)}
              title={article.mailState === 'selected' ? 'Für Mail vorgemerkt – Auswahl aufheben' : 'Für Mail vormerken'}
              className={article.mailState === 'selected' ? `${action} bg-brand-700 text-white hover:bg-brand-800` : `${quiet} text-slate-500`}>
              <SendIcon />
            </button>}
        {karakeep && (karakeep.state === 'none'
          ? <button type="button" aria-label="In Karakeep speichern" aria-describedby={titleId} disabled={disabled || karakeep.busy || !karakeep.canSave} onClick={() => karakeep.onSave(article)}
              title={karakeep.canSave ? 'In Karakeep speichern (markiert als gelesen)' : 'Keine geeignete Adresse für Karakeep'} className={`${quiet} text-slate-500`}>
              <BookmarkIcon />
            </button>
          : <span role="img" aria-label={karakeepTitle[karakeep.state]} title={karakeepTitle[karakeep.state]}
              className={`${action} ${karakeep.state === 'saved' ? 'text-brand-700' : karakeep.state === 'pending' ? 'animate-pulse text-brand-600' : 'text-amber-600'}`}>
              <BookmarkIcon filled={karakeep.state !== 'uncertain'} />
            </span>)}
        {link
          ? <a href={link} target="_blank" rel="noopener noreferrer" aria-label={`Original öffnen: ${title}`} title="Original öffnen (neuer Tab)" className={`${quiet} text-brand-700`}><ExternalLinkIcon /></a>
          : <span aria-hidden="true" className="size-11 shrink-0 sm:size-9" />}
      </div>
    </div>
    {expanded && <section id={panelId} aria-labelledby={titleId} className="mr-4 ml-3 border-t border-slate-300 pt-4 pb-5 sm:mr-5 sm:ml-11">{children}</section>}
  </li>;
}
