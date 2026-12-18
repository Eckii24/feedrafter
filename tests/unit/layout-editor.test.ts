import { describe, expect, it } from 'vitest';
import { applyToLayer, moveItem, resetGroup, shiftItem } from '../../src/web/features/reader/layout-moves.js';
import { builtinDesktopLayout, defaultListLayout, layoutChain, normalizeLayer, resolveLayout, type LayoutLayer, type ListLayout } from '../../src/shared/list-layout.js';

const desktop = builtinDesktopLayout;

describe('layout editor moves', () => {
  it('moves an item to the end of another zone and out of its old one; hiding removes it', () => {
    const next = moveItem(desktop, 'favorite', 'menu');
    expect(next.right).toEqual(['outbox', 'bookmark']);
    expect(next.menu.at(-1)).toBe('favorite');
    expect(moveItem(desktop, 'date', 'line2').lines).toEqual([['source', 'duration', 'category', 'summaryChip', 'feedbackChip'], ['title', 'scores'], ['date']]);
    const hidden = moveItem(desktop, 'read', 'hidden');
    expect(hidden.left).toEqual([]);
    expect(moveItem(hidden, 'read', 'right').right).toEqual(['favorite', 'outbox', 'bookmark', 'read']);
  });

  it('keeps separators between menu items only', () => {
    // Moving the last item before a separator away leaves no separator at the end.
    const menu = moveItem(moveItem(moveItem(desktop, 'reevaluate', 'hidden'), 'recategorize', 'hidden'), 'retag', 'hidden').menu;
    expect(menu).toEqual(['summarize', 'original', 'vote']);
    const swapped = shiftItem(desktop, 'menu', 2, 1);
    // Swapping "vote" with the separator after it puts the separator before it.
    expect(swapped.menu).toEqual(['summarize', 'original', '|', 'vote', 'reevaluate', 'recategorize', 'retag']);
    // Every result is what the server accepts.
    for (const layout of [menu, swapped.menu]) expect(normalizeLayer({ menu: layout }).menu).toEqual(layout);
  });

  it('reorders within a zone and ignores moves past its ends', () => {
    expect(shiftItem(desktop, 'right', 0, 1).right).toEqual(['outbox', 'favorite', 'bookmark']);
    expect(shiftItem(desktop, 'right', 0, -1)).toBe(desktop);
    expect(shiftItem(desktop, 'line1', 1, -1).lines[1]).toEqual(['scores', 'title']);
  });
});

describe('editing a view layer', () => {
  const settings = defaultListLayout;
  const edit = (layer: LayoutLayer, change: (row: typeof desktop) => typeof desktop) => {
    const view = (l: LayoutLayer): ListLayout => ({ desktop: l, mobile: {} });
    const resolve = (l: LayoutLayer) => resolveLayout(layoutChain('desktop', settings, view(l))).layout;
    const before = resolve(layer);
    return applyToLayer(layer, before, change(before), resolve);
  };

  it('owns only the group an item is moved into; the inherited one gives it up by itself', () => {
    const layer = edit({}, row => moveItem(row, 'category', 'line2'));
    expect(layer).toEqual({ line3: ['category'] });
    expect(resolveLayout(layoutChain('desktop', settings, { desktop: layer, mobile: {} })).layout.lines[0]).toEqual(['source', 'date', 'duration', 'summaryChip', 'feedbackChip']);
  });

  it('owns the group an item is hidden from, and inherits it again after a reset', () => {
    const layer = edit({}, row => moveItem(row, 'date', 'hidden'));
    expect(layer).toEqual({ line1: ['source', 'duration', 'category', 'summaryChip', 'feedbackChip'] });
    expect(resetGroup(layer, 'line1')).toEqual({});
  });

  it('owns a reordered group', () => {
    expect(edit({}, row => shiftItem(row, 'right', 0, 1))).toEqual({ right: ['outbox', 'favorite', 'bookmark'] });
  });
});
