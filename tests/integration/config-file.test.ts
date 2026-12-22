import { spawnSync } from 'child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';

import { afterAll, describe, expect, it } from 'vitest';

import { expectFilesCompile } from '../helpers/compile-check.js';
import { linkGenoc } from '../helpers/link-genoc.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const CLI_ENTRY = join(REPO_ROOT, 'dist/cli/index.js');
const PETSTORE_31_FIXTURE = join(REPO_ROOT, 'tests/fixtures/petstore.yaml');
const PETSTORE_30_FIXTURE = join(REPO_ROOT, 'tests/fixtures/v3.0/petstore.yaml');

const GENERATED_FILES = ['contracts.ts', 'client.ts', 'index.ts'] as const;

const tempDirs: string[] = [];

function makeProject(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), `genocrc-e2e-${prefix}-`));
  tempDirs.push(dir);
  return dir;
}

type CliResult = { status: number | null; stdout: string; stderr: string };

/** Runs the built CLI (`dist/cli/index.js`) as a real child process — never src/. */
function runCli(args: string[], cwd: string): CliResult {
  const result = spawnSync(process.execPath, [CLI_ENTRY, ...args], {
    cwd,
    encoding: 'utf8',
  });
  if (result.error !== undefined) {
    throw new Error(`Failed to spawn CLI: ${String(result.error)}`);
  }
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function writeConfig(dir: string, content: Record<string, unknown>, name = '.genocrc.yml'): string {
  // JSON is valid YAML — keeps configs readable and quoting-free.
  const filepath = join(dir, name);
  writeFileSync(filepath, JSON.stringify(content, null, 2));
  return filepath;
}

function copyFixtureIn(dir: string, fixturePath: string, name: string): string {
  const target = join(dir, name);
  copyFileSync(fixturePath, target);
  return target;
}

function expectGeneratedFiles(dir: string): void {
  for (const file of GENERATED_FILES) {
    expect(existsSync(join(dir, file)), `${dir}/${file} should exist`).toBe(true);
  }
}

afterAll(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('Config file end-to-end (real CLI process)', () => {
  it('dist/cli/index.js exists (build before running this suite)', () => {
    expect(existsSync(CLI_ENTRY)).toBe(true);
  });

  // Scenario 1 — flat config happy path
  it('flat .genocrc.yml with input+outputDir generates with zero arguments', () => {
    const root = makeProject('flat');
    copyFixtureIn(root, PETSTORE_31_FIXTURE, 'petstore.yaml');
    writeConfig(root, { input: './petstore.yaml', outputDir: './out' });

    const result = runCli([], root);

    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toContain('✅ Success! Generated client files:');
    expect(result.stdout).toContain('Generated 1/1 clients');
    expectGeneratedFiles(join(root, 'out'));
  });

  // Scenario 1b — flat .genocrc.json happy path
  it('flat .genocrc.json with input+outputDir generates with zero arguments', () => {
    const root = makeProject('flat-json');
    copyFixtureIn(root, PETSTORE_31_FIXTURE, 'petstore.yaml');
    writeConfig(root, { input: './petstore.yaml', outputDir: './out' }, '.genocrc.json');

    const result = runCli([], root);

    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toContain('✅ Success! Generated client files:');
    expect(result.stdout).toContain('Generated 1/1 clients');
    expectGeneratedFiles(join(root, 'out'));
  });

  // Scenario 2 — multi-client config, both targets, declaration order, compile check
  it('multi-client config generates both targets in declaration order and output compiles', () => {
    const root = makeProject('multi');
    copyFixtureIn(root, PETSTORE_30_FIXTURE, 'petstore-v3-0.yaml');
    copyFixtureIn(root, PETSTORE_31_FIXTURE, 'petstore-v3-1.yaml');
    writeConfig(root, {
      clients: {
        petstore30: { input: './petstore-v3-0.yaml', outputDir: './out-30' },
        petstore31: { input: './petstore-v3-1.yaml', outputDir: './out-31' },
      },
    });

    const result = runCli([], root);

    expect(result.status).toBe(0);
    // v3.0 petstore fixture legitimately triggers the nullable deprecation
    // warning on stderr — only assert no failure markers there.
    expect(result.stderr).not.toContain('× client');
    expect(result.stderr).not.toContain('targets failed');
    expect(result.stdout).toContain('Loaded OpenAPI 3.0.3 spec');
    expect(result.stdout).toContain('Loaded OpenAPI 3.1.0 spec');
    expect(result.stdout.indexOf('out-30')).toBeLessThan(result.stdout.indexOf('out-31'));
    expect(result.stdout).toContain('Generated 2/2 clients');

    const out30 = join(root, 'out-30');
    const out31 = join(root, 'out-31');
    expectGeneratedFiles(out30);
    expectGeneratedFiles(out31);

    // tsc --strict on BOTH generated outputs via the shared helper.
    linkGenoc(out30);
    linkGenoc(out31);
    expectFilesCompile(GENERATED_FILES.map((file) => join(out30, file)));
    expectFilesCompile(GENERATED_FILES.map((file) => join(out31, file)));
  });

  // Scenario 3 — --project selection
  it('--project selects only the named client', () => {
    const root = makeProject('project');
    copyFixtureIn(root, PETSTORE_31_FIXTURE, 'petstore.yaml');
    writeConfig(root, {
      clients: {
        alpha: { input: './petstore.yaml', outputDir: './out-alpha' },
        beta: { input: './petstore.yaml', outputDir: './out-beta' },
      },
    });

    const result = runCli(['--project', 'alpha'], root);

    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expectGeneratedFiles(join(root, 'out-alpha'));
    expect(existsSync(join(root, 'out-beta'))).toBe(false);
  });

  // Scenario 4 — invalid config: unknown key names the key path
  it('unknown config key exits 1 and stderr names the offending key path', () => {
    const root = makeProject('invalid-key');
    copyFixtureIn(root, PETSTORE_31_FIXTURE, 'petstore.yaml');
    writeConfig(root, { input: './petstore.yaml', outputDir: './out', bogusKey: 1 });

    const result = runCli([], root);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Invalid genocrc configuration');
    expect(result.stderr).toContain("unknown key 'bogusKey' at configuration root");
    expect(existsSync(join(root, 'out'))).toBe(false);
  });

  // Scenario 5 — one target fails, partial writes documented
  it('failing second target exits 1, keeps first target files on disk, aggregates stderr', () => {
    const root = makeProject('partial');
    copyFixtureIn(root, PETSTORE_31_FIXTURE, 'petstore.yaml');
    writeConfig(root, {
      clients: {
        A: { input: './petstore.yaml', outputDir: './out-a' },
        B: { input: './does-not-exist.yaml', outputDir: './out-b' },
      },
    });

    const result = runCli([], root);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('× client "B":');
    expect(result.stderr).toContain('1/2 targets failed');
    // Successful target A's output is fully on disk (partial write semantics).
    expectGeneratedFiles(join(root, 'out-a'));
    // The failing target never creates its output directory.
    expect(existsSync(join(root, 'out-b'))).toBe(false);
  });

  // Scenario 6 — subdir invocation: paths resolve against the CONFIG dir, not cwd
  it('invoking from a subdirectory writes outputs relative to the config dir', () => {
    const root = makeProject('subdir');
    copyFixtureIn(root, PETSTORE_31_FIXTURE, 'petstore.yaml');
    writeConfig(root, { input: './petstore.yaml', outputDir: './out' });
    const sub = join(root, 'sub');
    mkdirSync(sub);

    const result = runCli([], sub);

    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toContain('Generated 1/1 clients');
    expectGeneratedFiles(join(root, 'out'));
    expect(existsSync(join(sub, 'out'))).toBe(false);
  });

  // Scenario 7 — same spec, two clients: statelessness proof
  it('same spec under two clients produces byte-identical output in both dirs', () => {
    const root = makeProject('same-spec');
    copyFixtureIn(root, PETSTORE_31_FIXTURE, 'petstore.yaml');
    writeConfig(root, {
      clients: {
        first: { input: './petstore.yaml', outputDir: './out-first' },
        second: { input: './petstore.yaml', outputDir: './out-second' },
      },
    });

    const result = runCli([], root);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Generated 2/2 clients');
    expectGeneratedFiles(join(root, 'out-first'));
    expectGeneratedFiles(join(root, 'out-second'));
    for (const file of GENERATED_FILES) {
      expect(readFileSync(join(root, 'out-first', file))).toEqual(
        readFileSync(join(root, 'out-second', file))
      );
    }
  });

  // Scenario 8 — explicit --config from a directory with no discoverable config
  it('--config explicit path works from a directory with no discoverable config', () => {
    // Fresh tree guaranteed to contain no config file anywhere.
    const root = makeProject('explicit-config');
    const conf = join(root, 'conf');
    const runDir = join(root, 'run');
    mkdirSync(conf);
    mkdirSync(runDir);
    copyFixtureIn(conf, PETSTORE_31_FIXTURE, 'petstore.yaml');
    const configPath = writeConfig(
      conf,
      { input: './petstore.yaml', outputDir: './out' },
      'config.yml'
    );

    const result = runCli(['--config', configPath], runDir);

    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toContain('Generated 1/1 clients');
    // Relative outputDir resolves against the config file's directory (conf/), not cwd.
    expectGeneratedFiles(join(conf, 'out'));
    expect(existsSync(join(runDir, 'out'))).toBe(false);
  });

  // Scenario 9 — import-graph guard for CLI dependencies
  it('keeps config and transform loaders out of the published runtime', () => {
    const runtimeDir = join(REPO_ROOT, 'dist', 'runtime');
    const files = readdirSync(runtimeDir).filter((file) => file.endsWith('.js'));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const bundle = readFileSync(join(runtimeDir, file), 'utf8');
      expect(bundle.match(/zod|lilconfig|jiti/g) ?? []).toEqual([]);
    }
  });
});

describe('Document transforms (real CLI process)', () => {
  it('applies a config-relative TypeScript transform before validation and generation', () => {
    const root = makeProject('transform');
    const cwd = join(root, 'nested');
    mkdirSync(cwd);
    linkGenoc(root);
    const input = join(root, 'export.json');
    const broken = JSON.stringify({ openapi: '3.1.0', components: { schemas: {} } });
    writeFileSync(input, broken);
    writeConfig(root, { input: './export.json', outputDir: './out', transform: './fix #1.ts' });
    const script = join(root, 'fix #1.ts');
    writeFileSync(
      script,
      `
      import { defineTransform } from 'genoc/transform';

      export default defineTransform(async (doc, { warn }) => {
        const title: string = 'Rules';
        warn('Restored missing info');
        doc.info = { title, version: '1' };
        return {
          ...doc,
          components: { schemas: { Rule: { type: 'string' } } },
        };
      });
    `
    );

    const result = runCli([], cwd);

    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain('Restored missing info');
    expect(readFileSync(input, 'utf8')).toBe(broken);
    expectGeneratedFiles(join(root, 'out'));
    expect(readFileSync(join(root, 'out/contracts.ts'), 'utf8')).toContain(
      'export type Rule = string'
    );
    expectFilesCompile([script, join(root, 'out/index.ts')]);
  });

  it('requires a single project for --transform and replaces its script from the working directory', () => {
    const root = makeProject('override');
    const cwd = join(root, 'nested');
    mkdirSync(cwd);
    copyFixtureIn(root, PETSTORE_30_FIXTURE, 'service.yaml');
    writeConfig(
      root,
      {
        clients: {
          selected: { input: './service.yaml', outputDir: './selected', transform: './unused.ts' },
          other: { input: './service.yaml', outputDir: './other', transform: './unused.ts' },
        },
      },
      '.genocrc.json'
    );
    writeFileSync(join(root, 'unused.ts'), 'throw new Error("unexpected import");');
    writeFileSync(
      join(cwd, 'override.mts'),
      `
      import type { Transform } from 'genoc/transform';
      const override: Transform = (doc, { warn }) => {
        warn('Using the override');
        return doc;
      };
      export default override;
    `
    );

    const all = runCli(['--transform', './override.mts'], cwd);
    expect(all.status).toBe(1);
    expect(all.stderr).toContain('--project');
    expect(existsSync(join(root, 'selected'))).toBe(false);

    const one = runCli(['--project', 'selected', '--transform', './override.mts'], cwd);
    expect(one.status, one.stderr).toBe(0);
    expect(one.stderr).toContain('Using the override');
    expectGeneratedFiles(join(root, 'selected'));
    expect(existsSync(join(root, 'other'))).toBe(false);
  });

  it('keeps the previous client on a rejected transform and continues with fresh input', () => {
    const root = makeProject('rejected');
    copyFixtureIn(root, PETSTORE_31_FIXTURE, 'service.yaml');
    mkdirSync(join(root, 'broken'));
    writeFileSync(join(root, 'broken/client.ts'), 'previous client');
    writeFileSync(
      join(root, 'check #1.mjs'),
      `
      export default async (doc) => {
        delete doc.info;
        throw new Error('Expected a Rule schema');
      };
    `
    );
    writeConfig(root, {
      clients: {
        broken: { input: './service.yaml', outputDir: './broken', transform: './check #1.mjs' },
        original: { input: './service.yaml', outputDir: './original' },
      },
    });

    const result = runCli([], root);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('client "broken"');
    expect(result.stderr).toContain('check #1.mjs');
    expect(result.stderr).toContain('Expected a Rule schema');
    expect(result.stderr).toContain('1/2 targets failed');
    expect(readdirSync(join(root, 'broken'))).toEqual(['client.ts']);
    expect(readFileSync(join(root, 'broken/client.ts'), 'utf8')).toBe('previous client');
    expectGeneratedFiles(join(root, 'original'));
  });

  it.each([
    ['export default {}', 'default function export'],
    ['export default () => {}', 'return the OpenAPI document'],
    ['export default () => []', 'return the OpenAPI document'],
    ['export default doc => { doc.openapi = "3.1.1"; return doc }', 'document version'],
    ['export default doc => ({ ...doc, swagger: "2.0" })', 'document version'],
    ['export default doc => ({ ...doc, info: {} })', "must have a 'title' field"],
  ])('rejects an invalid transform or document before writing (%s)', (source, error) => {
    const root = makeProject('invalid-transform');
    writeFileSync(join(root, 'fix.mjs'), source);
    const result = runCli(
      [PETSTORE_31_FIXTURE, '--transform', 'fix.mjs', '--output-dir', 'out'],
      root
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(error);
    expect(existsSync(join(root, 'out'))).toBe(false);
  });

  it.each(['https://example.org/fix.ts', 'file:///fix.mjs', 'fix.d.ts', 'fix.d.mts', 'fix.js'])(
    'rejects unsupported transform paths before import (%s)',
    (transform) => {
      const root = makeProject('bad-path');
      writeConfig(root, { input: PETSTORE_31_FIXTURE, outputDir: './out', transform });
      const result = runCli([], root);

      expect(result.status).toBe(1);
      expect(result.stderr).toContain('local .ts, .mts or .mjs');
      expect(existsSync(join(root, 'out'))).toBe(false);
    }
  );

  it('reports a missing transform by filename', () => {
    const root = makeProject('missing');
    const result = runCli(
      [PETSTORE_31_FIXTURE, '--output-dir', 'out', '--transform', 'missing.ts'],
      root
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('missing.ts');
    expect(existsSync(join(root, 'out'))).toBe(false);
  });

  it('types synchronous and asynchronous callbacks through the public package export', () => {
    expectFilesCompile([join(REPO_ROOT, 'tests/type-assertions/transform.ts')]);
  });

  it('repairs a shared request body before resolving references and matches a clean generation', () => {
    const root = makeProject('uploads');
    linkGenoc(root);
    const original = join(REPO_ROOT, 'tests/fixtures/openapi-3.0-full.yaml');
    const broken = readFileSync(original, 'utf8').replace(
      'multipart/form-data',
      'application/x-www-form-urlencoded'
    );
    writeFileSync(join(root, 'broken.yaml'), broken);
    const script = join(root, 'uploads.mts');
    writeFileSync(
      script,
      `
      import type { Transform } from 'genoc/transform';
      const fix: Transform = (doc) => {
        const body = doc.components?.requestBodies?.MultipartBody;
        if (!body || '$ref' in body || !body.content) throw new Error('Missing form');
        const form = body.content['application/x-www-form-urlencoded'];
        if (!form) throw new Error('Unexpected media type');
        body.content = { 'multipart/form-data': form };
        return doc;
      };
      export default fix;
    `
    );
    writeConfig(
      root,
      {
        clients: {
          repaired: { input: './broken.yaml', outputDir: './repaired', transform: './uploads.mts' },
          clean: { input: original, outputDir: './clean' },
        },
      },
      '.genocrc.json'
    );

    const result = runCli([], root);

    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toBe('');
    expectFilesCompile([script]);
    expect(readFileSync(join(root, 'repaired/contracts.ts'), 'utf8')).toContain(
      'file_field: FileInput'
    );
    for (const file of GENERATED_FILES) {
      expect(readFileSync(join(root, 'repaired', file))).toEqual(
        readFileSync(join(root, 'clean', file))
      );
    }
  });

  it('checks the input version before importing the transform and validates the result with the override', () => {
    const root = makeProject('version');
    writeFileSync(join(root, 'unsupported.json'), JSON.stringify({ openapi: '3.2.0' }));
    writeFileSync(
      join(root, 'fix.mjs'),
      `
      import { writeFileSync } from 'node:fs';
      writeFileSync('imported', '');

      export default (doc, { warn }) => {
        warn('Running transform');
        return doc;
      };
    `
    );
    const flags = ['--output-dir', 'out', '--transform', './fix.mjs', '--spec-version', '3.0'];
    const unsupported = runCli(['unsupported.json', ...flags], root);
    expect(unsupported.status).toBe(1);
    expect(unsupported.stderr).toContain('OpenAPI 3.2 is not yet supported');
    expect(existsSync(join(root, 'imported'))).toBe(false);

    const mismatch = runCli([PETSTORE_31_FIXTURE, ...flags], root);
    expect(mismatch.status).toBe(1);
    expect(existsSync(join(root, 'imported'))).toBe(true);
    expect(mismatch.stderr).toContain('Running transform');
    expect(mismatch.stderr).toContain("OpenAPI version must start with '3.0'");
    expect(existsSync(join(root, 'out'))).toBe(false);
  });
});
