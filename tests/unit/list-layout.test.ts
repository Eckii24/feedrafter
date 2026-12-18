import { describe, expect, it } from 'vitest';
import { builtinDesktopLayout, defaultListLayout, isEmptyListLayout, isNormalListLayout, layoutChain, normalizeLayer, normalizeListLayout, resolveLayout, resolveRow, type ListLayout } from '../../src/shared/list-layout.js';

describe('list layout', () => {
  it('keeps the built-in layout as it is', () => {
    expect(isNormalListLayout(defaultListLayout)).toBe(true);
    expect(normalizeListLayout(null)).toEqual({ desktop: {}, mobile: {} });
    expect(resolveRow('desktop', defaultListLayout)).toEqual(builtinDesktopLayout);
    expect(isEmptyListLayout(normalizeListLayout({ mobile: 'x' }))).toBe(true);
  });

  it('drops unknown and repeated items in a layer (the first group wins) and keeps absent groups absent', () => {
    const layer = normalizeLayer({ line1: ['source', 'nope', 'source'], line3: ['scores', 'title', 'read'], left: ['read', 'title', 'favorite'], right: ['favorite', 'outbox'], menu: ['|', 'outbox', 'bookmark', '|', '|', 'summarize', '|'], lines: [['date']] });
    expect(layer).toEqual({ line1: ['source'], line3: ['scores', 'title'], left: ['read', 'favorite'], right: ['outbox'], menu: ['bookmark', '|', 'summarize'] });
    expect(isNormalListLayout({ desktop: layer, mobile: {} })).toBe(true);
    expect(isNormalListLayout({ desktop: { ...layer, menu: ['|', 'summarize'] }, mobile: {} })).toBe(false);
    expect(isNormalListLayout({ desktop: layer })).toBe(false);
  });

  it('resolves each group from the most specific layer; own groups take their items from inherited ones', () => {
    const view: ListLayout = { desktop: { line3: ['category'], right: [] }, mobile: {} };
    const { layout, owners } = resolveLayout(layoutChain('desktop', defaultListLayout, view));
    expect(layout.lines).toEqual([['source', 'date', 'duration', 'summaryChip', 'feedbackChip'], ['title', 'scores'], ['category']]);
    expect(layout.right).toEqual([]);
    expect(owners).toMatchObject({ line1: 'settings-desktop', line3: 'view-desktop', right: 'view-desktop' });
  });

  it('lets mobile fall back to its settings, then the view desktop, then the settings desktop', () => {
    const settings: ListLayout = { desktop: { right: ['bookmark'] }, mobile: { left: [] } };
    const view: ListLayout = { desktop: { menu: ['summarize'] }, mobile: { line2: ['title'] } };
    const { layout, owners } = resolveLayout(layoutChain('mobile', settings, view));
    expect(owners).toEqual({ line1: 'builtin', line2: 'view-mobile', line3: 'builtin', left: 'settings-mobile', right: 'settings-desktop', menu: 'view-desktop' });
    expect(layout).toMatchObject({ left: [], right: ['bookmark'], menu: ['summarize'] });
    // An empty mobile layer is the desktop row.
    expect(resolveRow('mobile', { desktop: settings.desktop, mobile: {} })).toEqual(resolveRow('desktop', { desktop: settings.desktop, mobile: {} }));
  });

  it('always places the title and tidies separators left behind', () => {
    const row = resolveRow('desktop', { desktop: { line1: [], line2: [], line3: [], left: [], right: [], menu: ['summarize', '|', 'vote'] }, mobile: {} }, { desktop: { left: ['summarize', 'vote'] }, mobile: {} });
    expect(row.lines).toEqual([[], ['title'], []]);
    expect(row.menu).toEqual([]);
  });
});
