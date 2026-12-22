// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import Uppy from '@uppy/core'
import { filterFilesToUpload } from '@uppy/core/utils'
import type { AssemblyResponse } from '@uppy/transloadit'
import { getFunctionName } from 'convex/server'
import type { ReactNode } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import { AlbumIntlProvider } from '../i18n/AlbumIntlProvider'
import WeddingUploadsClient from './WeddingUploadsClient'

let uppy: Uppy
let completed: string | null
let watched: string | undefined
let failure: 'creation' | 'transfer' | 'encoding' | 'status' | undefined
const batches: string[][] = []

vi.mock('./providers', () => ({ Providers: ({ children }: { children: ReactNode }) => children }))
vi.mock('./AlbumGate', () => ({
  CloudAlbumGate: ({ children }: { children: (guest: { name: string }) => ReactNode }) =>
    children({ name: 'Alex' }),
}))
vi.mock('./StorageGallery', () => ({ StorageGallery: () => null }))
vi.mock('next/dynamic', () => ({ default: () => () => null }))
vi.mock('./createWeddingUppy', () => ({ createWeddingUppy: () => ({ uppy, locales: {} }) }))
vi.mock('convex/react', () => ({
  useConvexAuth: () => ({ isAuthenticated: true }),
  useAction: () => vi.fn(),
  useQuery: (ref: Parameters<typeof getFunctionName>[0], args: { assemblyId?: string }) => {
    if (getFunctionName(ref) !== 'transloadit:getAssemblyStatus') return
    watched = args.assemblyId
    return watched && watched === completed ? { raw: { ok: 'ASSEMBLY_COMPLETED' } } : undefined
  },
}))

const add = (name: string) => uppy.addFile({ name, type: 'image/jpeg', data: new Blob([name]) })
const submit = (error?: typeof failure) =>
  act(async () => {
    failure = error
    fireEvent.click(screen.getByTestId('start-upload'))
  })
const success = () => screen.queryByTestId('upload-success')?.textContent
const album = () => (
  <AlbumIntlProvider initialLocale="en">
    <WeddingUploadsClient convexUrl="http://localhost" />
  </AlbumIntlProvider>
)

async function openAlbum() {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
  completed = null
  batches.length = 0
  uppy = new Uppy({ logger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() } })
  // Let Core choose the batches and compute the result. Record files eligible for Tus.
  uppy.addUploader(async (ids) => {
    if (failure === 'creation') throw new Error(failure)
    const files = filterFilesToUpload(uppy.getFilesByIds(ids))
    batches.push(files.map((file) => file.name))
    const assembly = String(batches.length)
    uppy.emit('transloadit:assembly-created', { assembly_id: assembly } as AssemblyResponse, ids)
    uppy.emit('upload-start', files)
    for (const file of files) {
      uppy.setFileState(file.id, { transloadit: { assembly } })
      const error = file.name === 'A' && failure
      if (error !== 'transfer') uppy.emit('upload-success', file, { status: 200 })
      if (error) uppy.emit('upload-error', file, new Error(error))
    }
  })
  const { rerender } = render(album())
  fireEvent.click(screen.getByTestId('open-upload'))
  await waitFor(() =>
    expect(screen.getByTestId('start-upload').hasAttribute('disabled')).toBe(false),
  )
  // The button can enable just before the effect that subscribes to Assembly events runs.
  await act(async () => {})
  add('A')
  return () => {
    completed = '1'
    rerender(album())
  }
}

afterEach(cleanup)

test.each([true, false])('retries A with new B in one batch (A fails again %s)', async (fails) => {
  await openAlbum()
  await submit('transfer')
  add('B')
  await submit(fails ? 'transfer' : undefined)
  expect(batches).toEqual([['A'], ['A', 'B']])
  if (fails) {
    expect(success()).toBeUndefined()
    expect(uppy.getFiles().map((file) => file.name)).toEqual(['A', 'B'])
  } else {
    expect(success()).toContain('2 files successfully added')
    expect(uppy.getFiles()).toHaveLength(0)
  }
})

test('transfers the photo again after encoding failed', async () => {
  await openAlbum()
  await submit('encoding')
  await submit()
  expect(batches).toEqual([['A'], ['A']])
  expect(success()).toContain('1 file successfully added')
})

test.each([true, false])('skips A once Convex confirms it (new B %s)', async (newFile) => {
  const confirmSaved = await openAlbum()
  await submit('status')
  expect(screen.getByTestId('upload-error')).toBeTruthy()
  confirmSaved()
  if (newFile) add('B')
  await submit()
  expect(batches).toEqual(newFile ? [['A'], ['B']] : [['A']])
  expect(success()).toContain(newFile ? '2 files successfully added' : '1 file successfully added')
  expect(uppy.getFiles()).toHaveLength(0)
})

test('still skips A when a retry failed before creating an Assembly', async () => {
  const confirmSaved = await openAlbum()
  await submit('status')
  await submit('creation')
  confirmSaved()
  add('B')
  await submit()
  expect(batches).toEqual([['A'], ['B']])
  expect(success()).toContain('2 files successfully added')
})

test('stops watching a finished Assembly when the next one cannot be created', async () => {
  await openAlbum()
  await submit()
  expect(watched).toBe('1')
  fireEvent.click(screen.getByTestId('open-upload'))
  add('B')
  await submit('creation')
  expect(watched).toBeUndefined()
})

test('dismisses the earlier success on submit even if the new transfer fails', async () => {
  await openAlbum()
  await submit()
  fireEvent.click(screen.getByTestId('open-upload'))
  expect(success()).toContain('1 file successfully added')
  add('A')
  await submit('transfer')
  expect(success()).toBeUndefined()
})
