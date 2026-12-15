// Public API of the outbox module: other modules import it only through this file (tests/unit/architecture.test.ts).
export { registerOutboxRoutes, type OutboxRouteDependencies } from './http/routes.js';
export { startOutboxWorker } from './infra/outbox-worker.js';
