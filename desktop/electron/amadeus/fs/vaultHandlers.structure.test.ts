import { afterEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { IPC } from '@amadeus-shared/ipc'
import { registerVaultHandlers } from './vaultHandlers'
import { VaultManager } from './vaultManager'

let root = ''

afterEach(async () => {
  if (root) await fs.rm(root, { recursive: true, force: true })
  root = ''
})

describe('vault structure refresh', () => {
  async function setup() {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'vault-handler-structure-'))
    const vault = new VaultManager()
    vault.setRoot(root)
    const build = vi.fn(async () => {})
    const update = vi.fn(async () => {})
    const handlers = new Map<string, (event: unknown, ...args: any[]) => unknown>()
    const echoes: Array<{ root: string; events: unknown }> = []

    registerVaultHandlers({
      vault,
      index: { build, update } as any,
      handle: (channel, fn) => handlers.set(channel, fn),
      rememberPage: async () => {},
      notifyAll: () => {},
      rememberStructureEcho: (eventRoot, events) => echoes.push({ root: eventRoot, events }),
      forgetStructureEcho: () => {},
    })
    return { handlers, build, update, echoes }
  }

  it('refreshes the full index once for an application-created page', async () => {
    const { handlers, build, update, echoes } = await setup()

    await handlers.get(IPC.writeTextFile)!(null, 'Notes/New.md', 'new note', { create: true })

    expect(build).toHaveBeenCalledTimes(1)
    expect(update).not.toHaveBeenCalled()
    expect(echoes).toEqual([{ root, events: [{ path: 'Notes/New.md', kind: 'add' }] }])
  })

  it('uses the same one-refresh path for the legacy new-page channel', async () => {
    const { handlers, build, update, echoes } = await setup()

    await handlers.get(IPC.newPage)!(null, 'Notes/New.md')

    expect(build).toHaveBeenCalledTimes(1)
    expect(update).not.toHaveBeenCalled()
    expect(echoes).toEqual([{ root, events: [{ path: 'Notes/New.md', kind: 'add' }] }])
  })
})
