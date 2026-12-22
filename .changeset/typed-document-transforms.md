---
'genoc': minor
---

Add per-client OpenAPI document transforms. Set `transform` in `.genocrc.yml` or `.genocrc.json`, or pass `--transform` to run a local `.ts`, `.mts` or `.mjs` file before validation. Import `defineTransform` from `genoc/transform` for typed callbacks.

Discovered configs can now run local code automatically. Review the config and its scripts before running genoc in a new repository.
