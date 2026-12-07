import { useEffect, useMemo, useRef, useState } from 'react';
import { mutation, request, type Article } from './api';
import { ActionBar } from './ActionBar';
import { activitySummary } from './activity';
import { ArticleRow } from './ArticleRow';
import { ExpandedArticle } from './ExpandedArticle';
import { BulkBar } from './BulkBar';
import { CheckIcon, RefreshIcon } from './icons';
import { pullThreshold, usePullToRefresh } from './pull';
import { ReaderHeader } from './ReaderHeader';
import { SettingsPage } from './SettingsPage';
import { useTheme } from './theme';
import { Toolbar } from './Toolbar';
import { defaultFilters, message, toggleFilters, useActivity, useArticleList, useCatalogOptions, useListScores, useReaderViews, useScoreOptions, useSources, type Filters, type OnFilter, type ReaderView } from './data';
import { useLiveUpdates, useOnline, type Changes } from './live';
import { useKarakeep } from './useKarakeep';

type View = 'reader' | 'settings';

export default function App() {
  const online = useOnline();
  const [theme, setTheme] = useTheme();
  const [view, setView] = useState<View>('reader');
  const [filters, setFilters] = useState<Filters>(defaultFilters);
  // The first saved view is the start view. The list waits until the views arrived or failed.
  const views = useReaderViews(online);
  // The view last chosen; it can be overwritten with the current filters.
  const [viewId, setViewId] = useState<string | null>(null);
  const [defaultsApplied, setDefaultsApplied] = useState(false);
  if (views.settled && !defaultsApplied) {
    // Adjusted while rendering, so the first list request already uses it. A filter the user changed meanwhile wins.
    setDefaultsApplied(true);
    const start = views.views[0];
    if (start && filters === defaultFilters) { setFilters(start.filters); setViewId(start.id); }
  }
  const [cursors, setCursors] = useState<string[]>([]);
  // In-place reloads: bump these instead of clearing state, so page and scroll stay put.
  const [reload, setReload] = useState(0);
  const [pulse, setPulse] = useState(0);
  const [token, setToken] = useState(0);
  const [optionsVersion, setOptionsVersion] = useState(0);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [listStale, setListStale] = useState(false);
  const [importing, setImporting] = useState(false);
  const reader = view === 'reader';
  // 400: an expired cursor restarts at page one; a score that is no longer active is re-read (the fallback below resets the sort).
  const list = useArticleList(filters, cursors.at(-1) ?? null, online && reader && defaultsApplied, reload, (sort, hadCursor) => {
    if (sort === 'score') setOptionsVersion(n => n + 1);
    if (hadCursor) { setCursors([]); setNotice('Die Seitenangabe ist abgelaufen. Erste Seite wird angezeigt.'); }
  });
  const page = list.page;
  const markable = page?.items.filter(item => !item.isRead).length ?? 0;
  const ids = useMemo(() => page?.items.map(item => item.id) ?? [], [page]);
  const listScores = useListScores(ids, online && reader, list.version);
  // Reader-only data: settings pages make no reader requests (as before).
  const { activity, failed: activityFailed } = useActivity(online && reader, pulse);
  const sources = useSources(online && reader, optionsVersion);
  const scoreOptions = useScoreOptions(online && reader, optionsVersion);
  const catalog = useCatalogOptions(online && reader, optionsVersion);
  // The server marks an article read when it accepts a Karakeep request; mirror that in the row.
  const karakeep = useKarakeep(online, id => patchArticle(id, { isRead: true }));
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // A new page (filters, paging, reload) starts without a selection.
  useEffect(() => { setSelected(new Set()); }, [list.version]);
  const expandedRef = useRef<string | null>(null);
  expandedRef.current = expandedId;
  const readerRef = useRef(true);
  readerRef.current = view === 'reader';
  const visibleRef = useRef(new Set<string>());
  visibleRef.current = new Set(ids);

  // Keep the list membership, order and score badges fixed until navigation or manual refresh.
  // Read/favorite/mail and summary badges still update in place; open details retain live feedback.
  const live = useLiveUpdates((changes: Changes) => {
    if (!readerRef.current) { setListStale(true); return; }
    if (changes.activity) setPulse(n => n + 1);
    const open = expandedRef.current;
    const rows = [...changes.ids].filter(id => visibleRef.current.has(id));
    if (changes.all || changes.visible || (changes.activity && rows.length) || (filters.feedback && changes.ids.size)) setListStale(true);
    if (open && (changes.all || changes.visible || changes.ids.has(open))) {
      setToken(n => n + 1);
      if (!rows.includes(open)) rows.push(open);
    }
    if (online && rows.length) void refreshRows(rows);
  });

  // Compare completed runs, even if a short import finished between two polls.
  const importStamp = activity ? activity.import ? `${activity.import.id}:${activity.import.status}` : '' : undefined;
  const importFinished = activity?.import?.status === 'succeeded' || activity?.import?.status === 'failed';
  const previousImport = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (importStamp === undefined) return;
    if (importFinished && previousImport.current !== undefined && previousImport.current !== importStamp) setListStale(true);
    previousImport.current = importStamp;
  }, [importStamp, importFinished]);

  const wasOnline = useRef(online);
  useEffect(() => {
    if (online && !wasOnline.current && page) setListStale(true);
    wasOnline.current = online;
  }, [online, page]);

  // Collapse when the open article left the list (filter change, paging or reload).
  useEffect(() => {
    if (expandedId && page && !list.loading && !page.items.some(item => item.id === expandedId)) setExpandedId(null);
  }, [page, expandedId, list.loading]);

  // A sort by score that is no longer active falls back to date.
  useEffect(() => {
    if (!scoreOptions.loaded || filters.sort !== 'score' || scoreOptions.active.some(score => score.id === filters.scoreId)) return;
    setFilters(current => ({ ...current, sort: 'date', scoreId: '' }));
    setCursors([]);
    setNotice('Die gewählte Bewertung ist nicht mehr aktiv. Sortiert nach Datum.');
  }, [scoreOptions.loaded, scoreOptions.active, filters.sort, filters.scoreId]);

  // Dragging the list down from the very top reloads it, as in most mobile apps.
  const pull = usePullToRefresh(() => { if (online && !list.loading && defaultsApplied) refreshList(); }, reader);

  const sourceName = (id: string | null) => sources.find(source => source.id === id)?.title?.trim() || 'Unbekannte Quelle';
  const sourceIcon = (id: string | null) => sources.find(source => source.id === id)?.iconUrl ?? null;
  const summary = activitySummary(activity, activityFailed, online, live);

  function selectView(view: ReaderView) {
    setFilters(view.filters);
    setViewId(view.id);
    setCursors([]);
    setNotice('');
  }
  function changeFilters(next: Partial<Filters>) {
    setFilters(current => ({ ...current, ...next }));
    setCursors([]);
    setNotice('');
  }
  /** Toggles filters from a chip: applies `next`, or clears it when already applied. Always restarts at the first page. */
  const onFilter: OnFilter = next => {
    setFilters(current => ({ ...current, ...toggleFilters(current, next) }));
    setCursors([]);
    setNotice('');
  };
  function refreshList() {
    setCursors([]);
    setNotice('');
    setListStale(false);
    setReload(n => n + 1);
    setOptionsVersion(n => n + 1);
    setToken(n => n + 1);
    window.scrollTo(0, 0);
  }
  /** Refreshes row metadata in place without replacing the page or changing its score badges. */
  async function refreshRows(rowIds: string[]) {
    const fresh = await Promise.all(rowIds.map(id => request<Article>(`/api/v1/articles/${encodeURIComponent(id)}`).catch(() => null)));
    const byId = new Map(fresh.flatMap(article => article ? [[article.id, article] as const] : []));
    if (byId.size === 0) return;
    list.setPage(current => current && { ...current, items: current.items.map(item => {
      const next = byId.get(item.id);
      return next ? { ...item, isRead: next.isRead, isFavorite: next.isFavorite, mailState: next.mailState, hasSummary: next.hasSummary, hasFeedback: next.hasFeedback } : item;
    }) });
  }
  function patchArticle(id: string, patch: Partial<Article>) {
    list.setPage(current => current && { ...current, items: current.items.map(item => item.id === id ? { ...item, ...patch } : item) });
  }
  function selectArticle(article: Article, value: boolean) {
    setSelected(current => { const next = new Set(current); if (value) next.add(article.id); else next.delete(article.id); return next; });
  }
  function setBusyFor(id: string, value: boolean) {
    setBusy(current => ({ ...current, [id]: value }));
  }
  function toggleExpanded(id: string) {
    setExpandedId(current => current === id ? null : id);
  }
  function backToReader() {
    setView('reader');
    views.reload();
    setOptionsVersion(n => n + 1);
    setListStale(true);
    requestAnimationFrame(() => {
      const settings = document.getElementById('nav-settings');
      (settings?.getClientRects().length ? settings : document.getElementById('nav-menu'))?.focus({ preventScroll: true });
    });
  }

  async function toggleRead(article: Article) {
    if (!online || busy[article.id]) return;
    setBusyFor(article.id, true); setError('');
    try {
      const updated = await request<Pick<Article, 'isRead'>>(`/api/v1/articles/${encodeURIComponent(article.id)}`, mutation('PATCH', { isRead: !article.isRead }));
      patchArticle(article.id, { isRead: updated.isRead });
    } catch (e) {
      setError(`Gelesen-Status nicht bestätigt; die Liste wird neu geladen: ${message(e)}`);
      setReload(n => n + 1);
    } finally { setBusyFor(article.id, false); }
  }
  async function toggleFavorite(article: Article) {
    if (!online || busy[article.id]) return;
    setBusyFor(article.id, true); setError('');
    try {
      const updated = await request<Pick<Article, 'isFavorite'>>(`/api/v1/articles/${encodeURIComponent(article.id)}`, mutation('PATCH', { isFavorite: !article.isFavorite }));
      patchArticle(article.id, { isFavorite: updated.isFavorite });
    } catch (e) {
      setError(`Favorit nicht bestätigt; die Liste wird neu geladen: ${message(e)}`);
      setReload(n => n + 1);
    } finally { setBusyFor(article.id, false); }
  }
  async function toggleMail(article: Article) {
    if (!online || busy[article.id] || article.mailState === 'sent') return;
    setBusyFor(article.id, true); setError('');
    try {
      const updated = await request<Pick<Article, 'mailState'>>(`/api/v1/articles/${encodeURIComponent(article.id)}/mail-selection`, mutation('PUT', { selected: article.mailState !== 'selected' }));
      patchArticle(article.id, { mailState: updated.mailState });
    } catch (e) {
      setError(`Mail-Auswahl nicht bestätigt; die Liste wird neu geladen: ${message(e)}`);
      setReload(n => n + 1);
    } finally { setBusyFor(article.id, false); }
  }
  async function markPageRead() {
    const targets = (page?.items ?? []).filter(item => !item.isRead).map(item => item.id);
    if (!online || targets.length === 0) return;
    const affected = targets.length === 1 ? '1 ungelesenen Artikel' : `${targets.length} ungelesene Artikel`;
    if (!window.confirm(`${affected} auf dieser Seite als gelesen markieren?\n\nAndere Seiten und FreshRSS bleiben unverändert.`)) return;
    setError(''); setNotice('');
    try {
      const result = await request<{ updated: number }>('/api/v1/articles/read-state', mutation('POST', { ids: targets, isRead: true }));
      list.setPage(current => current && { ...current, items: current.items.map(item => targets.includes(item.id) ? { ...item, isRead: true } : item) });
      setNotice(`${result.updated} Artikel als gelesen markiert.`);
    } catch (e) {
      setError(`Nicht bestätigt; die Liste wird neu geladen: ${message(e)}`);
      setReload(n => n + 1);
    }
  }
  async function startImport() {
    if (!online || importing) return;
    setImporting(true); setError('');
    try {
      await request('/api/v1/pipeline/runs', mutation('POST', {}));
      setNotice('Import gestartet. Fortschritt steht unter „Aktivität“.');
    } catch (e) {
      setError(`Import-Start nicht bestätigt: ${message(e)}`);
    } finally {
      setImporting(false);
      setPulse(n => n + 1);
    }
  }

  if (view === 'settings') return <div className="min-h-screen bg-slate-100 text-slate-900"><SettingsPage online={online} onBack={backToReader} /></div>;

  const pager = 'inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-slate-300 bg-surface px-3 font-medium disabled:opacity-50';
  return <div className="min-h-screen bg-slate-100 text-slate-900">
    <ReaderHeader summary={summary} activity={activity} activityFailed={activityFailed} online={online} importing={importing}
      listStale={listStale} refreshing={list.loading || !defaultsApplied} onRefresh={refreshList} theme={theme} onTheme={setTheme}
      onImport={() => void startImport()} onSettings={() => setView('settings')} />
    {pull > 0 && <div aria-hidden="true" className="pointer-events-none fixed inset-x-0 z-20 flex justify-center" style={{ top: `${3.5 + pull / 16}rem` }}>
      <span className={`grid size-10 place-items-center rounded-full bg-surface shadow-md ring-1 ring-slate-200 ${pull >= pullThreshold ? 'text-brand-700' : 'text-slate-400'}`}
        style={{ transform: `rotate(${pull * 3}deg)` }}><RefreshIcon /></span>
    </div>}
    <main className="mx-auto w-full max-w-5xl space-y-3 px-3 py-4 sm:px-6">
      {!online && <p role="status" className="rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200">Offline. Bereits geladene Artikel bleiben sichtbar; Änderungen und Importe sind nicht möglich.</p>}
      {error && <p role="alert" className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-800 ring-1 ring-red-200">{error}</p>}
      <Toolbar filters={filters} views={views.views} viewId={viewId} online={online} onSelectView={selectView} onViewsChanged={id => { views.reload(); setViewId(id); }} sources={sources} tags={catalog.tags} categories={catalog.categories} scores={scoreOptions.active} status={notice} onChange={changeFilters} />
      <section aria-labelledby="list-heading" aria-busy={list.loading}>
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-1">
            {page && page.items.length > 0 && <label title="Alle auf dieser Seite auswählen" className="flex size-11 cursor-pointer items-center justify-center">
              <input type="checkbox" aria-label="Alle auf dieser Seite auswählen" className="size-5 cursor-pointer accent-brand-700"
                checked={selected.size > 0 && selected.size === page.items.length}
                ref={node => { if (node) node.indeterminate = selected.size > 0 && selected.size < page.items.length; }}
                onChange={event => setSelected(event.target.checked ? new Set(page.items.map(item => item.id)) : new Set())} />
            </label>}
            <h2 id="list-heading" className="text-base font-semibold">Artikel{selected.size > 0 && <span className="ml-2 text-sm font-normal text-slate-600">{selected.size} ausgewählt</span>}</h2>
          </div>
          <div className="flex items-center gap-2">
            {(list.loading || (online && !defaultsApplied)) && <span role="status" className="text-sm text-slate-500">Lädt…</span>}
          </div>
        </div>
        {list.error && <p role="alert" className="mt-2 text-sm text-red-800">{list.error}</p>}
        {page && page.items.length === 0 && <p className="mt-3 rounded-xl border border-dashed border-slate-300 bg-surface p-6 text-center text-slate-600">Keine passenden Artikel. Ändere Suche oder Filter oder importiere neue Artikel.</p>}
        <ul className="mt-2 overflow-hidden rounded-xl border border-slate-200 bg-surface shadow-sm">
          {page?.items.map(item => <ArticleRow key={item.id} article={item} expanded={expandedId === item.id} online={online} busy={!!busy[item.id]}
            sourceName={sourceName(item.sourceId)} sourceIcon={sourceIcon(item.sourceId)} filters={filters} onFilter={onFilter}
            scores={listScores.scores[item.id]} scoresFailed={listScores.failed} definitions={scoreOptions.active}
            onToggle={toggleExpanded} onRead={article => void toggleRead(article)} onFavorite={article => void toggleFavorite(article)} onMail={article => void toggleMail(article)}
            selected={selected.has(item.id)} onSelect={selectArticle}
            karakeep={karakeep.available || karakeep.stateOf(item) !== 'none' ? { state: karakeep.stateOf(item), canSave: karakeep.canSave(item), busy: !!karakeep.submitting[item.id], onSave: article => void karakeep.save(article.id) } : undefined}>
            {actions => expandedId === item.id && <ExpandedArticle article={item} actions={actions} online={online} token={token} scores={scoreOptions.active}
              karakeep={karakeep} filters={filters} sourceIcon={sourceIcon(item.sourceId)} onFilter={onFilter} onCategoryChanged={category => { patchArticle(item.id, { category }); if (filters.categories.length) setListStale(true); }}
              onFeedbackChanged={() => { void refreshRows([item.id]); if (filters.feedback) setListStale(true); }} />}
          </ArticleRow>)}
        </ul>
      </section>
    </main>
    {selected.size > 0 && page ? <BulkBar articles={page.items.filter(item => selected.has(item.id))} online={online} karakeep={karakeep}
      onPatch={patchArticle} onDone={text => { setNotice(text); setSelected(new Set()); }} onError={text => { setError(text); setReload(n => n + 1); }} onClear={() => setSelected(new Set())} />
    : <ActionBar label="Listenaktionen">
      <nav aria-label="Seiten" className="mr-auto flex items-center gap-2 text-sm text-slate-700">
        <button type="button" disabled={!online || list.loading || cursors.length === 0} onClick={() => setCursors(current => current.slice(0, -1))} className={pager}>
          <span aria-hidden="true" className="sm:hidden">←</span><span className="sr-only sm:not-sr-only">← Zurück</span>
        </button>
        <span>Seite {cursors.length + 1}</span>
        <button type="button" disabled={!online || list.loading || !page?.nextCursor} onClick={() => { if (page?.nextCursor) setCursors(current => [...current, page.nextCursor!]); }} className={pager}>
          <span aria-hidden="true" className="sm:hidden">→</span><span className="sr-only sm:not-sr-only">Weiter →</span>
        </button>
      </nav>
      <button type="button" disabled={!online || markable === 0} onClick={() => void markPageRead()}
        className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-slate-300 bg-surface px-3 text-sm font-medium text-brand-800 hover:bg-brand-50 disabled:opacity-50">
        <CheckIcon /><span aria-hidden="true" className="sm:hidden">{markable > 0 ? `(${markable})` : ''}</span>
        <span className="sr-only sm:not-sr-only">Seite als gelesen markieren{markable > 0 ? ` (${markable})` : ''}</span>
      </button>
    </ActionBar>}
  </div>;
}
