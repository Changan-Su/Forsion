import { beforeEach, describe, expect, it, vi } from 'vitest'
import os from 'node:os'
import path from 'node:path'
import { mkdtempSync } from 'node:fs'

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...a: unknown[]) => unknown>(),
  answer: 0,
  asked: 0,
  userData: '',
  jar: [] as Array<{ name: string; value: string; domain: string; path: string; expirationDate?: number }>,
  nav: { code: 0, data: { isLogin: true, uname: 'reader' } } as unknown,
}))

vi.mock('electron', () => {
  const cookies = {
    get: async (f: { url?: string; domain?: string; name?: string }) => h.jar.filter((c) => (!f.name || c.name === f.name)),
    set: async (d: { name: string; value: string; domain?: string; path?: string; expirationDate?: number }) => {
      h.jar = h.jar.filter((c) => c.name !== d.name)
      h.jar.push({ name: d.name, value: d.value, domain: d.domain || '.bilibili.com', path: d.path || '/', expirationDate: d.expirationDate })
    },
    remove: async (_url: string, name: string) => { h.jar = h.jar.filter((c) => c.name !== name) },
    on() {}, removeListener() {},
  }
  const sess = { cookies, fetch: async () => ({ ok: true, json: async () => h.nav }) }
  return {
    app: { getPath: () => h.userData },
    BrowserWindow: { fromWebContents: () => null },
    dialog: { showMessageBox: async () => { h.asked++; return { response: h.answer } } },
    ipcMain: { handle: (ch: string, fn: (...a: unknown[]) => unknown) => h.handlers.set(ch, fn) },
    session: { fromPartition: () => sess },
  }
})

import { parsePastedCookie, registerPlatformAccountsIpc } from './platformAccounts'

const sender = {}
const call = (ch: string, ...args: unknown[]): Promise<unknown> => Promise.resolve(h.handlers.get(`platformAccounts:${ch}`)!({ sender }, ...args))

beforeEach(() => {
  h.userData = mkdtempSync(path.join(os.tmpdir(), 'pa-'))
  h.jar = []
  h.asked = 0
  h.answer = 0
  h.nav = { code: 0, data: { isLogin: true, uname: 'reader' } }
  h.handlers.clear()
  vi.resetModules()
})

async function fresh(): Promise<void> {
  const m = await import('./platformAccounts')
  m.registerPlatformAccountsIpc(e => e.sender === sender)
}

describe('parsePastedCookie', () => {
  it('needs the sign-in cookie and drops junk', () => {
    expect(parsePastedCookie('Cookie: SESSDATA=abc%2C1; bili_jct=x; bad name=1', 'bilibili')).toEqual([{ name: 'SESSDATA', value: 'abc%2C1' }, { name: 'bili_jct', value: 'x' }])
    expect(parsePastedCookie('buvid3=1', 'bilibili')).toBeNull()
    expect(parsePastedCookie('', 'bilibili')).toBeNull()
  })
})

describe('platform account IPC', () => {
  it.each(['status', 'connect', 'paste', 'disconnect', 'cookie'])('rejects %s from a guest before accessing the session', async name => {
    await fresh()
    const guest = { sender: { getType: () => 'webview' } }
    await expect(h.handlers.get('platformAccounts:' + name)!(guest)).rejects.toThrow('forbidden')
    expect(h.asked).toBe(0)
  })

  it('reports none, then connected with the account name after a paste', async () => {
    await fresh()
    expect(await call('status', 'bilibili')).toEqual({ platform: 'bilibili', state: 'none' })
    expect(await call('paste', 'bilibili', 'bluebird', 'nothing=here')).toEqual({ platform: 'bilibili', state: 'invalid' })
    const st = await call('paste', 'bilibili', 'bluebird', 'SESSDATA=s1; bili_jct=j1') as { state: string; name?: string }
    expect(st.state).toBe('connected')
    expect(st.name).toBe('reader')
  })

  it('the plugin that connected reads the cookie without a prompt; another plugin is asked', async () => {
    await fresh()
    await call('paste', 'bilibili', 'bluebird', 'SESSDATA=s1; bili_jct=j1')
    expect(await call('cookie', 'bilibili', 'bluebird', 'Bluebird')).toBe('SESSDATA=s1; bili_jct=j1')
    expect(h.asked).toBe(0)
    h.answer = 1 // 不允许
    expect(await call('cookie', 'bilibili', 'other', 'Other')).toBeNull()
    expect(h.asked).toBe(1)
    h.answer = 0 // 允许,并记住
    expect(await call('cookie', 'bilibili', 'other', 'Other')).toBe('SESSDATA=s1; bili_jct=j1')
    expect(await call('cookie', 'bilibili', 'other', 'Other')).toBe('SESSDATA=s1; bili_jct=j1')
    expect(h.asked).toBe(2)
  })

  it('grants survive a restart and disconnect withdraws them', async () => {
    await fresh()
    await call('paste', 'bilibili', 'bluebird', 'SESSDATA=s1')
    vi.resetModules(); h.handlers.clear(); await fresh()
    expect(await call('cookie', 'bilibili', 'bluebird', 'Bluebird')).toBe('SESSDATA=s1')
    expect(h.asked).toBe(0)
    expect(await call('disconnect', 'bilibili')).toEqual({ platform: 'bilibili', state: 'none' })
    expect(await call('cookie', 'bilibili', 'bluebird', 'Bluebird')).toBeNull()
    await call('paste', 'bilibili', 'other', 'SESSDATA=s2')
    h.answer = 1
    expect(await call('cookie', 'bilibili', 'bluebird', 'Bluebird')).toBeNull() // 断开时撤过,要重新问
    expect(h.asked).toBe(1)
  })

  it('connect while already signed in still asks a plugin that was never allowed', async () => {
    await fresh()
    await call('paste', 'bilibili', 'bluebird', 'SESSDATA=s1')
    h.answer = 1
    expect((await call('connect', 'bilibili', 'other', 'Other') as { state: string }).state).toBe('connected')
    expect(h.asked).toBe(1)
    expect(await call('cookie', 'bilibili', 'other', 'Other')).toBeNull() // 拒绝过 → 没授权,读时再问
    expect(h.asked).toBe(2)
    expect((await call('connect', 'bilibili', 'bluebird', 'Bluebird') as { state: string }).state).toBe('connected')
    expect(h.asked).toBe(2) // 已授权的插件不再问
  })

  it('concurrent grants all land', async () => {
    await fresh()
    await call('paste', 'bilibili', 'bluebird', 'SESSDATA=s1')
    h.answer = 0
    await Promise.all(['p1', 'p2', 'p3', 'p4'].map((p) => call('cookie', 'bilibili', p, p)))
    const { readFileSync } = await import('node:fs')
    const saved = JSON.parse(readFileSync(path.join(h.userData, 'platform-account-grants.json'), 'utf8'))
    expect(Object.keys(saved).sort()).toEqual(['bluebird\nbilibili', 'p1\nbilibili', 'p2\nbilibili', 'p3\nbilibili', 'p4\nbilibili'])
  })

  it('a sign-in the platform no longer accepts reads as expired', async () => {
    await fresh()
    await call('paste', 'bilibili', 'bluebird', 'SESSDATA=s1')
    h.nav = { code: -101, data: { isLogin: false } }
    expect(await call('status', 'bilibili')).toEqual({ platform: 'bilibili', state: 'expired' })
  })

  it('rejects unknown platforms and bad plugin ids', async () => {
    await fresh()
    await expect(call('status', 'example')).rejects.toThrow()
    await expect(call('cookie', 'bilibili', '../x', 'X')).rejects.toThrow()
  })
})

void registerPlatformAccountsIpc
