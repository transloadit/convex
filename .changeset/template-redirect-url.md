---
'@transloadit/convex': patch
---

`createAssembly` now works with a Template that has a `redirect_url`. The call returns the Assembly and
saves it, instead of following the redirect. The component itself does not visit the `redirect_url`.
