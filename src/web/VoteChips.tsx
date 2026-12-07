import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { fallbackCategoryId } from '../shared/taxonomy';
import { HttpError, isAbort, mutation, request, type Article } from './api';
import type { Filters, OnFilter } from './filters';
import { signedWeight } from './format';
import { SourceIcon } from './SourceIcon';

type Kind = 'source' | 'category' | 'tag';
export type VoteTarget = { type: Kind; id: string; label: string; detached: boolean; value: -1 | 0 | 1 | null; votedAt: string | null; weight: number };
/** One chip. `weight` is null for the fallback category: it has no votes and no weight, only a list filter. */
type Chip = { key: string; type: Kind; id: string; label: string; detached: boolean; value: VoteTarget['value']; weight: number | null };

const kinds: Record<Kind, { caption: string; noun: string; path: string; filter(id: string): Partial<Filters>; applied(filters: Filters, id: string): boolean }> = {
  source: { caption: 'Quelle', noun: 'Quelle', path: 'sources', filter: id => ({ sources: [id] }), applied: (filters, id) => filters.sources.includes(id) },
  category: { caption: 'Kategorie', noun: 'Kategorie', path: 'categories', filter: id => ({ categories: [id] }), applied: (filters, id) => filters.categories.includes(id) },
  tag: { caption: 'Schlagwörter', noun: 'Schlagwort', path: 'tags', filter: id => ({ tags: [id] }), applied: (filters, id) => filters.tags.includes(id) },
};
const order: Kind[] = ['source', 'category', 'tag'];

const keyOf = (target: Pick<VoteTarget, 'type' | 'id'>) => `${target.type}:${target.id}`;
const voteText = (value: Chip['value']) => value === 1 ? 'Stimme: mehr davon' : value === -1 ? 'Stimme: weniger davon' : 'keine Stimme';
/** Spells out what the chip shows, for assistive technology. */
const spoken = (chip: Chip) => `${kinds[chip.type].noun}: ${chip.label}${chip.detached ? ' (entfernt)' : ''}, ${chip.weight === null ? 'Auffangkategorie, nicht bewertbar' : `${voteText(chip.value)}, Gewicht ${signedWeight(chip.weight)}`}`;

const pill = 'inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full px-2.5 py-1 text-sm';
const tone = (chip: Chip, open: boolean) => chip.detached ? `border border-dashed bg-slate-100 text-slate-700 ${open ? 'border-brand-700' : 'border-slate-400'}`
  : `${chip.type === 'category' ? 'bg-brand-50 text-brand-900' : 'bg-surface text-slate-900'} ${open ? 'ring-2 ring-brand-700' : chip.type === 'category' ? 'ring-1 ring-brand-200' : 'ring-1 ring-slate-300'}`;
const action = 'inline-flex min-h-11 items-center justify-center rounded-lg border px-3 text-sm font-medium sm:min-h-9';
const choice = (on: boolean) => `${action} ${on ? 'border-primary bg-primary text-white' : 'border-slate-300 bg-surface text-slate-800 hover:bg-slate-50'}`;

function PillContent({ chip, icon }: { chip: Chip; icon: string | null }) {
  return <>
    {chip.type === 'source' && <SourceIcon key={icon ?? ''} src={icon} />}
    <span className="min-w-0 wrap-anywhere">{chip.label}</span>
    {chip.detached && <span className="shrink-0 text-xs">(entfernt)</span>}
    {chip.value === 1 && <span aria-hidden="true" className="shrink-0 text-xs text-emerald-700">▲</span>}
    {chip.value === -1 && <span aria-hidden="true" className="shrink-0 text-xs text-red-700">▼</span>}
    {chip.weight !== null && <span aria-hidden="true" className="shrink-0 text-xs tabular-nums text-slate-600">{signedWeight(chip.weight)}</span>}
  </>;
}

type Props = {
  article: Pick<Article, 'id' | 'category'>; online: boolean; token: number;
  /** Bumped by the parent after the article's category or tags changed. */
  version: number; filters: Filters; sourceIcon: string | null; onFilter: OnFilter; onFeedbackChanged(): void;
};

/**
 * Source, category and tags of an article as chips. Each shows this article's vote (▲/▼) and the target's
 * current total weight; a click opens one small panel with the vote buttons and the list filter.
 * One request per click; offline the chips are read-only.
 */
export function VoteChips({ article, online, token, version, filters, sourceIcon, onFilter, onFeedbackChanged }: Props) {
  const articleId = article.id;
  const [targets, setTargets] = useState<VoteTarget[] | null>(null);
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

  const all: Chip[] = (targets ?? []).map(target => ({ ...target, key: keyOf(target), weight: target.weight as number | null }));
  // The fallback category has no vote target; it stays visible so the list can still be filtered by it.
  const fallback = article.category && article.category.id === fallbackCategoryId && targets && !targets.some(target => target.id === fallbackCategoryId) ? article.category : null;
  if (fallback) all.push({ key: `category:${fallback.id}`, type: 'category', id: fallback.id, label: fallback.label, detached: false, value: null, weight: null });
  // The open chip may disappear (its vote was the only reason it was listed).
  const openMissing = !!openKey && !!targets && !all.some(chip => chip.key === openKey);

  useEffect(() => {
    if (!online) return;
    const controller = new AbortController();
    const current = ++sequence.current;
    request<{ targets: VoteTarget[] }>(`${base}/feedback`, { signal: controller.signal })
      .then(result => { if (current === sequence.current) { setTargets(result.targets); setLoadFailed(false); } })
      .catch(e => { if (!isAbort(e) && current === sequence.current) setLoadFailed(true); });
    return () => controller.abort();
  }, [base, online, token, version]);

  useEffect(() => { if (!online) setOpenKey(null); }, [online]);
  // Opening moves the focus into the panel; the panel follows the chips, not the clicked chip, in the DOM.
  useEffect(() => {
    if (!openKey || !focusPanel.current) return;
    focusPanel.current = false;
    panel.current?.querySelector<HTMLElement>('button')?.focus();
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

  async function refresh() {
    const current = ++sequence.current;
    try {
      const result = await request<{ targets: VoteTarget[] }>(`${base}/feedback`);
      if (current === sequence.current) { setTargets(result.targets); setLoadFailed(false); }
    } catch { /* The chips stay as they were. */ }
  }

  /** `value` null removes the vote. One write per call; the chips then show the server's answer. */
  async function change(chip: Chip, value: 1 | -1 | null) {
    if (busy || !online) return;
    setBusy(true); setError(''); setStatus('');
    try {
      let next: VoteTarget[];
      if (value === null) {
        await request(`${base}/feedback/${kinds[chip.type].path}/${encodeURIComponent(chip.id)}`, mutation('DELETE', {}));
        next = (await request<{ targets: VoteTarget[] }>(`${base}/feedback`)).targets;
      } else {
        next = (await request<{ targets: VoteTarget[] }>(`${base}/feedback`, mutation('POST', { value, targets: [{ type: chip.type, id: chip.id }] }))).targets;
      }
      sequence.current++;
      setTargets(next);
      setStatus(value === null ? `Stimme für ${kinds[chip.type].noun} „${chip.label}“ entfernt.` : `Gespeichert: ${value === 1 ? 'Mehr davon' : 'Weniger davon'} für ${kinds[chip.type].noun} „${chip.label}“.`);
      onFeedbackChanged();
      if (!next.some(target => keyOf(target) === chip.key)) { setOpenKey(null); zone.current?.focus(); }
    } catch (e) {
      setError(e instanceof HttpError && e.status === 400 ? `Stimme abgelehnt: ${e.message}` : 'Stimme nicht bestätigt. Bitte prüfen.');
      await refresh();
    } finally { setBusy(false); }
  }

  function toggle(chip: Chip) {
    focusPanel.current = openKey !== chip.key;
    setOpenKey(openKey === chip.key ? null : chip.key);
  }

  function panelFor(chip: Chip): ReactNode {
    const { noun, filter, applied } = kinds[chip.type];
    const on = applied(filters, chip.id);
    return <div ref={panel} id={`${baseId}-${chip.key}`} role="group" aria-label={`Aktionen für ${noun} ${chip.label}`} className="mt-1 mb-2 rounded-lg border border-slate-200 bg-surface p-3 shadow-sm">
      <p className="wrap-anywhere text-sm text-slate-700"><span className="font-medium text-slate-900">{noun} „{chip.label}“</span>{chip.weight === null ? ': Auffangkategorie, Stimmen sind nicht möglich.' : `: ${voteText(chip.value)}, Gewicht ${signedWeight(chip.weight)}`}</p>
      <div className={`mt-2 flex flex-wrap gap-2 ${busy ? 'opacity-70' : ''}`}>
        {chip.weight !== null && !chip.detached && <>
          <button type="button" aria-pressed={chip.value === 1} onClick={() => void change(chip, chip.value === 1 ? null : 1)} className={choice(chip.value === 1)}>👍 Mehr davon</button>
          <button type="button" aria-pressed={chip.value === -1} onClick={() => void change(chip, chip.value === -1 ? null : -1)} className={choice(chip.value === -1)}>👎 Weniger davon</button>
        </>}
        {chip.value !== null && <button type="button" onClick={() => void change(chip, null)} className={choice(false)}>Stimme entfernen</button>}
        {!chip.detached && <button type="button" aria-pressed={on} title={on ? 'Filter entfernen' : undefined} onClick={() => { onFilter(filter(chip.id)); setOpenKey(null); chips.current.get(chip.key)?.focus(); }} className={choice(on)}>Liste nach {noun} filtern</button>}
      </div>
    </div>;
  }

  function group(kind: Kind) {
    const items = all.filter(chip => chip.type === kind);
    if (items.length === 0 && kind !== 'tag') return null;
    const open = items.find(chip => chip.key === openKey);
    return <div key={kind} role="group" aria-label={kinds[kind].caption}>
      <div className="flex items-start gap-2">
        <span aria-hidden="true" className="flex min-h-11 w-[5.5rem] shrink-0 items-center text-xs font-medium text-slate-600 sm:min-h-8">{kinds[kind].caption}</span>
        {items.length === 0 ? <span className="flex min-h-11 items-center text-sm text-slate-600 sm:min-h-8">Keine Schlagwörter</span>
          : <ul className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1">{items.map(chip => <li key={chip.key} className="max-w-full min-w-0">
            {online
              ? <button type="button" ref={node => { if (node) chips.current.set(chip.key, node); else chips.current.delete(chip.key); }}
                aria-label={spoken(chip)} aria-expanded={openKey === chip.key} aria-controls={`${baseId}-${chip.key}`} onClick={() => toggle(chip)}
                className="inline-flex min-h-11 max-w-full min-w-0 items-center rounded-lg px-0.5 text-left sm:min-h-8">
                <span className={`${pill} ${tone(chip, openKey === chip.key)}`}><PillContent chip={chip} icon={sourceIcon} /></span>
              </button>
              : <span className="inline-flex min-h-11 max-w-full min-w-0 items-center px-0.5 sm:min-h-8"><span aria-hidden="true" className={`${pill} ${tone(chip, false)}`}><PillContent chip={chip} icon={sourceIcon} /></span><span className="sr-only">{spoken(chip)}</span></span>}
          </li>)}</ul>}
      </div>
      {open && panelFor(open)}
    </div>;
  }

  return <section ref={zone} tabIndex={-1} aria-label="Stimmen und Gewichte" className="space-y-0.5 focus:outline-none">
    {!online && <p role="status" className="text-sm text-slate-600">Stimmen sind nur online möglich.</p>}
    {loadFailed && online && <p role="alert" className="text-sm text-red-800">Stimmen und Gewichte konnten nicht geladen werden.</p>}
    {online && !targets && !loadFailed && <p role="status" className="text-sm text-slate-600">Stimmen und Gewichte werden geladen…</p>}
    {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
    {targets && order.map(group)}
    <p role="status" className={status ? 'pt-1 text-sm text-emerald-800' : 'sr-only'}>{status}</p>
  </section>;
}
