// Public API of the preferences module: other modules import it only through this file (tests/unit/architecture.test.ts).
export { registerPreferenceRoutes } from './http/routes.js';
export { PREFERENCE_ARTICLES, preferenceMeta, preferenceTargets } from './infra/preference-sql.js';
