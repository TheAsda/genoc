import type { OpenAPIDocument, ReferenceObject } from './types/openapi.js';

// Transforms run before validation. Keep reference objects distinguishable from inline objects.
type Draft<T> = T extends ReferenceObject
  ? T
  : T extends (infer Item)[]
    ? Draft<Item>[]
    : T extends object
      ? { [K in keyof T]?: Draft<T[K]> }
      : T;

/** The parsed input, with its original version and unresolved references. */
export type TransformDocument = Draft<Omit<OpenAPIDocument, 'openapi'>> & {
  readonly openapi: string;
};

/** Return the edited document or a replacement. Throw to stop this client. */
export type Transform = (
  doc: TransformDocument,
  context: { warn(message: string): void }
) => TransformDocument | Promise<TransformDocument>;

/** Provide editor hints without changing the callback, its arity or its return type. */
export function defineTransform<T extends Transform>(transform: T): T {
  return transform;
}
