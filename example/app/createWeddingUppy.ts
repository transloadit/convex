import Uppy from '@uppy/core'
import Transloadit from '@uppy/transloadit'
import { uppyLocales } from '../i18n/uppy'
import type { AssemblyOptions } from '../lib/transloadit'
import { MAX_FILES_PER_UPLOAD } from '../lib/upload-limits'

/** Browser-only upload dependencies, loaded on the first request to open the uploader. */
export function createWeddingUppy(getAssemblyOptions: () => Promise<AssemblyOptions>) {
  const uppy = new Uppy<Record<string, unknown>, Record<string, unknown>>({
    autoProceed: false,
    restrictions: {
      allowedFileTypes: ['image/*', 'video/*', 'application/pdf'],
      maxNumberOfFiles: MAX_FILES_PER_UPLOAD,
      minFileSize: 1,
    },
  }).use(Transloadit, { waitForEncoding: true, assemblyOptions: getAssemblyOptions })
  return { uppy, locales: uppyLocales }
}
