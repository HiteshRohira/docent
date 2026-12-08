import { createStore, useStore } from './store'

export interface ViewerTarget {
  documentId: string
  page: number
  /** The file's name, for when the document is no longer in the library. */
  filename?: string
  /** Passage to highlight on the page (the cited text). */
  highlight?: string
  /** Changes on every open, so re-opening the same citation scrolls to it again. */
  nonce: number
}

const viewer = createStore<ViewerTarget | null>(null)
const mobileNav = createStore(false)

export function openViewer(target: Omit<ViewerTarget, 'nonce'>) {
  viewer.set({ ...target, nonce: Date.now() })
}

export function closeViewer() {
  viewer.set(null)
}

export function setViewerPage(page: number) {
  viewer.set((current) => (current ? { ...current, page, highlight: undefined } : current))
}

export function useViewer(): ViewerTarget | null {
  return useStore(viewer, (state) => state)
}

export function setMobileNavOpen(open: boolean) {
  mobileNav.set(open)
}

export function useMobileNavOpen(): boolean {
  return useStore(mobileNav, (state) => state)
}

/** Focus the sheet itself on open, not its first button: that would pop the button's
 * tooltip and make the first Escape close the tooltip instead of the sheet. */
export function focusSheet(event: Event) {
  event.preventDefault()
  ;(event.currentTarget as HTMLElement).focus()
}
