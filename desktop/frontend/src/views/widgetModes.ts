// Only these native pairs have an embeddable full view using the same source.
// Preserve the source type and params in the file while changing presentation.
const fullViews = new Map([
  ['home-week', 'calendar'], ['calendar', 'calendar'],
  ['home-tasks', 'todo-list'], ['todo-list', 'todo-list'],
  ['home-brief', 'muse-brief'],
])
export const fullViewFor = (type: string) => fullViews.get(type)
export function embeddedType(opts: Record<string, string>) {
  const type = opts.type ?? ''
  return opts.dashMode === 'full' ? fullViewFor(type) ?? type : type
}

// Avoid reserializing the entire fence. Authored params and comments survive.
export function withViewMode(content: string, full: boolean): string {
  const source = content.replace(/^[ \t]*dashMode[ \t]*:.*(?:\r?\n|$)/gm, '')
  return full ? source.replace(/(```view[^\r\n]*)(\r?\n)/, '$1$2dashMode: full$2') : source
}

// TodoList updates the selected list and the current tab with separate patches.
// Empty strings explicitly clear a field when returning to all sources.
export function viewOptions(current: Record<string, string>, patch: Record<string, unknown>) {
  const type = current.type
  const next: Record<string, string> = embeddedType(current) === 'todo-list' ? { ...current } : { type }
  if (current.dashMode === 'full' && fullViewFor(type)) next.dashMode = 'full'
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'type' || (key === 'dashMode' && fullViewFor(type))) continue
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') next[key] = String(value)
  }
  return next
}
