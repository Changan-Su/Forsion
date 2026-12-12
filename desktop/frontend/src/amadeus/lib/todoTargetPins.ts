/** Card destinations follow the same path broadcasts as open database tabs. A deleted destination stays retired. */
export const TODO_PIN_PREFIX = 'forsion_iui_todo_target:'
export type TodoPin = { root: string; path: string; side: 'local' | 'cloud'; rows?: string[]; deleted?: boolean }

export function readTodoPin(key: string): TodoPin | null | undefined {
  try {
    const raw = localStorage.getItem(key)
    if (raw === null) return null
    const v = JSON.parse(raw)
    if (v?.v === 1 && typeof v.root === 'string' && v.root && typeof v.path === 'string' && v.path &&
        (v.deleted === undefined || typeof v.deleted === 'boolean') &&
        (v.rows === undefined || (Array.isArray(v.rows) && v.rows.length && v.rows.every((id: unknown) => typeof id === 'string' && /^iui-[0-9a-f]{20}$/.test(id)))) &&
        (v.side === 'local' || v.side === 'cloud')) return v
  } catch { /* do not overwrite a pin we could not read */ }
  return undefined
}

export function remapTodoPins(root: string | null, side: string, from: string, kind: 'file' | 'prefix', to: string | null): void {
  if (!root || (kind === 'file' && !/\.db$/i.test(from))) return
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (!key?.startsWith(TODO_PIN_PREFIX)) continue
      const pin = readTodoPin(key)
      if (!pin || pin.deleted || pin.root !== root || pin.side !== side || pin.path.includes('://')) continue
      if (kind === 'file' ? pin.path !== from : !pin.path.startsWith(from + '/')) continue
      const patch = to ? { path: to + pin.path.slice(from.length) } : { deleted: true }
      localStorage.setItem(key, JSON.stringify({ ...pin, ...patch }))
    }
  } catch { /* An unmigrated pin still has to pass the row identity check before use. */ }
}
