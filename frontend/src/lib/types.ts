export type DocumentStatus = 'queued' | 'processing' | 'ready' | 'failed'

export interface DocumentInfo {
  id: string
  filename: string
  size_bytes: number
  status: DocumentStatus
  stage: 'extracting' | 'ocr' | 'embedding' | 'indexing' | null
  progress: number
  page_count: number | null
  chunk_count: number
  ocr_page_count: number
  unreadable_page_count: number
  error: string | null
  /** False when retrying would fail the same way. */
  retryable?: boolean
  created_at: string
  updated_at: string
}

export interface Conversation {
  id: string
  title: string
  document_ids: string[]
  created_at: string
  updated_at: string
}

export interface Source {
  n: number
  chunk_id: string
  document_id: string
  filename: string
  page: number
  content: string
}

export type MessageStatus = 'complete' | 'stopped' | 'error'

export interface Message {
  id: string
  role: 'user' | 'assistant'
  content: string
  citations: Source[]
  status: MessageStatus
  created_at: string
}

export interface ConversationDetail extends Conversation {
  messages: Message[]
}

export type AppConfig = { max_upload_mb?: number } & (
  | { auth: 'local' }
  | { auth: 'entra'; tenant_id: string; client_id: string; api_scope: string }
)
