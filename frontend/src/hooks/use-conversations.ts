import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'
import { toast } from 'sonner'
import { api } from '@/lib/api'
import { deleteWithUndo } from '@/lib/undo'
import type { Conversation, ConversationDetail } from '@/lib/types'

export const conversationsKey = ['conversations'] as const
export const conversationKey = (id: string) => ['conversation', id] as const

export function useConversations() {
  return useQuery({
    queryKey: conversationsKey,
    queryFn: () => api<Conversation[]>('/conversations'),
    // Keep trying in the background after a failed load, so the list recovers by itself.
    refetchInterval: (query) => (query.state.status === 'error' ? 15_000 : false),
    select: (list) => (pendingDeletes.size ? list.filter((c) => !pendingDeletes.has(c.id)) : list),
  })
}

export function useConversation(id: string | undefined) {
  return useQuery({
    queryKey: conversationKey(id ?? ''),
    queryFn: () => api<ConversationDetail>(`/conversations/${id}`),
    enabled: Boolean(id),
  })
}

/** Put a conversation at the top of the list (or update it in place). */
export function upsertConversation(queryClient: QueryClient, conversation: Conversation) {
  queryClient.setQueryData<Conversation[]>(conversationsKey, (current) => {
    const rest = (current ?? []).filter((c) => c.id !== conversation.id)
    return [conversation, ...rest].sort((a, b) => b.updated_at.localeCompare(a.updated_at))
  })
  queryClient.setQueryData<ConversationDetail>(conversationKey(conversation.id), (detail) =>
    detail ? { ...detail, ...conversation } : detail,
  )
}

/** A chat title from its first question (the server does the same when none is given). */
export function titleFrom(question: string, limit = 60): string {
  const title = question.split(/\s+/).filter(Boolean).join(' ')
  if (title.length <= limit) return title
  const cut = title.lastIndexOf(' ', limit)
  return `${title.slice(0, cut > 20 ? cut : limit).replace(/[,.;:]+$/, '')}…`
}

export async function createConversation(
  queryClient: QueryClient,
  documentIds: string[],
  firstQuestion?: string,
): Promise<Conversation> {
  const conversation = await api<Conversation>('/conversations', {
    method: 'POST',
    // Titled from the question up front, so the sidebar never shows "New chat" first.
    json: { document_ids: documentIds, title: firstQuestion ? titleFrom(firstQuestion) : undefined },
  })
  queryClient.setQueryData<ConversationDetail>(conversationKey(conversation.id), {
    ...conversation,
    messages: [],
  })
  upsertConversation(queryClient, conversation)
  return conversation
}

export function useUpdateConversation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...patch }: { id: string; title?: string; document_ids?: string[] }) =>
      api<Conversation>(`/conversations/${id}`, { method: 'PATCH', json: patch }),
    onMutate: ({ id, ...patch }) => {
      const previous = queryClient.getQueryData<Conversation[]>(conversationsKey)
      const current = previous?.find((c) => c.id === id)
      if (current) {
        queryClient.setQueryData<Conversation[]>(conversationsKey, (list) =>
          list?.map((c) => (c.id === id ? { ...c, ...patch } : c)),
        )
      }
      queryClient.setQueryData<ConversationDetail>(conversationKey(id), (detail) =>
        detail ? { ...detail, ...patch } : detail,
      )
      return { previous }
    },
    onSuccess: (conversation) => {
      queryClient.setQueryData<Conversation[]>(conversationsKey, (list) =>
        list?.map((c) => (c.id === conversation.id ? conversation : c)),
      )
    },
    onError: (error, { id }, context) => {
      if (context?.previous) queryClient.setQueryData(conversationsKey, context.previous)
      void queryClient.invalidateQueries({ queryKey: conversationKey(id) })
      toast.error("Couldn't save changes", { description: error.message })
    },
  })
}

// Chats deleted but still undoable; hidden even if a refetch brings them back meanwhile.
const pendingDeletes = new Set<string>()

/** Delete a chat with an Undo toast. Returns the function to call. */
export function useDeleteConversation() {
  const queryClient = useQueryClient()
  return useCallback(
    (conversation: Conversation, callbacks: { onHide?: () => void; onRestore?: () => void } = {}) => {
      const restore = () => {
        pendingDeletes.delete(conversation.id)
        upsertConversation(queryClient, conversation)
      }
      deleteWithUndo({
        message: 'Chat deleted',
        hide: () => {
          pendingDeletes.add(conversation.id)
          queryClient.setQueryData<Conversation[]>(conversationsKey, (list) =>
            list?.filter((c) => c.id !== conversation.id),
          )
          callbacks.onHide?.()
        },
        restore: () => {
          restore()
          callbacks.onRestore?.()
        },
        commit: async () => {
          try {
            await api<void>(`/conversations/${conversation.id}`, { method: 'DELETE', keepalive: true })
            pendingDeletes.delete(conversation.id)
            queryClient.removeQueries({ queryKey: conversationKey(conversation.id) })
          } catch (error) {
            restore()
            toast.error("Couldn't delete chat", { description: (error as Error).message })
          }
        },
      })
    },
    [queryClient],
  )
}
