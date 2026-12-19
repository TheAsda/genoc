# What would it mean to run user code in this CLI?

**Recommendation from the runtime review.** Document a consumer-owned preparation script first. The consumer knows which upstream changes need a warning or a failed build. A prepared document gives reviewers the exact input they can regenerate from.

```sh
node prepare.mjs original.json > prepared.json && genoc prepared.json -o generated
```

Have the script complete all checks before writing to stdout and send diagnostics to stderr. Use a distinct scratch path. The shell creates or truncates the destination before the command starts. With a named client, point its [config input](../../../docs/configuration.md#multiple-clients) at the prepared document relative to the config, then run `genoc --project catalog`. A positional spec conflicts with a clients map.

The downside is a second entry point. Running genoc directly can reuse a stale file. Users may have to duplicate [URL and YAML loading](../../../src/parser/spec-reader.ts) and [proxy handling](../../../docs/configuration.md#proxy-support). Preparing everything ahead of one batch can block healthy clients. If these are recurring problems, the narrowest integrated solution is a single explicitly authorized transform.

```sh
genoc --project catalog --transform ./repair.mjs
```

## Runtime and trust

- [Config discovery](../../../src/cli/config-loader.ts) walks upward, [even with a positional spec](../../../src/cli/impl.ts#L109-L122). Discovery already influences reads and writes. Having it load a module would also let a normal invocation run code. Require an explicit CLI path. A spec, a discovered file, or `--config` alone should never authorize execution.
- [Node trusts the code it loads](https://nodejs.org/api/permissions.html), including transitive imports. Treat the file like any build script with access to [environment variables](https://nodejs.org/api/process.html#processenv) and the filesystem. Checking a default export happens after module evaluation. A function can hang or exit the process.
- On [genoc’s minimum Node version](../../../package.json), a local [`.mjs` file](https://nodejs.org/download/release/v20.18.1/docs/api/esm.html#enabling) is portable. Resolve paths from the invocation directory, then use [`pathToFileURL`](https://nodejs.org/api/url.html#urlpathtofileurlpath-options) so spaces, percent signs and hashes round-trip. [Node’s native TypeScript support](https://nodejs.org/api/typescript.html#type-stripping) arrived later. Users can compile [`.mts` to `.mjs`](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-4-7.html#new-file-extensions) or use [checked JavaScript](https://www.typescriptlang.org/tsconfig/checkJs.html).
- [Loading](../../../src/parser/spec-reader.ts) casts unvalidated data. The [internal document type](../../../src/types/openapi.ts#L191-L204) assumes some fields are valid. The package exports only `genoc/runtime`. Keep public typings independent of the internal model. A consumer can use local guards with an input typed as `Record<string, unknown>`, or use [JSDoc](https://www.typescriptlang.org/docs/handbook/jsdoc-supported-types.html#import-types) for the portion it handles.

## Execution contract to try

1. Select one client. Require `--project` for any clients map so unrelated documents stay untouched.
2. In [the CLI](../../../src/cli/impl.ts#L202-L260), load and [resolve the version](../../../src/parser/version/version-detector.ts#L80-L107) as usual. Await one default function `(doc, { warn }) => doc`. Allow mutation but require an explicit return. Prefix warnings with client identity. Reject changes to version markers, including in-place edits.
3. Validate the returned document under the original effective dialect. Then [resolve references, analyze, render and write](../../../src/pipeline.ts). Parse errors and unsupported dialects stay outside the hook. A transform can repair an invalid field before validation.
4. Import errors, bad exports or results, throws and rejections fail the selected target before generator writes. Existing outputs remain. This guarantee covers genoc’s writes only. Keep the current [batch error handling](../../../src/cli/impl.ts#L267-L285) for ordinary runs. If batch transforms are added later, remember that [imports are cached by URL](https://nodejs.org/download/release/v20.18.1/docs/api/esm.html#urls).
