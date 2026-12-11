// Public API of the system module: other modules import it only through this file (tests/unit/architecture.test.ts).
export { registerSystemRoutes } from './http/routes.js';
export type { SystemRouteDependencies } from './http/routes.js';
