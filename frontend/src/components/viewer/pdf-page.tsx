// Loaded lazily: pdf.js is the heaviest dependency, and only the viewer needs it.
import { Suspense, useCallback, useDeferredValue, useMemo, useRef } from 'react'
import { Document, Page, pdfjs } from 'react-pdf'
import 'react-pdf/dist/Page/TextLayer.css'

pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url,
).toString()

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}
const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c])
// Compare text without spaces or punctuation: pdf.js and the server split lines differently.
const squash = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')

/** A PDF source. Create it outside this component (react-pdf suspends, and caches by identity). */
export interface PdfSource {
  data: Uint8Array
}

interface PdfPageProps {
  file: PdfSource
  page: number
  width: number
  highlight?: string
  /** Changes whenever the same citation is opened again, to re-scroll to it. */
  focusKey: number
  onLoad: (pages: number) => void
  onError: () => void
}

export default function PdfPage({ file, page, width, highlight, focusKey, onLoad, onError }: PdfPageProps) {
  const container = useRef<HTMLDivElement>(null)
  // Turning the page renders the next one in the background and keeps the current page on
  // screen until it's ready, instead of flashing a skeleton.
  const shownPage = useDeferredValue(page)
  const skeleton = <div style={{ width, height: width * 1.414 }} className="animate-pulse rounded-sm bg-muted" />
  const target = useMemo(() => (highlight ? squash(highlight) : ''), [highlight])

  const renderText = useCallback(
    ({ str }: { str: string }) => {
      const key = squash(str)
      if (target && key.length >= 6 && target.includes(key)) {
        return `<mark class="pdf-highlight">${escapeHtml(str)}</mark>`
      }
      return escapeHtml(str)
    },
    [target],
  )

  const scrollToHighlight = useCallback(() => {
    const mark = container.current?.querySelector('mark.pdf-highlight')
    mark?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    // focusKey is read so a repeated click on the same citation scrolls again.
    void focusKey
  }, [focusKey])

  return (
    <div ref={container}>
      <Document
        file={file}
        onLoadSuccess={({ numPages }) => onLoad(numPages)}
        onLoadError={(error) => {
          console.error('PDF failed to load', error)
          onError()
        }}
        loading={null}
        error={null}
      >
        <Suspense fallback={skeleton}>
          <Page
            key={`${shownPage}-${width}`}
            pageNumber={shownPage}
            width={width}
            renderAnnotationLayer={false}
            customTextRenderer={renderText}
            onRenderTextLayerSuccess={scrollToHighlight}
            loading={skeleton}
            className="overflow-hidden rounded-sm bg-white shadow-[0_1px_3px_rgb(0_0_0/0.12),0_8px_24px_-8px_rgb(0_0_0/0.15)]"
          />
        </Suspense>
      </Document>
    </div>
  )
}
