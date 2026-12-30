/**
 * 「个人」(默认那台)和组织的 Unit 之间的本机通道。无 Electron 依赖,vitest 直测。
 *
 *   个人这边监听一个本机 socket,地址和口令写在名册旁边的 unit-link.json(0600);组织那边读它、连上来、报上自己的 id。
 *   一行一条 JSON。连接断了 = 对方的进程没了,不用轮询 pid,也不会认错被复用的 pid。
 *
 * 组织那边据此决定去留:收到 quit = 个人正常退出了;没收到就断 = 个人崩了或正在重启。
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { readFileSync, rmSync } from 'node:fs'
import { createConnection, createServer, type Server, type Socket } from 'node:net'
import { dirname, join } from 'node:path'
import { parseUnitLook, type UnitLook } from '../shared/unitSwitch'
import { parseUnitUnread, type UnitUnread } from '../shared/localUnits'
import { isLocalUnitId, writeAtomicSync } from './localUnits'

const LINK_FILE = 'unit-link.json'
export const unitLinkFile = (registryFile: string): string => join(dirname(registryFile), LINK_FILE)
/** unix socket 的路径最长一百来个字符,userData 可能更长:放临时目录,名字按 userData 散列。 */
export function unitLinkAddress(registryFile: string, temp: string, platform: NodeJS.Platform = process.platform): string {
  const id = createHash('sha256').update(dirname(registryFile)).digest('hex').slice(0, 16)
  return platform === 'win32' ? `\\\\.\\pipe\\forsion-units-${id}` : join(temp, `forsion-units-${id}.sock`)
}

/** 组织 → 个人。 */
export type FromUnit =
  | { t: 'state'; visible: boolean; arriving: boolean; business: boolean; unread: UnitUnread | 0 }
  | { t: 'notify'; id: number; title: string; body: string; sticky: boolean }
  | { t: 'dismiss'; id: number }
  /** 组织列表可能变了(在这边加入 / 新建了一个):请个人那份去查。 */
  | { t: 'orgs' }
  /** 露着的时候自己重启,接着就断开。 */
  | { t: 'restarting' }
/** 个人 → 组织。recheck = 这一份该锁了,自己核对;leave = 要自动装更新了,闲着就退出让路;pull = 把窗口交给这一份;show = 自己显示出来;look = 个人那份现在的外观和语言。 */
export type ToUnit = { t: 'quit' } | { t: 'leave' } | { t: 'recheck' } | { t: 'look'; look: UnitLook } | { t: 'show' } | { t: 'pull'; to: string } | { t: 'clicked'; id: number }

const MAX_LINE = 64 * 1024
/** 按行拆;超长或不是对象的一行 = 对方不守规矩,断开。 */
function lines(sock: Socket, on: (m: Record<string, unknown>) => void): void {
  let buf = ''
  sock.setEncoding('utf8')
  sock.on('data', (chunk) => {
    buf += String(chunk)
    for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
      const line = buf.slice(0, i)
      buf = buf.slice(i + 1)
      let m: unknown
      try { m = JSON.parse(line) } catch { sock.destroy(); return }
      if (!m || typeof m !== 'object') { sock.destroy(); return }
      on(m as Record<string, unknown>)
      if (sock.destroyed) return
    }
    if (buf.length > MAX_LINE) sock.destroy()
  })
}
const write = (sock: Socket, m: object): boolean => { if (sock.destroyed || !sock.writable) return false; sock.write(`${JSON.stringify(m)}\n`); return true }
const sameToken = (a: unknown, b: string): boolean => typeof a === 'string' && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))

/** pid = 0:没报或不合法。arriving = 正在接手,窗口可能还没摆好、还是透明的。 */
export interface UnitPeer { pid: number; visible: boolean; arriving: boolean; business: boolean; unread: UnitUnread | 0 }
export interface UnitLinkHostDeps {
  registryFile: string
  address: string
  /** 有谁连上、断开、状态变了。 */
  onChange(): void
  onMessage(unitId: string, m: Extract<FromUnit, { t: 'notify' | 'dismiss' | 'orgs' | 'restarting' }>): void
  log(message: string): void
}

export function createUnitLinkHost(d: UnitLinkHostDeps) {
  const file = unitLinkFile(d.registryFile)
  const token = randomBytes(24).toString('hex')
  const peers = new Map<string, UnitPeer & { sock: Socket }>()
  let server: Server | null = null

  const accept = (sock: Socket): void => {
    let id: string | null = null
    const hello = setTimeout(() => { if (!id) sock.destroy() }, 5_000)
    sock.on('error', () => {})
    sock.on('close', () => {
      clearTimeout(hello)
      if (id && peers.get(id)?.sock === sock) { peers.delete(id); d.onChange() }
    })
    lines(sock, (m) => {
      if (!id) {
        if (m.t !== 'hello' || !isLocalUnitId(m.unit) || !sameToken(m.token, token)) { sock.destroy(); return }
        id = m.unit
        const old = peers.get(id)
        peers.set(id, { sock, pid: Number.isSafeInteger(m.pid) && (m.pid as number) > 0 ? m.pid as number : 0, visible: false, arriving: false, business: false, unread: 0 })
        old?.sock.destroy()
        write(sock, { t: 'ok' })
        d.onChange()
        return
      }
      const peer = peers.get(id)
      if (!peer || peer.sock !== sock) return
      if (m.t === 'state') {
        peer.visible = m.visible === true
        peer.arriving = m.arriving === true
        peer.business = m.business === true
        peer.unread = parseUnitUnread(m.unread)
        d.onChange()
      } else if (m.t === 'notify' && Number.isInteger(m.id)) {
        d.onMessage(id, { t: 'notify', id: m.id as number, title: String(m.title ?? ''), body: String(m.body ?? ''), sticky: m.sticky === true })
      } else if (m.t === 'dismiss' && Number.isInteger(m.id)) d.onMessage(id, { t: 'dismiss', id: m.id as number })
      else if (m.t === 'orgs') d.onMessage(id, { t: 'orgs' })
      else if (m.t === 'restarting') { peer.visible = false; d.onMessage(id, { t: 'restarting' }) } // 它的窗口马上就没了
    })
  }

  return {
    listen(): Promise<boolean> {
      return new Promise((resolve) => {
        // 上一次崩溃留下的 socket 文件:这里只有拿到单实例锁的那份会走到,不会删掉正在用的
        if (process.platform !== 'win32') try { rmSync(d.address, { force: true }) } catch { /* 下面 listen 会报 */ }
        const s = createServer(accept)
        s.once('error', (e) => { d.log(`[unit-link] not listening: ${e.message}`); resolve(false) })
        s.listen(d.address, () => {
          server = s
          try {
            writeAtomicSync(file, `${JSON.stringify({ schema: 1, address: d.address, token })}\n`, undefined, 0o600)
            resolve(true)
          } catch (e) { d.log(`[unit-link] address not written: ${(e as Error).message}`); s.close(); server = null; resolve(false) }
        })
        s.unref()
      })
    },
    peers: (): ReadonlyMap<string, UnitPeer> => peers,
    send(id: string, m: ToUnit): boolean { const p = peers.get(id); return !!p && write(p.sock, m) },
    /** 个人要退出了:叫每一份都退,然后不再接新的。 */
    quitAll(): void {
      for (const p of peers.values()) write(p.sock, { t: 'quit' })
      server?.close()
      server = null
      try { rmSync(file, { force: true }) } catch { /* 地址连不上,对方当没有 */ }
    },
  }
}
export type UnitLinkHost = ReturnType<typeof createUnitLinkHost>

export interface UnitLinkClientDeps {
  registryFile: string
  unitId: string
  onUp(): void
  /** 断了;asked = 断之前收到过 quit。 */
  onDown(asked: boolean): void
  onMessage(m: Exclude<ToUnit, { t: 'quit' }>): void
  retryMs?: number
}

export function createUnitLinkClient(d: UnitLinkClientDeps) {
  const file = unitLinkFile(d.registryFile)
  let sock: Socket | null = null
  let up = false
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | null = null
  const again = (): void => {
    if (stopped || timer) return
    timer = setTimeout(() => { timer = null; dial() }, d.retryMs ?? 2_000)
    timer.unref?.()
  }
  const dial = (): void => {
    if (stopped || sock) return
    let address: string, token: string
    try {
      const j = JSON.parse(readFileSync(file, 'utf8')) as { schema?: unknown; address?: unknown; token?: unknown }
      if (j?.schema !== 1 || typeof j.address !== 'string' || typeof j.token !== 'string') { again(); return }
      address = j.address
      token = j.token
    } catch { again(); return }
    const s = createConnection(address)
    sock = s
    let asked = false
    s.on('error', () => {})
    s.on('connect', () => { write(s, { t: 'hello', unit: d.unitId, token, pid: process.pid }) })
    s.on('close', () => {
      const was = up
      sock = null
      up = false
      again()
      if (was) d.onDown(asked)
    })
    lines(s, (m) => {
      if (m.t === 'ok') { up = true; d.onUp() } // 口令对上了才算连上
      else if (m.t === 'quit') { asked = true; s.destroy() }
      else if (m.t === 'look') { const look = parseUnitLook(m.look); if (look) d.onMessage({ t: 'look', look }) }
      else if (m.t === 'show') d.onMessage({ t: 'show' })
      else if (m.t === 'leave') d.onMessage({ t: 'leave' })
      else if (m.t === 'recheck') d.onMessage({ t: 'recheck' })
      else if (m.t === 'pull' && (m.to === 'default' || isLocalUnitId(m.to))) d.onMessage({ t: 'pull', to: m.to as string })
      else if (m.t === 'clicked' && Number.isInteger(m.id)) d.onMessage({ t: 'clicked', id: m.id as number })
    })
  }
  return {
    start: dial,
    up: (): boolean => up,
    send(m: FromUnit): boolean { return up && !!sock && write(sock, m) },
    dispose(): void { stopped = true; if (timer) clearTimeout(timer); timer = null; sock?.destroySoon() }, // 写出去的那条处理完再断;不等对方确认
  }
}
export type UnitLinkClient = ReturnType<typeof createUnitLinkClient>
