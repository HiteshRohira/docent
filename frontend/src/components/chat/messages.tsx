import { AlertCircle, ArrowDown, Check, Copy, RotateCw } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { BrandMark } from '@/components/brand'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { ActiveStream } from '@/lib/chat-stream'
import type { Message, Source } from '@/lib/types'
import { cn } from '@/lib/utils'
import { CitationMarker, SourceChips } from './citation'

const EASE_OUT = [0.23, 1, 0.32, 1] as const
const CITATION = /\[(\d+(?:\s*,\s*\d+)*)\](?!\()/g

/** Turn [1] / [1, 2] markers into links the Markdown renderer swaps for citation chips. */
function linkCitations(text: string, sources: Source[]): string {
  const known = new Set(sources.map((s) => s.n))
  return text.replace(CITATION, (match, numbers: string) => {
    const ns = numbers.split(',').map((n) => Number(n.trim()))
    if (!ns.every((n) => known.has(n))) return match
    return ns.map((n) => `[${n}](#cite-${n})`).join('')
  })
}

/** Sources the answer actually cites, in order of first mention. */
function citedSources(text: string, sources: Source[]): Source[] {
  const byNumber = new Map(sources.map((s) => [s.n, s]))
  const seen = new Map<number, Source>()
  for (const match of text.matchAll(CITATION)) {
    for (const n of match[1].split(',').map((x) => Number(x.trim()))) {
      const source = byNumber.get(n)
      if (source && !seen.has(n)) seen.set(n, source)
    }
  }
  return [...seen.values()]
}

const AnswerMarkdown = memo(function AnswerMarkdown({
  text,
  sources,
  streaming,
}: {
  text: string
  sources: Source[]
  streaming: boolean
}) {
  const components = useMemo<Components>(() => {
    const byNumber = new Map(sources.map((s) => [s.n, s]))
    return {
      a({ href, children }) {
        const match = href?.match(/^#cite-(\d+)$/)
        const source = match ? byNumber.get(Number(match[1])) : undefined
        if (source) return <CitationMarker source={source} />
        // Any other link came from document text (directly, or through the model), so it
        // could be a planted phishing link: show its text, never a clickable link.
        return <span>{children}</span>
      },
    }
  }, [sources])

  return (
    <div className="prose-answer text-[15px]" data-streaming={streaming || undefined}>
      {/* No images or links: a malicious PDF could make the model write an image URL that
          leaks data the moment it renders, or a convincing phishing link. */}
      <Markdown remarkPlugins={[remarkGfm]} components={components} disallowedElements={['img']} unwrapDisallowed>
        {linkCitations(text, sources)}
      </Markdown>
    </div>
  )
})

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(timer)
  }, [copied])

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={copied ? 'Copied' : 'Copy answer'}
          className="text-muted-foreground"
          onClick={() => {
            void navigator.clipboard.writeText(text.replace(CITATION, '').replace(/[ \t]+\n/g, '\n'))
            setCopied(true)
          }}
        >
          <AnimatePresence initial={false} mode="popLayout">
            <motion.span
              key={copied ? 'done' : 'copy'}
              initial={{ opacity: 0, scale: 0.7, filter: 'blur(2px)' }}
              animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
              exit={{ opacity: 0, scale: 0.7, filter: 'blur(2px)' }}
              transition={{ duration: 0.15, ease: EASE_OUT }}
            >
              {copied ? <Check /> : <Copy />}
            </motion.span>
          </AnimatePresence>
        </Button>
      </TooltipTrigger>
      <TooltipContent>{copied ? 'Copied' : 'Copy'}</TooltipContent>
    </Tooltip>
  )
}

function Entrance({ animate, children }: { animate: boolean; children: ReactNode }) {
  return (
    <motion.div
      initial={animate ? { opacity: 0, y: 6 } : false}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.22, ease: EASE_OUT }}
    >
      {children}
    </motion.div>
  )
}

export function UserMessage({ content }: { content: string }) {
  return (
    <div className="flex justify-end">
      <div className="max-w-[85%] rounded-2xl rounded-br-md bg-muted px-4 py-2.5 text-[15px] leading-6 break-words whitespace-pre-wrap">
        {content}
      </div>
    </div>
  )
}

interface AssistantMessageProps {
  text: string
  sources: Source[]
  status: Message['status'] | 'streaming'
  phase?: ActiveStream['phase']
  onRetry?: () => void
}

export function AssistantMessage({ text, sources, status, phase, onRetry }: AssistantMessageProps) {
  const streaming = status === 'streaming'
  const cited = useMemo(() => (streaming ? [] : citedSources(text, sources)), [streaming, text, sources])

  return (
    <div className="group/answer flex gap-3">
      <BrandMark className="mt-0.5 size-6 shrink-0" />
      <div className="min-w-0 flex-1">
        {streaming && !text ? (
          <p className="text-shimmer py-0.5 text-[15px]" aria-live="polite">
            {phase === 'stopping' ? 'Stopping…' : sources.length ? 'Writing an answer…' : 'Searching your documents…'}
          </p>
        ) : text ? (
          <AnswerMarkdown text={text} sources={sources} streaming={streaming} />
        ) : null}

        {status === 'stopped' && (
          <div className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
            <span>{text ? 'Stopped' : 'Stopped before answering'}</span>
            {onRetry && (
              <Button size="xs" variant="outline" onClick={onRetry}>
                <RotateCw /> Ask again
              </Button>
            )}
          </div>
        )}
        {status === 'error' && (
          <div className="mt-2 flex items-center gap-2 text-sm text-destructive">
            <AlertCircle className="size-4" />
            <span>This answer couldn't be completed.</span>
            {onRetry && (
              <Button size="xs" variant="outline" onClick={onRetry}>
                <RotateCw /> Try again
              </Button>
            )}
          </div>
        )}

        {!streaming && (cited.length > 0 || text) && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <SourceChips sources={cited} />
            {text && (
              <div className="ml-auto flex items-center opacity-100 transition-opacity duration-150 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/answer:opacity-100 [@media(hover:hover)]:focus-within:opacity-100">
                <CopyButton text={text} />
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

interface MessageListProps {
  messages: Message[]
  stream?: ActiveStream
  onRetry: (question: string) => void
  footer?: ReactNode
}

export function MessageList({ messages, stream, onRetry, footer }: MessageListProps) {
  const scroller = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const [showJump, setShowJump] = useState(false)
  // Only messages that arrive while the thread is open animate in. Ids are recorded after
  // each commit, so the stored copy of a just-streamed answer replaces it without a replay.
  const seen = useRef<Set<string> | null>(null)
  if (seen.current === null) seen.current = new Set(messages.map((m) => m.id))
  useEffect(() => {
    for (const message of messages) seen.current?.add(message.id)
    if (stream) {
      seen.current?.add(stream.userMessage.id)
      seen.current?.add(stream.assistantId)
    }
  })

  const scrollToBottom = (behavior: ScrollBehavior) => {
    const el = scroller.current
    if (el) el.scrollTo({ top: el.scrollHeight, behavior })
  }

  // Open threads at the latest message.
  useLayoutEffect(() => scrollToBottom('instant'), [])

  // A new question always brings the view back to the bottom.
  const streamKey = stream?.startedAt
  useLayoutEffect(() => {
    if (streamKey === undefined) return
    pinned.current = true
    setShowJump(false)
    scrollToBottom('smooth')
  }, [streamKey])

  // While pinned, follow the answer as it streams in.
  useLayoutEffect(() => {
    if (pinned.current) scrollToBottom('instant')
  }, [messages.length, stream?.text, stream?.sources.length])

  // ...and stay at the bottom when the view gets shorter: a window resize, the PDF viewer
  // docking beside it, or a phone keyboard opening.
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const observer = new ResizeObserver(() => {
      if (pinned.current) el.scrollTop = el.scrollHeight
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // Tell screen readers when an answer finishes; the streamed text itself isn't announced
  // token by token.
  const live = useRef<HTMLParagraphElement>(null)
  const wasStreaming = useRef(false)
  const lastStatus = messages.at(-1)?.role === 'assistant' ? messages.at(-1)?.status : undefined
  useEffect(() => {
    if (stream) {
      wasStreaming.current = true
      return
    }
    if (!wasStreaming.current || !live.current) return
    wasStreaming.current = false
    live.current.textContent =
      lastStatus === 'error' ? 'The answer failed.' : lastStatus === 'stopped' ? 'Answer stopped.' : 'Answer ready.'
  }, [stream, lastStatus])

  const lastQuestion = (index: number): string | undefined => {
    for (let i = index - 1; i >= 0; i -= 1) if (messages[i].role === 'user') return messages[i].content
    return undefined
  }

  return (
    <div className="relative min-h-0 flex-1">
      <p ref={live} className="sr-only" aria-live="polite" />
      <div
        ref={scroller}
        onScroll={(event) => {
          const el = event.currentTarget
          const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 72
          pinned.current = atBottom
          setShowJump(!atBottom)
        }}
        className="h-full overflow-y-auto overscroll-contain [scrollbar-gutter:stable]"
      >
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-7 px-4 pt-6 pb-10 sm:px-6">
          {messages.map((message, index) => {
            const animate = !seen.current?.has(message.id)
            const question = message.role === 'assistant' ? lastQuestion(index) : undefined
            return (
              <Entrance key={message.id} animate={animate}>
                {message.role === 'user' ? (
                  <UserMessage content={message.content} />
                ) : (
                  <AssistantMessage
                    text={message.content}
                    sources={message.citations}
                    status={message.status}
                    onRetry={question ? () => onRetry(question) : undefined}
                  />
                )}
              </Entrance>
            )
          })}
          {stream && (
            <>
              <Entrance key={`stream-user-${stream.startedAt}`} animate>
                <UserMessage content={stream.question} />
              </Entrance>
              <Entrance key={stream.assistantId} animate>
                <AssistantMessage
                  text={stream.text}
                  sources={stream.sources}
                  status="streaming"
                  phase={stream.phase}
                />
              </Entrance>
            </>
          )}
          {footer}
        </div>
      </div>
      <AnimatePresence>
        {showJump && (
          <motion.div
            initial={{ opacity: 0, y: 6, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 4, scale: 0.96, transition: { duration: 0.12 } }}
            transition={{ duration: 0.18, ease: EASE_OUT }}
            className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center"
          >
            <Button
              size="icon-sm"
              variant="outline"
              className={cn('pointer-events-auto rounded-full bg-background shadow-md')}
              aria-label="Jump to latest"
              onClick={() => {
                pinned.current = true
                setShowJump(false)
                scrollToBottom('smooth')
              }}
            >
              <ArrowDown />
            </Button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
