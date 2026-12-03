import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { requireEnv, run } from './qa/run.ts'

export function verifyProduction(
  verify: (journal: string) => void,
  cleanup: (journal: string) => void,
) {
  const journal = join(mkdtempSync(join(tmpdir(), 'convex-verification-')), 'uploads.jsonl')
  writeFileSync(journal, '', { mode: 0o600 })
  try {
    verify(journal)
  } finally {
    cleanup(journal)
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  for (const key of [
    'CONVEX_ADMIN_KEY',
    'TRANSLOADIT_KEY',
    'TRANSLOADIT_SECRET',
    'TRANSLOADIT_WORKSPACE',
    'E2E_REMOTE_CONVEX_URL',
  ])
    requireEnv(key)
  const { CONVEX_ADMIN_KEY, TRANSLOADIT_KEY, TRANSLOADIT_SECRET, ...browserEnv } = process.env
  verifyProduction(
    (journal) =>
      run('timeout', ['--foreground', '12m', 'yarn', 'verify:cloud'], {
        env: { ...browserEnv, E2E_UPLOAD_JOURNAL: journal },
      }),
    (journal) =>
      run('yarn', ['demo:cleanup', `--verification-journal=${journal}`, ...process.argv.slice(2)], {
        env: { ...process.env, CONVEX_URL: requireEnv('E2E_REMOTE_CONVEX_URL') },
      }),
  )
}
