// Public API of the catalog module: other modules import it only through this file (tests/unit/architecture.test.ts).
export { decodePreparationReceiptV1 } from './domain/article-handoff.js';
export { registerCatalogRoutes } from './http/routes.js';
export { sourceIconUrl } from './infra/source-defaults-store.js';
export { startTagCleanup } from './infra/tag-cleanup.js';
