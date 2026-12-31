---
'@transloadit/convex': patch
---

`JSON.stringify` and `console.log` of the client or its `config` no longer include the Auth Secret.
Reading `client.config.authSecret` and copying the config work as before.
