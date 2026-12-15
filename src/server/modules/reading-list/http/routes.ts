import type { FastifyInstance } from 'fastify';
import type { KarakeepJobs } from '../infra/karakeep-jobs.js';
import { notFound, type EventHub } from '../../../kernel/http/plumbing.js';
import { commonResponses, idParams, okResponse, uuid } from '../../../kernel/http/schemas.js';

import type { Database } from '../../../kernel/db/client.js';
import { InvalidRequest } from '../../../kernel/http/errors.js';
import { maxManualUrlLength } from '../application/manual-url.js';
import { saveManualUrl } from '../infra/manual-reading-list.js';
import { getKarakeepMirror, NativeReadingList, setKarakeepMirror } from '../infra/native-reading-list.js';

export type ReadingListRouteDependencies = {
  db: Database; karakeep?: KarakeepJobs;
  /** Present with local processing: a new bookmark asks for the article's text right away (best effort). */
  prepareBookmark?: (articleId: string) => Promise<void>;
};

const configSchema = { type: 'object', required: ['karakeepMirror', 'karakeepAvailable'], properties: {
  karakeepMirror: { type: 'boolean', description: 'New bookmarks are also saved in Karakeep (create only)' },
  karakeepAvailable: { type: 'boolean', description: 'Karakeep is configured in this deployment' },
} } as const;
const emptyBody = { type: 'object', additionalProperties: false, maxProperties: 0 } as const;
const saved = { type: 'object', required: ['reused', 'karakeepTaskId'], properties: {
  reused: { type: 'boolean' }, karakeepTaskId: { anyOf: [uuid, { type: 'null' }], description: 'Karakeep mirror request, if one exists' },
} } as const;

/**
 * The link in what a share sheet sends: the value itself when it is a URL, else the first http(s) URL in the text
 * (or in the first list entry that has one). Validation of the URL itself stays with the intake.
 */
export function sharedUrl(value: string | string[]): string {
  for (const text of Array.isArray(value) ? value : [value]) {
    const trimmed = text.trim();
    if (/^https?:\/\/\S+$/i.test(trimmed)) return trimmed;
    const found = trimmed.match(/https?:\/\/[^\s<>"'\]\)]+/i)?.[0];
    if (found) return found.replace(/[.,;:!?]+$/, '');
  }
  return Array.isArray(value) ? value[0] ?? '' : value;
}

/** Bookmarks are native. Karakeep only mirrors new bookmarks when enabled and configured. */
export function registerReadingListRoutes(app: FastifyInstance, deps: ReadingListRouteDependencies, events: EventHub) {
  const { broadcast } = events;
  // Per request: the Karakeep queue is attached once the database is migrated.
  const bookmarks = () => new NativeReadingList(deps.db, deps.karakeep);
  const prepare = async (articleId: string) => {
    try { await deps.prepareBookmark?.(articleId); } catch { app.log.warn('Preparation for a new bookmark could not be queued'); }
  };
  const config = (karakeepMirror: boolean) => ({ karakeepMirror, karakeepAvailable: Boolean(deps.karakeep) });
  app.get('/api/v1/reading-list', { schema: { response: { 200: configSchema, ...commonResponses } } }, async () => config(await getKarakeepMirror(deps.db)));
  app.put<{ Body: { karakeepMirror: boolean } }>('/api/v1/reading-list', { schema: {
    body: { type: 'object', additionalProperties: false, required: ['karakeepMirror'], properties: { karakeepMirror: { type: 'boolean' } } },
    response: { 200: configSchema, ...commonResponses },
  } }, async request => {
    await setKarakeepMirror(deps.db, request.body.karakeepMirror);
    return config(request.body.karakeepMirror);
  });
  app.post<{ Params: { id: string } }>('/api/v1/articles/:id/reading-list', { schema: { params: idParams, body: emptyBody, response: { 200: saved, ...commonResponses } } }, async (request, reply) => {
    const result = await bookmarks().saveArticle(request.params.id);
    if (result.kind === 'not_found') return reply.code(404).send(notFound(request.id));
    if (!result.reused) { broadcast('article.changed', request.params.id); await prepare(request.params.id); }
    return { reused: result.reused, karakeepTaskId: result.karakeepTaskId };
  });
  app.post<{ Body: { url: string | string[] } }>('/api/v1/reading-list/urls', {
    bodyLimit: 32_000,
    schema: {
      body: { type: 'object', additionalProperties: false, required: ['url'], properties: { url: { anyOf: [
        { type: 'string', minLength: 1, maxLength: maxManualUrlLength },
        { type: 'array', minItems: 1, maxItems: 5, items: { type: 'string', minLength: 1, maxLength: maxManualUrlLength } },
      ], description: 'The link; shared text that contains it (the first http(s) URL counts) or a list of such texts from a share sheet also work' } } },
      response: { 200: { ...saved, required: [...saved.required, 'articleId'], properties: { ...saved.properties, articleId: uuid } }, ...commonResponses },
    },
  }, async request => {
    const result = await saveManualUrl(deps.db, sharedUrl(request.body.url), deps.karakeep);
    if (result.kind === 'invalid_url') throw new InvalidRequest('Expected a public HTTP(S) URL');
    if (!result.reused) { broadcast('article.changed', result.articleId); await prepare(result.articleId); }
    return { articleId: result.articleId, reused: result.reused, karakeepTaskId: result.karakeepTaskId };
  });
  app.delete<{ Params: { id: string } }>('/api/v1/articles/:id/reading-list', { schema: { params: idParams, body: emptyBody, response: { 200: okResponse, ...commonResponses } } }, async request => {
    if (await bookmarks().removeArticle(request.params.id)) broadcast('article.changed', request.params.id);
    return { ok: true };
  });
}
