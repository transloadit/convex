// Demo cleanup across Convex and Transloadit Storage. A reference is released (kept only as a
// tombstone) solely after Storage confirms the deletion, so an interrupted run is always safe to
// repeat and nothing outside this deployment's demo prefix is ever deleted or forgotten.

import { MAX_FILES_PER_UPLOAD, MAX_UPLOADS_PER_HOUR } from '../example/lib/upload-limits.ts'
import type { readVerificationUploads } from './verification-uploads.ts'

/** A canonical Storage receipt as the native catalog lists it. */
export type StorageObject = {
  workspace: string
  asset_id: string
  version_id: string
  path: string
  size: number
  mime: string | null
  md5hash?: string
  sha256?: string
  width?: number
  height?: number
  thumbhash?: string
  has_alpha?: boolean
}

export type StorageDeletion = {
  workspace: string
  assetId: string
  paths: string[]
  deletionAttempts: number
  deletionError?: string
}

export type CleanupConvex = {
  /** Result count and this deployment's album prefix, as the backend that chose upload paths. */
  summary: () => Promise<{
    results: number
    resultsTruncated: boolean
    storagePrefix: string | null
  }>
  /** One page of visible receipt versions per call, so large albums stay within transaction limits. */
  visiblePage: (args: { cursor: string | null }) => Promise<{
    count: number
    isDone: boolean
    continueCursor: string
  }>
  /** One page of the exact expiry selection, without hiding anything. */
  previewExpiry: (args: { createdBefore: number; limit: number; cursor?: string }) => Promise<{
    requested: { workspace: string; assetId: string }[]
    hasMore: boolean
    continueCursor: string
  }>
  requestStorageDeletion: (args: {
    createdBefore: number
    limit: number
    cursor?: string
  }) => Promise<{
    requested: { workspace: string; assetId: string }[]
    hasMore: boolean
    continueCursor: string
  }>
  pendingStorageDeletions: (args: { cursor: string | null; numItems: number }) => Promise<{
    page: StorageDeletion[]
    isDone: boolean
    continueCursor: string
  }>
  completeStorageDeletion: (args: { workspace: string; assetId: string }) => Promise<unknown>
  failStorageDeletion: (args: {
    workspace: string
    assetId: string
    error: string
  }) => Promise<unknown>
  /** Records unregistered objects as hidden ledger entries before anything deletes them. */
  adoptForDeletion: (
    assets: StorageObject[],
    expectedPrefix?: string,
  ) => Promise<{ adopted: number; alreadyKnown: number }>
  purgeAlbum: () => Promise<{ deletedResults: number; deletedAssemblies: number }>
}

export type CleanupStorage = {
  workspace: string
  list: (prefix: string, limit?: number) => Promise<StorageObject[]>
  /** The asset's current path, or null when Storage no longer has it. */
  currentPath: (assetId: string) => Promise<string | null>
  delete: (assetId: string) => Promise<void>
}

export type CleanupOptions = {
  dryRun: boolean
  /** Explicitly leave Storage untouched; otherwise cleanup without Storage access refuses to run. */
  skipStorage?: boolean
  /** Undefined resets the whole demo album; a number expires Storage assets older than this. */
  olderThanMs?: number
  /** Scheduled expiry must match this exact backend namespace before touching any media. */
  expectedStoragePrefix?: string
  now?: number
  batchSize?: number
}

const errorText = (error: unknown) => {
  const e = error as { code?: unknown; message?: unknown }
  return [e?.code, e?.message ?? error].filter(Boolean).join(': ').slice(0, 500)
}

class VerificationError extends Error {}

// SDK exceptions may include signed URLs or response bodies. Keep known service diagnoses
// and protocol status codes. Only our own VerificationErrors carry loggable free text.
const verificationErrorText = (error: unknown) => {
  if (error instanceof VerificationError) return error.message
  const reason = errorText(error)
  return (
    reason.match(
      /\b(?:HTTP[ _][45]\d{2}|ETIMEDOUT|ECONNRESET|ENOTFOUND|fetch failed|Assembly does not belong to this upload|An asset version is outside the selected upload)\b/i,
    )?.[0] ?? 'Request failed (details redacted)'
  )
}

const isNotFound = (error: unknown) =>
  (error as { code?: unknown })?.code === 'DAM_RESOURCE_NOT_FOUND'

const outsidePrefix = 'Outside the demo Storage prefix'

async function* pendingDeletions(convex: CleanupConvex, batchSize: number) {
  let cursor: string | null = null
  for (;;) {
    const pending = await convex.pendingStorageDeletions({ cursor, numItems: batchSize })
    yield* pending.page
    if (pending.isDone) return
    cursor = pending.continueCursor
  }
}

const drainStorageLedger = async (
  convex: CleanupConvex,
  storage: CleanupStorage,
  prefix: string,
  batchSize: number,
  selectedAssetIds?: ReadonlySet<string>,
) => {
  let failureReason: string | undefined
  const report = { deleted: 0, alreadyDeleted: 0, failed: 0, outsidePrefix: 0 }
  const attempted = new Set<string>()
  for await (const entry of pendingDeletions(convex, batchSize)) {
    if (
      selectedAssetIds &&
      (entry.workspace !== storage.workspace || !selectedAssetIds.has(entry.assetId))
    )
      continue
    const key = `${entry.workspace}:${entry.assetId}`
    if (attempted.has(key)) continue
    attempted.add(key)
    const reference = { workspace: entry.workspace, assetId: entry.assetId }
    const fail = async (error: string) => {
      failureReason ??= error
      await convex.failStorageDeletion({ ...reference, error })
      if (error === outsidePrefix) report.outsidePrefix += 1
      else report.failed += 1
    }
    // Receipt paths are historical: also check where the asset lives now, because the ID
    // selects the asset wherever it has moved.
    if (
      entry.workspace !== storage.workspace ||
      entry.paths.some((path) => !path.startsWith(prefix))
    ) {
      await fail(outsidePrefix)
      continue
    }
    try {
      const current = await storage.currentPath(entry.assetId)
      if (current !== null && !current.startsWith(prefix)) {
        await fail(outsidePrefix)
        continue
      }
      if (current !== null) {
        await storage.delete(entry.assetId)
        report.deleted += 1
      } else {
        report.alreadyDeleted += 1
      }
    } catch (error) {
      if (!isNotFound(error)) {
        await fail(selectedAssetIds ? verificationErrorText(error) : errorText(error))
        continue
      }
      report.alreadyDeleted += 1
    }
    await convex.completeStorageDeletion(reference)
  }
  return { ...report, ...(selectedAssetIds && failureReason ? { failureReason } : {}) }
}

export const runDemoCleanup = async (
  deps: { convex: CleanupConvex; storage?: CleanupStorage },
  options: CleanupOptions,
) => {
  const { convex } = deps
  // A skip flag leaves that backend untouched even when it is configured.
  const storage = options.skipStorage ? undefined : deps.storage
  const now = options.now ?? Date.now()
  const batchSize = options.batchSize ?? 100
  const reset = options.olderThanMs === undefined
  const createdBefore = reset ? now + 1 : now - (options.olderThanMs ?? 0)
  // A missing backend must be skipped on purpose: forgetting references to media that cannot be
  // deleted would leave it public or orphaned.
  if (!storage && !options.skipStorage) {
    throw new Error('Storage is not configured: set TRANSLOADIT_WORKSPACE or pass --skip-storage')
  }
  const summary = await convex.summary()
  const prefix = summary.storagePrefix ?? ''
  if (storage && !summary.storagePrefix) {
    throw new Error('This deployment has no unambiguous Storage namespace to clean up')
  }
  if (options.expectedStoragePrefix !== undefined && prefix !== options.expectedStoragePrefix) {
    throw new Error('Storage prefix does not match the expected deployment namespace')
  }
  const storageObjects = storage ? await storage.list(prefix) : []

  if (options.dryRun) {
    // Page by page in separate transactions; each asset counts once, as in the real run.
    let visibleStoredAssets = 0
    for (let cursor: string | null = null; ; ) {
      const page = await convex.visiblePage({ cursor })
      visibleStoredAssets += page.count
      if (page.isDone) break
      cursor = page.continueCursor
    }
    const expired = new Set<string>()
    for (let cursor: string | undefined; ; ) {
      const page = await convex.previewExpiry({
        createdBefore,
        limit: batchSize,
        ...(cursor ? { cursor } : {}),
      })
      for (const entry of page.requested) expired.add(`${entry.workspace}:${entry.assetId}`)
      if (!page.hasMore) break
      cursor = page.continueCursor
    }
    return {
      dryRun: true,
      mode: reset ? 'reset' : 'expire',
      createdBefore,
      convex: { ...summary, visibleStoredAssets },
      storage: storage
        ? {
            workspace: storage.workspace,
            prefix,
            objects: storageObjects.length,
            wouldHide: expired.size,
          }
        : 'skipped',
    }
  }

  // Without Storage access nothing is hidden: hidden receipts could then never be deleted.
  const storageReport = storage
    ? await (async () => {
        // 1. Hide first: expired photos leave the gallery and delivery before bytes are deleted.
        let hidden = 0
        let cursor: string | undefined
        for (;;) {
          const batch = await convex.requestStorageDeletion({
            createdBefore,
            limit: batchSize,
            ...(cursor ? { cursor } : {}),
          })
          hidden += batch.requested.length
          if (!batch.hasMore) break
          cursor = batch.continueCursor
        }
        // 2. A reset also removes unregistered uploads under this prefix, such as failed
        // Assemblies. They enter the ledger first, so a late notification finds a tombstone.
        // It is an operator tool for an idle demo: pause uploads before resetting.
        let orphans = 0
        if (reset) {
          const objects = await storage.list(prefix)
          for (let index = 0; index < objects.length; index += batchSize) {
            orphans += (await convex.adoptForDeletion(objects.slice(index, index + batchSize)))
              .adopted
          }
        }
        // 3. Delete Storage assets, then record it. Failures stay hidden and retryable.
        const ledger = await drainStorageLedger(convex, storage, prefix, batchSize)
        return { hidden, ...ledger, orphans }
      })()
    : undefined
  const storageIncomplete =
    storageReport !== undefined && storageReport.failed + storageReport.outsidePrefix > 0
  const retryNeeded = storageIncomplete || (reset && !storage)

  // Results can be purged only after every Storage deletion succeeded.
  let purged = { deletedResults: 0, deletedAssemblies: 0 }
  if (reset) {
    if (!retryNeeded) purged = await convex.purgeAlbum()
    // Stored assets are never purged here: the ledger keeps Storage references until deletion.
  }

  return {
    dryRun: false,
    mode: reset ? 'reset' : 'expire',
    createdBefore,
    storage: storageReport ?? 'skipped',
    convex: purged,
    retryNeeded,
  }
}

export type VerificationCleanup = {
  reservations: (
    userId: string,
    recordedUploadIds: string[],
  ) => Promise<{ uploadId: string; storagePrefix?: string }[]>
  settle: (assemblyId: string, uploadId: string, userId: string) => Promise<StorageObject[]>
  finish: (userId: string, uploadId: string, assemblyIds: string[]) => Promise<unknown>
}

export async function cleanVerificationUploads(
  convex: CleanupConvex,
  storage: CleanupStorage,
  verification: VerificationCleanup,
  run: ReturnType<typeof readVerificationUploads>,
  expectedPrefix: string,
) {
  if (!expectedPrefix || (await convex.summary()).storagePrefix !== expectedPrefix) {
    throw new Error('Storage prefix does not match the expected deployment namespace')
  }
  // An early navigation or login failure cannot have signed an upload.
  if (!run.userId) {
    if (run.uploads.size) throw new Error('Missing verification guest')
    return { uploads: 0 }
  }
  // The verifier runs for less than an hour with a fresh guest: at most 6 reservations.
  // Each signs at most 12 files, each producing an original, a video and a poster at most.
  const maxAssets = MAX_FILES_PER_UPLOAD * 3
  const reservationOverflow = 'Verification reservation limit exceeded'
  const assetOverflow = 'Verification asset limit exceeded'
  if (run.uploads.size > MAX_UPLOADS_PER_HOUR) throw new Error(reservationOverflow)
  const reservations = await verification.reservations(run.userId, [...run.uploads.keys()])
  if (reservations.length > MAX_UPLOADS_PER_HOUR) throw new Error(reservationOverflow)

  // Freeze the selection for every upload before adoption, deletion or retirement begins.
  const plans = []
  for (const { uploadId, storagePrefix: prefix } of reservations) {
    if (prefix !== `${expectedPrefix}${uploadId}/`)
      throw new Error('Invalid verification upload prefix')
    const ids = [...(run.uploads.get(uploadId) ?? [])]
    if (ids.length > MAX_FILES_PER_UPLOAD) throw new Error('Verification Assembly limit exceeded')
    const versions = new Map<string, StorageObject>()
    const addReceipt = (asset: StorageObject) => {
      if (asset.workspace !== storage.workspace || !asset.path.startsWith(prefix))
        throw new VerificationError('Storage receipt outside the selected upload')
      versions.set(JSON.stringify([asset.asset_id, asset.version_id]), asset)
      if (versions.size > maxAssets) throw new VerificationError(assetOverflow)
    }
    try {
      for (const id of ids) {
        for (const asset of await verification.settle(id, uploadId, run.userId)) addReceipt(asset)
      }
      const listed = await storage.list(prefix, maxAssets + 1)
      if (listed.length > maxAssets) throw new VerificationError(assetOverflow)
      for (const asset of listed) addReceipt(asset)
    } catch (error) {
      throw new Error(
        `Incomplete verification cleanup: ${uploadId} while selecting assets: ${verificationErrorText(error)}`,
      )
    }
    const receipts = [...versions.values()]
    plans.push({
      uploadId,
      prefix,
      ids,
      receipts,
      assetIds: new Set(receipts.map((asset) => asset.asset_id)),
    })
  }

  // Include retries whose bytes have gone but whose ledger completion was interrupted.
  // Later ledger pages may acquire new entries; the deletion pass accepts only this snapshot.
  if (plans.length) {
    for await (const entry of pendingDeletions(convex, 100)) {
      if (entry.workspace !== storage.workspace) continue
      for (const plan of plans) {
        if (!entry.paths.some((path) => path.startsWith(plan.prefix))) continue
        plan.assetIds.add(entry.assetId)
        if (plan.assetIds.size > maxAssets) throw new VerificationError(assetOverflow)
      }
    }
  }

  const failures: string[] = []
  for (const { uploadId, prefix, ids, receipts, assetIds } of plans) {
    let stage = 'checking current Storage paths'
    try {
      if (!run.uploads.has(uploadId) && assetIds.size)
        throw new VerificationError('Unacknowledged Assembly creation')
      for (const assetId of assetIds) {
        const current = await storage.currentPath(assetId)
        if (current !== null && !current.startsWith(prefix))
          throw new VerificationError(outsidePrefix)
      }
      stage = 'deleting assets through the Storage ledger'
      for (let index = 0; index < receipts.length; index += MAX_FILES_PER_UPLOAD) {
        await convex.adoptForDeletion(receipts.slice(index, index + MAX_FILES_PER_UPLOAD), prefix)
      }
      const ledger = await drainStorageLedger(convex, storage, prefix, 100, assetIds)
      if (ledger.failureReason) throw new VerificationError(ledger.failureReason)
      if ((await storage.list(prefix, 1)).length)
        throw new VerificationError('Storage deletion incomplete')
      // A started request with a lost response may still produce a webhook. Keep its reservation.
      if (run.pending.has(uploadId) || (!ids.length && receipts.length > 0))
        throw new VerificationError('Unacknowledged Assembly creation')
      stage = 'retiring Convex results'
      await verification.finish(run.userId, uploadId, ids)
    } catch (error) {
      failures.push(`${uploadId} while ${stage}: ${verificationErrorText(error)}`)
    }
  }
  if (failures.length) throw new Error(`Incomplete verification cleanup: ${failures.join(', ')}`)
  return { uploads: reservations.length }
}
