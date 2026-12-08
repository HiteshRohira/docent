import { useQueryClient } from '@tanstack/react-query'
import { FileText, Sparkles, Upload } from 'lucide-react'
import { motion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { toast } from 'sonner'
import { BrandMark } from '@/components/brand'
import { Composer, type ComposerHandle } from '@/components/chat/composer'
import { ScopePicker } from '@/components/chat/scope-picker'
import { PageHeader } from '@/components/page-header'
import { UploadButton } from '@/components/sidebar/document-list'
import { Button } from '@/components/ui/button'
import { createConversation } from '@/hooks/use-conversations'
import { useDocuments, usePendingUploads, useUploader } from '@/hooks/use-documents'
import { sendMessage } from '@/lib/chat-stream'
import { isTyping } from '@/lib/keys'

const SUGGESTIONS = [
  'Summarize the key points',
  'What are the important dates and deadlines?',
  'What should I know first?',
]

const SAMPLE_URL = '/samples/contoso-employee-handbook.pdf'
const EASE_OUT = [0.23, 1, 0.32, 1] as const
// The entrance plays once per session. Coming back to this page (or Cmd+Shift+O) should
// feel instant, not replay an intro.
let introPlayed = false
const enter = (intro: boolean, delay: number) =>
  !intro
    ? { initial: false as const }
    : {
        initial: { opacity: 0, y: 8 },
        animate: { opacity: 1, y: 0 },
        transition: { duration: 0.3, delay, ease: EASE_OUT },
      }

function useSampleUpload() {
  const upload = useUploader()
  const [loading, setLoading] = useState(false)
  const run = async () => {
    setLoading(true)
    try {
      const response = await fetch(SAMPLE_URL)
      if (!response.ok) throw new Error('The sample file is missing.')
      const blob = await response.blob()
      await upload([new File([blob], 'Contoso Employee Handbook.pdf', { type: 'application/pdf' })])
    } catch (error) {
      toast.error("Couldn't add the sample", { description: (error as Error).message })
    } finally {
      setLoading(false)
    }
  }
  return [run, loading] as const
}

function EmptyLibrary() {
  const [addSample, loading] = useSampleUpload()
  return (
    <div className="rounded-2xl border border-dashed bg-card/50 p-6 text-center">
      <div className="mx-auto mb-3 grid size-10 place-items-center rounded-xl bg-brand-soft text-brand">
        <FileText className="size-5" />
      </div>
      <p className="font-medium">Add a PDF to get started</p>
      <p className="mx-auto mt-1 max-w-sm text-sm text-muted-foreground">
        Drop files anywhere on this page. Docent reads them, then answers with links to the exact page.
      </p>
      <div className="mt-4 flex flex-wrap justify-center gap-2">
        <UploadButton className="pressable inline-flex h-8 items-center gap-1.5 rounded-lg bg-foreground px-3 text-sm font-medium text-background hover:bg-foreground/85">
          <Upload className="size-4" /> Choose PDFs
        </UploadButton>
        <Button variant="outline" onClick={() => void addSample()} disabled={loading}>
          <Sparkles /> {loading ? 'Adding sample…' : 'Try the sample handbook'}
        </Button>
      </div>
    </div>
  )
}

export function NewChatPage() {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const composer = useRef<ComposerHandle>(null)
  const { data: documents, isPending, isError, refetch, isRefetching } = useDocuments()
  const uploads = usePendingUploads()
  // "Ask about this document" opens this page scoped to that document. Nothing is saved
  // until the first question, so backing out leaves no empty chat behind.
  const location = useLocation()
  const requestedScope = (location.state as { scope?: string[] } | null)?.scope
  const [scope, setScope] = useState<string[]>(() => requestedScope ?? [])
  const [scopeFrom, setScopeFrom] = useState(location.key)
  if (scopeFrom !== location.key) {
    setScopeFrom(location.key)
    setScope(requestedScope ?? [])
  }
  // E.g. after "Ask about this document", the next step is typing the question.
  useEffect(() => {
    composer.current?.focus()
  }, [location.key])
  const [starting, setStarting] = useState(false)
  // Unknown while the list can't load: don't claim the library is empty.
  const hasDocuments = (documents?.length ?? 0) > 0 || uploads.length > 0 || (isError && !documents)
  const empty = !isPending && !hasDocuments
  const hasReady = documents?.some((d) => d.status === 'ready') ?? false

  // Decided once per mount, so content that appears a moment later still gets the intro.
  const [intro] = useState(() => !introPlayed)
  useEffect(() => {
    introPlayed = true
  }, [])

  // "/" focuses the composer from anywhere on the page.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === '/' && !isTyping(event.target)) {
        event.preventDefault()
        composer.current?.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const start = async (question: string) => {
    setStarting(true)
    try {
      const conversation = await createConversation(queryClient, scope, question)
      navigate(`/c/${conversation.id}`)
      void sendMessage(queryClient, conversation.id, question)
    } catch (error) {
      toast.error("Couldn't start a chat", { description: (error as Error).message })
      composer.current?.setValue(question)
      setStarting(false)
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader />
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {/* Anchored from the top, not centered: content that arrives later (the empty-library
            card, suggestions) extends downwards instead of shifting the heading. */}
        <div className="mx-auto flex w-full max-w-2xl flex-col px-4 pt-[max(2rem,14vh)] pb-10 sm:px-6">
          <motion.div {...enter(intro, 0)} className="mb-7 text-center">
            <BrandMark className="mx-auto mb-4 size-10" />
            <h1 className="text-2xl font-semibold tracking-tight text-balance sm:text-[28px]">
              What would you like to know?
            </h1>
            <p className="mt-2 text-[15px] text-muted-foreground text-balance">
              Ask questions about your PDFs. Every answer links to the page it came from.
            </p>
          </motion.div>

          {isError && !documents && (
            <div role="alert" className="mb-4 flex items-center justify-between gap-3 rounded-xl border bg-card px-4 py-3 text-sm">
              <span className="text-muted-foreground">Couldn&apos;t load your documents.</span>
              <Button size="sm" variant="outline" disabled={isRefetching} onClick={() => void refetch()}>
                {isRefetching ? 'Trying…' : 'Try again'}
              </Button>
            </div>
          )}
          {empty && (
            <motion.div {...enter(intro, 0.05)} className="mb-4">
              <EmptyLibrary />
            </motion.div>
          )}

          <motion.div {...enter(intro, 0.08)}>
            <Composer
              ref={composer}
              autoFocus
              onSend={(text) => void start(text)}
              disabled={starting || empty}
              placeholder={empty ? 'Add a PDF to start asking questions' : undefined}
              leading={hasDocuments ? <ScopePicker value={scope} onChange={setScope} /> : null}
            />
            {hasReady && (
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                {SUGGESTIONS.map((suggestion) => (
                  <button
                    key={suggestion}
                    type="button"
                    disabled={starting}
                    onClick={() => void start(suggestion)}
                    className="pressable rounded-full border bg-background px-3 py-1.5 text-sm text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
                  >
                    {suggestion}
                  </button>
                ))}
              </div>
            )}
          </motion.div>
        </div>
      </div>
    </div>
  )
}
