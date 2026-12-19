---
"@transloadit/convex": minor
---

`refreshAssembly(ctx, assemblyId, { expectedFields })` now lets server actions require one or more
matching string fields before saving Assembly status, results or Storage receipts. Existing
two-argument calls keep their behavior.
