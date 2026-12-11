import type { FastifyInstance } from 'fastify';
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

export function bindReadOperation(app: FastifyInstance, path: string, input: 'querystring' | 'params', operation: ReadOperation) {
  app.get(path, { schema: { [input]: operation.input, response: { 200: operation.output, ...commonResponses } } }, async (request, reply) => {
    try {
      const result = await operation.execute(input === 'params' ? request.params : request.query);
      return result === null ? reply.code(404).send(notFound(request.id)) : result;
    } catch (error) {
      if (error instanceof InvalidOperationInput) throw new InvalidRequest(error.message);
      throw error;
    }
  });
}