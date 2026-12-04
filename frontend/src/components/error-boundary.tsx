import { AlertTriangle } from 'lucide-react'
import { Component, type ErrorInfo, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'

interface Props {
  children: ReactNode
  /** Rendered instead of the default panel when something below throws. */
  fallback?: (reset: () => void) => ReactNode
  /** Reset automatically when this value changes (e.g. the route or document id). */
  resetKey?: unknown
}

interface State {
  error: Error | null
  resetKey: unknown
}

/** Keeps one broken panel from taking down the whole app. */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, resetKey: this.props.resetKey }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error }
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    return props.resetKey !== state.resetKey ? { error: null, resetKey: props.resetKey } : null
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(error, info.componentStack)
  }

  reset = () => this.setState({ error: null })

  render() {
    if (!this.state.error) return this.props.children
    if (this.props.fallback) return this.props.fallback(this.reset)
    return <ErrorPanel onRetry={this.reset} />
  }
}

export function ErrorPanel({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
      <AlertTriangle className="size-6 text-muted-foreground" />
      <p className="font-medium">Something went wrong here</p>
      <p className="max-w-sm text-sm text-muted-foreground">
        Try again, or reload the page if this keeps happening.
      </p>
      <Button variant="outline" size="sm" onClick={onRetry}>
        Try again
      </Button>
    </div>
  )
}
