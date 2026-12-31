---
'@transloadit/convex': patch
---

API errors from `createAssembly` and `refreshAssembly` are shorter. The text still starts with the HTTP
status, followed by JSON with `error`, `message`, `reason`, `assembly_id` and `info.retryIn`, if the API
sent them. Other fields of the answer, such as Assembly URLs, `fields`, `uploads` and `results`, are left out.
If the answer is not JSON, the text is the HTTP status with a short message.
