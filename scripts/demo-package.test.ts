// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { getPackages } from '@manypkg/get-packages'
import { anyApi } from 'convex/server'
import { convexTest } from 'convex-test'
import { build } from 'esbuild'
import { expect, test } from 'vitest'

test('the wedding app resolves the installed package at its pinned version', () => {
  const manifest = JSON.parse(readFileSync('example/package.json', 'utf8'))
  expect(
    execFileSync(process.execPath, ['scripts/check-demo-package.ts'], { encoding: 'utf8' }),
  ).toContain(
    `Wedding demo resolves installed @transloadit/convex@${manifest.dependencies['@transloadit/convex']}`,
  )
})

test('Changesets still discovers the root library as a releaseable package', async () => {
  // This is the discovery API Changesets uses before constructing its release plan.
  const { packages } = await getPackages(process.cwd())
  expect(
    packages.filter((pkg) => !pkg.packageJson.private).map((pkg) => pkg.packageJson.name),
  ).toEqual(['@transloadit/convex'])
  // A future library release must not move the demo to an unpublished registry version.
  const config = JSON.parse(readFileSync('.changeset/config.json', 'utf8'))
  expect(config.bumpVersionsWithWorkspaceProtocolOnly).toBe(true)
})

test('the hosted backend bundles the installed component without a repository-source alias', async () => {
  const result = await build({
    entryPoints: ['example/convex/convex.config.ts', 'example/convex/media.ts'],
    bundle: true,
    write: false,
    outdir: 'unused-test-output',
    format: 'esm',
    platform: 'browser',
    conditions: ['@convex-dev/component-source'],
    external: ['./_generated/*'],
    metafile: true,
    logLevel: 'silent',
  })
  const paths = Object.keys(result.metafile.inputs)
  expect(paths.some((path) => path.includes('node_modules/@transloadit/convex/'))).toBe(true)
  expect(paths.some((path) => path.startsWith('src/'))).toBe(false)
})

test('the installed demo component retires an Assembly and rejects a late status update', async () => {
  // The version-scoped Yarn backport can be dropped when the demo installs the release
  // containing retireAssembly. Exercise the same entry point Convex deploy resolves.
  const resolver = createRequire(new URL('../example/package.json', import.meta.url))
  const config = pathToFileURL(resolver.resolve('@transloadit/convex/convex.config'))
  await import(config.href)
  const load = (file: string) => import(new URL(file, config).href)
  const t = convexTest((await load('schema.js')).default, {
    './_generated/server.js': () => load('_generated/server.js'),
    './lib.js': () => load('lib.js'),
  })
  const assemblyId = 'installed-assembly'
  await t.mutation(anyApi.lib.retireAssembly, { assemblyId, album: 'demo', uploadId: 'owned' })
  await t.mutation(anyApi.lib.upsertAssembly, { assemblyId })
  expect(await t.query(anyApi.lib.getAssemblyStatus, { assemblyId })).toBeNull()
})
