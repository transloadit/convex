// @vitest-environment node
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'esbuild'
import { expect, test } from 'vitest'
import { writeAppFiles } from './app-template.ts'

test('includes every local dependency needed to bundle the example backend for preview deployment', async () => {
  const projectDir = await mkdtemp(join(tmpdir(), 'convex-template-test-'))
  try {
    await writeAppFiles({ projectDir, tgzPath: '/unused-test-package.tgz' })
    const qa = JSON.parse(await readFile(join(projectDir, 'package.json'), 'utf8'))
    const demo = JSON.parse(
      await readFile(new URL('../../example/package.json', import.meta.url), 'utf8'),
    )
    expect(qa.dependencies['@transloadit/zod']).toBe(demo.dependencies['@transloadit/zod'])
    const files = await readdir(join(projectDir, 'convex'))
    await build({
      entryPoints: files
        .filter((file) => !file.endsWith('.test.ts'))
        .map((file) => join(projectDir, 'convex', file)),
      bundle: true,
      write: false,
      outdir: join(projectDir, 'build'),
      format: 'esm',
      packages: 'external',
      external: ['./_generated/*'],
      logLevel: 'silent',
    })
  } finally {
    await rm(projectDir, { recursive: true, force: true })
  }
})
