import { afterEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { IPC } from '@amadeus-shared/ipc'
import { registerVaultHandlers } from './vaultHandlers'
import { VaultManager } from './vaultManager'
import { VaultIndex } from './vaultIndex'

let root = ''

afterEach(async () => {
  vi.restoreAllMocks()
  if (root) await fs.rm(root, { recursive: true, force: true })
  root = ''
})

describe('vault structure refresh', () => {
  async function setup() {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'vault-handler-structure-'))
    const vault = new VaultManager()
    vault.setRoot(root)
    const index = new VaultIndex(vault)
    const build = vi.spyOn(index, 'build')
    const update = vi.spyOn(index, 'update')
    const handlers = new Map<string, (event: unknown, ...args: any[]) => unknown>()

    registerVaultHandlers({
      vault,
      index,
      handle: (channel, fn) => handlers.set(channel, fn),
      rememberPage: async () => {},
      notifyAll: () => {},
    })
    return { handlers, build, update, index, vault }
  }

  it.each([IPC.newPage, IPC.writeTextFile])('keeps the single-page update for %s without a desktop watcher', async channel => {
    const { handlers, build, update } = await setup()
    await handlers.get(channel)!(null, 'Notes/New.md', 'new note', { create: true })
    expect(build).not.toHaveBeenCalled()
    expect(update).toHaveBeenCalledExactlyOnceWith('Notes/New.md')
  })

  it('does not require extra stat calls to remove, trash or restore an entry', async () => {
    const { handlers, build, vault } = await setup()
    await fs.writeFile(path.join(root, 'A.md'), 'A')
    const stat = vi.spyOn(vault, 'statEntry').mockRejectedValue(new Error('unreadable'))
    await handlers.get(IPC.deleteFolder)!(null, 'Absent')
    await handlers.get(IPC.trashEntry)!(null, 'A.md')
    const [item] = await vault.listTrash()
    expect(await handlers.get(IPC.restoreTrash)!(null, item.name)).toBe('A.md')
    expect(stat).not.toHaveBeenCalled()
    expect(build).toHaveBeenCalledTimes(3)
  })
})
