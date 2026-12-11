// Public API of the catalog module: other modules import it only through this file (tests/unit/architecture.test.ts).
export { registerCatalogRoutes } from './http/routes.js';
export { startTagCleanup } from './infra/tag-cleanup.js';
