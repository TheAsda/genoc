import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { expect, it } from 'vitest';

import { generateOutput } from '../../src/generator/client-generator.js';
import { analyzeYaml } from '../analyze-fixture.js';
import { expectFilesCompile } from '../helpers/compile-check.js';
import { linkGenoc } from '../helpers/link-genoc.js';

// Compile the consumer as well as the generated client. Both resolve the
// published runtime through the same package, including for instanceof checks.
async function runClient(spec: string, consumer: string): Promise<unknown> {
  const outputDir = mkdtempSync(join(tmpdir(), 'genoc-contract-'));
  try {
    linkGenoc(outputDir);
    const analyzed = analyzeYaml(
      `openapi: 3.1.0
info: { title: Test, version: "1" }
${spec}`,
      { strategy: 'operationId-with-fallback' }
    );
    const output = generateOutput(analyzed, { input: 'test.yaml', outputDir });
    writeFileSync(join(outputDir, 'package.json'), '{"type":"module"}');
    for (const file of ['client', 'contracts', 'index'] as const) {
      writeFileSync(join(outputDir, file + '.ts'), output[file]);
    }
    const entry = join(outputDir, 'consumer.ts');
    writeFileSync(entry, `import { createClient } from './index.js';\n${consumer}`);
    expectFilesCompile([entry], { emit: true });
    const url = pathToFileURL(join(outputDir, 'consumer.js')).href;
    return (await import(/* @vite-ignore */ url)).default;
  } finally {
    rmSync(outputDir, { recursive: true, force: true });
  }
}

it('binds each path parameter once and encodes every occurrence independently of local names', async () => {
  const names = [
    'item-id',
    'item_id',
    'class',
    'query',
    'body',
    'headers',
    'requester',
    'result',
    'String',
    'encodeURIComponent',
  ];
  const path = [...names, 'item-id'].map((name) => '/{' + name + '}').join('');
  const params = names.map((name) => ({
    name,
    in: 'path',
    required: true,
    schema: { type: 'string' },
  }));
  const result = await runClient(
    `
paths:
  ${path}:
    post:
      operationId: submit
      parameters:
        - { name: q, in: query, required: true, schema: { type: string } }
        - { name: h, in: header, required: true, schema: { type: string } }
${params.map((param) => '        - ' + JSON.stringify(param)).join('\n')}
      requestBody:
        required: true
        content: { application/json: { schema: { type: string } } }
      responses:
        '204': { description: saved }
`,
    `
    let captured: unknown;
    const client = createClient(async <T>(_method: string, path: string, options: unknown) => {
      captured = { path, options };
      return undefined as T;
    });
    await client.submit('a/b', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', { q: 'find' }, 'data', { h: 'value' });
    export default captured;
  `
  );
  expect(result).toEqual({
    path: '/a%2Fb/b/c/d/e/f/g/h/i/j/a%2Fb',
    options: { query: { q: 'find' }, body: 'data', headers: { h: 'value' } },
  });
});

it('keeps component references distinct from operation, server and security types', async () => {
  const result = await runClient(
    `
components:
  schemas:
    GetItemsResponse: {type: integer}
    GetItemsQuery: {type: string}
    ServerParams: {type: integer}
    TokenAuth: {type: integer}
    SecuritySchemes: {type: integer}
  securitySchemes:
    token: { type: http, scheme: bearer }
    second: { type: http, scheme: basic }
servers:
  - url: 'https://example.org/{version}'
    variables: { version: { default: v1 } }
paths:
  /items:
    get:
      parameters:
        - {name: q, in: query, required: true, schema: {type: string}}
      responses:
        '200':
          description: Count
          content: { application/json: { schema: { $ref: '#/components/schemas/GetItemsResponse' } } }
`,
    `
    import type { GetItemsQuery, GetItemsResponseModel, ServerParams, TokenAuth, SecuritySchemes } from './index.js';
    const query: GetItemsQuery = { q: 'today' };
    const client = createClient(async <T>() => 42 as T);
    const count: GetItemsResponseModel = await client.getItems(query);
    export default count;
  `
  );
  expect(result).toBe(42);
});

it('uses the original server variable and multipart field names, including punctuation', async () => {
  const result = await runClient(
    `
servers:
  - url: 'https://example.org/{api-version}'
    variables: { api-version: { default: v1 } }
paths:
  /files:
    post:
      requestBody:
        required: true
        content:
          multipart/form-data:
            schema:
              type: object
              required: [cover-image, page-count]
              properties:
                cover-image: { type: string, format: binary }
                page-count: { type: integer }
                alt-text: { type: string }
      responses:
        '204': {description: saved}
`,
    `
    import type { ServerParams } from './index.js';
    const server: ServerParams = { 'api-version': 'v1' };
    let captured: unknown;
    const client = createClient(async <T>(_method: string, _path: string, opts: { body?: unknown }) => {
      const body = opts.body as FormData;
      captured = [(body.get('cover-image') as File).name, body.get('page-count'), body.get('alt-text')];
      return undefined as T;
    });
    await client.postFiles({ 'cover-image': { data: new Blob(['cover']), filename: 'cover.png' },
      'page-count': 2, 'alt-text': 'cover' });
    export default captured;
  `
  );
  expect(result).toEqual(['cover.png', '2', 'cover']);
});

it('accepts typed headers and forwards strings while omitting undefined values', async () => {
  const result = await runClient(
    `
paths:
  /items:
    get:
      parameters:
        - { name: X-Count, in: header, schema: { type: integer } }
        - { name: Flag, in: header, schema: { type: boolean } }
        - { name: Trace, in: header, schema: { type: string } }
      responses:
        '204': {description: OK}
`,
    `
    const calls: unknown[] = [];
    const client = createClient(async <T>(_method: string, _path: string, opts: { headers?: Record<string, string> }) => {
      calls.push(opts.headers);
      return undefined as T;
    });
    await client.getItems({ 'X-Count': 0, Flag: false, Trace: undefined });
    await client.getItems();
    export default calls;
  `
  );
  expect(result).toEqual([{ 'X-Count': '0', Flag: 'false' }, undefined]);
});

it('accepts JSON, streams and no content from one operation without requiring a stream', async () => {
  const result = await runClient(
    `
paths:
  /items:
    get:
      responses:
        '200':
          description: Text
          content: { application/json: { schema: { type: string } } }
        '201':
          description: File
          content: { application/octet-stream: { schema: { type: string, format: binary } } }
        '204': { description: Empty }
`,
    `
    import { StreamResponse } from './index.js';
    const stream = new StreamResponse(new ReadableStream<Uint8Array>());
    const replies = ['ok', stream, undefined];
    const client = createClient(async <T>(_method: string, _path: string, options: { expectStream?: true }) => {
      if (options.expectStream) throw new Error('stream required');
      return replies.shift() as T;
    });
    export default [await client.getItems(), (await client.getItems()) === stream, await client.getItems()];
  `
  );
  expect(result).toEqual(['ok', true, undefined]);
});

it('prioritizes exact errors over ranges and ranges over default, with matching narrowing', async () => {
  const result = await runClient(
    `
paths:
  /items:
    get:
      responses:
        '4XX':
          description: Rejected
          content: { application/json: { schema: { type: integer } } }
        '404':
          description: Missing
          content: { application/json: { schema: { type: string } } }
        default: {description: Other}
`,
    `
    import { ErrorResponse, DefaultApiError, isDefinedError } from './index.js';
    import { decorateWithErrors } from 'genoc/runtime';
    if (false) {
      // @ts-expect-error error metadata can only be attached to methods
      decorateWithErrors(0, []);
    }
    async function invoke(status: number) {
      const client = createClient(async () => new ErrorResponse(status, status === 404 ? 'missing' : 1));
      try {
        await client.getItems();
      } catch (error) {
        if (isDefinedError(error, client.getItems)) {
          // @ts-expect-error 500 is not declared by 4XX
          if (error.status === 500) return 'unexpected';
          if (error.status === 404) return error.data.toUpperCase();
          return [error.status, error.data.toFixed()];
        }
        if (error instanceof DefaultApiError) return 'default';
        throw error;
      }
    }
    export default await Promise.all([399, 400, 404, 499, 500].map(invoke));
  `
  );
  expect(result).toEqual(['default', [400, '1'], 'MISSING', [499, '1'], 'default']);
});

it('preserves string and numeric alternatives of a multipart field', async () => {
  const result = await runClient(
    `
paths:
  /labels:
    post:
      requestBody:
        required: true
        content:
          multipart/form-data:
            schema:
              type: object
              required: [label]
              properties:
                label: { type: [string, integer] }
      responses:
        '204': { description: OK }
`,
    `
    const sent: unknown[] = [];
    const client = createClient(async <T>(_method: string, _path: string, opts: { body?: unknown }) => {
      sent.push((opts.body as FormData).get('label'));
      return undefined as T;
    });
    await client.postLabels({ label: 4 });
    await client.postLabels({ label: 'plain' });
    export default sent;
  `
  );
  expect(result).toEqual(['4', 'plain']);
});
