/**
 * Which public Transloadit API operations can this package reach? Lists its public surface by
 * reflection, runs every action against a fake `fetch`, matches the requests it really sends with
 * the OpenAPI document, and compares the result with baseline.txt. Run it with `yarn api-coverage`; it is
 * not part of `yarn test`, because without TRANSLOADIT_OPENAPI it downloads the document.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import type { FunctionReference } from 'convex/server'
import { anyApi, componentsGeneric } from 'convex/server'
import { convexTest } from 'convex-test'
import { expect, test, vi } from 'vitest'
import * as clientModule from '../../src/client/index.ts'
import type { RunActionCtx } from '../../src/client/types.ts'
import { signTransloaditParams } from '../../src/component/apiUtils.ts'
import schema from '../../src/component/schema.ts'
import { modules } from '../../src/test/index.ts'

type Action = FunctionReference<'action', 'internal'>
type Run = (ctx: RunActionCtx) => unknown
type Operation = { id: string; method: string; path: string }

const DOCUMENT_URL = 'https://api2.transloadit.com/openapi.json'
const RESUMABLE = '/resumable/files'
const baselineUrl = new URL('./baseline.txt', import.meta.url)
const config = { authKey: 'fake-key', authSecret: 'fake-secret' }
const assembly = { assembly_id: 'sample-assembly', ok: 'ASSEMBLY_COMPLETED' }
const rawBody = JSON.stringify(assembly)
const signature = await signTransloaditParams(rawBody, config.authSecret)
const webhook = { payload: assembly, rawBody, signature }

// Only Convex actions can use the network. Each one is reachable through the client class, through
// `client.api()` and as a component function; its sample arguments run through all three.
const samples: Record<string, Record<string, unknown>> = {
  createAssembly: { templateId: 'sample-template' },
  createAssemblyOptions: { templateId: 'sample-template' },
  handleWebhook: webhook,
  queueWebhook: webhook,
  refreshAssembly: { assemblyId: assembly.assembly_id },
}

// Everything else on the public surface, by the reason it sends no request.
const sendsNoRequest: Record<string, string[]> = {
  'Convex query or mutation on the component tables; the Convex runtime gives those no fetch': [
    ...['adoptStoredAssetsForDeletion', 'completeStoredAssetDeletion', 'failStoredAssetDeletion'],
    ...['getAssemblyStatus', 'getStoredAsset', 'getStoredMedia', 'listAlbumResults'],
    ...['listAssemblies', 'listResults', 'listStoredAssetDeletions', 'listStoredAssets'],
    ...['listStoredAssetsForAssembly', 'listStoredMedia', 'previewStoredAssetExpiry'],
    ...['requestStoredAssetDeletion', 'storeAssemblyMetadata'],
  ].flatMap((name) => [`client.${name}`, `component.lib.${name}`]),
  'The same, without a client method': [
    ...['component.lib.purgeAlbum', 'component.lib.retireAssembly', 'api.getAssemblyStatus'],
    ...['api.listAlbumResults', 'api.listAssemblies', 'api.listResults', 'api.purgeAlbum'],
    'api.storeAssemblyMetadata',
  ],
  'Plain value; `storage` is a TypeScript-private getter': [
    ...['client.component', 'client.config', 'client.storage'],
  ],
  'Constructs or returns the surface that is checked here': [
    ...['client.api', 'export.Transloadit', 'export.TransloaditClient', 'static.create'],
    ...['export.createTransloadit', 'export.makeTransloaditAPI'],
  ],
  'Parses, verifies or selects data it is given': [
    ...['buildWebhookQueueArgs', 'getAssemblyStage', 'getResultOriginalKey', 'getResultUrl'],
    ...['isAssemblyBusy', 'isAssemblyBusyStatus', 'isAssemblyCompletedStatus'],
    ...['isAssemblyErrorStatus', 'isAssemblyOkStatus', 'isAssemblySysError', 'isAssemblyTerminal'],
    ...['isAssemblyTerminalError', 'isAssemblyTerminalOk', 'isAssemblyTerminalOkStatus'],
    ...['isAssemblyUploadingStatus', 'normalizeAssemblyUploadUrls', 'parseAssemblyFields'],
    ...['parseAssemblyResults', 'parseAssemblyStatus', 'parseAssemblyUrls', 'selectStoredAssets'],
    ...['parseAndVerifyTransloaditWebhook', 'parseTransloaditWebhook'],
  ].map((name) => `export.${name}`),
  'Only calls the callback or action it is given': [
    ...['export.handleWebhookRequest', 'export.pollAssembly'],
  ],
}

const component = componentsGeneric().transloadit as unknown as clientModule.TransloaditComponent
const client = new clientModule.Transloadit(component, config)
const api = client.api()

/** Every public member, and whether Convex registered it as an action. */
async function listSurface(): Promise<Map<string, boolean>> {
  const surface = new Map<string, boolean>()
  const isAction = (value: unknown) => (value as { isAction?: boolean }).isAction === true
  // Include accessors and values, not only functions: `client.templates.list()` starts as one.
  for (let target: object = client; target !== Object.prototype; ) {
    for (const name of Object.getOwnPropertyNames(target)) {
      if (name !== 'constructor') surface.set(`client.${name}`, false)
    }
    target = Object.getPrototypeOf(target)
  }
  for (let target: object = clientModule.Transloadit; target !== Function.prototype; ) {
    for (const name of Object.getOwnPropertyNames(target)) {
      if (!['length', 'name', 'prototype'].includes(name)) surface.set(`static.${name}`, false)
    }
    target = Object.getPrototypeOf(target)
  }
  for (const [name, value] of Object.entries(api)) surface.set(`api.${name}`, isAction(value))
  for (const [name, value] of Object.entries(clientModule)) {
    if (typeof value === 'function') surface.set(`export.${name}`, false)
  }
  for (const [path, load] of Object.entries(modules)) {
    // Codegen output only holds open-ended proxies.
    if (/_generated|\.test\./.test(path)) continue
    const file = path.replace(/^.*\/component\/(.*)\.ts$/, '$1')
    for (const [name, value] of Object.entries((await load()) as object)) {
      if (value?.isPublic) surface.set(`component.${file}.${name}`, isAction(value))
    }
  }
  return surface
}

/** Runs one sample in a real (in-memory) Convex runtime and returns the requests it sent. */
async function record(run: Run): Promise<string[]> {
  const requests: string[] = []
  const realFetch = globalThis.fetch
  vi.useFakeTimers()
  globalThis.fetch = async (input, init) => {
    const { method, url } = new Request(input, init)
    const { origin, pathname } = new URL(url)
    requests.push(`${method} ${origin === new URL(DOCUMENT_URL).origin ? '' : origin}${pathname}`)
    return Response.json(assembly)
  }
  try {
    const t = convexTest({
      modules: {
        './app.ts': async () => api,
        './_generated/server.ts': () => import('convex/server'),
      },
    })
    t.registerComponent('transloadit', schema, modules)
    await t.action(async (ctx) => run(ctx as unknown as RunActionCtx))
    // queueWebhook continues in a scheduled function. This gives up after 100 rounds.
    await t.finishAllScheduledFunctions(vi.runAllTimers)
  } finally {
    globalThis.fetch = realFetch
    vi.useRealTimers()
  }
  return requests
}

function sampleCalls(): Map<string, Run> {
  const calls = new Map<string, Run>()
  for (const [name, args] of Object.entries(samples)) {
    // refreshAssembly is the one client method that takes its Assembly ID as a bare argument.
    const input = name === 'refreshAssembly' ? args.assemblyId : args
    calls.set(`client.${name}`, (ctx) =>
      Reflect.apply(Reflect.get(client, name), client, [ctx, input]),
    )
    calls.set(`api.${name}`, (ctx) => ctx.runAction(anyApi.app[name], args))
    const reference = Reflect.get(component.lib, name) as Action
    const credentials = name.endsWith('Webhook') ? { authSecret: config.authSecret } : config
    calls.set(`component.lib.${name}`, (ctx) =>
      ctx.runAction(reference, { ...args, config: credentials }),
    )
  }
  return calls
}

async function loadOperations(): Promise<Operation[]> {
  const file = process.env.TRANSLOADIT_OPENAPI
  let text: string
  if (file) {
    text = readFileSync(file, 'utf8')
  } else {
    const response = await fetch(DOCUMENT_URL, { signal: AbortSignal.timeout(20_000) })
    if (!response.ok) throw new Error(`HTTP ${response.status} for ${DOCUMENT_URL}`)
    text = await response.text()
  }
  const paths: Record<string, Record<string, { operationId?: string }>> = JSON.parse(text).paths
  return Object.entries(paths).flatMap(([path, item]) => {
    if ('$ref' in item) throw new Error(`Unsupported OpenAPI path item: ${path} is a $ref`)
    if (path.split('/').some((part) => /[{}]/.test(part) && !/^\{[^{}]+\}$/.test(part))) {
      throw new Error(`Unsupported OpenAPI path: ${path} mixes text and a parameter in one segment`)
    }
    return Object.entries(item)
      .filter(([method]) => /^(get|put|post|delete|options|head|patch|trace)$/.test(method))
      .map(([key, { operationId }]) => {
        const method = key.toUpperCase()
        return { id: operationId ?? `${method} ${path}`, method, path }
      })
  })
}

/** The path decides first, and a literal segment beats a template; only then the method. */
function findOperation(operations: Operation[], request: string): Operation | undefined {
  const [method, path = ''] = request.split(' ')
  const actual = path.split('/')
  const parameters = (template: string) => template.split('{').length
  const [best] = operations
    .map((operation) => operation.path)
    .filter((template) => {
      const expected = template.split('/')
      return (
        expected.length === actual.length &&
        expected.every((part, i) => (/^\{.+\}$/.test(part) ? actual[i] : part === actual[i]))
      )
    })
    .sort((a, b) => parameters(a) - parameters(b))
  return operations.find((operation) => operation.path === best && operation.method === method)
}

test('public API coverage matches the baseline', async () => {
  const problems: string[] = []
  const operations = await loadOperations()
  const surface = await listSurface()
  const calls = sampleCalls()
  const offline = new Set(Object.values(sendsNoRequest).flat())

  for (const [name, isAction] of surface) {
    if (calls.has(name) === offline.has(name)) {
      problems.push(`${name}: needs either a sample or a sendsNoRequest entry`)
    } else if (isAction && offline.has(name)) {
      problems.push(`${name}: is a Convex action, so it needs a sample`)
    }
  }
  for (const name of [...calls.keys(), ...offline]) {
    if (!surface.has(name)) problems.push(`${name}: is listed here but no longer public`)
  }

  const reached = new Map<string, Set<string>>()
  const outside = new Set<string>()
  for (const [name, run] of calls) {
    if (!surface.has(name)) continue
    for (const request of await record(run)) {
      const operation = findOperation(operations, request)
      if (operation) reached.set(operation.id, (reached.get(operation.id) ?? new Set()).add(name))
      else outside.add(`outside ${request}`)
    }
  }

  const lines = operations.map(({ id, path }) => {
    const methods = [...(reached.get(id) ?? [])].sort().join(', ')
    // This package sends no uploads: the app's Uppy does, through @uppy/tus and tus-js-client.
    if (path === RESUMABLE || path.startsWith(`${RESUMABLE}/`)) {
      return `resumable ${id}: ${methods || 'not sent by this package'}`
    }
    return methods ? `supported ${id}: ${methods}` : `missing ${id}`
  })
  const actual = [...lines, ...outside].sort()
  const count = (kind: string) => actual.filter((line) => line.startsWith(`${kind} `)).length
  console.log(`${actual.join('\n')}\n
Supported: ${count('supported')} of ${count('supported') + count('missing')}, \
outside the document: ${count('outside')}, resumable (not counted): ${count('resumable')}`)

  if (process.env.API_COVERAGE_UPDATE === '1') {
    expect(problems, 'Fix these first; the baseline was not changed').toEqual([])
    writeFileSync(baselineUrl, `${actual.join('\n')}\n`)
  } else {
    const baseline = readFileSync(baselineUrl, 'utf8').split(/\r?\n/).filter(Boolean)
    for (const line of actual) {
      if (!baseline.includes(line)) problems.push(`baseline: add the line "${line}"`)
    }
    for (const line of baseline) {
      if (!actual.includes(line)) problems.push(`baseline: remove the line "${line}"`)
    }
  }

  expect(problems, 'After reviewing baseline changes, run `yarn api-coverage:update`').toEqual([])
}, 30_000)
