/**
 * 设备页(内置浏览器分区里的 <webview>)补登录头的范围。
 *
 * 主进程在 BROWSER_PARTITION 上给「经云端中转的设备页」补 Authorization。这个分区同时装着任意第三方网页,
 * 所以补头必须同时满足:
 *   1. 发请求的 webContents 已被主进程**绑定**到某一台设备(绑定由主进程自己核:id 过白名单正则、
 *      在主进程此刻读到的当前账号名册里;渲染层只能提出「这张 webview 要看哪台」,地址前缀由主进程拼);
 *   2. 绑定时的账号 = 此刻的账号、绑定时的云端地址 = 此刻的云端地址(换号 / 登出 / 改云端地址后一律不补);
 *   3. 请求地址落在**这台设备自己**允许的前缀里(unitAllowedPrefixes:自己名下的设备 = 云端中转的 proxy/;
 *      别人共享给当前账号的 Unit = 名册给的那台自己子域上的 proxy/,不含云端中转),
 *      名册管理接口(列表、改 / 删别的设备、调用方凭据……)一概不在内;
 *   4. Fetch Metadata 可信(same-origin / none / 缺省),第三方页发起的一律不补。
 *
 * 无 Electron 依赖(纯函数 + 小状态),可测。
 */
import { randomUUID } from 'node:crypto'
import { UNIT_ID_RE } from './unitShortcut'
import { cloudUnitUrl, parseUnitDirectory } from '../shared/unitDirectory'
import { sharedFramePrefix, validateSharedWebUrl, type SharedUnit } from '../shared/sharedUnits'

export { UNIT_ID_RE }
export const isUnitFrameId = (id: unknown): id is string => typeof id === 'string' && UNIT_ID_RE.test(id)

/** 一个 webContents 的绑定:看哪台、绑定时是哪个账号、哪个云端。 */
export interface UnitFrameBinding {
  unitId: string
  /** 绑定时的账号标识(同 forsionAccountId;退回令牌哈希)。 */
  accountKey: string
  /** 绑定时的云端地址(不含尾斜杠)。 */
  cloudBase: string
  /** 别人共享给当前账号的 Unit:主进程自己从名册读到、校验过的进入地址(validateSharedWebUrl)。
   *  有它 = 补头前缀只有这台子域上的 proxy/,没有云端中转那一条。 */
  webUrl?: string
  /** 自己的云端 Unit(在账号的 Unit 目录里认出来的)。只有它按作息睡,后台标记只给它。 */
  ownCloud?: true
}

/** 绑定 + 这一张网页的编号和此刻有没有人在看。编号每次绑定现生成:同一台 Unit 的两张网页互不牵连。 */
export interface UnitFrameEntry extends UnitFrameBinding {
  pageId?: string
  background?: boolean
}

/** 自己的云端 Unit 的网页,每条请求带上编号;在后台、那边又没任务时再带后台标记(服务端据此不算「有人在用」,
 *  编号让它认出这张网页早先开着的流)。别的网页一概不带。 */
export function unitPageHeaders(b: UnitFrameEntry | undefined): Record<string, string> {
  if (!b?.ownCloud || !b.pageId) return {}
  return { 'X-Unit-Page': b.pageId, ...(b.background ? { 'X-Unit-Background': '1' } : {}) }
}

/** 云端地址规整:去尾斜杠;解析不了 / 不是 http(s) = null。 */
export function normalizeCloudBase(cloudUrl: string | null | undefined): string | null {
  if (!cloudUrl) return null
  let u: URL
  try { u = new URL(cloudUrl) } catch { return null }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
  if (u.username || u.password) return null
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}`
}

/**
 * 这台设备允许补头的地址前缀(都以 `/` 结尾):
 *   - 自己名下的设备:中转的 `<cloud>/api/units/<id>/proxy/`;
 *     云端那一侧 `/open` 不需要登录头、`/session` 只在设备自己的子域上才有(服务端 unitHostPathAllowed),
 *     其余 `/api/units/<id>/…`(caps / channel / caller-* / attention…)与名册接口都不归设备页用;
 *   - 别人共享给当前账号的 Unit(给了 webUrl):**只有** `<webUrl 的源>/api/units/<id>/proxy/`,不给云端中转那一条。
 *     webUrl 再核一遍(不合格 = 空,一个都不补)。
 */
export function unitAllowedPrefixes(cloudBase: string, unitId: string, webUrl?: string): string[] {
  if (!isUnitFrameId(unitId)) return []
  if (webUrl !== undefined) {
    const ok = validateSharedWebUrl(webUrl, unitId, cloudBase)
    return ok ? [sharedFramePrefix(ok, unitId)] : []
  }
  return [`${cloudBase}/api/units/${unitId}/proxy/`]
}

/** 一个绑定允许补头的前缀。 */
export const bindingPrefixes = (b: UnitFrameBinding): string[] => unitAllowedPrefixes(b.cloudBase, b.unitId, b.webUrl)

/** 把请求头里的 Authorization 换成 value:大小写不同的同名键先全删(页面自己带的占位值,如设备网页壳的 `Bearer tunnel`),再写一份。 */
export function replaceAuthorization(headers: Record<string, string | string[]>, value: string): void {
  for (const k of Object.keys(headers)) if (k.toLowerCase() === 'authorization') delete headers[k]
  headers.Authorization = value
}

/** 前缀之后那段路径里不许出现「解码后才冒出来的」上跳 / 反斜杠(反代可能先解码再路由)。 */
function safeRemainder(rest: string): boolean {
  let decoded: string
  try { decoded = decodeURIComponent(rest) } catch { return false }
  if (decoded.includes('\\')) return false
  return !decoded.split('/').some((s) => s === '..' || s === '.')
}

/** url 是否落在 prefixes 之一里:按解析后的 origin + pathname 比,不比原串;查询串 / 片段不参与。 */
export function urlInPrefixes(rawUrl: string, prefixes: readonly string[]): boolean {
  let u: URL
  try { u = new URL(rawUrl) } catch { return false }
  if (u.username || u.password) return false
  const path = `${u.origin}${u.pathname}`
  for (const p of prefixes) {
    if (!path.startsWith(p)) continue
    if (safeRemainder(path.slice(p.length))) return true
  }
  return false
}

export interface UnitAuthDecisionInput {
  url: string
  /** 请求所属 webContents 的绑定;没绑定(普通标签页 / Service Worker 等没有 webContents 的请求)= undefined。 */
  binding: UnitFrameBinding | undefined
  /** 此刻的账号标识;没登录 = null。 */
  accountKey: string | null
  /** 此刻的云端地址(normalizeCloudBase 之后);不知道 = null。 */
  cloudBase: string | null
  /** 请求头里的 Sec-Fetch-Site(没有 = '')。 */
  secFetchSite: string
}

/** 这条请求要不要补设备页的登录头。任何一项不知道 = 不补。 */
export function shouldInjectUnitAuth(i: UnitAuthDecisionInput): boolean {
  const b = i.binding
  if (!b || !i.accountKey || !i.cloudBase) return false
  if (b.accountKey !== i.accountKey || b.cloudBase !== i.cloudBase) return false
  const sfs = i.secFetchSite
  if (sfs && sfs !== 'none' && sfs !== 'same-origin') return false
  return urlInPrefixes(i.url, bindingPrefixes(b))
}

/** 名册读法(和「添加到桌面」同一条:Extend 的 units:list 处理器,以发起 IPC 的窗口身份读)。 */
/** shared = 别人共享给当前账号的 Unit(名册带 `shared` 时;没有 = 旧版云端 / Extend,当没有这一组)。 */
export type UnitFrameRosterRead =
  | { ok: true; units: Array<{ id: string }>; shared?: SharedUnit[] }
  | { ok: false; code: string; detail?: string }

/** 账号的 Unit 目录里,自己的云端 Unit(进得去的才有)。读失败 = 不知道,不是没有。 */
export type UnitFrameCloudRead = { ok: true; units: Array<{ id: string; webUrl: string }> } | { ok: false; code: string }

/** `units:directory` 的回包 → 自己的云端 Unit。只取这一类:组织和公共的行带着同样的地址也不从这里进。
 *  404 = 老服务端没有目录接口,也就没有这一类;别的读不懂的回包 = 不知道。 */
export function cloudUnitsFromDirectory(res: unknown): UnitFrameCloudRead {
  const r = (res && typeof res === 'object' ? res : {}) as { status?: unknown; json?: unknown }
  if (r.status === 401) return { ok: false, code: 'signed_out' }
  if (r.status === 404) return { ok: true, units: [] }
  if (r.status !== 200 || !r.json || typeof r.json !== 'object') return { ok: false, code: 'roster_unavailable' }
  const dir = parseUnitDirectory(r.json)
  if (!dir || dir.sources.personal === 'unavailable' || dir.incomplete?.personal) return { ok: false, code: 'roster_unavailable' }
  return { ok: true, units: dir.rows.flatMap((row) => { const webUrl = cloudUnitUrl(row); return webUrl ? [{ id: row.id, webUrl }] : [] }) }
}

/** url = 渲染层要加载的地址(主进程定;共享行是名册里校验过的 webUrl,自己名下的设备是中转地址)。 */
export type UnitFrameBindResult = { ok: true; url: string } | { ok: false; code: 'untrusted' | 'not_found' | 'signed_out' | 'roster_unavailable' | 'account_changed' | 'gone' | 'not_enterable' }

export interface UnitFrameBindDeps {
  /** 绑定表的世代号(clear 一次 +1):读名册前记下,回来后变了 = 期间换过号,不绑。 */
  generation: () => number
  /** 发起方可信(主窗,或这台设备自己的 Unit 窗),且 webContentsId 指向它挂着的那张 webview(在设备页分区里)。 */
  trusted: boolean
  /** 发起方是主窗:共享过来的 Unit 只在主窗里进(不开它的 Unit 窗)。 */
  fromMain: boolean
  /** 那张 webview 还活着、还挂在发起方下面。 */
  guestAlive: () => boolean
  accountKey: () => string | null
  cloudBase: () => string | null
  readRoster: () => Promise<UnitFrameRosterRead>
  /** 名册和共享行里都没有时才读(自己的云端 Unit 只在账号的 Unit 目录里);没有这个桥 = 不给。 */
  readCloudUnits?: () => Promise<UnitFrameCloudRead>
  bind: (binding: UnitFrameBinding) => void
}

/**
 * units:bindFrame 的全部判断:发起方不可信 → 拒;id 不过正则 → not_found(名册都不读);
 * 记下发起时的账号与云端 → 读名册(读失败 = 不知道,不绑定)→ 自己名下有 → 按中转绑;
 * 不在自己名下、在共享行里:只认主窗发起、`enter === 'frame'`、webUrl 过校验 → 按这台子域绑(否则 not_enterable);
 * 都没有、又是主窗发起 → 查自己的云端 Unit(同样过 webUrl 校验,按它的子域绑);还没有 → not_found;名册回来时账号 / 云端变了 → account_changed;webview 已经没了 → gone;都过了才绑定。
 */
export async function handleUnitFrameBind(unitId: unknown, d: UnitFrameBindDeps): Promise<UnitFrameBindResult> {
  if (!d.trusted) return { ok: false, code: 'untrusted' }
  if (!isUnitFrameId(unitId)) return { ok: false, code: 'not_found' }
  const account = d.accountKey()
  const cloud = d.cloudBase()
  if (!account) return { ok: false, code: 'signed_out' }
  if (!cloud) return { ok: false, code: 'roster_unavailable' }
  const gen = d.generation()
  let roster: UnitFrameRosterRead
  try { roster = await d.readRoster() } catch { return { ok: false, code: 'roster_unavailable' } }
  if (!roster.ok) return { ok: false, code: roster.code === 'signed_out' ? 'signed_out' : 'roster_unavailable' }
  let binding: UnitFrameBinding
  let ownCloud = false
  if (roster.units.some((u) => u.id === unitId)) {
    binding = { unitId, accountKey: account, cloudBase: cloud }
  } else {
    const s = roster.shared?.find((u) => u.id === unitId)
    let raw: unknown = s?.webUrl
    if (!s) {
      if (!d.fromMain || !d.readCloudUnits) return { ok: false, code: 'not_found' }
      let own: UnitFrameCloudRead
      try { own = await d.readCloudUnits() } catch { return { ok: false, code: 'roster_unavailable' } }
      if (!own.ok) return { ok: false, code: own.code === 'signed_out' ? 'signed_out' : 'roster_unavailable' }
      raw = own.units.find((u) => u.id === unitId)?.webUrl
      if (!raw) return { ok: false, code: 'not_found' }
      ownCloud = true
    } else if (!d.fromMain || s.shared.enter !== 'frame') return { ok: false, code: 'not_enterable' }
    const webUrl = validateSharedWebUrl(raw, unitId, cloud)
    if (!webUrl) return { ok: false, code: 'not_enterable' }
    binding = { unitId, accountKey: account, cloudBase: cloud, webUrl, ...(ownCloud ? { ownCloud: true as const } : {}) }
  }
  if (d.generation() !== gen || d.accountKey() !== account || d.cloudBase() !== cloud) return { ok: false, code: 'account_changed' }
  if (!d.guestAlive()) return { ok: false, code: 'gone' }
  d.bind(binding)
  return { ok: true, url: binding.webUrl ?? `${cloud}/api/units/${unitId}/proxy/` }
}

/** webContents id → 绑定。webContents id 在一次运行里不复用;销毁时由调用方 unbind。 */
export function createUnitFrameScope(): {
  bind(webContentsId: number, b: UnitFrameBinding): void
  unbind(webContentsId: number): void
  get(webContentsId: number | undefined): UnitFrameEntry | undefined
  /** 标成后台 / 改回来。只有自己的云端 Unit 的网页能标;回 false = 没绑定或不是它。 */
  setBackground(webContentsId: number, background: boolean): boolean
  /** 全清,并让世代号 +1:在途的绑定申请(读名册期间)回来后作废。 */
  clear(): void
  generation(): number
  size(): number
} {
  const m = new Map<number, UnitFrameEntry>()
  let gen = 0
  return {
    // 编号和标记不从传进来的绑定里抄:开窗许可会把一张网页的绑定整份交给另一张
    bind: (id, b) => { m.set(id, { ...b, pageId: b.ownCloud ? randomUUID() : undefined, background: undefined }) },
    setBackground: (id, background) => {
      const b = m.get(id)
      if (!b?.ownCloud) return false
      b.background = background
      return true
    },
    unbind: (id) => { m.delete(id) },
    get: (id) => (typeof id === 'number' ? m.get(id) : undefined),
    clear: () => { m.clear(); gen++ },
    generation: () => gen,
    size: () => m.size,
  }
}

// ── 设备页自己开的窗口:一次性许可 ────────────────────────────────────────────
// 已绑定的设备页 window.open(撕出视图 / 同源地址)时,主进程把地址回投给宿主渲染层,开成一张新的内置浏览器 webview
// (主窗:内置浏览器标签;Unit 窗:独立视图窗)。那张新 webview 没绑定,不补头就 401。
// 许可由主进程在「已绑定的页面发起 + 目标在**它自己**的前缀里」时发,不由渲染层申请;
// 之后同分区里一张还没绑定、还没导航过的 webview,主框架第一次请求**恰好**这个地址时消费,把它绑到同一台。

/** 许可有效期:开窗回投 → 渲染层开标签 → 新 webview 发出第一条请求,正常在一两秒内。 */
export const UNIT_OPEN_GRANT_TTL_MS = 10_000

/** 比较用的地址:URL 规整后去掉片段(片段不上网络,请求里看不到)。解析不了 = null。 */
export function grantUrlKey(raw: string): string | null {
  let u: URL
  try { u = new URL(raw) } catch { return null }
  if (u.username || u.password) return null
  u.hash = ''
  return u.href
}

export interface UnitOpenGrant { binding: UnitFrameBinding; url: string; expiresAt: number }

export function createUnitOpenGrants(now: () => number = Date.now, ttlMs = UNIT_OPEN_GRANT_TTL_MS): {
  /** 已绑定的设备页要开 url:目标在这台自己的前缀里、账号 / 云端仍是绑定时的,
   *  且发起页**此刻主框架**的地址(主进程自己读的 getURL)也在这台的前缀里 —— 绑定过的 webview 导航到外站后绑定还在,
   *  外站脚本开这台的地址不能借它拿许可;referrer 拿得到时也必须在前缀里(拿不到以主框架地址为准)。回发没发。 */
  issue(binding: UnitFrameBinding | undefined, url: string, accountKey: string | null, cloudBase: string | null, from: { pageUrl: string | null | undefined; referrerUrl?: string | null }): boolean
  /** 一张还没绑定的 webview 的主框架第一次请求 url:有对得上的许可就消费(只能用一次),回它的绑定。 */
  consume(url: string, accountKey: string | null, cloudBase: string | null): UnitFrameBinding | undefined
  clear(): void
  size(): number
} {
  let list: UnitOpenGrant[] = []
  const prune = (): void => { const t = now(); list = list.filter((g) => g.expiresAt > t) }
  return {
    issue(b, url, accountKey, cloudBase, from) {
      if (!b || !accountKey || !cloudBase || b.accountKey !== accountKey || b.cloudBase !== cloudBase) return false
      const prefixes = bindingPrefixes(b)
      const key = grantUrlKey(url)
      if (!key || !urlInPrefixes(key, prefixes)) return false
      if (!from?.pageUrl || !urlInPrefixes(from.pageUrl, prefixes)) return false
      if (from.referrerUrl && !urlInPrefixes(from.referrerUrl, prefixes)) return false
      prune()
      if (list.length >= 32) list.shift() // 封顶:页面狂开窗也只留最近的
      list.push({ binding: { ...b }, url: key, expiresAt: now() + ttlMs })
      return true
    },
    consume(url, accountKey, cloudBase) {
      prune()
      const key = grantUrlKey(url)
      if (!key || !accountKey || !cloudBase) return undefined
      const i = list.findIndex((g) => g.url === key && g.binding.accountKey === accountKey && g.binding.cloudBase === cloudBase)
      if (i < 0) return undefined
      const [g] = list.splice(i, 1)
      return { ...g.binding }
    },
    clear() { list = [] },
    size() { prune(); return list.length },
  }
}

/** 请求时:这条请求能不能消费许可(主进程只在这里调 consume)。不是主框架 / 已绑定 / 不是这张 webview 的第一次主框架请求 → 不认、也不消耗许可。 */
export function adoptFromOpenGrant(
  grants: Pick<ReturnType<typeof createUnitOpenGrants>, 'consume'>,
  i: { url: string; isMainFrame: boolean; isGuest: boolean; alreadyBound: boolean; firstMainFrame: boolean; accountKey: string | null; cloudBase: string | null },
): UnitFrameBinding | undefined {
  if (!i.isMainFrame || !i.isGuest || i.alreadyBound || !i.firstMainFrame) return undefined
  return grants.consume(i.url, i.accountKey, i.cloudBase)
}
