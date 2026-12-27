/** macOS 系统桌面小组件:快照怎么拼、多久发一次、发哪几张、选单里有什么(纯逻辑,node 可测;发送见 desktopWidgetPublisher.tsx)。
 *  v2 每张一份数据脸(组件键 → {layout, title, ...});主进程再收紧一遍(electron/desktopWidget.ts)。 */
import type { NormalizedWidgetData } from '../amadeus/plugins/widgetData'
import type { WidgetTier } from '@amadeus-shared/ipc'

export interface DesktopWidgetSnap { widgetId?: string; title: string; lines: string[] }

/** 内置两张的组件键(扩展没选过 = 今日待办,同 native/widget-macos/WidgetShared.swift 的 tasksKey)。 */
export const TASKS_KEY = 'builtin:tasks'
export const WEEK_KEY = 'builtin:week'
export const BUILTIN_KEYS = [TASKS_KEY, WEEK_KEY] as const

/** 发给主进程的一张(主进程会再收紧;这里先只放纯文字,缩略图不带)。 */
export interface SystemWidgetItem {
  layout: string
  layoutVersion?: number
  title: string
  private?: true
  count?: number
  url?: string
  rows?: Array<{ title: string; time?: string; meta?: string; tone?: string; done?: boolean; url?: string }>
  footer?: string
  empty?: string
  value?: string
  unit?: string
  label?: string
  delta?: string
  tone?: string
  done?: number
  total?: number
  meta?: string
  head?: string
  text?: string
  source?: string
  time?: string
  updatedAt?: string
}

const tidy = (s: string): string => s.replace(/\s+/g, ' ').trim()

/** 今日待办的数据脸:list,标题带件数,最多 8 行;一项没有就是空列表 + 「清空了」那句。 */
export function buildTasksItem(o: { title: string; names: string[]; empty: string }): SystemWidgetItem {
  const names = o.names.map(tidy).filter(Boolean)
  return { layout: 'list', layoutVersion: 1, title: names.length ? `${o.title} · ${names.length}` : o.title, rows: names.slice(0, 8).map((title) => ({ title })), count: names.length, empty: o.empty }
}

export interface WeekEvent { title: string; start: Date; end: number; allDay: boolean; source?: string }
/** 本周日程(同主页「本周」卡的 useAgendaItems):今天起到这周末的日程,按天分组写进 meta;过去的天不列。 */
export function buildWeekItem(o: {
  title: string; events: WeekEvent[]; now: Date; weekEnd: number; empty: string; untitled: string
  allDay: string; fmtTime(d: Date): string; fmtDay(d: Date): string
}): SystemWidgetItem {
  const today = new Date(o.now); today.setHours(0, 0, 0, 0)
  const rows = o.events
    .filter((e) => e.end > today.getTime() && e.start.getTime() < o.weekEnd)
    .sort((a, b) => a.start.getTime() - b.start.getTime())
    .slice(0, 8)
    .map((e) => {
      const day = e.start.getTime() < today.getTime() ? today : e.start
      return { title: tidy(e.title) || o.untitled, time: o.fmtDay(day), meta: e.allDay ? o.allDay : o.fmtTime(e.start) }
    })
  return { layout: 'list', layoutVersion: 1, title: o.title, rows, count: rows.length, empty: o.empty }
}

/** 插件的数据脸 → 系统桌面那一份。缩略图不带;private 只留标题和条数;认不出的 / 已删除照实发。 */
export function faceToItem(face: NormalizedWidgetData, o: { title: string; private?: boolean; deleted: string }): SystemWidgetItem {
  const base = { layoutVersion: 1, title: o.title }
  if (face.layout === 'unsupported') return { ...base, layout: 'unsupported' }
  if (face.layout === 'deleted') return { ...base, layout: 'list', rows: [], empty: o.deleted }
  if (o.private) return { ...base, layout: face.layout, private: true, ...(face.layout === 'list' ? { count: face.list.rows.length } : {}) }
  const url = face.url ? { url: face.url } : {}
  switch (face.layout) {
    case 'list': {
      const rows = face.list.rows.slice(0, 8).map((r) => ({
        title: r.title, ...(r.time ? { time: r.time } : {}), ...(r.meta ? { meta: r.meta } : {}), ...(r.tone ? { tone: r.tone } : {}),
        ...(typeof r.done === 'boolean' ? { done: r.done } : {}), ...(r.url ? { url: r.url } : {}),
      }))
      return { ...base, layout: 'list', rows, count: face.list.rows.length, ...(face.list.footer ? { footer: face.list.footer } : {}), ...(face.list.empty ? { empty: face.list.empty } : {}), ...url }
    }
    case 'stat': {
      const { value, unit, label, delta, tone } = face
      return { ...base, layout: 'stat', value, label, ...(unit ? { unit } : {}), ...(delta ? { delta } : {}), ...(tone ? { tone } : {}), ...url }
    }
    case 'progress': {
      const { label, meta } = face
      // 夹到 [0, 1e9]:系统桌面上按 Double 画,超大 / 负数 / 非有限值不带过去
      const done = clampCount(face.done)
      const total = clampCount(face.total)
      return { ...base, layout: 'progress', done, total, label, ...(meta ? { meta } : {}), ...url }
    }
    case 'item': {
      // 缩略图(thumb)不带:系统桌面上不画
      const { title, text, source, time } = face
      return { ...base, layout: 'item', head: title, ...(text ? { text } : {}), ...(source ? { source } : {}), ...(time ? { time } : {}), ...url }
    }
  }
}

export interface PlacedWidget { key: string; family: 's' | 'm' | 'l' }
/** 这一轮要发哪几张、各按哪档取:放在桌面上的(同一张放了几个取最大档)+ 内置两张(总发:旧扩展和没选过的实例都显示今日待办)。
 *  placed 读不到时主进程给的是上一次已知的那份,这里照样算(不当成一个都没放)。 */
export function planSystemWidgets(placed: readonly PlacedWidget[]): Map<string, WidgetTier> {
  const order: WidgetTier[] = ['s', 'm', 'l']
  const out = new Map<string, WidgetTier>()
  for (const p of placed) {
    const had = out.get(p.key)
    if (!had || order.indexOf(p.family) > order.indexOf(had)) out.set(p.key, p.family)
  }
  // 内置两张宿主手里现成,总发:placed 读不到时选了本周日程的实例也有数据
  for (const k of BUILTIN_KEYS) if (!out.has(k)) out.set(k, 'm')
  return out
}

export interface CatalogEntry { key: string; name: string }
export interface CatalogGroup { id: string; name: string; entries: CatalogEntry[] }
/** 系统选单:内置一组;各插件一组(有数据脸且写了 library 的、manifest 卡);固定的一组(用户固定在仪表盘 / 卡片区、带参数且有数据脸的实例)。
 *  空组不发;同一个键只出现一次(先到先得)。 */
export function buildCatalog(o: {
  lang: 'zh' | 'en'
  builtin: { name: string; entries: CatalogEntry[] }
  plugins: Array<{ id: string; name: string; entries: CatalogEntry[] }>
  pinned: { name: string; entries: CatalogEntry[] }
}): { lang: 'zh' | 'en'; groups: CatalogGroup[] } {
  const seen = new Set<string>()
  const uniq = (es: CatalogEntry[]): CatalogEntry[] => es.filter((e) => !seen.has(e.key) && (seen.add(e.key), true))
  const groups: CatalogGroup[] = [{ id: 'builtin', name: o.builtin.name, entries: uniq(o.builtin.entries) }]
  for (const p of o.plugins) groups.push({ id: `plugin:${p.id}`, name: p.name, entries: uniq(p.entries) })
  groups.push({ id: 'pinned', name: o.pinned.name, entries: uniq(o.pinned.entries) })
  return { lang: o.lang, groups: groups.filter((g) => g.entries.length) }
}

/** 标题带件数,最多 3 行待办名(纯文本,不带笔记正文);一项没有就写「清空了」那句。 */
export function buildTasksSnapshot(o: { title: string; names: string[]; empty: string; widgetId?: string }): DesktopWidgetSnap {
  const names = o.names.map((n) => n.replace(/\s+/g, ' ').trim()).filter(Boolean)
  const snap: DesktopWidgetSnap = { title: names.length ? `${o.title} · ${names.length}` : o.title, lines: names.length ? names.slice(0, 3) : [o.empty] }
  if (o.widgetId) snap.widgetId = o.widgetId
  return snap
}

/** 节流:第一份马上发,之后两次发送至少隔 gapMs;窗口里来的只留最后一份、窗口一到补发。内容没变不发。
 *  now() = 跳过节流立刻发(换账号 / 清空时用)。 */
export function createThrottle<T>(send: (v: T) => void, gapMs: number, clock: { now(): number; set(fn: () => void, ms: number): unknown; clear(h: unknown): void } = {
  now: () => Date.now(), set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
}) {
  let last = -Infinity
  let lastKey: string | null = null
  let queued: { v: T } | null = null
  let timer: unknown = null
  const fire = (v: T): void => {
    const key = JSON.stringify(v)
    if (key === lastKey) return
    lastKey = key
    last = clock.now()
    send(v)
  }
  return {
    push(v: T): void {
      const wait = last + gapMs - clock.now()
      if (wait <= 0 && !timer) { fire(v); return }
      queued = { v }
      if (!timer) timer = clock.set(() => { timer = null; const q = queued; queued = null; if (q) fire(q.v) }, Math.max(0, wait))
    },
    now(v: T): void {
      if (timer) clock.clear(timer)
      timer = null
      queued = null
      fire(v)
    },
    cancel(): void { if (timer) clock.clear(timer); timer = null; queued = null },
  }
}

/** 进度值夹到 [0, 1e9];非数 / 非有限 → 0(主进程 desktopWidget.ts 的 clampCount 同口径)。 */
export function clampCount(n: unknown): number {
  return typeof n === 'number' && Number.isFinite(n) ? Math.min(1e9, Math.max(0, n)) : 0
}

/** 纯 JS 的 SHA-256(同步;渲染层没有同步的 crypto)。只用来给组件实例键做摘要。 */
export function sha256Hex(text: string): string {
  const primes: number[] = []
  for (let n = 2; primes.length < 64; n++) if (primes.every((p) => n % p !== 0)) primes.push(n)
  const frac = (x: number): number => ((x - Math.floor(x)) * 2 ** 32) >>> 0
  const k = primes.map((p) => frac(Math.cbrt(p)))
  let h = primes.slice(0, 8).map((p) => frac(Math.sqrt(p)))
  const bytes = new TextEncoder().encode(text)
  const total = ((bytes.length + 9 + 63) >> 6) << 6
  const buf = new Uint8Array(total)
  buf.set(bytes)
  buf[bytes.length] = 0x80
  const dv = new DataView(buf.buffer)
  const bits = bytes.length * 8
  dv.setUint32(total - 8, Math.floor(bits / 2 ** 32))
  dv.setUint32(total - 4, bits >>> 0)
  const w = new Uint32Array(64)
  const rotr = (x: number, n: number): number => (x >>> n) | (x << (32 - n))
  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4)
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0
    }
    let [a, b, c, d, e, f, g, hh] = h
    for (let i = 0; i < 64; i++) {
      const t1 = (hh + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + k[i] + w[i]) >>> 0
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0
      hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0
    }
    h = [a, b, c, d, e, f, g, hh].map((x, i) => (x + h[i]) >>> 0)
  }
  return h.map((x) => x.toString(16).padStart(8, '0')).join('')
}

/**
 * 固定的带参数组件实例在系统桌面上的键:pwh:<插件>/<组件>~<实例键 sha256 前 32 位>。参数原文(可能是 private 卡的查询条件)
 * 不进选单 / 快照 / 点按链接;宿主自己按这个摘要映射回实例。
 */
export function pinnedWidgetKey(pluginId: string, widgetId: string, ref: string): string {
  return `pwh:${pluginId}/${widgetId}~${sha256Hex('forsion-widget-instance\u0000' + ref).slice(0, 32)}`
}

