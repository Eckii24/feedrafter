import { useCallback, useEffect, useRef, useState } from 'react';
import { HttpError, request, type Article, type Page, type Run } from './api';
import { CatalogSettings } from './CatalogSettings';
import { PreferenceSettings } from './PreferenceSettings';
import { ArticleScores, type ListScoreResult } from './ArticleScores';
import { formatScore } from './formatScore';
import { useKarakeep } from './useKarakeep';
import { ArticleDetail } from './ArticleDetail';
import { kindText } from './labels';

type Filters = { read: string; kind: string; source: string; title: string; sort: string; direction: string; scoreId: string };
type Source = { id: string; title: string | null };
type ScoreOption = { id: string; name: string; active: boolean; deletedAt: string | null };
const defaults: Filters = { read: 'unread', kind: '', source: '', title: '', sort: 'date', direction: 'desc', scoreId: '' };
const json = (body: object): RequestInit => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
function message(error: unknown) { return error instanceof Error ? error.message : 'Request failed'; }
function date(value: string | null) { return value && !Number.isNaN(Date.parse(value)) ? new Date(value).toLocaleDateString() : 'Date unknown'; }

export default function App() {
  const [settings, setSettings] = useState(false);
  const [preferences, setPreferences] = useState(false);
  const [sources, setSources] = useState<Source[]>([]);
  const [scores, setScores] = useState<ScoreOption[]>([]);
  const [scoresUnavailable, setScoresUnavailable] = useState(false);
  const [draft, setDraft] = useState(defaults);
  const [filters, setFilters] = useState(defaults);
  const [cursors, setCursors] = useState<string[]>([]);
  const [page, setPage] = useState<Page | null>(null);
  const [listScores, setListScores] = useState<{ page: Page; items: Map<string, ListScoreResult[]>; failed: boolean } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<Article | null>(null);
  const [online, setOnline] = useState(navigator.onLine);
  const [error, setError] = useState('');
  const [listStatus, setListStatus] = useState('');
  const [mailError, setMailError] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  // Bumped by activity.changed: refreshes list scores in place (no page or cursor reset).
  const [activity, setActivity] = useState(0);
  const [catalogChanges, setCatalogChanges] = useState(0);
  const [runId, setRunId] = useState<string | null>(null);
  const [run, setRun] = useState<Run | null>(null);
  const karakeep = useKarakeep(selected, online);
  const listSequence = useRef(0);
  const scoresSequence = useRef(0);
  const detailSequence = useRef(0);
  const backRef = useRef<HTMLButtonElement>(null);
  const settingsRef = useRef<HTMLButtonElement>(null);
  const preferencesRef = useRef<HTMLButtonElement>(null);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  // Source names are needed for the list, the filter and the detail view.
  const needsSources = true;
  const invalidate = useCallback(() => { setCursors([]); setRefresh(n => n + 1); }, []);

  useEffect(() => {
    if (selected && window.matchMedia('(max-width: 700px)').matches) backRef.current?.focus();
  }, [selected]);
  useEffect(() => {
    const on = () => { setOnline(true); invalidate(); };
    const off = () => setOnline(false);
    window.addEventListener('online', on); window.addEventListener('offline', off);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); };
  }, [invalidate]);
  useEffect(() => {
    const events = new EventSource('/api/v1/events');
    const bump = () => setActivity(n => n + 1);
    // A (re)connect may have missed messages: reload everything, but keep the current page.
    events.onopen = () => setRefresh(n => n + 1);
    events.onmessage = (event?: MessageEvent) => {
      type Message = { type?: string; articleIds?: unknown };
      let data: Message | null;
      try { data = typeof event?.data === 'string' ? JSON.parse(event.data) as Message : null; } catch { data = null; }
      if (data?.type !== 'activity.changed') { setRefresh(n => n + 1); return; }
      bump();
      // The open article reloads only when its own tasks changed.
      if (Array.isArray(data.articleIds) && selectedRef.current && data.articleIds.includes(selectedRef.current)) setRefresh(n => n + 1);
    };
    return () => events.close();
  }, []);
  useEffect(() => {
    if (!online || settings || preferences || !needsSources) return;
    let current = true;
    request<{ items: Source[] }>('/api/v1/sources').then(result => {
      if (current) setSources(result.items);
    }).catch(() => { if (current) setSources([]); });
    return () => { current = false; };
  }, [online, settings, preferences, needsSources]);
  useEffect(() => {
    if (!online || settings || preferences) return;
    let current = true;
    const seq = ++scoresSequence.current;
    request<{ items: ScoreOption[] }>('/api/v1/scores').then(result => {
      if (!current || seq !== scoresSequence.current) return;
      const active = result.items.filter(score => score.active && !score.deletedAt);
      setScores(result.items); setScoresUnavailable(false);
      const available = (id: string) => active.some(score => score.id === id);
      setDraft(value => value.sort === 'score' && value.scoreId && !available(value.scoreId) ? { ...value, sort: 'date', scoreId: '' } : value);
      setFilters(value => value.sort === 'score' && !available(value.scoreId) ? { ...value, sort: 'date', scoreId: '' } : value);
      setCursors(value => value.length ? [] : value);
    }).catch(() => { if (current && seq === scoresSequence.current) { setScores([]); setScoresUnavailable(true); } });
    return () => { current = false; };
  }, [online, settings, preferences]);
  useEffect(() => {
    if (!online) return;
    const seq = ++listSequence.current;
    const query = new URLSearchParams({ read: filters.read, sort: filters.sort, direction: filters.direction, limit: '30' });
    if (filters.kind) query.set('kind', filters.kind);
    if (filters.source) query.set('source', filters.source);
    if (filters.title) query.set('title', filters.title);
    if (filters.sort === 'score') query.set('scoreId', filters.scoreId);
    if (cursors.length) query.set('cursor', cursors[cursors.length - 1]);
    setLoading(true);
    request<Page>(`/api/v1/articles?${query}`).then(result => { if (seq === listSequence.current) { setPage(result); setError(''); } }).catch(async e => {
      if (seq !== listSequence.current) return;
      if (!(e instanceof HttpError) || e.status !== 400 || filters.sort !== 'score') { setError(message(e)); return; }
      setPage(null);
      const scoreSeq = ++scoresSequence.current;
      try {
        const result = await request<{ items: ScoreOption[] }>('/api/v1/scores');
        if (seq !== listSequence.current || scoreSeq !== scoresSequence.current) return;
        const active = result.items.filter(score => score.active && !score.deletedAt);
        setScores(result.items); setScoresUnavailable(false);
        if (!active.some(score => score.id === filters.scoreId)) {
          setDraft(value => value.sort === 'score' && value.scoreId === filters.scoreId ? { ...value, sort: 'date', scoreId: '' } : value);
          setFilters(value => ({ ...value, sort: 'date', scoreId: '' }));
          setCursors([]); setError(''); setListStatus('Selected score is no longer active. Showing articles sorted by date.');
        } else if (cursors.length) {
          setCursors([]); setError(''); setListStatus('The score page expired. Showing the first page.');
        } else {
          setListStatus(''); setError(`Could not load score-sorted articles: ${message(e)}`);
        }
      } catch (catalogError) {
        if (seq !== listSequence.current || scoreSeq !== scoresSequence.current) return;
        setScoresUnavailable(true); setListStatus('');
        setError(`Could not refresh scores after the article request failed: ${message(catalogError)}`);
      }
    }).finally(() => { if (seq === listSequence.current) setLoading(false); });
    return () => { listSequence.current++; };
  }, [filters, cursors, refresh, online]);
  useEffect(() => {
    if (!online || !page || !page.items.length) return;
    let current = true;
    const ids = page.items.map(item => item.id).join(',');
    request<{ items: { articleId: string; scores: ListScoreResult[] }[] }>(`/api/v1/article-scores?ids=${encodeURIComponent(ids)}`)
      .then(result => { if (current) setListScores({ page, items: new Map(result.items.map(item => [item.articleId, item.scores])), failed: false }); })
      .catch(() => { if (current) setListScores({ page, items: new Map(), failed: true }); });
    return () => { current = false; };
  }, [page, online, activity]);
  useEffect(() => {
    if (!selected || !online) return;
    const seq = ++detailSequence.current;
    request<Article>(`/api/v1/articles/${encodeURIComponent(selected)}`).then(result => { if (seq === detailSequence.current) setDetail(result); }).catch(e => { if (seq === detailSequence.current) setError(message(e)); });
    return () => { detailSequence.current++; };
  }, [selected, refresh, online]);
  useEffect(() => {
    if (!runId || !online) return;
    let active = true;
    const update = () => request<Run>(`/api/v1/pipeline/runs/${encodeURIComponent(runId)}`).then(result => { if (active) setRun(result); }).catch(e => { if (active) setError(message(e)); });
    void update(); const timer = window.setInterval(update, 3000);
    return () => { active = false; window.clearInterval(timer); };
  }, [runId, refresh, online]);
  async function changeRead() {
    if (!detail || !online || !navigator.onLine || busy) return;
    setBusy(true); setError('');
    try {
      const result = await request<Article>(`/api/v1/articles/${encodeURIComponent(detail.id)}`, { ...json({ isRead: !detail.isRead }), method: 'PATCH' });
      if (selectedRef.current === result.id) setDetail(result);
      invalidate();
    } catch (e) { setError(`Could not confirm read state; refresh to check: ${message(e)}`); }
    finally { setBusy(false); }
  }
  async function changeMailSelection() {
    if (!detail || detail.mailState === 'sent' || !online || !navigator.onLine || busy) return;
    setBusy(true); setError('');
    try {
      const result = await request<Article>(`/api/v1/articles/${encodeURIComponent(detail.id)}/mail-selection`, { ...json({ selected: detail.mailState !== 'selected' }), method: 'PUT' });
      if (selectedRef.current === result.id) setDetail(result);
      setMailError('');
      invalidate();
    } catch (e) { setMailError(`Could not confirm mail selection; refresh to check: ${message(e)}`); invalidate(); }
    finally { setBusy(false); }
  }
  async function startImport() {
    if (!online || !navigator.onLine || busy) return;
    setBusy(true); setError('');
    try { const result = await request<{ runId: string }>('/api/v1/pipeline/runs', json({})); setRun(null); setRunId(result.runId); }
    catch (e) { setError(`Could not confirm import start: ${message(e)}`); }
    finally { setBusy(false); }
  }
  const sourceName = (id: string | null) => sources.find(source => source.id === id)?.title?.trim() || 'Unbekannte Quelle';
  if (settings) return <CatalogSettings online={online} onBack={() => { setSettings(false); requestAnimationFrame(() => settingsRef.current?.focus()); }} />;
  if (preferences) return <PreferenceSettings online={online} onBack={() => { setPreferences(false); requestAnimationFrame(() => preferencesRef.current?.focus()); }} />;
  return <>
    <header className="top"><div className="brand"><span className="brand-mark" aria-hidden="true">F</span><div><h1>Feedrafter</h1><p>Dein Lesebereich</p></div></div><nav className="top-actions" aria-label="Navigation"><button ref={settingsRef} onClick={() => setSettings(true)}>Katalog</button><button ref={preferencesRef} onClick={() => setPreferences(true)}>Einstellungen</button><button className="import-button" disabled={!online || busy} onClick={() => void startImport()}>Jetzt importieren</button></nav></header>
    {!online && <div className="notice" role="status">Offline. Bereits geladene Artikel bleiben sichtbar; Änderungen und Importe sind nicht möglich.</div>}
    {error && <div className="error" role="alert">{error}</div>}
    {listStatus && <div className="notice" role="status">{listStatus}</div>}
    {mailError && <div className="error" role="alert">{mailError}</div>}
    {runId && <section className="run" aria-live="polite"><strong>Import</strong> {run ? <>{run.status} · {run.phase} · fetched {run.fetchedCount}, confirmed {run.confirmedCount}, pending {run.pendingCount}{run.errorCode && <> · Error: {run.errorCode}</>}</> : 'Fortschritt wird geladen…'}</section>}
    <main className={`layout ${selected ? 'show-detail' : ''}`}>
      <section className="list" aria-label="Artikelliste">
        <div className="list-heading"><div><p className="eyebrow">Deine Leseliste</p><h2>Artikel</h2></div>{loading && <span role="status">Lädt…</span>}</div>
        <details className="filter-panel"><summary>Suche &amp; Filter</summary>
        <form className="filters" onSubmit={e => { e.preventDefault(); setListStatus(''); setCursors([]); setPage(null); setFilters({ ...draft, source: draft.source.trim(), title: draft.title.trim() }); }}>
          <label>Titel suchen<input maxLength={200} value={draft.title} onChange={e => setDraft({ ...draft, title: e.target.value })} /></label>
          <label>Quelle<select value={draft.source} onChange={e => setDraft({ ...draft, source: e.target.value })}><option value="">Alle Quellen</option>{[...sources].sort((a, b) => (a.title ?? '').localeCompare(b.title ?? '')).map(source => <option key={source.id} value={source.id}>{source.title?.trim() || 'Unbenannte Quelle'}</option>)}</select></label>
          <label>Status<select value={draft.read} onChange={e => setDraft({ ...draft, read: e.target.value })}><option value="unread">Ungelesen</option><option value="read">Gelesen</option><option value="all">Alle</option></select></label>
          <label>Art<select value={draft.kind} onChange={e => setDraft({ ...draft, kind: e.target.value })}><option value="">Alle</option><option value="article">Artikel</option><option value="video">Videos</option></select></label>
          <label>Sortieren nach<select value={draft.sort} onChange={e => setDraft({ ...draft, sort: e.target.value })}><option value="date">Datum</option><option value="title">Titel</option><option value="score">Bewertung</option></select></label>
          {draft.sort === 'score' && <label>Score<select required value={draft.scoreId} onChange={e => setDraft({ ...draft, scoreId: e.target.value })}><option value="">Select an active score</option>{scores.filter(score => score.active && !score.deletedAt).map(score => <option key={score.id} value={score.id}>{score.name}</option>)}</select>{scoresUnavailable && <span>Scores unavailable. Reopen the reader or reconnect to retry.</span>}</label>}
          <label>Reihenfolge<select value={draft.direction} onChange={e => setDraft({ ...draft, direction: e.target.value })}><option value="desc">Absteigend</option><option value="asc">Aufsteigend</option></select></label>
          <button type="submit" disabled={!online}>Filter anwenden</button>
        </form></details>
        <p className="filter-context"><span>{filters.read === 'all' ? 'Alle Artikel' : filters.read === 'read' ? 'Gelesen' : 'Ungelesen'}</span>{filters.title && <span>Suche: {filters.title}</span>}{filters.kind && <span>{filters.kind === 'video' ? 'Nur Videos' : 'Nur Artikel'}</span>}{filters.source && <span>Quelle: {sourceName(filters.source)}</span>}{filters.sort !== 'date' && <span>Sortiert nach {filters.sort === 'title' ? 'Titel' : 'Bewertung'}</span>}</p>
        {page && page.items.length === 0 && <p className="empty-state">Keine passenden Artikel. Ändere Suche oder Filter oder importiere neue Artikel.</p>}
        <ul className="articles">{page?.items.map(item => <li key={item.id}><button id={`article-${item.id}`} className={selected === item.id ? 'article selected' : 'article'} aria-current={selected === item.id ? 'true' : undefined} onClick={() => { if (selected !== item.id) { setDetail(null); setSelected(item.id); } }}><strong>{item.title || 'Untitled'}</strong><span>{kindText(item.kind)} · {date(item.publishedAt || item.importedAt)} · {item.isRead ? 'Gelesen' : 'Ungelesen'}</span><small>{sourceName(item.sourceId)}</small><ArticleScores results={listScores?.page === page ? listScores.items.get(item.id) ?? null : null} definitions={scores} unavailable={scoresUnavailable || (listScores?.page === page && (listScores.failed || !listScores.items.has(item.id)))} online={online} />{filters.sort === 'score' && <small>Score: {item.scoreValue == null ? 'Not scored' : formatScore(item.scoreValue)}</small>}</button></li>)}</ul>
        <nav className="pagination" aria-label="Seiten"><button disabled={!online || loading || cursors.length === 0} onClick={() => setCursors(c => c.slice(0, -1))}>Zurück</button><span>Seite {cursors.length + 1}</span><button disabled={!online || loading || !page?.nextCursor} onClick={() => { if (page?.nextCursor) setCursors(c => [...c, page.nextCursor!]); }}>Weiter</button></nav>
      </section>
      <section className="detail" aria-label="Artikeldetails"><button ref={backRef} className="back" onClick={() => { const previous = selected; setSelected(null); setDetail(null); requestAnimationFrame(() => document.getElementById(`article-${previous}`)?.focus()); }}>← Zur Liste</button>{!selected ? <p>Wähle einen Artikel aus.</p> : !detail ? <p role="status">Artikel wird geladen…</p> : <ArticleDetail detail={detail} online={online} refresh={refresh} busy={busy} scores={scores} sourceName={sourceName(detail.sourceId)} dateText={date(detail.publishedAt || detail.importedAt)} karakeep={karakeep} catalogChanges={catalogChanges} onToggleRead={() => void changeRead()} onToggleMail={() => void changeMailSelection()} onCatalogChanged={() => setCatalogChanges(n => n + 1)} />}</section>
    </main>
  </>;
}
