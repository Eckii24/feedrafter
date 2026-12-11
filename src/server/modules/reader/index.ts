// Public API of the reader module: other modules import it only through this file (tests/unit/architecture.test.ts).
export { articleDto, articleSchema } from './http/article-schema.js';
export { createArticleOperations } from './http/article-operations.js';
export { registerReaderRoutes } from './http/routes.js';
export { ReaderStore, readStateValues } from './infra/reader-store.js';
