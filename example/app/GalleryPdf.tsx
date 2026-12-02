import { getStorageAssetHref } from '@transloadit/viewer/react'
import { type PdfZoom, Viewer } from '@transloadit/viewer/react/viewer'
import { useMessages, useTranslations } from 'next-intl'
import { useState } from 'react'
import type { GalleryItem } from '../lib/gallery'

export function GalleryPdf({ item, onLoad }: { item: GalleryItem; onLoad?: () => void }) {
  const t = useTranslations('viewer')
  const labels = useMessages().viewer.pdf
  const [zoom, setZoom] = useState<PdfZoom>('page')
  const grant = getStorageAssetHref(item.original, {
    action: 'original',
    route: '/api/transloadit/media/grant',
  })
  return (
    <Viewer
      kind="pdf"
      mode="pdfjs"
      className="album-pdf"
      documentKey={`${item.original.workspace}:${item.id}`}
      title={item.name}
      filename={item.name}
      renew={async (signal) => {
        const response = await fetch(grant, { signal, redirect: 'error' })
        return response.ok ? response.json() : undefined
      }}
      zoom={zoom}
      onZoomChange={setZoom}
      autoFocus
      onLoad={onLoad}
      loadingFallback={t('loadingPdf')}
      labels={{
        ...labels,
        page: (current) => t('pdf.page', { current }),
        position: (current, total, percent) => t('pdf.position', { current, total, percent }),
      }}
      renderError={(_reason, retry) => (
        <div>
          <p role="alert">{labels.failed}</p>
          <button type="button" onClick={retry}>
            {labels.retry}
          </button>
        </div>
      )}
    />
  )
}
