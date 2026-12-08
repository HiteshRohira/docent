import { useQuery } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight, ExternalLink, FileWarning, X } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { ErrorBoundary } from '@/components/error-boundary'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useDocuments } from '@/hooks/use-documents'
import { useDesktop } from '@/hooks/use-media-query'
import { pdfQuery } from '@/lib/pdf'
import { displayName } from '@/lib/format'
import { isTyping } from '@/lib/keys'
import { closeViewer, focusSheet, setViewerPage, useViewer, type ViewerTarget } from '@/lib/ui-state'

const loadPdfPage = () => import('./pdf-page')
const PdfPage = lazy(loadPdfPage)
// Warm the PDF renderer shortly after start-up so the first citation opens without a wait.
window.setTimeout(() => void loadPdfPage(), 2500)

function usePdfBytes(documentId: string) {
  return useQuery(pdfQuery(documentId))
}

/** Width available for the page, updated on resize (rounded to avoid re-rendering per pixel). */
function useContentWidth() {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    let timer = 0
    const observer = new ResizeObserver(([entry]) => {
      const next = Math.floor(entry.contentRect.width / 8) * 8
      window.clearTimeout(timer)
      // Size immediately the first time; debounce later resizes.
      timer = window.setTimeout(() => setWidth(next), width ? 120 : 0)
    })
    observer.observe(el)
    return () => {
      observer.disconnect()
      window.clearTimeout(timer)
    }
  }, [width])
  return [ref, width] as const
}

function PageSkeleton({ width }: { width: number }) {
  const w = width || 480
  return <div style={{ width: w, height: w * 1.414 }} className="animate-pulse rounded-sm bg-muted" />
}

function Viewer({ target }: { target: ViewerTarget }) {
  const { data: documents } = useDocuments()
  const doc = documents?.find((d) => d.id === target.documentId)
  // A citation in an older chat can point at a document that was deleted since.
  const deleted = documents !== undefined && !doc
  const pdf = usePdfBytes(target.documentId)
  // Built here, outside the suspending viewer, so react-pdf sees one stable source per file.
  const file = useMemo(() => (pdf.data ? { data: pdf.data } : null), [pdf.data])
  const [pageCount, setPageCount] = useState<number | null>(doc?.page_count ?? null)
  const [failed, setFailed] = useState(false)
  const [contentRef, width] = useContentWidth()
  const pages = pageCount ?? doc?.page_count ?? 1
  const page = Math.min(Math.max(1, target.page), pages)

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (isTyping(event.target) || event.metaKey || event.ctrlKey || event.altKey) return
      // Arrow keys inside a menu or popover move through it, not through the PDF.
      if (event.target instanceof Element && event.target.closest('[role="menu"], [role="listbox"], [data-radix-popper-content-wrapper]')) return
      if (event.key === 'ArrowLeft' && page > 1) setViewerPage(page - 1)
      else if (event.key === 'ArrowRight' && page < pages) setViewerPage(page + 1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [page, pages])

  const openInTab = () => {
    if (!pdf.data) return
    const url = URL.createObjectURL(new Blob([pdf.data.slice()], { type: 'application/pdf' }))
    window.open(`${url}#page=${page}`, '_blank', 'noopener')
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }

  const title = displayName(doc?.filename ?? target.filename ?? 'Document')

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex h-14 shrink-0 items-center gap-1 border-b bg-background/80 px-3 backdrop-blur">
        <div className="min-w-0 flex-1 pl-1">
          <p className="truncate text-sm font-medium" title={doc?.filename}>
            {title}
          </p>
          <p className="text-xs text-muted-foreground tabular-nums">
            Page {page} of {pages}
          </p>
        </div>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button size="icon-sm" variant="ghost" aria-label="Previous page" disabled={page <= 1} onClick={() => setViewerPage(page - 1)}>
              <ChevronLeft />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Previous page</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button size="icon-sm" variant="ghost" aria-label="Next page" disabled={page >= pages} onClick={() => setViewerPage(page + 1)}>
              <ChevronRight />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Next page</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button size="icon-sm" variant="ghost" aria-label="Open in new tab" disabled={!pdf.data} onClick={openInTab}>
              <ExternalLink />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Open in new tab</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button size="icon-sm" variant="ghost" aria-label="Close viewer" onClick={closeViewer}>
              <X />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Close</TooltipContent>
        </Tooltip>
      </header>
      <div className="min-h-0 flex-1 overflow-auto bg-muted/40">
        <div ref={contentRef} className="mx-auto flex max-w-[900px] justify-center p-4 sm:p-6">
          {deleted ? (
            <div className="flex flex-col items-center gap-2 py-16 text-center text-sm text-muted-foreground">
              <FileWarning className="size-6" />
              <p>This document was deleted, so its pages can't be shown.</p>
            </div>
          ) : pdf.isError || failed ? (
            <div className="flex flex-col items-center gap-2 py-16 text-center text-sm text-muted-foreground">
              <FileWarning className="size-6" />
              <p>This PDF couldn't be displayed.</p>
              <Button size="sm" variant="outline" onClick={() => { setFailed(false); void pdf.refetch() }}>
                Try again
              </Button>
            </div>
          ) : file && width > 0 ? (
            <ErrorBoundary
              resetKey={target.documentId}
              fallback={(reset) => (
                <div className="flex flex-col items-center gap-2 py-16 text-center text-sm text-muted-foreground">
                  <FileWarning className="size-6" />
                  <p>The PDF viewer couldn't load.</p>
                  <Button size="sm" variant="outline" onClick={reset}>
                    Try again
                  </Button>
                </div>
              )}
            >
            <Suspense fallback={<PageSkeleton width={width} />}>
              <PdfPage
                file={file}
                page={page}
                width={width}
                highlight={target.highlight}
                focusKey={target.nonce}
                onLoad={setPageCount}
                onError={() => setFailed(true)}
              />
            </Suspense>
            </ErrorBoundary>
          ) : (
            <PageSkeleton width={width} />
          )}
        </div>
      </div>
    </div>
  )
}

export function ViewerPanel() {
  const target = useViewer()
  const docked = useDesktop()

  useEffect(() => {
    if (!target) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !isTyping(event.target) && !event.defaultPrevented) closeViewer()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [target])

  if (docked) {
    return (
      <AnimatePresence initial={false}>
        {target && (
          <motion.aside
            key="viewer"
            aria-label="Document viewer"
            initial={{ opacity: 0, transform: 'translateX(24px)' }}
            animate={{ opacity: 1, transform: 'translateX(0px)' }}
            exit={{ opacity: 0, transform: 'translateX(16px)', transition: { duration: 0.15, ease: [0.23, 1, 0.32, 1] } }}
            transition={{ duration: 0.24, ease: [0.23, 1, 0.32, 1] }}
            className="flex w-[clamp(400px,42vw,760px)] shrink-0 flex-col border-l bg-background"
          >
            <Viewer key={target.documentId} target={target} />
          </motion.aside>
        )}
      </AnimatePresence>
    )
  }

  return (
    <Sheet open={Boolean(target)} onOpenChange={(open) => !open && closeViewer()}>
      <SheetContent
        side="right"
        showCloseButton={false}
        onOpenAutoFocus={focusSheet}
        className="gap-0 p-0 outline-none data-[side=right]:w-full sm:data-[side=right]:max-w-xl"
      >
        <SheetTitle className="sr-only">Document viewer</SheetTitle>
        <SheetDescription className="sr-only">Shows the cited page of the document.</SheetDescription>
        {target && <Viewer key={target.documentId} target={target} />}
      </SheetContent>
    </Sheet>
  )
}
