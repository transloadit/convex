import { createNextStorageRoute } from '@transloadit/viewer/next'
import { authorizeAsset } from '../../../../lib/media-delivery'

const workspace = process.env.TRANSLOADIT_SMART_CDN_WORKSPACE || process.env.TRANSLOADIT_WORKSPACE
const authKey = process.env.TRANSLOADIT_SMART_CDN_KEY
const authSecret = process.env.TRANSLOADIT_SMART_CDN_SECRET

// Keep delivery disabled with a private 404 and never fall back to Assembly credentials.
const unavailable = () =>
  new Response(null, { status: 404, headers: { 'Cache-Control': 'private, no-store' } })

export const { GET, HEAD } =
  workspace && authKey && authSecret
    ? createNextStorageRoute({
        authorizeAsset,
        workspace,
        authKey,
        authSecret,
        rotationIntervalMs: 150_000,
        diagnostics: process.env.NODE_ENV === 'development',
      })
    : { GET: unavailable, HEAD: unavailable }
