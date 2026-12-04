import { cn } from '@/lib/utils'

export function BrandMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className={cn('size-7 text-brand', className)}>
      <rect width="24" height="24" rx="7" fill="currentColor" />
      <path
        d="M8.25 6.75h3.9a5.25 5.25 0 0 1 0 10.5h-3.9z"
        fill="none"
        stroke="var(--brand-foreground)"
        strokeWidth="1.9"
        strokeLinejoin="round"
      />
      <circle cx="12.1" cy="12" r="1.6" fill="var(--brand-foreground)" />
    </svg>
  )
}

export function Brand() {
  return (
    <div className="flex items-center gap-2 select-none">
      <BrandMark />
      <span className="text-[15px] font-semibold tracking-tight">Docent</span>
    </div>
  )
}
