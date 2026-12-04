import { useQueryClient } from '@tanstack/react-query'
import {
  AlertTriangle,
  FileText,
  Loader2,
  MessageSquarePlus,
  MoreHorizontal,
  Plus,
  RotateCw,
  Trash2,
  Upload,
} from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useRef } from 'react'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { createConversation } from '@/hooks/use-conversations'
import {
  useDeleteDocument,
  useDocuments,
  usePendingUploads,
  useRetryDocument,
  useUploader,
  type PendingUpload,
} from '@/hooks/use-documents'
import { displayName, formatBytes, plural } from '@/lib/format'
import type { DocumentInfo } from '@/lib/types'
import { closeViewer, openViewer, setMobileNavOpen, useViewer } from '@/lib/ui-state'
import { cn } from '@/lib/utils'

const EASE_OUT = [0.23, 1, 0.32, 1] as const

const STAGE_LABELS: Record<string, string> = {
  extracting: 'Reading text',
  ocr: 'Reading scanned pages',
  embedding: 'Understanding content',
  indexing: 'Indexing',
}

function ProgressBar({ value }: { value: number }) {
  return (
    <div className="mt-1.5 h-0.5 w-full overflow-hidden rounded-full bg-border">
      <div
        className="h-full origin-left rounded-full bg-brand transition-transform duration-300 ease-(--ease-out)"
        style={{ transform: `scaleX(${Math.max(0.04, Math.min(1, value))})` }}
      />
    </div>
  )
}

/** File icon that cross-fades (with a touch of blur) between status states. */
function StatusIcon({ state }: { state: 'busy' | 'ready' | 'failed' }) {
  return (
    <span className="relative grid size-8 shrink-0 place-items-center rounded-md bg-background shadow-xs ring-1 ring-border">
      <AnimatePresence initial={false} mode="popLayout">
        <motion.span
          key={state}
          initial={{ opacity: 0, scale: 0.8, filter: 'blur(2px)' }}
          animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
          exit={{ opacity: 0, scale: 0.8, filter: 'blur(2px)' }}
          transition={{ duration: 0.18, ease: EASE_OUT }}
          className="grid place-items-center"
        >
          {state === 'busy' && <Loader2 className="size-4 animate-spin text-brand" />}
          {state === 'ready' && <FileText className="size-4 text-muted-foreground" />}
          {state === 'failed' && <AlertTriangle className="size-4 text-destructive" />}
        </motion.span>
      </AnimatePresence>
    </span>
  )
}

function UploadRow({ upload }: { upload: PendingUpload }) {
  return (
    <div className="flex items-center gap-2.5 rounded-lg px-2 py-1.5">
      <StatusIcon state="busy" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm">{displayName(upload.filename)}</p>
        <p className="text-xs text-muted-foreground tabular-nums">
          Uploading…
        </p>
        <ProgressBar value={upload.progress * 0.5} />
      </div>
    </div>
  )
}

// Matches the server: a job with no progress for this long was lost and can be retried.
const STUCK_AFTER_MS = 15 * 60 * 1000

function isStuck(doc: DocumentInfo): boolean {
  const busy = doc.status === 'queued' || doc.status === 'processing'
  return busy && Date.now() - new Date(doc.updated_at).getTime() > STUCK_AFTER_MS
}

function subtitle(doc: DocumentInfo): string {
  if (isStuck(doc)) return 'Stalled. Try again'
  if (doc.status === 'queued') return 'Waiting to start…'
  // The bar below shows how far along it is; the label says what's happening.
  if (doc.status === 'processing') return `${STAGE_LABELS[doc.stage ?? ''] ?? 'Processing'}…`
  if (doc.status === 'failed') return doc.error ?? "Couldn't process this PDF"
  const parts = [plural(doc.page_count ?? 0, 'page'), formatBytes(doc.size_bytes)]
  return parts.join(' · ')
}

function DocumentRow({ doc, onDelete }: { doc: DocumentInfo; onDelete: (doc: DocumentInfo) => void }) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const retry = useRetryDocument()
  const viewer = useViewer()
  const stuck = isStuck(doc)
  const busy = (doc.status === 'queued' || doc.status === 'processing') && !stuck
  const ready = doc.status === 'ready'
  const retryable = doc.status === 'failed' || stuck
  const active = viewer?.documentId === doc.id

  const open = () => {
    if (!ready) return
    openViewer({ documentId: doc.id, page: 1 })
    setMobileNavOpen(false)
  }

  const askAbout = async () => {
    try {
      const conversation = await createConversation(queryClient, [doc.id])
      setMobileNavOpen(false)
      navigate(`/c/${conversation.id}`)
    } catch (error) {
      toast.error("Couldn't start a chat", { description: (error as Error).message })
    }
  }

  return (
    <div
      className={cn(
        'group/doc relative flex items-center gap-2.5 rounded-lg px-2 py-1.5 transition-colors duration-150',
        ready && 'hover:bg-sidebar-accent',
        active && 'bg-sidebar-accent',
      )}
    >
      <button
        type="button"
        onClick={open}
        disabled={!ready}
        aria-label={ready ? `Open ${doc.filename}` : doc.filename}
        className="absolute inset-0 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-default"
      />
      <StatusIcon state={busy ? 'busy' : retryable ? 'failed' : 'ready'} />
      <div className="pointer-events-none min-w-0 flex-1">
        <p className="truncate text-sm" title={doc.filename}>
          {displayName(doc.filename)}
        </p>
        <p
          className={cn(
            'text-xs tabular-nums',
            retryable || doc.unreadable_page_count > 0 ? 'line-clamp-2' : 'truncate',
            retryable ? 'text-destructive' : 'text-muted-foreground',
          )}
          title={subtitle(doc)}
        >
          {subtitle(doc)}
          {ready && doc.unreadable_page_count > 0 && (
            <span className="text-amber-600 dark:text-amber-400">
              {' '}
              · {plural(doc.unreadable_page_count, 'page')} unreadable
            </span>
          )}
        </p>
        {busy && <ProgressBar value={0.5 + doc.progress * 0.5} />}
      </div>
      {retryable && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              size="icon-xs"
              variant="ghost"
              className="relative"
              disabled={retry.isPending}
              onClick={() => retry.mutate(doc)}
              aria-label="Try again"
            >
              <RotateCw />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Try again</TooltipContent>
        </Tooltip>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={`Actions for ${doc.filename}`}
            className="relative opacity-100 data-[state=open]:opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/doc:opacity-100 [@media(hover:hover)]:focus-visible:opacity-100"
          >
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52">
          <DropdownMenuItem disabled={!ready} onSelect={() => void askAbout()}>
            <MessageSquarePlus /> Ask about this document
          </DropdownMenuItem>
          <DropdownMenuItem disabled={!ready} onSelect={open}>
            <FileText /> Open
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={() => onDelete(doc)}>
            <Trash2 /> Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

export function UploadButton({ children, className }: { children?: React.ReactNode; className?: string }) {
  const input = useRef<HTMLInputElement>(null)
  const upload = useUploader()
  return (
    <>
      <input
        ref={input}
        type="file"
        accept="application/pdf,.pdf"
        multiple
        hidden
        onChange={(event) => {
          if (event.target.files) void upload(Array.from(event.target.files))
          event.target.value = ''
        }}
      />
      {children ? (
        <button type="button" className={className} onClick={() => input.current?.click()}>
          {children}
        </button>
      ) : (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Add PDFs"
              onClick={() => input.current?.click()}
            >
              <Plus />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="right">Add PDFs</TooltipContent>
        </Tooltip>
      )}
    </>
  )
}

export function DocumentList() {
  const { data: documents, isPending, isError, refetch } = useDocuments()
  const uploads = usePendingUploads()
  const remove = useDeleteDocument()
  const viewer = useViewer()
  const onDelete = (doc: DocumentInfo) =>
    remove(doc, () => {
      if (viewer?.documentId === doc.id) closeViewer()
    })
  const count = documents?.length ?? 0

  return (
    <section aria-labelledby="documents-heading" className="px-2">
      <div className="flex h-8 items-center justify-between px-2">
        <h2 id="documents-heading" className="text-xs font-medium text-muted-foreground">
          Documents{count > 0 && <span className="ml-1.5 tabular-nums opacity-70">{count}</span>}
        </h2>
        <UploadButton />
      </div>

      {isPending ? (
        <div className="space-y-1 px-2 py-1">
          {[0].map((i) => (
            <div key={i} className="flex items-center gap-2.5 py-1.5">
              <Skeleton className="size-8 rounded-md" />
              <div className="flex-1 space-y-1.5">
                <Skeleton className="h-3 w-3/4" />
                <Skeleton className="h-2.5 w-1/2" />
              </div>
            </div>
          ))}
        </div>
      ) : isError ? (
        <div className="px-2 py-2 text-xs text-muted-foreground">
          Couldn't load documents.{' '}
          <button type="button" className="font-medium text-foreground underline" onClick={() => void refetch()}>
            Retry
          </button>
        </div>
      ) : count === 0 && uploads.length === 0 ? (
        <UploadButton className="pressable mt-1 flex w-full flex-col items-center gap-1 rounded-lg border border-dashed px-3 py-4 text-center text-xs text-muted-foreground hover:border-brand/50 hover:bg-brand-soft/40 hover:text-foreground">
          <Upload className="size-4" />
          <span className="font-medium text-foreground">Add PDFs</span>
          <span>Drop files anywhere, or click to browse</span>
        </UploadButton>
      ) : (
        <ul className="space-y-0.5">
          <AnimatePresence initial={false}>
            {uploads.map((upload) => (
              <motion.li
                key={upload.key}
                layout="position"
                initial={{ opacity: 0, y: -4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, transition: { duration: 0.1 } }}
                transition={{ duration: 0.2, ease: EASE_OUT }}
              >
                <UploadRow upload={upload} />
              </motion.li>
            ))}
            {documents?.map((doc) => (
              <motion.li
                key={doc.id}
                layout="position"
                initial={{ opacity: 0, y: -4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, height: 0, transition: { duration: 0.18, ease: EASE_OUT } }}
                transition={{ duration: 0.2, ease: EASE_OUT }}
              >
                <DocumentRow doc={doc} onDelete={onDelete} />
              </motion.li>
            ))}
          </AnimatePresence>
        </ul>
      )}

    </section>
  )
}
