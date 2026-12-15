import { describe, expect, it } from 'vitest';
import { defaultListLayout, isNormalListLayout, normalizeDeviceLayout, normalizeListLayout } from '../../src/shared/list-layout.js';

describe('list layout', () => {
  it('keeps the built-in layout as it is', () => {
    expect(isNormalListLayout(defaultListLayout)).toBe(true);
    expect(normalizeListLayout(null)).toEqual(defaultListLayout);
    expect(normalizeListLayout({ mobile: 'x' })).toEqual(defaultListLayout);
  });

  it('drops unknown and repeated items (the first place wins) and keeps the title', () => {
    const device = normalizeDeviceLayout({
      lines: [['source', 'nope', 'source'], ['date'], ['scores', 'title', 'read']],
      left: ['read', 'title', 'favorite'], right: ['favorite', 'outbox'], menu: ['|', 'outbox', 'bookmark', '|', '|', 'summarize', '|'],
    }, defaultListLayout.desktop);
    expect(device).toEqual({ lines: [['source'], ['date'], ['scores', 'title']], left: ['read', 'favorite'], right: ['outbox'], menu: ['bookmark', '|', 'summarize'] });
  });

  it('puts a missing title first in the second line and caps separators', () => {
    const device = normalizeDeviceLayout({ lines: [[], [], []], left: [], right: [], menu: ['read', ...Array.from({ length: 20 }, (_, i) => i % 2 ? 'outbox' : '|')] }, defaultListLayout.mobile);
    expect(device.lines).toEqual([[], ['title'], []]);
    expect(device.menu).toEqual(['read', '|', 'outbox']);
    expect(isNormalListLayout({ ...defaultListLayout, desktop: device })).toBe(true);
    expect(isNormalListLayout({ ...defaultListLayout, desktop: { ...device, lines: [[], [], []] } })).toBe(false);
  });
});
