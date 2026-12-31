---
'@transloadit/convex': patch
---

`createAssembly` and `refreshAssembly` follow redirects of the API only on the same host. A redirect to
another host, port or protocol now throws an error.
