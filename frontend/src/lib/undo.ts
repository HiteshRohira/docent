import { toast } from 'sonner'

const UNDO_MS = 5000

// Deletes still inside their undo window. If the tab closes first, send them right away
// (the requests use keepalive), so a deleted item doesn't come back on the next visit.
const pending = new Set<() => void>()
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => {
    for (const run of [...pending]) run()
  })
}

/** Send any deletes still waiting on their Undo toast, e.g. before signing out. */
export function flushPendingDeletes() {
  for (const run of [...pending]) run()
}

/**
 * Delete with an Undo toast instead of a confirmation dialog: the item disappears at once,
 * and the server delete only happens when the toast goes away without Undo being pressed.
 */
export function deleteWithUndo({
  message,
  hide,
  restore,
  commit,
}: {
  message: string
  hide: () => void
  restore: () => void
  commit: () => Promise<void>
}) {
  hide()
  let settled = false
  const run = () => {
    pending.delete(run)
    if (settled) return
    settled = true
    void commit()
  }
  pending.add(run)
  toast(message, {
    duration: UNDO_MS,
    action: {
      label: 'Undo',
      onClick: () => {
        settled = true
        pending.delete(run)
        restore()
      },
    },
    onAutoClose: run,
    onDismiss: run,
  })
}
