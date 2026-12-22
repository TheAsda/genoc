# Configuration

## CLI reference

| Argument                 | Default         | Description                                                                                                                                                                                                |
| ------------------------ | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<spec>` (positional)    | (optional)      | Path or URL to an OpenAPI 3.0 or 3.1 spec (JSON or YAML); optional when a config file supplies `input`; see [Configuration files](#configuration-files)                                                    |
| `--output-dir`, `-o`     | (optional)      | Output directory for generated files; required when no config file supplies `outputDir`                                                                                                                    |
| `--method-name-strategy` | `path-based`    | Method naming strategy                                                                                                                                                                                     |
| `--spec-version`         | auto-detect     | Override version detection (`"3.0"` or `"3.1"`)                                                                                                                                                            |
| `--strict-version`       | `true`          | Warn if `--spec-version` mismatches detected version; a config file value applies when the flag is omitted                                                                                                 |
| `--runtime-import-path`  | `genoc/runtime` | Module specifier generated code imports runtime classes from                                                                                                                                               |
| `--proxy`                | (none)          | HTTP or HTTPS proxy URL for fetching specs from URLs; overrides the `HTTP_PROXY`, `HTTPS_PROXY`, and `NO_PROXY` environment variables; requires the `undici` package (see [Proxy support](#proxy-support)) |
| `--transform`            | (none)          | Local [document transform](#document-transforms) to run before validation. Overrides the configured script for one client.                                                                                 |
| `--config`               | (none)          | Path to a config file (`.genocrc.yml` or `.genocrc.json`); skips config discovery                                                                                                                          |
| `--project`              | (none)          | Run only the named client from a multi-client config; omit to run all clients                                                                                                                              |

## Configuration files

`genoc` reads `.genocrc.yml` or `.genocrc.json` (`.yaml` is not recognized).
Without `--config`, it looks in the current directory, then upward, stopping at
the git repository root; when both files exist, `.genocrc.yml` wins.
`--config <path>` loads exactly that file.

> **Run genoc only in repositories you trust.** A discovered config can automatically
> run a [transform](#document-transforms) and its imports with your Node.js permissions.
> This also applies when you pass a spec on the command line.

Keys mirror the CLI flags in camelCase (`--method-name-strategy` →
`methodNameStrategy`); `input` stands in for the `<spec>` positional. Precedence
is CLI flag > config file > default, but passing `--method-name-strategy
path-based` (its default) is indistinguishable from omitting the flag, so the
config wins in that case. An explicit `--strict-version` or `--no-strict-version`
flag always beats the file's `strictVersion`.

### Single client

```yaml
# .genocrc.yml
input: ./openapi/petstore.yaml
outputDir: ./src/api/petstore
methodNameStrategy: operationId-with-fallback # optional; keys mirror CLI flags
```

### Multiple clients

```yaml
# .genocrc.yml
clients:
  petstore:
    input: ./openapi/petstore.yaml
    outputDir: ./src/api/petstore
  billing:
    input: ./openapi/billing.json
    outputDir: ./src/api/billing
    methodNameStrategy: operationId # per-client overrides allowed
    transform: ./scripts/fix-billing.ts
```

Every client entry requires `input` and `outputDir`; the remaining keys are
optional. `--project <name>` generates a single client; all run by default.
`--output-dir` alongside `--project` overrides that target's `outputDir`. A
`<spec>` positional with a `clients` config is an error; use `--project`
instead. The same keys work in `.genocrc.json`.

Relative paths resolve against the config file's directory, not the working
directory. Unknown keys are rejected with the offending key path named. Clients
run sequentially; a failure doesn't stop the rest. Failures are aggregated, and
the process exits with code `1` (files already written are kept).

## Document transforms

A transform edits the parsed OpenAPI document in memory. For example, a server
may accept file uploads even though its spec describes a URL-encoded form.
Save the correction alongside the config and run `genoc` as usual.

```yaml
# .genocrc.yml
input: ./service.json
outputDir: ./src/api
transform: ./fix-uploads.ts
```

```ts
// fix-uploads.ts
import { defineTransform } from 'genoc/transform';

export default defineTransform((doc, { warn }) => {
  const body = doc.paths?.['/submissions']?.post?.requestBody;
  if (!body || '$ref' in body || !body.content) {
    throw new Error('Expected an inline request body at POST /submissions.');
  }

  const from = 'application/x-www-form-urlencoded';
  const to = 'multipart/form-data';
  if (body.content[to]) {
    warn('The spec already declares multipart. Review whether this fix is still needed.');
    return doc;
  }

  const { [from]: form, ...others } = body.content;
  if (!form) throw new Error('The request media type changed. Review POST /submissions.');

  // genoc uses the first media type for the generated method.
  body.content = { [to]: form, ...others };
  return doc;
});
```

`defineTransform` gives the callback parameter types and preserves its return
type. You can also annotate a named function with `import type { Transform } from
'genoc/transform'`. The same module exports `TransformDocument` for helper functions.
Install `genoc` in the project so these imports resolve. The CLI runs TypeScript
directly. Include your script in your project's `tsc --noEmit` check for type errors.

### When the transform runs

1. genoc reads the file or URL and detects the OpenAPI version. A parse error or
   unsupported version stops that client before genoc imports the script.
2. The default export receives a fresh, mutable document and a `warn(message)`
   function that writes to stderr. Fields may be missing and `$ref` values are
   unresolved. Editing a shared component affects every operation that uses it.
3. Return the document, even after editing it in place, or return a replacement.
   Async functions work too. Keep the original version markers unchanged.
4. genoc validates the result using the effective spec version, resolves references,
   and generates the usual three files. It leaves the input file untouched.

Throw an error when a correction becomes unsafe. A failed import, thrown error,
rejected promise, invalid return value or validation failure leaves that client's
previous output in place. Other selected clients still run, and the command exits
with code `1`.

### Selecting a script

Use one local `.ts`, `.mts` or `.mjs` file per client. Declaration files and URLs
are unsupported. Config paths resolve relative to the config file. In a
`clients` map, put `transform` on each entry that needs it. Only selected clients
load their scripts.

`--transform` replaces the configured script and resolves from the working
directory. A `clients` map requires `--project` for this override. Passing a new
positional spec to a single-client config keeps its transform.

```bash
genoc ./service.json --output-dir ./src/api --transform ./fix-uploads.ts
genoc --project billing --transform ./scripts/preview-billing.ts
```

## Method naming strategies

- **`path-based`** (default): the HTTP method and path segments in PascalCase.
  `GET /pets` → `getPets`, `GET /api/v1/products` → `getApiV1Products`

- **`operationId`**: use the `operationId` field from the spec.
  `GET /pets` → `findPets` (if `operationId` is `"findPets"`)

- **`operationId-with-fallback`**: use `operationId` if present, otherwise
  fall back to path-based naming.

## Proxy support

```bash
genoc https://api.example.com/openapi.yaml --output-dir ./src/api \
  --proxy http://user:pass@proxy.example.com:8080
```

- Proxy fetching requires the `undici` package (`^6.13.0 || ^7 || ^8`): install it with `npm install undici`. Without a proxy configured, genoc works without undici.
- Credentials are supported in the proxy URL (`user:pass@host:port`).
- Without `--proxy`, the `HTTP_PROXY` and `HTTPS_PROXY` environment variables
  (either casing) are respected, with `NO_PROXY` exclusions; an explicit
  `--proxy` flag overrides them entirely.
- SOCKS proxies and `ALL_PROXY` are not supported.
