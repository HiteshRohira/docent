import { SquarePen } from 'lucide-react'
import { useNavigate } from 'react-router'
import { Brand } from '@/components/brand'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { UserMenu } from '@/components/user-menu'
import { isMac } from '@/lib/keys'
import { setMobileNavOpen } from '@/lib/ui-state'
import { ConversationList } from './conversation-list'
import { DocumentList } from './document-list'

export function Sidebar() {
  const navigate = useNavigate()
  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-sidebar text-sidebar-foreground">
      <div className="flex h-14 shrink-0 items-center justify-between px-4">
        <Brand />
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="New chat"
              onClick={() => {
                setMobileNavOpen(false)
                navigate('/')
              }}
            >
              <SquarePen />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="right">
            New chat <kbd className="ml-1 opacity-60">{isMac ? '⌘⇧O' : 'Ctrl+Shift+O'}</kbd>
          </TooltipContent>
        </Tooltip>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <DocumentList />
        <ConversationList />
      </ScrollArea>
      <div className="shrink-0 border-t border-sidebar-border p-2">
        <UserMenu />
      </div>
    </div>
  )
}
