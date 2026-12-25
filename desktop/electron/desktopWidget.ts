/**
 * macOS 系统桌面小组件(WidgetKit 扩展,打包见 build/widget-macos.cjs)的快照写入。
 *
 * 扩展读一个快照文件 widget-snapshot.json = {widgetId?, title?, lines, updatedAt},两处都读、取 updatedAt 新的那份:
 *  ① 包里的助手 forsion-widget-helper 写 App Group 容器(Developer ID 签名才写得进;主进程自己 mkdir 那里一律 EPERM);
 *  ② 主进程直接写扩展自身容器 ~/Library/Containers/<扩展 id>/Data/(ad-hoc 包只有这条;两条都写,
 *     免得某一次助手失败后扩展还认 group 里的旧快照,或 ad-hoc 助手写进了扩展读不到的 group)。
 *     那个目录要扩展先跑过一次(用户把小组件放上桌面)才存在;不存在就跳过,**不自己造**(造出来的不是系统认的容器)。
 *  写成一处即算成功,随后调助手 reloadAllTimelines。写失败不清旧快照(独占新建的临时文件 + 改名)。
 * 快照只留几行文字 + 标题 + 小组件 id + 时间,别的字段一律丢掉(这份文件在应用沙盒外、别的进程读得到)。
 *
 * v2(用户在「编辑小组件」里选显示哪张):同样两处写、同样原子替换,多两份文件 ——
 *  - widget-snapshots.json = {v:2, updatedAt, items: {<组件键>: {layout, layoutVersion, title, ...纯文字字段, private?, updatedAt}}},
 *    最多 16 份;缩略图一律不写,url 只留 forsion://;private 只留标题 + 条数。某个组件这次取数失败(给 null)→ 留它上一份;
 *    这次没提到的键也留着(插件停用 / 不在桌面上时显示最后一份)。上一份从主进程自己的镜像(userData)读:
 *    读不到(不是「不存在」)= 不知道,有取数失败的就整份不写,不拿残缺的那份覆盖。
 *  - widget-catalog.json = 系统选单的可选清单(宿主拼好,标题跟界面语言)。
 *  - 旧的 widget-snapshot.json 照写一份「今日待办」,还没升级的扩展照常显示;三份各写各的,一份失败不连坐。
 *  放在桌面上的有哪几张:助手 `placed`(WidgetCenter.currentConfigurations)。读失败 = 不知道 → 回上一次已知的那份(也记在镜像里)。
 *
 * 不变量(账号 + 库标记):每份数据文件(旧快照 / 各组件快照 / 清单 / 主进程镜像 / 内存里那份)都带 scope =
 * sha256(账号 + 库)的前 32 位,不写账号原文。每一轮先写 widget-current.json = {v:1, scope, updatedAt},扩展只认 scope 和它一致的数据,
 * 不一致 = 没有(只显示「打开 Forsion」)。清空 = 当前标记换成一次性的 x… 值 + 数据写空;三份都写成才算清完,
 * 没写成就在 stateDir 留一个「待清空」标记(读不到也按待清空),下一轮先清再写。读失败一律当「不知道」:不覆盖、不回灌。
 * 纯逻辑与 IO 经 deps 注入,node 可测(desktopWidget.test.ts)。
 */
import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export interface DesktopWidgetSnapshot {
  widgetId?: string
  title?: string
  lines: string[]
  updatedAt: string
  /** 账号 + 库标记(见文件头);旧 IPC 写的没有。 */
  scope?: string
}

export type DesktopWidgetWriteResult =
  | { ok: true; via: 'group' | 'container' | 'both' }
  | { ok: false; reason: 'platform' | 'not-bundled' | 'bad-snapshot' | 'container-missing' | 'write-failed' | 'superseded' }

export const SNAPSHOT_FILE = 'widget-snapshot.json'
const APPEX = 'ForsionWidget.appex'
const HELPER = 'forsion-widget-helper'
const MAX_LINES = 10
const MAX_LINE = 200
const MAX_TITLE = 80
const HELPER_TIMEOUT_MS = 5000
/** 主页卡 id 的形态(deep link 同口径):`plugin:<插件>/<卡>` 带一个斜杠,builtin:* / w_* 不带。 */
export const WIDGET_ID_RE = /^[A-Za-z0-9_:-]+(?:\/[A-Za-z0-9_:-]+)?$/

// ── v2 ──
export const SNAPSHOTS_FILE = 'widget-snapshots.json'
export const CATALOG_FILE = 'widget-catalog.json'
/** 主进程自己的镜像(userData 下):上一份各组件快照 + 上一次已知放在桌面上的那几张。 */
export const STATE_FILE = 'desktop-widget-state.json'
export const MAX_ITEMS = 16
const MAX_ROWS = 8
const MAX_CATALOG = 120
/** 一份文件的上限(助手 stdin 收 256 KB):超了从排在后面的往前丢,保证签名包的 group 也写得进。 */
export const MAX_FILE_BYTES = 240 * 1024
const bytes = (v: unknown): number => Buffer.byteLength(JSON.stringify(v), 'utf8')
/** 宿主认得的版式;扩展认不出的版式 / 更高的 layoutVersion 自己画「更新 Forsion 后显示」。 */
const LAYOUTS = ['list', 'stat', 'progress', 'item', 'unsupported'] as const
export type WidgetLayoutV2 = (typeof LAYOUTS)[number]
/**
 * 组件键:内置(builtin:tasks)、manifest 卡(plugin:<插件>/<卡>)、带参数的组件实例(pwh:<插件>/<组件>~<参数的 sha256 前 32 位>)。
 * 实例参数原文不出应用(选单 / 快照 / 点按链接都只有摘要),宿主自己把摘要映射回实例。
 */
export const ITEM_KEY_RE = /^(?:[A-Za-z0-9_:-]+(?:\/[A-Za-z0-9_:-]+)?|pwh:[a-z0-9][a-z0-9-]{0,63}\/[a-z0-9][a-z0-9-]{0,47}~[0-9a-f]{32})$/
const ITEM_KEY_MAX = 200
export const isItemKey = (k: unknown): k is string => typeof k === 'string' && k.length > 0 && k.length <= ITEM_KEY_MAX && ITEM_KEY_RE.test(k)
export type WidgetFamily = 's' | 'm' | 'l'
export interface PlacedWidget { key: string; family: WidgetFamily }

type Tone = 'accent' | 'warn' | 'muted'
export interface WidgetRowV2 { title: string; time?: string; meta?: string; tone?: Tone; done?: boolean; url?: string }
/** 一张组件的快照:只有纯文字 / 数字,没有缩略图;private 时只剩标题 + 条数。 */
export interface WidgetItemV2 {
  layout: WidgetLayoutV2
  layoutVersion: number
  title: string
  updatedAt: string
  private?: true
  count?: number
  url?: string
  rows?: WidgetRowV2[]
  footer?: string
  empty?: string
  value?: string
  unit?: string
  label?: string
  delta?: string
  tone?: Tone
  done?: number
  total?: number
  meta?: string
  head?: string
  text?: string
  source?: string
  time?: string
}
export interface WidgetSnapshotsV2 { v: 2; scope: string; updatedAt: string; items: Record<string, WidgetItemV2> }
export interface WidgetCatalogEntry { key: string; name: string }
export interface WidgetCatalogGroup { id: string; name: string; entries: WidgetCatalogEntry[] }
export interface WidgetCatalog { v: 1; scope?: string; lang: 'zh' | 'en'; updatedAt: string; groups: WidgetCatalogGroup[] }
/**
 * 渲染层发来的一次发布:scope = 当前账号 + 库(只在主进程里算摘要,不落原文;缺了不发布);items 里 null = 这次取数失败(留上一份);
 * private = 现在是 private 的组件键(上一份里它的正文立刻剥掉,不等取数成功);reset = 换账号 / 清空(先清掉全部)。
 */
export interface DesktopWidgetPublish { scope?: unknown; items?: Record<string, unknown>; catalog?: unknown; legacy?: unknown; reset?: boolean; private?: unknown }
export type DesktopWidgetPublishResult = {
  ok: boolean
  current?: DesktopWidgetWriteResult
  /** 这一轮处理了待清空时:三份(当前标记 / 旧快照 / 各组件快照)都写成 = true。 */
  cleared?: boolean
  legacy?: DesktopWidgetWriteResult
  snapshots?: DesktopWidgetWriteResult
  catalog?: DesktopWidgetWriteResult
  reason?: string
}

/** 按码点截断并丢掉落单的代理项:按 UTF-16 截会把 emoji 劈成半个,扩展的 JSON 解码器整份拒收。 */
function clean(s: string, max: number): string {
  const whole = s.slice(0, max * 4).replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
  return Array.from(whole.replace(/\s+/g, ' ').trim()).slice(0, max).join('')
}

// ── 账号 + 库标记 ──
export const CURRENT_FILE = 'widget-current.json'
export const CLEAR_MARK_FILE = 'desktop-widget-clear-pending'
/** s… = 某个账号 + 库的摘要;x… = 清空时用的一次性值(什么数据都对不上)。 */
export const SCOPE_RE = /^[sx][0-9a-f]{32}$/
const scopeOk = (v: unknown): v is string => typeof v === 'string' && SCOPE_RE.test(v)
/** {account, vault} → 不可逆摘要;缺一个 / 不是字符串 → null(调用方不发布)。 */
export function scopeTag(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const { account, vault } = raw as Record<string, unknown>
  if (typeof account !== 'string' || !account || account.length > 512) return null
  if (typeof vault !== 'string' || !vault || vault.length > 4096) return null
  return 's' + createHash('sha256').update(`forsion-desktop-widget\0${account}\0${vault}`).digest('hex').slice(0, 32)
}

/** 只收白名单字段;lines 里非字符串 / 空行丢掉,最多 10 行、每行 200 字。不是对象或没有 lines 数组 → null。 */
export function sanitizeSnapshot(raw: unknown, now: Date = new Date()): DesktopWidgetSnapshot | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  if (!Array.isArray(r.lines)) return null
  const lines = r.lines.slice(0, MAX_LINES * 4).filter((l): l is string => typeof l === 'string').map((l) => clean(l, MAX_LINE)).filter(Boolean).slice(0, MAX_LINES)
  const out: DesktopWidgetSnapshot = { lines, updatedAt: now.toISOString() }
  if (typeof r.title === 'string' && clean(r.title, MAX_TITLE)) out.title = clean(r.title, MAX_TITLE)
  // 扩展把它编码后拼进 forsion://widget/<id>,点按落到主页的 [data-home-id=id]
  if (typeof r.widgetId === 'string' && r.widgetId.length <= 128 && WIDGET_ID_RE.test(r.widgetId)) out.widgetId = r.widgetId
  // 调用方给的时间只认过去的合法时间(数据产生的时刻);缺 / 非法 / 将来 → 现在
  if (typeof r.updatedAt === 'string') {
    const t = Date.parse(r.updatedAt)
    if (Number.isFinite(t) && t <= now.getTime()) out.updatedAt = new Date(t).toISOString()
  }
  return out
}

const str = (v: unknown, max: number): string | undefined => {
  if (typeof v === 'number' && Number.isFinite(v)) v = String(v)
  if (typeof v !== 'string') return undefined
  const c = clean(v, max)
  return c || undefined
}
const fnum = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const tone = (v: unknown): Tone | undefined => (v === 'accent' || v === 'warn' || v === 'muted' ? v : undefined)
/** 只留 forsion://(扩展拿它当点按落点);别的协议一律丢。 */
export function forsionUrl(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  const s = v.trim()
  // 只收可打印 ASCII:落单代理项 / 控制字符会让扩展的 JSON 解码整份拒收
  return s.length <= 512 && /^forsion:\/\/[\x21-\x7e]+$/i.test(s) ? s : undefined
}
export const clampCount = (n: number): number => Math.min(1e9, Math.max(0, n))
const put = <T extends object>(o: T, k: keyof T, v: unknown): void => { if (v !== undefined) (o as Record<string, unknown>)[k as string] = v }

/** 一张组件的快照收紧成白名单字段(缩略图、正文以外的字段、外链一律丢)。不是对象 / 没有版式 → null。 */
export function sanitizeItem(raw: unknown, now: Date = new Date()): WidgetItemV2 | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  if (typeof r.layout !== 'string') return null
  // 宿主不认识的版式照样发「unsupported」,扩展画「更新 Forsion 后显示」
  const layout: WidgetLayoutV2 = (LAYOUTS as readonly string[]).includes(r.layout) ? (r.layout as WidgetLayoutV2) : 'unsupported'
  const lv = r.layoutVersion
  const out: WidgetItemV2 = {
    layout,
    layoutVersion: Number.isInteger(lv) && (lv as number) >= 1 && (lv as number) <= 1000 ? (lv as number) : 1,
    title: str(r.title, MAX_TITLE) ?? 'Forsion',
    updatedAt: now.toISOString(),
  }
  if (typeof r.updatedAt === 'string') {
    const t = Date.parse(r.updatedAt)
    if (Number.isFinite(t) && t <= now.getTime()) out.updatedAt = new Date(t).toISOString()
  }
  const rows = layout === 'list' && Array.isArray(r.rows) ? r.rows : null
  if (r.private === true) {
    // 系统桌面在应用沙盒外:private 只留标题和「N 条」,别的内容一个字也不写
    out.private = true
    const n = fnum(r.count) ?? (rows ? rows.length : undefined)
    if (n !== undefined && n >= 0) out.count = Math.min(9999, Math.floor(n))
    return out
  }
  put(out, 'url', forsionUrl(r.url))
  switch (layout) {
    case 'list': {
      out.rows = (rows ?? []).slice(0, MAX_ROWS * 4).flatMap((x): WidgetRowV2[] => {
        if (!x || typeof x !== 'object') return []
        const o = x as Record<string, unknown>
        const title = str(o.title, MAX_LINE)
        if (!title) return []
        const row: WidgetRowV2 = { title }
        put(row, 'time', str(o.time, 24))
        put(row, 'meta', str(o.meta, 40))
        put(row, 'tone', tone(o.tone))
        if (typeof o.done === 'boolean') row.done = o.done
        put(row, 'url', forsionUrl(o.url))
        return [row]
      }).slice(0, MAX_ROWS)
      // 镜像里读回来的已截到 8 行,count 以存下的为准
      out.count = Math.min(9999, Math.max(0, Math.floor(fnum(r.count) ?? (rows ? rows.length : 0))))
      put(out, 'footer', str(r.footer, MAX_TITLE))
      put(out, 'empty', str(r.empty, MAX_TITLE))
      break
    }
    case 'stat':
      put(out, 'value', str(r.value, 24))
      put(out, 'unit', str(r.unit, 12))
      put(out, 'label', str(r.label, MAX_TITLE))
      put(out, 'delta', str(r.delta, 40))
      put(out, 'tone', tone(r.tone))
      break
    case 'progress': {
      const done = fnum(r.done)
      const total = fnum(r.total)
      // 夹到 [0, 1e9]:扩展按 Double 画,超大值也不崩
      if (done !== undefined && total !== undefined) { out.done = clampCount(done); out.total = clampCount(total) }
      put(out, 'label', str(r.label, MAX_TITLE))
      put(out, 'meta', str(r.meta, MAX_TITLE))
      break
    }
    case 'item':
      // 缩略图不写:系统桌面上不画,也不把插件包外的地址带出沙盒
      put(out, 'head', str(r.head, MAX_LINE))
      put(out, 'text', str(r.text, 400))
      put(out, 'source', str(r.source, 60))
      put(out, 'time', str(r.time, 40))
      break
    case 'unsupported':
      break
  }
  return out
}

/** 选单清单收紧:分组 / 条目只留键和名字,键不合规的丢,总数有上限。不是对象 → null(不写,留上一份)。 */
export function sanitizeCatalog(raw: unknown, now: Date = new Date()): WidgetCatalog | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  if (!Array.isArray(r.groups)) return null
  let budget = MAX_CATALOG
  const seen = new Set<string>()
  const groups: WidgetCatalogGroup[] = []
  for (const g of r.groups.slice(0, 64)) {
    if (!g || typeof g !== 'object') continue
    const go = g as Record<string, unknown>
    const id = str(go.id, 80)
    const name = str(go.name, MAX_TITLE)
    if (!id || !name || !Array.isArray(go.entries)) continue
    const entries: WidgetCatalogEntry[] = []
    for (const e of go.entries) {
      if (budget <= 0) break
      if (!e || typeof e !== 'object') continue
      const eo = e as Record<string, unknown>
      const ename = str(eo.name, MAX_TITLE)
      if (!isItemKey(eo.key) || !ename || seen.has(eo.key)) continue
      seen.add(eo.key)
      entries.push({ key: eo.key, name: ename })
      budget--
    }
    if (entries.length) groups.push({ id, name, entries })
  }
  const cat: WidgetCatalog = { v: 1, ...(scopeOk(r.scope) ? { scope: r.scope } : {}), lang: r.lang === 'en' ? 'en' : 'zh', updatedAt: now.toISOString(), groups }
  // 体积上限:从最后一组的最后一条往前丢
  while (cat.groups.length && bytes(cat) > MAX_FILE_BYTES) {
    const g = cat.groups[cat.groups.length - 1]
    g.entries.pop()
    if (!g.entries.length) cat.groups.pop()
  }
  return cat
}

interface ScopedItems { scope: string; updatedAt: string; items: Record<string, WidgetItemV2> }
interface MirrorState extends ScopedItems { placed?: PlacedWidget[] }

function readPlacedList(raw: unknown): PlacedWidget[] | null {
  if (!Array.isArray(raw)) return null
  const out: PlacedWidget[] = []
  for (const x of raw.slice(0, 200)) {
    if (!x || typeof x !== 'object') continue
    const o = x as Record<string, unknown>
    const family: WidgetFamily | undefined = o.family === 's' || o.family === 'm' || o.family === 'l' ? o.family : undefined
    if (family && isItemKey(o.key)) out.push({ key: o.key, family })
  }
  return out
}

/** 一份各组件快照严格读回:有一张解不回来 = 整份不知道(不拿缩水的当上一份);旧形态的键(pw:<参数原文>)不再认,丢掉。 */
function parseItemsStrict(raw: unknown): Record<string, WidgetItemV2> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const items: Record<string, WidgetItemV2> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!isItemKey(k)) continue
    const it = sanitizeItem(v)
    if (!it) return null
    items[k] = it
  }
  return items
}

function parseScoped(text: string): ScopedItems | null {
  try {
    const j = JSON.parse(text) as Record<string, unknown>
    if (!j || typeof j !== 'object' || Array.isArray(j)) return null
    const items = parseItemsStrict(j.items)
    if (!items) return null
    return { scope: scopeOk(j.scope) ? j.scope : '', updatedAt: typeof j.updatedAt === 'string' ? j.updatedAt : '', items }
  } catch { return null }
}

/** 镜像:不存在 → 空(scope 空,谁也对不上);读不了 / 解析不了 / 有一张解不回来 → null(= 不知道,别拿空的往下走)。 */
export function readMirror(deps: Pick<DesktopWidgetDeps, 'stateDir' | 'readExisting'>): MirrorState | null {
  let text: string | null
  try { text = deps.readExisting(path.join(deps.stateDir, STATE_FILE)) } catch { return null }
  if (text === null) return { scope: '', updatedAt: '', items: {} }
  const got = parseScoped(text)
  if (!got) return null
  let placed: PlacedWidget[] | null = null
  try { placed = readPlacedList((JSON.parse(text) as Record<string, unknown>).placed) } catch { placed = null }
  return placed ? { ...got, placed } : got
}

/** 现在是 private 的组件:上一份里的正文立刻剥成标题 + 条数(不等这次取数成功)。 */
export function stripPrivate(items: Record<string, WidgetItemV2>, priv: ReadonlySet<string>): Record<string, WidgetItemV2> {
  if (!priv.size) return items
  const out: Record<string, WidgetItemV2> = {}
  for (const [k, v] of Object.entries(items)) out[k] = priv.has(k) && !v.private ? (sanitizeItem({ ...v, private: true }) ?? v) : v
  return out
}

function privateKeys(raw: unknown): Set<string> {
  return new Set(Array.isArray(raw) ? raw.slice(0, 500).filter(isItemKey) : [])
}

/**
 * 这次的各组件快照和上一份合起来:新值覆盖;null(取数失败)留上一份;这次没提到的也留着。最多 16 份:
 * 这次提到的优先,其余按 updatedAt 新的留。prev = null(上一份读不到)时:有取数失败的 → null(整份不写),否则只用这次的。
 * priv 里的键这次给的也只收标题 + 条数。
 */
export function mergeItems(prev: Record<string, WidgetItemV2> | null, fresh: Record<string, unknown>, now: Date = new Date(), priv: ReadonlySet<string> = new Set()): Record<string, WidgetItemV2> | null {
  const mentioned: string[] = []
  const next: Record<string, WidgetItemV2> = {}
  let failed = false
  for (const [k, v] of Object.entries(fresh)) {
    if (!isItemKey(k)) continue
    const it = v === null ? null : sanitizeItem(priv.has(k) && v && typeof v === 'object' ? { ...(v as object), private: true } : v, now)
    if (it) { next[k] = it; mentioned.push(k); continue }
    failed = true
    if (prev?.[k]) { next[k] = prev[k]; mentioned.push(k) }
  }
  if (!prev && failed) return null
  const keep = mentioned.slice(0, MAX_ITEMS)
  const rest = Object.entries(prev ?? {}).filter(([k]) => !(k in next))
    .sort((a, b) => Date.parse(b[1].updatedAt) - Date.parse(a[1].updatedAt))
    .map(([k]) => k)
  const out: Record<string, WidgetItemV2> = {}
  for (const k of keep) out[k] = next[k]
  for (const k of rest) { if (Object.keys(out).length >= MAX_ITEMS) break; out[k] = prev![k] }
  // 体积上限:从排在后面的(这次没提到的、旧的)往前丢
  const keys = Object.keys(out)
  while (keys.length && bytes({ v: 2, scope: 's'.repeat(33), updatedAt: now.toISOString(), items: out }) > MAX_FILE_BYTES) delete out[keys.pop()!]
  return out
}

/** 打包后的主程序在 <App>.app/Contents/MacOS/<名字>;扩展和助手都相对它找。 */
export function widgetBundlePaths(execPath: string): { infoPlist: string; helper: string } {
  const contents = path.dirname(path.dirname(execPath))
  return {
    infoPlist: path.join(contents, 'PlugIns', APPEX, 'Contents', 'Info.plist'),
    helper: path.join(contents, 'MacOS', HELPER),
  }
}

/** 扩展 Info.plist(build/widget-macos.cjs 写的 XML)里取扩展 id。没有 / 形态不对 → null。 */
export function parseAppexInfo(xml: string): { extId: string } | null {
  const extId = xml.match(/<key>CFBundleIdentifier<\/key>\s*<string>([^<]+)<\/string>/)?.[1]?.trim()
  if (!extId || !/^[A-Za-z0-9.-]+$/.test(extId)) return null
  return { extId }
}

export interface DesktopWidgetDeps {
  platform: NodeJS.Platform
  execPath: string
  /** 真实主目录(不跟 HOME):扩展容器在用户真主目录下。 */
  home: string
  /** 主进程自己的目录(userData):放镜像 desktop-widget-state.json 和「待清空」标记。 */
  stateDir: string
  readFile(p: string): string | null
  /** 不存在 → null;别的读失败要抛错(读失败 ≠ 空)。 */
  readExisting(p: string): string | null
  isDir(p: string): boolean
  /** 独占新建的临时文件 + 改名;失败要抛错且不动旧文件。 */
  writeFileAtomic(p: string, data: string): void
  /** 删文件;不存在算成功,别的失败抛错。 */
  removeFile(p: string): void
  /** 跑助手;退出码 0 = 成功。超时(杀掉后立刻回失败)/ 起不来按失败。 */
  runHelper(helper: string, args: string[], stdin?: string): Promise<boolean>
  /** 跑助手取 stdout;退出码非 0 / 超时 / 起不来 → null。 */
  runHelperOutput(helper: string, args: string[]): Promise<string | null>
  log(msg: string): void
}

export function writeFileAtomic(p: string, data: string): void {
  // 随机名 + 'wx':撞上已有的同名文件(哪怕是指向旧快照的链接)就失败,绝不先截断旧快照
  const tmp = path.join(path.dirname(p), `.${path.basename(p)}.${randomBytes(8).toString('hex')}.tmp`)
  try {
    fs.writeFileSync(tmp, data, { flag: 'wx', mode: 0o600 })
    fs.renameSync(tmp, p)
  } catch (error) {
    try { fs.unlinkSync(tmp) } catch { /* 临时文件本就没写成 */ }
    throw error
  }
}

/** 跑一次助手。超时:SIGKILL 后**立刻**回失败,不等 close / error(卡死的进程不拖住写队列)。 */
export function runHelperProcess(helper: string, args: string[], stdin: string | undefined, capture: boolean, timeoutMs = HELPER_TIMEOUT_MS): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    let timer: NodeJS.Timeout | undefined
    let done = false
    let out = ''
    const finish = (ok: boolean): void => { if (!done) { done = true; if (timer) clearTimeout(timer); resolve({ ok, out: ok ? out : '' }) } }
    let child: ReturnType<typeof spawn>
    try { child = spawn(helper, args, { stdio: ['pipe', capture ? 'pipe' : 'ignore', 'ignore'] }) } catch { finish(false); return }
    timer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch { /* 已经退了 */ }
      finish(false)
    }, timeoutMs)
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (d: string) => { if (out.length < 1 << 20) out += d })
    child.on('error', () => finish(false))
    child.on('close', (code) => finish(code === 0))
    child.stdin?.on('error', () => { /* 助手提前退出时的 EPIPE,结果看退出码 */ })
    child.stdin?.end(stdin ?? '')
  })
}

export function defaultDesktopWidgetDeps(stateDir = path.join(os.userInfo().homedir, '.forsion-desktop-widget')): DesktopWidgetDeps {
  return {
    platform: process.platform,
    execPath: process.execPath,
    home: os.userInfo().homedir,
    stateDir,
    readFile: (p) => { try { return fs.readFileSync(p, 'utf8') } catch { return null } },
    readExisting: (p) => {
      try { return fs.readFileSync(p, 'utf8') } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw error
      }
    },
    isDir: (p) => { try { return fs.statSync(p).isDirectory() } catch { return false } },
    writeFileAtomic,
    removeFile: (p) => {
      try { fs.unlinkSync(p) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
    },
    runHelper: async (helper, args, stdin) => (await runHelperProcess(helper, args, stdin, false)).ok,
    runHelperOutput: async (helper, args) => { const r = await runHelperProcess(helper, args, undefined, true); return r.ok ? r.out : null },
    log: (msg) => console.log(`[desktop-widget] ${msg}`),
  }
}

let defaultDeps: DesktopWidgetDeps | null = null
/** 主进程启动时给一次 userData(镜像放这里);不给就用默认目录。 */
export function configureDesktopWidget(stateDir: string): void { defaultDeps = defaultDesktopWidgetDeps(stateDir) }
const depsOr = (d?: DesktopWidgetDeps): DesktopWidgetDeps => d ?? (defaultDeps ??= defaultDesktopWidgetDeps())

// 只留最新:正在写时又来的请求只保留最后一份,前面没轮上的直接作废(报 superseded),不排长队。
// 快照(旧)和发布(v2)走同一条队:同一时刻只有一次在写。清空不作废:它的回调转给顶掉它的那一次(那一次照样先清)。
type Job = { run: (deps: DesktopWidgetDeps) => Promise<unknown>; deps: DesktopWidgetDeps; settle: Array<(r: unknown) => void>; superseded: unknown; failed: unknown; carry: boolean }
let running: Promise<void> | null = null
let pending: Job | null = null
/** 上一次助手读到的「放在桌面上的」;发布时写进镜像,重启后读不到助手时还认它。 */
let lastPlaced: PlacedWidget[] | null = null
/** 最近一次写成的各组件快照(带 scope):镜像写失败时下一轮从它算,不回到更旧的那份。 */
let mem: ScopedItems | null = null
/** 待清空:落盘标记写不进时内存里也记一笔;gen 防止在途的那次把后来新记的待清空抹掉。 */
let clearPendingMem = false
let clearGen = 0
/** 最近一次处理待清空的结果(clearDesktopWidgetSnapshot 据此报成没成)。 */
let clearOutcome: DesktopWidgetPublishResult | null = null

function enqueue<R>(run: (deps: DesktopWidgetDeps) => Promise<R>, deps: DesktopWidgetDeps, superseded: R, failed: R, carry = false): Promise<R> {
  return new Promise((resolve) => {
    let carried: Array<(r: unknown) => void> = []
    if (pending) {
      if (pending.carry) carried = pending.settle.splice(0)
      else for (const s of pending.settle.splice(0)) s(pending.superseded)
    }
    pending = { run, deps, settle: [...carried, resolve as (r: unknown) => void], superseded, failed, carry: carry || carried.length > 0 }
    if (!running) running = drain()
  })
}

const markPath = (d: DesktopWidgetDeps): string => path.join(d.stateDir, CLEAR_MARK_FILE)
function markClear(d: DesktopWidgetDeps): void {
  clearPendingMem = true
  clearGen++
  try { d.writeFileAtomic(markPath(d), new Date().toISOString()) } catch (error) {
    d.log(`「待清空」标记写不进(只记在内存里):${(error as Error).message}`)
  }
}
/** 有待清空吗:内存记着 / 标记文件在 / 标记读不了(不知道 → 按待清空)。 */
function clearIsPending(d: DesktopWidgetDeps): boolean {
  if (clearPendingMem) return true
  try { return d.readExisting(markPath(d)) !== null } catch { return true }
}
function unmarkClear(d: DesktopWidgetDeps, gen: number): void {
  if (gen !== clearGen) return // 这一轮跑的时候又来了新的清空:留给下一轮
  try {
    d.removeFile(markPath(d))
    clearPendingMem = false
  } catch (error) {
    d.log(`「待清空」标记删不掉(下一轮再清一次):${(error as Error).message}`)
  }
}

/** 写一份快照给系统桌面小组件(旧 IPC,不带 scope:有当前标记后扩展不认它)。有待清空就先清。不抛错。 */
export function writeDesktopWidgetSnapshot(snap: unknown, deps?: DesktopWidgetDeps): Promise<DesktopWidgetWriteResult> {
  const superseded: DesktopWidgetWriteResult = { ok: false, reason: 'superseded' }
  const failed: DesktopWidgetWriteResult = { ok: false, reason: 'write-failed' }
  return enqueue(async (d) => {
    if (!clearIsPending(d)) return writeLegacy(snap, undefined, d, true)
    const r = await publishOnce({}, d, true)
    return r.legacy ?? failed
  }, depsOr(deps), superseded, failed)
}

/** v2 发布:当前标记、旧快照(今日待办)、各组件快照、选单清单依次写,最后刷新一次。不抛错。 */
export function publishDesktopWidgets(pub: unknown, deps?: DesktopWidgetDeps): Promise<DesktopWidgetPublishResult> {
  const d = depsOr(deps)
  if (pub && typeof pub === 'object' && (pub as DesktopWidgetPublish).reset === true && hasWidget(d)) markClear(d)
  return enqueue((dd) => publishOnce(pub, dd), d, { ok: false, reason: 'superseded' }, { ok: false, reason: 'write-failed' })
}

/**
 * 清掉桌面上的内容(清数据 / 换账号):当前标记换成一次性值、旧快照写空、各组件快照清空、镜像清空(连 placed)。
 * ok = 三份都写成了(或者这台机器 / 这个包根本没有小组件);没写成留「待清空」,下一轮先清。
 */
export async function clearDesktopWidgetSnapshot(deps?: DesktopWidgetDeps): Promise<DesktopWidgetPublishResult> {
  const d = depsOr(deps)
  // 没有小组件的机器 / 包(非 mac、dev、没打进扩展):桌面上本就没有可清的,也不留标记
  const t = resolveTarget(d)
  if ('fail' in t) return { ok: true, cleared: true, reason: t.fail.ok ? undefined : t.fail.reason }
  markClear(d)
  lastPlaced = null
  clearOutcome = null
  await enqueue((dd) => publishOnce({}, dd, true), d, { ok: false, reason: 'superseded' }, { ok: false, reason: 'write-failed' }, true)
  const o = clearOutcome as DesktopWidgetPublishResult | null
  if (!o) return { ok: false, reason: 'write-failed' }
  return { ...o, ok: o.cleared === true }
}

/**
 * 清数据时要不要列进「没清干净」:没清成就列,唯独「助手写不进 + 扩展容器还不存在」(ad-hoc 包、小组件从没放上过桌面)
 * 不列 —— 我们从没写成过任何一份;「待清空」标记照样留着,下一次能写时先清。
 */
export function clearLeftovers(r: DesktopWidgetPublishResult | null): boolean {
  if (r?.ok) return false
  return r?.current?.ok === false && r.current.reason === 'container-missing' ? false : true
}

async function drain(): Promise<void> {
  while (pending) {
    const job = pending
    pending = null
    let result: unknown
    try { result = await job.run(job.deps) } catch (error) {
      job.deps.log(`写快照异常:${(error as Error).message}`)
      result = job.failed
    }
    for (const s of job.settle) s(result)
  }
  running = null
}

interface Target { helper: string; dir: string }
type TargetResult = { target: Target } | { fail: DesktopWidgetWriteResult }

const hasWidget = (d: DesktopWidgetDeps): boolean => !('fail' in resolveTarget(d))

function resolveTarget(deps: DesktopWidgetDeps): TargetResult {
  if (deps.platform !== 'darwin') return { fail: { ok: false, reason: 'platform' } }
  const paths = widgetBundlePaths(deps.execPath)
  const plist = deps.readFile(paths.infoPlist)
  const info = plist === null ? null : parseAppexInfo(plist)
  if (!info) return { fail: { ok: false, reason: 'not-bundled' } } // dev / 单品 / 没 swiftc 打的包:没有扩展
  return { target: { helper: paths.helper, dir: path.join(deps.home, 'Library', 'Containers', info.extId, 'Data') } }
}

/** 一份文件两处写:助手写 App Group(助手自己从扩展 Info.plist 认 group,不收调用方给的),主进程写扩展容器。写成一处即成功。 */
async function writeBoth(t: Target, file: string, helperArgs: string[], json: string, deps: DesktopWidgetDeps): Promise<DesktopWidgetWriteResult> {
  const group = await deps.runHelper(t.helper, helperArgs, json)
  let container = false
  if (deps.isDir(t.dir)) {
    try {
      deps.writeFileAtomic(path.join(t.dir, file), json)
      container = true
    } catch (error) {
      deps.log(`写扩展容器失败,旧的 ${file} 保留:${(error as Error).message}`)
    }
  } else if (!group) {
    deps.log(`App Group 写不进,扩展容器还不存在(小组件没放上过桌面)→ 跳过 ${file}:${t.dir}`)
    return { ok: false, reason: 'container-missing' }
  }
  if (!group && !container) return { ok: false, reason: 'write-failed' }
  return { ok: true, via: group && container ? 'both' : group ? 'group' : 'container' }
}

async function reload(t: Target, deps: DesktopWidgetDeps): Promise<void> {
  if (!(await deps.runHelper(t.helper, ['reload']))) deps.log('reloadAllTimelines 失败(小组件按自己的周期刷新)')
}

async function writeLegacy(snap: unknown, scope: string | undefined, deps: DesktopWidgetDeps, doReload: boolean): Promise<DesktopWidgetWriteResult> {
  const t = resolveTarget(deps)
  if ('fail' in t) return t.fail
  const clean = sanitizeSnapshot(snap)
  if (!clean) return { ok: false, reason: 'bad-snapshot' }
  if (scope) clean.scope = scope
  const r = await writeBoth(t.target, SNAPSHOT_FILE, ['write'], JSON.stringify(clean), deps)
  if (r.ok && doReload) await reload(t.target, deps)
  return r
}

function writeMirror(deps: DesktopWidgetDeps, state: MirrorState): void {
  try { deps.writeFileAtomic(path.join(deps.stateDir, STATE_FILE), JSON.stringify(state)) } catch (error) {
    deps.log(`写镜像失败(这次运行里按内存那份算):${(error as Error).message}`)
  }
}

/** 扩展容器里那份各组件快照:不存在 → 'absent';读不了 / 解不回 → null。 */
function readContainerSnaps(t: Target, deps: DesktopWidgetDeps): ScopedItems | 'absent' | null {
  let text: string | null
  try { text = deps.readExisting(path.join(t.dir, SNAPSHOTS_FILE)) } catch { return null }
  return text === null ? 'absent' : parseScoped(text)
}

/**
 * 这一轮合并的底:同 scope 的内存那份 > 镜像 / 扩展容器里同 scope 的(取新的)。都对不上:镜像读得到 → 空(换了账号 / 库,从头来);
 * 镜像读不到 → null(不知道,这一轮不写各组件快照)。
 */
function baseFor(scope: string, t: Target, deps: DesktopWidgetDeps, mirror: MirrorState | null): Record<string, WidgetItemV2> | null {
  if (mem?.scope === scope) return mem.items
  const c = readContainerSnaps(t, deps)
  const cands = [mirror, c].filter((x): x is ScopedItems => !!x && x !== 'absent' && x.scope === scope)
  if (cands.length) return cands.sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0))[0].items
  return mirror ? {} : null
}

async function publishOnce(raw: unknown, deps: DesktopWidgetDeps, forceClear = false): Promise<DesktopWidgetPublishResult> {
  const r: DesktopWidgetPublish = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as DesktopWidgetPublish : {}
  const gen = clearGen
  const t = resolveTarget(deps)
  if ('fail' in t) {
    // 没有小组件的机器 / 包:桌面上本就没有可清的(也不读 / 不留「待清空」标记)
    const res: DesktopWidgetPublishResult = { ok: false, reason: t.fail.ok ? undefined : t.fail.reason }
    if (forceClear || r.reset === true) clearOutcome = { ...res, cleared: true }
    return res
  }
  const pendingClear = forceClear || r.reset === true || clearIsPending(deps)
  const tag = forceClear ? null : scopeTag(r.scope)
  if (!tag && !pendingClear) return { ok: false, reason: 'no-scope' } // 不知道是哪个账号 / 库:不发布
  const target = t.target
  const pure = !tag // 只清空(清数据 / 换账号后还不知道新的是谁)
  const scope = tag ?? `x${randomBytes(16).toString('hex')}`
  const now = new Date()
  const out: DesktopWidgetPublishResult = { ok: false }
  // ⓪ 当前标记先写:扩展只认 scope 和它一致的数据。写不进 → 这一轮什么都不写(写了扩展也不认,清空也不成立)
  out.current = await writeBoth(target, CURRENT_FILE, ['write', 'current'], JSON.stringify({ v: 1, scope, updatedAt: now.toISOString() }), deps)
  if (!out.current.ok) {
    deps.log(`当前标记写不进 → 这一轮不写数据${pendingClear ? ',待清空留到下一轮' : ''}`)
    out.reason = 'current-failed'
    if (pendingClear) { out.cleared = false; clearOutcome = out }
    return out
  }
  // ① 旧文件:还没升级的扩展照常显示今日待办(失败不连坐);清空时写空的
  const legacy = pure || (pendingClear && r.legacy === undefined) ? { lines: [] } : r.legacy
  if (legacy !== undefined) out.legacy = await writeLegacy(legacy, scope, deps, false)
  // ② 各组件快照
  const fresh = pure ? {} : r.items && typeof r.items === 'object' && !Array.isArray(r.items) ? r.items : pendingClear ? {} : undefined
  if (fresh) {
    const mirror = readMirror(deps)
    if (!mirror) deps.log('镜像读不到(不是不存在):按「不知道上一份」处理')
    const base = pendingClear ? {} : baseFor(scope, target, deps, mirror)
    if (!base) {
      deps.log('上一份读不到 → 各组件快照这一轮不写,旧的留着')
      out.snapshots = { ok: false, reason: 'write-failed' }
    } else {
      const priv = privateKeys(r.private)
      const items = mergeItems(stripPrivate(base, priv), fresh, now, priv) ?? {}
      const snaps: WidgetSnapshotsV2 = { v: 2, scope, updatedAt: now.toISOString(), items }
      out.snapshots = await writeBoth(target, SNAPSHOTS_FILE, ['write', 'snapshots'], JSON.stringify(snaps), deps)
      // 扩展那边写成了才前移内存 / 镜像(两处都没写成就还从上一份算);清空连 placed 一起清
      if (out.snapshots.ok) {
        mem = { scope, updatedAt: snaps.updatedAt, items }
        if (pure) lastPlaced = null
        const placed = pure ? undefined : lastPlaced ?? mirror?.placed
        writeMirror(deps, placed ? { ...mem, placed } : { ...mem })
      }
    }
  }
  // ③ 选单清单:收不紧(不是对象)就不写,留上一份;只清空时不动(扩展按 scope 不认旧的)
  if (!pure && r.catalog !== undefined) {
    const cat = sanitizeCatalog(r.catalog && typeof r.catalog === 'object' ? { ...(r.catalog as object), scope } : r.catalog, now)
    out.catalog = cat ? await writeBoth(target, CATALOG_FILE, ['write', 'catalog'], JSON.stringify(cat), deps) : { ok: false, reason: 'bad-snapshot' }
  }
  if (pendingClear) {
    out.cleared = out.legacy?.ok === true && out.snapshots?.ok === true
    if (out.cleared) unmarkClear(deps, gen)
    else deps.log('清空没写全 → 「待清空」留着,下一轮先清再写')
    clearOutcome = out
  }
  out.ok = pure ? out.cleared === true : [out.legacy, out.snapshots, out.catalog].some((x) => x?.ok)
  await reload(target, deps)
  return out
}

/**
 * 桌面上放着哪几张(助手 placed → [{key, family}])。读不到 / 解析不了 = 不知道:known=false,
 * placed 回上一次已知的那份(镜像里记的;从来没读到过 = 空),调用方再并上今日待办 —— 不当成「一个都没放」。
 */
export async function readPlacedWidgets(deps?: DesktopWidgetDeps): Promise<{ known: boolean; placed: PlacedWidget[] }> {
  const d = depsOr(deps)
  const t = resolveTarget(d)
  if ('fail' in t) return { known: false, placed: [] }
  const last = lastPlaced ?? readMirror(d)?.placed ?? []
  const text = await d.runHelperOutput(t.target.helper, ['placed'])
  let placed: PlacedWidget[] | null = null
  if (text !== null) { try { placed = readPlacedList(JSON.parse(text)) } catch { placed = null } }
  if (!placed) {
    d.log('placed 读不到(助手调不了 WidgetCenter?)→ 按上一次已知的算')
    return { known: false, placed: last }
  }
  // 记在内存里,下一次发布时随镜像落盘(镜像只在写队列里写,不和发布抢)
  lastPlaced = placed
  return { known: true, placed }
}

/** 测试用:清掉内存里记的 placed / 上一份 / 待清空。 */
export function resetDesktopWidgetMemory(): void { lastPlaced = null; mem = null; clearPendingMem = false; clearOutcome = null }
