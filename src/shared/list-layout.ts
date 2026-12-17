/**
 * Layout of a reader list row, per device: three lines of information (in order, the title in one of them), actions left
 * or right of that block, in the "Weitere Aktionen" menu (with own separators) or hidden (not listed anywhere).
 */
export const layoutInfos = ['title', 'source', 'date', 'duration', 'category', 'scores', 'summaryChip', 'feedbackChip', 'states'] as const;
export const layoutActions = ['read', 'favorite', 'outbox', 'bookmark', 'summarize', 'original', 'vote', 'reevaluate', 'recategorize', 'retag'] as const;
/** One score's chip on its own (`score:<definition id>`), besides `scores` for all of them. */
export type ScoreItem = `score:${string}`;
export type LayoutInfo = typeof layoutInfos[number] | ScoreItem;
const scoreItemPattern = /^score:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const isScoreItem = (value: unknown): value is ScoreItem => typeof value === 'string' && scoreItemPattern.test(value);
export const scoreItem = (definitionId: string): ScoreItem => `score:${definitionId.toLowerCase()}`;
export type LayoutAction = typeof layoutActions[number];
export const menuSeparator = '|' as const;
export type MenuItem = LayoutAction | typeof menuSeparator;
export type DeviceLayout = { lines: [LayoutInfo[], LayoutInfo[], LayoutInfo[]]; left: LayoutAction[]; right: LayoutAction[]; menu: MenuItem[] };
export type ListLayout = { mobile: DeviceLayout; desktop: DeviceLayout };
export const layoutDevices = ['mobile', 'desktop'] as const;

/** The built-in layout: the reader as it looked before layouts were configurable, plus the time cost after the date. */
export const defaultListLayout: ListLayout = {
  desktop: {
    lines: [['source', 'date', 'duration', 'category', 'summaryChip', 'feedbackChip'], ['title', 'scores'], []],
    left: ['read'], right: ['favorite', 'outbox', 'bookmark'],
    menu: ['summarize', 'original', 'vote', '|', 'reevaluate', 'recategorize', 'retag'],
  },
  mobile: {
    lines: [['source', 'date', 'duration', 'category', 'states'], ['title', 'scores'], []],
    left: ['read'], right: [],
    menu: ['favorite', 'outbox', 'bookmark', '|', 'summarize', 'original', 'vote', '|', 'reevaluate', 'recategorize', 'retag'],
  },
};

const MAX_SEPARATORS = 10;
const isInfo = (value: unknown): value is LayoutInfo => typeof value === 'string' && ((layoutInfos as readonly string[]).includes(value) || isScoreItem(value));
const isAction = (value: unknown): value is LayoutAction => typeof value === 'string' && (layoutActions as readonly string[]).includes(value);
const list = (value: unknown): unknown[] => Array.isArray(value) ? value.slice(0, 50) : [];

/**
 * A complete, consistent device layout from stored or edited data: unknown entries are dropped, every item appears at
 * most once (the first place wins), separators only in the menu and never at its ends or twice in a row, and the title
 * always somewhere (first in the second line when missing).
 */
export function normalizeDeviceLayout(value: unknown, fallback: DeviceLayout): DeviceLayout {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return structuredClone(fallback);
  const raw = value as Record<string, unknown>;
  const seen = new Set<string>();
  const take = <T extends string>(item: unknown, accept: (v: unknown) => v is T): item is T => accept(item) && !seen.has(item) && (seen.add(item), true);
  const rawLines = list(raw.lines);
  const lines = [0, 1, 2].map(i => list(rawLines[i]).filter((item): item is LayoutInfo => take(item, isInfo))) as DeviceLayout['lines'];
  const left = list(raw.left).filter((item): item is LayoutAction => take(item, isAction));
  const right = list(raw.right).filter((item): item is LayoutAction => take(item, isAction));
  const menu: MenuItem[] = [];
  let separators = 0;
  for (const item of list(raw.menu)) {
    if (item === menuSeparator) {
      if (menu.length && menu.at(-1) !== menuSeparator && separators < MAX_SEPARATORS) { menu.push(menuSeparator); separators++; }
    } else if (take(item, isAction)) menu.push(item);
  }
  while (menu.at(-1) === menuSeparator) menu.pop();
  if (!seen.has('title')) lines[1].unshift('title');
  return { lines, left, right, menu };
}

export function normalizeListLayout(value: unknown): ListLayout {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  return { mobile: normalizeDeviceLayout(raw.mobile, defaultListLayout.mobile), desktop: normalizeDeviceLayout(raw.desktop, defaultListLayout.desktop) };
}

/** True when a layout is exactly what normalization makes of it (the server stores nothing else). */
export function isNormalListLayout(value: unknown): value is ListLayout {
  if (!value || typeof value !== 'object' || Object.keys(value).sort().join() !== 'desktop,mobile') return false;
  return sameListLayout(normalizeListLayout(value), value as ListLayout);
}

/** Same content; key order does not matter. */
export function sameListLayout(a: ListLayout | null, b: ListLayout | null): boolean {
  if (!a || !b) return a === b;
  const key = (d: DeviceLayout) => JSON.stringify([d.lines, d.left, d.right, d.menu]);
  return layoutDevices.every(device => !!a[device] && !!b[device] && key(a[device]) === key(b[device]) && Object.keys(b[device]).length === 4);
}

/** German names for the editor (score items are named after their score). */
export const layoutItemText: Record<typeof layoutInfos[number] | LayoutAction, string> = {
  title: 'Titel', source: 'Quelle', date: 'Datum', duration: 'Zeitaufwand (Lesezeit bzw. Videolänge)', category: 'Kategorie', scores: 'Alle Bewertungen', summaryChip: 'Hinweis „Zusammenfassung“',
  feedbackChip: 'Hinweis „Feedback“', states: 'Status-Symbole (Zusammenfassung, Favorit, Weitergeben, Lesezeichen)',
  read: 'Gelesen/ungelesen', favorite: 'Favorit', outbox: 'Weitergeben', bookmark: 'Lesezeichen', summarize: 'Zusammenfassung anfordern',
  original: 'Original öffnen', vote: 'Artikel bewerten (👍/👎)', reevaluate: 'Bewertungen neu berechnen', recategorize: 'Kategorie neu berechnen', retag: 'Schlagwörter neu berechnen',
};
