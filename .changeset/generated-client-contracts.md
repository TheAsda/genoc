---
'genoc': patch
---

Fix generated clients for repeated path placeholders, parameter names that conflict with local variables, and schema names that collide with generated types. Preserve OpenAPI 3.1 type alternatives and intermediate `$ref` siblings, and escape property names in contracts and multipart requests.

Generated clients now serialize non-string headers, support error ranges such as `4XX`, and accept both binary and non-binary success statuses on the same operation. For mixed responses, requesters should inspect the status or content type to decide when to return a stream. The `isDefinedError` guard now checks the selected method's declared statuses.
