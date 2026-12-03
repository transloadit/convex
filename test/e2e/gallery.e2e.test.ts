import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { type Browser, expect as browserExpect, chromium, type Page } from '@playwright/test'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { startGalleryFixture } from './support/gallery-server.ts'

let fixture: Awaited<ReturnType<typeof startGalleryFixture>>
let browser: Browser
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })
function browserErrors(page: Page) {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  page.on('response', (response) => {
    if (response.status() >= 400)
      errors.push(`HTTP ${response.status()} ${new URL(response.url()).pathname}`)
  })
  page.on('requestfailed', (request) => {
    // Browser navigation can cancel speculative image requests; no other failures are ignored.
    if (request.failure()?.errorText !== 'net::ERR_ABORTED')
      errors.push(request.failure()?.errorText ?? 'Unknown request failure')
  })
  return errors
}
const mediaId = (index: number) => `${`${index}`.padEnd(21, 'x')}A.${'v'.repeat(21)}A`
beforeAll(async () => {
  fixture = await startGalleryFixture()
  browser = await chromium.launch(
    process.env.PLAYWRIGHT_CHROMIUM_CHANNEL
      ? { channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL }
      : {},
  )
})
afterAll(async () => {
  await browser?.close()
  await fixture?.close()
})

test('a guest opens the PDF and pages through it inside the same gallery slide', async () => {
  const page = await browser.newPage({ baseURL: fixture.url })
  try {
    await page.goto('/?documents=1')
    await page.getByRole('button', { name: 'View program.pdf' }).click()
    const slide = page.locator('.viewer-slide[data-ready=true]')
    await browserExpect(slide.getByText('Wedding ceremony')).toBeVisible()
    await page.keyboard.press('ArrowRight')
    await browserExpect(slide.getByText('Dinner and dancing')).toBeVisible()
    await page.getByRole('button', { name: 'Close viewer' }).click()
    await page.getByRole('button', { name: 'View program.pdf' }).click()
    await browserExpect(slide.getByText('Wedding ceremony')).toBeVisible()
    await page.keyboard.press('ArrowRight')
    await browserExpect(slide.getByText('Dinner and dancing')).toBeVisible()
    // Album item 3 is still reachable, so this proves ArrowLeft pages the PDF only.
    await page.keyboard.press('ArrowLeft')
    await browserExpect(slide.getByText('Wedding ceremony')).toBeVisible()
    await browserExpect(page.getByRole('dialog', { name: 'program.pdf' })).toBeVisible()
  } finally {
    await page.close()
  }
})

for (const colorScheme of ['light', 'dark'] as const) {
  test.each([390, 1280])(
    `photos and PDF pages in the ${colorScheme} lightbox at %ipx`,
    async (width) => {
      const page = await browser.newPage({
        baseURL: fixture.url,
        colorScheme,
        reducedMotion: 'reduce',
        viewport: { width, height: width === 390 ? 844 : 800 },
      })
      try {
        await page.goto('/?documents=1')
        const dialog = page.getByRole('dialog')
        for (const [kind, name] of [
          ['photo', 'photo-1.jpg'],
          ['pdf', 'program.pdf'],
        ] as const) {
          await page.getByRole('button', { name: `View ${name}` }).click()
          await browserExpect(dialog.locator('.viewer-slide[data-ready=true]')).toBeVisible()
          const album = dialog.getByRole('navigation', { name: 'Album', exact: true })
          await browserExpect(album.getByRole('button', { name: 'Next item' })).toBeInViewport()
          const controls = await Promise.all(
            [
              dialog.getByRole('button', { name: 'Share', exact: true }),
              dialog.getByRole('link', { name: 'Download original' }),
              dialog.getByRole('button', { name: 'Close viewer' }),
            ].map(async (control) => {
              const box = await control.boundingBox()
              if (box == null) throw new Error('Header control is not rendered')
              return { width: box.width, height: box.height, y: box.y }
            }),
          )
          for (const control of controls) {
            expect(control.width).toBeGreaterThanOrEqual(44)
            expect(control.height).toBeGreaterThanOrEqual(44)
            expect(control).toEqual(controls[0])
          }
          if (kind === 'pdf') {
            const more = dialog.getByRole('button', { name: 'More actions' })
            if (await more.isVisible()) await more.click()
            await dialog.getByRole('button', { name: 'Fit page' }).click()
            await browserExpect(dialog.getByRole('img', { name: 'PDF page 1' })).toBeInViewport({
              ratio: 0.99,
            })
          }
          if (process.env.E2E_SCREENSHOT_DIR) {
            await mkdir(process.env.E2E_SCREENSHOT_DIR, { recursive: true })
            await page.screenshot({
              path: join(
                process.env.E2E_SCREENSHOT_DIR,
                `demo-${kind}-${colorScheme}-${width}.png`,
              ),
            })
          }
          if (kind === 'pdf') {
            const pages = dialog.getByRole('navigation', { name: 'PDF navigation' })
            await pages.getByRole('button', { name: 'Next page' }).click()
            await browserExpect(dialog.getByText('Dinner and dancing')).toBeVisible()
            await album.getByRole('button', { name: 'Previous item' }).click()
            await browserExpect(page.getByRole('dialog', { name: 'photo-3.jpg' })).toBeVisible()
          }
          await dialog.getByRole('button', { name: 'Close viewer' }).click()
        }
      } finally {
        await page.close()
      }
    },
  )
}

test('Fit page stays reachable in the compact reader on a landscape phone', async () => {
  const page = await browser.newPage({
    baseURL: fixture.url,
    viewport: { width: 740, height: 360 },
  })
  try {
    await page.goto('/?documents=1')
    await page.getByRole('button', { name: 'View program.pdf' }).click()
    await page.getByRole('button', { name: 'More actions' }).click()
    await page.getByRole('button', { name: 'Fit page' }).click()
    await browserExpect(page.getByRole('dialog', { name: 'program.pdf' })).toBeVisible()
  } finally {
    await page.close()
  }
})

test('long album labels fit a narrow phone', async () => {
  const page = await browser.newPage({
    baseURL: fixture.url,
    viewport: { width: 320, height: 640 },
  })
  try {
    await page.goto(`/?locale=uk&media=${mediaId(2)}`)
    const album = page.getByRole('navigation', { name: 'Альбом' })
    await browserExpect(album.getByRole('button', { name: 'Наступний файл' })).toBeVisible()
    expect(await album.evaluate((nav) => nav.scrollWidth <= nav.clientWidth)).toBe(true)
  } finally {
    await page.close()
  }
})

test('next and rapid navigation never wait for a delayed image; Back/Forward and reload preserve exact media', async () => {
  const context = await browser.newContext({
    baseURL: fixture.url,
    viewport: { width: 1280, height: 800 },
  })
  const page = await context.newPage()
  const errors = browserErrors(page)
  let release = () => {}
  const delayed = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/api/transloadit/media?**', async (route) => {
    if (new URL(route.request().url()).searchParams.get('asset_id')?.startsWith('2')) await delayed
    await route.continue()
  })
  try {
    await page.goto('/')
    await page.getByRole('button', { name: 'View photo-1.jpg' }).click()
    await browserExpect(page.getByRole('dialog', { name: 'photo-1.jpg' })).toBeVisible()
    await page.getByRole('button', { name: 'Next item', exact: true }).click()
    const second = page.getByRole('dialog', { name: 'photo-2.jpg' })
    await browserExpect(second).toBeVisible({ timeout: 1000 })
    await browserExpect(second.getByRole('status')).toHaveText('Loading photo…')
    await browserExpect(second.getByRole('status')).toBeInViewport()
    expect(new URL(page.url()).searchParams.get('media')).toBe(mediaId(2))
    if (process.env.E2E_SCREENSHOT_DIR) {
      await mkdir(process.env.E2E_SCREENSHOT_DIR, { recursive: true })
      await page.screenshot({
        path: join(process.env.E2E_SCREENSHOT_DIR, 'gallery-delayed-next.png'),
      })
    }
    await page.getByRole('button', { name: 'Next item', exact: true }).click()
    await browserExpect(page.getByRole('dialog', { name: 'photo-3.jpg' })).toBeVisible({
      timeout: 1000,
    })
    expect(new URL(page.url()).searchParams.get('media')).toBe(mediaId(3))
    release()
    await browserExpect(page.getByRole('dialog').getByRole('status')).toHaveCount(0)
    await page.goBack()
    await browserExpect(page.getByRole('dialog')).toHaveCount(0)
    await page.goForward()
    await browserExpect(page.getByRole('dialog', { name: 'photo-3.jpg' })).toBeVisible()
    await page.reload()
    await browserExpect(page.getByRole('dialog', { name: 'photo-3.jpg' })).toBeVisible()
    await page.getByRole('button', { name: 'Close viewer' }).click()
    await browserExpect(page.getByRole('dialog')).toHaveCount(0)
    // Reload has no thumbnail opener. Only a fresh thumbnail interaction can restore its focus.
    await page.getByRole('button', { name: 'View photo-3.jpg' }).click()
    await page.getByRole('button', { name: 'Close viewer' }).click()
    await browserExpect(page.getByRole('button', { name: 'View photo-3.jpg' })).toBeFocused()
    expect(errors).toEqual([])
  } finally {
    release()
    await context.close()
  }
})

test('preview feedback lasts through decoding, not only the image download', async () => {
  const context = await browser.newContext({ baseURL: fixture.url })
  await context.addInitScript(() => {
    const decode = HTMLImageElement.prototype.decode
    HTMLImageElement.prototype.decode = async function () {
      const release =
        this.alt === 'photo-2.jpg'
          ? new Promise<void>((resolve) =>
              document.addEventListener('release-photo-decode', () => resolve(), { once: true }),
            )
          : Promise.resolve()
      await decode.call(this)
      await release
    }
  })
  const page = await context.newPage()
  const errors = browserErrors(page)
  try {
    await page.goto(`/?media=${mediaId(2)}`)
    const dialog = page.getByRole('dialog', { name: 'photo-2.jpg' })
    await browserExpect
      .poll(() =>
        dialog
          .getByRole('img')
          .evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0),
      )
      .toBe(true)
    await browserExpect(dialog.getByRole('status')).toHaveText('Loading photo…')
    await page.evaluate(() => document.dispatchEvent(new Event('release-photo-decode')))
    await browserExpect(dialog.getByRole('status')).toHaveCount(0)
    await browserExpect(dialog.getByRole('img')).toBeInViewport()
    expect(errors).toEqual([])
  } finally {
    await context.close()
  }
})

test('only the next full photo is prefetched after current readiness, never on Save-Data', async () => {
  const context = await browser.newContext({
    baseURL: fixture.url,
    viewport: { width: 1280, height: 800 },
  })
  const page = await context.newPage()
  const fullPhotos: string[] = []
  const errors = browserErrors(page)
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (url.pathname === '/api/transloadit/media' && Number(url.searchParams.get('w')) >= 1280)
      fullPhotos.push(url.searchParams.get('asset_id') ?? '')
  })
  try {
    await page.goto('/')
    await page.getByRole('button', { name: 'View photo-1.jpg' }).click()
    await browserExpect.poll(() => fullPhotos.some((id) => id.startsWith('2'))).toBe(true)
    expect(fullPhotos.some((id) => id.startsWith('3'))).toBe(false)
    await page.addInitScript(() =>
      Object.defineProperty(navigator, 'connection', {
        value: { saveData: true, effectiveType: '4g' },
      }),
    )
    fullPhotos.length = 0
    await page.goto(`/?media=${mediaId(1)}`)
    await browserExpect(page.getByRole('dialog').getByRole('status')).toHaveCount(0)
    expect(fullPhotos.some((id) => id.startsWith('1'))).toBe(true)
    expect(fullPhotos.some((id) => id.startsWith('2') || id.startsWith('3'))).toBe(false)
    expect(errors).toEqual([])
  } finally {
    await context.close()
  }
})

test('video readiness warms one neighboring photo without prefetching another video', async () => {
  const context = await browser.newContext({
    baseURL: fixture.url,
    viewport: { width: 1280, height: 800 },
  })
  const page = await context.newPage()
  const errors = browserErrors(page)
  const fullPhotos: string[] = []
  const videos: string[] = []
  let release = () => {}
  const delayedVideo = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/api/transloadit/media?**', async (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get('action') === 'original') {
      videos.push(url.searchParams.get('asset_id') ?? '')
      await delayedVideo
    } else if (Number(url.searchParams.get('w')) >= 1280) {
      fullPhotos.push(url.searchParams.get('asset_id') ?? '')
    }
    await route.continue()
  })
  try {
    await page.goto('/?mixed=1')
    await page.getByRole('button', { name: 'View photo-1.jpg' }).click()
    await browserExpect(page.getByRole('dialog').getByRole('status')).toHaveCount(0)
    expect(videos).toEqual([])
    await page.getByRole('button', { name: 'Next item', exact: true }).click()
    const video = page.getByRole('dialog', { name: 'video-2.mp4' }).getByLabel('video-2.mp4')
    await browserExpect(video).toBeVisible({ timeout: 1000 })
    expect(new URL(page.url()).searchParams.get('media')).toBe(mediaId(2))
    await browserExpect.poll(() => videos.length).toBeGreaterThan(0)
    expect(fullPhotos.some((id) => id.startsWith('3'))).toBe(false)
    const readyStarted = performance.now()
    release()
    await browserExpect
      .poll(() => video.evaluate((element: HTMLVideoElement) => element.readyState))
      .toBeGreaterThanOrEqual(2)
    const videoReadyMs = performance.now() - readyStarted
    await video.evaluate((element: HTMLVideoElement) => element.play())
    await browserExpect
      .poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime))
      .toBeGreaterThan(0)
    await browserExpect.poll(() => fullPhotos.some((id) => id.startsWith('3'))).toBe(true)
    expect(videos.every((id) => id.startsWith('20'))).toBe(true)
    const navigationStarted = performance.now()
    await page.getByRole('button', { name: 'Next item', exact: true }).click()
    const photo = page.getByRole('dialog', { name: 'photo-3.jpg' })
    await browserExpect(photo).toBeVisible({ timeout: 1000 })
    const navigationMs = performance.now() - navigationStarted
    expect(new URL(page.url()).searchParams.get('media')).toBe(mediaId(3))
    await browserExpect(photo.getByRole('status')).toHaveCount(0)
    expect(videos.every((id) => id.startsWith('20'))).toBe(true)
    if (process.env.E2E_SCREENSHOT_DIR) {
      await mkdir(process.env.E2E_SCREENSHOT_DIR, { recursive: true })
      await page.screenshot({ path: join(process.env.E2E_SCREENSHOT_DIR, 'mixed-next-photo.png') })
      await writeFile(
        join(process.env.E2E_SCREENSHOT_DIR, 'mixed-local-timings.json'),
        `${JSON.stringify({ videoReadyMs, navigationMs, fullPhotos, videos, errors }, null, 2)}\n`,
      )
    }
    expect(errors).toEqual([])
  } finally {
    release()
    await context.close()
  }
})

test.each([
  { saveData: true, effectiveType: '4g' },
  { saveData: false, effectiveType: '3g' },
])('video readiness respects connection preferences: %j', async (connection) => {
  const context = await browser.newContext({ baseURL: fixture.url })
  await context.addInitScript((value) => {
    Object.defineProperty(navigator, 'connection', { value })
  }, connection)
  const page = await context.newPage()
  const errors = browserErrors(page)
  const fullPhotos: string[] = []
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (url.pathname === '/api/transloadit/media' && Number(url.searchParams.get('w')) >= 1280)
      fullPhotos.push(url.searchParams.get('asset_id') ?? '')
  })
  try {
    await page.goto(`/?mixed=1&media=${mediaId(2)}`)
    const video = page.getByRole('dialog').getByLabel('video-2.mp4')
    await browserExpect
      .poll(() => video.evaluate((element: HTMLVideoElement) => element.readyState))
      .toBeGreaterThanOrEqual(2)
    expect(fullPhotos).toEqual([])
    await page.getByRole('button', { name: 'Next item', exact: true }).click()
    await browserExpect(page.getByRole('dialog', { name: 'photo-3.jpg' })).toBeVisible()
    await browserExpect(page.getByRole('dialog').getByRole('status')).toHaveCount(0)
    expect(fullPhotos.some((id) => id.startsWith('3'))).toBe(true)
    expect(errors).toEqual([])
  } finally {
    await context.close()
  }
})

test('keyboard navigation remains inside the viewer when a focused boundary button becomes disabled', async () => {
  const context = await browser.newContext({ baseURL: fixture.url })
  const page = await context.newPage()
  const errors = browserErrors(page)
  try {
    await page.goto('/')
    await page.getByRole('button', { name: 'View photo-2.jpg' }).click()
    await page.getByRole('button', { name: 'Next item', exact: true }).click()
    await browserExpect(page.getByRole('dialog', { name: 'photo-3.jpg' })).toBeVisible()
    await browserExpect(page.getByRole('button', { name: 'Next item', exact: true })).toBeDisabled()
    await browserExpect(
      page.getByRole('button', { name: 'Previous item', exact: true }),
    ).toBeFocused()
    await page.keyboard.press('ArrowLeft')
    await browserExpect(page.getByRole('dialog', { name: 'photo-2.jpg' })).toBeVisible()
    await page.getByRole('button', { name: 'Previous item', exact: true }).click()
    await browserExpect(page.getByRole('dialog', { name: 'photo-1.jpg' })).toBeVisible()
    await browserExpect(
      page.getByRole('button', { name: 'Previous item', exact: true }),
    ).toBeDisabled()
    await browserExpect(page.getByRole('button', { name: 'Next item', exact: true })).toBeFocused()
    await page.keyboard.press('ArrowRight')
    await browserExpect(page.getByRole('dialog', { name: 'photo-2.jpg' })).toBeVisible()
    await page.keyboard.press('Escape')
    await browserExpect(page.getByRole('dialog')).toHaveCount(0)
    await browserExpect(page.getByRole('button', { name: 'View photo-2.jpg' })).toBeFocused()
    expect(errors).toEqual([])
  } finally {
    await context.close()
  }
})

test('backward navigation warms only the previous neighbor after the current photo loads', async () => {
  const context = await browser.newContext({
    baseURL: fixture.url,
    viewport: { width: 1280, height: 800 },
  })
  const page = await context.newPage()
  const errors = browserErrors(page)
  const fullPhotos: string[] = []
  let release = () => {}
  const delayed = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/api/transloadit/media?**', async (route) => {
    const url = new URL(route.request().url())
    if (Number(url.searchParams.get('w')) >= 1280) {
      const id = url.searchParams.get('asset_id') ?? ''
      fullPhotos.push(id)
      if (id.startsWith('2')) await delayed
    }
    await route.continue()
  })
  try {
    await page.goto(`/?media=${mediaId(3)}`)
    await browserExpect(page.getByRole('dialog').getByRole('status')).toHaveCount(0)
    await page.getByRole('button', { name: 'Previous item', exact: true }).click()
    await browserExpect(page.getByRole('dialog', { name: 'photo-2.jpg' })).toBeVisible()
    await browserExpect(page.getByRole('status')).toHaveText('Loading photo…')
    expect(fullPhotos.some((id) => id.startsWith('1'))).toBe(false)
    release()
    await browserExpect(page.getByRole('dialog').getByRole('status')).toHaveCount(0)
    await browserExpect.poll(() => fullPhotos.some((id) => id.startsWith('1'))).toBe(true)
    expect(errors).toEqual([])
  } finally {
    release()
    await context.close()
  }
})

test('shared links work on a narrow reduced-motion screen and invalid links stay closable', async () => {
  const context = await browser.newContext({
    baseURL: fixture.url,
    viewport: { width: 320, height: 740 },
    reducedMotion: 'reduce',
  })
  const page = await context.newPage()
  const errors = browserErrors(page)
  try {
    await page.goto(`/?media=${mediaId(2)}&keep=1`)
    await browserExpect(page.getByRole('dialog', { name: 'photo-2.jpg' })).toBeVisible()
    await page.keyboard.press('ArrowLeft')
    await browserExpect(page.getByRole('dialog', { name: 'photo-1.jpg' })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
    if (process.env.E2E_SCREENSHOT_DIR) {
      await mkdir(process.env.E2E_SCREENSHOT_DIR, { recursive: true })
      await page.screenshot({ path: join(process.env.E2E_SCREENSHOT_DIR, 'gallery-mobile.png') })
    }
    await page.keyboard.press('Escape')
    await browserExpect(page.getByRole('dialog')).toHaveCount(0)
    expect(errors).toEqual([])
    expect(new URL(page.url()).search).toBe('?keep=1')
    await page.goto('/?media=missing')
    await browserExpect(page.getByRole('dialog').getByRole('alert')).toHaveText(
      'This memory is unavailable or no longer in the album.',
    )
    await page.getByRole('button', { name: 'Close viewer' }).click()
    await browserExpect(page.getByRole('dialog')).toHaveCount(0)
  } finally {
    await context.close()
  }
})

test('a shared photo outside loaded pages has no invented neighbors or gallery position', async () => {
  const context = await browser.newContext({ baseURL: fixture.url })
  const page = await context.newPage()
  const errors = browserErrors(page)
  try {
    await page.goto(`/?media=${mediaId(99)}`)
    await browserExpect(page.getByRole('dialog', { name: 'photo-99.jpg' })).toBeVisible()
    await browserExpect(
      page.getByRole('button', { name: 'Previous item', exact: true }),
    ).toBeDisabled()
    await browserExpect(page.getByRole('button', { name: 'Next item', exact: true })).toBeDisabled()
    await page.keyboard.press('ArrowLeft')
    expect(new URL(page.url()).searchParams.get('media')).toBe(mediaId(99))
    await page.getByRole('button', { name: 'Close viewer' }).click()
    await browserExpect(page.getByRole('dialog')).toHaveCount(0)
    await browserExpect(page.getByRole('button', { name: /View photo-/ })).toHaveCount(3)
    await browserExpect(page.getByText('3 memories & counting', { exact: true })).toBeVisible()
    expect(errors).toEqual([])
  } finally {
    await context.close()
  }
})

test.each([320, 768, 1280])(
  'sharing a long filename keeps controls and the manual link usable at %ipx',
  async (width) => {
    const context = await browser.newContext({
      baseURL: fixture.url,
      viewport: { width, height: 800 },
      reducedMotion: 'reduce',
    })
    await context.addInitScript(() => {
      Object.defineProperty(navigator, 'share', { value: undefined })
      Object.defineProperty(navigator, 'clipboard', { value: undefined })
    })
    const page = await context.newPage()
    const errors = browserErrors(page)
    try {
      await page.goto(`/?media=${mediaId(99)}&longName=1`)
      const dialog = page.getByRole('dialog')
      await browserExpect(dialog).toBeVisible()
      const close = dialog.getByRole('button', { name: 'Close viewer' })
      const initialClose = await close.boundingBox()
      await dialog.getByRole('button', { name: 'Share', exact: true }).click()
      const input = dialog.getByRole('textbox', { name: 'Link to this memory' })
      await browserExpect(input).toBeVisible()
      await input.focus()
      const bounds = await input.boundingBox()
      expect(bounds).not.toBeNull()
      expect(bounds?.x).toBeGreaterThanOrEqual(0)
      expect((bounds?.x ?? 0) + (bounds?.width ?? 0)).toBeLessThanOrEqual(width)
      expect(await close.boundingBox()).toEqual(initialClose)
      const download = await dialog.getByRole('link', { name: 'Download original' }).boundingBox()
      expect(download?.height).toBeLessThanOrEqual(50)
      const feedback = await dialog.getByRole('status').boundingBox()
      expect((feedback?.y ?? 0) + (feedback?.height ?? 0) + 4).toBeLessThanOrEqual(bounds?.y ?? 0)
      await browserExpect(input).toHaveValue(`${fixture.url}/?media=${mediaId(99)}`)
      if (process.env.E2E_SCREENSHOT_DIR) {
        await mkdir(process.env.E2E_SCREENSHOT_DIR, { recursive: true })
        await page.screenshot({
          path: join(process.env.E2E_SCREENSHOT_DIR, `gallery-manual-share-${width}.png`),
        })
      }
      await close.click()
      await browserExpect(dialog).toHaveCount(0)
      expect(errors).toEqual([])
    } finally {
      await context.close()
    }
  },
)
