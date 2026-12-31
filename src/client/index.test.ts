import { createHmac } from 'node:crypto'
import { inspect } from 'node:util'
import { anyApi, componentsGeneric } from 'convex/server'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import componentSchema from '../component/schema.ts'
import { modules } from '../test/index.ts'
import {
  makeTransloaditAPI,
  Transloadit,
  type TransloaditComponent,
  type TransloaditConfig,
} from './index.ts'
import type { RunActionCtx, RunQueryCtx } from './types.ts'

beforeEach(() => vi.stubEnv('TRANSLOADIT_WORKSPACE', undefined))
afterEach(() => {
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

// Convex's component proxy has an open shape; use the generated API at this test boundary.
const component = componentsGeneric().transloadit as unknown as TransloaditComponent

describe('operation-scoped credentials', () => {
  test('constructs and reads exact media without API credentials', async () => {
    vi.stubEnv('TRANSLOADIT_KEY', undefined)
    vi.stubEnv('TRANSLOADIT_SECRET', undefined)
    const client = new Transloadit(component, { storageWorkspace: 'test-workspace' })
    const runQuery = vi.fn<RunQueryCtx['runQuery']>().mockResolvedValue(null)
    expect(
      await client.getStoredMedia(
        { runQuery },
        {
          album: 'album',
          assetId: 'asset',
          versionId: 'version',
          originalSteps: [':original'],
          renditions: {},
        },
      ),
    ).toBeNull()
    expect(runQuery).toHaveBeenCalledOnce()
    expect(() => client.api()).not.toThrow()
  })

  test('fails signing before any component call when credentials are missing', async () => {
    vi.stubEnv('TRANSLOADIT_KEY', undefined)
    vi.stubEnv('TRANSLOADIT_SECRET', undefined)
    const client = new Transloadit(component)
    const runAction = vi.fn<RunActionCtx['runAction']>()
    const ctx = {
      runAction,
      runQuery: vi.fn<RunQueryCtx['runQuery']>(),
      runMutation: vi.fn<RunActionCtx['runMutation']>(),
    }
    await expect(client.createAssemblyOptions(ctx, {})).rejects.toThrow(
      'Missing TRANSLOADIT_KEY environment variable',
    )
    vi.stubEnv('TRANSLOADIT_KEY', 'test-key')
    await expect(client.createAssemblyOptions(ctx, {})).rejects.toThrow(
      'Missing TRANSLOADIT_SECRET environment variable',
    )
    await expect(client.createAssembly(ctx, {})).rejects.toThrow(
      'Missing TRANSLOADIT_SECRET environment variable',
    )
    await expect(client.refreshAssembly(ctx, 'assembly')).rejects.toThrow(
      'Missing TRANSLOADIT_SECRET environment variable',
    )
    expect(runAction).not.toHaveBeenCalled()
  })

  test('webhook verification needs the secret, not an Assembly API key', async () => {
    vi.stubEnv('TRANSLOADIT_KEY', undefined)
    vi.stubEnv('TRANSLOADIT_SECRET', undefined)
    const client = new Transloadit(component)
    vi.stubEnv('TRANSLOADIT_SECRET', 'test-webhook-secret')
    const runAction = vi.fn<RunActionCtx['runAction']>().mockResolvedValue({ queued: true })
    const ctx = {
      runAction,
      runQuery: vi.fn<RunQueryCtx['runQuery']>(),
      runMutation: vi.fn<RunActionCtx['runMutation']>(),
    }
    await client.queueWebhook(ctx, { payload: {}, signature: 'test-signature' })
    expect(runAction.mock.calls[0]?.[1]).toEqual({
      payload: {},
      signature: 'test-signature',
      config: { authSecret: 'test-webhook-secret' },
      storage: undefined,
    })
  })

  test('refresh forwards field checks for one call and keeps credentials and Storage', async () => {
    const config = { authKey: 'test-key', authSecret: 'test-secret' }
    const client = new Transloadit(component, { ...config, storageWorkspace: 'test-workspace' })
    const runAction = vi.fn<RunActionCtx['runAction']>()
    const ctx = {
      runAction,
      runQuery: vi.fn<RunQueryCtx['runQuery']>(),
      runMutation: vi.fn<RunActionCtx['runMutation']>(),
    }
    const expectedFields = { album: 'album', userId: 'guest' }
    const args = { assemblyId: 'assembly', config, storage: { workspace: 'test-workspace' } }
    await client.refreshAssembly(ctx, 'assembly', { expectedFields })
    await client.refreshAssembly(ctx, 'assembly')
    expect(runAction.mock.calls.map(([, request]) => request)).toStrictEqual([
      { ...args, expectedFields },
      args,
    ])
  })

  test('refresh rejects invalid field checks before calling Convex', async () => {
    const client = new Transloadit(component, { authKey: 'test-key', authSecret: 'test-secret' })
    const ctx = {
      runAction: vi.fn<RunActionCtx['runAction']>(),
      runQuery: vi.fn<RunQueryCtx['runQuery']>(),
      runMutation: vi.fn<RunActionCtx['runMutation']>(),
    }
    for (const expectedFields of [
      undefined,
      {},
      { album: 'album', userId: undefined },
      { ['__proto__']: 'value' },
      { userId: 42 },
    ]) {
      // @ts-expect-error JavaScript callers can supply missing or non-string values.
      await expect(client.refreshAssembly(ctx, 'assembly', { expectedFields })).rejects.toThrow(
        'expectedFields',
      )
    }
    expect(ctx.runAction).not.toHaveBeenCalled()
  })

  test('retains explicit configuration and mutable public credential fields', async () => {
    vi.stubEnv('TRANSLOADIT_KEY', 'environment-key')
    vi.stubEnv('TRANSLOADIT_SECRET', 'environment-secret')
    const client = new Transloadit(component, {
      authKey: 'explicit-key',
      authSecret: 'explicit-secret',
    })
    const runAction = vi.fn<RunActionCtx['runAction']>().mockResolvedValue({})
    const ctx = {
      runAction,
      runQuery: vi.fn<RunQueryCtx['runQuery']>(),
      runMutation: vi.fn<RunActionCtx['runMutation']>(),
    }
    await client.createAssemblyOptions(ctx, {})
    expect(runAction.mock.calls[0]?.[1]).toEqual({
      config: { authKey: 'explicit-key', authSecret: 'explicit-secret' },
    })
    client.config.authSecret = 'updated-secret'
    await client.createAssemblyOptions(ctx, {})
    expect(runAction.mock.calls[1]?.[1]).toEqual({
      config: { authKey: 'explicit-key', authSecret: 'updated-secret' },
    })
  })
})

describe('printing the client', () => {
  // Convex's console.log uses object-inspect: it calls an object's own `inspect` function, and
  // otherwise reads all enumerable properties, getters included.
  const convexLog = (value: unknown): string => {
    if (typeof value !== 'object' || value === null) return String(value)
    if ('inspect' in value && typeof value.inspect === 'function') return value.inspect()
    const entries = Object.entries(value).filter(([key]) => key !== 'component')
    return `{ ${entries.map(([key, item]) => `${key}: ${convexLog(item)}`).join(', ')} }`
  }

  test.each([
    ['options', { authKey: 'my-key', authSecret: 'my-secret', storageWorkspace: 'my-workspace' }],
    ['environment', undefined],
  ])('leaves out the Auth Secret from the %s', (_source, options) => {
    vi.stubEnv('TRANSLOADIT_KEY', options ? undefined : 'my-key')
    vi.stubEnv('TRANSLOADIT_SECRET', options ? undefined : 'my-secret')
    vi.stubEnv('TRANSLOADIT_WORKSPACE', options ? undefined : 'my-workspace')
    const client = new Transloadit(component, options)
    const printers: ((value: unknown) => string)[] = [JSON.stringify, convexLog, inspect]
    for (const print of printers) {
      for (const value of [client, client.config]) {
        expect(print(value)).not.toContain('my-secret')
      }
    }
    for (const print of [JSON.stringify, convexLog]) {
      expect(print(client.config)).toBe('{"authKey":"my-key","storageWorkspace":"my-workspace"}')
    }
  })

  test('keeps copies of the config complete', () => {
    const options = { authKey: 'my-key', authSecret: 'my-secret', storageWorkspace: 'my-workspace' }
    expect({ ...new Transloadit(component, options).config }).toStrictEqual(options)
  })

  test.each([
    ['a copy', (config: TransloaditConfig) => ({ ...config })],
    ['a frozen copy', (config: TransloaditConfig) => Object.freeze({ ...config })],
    ['the same object', (config: TransloaditConfig) => config],
  ])('leaves out the Auth Secret after setting the config to %s', async (_name, change) => {
    const credentials = { authKey: 'my-key', authSecret: 'my-secret' }
    const client = new Transloadit(component, credentials)
    client.config = change(client.config)
    for (const value of [client, client.config]) {
      expect(JSON.stringify(value)).toContain('my-key')
      expect(JSON.stringify(value)).not.toContain('my-secret')
      expect(convexLog(value)).not.toContain('my-secret')
      expect(inspect(value)).not.toContain('my-secret')
    }
    const runAction = vi.fn<RunActionCtx['runAction']>()
    const ctx = {
      runAction,
      runQuery: vi.fn<RunQueryCtx['runQuery']>(),
      runMutation: vi.fn<RunActionCtx['runMutation']>(),
    }
    await client.createAssemblyOptions(ctx, {})
    expect(runAction.mock.calls[0]?.[1]).toEqual({ config: credentials })
  })

  test.each([
    ['plain', (config: TransloaditConfig) => config],
    ['sealed', (config: TransloaditConfig) => Object.seal(config)],
  ])('a %s config that the app sets stays its own object, also after updates', (_name, change) => {
    const own = change({ authKey: 'my-key', authSecret: 'my-secret', storageWorkspace: 'one' })
    const client = new Transloadit(component)
    client.config = own
    own.authSecret = 'new-secret'
    expect(client.config.authSecret).toBe('new-secret')
    client.config.authKey = 'new-key'
    client.config.storageWorkspace = 'two'
    expect(JSON.parse(JSON.stringify(own))).toEqual({
      authKey: 'new-key',
      authSecret: 'new-secret',
      storageWorkspace: 'two',
    })
  })

  test('reads the credentials of a frozen config only when they are needed', () => {
    let authSecret: string | undefined
    const client = new Transloadit(component)
    client.config = Object.freeze({
      authKey: 'my-key',
      get authSecret() {
        if (!authSecret) throw new Error('Not loaded yet')
        return authSecret
      },
    })
    authSecret = 'my-secret'
    expect(client.config.authSecret).toBe('my-secret')
    expect(JSON.stringify(client)).not.toContain('my-secret')
  })
})

// Registered functions carry their validators as JSON for deploys; the public type omits it.
const exportedArgs = (fn: unknown) =>
  JSON.parse((fn as { exportArgs(): string }).exportArgs()) as { value: Record<string, unknown> }

describe('makeTransloaditAPI', () => {
  const setup = () => {
    const t = convexTest({
      modules: {
        './transloadit.ts': async () => makeTransloaditAPI(component),
        './_generated/server.ts': () => import('convex/server'),
      },
    })
    t.registerComponent('transloadit', componentSchema, modules)
    return t
  }

  test.each(['handleWebhook', 'queueWebhook'])('%s verifies with only a secret', async (method) => {
    vi.stubEnv('TRANSLOADIT_KEY', undefined)
    vi.stubEnv('TRANSLOADIT_SECRET', 'test-secret')
    vi.useFakeTimers()
    const t = setup()
    const rawBody = JSON.stringify({ assembly_id: 'signed', ok: 'ASSEMBLY_COMPLETED' })
    const args = {
      rawBody,
      signature: `sha384:${createHmac('sha384', 'test-secret').update(rawBody).digest('hex')}`,
      payload: { assembly_id: 'tampered', ok: 'ASSEMBLY_COMPLETED' },
    }
    await t.action(anyApi.transloadit[method], args)
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(
      await t.query(anyApi.transloadit.getAssemblyStatus, { assemblyId: 'signed' }),
    ).not.toBeNull()
    expect(
      await t.query(anyApi.transloadit.getAssemblyStatus, { assemblyId: 'tampered' }),
    ).toBeNull()
    await expect(
      t.action(anyApi.transloadit[method], {
        ...args,
        rawBody: JSON.stringify({ assembly_id: 'unsigned', ok: 'ASSEMBLY_COMPLETED' }),
        signature: 'invalid',
      }),
    ).rejects.toThrow('Invalid Transloadit webhook signature')
    expect(
      await t.query(anyApi.transloadit.getAssemblyStatus, { assemblyId: 'unsigned' }),
    ).toBeNull()
    vi.stubEnv('TRANSLOADIT_SECRET', undefined)
    await expect(t.action(anyApi.transloadit[method], args)).rejects.toThrow(
      'Missing TRANSLOADIT_SECRET environment variable',
    )
  })

  test('keeps reads credential-free and signing fail-closed', async () => {
    vi.stubEnv('TRANSLOADIT_KEY', undefined)
    vi.stubEnv('TRANSLOADIT_SECRET', undefined)
    const t = setup()
    expect(await t.query(anyApi.transloadit.listAssemblies, {})).toEqual([])
    await expect(t.action(anyApi.transloadit.createAssemblyOptions, {})).rejects.toThrow(
      'Missing TRANSLOADIT_KEY environment variable',
    )
    vi.stubEnv('TRANSLOADIT_KEY', 'test-key')
    await expect(t.action(anyApi.transloadit.createAssemblyOptions, {})).rejects.toThrow(
      'Missing TRANSLOADIT_SECRET environment variable',
    )
  })

  test('album listings do not let callers choose Assembly fields to join', () => {
    const api = makeTransloaditAPI({} as TransloaditComponent)
    expect(Object.keys(exportedArgs(api.listAlbumResults).value).sort()).toEqual([
      'album',
      'createdAfter',
      'limit',
      'stepNames',
    ])
  })

  test.each(['handleWebhook', 'queueWebhook'] as const)(
    '%s does not accept a caller-controlled signature-verification opt-out',
    (method) => {
      const api = makeTransloaditAPI(component)
      expect(Object.keys(exportedArgs(api[method]).value).sort()).toEqual([
        'payload',
        'rawBody',
        'signature',
      ])
    },
  )
})

test('exact media lookup only forwards component fields, not caller app data', async () => {
  const client = new Transloadit(component, {
    authKey: 'test-key',
    authSecret: 'test-secret',
    storageWorkspace: 'test-workspace',
  })
  const runQuery = vi.fn<RunQueryCtx['runQuery']>().mockResolvedValue(null)
  const args = {
    album: 'album-1',
    assetId: 'asset-1',
    versionId: 'version-1',
    originalSteps: [':original'],
    renditions: { poster: 'poster' },
    shareToken: 'app-only-field',
  }
  expect(await client.getStoredMedia({ runQuery }, args)).toBeNull()
  expect(runQuery).toHaveBeenCalledOnce()
  expect(runQuery.mock.calls[0]?.[1]).toEqual({
    workspace: 'test-workspace',
    album: 'album-1',
    assetId: 'asset-1',
    versionId: 'version-1',
    originalSteps: [':original'],
    renditions: { poster: 'poster' },
  })
})
