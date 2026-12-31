# @transloadit/convex

## 0.8.2

### Patch Changes

- 399c552: `createAssembly` and `refreshAssembly` no longer follow redirects. A redirect now throws an error.
- 399c552: API errors from `createAssembly` and `refreshAssembly` are shorter. The text still starts with the HTTP
  status, followed by JSON with `error`, `message`, `reason`, `assembly_id` and `info.retryIn`, if the API
  sent them. Other fields of the answer, such as Assembly URLs, `fields`, `uploads` and `results`, are left out.
  If the answer is not JSON, the text is the HTTP status with a short message.
- 399c552: `createAssembly` now works with a Template that has a `redirect_url`. The call returns the Assembly and
  saves it, instead of following the redirect. The component itself does not visit the `redirect_url`.

## 0.8.1

### Patch Changes

- 3e60daf: IDs are now escaped in request addresses. An empty ID, `.` and `..` are refused before a request.

## 0.8.0

### Minor Changes

- 294cb67: `refreshAssembly(ctx, assemblyId, { expectedFields })` now lets server actions require one or more
  matching string fields before saving Assembly status, results or Storage receipts. Existing
  two-argument calls keep their behavior.

## 0.7.1

### Patch Changes

- 35d8fe9: Allow an application to retire an individual Assembly and its results after deleting its stored media.

## 0.7.0

### Minor Changes

- 69940d9: Update the component to the Storage receipt and Assembly instruction types in
  `@transloadit/zod` 7.7.0 and sign with `@transloadit/utils` 4.11.0. Consumers
  using the exported Assembly types should check exhaustive Robot and parameter
  unions against the updated API2 contract. Assembly status responses are wider
  too: file `ext` can be null, metadata values can be numbers, and error codes
  include strings outside the previous enum, so narrow them before use.

## 0.6.1

### Patch Changes

- e061938: Resolve API credentials only when an operation needs them. Constructing a client and reading local
  metadata no longer require API credentials; signing and refresh still require both the key and
  secret, while webhook verification requires only the secret.

  Recommend app-authorized functions and internal webhook ingestion in the quickstart. Deprecate
  `makeTransloaditAPI()` and `client.api()` without changing their public exports; existing integrations
  must still add their own authorization. Link the runnable wedding app instead of duplicating its
  upload flow in a partial example.

## 0.6.0

### Minor Changes

- c03a01b: Add `getStoredMedia` for exact-version original and rendition lookup using the same bounded,
  provenance-aware indexes as `listStoredMedia`. Applications no longer need to scan an Assembly's
  results to resolve a shared video link; app authorization still applies to every receipt.

  `listStoredMedia` now accepts an optional fixed `createdAfter` display cutoff, applied in the
  original indexes before pagination so old hidden media does not consume gallery pages.

## 0.5.0

### Minor Changes

- d19cf6b: Add `listStoredMedia` to page stored originals with optional named renditions joined by exact
  Assembly, upload, user, album, Workspace and single-source provenance. Use indexed lookups instead
  of scanning Assembly results, preserve reactive pagination, and keep existing asset queries
  unchanged. Applications remain responsible for authorizing every returned receipt.

## 0.4.1

### Patch Changes

- 7df7ade: Send the Convex SDK name and package version in the `Transloadit-Client` header on Assembly creation and status requests.

## 0.4.0

### Minor Changes

- 48248a6: `listAlbumResults` serves an album page in one component call. `createdAfter` skips results
  persisted before a cutoff in the new `by_album_and_createdAt` index (it replaces `by_album`, which
  Convex backfills on deploy), `stepNames` keeps only the named Steps' results among the newest
  `limit` rows, and `assemblyFields` joins the named keys of each remaining result's Assembly
  `fields`, so apps no longer call `getAssemblyStatus` once per Assembly to credit contributors.
  Steps are filtered before the join, so the Assemblies of dropped results are not read. The join
  reads Assemblies in batches that fit the calling query's remaining read limit, so large
  Assemblies end the page early with the newest rows that fit instead of failing the query. Each
  row repeats its Assembly's fields, so a page also ends before it would pass the separate 16 MiB
  return limit.
  The limit is clamped to 1–500 and non-finite limits or cutoffs are refused. `AlbumResultResponse`
  and `vAlbumResultResponse` describe the joined rows. The `makeTransloaditAPI` wrapper accepts
  `createdAfter` and `stepNames` but not `assemblyFields`, so exporting it does not let callers
  read Assembly `fields`. The component and client import the Assembly status and URL helpers from
  `@transloadit/zod/v3` subpaths instead of the barrel, so functions no longer bundle and evaluate
  every Robot schema.

## 0.3.0

### Minor Changes

- 6775ac9: Require `convex` 1.43 or newer (previously 1.24.8). Storage receipt pages use convex-helpers'
  `paginator`, and the tested convex-helpers release (0.1.124) declares a `^1.43.0` Convex peer.
  Upgrade `convex` before upgrading this package.
- e416c77: Allow trusted server callers to require matching Assembly fields when refreshing status, before
  persisting fetched results. This supports album and uploader access checks in applications.
- 6775ac9: Register Transloadit Storage receipts from completed Assemblies. With a configured Storage Workspace
  (`storageWorkspace`, or `TRANSLOADIT_WORKSPACE`), verified webhooks and refreshes store each
  canonical receipt once per Workspace, asset and version, with its Assembly provenance. A malformed or
  cross-Workspace receipt fails the whole status update. `listStoredAssets` pages an album's visible
  receipts newest first with Convex cursors (use `usePaginatedQuery` from `convex-helpers/react`), and
  `getStoredAsset` reads one exact version. A deletion ledger hides assets before Storage deletion,
  keeps them retryable until deletion is confirmed, and then leaves tombstones so late notifications
  cannot register deleted assets again. Tombstones keep the receipt without its ThumbHash, its Assembly
  provenance and its album and user linkage; nothing purges them. Receipts and ThumbHashes are private
  metadata: expose them only through application queries that authorize the viewer.

## 0.2.1

### Patch Changes

- Align client metadata fields with the backend's object validator and refresh generated Convex bindings.
  This preserves typechecking after deploying the example or regenerating component types.

## 0.2.0

### Minor Changes

- 3dcadd2: Refresh dependencies and support Node.js 24.15+ and 26+. Consolidate webhook verification so only
  the signed body is persisted, and preserve an explicit trusted verification opt-out in queued jobs.

  Modernize the wedding example with Motion photo viewing, persistent export selection, shared upload
  helpers, and a single backend source for deployment QA. Expand example typechecking and browser
  verification, and repair the macOS webhook tunnel bootstrap.

## 0.1.0

### Minor Changes

- e14fee2: - switch the example and docs to Uppy + @uppy/transloadit and remove the React/tus helpers
  - add signed assemblyOptions helpers and ensure expected upload counts are included in params
  - update docs for the new Uppy-first integration path

## 0.0.6

### Patch Changes

- a8389a0: Docs: clarify results table stores one row per output file per step.

## 0.0.5

### Patch Changes

- Add demo retention tooling and document R2 lifecycle expiry.

## 0.0.4

### Patch Changes

- b45892d: chore: validate changesets release flow
