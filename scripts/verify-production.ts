import { appendFileSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { requireEnv, run } from './qa/run.ts'

export function verifyProduction(
  verify: (journal: string) => void,
  cleanup: (journal: string) => void,
) {
  const directory = mkdtempSync(join(tmpdir(), 'convex-verification-'))
  const journal = join(directory, 'uploads.jsonl')
  writeFileSync(journal, '', { mode: 0o600 })
  const errors: unknown[] = []
  try {
    verify(journal)
  } catch (error) {
    errors.push(error)
  }
  try {
    // A timed-out browser worker cannot append or start another upload once its journal
    // directory has moved. The cleanup snapshot stays available for retries on failure.
    const closedDirectory = `${directory}-closed`
    renameSync(directory, closedDirectory)
    cleanup(join(closedDirectory, 'uploads.jsonl'))
    rmSync(closedDirectory, { recursive: true })
  } catch (error) {
    errors.push(error)
  }
  if (errors.length === 1) throw errors[0]
  if (errors.length)
    throw new AggregateError(errors, 'Production verification and cleanup both failed')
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
    (journal) => {
      if (process.env.GITHUB_OUTPUT)
        appendFileSync(process.env.GITHUB_OUTPUT, `journal=${journal}\n`)
      run('timeout', ['--kill-after=15s', '12m', 'yarn', 'verify:cloud'], {
        env: { ...browserEnv, E2E_UPLOAD_JOURNAL: journal },
      })
    },
    (journal) => {
      if (process.env.GITHUB_OUTPUT)
        appendFileSync(process.env.GITHUB_OUTPUT, `journal=${journal}\n`)
      run('yarn', ['demo:cleanup', `--verification-journal=${journal}`, ...process.argv.slice(2)], {
        env: { ...process.env, CONVEX_URL: requireEnv('E2E_REMOTE_CONVEX_URL') },
      })
    },
  )
}
