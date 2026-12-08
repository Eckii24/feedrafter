import { useState, type ReactNode } from 'react';
import { useWide } from './media';
import { HttpError, mutation, request, type Article } from './api';
import { ArticleCatalog } from './ArticleCatalog';
import { ArticleContent } from './ArticleContent';
import { ArticleProcessing } from './ArticleProcessing';
import type { Filters, OnFilter } from './filters';
import { ChevronIcon } from './icons';
import { MenuButton, type MenuItem } from './MenuButton';
import { Summary, summaryActionLabel, useSummary } from './Summary';
import { karakeepStatus, type KarakeepApi } from './useKarakeep';
import { VideoPlayer } from './VideoPlayer';
import { VoteChips } from './VoteChips';

type Props = {
  article: Article; online: boolean; token: number;
  /** Row actions shown at the top on narrow screens, where the collapsed row only keeps the read toggle. */
  actions?: ReactNode;
  scores: { id: string; name: string }[];
  /** The score badges with their values. Shown on narrow screens only, where the collapsed row has just coloured dots. */
  scoreBadges?: ReactNode;
  karakeep: KarakeepApi;
  filters: Filters; sourceIcon: string | null; onFilter: OnFilter;
  onCategoryChanged(category: { id: string; label: string }): void;
  onFeedbackChanged(): void;
};

const disclosure = 'flex min-h-11 cursor-pointer list-none items-center gap-1.5 text-sm font-semibold text-slate-900 sm:min-h-9 [&::-webkit-details-marker]:hidden';

/** Answer text of a recalculation request: what was queued, or why nothing was. */
function admitted(e: unknown, unavailable: string): string {
  if (e instanceof HttpError && e.status === 503) return unavailable;
  if (e instanceof HttpError && e.status >= 400 && e.status < 500) return `Abgelehnt: ${e.message}`;
  return 'Nicht bestätigt. Die Anfrage kam eventuell an; prüfe den Verlauf, bevor du sie wiederholst.';
}

/**
 * Detail under a list row, top to bottom: the action bar (narrow screens: the row actions; always: Karakeep status and
 * the action menu), source, category and tags, the video, the summary (open), then the raw text and the history
 * (both collapsed). Read, mail and the original link live in the row on wide screens.
 */
export function ExpandedArticle({ article, online, token, actions, scores, scoreBadges, karakeep, filters, sourceIcon, onFilter, onCategoryChanged, onFeedbackChanged }: Props) {
  const summary = useSummary(article.id, online, token, article.hasSummary);
  const [editOpen, setEditOpen] = useState(false);
  const [rawOpen, setRawOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const wide = useWide();
  // Bumped when the category or tags were edited, so the chips above show the new assignment.
  const [catalogVersion, setCatalogVersion] = useState(0);
  const state = karakeep.stateOf(article);
  const entry = karakeep.entries[article.id];
  const karakeepText = karakeep.available || state !== 'none' || entry ? karakeepStatus(state, entry) : '';
  const path = `/api/v1/articles/${encodeURIComponent(article.id)}`;

  async function recalculate(kind: 'reclassify' | 'reevaluations') {
    if (!online || busy) return;
    setBusy(true); setNotice('');
    try {
      if (kind === 'reclassify') {
        const result = await request<{ kind: string; scoreTaskIds?: string[] }>(`${path}/reclassify`, mutation('POST', {}));
        setNotice(result.kind === 'admitted' ? 'Kategorie und Schlagwörter werden neu berechnet, danach die Bewertungen. Das Ergebnis erscheint, sobald es fertig ist.'
          : result.kind === 'needs_input' ? 'Nicht möglich: Der Artikeltext wurde noch nicht aufbereitet. Starte die Verarbeitung im Verlauf.' : `Nicht möglich (${result.kind}).`);
      } else {
        const result = await request<{ tasks: unknown[] }>(`${path}/reevaluations`, mutation('POST', {}));
        setNotice(result.tasks.length ? `${result.tasks.length === 1 ? 'Eine Bewertung wird' : `${result.tasks.length} Bewertungen werden`} neu berechnet. Das Ergebnis erscheint, sobald es fertig ist.` : 'Keine aktiven Bewertungen; nichts zu berechnen.');
      }
    } catch (e) {
      setNotice(admitted(e, 'Die KI-Verarbeitung ist auf diesem Server ausgeschaltet.'));
    } finally { setBusy(false); }
  }

  const cost = 'Sendet den Artikel erneut an die KI-Dienste';
  const items: MenuItem[] = [
    ...(summary.hasSavedSummary ? [{ label: summaryActionLabel(summary), onSelect: () => void summary.requestSummary(), disabled: !online || summary.busy || summary.unavailable, hint: cost }] : []),
    { label: 'Kategorie & Schlagwörter neu berechnen', onSelect: () => void recalculate('reclassify'), disabled: !online || busy, hint: 'Danach auch die Bewertungen; bestehende Schlagwörter bleiben' },
    { label: 'Bewertungen neu berechnen', onSelect: () => void recalculate('reevaluations'), disabled: !online || busy, hint: cost },
    { label: editOpen ? 'Bearbeiten schließen' : 'Kategorie & Schlagwörter bearbeiten', onSelect: () => setEditOpen(open => !open) },
  ];

  return <div className="space-y-4">
    <div className="flex items-start gap-2">
      <div className="min-w-0 flex-1 space-y-3">
        {actions}
        <p role="status" aria-live="polite" className="text-sm text-slate-600 empty:hidden">{karakeepText}</p>
        <VoteChips article={article} online={online} token={token} version={catalogVersion} filters={filters} sourceIcon={sourceIcon} onFilter={onFilter} onFeedbackChanged={onFeedbackChanged} />
        {!wide && scoreBadges && <div role="group" aria-label="Bewertungen" className="flex flex-wrap items-center gap-1.5">{scoreBadges}</div>}
      </div>
      <MenuButton label="Weitere Aktionen" items={items} />
    </div>
    {notice && <p role="status" className="text-sm text-slate-700">{notice}</p>}
    {editOpen && <div id={`catalog-${article.id}`} className="rounded-lg bg-slate-50 p-3 ring-1 ring-slate-200">
      <ArticleCatalog articleId={article.id} online={online} token={token} onCategoryChanged={onCategoryChanged} onChanged={() => setCatalogVersion(n => n + 1)} />
      <button type="button" onClick={() => setEditOpen(false)} className="mt-2 min-h-11 rounded-lg px-2 text-sm font-medium text-brand-800 hover:bg-brand-50 sm:min-h-9">Fertig</button>
    </div>}
    {article.kind === 'video' && <VideoPlayer url={article.url} title={article.title} />}
    <Summary state={summary} online={online} />
    <details onToggle={event => setRawOpen(event.currentTarget.open)} className="group">
      <summary className={disclosure}><span aria-hidden="true" className="text-slate-500 transition-transform group-open:rotate-90"><ChevronIcon /></span>Rohtext</summary>
      {rawOpen && <div id={`raw-${article.id}`} className="pt-1 pl-6.5"><ArticleContent articleId={article.id} online={online} token={token} /></div>}
    </details>
    <ArticleProcessing articleId={article.id} online={online} token={token} scores={scores} />
  </div>;
}
