---
'genoc': patch
---

Fix circular TypeScript aliases for discriminator bases that map to themselves and declare `oneOf` or `anyOf`. The generator previously expanded the union in both the base and its `allOf` children. Named alternatives now stay in `{Base}Variant`, and children inherit the base fields with their own discriminator value.
