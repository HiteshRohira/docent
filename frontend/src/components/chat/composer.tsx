import { ArrowUp, Square } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import {
  forwardRef,
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { cn } from '@/lib/utils'

export interface ComposerHandle {
  focus: () => void
  setValue: (value: string) => void
}

interface ComposerProps {
  onSend: (text: string) => void
  onStop?: () => void
  streaming?: boolean
  disabled?: boolean
  placeholder?: string
  autoFocus?: boolean
  /** Controls on the left of the toolbar (e.g. the document scope picker). */
  leading?: ReactNode
  hint?: ReactNode
}

const MAX_HEIGHT = 220
// The chat service rejects longer questions.
const MAX_CHARS = 4000

export const Composer = forwardRef<ComposerHandle, ComposerProps>(function Composer(
  { onSend, onStop, streaming = false, disabled = false, placeholder, autoFocus, leading, hint },
  ref,
) {
  const textarea = useRef<HTMLTextAreaElement>(null)
  const [value, setValue] = useState('')
  const length = value.trim().length
  const tooLong = length > MAX_CHARS
  const canSend = length > 0 && !tooLong && !disabled && !streaming

  const resize = useCallback(() => {
    const el = textarea.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT)}px`
    el.style.overflowY = el.scrollHeight > MAX_HEIGHT ? 'auto' : 'hidden'
  }, [])

  useLayoutEffect(resize, [value, resize])

  useImperativeHandle(ref, () => ({
    focus: () => textarea.current?.focus(),
    setValue: (next) => {
      setValue(next)
      requestAnimationFrame(() => {
        const el = textarea.current
        if (!el) return
        el.focus()
        el.setSelectionRange(next.length, next.length)
      })
    },
  }))

  const submit = () => {
    if (!canSend) return
    onSend(value.trim())
    setValue('')
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        submit()
      }}
      className={cn(
        'relative rounded-2xl border bg-card shadow-[0_1px_2px_rgb(0_0_0/0.04),0_4px_16px_-4px_rgb(0_0_0/0.06)] transition-[border-color,box-shadow] duration-150',
        'focus-within:border-ring/60 focus-within:shadow-[0_1px_2px_rgb(0_0_0/0.04),0_6px_20px_-6px_rgb(0_0_0/0.1)]',
        disabled && 'opacity-70',
      )}
    >
      <label htmlFor="composer" className="sr-only">
        Ask a question about your documents
      </label>
      <textarea
        id="composer"
        ref={textarea}
        rows={1}
        value={value}
        autoFocus={autoFocus}
        disabled={disabled}
        placeholder={placeholder ?? 'Ask anything about your documents…'}
        aria-invalid={tooLong || undefined}
        aria-describedby={length > MAX_CHARS - 500 ? 'composer-count' : undefined}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault()
            submit()
          } else if (event.key === 'Escape' && streaming) {
            event.preventDefault()
            onStop?.()
          }
        }}
        className="block max-h-[220px] min-h-[52px] w-full resize-none bg-transparent px-4 pt-3.5 pb-1 text-base leading-6 sm:text-[15px] outline-none placeholder:text-muted-foreground/80 disabled:cursor-not-allowed"
      />
      <div className="flex items-center gap-2 px-2.5 pb-2.5">
        <div className="flex min-w-0 flex-1 items-center gap-2">{leading}</div>
        {length > MAX_CHARS - 500 ? (
          <div
            id="composer-count"
            aria-live="polite"
            className={cn('text-xs tabular-nums', tooLong ? 'text-destructive' : 'text-muted-foreground')}
          >
            {tooLong
              ? `${(length - MAX_CHARS).toLocaleString()} characters over the limit`
              : `${(MAX_CHARS - length).toLocaleString()} characters left`}
          </div>
        ) : (
          hint && <div className="hidden text-xs text-muted-foreground sm:block">{hint}</div>
        )}
        <button
          type={streaming ? 'button' : 'submit'}
          onClick={streaming ? onStop : undefined}
          disabled={!streaming && !canSend}
          aria-label={streaming ? 'Stop answering' : 'Send'}
          className={cn(
            'pressable relative grid size-8 shrink-0 place-items-center overflow-hidden rounded-full outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
            streaming || canSend
              ? 'bg-foreground text-background hover:bg-foreground/85'
              : 'bg-muted text-muted-foreground',
          )}
        >
          <AnimatePresence initial={false} mode="popLayout">
            <motion.span
              key={streaming ? 'stop' : 'send'}
              initial={{ opacity: 0, scale: 0.6, filter: 'blur(2px)' }}
              animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
              exit={{ opacity: 0, scale: 0.6, filter: 'blur(2px)' }}
              transition={{ duration: 0.15, ease: [0.23, 1, 0.32, 1] }}
              className="grid place-items-center"
            >
              {streaming ? (
                <Square className="size-3 fill-current" />
              ) : (
                <ArrowUp className="size-4" strokeWidth={2.25} />
              )}
            </motion.span>
          </AnimatePresence>
        </button>
      </div>
    </form>
  )
})
