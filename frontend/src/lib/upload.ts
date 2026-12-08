import { ApiError, errorMessage } from './api'
import { authHeaders } from './auth'
import type { DocumentInfo } from './types'

/** The server's PDF size limit, from /api/config. */
export let MAX_UPLOAD_MB = 50

export function setMaxUploadMb(mb: number | undefined): void {
  if (mb && mb > 0) MAX_UPLOAD_MB = mb
}

export function isPdf(file: File): boolean {
  return file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')
}

/**
 * Upload with XMLHttpRequest, because fetch() can't report upload progress yet.
 */
export async function uploadPdf(
  file: File,
  onProgress: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<DocumentInfo> {
  const headers = await authHeaders()
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', '/api/documents')
    for (const [key, value] of Object.entries(headers)) xhr.setRequestHeader(key, value)
    xhr.responseType = 'json'
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total)
    }
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve(xhr.response as DocumentInfo)
      else reject(new ApiError(xhr.status, errorMessage(xhr.status, xhr.response)))
    }
    xhr.onerror = () => reject(new ApiError(0, errorMessage(0, null)))
    xhr.onabort = () => reject(new DOMException('Upload cancelled', 'AbortError'))
    signal?.addEventListener('abort', () => xhr.abort(), { once: true })
    const form = new FormData()
    form.append('file', file, file.name)
    xhr.send(form)
  })
}
