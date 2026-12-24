---
"@transloadit/convex": patch
---

IDs are now escaped in request addresses. An empty ID, `.` and `..` are refused before a request.
