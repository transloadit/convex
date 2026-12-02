---
'@transloadit/convex': minor
---

Update the component to the Storage receipt and Assembly instruction types in
`@transloadit/zod` 7.7.0 and sign with `@transloadit/utils` 4.11.0. Consumers
using the exported Assembly types should check exhaustive Robot and parameter
unions against the updated API2 contract. Assembly status responses are wider
too: file `ext` can be null, metadata values can be numbers, and error codes
include strings outside the previous enum, so narrow them before use.
