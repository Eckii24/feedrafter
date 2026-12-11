import type { ReaderStore } from '../adapters/postgres/reader-store.js';
import { nullableString, uuid } from '../kernel/http/schemas.js';

// Article DTO shared by the reader and mail routes.
export const articleSchema = { type: 'object', required: ['id', 'contextId', 'freshrssId', 'sourceId', 'title', 'url', 'author', 'publishedAt', 'importedAt', 'kind', 'isRead', 'isFavorite', 'mailState', 'scoreValue', 'preparation'], properties: {
  id: uuid, contextId: uuid, freshrssId: { type: 'string' }, sourceId: { type: ['string', 'null'] }, title: nullableString, url: nullableString, author: nullableString,
  publishedAt: nullableString, importedAt: { type: 'string' }, kind: { enum: ['article', 'video'] }, isRead: { type: 'boolean' }, isFavorite: { type: 'boolean' }, mailState: { enum: ['not_selected', 'selected', 'sent'] }, scoreValue: { type: ['number', 'null'], description: 'Selected score value for score sorting; null when absent or no score selected' }, preparation: { const: 'unavailable' },
} } as const;
export function articleDto(row: NonNullable<Awaited<ReturnType<ReaderStore['patch']>>>) {
  return { id: row.id, contextId: row.contextId, freshrssId: row.freshrssId, sourceId: row.sourceId, title: row.title, url: row.url, author: row.author, publishedAt: row.publishedAt?.toISOString() ?? null, importedAt: row.importedAt.toISOString(), kind: row.kind, isRead: row.isRead, isFavorite: row.isFavorite, mailState: row.mailState, scoreValue: null, preparation: 'unavailable' };
}
