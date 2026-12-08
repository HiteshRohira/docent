import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MotionConfig } from 'motion/react'
import { ThemeProvider } from 'next-themes'
import { StrictMode, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { AuthContext } from './components/auth-context'
import { BrandMark } from './components/brand'
import { Button } from './components/ui/button'
import { Toaster } from './components/ui/sonner'
import { TooltipProvider } from './components/ui/tooltip'
import { ApiError } from './lib/api'
import { initAuth, type AuthState } from './lib/auth'
import type { AppConfig } from './lib/types'
import { setMaxUploadMb } from './lib/upload'
import './index.css'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: (count, error) => !(error instanceof ApiError && error.status < 500) && count < 2,
      refetchOnWindowFocus: true,
    },
  },
})

function Providers({ auth, children }: { auth: AuthState; children: ReactNode }) {
  return (
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
      <AuthContext value={auth}>
        <QueryClientProvider client={queryClient}>
          <MotionConfig reducedMotion="user">
            {/* After one tooltip opens, neighbours open instantly (skipDelayDuration). */}
            <TooltipProvider delayDuration={500} skipDelayDuration={300}>
              {children}
              <Toaster position="top-center" />
            </TooltipProvider>
          </MotionConfig>
        </QueryClientProvider>
      </AuthContext>
    </ThemeProvider>
  )
}

function Centered({ children }: { children: ReactNode }) {
  return (
    <div className="grid h-dvh place-items-center bg-background p-6">
      <div className="flex max-w-sm flex-col items-center text-center">{children}</div>
    </div>
  )
}

function friendlySignInError(message: string): string {
  if (/AADSTS65001|consent/i.test(message)) return 'An administrator needs to approve Docent for your organization.'
  if (/user_cancelled|cancel/i.test(message)) return 'You cancelled the sign-in.'
  return 'Please try again.'
}

function SignIn({ auth }: { auth: Extract<AuthState, { mode: 'entra' }> }) {
  const [busy, setBusy] = useState(false)
  return (
    <Centered>
      <BrandMark className="mb-5 size-11" />
      <h1 className="text-xl font-semibold tracking-tight">Sign in to Docent</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        Use your work account to chat with your organization's documents.
      </p>
      {auth.error && (
        <p role="alert" className="mt-4 w-full rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-left text-sm text-destructive">
          Sign-in didn't complete. {friendlySignInError(auth.error)}
        </p>
      )}
      <Button
        size="lg"
        className="mt-6 w-full"
        disabled={busy}
        onClick={() => {
          setBusy(true)
          void auth.signIn()
        }}
      >
        <svg viewBox="0 0 21 21" aria-hidden className="size-4">
          <rect x="1" y="1" width="9" height="9" fill="#f25022" />
          <rect x="11" y="1" width="9" height="9" fill="#7fba00" />
          <rect x="1" y="11" width="9" height="9" fill="#00a4ef" />
          <rect x="11" y="11" width="9" height="9" fill="#ffb900" />
        </svg>
        {busy ? 'Redirecting…' : 'Sign in with Microsoft'}
      </Button>
    </Centered>
  )
}

function Unavailable({ onRetry }: { onRetry: () => void }) {
  return (
    <Centered>
      <BrandMark className="mb-5 size-11" />
      <h1 className="text-xl font-semibold tracking-tight">Docent can't be reached</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        The service may be starting up or temporarily unavailable.
      </p>
      <Button className="mt-6" variant="outline" onClick={onRetry}>
        Try again
      </Button>
    </Centered>
  )
}

// Back from the Microsoft sign-in page restores this page from the back/forward cache,
// frozen mid-redirect ("Redirecting…"). Load it fresh instead.
window.addEventListener('pageshow', (event) => {
  if (event.persisted) window.location.reload()
})

// After a deploy, an open tab asks for code split into files that no longer exist (the
// PDF viewer). Reload once to pick up the new version instead of showing an error.
window.addEventListener('vite:preloadError', (event) => {
  try {
    if (sessionStorage.getItem('docent:reloaded-for-update')) return
    sessionStorage.setItem('docent:reloaded-for-update', '1')
  } catch {
    return
  }
  event.preventDefault()
  window.location.reload()
})
window.setTimeout(() => {
  try {
    sessionStorage.removeItem('docent:reloaded-for-update')
  } catch {
    // Storage blocked: nothing to clean up.
  }
}, 30_000)

const root = createRoot(document.getElementById('root')!)

async function boot() {
  let config: AppConfig
  let auth: AuthState
  try {
    const response = await fetch('/api/config')
    if (!response.ok) throw new Error(String(response.status))
    config = (await response.json()) as AppConfig
    setMaxUploadMb(config.max_upload_mb)
    auth = await initAuth(config)
  } catch {
    root.render(
      <ThemeProvider attribute="class" defaultTheme="system" enableSystem>
        <Unavailable onRetry={() => void boot()} />
      </ThemeProvider>,
    )
    return
  }
  root.render(
    <StrictMode>
      <Providers auth={auth}>
        {auth.mode === 'entra' && !auth.account ? <SignIn auth={auth} /> : <App />}
      </Providers>
    </StrictMode>,
  )
}

void boot()
