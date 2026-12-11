import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { schemaController } from '../../src/server/kernel/http/validation.js';

describe('schema validation', () => {
  it('never coerces JSON bodies, but still coerces query strings and params', async () => {
    const app = Fastify({ ajv: { customOptions: { removeAdditional: false } }, schemaController });
    const body = { type: 'object', additionalProperties: false, properties: { n: { type: 'integer' }, flag: { type: 'boolean' }, name: { type: 'string' }, limit: { type: ['integer', 'null'] }, mode: { type: 'string', enum: ['a', 'b'] } } } as const;
    app.post('/body', { schema: { body } }, async request => request.body);
    app.get('/query/:id', { schema: { params: { type: 'object', properties: { id: { type: 'integer' } } }, querystring: { type: 'object', properties: { n: { type: 'integer' }, flag: { type: 'boolean' } } } } }, async request => ({ params: request.params, query: request.query }));
    try {
      const post = (payload: unknown) => app.inject({ method: 'POST', url: '/body', payload: payload as object });
      for (const payload of [{ n: '5' }, { flag: 'true' }, { flag: 1 }, { name: 5 }, { limit: '' }, { mode: ['a'] }]) expect((await post(payload)).statusCode, JSON.stringify(payload)).toBe(400);
      const ok = await post({ n: 5, flag: true, name: 'x', limit: null, mode: 'a' });
      expect(ok.statusCode).toBe(200);
      expect(ok.json()).toEqual({ n: 5, flag: true, name: 'x', limit: null, mode: 'a' });
      const query = await app.inject({ url: '/query/7?n=5&flag=true' });
      expect(query.json()).toEqual({ params: { id: 7 }, query: { n: 5, flag: true } });
    } finally { await app.close(); }
  });
});
