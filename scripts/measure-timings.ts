import { chromium, devices, type Page, webkit } from '@playwright/test'

const baseUrl = process.argv[2]
if (!baseUrl || !/^https?:$/.test(new URL(baseUrl).protocol)) {
  throw new Error('Usage: node scripts/measure-timings.ts <album-url>')
}

async function measure(page: Page, selector: string, id: string) {
  return page.evaluate(
    async ({ selector, id }) => {
      const button = document.querySelector<HTMLButtonElement>(selector)
      if (!button || button.disabled) throw new Error('Gallery action unavailable')
      const previousRequests = new Set(
        performance.getEntriesByType('resource').map((entry) => entry.name),
      )
      const start = performance.now()
      button.click()
      let urlMs: number | undefined
      let shellMs: number | undefined
      // Observe the next display frame, independently of Playwright polling or transport time.
      while (performance.now() - start < 45_000) {
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
        const ms = Math.round(performance.now() - start)
        if (new URL(location.href).searchParams.get('media') === id) urlMs ??= ms
        const slide = document.querySelector<HTMLElement>('.viewer-slide')
        if (slide?.dataset.mediaId !== id) continue
        shellMs ??= ms
        if (urlMs !== undefined && slide.dataset.ready === 'true') {
          const image = slide.querySelector<HTMLImageElement>('picture img')
          return {
            urlMs,
            shellMs,
            readyMs: ms,
            candidatePreviouslyRequested: image
              ? previousRequests.has(image.currentSrc)
              : undefined,
          }
        }
      }
      throw new Error('Timed out waiting for the selected slide to render')
    },
    { selector, id },
  )
}

const runs = []
for (const [device, engine, options] of [
  ['desktop-chromium', chromium, devices['Desktop Chrome']],
  ['iphone-webkit', webkit, devices['iPhone 13']],
] as const) {
  const browser = await engine.launch()
  try {
    const context = await browser.newContext({ ...options, locale: 'en-US' })
    // On iPhone the grid and viewer can select exactly the same full-width candidate.
    // Hide only the lazy grid pictures before mounting the gallery to isolate a cold first open.
    await context.addInitScript(() => {
      const style = document.createElement('style')
      style.textContent = '.card picture {display:none!important}'
      document.addEventListener('readystatechange', () => document.head?.append(style), {
        once: true,
      })
      if (document.head) document.head.append(style)
    })
    context.setDefaultTimeout(45_000)
    const page = await context.newPage()
    await page.goto(baseUrl)
    const cards = page.locator('.card[data-media-id]')
    const gate = page.locator('input[name=guestName]')
    await cards.first().or(gate).first().waitFor()
    if (await gate.isVisible()) {
      await gate.fill('Gallery timings')
      const invite = page.locator('input[name=uploadCode]')
      if (await invite.isVisible()) {
        // Pin the input to this document. A locator could resolve again after a navigation.
        const input = await invite.elementHandle()
        if (!input) throw new Error('Invitation form disappeared')
        const destination = new URL(await input.evaluate((el) => el.ownerDocument.location.href))
        if (
          destination.origin !== new URL(baseUrl).origin ||
          (destination.protocol !== 'https:' &&
            !['127.0.0.1', 'localhost', '[::1]'].includes(destination.hostname))
        ) {
          throw new Error('Enter invitation codes only on the requested secure album origin')
        }
        const code = process.env.E2E_WEDDING_UPLOAD_CODE
        if (!code) throw new Error('This album requires E2E_WEDDING_UPLOAD_CODE')
        await input.fill(code)
      }
      await page.getByTestId('enter-album').click()
      await cards.first().waitFor()
    }
    const ids = await cards.evaluateAll((elements) =>
      elements.map((el) => ({
        id: el.getAttribute('data-media-id') ?? '',
        kind: el.getAttribute('data-kind'),
      })),
    )
    const first = ids.findIndex(
      (asset, i) => asset.kind === 'image' && ids[i + 1]?.kind === 'image',
    )
    const pdf = ids.find((asset) => asset.kind === 'pdf')
    if (first < 0 || !pdf)
      throw new Error('Seed the first album page with two adjacent photos and a PDF')
    const a = ids[first].id
    const b = ids[first + 1].id
    const card = (id: string) => `.card[data-media-id="${id}"] .gallery-open`
    const close = async () => {
      await page.locator('.viewer-actions button[aria-label]').last().click()
      await page.locator('.gallery-viewer').waitFor({ state: 'detached' })
    }
    for (const cache of ['cold', 'warm']) {
      const firstPhoto = await measure(page, card(a), a)
      if (cache === 'cold' && firstPhoto.candidatePreviouslyRequested)
        throw new Error('Cold photo was already fetched by the grid')
      await page.waitForFunction((id) => {
        const image = document.querySelector<HTMLImageElement>('.viewer-stage [hidden] picture img')
        return (
          image?.complete &&
          image.naturalWidth > 0 &&
          image.currentSrc &&
          new URL(image.currentSrc).searchParams.get('asset_id') === id.split('.')[0]
        )
      }, b)
      const prewarmedPhoto = await measure(page, '.viewer-navigation button:last-child', b)
      const revisitedPhoto = await measure(page, '.viewer-navigation button:first-child', a)
      await close()
      const pdfFirstPage = await measure(page, card(pdf.id), pdf.id)
      await close()
      runs.push({
        device,
        browserVersion: browser.version(),
        cache,
        firstPhoto,
        prewarmedPhoto,
        revisitedPhoto,
        pdfFirstPage,
      })
    }
  } finally {
    await browser.close()
  }
}
console.log(
  JSON.stringify(
    { origin: new URL(baseUrl).origin, measuredAt: new Date().toISOString(), unit: 'ms', runs },
    null,
    2,
  ),
)
