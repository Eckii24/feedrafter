// Public API of the catalog module: other modules import it only through this file (tests/unit/architecture.test.ts).
export { articleFingerprint, decodeChainMetadataV1, decodeHandoffReceiptV1, decodePreparationReceiptV1, readChainMetadata, readHandoffReceipt, readPreparationReceipt } from './domain/article-handoff.js';
export type { ChainMetadataV1, HandoffReceiptV1, PreparationReceiptV1 } from './domain/article-handoff.js';
export { isProcessableContentQuality, isSummarizableContentQuality, summarizableContentQualities } from './domain/content-quality.js';
export { registerCatalogRoutes } from './http/routes.js';
export { CatalogStore, RejectTagCandidate } from './infra/catalog-store.js';
export type { CategoryCandidate, CategoryOrigin, CategoryPublication, TagCandidate, TagPublication } from './infra/catalog-store.js';
export { sourceIconUrl } from './infra/source-defaults-store.js';
export { startTagCleanup } from './infra/tag-cleanup.js';
export { readTagPolicy } from './infra/tag-policy-store.js';
export { recomputeComposite, recomputeCompositeSql, summaryWanted as compositeSummaryWanted, type CompositeResult } from './infra/composite-score.js';
