// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import Uppy from '@uppy/core'
import type { ComponentProps, PropsWithChildren } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import { AlbumIntlProvider } from '../i18n/AlbumIntlProvider'
import type { CloudAlbumGate } from './AlbumGate'
import WeddingUploadsClient from './WeddingUploadsClient'

vi.mock('convex/react', () => ({
  useConvexAuth: () => ({ isAuthenticated: true }),
  useAction: () => vi.fn(),
  useQuery: () => undefined,
}))
vi.mock('./providers', () => ({ Providers: ({ children }: PropsWithChildren) => children }))
vi.mock('./AlbumGate', () => ({
  CloudAlbumGate: ({ children }: ComponentProps<typeof CloudAlbumGate>) =>
    children({ userId: 'guest', name: 'Alex' }, vi.fn()),
}))
vi.mock('./StorageGallery', () => ({ StorageGallery: () => null }))
vi.mock('next/dynamic', () => ({ default: () => () => null }))
vi.mock('./createWeddingUppy', () => ({ createWeddingUppy: () => ({ uppy, locales: {} }) }))

HTMLDialogElement.prototype.showModal = function () {
  this.open = true
}
HTMLDialogElement.prototype.close = function () {
  this.open = false
}
afterEach(cleanup)

let uppy: Uppy

async function openUploader() {
  uppy = new Uppy({ logger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() } })
  const transfers: string[] = []
  const failures = new Set<string>()
  uppy.addUploader((ids) => {
    const files = uppy.getFilesByIds(ids)
    uppy.emit('upload-start', files)
    for (const file of files) {
      transfers.push(file.name)
      if (failures.has(file.name)) uppy.emit('upload-error', file, new Error('Transfer failed'))
      else uppy.emit('upload-success', file, { status: 200 })
    }
  })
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
  return { failures, transfers, opener, submit }
}

const add = (name: string) => uppy.addFile({ name, type: 'image/jpeg', data: new Blob([name]) })

test('keeps a failed retry when a new file succeeds and retries only the remaining file', async () => {
  const { failures, transfers, opener, submit } = await openUploader()
  failures.add('A.jpg')
  const a = add('A.jpg')
  await act(async () => fireEvent.click(submit))
  expect(screen.getByRole('alert')).toBeTruthy()

  add('B.jpg')
  await act(async () => fireEvent.click(submit))
  expect(transfers).toEqual(['A.jpg', 'A.jpg', 'B.jpg'])
  expect(uppy.getFiles().map((file) => file.id)).toEqual([a])
  expect(uppy.getObjectOfFilesPerState().isAllErrored).toBe(true)
  expect(screen.getByRole('dialog')).toBeTruthy()
  expect(screen.getByRole('alert')).toBeTruthy()
  expect(screen.queryByTestId('upload-success')).toBeNull()
  expect(screen.getByDisplayValue('Alex')).toBeTruthy()

  failures.clear()
  await act(async () => fireEvent.click(submit))
  expect(transfers).toEqual(['A.jpg', 'A.jpg', 'B.jpg', 'A.jpg'])
  expect(screen.getByTestId('upload-success').textContent).toContain('1 file successfully added')
  expect(uppy.getFiles()).toHaveLength(0)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(opener)
})

test('counts both successful transfers and leaves files added during completion selected', async () => {
  const { failures, submit } = await openUploader()
  failures.add('A.jpg')
  add('A.jpg')
  await act(async () => fireEvent.click(submit))

  failures.clear()
  add('B.jpg')
  uppy.once('complete', () => add('C.jpg'))
  await act(async () => fireEvent.click(submit))
  expect(screen.getByTestId('upload-success').textContent).toContain('2 files successfully added')
  expect(uppy.getFiles().map((file) => file.name)).toEqual(['C.jpg'])
})

test('dismisses the previous success as soon as a new submission starts, even if it fails', async () => {
  const { failures, opener, submit } = await openUploader()
  add('A.jpg')
  await act(async () => fireEvent.click(submit))
  fireEvent.click(opener)
  expect(screen.getByTestId('upload-success')).toBeTruthy()

  failures.add('B.jpg')
  add('B.jpg')
  fireEvent.click(submit)
  expect(screen.queryByTestId('upload-success')).toBeNull()
  expect(await screen.findByRole('alert')).toBeTruthy()
  expect(screen.queryByTestId('upload-success')).toBeNull()
})
