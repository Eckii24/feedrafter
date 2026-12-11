import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { fallbackCategoryId } from '../../../shared/taxonomy';
import { HttpError, isAbort, mutation, request, type Article } from '../../lib/api';
import type { Filters, OnFilter } from '../reader/filters';
import { signalCount, signedPreference } from '../../lib/format';
import { SourceIcon } from '../reader/SourceIcon';
import { createTag, TagPicker, type TagRef } from '../../lib/TagPicker';

type Kind = 'source' | 'category' | 'tag';
export type VoteTarget = { type: Kind; id: string; label: string; detached: boolean; value: -1 | 0 | 1 | null; votedAt: string | null; preference: number; signals: number };
export type ArticleVote = { value: -1 | 0 | 1; votedAt: string } | null;
type Feedback = { targets: VoteTarget[]; articleVote: ArticleVote };
/** One chip. `preference` is null for the fallback category: it has no votes and no preference, only a list filter. */
type Chip = { key: string; type: Kind; id: string; label: string; detached: boolean; value: VoteTarget['value']; preference: number | null; signals: number };

const kinds: Record<Kind, { caption: string; noun: string; path: string; filter(id: string): Partial<Filters>; applied(filters: Filters, id: string): boolean }> = {
  source: { caption: 'Quelle', noun: 'Quelle', path: 'sources', filter: id => ({ sources: [id] }), applied: (filters, id) => filters.sources.includes(id) },
  category: { caption: 'Kategorie', noun: 'Kategorie', path: 'categories', filter: id => ({ categories: [id] }), applied: (filters, id) => filters.categories.includes(id) },
  tag: { caption: 'Schlagwörter', noun: 'Schlagwort', path: 'tags', filter: id => ({ tags: [id] }), applied: (filters, id) => filters.tags.includes(id) },
};
const order: Kind[] = ['source', 'category', 'tag'];

const keyOf = (target: Pick<VoteTarget, 'type' | 'id'>) => `${target.type}:${target.id}`;
const voteText = (value: Chip['value']) => value === 1 ? 'Stimme: mehr davon' : value === -1 ? 'Stimme: weniger davon' : 'keine Stimme';
const preferenceText = (chip: Chip) => `Präferenz ${signedPreference(chip.preference ?? 0)}, ${signalCount(chip.signals)}`;
/** Spells out what the chip shows, for assistive technology. */
const spoken = (chip: Chip) => `${kinds[chip.type].noun}: ${chip.label}${chip.detached ? ' (entfernt)' : ''}, ${chip.preference === null ? 'Auffangkategorie, nicht bewertbar' : `${voteText(chip.value)}, ${preferenceText(chip)}`}`;

const pill = 'inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full px-2.5 py-1 text-sm';
const tone = (chip: Chip, open: boolean) => chip.detached ? `border border-dashed bg-slate-100 text-slate-700 ${open ? 'border-brand-700' : 'border-slate-400'}`
  : `${chip.type === 'category' ? 'bg-brand-50 text-brand-900' : 'bg-surface text-slate-900'} ${open ? 'ring-2 ring-brand-700' : chip.type === 'category' ? 'ring-1 ring-brand-200' : 'ring-1 ring-slate-300'}`;
const action = 'inline-flex min-h-11 items-center justify-center rounded-lg border px-3 text-sm font-medium sm:min-h-9';
/** The open panel of the "+" after the tags. */
const addKey = 'tag:+';
const choice = (on: boolean) => `${action} ${on ? 'border-primary bg-primary text-white' : 'border-slate-300 bg-surface text-slate-800 hover:bg-slate-50'}`;

function PillContent({ chip, icon }: { chip: Chip; icon: string | null }) {
  return <>
    {chip.type === 'source' && <SourceIcon key={icon ?? ''} src={icon} />}
    <span className="min-w-0 wrap-anywhere">{chip.label}</span>
    {chip.detached && <span className="shrink-0 text-xs">(entfernt)</span>}
    {chip.value === 1 && <span aria-hidden="true" className="shrink-0 text-xs text-emerald-700">▲</span>}
    {chip.value === -1 && <span aria-hidden="true" className="shrink-0 text-xs text-red-700">▼</span>}
    {chip.preference !== null && <span aria-hidden="true" title={`Präferenz (−1 bis +1), ${signalCount(chip.signals)}`} className="shrink-0 text-xs tabular-nums text-slate-600">{signedPreference(chip.preference)}</span>}
  </>;
}

type Props = {
  article: Pick<Article, 'id' | 'category'>; online: boolean; token: number;
  /** Bumped by the parent after the article's category or tags changed. */
  version: number; filters: Filters; sourceIcon: string | null; onFilter: OnFilter; onFeedbackChanged(): void;
  /** The category was changed here. */
  onCategoryChanged(category: { id: string; label: string }): void;
  /** Category or tags were changed here (the parent bumps `version`). */
  onCatalogChanged(): void;
};

/**
 * The article's thumbs-up/down, then source, category and tags as chips. Each chip shows this article's vote (▲/▼) and the
 * target's personal preference (−1..+1, relative to the average article); a click opens one small panel with the vote buttons and the list filter, for the category also
 * a choice of another category, for a tag its removal. A "+" after the tags adds an existing or a new tag.
 * One request per click; offline the chips are read-only.
 */
export function VoteChips({ article, online, token, version, filters, sourceIcon, onFilter, onFeedbackChanged, onCategoryChanged, onCatalogChanged }: Props) {
  const articleId = article.id;
  const [targets, setTargets] = useState<VoteTarget[] | null>(null);
  const [articleVote, setArticleVote] = useState<ArticleVote>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const baseId = useId();
  const zone = useRef<HTMLElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const chips = useRef(new Map<string, HTMLButtonElement>());
  const focusPanel = useRef(false);
  /** Only the newest read or write may update the chips. */
  const sequence = useRef(0);
  const base = `/api/v1/articles/${encodeURIComponent(articleId)}`;
  /** Categories and tags to choose from; loaded when a category or tag panel opens first. */
  const [lists, setLists] = useState<{ categories: TagRef[]; tags: TagRef[] } | null>(null);
  const [listsVersion, setListsVersion] = useState(0);
  const needsLists = !!openKey && (openKey.startsWith('category:') || openKey === addKey);
  useEffect(() => {
    if (!needsLists || !online) return;
    const controller = new AbortController();
    Promise.all([request<{ items: TagRef[] }>('/api/v1/categories', { signal: controller.signal }), request<{ items: TagRef[] }>('/api/v1/tags', { signal: controller.signal })])
      .then(([categories, tags]) => setLists({ categories: categories.items, tags: tags.items }))
      .catch(() => { /* the choice stays unavailable; voting still works */ });
    return () => controller.abort();
  }, [needsLists, online, listsVersion]);

  const all: Chip[] = (targets ?? []).map(target => ({ ...target, key: keyOf(target), preference: target.preference as number | null }));
  // The fallback category has no vote target; it stays visible so the list can still be filtered by it.
  const fallback = article.category && article.category.id === fallbackCategoryId && targets && !targets.some(target => target.id === fallbackCategoryId) ? article.category : null;
  if (fallback) all.push({ key: `category:${fallback.id}`, type: 'category', id: fallback.id, label: fallback.label, detached: false, value: null, preference: null, signals: 0 });
  // The open chip may disappear (its vote was the only reason it was listed).
  const openMissing = !!openKey && openKey !== addKey && !!targets && !all.some(chip => chip.key === openKey);

  useEffect(() => {
    if (!online) return;
    const controller = new AbortController();
    const current = ++sequence.current;
    request<Feedback>(`${base}/feedback`, { signal: controller.signal })
      .then(result => { if (current === sequence.current) { show(result); setLoadFailed(false); } })
      .catch(e => { if (!isAbort(e) && current === sequence.current) setLoadFailed(true); });
    return () => controller.abort();
  }, [base, online, token, version]);

  useEffect(() => { if (!online) setOpenKey(null); }, [online]);
  // Opening moves the focus into the panel; the panel follows the chips, not the clicked chip, in the DOM.
  useEffect(() => {
    if (!openKey || !focusPanel.current) return;
    focusPanel.current = false;
    panel.current?.querySelector<HTMLElement>('input, select, button')?.focus();
  }, [openKey]);
  useEffect(() => {
    const key = openKey;
    if (!key) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpenKey(null);
      chips.current.get(key)?.focus();
    };
    // On click, not pointerdown: closing the panel moves the content below it, which would swallow the click that caused it.
    // The path is taken at dispatch time, so a target that React already removed from the DOM still counts as inside.
    const outside = (event: MouseEvent) => {
      if (zone.current && event.composedPath().includes(zone.current)) return;
      const hadFocus = !!panel.current?.contains(document.activeElement);
      setOpenKey(null);
      // The panel unmounts with the focus in it: hand it back unless the click moved it elsewhere.
      if (hadFocus) requestAnimationFrame(() => { if (document.activeElement === document.body) chips.current.get(key)?.focus(); });
    };
    window.addEventListener('keydown', escape);
    window.addEventListener('click', outside);
    return () => { window.removeEventListener('keydown', escape); window.removeEventListener('click', outside); };
  }, [openKey]);
  useEffect(() => { if (openMissing) setOpenKey(null); }, [openMissing]);

  function show(feedback: Feedback) {
    setTargets(feedback.targets);
    setArticleVote(feedback.articleVote ?? null);
  }

  async function refresh() {
    const current = ++sequence.current;
    try {
      const result = await request<Feedback>(`${base}/feedback`);
      if (current === sequence.current) { show(result); setLoadFailed(false); }
    } catch { /* The chips stay as they were. */ }
  }

  /** Thumbs-up/down on the whole article; pressing the active one again removes it. The chips show the new preferences. */
  async function voteArticle(value: 1 | -1) {
    if (busy || !online) return;
    const remove = articleVote?.value === value;
    setBusy(true); setError(''); setStatus('');
    try {
      const next = await request<Feedback>(`${base}/vote`, remove ? mutation('DELETE', {}) : mutation('PUT', { value }));
      sequence.current++;
      show(next);
      setStatus(remove ? 'Artikel-Stimme entfernt.' : `Gespeichert: Artikel ${value === 1 ? 'gefällt' : 'gefällt nicht'}.`);
      onFeedbackChanged();
    } catch (e) {
      setError(e instanceof HttpError && e.status === 400 ? `Stimme abgelehnt: ${e.message}` : 'Stimme nicht bestätigt. Bitte prüfen.');
      await refresh();
    } finally { setBusy(false); }
  }

  /** `value` null removes the vote. One write per call; the chips then show the server's answer. */
  async function change(chip: Chip, value: 1 | -1 | null) {
    if (busy || !online) return;
    setBusy(true); setError(''); setStatus('');
    try {
      let feedback: Feedback;
      if (value === null) {
        await request(`${base}/feedback/${kinds[chip.type].path}/${encodeURIComponent(chip.id)}`, mutation('DELETE', {}));
        feedback = await request<Feedback>(`${base}/feedback`);
      } else {
        feedback = await request<Feedback>(`${base}/feedback`, mutation('POST', { value, targets: [{ type: chip.type, id: chip.id }] }));
      }
      const next = feedback.targets;
      sequence.current++;
      show(feedback);
      setStatus(value === null ? `Stimme für ${kinds[chip.type].noun} „${chip.label}“ entfernt.` : `Gespeichert: ${value === 1 ? 'Mehr davon' : 'Weniger davon'} für ${kinds[chip.type].noun} „${chip.label}“.`);
      onFeedbackChanged();
      if (!next.some(target => keyOf(target) === chip.key)) { setOpenKey(null); zone.current?.focus(); }
    } catch (e) {
      setError(e instanceof HttpError && e.status === 400 ? `Stimme abgelehnt: ${e.message}` : 'Stimme nicht bestätigt. Bitte prüfen.');
      await refresh();
    } finally { setBusy(false); }
  }

  /** A change of the category or the tags: one write, then the chips are read again. False when it failed. */
  async function edit(write: () => Promise<void>, done: string, failed: string): Promise<boolean> {
    if (busy || !online) return false;
    setBusy(true); setError(''); setStatus('');
    try {
      await write();
      setStatus(done);
      onCatalogChanged();
      return true;
    } catch (e) {
      setError(e instanceof HttpError && e.status >= 400 && e.status < 500 ? `${failed}: ${e.message}` : `${failed}. Bitte prüfen.`);
      return false;
    } finally {
      await refresh();
      setBusy(false);
    }
  }
  const attachTag = (tag: TagRef) => edit(() => request(`${base}/tags/${encodeURIComponent(tag.id)}`, mutation('PUT', {})).then(() => undefined), `Schlagwort „${tag.label}“ hinzugefügt.`, 'Schlagwort nicht gespeichert');
  const createAndAttach = (label: string) => edit(async () => {
    const tag = await createTag(label);
    setListsVersion(n => n + 1);
    await request(`${base}/tags/${encodeURIComponent(tag.id)}`, mutation('PUT', {}));
  }, `Neues Schlagwort „${label}“ angelegt und hinzugefügt.`, 'Schlagwort nicht angelegt');
  function detachTag(chip: Chip) {
    void edit(() => request(`${base}/tags/${encodeURIComponent(chip.id)}`, mutation('DELETE', {})).then(() => undefined), `Schlagwort „${chip.label}“ entfernt.`, 'Entfernen nicht bestätigt')
      .then(ok => { if (ok) { setOpenKey(null); zone.current?.focus(); } });
  }
  function changeCategory(chip: Chip, categoryId: string) {
    const label = lists?.categories.find(item => item.id === categoryId)?.label ?? '';
    if (categoryId === chip.id || !label) return;
    void edit(async () => {
      await request(`${base}/category`, mutation('PATCH', { categoryId }));
      onCategoryChanged({ id: categoryId, label });
    }, `Kategorie „${label}“ gespeichert.`, 'Kategorie nicht gespeichert').then(ok => {
      // The chip of the new category replaces the old one; the panel closes with it.
      if (ok) { setOpenKey(null); zone.current?.focus(); }
    });
  }

  function toggle(chip: Chip) {
    focusPanel.current = openKey !== chip.key;
    setOpenKey(openKey === chip.key ? null : chip.key);
  }

  function panelFor(chip: Chip): ReactNode {
    const { noun, filter, applied } = kinds[chip.type];
    const on = applied(filters, chip.id);
    return <div ref={panel} id={`${baseId}-${chip.key}`} role="group" aria-label={`Aktionen für ${noun} ${chip.label}`} className="mt-1 mb-2 rounded-lg border border-slate-200 bg-surface p-3 shadow-sm">
      <p className="wrap-anywhere text-sm text-slate-700"><span className="font-medium text-slate-900">{noun} „{chip.label}“</span>{chip.preference === null ? ': Auffangkategorie, Stimmen sind nicht möglich.' : `: ${voteText(chip.value)}, ${preferenceText(chip)}`}</p>
      <div className={`mt-2 flex flex-wrap gap-2 ${busy ? 'opacity-70' : ''}`}>
        {chip.preference !== null && !chip.detached && <>
          <button type="button" aria-pressed={chip.value === 1} onClick={() => void change(chip, chip.value === 1 ? null : 1)} className={choice(chip.value === 1)}>👍 Mehr davon</button>
          <button type="button" aria-pressed={chip.value === -1} onClick={() => void change(chip, chip.value === -1 ? null : -1)} className={choice(chip.value === -1)}>👎 Weniger davon</button>
        </>}
        {chip.value !== null && <button type="button" onClick={() => void change(chip, null)} className={choice(false)}>Stimme entfernen</button>}
        {!chip.detached && <button type="button" aria-pressed={on} title={on ? 'Filter entfernen' : undefined} onClick={() => { onFilter(filter(chip.id)); setOpenKey(null); chips.current.get(chip.key)?.focus(); }} className={choice(on)}>Liste nach {noun} filtern</button>}
        {chip.type === 'tag' && !chip.detached && <button type="button" disabled={busy} onClick={() => detachTag(chip)} className={choice(false)}>Schlagwort entfernen</button>}
      </div>
      {chip.type === 'category' && <label className="mt-3 flex max-w-sm flex-col gap-1 text-sm font-medium text-slate-700">Kategorie ändern
        <select value={chip.id} disabled={busy || !lists} onChange={event => changeCategory(chip, event.target.value)}
          className="min-h-11 rounded-lg border border-slate-300 bg-surface px-3 text-sm font-normal text-slate-900 sm:min-h-9">
          {!lists && <option value={chip.id}>{chip.label} (Kategorien werden geladen…)</option>}
          {lists && !lists.categories.some(item => item.id === chip.id && !item.archivedAt) && <option value={chip.id} disabled>{chip.label}</option>}
          {lists?.categories.filter(item => !item.archivedAt).map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
      </label>}
    </div>;
  }

  function addPanel(): ReactNode {
    const attached = new Set(all.filter(chip => chip.type === 'tag' && !chip.detached).map(chip => chip.id));
    return <div ref={panel} id={`${baseId}-add`} role="group" aria-label="Schlagwort hinzufügen" className="mt-1 mb-2 rounded-lg border border-slate-200 bg-surface p-3 shadow-sm">
      <TagPicker label="Schlagwort hinzufügen" options={lists?.tags ?? []} attached={attached} disabled={busy || !lists} onPick={attachTag} onCreate={createAndAttach} />
    </div>;
  }

  function group(kind: Kind) {
    const items = all.filter(chip => chip.type === kind);
    if (items.length === 0 && kind !== 'tag') return null;
    const open = items.find(chip => chip.key === openKey);
    const add = kind === 'tag' && online && <button type="button" aria-label="Schlagwort hinzufügen" title="Schlagwort hinzufügen" aria-expanded={openKey === addKey} aria-controls={`${baseId}-add`}
      ref={node => { if (node) chips.current.set(addKey, node); else chips.current.delete(addKey); }}
      onClick={() => { focusPanel.current = openKey !== addKey; setOpenKey(openKey === addKey ? null : addKey); }}
      className="inline-flex min-h-11 items-center rounded-lg px-0.5 sm:min-h-8">
      <span aria-hidden="true" className={`grid size-7 place-items-center rounded-full text-base leading-none text-brand-800 ${openKey === addKey ? 'ring-2 ring-brand-700' : 'ring-1 ring-slate-300'} hover:bg-brand-50`}>+</span>
    </button>;
    return <div key={kind} role="group" aria-label={kinds[kind].caption}>
      <div className="flex items-start gap-2">
        <span aria-hidden="true" className="flex min-h-11 w-[5.5rem] shrink-0 items-center text-xs font-medium text-slate-600 sm:min-h-8">{kinds[kind].caption}</span>
        {items.length === 0 ? <span className="flex min-h-11 items-center gap-2 text-sm text-slate-600 sm:min-h-8">Keine Schlagwörter{add}</span>
          : <ul className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1">{items.map(chip => <li key={chip.key} className="max-w-full min-w-0">
            {online
              ? <button type="button" ref={node => { if (node) chips.current.set(chip.key, node); else chips.current.delete(chip.key); }}
                aria-label={spoken(chip)} aria-expanded={openKey === chip.key} aria-controls={`${baseId}-${chip.key}`} onClick={() => toggle(chip)}
                className="inline-flex min-h-11 max-w-full min-w-0 items-center rounded-lg px-0.5 text-left sm:min-h-8">
                <span className={`${pill} ${tone(chip, openKey === chip.key)}`}><PillContent chip={chip} icon={sourceIcon} /></span>
              </button>
              : <span className="inline-flex min-h-11 max-w-full min-w-0 items-center px-0.5 sm:min-h-8"><span aria-hidden="true" className={`${pill} ${tone(chip, false)}`}><PillContent chip={chip} icon={sourceIcon} /></span><span className="sr-only">{spoken(chip)}</span></span>}
          </li>)}{add && <li>{add}</li>}</ul>}
      </div>
      {open && panelFor(open)}
      {kind === 'tag' && openKey === addKey && addPanel()}
    </div>;
  }

  const articleChoice = (value: 1 | -1, label: string, text: string) => <button type="button" aria-pressed={articleVote?.value === value} aria-label={label} title={label}
    onClick={() => void voteArticle(value)} className={`${choice(articleVote?.value === value)} ${busy ? 'opacity-70' : ''}`}>{text}</button>;

  return <section ref={zone} tabIndex={-1} aria-label="Stimmen und Präferenzen" className="space-y-0.5 focus:outline-none">
    {!online && <p role="status" className="text-sm text-slate-600">Stimmen sind nur online möglich.</p>}
    {loadFailed && online && <p role="alert" className="text-sm text-red-800">Stimmen und Präferenzen konnten nicht geladen werden.</p>}
    {online && !targets && !loadFailed && <p role="status" className="text-sm text-slate-600">Stimmen und Präferenzen werden geladen…</p>}
    {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
    {targets && (online || articleVote?.value) ? <div role="group" aria-label="Artikel bewerten" className="flex items-center gap-2 pb-1">
      <span aria-hidden="true" className="flex min-h-11 w-[5.5rem] shrink-0 items-center text-xs font-medium text-slate-600 sm:min-h-8">Artikel</span>
      {online ? <>{articleChoice(1, 'Artikel: gefällt mir', '👍')}{articleChoice(-1, 'Artikel: gefällt mir nicht', '👎')}</>
        : <span className="flex min-h-11 items-center text-sm text-slate-700 sm:min-h-8">{articleVote?.value === 1 ? 'Artikel: gefällt mir' : 'Artikel: gefällt mir nicht'}</span>}
    </div> : null}
    {targets && order.map(group)}
    <p role="status" className={status ? 'pt-1 text-sm text-emerald-800' : 'sr-only'}>{status}</p>
  </section>;
}
