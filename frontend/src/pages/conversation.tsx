import { useQueryClient } from '@tanstack/react-query'
import { MessageSquareX } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { Link, useParams } from 'react-router'
import { Composer, type ComposerHandle } from '@/components/chat/composer'
import { MessageList } from '@/components/chat/messages'
import { ScopePicker } from '@/components/chat/scope-picker'
import { PageHeader } from '@/components/page-header'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useConversation, useUpdateConversation } from '@/hooks/use-conversations'
import { ApiError } from '@/lib/api'
import { onUnsent, sendMessage, stopStream, takeUnsent, useActiveStream } from '@/lib/chat-stream'
import { isMac, isTyping } from '@/lib/keys'

function ThreadSkeleton() {
  return (
    <div className="mx-auto w-full max-w-3xl space-y-8 px-4 pt-6 sm:px-6">
      <Skeleton className="ml-auto h-10 w-2/5 rounded-2xl" />
      <div className="flex gap-3">
        <Skeleton className="size-6 rounded-md" />
        <div className="flex-1 space-y-2.5">
          <Skeleton className="h-3.5 w-11/12" />
          <Skeleton className="h-3.5 w-4/5" />
          <Skeleton className="h-3.5 w-2/3" />
        </div>
      </div>
    </div>
  )
}

export function ConversationPage() {
  const { conversationId = '' } = useParams()
  const queryClient = useQueryClient()
  const { data: conversation, isPending, error, refetch, isRefetching } = useConversation(conversationId)
  const stream = useActiveStream(conversationId)
  const update = useUpdateConversation()
  const composer = useRef<ComposerHandle>(null)

  useEffect(() => {
    composer.current?.focus()
  }, [conversationId])

  // A question that failed to send goes back into the composer, ready to try again.
  useEffect(() => {
    const restore = (question: string) => composer.current?.setValue(question)
    const waiting = takeUnsent(conversationId)
    if (waiting) restore(waiting)
    return onUnsent(conversationId, restore)
  }, [conversationId])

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

  useEffect(() => {
    if (conversation) document.title = `${conversation.title} · Docent`
    return () => {
      document.title = 'Docent'
    }
  }, [conversation])

  // 422: the address isn't a chat id at all, e.g. a mistyped link.
  const missing = error instanceof ApiError && (error.status === 404 || error.status === 422)
  // A failed background refresh keeps showing the chat that's already loaded.
  if (error && (missing || !conversation)) {
    return (
      <div className="flex h-full flex-col">
        <PageHeader />
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
          <MessageSquareX className="size-8 text-muted-foreground" />
          <p className="font-medium">{missing ? 'This chat no longer exists' : "Couldn't load this chat"}</p>
          <p className="text-sm text-muted-foreground">{missing ? 'It may have been deleted.' : error.message}</p>
          <div className="mt-2 flex gap-2">
            {!missing && (
              <Button variant="outline" disabled={isRefetching} onClick={() => void refetch()}>
                {isRefetching ? 'Trying…' : 'Try again'}
              </Button>
            )}
            <Button asChild variant={missing ? 'outline' : 'ghost'}>
              <Link to="/">Start a new chat</Link>
            </Button>
          </div>
        </div>
      </div>
    )
  }

  const send = (text: string) => void sendMessage(queryClient, conversationId, text)

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader className="border-b border-border/60">
        <h1 className="min-w-0 flex-1 truncate text-sm font-medium">
          {conversation?.title ?? <Skeleton className="h-4 w-48" />}
        </h1>
        {conversation && (
          <ScopePicker
            align="end"
            value={conversation.document_ids}
            onChange={(ids) => update.mutate({ id: conversation.id, document_ids: ids })}
          />
        )}
      </PageHeader>

      {isPending || !conversation ? (
        <div className="min-h-0 flex-1">
          <ThreadSkeleton />
        </div>
      ) : (
        <MessageList
          key={conversationId}
          messages={conversation.messages}
          stream={stream}
          onRetry={send}
        />
      )}

      <div className="shrink-0 px-4 pb-4 sm:px-6">
        <div className="mx-auto w-full max-w-3xl">
          <Composer
            ref={composer}
            onSend={send}
            onStop={() => stopStream(conversationId)}
            streaming={Boolean(stream)}
            disabled={!conversation}
            placeholder={conversation?.messages.length === 0 && !stream ? 'Ask a question…' : 'Ask a follow-up…'}
            hint={
              stream ? (
                <span>
                  <kbd className="font-sans">Esc</kbd> to stop
                </span>
              ) : (
                <span>
                  <kbd className="font-sans">{isMac ? '⏎' : 'Enter'}</kbd> to send ·{' '}
                  <kbd className="font-sans">{isMac ? '⇧⏎' : 'Shift+Enter'}</kbd> new line
                </span>
              )
            }
          />
          <p className="mt-2 text-center text-[11px] text-muted-foreground/80">
            Answers come from your documents. Check the cited pages for important decisions.
          </p>
        </div>
      </div>
    </div>
  )
}
