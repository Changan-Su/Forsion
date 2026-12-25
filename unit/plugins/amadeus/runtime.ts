import { memberFile } from './memberFiles'
import { WORK_READ, WORK_WRITE } from '../../../desktop/shared/memberData'
import { IPC } from '@amadeus-shared/ipc'
import { resolve } from 'node:path'
import { readFile } from 'node:fs/promises'
import { isSafePluginExt } from '@amadeus-shared/pluginFiles'
import { createLocalVault } from '../../localVault'
import type { RuntimeContext, LocalRuntime } from '../../runtimeTypes'

export async function createRuntime(context: RuntimeContext): Promise<LocalRuntime> {
  const vault = await createLocalVault({ root: resolve(context.workspaceDir, 'vault'), stateDir: context.dataDir, log: context.log })
  let ready = false
  let finishInitialization!: () => void
  const initialized = new Promise<void>((resolve) => { finishInitialization = resolve })
  let closed = false
  // Member calls are serialized by the host. Never share an index, watcher or last-page state with the owner.
  type Slot = { vault: ReturnType<typeof createLocalVault>; timer?: NodeJS.Timeout }
  const retiring = new Map<string, Promise<void>>()
  const members = new Map<string, Slot>()
  return {
    // The listener can already be accepting requests while Unit assembles its
    // plugins. Do not expose note discovery until file-type declarations exist.
    vault: { ...vault, call: async (...args) => {
      await initialized
      if (closed) throw new Error('Local vault is closed')
      return vault.call(...args)
    } },
    memberWorkFiles: true,
    memberNotes: async (dir, channel, args, guard) => {
      if (closed) throw Error('Runtime stopped')
      await retiring.get(dir)
      if (closed) throw Error('Runtime stopped')
      let slot = members.get(dir)
      if (!slot) {
        slot = { vault: createLocalVault({ root: resolve(dir, 'notes'), stateDir: resolve(dir, 'state') }) }
        members.set(dir, slot)
      }
      clearTimeout(slot.timer)
      let personal
      try { personal = await slot.vault }
      catch (error) { members.delete(dir); throw error }
      try {
        if (closed) throw Error('Runtime stopped')
        if (channel === WORK_READ || channel === WORK_WRITE) {
          return await memberFile(personal, channel, args, async () => {
            await guard()
            if (closed) throw Error('Runtime stopped')
          })
        }
        if (channel === IPC.writeTextFile) {
          if (typeof args[0] !== 'string' || !/\.md$/i.test(args[0]) || typeof args[1] !== 'string') throw Error('Expected Markdown')
          const opts = args[2] as { expectedRoot?: string; base?: string; create?: boolean } | undefined
          if (opts?.create !== true && typeof opts?.base !== 'string') throw Error('Missing text baseline')
          if (opts?.expectedRoot != null && opts.expectedRoot !== '/notes') throw Error('Unknown vault')
          if (opts?.expectedRoot === '/notes') args[2] = { ...opts, expectedRoot: personal.root() }
          return await personal.guardedTextWrite(args, async () => {
            await guard()
            if (closed) throw Error('Runtime stopped')
          })
        }
        await guard()
        const result = await personal.call(channel, args)
        return channel === IPC.restoreVault ? { ...result as object, root: '/notes' } : result
      } finally {
        if (!closed) slot.timer = setTimeout(() => {
          members.delete(dir)
          retiring.set(dir, personal.close().catch(() => {}).finally(() => { retiring.delete(dir) }))
        }, 120_000).unref()
      }
    },
    setPackages: async (roots: string[], installedRoots: string[] = roots) => {
      const extensions: string[] = []
      for (const root of new Set(installedRoots)) {
        try {
          const manifest = JSON.parse(await readFile(resolve(root, 'manifest.json'), 'utf8')) as { fileExtensions?: unknown }
          if (Array.isArray(manifest.fileExtensions)) extensions.push(...manifest.fileExtensions.filter(isSafePluginExt))
        } catch { /* A broken or disabled plugin must not remove existing tombstones. */ }
      }
      await vault.setPluginFileExtensions(extensions)
      if (!ready) { ready = true; finishInitialization() }
    },
    close: async () => {
      closed = true
      finishInitialization()
      const closing = Array.from(members.values(), slot => {
        clearTimeout(slot.timer)
        return slot.vault.then(v => v.close())
      })
      members.clear()
      await Promise.all([...closing, ...retiring.values(), vault.close()])
    },
  }
}
