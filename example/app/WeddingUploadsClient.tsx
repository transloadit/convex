'use client'

import type { AssemblyResponse as UppyAssembly } from '@uppy/transloadit'
import { useAction, useConvexAuth, useQuery } from 'convex/react'
import { makeFunctionReference } from 'convex/server'
import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getGuestName, isValidGuestName } from '../lib/guest-name'
import {
  ASSEMBLY_STATUS_COMPLETED,
  type AssemblyOptions,
  type AssemblyResponse,
  type AssemblyResultResponse,
  getAssemblyStage,
  isAssemblyTerminal,
  parseAssemblyStatus,
  pollAssembly,
} from '../lib/transloadit'
import { getUploadErrorCode, type UploadErrorCode } from '../lib/upload-errors'
import { CloudAlbumGate } from './AlbumGate'
import { Providers } from './providers'
import { StorageGallery } from './StorageGallery'
import {
  shouldAdvanceStage,
  type UploadStage,
  useAssemblyEvents,
  useWeddingUppy,
} from './useWeddingUppy'
import { type Toast, type UploadSuccess, WeddingLayout } from './WeddingLayout'

type WeddingAssemblyOptionsResponse = {
  assemblyOptions: AssemblyOptions
  params?: Record<string, unknown>
}

const useUploadToasts = (
  assemblies: AssemblyResponse[] | undefined,
  seen: RefObject<Set<string>>,
) => {
  const [toasts, setToasts] = useState<Toast[]>([])
  const initialized = useRef(false)
  const timers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())

  useEffect(() => {
    return () => {
      for (const timer of timers.current.values()) {
        clearTimeout(timer)
      }
      timers.current.clear()
    }
  }, [])

  useEffect(() => {
    if (!assemblies) return
    const announce = initialized.current
    initialized.current = true
    const next = [...assemblies].reverse()
    next.forEach((assembly) => {
      const id = assembly.assemblyId
      if (seen.current.has(id)) return
      seen.current.add(id)
      if (!announce) return
      const fields = assembly.fields ?? {}
      const guestName = getGuestName(fields.guestName)
      const fileCount = typeof fields.fileCount === 'number' ? fields.fileCount : undefined
      setToasts((prev) => [...prev, { id, guestName, fileCount }])
      const timer = setTimeout(() => {
        setToasts((prev) => prev.filter((toast) => toast.id !== id))
        timers.current.delete(id)
      }, 6000)
      timers.current.set(id, timer)
    })
  }, [assemblies, seen])

  return toasts
}

type WeddingAssemblyArgs = {
  fileCount: number
  guestName: string
}

const createWeddingAssemblyOptionsRef = makeFunctionReference<
  'action',
  WeddingAssemblyArgs,
  WeddingAssemblyOptionsResponse
>('wedding:createWeddingAssemblyOptions')
const listAssembliesRef = makeFunctionReference<
  'query',
  { status?: string; limit?: number },
  AssemblyResponse[]
>('transloadit:listAssemblies')
const listResultsRef = makeFunctionReference<
  'query',
  { assemblyId: string; stepName?: string; limit?: number },
  AssemblyResultResponse[]
>('transloadit:listResults')
const getAssemblyStatusRef = makeFunctionReference<
  'query',
  { assemblyId: string },
  AssemblyResponse | null
>('transloadit:getAssemblyStatus')
const refreshAssemblyRef = makeFunctionReference<
  'action',
  { assemblyId: string },
  { assemblyId: string; resultCount: number; ok?: string; status?: string }
>('transloadit:refreshAssembly')

const CloudWeddingUploads = ({
  initialName,
  onLeave,
}: {
  initialName: string
  onLeave: () => void
}) => {
  const [assemblyParams, setAssemblyParams] = useState<Record<string, unknown> | null>(null)
  const [assemblyId, setAssemblyId] = useState<string | null>(null)
  const [error, setError] = useState<UploadErrorCode | null>(null)
  const [stage, setStage] = useState<UploadStage>('idle')
  const [guestName, setGuestName] = useState(initialName)
  const [uploadSuccess, setUploadSuccess] = useState<UploadSuccess | null>(null)
  const [isUploading, setIsUploading] = useState(false)
  const [uploadRequested, setUploadRequested] = useState(false)
  const { isAuthenticated, isLoading } = useConvexAuth()
  const seenAssemblies = useRef(new Set<string>())
  const pendingResults = useRef(new Set<string>())
  const persisted = useRef(new Set<string>())
  const fileCountRef = useRef(0)
  const createAssemblyOptions = useAction(createWeddingAssemblyOptionsRef)
  const refreshAssembly = useAction(refreshAssemblyRef)
  const getAssemblyOptions = useCallback(async () => {
    if (!isAuthenticated) {
      throw new Error('AUTH_REQUIRED')
    }
    const resolved = await createAssemblyOptions({
      fileCount: fileCountRef.current,
      guestName: guestName.trim(),
    })
    setAssemblyParams(resolved.params ?? null)
    return resolved.assemblyOptions
  }, [createAssemblyOptions, guestName, isAuthenticated])
  const { uppy, failed: uploaderFailed } = useWeddingUppy(getAssemblyOptions, uploadRequested)
  const status = useQuery(getAssemblyStatusRef, assemblyId ? { assemblyId } : 'skip')
  const results = useQuery(listResultsRef, assemblyId ? { assemblyId } : 'skip')
  const assemblies = useQuery(listAssembliesRef, {
    status: ASSEMBLY_STATUS_COMPLETED,
    limit: 12,
  })
  const toasts = useUploadToasts(assemblies, seenAssemblies)

  const parsedStatus = useMemo(() => {
    const candidate =
      status && typeof status === 'object' ? ((status as { raw?: unknown }).raw ?? status) : status
    return parseAssemblyStatus(candidate)
  }, [status])

  const trackAssembly = useCallback((id: string) => {
    seenAssemblies.current.add(id)
    setAssemblyId(id)
  }, [])
  useAssemblyEvents(uppy, trackAssembly, setStage)

  useEffect(() => {
    const nextStage = getAssemblyStage(parsedStatus)
    if (!nextStage) return
    if (shouldAdvanceStage(stage, nextStage)) {
      setStage(nextStage)
    }
  }, [parsedStatus, stage])

  const needsPolling =
    !parsedStatus || !isAssemblyTerminal(parsedStatus) || (results ?? []).length === 0
  useEffect(() => {
    // Keep refreshing completed retries when the live status query moves to a new batch.
    const pending = pendingResults.current
    if (assemblyId && !needsPolling) pending.delete(assemblyId)
    const ids = new Set(pending)
    if (assemblyId && needsPolling) ids.add(assemblyId)
    if (!ids.size) return
    let active = true
    const controller = pollAssembly({
      intervalMs: 8000,
      refresh: async () => {
        await Promise.all(
          Array.from(ids, async (id) => {
            const { ok, resultCount } = await refreshAssembly({ assemblyId: id })
            if (ok === ASSEMBLY_STATUS_COMPLETED && resultCount > 0) {
              persisted.current.add(id)
              ids.delete(id)
              pending.delete(id)
            }
          }),
        )
        if (!ids.size) controller.stop()
        if (active) setError((current) => (current === 'STATUS_FAILED' ? null : current))
      },
      onError: () => {
        if (active) setError((current) => current ?? 'STATUS_FAILED')
      },
    })
    return () => {
      active = false
      controller.stop()
    }
  }, [assemblyId, needsPolling, refreshAssembly])

  const statusOk = parsedStatus && typeof parsedStatus.ok === 'string' ? parsedStatus.ok : 'pending'

  const startUpload = async () => {
    if (!uppy || isUploading) return
    setError(null)
    setUploadSuccess(null)
    if (!isValidGuestName(guestName)) {
      setError('NAME_REQUIRED')
      setStage('error')
      return
    }
    setStage('creating')
    const files = uppy.getFiles()
    if (!files.length) {
      setError('FILES_REQUIRED')
      setStage('error')
      return
    }
    if (!isAuthenticated) {
      setError('AUTH_REQUIRED')
      setStage('error')
      return
    }

    setIsUploading(true)
    setAssemblyId(null)

    // A status request can fail after transfer. Convex may have confirmed it since.
    const completedAssemblies = new Set<string>()
    const confirmed = new Set(persisted.current)
    for (const assembly of assemblies ?? []) confirmed.add(assembly.assemblyId)
    if (assemblyId && statusOk === ASSEMBLY_STATUS_COMPLETED) confirmed.add(assemblyId)
    const recovered: string[] = []
    for (const file of files) {
      const id = file.transloadit?.assembly
      if (id && confirmed.has(id)) {
        completedAssemblies.add(id)
        recovered.push(file.id)
      }
    }
    if (recovered.length) uppy.removeFiles(recovered)

    // Core runs retries and new files in separate batches and returns only the last result.
    const submitted = new Set<string>()
    const startBatch = (_id: string, files: { id: string }[]) => {
      for (const file of files) submitted.add(file.id)
      fileCountRef.current = files.length
    }
    // With waitForEncoding enabled, completion arrives before the upload promise settles.
    const onComplete = ({ assembly_id: id, ok, error }: UppyAssembly) => {
      if (id && ok === ASSEMBLY_STATUS_COMPLETED && !error) {
        completedAssemblies.add(id)
        if (!persisted.current.has(id)) pendingResults.current.add(id)
      }
    }
    uppy.on('upload', startBatch)
    uppy.on('transloadit:complete', onComplete)
    let failure: UploadErrorCode | null = null
    try {
      if (uppy.getFiles().length) await uppy.upload()
    } catch (err) {
      failure = getUploadErrorCode(err)
    } finally {
      uppy.off('upload', startBatch)
      uppy.off('transloadit:complete', onComplete)
      setIsUploading(false)
    }

    // A later batch can reject after an earlier one already reached the album.
    const completed: string[] = []
    const unconfirmed = []
    for (const id of submitted) {
      const file = uppy.getFile(id)
      if (!file?.progress.uploadComplete) continue
      if (file.transloadit && !completedAssemblies.has(file.transloadit.assembly)) {
        unconfirmed.push(file)
      } else if (!file.error) {
        completed.push(id)
      }
    }
    if (completed.length) uppy.removeFiles(completed)
    const count = completed.length + recovered.length
    const partial = !count || completed.length !== submitted.size || !!failure
    if (count) setUploadSuccess({ assemblyIds: [...completedAssemblies], count, partial })
    if (partial) {
      // Reset stale Tus URLs and keep siblings from an abandoned Assembly together for retry.
      uppy.resetProgress()
      for (const file of unconfirmed) {
        uppy.setFileState(file.id, {
          transloadit: file.transloadit,
          error: file.error || uppy.i18n('failedToUpload', { file: file.name }),
        })
      }
      setError(failure ?? 'UPLOAD_FAILED')
      setStage('error')
      return
    }
    setError(null)
    setStage('complete')
  }

  return (
    <WeddingLayout
      uppy={uppy}
      onUploadRequest={() => setUploadRequested(true)}
      uploaderFailed={uploaderFailed}
      guestName={guestName}
      onGuestNameChange={setGuestName}
      onLeave={onLeave}
      isUploading={isUploading}
      onUpload={() => void startUpload()}
      error={error}
      assemblyId={assemblyId}
      assemblyParams={assemblyParams}
      status={statusOk}
      stage={stage}
      uploadSuccess={uploadSuccess}
      toasts={toasts}
      authState={isLoading ? 'loading' : isAuthenticated ? 'authenticated' : 'guest'}
    >
      <StorageGallery />
    </WeddingLayout>
  )
}

export default function WeddingUploadsClient({ convexUrl }: { convexUrl: string }) {
  return (
    <Providers convexUrl={convexUrl}>
      <CloudAlbumGate>
        {(guest, onLeave) => (
          <CloudWeddingUploads key={guest.userId} initialName={guest.name} onLeave={onLeave} />
        )}
      </CloudAlbumGate>
    </Providers>
  )
}
