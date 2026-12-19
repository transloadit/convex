/// <reference types="vite/client" />

import { createHmac, generateKeyPairSync } from 'node:crypto'
import { createRequire } from 'node:module'
import { anyApi, componentsGeneric } from 'convex/server'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import componentSchema from '../../src/component/schema'
import { inviteVersion } from '../lib/album-access'
import schema from './schema'

// Example deployment bindings are generated during deployment, not required for offline tests.
vi.mock('./_generated/api', async () => {
  const { anyApi, componentsGeneric } = await import('convex/server')
  return { api: anyApi, internal: anyApi, components: componentsGeneric() }
})
vi.mock('./_generated/server', async () => {
  const {
    actionGeneric,
    httpActionGeneric,
    internalActionGeneric,
    internalMutationGeneric,
    internalQueryGeneric,
    queryGeneric,
  } = await import('convex/server')
  return {
    action: actionGeneric,
    httpAction: httpActionGeneric,
    internalAction: internalActionGeneric,
    internalMutation: internalMutationGeneric,
    internalQuery: internalQueryGeneric,
    query: queryGeneric,
  }
})
const api = anyApi
const components = componentsGeneric()
const componentModules = import.meta.glob('../../src/component/**/*.*s')

const setup = (modules = componentModules, transactionLimits = false) => {
  const t = convexTest({
    schema,
    modules: {
      './wedding.ts': () => import('./wedding'),
      './guests.ts': () => import('./guests'),
      './transloadit.ts': () => import('./transloadit'),
      './auth.ts': () => import('./auth'),
      './http.ts': () => import('./http'),
      './_generated/server.ts': () => import('convex/server'),
    },
    transactionLimits,
  })
  t.registerComponent('transloadit', componentSchema, modules)
  return t
}

const persist = (
  t: ReturnType<typeof setup>,
  assemblyId: string,
  fields: Record<string, unknown>,
  results: Record<string, Record<string, unknown>[]>,
) =>
  t.action(components.transloadit.lib.handleWebhook, {
    verifySignature: false,
    payload: {
      assembly_id: assemblyId,
      ok: 'ASSEMBLY_COMPLETED',
      fields: { album: 'wedding-gallery', ...fields },
      results,
    },
  })

const photos = (assemblyId: string, count = 1) => ({
  images_output: Array.from({ length: count }, (_, index) => ({
    id: `${assemblyId}-${index}`,
    ssl_url: `https://example.com/${assemblyId}-${index}.jpg`,
  })),
})

const admitted = async (t = setup()) => {
  const subject = await t.run(async (ctx) => {
    const userId = await ctx.db.insert('users', { name: 'Alex' })
    const sessionId = await ctx.db.insert('authSessions', {
      userId,
      expirationTime: Date.now() + 60000,
    })
    await ctx.db.insert('albumGuests', { userId, name: 'Alex', version: await inviteVersion() })
    return `${userId}|${sessionId}`
  })
  return t.withIdentity({ subject })
}

beforeEach(() => vi.stubEnv('WEDDING_UPLOAD_CODE', ''))

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

test('the HTTP webhook verifies before queueing with only a secret, never an API key', async () => {
  vi.stubEnv('TRANSLOADIT_KEY', undefined)
  vi.stubEnv('TRANSLOADIT_SECRET', 'test-webhook-secret')
  vi.stubEnv('TRANSLOADIT_WORKSPACE', undefined)
  vi.useFakeTimers()
  const t = setup()
  const rawBody = JSON.stringify({ assembly_id: 'signed-http', ok: 'ASSEMBLY_COMPLETED' })
  const body = new FormData()
  body.set('transloadit', rawBody)
  body.set(
    'signature',
    `sha384:${createHmac('sha384', 'test-webhook-secret').update(rawBody).digest('hex')}`,
  )
  const response = await t.fetch('/transloadit/webhook', { method: 'POST', body })
  expect(response.status).toBe(202)
  await t.finishAllScheduledFunctions(vi.runAllTimers)
  expect(
    await t.query(components.transloadit.lib.getAssemblyStatus, { assemblyId: 'signed-http' }),
  ).not.toBeNull()

  body.set(
    'transloadit',
    JSON.stringify({ assembly_id: 'unsigned-http', ok: 'ASSEMBLY_COMPLETED' }),
  )
  await expect(t.fetch('/transloadit/webhook', { method: 'POST', body })).rejects.toThrow(
    'Invalid Transloadit webhook signature',
  )
  body.delete('signature')
  await expect(t.fetch('/transloadit/webhook', { method: 'POST', body })).rejects.toThrow(
    'Invalid Transloadit webhook signature',
  )
  expect(
    await t.query(components.transloadit.lib.getAssemblyStatus, { assemblyId: 'unsigned-http' }),
  ).toBeNull()
})

test.each(['', ' \n\t ', 'x'.repeat(101)])(
  'rejects invalid guest names before signing or consuming the upload limit (%j)',
  async (guestName) => {
    const t = await admitted()
    await expect(
      t.action(api.wedding.createWeddingAssemblyOptions, { guestName, fileCount: 1 }),
    ).rejects.toThrow('NAME_REQUIRED')
    expect(await t.run((ctx) => ctx.db.query('uploadLimits').collect())).toHaveLength(0)
  },
)

test('signs the trimmed contributor name into the upload fields', async () => {
  vi.stubEnv('TRANSLOADIT_KEY', 'test-key')
  vi.stubEnv('TRANSLOADIT_SECRET', 'test-secret')
  vi.stubEnv('TRANSLOADIT_NOTIFY_URL', 'https://example.com/notify')
  vi.stubEnv('WEDDING_UPLOAD_CODE', '')
  vi.stubEnv('TRANSLOADIT_WORKSPACE', 'open-test-prod')
  vi.stubEnv('CONVEX_CLOUD_URL', 'https://happy-otter-123.convex.cloud')
  const t = await admitted()
  const result = await t.action(api.wedding.createWeddingAssemblyOptions, {
    guestName: '  Олена  ',
    fileCount: 2,
  })
  const params =
    typeof result.assemblyOptions.params === 'string'
      ? JSON.parse(result.assemblyOptions.params)
      : result.assemblyOptions.params
  expect(params.fields).toMatchObject({
    guestName: 'Олена',
    fileCount: 2,
    album: 'wedding-gallery',
  })
})

test('the retired public gallery exposes no exports, including to admitted guests', async () => {
  const t = await admitted()
  await persist(t, 'old', { guestName: 'Alex' }, photos('old'))
  expect(await t.query(api.wedding.listGallery, {})).toEqual([])
})

test('rejects unauthenticated and legacy anonymous sessions on every album read and write', async () => {
  for (const t of [setup(), setup().withIdentity({ subject: 'legacy-anonymous' })]) {
    for (const [query, args] of [
      [api.wedding.listGallery, {}],
      [api.transloadit.listAssemblies, {}],
      [api.transloadit.getAssemblyStatus, { assemblyId: 'private' }],
      [api.transloadit.listResults, { assemblyId: 'private' }],
    ] as const)
      await expect(t.query(query, args)).rejects.toThrow('ACCESS_REQUIRED')
    await expect(
      t.action(api.wedding.createWeddingAssemblyOptions, { guestName: 'Alex', fileCount: 1 }),
    ).rejects.toThrow('ACCESS_REQUIRED')
    await expect(
      t.action(api.transloadit.refreshAssembly, { assemblyId: 'private' }),
    ).rejects.toThrow('ACCESS_REQUIRED')
    expect(await t.query(api.guests.viewer, {})).toBeNull()
  }
})

test.for(['source', 'published'])(
  'refresh with the %s client saves only this guest’s uploads from this album',
  async (version, { onTestFinished }) => {
    if (version === 'published') {
      // Vitest normally aliases the client to source. Exercise the hosted app's actual pin too.
      const installed = createRequire(import.meta.url).resolve('@transloadit/convex')
      vi.resetModules()
      vi.doMock('@transloadit/convex', () => import(installed))
      onTestFinished(() => {
        vi.doUnmock('@transloadit/convex')
        vi.resetModules()
      })
    }
    vi.stubEnv('TRANSLOADIT_KEY', 'test-key')
    vi.stubEnv('TRANSLOADIT_SECRET', 'test-secret')
    vi.stubEnv('TRANSLOADIT_WORKSPACE', undefined)
    const t = await admitted()
    const { userId } = await t.query(api.guests.viewer, {})
    const assemblyId = 'refresh'
    const refresh = () => t.action(api.transloadit.refreshAssembly, { assemblyId })
    const respond = (album: string, owner: string) =>
      vi.stubGlobal('fetch', async () =>
        Response.json({
          assembly_id: assemblyId,
          ok: 'ASSEMBLY_COMPLETED',
          fields: { album, userId: owner },
          results: photos(assemblyId),
        }),
      )

    respond('wedding-gallery', 'another-user')
    await expect(refresh()).rejects.toThrow('expected fields')
    respond('another-album', userId)
    await expect(refresh()).rejects.toThrow('expected fields')
    expect(await t.query(components.transloadit.lib.getAssemblyStatus, { assemblyId })).toBeNull()
    expect(await t.query(components.transloadit.lib.listResults, { assemblyId })).toEqual([])

    respond('wedding-gallery', userId)
    await expect(refresh()).resolves.toMatchObject({ assemblyId, resultCount: 1 })
    expect(await t.query(api.transloadit.listResults, { assemblyId })).toHaveLength(1)
  },
)

test('status and result queries only reveal the current guest’s uploads from this album', async () => {
  const t = await admitted()
  const { userId } = await t.query(api.guests.viewer, {})
  for (const [assemblyId, owner, album] of [
    ['mine', userId, 'wedding-gallery'],
    ['other-guest', 'another-user', 'wedding-gallery'],
    ['other-album', userId, 'another-album'],
  ]) {
    await t.action(components.transloadit.lib.handleWebhook, {
      verifySignature: false,
      payload: {
        assembly_id: assemblyId,
        ok: 'ASSEMBLY_COMPLETED',
        fields: { album, userId: owner },
        results: {
          images_output: [{ id: assemblyId, ssl_url: `https://example.com/${assemblyId}.jpg` }],
        },
      },
    })
  }
  expect(await t.query(api.transloadit.getAssemblyStatus, { assemblyId: 'mine' })).toBeTruthy()
  expect(await t.query(api.transloadit.listResults, { assemblyId: 'mine' })).toHaveLength(1)
  for (const assemblyId of ['other-guest', 'other-album', 'missing']) {
    expect(await t.query(api.transloadit.getAssemblyStatus, { assemblyId })).toBeNull()
    expect(await t.query(api.transloadit.listResults, { assemblyId })).toEqual([])
  }
  expect(await t.query(api.wedding.listGallery, {})).toEqual([])
})

test('enabling or changing the invitation code revokes previously admitted access', async () => {
  const t = await admitted()
  expect(await t.query(api.guests.viewer, {})).toMatchObject({ name: 'Alex' })
  vi.stubEnv('WEDDING_UPLOAD_CODE', 'new-private-code')
  expect(await t.query(api.guests.settings, {})).toEqual({ requiresInviteCode: true })
  expect(await t.query(api.guests.viewer, {})).toBeNull()
  await expect(t.query(api.wedding.listGallery, {})).rejects.toThrow('ACCESS_REQUIRED')
})

test('guest login requires the configured code, preserves the name, and logout revokes the old JWT', async () => {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  })
  vi.stubEnv('JWT_PRIVATE_KEY', privateKey)
  vi.stubEnv('CONVEX_SITE_URL', 'https://example.convex.site')
  vi.stubEnv('WEDDING_UPLOAD_CODE', 'test-invitation')
  const t = setup()
  for (const params of [{ guestName: 'Alex' }, { guestName: 'Alex', uploadCode: 'wrong' }]) {
    await expect(t.action(api.auth.signIn, { provider: 'guest', params })).rejects.toThrow(
      'INVITE_REQUIRED',
    )
  }
  await expect(
    t.action(api.auth.signIn, {
      provider: 'guest',
      params: { guestName: ' ', uploadCode: 'test-invitation' },
    }),
  ).rejects.toThrow('NAME_REQUIRED')
  const result = await t.action(api.auth.signIn, {
    provider: 'guest',
    params: { guestName: '  Олена  ', uploadCode: 'test-invitation' },
  })
  const { sub } = JSON.parse(Buffer.from(result.tokens.token.split('.')[1], 'base64url').toString())
  const guest = t.withIdentity({ subject: sub })
  expect(await guest.query(api.guests.viewer, {})).toMatchObject({ name: 'Олена' })
  await guest.action(api.auth.signOut, {})
  expect(await guest.query(api.guests.viewer, {})).toBeNull()
  await expect(guest.query(api.wedding.listGallery, {})).rejects.toThrow('ACCESS_REQUIRED')
})
