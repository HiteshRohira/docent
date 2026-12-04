import { useSyncExternalStore } from 'react'

export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const list = window.matchMedia(query)
      list.addEventListener('change', onChange)
      return () => list.removeEventListener('change', onChange)
    },
    () => window.matchMedia(query).matches,
    () => false,
  )
}

/** Wide enough for a docked sidebar, and for the PDF viewer beside the chat. */
export const useDesktop = () => useMediaQuery('(min-width: 1024px)')
/** Wide enough for sidebar, chat and PDF viewer all at once. */
export const useRoomy = () => useMediaQuery('(min-width: 1536px)')
