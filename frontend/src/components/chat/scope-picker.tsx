import { ChevronDown, Files, FileText } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useDocuments } from '@/hooks/use-documents'
import { displayName } from '@/lib/format'
import { cn } from '@/lib/utils'

interface ScopePickerProps {
  /** Selected document ids. Empty means all documents. */
  value: string[]
  onChange: (ids: string[]) => void
  align?: 'start' | 'end'
  className?: string
}

export function scopeLabel(ids: string[], names: Map<string, string>): string {
  if (ids.length === 0) return 'All documents'
  const known = ids.filter((id) => names.has(id))
  if (known.length === 0) return names.size ? 'Deleted document' : 'All documents'
  if (known.length === 1) return displayName(names.get(known[0]) ?? '')
  return `${known.length} documents`
}

/** Keep the menu open while toggling, so several documents can be picked in one go. */
const keepOpen = (event: Event) => event.preventDefault()

export function ScopePicker({ value, onChange, align = 'start', className }: ScopePickerProps) {
  const { data: documents } = useDocuments()
  const ready = (documents ?? []).filter((d) => d.status === 'ready')
  const names = new Map((documents ?? []).map((d) => [d.id, d.filename]))
  const selected = new Set(value.filter((id) => names.has(id)))
  // Only an empty scope means everything. A chat scoped to documents that were since
  // deleted searches nothing until the scope is changed, so it must not look like "All".
  const all = value.length === 0
  const orphaned = !all && selected.size === 0 && names.size > 0

  const toggle = (id: string) => {
    // From "all", picking a document narrows the scope to just that one.
    const next = all || orphaned ? new Set<string>() : new Set(selected)
    if (!all && next.has(id)) next.delete(id)
    else next.add(id)
    // Selecting every document (or none) means "all", which stays right as new PDFs arrive.
    onChange(next.size === 0 || next.size === ready.length ? [] : [...next])
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={cn(
            'pressable inline-flex h-7 max-w-[45vw] items-center sm:max-w-[240px] gap-1.5 rounded-full border bg-background px-2.5 text-xs font-medium text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 data-[state=open]:bg-muted data-[state=open]:text-foreground',
            className,
          )}
          aria-label={`Answer from: ${scopeLabel(value, names)}. Change`}
        >
          {all ? <Files className="size-3.5 shrink-0" /> : <FileText className="size-3.5 shrink-0" />}
          <span className="truncate">{scopeLabel(value, names)}</span>
          <ChevronDown className="size-3 shrink-0 opacity-60" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align={align} className="w-72">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Answer from</DropdownMenuLabel>
        <DropdownMenuCheckboxItem checked={all} onCheckedChange={() => onChange([])} onSelect={keepOpen}>
          <Files className="text-muted-foreground" />
          All documents
        </DropdownMenuCheckboxItem>
        {ready.length > 0 && <DropdownMenuSeparator />}
        <div className="max-h-64 overflow-y-auto">
          {ready.map((doc) => (
            <DropdownMenuCheckboxItem
              key={doc.id}
              checked={all || selected.has(doc.id)}
              onCheckedChange={() => toggle(doc.id)}
              onSelect={keepOpen}
              title={doc.filename}
            >
              <FileText className="text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">{displayName(doc.filename)}</span>
            </DropdownMenuCheckboxItem>
          ))}
        </div>
        {ready.length === 0 && (
          <p className="px-2 py-2 text-xs text-muted-foreground">No processed documents yet.</p>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
