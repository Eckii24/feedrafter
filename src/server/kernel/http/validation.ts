import { AjvCompiler, type RouteDefinition } from '@fastify/ajv-compiler';
import type { FastifyServerOptions } from 'fastify';

type ValidatorFactory = NonNullable<NonNullable<NonNullable<FastifyServerOptions['schemaController']>['compilersFactory']>['buildValidator']>;
type Pool = (externalSchemas: unknown, options: { customOptions?: Record<string, unknown> } & Record<string, unknown>) => (route: RouteDefinition) => unknown;

/**
 * JSON bodies are checked as sent: a body schema never coerces ("5" is not a number, 5 is not a string, ["a"] is not
 * "a"). Query strings, params and headers arrive as text and keep Fastify's default coercion.
 */
const buildValidator: Pool = (externalSchemas, options) => {
  const pool = AjvCompiler() as unknown as Pool;
  const coercing = pool(externalSchemas, options);
  const strict = pool(externalSchemas, { ...options, customOptions: { ...options.customOptions, coerceTypes: false } });
  return route => (route.httpPart === 'body' ? strict : coercing)(route);
};

export const schemaController = { compilersFactory: { buildValidator: buildValidator as unknown as ValidatorFactory } };
