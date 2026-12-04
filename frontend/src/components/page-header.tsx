import { Menu } from 'lucide-react'
import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { useSidebarDocked } from '@/hooks/use-layout'
import { setMobileNavOpen } from '@/lib/ui-state'
import { cn } from '@/lib/utils'

export function PageHeader({ children, className }: { children?: ReactNode; className?: string }) {
  const docked = useSidebarDocked()
  return (
    <header className={cn('flex h-14 shrink-0 items-center gap-2 px-3 sm:px-4', className)}>
      {!docked && (
        <Button
          size="icon-sm"
          variant="ghost"
          className="touch-target"
          aria-label="Open menu"
          onClick={() => setMobileNavOpen(true)}
        >
          <Menu />
        </Button>
      )}
      {children}
    </header>
  )
}
