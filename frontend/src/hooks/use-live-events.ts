import { useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { ApiError, apiFetch } from '@/lib/api'
import { readEvents } from '@/lib/sse'
import type { DocumentInfo } from '@/lib/types'
import { documentsKey, removeDocument, upsertDocument } from './use-documents'

/**
 * Keep the document list live: the gateway streams `document.*` events from RabbitMQ,
 * so processing progress shows up without polling. Reconnects with backoff.
 */
export function useLiveEvents() {
  const queryClient = useQueryClient()

  useEffect(() => {
    let stopped = false
    let controller: AbortController | null = null
    let attempt = 0

    async function connect() {
      while (!stopped) {
        controller = new AbortController()
        try {
          const response = await apiFetch('/events', { signal: controller.signal })
          for await (const { event, data } of readEvents(response)) {
            if (event === 'ready' || event === 'resync') {
              if (event === 'ready') attempt = 0
              // Catch up on anything that happened while we (or the gateway's connection to
              // the broker) were disconnected.
              void queryClient.invalidateQueries({ queryKey: documentsKey })
            } else if (event === 'document.updated') {
              upsertDocument(queryClient, (data as { document: DocumentInfo }).document)
            } else if (event === 'document.deleted') {
              removeDocument(queryClient, (data as { document_id: string }).document_id)
            }
          }
        } catch (error) {
          if (stopped) return
          // Missing permission (403) won't fix itself; stop instead of retrying forever.
          if (error instanceof ApiError && error.status === 403) return
        }
        if (stopped) return
        const delay = Math.min(1000 * 2 ** attempt, 15000) * (0.75 + Math.random() * 0.5)
        attempt += 1
        await new Promise((resolve) => setTimeout(resolve, delay))
      }
    }

    void connect()
    return () => {
      stopped = true
      controller?.abort()
    }
  }, [queryClient])
}
