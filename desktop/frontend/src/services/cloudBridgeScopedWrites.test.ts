/**
 * 云桥(web / Unit 网页 / 手机的云端库共用)的限定库写:声明 scopedTextWrites,宿主才给插件 writeFileScoped。
 * expectedRoot 在出队时对这个桥报给上层的根;对不上就不写、抛错(同桌面主进程 vaultHandlers 的 checkRoot)。
 * 笔记(.md,文本端点)和插件数据(.json,二进制端点)两条路都要拦。
 * 负对照(实跑过):去掉 writeTextFile 里的 guard() 与 writeBinaryText 里的 checkWriteRoot → 「对不上」三条红。
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createCloudAmadeusBridge } from '../../../../web/src/amadeus/cloudBridge'

let writes: string[]
let bridge: ReturnType<typeof createCloudAmadeusBridge>
let root: string
beforeEach(async () => {
  writes = []
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v), removeItem: (k: string) => storage.delete(k) })
  vi.stubGlobal('window', { addEventListener: vi.fn() })
  vi.stubGlobal('location', { origin: 'https://test' })
  vi.stubGlobal('EventSource', class { addEventListener() {} close() {} })
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input)
    if (url.pathname.endsWith('/libraries')) return Response.json({}, { status: 404 })
    if (url.pathname.endsWith('/vaults')) return Response.json({ vaults: [{ id: 'v' }] })
    if (url.pathname.endsWith('/tree')) return Response.json({ pages: [], files: [], folders: [], seq: 1 })
    if (url.pathname.endsWith('/file') && init?.method === 'PUT') {
      const body = JSON.parse(String(init.body)); writes.push(`text:${body.path}`); return Response.json({ seq: 1 })
    }
    if (url.pathname.endsWith('/binary') && init?.method === 'POST') {
      const path = String((init.body as FormData).get('path')); writes.push(`binary:${path}`); return Response.json({ path, size: 2, seq: 1 })
    }
    if (url.pathname.endsWith('/file')) return Response.json({ code: 'NOT_FOUND' }, { status: 404 })
    return Response.json({})
  }))
  bridge = createCloudAmadeusBridge({ apiBase: 'https://test/api', getToken: () => 'token', onAuthError: vi.fn() })
  root = (await bridge.restoreVault())!.root
})
afterEach(() => { vi.unstubAllGlobals() })

it('declares vault-scoped writes and lands notes and plugin data scoped to the open library', async () => {
  expect(bridge.scopedTextWrites).toBe(true)
  await bridge.writeTextFile('Plugins/p/Note.md', '# note\n', { expectedRoot: root, create: true })
  await bridge.writeTextFile('Plugins/p/Note.md', '# note 2\n', { expectedRoot: root })
  await bridge.writeTextFile('Plugins/p/.index.json', '{}', { expectedRoot: root, create: true })
  expect(writes).toEqual(['text:Plugins/p/Note.md', 'text:Plugins/p/Note.md', 'binary:Plugins/p/.index.json'])
})

it('refuses a note write scoped to another library before sending it', async () => {
  await expect(bridge.writeTextFile('Plugins/p/Note.md', '# note\n', { expectedRoot: `${root}-other` })).rejects.toThrow('Vault changed before text save')
  await expect(bridge.writeTextFile('Plugins/p/New.md', '# new\n', { expectedRoot: `${root}-other`, create: true })).rejects.toThrow('Vault changed before text save')
  expect(writes).toEqual([])
})

it('refuses plugin data scoped to another library before sending it', async () => {
  await expect(bridge.writeTextFile('Plugins/p/.index.json', '{}', { expectedRoot: `${root}-other`, create: true })).rejects.toThrow('Vault changed before text save')
  expect(writes).toEqual([])
})

it('leaves unscoped writes as they were', async () => {
  await bridge.writeTextFile('Plugins/p/Free.md', 'x')
  await bridge.writeTextFile('Plugins/p/free.json', '{}')
  expect(writes).toEqual(['text:Plugins/p/Free.md', 'binary:Plugins/p/free.json'])
})
