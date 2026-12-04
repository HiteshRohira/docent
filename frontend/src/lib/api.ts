import { authHeaders } from './auth'

export class ApiError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

const FALLBACK_MESSAGES: Record<number, string> = {
  0: 'Network error. Check your connection and try again.',
  401: 'Your session has expired. Sign in again.',
  403: "You don't have access to this.",
  404: 'This item no longer exists.',
  413: 'That file is too large.',
  502: 'The service is unavailable. Try again in a moment.',
  503: 'The service is unavailable. Try again in a moment.',
  504: 'The service took too long to respond.',
}

/** Turn a FastAPI error body ({detail: string | [...]}) into one readable sentence. */
export function errorMessage(status: number, body: unknown): string {
  const detail = (body as { detail?: unknown } | null)?.detail
  if (typeof detail === 'string' && detail) return detail
  if (Array.isArray(detail) && detail[0]?.msg) return String(detail[0].msg)
  return FALLBACK_MESSAGES[status] ?? 'Something went wrong. Try again.'
}

async function toApiError(response: Response): Promise<ApiError> {
  let body: unknown = null
  try {
    body = await response.json()
  } catch {
    // Not JSON (e.g. a proxy error page): fall back to a generic message.
  }
  return new ApiError(response.status, errorMessage(response.status, body))
}

/** fetch() for /api with auth, JSON bodies and readable errors. Returns the raw response. */
export async function apiFetch(
  path: string,
  init: RequestInit & { json?: unknown } = {},
): Promise<Response> {
  const { json, headers: extra, ...rest } = init
  const headers = new Headers(extra)
  for (const [key, value] of Object.entries(await authHeaders())) headers.set(key, value)
  let body = rest.body
  if (json !== undefined) {
    headers.set('Content-Type', 'application/json')
    body = JSON.stringify(json)
  }
  let response: Response
  try {
    response = await fetch(`/api${path}`, { ...rest, headers, body })
  } catch (error) {
    if ((error as Error).name === 'AbortError') throw error
    throw new ApiError(0, FALLBACK_MESSAGES[0])
  }
  if (!response.ok) throw await toApiError(response)
  return response
}

export async function api<T>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const response = await apiFetch(path, init)
  if (response.status === 204) return undefined as T
  return (await response.json()) as T
}
