import { vStoredAsset } from '@transloadit/convex'
import { paginationOptsValidator } from 'convex/server'
import { v } from 'convex/values'
import { getAlbumStoragePrefix } from '../lib/storage'
import { MAX_UPLOADS_PER_HOUR } from '../lib/upload-limits'
import { components } from './_generated/api'
import { internalMutation, internalQuery } from './_generated/server'

// Admin-only wrappers for scripts/cleanup-demo.ts. Guests can never hide or delete album media.

const pageSize = 500

// Each call reads one page in its own transaction; the script combines pages, so large albums
// never exceed a single query's read limits.
export const summary = internalQuery({
  args: { album: v.string() },
  returns: v.object({
    results: v.number(),
    resultsTruncated: v.boolean(),
    // Null when this deployment has no unambiguous Storage namespace.
    storagePrefix: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, args) => {
    const results = await ctx.runQuery(components.transloadit.lib.listAlbumResults, {
      album: args.album,
      limit: pageSize,
    })
    return {
      results: results.length,
      resultsTruncated: results.length === pageSize,
      // Computed where upload paths are chosen, so custom client URLs cannot change the prefix.
      storagePrefix: getAlbumStoragePrefix(args.album) ?? null,
    }
  },
})

export const visiblePage = internalQuery({
  args: { album: v.string(), cursor: v.union(v.string(), v.null()) },
  returns: v.object({ count: v.number(), isDone: v.boolean(), continueCursor: v.string() }),
  handler: async (ctx, args) => {
    const page = await ctx.runQuery(components.transloadit.lib.listStoredAssets, {
      album: args.album,
      paginationOpts: { numItems: pageSize, cursor: args.cursor },
    })
    return { count: page.page.length, isDone: page.isDone, continueCursor: page.continueCursor }
  },
})

export const previewExpiry = internalQuery({
  args: {
    album: v.string(),
    createdBefore: v.number(),
    limit: v.number(),
    cursor: v.optional(v.string()),
  },
  handler: (ctx, args) => ctx.runQuery(components.transloadit.lib.previewStoredAssetExpiry, args),
})

export const requestDeletion = internalMutation({
  args: {
    album: v.string(),
    createdBefore: v.number(),
    limit: v.number(),
    cursor: v.optional(v.string()),
  },
  handler: (ctx, args) =>
    ctx.runMutation(components.transloadit.lib.requestStoredAssetDeletion, args),
})

export const adopt = internalMutation({
  args: {
    album: v.string(),
    assets: v.array(vStoredAsset),
    expectedPrefix: v.optional(v.string()),
  },
  handler: (ctx, args) =>
    ctx.runMutation(components.transloadit.lib.adoptStoredAssetsForDeletion, args),
})

export const pending = internalQuery({
  args: { album: v.string(), paginationOpts: paginationOptsValidator },
  handler: (ctx, args) => ctx.runQuery(components.transloadit.lib.listStoredAssetDeletions, args),
})

export const complete = internalMutation({
  args: { workspace: v.string(), assetId: v.string() },
  handler: (ctx, args) =>
    ctx.runMutation(components.transloadit.lib.completeStoredAssetDeletion, args),
})

export const fail = internalMutation({
  args: { workspace: v.string(), assetId: v.string(), error: v.string() },
  handler: (ctx, args) => ctx.runMutation(components.transloadit.lib.failStoredAssetDeletion, args),
})

// The QA runner records the identity returned by guests:viewer after fresh admission. Guest
// names and browser-supplied upload/Assembly IDs alone never establish deletion authority.
export const verificationUploads = internalQuery({
  args: { album: v.string(), userId: v.string(), recordedUploadIds: v.array(v.string()) },
  handler: async (ctx, { album, userId, recordedUploadIds }) => {
    if (recordedUploadIds.length > MAX_UPLOADS_PER_HOUR)
      throw new Error('Verification reservation limit exceeded')
    for (const uploadId of recordedUploadIds) {
      const row = await ctx.db
        .query('uploads')
        .withIndex('by_uploadId', (q) => q.eq('uploadId', uploadId))
        .unique()
      // Missing reservations can already have been cleaned by a previous attempt.
      if (row && (row.album !== album || row.userId !== userId))
        throw new Error('Upload belongs to another guest or album')
    }
    const uploads = await ctx.db
      .query('uploads')
      .withIndex('by_user', (q) => q.eq('userId', userId))
      .take(MAX_UPLOADS_PER_HOUR + 1)
    // This run admitted a fresh guest. One extra row distinguishes overflow from a full run.
    if (uploads.length > MAX_UPLOADS_PER_HOUR)
      throw new Error('Verification reservation limit exceeded')
    return uploads
      .filter((upload) => upload.album === album)
      .map(({ uploadId, storagePrefix }) => ({ uploadId, storagePrefix }))
  },
})

export const finishVerificationUpload = internalMutation({
  args: {
    album: v.string(),
    uploadId: v.string(),
    userId: v.string(),
    assemblyIds: v.array(v.string()),
  },
  handler: async (ctx, { album, uploadId, userId, assemblyIds }) => {
    const upload = await ctx.db
      .query('uploads')
      .withIndex('by_uploadId', (q) => q.eq('uploadId', uploadId))
      .unique()
    if (!upload) return
    if (upload.userId !== userId) throw new Error('Upload belongs to another guest')
    if (upload.album !== album) throw new Error('Upload belongs to another album')
    for (const assemblyId of assemblyIds) {
      await ctx.runMutation(components.transloadit.lib.retireAssembly, {
        assemblyId,
        album,
        uploadId,
      })
    }
    await ctx.db.delete(upload._id)
  },
})
