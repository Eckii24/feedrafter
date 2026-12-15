import type { TaskStore } from '../queue/task-store.js';

// JSON schemas and DTO mappers shared by route groups of several modules.
export const uuid = { type: 'string', format: 'uuid' } as const;
export const uuidPattern = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
/** Comma-separated list of up to 50 UUIDs; a single UUID is the one-element list. */
export const uuidList = (description: string) => ({ type: 'string', maxLength: 50 * 37, pattern: `^${uuidPattern}(,${uuidPattern}){0,49}$`, description } as const);
export const idParams = { type: 'object', additionalProperties: false, required: ['id'], properties: { id: uuid } } as const;
export const errorSchema = { type: 'object', required: ['error'], properties: { error: { type: 'object', required: ['code', 'message', 'requestId'], properties: { code: { type: 'string' }, message: { type: 'string' }, requestId: { type: 'string' } } } } } as const;
export const commonResponses = { 400: errorSchema, 403: errorSchema, 404: errorSchema, 503: errorSchema };
export const nullableString = { type: ['string', 'null'] };
export const okResponse = { type: 'object', required: ['ok'], properties: { ok: { const: true } } } as const;
export const scoreTextFields = { name: 200, description: 2000, prompt: 10000 } as const;
export const scoreBooleanFields = ['active', 'includeTitle', 'includeContent', 'includeCategory', 'includeTagWeights', 'includeSourceWeight', 'includeCategoryWeight', 'lowerIsBetter'] as const;
export const runSchema = { type: 'object', required: ['id', 'contextId', 'status', 'phase', 'fetchedCount', 'confirmedCount', 'pendingCount', 'startedAt', 'endedAt', 'errorCode'], properties: {
  id: uuid, contextId: uuid, status: { type: 'string' }, phase: { type: 'string' }, fetchedCount: { type: 'integer' }, confirmedCount: { type: 'integer' }, pendingCount: { type: 'integer' }, startedAt: { type: 'string' }, endedAt: nullableString, errorCode: nullableString,
} } as const;
export function runDto(row: NonNullable<Awaited<ReturnType<TaskStore['getRun']>>>) {
  return { id: row.id, contextId: row.contextId, status: row.status, phase: row.phase, fetchedCount: row.fetchedCount, confirmedCount: row.confirmedCount, pendingCount: row.pendingCount, startedAt: row.startedAt.toISOString(), endedAt: row.endedAt?.toISOString() ?? null, errorCode: row.errorCode };
}
