import type { QueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { conversationKey, upsertConversation } from '@/hooks/use-conversations'
import { apiFetch } from './api'
import { readEvents } from './sse'
import { createStore, useStore } from './store'
import { prefetchPdf } from './pdf'
import type { Conversation, ConversationDetail, DocumentInfo, Message, Source } from './types'

const PREFETCH_MAX_BYTES = 15 * 1024 * 1024

export type StreamPhase = 'searching' | 'writing' | 'stopping'

/** An answer being streamed. Lives outside React so it survives navigation. */
export interface ActiveStream {
  conversationId: string
  question: string
  userMessage: Message
  assistantId: string
  text: string
  sources: Source[]
  mode: 'relevant' | 'overview' | 'fallback' | null
  phase: StreamPhase
  startedAt: number
  controller: AbortController
}

const streams = createStore<Record<string, ActiveStream | undefined>>({})

export function useActiveStream(conversationId: string | undefined): ActiveStream | undefined {
  return useStore(streams, (state) => (conversationId ? state[conversationId] : undefined))
}

export function isStreaming(conversationId: string): boolean {
  return Boolean(streams.get()[conversationId])
}

function update(conversationId: string, patch: Partial<ActiveStream>) {
  streams.set((state) => {
    const current = state[conversationId]
    return current ? { ...state, [conversationId]: { ...current, ...patch } } : state
  })
}

function clear(conversationId: string) {
  streams.set((state) => {
    const { [conversationId]: _removed, ...rest } = state
    return rest
  })
}

function appendMessages(queryClient: QueryClient, conversationId: string, messages: Message[]) {
  queryClient.setQueryData<ConversationDetail>(conversationKey(conversationId), (detail) => {
    if (!detail) return detail
    const known = new Set(detail.messages.map((m) => m.id))
    return { ...detail, messages: [...detail.messages, ...messages.filter((m) => !known.has(m.id))] }
  })
}

export function stopStream(conversationId: string) {
  const stream = streams.get()[conversationId]
  if (!stream) return
  update(conversationId, { phase: 'stopping' })
  stream.controller.abort()
}

// Questions the server never received (offline, service down, daily limit), waiting to be
// put back into that chat's composer so the user doesn't have to retype them.
const unsent = new Map<string, string>()
const UNSENT_EVENT = 'docent:unsent'

/** Take back a question that couldn't be sent to this chat, if there is one. */
export function takeUnsent(conversationId: string): string | undefined {
  const question = unsent.get(conversationId)
  unsent.delete(conversationId)
  return question
}

/** Calls `onUnsent` whenever a question to this chat fails to send. */
export function onUnsent(conversationId: string, onUnsent: (question: string) => void): () => void {
  const listener = (event: Event) => {
    if ((event as CustomEvent<string>).detail !== conversationId) return
    const question = takeUnsent(conversationId)
    if (question) onUnsent(question)
  }
  window.addEventListener(UNSENT_EVENT, listener)
  return () => window.removeEventListener(UNSENT_EVENT, listener)
}

/** Send a question and stream the answer into the conversation cache. */
export async function sendMessage(queryClient: QueryClient, conversationId: string, question: string) {
  if (isStreaming(conversationId)) return
  const controller = new AbortController()
  const now = new Date().toISOString()
  streams.set((state) => ({
    ...state,
    [conversationId]: {
      conversationId,
      question,
      // Shown immediately; replaced by the stored message once the server confirms it.
      userMessage: {
        id: `pending-${crypto.randomUUID()}`,
        role: 'user',
        content: question,
        citations: [],
        status: 'complete',
        created_at: now,
      },
      assistantId: `pending-${crypto.randomUUID()}`,
      text: '',
      sources: [],
      mode: null,
      phase: 'searching',
      startedAt: performance.now(),
      controller,
    },
  }))

  // Batch text deltas into one render per frame, however fast tokens arrive.
  let pending = ''
  let frame = 0
  const flush = () => {
    frame = 0
    if (!pending) return
    const text = (streams.get()[conversationId]?.text ?? '') + pending
    pending = ''
    update(conversationId, { text, phase: 'writing' })
  }

  let userMessage: Message | null = null
  let finished = false
  try {
    const response = await apiFetch(`/conversations/${conversationId}/messages`, {
      method: 'POST',
      json: { content: question },
      signal: controller.signal,
    })
    for await (const { event, data } of readEvents(response)) {
      if (event === 'start') {
        const start = data as {
          user_message: Message
          assistant_message_id: string
          conversation: Conversation
        }
        userMessage = start.user_message
        update(conversationId, {
          userMessage: start.user_message,
          assistantId: start.assistant_message_id,
        })
        upsertConversation(queryClient, start.conversation)
      } else if (event === 'sources') {
        const { sources, mode } = data as { sources: Source[]; mode: ActiveStream['mode'] }
        update(conversationId, { sources, mode })
        // Cited PDFs (up to a reasonable size) download while the answer streams, so a
        // citation opens instantly.
        const documents = queryClient.getQueryData<DocumentInfo[]>(['documents'])
        for (const id of new Set(sources.map((source) => source.document_id))) {
          const size = documents?.find((doc) => doc.id === id)?.size_bytes ?? Infinity
          if (size <= PREFETCH_MAX_BYTES) prefetchPdf(queryClient, id)
        }
      } else if (event === 'delta') {
        pending += (data as { text: string }).text
        if (!frame) frame = requestAnimationFrame(flush)
      } else if (event === 'error') {
        toast.error((data as { message: string }).message)
      } else if (event === 'done') {
        cancelAnimationFrame(frame)
        flush()
        const { message } = data as { message: Message }
        appendMessages(queryClient, conversationId, userMessage ? [userMessage, message] : [message])
        finished = true
      }
    }
  } catch (error) {
    cancelAnimationFrame(frame)
    if ((error as Error).name !== 'AbortError') {
      toast.error(userMessage ? "Couldn't finish the answer" : "Couldn't send your question", {
        description: (error as Error).message,
      })
      if (!userMessage) {
        unsent.set(conversationId, question)
        window.dispatchEvent(new CustomEvent(UNSENT_EVENT, { detail: conversationId }))
      }
    }
  } finally {
    if (!finished) {
      // Stopped or failed mid-way. The server saves what it had, but may not have finished
      // saving yet: show the partial answer now, then reload the thread a moment later.
      const stream = streams.get()[conversationId]
      if (userMessage && stream) {
        const text = stream.text + pending
        appendMessages(queryClient, conversationId, [
          userMessage,
          ...(text
            ? [
                {
                  id: stream.assistantId,
                  role: 'assistant' as const,
                  content: text,
                  citations: stream.sources,
                  status: 'stopped' as const,
                  created_at: new Date().toISOString(),
                },
              ]
            : []),
        ])
      }
      setTimeout(() => {
        void queryClient.invalidateQueries({ queryKey: conversationKey(conversationId) })
      }, 800)
    }
    clear(conversationId)
  }
}
