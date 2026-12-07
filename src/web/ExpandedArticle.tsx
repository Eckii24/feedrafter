import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Article } from './api';
import { ArticleCatalog } from './ArticleCatalog';
import { ArticleContent } from './ArticleContent';
import { ArticleProcessing } from './ArticleProcessing';
import { MoreIcon } from './icons';
import { ScoreReevaluation } from './ScoreReevaluation';
import { ScoreResults } from './ScoreResults';
import type { Filters, OnFilter } from './filters';
import { Summary, SummaryRequestAction, useSummary } from './Summary';
import { karakeepStatus, type KarakeepApi } from './useKarakeep';
import { VideoPlayer } from './VideoPlayer';
import { VoteChips } from './VoteChips';

const section = 'border-t border-slate-200 pt-4 first:border-t-0 first:pt-0';
const button = 'inline-flex min-h-11 items-center justify-center rounded-lg border border-slate-300 bg-surface px-3 text-sm font-medium text-brand-800 hover:bg-brand-50 disabled:cursor-not-allowed disabled:opacity-50';

type Props = {
  article: Article; online: boolean; token: number;
  /** Row actions shown at the top on narrow screens, where the collapsed row only keeps the read toggle. */
  actions?: ReactNode;
  scores: { id: string; name: string }[];
  karakeep: KarakeepApi;
  filters: Filters; sourceIcon: string | null; onFilter: OnFilter;
  onCategoryChanged(category: { id: string; label: string }): void;
  onFeedbackChanged(): void;
};

/**
 * Detail under a list row. Read, mail and the original link live in the row, so they are not repeated here (narrow
 * screens pass them in as `actions`).
 * Saving to Karakeep lives in the row; here only its status shows. Order: video, Karakeep status with the action menu, summary, scores (with source, category and tags), raw text, history.
 */
export function ExpandedArticle({ article, online, token, actions, scores, karakeep, filters, sourceIcon, onFilter, onCategoryChanged, onFeedbackChanged }: Props) {
  const summary = useSummary(article.id, online, token, article.hasSummary);
  const [rawOpen, setRawOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  // Bumped when the category or tags were edited, so the chips above show the new assignment.
  const [catalogVersion, setCatalogVersion] = useState(0);
  const state = karakeep.stateOf(article);
  const entry = karakeep.entries[article.id];
  const karakeepText = karakeep.available || state !== 'none' || entry ? karakeepStatus(state, entry) : '';
  return <div className="space-y-4">
    {article.kind === 'video' && <div className={section}><VideoPlayer url={article.url} title={article.title} /></div>}
    <div className={`${section} flex flex-wrap items-center gap-x-3 gap-y-2`}>
      {actions}
      <p role="status" aria-live="polite" className="min-w-0 flex-1 text-sm text-slate-700">{karakeepText}</p>
      <ActionMenu>
        {summary.hasSavedSummary && <SummaryRequestAction state={summary} online={online} />}
        <ScoreReevaluation articleId={article.id} online={online} token={token} />
      </ActionMenu>
    </div>
    <div className={section}><Summary state={summary} online={online} /></div>
    <div className={section}>
      <ScoreResults articleId={article.id} online={online} token={token} />
      <div className="mt-3"><VoteChips article={article} online={online} token={token} version={catalogVersion} filters={filters} sourceIcon={sourceIcon} onFilter={onFilter} onFeedbackChanged={onFeedbackChanged} /></div>
      <button type="button" className={`${button} mt-2`} aria-expanded={editOpen} aria-controls={`catalog-${article.id}`} onClick={() => setEditOpen(open => !open)}>Kategorie &amp; Schlagwörter bearbeiten</button>
      {editOpen && <div id={`catalog-${article.id}`} className="mt-3"><ArticleCatalog articleId={article.id} online={online} token={token} onCategoryChanged={onCategoryChanged} onChanged={() => setCatalogVersion(n => n + 1)} /></div>}
    </div>
    <div className={section}>
      <button type="button" className={button} aria-expanded={rawOpen} aria-controls={`raw-${article.id}`} onClick={() => setRawOpen(open => !open)}>{rawOpen ? 'Rohtext ausblenden' : 'Rohtext anzeigen'}</button>
      {rawOpen && <div id={`raw-${article.id}`} className="mt-3"><ArticleContent articleId={article.id} online={online} token={token} /></div>}
    </div>
    <div className={section}>
      <h3 className="mb-2 text-sm font-semibold text-slate-900">Verlauf</h3>
      <ArticleProcessing articleId={article.id} online={online} token={token} scores={scores} />
    </div>
  </div>;
}

/**
 * Rare actions behind one menu button at the top of the detail. A disclosure, so its content (status messages,
 * confirmations) stays in the reading order; it closes on Escape or a click outside.
 */
function ActionMenu({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : !ref.current?.contains(event.target as Node)) {
        ref.current?.removeAttribute('open');
        if (event instanceof KeyboardEvent) ref.current?.querySelector('summary')?.focus();
      }
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', close); };
  }, [open]);
  return <details ref={ref} onToggle={event => setOpen(event.currentTarget.open)} className="relative ml-auto">
    <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-lg border border-slate-300 bg-surface px-3 text-sm font-medium text-brand-800 hover:bg-brand-50 [&::-webkit-details-marker]:hidden">
      <MoreIcon /><span className="sr-only sm:not-sr-only">Weitere Aktionen</span>
    </summary>
    <div className="absolute right-0 top-full z-20 mt-2 w-[min(24rem,calc(100vw-2rem))] space-y-4 rounded-xl bg-surface p-4 shadow-lg ring-1 ring-slate-200">{children}</div>
  </details>;
}
