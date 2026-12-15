import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { mkdtempSync, rmSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { createAppRefHotkey, frontToAppRef, hotkeyToAccelerator, HOTKEY_GESTURES } from './appRefHotkey'

// 真 socket / Windows 命名管道 + 一个按行回话的假助手。
const dir = mkdtempSync(path.join(os.tmpdir(), 'apprefhk-'))
const servers: net.Server[] = []
afterEach(() => { for (const s of servers.splice(0)) s.close() })
process.on('exit', () => rmSync(dir, { recursive: true, force: true }))

let seq = 0
const socketPath = (name: string): string => process.platform === 'win32'
  ? `\\\\.\\pipe\\${path.basename(dir)}-${name}`
  : path.join(dir, `${name}.sock`)
function helper(reply: (msg: Record<string, unknown>, socket: net.Socket) => void): Promise<{ sock: string; requests: Array<Record<string, unknown>>; sockets: net.Socket[] }> {
  const sock = socketPath(`h${++seq}`)
  const requests: Array<Record<string, unknown>> = []
  const sockets: net.Socket[] = []
  const server = net.createServer((socket) => {
    sockets.push(socket)
    socket.setEncoding('utf8')
    socket.on('data', (chunk: string) => { for (const line of chunk.split('\n').filter(Boolean)) { const msg = JSON.parse(line); requests.push(msg); reply(msg, socket) } })
    socket.on('error', () => {})
  })
  servers.push(server)
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(sock, () => resolve({ sock, requests, sockets }))
  })
}
const until = async (ok: () => boolean): Promise<void> => { for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 10)); expect(ok()).toBe(true) }
const FRONT = { bundleId: 'com.google.Chrome', app: 'Google Chrome', pid: 11, windowId: 101, title: 'Linear – Pricing' }

describe('助手给的最前面的窗口 → 引用', () => {
  it('有标题 = 窗口引用(带上 pid / 窗口号);没标题 = 应用引用;标识不合法 = 不要', () => {
    expect(frontToAppRef(FRONT)).toEqual({ ref: { kind: 'window', id: 'com.google.Chrome', name: 'Linear – Pricing' }, pid: 11, windowId: 101 })
    expect(frontToAppRef({ ...FRONT, title: '  ' })?.ref).toEqual({ kind: 'app', id: 'com.google.Chrome', name: 'Google Chrome' })
    expect(frontToAppRef({ bundleId: 'com.x', title: '' })?.ref).toEqual({ kind: 'app', id: 'com.x', name: 'com.x' })
    expect(frontToAppRef({ ...FRONT, bundleId: 'a b' })).toBeNull()
    expect(frontToAppRef({ title: '没有标识' })).toBeNull()
  })
})

describe('快捷键改成别的之后怎么全局生效', () => {
  it('成对修饰键 → 助手的手势(⇧⇧ / ⌥⌥ 要新一版助手);普通组合键 → Electron 全局快捷键写法', () => {
    expect(Object.fromEntries(Object.entries(HOTKEY_GESTURES).map(([k, v]) => [k, v.gesture]))).toEqual({ 'mod+mod': 'modPair', 'shift+shift': 'shiftPair', 'alt+alt': 'altPair' })
    expect(HOTKEY_GESTURES['shift+shift'].protocol).toBeGreaterThan(HOTKEY_GESTURES['mod+mod'].protocol)
    expect(hotkeyToAccelerator('mod+shift+k')).toBe('CommandOrControl+Shift+K')
    expect(hotkeyToAccelerator('alt+space')).toBe('Alt+Space')
    expect(hotkeyToAccelerator('mod+alt+arrowup')).toBe('CommandOrControl+Alt+Up')
    expect(hotkeyToAccelerator('mod+f5')).toBe('CommandOrControl+F5')
  })
  it('全局吃掉打字的不注册:光一个键、只带 Shift、成对修饰键、认不出的键', () => {
    for (const hk of ['k', 'shift+k', 'shift+shift', 'mod+mod', '', 'mod+', 'mod+unknownkey', 'ctrl+k']) expect(hotkeyToAccelerator(hk)).toBeNull()
  })
})

describe('Windows:连不上就拉起助手(那边没有权限框)', () => {
  it('拉起一次后连上;拉了还是连不上,试几次就不再试(不会每半分钟起一个进程)', async () => {
    const sock = socketPath('win')
    const requests: unknown[] = []
    let launched = 0
    const launch = async (): Promise<void> => {
      launched++
      const server = net.createServer((s) => { s.setEncoding('utf8'); s.on('data', (c: string) => { const m = JSON.parse(c); requests.push(m); s.write(`${JSON.stringify({ id: m.id, ok: true, result: { subscribed: true } })}\n`) }); s.on('error', () => {}) })
      servers.push(server)
      await new Promise<void>((r, reject) => { server.once('error', reject); server.listen(sock, () => r()) })
    }
    const hk = createAppRefHotkey({ target: () => ({ path: sock, launch }), ownPid: 1, onFire: () => {}, retryMs: 60_000 })
    hk.setGesture('modPair')
    await until(() => requests.length === 1)
    expect(launched).toBe(1)
    hk.setGesture(null)

    // 还没应答就被关掉又打开:旧连接晚到的 close 不许去拉起助手、也不许动新连接的状态
    const mute = await helper(() => {})
    let stray = 0
    const flip = createAppRefHotkey({ target: () => ({ path: mute.sock, launch: async () => { stray++ } }), ownPid: 1, onFire: () => {}, retryMs: 60_000 })
    flip.setGesture('modPair')
    await until(() => mute.requests.length === 1)
    flip.setGesture(null)
    flip.setGesture('modPair')
    await until(() => mute.requests.length === 2)
    await new Promise((r) => setTimeout(r, 50))
    expect(stray).toBe(0)
    expect(flip.state().connected).toBe(true)
    flip.setGesture(null)

    let tries = 0
    const stuck = createAppRefHotkey({ target: () => ({ path: socketPath('never'), launch: async () => { tries++ } }), ownPid: 1, onFire: () => {}, retryMs: 10 })
    stuck.setGesture('modPair')
    await until(() => stuck.state().dead)
    expect(tries).toBe(3)
  }, 20_000)
  it('Windows 的窗口:标识由调用方给的规则从 exe 路径算;算不出来 = 不要(调用方改问「最前面是谁」)', () => {
    const front = { exe: 'notepad.exe', path: 'C:\\Windows\\System32\\notepad.exe', app: 'Notepad', pid: 4140, windowId: 262638, title: 'Untitled - Notepad' }
    expect(frontToAppRef(front, () => 'notepad.exe')).toEqual({ ref: { kind: 'window', id: 'notepad.exe', name: 'Untitled - Notepad' }, pid: 4140, windowId: 262638 })
    expect(frontToAppRef(front, () => null)).toBeNull()
    expect(frontToAppRef(front)).toBeNull() // 缺省只认 bundleId(macOS)
  })
})

describe('全局双 ⌘ 的订阅', () => {
  it('订阅时带上自己的 pid(Forsion 在前台时助手不推);收到一行按键事件就交出那扇窗口', async () => {
    const h = await helper((msg, s) => s.write(`${JSON.stringify({ id: msg.id, ok: true, result: { subscribed: true } })}\n`))
    const fired: unknown[] = []
    const hk = createAppRefHotkey({ target: () => ({ path: h.sock }), ownPid: 4242, onFire: (f, at) => fired.push([f, at]) })
    hk.setGesture('modPair')
    await until(() => h.requests.length === 1)
    expect(h.requests[0]).toMatchObject({ cmd: 'hotkeySubscribe', gesture: 'modPair', excludePids: [4242] })
    // 一个包里两行、再加半行:按行拆,别的事件 / 别的手势不认
    // 一个包里好几行、再加半行:按行拆;写队列溢出的 system 行、别的手势、旧设想的信封都不认
    const ev = (o: Record<string, unknown>): string => `${JSON.stringify({ ev: { t: 1, kind: 'hotkey', gesture: 'modPair', ...o } })}\n`
    h.sockets[0].write(`${ev({ front: FRONT })}${JSON.stringify({ ev: { kind: 'system', state: 'dropped', count: 2 } })}\n${ev({ gesture: 'other', front: FRONT })}${JSON.stringify({ event: 'hotkey', gesture: 'modPair', front: FRONT })}\n${ev({ front: null, t: 'invalid' })}{"ev":`)
    await until(() => fired.length === 2)
    expect(fired).toEqual([[FRONT, 1], [null, null]]) // 不合法的时间不能作为 Windows 提窗许可
    hk.setGesture(null)
    await until(() => !hk.state().connected && h.sockets[0].destroyed)
  })

  it('老助手不认这条命令:告诉主进程一次、不放弃;助手被换成新版后 poke 一下当场连上(不用重启 Forsion)', async () => {
    let fresh = false // 助手换没换成新版
    const h = await helper((msg, s) => s.write(`${JSON.stringify(fresh ? { id: msg.id, ok: true, result: { subscribed: true } } : { id: msg.id, ok: false, error: { code: 'unknown_command', message: 'hotkeySubscribe' } })}\n`))
    let told = 0
    const hk = createAppRefHotkey({ target: () => ({ path: h.sock }), ownPid: 1, onFire: () => {}, onOutdated: () => { told++ }, retryMs: 20 })
    hk.setGesture('modPair')
    await until(() => hk.state().outdated && !hk.state().connected)
    expect(hk.state().dead).toBe(false)
    await new Promise((r) => setTimeout(r, 80)) // 旧版期间不按短间隔追着问(那是 5 分钟一次)
    expect(h.requests).toHaveLength(1)
    hk.poke() // 还是旧版:再问一次,但不再叫 onOutdated
    await until(() => h.requests.length === 2 && !hk.state().connected)
    expect(told).toBe(1)
    fresh = true
    hk.poke()
    await until(() => hk.state().connected && !hk.state().outdated)
    expect(h.requests).toHaveLength(3)
    hk.setGesture(null)
  })

  it('用户把快捷键改成双 ⇧:断开重订 shiftPair,只认这个手势;助手不认这个手势时把手势名报给主进程', async () => {
    const known = new Set(['modPair'])
    const h = await helper((msg, s) => s.write(`${JSON.stringify(known.has(String(msg.gesture)) ? { id: msg.id, ok: true, result: { subscribed: true } } : { id: msg.id, ok: false, error: { code: 'unknown_gesture', message: 'x' } })}\n`))
    const fired: unknown[] = []
    const told: string[] = []
    const hk = createAppRefHotkey({ target: () => ({ path: h.sock }), ownPid: 1, onFire: (f) => fired.push(f), onOutdated: (g) => told.push(g), retryMs: 20 })
    hk.setGesture('modPair')
    await until(() => hk.state().connected && h.requests.length === 1)
    hk.setGesture('shiftPair') // 0.7.0 的助手只认 modPair
    await until(() => h.requests.length === 2 && hk.state().outdated)
    expect(h.requests[1]).toMatchObject({ gesture: 'shiftPair' })
    expect(told).toEqual(['shiftPair'])
    known.add('shiftPair') // 助手换成了新版
    hk.poke()
    await until(() => hk.state().connected && !hk.state().outdated)
    const live = h.sockets[h.sockets.length - 1]
    live.write(`${JSON.stringify({ ev: { t: 1, kind: 'hotkey', gesture: 'modPair', front: FRONT } })}\n${JSON.stringify({ ev: { t: 2, kind: 'hotkey', gesture: 'shiftPair', front: null } })}\n`)
    await until(() => fired.length === 1)
    expect(fired).toEqual([null]) // 只认订阅的那个手势
    hk.setGesture(null)
    await until(() => !hk.state().connected)
    expect(hk.state().gesture).toBe(null)
  })

  it('助手没在跑:不报错,隔一阵再试;助手起来后 poke 一下立刻连上;连接断了会重连', async () => {
    const sock = socketPath('late')
    const hk = createAppRefHotkey({ target: () => ({ path: sock }), ownPid: 1, onFire: () => {}, retryMs: 60_000 })
    hk.setGesture('modPair')
    await until(() => hk.state().attempts === 1 && !hk.state().connected) // 第一次连过了、没连上
    const requests: unknown[] = []
    const sockets: net.Socket[] = []
    const server = net.createServer((s) => { sockets.push(s); s.setEncoding('utf8'); s.on('data', (c: string) => { const m = JSON.parse(c); requests.push(m); s.write(`${JSON.stringify({ id: m.id, ok: true, result: {} })}\n`) }); s.on('error', () => {}) })
    servers.push(server)
    await new Promise<void>((r, reject) => { server.once('error', reject); server.listen(sock, () => r()) })
    hk.poke()
    await until(() => requests.length === 1)
    hk.setGesture(null)
    // 重连:换一个重试间隔短的实例,助手主动断开后它自己连回来
    const again = createAppRefHotkey({ target: () => ({ path: sock }), ownPid: 1, onFire: () => {}, retryMs: 20 })
    again.setGesture('modPair')
    await until(() => requests.length === 2)
    sockets[sockets.length - 1].destroy()
    await until(() => requests.length === 3)
    again.setGesture(null)
  })

  it('没说要(用户改了键 / 解绑)就不连;这个平台没有助手也不连', async () => {
    const h = await helper(() => {})
    const off = createAppRefHotkey({ target: () => ({ path: h.sock }), ownPid: 1, onFire: () => {} })
    off.poke()
    const none = createAppRefHotkey({ target: () => null, ownPid: 1, onFire: () => {} })
    none.setGesture('modPair')
    await new Promise((r) => setTimeout(r, 60))
    expect(h.requests).toHaveLength(0)
    expect(none.state().connected).toBe(false)
  })
})
