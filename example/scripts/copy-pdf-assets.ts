import { cp } from 'node:fs/promises'

await cp(
  new URL('.', import.meta.resolve('@transloadit/viewer/pdf.worker.mjs')),
  new URL('../public/assets/transloadit-viewer/', import.meta.url),
  { recursive: true },
)
