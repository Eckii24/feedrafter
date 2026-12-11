// Public API of the system module: other modules import it only through this file (tests/unit/architecture.test.ts).
export type { BucketCeilings } from './http/budgets.js';
export { registerSystemRoutes } from './http/routes.js';
