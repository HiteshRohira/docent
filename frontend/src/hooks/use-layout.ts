import { useViewer } from '@/lib/ui-state'
import { useDesktop, useRoomy } from './use-media-query'

/**
 * Whether the sidebar is docked beside the content. Below 1024px it lives in a sheet. While
 * the PDF viewer is open on screens narrower than 1536px it moves into the sheet too, so
 * the chat keeps a readable width next to the document.
 */
export function useSidebarDocked(): boolean {
  const desktop = useDesktop()
  const roomy = useRoomy()
  const viewerOpen = useViewer() !== null
  return desktop && (roomy || !viewerOpen)
}
