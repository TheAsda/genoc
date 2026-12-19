# How do other TypeScript client generators let users correct an input document?

**Recommendation from the generator survey.** Try checked rules in data-only configuration. A rule can name a required target, describe the damage it expects, and tell the user precisely when that assumption stops holding. This is the strongest reason to take on a rule format. An arbitrary function leaves those diagnostics to its author.

## Where customization runs

| Tool                                                                                          | What a user writes                                                                                                 | Implication for genoc                                                                                                                                                                                                                        |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Orval](https://orval.dev/docs/reference/configuration/input/#transformer)                    | `input.override.transformer` selects a function. Return a document or promise. `defineTransformer` provides types. | A function can fix a malformed input before validation. Orval [bundles external references first when needed](https://github.com/orval-labs/orval/blob/master/packages/orval/src/import-specs.ts). genoc has a different reference boundary. |
| [Hey API](https://heyapi.dev/docs/openapi/typescript/configuration/parser#patch)              | `parser.patch` works on raw input. It can target the whole document or specific schemas and operations.            | Named targets are convenient. Check [how missing targets are skipped](https://github.com/hey-api/openapi-ts/blob/main/packages/shared/src/openApi/shared/utils/patch.ts) before relying on them to catch drift.                              |
| [Kubb](https://github.com/kubb-labs/kubb/blob/main/docs/5.x/reference/configuration.md#input) | Supply an already parsed object as `input` from code in the configuration file.                                    | The consumer can prepare the document with ordinary functions. Supporting executable configuration would change [how genoc discovers configuration](../../../docs/configuration.md#configuration-files).                                     |
| [openapi-typescript](https://openapi-ts.dev/node#transform-posttransform)                     | Node API `transform` and `postTransform` customize the conversion of individual schema objects to TypeScript.      | A type mapping can change a field type. The selected request media type and the code for assembling files need an earlier change.                                                                                                            |
| [Redocly CLI](https://redocly.com/docs/cli/custom-plugins/custom-decorators)                  | Preprocessors and decorators visit named node types before and after linting respectively.                         | A visitor can handle repeated edits across schema locations. It requires a traversal contract covering object kinds and when each callback runs.                                                                                             |

These are documented capabilities and observations of upstream source on 20 December 2026. Default branches can differ from installed releases. The Hey API phase comes from its documentation. A user function can explicitly throw on a missing target in any workflow that hands it the document.

## A data-only candidate

This sketch is hypothetical. [genoc’s schema](../../../src/cli/config-schema.ts) currently rejects `repairs`.

```yaml
repairs:
  - name: folder-children
    at: /components/schemas/Folder/properties/children
    expect: { additionalProperties: false, type: none, items: none }
    set: { type: array, items: { $ref: '#/components/schemas/Folder' } }
  - name: upload
    at: /paths/~1uploads/post/requestBody/content
    expect: { has: application/x-www-form-urlencoded, multipart/form-data: none }
    move: { from: application/x-www-form-urlencoded, to: multipart/form-data }
    whenStale: warn
  - name: old-schemas
    at: /components/schemas/*
    where: { description: { contains: DEPRECATED } }
    set: { deprecated: true }
```

Apply the rules after loading and before version detection and validation. Keep the version marker immutable. Use [JSON Pointer escaping](https://www.rfc-editor.org/rfc/rfc6901.html#section-3) with a proposed terminal wildcard. A missing key matches `none`. Failure to meet `expect` stops the client by default, including an already repaired location. A warning can opt out. Report the client, rule name, pointer, expectation and observed shape. An optional way to export the corrected document would aid review.

**Pressure test.** A good sibling and a renamed sibling require two different results. A final wildcard iterates component schemas but cannot also iterate every property of every schema. A separate invariant has to catch unknown damage. The choices around literal keys named `*`, literal values of `none`, and comparing values across locations would become public API. If these cases matter in the first example, a documented function with explicit guards has a strong maintenance advantage.
