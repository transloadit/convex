import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

/** Real UI, test-only media. Cloud QA separately exercises admission and private delivery. */
export async function startGalleryFixture() {
  const bundle = await build({
    entryPoints: ['test/e2e/support/gallery-fixture.tsx'],
    bundle: true,
    write: false,
    platform: 'browser',
    jsx: 'automatic',
    define: {
      'process.env.NODE_ENV': '"production"',
      'process.env.NEXT_PUBLIC_GALLERY_RETENTION_HOURS': '"24"',
    },
  })
  const script = bundle.outputFiles[0]
  if (!script) throw new Error('Gallery fixture did not build')
  const demo = createRequire(new URL('../../../example/package.json', import.meta.url))
  const css = Buffer.concat(
    await Promise.all([
      readFile(demo.resolve('@transloadit/viewer/viewer.css')),
      readFile('example/app/globals.css'),
    ]),
  )
  const pdfAssets = new URL('.', pathToFileURL(demo.resolve('@transloadit/viewer/pdf.worker.mjs')))
  const pdf = await readFile('test/e2e/fixtures/wedding-program.pdf')
  const photo = await readFile('test/e2e/fixtures/wedding-photo-01.png')
  const video = await readFile('test/e2e/fixtures/wedding-video-01.mp4')
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    const path = url.pathname
    if (path.startsWith('/assets/transloadit-viewer/')) {
      const file = new URL(path.slice('/assets/transloadit-viewer/'.length), pdfAssets)
      if (!file.href.startsWith(pdfAssets.href)) {
        response.writeHead(404).end()
        return
      }
      void readFile(file).then(
        (body) => {
          response
            .writeHead(200, {
              'content-type': /\.m?js$/.test(path) ? 'text/javascript' : 'application/octet-stream',
              'content-security-policy':
                "default-src 'none'; script-src 'self'; connect-src 'self'",
            })
            .end(body)
        },
        () => response.writeHead(404).end(),
      )
    } else if (path === '/program.pdf') {
      response
        .writeHead(200, {
          'content-type': 'application/pdf',
          'access-control-allow-origin': '*',
          'content-length': pdf.length,
        })
        .end(pdf)
    } else if (path === '/gallery.js') {
      response.writeHead(200, { 'content-type': 'text/javascript' })
      response.end(script.contents)
    } else if (path === '/gallery.css') {
      response.writeHead(200, { 'content-type': 'text/css' })
      response.end(css)
    } else if (path === '/api/transloadit/media/grant') {
      // PDF.js requires a separate file origin. Both loopback names reach this fixture.
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('Missing fixture address')
      response
        .writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
        .end(JSON.stringify({ mediaUrl: `http://localhost:${address.port}/program.pdf` }))
    } else if (path === '/api/transloadit/media') {
      const isVideo = url.searchParams.get('action') === 'original'
      response.writeHead(200, {
        'content-type': isVideo ? 'video/mp4' : 'image/png',
        'cache-control': 'no-store',
      })
      response.end(isVideo ? video : photo)
    } else if (path === '/') {
      response.writeHead(200, {
        'content-type': 'text/html',
        'content-security-policy': "worker-src 'self'",
      })
      response.end(
        '<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Gallery test</title><link rel="stylesheet" href="/gallery.css"></head><body><div id="root"></div><script src="/gallery.js"></script></body></html>',
      )
    } else if (path === '/favicon.ico') {
      response.writeHead(204)
      response.end()
    } else {
      response.writeHead(404)
      response.end()
    }
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing gallery fixture address')
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
        server.closeAllConnections()
      }),
  }
}
