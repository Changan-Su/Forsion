import { modeOf, presentations, type WidgetMode } from '../builtins/widgetCatalog'

export const fullViewFor = (type: string) => presentations.get(type)?.workspace
export function embeddedType(opts: Record<string, string>, autoExpanded = false) {
  const type = opts.type ?? ''
  return opts.dashMode === 'full' || (opts.dashMode === 'auto' && autoExpanded) ? fullViewFor(type) ?? type : type
}

// Edit only owned scalar lines. Preserve comments, line endings and provider parameters.
export function patchViewFields(content: string, patch: Record<string, string>) {
  const eol = content.includes('\r\n') ? '\r\n' : '\n'
  const lines = content.split(eol)
  const fields = Object.entries(patch).filter(([k, v]) => /^[a-zA-Z_][a-zA-Z0-9_-]*$/.test(k) && !/[\r\n]/.test(v))
  const keys = new Set(fields.map(([key]) => key))
  const kept = lines.filter(line => !keys.has(/^[ \t]*([\w-]+)[ \t]*:/.exec(line)?.[1] ?? ''))
  kept.splice(1, 0, ...fields.filter(([,v]) => v).map(([key, value]) => key + ': ' + value))
  return kept.join(eol)
}
export const withViewMode = (content: string, mode: WidgetMode) =>
  patchViewFields(content, { dashMode: mode === 'summary' ? '' : mode })

// Old full-size home task cards inherited the workspace's "all" default.
// Resolve it once before switching presentation so the visible scope never changes.
export function defaultTaskView(type: string, mode?: string) {
  return type === 'home-tasks' && mode !== 'full' ? 'today' : 'all'
}
export function configureView(content: string, opts: Record<string, string>, mode: WidgetMode, fields: Record<string, string> = {}) {
  const changes = Object.fromEntries(Object.entries(fields).filter(([key, value]) => value !== (opts[key] ?? '')))
  if (modeOf(opts.dashMode) !== mode) {
    changes.dashMode = mode === 'summary' ? '' : mode
    if (opts.type === 'home-tasks' && !opts.view && !changes.view) changes.view = defaultTaskView(opts.type, opts.dashMode)
  }
  return Object.keys(changes).length ? patchViewFields(content, changes) : content
}

export function viewOptions(current: Record<string, string>, patch: Record<string, unknown>) {
  const type = current.type
  const next: Record<string, string> = fullViewFor(type) ? { ...current } : { type }
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'type' || (key === 'dashMode' && fullViewFor(type))) continue
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') next[key] = String(value)
  }
  return next
}
