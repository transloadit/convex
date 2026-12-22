// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { filterFilesToUpload } from '@uppy/core/utils'
import { Assembly } from '@uppy/transloadit'
import { getFunctionName } from 'convex/server'
import type { ComponentProps, PropsWithChildren } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import { AlbumIntlProvider } from '../i18n/AlbumIntlProvider'
import type { CloudAlbumGate } from './AlbumGate'
import './test-dialog'
import type { WeddingUppy } from './useWeddingUppy'
import WeddingUploadsClient from './WeddingUploadsClient'

const signed = { assemblyOptions: { params: '{"auth":{"key":"test"}}' } }
const sign = vi.fn(async () => signed)
const refresh = vi.fn(async (_args: { assemblyId: string }) => ({}))
const completed: { assemblyId: string }[] = []
vi.mock('convex/react', () => ({
  useConvexAuth: () => ({ isAuthenticated: true }),
  useAction: (ref: Parameters<typeof getFunctionName>[0]) =>
    getFunctionName(ref) === 'wedding:createWeddingAssemblyOptions' ? sign : refresh,
  useQuery: (_ref: unknown, args: { status?: string }) => (args.status ? completed : undefined),
}))
vi.mock('./providers', () => ({ Providers: ({ children }: PropsWithChildren) => children }))
vi.mock('./AlbumGate', () => ({
  CloudAlbumGate: ({ children }: ComponentProps<typeof CloudAlbumGate>) =>
    children({ userId: 'guest', name: 'Alex' }, vi.fn()),
}))
vi.mock('./StorageGallery', () => ({ StorageGallery: () => null }))
vi.mock('next/dynamic', () => ({ default: () => () => null }))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  sign.mockReset()
  refresh.mockReset()
  completed.length = 0
  vi.useRealTimers()
})

async function openUploader() {
  render(
    <AlbumIntlProvider initialLocale="en">
      <WeddingUploadsClient convexUrl="https://example.invalid" />
    </AlbumIntlProvider>,
  )
  const opener = screen.getByTestId('open-upload')
  opener.focus()
  fireEvent.click(opener)
  const submit = screen.getByTestId('start-upload')
  await waitFor(() => expect(submit.hasAttribute('disabled')).toBe(false))

  // Keep the real Core and Transloadit lifecycle. Stub Assembly I/O and replace Tus transfers.
  const uppy = (window as { __uppy?: WeddingUppy }).__uppy
  const plugin = uppy?.getPlugin('Transloadit')
  const tus = uppy?.getPlugin('Tus')
  if (!uppy || !plugin || !tus) throw new Error('Uploader not initialized')
  uppy.removePlugin(tus)
  uppy.setOptions({ logger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() } })
  vi.spyOn(Assembly.prototype, 'connect').mockImplementation(() => {})
  vi.spyOn(plugin.client, 'submitError').mockResolvedValue({ error: 'ASSEMBLY_CRASHED' })
  let batch = 0
  vi.spyOn(plugin.client, 'createAssembly').mockImplementation(async () => ({
    ok: 'ASSEMBLY_UPLOADING' as const,
    assembly_id: String(++batch),
    assembly_url: 'https://example.invalid/assembly',
    tus_url: 'https://example.invalid/tus',
  }))
  const fail = { file: '', encoding: false, status: false }
  const transfers: string[] = []
  uppy.addUploader((ids) => {
    const files = filterFilesToUpload(uppy.getFilesByIds(ids))
    uppy.emit('upload-start', files)
    for (const file of files) {
      transfers.push(file.name)
      if (fail.file === file.name) {
        uppy.setFileState(file.id, { tus: { uploadUrl: 'https://example.invalid/old' } })
        uppy.emit('upload-error', file, new Error('Transfer failed'))
      } else {
        uppy.emit('upload-success', file, { status: 200 })
      }
    }
    const assembly = plugin.getAssembly()
    if (!assembly) return
    if (fail.status) return plugin.assembly?.update()
    if (fail.encoding) {
      uppy.emit('transloadit:assembly-error', assembly, new Error('Encoding failed'))
    } else {
      uppy.emit('transloadit:complete', {
        assembly_id: assembly.assembly_id,
        ok: 'ASSEMBLY_COMPLETED',
      })
    }
  })
  const add = (name: string) => uppy.addFile({ name, type: 'image/jpeg', data: new Blob([name]) })
  const upload = () => act(async () => fireEvent.click(submit))
  const selected = () => uppy.getFiles().map((file) => file.name)
  return { uppy, add, upload, selected, fail, transfers, opener, submit }
}

async function failedUpload() {
  const uploader = await openUploader()
  uploader.fail.file = 'A.jpg'
  uploader.add('A.jpg')
  await uploader.upload()
  expect(screen.getByRole('alert')).toBeTruthy()
  return uploader
}

test('keeps a failed retry when a new file succeeds and retries only the remaining file', async () => {
  const { uppy, add, fail, transfers, opener, upload, selected } = await failedUpload()

  add('B.jpg')
  refresh.mockRejectedValueOnce(new Error('Status unavailable'))
  await upload()
  expect(transfers).toEqual(['A.jpg', 'A.jpg', 'B.jpg'])
  expect(selected()).toEqual(['A.jpg'])
  expect(uppy.getFiles()[0].error).toBeTruthy()
  expect(uppy.getState().error).toBeNull()
  expect(uppy.getObjectOfFilesPerState().isUploadInProgress).toBe(false)
  expect(screen.getByRole('dialog')).toBeTruthy()
  expect(screen.getByRole('alert').textContent).toContain('Your upload could not be completed')
  expect(screen.getByRole('alert').textContent).toContain('1 file successfully added')
  expect(screen.queryByTestId('upload-success')).toBeNull()
  expect(screen.getByDisplayValue('Alex')).toBeTruthy()

  fail.file = ''
  await upload()
  expect(transfers).toEqual(['A.jpg', 'A.jpg', 'B.jpg', 'A.jpg'])
  expect(screen.getByTestId('upload-success').textContent).toContain('1 file successfully added')
  expect(uppy.getFiles()).toHaveLength(0)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(opener)
})

test('counts both successful transfers and leaves files added during completion selected', async () => {
  const { uppy, add, fail, upload, selected } = await failedUpload()

  fail.file = ''
  add('B.jpg')
  uppy.once('complete', () => add('C.jpg'))
  await upload()
  expect(screen.getByTestId('upload-success').textContent).toContain('2 files successfully added')
  expect(selected()).toEqual(['C.jpg'])
  expect(sign.mock.calls).toEqual(Array(3).fill([{ guestName: 'Alex', fileCount: 1 }]))
  expect(refresh).toHaveBeenCalledWith({ assemblyId: '2' })
  expect(refresh).toHaveBeenCalledWith({ assemblyId: '3' })
})

test('retires a file Core picks up between the retry and the next batch', async () => {
  const { uppy, add, upload, selected, transfers } = await failedUpload()
  uppy.once('upload-error', () => add('B.jpg'))
  await upload()
  expect(transfers).toEqual(['A.jpg', 'A.jpg', 'B.jpg'])
  expect(selected()).toEqual(['A.jpg'])
})

test('dismisses the previous success as soon as a new submission starts, even if it fails', async () => {
  const { add, fail, opener, upload, submit } = await openUploader()
  add('A.jpg')
  await upload()
  fireEvent.click(opener)
  expect(screen.getByTestId('upload-success')).toBeTruthy()

  fail.file = 'B.jpg'
  add('B.jpg')
  fireEvent.click(submit)
  expect(screen.queryByTestId('upload-success')).toBeNull()
  expect(await screen.findByRole('alert')).toBeTruthy()
  expect(screen.queryByTestId('upload-success')).toBeNull()
})

test('keeps every file from an abandoned Assembly, including finished transfers', async () => {
  const { add, fail, selected, transfers, upload } = await openUploader()
  fail.file = 'B.jpg'
  add('A.jpg')
  add('B.jpg')
  await upload()
  expect(selected()).toEqual(['A.jpg', 'B.jpg'])
  fail.file = ''
  await upload()
  expect(sign).toHaveBeenCalledTimes(2)
  expect(transfers).toEqual(['A.jpg', 'B.jpg', 'A.jpg', 'B.jpg'])
  expect(screen.getByTestId('upload-success').textContent).toContain('2 files successfully added')
})

test('retries the transfer after an encoding failure', async () => {
  const { add, fail, transfers, upload } = await openUploader()
  fail.encoding = true
  add('A.jpg')
  await upload()
  expect(screen.getByRole('alert')).toBeTruthy()
  fail.encoding = false
  await upload()
  expect(transfers).toEqual(['A.jpg', 'A.jpg'])
  expect(screen.getByTestId('upload-success').textContent).toContain('1 file successfully added')
})

test.each(['webhook', 'refresh'])(
  'skips a transfer confirmed by %s after the client lost Assembly status',
  async (source) => {
    const { add, fail, transfers, upload, selected } = await openUploader()
    const status = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(null, { status: 503 }))
    fail.status = true
    if (source === 'refresh')
      refresh.mockResolvedValue({ ok: 'ASSEMBLY_COMPLETED', resultCount: 1 })
    add('A.jpg')
    await upload()
    expect(status).toHaveBeenCalledOnce()
    expect(selected()).toEqual(['A.jpg'])
    if (source === 'webhook') completed.push({ assemblyId: '1' })
    fail.status = false
    await upload()
    expect(transfers).toEqual(['A.jpg'])
    expect(selected()).toEqual([])
    expect(screen.getByTestId('upload-success').textContent).toContain('1 file successfully added')
  },
)

test('refreshes an earlier completed retry until Convex has persisted the results', async () => {
  const { add, fail, upload } = await failedUpload()
  vi.useFakeTimers()
  let attempts = 0
  refresh.mockImplementation(async ({ assemblyId }) => {
    if (assemblyId === '2' && ++attempts === 1) throw new Error('Status unavailable')
    return { ok: 'ASSEMBLY_COMPLETED', resultCount: 1 }
  })
  fail.file = ''
  add('B.jpg')
  await upload()
  await act(() => vi.advanceTimersByTimeAsync(16_000))
  expect(attempts).toBe(2)
})

test('keeps only the unsigned batch after a successful retry and reports the signing error', async () => {
  const { add, fail, selected, upload } = await failedUpload()
  fail.file = ''
  add('B.jpg')
  sign.mockResolvedValueOnce(signed).mockRejectedValueOnce(new Error('UPLOAD_LIMIT'))
  await upload()
  expect(screen.getByRole('alert').textContent).toContain('reached the upload limit')
  expect(selected()).toEqual(['B.jpg'])
  await upload()
  expect(screen.getByTestId('upload-success').textContent).toContain('1 file successfully added')
})

test('discards the previous Tus URL and can retry again after signing fails', async () => {
  const { uppy, fail, transfers, upload } = await failedUpload()
  expect(uppy.getFiles()[0].tus?.uploadUrl).toBeUndefined()
  fail.file = ''
  sign.mockRejectedValueOnce(new Error('UPLOAD_LIMIT'))
  await upload()
  expect(screen.getByRole('alert').textContent).toContain('reached the upload limit')
  expect(uppy.getState().allowNewUpload).toBe(true)
  await upload()
  expect(transfers).toEqual(['A.jpg', 'A.jpg'])
  expect(screen.getByTestId('upload-success').textContent).toContain('1 file successfully added')
})
