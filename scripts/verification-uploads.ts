import { appendFileSync, readFileSync } from 'node:fs'

export type VerificationUpload = { uploadId: string; assemblyId?: string }
type Entry = VerificationUpload | { userId: string }

function validate(entry: Entry) {
  if ('userId' in entry) {
    if (typeof entry.userId !== 'string' || !/^[a-zA-Z0-9]+$/.test(entry.userId))
      throw new Error('Invalid verification guest')
  } else if (
    !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(entry.uploadId) ||
    (entry.assemblyId !== undefined && !/^[\da-f]{32}$/.test(entry.assemblyId))
  ) {
    throw new Error('Invalid verification upload or Assembly ID')
  }
}

export function recordVerificationUpload(path: string, entry: Entry) {
  validate(entry)
  // Reconstruct a failed runner's journal from these lines. Only identifiers are recorded.
  const line = JSON.stringify(
    'userId' in entry
      ? { userId: entry.userId }
      : { uploadId: entry.uploadId, assemblyId: entry.assemblyId },
  )
  appendFileSync(path, `${line}\n`, { flush: true })
  console.log('Verification journal', line)
}

export function readVerificationUploads(path: string) {
  const uploads = new Map<string, Set<string>>()
  const starts = new Map<string, number>()
  let userId: string | undefined
  for (const line of readFileSync(path, 'utf8').split('\n').filter(Boolean)) {
    const entry: Entry = JSON.parse(line)
    validate(entry)
    if ('userId' in entry) {
      if (userId && userId !== entry.userId)
        throw new Error('Multiple guests in verification journal')
      userId = entry.userId
      continue
    }
    if (!userId) throw new Error('Upload recorded before authenticating the verification guest')
    const assemblies = uploads.get(entry.uploadId) ?? new Set<string>()
    if (entry.assemblyId) assemblies.add(entry.assemblyId)
    else starts.set(entry.uploadId, (starts.get(entry.uploadId) ?? 0) + 1)
    uploads.set(entry.uploadId, assemblies)
  }
  const pending = new Set(
    [...starts].filter(([id, count]) => count > (uploads.get(id)?.size ?? 0)).map(([id]) => id),
  )
  return { userId, uploads, pending }
}

// Runs in the QA browser. Let its native fetch enforce CORS. Hold the response until the
// runner has durably recorded the ID, before Uppy can use it to start sending file bytes.
export function journalAssemblyCreation() {
  const nativeFetch = globalThis.fetch.bind(globalThis)
  const runner = globalThis as typeof globalThis & {
    recordVerificationAssembly: (uploadId: string, assemblyId?: string) => Promise<void>
  }
  globalThis.fetch = async (input, init) => {
    const body = init?.body
    if (
      !(body instanceof FormData) ||
      !body.has('params') ||
      !body.has('num_expected_upload_files')
    ) {
      return nativeFetch(input, init)
    }
    const {
      fields: { uploadId },
    } = JSON.parse(String(body.get('params')))
    await runner.recordVerificationAssembly(uploadId)
    const response = await nativeFetch(input, init)
    const status = await response
      .clone()
      .json()
      .catch(() => null)
    if (status?.assembly_id) await runner.recordVerificationAssembly(uploadId, status.assembly_id)
    else if (response.ok) throw new Error('Assembly creation returned no ID')
    return response
  }
}
