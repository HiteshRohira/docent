import { MoreHorizontal, Pencil, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Skeleton } from '@/components/ui/skeleton'
import {
  useConversations,
  useDeleteConversation,
  useUpdateConversation,
} from '@/hooks/use-conversations'
import { useActiveStream } from '@/lib/chat-stream'
import { groupByDate } from '@/lib/format'
import type { Conversation } from '@/lib/types'
import { setMobileNavOpen } from '@/lib/ui-state'
import { cn } from '@/lib/utils'

function RenameInput({ conversation, onDone }: { conversation: Conversation; onDone: () => void }) {
  const update = useUpdateConversation()
  const input = useRef<HTMLInputElement>(null)
  const [value, setValue] = useState(conversation.title)

  useEffect(() => {
    input.current?.focus()
    input.current?.select()
  }, [])

  const save = () => {
    const title = value.trim()
    if (title && title !== conversation.title) update.mutate({ id: conversation.id, title })
    onDone()
  }

  return (
    <input
      ref={input}
      value={value}
      maxLength={200}
      aria-label="Chat title"
      onChange={(event) => setValue(event.target.value)}
      onBlur={save}
      onKeyDown={(event) => {
        if (event.key === 'Enter') save()
        if (event.key === 'Escape') onDone()
      }}
      className="h-8 w-full rounded-md border border-ring bg-background px-2 text-sm outline-none ring-2 ring-ring/30"
    />
  )
}

function ConversationRow({
  conversation,
  active,
  onDelete,
}: {
  conversation: Conversation
  active: boolean
  onDelete: (conversation: Conversation) => void
}) {
  const [renaming, setRenaming] = useState(false)
  const link = useRef<HTMLAnchorElement>(null)
  const streaming = Boolean(useActiveStream(conversation.id))

  if (renaming) {
    return (
      <div className="px-1">
        <RenameInput
          conversation={conversation}
          onDone={() => {
            setRenaming(false)
            // Put focus back on the chat's link, not <body>, so keyboard users stay in place.
            requestAnimationFrame(() => link.current?.focus())
          }}
        />
      </div>
    )
  }

  return (
    <div
      className={cn(
        'group/chat relative flex h-8 items-center rounded-lg transition-colors duration-150 hover:bg-sidebar-accent',
        active && 'bg-sidebar-accent',
      )}
    >
      <Link
        ref={link}
        to={`/c/${conversation.id}`}
        onClick={() => setMobileNavOpen(false)}
        className={cn(
          'flex h-full min-w-0 flex-1 items-center gap-2 rounded-lg px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
          active ? 'font-medium text-foreground' : 'text-foreground/80',
        )}
        aria-current={active ? 'page' : undefined}
      >
        <span className="truncate">{conversation.title}</span>
        {streaming && (
          <span className="ml-auto size-1.5 shrink-0 animate-pulse rounded-full bg-brand" aria-label="Answering" />
        )}
      </Link>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={`Actions for ${conversation.title}`}
            className="mr-1 shrink-0 data-[state=open]:opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/chat:opacity-100 [@media(hover:hover)]:focus-visible:opacity-100"
          >
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-40">
          <DropdownMenuItem onSelect={() => setRenaming(true)}>
            <Pencil /> Rename
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={() => onDelete(conversation)}>
            <Trash2 /> Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

export function ConversationList() {
  const { data: conversations, isPending, isError, refetch } = useConversations()
  const { conversationId } = useParams()
  const navigate = useNavigate()
  const remove = useDeleteConversation()
  const onDelete = (conversation: Conversation) => {
    const wasOpen = conversation.id === conversationId
    remove(conversation, {
      onHide: () => wasOpen && navigate('/'),
      onRestore: () => wasOpen && navigate(`/c/${conversation.id}`),
    })
  }

  return (
    <section aria-labelledby="chats-heading" className="mt-4 px-2 pb-3">
      <h2 id="chats-heading" className="flex h-8 items-center px-2 text-xs font-medium text-muted-foreground">
        Chats
      </h2>
      {isPending ? (
        <div className="space-y-2 px-2 py-1">
          <Skeleton className="h-3.5 w-4/5" />
          <Skeleton className="h-3.5 w-3/5" />
          <Skeleton className="h-3.5 w-2/3" />
        </div>
      ) : isError && !conversations ? (
        <div className="px-2 py-1 text-xs text-muted-foreground">
          Couldn&apos;t load chats.{' '}
          <button type="button" className="font-medium text-foreground underline" onClick={() => void refetch()}>
            Retry
          </button>
        </div>
      ) : !conversations?.length ? (
        <p className="px-2 py-1 text-xs text-muted-foreground">
          Your chats will appear here.
        </p>
      ) : (
        <div className="space-y-3">
          {groupByDate(conversations, (c) => c.updated_at).map(([group, items]) => (
            <div key={group}>
              <h3 className="px-2 pb-1 text-[11px] font-medium text-muted-foreground/80">{group}</h3>
              <ul className="space-y-px">
                {items.map((conversation) => (
                  <li key={conversation.id}>
                    <ConversationRow
                      conversation={conversation}
                      active={conversation.id === conversationId}
                      onDelete={onDelete}
                    />
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}

    </section>
  )
}
