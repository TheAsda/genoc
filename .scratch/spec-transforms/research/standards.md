# Can a standard patch format express the corrections and their safety checks?

**Recommendation from the standards review.** Use a local document transform if genoc integrates corrections. Keep standard overlays available through external preparation for teams that already share them with a documentation tool or gateway. The missing feature across these formats is the ability to express a project’s different responses to upstream changes.

## OpenAPI Overlay

[Overlay 1.0](https://spec.openapis.org/overlay/v1.0.0.html#action-object) supplies ordered updates and removals. [1.1](https://spec.openapis.org/overlay/v1.1.0.html#action-object) adds copying and allows primitive targets. [1.2](https://spec.openapis.org/overlay/v1.2.0.html#reusable-action-object) adds reusable actions and base URI support. In both 1.1 and 1.2, a [target selecting zero nodes succeeds](https://spec.openapis.org/overlay/v1.2.0.html#action-object). An implementation can report unmatched actions. The format has no per-action way to distinguish a required match from an optional one.

```yaml
overlay: 1.1.0
info: { title: Correct annotations, version: '1.0' }
actions:
  - target: '$.components.schemas[?search(@.description, "DEPRECATED") && !@.deprecated]'
    update: { deprecated: true }
  - target: '$.components.schemas.*.properties[?search(@.description, "DEPRECATED") && !@.deprecated]'
    update: { deprecated: true }
```

- [JSONPath filters](https://www.rfc-editor.org/rfc/rfc9535.html#section-2.3.5) evaluate child nodes. Existence tests check for the field itself, which preserves an explicit `deprecated: false` here. [`search()`](https://www.rfc-editor.org/rfc/rfc9535.html#section-2.4.7) handles the simple substring marker. Keeping the two queries narrow avoids accidentally editing example payloads.
- A static update can restore known item references. Multiple families can have separate actions. There is no general way to compute a reference from a matched schema name using a capture variable.
- A media-type move has to [create the destination, copy into it](https://spec.openapis.org/overlay/v1.1.0.html#ensure-the-target-exists-and-copy) and remove the source. Later actions see earlier changes. A temporary marker can distinguish a destination just created from a pre-existing one. That marker must avoid real document keys, and the policy for warning on unexpected media types still lives outside the overlay. Check the chosen implementation’s behavior on missing or multiple copy sources.
- Object updates merge recursively and array updates can append. Reapplying an arbitrary overlay can duplicate array entries. A caller still needs to check replay behavior.

## JSON Patch

A [move](https://www.rfc-editor.org/rfc/rfc6902.html#section-4.4) is concise for a known input. [JSON Pointer](https://www.rfc-editor.org/rfc/rfc6901.html#section-3) requires escaping slashes inside path and media-type names.

```json
[
  {
    "op": "move",
    "from": "/paths/~1uploads/post/requestBody/content/application~1x-www-form-urlencoded",
    "path": "/paths/~1uploads/post/requestBody/content/multipart~1form-data"
  }
]
```

The source must exist, so replay can fail on an already fixed export. Adding to an existing object member can replace it. A [test](https://www.rfc-editor.org/rfc/rfc6902.html#section-4.6) checks equality at one pointer. It can protect a known placeholder, at the cost of failing when a description or sibling changes. No operation searches for new damage or conditionally warns and continues. Discard the working copy on error. [Section 5](https://www.rfc-editor.org/rfc/rfc6902.html#section-5) discusses atomicity for HTTP PATCH, which does not guarantee rollback for an arbitrary in-memory library.

## JSON Merge Patch

[The merge algorithm](https://www.rfc-editor.org/rfc/rfc7396.html#section-2) is convenient for small static additions. It can create missing parents, replace arrays wholesale, and delete members set to null in the patch. That makes stale paths hard to detect and complicates setting a schema keyword to a literal null. A media-type rename needs a copy of the entire value or an external read.

## What a function would add

The standards review proposed a local module before version detection, possibly selected in config, with `warn`, thrown errors, and either an explicit return or mutation. It can inspect the full input and distinguish a correct field, a stale path, and an unfamiliar shape. External preparation already works for file inputs. How to authorize code execution, whether to accept missing returns, and which version markers may change are separate CLI choices.
