import type { UnitMarketRelease } from '../../desktop/frontend/src/types'
import { unitJsonReader, unitWebServices, type UnitWebServices } from './unitWebServices'
/**
 * Unit 的网页投射:设备使用配对身份与远端文件桥;服务端投射使用既有 Account 的
 * tab 会话,按已安装插件声明装配云服务。两种形态共用 desktop renderer。
 * 投射 API 相对 document.baseURI 定位,支持 /web/ 与设备隧道子路径。
 */

import type { UnitCloudCapabilities } from './unitCloudTransport'
import { currentLocale, registerMessages, translate } from '@/i18n'
import { UNIT_TOKEN_PLACEHOLDER, unitAuthHeader } from '@/services/unitToken'
import { listModelsVia } from '@/services/engine/targets'
import { createUnitAuthErrorHandler } from './unitAuthReload'
import { setContentStorageScope } from '@lcl/engine/contentStorageScope'
import { installScopedStorage } from './scopedStorage'
import { parseRelayUrl } from '../../mobile/src/relayPaths'
import { IPC } from '@amadeus-shared/ipc'
import { memberFiles } from './memberFiles'
import { CALENDAR_READ, CALENDAR_WRITE, memberDataAccess } from '../../desktop/shared/memberData'
import { UNIT_ACCOUNT_DATA_LIMIT_BYTES, pickUnitPreferences } from '../../desktop/shared/unitPreferences'

import type { PluginAccount } from '../../desktop/frontend/src/amadeus/plugins/types'

interface MemberPage {
  data?: boolean
  notes?: boolean
  readOnly?: boolean
  engineAvailable?: boolean
  scheduler?: boolean
  modelAutomation?: boolean
  releases?: boolean
  uiAdmin?: boolean
  recovery?: boolean
  calendarGrant?: { plugin: string; generation: number }
  uiFiles?: Map<string, boolean>
  uiGenerations?: Map<string, number>
  userId: string
  account: PluginAccount
}
interface UnitMeta { inventory?: { spaces: unknown[] }; services?: UnitWebServices; member?: MemberPage; instanceId: string; name: string; version: string; projection?: 'public' | 'local'; inheritWebAccount?: boolean; localCapabilities?: { vault: boolean; engine: boolean; host: boolean }; visitorEngine?: boolean; accountTasks?: boolean; modelAutomation?: boolean; browserStorage?: boolean; account?: { apiBase: string; loginPath: string; loginVia?: string; handoffTargets?: string[] }; capabilities?: UnitCloudCapabilities }

const base = (): URL => new URL('.', document.baseURI)

/** A directory reply: a 200 whose body cannot be read (or times out) throws, so it counts as a failed read,
 *  never as "200 but not the new shape" (which would fall back to the older roster). */
export async function directoryReply(response: Pick<Response, 'status' | 'json'>): Promise<{ status: number; json: unknown }> {
  if (response.status === 200) return { status: 200, json: await response.json() }
  return { status: response.status, json: await response.json().catch(() => null) }
}

/** The central API base directory `workspace` paths resolve against, on member pages and public entries alike:
 *  `<accountOrigin>/api` (https origins only). Never this page's account transport base (it may be a local proxy). */
export function centralApiBase(origin: string | null | undefined): string | null {
  if (!origin) return null
  try {
    const url = new URL(origin)
    return url.protocol === 'https:' && url.origin === origin ? url.origin + '/api' : null
  } catch { return null }
}

registerMessages({
  'unit.pair.connect': { zh: '连接「{name}」', en: 'Connect to “{name}”' },
  'unit.pair.requesting': { zh: '正在请求配对…', en: 'Sending pairing request…' },
  'unit.pair.busy': { zh: '稍等一下', en: 'Please wait' },
  'unit.pair.busyHint': { zh: '对方还有一个待确认的配对请求，请稍后重试。', en: 'The other device has a pending pairing request. Try again later.' },
  'unit.pair.failed': { zh: '连接失败', en: 'Connection failed' },
  'unit.pair.failedHint': { zh: '联系不上对方设备，确认它开着 Forsion 并启用了互联。', en: 'Couldn’t reach the other device. Make sure Forsion is running there with “Allow other devices to connect” turned on.' },
  'unit.pair.confirm': { zh: '在「{name}」上确认', en: 'Confirm on “{name}”' },
  'unit.pair.confirmHint': { zh: '对方屏幕会弹出同一组配对码，核对一致后点「允许」：', en: 'Compare this code with the one on the other device. Select “Allow” there only if the codes match.' },
  'unit.pair.waiting': { zh: '等待对方确认…（2 分钟内有效）', en: 'Waiting for confirmation… The code is valid for 2 minutes.' },
  'unit.pair.denied': { zh: '对方拒绝了连接', en: 'Connection declined' },
  'unit.pair.expired': { zh: '配对超时', en: 'Pairing timed out' },
  'unit.pair.again': { zh: '重新配对', en: 'Pair again' },
})

/** 未配对时的页内配对流:请求 → 双侧展示同一 6 位码 → 轮询 → 拿到令牌。取消/失败返回 null。 */
async function pairFlow(meta: UnitMeta): Promise<string | null> {
  const root = document.createElement('div')
  root.setAttribute('style', 'position:fixed;inset:0;display:flex;align-items:center;justify-content:center;background:#f7f6f4;font-family:system-ui;z-index:99999')
  const card = document.createElement('div')
  card.setAttribute('style', 'max-width:380px;padding:32px;border-radius:16px;background:#fff;box-shadow:0 8px 40px rgba(0,0,0,.08);text-align:center')
  root.appendChild(card)
  document.body.appendChild(root)
  const render = (html: string): void => {
    card.lang = currentLocale() === 'zh' ? 'zh-CN' : 'en'
    card.innerHTML = html
  }
  const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string))

  try {
    for (;;) {
      render(`<h3 style="margin:0 0 8px">${translate('unit.pair.connect', { name: esc(meta.name) })}</h3><p style="color:#777;font-size:13px">${translate('unit.pair.requesting')}</p>`)
      let req: { requestId?: string; code?: string } | null = null
      try {
        const r = await fetch(new URL('unit/pair/request', base()), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: '来访设备' }),
        })
        if (r.status === 429) {
          render(`<h3 style="margin:0 0 8px">${translate('unit.pair.busy')}</h3><p style="color:#777;font-size:13px">${translate('unit.pair.busyHint')}</p><button id="up-retry" style="margin-top:12px;padding:8px 20px;border-radius:var(--radius-pill, 999px);border:1px solid #ddd;background:#fff;cursor:pointer">${translate('common.retry')}</button>`)
          await new Promise<void>((res) => { card.querySelector('#up-retry')?.addEventListener('click', () => res()) })
          continue
        }
        req = await r.json()
      } catch { /* 网络失败落到下面统一重试 */ }
      if (!req?.requestId || !req.code) {
        render(`<h3 style="margin:0 0 8px">${translate('unit.pair.failed')}</h3><p style="color:#777;font-size:13px">${translate('unit.pair.failedHint')}</p><button id="up-retry" style="margin-top:12px;padding:8px 20px;border-radius:var(--radius-pill, 999px);border:1px solid #ddd;background:#fff;cursor:pointer">${translate('common.retry')}</button>`)
        await new Promise<void>((res) => { card.querySelector('#up-retry')?.addEventListener('click', () => res()) })
        continue
      }
      render(`<h3 style="margin:0 0 8px">${translate('unit.pair.confirm', { name: esc(meta.name) })}</h3>
        <p style="color:#777;font-size:13px">${translate('unit.pair.confirmHint')}</p>
        <div id="up-code" style="font-size:34px;letter-spacing:8px;font-weight:700;margin:16px 0">${esc(req.code)}</div>
        <p style="color:#aaa;font-size:12px">${translate('unit.pair.waiting')}</p>`)
      for (;;) {
        await new Promise((r) => setTimeout(r, 1500))
        let st: { status?: string; token?: string } = {}
        try { st = await (await fetch(new URL(`unit/pair/poll?id=${req.requestId}`, base()))).json() } catch { /* 掉线继续轮询 */ }
        if (st.status === 'approved' && st.token) return st.token
        if (st.status === 'denied' || st.status === 'expired') {
          render(`<h3 style="margin:0 0 8px">${st.status === 'denied' ? translate('unit.pair.denied') : translate('unit.pair.expired')}</h3><button id="up-retry" style="margin-top:12px;padding:8px 20px;border-radius:var(--radius-pill, 999px);border:1px solid #ddd;background:#fff;cursor:pointer">${translate('unit.pair.again')}</button>`)
          await new Promise<void>((res) => { card.querySelector('#up-retry')?.addEventListener('click', () => res()) })
          break
        }
      }
    }
  } finally {
    root.remove()
  }
}

/** whoami 的请求与读回包体合计的上限:超时 = 身份不知道,停在启动失败页。 */
export const WHOAMI_TIMEOUT_MS = 15_000

/**
 * 非公开投射上 whoami 的结论。身份「不知道」≠「不是管理员」:
 *   · 401 → unpaired(配对 / 主人进入,与改动前一样);
 *   · 200 且回包是 `{ ok: true }`、不带 role → owner(原路径,与改动前一样);
 *   · 200 且 role === 'delegated-admin'、operator.name 是字符串 → delegated;
 *   · 其余(网络失败 / 超时 / 别的状态码 / 回包不是 JSON / role 不认识 / 形状不对)→ unknown:不装载应用、不碰本地存储。
 */
export type WhoamiVerdict = { kind: 'unpaired' } | { kind: 'owner' } | { kind: 'delegated'; name: string } | { kind: 'unknown' }
export function whoamiVerdict(status: number | null, body: unknown): WhoamiVerdict {
  if (status === 401) return { kind: 'unpaired' }
  if (status !== 200 || !body || typeof body !== 'object' || Array.isArray(body)) return { kind: 'unknown' }
  const b = body as { ok?: unknown; role?: unknown; operator?: unknown }
  if (b.ok !== true) return { kind: 'unknown' }
  if (b.role === undefined) return { kind: 'owner' }
  const op = b.operator as { name?: unknown } | null | undefined
  if (b.role === 'delegated-admin' && op && typeof op === 'object' && typeof op.name === 'string') return { kind: 'delegated', name: op.name.slice(0, 120) }
  return { kind: 'unknown' }
}

/**
 * 页面是不是经云端中转打开的(地址里带 `/api/units/<id>/proxy/`)。委托管理员只可能从这条来路进来,所以「身份读不准 → 停」
 * 只在这条来路上生效;局域网 / 本机直接打开照改动前的走法。
 * 真实页面在中转前缀之后还有一段投影基址(`…/proxy/web/`,深链再往下),桌面托管的设备没有这一段(`…/proxy/`)。
 * 所以先切出「云端 API 基址 + `/units/<id>/proxy/`」这一截,再把它当成中继面上的一条 engine 请求交给手机中继的地址语法
 * (parseRelayUrl)认 —— id 形状、`/proxy/` 段的规则与中转口同一份,这里不另判。
 */
export function openedViaRelay(pageBase: string = base().href): boolean {
  const m = /^(.*\/api)\/units\/[^/]+\/proxy\//.exec(pageBase)
  return !!m && parseRelayUrl(m[1], `${m[0]}engine`)?.kind === 'relay'
}

/** 带总超时的 whoami:请求与读回包体共用一个计时器(只在 200 时读体)。 */
async function fetchWhoami(token: string): Promise<{ probe: Response | null; status: number | null; body: unknown }> {
  const ctl = typeof AbortController === 'function' ? new AbortController() : null
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => { ctl?.abort(); reject(new Error('whoami timeout')) }, WHOAMI_TIMEOUT_MS) })
  try {
    return await Promise.race([deadline, (async () => {
      const probe = await fetch(new URL('unit/whoami', base()), {
        headers: unitAuthHeader(token),
        signal: ctl?.signal,
      })
      if (probe.status !== 200) return { probe, status: probe.status, body: null }
      const body = await probe.clone().json().catch(() => undefined)
      return { probe, status: probe.status, body }
    })()])
  } catch {
    return { probe: null, status: null, body: null }
  } finally { clearTimeout(timer) }
}

/** 装载设备页垫片。false = 用户中止(不挂载应用)。 */
const megabytes = (n: number): string => `${Number((n / 1048576).toFixed(n % 1048576 ? 2 : 0))} MB`
/** ctx.saveData rejects with this on a Unit page: `code`, the limit and the size are for the plugin to shrink and retry. */
function pluginDataTooLarge(bytes: number, limitBytes: number): Error & { code: string; bytes: number; limitBytes: number } {
  return Object.assign(new Error(`Plugin data is ${megabytes(bytes)}, over the ${megabytes(limitBytes)} limit on this page`),
    { code: 'plugin-data-too-large', bytes, limitBytes })
}

export async function installUnitShim(): Promise<boolean> {
  const meta = (window as unknown as { __FORSION_UNIT_PAGE__?: UnitMeta }).__FORSION_UNIT_PAGE__
  if (!meta) return false
  const member = meta.member
  if (member) {
    if (meta.projection !== 'public' || meta.account || meta.visitorEngine || meta.capabilities ||
        !/^[a-z0-9_-]{1,128}$/.test(meta.instanceId) || !/^[a-z0-9_-]{1,64}$/.test(member.userId) ||
        !Array.isArray(meta.inventory?.spaces) || !member.account?.request) throw new Error('Invalid member page')
    const scope = 'member:' + meta.instanceId + ':' + member.userId
    if (!installScopedStorage(scope + ':')) throw new Error('Member storage unavailable')
    // The initial viewport script ran before the member storage boundary was installed.
    // Seed the same mode for the shell and the workspace store, retaining manual overrides.
    if (!localStorage.getItem('lcl.uiMode') || localStorage.getItem('lcl.uiMode.auto') === '1') {
      localStorage.setItem('lcl.uiMode', matchMedia('(pointer: coarse)').matches ? 'mobile' : 'desktop')
      localStorage.setItem('lcl.uiMode.auto', '1')
    }
    setContentStorageScope(scope)
  }
  const local = meta.projection === 'local'
  const tokenKey = local ? `unit_owner_${meta.instanceId}` : `unit_pair_${meta.instanceId}`
  let tokenStorage: Storage | undefined
  try { tokenStorage = local ? sessionStorage : localStorage } catch { /* Memory-only access remains usable. */ }
  const published = meta.projection === 'public'
  const visitor = published && meta.account
    ? await (await import('./unitAccount')).installUnitAccount({ ...meta, account: meta.account }, base()) : null
  const hasCloud = published && !!(meta.capabilities?.amadeus || meta.capabilities?.tangu)
  if (hasCloud && !visitor) throw new Error('Cloud services require the Unit account provider')
  if (hasCloud && !visitor!.account.getIdentity()) { await visitor!.login(); return false }
  let token = ''
  try { if (!member) token = tokenStorage?.getItem(tokenKey) || '' } catch { /* private mode */ }

  if (local && location.hash.startsWith('#unit-owner=')) {
    token = new URLSearchParams(location.hash.slice(1)).get('unit-owner') || ''
    history.replaceState(null, '', location.pathname + location.search)
  }

  // 探针:隧道来的(桌面壳分区注入,unitHost 加内部密钥)直接 200;局域网未配对 → 401 → 配对流。
  // 委托管理员(经中转进来的管理员,只管 Agent):那台设备在 whoami 里带 role。壳在这个角色下不发白名单外的请求、只露 Agent 管理
  // (门控统一问 desktop 的 services/delegatedAdmin.ts)。经中转打开的页面上身份读不准(失败 / 超时 / 回包畸形 / role 不认识)
  // 就停在启动失败页:按普通身份往下走会读写这个浏览器里设备主人的布局等存储(管理员的存储作用域只在认出角色后才设)。
  // 局域网 / 本机直接打开、公开投射:与改动前逐字节一致(无超时、网络失败照旧进配对流,不认 role)。
  const relay = !published && openedViaRelay()
  const { probe, status, body } = relay ? await fetchWhoami(token) : await fetch(new URL('unit/whoami', base()), {
    headers: unitAuthHeader(token),
  }).then((r) => ({ probe: r, status: r.status, body: null as unknown }), () => ({ probe: null, status: null, body: null as unknown }))
  if (published && !probe?.ok) throw new Error('Unit projection is unavailable')
  const verdict: WhoamiVerdict = relay ? whoamiVerdict(status, body)
    : !published && (!probe || probe.status === 401) ? { kind: 'unpaired' } : { kind: 'owner' }
  if (verdict.kind === 'unknown') throw new Error('Unit identity is unavailable')
  const delegated = verdict.kind === 'delegated' ? { name: verdict.name } : null
  // 委托管理员:这个页面里所有 Web Storage 读写都落在本角色的前缀下(布局、Ribbon、主位槽、主题偏好、提醒存档……一律),
  // 同一浏览器里设备主人存下的键既读不到也写不着。换不上就当失败(不往下走成「读写主人存储」的样子)。
  if (delegated && !installScopedStorage(`delegated-admin:${meta.instanceId}:`)) throw new Error('Unit identity storage is unavailable')
  if (verdict.kind === 'unpaired') {
    const fresh = local ? await (await import('./unitOwnerAccess')).ownerAccess(meta.name, base()) : await pairFlow(meta)
    if (!fresh) return false
    token = fresh
    try { tokenStorage?.setItem(tokenKey, token) } catch { /* ignore */ }
  }
  if (local && token) { try { tokenStorage?.setItem(tokenKey, token) } catch { /* Keep the validated key in memory. */ } }
  // T2 隧道:whoami 靠壳注入的 Authorization + 内部密钥豁免过闸,本页无配对令牌 ——
  // 但 appStore.boot 只在 token 非空时才 connect(空 token = 未配置形态),给一枚非机密占位值。
  // 占位值绝不当令牌发(见 services/unitToken):普通浏览器里靠设备子域的 Cookie,自带 Authorization 会让 Cookie 失效。
  if (!token) token = UNIT_TOKEN_PLACEHOLDER
  ;(window as unknown as { __FORSION_UNIT_TOKEN__?: string }).__FORSION_UNIT_TOKEN__ = token

  // 桥必须先于 '@/main' 挂载:amadeus/api.ts 与 dbStore 在模块求值时捕获它。
  const fixedToken = token
  let legacyPreferences: Record<string, unknown> | undefined
  const revisions = new Map<string, string>()
  const pending = new Map<string, Promise<unknown>>()
  const operation = async (channel: string, args: unknown[], key?: string): Promise<unknown> => {
    if (channel === IPC.loadPage) channel = IPC.readPage
    const access = memberDataAccess(channel)
    const manage = member?.uiAdmin && ['market.plan', 'market.change', 'market.operation'].includes(channel)
    if (!member || (!member.data && !manage) || !access || (member.readOnly && access === 'write')) throw Error('Member storage unavailable')
    if (channel === IPC.pluginDataRead || channel === IPC.pluginDataWrite) {
      const generation = member.uiGenerations?.get(String(args[0]))
      if (generation !== undefined) args = [...args, generation]
    }
    // Freeze the snapshot when a plugin starts a save, before waiting on other saves.
    const pluginRevision = key && channel === IPC.pluginDataWrite ? revisions.get(key) : undefined
    const request = async () => {
      const revision = channel === IPC.pluginDataWrite ? pluginRevision : key && access === 'write' ? revisions.get(key) : undefined
      if (key && access === 'write' && !revision) throw Error('Read member data before saving')
      if (key === 'prefs' && access === 'write' && legacyPreferences) args = [{ ...legacyPreferences, ...args[0] as object }]
      const response = await fetch(new URL('data', base()), {
        method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(30000),
        headers: { 'Content-Type': 'application/json', 'X-Island-Member': member.userId },
        body: JSON.stringify({ access, channel, args, revision }),
      })
      if (!response.ok) throw Error('Member data HTTP ' + response.status)
      const body = await response.json()
      if (key) {
        if (typeof body.revision !== 'string') throw Error('Missing member revision')
        revisions.set(key, body.revision)
      }
      if (key === 'prefs') legacyPreferences = undefined
      // Only consult the old, already scoped browser copy after a confirmed missing record.
      if (key && access === 'read' && body.exists === false) {
        if (key === 'prefs') {
          legacyPreferences = pickUnitPreferences(JSON.parse(localStorage.getItem(`unit:${meta.instanceId}:preferences`) || '{}'))
          return legacyPreferences
        }
        const localCopy = localStorage.getItem('plugin-data:' + args[0])
        if (localCopy !== null) JSON.parse(localCopy)
        return localCopy
      }
      return body.result
    }
    if (!key) return request()
    const job = (pending.get(key) || Promise.resolve()).catch(() => {}).then(request)
    pending.set(key, job)
    try { return await job } catch (error) { revisions.delete(key); throw error } finally { if (pending.get(key) === job) pending.delete(key) }
  }
  const pluginData = member ? {
    read: async (id: string) => !member.data ? localStorage.getItem('plugin-data:' + id) : await operation(IPC.pluginDataRead, [id], 'plugin:' + id) as string | null,
    write: async (id: string, data: string) => {
      const bytes = new TextEncoder().encode(data).length
      if (bytes > UNIT_ACCOUNT_DATA_LIMIT_BYTES) throw pluginDataTooLarge(bytes, UNIT_ACCOUNT_DATA_LIMIT_BYTES)
      if (!member.data) return localStorage.setItem('plugin-data:' + id, data)
      await operation(IPC.pluginDataWrite, [id, data], 'plugin:' + id)
    },
  } : visitor ? {
    read: async (id: string) => {
      if (!visitor.account.getIdentity()) return null
      const response = await visitor.request(`unit/plugin-data/${encodeURIComponent(id)}`)
      if (!response.ok) throw new Error(`Plugin data HTTP ${response.status}`)
      return (await response.json()).data
    },
    write: async (id: string, data: string) => {
      if (!visitor.account.getIdentity()) throw new Error('Sign in to save plugin data')
      // The Unit keeps at most UNIT_ACCOUNT_DATA_LIMIT_BYTES per plugin, counted as sent. Check here so an oversized
      // copy is never uploaded only to be refused, and tell the plugin both sizes (ctx.saveData rejects with this error).
      const body = JSON.stringify({ data }), bytes = new TextEncoder().encode(body).length
      if (bytes > UNIT_ACCOUNT_DATA_LIMIT_BYTES) throw pluginDataTooLarge(bytes, UNIT_ACCOUNT_DATA_LIMIT_BYTES)
      const response = await visitor.request(`unit/plugin-data/${encodeURIComponent(id)}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body,
      })
      if (response.status === 413) {
        const limit = Number(((await response.json().catch(() => null)) as { limitBytes?: unknown } | null)?.limitBytes)
        throw pluginDataTooLarge(bytes, limit > 0 ? limit : UNIT_ACCOUNT_DATA_LIMIT_BYTES)
      }
      if (!response.ok) throw new Error(`Plugin data HTTP ${response.status}`)
      await response.json()
    },
  } : undefined
  const cloud = hasCloud ? (await import('./unitCloudTransport')).installUnitCloudTransport({
    capabilities: meta.capabilities!, accountApiBase: meta.account!.apiBase, projectionBase: base().href,
    visitor: visitor!, pluginData: pluginData!,
  }) : null
  // 委托管理员的布局另存一处(同一浏览器里设备主人存下的会话 / 笔记标签不会被还原进来,管理员摆的也不会盖掉主人的)。
  // 必须先于 workspace 模块加载(它们在求值时定下布局键),loadApp 在本函数返回之后。
  if (delegated) setContentStorageScope(`delegated-admin:${meta.instanceId}`)
  if (cloud?.amadeus) window.amadeus = cloud.amadeus
  else if (delegated) {
    // 笔记库整个在白名单外(vault/*、asset-token、events 都 403):不挂文件桥,笔记 / 日历 / 插件这些面也就不长出来。
  } else {
    const { createUnitAmadeusBridge } = await import('./amadeus/unitBridge')
    const calendar = member?.notes && member.calendarGrant
    const scope = calendar && [calendar.plugin, calendar.generation]
    window.amadeus = await createUnitAmadeusBridge({
      memberCalendar: scope ? {
        read: async () => {
          const row = await operation(CALENDAR_READ, scope) as { status: string; version?: string; data?: unknown }
          if (row?.status === 'empty') return { status: 'empty' }
          if (row?.status !== 'ok' || !row.version || !row.data) throw Error('Missing calendar revision')
          return { status: 'ok', version: row.version, data: row.data as import('@amadeus-shared/db/schema').DbFile }
        },
        write: async (data, version) => {
          const row = await operation(CALENDAR_WRITE, [...scope, data, version]) as { ok: boolean; version?: string }
          if (row?.ok === false) return { ok: false }
          if (row?.ok !== true || !row.version) throw Error('Unconfirmed calendar write')
          return { ok: true, version: row.version }
        },
      } : undefined,
      base: base().href,
      browserStorage: published || (local && !meta.localCapabilities?.vault) ? visitor?.scope || (member ? 'member:' + meta.instanceId + ':' + member.userId : meta.instanceId) : undefined,
      pluginData,
      memberNotes: member?.notes ? operation : undefined,
      memberPluginFiles: member?.uiFiles ? (id, onRecovery) => {
        if (!member.uiFiles?.has(id)) return
        const generation = member.uiGenerations?.get(id)
        return memberFiles(id, generation ?? 0, !!member.notes && !!generation && member.uiFiles.get(id) === true, operation, member.recovery ? { onRecovery } : undefined)
      } : undefined,
      getToken: () => fixedToken,
      onAuthError: createUnitAuthErrorHandler({
        token: fixedToken,
        // Paired-device tokens and visitor accounts stay separate.
        clearToken: () => { try { tokenStorage?.removeItem(tokenKey) } catch { /* private mode */ } },
        reload: () => location.reload(),
        storage: (() => { try { return sessionStorage } catch { return undefined } })(),
        storageKey: `unit_auth_reload_${meta.instanceId}`,
      }),
    })
  }

  const engineBase = new URL(member ? 'engine/' + member.userId : 'engine', base()).href
  // 连接键恒为本页值(对方的 mode/backendUrl/token 绝不进来 —— 服务端白名单也不会下发它们)。
  // cloudApiBase 显式置空(P1-K6 S1):局域网直连的设备页没有云端 API;连接键压在对方偏好之后,对方也写不进来。
  const baseCfg = cloud?.config ?? { mode: 'external' as const, backendUrl: engineBase, token: published && !member?.engineAvailable ? '' : token, cloudUrl: '', cloudApiBase: '', sandbox: 'none' as const }
  // 公开入口带访客引擎(meta.visitorEngine)时,Tangu 一律连本页的 /engine,带访客自己的账号令牌:Unit 先用它验身份,
  // 再换成引擎口令 + X-Forsion-User 转给多账号引擎,对话存在这台 Unit 上。同一页同时声明了云端 Tangu(fleet)也以访客引擎为准;
  // 笔记等其余云端服务照旧走 cloudApiBase。没登录(拿不到令牌)就保持原样,不连引擎。
  const visitorToken = published && meta.visitorEngine === true && !delegated && visitor?.account.getIdentity()
    ? (cloud ? cloud.getToken() : visitor.account.getToken() || '') : ''
  const cfg = visitorToken ? { ...baseCfg, backendUrl: engineBase, token: visitorToken } : baseCfg
  /** 每次取配置时按访客账号当下的状态给令牌:退出 / 换号之后(页面重载前)不再交出旧令牌,免得重连带着它进引擎。 */
  const currentCfg = (): typeof cfg => {
    if (!visitorToken) return cfg
    let live = ''
    try { live = (cloud ? cloud.getToken() : visitor!.account.getToken()) || '' } catch { /* 账号已换代 */ }
    return live === visitorToken && visitor!.account.getIdentity() ? cfg : { ...cfg, token: '' }
  }
  const authHeaders = (): Record<string, string> | undefined => unitAuthHeader(fixedToken)
  /** 公开入口带访客引擎(多账号模式):引擎没有 shell,只跑插件包里自带的脚本(run_plugin_script),插件据 executionCapabilities.pluginScripts
   *  换做法。只在连接配置真的指着本页的 /engine、并且带着访客自己的令牌时才声明 —— 访客引擎只认 Bearer 令牌,没令牌的请求一律 401。 */
  const visitorEngineReady = published && meta.visitorEngine === true && !delegated && cfg.backendUrl === engineBase && !!cfg.token
  /** 多账号引擎没有缺省模型:建 run 不带 model_id 就 400。访客没选过模型时,读配置用引擎模型目录给的缺省填上
   *  (插件直接拿 getConfig().modelId 建 run)。只在读出时填、不写回偏好:后台换了缺省,重载页面就跟上。 */
  let catalogDefault: Promise<string> | null = null
  const engineDefaultModel = (): Promise<string> => {
    const token = currentCfg().token
    if (!visitorEngineReady || !token) return Promise.resolve('')
    // 引擎地址由解析层拼(engineTargetGuard R2):按垫片手上这份连接发,不读 store
    catalogDefault ??= listModelsVia({ backendUrl: engineBase, token })
      .then((models) => {
        const id: unknown = models.defaultModelId
        if (typeof id !== 'string' || !id) throw new Error('No default model yet') // 目录暂时给不出(上游没回):不缓存空值
        return id
      })
      .catch(() => { catalogDefault = null; return '' }) // 下次再取
    return catalogDefault
  }
  /** 对方设备的 UI 偏好(unit/config 白名单子集):Agent Desk/朗读/笔记偏好等按 desktopConfig
   *  门控的功能靠它长出来 —— 体验跟随对方设置(2026-08-24 拍板);写回走同一张白名单。 */
  let remotePrefs: Record<string, unknown> = {}
  const pullConfig = async (): Promise<void> => {
    if (visitor) {
      if (!visitor.account.getIdentity()) { remotePrefs = {}; return }
      const response = await visitor.request('unit/config')
      if (!response.ok) throw new Error(`Preferences HTTP ${response.status}`)
      remotePrefs = (await response.json()).config || {}
      return
    }
    if (member) {
      remotePrefs = !member.data ? JSON.parse(localStorage.getItem(`unit:${meta.instanceId}:preferences`) || '{}')
        : await operation('preferences.get', [], 'prefs') as Record<string, unknown>
      return
    }
    if (published) {
      remotePrefs = JSON.parse(sessionStorage.getItem(`unit:${meta.instanceId}:preferences`) || '{}')
      return
    }
    const r = await fetch(new URL('unit/config', base()), { headers: authHeaders() })
    if (r.ok) remotePrefs = ((await r.json()) as { config?: Record<string, unknown> }).config || {}
  }
  try { await pullConfig() } catch { /* 首拉失败:偏好按缺省,连接面不受影响 */ }
  const mergedConfig = (fallbackModel = ''): Record<string, unknown> => {
    const merged: Record<string, unknown> = { modelId: '', ...remotePrefs, ...currentCfg() }
    return !merged.modelId && fallbackModel && merged.token ? { ...merged, modelId: fallbackModel } : merged
  }
  /** 选过模型(或没登录)就不等目录这一趟。 */
  const liveConfig = async (): Promise<Record<string, unknown>> => {
    const merged = mergedConfig()
    return merged.modelId || !merged.token ? merged : mergedConfig(await engineDefaultModel())
  }
  /** 页面填进去的缺省不是访客的选择:整份配置回写(setConfig(await getConfig()))时把它剥掉,免得从此钉在当时的缺省上。 */
  const ownPatch = async (patch: Record<string, unknown>): Promise<Record<string, unknown>> => {
    if (!patch || typeof patch.modelId !== 'string' || !patch.modelId || remotePrefs.modelId || !catalogDefault) return patch
    if (patch.modelId !== await catalogDefault) return patch
    const rest = { ...patch }
    delete rest.modelId
    return rest
  }
  const w = window as unknown as { tangu?: Record<string, unknown>; __FORSION_PRODUCT_RUNTIME__?: { market?: boolean } }
  // 服务器 Unit 装了首方包(Forsion Extend)才有商店可开(host.ts refreshProduct 按已装的包写 market)
  const account = member?.account ?? visitor?.capability
  const storePages = !!visitor && w.__FORSION_PRODUCT_RUNTIME__?.market === true
  const services = meta.services
  w.tangu = {
    /** 设备页标志:共享层据此知道「这是别的设备曝出来的面」(插件清单走 unit/plugins)。 */
    unitPage: true,
    ...(member?.uiAdmin && !member.readOnly && services?.market ? {
      unitUiPlan: () => operation('market.plan', []) as Promise<UnitMarketRelease[]>,
      unitUiChange: async (row: UnitMarketRelease) => {
        const request = crypto.randomUUID()
        try {
          return await operation('market.change', [row.plugin, request, row.releaseId]) as { ok: boolean }
        } catch {
          return await operation('market.operation', [row.plugin, request]) as { ok: boolean }
        }
      },
    } : {}),
    ...(member?.releases && !member.readOnly && services?.market ? {
      unitMarketReleases: () => operation('market.releases', []) as Promise<UnitMarketRelease[]>,
      unitMarketApply: (r: UnitMarketRelease) => operation('market.apply',
        [r.item, r.plugin, r.version, r.releaseId, r.previous]) as Promise<{ ok: boolean }>,
    } : {}),
    ...((member?.scheduler || (visitorEngineReady && meta.accountTasks === true)) ? { engineInbox: true, automationActions: member?.readOnly ? [] :
      (member ?? meta).modelAutomation ? ['notify', 'agent_run'] : ['notify'] } : {}),
    /** 服务器 Unit 的网页主入口(不是看别的设备):页面账号 = 来访者本人,Extend 的账号 / 商店页据此放行。 */
    ...(published ? { unitPublicEntry: true } : {}),
    /** 远端身份:unitWeb 给本页的 /engine 请求盖 x-forsion-remote(工作区主人的本地投影除外,那是直通)。
     *  审批卡据此不给改命令 / 总允许(引擎对远端不兑现这两样)。 */
    remoteCaller: !local || !!delegated,
    hostFiles: !published && !delegated,
    executionCapabilities: { host: delegated ? false : local ? !!meta.localCapabilities?.host : !published, ...(visitorEngineReady ? { pluginScripts: true } : {}) },
    ...(delegated ? { delegatedAdmin: delegated } : {}),
    // The owner's own page only. A Unit without this route answers 404, or its page shell: both mean there is nothing to show.
    ...(!published && !delegated && !member ? {
      notesLink: async (details?: boolean) => {
        const r = await fetch(new URL(`unit/notes-link${details ? '?details=1' : ''}`, base()), { headers: authHeaders(), signal: AbortSignal.timeout(20_000) })
        if (r.status >= 500) throw new Error(`Notes HTTP ${r.status}`)
        return r.ok ? (await r.json().catch(() => null))?.link ?? null : null
      },
      connectNotes: async () => {
        const r = await fetch(new URL('unit/notes-link', base()), { method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' }, body: '{"action":"connect"}', signal: AbortSignal.timeout(60_000) })
        const body = await r.json().catch(() => null)
        if (!r.ok || !body?.link) throw Object.assign(new Error(`Notes HTTP ${r.status}`), { code: body?.code })
        return body.link
      },
    } : {}),
    ...(cloud ? { cloudWeb: true } : {}),
    initialConfig: mergedConfig(),
    // 商店:网页版装不了插件(marketTypes 空 → 不列目录、不给安装),只开插件提供的页(Extend 的会员 / 积分 / 道具)和投稿。
    // marketList 在这里只当商店入口(rb-market / open-market)的门控键,恒空。
    ...(storePages && !services?.market ? { marketTypes: [], marketList: async () => ({ items: [] }) } : {}),
    ...(account ? {
      account,
      ...(typeof account.login === 'function' && typeof account.logout === 'function' ? {
        forsionLogin: account.login,
        forsionLogout: async () => { await account.logout(); return { ok: true } },
      } : {}),
      onAuthChanged: account.subscribe,
    } : {}),
    // Member page: the account's unit directory through the same-origin read-only service proxy (the service
    // allow-lists this path). No older interface to fall back to here: when it fails the section is not drawn.
    ...(member ? {
      unitsDirectory: async () => {
        return directoryReply(await member.account.request('/units/directory', { signal: AbortSignal.timeout(8000) }))
      },
      unitDirectoryInfo: () => ({ apiBase: centralApiBase(services?.accountOrigin), accountId: 'member:' + member.userId, member: true }),
    } : {}),
    ...(visitor ? {
      onAuthWillChange: visitor.onAuthWillChange,
      // Public Unit directory of this operator (account panel). Fixed read-only path, like accountQuota.
      ...(published ? { unitWebEntries: async () => {
        if (!visitor.account.getIdentity()) return { status: 401, json: null }
        const response = await visitor.capability.request('/units/web-entries', { signal: AbortSignal.timeout(8000) })
        return { status: response.status, json: await response.json().catch(() => null) }
      }, unitsDirectory: async () => {
        if (!visitor.account.getIdentity()) return { status: 401, json: null }
        return directoryReply(await visitor.capability.request('/units/directory', { signal: AbortSignal.timeout(8000) }))
      }, unitDirectoryInfo: () => {
        const id = visitor.account.getIdentity()
        return { apiBase: centralApiBase(services?.accountOrigin), accountId: id ? meta.account!.apiBase + '::' + id.userId : null, member: false }
      } } : {}),
    } : {}),
    ...(local && !delegated ? { backendStatus: async () => {
      const response = await fetch(new URL('unit/meta', base()))
      if (!response.ok) throw new Error('Unit status unavailable')
      const live = await response.json()
      return { state: live.localCapabilities?.engine ? 'ready' : 'stopped', url: live.localCapabilities?.engine ? engineBase : null, pid: null, lastError: null }
    } } : {}),
    appVersion: async () => meta.version,
    platform: undefined,
    getConfig: async () => {
      try { await pullConfig() } catch { /* 掉线用上次值 */ }
      return liveConfig()
    },
    setConfig: async (patch: Record<string, unknown>) => {
      if (visitor) {
        if (!visitor.account.getIdentity()) return liveConfig()
        patch = await ownPatch(patch)
        const response = await visitor.request('unit/config', {
          method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch),
        })
        if (!response.ok) throw new Error(`Preferences HTTP ${response.status}`)
        remotePrefs = (await response.json()).config || {}
        return liveConfig()
      }
      if (member) {
        const selected = pickUnitPreferences(await ownPatch(patch))
        if (!member.data) {
          remotePrefs = { ...remotePrefs, ...selected }
          localStorage.setItem(`unit:${meta.instanceId}:preferences`, JSON.stringify(remotePrefs))
        } else if (Object.keys(selected).length) {
          remotePrefs = await operation('preferences.patch', [selected], 'prefs') as Record<string, unknown>
        }
        return liveConfig()
      }
      if (published) {
        remotePrefs = { ...remotePrefs, ...patch }
        sessionStorage.setItem(`unit:${meta.instanceId}:preferences`, JSON.stringify(remotePrefs))
        return liveConfig()
      }
      // 委托管理员只读得到 unit/config(写在白名单外):偏好改动只留在这一页。
      if (delegated) { remotePrefs = { ...remotePrefs, ...patch }; return liveConfig() }
      try {
        const r = await fetch(new URL('unit/config', base()), {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', ...(authHeaders() || {}) },
          body: JSON.stringify(patch || {}),
        })
        if (r.ok) remotePrefs = ((await r.json()) as { config?: Record<string, unknown> }).config || remotePrefs
      } catch { remotePrefs = { ...remotePrefs, ...patch } } // 掉线:本地先并,下次 getConfig 对齐
      return liveConfig()
    },
    authStatus: account?.status || (async () => ({ loggedIn: false, cloudUrl: '', username: meta.name, nickname: meta.name, tokenSource: null })),
    ...(published && account && services ? unitWebServices(unitJsonReader(account), services) : {}),
    ...visitor?.accountPresentation,
    ...(!published && !delegated ? {
    // 直连 provider 元数据(对方已剥 apiKey/baseUrl):模型选择器据此认出直连模型 ——
    // 缺了它直连模型不进清单,选择器显示「选择模型」(2026-08-24 用户实报)。
    listProviders: async () => {
      const r = await fetch(new URL('unit/providers', base()), { headers: authHeaders() })
      if (!r.ok) throw new Error(`unit providers HTTP ${r.status}`)
      return ((await r.json()) as { providers?: unknown[] }).providers || []
    },
    // 主机文件只读(对方侧 realpath 钳制工作区根∪vault 根∪host 会话根):Desk 文件卡/Pin Summary
    // 产物/文件预览的数据源 —— 缺了它 desk_present 的文件视图整个空白。契约与桌面 fs:readFile 同形。
    readHostFile: async (p: string) => {
      const r = await fetch(new URL(`unit/hostfile?path=${encodeURIComponent(p)}`, base()), { headers: authHeaders() })
      if (!r.ok) throw new Error(`hostfile HTTP ${r.status}`)
      return r.json()
    },
    // 下载对方电脑上的原文件(P1-DL):/unit/hostfile/download 流式回原字节(钳制与 hostfile 同一个解析,不受预览的 4MB 隧道上限),
    // 存成文件走与工作区下载同一个出口。设备页没有 revealHostPath —— 没有它,display_file 的卡片在这里就没有下载位。
    downloadHostFile: async (p: string, name: string) => {
      const r = await fetch(new URL(`unit/hostfile/download?path=${encodeURIComponent(p)}`, base()), { headers: authHeaders() })
      const { hostDownloadError, saveResponseAs } = await import('@/services/nativeDownload')
      if (!r.ok) throw await hostDownloadError(r)
      await saveResponseAs(name, r)
    },
    // 主机目录列表/条目 stat(工作台文件面板/悬停提示):错误语义与桌面契约同形 —— listDir 失败=[],
    // statPath 失败=null(消费端按 null 省略提示行,不是 throw)。
    listDir: async (p: string) => {
      try {
        const r = await fetch(new URL(`unit/hostdir?path=${encodeURIComponent(p)}`, base()), { headers: authHeaders() })
        if (!r.ok) return []
        return ((await r.json()) as { entries?: unknown[] }).entries || []
      } catch { return [] }
    },
    statPath: async (p: string) => {
      try {
        const r = await fetch(new URL(`unit/hoststat?path=${encodeURIComponent(p)}`, base()), { headers: authHeaders() })
        if (!r.ok) return null
        return r.json()
      } catch { return null }
    },
    } : {}),
    // Space 配方(只读):loadUserSpaces 按本方法存在性门控 —— 缺了它插件 Space 全不装,
    // Ribbon 上一个插件图标都没有(2026-08-24 实测)。spacesSave/Delete 刻意不给:设备页不写对方布局。
    ...(delegated ? {} : { spacesList: async () => {
      if (meta.inventory) return structuredClone(meta.inventory.spaces)
      const r = await fetch(new URL('unit/spaces', base()), {
        headers: authHeaders(),
      })
      if (!r.ok) throw new Error(`unit spaces HTTP ${r.status}`)
      return ((await r.json()) as { spaces?: unknown[] }).spaces || []
    } }),
  }
  // Public entries get their browser title in the HTML, before login or renderer startup.
  if (!published) document.title = `${meta.name} · Forsion`
  return true
}
