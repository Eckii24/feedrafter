import type { Page, Route } from '@playwright/test';
import { DEFAULT_SIGNAL_WEIGHTS } from '../../src/shared/preferences.js';
import { createProcessingState, handleProcessing } from './processing-api';

/**
 * Fake reader and settings API. `custom` runs first and returns true when it handled the request.
 * Returns the state behind the "Verarbeitung" endpoints (limits, usage, import) so a test can change or read it.
 */
/** Integration access as GET /api/v1/settings/integrations reports it (nothing saved, nothing from the environment). */
export const integrationStatus = {
  freshrss: { mode: 'environment', baseUrl: null, email: null, secretSaved: false, active: false, environment: { configured: false, baseUrl: null, email: null } },
  karakeep: { mode: 'environment', baseUrl: null, secretSaved: false, active: false, environment: { configured: false, baseUrl: null } },
  sealing: true,
  restarting: false,
};

export async function mockSettingsApi(page: Page, custom: (route: Route, path: string, method: string) => Promise<boolean> | boolean = () => false) {
  const processing = createProcessingState();
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname;
    const method = route.request().method();
    if (await custom(route, path, method)) return;
    const processed = handleProcessing(processing, method, path, new URL(route.request().url()).searchParams, route.request().postDataJSON() ?? {});
    if (processed) return route.fulfill({ status: processed.status, json: processed.body });
    const page = { items: [], nextCursor: null, asOf: '2026-01-01T00:00:00.000Z', halfLifeDays: 90 };
    const fixed: Record<string, unknown> = {
      '/api/v1/articles': { items: [], nextCursor: null },
      '/api/v1/reading-list': { karakeepMirror: false, karakeepAvailable: false },
      '/api/v1/scores': { items: [] },
      '/api/v1/categories': { items: [] },
      '/api/v1/tags': { items: [] },
      '/api/v1/settings/preferences': { halfLifeDays: 90, weights: { ...DEFAULT_SIGNAL_WEIGHTS } },
      '/api/v1/settings/tag-policy': { catalogLimit: 100, newTagsPerArticle: 3, cleanupTarget: 80 },
      '/api/v1/reader-views': { items: [] },
      '/api/v1/preferences/tags': page,
      '/api/v1/preferences/sources': page,
      '/api/v1/preferences/categories': page,
      '/api/v1/settings/sources': { items: [] },
      '/api/v1/settings/source-permissions': { sources: [], hostRules: [] },
      '/api/v1/settings/summary': { prompt: 'Basis', defaultPrompt: 'Basis' },
      '/api/v1/settings/formatting': { prompt: 'Formatiere.', defaultPrompt: 'Formatiere.', custom: false, kept: 0.9, keptTranscript: 0.8, added: 0.08, defaults: { kept: 0.9, keptTranscript: 0.8, added: 0.08 } },
      '/api/v1/settings/integrations': integrationStatus,
    };
    if (method === 'GET' && path in fixed) return route.fulfill({ json: fixed[path] });
    return route.abort();
  });
  return processing;
}
