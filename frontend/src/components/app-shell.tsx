import { FileUp } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import { Outlet, useLocation, useNavigate } from 'react-router'
import { ErrorBoundary } from '@/components/error-boundary'
import { Sidebar } from '@/components/sidebar/sidebar'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { ViewerPanel } from '@/components/viewer/viewer-panel'
import { useUploader } from '@/hooks/use-documents'
import { useLiveEvents } from '@/hooks/use-live-events'
import { useSidebarDocked } from '@/hooks/use-layout'
import { focusSheet, setMobileNavOpen, useMobileNavOpen } from '@/lib/ui-state'

/** Drop PDFs anywhere in the window to upload them. */
function DropOverlay() {
  const upload = useUploader()
  const [active, setActive] = useState(false)
  const depth = useRef(0)

  useEffect(() => {
    const hasFiles = (event: DragEvent) => event.dataTransfer?.types.includes('Files') ?? false
    const onEnter = (event: DragEvent) => {
      if (!hasFiles(event)) return
      event.preventDefault()
      depth.current += 1
      setActive(true)
    }
    const onOver = (event: DragEvent) => {
      if (hasFiles(event)) event.preventDefault()
    }
    const onLeave = (event: DragEvent) => {
      if (!hasFiles(event)) return
      depth.current = Math.max(0, depth.current - 1)
      if (depth.current === 0) setActive(false)
    }
    const onDrop = (event: DragEvent) => {
      if (!hasFiles(event)) return
      event.preventDefault()
      depth.current = 0
      setActive(false)
      if (event.dataTransfer?.files.length) void upload(Array.from(event.dataTransfer.files))
    }
    window.addEventListener('dragenter', onEnter)
    window.addEventListener('dragover', onOver)
    window.addEventListener('dragleave', onLeave)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragenter', onEnter)
      window.removeEventListener('dragover', onOver)
      window.removeEventListener('dragleave', onLeave)
      window.removeEventListener('drop', onDrop)
    }
  }, [upload])

  return (
    <AnimatePresence>
      {active && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.12 } }}
          transition={{ duration: 0.15 }}
          className="pointer-events-none fixed inset-0 z-50 grid place-items-center bg-background/70 p-6 backdrop-blur-sm"
        >
          <motion.div
            initial={{ scale: 0.96 }}
            animate={{ scale: 1 }}
            transition={{ duration: 0.2, ease: [0.23, 1, 0.32, 1] }}
            className="flex flex-col items-center gap-3 rounded-2xl border-2 border-dashed border-brand/60 bg-card px-12 py-10 text-center shadow-xl"
          >
            <div className="grid size-12 place-items-center rounded-xl bg-brand-soft text-brand">
              <FileUp className="size-6" />
            </div>
            <p className="text-lg font-semibold">Drop PDFs to add them</p>
            <p className="text-sm text-muted-foreground">They'll be ready to ask about in seconds.</p>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

function useShortcuts() {
  const navigate = useNavigate()
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey
      if (mod && event.shiftKey && event.key.toLowerCase() === 'o') {
        event.preventDefault()
        navigate('/')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [navigate])
}

const SIDEBAR_WIDTH = 280

export function AppShell() {
  useLiveEvents()
  useShortcuts()
  const docked = useSidebarDocked()
  const mobileNavOpen = useMobileNavOpen()
  const location = useLocation()

  useEffect(() => setMobileNavOpen(false), [location.pathname])
  useEffect(() => {
    if (docked) setMobileNavOpen(false)
  }, [docked])

  return (
    <div className="flex h-dvh overflow-hidden bg-background">
      <a
        href="#main"
        className="sr-only z-50 rounded-md bg-background px-3 py-2 text-sm font-medium shadow-md focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Skip to chat
      </a>
      <AnimatePresence initial={false}>
        {docked && (
          <motion.aside
            key="sidebar"
            // Slides out of the way when the PDF viewer needs the room, and back after.
            initial={{ width: 0, opacity: 0 }}
            animate={{ width: SIDEBAR_WIDTH, opacity: 1 }}
            exit={{ width: 0, opacity: 0 }}
            transition={{ duration: 0.24, ease: [0.23, 1, 0.32, 1] }}
            className="flex shrink-0 overflow-hidden border-r border-sidebar-border"
          >
            <div className="flex shrink-0" style={{ width: SIDEBAR_WIDTH }}>
              <Sidebar />
            </div>
          </motion.aside>
        )}
      </AnimatePresence>
      {!docked && (
        <Sheet open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
          <SheetContent
            side="left"
            showCloseButton={false}
            onOpenAutoFocus={focusSheet}
            className="w-[300px] max-w-[85vw] gap-0 p-0 outline-none"
          >
            <SheetTitle className="sr-only">Navigation</SheetTitle>
            <SheetDescription className="sr-only">Documents and chats</SheetDescription>
            <Sidebar />
          </SheetContent>
        </Sheet>
      )}
      <main id="main" tabIndex={-1} className="flex min-w-0 flex-1 flex-col outline-none">
        <ErrorBoundary resetKey={location.pathname}>
          <Outlet />
        </ErrorBoundary>
      </main>
      <ErrorBoundary>
        <ViewerPanel />
      </ErrorBoundary>
      <DropOverlay />
    </div>
  )
}
