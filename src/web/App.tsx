import { resolveRow } from '../shared/list-layout';
import { useEffect, useMemo, useRef, useState } from 'react';
import { reportOpened } from './features/reader/signals';
import { mutation, request, type Article } from './lib/api';
import { ArticleScores } from './features/reader/ArticleScores';
import { Logo } from './lib/Logo';
import { useConfirm } from './lib/confirm';
import { discardRequest, hasUnsavedChanges } from './lib/unsaved';
import { useActivity } from './features/activity/ActivityControl';
import { activitySummary } from './features/activity/activity';
import { ArticleRow } from './features/reader/ArticleRow';
import { ExpandedArticle } from './features/reader/ExpandedArticle';
import { BulkBar } from './features/reader/BulkBar';
import { useGroupedList } from './features/reader/grouped';
import { GroupedList, useCollapsedGroups } from './features/reader/GroupedList';
import { ListChecksIcon, RefreshIcon, SlidersIcon } from './lib/icons';
import { pullThreshold, usePullToRefresh } from './features/reader/pull';
import { ReaderHeader } from './features/reader/ReaderHeader';
import { SettingsPage, settingsTabFromHash, type SettingsTab } from './features/settings/SettingsPage';
import { filtersFromSearch, filtersToSearch } from './features/reader/filters';
import { useTheme } from './lib/theme';
import { Toolbar } from './features/reader/Toolbar';
import { defaultFilters, message, pageSize, sameFilters, toggleFilters, useArticleList, useCatalogOptions, useListLayout, useListScores, useReaderViews, useViewCounts, useScoreOptions, useScoreThresholds, useSources, type Filters, type OnFilter, type PagePosition, type ReaderView } from './features/reader/data';
import { useLiveUpdates, useOnline, type Changes } from './lib/live';
import { AddReadingListUrl } from './features/reading-list/AddReadingListUrl';
import { LimitBanner } from './features/reader/LimitBanner';
import { Sidebar, SidebarDrawer, useEdgeSwipe } from './features/reader/Sidebar';
import { useWide } from './features/reader/media';
import { useReadingList } from './features/reading-list/useReadingList';

const settingsEntry = 'feedrafterSettingsEntry';
/** The page shown: jumped to by number (`page` at `offset`), then followed by `cursors` pages ("Weiter"). */
type Paging = { page: number; offset: number; cursors: string[] };
const firstPage: Paging = { page: 1, offset: 0, cursors: [] };

export default function App() {
  const online = useOnline();
  const [theme, setTheme] = useTheme();
  const [settingsTab, setSettingsTab] = useState(() => settingsTabFromHash(window.location.hash));
  const reader = settingsTab === null;
  const settingsTabRef = useRef(settingsTab);
  settingsTabRef.current = settingsTab;
  const confirm = useConfirm();
  // Set while leaving the settings after the user agreed to discard unsaved changes; the next history step passes.
  const discardConfirmed = useRef(false);
  useEffect(() => {
    const sync = () => {
      const next = settingsTabFromHash(window.location.hash);
      const leaving = next === null && settingsTabRef.current !== null;
      if (leaving && !discardConfirmed.current && hasUnsavedChanges()) {
        // Browser Back left the settings: stay (a new entry for the open tab) and ask; on "Verwerfen" go back again.
        const tab = settingsTabRef.current!;
        window.history.pushState({ [settingsEntry]: true }, '', `#settings/${tab}`);
        void confirm(discardRequest).then(ok => { if (ok) { discardConfirmed.current = true; window.history.back(); } });
        return;
      }
      setSettingsTab(next);
    };
    window.addEventListener('popstate', sync);
    window.addEventListener('hashchange', sync);
    return () => { window.removeEventListener('popstate', sync); window.removeEventListener('hashchange', sync); };
  }, []);
  const previousReader = useRef(reader);
  const returnToTop = useRef(false);
  useEffect(() => {
    document.title = reader ? 'Feedrafter' : 'Einstellungen – Feedrafter';
    const returned = reader && !previousReader.current;
    previousReader.current = reader;
    if (!returned) return;
    discardConfirmed.current = false;
    setLayoutVersion(n => n + 1);
    setFilterOpen(false);
    if (returnToTop.current) { window.scrollTo(0, 0); returnToTop.current = false; }
    const settings = document.getElementById('nav-settings');
    (settings?.getClientRects().length ? settings : document.getElementById('nav-menu'))?.focus({ preventScroll: true });
  }, [reader]);
  // Filters in the URL (a bookmark, a reload, "Artikel anzeigen" in the settings) win over the start view.
  const [filters, setFilters] = useState<Filters>(() => filtersFromSearch(window.location.search) ?? defaultFilters);
  // The first saved view is the start view. The list waits until the views arrived or failed.
  // Read again on every return from the settings, where views can be added, renamed, reordered or deleted.
  const views = useReaderViews(online && reader);
  // The view last chosen; it can be overwritten with the current filters.
  const [viewId, setViewId] = useState<string | null>(null);
  const [defaultsApplied, setDefaultsApplied] = useState(false);
  if (views.settled && !defaultsApplied) {
    // Adjusted while rendering, so the first list request already uses it. A filter the user changed meanwhile wins.
    setDefaultsApplied(true);
    const start = views.views[0];
    if (start && filters === defaultFilters) { setFilters(start.filters); setViewId(start.id); }
    else setViewId(views.views.find(view => sameFilters(view.filters, filters))?.id ?? null);
  }
  // The URL follows the filters (replacing, not adding history entries); the start view needs no parameters.
  useEffect(() => {
    if (!defaultsApplied || !reader) return;
    const start = views.views[0];
    const search = start && sameFilters(start.filters, filters) ? '' : filtersToSearch(filters);
    if (search !== window.location.search.replace(/^\?/, '')) window.history.replaceState(window.history.state, '', `${window.location.pathname}${search ? `?${search}` : ''}${window.location.hash}`);
  }, [filters, defaultsApplied, views.views, reader]);
  const [paging, setPaging] = useState<Paging>(firstPage);
  const [drawerOpen, setDrawerOpen] = useState(false);
  // Bumped when returning from the settings, where the default layout can change.
  const [layoutVersion, setLayoutVersion] = useState(0);
  const wide = useWide();
  const edgeDrag = useEdgeSwipe(reader && !wide && !drawerOpen, () => setDrawerOpen(true));
  const [editRequest, setEditRequest] = useState<{ n: number; focus: 'view-name' | 'new-view-name' | 'filter-sort' }>({ n: 0, focus: 'view-name' });
  const [filterOpen, setFilterOpen] = useState(false);
  const [filterCount, setFilterCount] = useState(0);
  const position: PagePosition = paging.cursors.length ? { cursor: paging.cursors.at(-1)! } : { offset: paging.offset };
  const pageNumber = paging.page + paging.cursors.length;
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
  const readingList = useReadingList(online, (id, saved) => {
    patchArticle(id, { readingListState: saved ? 'saved' : 'none' });
    // The server queued the Karakeep mirror, if enabled; re-read the row for its state.
    if (saved) void refreshRows([id]);
    // A list that filters by bookmark no longer matches this row; refresh on request, as for other changes.
    if (filters.bookmark) setListStale(true);
  }, setError);
  // 400: an expired cursor restarts at page one; a score that is no longer active is re-read (the fallback below resets the sort).
  const grouping = filters.group !== '';
  const list = useArticleList(filters, position, online && reader && defaultsApplied && !grouping, reload, (sort, hadCursor) => {
    if (sort === 'score') setOptionsVersion(n => n + 1);
    if (hadCursor) { setPaging(firstPage); setNotice('Die Seitenangabe ist abgelaufen. Erste Seite wird angezeigt.'); }
  });
  // Grouped: one card per group, each loading its own articles; a 400 re-reads the scores (the fallback below ungroups).
  const grouped = useGroupedList(filters, online && reader && defaultsApplied, reload, () => setOptionsVersion(n => n + 1));
  const collapsedGroups = useCollapsedGroups(filters);
  // With tag groups the same article can be shown twice; only the copy in this group is expanded.
  const [expandedGroup, setExpandedGroup] = useState<string | null>(null);
  const page = list.page;
  /** The articles on screen: the current page, or every loaded article of the groups. */
  const shown = useMemo(() => grouping ? grouped.items : page?.items ?? [], [grouping, grouped.items, page]);
  const listLoading = grouping ? grouped.loading : list.loading;
  const ids = useMemo(() => page?.items.map(item => item.id) ?? [], [page]);
  // Counts follow every list load and change of the views.
  const defaultLayout = useListLayout(online && reader, layoutVersion);
  const viewCounts = useViewCounts(online && reader, `${list.version}:${grouped.items.length}:${views.views.map(view => view.id).join(',')}:${listStale}`);
  const listScores = useListScores(ids, online && reader, list.version);
  // Reader-only data: settings pages make no reader requests (as before).
  const { activity, failed: activityFailed } = useActivity(online && reader, pulse);
  const sources = useSources(online && reader, optionsVersion);
  const scoreOptions = useScoreOptions(online && reader, optionsVersion);
  const thresholds = useScoreThresholds(online && reader, optionsVersion);
  const catalog = useCatalogOptions(online && reader, optionsVersion);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // Selection mode: rows show checkboxes and a click selects instead of opening; the bulk bar is shown.
  const [selecting, setSelecting] = useState(false);
  // A new page (filters, paging, reload) starts without a selection.
  useEffect(() => { setSelected(new Set()); }, [list.version, grouped.version]);
  const expandedRef = useRef<string | null>(null);
  expandedRef.current = expandedId;
  const readerRef = useRef(true);
  readerRef.current = reader;
  const visibleRef = useRef(new Set<string>());
  visibleRef.current = new Set(shown.map(item => item.id));

  // Keep the list membership, order and score badges fixed until navigation or manual refresh.
  // Read/favorite/outbox and summary badges still update in place; open details retain live feedback.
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
    if (!expandedId) return;
    const settled = grouping ? grouped.groups !== null && !grouped.loading : page !== null && !list.loading;
    if (settled && !shown.some(item => item.id === expandedId)) setExpandedId(null);
  }, [shown, expandedId, grouping, grouped.groups, grouped.loading, page, list.loading]);

  // A sort by score that is no longer active falls back to date.
  useEffect(() => {
    if (!scoreOptions.loaded || filters.sort !== 'score' || scoreOptions.active.some(score => score.id === filters.scoreId)) return;
    setFilters(current => ({ ...current, sort: 'date', scoreId: '' }));
    setPaging(firstPage);
    setNotice('Die gewählte Bewertung ist nicht mehr aktiv. Sortiert nach Datum.');
  }, [scoreOptions.loaded, scoreOptions.active, filters.sort, filters.scoreId]);
  // Likewise a grouping by a score that is no longer active.
  useEffect(() => {
    if (!scoreOptions.loaded || filters.group !== 'score' || scoreOptions.active.some(score => score.id === filters.groupScoreId)) return;
    setFilters(current => ({ ...current, group: '', groupScoreId: '' }));
    setNotice('Die Bewertung der Gruppierung ist nicht mehr aktiv. Die Liste ist nicht mehr gruppiert.');
  }, [scoreOptions.loaded, scoreOptions.active, filters.group, filters.groupScoreId]);

  // Dragging the list down from the very top reloads it, as in most mobile apps.
  const pull = usePullToRefresh(() => { if (online && !listLoading && defaultsApplied) refreshList(); }, reader);

  const sourceName = (id: string | null) => sources.find(source => source.id === id)?.title?.trim() || 'Unbekannte Quelle';
  const sourceIcon = (id: string | null) => sources.find(source => source.id === id)?.iconUrl ?? null;
  const summary = activitySummary(activity, activityFailed, online, live);

  /** From the settings: the reader with every article (read or not) matching `next`, e.g. one source. */
  async function showArticles(next: Partial<Filters>) {
    if (!await mayLeaveSettings()) return;
    const target = { ...defaultFilters, read: 'all' as const, ...next };
    setFilters(target);
    setViewId(views.views.find(view => sameFilters(view.filters, target))?.id ?? null);
    setPaging(firstPage); setNotice('');
    returnToTop.current = true;
    leaveSettings();
  }
  function selectView(view: ReaderView) {
    setFilters(view.filters);
    setViewId(view.id);
    setPaging(firstPage);
    setNotice('');
  }
  function changeFilters(next: Partial<Filters>) {
    setFilters(current => ({ ...current, ...next }));
    setPaging(firstPage);
    setNotice('');
  }
  /** Toggles filters from a chip: applies `next`, or clears it when already applied. Always restarts at the first page. */
  const onFilter: OnFilter = next => {
    setFilters(current => ({ ...current, ...toggleFilters(current, next) }));
    setPaging(firstPage);
    setNotice('');
  };
  /** The logo: the start view (the first saved view) from page one, freshly loaded, at the top. */
  function goHome() {
    const start = views.views[0];
    setFilters(start?.filters ?? defaultFilters);
    setViewId(start?.id ?? null);
    setPaging(firstPage); setNotice(''); setError(''); setExpandedId(null); setFilterOpen(false); setDrawerOpen(false);
    stopSelecting();
    setListStale(false);
    setReload(n => n + 1); setPulse(n => n + 1);
    views.reload();
    window.scrollTo({ top: 0 });
  }
  function refreshList() {
    setPaging(firstPage);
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
    for (const next of byId.values()) patchArticle(next.id, { isRead: next.isRead, isFavorite: next.isFavorite, outboxState: next.outboxState, hasSummary: next.hasSummary, hasFeedback: next.hasFeedback, karakeepState: next.karakeepState, readingListState: next.readingListState, durationSeconds: next.durationSeconds });
  }
  function patchArticle(id: string, patch: Partial<Article>) {
    list.setPage(current => current && { ...current, items: current.items.map(item => item.id === id ? { ...item, ...patch } : item) });
    grouped.patch(id, patch);
  }
  function selectArticle(article: Article, value: boolean) {
    setSelected(current => { const next = new Set(current); if (value) next.add(article.id); else next.delete(article.id); return next; });
  }
  function setBusyFor(id: string, value: boolean) {
    setBusy(current => ({ ...current, [id]: value }));
  }
  function startSelecting() {
    setSelecting(true);
    setExpandedId(null);
  }
  function stopSelecting() {
    setSelecting(false);
    setSelected(new Set());
  }
  /** Paging; the list starts at its top again. */
  function goTo(next: Paging) {
    setPaging(next);
    setNotice('');
    document.getElementById('list-heading')?.scrollIntoView({ block: 'start' });
  }
  function toggleExpanded(id: string, group: string | null = null) {
    const open = expandedId === id && expandedGroup === group;
    setExpandedId(open ? null : id);
    setExpandedGroup(open ? null : group);
    // Opening is neutral feedback; it only keeps a later "read" from counting as skipped.
    if (!open) reportOpened(id, 'opened', online);
  }
  function openSettings() {
    window.history.pushState({ [settingsEntry]: true }, '', '#settings');
    setSettingsTab('general');
  }
  function selectSettingsTab(tab: SettingsTab) {
    window.history.replaceState(window.history.state, '', `#settings/${tab}`);
    setSettingsTab(tab);
  }
  /** True when nothing is unsaved in the settings or the user agreed to discard it. */
  async function mayLeaveSettings() {
    if (!hasUnsavedChanges()) return true;
    if (!await confirm(discardRequest)) return false;
    discardConfirmed.current = true;
    return true;
  }
  async function backToReader() {
    if (!await mayLeaveSettings()) return;
    leaveSettings();
  }
  function leaveSettings() {
    if (window.history.state?.[settingsEntry]) { window.history.back(); return; }
    window.history.replaceState(window.history.state, '', `${window.location.pathname}${window.location.search}`);
    setSettingsTab(null);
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
  /** Marks for the outbox, or unmarks; a done article is marked again. */
  async function toggleOutbox(article: Article) {
    if (!online || busy[article.id]) return;
    setBusyFor(article.id, true); setError('');
    try {
      const updated = await request<Pick<Article, 'outboxState'>>(`/api/v1/articles/${encodeURIComponent(article.id)}/outbox`, mutation('PUT', { marked: article.outboxState !== 'marked' }));
      patchArticle(article.id, { outboxState: updated.outboxState });
    } catch (e) {
      setError(`Weitergeben nicht bestätigt; die Liste wird neu geladen: ${message(e)}`);
      setReload(n => n + 1);
    } finally { setBusyFor(article.id, false); }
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

  if (settingsTab) return <div className="min-h-screen bg-slate-100 text-slate-900"><SettingsPage tab={settingsTab} onTab={selectSettingsTab} online={online} onBack={() => void backToReader()} onShowArticles={next => void showArticles(next)} theme={theme} onTheme={setTheme}
    readingList={readingList} /></div>;

  const visibleGroups = (grouped.groups ?? []).filter(group => group.count > 0);
  const allCollapsed = visibleGroups.length > 0 && visibleGroups.every(group => collapsedGroups.collapsed.has(group.key));
  const totalPages = page?.total === undefined ? null : Math.max(1, Math.ceil(page.total / pageSize));
  const startFilters = views.views[0]?.filters ?? defaultFilters;
  const emptyAction = 'min-h-11 rounded-lg border border-slate-300 bg-surface px-3 text-sm font-medium text-brand-800 hover:bg-brand-50 disabled:opacity-50 sm:min-h-9';
  const retry = <button type="button" disabled={!online} onClick={() => setReload(n => n + 1)} className="font-medium underline underline-offset-2 disabled:opacity-50">Erneut versuchen</button>;
  const emptyList = <div className="mt-3 flex flex-col items-center gap-3 rounded-xl border border-dashed border-slate-300 bg-surface p-6 text-center text-slate-600">
    <Logo className="size-10 opacity-60" />
    <p>{filters.bookmark === 'with' ? 'Keine passenden Artikel mit Lesezeichen.' : 'Keine passenden Artikel. Ändere Suche oder Filter oder importiere neue Artikel.'}</p>
    {<div className="flex flex-wrap justify-center gap-2">
        {!sameFilters(filters, startFilters) && <button type="button" onClick={() => { setFilters(startFilters); setViewId(views.views[0]?.id ?? null); setPaging(firstPage); setNotice(''); }} className={emptyAction}>Zur Startansicht</button>}
        {filters.read === 'unread' && <button type="button" onClick={() => changeFilters({ read: 'all' })} className={emptyAction}>Auch gelesene zeigen</button>}
        <button type="button" disabled={!online || importing} onClick={() => void startImport()} className={emptyAction}>Neue Artikel importieren</button>
      </div>}
  </div>;
  /** One list row; `group` is the group it is shown in (grouped list) or null (one page). */
  function row(item: Article, group: string | null) {
    const expanded = expandedId === item.id && expandedGroup === group;
    const scores = group === null ? listScores.scores[item.id] : grouped.scores[item.id];
    const saveState = readingList.stateOf(item);
    const rowFilters = filters;
    return <ArticleRow key={group === null ? item.id : `${group}:${item.id}`} domId={group === null ? item.id : `${group.replace(/[^a-zA-Z0-9-]/g, '-')}-${item.id}`}
      article={item} expanded={expanded} online={online} busy={!!busy[item.id]} layout={rowLayout}
      sourceName={sourceName(item.sourceId)} sourceIcon={sourceIcon(item.sourceId)} filters={rowFilters} onFilter={onFilter}
      scores={scores} scoresFailed={group === null ? listScores.failed : grouped.scoresFailed} definitions={scoreOptions.active} thresholds={thresholds}
      onToggle={id => toggleExpanded(id, group)} onRead={article => void toggleRead(article)} onFavorite={article => void toggleFavorite(article)} onOutbox={article => void toggleOutbox(article)}
      selecting={selecting} selected={selected.has(item.id)} onSelect={selectArticle}
      onChanged={article => { if (expanded) setToken(n => n + 1); void refreshRows([article.id]); }}
      readingList={{ state: saveState, busy: !!readingList.submitting[item.id],
        onSave: article => { setError(''); void readingList.save(article.id); },
        onRemove: article => { setError(''); void readingList.remove(article.id); } }}>
      {actions => expanded && <ExpandedArticle article={item} actions={actions} online={online} token={token} scores={scoreOptions.active}
        scoreBadges={<ArticleScores scores={scores} definitions={scoreOptions.active} thresholds={thresholds} unavailable={!scores && (!online || (group === null ? listScores.failed : grouped.scoresFailed))} />}
        readingList={readingList} filters={rowFilters} sourceIcon={sourceIcon(item.sourceId)} onFilter={onFilter}
        onCategoryChanged={category => { patchArticle(item.id, { category }); if (filters.categories.length || filters.group === 'category') setListStale(true); }}
        onFeedbackChanged={() => { void refreshRows([item.id]); if (filters.feedback) setListStale(true); }} />}
    </ArticleRow>;
  }

  const activeView = views.views.find(view => sameFilters(view.filters, filters)) ?? null;
  const rowLayout = resolveRow(wide ? 'desktop' : 'mobile', defaultLayout, activeView?.layout ?? null);
  const sidebarProps = {
    views: views.views, activeId: activeView?.id ?? null, counts: viewCounts, online,
    add: <AddReadingListUrl online={online} readingList={readingList} onSaved={refreshList} />,
    onSelect: selectView,
    onEdit: () => setEditRequest(current => ({ n: current.n + 1, focus: 'view-name' })),
    onNew: () => setEditRequest(current => ({ n: current.n + 1, focus: 'new-view-name' })),
  };
  const pager = 'inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-slate-300 bg-surface px-3 font-medium disabled:opacity-50';
  return <div className="min-h-screen bg-slate-100 text-slate-900">
    <ReaderHeader summary={summary} activity={activity} activityFailed={activityFailed} online={online} importing={importing}
      listStale={listStale} refreshing={listLoading || !defaultsApplied} onRefresh={refreshList}
      onImport={() => void startImport()} onSettings={openSettings} onLists={() => setDrawerOpen(true)} onHome={goHome} />
    <SidebarDrawer open={drawerOpen} drag={edgeDrag} onClose={() => setDrawerOpen(false)} {...sidebarProps} />
    {pull > 0 && <div aria-hidden="true" className="pointer-events-none fixed inset-x-0 z-20 flex justify-center" style={{ top: `${3.5 + pull / 16}rem` }}>
      <span className={`grid size-10 place-items-center rounded-full bg-surface shadow-md ring-1 ring-slate-200 ${pull >= pullThreshold ? 'text-brand-700' : 'text-slate-400'}`}
        style={{ transform: `rotate(${pull * 3}deg)` }}><RefreshIcon /></span>
    </div>}
    <div className="mx-auto flex w-full max-w-7xl gap-6 px-3 sm:px-6">
    <Sidebar {...sidebarProps} />
    <main className="w-full min-w-0 max-w-5xl flex-1 space-y-3 py-4">
      {!online && <p role="status" className="rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200">Offline. Bereits geladene Artikel bleiben sichtbar; Änderungen und Importe sind nicht möglich.</p>}
      {error && <div role="alert" className="flex items-start gap-2 rounded-lg bg-red-50 py-1 pl-4 pr-1 text-sm text-red-800 ring-1 ring-red-200">
        <p className="min-w-0 flex-1 py-2">{error}</p>
        <button type="button" aria-label="Meldung schließen" title="Meldung schließen" onClick={() => setError('')} className="grid size-11 shrink-0 place-items-center rounded-lg hover:bg-red-100 sm:size-9"><span aria-hidden="true">×</span></button>
      </div>}
      <LimitBanner online={online && reader} version={activity} />
      {<Toolbar filters={filters} views={views.views} viewId={viewId} online={online} editRequest={editRequest} defaultLayout={defaultLayout} open={filterOpen} onOpenChange={setFilterOpen} onActiveCount={setFilterCount} onViewsChanged={id => { views.reload(); setViewId(id); }} sources={sources} tags={catalog.tags} categories={catalog.categories} scores={scoreOptions.active} status={notice} onChange={changeFilters} />}
      <section aria-labelledby="list-heading" aria-busy={listLoading}>
        <div className="flex min-h-11 items-center justify-between gap-3">
          <h2 id="list-heading" className="scroll-mt-20 text-base font-semibold">Artikel{selecting && <span className="ml-2 text-sm font-normal text-slate-600">{selected.size} ausgewählt</span>}</h2>
          <div className="flex items-center gap-2">
            {(listLoading || (online && !defaultsApplied)) && <span role="status" className="text-sm text-slate-500">Lädt…</span>}
            {grouping && visibleGroups.length > 1 && <button type="button" onClick={() => collapsedGroups.setAll(visibleGroups.map(group => group.key), !allCollapsed)}
              className="min-h-11 rounded-lg px-2 text-sm font-medium text-brand-800 hover:bg-brand-50 sm:min-h-8">{allCollapsed ? 'Alle ausklappen' : 'Alle einklappen'}</button>}
            <button type="button" id="list-filter" aria-label={filterCount ? `Filter ${filterCount}` : 'Filter'} aria-expanded={filterOpen} aria-controls="filter-panel"
              title={`Filter, Sortierung und Gruppierung${filterCount ? ` (${filterCount} aktiv)` : ''}`}
              onClick={() => { if (filterOpen) setFilterOpen(false); else setEditRequest(current => ({ n: current.n + 1, focus: 'filter-sort' })); }}
              className={`relative grid size-11 place-items-center rounded-lg sm:size-9 ${filterOpen ? 'bg-brand-100 text-brand-900' : 'text-brand-800 hover:bg-brand-50'}`}>
              <SlidersIcon />{filterCount > 0 && <span aria-hidden="true" className="absolute -top-0.5 -right-0.5 grid min-w-4 place-items-center rounded-full bg-primary px-1 text-[0.65rem] font-semibold leading-4 text-white">{filterCount}</span>}
            </button>
            {shown.length > 0 && <button type="button" onClick={() => selecting ? stopSelecting() : startSelecting()} aria-label={selecting ? 'Fertig' : 'Auswählen'} aria-pressed={selecting}
              title={selecting ? 'Auswahlmodus beenden' : 'Mehrere Artikel auswählen'}
              className={`grid size-11 place-items-center rounded-lg sm:size-9 ${selecting ? 'bg-primary text-white hover:bg-primary-hover' : 'text-brand-800 hover:bg-brand-50'}`}>
              <ListChecksIcon />
            </button>}
          </div>
        </div>
        {grouping ? <>
          {grouped.error && <p role="alert" className="mt-2 text-sm text-red-800">{grouped.error} {retry}</p>}
          {grouped.groups && visibleGroups.length === 0 && emptyList}
          {grouped.groups && <GroupedList filters={filters} thresholds={thresholds} invert={!!scoreOptions.active.find(score => score.id === filters.groupScoreId)?.lowerIsBetter} groups={grouped.groups} entries={grouped.entries} collapsed={collapsedGroups.collapsed} online={online}
            onToggle={collapsedGroups.toggle} onLoad={grouped.load} renderRow={(item, group) => row(item, group)} />}
          {grouped.truncated && <p className="mt-2 text-sm text-slate-600">Es gibt mehr Gruppen; angezeigt werden die größten. Grenze die Liste mit Filtern weiter ein, um die übrigen zu sehen.</p>}
        </> : <>
          {list.error && <p role="alert" className="mt-2 text-sm text-red-800">{list.error} {retry}</p>}
          {page && page.items.length === 0 && emptyList}
          <ul className="mt-2 overflow-hidden rounded-xl border border-slate-200 bg-surface shadow-sm empty:hidden">{page?.items.map(item => row(item, null))}</ul>
          {page && (pageNumber > 1 || page.nextCursor) && <nav aria-label="Seiten" className="mt-3 flex items-center justify-center gap-1.5 text-sm text-slate-700">
            <button type="button" aria-label="Erste Seite" title="Erste Seite" disabled={!online || list.loading || pageNumber === 1} onClick={() => goTo(firstPage)} className={pager}>«</button>
            <button type="button" aria-label="Vorherige Seite" title="Vorherige Seite" disabled={!online || list.loading || pageNumber === 1}
              onClick={() => goTo(paging.cursors.length ? { ...paging, cursors: paging.cursors.slice(0, -1) } : { page: paging.page - 1, offset: Math.max(0, paging.offset - pageSize), cursors: [] })} className={pager}>‹<span className="sr-only sm:not-sr-only sm:ml-1">Zurück</span></button>
            <span aria-current="page" className="min-w-24 px-2 text-center tabular-nums">Seite {pageNumber}{totalPages !== null && ` von ${Math.max(totalPages, pageNumber)}`}</span>
            <button type="button" aria-label="Nächste Seite" title="Nächste Seite" disabled={!online || list.loading || !page.nextCursor}
              onClick={() => { if (page.nextCursor) goTo({ ...paging, cursors: [...paging.cursors, page.nextCursor] }); }} className={pager}><span className="sr-only sm:not-sr-only sm:mr-1">Weiter</span>›</button>
            <button type="button" aria-label="Letzte Seite" title="Letzte Seite" disabled={!online || list.loading || !page.nextCursor || totalPages === null || pageNumber >= totalPages}
              onClick={() => { if (totalPages !== null) goTo({ page: totalPages, offset: (totalPages - 1) * pageSize, cursors: [] }); }} className={pager}>»</button>
          </nav>}
        </>}
      </section>
    </main>
    </div>
    {selecting && <BulkBar articles={shown.filter(item => selected.has(item.id))} shown={shown.length} online={online} readingList={readingList}
      onSelectAll={() => setSelected(new Set(shown.map(item => item.id)))} onSelectNone={() => setSelected(new Set())} onExit={stopSelecting}
      onPatch={patchArticle} onDone={text => { setNotice(text); setSelected(new Set()); }} onError={text => { setError(text); setReload(n => n + 1); }} />}
  </div>;
}
