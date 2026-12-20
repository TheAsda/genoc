import { ApiError, DefaultApiError, UnspecifiedApiError } from './errors.js';

/**
 * Attaches the `__definedErrors` metadata property to a client method.
 * The property carries the method's error codes and is used by
 * `isDefinedError` for type narrowing.
 */
export function decorateWithErrors<T extends (...args: never[]) => unknown, E>(
  item: T,
  runtimeErrors: readonly number[]
): T & { __definedErrors: E } {
  Object.defineProperty(item, '__definedErrors', {
    value: runtimeErrors,
    enumerable: false,
    configurable: true,
    writable: false,
  });
  return item as T & { __definedErrors: E };
}

/**
 * Type guard that narrows a caught error to a method's defined error union.
 * Returns false for `UnspecifiedApiError` (status not declared in the spec),
 * for `DefaultApiError` (declared `default` response - not part of the
 * per-status error union), and for anything that is not an `ApiError`.
 */
export function isDefinedError<E extends ApiError<number, unknown>>(
  err: unknown,
  fn: { __definedErrors: E }
): err is E {
  if (err instanceof UnspecifiedApiError) return false;
  if (err instanceof DefaultApiError) return false;
  if (!(err instanceof ApiError)) return false;
  // The generic property carries the error union at compile time. At runtime
  // the decorator stores the method's declared status codes there.
  const { __definedErrors: codes } = fn;
  return Array.isArray(codes) && codes.includes(err.status);
}
