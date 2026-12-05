import type { ReactNode } from 'react';
import { safeLink, type Article } from './api';
import { ArticleScores, type ListScoreResult } from './ArticleScores';
import { dateText } from './format';
import type { ScoreOption } from './data';

type Props = {
  article: Article; expanded: boolean; online: boolean; busy: boolean; sourceName: string;
  scores: ListScoreResult[] | undefined; scoresFailed: boolean; definitions: ScoreOption[];
  onToggle(id: string): void; onRead(article: Article): void; onMail(article: Article): void;
  children?: ReactNode;
};

const tool = 'inline-flex min-h-11 items-center justify-center rounded-lg border px-3 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50';

/** One list row: clickable title area (aria-expanded) plus explicit read, mail and original actions. */
export function ArticleRow({ article, expanded, online, busy, sourceName, scores, scoresFailed, definitions, onToggle, onRead, onMail, children }: Props) {
  const panelId = `article-panel-${article.id}`;
  const rowId = `article-row-${article.id}`;
  const link = safeLink(article.url);
  const title = article.title || 'Ohne Titel';
  return <li className={`border-b border-slate-200 last:border-b-0 ${expanded ? 'bg-brand-50/60' : 'bg-white'}`} data-article-id={article.id}>
    <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
      <button id={rowId} type="button" aria-expanded={expanded} aria-controls={panelId} onClick={() => onToggle(article.id)}
        className={`min-w-0 cursor-pointer border-l-4 px-4 pt-3 pb-2 text-left sm:py-3 sm:pl-5 ${expanded ? 'border-brand-600' : 'border-transparent'}`}>
        <span className="flex flex-wrap items-center gap-x-2 text-xs text-slate-500">
          <span className="font-medium text-brand-700">{sourceName}</span><span aria-hidden="true">·</span><span>{dateText(article.publishedAt || article.importedAt)}</span>
          {article.kind === 'video' && <span className="rounded bg-violet-50 px-1.5 py-0.5 text-violet-800 ring-1 ring-violet-200">Video</span>}
        </span>
        <span className={`mt-1 block break-words text-[0.98rem] leading-snug ${article.isRead ? 'font-normal text-slate-500' : 'font-semibold text-slate-900'}`}>{title}</span>
        <span className="mt-2 flex flex-wrap items-center gap-1.5">
          <ArticleScores scores={scores} definitions={definitions} unavailable={!online || scoresFailed} />
          {article.category && <span className="inline-flex max-w-full items-center rounded-md bg-brand-50 px-2 py-0.5 text-xs font-medium text-brand-800 ring-1 ring-brand-100">{article.category.label}</span>}
        </span>
      </button>
      <div className="flex items-center justify-between gap-2 px-3 pb-2 sm:justify-end sm:pr-4 sm:pb-0">
        {link ? <a href={link} target="_blank" rel="noopener noreferrer" aria-label={`Original öffnen: ${title}`} className={`${tool} border-transparent text-brand-700 hover:bg-brand-50`}>Original ↗</a> : <span />}
        <div className="flex items-center gap-1.5">
          <button type="button" aria-pressed={article.isRead} disabled={!online || busy} onClick={() => onRead(article)}
            className={`${tool} ${article.isRead ? 'border-brand-700 bg-brand-100 font-semibold text-brand-900' : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'}`}>
            {article.isRead ? '✓ Gelesen' : 'Als gelesen'}
          </button>
          {article.mailState === 'sent'
            ? <span className={`${tool} border-slate-200 bg-slate-50 text-slate-500`}>Versendet</span>
            : <button type="button" aria-pressed={article.mailState === 'selected'} disabled={!online || busy} onClick={() => onMail(article)}
                className={`${tool} ${article.mailState === 'selected' ? 'border-brand-700 bg-brand-700 text-white hover:bg-brand-800' : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'}`}>
                {article.mailState === 'selected' ? '✉ Für Mail' : 'Für Mail'}
              </button>}
        </div>
      </div>
    </div>
    {expanded && <section id={panelId} aria-labelledby={rowId} className="border-t border-slate-200 bg-white px-4 py-4 sm:px-6">{children}</section>}
  </li>;
}
