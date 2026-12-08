import type { AccountInfo } from '@azure/msal-browser'
import type { AppConfig } from './types'
import { flushPendingDeletes } from './undo'

export type AuthState =
  | { mode: 'local' }
  | {
      mode: 'entra'
      account: AccountInfo | null
      /** Why the last sign-in attempt failed (cancelled, consent denied, ...), if it did. */
      error?: string
      signIn: () => Promise<void>
      signOut: () => Promise<void>
    }

let tokenGetter: () => Promise<string | null> = async () => null

/** Authorization header for API calls (empty in local mode). */
export async function authHeaders(): Promise<Record<string, string>> {
  const token = await tokenGetter()
  return token ? { Authorization: `Bearer ${token}` } : {}
}

/** Sign in with Microsoft Entra ID when the gateway asks for it. */
export async function initAuth(config: AppConfig): Promise<AuthState> {
  if (config.auth === 'local') return { mode: 'local' }

  // Loaded only when sign-in is enabled, so local mode doesn't pay for it.
  const { InteractionRequiredAuthError, PublicClientApplication } = await import('@azure/msal-browser')
  const msal = new PublicClientApplication({
    auth: {
      clientId: config.client_id,
      authority: `https://login.microsoftonline.com/${config.tenant_id}`,
      redirectUri: window.location.origin,
    },
    // Per-tab token cache: less for a script injection to steal than localStorage.
    cache: { cacheLocation: 'sessionStorage' },
  })
  await msal.initialize()
  let result = null
  let error: string | undefined
  try {
    result = await msal.handleRedirectPromise()
  } catch (reason) {
    // The redirect came back with an error: the user cancelled, consent was denied, or the
    // response was stale. Show the sign-in screen with the reason instead of a blank page.
    error = reason instanceof Error ? reason.message : String(reason)
    history.replaceState(null, '', window.location.pathname + window.location.search)
  }
  const account = result?.account ?? msal.getActiveAccount() ?? msal.getAllAccounts()[0] ?? null
  if (account) msal.setActiveAccount(account)
  const scopes = [config.api_scope]

  // Several requests start at once on page load; share one token lookup between them, and
  // never start a second sign-in redirect while one is under way.
  let inFlight: Promise<string | null> | null = null
  let redirecting = false
  const getToken = async (): Promise<string | null> => {
    const active = msal.getActiveAccount()
    if (!active) return null
    try {
      const { accessToken } = await msal.acquireTokenSilent({ scopes, account: active })
      return accessToken
    } catch (error) {
      if (error instanceof InteractionRequiredAuthError && !redirecting) {
        redirecting = true
        await msal.acquireTokenRedirect({ scopes, account: active })
      }
      throw error
    }
  }
  tokenGetter = () => {
    inFlight ??= getToken().finally(() => {
      inFlight = null
    })
    return inFlight
  }

  return {
    mode: 'entra',
    account,
    error,
    signIn: () => msal.loginRedirect({ scopes, prompt: 'select_account' }),
    signOut: () => {
      flushPendingDeletes()
      return msal.logoutRedirect({ account: msal.getActiveAccount() ?? undefined })
    },
  }
}
