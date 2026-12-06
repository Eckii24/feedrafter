import { useEffect, useMemo, useRef, useState } from 'react';
import { mutation, request, type Article } from './api';
import { ActionBar } from './ActionBar';
import { ActivityButton, ActivityPanel } from './ActivityControl';
import { activitySummary } from './activity';
import { ArticleRow } from './ArticleRow';
import { ExpandedArticle } from './ExpandedArticle';
import { CheckIcon } from './icons';
import { SettingsPage } from './SettingsPage';
import { Toolbar } from './Toolbar';
import { defaultFilters, message, useActivity, useArticleList, useListScores, useReaderDefaults, useScoreOptions, useSources, type Filters } from './data';
import { useLiveUpdates, useOnline, type Changes } from './live';
import { useKarakeep } from './useKarakeep';

type View = 'reader' | 'settings';

export default function App() {
  const online = useOnline();
  const [view, setView] = useState<View>('reader');
  const [filters, setFilters] = useState<Filters>(defaultFilters);
  // The saved reader defaults are the starting filters. The list waits until they arrived or failed.
  const readerDefaults = useReaderDefaults(online);
  const [defaultsApplied, setDefaultsApplied] = useState(false);
  if (readerDefaults.settled && !defaultsApplied) {
    // Adjusted while rendering, so the first list request already uses them. A filter the user changed meanwhile wins.
    setDefaultsApplied(true);
    setFilters(current => current === defaultFilters ? { ...current, ...readerDefaults.defaults } : current);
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
  const [panelOpen, setPanelOpen] = useState(false);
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
  const listScores = useListScores(ids, online && reader, reload);
  // Reader-only data: settings pages make no reader requests (as before).
  const { activity, failed: activityFailed } = useActivity(online && reader, pulse);
  const sources = useSources(online && reader, optionsVersion);
  const scoreOptions = useScoreOptions(online && reader, optionsVersion);
  const karakeep = useKarakeep(expandedId, online);
  const expandedRef = useRef<string | null>(null);
  expandedRef.current = expandedId;
  const readerRef = useRef(true);
  readerRef.current = view === 'reader';
  const visibleRef = useRef(new Set<string>());
  visibleRef.current = new Set(ids);

  // Events mark what changed, applied at most once per second. Unscoped changes reload the list; article changes
  // refresh only their rows in place, so a row marked as read keeps its place until navigation or reload.
  const live = useLiveUpdates((changes: Changes) => {
    if (!readerRef.current) return;
    if (changes.activity) setPulse(n => n + 1);
    if (changes.all) setReload(n => n + 1);
    else {
      const rows = changes.visible ? [...visibleRef.current] : [...changes.ids].filter(id => visibleRef.current.has(id));
      if (rows.length) void refreshRows(rows);
    }
    const open = expandedRef.current;
    if (open && (changes.all || changes.ids.has(open))) setToken(n => n + 1);
  });

  // Import finished: new articles may be on the list now.
  const importActive = activity?.import ? ['queued', 'running'].includes(activity.import.status) : false;
  const wasImporting = useRef(false);
  useEffect(() => {
    if (wasImporting.current && !importActive) setReload(n => n + 1);
    wasImporting.current = importActive;
  }, [importActive]);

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

  const sourceName = (id: string | null) => sources.find(source => source.id === id)?.title?.trim() || 'Unbekannte Quelle';
  const sourceIcon = (id: string | null) => sources.find(source => source.id === id)?.iconUrl ?? null;
  const summary = activitySummary(activity, activityFailed, online, live);

  function changeFilters(next: Partial<Filters>) {
    setFilters(current => ({ ...current, ...next }));
    setCursors([]);
    setNotice('');
  }
  /** Refreshes row metadata and scores in place; the list is neither reloaded nor reordered. */
  async function refreshRows(rowIds: string[]) {
    listScores.refresh(rowIds);
    const fresh = await Promise.all(rowIds.map(id => request<Article>(`/api/v1/articles/${encodeURIComponent(id)}`).catch(() => null)));
    const byId = new Map(fresh.flatMap(article => article ? [[article.id, article] as const] : []));
    if (byId.size === 0) return;
    list.setPage(current => current && { ...current, items: current.items.map(item => {
      const next = byId.get(item.id);
      return next ? { ...item, isRead: next.isRead, isFavorite: next.isFavorite, mailState: next.mailState, hasSummary: next.hasSummary } : item;
    }) });
  }
  function patchArticle(id: string, patch: Partial<Article>) {
    list.setPage(current => current && { ...current, items: current.items.map(item => item.id === id ? { ...item, ...patch } : item) });
  }
  function setBusyFor(id: string, value: boolean) {
    setBusy(current => ({ ...current, [id]: value }));
  }
  function toggleExpanded(id: string) {
    setExpandedId(current => current === id ? null : id);
  }
  function backToReader(focusId: string) {
    setView('reader');
    setOptionsVersion(n => n + 1);
    requestAnimationFrame(() => document.getElementById(focusId)?.focus());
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

  if (view === 'settings') return <div className="min-h-screen bg-slate-100 text-slate-900"><SettingsPage online={online} onBack={() => backToReader('nav-settings')} /></div>;

  const pager = 'inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-slate-300 bg-white px-3 font-medium disabled:opacity-50';
  const headerButton = 'inline-flex min-h-11 items-center rounded-lg px-3 text-sm font-medium text-white hover:bg-white/10 disabled:opacity-50';
  return <div className="min-h-screen bg-slate-100 text-slate-900">
    <header className="sticky top-0 z-30 bg-brand-800 text-white shadow-md">
      <div className="relative mx-auto flex max-w-5xl flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2 sm:px-6">
        <div className="mr-auto flex min-w-0 items-center gap-2.5">
          <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-xl bg-brand-200 font-serif text-lg font-bold text-brand-800">F</span>
          <h1 className="text-base font-semibold leading-tight">Feedrafter</h1>
        </div>
        <ActivityButton summary={summary} open={panelOpen} onToggle={() => setPanelOpen(open => !open)} />
        <button type="button" className="inline-flex min-h-11 items-center rounded-lg bg-brand-200 px-3 text-sm font-semibold text-brand-900 hover:bg-brand-100 disabled:opacity-50" disabled={!online || importing} onClick={() => void startImport()}>Importieren</button>
        <button id="nav-settings" type="button" className={headerButton} onClick={() => setView('settings')}>Einstellungen</button>
        {panelOpen && <ActivityPanel activity={activity} failed={activityFailed} onClose={() => setPanelOpen(false)} />}
      </div>
    </header>
    <main className="mx-auto w-full max-w-5xl space-y-3 px-3 py-4 sm:px-6">
      {!online && <p role="status" className="rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200">Offline. Bereits geladene Artikel bleiben sichtbar; Änderungen und Importe sind nicht möglich.</p>}
      {error && <p role="alert" className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-800 ring-1 ring-red-200">{error}</p>}
      <Toolbar filters={filters} sources={sources} scores={scoreOptions.active} status={notice} onChange={changeFilters} />
      <section aria-labelledby="list-heading" aria-busy={list.loading}>
        <div className="flex items-center justify-between gap-3">
          <h2 id="list-heading" className="text-base font-semibold">Artikel</h2>
          <div className="flex items-center gap-2">
            {(list.loading || (online && !defaultsApplied)) && <span role="status" className="text-sm text-slate-500">Lädt…</span>}
          </div>
        </div>
        {list.error && <p role="alert" className="mt-2 text-sm text-red-800">{list.error}</p>}
        {page && page.items.length === 0 && <p className="mt-3 rounded-xl border border-dashed border-slate-300 bg-white p-6 text-center text-slate-600">Keine passenden Artikel. Ändere Suche oder Filter oder importiere neue Artikel.</p>}
        <ul className="mt-2 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
          {page?.items.map(item => <ArticleRow key={item.id} article={item} expanded={expandedId === item.id} online={online} busy={!!busy[item.id]}
            sourceName={sourceName(item.sourceId)} sourceIcon={sourceIcon(item.sourceId)} scores={listScores.scores[item.id]} scoresFailed={listScores.failed} definitions={scoreOptions.active}
            onToggle={toggleExpanded} onRead={article => void toggleRead(article)} onFavorite={article => void toggleFavorite(article)} onMail={article => void toggleMail(article)}>
            {expandedId === item.id && <ExpandedArticle article={item} online={online} token={token} scores={scoreOptions.active}
              karakeep={karakeep} onCategoryChanged={category => patchArticle(item.id, { category })} />}
          </ArticleRow>)}
        </ul>
      </section>
    </main>
    <ActionBar label="Listenaktionen">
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
        className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-brand-800 hover:bg-brand-50 disabled:opacity-50">
        <CheckIcon /><span aria-hidden="true" className="sm:hidden">{markable > 0 ? `(${markable})` : ''}</span>
        <span className="sr-only sm:not-sr-only">Seite als gelesen markieren{markable > 0 ? ` (${markable})` : ''}</span>
      </button>
    </ActionBar>
  </div>;
}
