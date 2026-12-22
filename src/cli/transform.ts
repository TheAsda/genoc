import { stat } from 'node:fs/promises';
import { extname, isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { captureVersion } from '../parser/version/index.js';
import type { TransformDocument } from '../transform.js';
import { UserError } from './errors.js';

/** Keep URLs recognizable until the selected client's transform is checked. */
export function resolveTransformPath(file: string, directory: string): string {
  return URL.canParse(file) && !isAbsolute(file) ? file : resolve(directory, file);
}

async function loadTransform(filename: string): Promise<unknown> {
  const extension = extname(filename);
  if (
    !isAbsolute(filename) ||
    !['.ts', '.mts', '.mjs'].includes(extension) ||
    /\.d\.m?ts$/.test(filename)
  ) {
    throw new Error('Expected a local .ts, .mts or .mjs file.');
  }
  if (!(await stat(filename)).isFile()) {
    throw new Error('Expected a file, not a directory.');
  }
  if (extension === '.mjs') {
    return (await import(pathToFileURL(filename).href)).default;
  }
  const { createJiti } = await import('jiti');
  const loader = createJiti(import.meta.url, { interopDefault: false, fsCache: false });
  const module = await loader.import<{ default?: unknown }>(filename);
  return module.default;
}

export async function applyTransform(
  doc: TransformDocument,
  file: string,
  warn: (message: string) => void
): Promise<TransformDocument> {
  const matchesVersion = captureVersion(doc);
  try {
    const transform = await loadTransform(file);
    if (typeof transform !== 'function') {
      throw new Error('Expected a default function export.');
    }
    const result: unknown = await transform(doc, { warn });
    if (!result || typeof result !== 'object' || Array.isArray(result)) {
      throw new Error('A transform must return the OpenAPI document, even after in-place edits.');
    }
    if (!matchesVersion(result)) {
      throw new Error('A transform cannot change the document version.');
    }
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new UserError(`Transform ${file} failed: ${message}`);
  }
}
