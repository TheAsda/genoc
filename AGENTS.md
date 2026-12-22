# AGENTS.md — genoc

## What this project does

Generates typed TypeScript HTTP clients from OpenAPI 3.0 / 3.1 specs (JSON/YAML, file or URL). Outputs three files: `contracts.ts` (types), `client.ts` (client with `createClient(requester)` factory), and `index.ts` (barrel re-exporting both) into the specified output directory. The user supplies a `Requester` implementation at runtime. Requires Node ≥ 20.18.1.

## Commands

```bash
npm run build          # tsc → dist/
npm run check          # tsc --noEmit (type check only)
npm run test           # vitest run
npm run lint           # oxlint
npm run lint:fix       # oxlint --fix
npm run format         # oxfmt --write
npm run format:check   # oxfmt --check
```

No watch mode. CI workflow configured in `.github/workflows/ci.yml` (lint, format check, type check, test on bun). Build before testing generated output.

### Running a single test

```bash
npx vitest run tests/unit/schema-mapper.test.ts
npx vitest run tests/integration/petstore.test.ts
```

Update snapshots: `npx vitest run --update` (or `-u`).

## Architecture (codegen pipeline)

```
spec-reader → version detection → optional transform → validation → ref-resolver → analyzer (analyze() → AnalyzedSpec)
                                                                                     ↓
                                               contracts-generator ←────────────────┘   (renderers read AnalyzedSpec
                                               client-generator ←── method-generator     only — never the raw spec)
                                                      ↓
                                               pipeline → write to disk
```

### Key modules

| Directory / File                       | Purpose                                                                                                                                                                                                                                                                    |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/parser/`                          | Spec loading (`spec-reader`), `$ref` resolution (`ref-resolver`), validation                                                                                                                                                                                               |
| `src/parser/version/`                  | Version seam: `resolveVersion(doc, override?)` → `VersionProfile` (detected/effective dialect + derived `preserveRefSiblings`) and `validateSpec(doc, version)` dispatching to per-version validators.                                                                     |
| `src/analyzer/`                        | Translation layer: `analyze(doc)` → `AnalyzedSpec` (operations, finished TS type text, security/server types, multipart/binary facts) in `analyze.ts`; path → `AnalyzedOperation[]` (`path-analyzer.ts`), schema → TS types (`SchemaMapper`), method naming (`naming.ts`)  |
| `src/generator/contracts-generator.ts` | Renders the `*.contracts.ts` file from `AnalyzedSpec` (`renderContracts`) — pure string assembly, no raw spec reads                                                                                                                                                        |
| `src/generator/client-generator.ts`    | Renders the `*.client.ts` file from `AnalyzedSpec` (`renderClient`, method bodies via `buildClientMethodBody`) + `generateOutput` orchestration over both renderers                                                                                                        |
| `src/generator/method-generator.ts`    | Generates individual API method signatures (params, JSDoc)                                                                                                                                                                                                                 |
| `src/pipeline.ts`                      | Pipeline entry `generateFullOutput(doc, config)`: builds `RefResolver` → runs `analyze()` once → `generateOutput` → writes files to disk. Enforced boundary: generators must not import `src/types/openapi` (oxlint `no-restricted-imports`, scoped to `src/generator/**`) |
| `src/utils/generator-helpers.ts`       | Shared codegen helpers: `toPascalCase`, `makeHeader`, `sanitizeTypeName`, `buildSchemaRenameMap`, JSDoc builders                                                                                                                                                           |
| `src/utils/operation-naming.ts`        | Single source of operation-derived names: `getOperationTypePrefix`, `getSuccessType`, `getErrorType`, runtime/client name constants, derived `RESERVED_TYPE_NAMES`                                                                                                         |
| `src/types/`                           | Shared types: `OpenAPIDocument`, `GeneratorConfig`, `MethodNameStrategy`, `SchemaObject`                                                                                                                                                                                   |
| `src/utils/`                           | Case conversion (`case.ts`), string utils, URL helpers                                                                                                                                                                                                                     |

### Entry points

- **CLI**: `src/cli/` uses `@stricli/core`.
  - `app.ts` — Command definition (`buildCommand` + `buildApplication`), typed flags, lazy loader
  - `impl.ts` — Lazy-loaded implementation using `this.process.stdout.write()` (not `console.log`); drives `src/pipeline.ts`'s `generateFullOutput`
  - `transform.ts` — Runs a selected client's trusted local module after version detection and before validation. TypeScript loads `jiti` on demand.
  - `index.ts` — Thin entry point: shebang + `run(app, args, { process })` + `process.exit()`
  - `errors.ts` — `UserError` class for CLI-facing errors
  - Binary: `genoc [<spec>] [flags]` (optional positional spec arg, not `--input`)
- **Runtime** — Generated code imports `Requester`, response/error classes, and `isDefinedError` from `genoc/runtime` (`src/runtime/`).
- **Transforms** — `genoc/transform` (`src/transform.ts`) exports `defineTransform` and the `Transform` and `TransformDocument` types for user scripts. The package root exports nothing.

### CLI flags

| Flag                     | Default         | Description                                                                                              |
| ------------------------ | --------------- | -------------------------------------------------------------------------------------------------------- |
| `--output-dir`           | (optional)      | Output directory; required when no config file supplies it                                               |
| `--method-name-strategy` | `path-based`    | `path-based` \| `operationId` \| `operationId-with-fallback`                                             |
| `--spec-version`         | auto-detect     | Override version detection (`"3.0"` or `"3.1"`)                                                          |
| `--strict-version`       | `true`          | Warn if `--spec-version` mismatches detected version; config file value applies when the flag is omitted |
| `--runtime-import-path`  | `genoc/runtime` | Module specifier generated code imports runtime classes from                                             |
| `--proxy`                | (none)          | HTTP(S) proxy URL for fetching specs; overrides HTTP_PROXY/HTTPS_PROXY env vars                          |
| `--transform`            | (none)          | Local .ts, .mts or .mjs script override, relative to CWD. Requires `--project` with a clients map.       |
| `--config`               | (none)          | Path to `.genocrc.yml` / `.genocrc.json`; skips discovery                                                |
| `--project`              | (none)          | Run only the named client from a multi-client config                                                     |

Config files: `.genocrc.yml` (not `.genocrc.yaml`) and `.genocrc.json`, discovered per-directory then upward to the git boundary; `--config <path>` skips discovery. Relative `input`, `outputDir` and `transform` paths resolve against the config file's directory. Discovered configs can run trusted local scripts automatically. See `docs/configuration.md` for shapes, precedence, and conflict rules.

## ESM module system

`"type": "module"` with `NodeNext` resolution. **All local imports use `.js` extensions** (required by NodeNext). Example:

```ts
import { load } from '../parser/spec-reader.js';
```

## TypeScript strictness

`tsconfig.json` enables `verbatimModuleSyntax` and `erasableSyntaxOnly`:

- **`import type` required** for type-only imports (no runtime value). Use `import type { X }` or `import { type X }`.
- **No `enum` declarations**, `namespace`, parameter properties, or other non-erasable syntax.

## Key conventions

- **Operation naming lives in one module** (`src/utils/operation-naming.ts`): the operation type-prefix helpers, runtime/client name constants, and the derived `RESERVED_TYPE_NAMES`. All generators import names from this single source.
- Type naming prefix: `{Method}{PathSegments}` in PascalCase (e.g., `GetApiV1Products`).
- Output file names are fixed: `contracts.ts`, `client.ts`, and `index.ts`, written directly into the output directory.
- Method naming strategies: `path-based` (default, from HTTP method + path segments), `operationId` (from spec's `operationId`), `operationId-with-fallback` (uses `operationId` if present, else path-based).
- Parameter order in generated methods: path → query → body → headers (headers always last).

## Test structure

- **`tests/unit/`** — one test file per module. Includes `version/` subdirectory for version subsystem tests (detector, resolveVersion, validate dispatch, v3.0 validator, cross-version).
- **`tests/integration/`** — full pipeline tests with snapshot assertions + `tsc --strict --noEmit` compilation of generated output. Petstore specs (v3.0, v3.1) are the primary fixtures. `real-world-specs/` for additional coverage. Snapshots in `__snapshots__/`.
- **`tests/validation/`** — comprehensive OpenAPI feature coverage tests organized by version and area (data types, keywords, params, bodies, uploads, refs, components, responses, errors, security, servers, operations, webhooks). 13 test files.
- **`tests/spec-examples/`** — OpenAPI spec feature tests (schemas, parameters, request bodies, responses). Has `v3.0/` subdirectory for version-specific behavior (nullable, exclusive-min-max, file-upload).
- **`tests/fixtures/`** — OpenAPI spec files used by tests. `v3.0/` subdirectory for 3.0-specific fixtures.
- **`tests/type-assertions/`** — Compile-time type correctness checks (e.g. `is-defined-error-types.ts`, `cross-variant-assignability.ts`).
- **`tests/poc/`** — Proof-of-concept files validating codegen patterns compile correctly (e.g. `symbol-const-check.ts`).
- **`tests/type-helpers.ts`** / **`tests/type-helpers.test.ts`** — Shared type assertion utilities.
- Vitest config: `globals: true` — tests use global `describe`/`it`/`expect` without explicit imports.

### Integration test pattern

Integration tests compile generated output with `tsc --strict` to verify type correctness. The `TSC_FLAGS` constant is defined per test file.

## Version module

`src/parser/version/` owns two jobs — "what dialect is this spec" and "is it valid":

- `resolveVersion(doc, override?)` (in `version-detector.ts`) — always runs real detection and returns a `VersionProfile`: `{ detected, effective, preserveRefSiblings }`. An explicit override becomes `effective`; `preserveRefSiblings` is derived from `effective` (`'3.1'` ⇒ `true`). A 3.2 document throws the "not yet supported" error here.
- `validateSpec(doc, version)` (in `validate.ts`) — dispatches to `v3.0/validator.ts` or `v3.1/validator.ts`; throws on invalid documents.

`RefResolver` takes a `preserveRefSiblings` option, sourced from `VersionProfile` (no string-comparing `doc.openapi` outside this module — see CONTEXT.md).

## Generated output structure

**Contracts file** (`*.contracts.ts`): schema types → security scheme types → server variable types → per-operation query/header/body/response/error types → `StreamResponse` class (headers as `Record<string, string>`) → `ErrorResponse` class (headers as `Record<string, string>`) → `ApiError<TStatus, TData>` class → `DefaultApiError<TData>` class → `RequesterFailError`. Also includes per-operation error union types.

Discriminated families (from the discriminator registry in `AnalyzedSpec`): each variant injects its discriminator literal exactly once, at its own named definition; same-family cross-variant inheritance renders `Omit<Sibling, 'Prop'>`. A concrete base (no `oneOf`/`anyOf`, or listed in its own `mapping`) joins its own family; every family with members emits a collision-safe `{Base}Variant` union (base ∪ mapping values ∪ implicit oneOf/anyOf refs ∪ implicit direct-allOf children, in that order). A `$ref` to the base resolves to `{Base}Variant` everywhere except inside same-family member definitions, where a member base renders via the same-family `Omit` rule and a non-member base keeps its bare name; if a family has no members, base refs fall back to the bare base name and no union is emitted.

**Client file** (`*.client.ts`): imports from contracts file (`ApiError`, `UnspecifiedApiError`, `ErrorResponse`, `StreamResponse`, `RequesterFailError`) → `decorateWithErrors<T, E>()` (attaches `__definedErrors` property) → `Requester` type (returns `TResponse | StreamResponse | ErrorResponse`) → `isDefinedError` type guard (uses `__definedErrors` property for narrowing) → `createClient(requester)` factory → methods with try/catch wrapping `ApiError` throws + `StreamResponse` binary handling. Error codes attached via `decorateWithErrors(fn, [400, ...] as const)`.

**Index file** (`index.ts`): barrel under the standard genoc header with two star re-exports — `export * from './contracts.js';` + `export * from './client.js';`. Any future fixed value export must be added to the owning constant in `src/utils/operation-naming.ts` (`RUNTIME_CLASS_NAMES` / `CLIENT_SURFACE_NAMES`, so `RESERVED_TYPE_NAMES` derives it automatically), because star re-exports silently drop ambiguous names.

## Dependencies

The CLI uses `yaml` for parsing, `@stricli/core` for flags, `lilconfig` and `zod` for configuration, and `jiti` for TypeScript transforms. The optional peer `undici` (`^6.13.0 || ^7 || ^8`) provides proxy support. Development tools include `typescript`, `vitest`, `oxlint` and `oxfmt`.
