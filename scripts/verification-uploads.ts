import { appendFileSync, readFileSync } from 'node:fs'
import type { Route } from '@playwright/test'

export type VerificationUpload = { uploadId: string; assemblyId?: string }

function validate({ uploadId, assemblyId }: VerificationUpload) {
  if (
    !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(uploadId) ||
    (assemblyId !== undefined && !/^[\da-f]{32}$/.test(assemblyId))
  ) {
    throw new Error('Invalid verification upload or Assembly ID')
  }
}

// Persist before forwarding the create request, then before letting Uppy send any file bytes.
// The journal contains only IDs, never the signed options or Assembly response.
export function recordVerificationUpload(path: string, entry: VerificationUpload) {
  validate(entry)
  appendFileSync(path, `${JSON.stringify(entry)}\n`, { flush: true })
}

export function readVerificationUploads(path: string) {
  const uploads = new Map<string, Set<string>>()
  for (const line of readFileSync(path, 'utf8').split('\n').filter(Boolean)) {
    const entry: VerificationUpload = JSON.parse(line)
    validate(entry)
    const assemblies = uploads.get(entry.uploadId) ?? new Set<string>()
    if (entry.assemblyId) assemblies.add(entry.assemblyId)
    uploads.set(entry.uploadId, assemblies)
  }
  return uploads
}

export async function journalAssemblyCreation(route: Route, journal: string) {
  const request = route.request()
  if (request.method() !== 'POST') return route.fallback()
  const body = new Response(request.postData(), { headers: request.headers() })
  const params = JSON.parse(String((await body.formData()).get('params')))
  const uploadId = params.fields.uploadId
  recordVerificationUpload(journal, { uploadId })
  const response = await route.fetch({ maxRedirects: 0 })
  if (response.ok()) {
    const { assembly_id: assemblyId } = await response.json()
    if (!assemblyId) throw new Error('Assembly creation returned no ID')
    recordVerificationUpload(journal, { uploadId, assemblyId })
  }
  await route.fulfill({ response })
}
