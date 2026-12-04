import { toast } from 'sonner'

const UNDO_MS = 5000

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
    if (settled) return
    settled = true
    void commit()
  }
  toast(message, {
    duration: UNDO_MS,
    action: {
      label: 'Undo',
      onClick: () => {
        settled = true
        restore()
      },
    },
    onAutoClose: run,
    onDismiss: run,
  })
}
