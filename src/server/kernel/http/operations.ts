import type { FastifyInstance, FastifySchema } from 'fastify';
import type { ReadOperation } from '../operations.js';
import { InvalidOperationInput } from '../operations.js';
import { InvalidRequest } from './errors.js';
import { notFound } from './plumbing.js';
import { commonResponses } from './schemas.js';

export function registerOperationCatalogRoute(app: FastifyInstance, operations: readonly ReadOperation[]) {
  const items = operations.map(({ name, description, safety, input, output }) => ({ name, description, safety, input, output }));
  const schemaObject = { type: 'object', additionalProperties: true } as const;
  app.get('/api/v1/operations', { schema: { response: { 200: { type: 'object', required: ['items'], properties: {
    items: { type: 'array', items: { type: 'object', required: ['name', 'description', 'safety', 'input', 'output'], properties: {
      name: { type: 'string' }, description: { type: 'string' }, safety: { const: 'read' }, input: schemaObject, output: schemaObject,
    } } },
  } }, ...commonResponses } } }, async () => ({ items }));
}

/**
 * Serves a read operation as GET `path`. `input` says where its input comes from: the query string, the path params,
 * or nothing (`none`: the operation takes `{}` and the query string is ignored, as for a plain list route).
 * `responses` replaces the shared error responses in the OpenAPI document where a route documents others.
 */
export function bindReadOperation(app: FastifyInstance, path: string, input: 'querystring' | 'params' | 'none', operation: ReadOperation, responses: Record<number, unknown> = commonResponses) {
  const schema: FastifySchema = { summary: operation.description, ...(input === 'none' ? {} : { [input]: operation.input }), response: { 200: operation.output, ...responses } };
  app.get(path, { schema }, async (request, reply) => {
    try {
      const result = await operation.execute(input === 'params' ? request.params : input === 'querystring' ? request.query : {});
      return result === null ? reply.code(404).send(notFound(request.id)) : result;
    } catch (error) {
      if (error instanceof InvalidOperationInput) throw new InvalidRequest(error.message);
      throw error;
    }
  });
}
