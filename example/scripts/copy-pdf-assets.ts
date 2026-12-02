import { cp, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const source = new URL('.', import.meta.resolve('@transloadit/viewer/pdf.worker.mjs'))
const destination = fileURLToPath(new URL('../public/assets/transloadit-viewer/', import.meta.url))
await cp(source, destination, { recursive: true })

// Drop decoders and fonts removed by a Viewer upgrade without clearing live assets on each dev run.
const installed = new Set(await readdir(source, { recursive: true }))
for (const name of await readdir(destination, { recursive: true })) {
  if (!installed.has(name)) await rm(join(destination, name), { recursive: true, force: true })
}
