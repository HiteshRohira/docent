import { useQueryClient } from '@tanstack/react-query'
import { ArrowUpRight, FileText } from 'lucide-react'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { displayName } from '@/lib/format'
import { prefetchPdf } from '@/lib/pdf'
import type { Source } from '@/lib/types'
import { openViewer } from '@/lib/ui-state'
import { cn } from '@/lib/utils'

export function openSource(source: Source) {
  openViewer({ documentId: source.document_id, page: source.page, highlight: source.content })
}

/** Handlers that start loading the PDF the moment a source is hovered or focused. */
function usePrefetch(source: Source) {
  const queryClient = useQueryClient()
  const prefetch = () => prefetchPdf(queryClient, source.document_id)
  return { onPointerEnter: prefetch, onFocus: prefetch }
}

/** Inline [n] marker. Hover (mouse) previews the passage; click opens the page. */
export function CitationMarker({ source }: { source: Source }) {
  const prefetch = usePrefetch(source)
  return (
    <HoverCard openDelay={120} closeDelay={80}>
      <HoverCardTrigger asChild>
        <button
          type="button"
          onClick={() => openSource(source)}
          {...prefetch}
          aria-label={`Source ${source.n}: ${source.filename}, page ${source.page}`}
          className="pressable touch-target mx-0.5 inline-flex h-[18px] min-w-[18px] translate-y-[-1px] items-center justify-center rounded-[5px] bg-brand-soft px-1 align-middle text-[11px] font-semibold text-brand tabular-nums outline-none hover:bg-brand hover:text-brand-foreground focus-visible:ring-2 focus-visible:ring-brand/40"
        >
          {source.n}
        </button>
      </HoverCardTrigger>
      <HoverCardContent side="top" align="start" className="w-80 p-0">
        <SourcePreview source={source} />
      </HoverCardContent>
    </HoverCard>
  )
}

function SourcePreview({ source }: { source: Source }) {
  return (
    <div className="text-sm">
      <div className="flex items-center gap-2 border-b px-3 py-2">
        <FileText className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate font-medium">{displayName(source.filename)}</span>
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">Page {source.page}</span>
      </div>
      <p className="line-clamp-6 px-3 py-2.5 text-[13px] leading-relaxed text-muted-foreground">
        {source.content}
      </p>
      <button
        type="button"
        onClick={() => openSource(source)}
        className="flex w-full items-center gap-1 border-t px-3 py-2 text-xs font-medium text-brand hover:bg-muted/60"
      >
        Open page {source.page} <ArrowUpRight className="size-3.5" />
      </button>
    </div>
  )
}

/** Sources under an answer, grouped by document: "handbook  1 p.3  2 p.5". */
export function SourceChips({ sources, className }: { sources: Source[]; className?: string }) {
  if (!sources.length) return null
  const groups = new Map<string, Source[]>()
  for (const source of sources) {
    groups.set(source.document_id, [...(groups.get(source.document_id) ?? []), source])
  }
  return (
    <div className={cn('flex flex-wrap items-center gap-1.5', className)}>
      {[...groups.values()].map((group) => (
        <div
          key={group[0].document_id}
          className="inline-flex max-w-full flex-wrap items-center gap-0.5 rounded-2xl border bg-background py-0.5 pr-0.5 pl-2.5 text-xs text-muted-foreground"
        >
          <FileText className="mr-1 size-3.5 shrink-0" />
          <span className="mr-1 max-w-[200px] truncate" title={group[0].filename}>
            {displayName(group[0].filename)}
          </span>
          {group.map((source) => (
            <SourceChip key={source.n} source={source} />
          ))}
        </div>
      ))}
    </div>
  )
}

function SourceChip({ source }: { source: Source }) {
  const prefetch = usePrefetch(source)
  return (
    <HoverCard openDelay={250} closeDelay={80}>
      <HoverCardTrigger asChild>
        <button
          type="button"
          onClick={() => openSource(source)}
          {...prefetch}
          aria-label={`Source ${source.n}: ${source.filename}, page ${source.page}`}
          className="pressable touch-target inline-flex h-6 items-center gap-1 rounded-full px-1.5 tabular-nums outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          <span className="grid size-4 place-items-center rounded-[4px] bg-brand-soft text-[10px] font-semibold text-brand">
            {source.n}
          </span>
          p. {source.page}
        </button>
      </HoverCardTrigger>
      <HoverCardContent side="top" align="start" className="w-80 p-0">
        <SourcePreview source={source} />
      </HoverCardContent>
    </HoverCard>
  )
}
