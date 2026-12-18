import { groupItems, isScoreItem, layoutActions, layoutGroups, layoutInfos, menuSeparator, type DeviceLayout, type LayoutAction, type LayoutGroup, type LayoutInfo, type LayoutLayer, type MenuItem, type ScoreItem } from '../../../shared/list-layout.js';

/** Where an item can be put: a side of the title, an information line, the menu or nowhere. */
export type Zone = 'left' | 'line0' | 'line1' | 'line2' | 'right' | 'menu' | 'hidden';
export const zoneText: Record<Zone, string> = { left: 'Links vom Titel', line0: 'Zeile 1', line1: 'Zeile 2', line2: 'Zeile 3', right: 'Rechts vom Titel', menu: 'Menü „Weitere Aktionen“', hidden: 'Ausgeblendet' };
export const infoZones: Zone[] = ['line0', 'line1', 'line2', 'hidden'];
export const actionZones: Zone[] = ['left', 'right', 'menu', 'hidden'];
export const isInfo = (id: string): id is LayoutInfo => (layoutInfos as readonly string[]).includes(id) || isScoreItem(id);

/** Where an item sits in a device layout, and its index there. */
function locate(layout: DeviceLayout, id: LayoutInfo | LayoutAction): { zone: Zone; index: number } {
  for (const [i, line] of layout.lines.entries()) { const index = (line as string[]).indexOf(id); if (index >= 0) return { zone: `line${i}` as Zone, index }; }
  for (const zone of ['left', 'right', 'menu'] as const) { const index = (layout[zone] as string[]).indexOf(id); if (index >= 0) return { zone, index }; }
  return { zone: 'hidden', index: -1 };
}
/** `scoreItems`: the single-score items that exist (one per current score); hidden ones are listed with the rest. */
export function zoneItems(layout: DeviceLayout, zone: Zone, scoreItems: readonly ScoreItem[] = []): (string)[] {
  if (zone.startsWith('line')) return layout.lines[Number(zone.slice(4))]!;
  if (zone === 'hidden') return [...layoutInfos, ...scoreItems, ...layoutActions].filter(id => locate(layout, id).zone === 'hidden');
  return layout[zone as 'left' | 'right' | 'menu'];
}
/** A copy of the layout with one zone's list replaced. */
function withZone(layout: DeviceLayout, zone: Zone, items: string[]): DeviceLayout {
  const next = structuredClone(layout);
  if (zone.startsWith('line')) next.lines[Number(zone.slice(4))] = items as LayoutInfo[];
  else if (zone === 'menu') next.menu = items as MenuItem[];
  else if (zone !== 'hidden') next[zone as 'left' | 'right'] = items as LayoutAction[];
  return next;
}
/** Moves an item to the end of another zone (out of every other one); hiding removes it. */
export function moveItem(layout: DeviceLayout, id: LayoutInfo | LayoutAction, to: Zone): DeviceLayout {
  const from = locate(layout, id);
  let next = from.zone === 'hidden' ? layout : withZone(layout, from.zone, zoneItems(layout, from.zone).filter(item => item !== id));
  if (to !== 'hidden') next = withZone(next, to, [...zoneItems(next, to), id]);
  return tidyMenu(next);
}
/** Swaps an entry (an item or a separator, by index) with its neighbour in the same zone. */
export function shiftItem(layout: DeviceLayout, zone: Zone, index: number, by: -1 | 1): DeviceLayout {
  const items = [...zoneItems(layout, zone)];
  const target = index + by;
  if (zone === 'hidden' || target < 0 || target >= items.length) return layout;
  [items[index], items[target]] = [items[target]!, items[index]!];
  return tidyMenu(withZone(layout, zone, items));
}
/** No separator at the ends of the menu or twice in a row (the server stores the menu this way). */
export function tidyMenu(layout: DeviceLayout): DeviceLayout {
  const menu = layout.menu.filter((item, i, all) => item !== menuSeparator || (i > 0 && all[i - 1] !== menuSeparator));
  while (menu[0] === menuSeparator) menu.shift();
  while (menu.at(-1) === menuSeparator) menu.pop();
  return { ...layout, menu };
}


const zoneGroups: Partial<Record<Zone, LayoutGroup>> = { line0: 'line1', line1: 'line2', line2: 'line3', left: 'left', right: 'right', menu: 'menu' };
/** The stored group behind a zone (none for "hidden"). */
export const zoneGroup = (zone: Zone): LayoutGroup | undefined => zoneGroups[zone];

/**
 * An edit of the shown row, carried into the editable layer: every group whose content changed is set there. A group
 * that was inherited stays inherited when the row comes out the same anyway (an item moved into an own group leaves
 * the inherited one by itself), so only what really differs becomes own.
 */
export function applyToLayer(layer: LayoutLayer, before: DeviceLayout, after: DeviceLayout, resolve: (layer: LayoutLayer) => DeviceLayout): LayoutLayer {
  const changed = layoutGroups.filter(group => JSON.stringify(groupItems(before, group)) !== JSON.stringify(groupItems(after, group)));
  let next: LayoutLayer = { ...layer };
  for (const group of changed) next = { ...next, [group]: [...groupItems(after, group)] };
  const target = JSON.stringify(after);
  const same = (candidate: LayoutLayer) => JSON.stringify({ ...resolve(candidate), menu: candidate.menu ?? resolve(candidate).menu }) === target;
  for (const group of changed) {
    if (layer[group] !== undefined) continue;
    const without = resetGroup(next, group);
    if (same(without)) next = without;
  }
  return next;
}

/** The layer without one group: it is inherited again. */
export function resetGroup(layer: LayoutLayer, group: LayoutGroup): LayoutLayer {
  const rest = { ...layer };
  delete rest[group];
  return rest;
}
