import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'
import { toast } from 'sonner'
import { api } from '@/lib/api'
import { displayName } from '@/lib/format'
import { createStore, useStore } from '@/lib/store'
import type { DocumentInfo } from '@/lib/types'
import { deleteWithUndo } from '@/lib/undo'
import { MAX_UPLOAD_MB, isPdf, uploadPdf } from '@/lib/upload'

export const documentsKey = ['documents'] as const

// Documents deleted in this session. A progress event can arrive after the deletion (the
// worker was mid-job); without this, it would bring the row back.
const deletedIds = new Set<string>()

export function useDocuments() {
  return useQuery({
    queryKey: documentsKey,
    queryFn: () => api<DocumentInfo[]>('/documents'),
    // Hide documents deleted in this session (including ones waiting out their Undo).
    select: (list) => (deletedIds.size ? list.filter((d) => !deletedIds.has(d.id)) : list),
  })
}

/** Insert or update a document in the cache, ignoring updates older than what we have. */
export function upsertDocument(queryClient: QueryClient, doc: DocumentInfo) {
  if (deletedIds.has(doc.id)) return
  queryClient.setQueryData<DocumentInfo[]>(documentsKey, (current) => {
    if (!current) return current
    const index = current.findIndex((d) => d.id === doc.id)
    if (index === -1) return [doc, ...current]
    if (new Date(current[index].updated_at) > new Date(doc.updated_at)) return current
    const next = current.slice()
    next[index] = doc
    return next
  })
}

export function removeDocument(queryClient: QueryClient, id: string) {
  deletedIds.add(id)
  queryClient.setQueryData<DocumentInfo[]>(documentsKey, (current) =>
    current?.filter((d) => d.id !== id),
  )
}

/** Delete a document with an Undo toast. Returns the function to call. */
export function useDeleteDocument() {
  const queryClient = useQueryClient()
  return useCallback(
    (doc: DocumentInfo, onHide?: () => void) => {
      const restore = () => {
        deletedIds.delete(doc.id)
        upsertDocument(queryClient, doc)
      }
      deleteWithUndo({
        message: `${displayName(doc.filename)} deleted`,
        hide: () => {
          removeDocument(queryClient, doc.id)
          onHide?.()
        },
        restore,
        commit: async () => {
          try {
            await api<void>(`/documents/${doc.id}`, { method: 'DELETE' })
          } catch (error) {
            restore()
            toast.error(`Couldn't delete ${displayName(doc.filename)}`, {
              description: (error as Error).message,
            })
          }
        },
      })
    },
    [queryClient],
  )
}

export function useRetryDocument() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (doc: DocumentInfo) =>
      api<DocumentInfo>(`/documents/${doc.id}/retry`, { method: 'POST' }),
    onSuccess: (doc) => upsertDocument(queryClient, doc),
    onError: (error) => toast.error("Couldn't retry", { description: error.message }),
  })
}

// Uploads in flight, before the server has created the document.
export interface PendingUpload {
  key: string
  filename: string
  size: number
  progress: number
}

const uploads = createStore<PendingUpload[]>([])

export function usePendingUploads(): PendingUpload[] {
  return useStore(uploads, (state) => state)
}

export function useUploader() {
  const queryClient = useQueryClient()

  return useCallback(
    (files: Iterable<File>) => {
      const accepted: File[] = []
      for (const file of files) {
        if (!isPdf(file)) {
          toast.error(`${file.name} isn't a PDF`, { description: 'Only PDF files can be added.' })
        } else if (file.size > MAX_UPLOAD_MB * 1024 * 1024) {
          toast.error(`${file.name} is too large`, {
            description: `PDFs can be up to ${MAX_UPLOAD_MB} MB.`,
          })
        } else {
          accepted.push(file)
        }
      }
      return Promise.all(
        accepted.map(async (file) => {
          const key = crypto.randomUUID()
          uploads.set((list) => [
            { key, filename: file.name, size: file.size, progress: 0 },
            ...list,
          ])
          const setProgress = (progress: number) =>
            uploads.set((list) => list.map((u) => (u.key === key ? { ...u, progress } : u)))
          try {
            const doc = await uploadPdf(file, setProgress)
            upsertDocument(queryClient, doc)
            return doc
          } catch (error) {
            toast.error(`Couldn't upload ${file.name}`, { description: (error as Error).message })
            return null
          } finally {
            uploads.set((list) => list.filter((u) => u.key !== key))
          }
        }),
      )
    },
    [queryClient],
  )
}
