import type { QueryClient } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api'

/** The PDF bytes for the viewer, cached so reopening a document is instant. */
export function pdfQuery(documentId: string) {
  return {
    queryKey: ['pdf', documentId] as const,
    queryFn: async () => {
      const response = await apiFetch(`/documents/${documentId}/file`)
      return new Uint8Array(await response.arrayBuffer())
    },
    staleTime: Infinity,
    gcTime: 10 * 60 * 1000,
  }
}

/** Start downloading a PDF before it's opened: on hover or focus of anything that opens it. */
export function prefetchPdf(queryClient: QueryClient, documentId: string) {
  void queryClient.prefetchQuery(pdfQuery(documentId))
}
