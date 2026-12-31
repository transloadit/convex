/// <reference types="vite/client" />

import { createHmac } from 'node:crypto'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { getConvexSize } from 'convex/values'
import { convexTest } from 'convex-test'
import { describe, expect, type Mock, test, vi } from 'vitest'
import { api } from './_generated/api.ts'
import schema from './schema.ts'
import { modules } from './setup.test.ts'

process.env.TRANSLOADIT_KEY = 'test-key'
process.env.TRANSLOADIT_SECRET = 'test-secret'

const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
const expectedClient = `convex-sdk:${version}`

const getRequest = (fetchMock: Mock<typeof fetch>): Request => {
  expect(fetchMock).toHaveBeenCalledOnce()
  const call = fetchMock.mock.calls[0]
  if (!call) throw new Error('Expected a Transloadit API request')
  return new Request(...call)
}

describe('Transloadit component lib', () => {
  test('createAssembly identifies the SDK and preserves the signed multipart request', async () => {
    const t = convexTest(schema, modules)
    const fetchMock = vi.fn<typeof fetch>(async () =>
      Response.json({ assembly_id: 'asm_created', ok: 'ASSEMBLY_UPLOADING' }),
    )
    vi.stubGlobal('fetch', fetchMock)

    try {
      const result = await t.action(api.lib.createAssembly, {
        config: { authKey: 'test-key', authSecret: 'test-secret' },
        templateId: 'test-template',
        fields: { caller: 'wedding-gallery' },
        numExpectedUploadFiles: 2,
      })

      expect(result.assemblyId).toBe('asm_created')
      const request = getRequest(fetchMock)
      expect(request.url).toBe('https://api2.transloadit.com/assemblies?redirect=false')
      expect(request.method).toBe('POST')
      expect(request.headers.get('content-type')).toMatch(/^multipart\/form-data; boundary=/)
      const formData = await request.formData()
      const paramsString = String(formData.get('params'))
      expect(JSON.parse(paramsString)).toMatchObject({
        auth: { key: 'test-key' },
        template_id: 'test-template',
        fields: { caller: 'wedding-gallery' },
        num_expected_upload_files: 2,
      })
      expect(formData.get('signature')).toBe(
        `sha384:${createHmac('sha384', 'test-secret').update(paramsString).digest('hex')}`,
      )
      expect(formData.get('tus_num_expected_upload_files')).toBe('2')
      expect(request.headers.get('Transloadit-Client')).toBe(expectedClient)
      expect(await t.query(api.lib.getAssemblyStatus, { assemblyId: 'asm_created' })).not.toBeNull()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  test('createAssembly saves an Assembly whose Template has a redirect_url', async () => {
    const t = convexTest(schema, modules)
    const status = {
      assembly_id: 'asm_redirect_url',
      ok: 'ASSEMBLY_UPLOADING',
      redirect_url: 'https://example.com/thanks',
    }
    // As the API does: only `redirect=false` in the query gives a plain answer.
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input, init) => {
        const { searchParams } = new URL(new Request(input, init).url)
        return searchParams.get('redirect') === 'false'
          ? Response.json(status)
          : new Response('<h1>Thanks</h1>', { headers: { 'content-type': 'text/html' } })
      }),
    )

    try {
      const result = await t.action(api.lib.createAssembly, {
        config: { authKey: 'test-key', authSecret: 'test-secret' },
        templateId: 'template-with-redirect-url',
      })
      expect(result).toEqual({ assemblyId: 'asm_redirect_url', data: status })
      expect(
        await t.query(api.lib.getAssemblyStatus, { assemblyId: 'asm_redirect_url' }),
      ).toMatchObject({ ok: 'ASSEMBLY_UPLOADING', templateId: 'template-with-redirect-url' })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  test.each([true, false])(
    'refreshAssembly identifies the SDK with environment credentials: %s',
    async (signed) => {
      const t = convexTest(schema, modules)
      const fetchMock = vi.fn<typeof fetch>(async () =>
        Response.json({ assembly_id: 'asm_refreshed', ok: 'ASSEMBLY_COMPLETED' }),
      )
      vi.stubGlobal('fetch', fetchMock)
      vi.stubEnv('TRANSLOADIT_KEY', signed ? 'test-key' : undefined)
      vi.stubEnv('TRANSLOADIT_SECRET', signed ? 'test-secret' : undefined)

      try {
        await t.action(api.lib.refreshAssembly, { assemblyId: 'asm_refreshed' })
        const request = getRequest(fetchMock)
        const url = new URL(request.url)
        expect(url.origin).toBe('https://api2.transloadit.com')
        expect(url.pathname).toBe('/assemblies/asm_refreshed')
        expect(request.method).toBe('GET')
        expect(url.searchParams.has('signature')).toBe(signed)
        expect(url.searchParams.has('params')).toBe(signed)
        expect(request.headers.get('Transloadit-Client')).toBe(expectedClient)
        expect(
          await t.query(api.lib.getAssemblyStatus, { assemblyId: 'asm_refreshed' }),
        ).not.toBeNull()
      } finally {
        vi.unstubAllGlobals()
        vi.unstubAllEnvs()
      }
    },
  )

  describe.each(['createAssembly', 'refreshAssembly'] as const)('%s errors', (method) => {
    const failWith = async (status: number, body: unknown) =>
      failWithResponse(Response.json(body, { status }))
    const failWithResponse = async (response: Response) => {
      const t = convexTest(schema, modules)
      const config = { authKey: 'test-key', authSecret: 'test-secret' }
      vi.stubGlobal(
        'fetch',
        vi.fn<typeof fetch>(async () => response),
      )
      try {
        await (method === 'createAssembly'
          ? t.action(api.lib.createAssembly, { config, templateId: 'test-template' })
          : t.action(api.lib.refreshAssembly, { config, assemblyId: 'asm_failed' }))
      } catch (error) {
        return error instanceof Error ? error.message : String(error)
      } finally {
        vi.unstubAllGlobals()
      }
      throw new Error('Expected an API error')
    }
    const context = method === 'createAssembly' ? 'createAssembly' : 'status'

    test('name the problem, without the rest of the answer', async () => {
      const details = {
        error: 'INVALID_FILE_META_DATA',
        message: 'The file could not be read',
        reason: 'Unknown format',
        assembly_id: 'asm_failed',
      }
      const message = await failWith(400, {
        ...details,
        assembly_ssl_url: 'https://api2-test.transloadit.com/assemblies/asm_failed',
        fields: { guest: 'Ada' },
        uploads: [],
        results: { resized: [{ ssl_url: 'https://example.com/file.jpg' }] },
      })
      expect(message).toBe(`Transloadit ${context}: HTTP 400: ${JSON.stringify(details)}`)
    })

    test.each([
      [502, '<html><h1>Bad Gateway</h1></html>'],
      [503, ''],
      [200, '<html>Welcome</html>'],
    ])('keep the HTTP status %i of an answer that is not JSON', async (status, body) => {
      const message = await failWithResponse(new Response(body, { status }))
      expect(message).toBe(
        `Transloadit ${context}: HTTP ${status}: The answer could not be read as JSON`,
      )
    })

    test('keep the HTTP status of JSON that is not an Assembly', async () => {
      expect(await failWith(500, null)).toBe(`Transloadit ${context}: HTTP 500: {}`)
    })

    test('keep the time to wait after a rate limit', async () => {
      const limit = { error: 'RATE_LIMIT_REACHED', message: 'Slow down', info: { retryIn: 12 } }
      const message = await failWith(413, { ...limit, info: { retryIn: 12, other: 'detail' } })
      expect(message).toBe(`Transloadit ${context}: HTTP 413: ${JSON.stringify(limit)}`)
    })
  })

  describe('API redirects', () => {
    const config = { authKey: 'test-key', authSecret: 'test-secret' }

    // The API host is a local server; any other host is reached as it is.
    const run = async (
      method: 'createAssembly' | 'refreshAssembly',
      status: number,
      location: (otherOrigin: string) => string,
    ) => {
      const t = convexTest(schema, modules)
      const requests: { host: 'api' | 'other'; method?: string; url?: string; body: string }[] = []
      const listen = async (host: 'api' | 'other', redirect?: () => string) => {
        const server = createServer(async (request, response) => {
          let body = ''
          for await (const chunk of request) body += chunk
          requests.push({ host, method: request.method, url: request.url, body })
          if (redirect && !request.url?.startsWith('/moved')) {
            response.writeHead(status, { location: redirect() }).end()
            return
          }
          response.setHeader('content-type', 'application/json')
          response.end(JSON.stringify({ assembly_id: 'asm_moved', ok: 'ASSEMBLY_COMPLETED' }))
        }).listen(0, '127.0.0.1')
        await once(server, 'listening')
        return { server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }
      }
      const other = await listen('other')
      const apiHost = await listen('api', () => location(other.origin))
      const realFetch = globalThis.fetch
      vi.stubGlobal('fetch', (input: string, init?: RequestInit) =>
        realFetch(input.replace('https://api2.transloadit.com', apiHost.origin), init),
      )
      try {
        const error = await (method === 'createAssembly'
          ? t.action(api.lib.createAssembly, { config, templateId: 'test-template' })
          : t.action(api.lib.refreshAssembly, { config, assemblyId: 'asm_moved' })
        ).then(
          () => undefined,
          (reason: unknown) => reason,
        )
        const saved = await t.query(api.lib.getAssemblyStatus, { assemblyId: 'asm_moved' })
        return { error, requests, saved }
      } finally {
        vi.unstubAllGlobals()
        for (const { server } of [other, apiHost]) {
          server.closeAllConnections()
          server.close()
        }
      }
    }

    describe.each(['createAssembly', 'refreshAssembly'] as const)('%s', (method) => {
      test.each([301, 302, 303, 307, 308])(
        'does not follow a %i to another host',
        async (status) => {
          const { error, requests, saved } = await run(method, status, (other) => `${other}/moved`)
          expect(requests.map(({ host }) => host)).toEqual(['api'])
          expect(String(error)).toContain(`HTTP ${status}: The API redirected to another host`)
          expect(saved).toBeNull()
        },
      )

      test.each([301, 302, 303, 307, 308])('follows a %i on the same host', async (status) => {
        const { error, requests, saved } = await run(method, status, () => '/moved?to=here')
        expect(error).toBeUndefined()
        expect(requests).toHaveLength(2)
        const sendsForm = method === 'createAssembly' && status >= 307
        expect(requests[1]).toMatchObject({
          host: 'api',
          method: sendsForm ? 'POST' : 'GET',
          url: sendsForm ? '/moved?to=here&redirect=false' : '/moved?to=here',
        })
        expect(requests[1]?.body.includes('test-template')).toBe(sendsForm)
        expect(saved).not.toBeNull()
      })

      test('stops after five redirects', async () => {
        const { error, requests } = await run(method, 302, () => '/again')
        expect(String(error)).toContain('The API redirected too many times')
        expect(requests).toHaveLength(6)
      })
    })
  })

  describe.each([true, false])('Escape IDs in request paths, signed: %s', (signed) => {
    const refresh = async (assemblyId: string) => {
      const t = convexTest(schema, modules)
      const targets: (string | undefined)[] = []
      const server = createServer((request, response) => {
        targets.push(request.url)
        response.setHeader('content-type', 'application/json')
        response.end(JSON.stringify({ assembly_id: 'asm_escaped', ok: 'ASSEMBLY_COMPLETED' }))
      }).listen(0, '127.0.0.1')
      await once(server, 'listening')
      const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
      const realFetch = globalThis.fetch
      // Only swap the origin, as text, so the path reaches the HTTP client untouched.
      const fetchMock = vi.fn<typeof fetch>((input, init) =>
        realFetch(String(input).replace('https://api2.transloadit.com', origin), init),
      )
      vi.stubGlobal('fetch', fetchMock)
      vi.stubEnv('TRANSLOADIT_KEY', signed ? 'test-key' : undefined)
      vi.stubEnv('TRANSLOADIT_SECRET', signed ? 'test-secret' : undefined)
      try {
        const error = await t.action(api.lib.refreshAssembly, { assemblyId }).then(
          () => undefined,
          (reason: unknown) => reason,
        )
        return { error, fetchMock, targets }
      } finally {
        vi.unstubAllGlobals()
        vi.unstubAllEnvs()
        server.closeAllConnections()
        server.close()
      }
    }

    test.each([
      ['a/../b?c=d#e%2f', 'a%2F..%2Fb%3Fc=d%23e%252f'],
      ['a b\\c@1', 'a%20b%5Cc@1'],
      ["azAZ09-._~!$&'()*+,;=:@", "azAZ09-._~!$&'()*+,;=:@"],
      ['"<>[]^`{|}é%40', '%22%3C%3E%5B%5D%5E%60%7B%7C%7D%C3%A9%2540'],
      ['...', '...'],
      ['%2e%2e/x', '%252e%252e%2Fx'],
      ['0123456789abcdef0123456789abcdef', '0123456789abcdef0123456789abcdef'],
    ])('refreshAssembly sends %j as one segment', async (assemblyId, segment) => {
      const { error, targets } = await refresh(assemblyId)
      expect(error).toBeUndefined()
      expect(targets).toHaveLength(1)
      const [path, ...query] = String(targets[0]).split('?')
      expect(path).toBe(`/assemblies/${segment}`)
      expect(query).toHaveLength(signed ? 1 : 0)
    })

    test.each(['', '.', '..', '%2e', '%2E', '.%2e', '%2E.', '%2e%2E'])(
      'refreshAssembly rejects %j before a request',
      async (assemblyId) => {
        const { error, fetchMock, targets } = await refresh(assemblyId)
        expect(fetchMock).not.toHaveBeenCalled()
        expect(targets).toEqual([])
        expect(String(error)).toContain('Transloadit status: Invalid Assembly ID')
      },
    )
  })

  test('checks expected upload fields before persisting a refreshed assembly', async () => {
    const t = convexTest(schema, modules)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          assembly_id: 'scoped',
          ok: 'ASSEMBLY_COMPLETED',
          fields: { album: 'private-album', userId: 'another-user' },
          results: { images: [{ id: 'photo', ssl_url: 'https://example.com/private.jpg' }] },
        }),
      ),
    )
    try {
      await expect(
        t.action(api.lib.refreshAssembly, {
          assemblyId: 'scoped',
          expectedFields: { album: 'wedding-gallery', userId: 'guest' },
        }),
      ).rejects.toThrow('expected fields')
      expect(await t.query(api.lib.getAssemblyStatus, { assemblyId: 'scoped' })).toBeNull()
      expect(await t.query(api.lib.listResults, { assemblyId: 'scoped' })).toEqual([])
      await t.action(api.lib.refreshAssembly, {
        assemblyId: 'scoped',
        expectedFields: { album: 'private-album', userId: 'another-user' },
      })
      expect(await t.query(api.lib.listResults, { assemblyId: 'scoped' })).toHaveLength(1)
    } finally {
      vi.unstubAllGlobals()
    }
  })
  test.each(['handleWebhook', 'queueWebhook'] as const)(
    '%s persists only the signed body, even if the separate payload is changed',
    async (method) => {
      vi.useFakeTimers()
      try {
        const t = convexTest(schema, modules)
        const signedPayload = { assembly_id: 'signed', ok: 'ASSEMBLY_COMPLETED' }
        const rawBody = JSON.stringify(signedPayload)
        const signature = createHmac('sha384', 'test-secret').update(rawBody).digest('hex')
        const result = await t.action(api.lib[method], {
          rawBody,
          signature: `sha384:${signature}`,
          payload: { assembly_id: 'tampered', ok: 'ASSEMBLY_COMPLETED' },
        })
        expect(result.assemblyId).toBe('signed')
        await t.finishAllScheduledFunctions(vi.runAllTimers)
        expect(await t.query(api.lib.getAssemblyStatus, { assemblyId: 'signed' })).not.toBeNull()
        expect(await t.query(api.lib.getAssemblyStatus, { assemblyId: 'tampered' })).toBeNull()
      } finally {
        vi.useRealTimers()
      }
    },
  )

  test('queueWebhook preserves an explicit trusted verification opt-out when processing', async () => {
    vi.useFakeTimers()
    try {
      const t = convexTest(schema, modules)
      await t.action(api.lib.queueWebhook, {
        payload: { assembly_id: 'trusted', ok: 'ASSEMBLY_COMPLETED' },
        verifySignature: false,
      })
      await t.finishAllScheduledFunctions(vi.runAllTimers)
      expect(await t.query(api.lib.getAssemblyStatus, { assemblyId: 'trusted' })).not.toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  test('handleWebhook stores assembly and results', async () => {
    const t = convexTest(schema, modules)

    const payload = {
      assembly_id: 'asm_123',
      ok: 'ASSEMBLY_COMPLETED',
      message: 'Assembly complete',
      results: {
        resized: [
          {
            id: 'file_1',
            ssl_url: 'https://example.com/file.jpg',
            name: 'file.jpg',
            size: 12345,
            mime: 'image/jpeg',
          },
        ],
      },
    }

    const rawBody = JSON.stringify(payload)
    const signature = createHmac('sha1', 'test-secret').update(rawBody).digest('hex')

    const result = await t.action(api.lib.handleWebhook, {
      payload,
      rawBody,
      signature: `sha1:${signature}`,
    })

    expect(result.assemblyId).toBe('asm_123')
    expect(result.resultCount).toBe(1)

    const assembly = await t.query(api.lib.getAssemblyStatus, {
      assemblyId: 'asm_123',
    })

    expect(assembly?.assemblyId).toBe('asm_123')
    expect(assembly?.ok).toBe('ASSEMBLY_COMPLETED')

    const results = await t.query(api.lib.listResults, {
      assemblyId: 'asm_123',
    })

    expect(results).toHaveLength(1)
    expect(results[0]?.stepName).toBe('resized')
  })

  test('listAlbumResults returns album-scoped results', async () => {
    const t = convexTest(schema, modules)

    const payload = {
      assembly_id: 'asm_album',
      ok: 'ASSEMBLY_COMPLETED',
      fields: {
        album: 'wedding-gallery',
        userId: 'user_123',
      },
      results: {
        resized: [
          {
            id: 'file_album',
            ssl_url: 'https://example.com/album.jpg',
            name: 'album.jpg',
            size: 100,
            mime: 'image/jpeg',
          },
        ],
      },
    }

    const rawBody = JSON.stringify(payload)
    const signature = createHmac('sha1', 'test-secret').update(rawBody).digest('hex')

    await t.action(api.lib.handleWebhook, {
      payload,
      rawBody,
      signature: `sha1:${signature}`,
    })

    const results = await t.query(api.lib.listAlbumResults, {
      album: 'wedding-gallery',
    })

    expect(results).toHaveLength(1)
    expect(results[0]?.album).toBe('wedding-gallery')
    expect(results[0]?.userId).toBe('user_123')
  })

  test('listAlbumResults bounds and ages rows in the index and joins only requested fields', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const t = convexTest(schema, modules)
      const persist = async (assemblyId: string, fields: Record<string, unknown>, count = 1) => {
        await t.action(api.lib.handleWebhook, {
          verifySignature: false,
          payload: {
            assembly_id: assemblyId,
            ok: 'ASSEMBLY_COMPLETED',
            fields: { album: 'wedding-gallery', ...fields },
            results: {
              images_output: Array.from({ length: count }, (_, index) => ({
                id: `${assemblyId}-${index}`,
                ssl_url: `https://example.com/${assemblyId}-${index}.jpg`,
              })),
            },
          },
        })
      }
      vi.setSystemTime(1000)
      await persist('old', { guestName: 'Old' })
      vi.setSystemTime(2000)
      await persist('named', { guestName: 'Олена', privateMetadata: 'not-joined' }, 2)
      vi.setSystemTime(3000)
      await persist('legacy', {})
      await persist('elsewhere', { album: 'another-album', guestName: 'Other' })

      const recent = await t.query(api.lib.listAlbumResults, {
        album: 'wedding-gallery',
        createdAfter: 1000,
        assemblyFields: ['guestName', 'missing'],
      })
      expect(recent.map((result) => [result.assemblyId, result.assemblyFields])).toEqual([
        ['legacy', {}],
        ['named', { guestName: 'Олена' }],
        ['named', { guestName: 'Олена' }],
      ])
      const all = await t.query(api.lib.listAlbumResults, { album: 'wedding-gallery' })
      expect(all.map((result) => result.assemblyId)).toEqual(['legacy', 'named', 'named', 'old'])
      expect(all.every((result) => !('assemblyFields' in result))).toBe(true)
      const bounded = (limit: number) =>
        t.query(api.lib.listAlbumResults, { album: 'wedding-gallery', limit })
      expect(await bounded(2.5)).toHaveLength(2)
      expect(await bounded(0)).toHaveLength(1)
      for (const args of [
        { limit: Number.NaN },
        { limit: Number.POSITIVE_INFINITY },
        { createdAfter: Number.NaN },
        { createdAfter: Number.NEGATIVE_INFINITY },
      ]) {
        await expect(
          t.query(api.lib.listAlbumResults, { album: 'wedding-gallery', ...args }),
        ).rejects.toThrow('Invalid album result')
      }
    } finally {
      vi.useRealTimers()
    }
  })

  test('listAlbumResults filters Steps before joining and keeps the join within the read limit', async () => {
    // Convex's 16 MiB read limit is per query: nested component calls share the caller's budget.
    const t = convexTest({ schema, modules, transactionLimits: true })
    await t.run(async (ctx) => {
      await ctx.db.insert('assemblies', {
        assemblyId: 'video',
        fields: { album: 'wedding-gallery', guestName: 'Sam' },
        createdAt: -1,
        updatedAt: -1,
      })
      await ctx.db.insert('results', {
        assemblyId: 'video',
        album: 'wedding-gallery',
        stepName: 'videos_output',
        raw: {},
        createdAt: -1,
      })
    })
    const assemblyIds = Array.from({ length: 20 }, (_, index) => `large-${index}`)
    for (const [index, assemblyId] of assemblyIds.entries()) {
      await t.run(async (ctx) => {
        // Near Convex's 1 MiB document limit, like an Assembly with hundreds of files.
        await ctx.db.insert('assemblies', {
          assemblyId,
          fields: { album: 'wedding-gallery', guestName: `Guest ${index}` },
          raw: 'x'.repeat(900_000),
          createdAt: index,
          updatedAt: index,
        })
        await ctx.db.insert('results', {
          assemblyId,
          album: 'wedding-gallery',
          stepName: 'images_output',
          raw: {},
          createdAt: index,
        })
      })
    }
    const newestFirst = [...assemblyIds].reverse()
    const rows = await t.query(api.lib.listAlbumResults, { album: 'wedding-gallery' })
    expect(rows.map((result) => result.assemblyId)).toEqual([...newestFirst, 'video'])

    // Joining all 20 would read ~17 MiB: the page ends at the newest Assemblies that fit.
    const joined = await t.query(api.lib.listAlbumResults, {
      album: 'wedding-gallery',
      assemblyFields: ['guestName'],
    })
    expect(joined.length).toBeGreaterThanOrEqual(15)
    expect(joined.length).toBeLessThan(20)
    expect(joined.map((result) => [result.assemblyId, result.assemblyFields])).toEqual(
      newestFirst.slice(0, joined.length).map((id) => [id, { guestName: `Guest ${id.slice(6)}` }]),
    )

    // Asking for no fields reads no Assemblies, so it cannot end the page early.
    const unjoined = await t.query(api.lib.listAlbumResults, {
      album: 'wedding-gallery',
      assemblyFields: [],
    })
    expect(unjoined.map((result) => [result.assemblyId, result.assemblyFields])).toEqual(
      [...newestFirst, 'video'].map((id) => [id, {}]),
    )

    // Steps are filtered among the `limit` newest rows before the join, so the large Assemblies
    // of other Steps are never read.
    const videos = {
      album: 'wedding-gallery',
      stepNames: ['videos_output'],
      assemblyFields: ['guestName'],
    }
    const video = await t.query(api.lib.listAlbumResults, videos)
    expect(video.map((result) => [result.assemblyId, result.assemblyFields])).toEqual([
      ['video', { guestName: 'Sam' }],
    ])
    expect(await t.query(api.lib.listAlbumResults, { ...videos, limit: 20 })).toEqual([])
  })

  test('listAlbumResults keeps the fields it repeats on each row within the return limit', async () => {
    // An Assembly is read once, but its fields are copied onto each of its results.
    const t = convexTest({ schema, modules, transactionLimits: true })
    await t.run(async (ctx) => {
      await ctx.db.insert('assemblies', {
        assemblyId: 'many',
        fields: { album: 'wedding-gallery', note: 'x'.repeat(400_000) },
        createdAt: 0,
        updatedAt: 0,
      })
      for (let index = 0; index < 50; index++) {
        await ctx.db.insert('results', {
          assemblyId: 'many',
          album: 'wedding-gallery',
          stepName: 'images_output',
          raw: {},
          createdAt: index,
        })
      }
    })
    const rows = await t.query(api.lib.listAlbumResults, {
      album: 'wedding-gallery',
      assemblyFields: ['note'],
    })
    // 50 copies would return ~20 MB: the page ends at the newest rows that fit in 16 MiB.
    expect(getConvexSize(rows)).toBeLessThanOrEqual(1 << 24)
    expect(rows.length).toBeGreaterThanOrEqual(30)
    expect(rows.map((row) => row.createdAt)).toEqual(rows.map((_, index) => 49 - index))
  })

  test('listAlbumResults bounds the response apart from the read limit', async () => {
    // Nearly the whole read limit goes to these Assemblies, but their rows still fit in 16 MiB.
    const t = convexTest({ schema, modules, transactionLimits: true })
    const assemblyIds = Array.from({ length: 19 }, (_, index) => `wide-${index}`)
    for (const [index, assemblyId] of assemblyIds.entries()) {
      await t.run(async (ctx) => {
        await ctx.db.insert('assemblies', {
          assemblyId,
          fields: { album: 'wedding-gallery', note: 'x'.repeat(850_000) },
          createdAt: index,
          updatedAt: index,
        })
        await ctx.db.insert('results', {
          assemblyId,
          album: 'wedding-gallery',
          stepName: 'images_output',
          raw: {},
          createdAt: index,
        })
      })
    }
    const rows = await t.query(api.lib.listAlbumResults, {
      album: 'wedding-gallery',
      assemblyFields: ['note'],
    })
    expect(rows.map((row) => row.assemblyId)).toEqual([...assemblyIds].reverse())
    expect(getConvexSize(rows)).toBeLessThanOrEqual(1 << 24)
  })

  test('handleWebhook stores url when ssl_url missing', async () => {
    const t = convexTest(schema, modules)

    const payload = {
      assembly_id: 'asm_url',
      ok: 'ASSEMBLY_COMPLETED',
      results: {
        stored: [
          {
            id: 'file_3',
            url: 'https://example.com/file-3.jpg',
            name: 'file-3.jpg',
            size: 42,
            mime: 'image/jpeg',
          },
        ],
      },
    }

    const rawBody = JSON.stringify(payload)
    const signature = createHmac('sha1', 'test-secret').update(rawBody).digest('hex')

    await t.action(api.lib.handleWebhook, {
      payload,
      rawBody,
      signature: `sha1:${signature}`,
    })

    const results = await t.query(api.lib.listResults, {
      assemblyId: 'asm_url',
    })

    expect(results).toHaveLength(1)
    expect(results[0]?.sslUrl).toBe('https://example.com/file-3.jpg')
  })

  test('listResults exposes expected fields for common robot outputs', async () => {
    const t = convexTest(schema, modules)

    const payload = {
      assembly_id: 'asm_schema',
      ok: 'ASSEMBLY_COMPLETED',
      results: {
        images_resized: [
          {
            id: 'img_1',
            ssl_url: 'https://example.com/img.jpg',
            name: 'img.jpg',
            mime: 'image/jpeg',
            width: 1600,
            height: 1200,
          },
        ],
        videos_encoded: [
          {
            id: 'vid_1',
            ssl_url: 'https://example.com/vid.mp4',
            name: 'vid.mp4',
            mime: 'video/mp4',
            duration: 12.5,
          },
        ],
        videos_thumbs_output: [
          {
            id: 'thumb_1',
            ssl_url: 'https://example.com/thumb.jpg',
            name: 'thumb.jpg',
            mime: 'image/jpeg',
            original_id: 'vid_1',
          },
        ],
      },
    }

    const rawBody = JSON.stringify(payload)
    const signature = createHmac('sha1', 'test-secret').update(rawBody).digest('hex')

    await t.action(api.lib.handleWebhook, {
      payload,
      rawBody,
      signature: `sha1:${signature}`,
    })

    const results = await t.query(api.lib.listResults, {
      assemblyId: 'asm_schema',
    })

    expect(results).toHaveLength(3)

    const byStep = new Map(results.map((result) => [result.stepName, result]))
    const image = byStep.get('images_resized')
    const video = byStep.get('videos_encoded')
    const thumb = byStep.get('videos_thumbs_output')

    expect(image?.sslUrl).toBe('https://example.com/img.jpg')
    expect(image?.mime).toBe('image/jpeg')
    expect(image?.raw?.width).toBe(1600)
    expect(image?.raw?.height).toBe(1200)

    expect(video?.sslUrl).toBe('https://example.com/vid.mp4')
    expect(video?.mime).toBe('video/mp4')
    expect(video?.raw?.duration).toBe(12.5)

    expect(thumb?.sslUrl).toBe('https://example.com/thumb.jpg')
    expect(thumb?.raw?.original_id).toBe('vid_1')
  })

  test('handleWebhook requires rawBody when verifying signature', async () => {
    const t = convexTest(schema, modules)
    const payload = { assembly_id: 'asm_missing' }
    const signature = createHmac('sha1', 'test-secret')
      .update(JSON.stringify(payload))
      .digest('hex')

    await expect(
      t.action(api.lib.handleWebhook, {
        payload,
        signature: `sha1:${signature}`,
      }),
    ).rejects.toThrow('Missing rawBody for webhook verification')
  })

  test('handleWebhook can skip verification when configured', async () => {
    const t = convexTest(schema, modules)
    const payload = {
      assembly_id: 'asm_skip',
      ok: 'ASSEMBLY_COMPLETED',
      results: {
        resized: [
          {
            id: 'file_skip',
            ssl_url: 'https://example.com/skip.jpg',
            name: 'skip.jpg',
            size: 123,
            mime: 'image/jpeg',
          },
        ],
      },
    }

    const result = await t.action(api.lib.handleWebhook, {
      payload,
      verifySignature: false,
    })

    expect(result.assemblyId).toBe('asm_skip')
    expect(result.resultCount).toBe(1)
  })

  test('createAssemblyOptions includes expected upload count when provided', async () => {
    const t = convexTest(schema, modules)

    const result = await t.action(api.lib.createAssemblyOptions, {
      steps: {
        resize: {
          robot: '/image/resize',
          width: 120,
          height: 120,
        },
      },
      numExpectedUploadFiles: 3,
      config: { authKey: 'test-key', authSecret: 'test-secret' },
    })

    const params = JSON.parse(result.params) as Record<string, unknown>
    expect(params.num_expected_upload_files).toBe(3)
  })

  test('queueWebhook rejects invalid signature', async () => {
    const t = convexTest(schema, modules)
    const payload = { assembly_id: 'asm_bad' }
    const rawBody = JSON.stringify(payload)

    await expect(
      t.action(api.lib.queueWebhook, {
        payload,
        rawBody,
        signature: 'sha1:bad',
      }),
    ).rejects.toThrow('Invalid Transloadit webhook signature')
  })

  test('refreshAssembly fetches status and stores results', async () => {
    const t = convexTest(schema, modules)

    const payload = {
      assembly_id: 'asm_456',
      ok: 'ASSEMBLY_COMPLETED',
      message: 'Assembly complete',
      results: {
        resized: [
          {
            id: 'file_2',
            ssl_url: 'https://example.com/file-2.jpg',
            name: 'file-2.jpg',
            size: 54321,
            mime: 'image/jpeg',
          },
        ],
      },
    }

    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })

    vi.stubGlobal('fetch', fetchMock)

    try {
      const result = await t.action(api.lib.refreshAssembly, {
        assemblyId: 'asm_456',
        config: { authKey: 'test-key', authSecret: 'test-secret' },
      })

      expect(result.assemblyId).toBe('asm_456')
      expect(result.ok).toBe('ASSEMBLY_COMPLETED')

      const request = getRequest(fetchMock)
      const url = new URL(request.url)
      expect(url.origin).toBe('https://api2.transloadit.com')
      expect(url.searchParams.get('signature')).toBeTruthy()
      expect(url.searchParams.get('params')).toBeTruthy()
      expect(request.headers.get('Transloadit-Client')).toBe(expectedClient)

      const assembly = await t.query(api.lib.getAssemblyStatus, {
        assemblyId: 'asm_456',
      })
      expect(assembly?.ok).toBe('ASSEMBLY_COMPLETED')

      const results = await t.query(api.lib.listResults, {
        assemblyId: 'asm_456',
      })
      expect(results).toHaveLength(1)
      expect(results[0]?.stepName).toBe('resized')
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
