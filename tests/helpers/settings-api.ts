import type { Page, Route } from '@playwright/test';

/** Fake reader and settings API. `custom` runs first and returns true when it handled the request. */
export async function mockSettingsApi(page: Page, custom: (route: Route, path: string, method: string) => Promise<boolean> | boolean = () => false) {
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname;
    const method = route.request().method();
    if (await custom(route, path, method)) return;
    const page = { items: [], nextCursor: null, asOf: '2026-01-01T00:00:00.000Z', halfLifeDays: 90 };
    const fixed: Record<string, unknown> = {
      '/api/v1/articles': { items: [], nextCursor: null },
      '/api/v1/scores': { items: [] },
      '/api/v1/categories': { items: [] },
      '/api/v1/tags': { items: [] },
      '/api/v1/settings/preferences': { halfLifeDays: 90 },
      '/api/v1/settings/reader': { read: 'unread', sort: 'date', scoreId: null, direction: 'desc' },
      '/api/v1/preferences/tags': page,
      '/api/v1/preferences/sources': page,
      '/api/v1/preferences/categories': page,
      '/api/v1/settings/sources': { items: [] },
      '/api/v1/settings/source-permissions': { sources: [], hostRules: [] },
      '/api/v1/settings/summary': { prompt: 'Basis', defaultPrompt: 'Basis' },
    };
    if (method === 'GET' && path in fixed) return route.fulfill({ json: fixed[path] });
    return route.abort();
  });
}
