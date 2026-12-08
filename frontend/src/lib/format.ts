export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function displayName(filename: string): string {
  return filename.replace(/\.pdf$/i, '').trim() || 'Untitled'
}

/** A file name short enough for a toast: "a-very-long-name…-end.pdf". */
export function shortName(filename: string, max = 40): string {
  if (filename.length <= max) return filename
  const tail = Math.floor(max / 3)
  return `${filename.slice(0, max - tail - 1)}…${filename.slice(-tail)}`
}

const DAY = 24 * 60 * 60 * 1000

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

export type DateGroup = 'Today' | 'Yesterday' | 'Previous 7 days' | 'Previous 30 days' | 'Older'

export function dateGroup(iso: string, now = new Date()): DateGroup {
  const days = Math.round((startOfDay(now) - startOfDay(new Date(iso))) / DAY)
  if (days <= 0) return 'Today'
  if (days === 1) return 'Yesterday'
  if (days < 7) return 'Previous 7 days'
  if (days < 30) return 'Previous 30 days'
  return 'Older'
}

export function groupByDate<T>(items: T[], date: (item: T) => string): [DateGroup, T[]][] {
  const groups = new Map<DateGroup, T[]>()
  for (const item of items) {
    const key = dateGroup(date(item))
    const list = groups.get(key)
    if (list) list.push(item)
    else groups.set(key, [item])
  }
  return [...groups.entries()]
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`
}
