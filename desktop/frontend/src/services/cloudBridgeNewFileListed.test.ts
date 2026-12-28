/**
 * 云桥:新建的文件要马上出现在文件列表里。
 * saveAttachment 上传前会强制拉一次树,这棵树缓存 60 秒;写完不作废缓存,紧接着的 listFiles 拿到的就是写之前那份,
 * 新建的多维表要刷新页面才看得见。
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createCloudAmadeusBridge } from '../../../../web/src/amadeus/cloudBridge'

class FakeES {
  addEventListener(): void { /* noop */ }
  close(): void { /* noop */ }
}
const jwt = `header.${btoa(JSON.stringify({ userId: 'u' }))}.signature`
let files: Array<{ path: string; size: number }>
let pages: string[]

beforeEach(() => {
  files = [{ path: 'old.db', size: 1 }]
  pages = ['note.md']
  const data = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => { data.set(k, v) },
    removeItem: (k: string) => { data.delete(k) },
  })
  vi.stubGlobal('window', { addEventListener: () => {} })
  vi.stubGlobal('location', { origin: 'https://cloud.test', reload: vi.fn() })
  vi.stubGlobal('EventSource', FakeES)
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input)
    if (url.pathname.endsWith('/libraries')) return Response.json({}, { status: 404 })
    if (url.pathname.endsWith('/vaults')) return Response.json({ vaults: [{ id: 'v1' }] })
    if (url.pathname.endsWith('/tree')) return Response.json({ pages, files, folders: [], seq: 1 })
    if (url.pathname.endsWith('/asset-token')) return Response.json({ token: 't', ttlSec: 600 })
    if (url.pathname.endsWith('/link-base')) return Response.json({ webOrigin: 'https://cloud.test' })
    if (url.pathname.endsWith('/file') && init?.method === 'PUT') {
      const { path, content } = JSON.parse(String(init.body)) as { path: string; content: string }
      if (path.endsWith('.db')) files = [...files, { path, size: content.length }]
      else pages = [...pages, path]
      return Response.json({ path, seq: 1 })
    }
    return Response.json({})
  }))
})
afterEach(() => { vi.unstubAllGlobals() })

const make = () => createCloudAmadeusBridge({ apiBase: 'https://cloud.test/api', getToken: () => jwt, onAuthError: vi.fn() })
const text = (s: string) => new TextEncoder().encode(s)

it('a new database is listed right after it is created', async () => {
  const bridge = make()
  await bridge.restoreVault()
  await bridge.saveAttachment('', 'new.db', text('{}'), { mode: 'vault', folder: '' })
  expect(await bridge.listFiles!()).toEqual(['old.db', 'new.db'])
})

it('a new note-shaped file (whiteboard, dashboard) is listed right after it is created', async () => {
  const bridge = make()
  await bridge.restoreVault()
  await bridge.saveAttachment('', 'board.dashboard.md', text('# x'), { mode: 'vault', folder: '' })
  expect(await bridge.listPages()).toEqual(['note.md', 'board.dashboard.md'])
})
