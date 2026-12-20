import { describe, expect, it } from 'vitest';

import {
  ApiError,
  decorateWithErrors,
  DefaultApiError,
  isDefinedError,
  UnspecifiedApiError,
} from '../../src/runtime/index.js';

describe('isDefinedError', () => {
  it('only narrows explicit errors declared by the selected method', () => {
    const get = decorateWithErrors<() => void, ApiError<404, string>>(() => {}, [404]);
    const list = decorateWithErrors<() => void, ApiError<400, string>>(() => {}, [400]);
    const ping = decorateWithErrors<() => void, never>(() => {}, []);
    const missing = new ApiError(404, 'missing', 'not found');

    expect(isDefinedError(missing, get)).toBe(true);
    expect(isDefinedError(missing, list)).toBe(false);
    expect(isDefinedError(missing, ping)).toBe(false);
    expect(isDefinedError(new DefaultApiError(404, '', ''), get)).toBe(false);
    expect(isDefinedError(new UnspecifiedApiError(404, '', ''), get)).toBe(false);
    expect(isDefinedError(new Error('offline'), get)).toBe(false);
  });
});
