import { textFingerprint } from '@amadeus-shared/writeConflict'
import { WORK_READ, WORK_WRITE } from '../../desktop/shared/memberData'

// One file view per plugin activation. Older plugins do not pass a base on save.
// A successful write consumes its read. A new revision observed by a background
// read cannot authorize overwriting content from another tab.
export function memberFiles(plugin: string, generation: number, allowed: boolean,
  operation: (channel: string, args: unknown[]) => Promise<unknown>,
  recovery?: { onRecovery?: (completed: boolean) => void }) {
  const bases = new Map<string, string | null>()
  const readable = new Set<string>()
  const blocked = new Set<string>()
  function check(path: string) {
    if (!allowed || blocked.has(path)) throw Error('Member work file unavailable')
  }
  let ready: Promise<void> | undefined
  function recover() {
    if (!recovery) return
    return ready ??= (async () => {
      try {
        const pending = await operation(WORK_READ, [plugin, generation, null])
        if (pending === null) return
        if (typeof pending !== 'string' || await operation(WORK_WRITE, [plugin, generation, null, pending]) !== true)
          throw Error('Work file needs recovery')
      } catch (e) { recovery.onRecovery?.(false); throw e }
      recovery.onRecovery?.(true)
    })()
  }
  async function save(path: string, text: string, base: string | null) {
    const args = [plugin, generation, path, text, base]
    if (!recovery) return operation(WORK_WRITE, args)
    const id = crypto.randomUUID()
    try { return await operation(WORK_WRITE, [...args, id]) }
    catch (err) {
      // Resolve only an accepted request, never issue another create on a lost reply.
      try { return await operation(WORK_WRITE, [plugin, generation, null, id]) }
      catch { throw err }
    }
  }
  return {
    async read(path: string) {
      check(path)
      // Discovery may probe old locations. Unmounted paths are absent from this
      // view. Actual read failures inside the mount must always propagate.
      if (!path.startsWith('Plugins/' + plugin + '/')) return null
      try {
        await recover()
        const text = await operation(WORK_READ, [plugin, generation, path])
        if (text !== null && typeof text !== 'string') throw Error('Invalid work file response')
        const base = text === null ? null : textFingerprint(text)
        if (bases.has(path) && bases.get(path) !== base) throw Error('Work file changed. Reload before editing.')
        bases.set(path, base)
        readable.add(path)
        return text
      } catch (error) {
        blocked.add(path)
        throw error
      }
    },
    async write(path: string, text: string, create: boolean) {
      check(path)
      if (!create && bases.has(path) && !readable.has(path)) throw Error('Read work file before saving')
      const base = create ? null : bases.get(path) ?? null
      if (!create) readable.delete(path)
      try {
        await recover()
        const ok = await save(path, text, base)
        if (ok === false && create) return false
        if (ok !== true) throw Error('Work file changed. Reload before editing.')
        readable.delete(path)
        bases.set(path, textFingerprint(text))
        return true
      } catch (error) {
        blocked.add(path)
        throw error
      }
    },
  }
}
