import type { ReaderStore } from '../infra/reader-store.js';
import { nullableString, uuid } from '../../../kernel/http/schemas.js';

// Article DTO shared by the reader and outbox routes.
export const articleSchema = { type: 'object', required: ['id', 'contextId', 'freshrssId', 'sourceId', 'title', 'url', 'author', 'publishedAt', 'importedAt', 'kind', 'isRead', 'isFavorite', 'outboxState', 'scoreValue', 'preparation'], properties: {
  id: uuid, contextId: uuid, freshrssId: { type: 'string' }, sourceId: { type: ['string', 'null'] }, title: nullableString, url: nullableString, author: nullableString,
  publishedAt: nullableString, importedAt: { type: 'string' }, kind: { enum: ['article', 'video'] }, isRead: { type: 'boolean' }, isFavorite: { type: 'boolean' }, outboxState: { enum: ['none', 'marked', 'done'], description: 'Outbox (Weitergeben): marked for pick-up, done once acknowledged' }, scoreValue: { type: ['number', 'null'], description: 'Selected score value for score sorting; null when absent or no score selected' }, preparation: { const: 'unavailable' },
} } as const;
export function articleDto(row: NonNullable<Awaited<ReturnType<ReaderStore['patch']>>>) {
  return { id: row.id, contextId: row.contextId, freshrssId: row.freshrssId, sourceId: row.sourceId, title: row.title, url: row.url, author: row.author, publishedAt: row.publishedAt?.toISOString() ?? null, importedAt: row.importedAt.toISOString(), kind: row.kind, isRead: row.isRead, isFavorite: row.isFavorite, outboxState: row.outboxState, scoreValue: null, preparation: 'unavailable' };
}
