// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, test, vi } from 'vitest'
import {
  type CleanupConvex,
  type CleanupStorage,
  cleanVerificationUploads,
  runDemoCleanup,
} from './demo-cleanup.ts'
import {
  journalAssemblyCreation,
  readVerificationUploads,
  recordVerificationUpload,
} from './verification-uploads.ts'
import { verifyProduction } from './verify-production.ts'

const hour = 60 * 60 * 1000
const now = 100 * hour
const prefix = 'convex-demo/demo-deployment/wedding-gallery/'

type Row = { assetId: string; path: string; createdAt: number; hidden: boolean; attempts: number }

// An in-memory stand-in for the component ledger, with the same hide/complete/fail and paging rules.
const fakeConvex = (rows: Row[]) => {
  const calls: string[] = []
  const convex: CleanupConvex = {
    summary: async () => ({
      results: 3,
      resultsTruncated: false,
      storagePrefix: prefix,
    }),
    visiblePage: async () => ({
      count: rows.filter((row) => !row.hidden).length,
      isDone: true,
      continueCursor: '',
    }),
    previewExpiry: async ({ createdBefore }) => ({
      requested: rows
        .filter((row) => !row.hidden && row.createdAt < createdBefore)
        .map((row) => ({ workspace: 'w', assetId: row.assetId })),
      hasMore: false,
      continueCursor: '',
    }),
    requestStorageDeletion: async ({ createdBefore, limit, cursor }) => {
      calls.push(cursor ? `hide:${cursor}` : 'hide')
      const start = cursor === undefined ? 0 : Number(cursor)
      const scanned = rows.slice(start, start + limit)
      const expired = scanned.filter((row) => !row.hidden && row.createdAt < createdBefore)
      for (const row of expired) row.hidden = true
      return {
        requested: expired.map((row) => ({ workspace: 'w', assetId: row.assetId })),
        hasMore: start + limit < rows.length,
        continueCursor: String(start + limit),
      }
    },
    // Like the component, pages continue after a stable position rather than an array offset.
    pendingStorageDeletions: async ({ cursor, numItems }) => {
      const pending = rows
        .filter((row) => row.hidden && (cursor === null || row.assetId > cursor))
        .sort((a, b) => a.assetId.localeCompare(b.assetId))
      const page = pending.slice(0, numItems)
      return {
        page: page.map((row) => ({
          workspace: 'w',
          assetId: row.assetId,
          paths: [row.path],
          deletionAttempts: row.attempts,
        })),
        isDone: pending.length <= numItems,
        continueCursor: page[page.length - 1]?.assetId ?? cursor ?? '',
      }
    },
    completeStorageDeletion: async ({ assetId }) => {
      calls.push(`complete:${assetId}`)
      rows.splice(
        rows.findIndex((row) => row.assetId === assetId),
        1,
      )
    },
    failStorageDeletion: async ({ assetId, error }) => {
      calls.push(`fail:${assetId}:${error}`)
      const row = rows.find((candidate) => candidate.assetId === assetId)
      if (row) row.attempts += 1
    },
    adoptForDeletion: async (assets) => {
      calls.push(`adopt:${assets.map((asset) => asset.asset_id).join(',')}`)
      let adopted = 0
      for (const asset of assets) {
        const known = rows.filter((row) => row.assetId === asset.asset_id)
        for (const row of known) row.hidden = true
        if (known.length === 0) {
          rows.push({
            assetId: asset.asset_id,
            path: asset.path,
            createdAt: 0,
            hidden: true,
            attempts: 0,
          })
          adopted += 1
        }
      }
      return { adopted, alreadyKnown: assets.length - adopted }
    },
    purgeAlbum: async () => {
      calls.push('purge')
      return { deletedResults: 3, deletedAssemblies: 1 }
    },
  }
  return { convex, calls }
}

const fakeStorage = (
  objects: string[],
  { failing = new Set<string>(), moved = new Map<string, string>() } = {},
) => {
  const deleted: string[] = []
  const exists = (assetId: string) => objects.includes(assetId) && !deleted.includes(assetId)
  const storage: CleanupStorage = {
    workspace: 'w',
    list: async (listPrefix) =>
      objects
        .filter(exists)
        .map((assetId) => ({
          workspace: 'w',
          asset_id: assetId,
          version_id: `${assetId}-v1`,
          path: moved.get(assetId) ?? `${prefix}${assetId}.jpg`,
          size: 1,
          mime: 'image/jpeg',
        }))
        .filter((object) => object.path.startsWith(listPrefix)),
    currentPath: async (assetId) =>
      exists(assetId) ? (moved.get(assetId) ?? `${prefix}${assetId}.jpg`) : null,
    delete: async (assetId) => {
      if (failing.has(assetId)) throw Object.assign(new Error('HTTP 503'), { code: 'HTTP_503' })
      if (!exists(assetId))
        throw Object.assign(new Error('gone'), { code: 'DAM_RESOURCE_NOT_FOUND' })
      deleted.push(assetId)
    },
  }
  return { storage, deleted }
}

const row = (assetId: string, ageHours: number, path = `${prefix}${assetId}.jpg`): Row => ({
  assetId,
  path,
  createdAt: now - ageHours * hour,
  hidden: false,
  attempts: 0,
})

const expire = { dryRun: false, olderThanMs: hour, now }

describe('demo cleanup', () => {
  test('a scheduled expiry refuses the wrong deployment before listing or changing media', async () => {
    const { convex, calls } = fakeConvex([row('old', 30)])
    const { storage, deleted } = fakeStorage(['old'])
    storage.list = vi.fn(storage.list)
    await expect(
      runDemoCleanup(
        { convex, storage },
        { ...expire, expectedStoragePrefix: 'convex-demo/production/wedding-gallery/' },
      ),
    ).rejects.toThrow('Storage prefix does not match')
    expect(storage.list).not.toHaveBeenCalled()
    expect(calls).toEqual([])
    expect(deleted).toEqual([])
  })

  test('an expected prefix never permits a broad match or a missing namespace', async () => {
    const { convex, calls } = fakeConvex([row('old', 30)])
    const { storage, deleted } = fakeStorage(['old'])
    await expect(
      runDemoCleanup({ convex, storage }, { ...expire, expectedStoragePrefix: 'convex-demo/' }),
    ).rejects.toThrow('Storage prefix does not match')
    convex.summary = async () => ({
      results: 1,
      resultsTruncated: false,
      storagePrefix: null,
    })
    await expect(
      runDemoCleanup({ convex, storage }, { ...expire, expectedStoragePrefix: prefix }),
    ).rejects.toThrow('namespace')
    expect(calls).toEqual([])
    expect(deleted).toEqual([])
  })

  test('the exact deployment prefix allows only expired photos to be deleted', async () => {
    const rows = [row('old', 30), row('recent', 1)]
    const { convex } = fakeConvex(rows)
    const { storage, deleted } = fakeStorage(['old', 'recent'])
    await runDemoCleanup(
      { convex, storage },
      { dryRun: false, olderThanMs: 24 * hour, now, expectedStoragePrefix: prefix },
    )
    expect(deleted).toEqual(['old'])
    expect(rows).toEqual([row('recent', 1)])
  })

  test('a dry run reports every backend and changes nothing', async () => {
    const rows = [row('old', 30), row('new', 1)]
    const { convex, calls } = fakeConvex(rows)
    const { storage, deleted } = fakeStorage(['old', 'new', 'orphan'])
    const report = await runDemoCleanup({ convex, storage }, { dryRun: true, now })
    expect(report).toMatchObject({
      dryRun: true,
      mode: 'reset',
      convex: { visibleStoredAssets: 2, results: 3 },
      storage: { objects: 3, wouldHide: 2, prefix },
    })
    expect(calls).toEqual([])
    expect(deleted).toEqual([])
    expect(rows.every((candidate) => !candidate.hidden)).toBe(true)
  })

  test('expiry hides old photos, deletes their bytes, then records the deletion', async () => {
    const rows = [row('old', 30), row('new', 1)]
    const { convex, calls } = fakeConvex(rows)
    const { storage, deleted } = fakeStorage(['old', 'new'])
    const report = await runDemoCleanup(
      { convex, storage },
      { dryRun: false, olderThanMs: 24 * hour, now },
    )
    expect(report).toMatchObject({
      mode: 'expire',
      storage: { hidden: 1, deleted: 1 },
      retryNeeded: false,
    })
    expect(deleted).toEqual(['old'])
    expect(rows.map((candidate) => candidate.assetId)).toEqual(['new'])
    expect(calls).toEqual(['hide', 'complete:old'])
  })

  test('never deletes or releases an asset whose receipt lies outside this deployment', async () => {
    const rows = [row('foreign', 30, 'website/hero.jpg')]
    const { convex, calls } = fakeConvex(rows)
    const { storage, deleted } = fakeStorage(['foreign'])
    const report = await runDemoCleanup({ convex, storage }, expire)
    expect(report).toMatchObject({ retryNeeded: true, storage: { outsidePrefix: 1, deleted: 0 } })
    expect(deleted).toEqual([])
    // The reference stays hidden and pending with a reason, never silently completed.
    expect(rows).toEqual([expect.objectContaining({ assetId: 'foreign', attempts: 1 })])
    expect(calls).toContain('fail:foreign:Outside the demo Storage prefix')
  })

  test('checks the current location, so an asset moved away since upload is kept', async () => {
    const rows = [row('moved', 30)]
    const { convex } = fakeConvex(rows)
    const { storage, deleted } = fakeStorage(['moved'], {
      moved: new Map([['moved', 'website/keep.jpg']]),
    })
    const report = await runDemoCleanup({ convex, storage }, expire)
    expect(report).toMatchObject({ retryNeeded: true, storage: { outsidePrefix: 1, deleted: 0 } })
    expect(deleted).toEqual([])
    expect(rows).toEqual([expect.objectContaining({ assetId: 'moved', hidden: true })])
  })

  test('an interrupted deletion stays hidden and completes on the next run', async () => {
    const rows = [row('flaky', 30), row('fine', 30)]
    const { convex, calls } = fakeConvex(rows)
    const failing = new Set(['flaky'])
    const { storage, deleted } = fakeStorage(['flaky', 'fine'], { failing })
    const first = await runDemoCleanup({ convex, storage }, expire)
    expect(first).toMatchObject({ retryNeeded: true, storage: { failed: 1, deleted: 1 } })
    expect(rows).toEqual([expect.objectContaining({ assetId: 'flaky', hidden: true, attempts: 1 })])

    failing.clear()
    const second = await runDemoCleanup({ convex, storage }, expire)
    expect(second).toMatchObject({ retryNeeded: false, storage: { hidden: 0, deleted: 1 } })
    expect(deleted.sort()).toEqual(['fine', 'flaky'])
    expect(rows).toEqual([])
    expect(calls.some((call) => call.startsWith('fail:flaky'))).toBe(true)
  })

  test('failures on the first ledger page never block later pages', async () => {
    const assets = Array.from({ length: 150 }, (_, index) => `asset-${index}`)
    const rows = assets.map((assetId) => row(assetId, 30))
    const { convex } = fakeConvex(rows)
    const failing = new Set(assets.slice(0, 100))
    const { storage, deleted } = fakeStorage(assets, { failing })
    const report = await runDemoCleanup({ convex, storage }, { ...expire, batchSize: 100 })
    expect(report).toMatchObject({ retryNeeded: true, storage: { failed: 100, deleted: 50 } })
    expect(deleted).toEqual(assets.slice(100))
  })

  test("hiding continues from each call's cursor until the album is scanned", async () => {
    const rows = [row('fresh', 1), row('old-a', 30), row('old-b', 30)]
    const { convex, calls } = fakeConvex(rows)
    const { storage, deleted } = fakeStorage(['fresh', 'old-a', 'old-b'])
    const report = await runDemoCleanup(
      { convex, storage },
      { dryRun: false, olderThanMs: 24 * hour, now, batchSize: 1 },
    )
    expect(report).toMatchObject({ storage: { hidden: 2, deleted: 2 } })
    expect(calls.filter((call) => call.startsWith('hide'))).toEqual(['hide', 'hide:1', 'hide:2'])
    expect(deleted).toEqual(['old-a', 'old-b'])
  })

  test('assets already gone from Storage still record their deletion', async () => {
    const rows = [row('gone', 30)]
    const { convex } = fakeConvex(rows)
    const { storage } = fakeStorage([])
    const report = await runDemoCleanup({ convex, storage }, expire)
    expect(report).toMatchObject({ storage: { alreadyDeleted: 1, failed: 0 } })
    expect(rows).toEqual([])
  })

  test('without Storage configuration nothing is hidden, so receipts cannot get stranded', async () => {
    const rows = [row('old', 30)]
    const { convex, calls } = fakeConvex(rows)
    await expect(runDemoCleanup({ convex }, expire)).rejects.toThrow('--skip-storage')
    const report = await runDemoCleanup({ convex }, { ...expire, skipStorage: true })
    expect(report).toMatchObject({ storage: 'skipped', retryNeeded: false })
    expect(calls).toEqual([])
    expect(rows).toEqual([expect.objectContaining({ hidden: false })])
  })

  test('a Storage album resets without a skip flag', async () => {
    const { convex } = fakeConvex([row('old', 30)])
    const { storage, deleted } = fakeStorage(['old'])
    const report = await runDemoCleanup({ convex, storage }, { dryRun: false, now })
    expect(deleted).toEqual(['old'])
    expect(report).toMatchObject({ retryNeeded: false, convex: { deletedResults: 3 } })
  })

  test('skip flags leave configured backends untouched', async () => {
    const rows = [row('old', 30)]
    const { convex, calls } = fakeConvex(rows)
    convex.summary = async () => ({
      results: 3,
      resultsTruncated: false,
      storagePrefix: prefix,
    })
    const { storage, deleted } = fakeStorage(['old'])
    const skip = { now, skipStorage: true }
    const preview = await runDemoCleanup({ convex, storage }, { ...skip, dryRun: true })
    expect(preview).toMatchObject({ storage: 'skipped' })
    const report = await runDemoCleanup({ convex, storage }, { ...skip, dryRun: false })
    expect(report).toMatchObject({
      storage: 'skipped',
      convex: { deletedResults: 0, deletedAssemblies: 0 },
    })
    expect(deleted).toEqual([])
    expect(calls).toEqual([])
    expect(rows).toEqual([expect.objectContaining({ hidden: false })])
  })

  test('dry runs count each expired asset once across preview pages', async () => {
    const { convex } = fakeConvex([row('a', 30), row('b', 30)])
    const pages = [
      { requested: [{ workspace: 'w', assetId: 'a' }], hasMore: true, continueCursor: '1' },
      {
        requested: [
          { workspace: 'w', assetId: 'a' },
          { workspace: 'w', assetId: 'b' },
        ],
        hasMore: false,
        continueCursor: '2',
      },
    ]
    convex.previewExpiry = async ({ cursor }) => pages[cursor ? 1 : 0] as (typeof pages)[number]
    const { storage } = fakeStorage(['a', 'b'])
    const report = await runDemoCleanup({ convex, storage }, { ...expire, dryRun: true })
    expect(report).toMatchObject({ storage: { wouldHide: 2 } })
  })

  test('a reset records orphans in the ledger, then clears Storage before results', async () => {
    const rows = [row('registered', 1)]
    const { convex, calls } = fakeConvex(rows)
    const { storage, deleted } = fakeStorage(['registered', 'orphan'])
    const report = await runDemoCleanup({ convex, storage }, { dryRun: false, now })
    expect(report).toMatchObject({
      mode: 'reset',
      storage: { hidden: 1, deleted: 2, orphans: 1 },
      convex: { deletedResults: 3 },
    })
    expect(deleted.sort()).toEqual(['orphan', 'registered'])
    // The orphan is adopted before any byte is deleted, so a late notification cannot restore it.
    expect(calls.indexOf('adopt:registered,orphan')).toBeLessThan(calls.indexOf('complete:orphan'))
    expect(rows).toEqual([])
    expect(calls.indexOf('complete:orphan')).toBeLessThan(calls.indexOf('purge'))
  })

  test('a reset keeps Convex results while Storage deletions still need a retry', async () => {
    const { convex, calls } = fakeConvex([row('flaky', 1)])
    const { storage } = fakeStorage(['flaky'], { failing: new Set(['flaky']) })
    const report = await runDemoCleanup({ convex, storage }, { dryRun: false, now })
    expect(report).toMatchObject({ retryNeeded: true, storage: { failed: 1 } })
    expect(calls).not.toContain('purge')
  })
})

describe('production verification teardown', () => {
  const uploadId = '27025e84-4a1f-4219-a4f5-93173ebe196c'
  const assemblyId = '3ea4bad75d18402da65bf7778a49f32a'
  const own = `${prefix}${uploadId}/`
  test('a failed browser run cleans its own originals, renditions and partial writes', () => {
    let selected: ReturnType<typeof readVerificationUploads> | undefined
    expect(() =>
      verifyProduction(
        (journal) => {
          recordVerificationUpload(journal, { userId: 'guest' })
          recordVerificationUpload(journal, { uploadId })
          recordVerificationUpload(journal, { uploadId, assemblyId })
          throw new Error('Browser assertion failed')
        },
        (journal) => {
          selected = readVerificationUploads(journal)
        },
      ),
    ).toThrow('Browser assertion failed')
    expect(selected).toEqual({
      userId: 'guest',
      pending: new Set(),
      uploads: new Map([[uploadId, new Set([assemblyId])]]),
    })
    if (!selected) throw new Error('Teardown did not read the journal')
    return exerciseSelection(selected)
  })

  async function exerciseSelection(selected: ReturnType<typeof readVerificationUploads>) {
    const moved = new Map([
      ['original', `${own}photo.png`],
      ['rendition', `${own}video.mp4`],
      ['partial', `${own}partial.jpg`],
      ['other-guest', `${prefix}guest/photo.png`],
      ['older-run', `${prefix}older/photo.png`],
    ])
    const rows = [...moved].filter(([id]) => id !== 'partial').map(([id, path]) => row(id, 1, path))
    const older = rows.find((r) => r.assetId === 'older-run')
    if (older) older.hidden = true
    const { convex, calls } = fakeConvex(rows)
    const { storage, deleted } = fakeStorage([...moved.keys()], { moved })
    const finish = vi.fn()
    const settle = vi.fn(async () => [])
    await cleanVerificationUploads(
      convex,
      storage,
      { reservations: async () => [{ uploadId, storagePrefix: own }], finish, settle },
      selected,
      prefix,
    )
    expect(settle).toHaveBeenCalledWith(assemblyId, uploadId, 'guest')
    expect(finish).toHaveBeenCalledWith('guest', uploadId, [assemblyId])
    expect([...deleted].sort()).toEqual(['original', 'partial', 'rendition'])
    expect(rows.map((r) => r.assetId)).toEqual(['other-guest', 'older-run'])
    expect(calls).not.toContain('purge')
  }

  test('a failed deletion fails teardown, leaves its ledger entry and keeps the reservation', async () => {
    const { convex } = fakeConvex([row('mine', 1, `${own}photo.png`)])
    const { storage } = fakeStorage(['mine'], {
      moved: new Map([['mine', `${own}photo.png`]]),
      failing: new Set(['mine']),
    })
    const finish = vi.fn()
    await expect(
      cleanVerificationUploads(
        convex,
        storage,
        {
          reservations: async () => [{ uploadId, storagePrefix: own }],
          finish,
          settle: async () => [],
        },
        {
          userId: 'guest',
          pending: new Set<string>(),
          uploads: new Map([[uploadId, new Set([assemblyId])]]),
        },
        prefix,
      ),
    ).rejects.toThrow('Incomplete verification')
    expect(finish).not.toHaveBeenCalled()
    expect(() =>
      verifyProduction(
        () => {},
        () => {
          throw new Error('Cleanup failed')
        },
      ),
    ).toThrow('Cleanup failed')
  })
})

test.each([200, 400])(
  'journals a native HTTP %s creation response before Uppy receives it',
  async (status) => {
    const uploadId = '27025e84-4a1f-4219-a4f5-93173ebe196c'
    const assemblyId = '3ea4bad75d18402da65bf7778a49f32a'
    const form = new FormData()
    form.append('params', JSON.stringify({ fields: { uploadId } }))
    form.append('num_expected_upload_files', '1')
    const dir = mkdtempSync(join(tmpdir(), 'journal-test-'))
    const journal = join(dir, 'uploads.jsonl')
    try {
      recordVerificationUpload(journal, { userId: 'guest' })
      vi.stubGlobal('recordVerificationAssembly', (uploadId: string, assemblyId?: string) =>
        recordVerificationUpload(journal, { uploadId, assemblyId }),
      )
      vi.stubGlobal('fetch', () => {
        expect(readVerificationUploads(journal).uploads.get(uploadId)).toEqual(new Set())
        return Response.json({ assembly_id: assemblyId }, { status })
      })
      journalAssemblyCreation()
      const result = await fetch('https://example.invalid/assemblies', {
        method: 'POST',
        body: form,
      })
      expect(result.status).toBe(status)
      expect(await result.json()).toEqual({ assembly_id: assemblyId })
      expect(readVerificationUploads(journal).uploads.get(uploadId)).toEqual(new Set([assemblyId]))
    } finally {
      vi.unstubAllGlobals()
      rmSync(dir, { recursive: true })
    }
  },
)

test('both verification and teardown failures reach the caller', () => {
  const verify = new Error('Verification failed')
  const cleanup = new Error('Cleanup failed')
  expect(() =>
    verifyProduction(
      () => {
        throw verify
      },
      () => {
        throw cleanup
      },
    ),
  ).toThrow(expect.objectContaining({ errors: [verify, cleanup] }))
})

test('an unacknowledged Assembly keeps its reservation for reconciliation', async () => {
  const { convex } = fakeConvex([])
  const { storage } = fakeStorage([])
  const finish = vi.fn()
  await expect(
    cleanVerificationUploads(
      convex,
      storage,
      {
        reservations: async () => [{ uploadId: 'own', storagePrefix: prefix + 'own/' }],
        finish,
        settle: async () => [],
      },
      {
        userId: 'guest',
        pending: new Set(['own']),
        uploads: new Map([['own', new Set<string>()]]),
      },
      prefix,
    ),
  ).rejects.toThrow('Incomplete verification')
  expect(finish).not.toHaveBeenCalled()
})

test('verification refuses a mismatched deployment before reading any reservations', async () => {
  const { convex } = fakeConvex([])
  const { storage } = fakeStorage([])
  const reservations = vi.fn()
  await expect(
    cleanVerificationUploads(
      convex,
      storage,
      { reservations, settle: vi.fn(), finish: vi.fn() },
      { userId: 'guest', uploads: new Map(), pending: new Set() },
      'convex-demo/',
    ),
  ).rejects.toThrow('expected deployment namespace')
  expect(reservations).not.toHaveBeenCalled()
})

test('teardown closes the browser journal before taking its snapshot', () => {
  let browserPath = ''
  verifyProduction(
    (path) => {
      browserPath = path
    },
    () => {
      expect(() => recordVerificationUpload(browserPath, { userId: 'late' })).toThrow()
    },
  )
})

describe('verification cleanup limits', () => {
  const guest = 'testGuest'
  const reservation = (uploadId: string) => ({ uploadId, storagePrefix: prefix + uploadId + '/' })
  const journal = (uploads: string[]) => ({
    userId: guest,
    uploads: new Map(uploads.map((id) => [id, new Set(['assembly-' + id])])),
    pending: new Set<string>(),
  })

  test('an oversized reservation selection refuses the whole run before settlement or deletion', async () => {
    const { convex, calls } = fakeConvex([])
    const { storage, deleted } = fakeStorage([])
    const reservations = Array.from({ length: 7 }, (_, i) => reservation(String(i)))
    const verification = {
      reservations: async () => reservations,
      finish: vi.fn(),
      settle: vi.fn(),
    }
    await expect(
      cleanVerificationUploads(convex, storage, verification, journal(['0']), prefix),
    ).rejects.toThrow('reservation limit exceeded')
    expect(calls).toEqual([])
    expect(deleted).toEqual([])
    expect(verification.settle).not.toHaveBeenCalled()
    expect(verification.finish).not.toHaveBeenCalled()
  })

  test.each(['Storage', 'ledger'])(
    'overflow in the second upload from %s leaves the first untouched',
    async (source) => {
      const moved = new Map([['first', prefix + 'one/first']])
      const rows = []
      for (let i = 0; i < 37; i++) {
        const id = 'asset-' + i
        const path = prefix + 'two/' + id
        if (source === 'Storage') moved.set(id, path)
        else rows.push({ ...row(id, 1, path), hidden: true })
      }
      const { convex, calls } = fakeConvex(rows)
      const { storage, deleted } = fakeStorage([...moved.keys()], { moved })
      const verification = {
        reservations: async () => ['one', 'two'].map(reservation),
        settle: async () => [],
        finish: vi.fn(),
      }
      await expect(
        cleanVerificationUploads(convex, storage, verification, journal(['one', 'two']), prefix),
      ).rejects.toThrow('asset limit exceeded')
      expect(calls).toEqual([])
      expect(deleted).toEqual([])
      expect(verification.finish).not.toHaveBeenCalled()
    },
  )

  test('a full upload adopts its originals and renditions in bounded batches under its prefix', async () => {
    const upload = reservation('one')
    const moved = new Map(
      Array.from({ length: 36 }, (_, i) => [String(i), upload.storagePrefix + i]),
    )
    const { storage, deleted } = fakeStorage([...moved.keys()], { moved })
    const { convex } = fakeConvex([])
    const adopt = vi.spyOn(convex, 'adoptForDeletion')
    // Settlement and Storage listing commonly report the same receipt versions.
    const verification = {
      reservations: async () => [upload],
      settle: () => storage.list(upload.storagePrefix),
      finish: vi.fn(),
    }
    await cleanVerificationUploads(convex, storage, verification, journal(['one']), prefix)
    expect(adopt.mock.calls.map(([batch, scope]) => [batch.length, scope])).toEqual(
      Array(3).fill([12, upload.storagePrefix]),
    )
    expect(new Set(deleted)).toEqual(new Set(moved.keys()))
    expect(verification.finish).toHaveBeenCalledOnce()
  })

  test('a teardown failure reports its HTTP status and omits the signed URL', async () => {
    const { storage } = fakeStorage([])
    const { convex } = fakeConvex([])
    const verification = {
      reservations: async () => [reservation('one')],
      settle: async () => [],
      finish: async () => {
        throw new Error('HTTP 503 at https://example.invalid/?signature=private-value')
      },
    }
    await expect(
      cleanVerificationUploads(convex, storage, verification, journal(['one']), prefix),
    ).rejects.toThrow(
      /^Incomplete verification cleanup: one while retiring Convex results: HTTP 503$/,
    )
  })
})
