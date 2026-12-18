/**
 * Layout of a reader list row, per device: three lines of information (in order, the title in one of them), actions left
 * or right of that block, in the "Weitere Aktionen" menu (with own separators) or hidden (not listed anywhere).
 *
 * Stored layouts are layered: each of the six groups (three lines, left, right, menu) is either set ("own") or absent
 * ("inherited"). A row resolves every group along a chain (see `layoutChain`): the first layer that sets it wins.
 */
export const layoutInfos = ['title', 'source', 'date', 'duration', 'category', 'scores', 'scoreDots', 'summaryChip', 'feedbackChip', 'states'] as const;
export const layoutActions = ['read', 'favorite', 'outbox', 'bookmark', 'summarize', 'original', 'vote', 'reevaluate', 'recategorize', 'retag'] as const;
/**
 * One score's chip on its own (`score:<definition id>`), besides all of them: `scores` as badges with values (long),
 * `scoreDots` as coloured dots (short).
 */
export type ScoreItem = `score:${string}`;
export type LayoutInfo = typeof layoutInfos[number] | ScoreItem;
const scoreItemPattern = /^score:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const isScoreItem = (value: unknown): value is ScoreItem => typeof value === 'string' && scoreItemPattern.test(value);
export const scoreItem = (definitionId: string): ScoreItem => `score:${definitionId.toLowerCase()}`;
export type LayoutAction = typeof layoutActions[number];
export const menuSeparator = '|' as const;
export type MenuItem = LayoutAction | typeof menuSeparator;
/** A resolved device layout: what a row shows. */
export type DeviceLayout = { lines: [LayoutInfo[], LayoutInfo[], LayoutInfo[]]; left: LayoutAction[]; right: LayoutAction[]; menu: MenuItem[] };
export const layoutGroups = ['line1', 'line2', 'line3', 'left', 'right', 'menu'] as const;
export type LayoutGroup = typeof layoutGroups[number];
/** One device's stored layer: only the groups set here; absent groups are inherited. */
export type LayoutLayer = { line1?: LayoutInfo[]; line2?: LayoutInfo[]; line3?: LayoutInfo[]; left?: LayoutAction[]; right?: LayoutAction[]; menu?: MenuItem[] };
/** A stored layout (the default in the settings or a view's own): one layer per device. */
export type ListLayout = { mobile: LayoutLayer; desktop: LayoutLayer };
export const layoutDevices = ['mobile', 'desktop'] as const;
export type LayoutDevice = typeof layoutDevices[number];

const infoGroups = ['line1', 'line2', 'line3'] as const;
const isInfoGroup = (group: LayoutGroup): group is typeof infoGroups[number] => (infoGroups as readonly string[]).includes(group);

/** The items of one group of a resolved layout. */
export function groupItems(layout: DeviceLayout, group: LayoutGroup): string[] {
  return isInfoGroup(group) ? layout.lines[infoGroups.indexOf(group)]! : layout[group];
}
/** Every group of a resolved layout set, as a layer. */
export function layerOf(layout: DeviceLayout): Required<LayoutLayer> {
  return { line1: [...layout.lines[0]], line2: [...layout.lines[1]], line3: [...layout.lines[2]], left: [...layout.left], right: [...layout.right], menu: [...layout.menu] };
}

/** The built-in rows: the reader as it looked before layouts were configurable, plus the time cost after the date. */
export const builtinDesktopLayout: DeviceLayout = {
  lines: [['source', 'date', 'duration', 'category', 'summaryChip', 'feedbackChip'], ['title', 'scores'], []],
  left: ['read'], right: ['favorite', 'outbox', 'bookmark'],
  menu: ['summarize', 'original', 'vote', '|', 'reevaluate', 'recategorize', 'retag'],
};
const builtinMobileLayout: DeviceLayout = {
  lines: [['source', 'date', 'duration', 'category', 'states'], ['title', 'scoreDots'], []],
  left: ['read'], right: [],
  menu: ['favorite', 'outbox', 'bookmark', '|', 'summarize', 'original', 'vote', '|', 'reevaluate', 'recategorize', 'retag'],
};
/** The default layout while none is saved in the settings: every group set, a compact one for mobile. */
export const defaultListLayout: ListLayout = { desktop: layerOf(builtinDesktopLayout), mobile: layerOf(builtinMobileLayout) };

const MAX_SEPARATORS = 10;
const isInfo = (value: unknown): value is LayoutInfo => typeof value === 'string' && ((layoutInfos as readonly string[]).includes(value) || isScoreItem(value));
const isAction = (value: unknown): value is LayoutAction => typeof value === 'string' && (layoutActions as readonly string[]).includes(value);
const list = (value: unknown): unknown[] => Array.isArray(value) ? value.slice(0, 50) : [];
const record = (value: unknown): Record<string, unknown> | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;

/** Separators only between items: never at the ends, twice in a row or more than ten times. */
function tidyMenu(items: readonly MenuItem[]): MenuItem[] {
  const menu: MenuItem[] = [];
  let separators = 0;
  for (const item of items) {
    if (item !== menuSeparator) menu.push(item);
    else if (menu.length && menu.at(-1) !== menuSeparator && separators < MAX_SEPARATORS) { menu.push(menuSeparator); separators++; }
  }
  while (menu.at(-1) === menuSeparator) menu.pop();
  return menu;
}

/**
 * A consistent layer from stored or edited data: unknown entries are dropped, every item appears at most once (the first
 * group in order wins), separators only in the menu and only between items. Absent groups stay absent (inherited).
 */
export function normalizeLayer(value: unknown): LayoutLayer {
  const raw = record(value);
  if (!raw) return {};
  const seen = new Set<string>();
  const take = <T extends string>(item: unknown, accept: (v: unknown) => v is T): item is T => accept(item) && !seen.has(item) && (seen.add(item), true);
  const layer: LayoutLayer = {};
  for (const group of layoutGroups) {
    if (!Array.isArray(raw[group])) continue;
    const items = list(raw[group]);
    if (isInfoGroup(group)) layer[group] = items.filter((item): item is LayoutInfo => take(item, isInfo));
    else if (group === 'menu') layer.menu = tidyMenu(items.filter((item): item is MenuItem => item === menuSeparator || take(item, isAction)));
    else layer[group] = items.filter((item): item is LayoutAction => take(item, isAction));
  }
  return layer;
}

export function normalizeListLayout(value: unknown): ListLayout {
  const raw = record(value) ?? {};
  return { mobile: normalizeLayer(raw.mobile), desktop: normalizeLayer(raw.desktop) };
}

/** True when a layout is exactly what normalization makes of it (the server stores nothing else). */
export function isNormalListLayout(value: unknown): value is ListLayout {
  const raw = record(value);
  if (!raw || Object.keys(raw).sort().join() !== 'desktop,mobile') return false;
  return layoutDevices.every(device => record(raw[device]) !== null) && sameListLayout(normalizeListLayout(value), raw as ListLayout);
}

/** True when no group is set on either device. */
export const isEmptyListLayout = (layout: ListLayout): boolean => layoutDevices.every(device => Object.keys(layout[device]).length === 0);

/** Same groups set with the same content; key order does not matter. */
export function sameListLayout(a: ListLayout | null, b: ListLayout | null): boolean {
  if (!a || !b) return a === b;
  const key = (layer: LayoutLayer | undefined) => layer ? JSON.stringify(layoutGroups.map(group => layer[group] ?? null)) : '';
  return layoutDevices.every(device => !!a[device] && !!b[device] && key(a[device]) === key(b[device])
    && Object.keys(a[device]).every(k => (layoutGroups as readonly string[]).includes(k)) && Object.keys(b[device]).every(k => (layoutGroups as readonly string[]).includes(k)));
}

/** Where a group comes from: a view's or the settings' layer of a device, or the built-in desktop row. */
export type LayoutSource = 'view-desktop' | 'view-mobile' | 'settings-desktop' | 'settings-mobile' | 'builtin';
export type LayoutChain = { source: LayoutSource; layer: LayoutLayer }[];

/**
 * The layers a device's row inherits from, most specific first. Desktop: the view, the settings, the built-in row.
 * Mobile: the view's mobile layer, the settings' mobile layer, then the desktop chain (an empty mobile layer is desktop).
 * `view` is null for the settings themselves and for views without an own layout.
 */
export function layoutChain(device: LayoutDevice, settings: ListLayout, view: ListLayout | null = null): LayoutChain {
  const desktop: LayoutChain = [...view ? [{ source: 'view-desktop' as const, layer: view.desktop }] : [], { source: 'settings-desktop', layer: settings.desktop }, { source: 'builtin', layer: layerOf(builtinDesktopLayout) }];
  if (device === 'desktop') return desktop;
  return [...view ? [{ source: 'view-mobile' as const, layer: view.mobile }] : [], { source: 'settings-mobile', layer: settings.mobile }, ...desktop];
}

/**
 * The row a chain resolves to: each group from the first layer that sets it. An item belongs to the most specific group
 * that names it (own groups beat inherited ones; within a layer the first group in order); the title is always placed
 * (first in the second line when missing). `owners` tells where each group came from.
 */
export function resolveLayout(chain: LayoutChain): { layout: DeviceLayout; owners: Record<LayoutGroup, LayoutSource> } {
  const owner = (group: LayoutGroup) => Math.max(0, chain.findIndex(link => link.layer[group] !== undefined));
  const order = layoutGroups.map((group, index) => ({ group, index, level: owner(group) })).sort((a, b) => a.level - b.level || a.index - b.index);
  const seen = new Set<string>();
  const items = {} as Record<LayoutGroup, string[]>;
  for (const { group, level } of order) {
    items[group] = (chain[level]?.layer[group] ?? [] as string[]).filter(item => item === menuSeparator ? group === 'menu' : !seen.has(item) && (seen.add(item), true));
  }
  if (!seen.has('title')) items.line2.unshift('title');
  const layout: DeviceLayout = { lines: [items.line1 as LayoutInfo[], items.line2 as LayoutInfo[], items.line3 as LayoutInfo[]], left: items.left as LayoutAction[], right: items.right as LayoutAction[], menu: tidyMenu(items.menu as MenuItem[]) };
  const owners = Object.fromEntries(layoutGroups.map(group => [group, chain[owner(group)]?.source ?? 'builtin'])) as Record<LayoutGroup, LayoutSource>;
  return { layout, owners };
}

/** The row of a device: the view's own layout over the settings' default. */
export const resolveRow = (device: LayoutDevice, settings: ListLayout, view: ListLayout | null = null): DeviceLayout => resolveLayout(layoutChain(device, settings, view)).layout;

/** German names for the editor (score items are named after their score). */
export const layoutItemText: Record<typeof layoutInfos[number] | LayoutAction, string> = {
  title: 'Titel', source: 'Quelle', date: 'Datum', duration: 'Zeitaufwand (Lesezeit bzw. Videolänge)', category: 'Kategorie', scores: 'Alle Bewertungen lang (mit Werten)', scoreDots: 'Alle Bewertungen kurz (Punkte)', summaryChip: 'Hinweis „Zusammenfassung“',
  feedbackChip: 'Hinweis „Feedback“', states: 'Status-Symbole (Zusammenfassung, Favorit, Weitergeben, Lesezeichen)',
  read: 'Gelesen/ungelesen', favorite: 'Favorit', outbox: 'Weitergeben', bookmark: 'Lesezeichen', summarize: 'Zusammenfassung anfordern',
  original: 'Original öffnen', vote: 'Artikel bewerten (👍/👎)', reevaluate: 'Bewertungen neu berechnen', recategorize: 'Kategorie neu berechnen', retag: 'Schlagwörter neu berechnen',
};
