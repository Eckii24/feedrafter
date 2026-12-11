import { Type, type Static, type TSchema } from 'typebox';
import { Check } from 'typebox/value';

export class InvalidOperationInput extends Error {}

export interface ReadOperation<I extends TSchema = TSchema, O extends TSchema = TSchema> {
  readonly name: string;
  readonly description: string;
  readonly safety: 'read';
  readonly input: I;
  readonly output: O;
  /** Null means the requested resource did not exist. Inputs are never coerced here. */
  execute(input: unknown): Promise<Static<O> | null>;
}

/** An explicit read capability, not a way to invoke arbitrary HTTP routes. */
export function defineReadOperation<I extends TSchema, O extends TSchema>(
  metadata: Omit<ReadOperation<I, O>, 'safety' | 'execute'>,
  handler: (input: Static<I>) => Promise<Static<O> | null>,
): ReadOperation<I, O> {
  return { ...metadata, safety: 'read', async execute(input) {
    if (!Check(metadata.input, input)) throw new InvalidOperationInput('Invalid operation input');
    return handler(input);
  } };
}
/** The input of an operation that takes none. */
export const noInput = Type.Unsafe<Record<string, never>>({ type: 'object', additionalProperties: false, properties: {} });
