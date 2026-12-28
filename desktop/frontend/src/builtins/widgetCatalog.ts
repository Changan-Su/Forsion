import type { DashboardCardSize } from '@lcl/engine'

export type WidgetMode = 'auto' | 'summary' | 'full'
export type WidgetPresentation = {
  view: string
  workspace: string
  group: 'daily' | 'agent' | 'views'
  preview: 'tasks' | 'week' | 'agent'
  // Existing full views can have a separate compact face of their own.
  alternate?: boolean
  minWorkspace: readonly [number, number]
  settings?: 'tasks'
}

// The registry supplies metadata only. An entry never grants embedding rights.
export function createCatalog(entries: readonly WidgetPresentation[]) {
  const byType = new Map<string, WidgetPresentation>()
  for (const entry of entries) {
    if (byType.has(entry.view)) throw Error('Duplicate widget: ' + entry.view)
    byType.set(entry.view, entry)
    if (entry.alternate && entry.workspace !== entry.view) {
      if (byType.has(entry.workspace)) throw Error('Duplicate widget: ' + entry.workspace)
      byType.set(entry.workspace, { ...entry, view: entry.workspace, group: 'views' })
    }
  }
  return byType as ReadonlyMap<string, WidgetPresentation>
}

export const presentations = createCatalog([
  { view: 'home-tasks', workspace: 'todo-list', alternate: true, preview: 'tasks', group: 'daily', minWorkspace: [580, 440], settings: 'tasks' },
  { view: 'home-week', workspace: 'calendar', alternate: true, preview: 'week', group: 'daily', minWorkspace: [650, 480] },
  { view: 'home-brief', workspace: 'muse-brief', preview: 'agent', group: 'agent', minWorkspace: [520, 420] },
])
export const fullSizes: readonly DashboardCardSize[] = ['lg', 'full', 'workspace']
export const modeOf = (value?: string): WidgetMode => value === 'full' || value === 'auto' ? value : 'summary'
export function availableSizes(mode: WidgetMode, sizes: readonly DashboardCardSize[], type: string) {
  if (!presentations.has(type) || mode === 'summary') return sizes
  if (mode === 'full') return fullSizes
  const options: DashboardCardSize[] = type === 'home-tasks' ? ['sm'] : []
  return Array.from(new Set([...options, ...sizes, ...fullSizes]))
}
export function faceFor(type: string, mode: WidgetMode, width: number, height: number) {
  const spec = presentations.get(type)
  if (!spec || mode === 'summary') return 'summary'
  if (mode === 'full') {
    // The free canvas supplies no frame. Keep its original explicit choice.
    const minWidth = spec.workspace === 'calendar' ? 480 : 380
    return width > 0 && width < minWidth ? 'narrow' : 'full'
  }
  if (width >= spec.minWorkspace[0] && height >= spec.minWorkspace[1]) return 'full'
  if (type === 'home-tasks' && (width < 265 || height < 175)) return 'metric'
  if (type === 'home-tasks' && width >= 380 && height >= 360) return 'list'
  return 'summary'
}

export const libraryPriority = ['home-tasks', 'home-week', 'home-resume', 'home-brief', 'directory', 'text',
  'home-welcome', 'home-recent', 'home-clock', 'chart', 'stat', 'amadeus-db']
export function orderLibrary<T extends { id: string }>(items: T[]) {
  const rank = (item: T) => {
    const n = libraryPriority.indexOf(item.id)
    return n < 0 ? libraryPriority.length : n
  }
  return items.sort((a, b) => rank(a) - rank(b))
}
