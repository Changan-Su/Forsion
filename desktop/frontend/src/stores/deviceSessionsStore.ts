/**
 * 跨设备会话聚合(P1-K7a;方案 §4.7 b1 / D6,规格 K7 §3.3–§3.4;INTEGRATION R-15 / R-16 / R-17 / R-20)。
 *
 * 手机侧栏 = 本端(云端)会话 ∪ 每台在线电脑一段「那台上的会话」。那一段**现拉现用、只在内存**(D6):
 *   - 名册:window.tangu.unitsList(),只留电脑(kind 缺席的老名册按电脑算),去掉本机;
 *   - 逐台:经 K6 engineFetch 打 `GET /agent/sessions?archived=false&limit=50`(8s 超时),结果记成探针(services/deviceMarks),
 *     状态按 services/deviceStatus(R-22,K8 产出)算 —— 离线 / 引擎没起 / 拒绝各是各的;离线的电脑整段会话立即不可见;
 *   - 合并规则:设备自报的会话 id 撞上本端会话、或已绑到别处(bindingConflict,只问不绑)→ 丢掉那一行(console.warn,不提示)。
 *     设备可能故意撞 id(S2),本端胜;列表**不绑定**任何东西,绑定只在真正打开那一条时发生。
 * 远端会话**只在打开时**注入 appStore.sessions(inject-on-open,R-17):adoptRemoteSession = bindSession(先到先得,conflict 即拒)
 * → 经 withLocation 打标插进列表 → openSession。不把整台电脑的会话并进 appStore.sessions(workspaces() 等 22 个读者会把 Mac 的
 * 路径当成本机项目)。
 * 远端行只给「重命名 / 归档」(PATCH;DELETE 是 deny-remote,本模块永不发)。
 * 名册的 caps / name 与会话标题都是设备自报:只作纯文本显示,永不作授权依据 —— 真正的拒绝恒是 HTTP 码。
 */
import { create } from 'zustand'
import type { SessionRecord, UnitInfo } from '../types'
import { useApp } from './appStore'
import { openSessionHome } from '../sessionNav'
import { setActiveSpace, useSpaceStore } from '@lcl/engine'
import { bindSession, bindingConflict, engineFetch, isUnitIdShape, locationOf, noteUnitName, sameRef, targetForRef, useRemoteCapability, withLocation } from '../services/engine/targets'
import { capsSaysReady, describeDevice, statusFromError, type DeviceStatus, type ProbeResult, type RefusalDetail } from '../services/deviceStatus'
import { noteDeviceProbe, probeOfError, resetDeviceMarks, useDeviceMarks } from '../services/deviceMarks'
import { rosterAvailable, runLocationsAvailable } from '../features/runtime'
import { classify } from '../services/engine/health'
import { getSessionDetail, updateSession } from '../services/backendService'
import { AGENT_APP_ID } from '../services/agentRunService'
import { PHONE_ENGINE_ID, PHONE_REF, isPhoneRef, phoneEngineHost, phoneEngineInstalled, phoneEngineName, phoneEngineOffered, usePhoneEngine } from '../services/engine/phoneEngine'
import { normalizeSessionEmoji } from '../../../../tangu-agent/src/contracts/sessionEmoji'
import { EXISTING_RELAY_CALLER } from '../../../shared/remoteSessions'

/** 逐台会话列表的新鲜度:比这更新就不重拉(手动刷新 / force 除外)。 */
export const DEVICE_LIST_FRESH_MS = 10_000
/** 逐台拉会话列表的超时(4G 上经 hub 隧道;K7 §3.3)。 */
export const DEVICE_LIST_TIMEOUT_MS = 8_000
/** 每台最多列多少条(引擎按 updated_at 倒序;更早的留在那台的设备页里)。 */
export const DEVICE_LIST_LIMIT = 50

export type UnitRef = { kind: 'unit'; unitId: string }

export interface DeviceEntry {
  /** 这台列出来的会话(撞 id / 已绑到别处的已丢掉),新的在前。离线 / 引擎没起 / 拉失败 = []。 */
  sessions: SessionRecord[]
  fetchedAt: number | null
  capsAt?: UnitInfo['capsAt']
  verifiedStartup?: boolean
  loading: boolean
}

interface DeviceSessionsState {
  /** 账号代:换号 / 登出递增,在飞的回包代不对一律作废。 */
  gen: number
  /** 名册里的电脑(已去掉手机与本机),名册序。null = 还没拉过 / 这一端没有名册。 */
  units: UnitInfo[] | null
  byUnit: Record<string, DeviceEntry>
  /** 最近一次整轮刷新完成的时刻(runLocationStore 订阅它做「默认位置」的对账)。每轮都和上一轮不同:同一毫秒里完成的两轮也要各变一次,
   *  否则订阅方 `refreshedAt !== prev.refreshedAt` 会漏掉后一轮(它可能带着新探针)。撞上时只错开半毫秒,不往前推
   *  (系统时钟回拨时 `max(now, prev + 1)` 会停在未来,把旧状态当新鲜)。 */
  refreshedAt: number
  /** 这台手机有没有登记成设备(K8 原生身份):false = 还没登记 → 不经中继拉任何一台的会话(那会触发懒登记,而 K8 承诺
   *  「登记只在你第一次选电脑时发生」);null = 这一端没有这个概念(桌面 / 没有原生身份的 web 手机形态)。 */
  selfRegistered: boolean | null
  refreshRoster(): Promise<UnitInfo[] | null>
  /** periodic = 前台 30s 的定时刷新:上次拉到的是终局态(调用方身份取不到 / 设备已移除 / 凭据被拒)的那台不再自动打(R-32),
   *  等用户动作(开侧栏 / 回前台 / 开选择器)再试。 */
  refresh(opts?: { force?: boolean; periodic?: boolean }): Promise<void>
  reset(): void
}

const EMPTY_ENTRY: DeviceEntry = { sessions: [], fetchedAt: null, loading: false }

/** 本机的设备 id 与登记状态(手机 = 原生身份;桌面 = unitHost 配对)。id 拿不到 = null(名册里就不排除任何一台)。 */
async function selfInfo(): Promise<{ id: string | null; registered: boolean | null }> {
  if (typeof window.tangu?.unitSelf === 'function') {
    try {
      const s = await window.tangu.unitSelf()
      return { id: s?.unitId ? s.unitId.toLowerCase() : null, registered: !!s?.registered }
    } catch { /* 读不到原生身份:按未知处理 */ }
  }
  try {
    const h = await window.tangu?.unitHostStatus?.()
    if (h?.unitId) return { id: h.unitId.toLowerCase(), registered: null }
  } catch { /* 不是桌面 */ }
  return { id: null, registered: null }
}

/** 名册行 → 只留能跑会话的电脑(kind 缺席 = 老名册 = 电脑;手机没有引擎)、不是本机、id 形状对。 */
export function runnableDesktops(units: readonly UnitInfo[], selfId: string | null): UnitInfo[] {
  return units.filter((u) => !!u && typeof u.id === 'string' && isUnitIdShape(u.id) && (u.kind ?? 'desktop') === 'desktop' && u.id.toLowerCase() !== selfId)
}

/** 设备自报的会话行 → 只收形状对的(id 是短串);它自带的 location 一律扔掉(位置只从绑定表派生,R-15)。 */
function sanitizeRows(raw: unknown): SessionRecord[] {
  const rows = (raw as { sessions?: unknown } | null)?.sessions
  if (!Array.isArray(rows)) return []
  const out: SessionRecord[] = []
  for (const r of rows) {
    if (!r || typeof r !== 'object') continue
    const x = r as SessionRecord & { location?: unknown }
    if (typeof x.id !== 'string' || !x.id || x.id.length > 200 || x.archived) continue
    const { location: _drop, ...rest } = x
    void _drop
    if (typeof rest.last_question?.text !== 'string') delete rest.last_question // 要画进界面的字,形状不对当没有
    out.push({ ...rest, title: typeof rest.title === 'string' ? rest.title : '' } as SessionRecord)
  }
  return out
}

function unitRef(unitId: string): UnitRef {
  return { kind: 'unit', unitId: unitId.toLowerCase() }
}

/** 名册请求的先后:发出时取号,写进 store 时记下写的是几号。同时在途的几次里,晚发的写过之后,早发的再回来不写。 */
let rosterSeq = 0
let rosterWrittenSeq = 0

export const useDeviceSessions = create<DeviceSessionsState>((set, get) => ({
  gen: 0,
  units: null,
  byUnit: {},
  refreshedAt: 0,
  selfRegistered: null,

  refreshRoster: async () => {
    if (!rosterAvailable() || !window.tangu?.unitsList) return null
    const gen = get().gen
    const seq = ++rosterSeq
    let listed: UnitInfo[] | null = null
    try {
      const r = await window.tangu.unitsList()
      if (r?.status === 200 && Array.isArray(r.json?.units)) listed = r.json!.units
    } catch { /* 名册拉不到:保留上一份 */ }
    if (gen !== get().gen) return null
    if (!listed) return get().units
    const self = await selfInfo()
    const units = runnableDesktops(listed, self.id)
    if (gen !== get().gen) return null
    // 更晚发出的那次已经写进去了:这次是卡了很久才回来的旧回答,不拿它盖新的(晚发的那次要是没读到,这次照样算数)
    if (seq < rosterWrittenSeq) return get().units
    rosterWrittenSeq = seq
    for (const u of units) noteUnitName(unitRef(u.id), u.name)
    set({ units, selfRegistered: self.registered })
    return units
  },

  refresh: async (opts = {}) => {
    if (!runLocationsAvailable()) return
    const gen = get().gen
    // 这台手机不在名册里:与名册并行、互不牵连(名册拉不到不耽误它)
    const phone = fetchPhone(gen, !!opts.force)
    const units = await get().refreshRoster()
    if (!units || gen !== get().gen) { await phone; return }
    await Promise.all([...units.map((u) => fetchDevice(u, gen, !!opts.force, !!opts.periodic)), phone])
    if (gen !== get().gen) return
    // 名册里没了的电脑:整段丢掉(这台手机那段由 fetchPhone 自己管)
    const keep = new Set(units.map((u) => u.id.toLowerCase()))
    keep.add(PHONE_ENGINE_ID)
    const byUnit = Object.fromEntries(Object.entries(get().byUnit).filter(([k]) => keep.has(k)))
    const now = Date.now()
    set({ byUnit, refreshedAt: now === get().refreshedAt ? now + 0.5 : now })
    syncInjected()
  },

  reset: () => {
    set((s) => ({ gen: s.gen + 1, units: null, byUnit: {}, refreshedAt: 0, selfRegistered: null }))
    resetDeviceMarks()
  },
}))

function patchEntry(unitId: string, patch: Partial<DeviceEntry>): void {
  const k = unitId.toLowerCase()
  useDeviceSessions.setState((s) => ({ byUnit: { ...s.byUnit, [k]: { ...(s.byUnit[k] ?? EMPTY_ENTRY), ...patch } } }))
}

/** 拉一台的会话列表。离线 / 设备自报引擎没在跑(capsLive)→ 不拉、整段清空(D6:离线电脑的会话不可见)。 */
async function fetchDevice(u: UnitInfo, gen: number, force: boolean, periodic = false): Promise<void> {
  const id = u.id.toLowerCase()
  const cur = useDeviceSessions.getState().byUnit[id]
  const { probes, sticky } = useDeviceMarks.getState()
  const previousProbe = probes[id]
  if (periodic && terminalProbe(previousProbe)) return // R-32:终局态不自动重试
  const unavailable = { ...EMPTY_ENTRY, capsAt: u.capsAt, verifiedStartup: false }
  if (!u.online) { patchEntry(id, unavailable); return }
  // 手机还没登记:不经中继打任何一台(会触发懒登记);组头只按名册显示,行 = 空(见 statusOfUnit / 分组的提示)
  if (useDeviceSessions.getState().selfRegistered === false) { patchEntry(id, unavailable); return }
  const engine = u.capsLive ? u.caps?.engine : null
  const sameReport = cur?.capsAt === u.capsAt
  const verifiedStarting = engine === 'starting' && !!u.capsAt && (
    (sameReport && cur?.verifiedStartup) || (previousProbe?.ok && previousProbe.observedCapsAt === u.capsAt)
  )
  if (engine && engine !== 'ready' && !verifiedStarting) { patchEntry(id, unavailable); return }
  if (sameReport && !force && cur?.fetchedAt && Date.now() - cur.fetchedAt < DEVICE_LIST_FRESH_MS) return
  const t = targetForRef(unitRef(id))
  if (!t) return
  patchEntry(id, {
    ...(sameReport ? {} : { fetchedAt: null }),
    loading: true,
    capsAt: u.capsAt,
    verifiedStartup: Boolean(verifiedStarting),
  })
  const pendingEntry = useDeviceSessions.getState().byUnit[id]
  const stillCurrent = (): boolean => {
    const latest = useDeviceSessions.getState()
    if (gen !== latest.gen || latest.byUnit[id] !== pendingEntry) return false
    const row = unitById(id)
    if (row?.online && row.capsAt === u.capsAt && row.capsLive === u.capsLive && row.caps?.engine === u.caps?.engine) return true
    patchEntry(id, { loading: false })
    return false
  }
  const recordProbe = (probe: ProbeResult): void => {
    const marks = useDeviceMarks.getState()
    if (marks.probes[id] === previousProbe && marks.sticky[id] === sticky[id]) noteDeviceProbe(id, probe)
  }
  try {
    const init = { method: 'GET', ...(periodic || verifiedStarting ? { [EXISTING_RELAY_CALLER]: true } : {}) }
    const r = await engineFetch(t, `/agent/sessions?archived=false&limit=${DEVICE_LIST_LIMIT}&app_id=${encodeURIComponent(AGENT_APP_ID)}`, init, { timeoutMs: DEVICE_LIST_TIMEOUT_MS })
    let body: unknown = null
    try { body = await r.json() } catch { /* 非 JSON */ }
    if (!stillCurrent()) return
    if (!r.ok) {
      const j = (body ?? {}) as { code?: unknown; state?: unknown; reason?: unknown }
      const probe = probeOfError({ status: r.status, code: j.code, state: j.state, reason: j.reason })
      recordProbe(probe)
      patchEntry(id, { sessions: keepOnTransient(id, probe), fetchedAt: Date.now(), loading: false })
      return
    }
    const loc = unitRef(id)
    const rows = sanitizeRows(body).filter((row) => {
      if (!bindingConflict(row.id, loc)) return true
      console.warn(`[device-sessions] dropped session ${row.id} listed by ${id}: that id already belongs to another location`)
      return false
    })
    recordProbe({ ok: true, observedCapsAt: u.capsAt })
    patchEntry(id, { sessions: rows, fetchedAt: Date.now(), loading: false })
  } catch (e) {
    if (!stillCurrent()) return
    const probe = probeOfError(e)
    recordProbe(probe)
    patchEntry(id, { sessions: keepOnTransient(id, probe), fetchedAt: Date.now(), loading: false })
  }
}

/**
 * 这台手机的会话列表(phoneEngine.ts)。只在引擎**正在运行**时拉:原生不为 GET 启动没人要的引擎,拉了也只会白失败;
 * 没在跑时留着上一份(点一条 = 先启动引擎再打开,DeviceSessionSections)。环境没装 / 删了 → 整段清空。
 * 不记设备探针:那套口径(离线 / 确认 / 拒绝)说的是经 hub 的电脑。
 */
async function fetchPhone(gen: number, force: boolean): Promise<void> {
  const st = usePhoneEngine.getState().state
  if (!phoneEngineInstalled(st)) {
    if (useDeviceSessions.getState().byUnit[PHONE_ENGINE_ID]) patchEntry(PHONE_ENGINE_ID, { sessions: [], loading: false, fetchedAt: null })
    return
  }
  if (st?.engine !== 'running') return
  const cur = useDeviceSessions.getState().byUnit[PHONE_ENGINE_ID]
  if (!force && cur?.fetchedAt && Date.now() - cur.fetchedAt < DEVICE_LIST_FRESH_MS) return
  const t = targetForRef(unitRef(PHONE_ENGINE_ID))
  if (!t) return
  patchEntry(PHONE_ENGINE_ID, { loading: true })
  const pending = useDeviceSessions.getState().byUnit[PHONE_ENGINE_ID]
  // 又发了一次(连点刷新):只认最后那次的结果,先发的晚回来不盖新的
  const stale = (): boolean => gen !== useDeviceSessions.getState().gen || useDeviceSessions.getState().byUnit[PHONE_ENGINE_ID] !== pending
  try {
    const r = await engineFetch(t, `/agent/sessions?archived=false&limit=${DEVICE_LIST_LIMIT}&app_id=${encodeURIComponent(AGENT_APP_ID)}`, {}, { timeoutMs: DEVICE_LIST_TIMEOUT_MS })
    const body: unknown = await r.json().catch(() => null)
    if (stale()) return
    // 读失败 ≠ 没有会话:留着上一份(CLAUDE.md「读写用户数据」)
    if (!r.ok) { patchEntry(PHONE_ENGINE_ID, { loading: false }); return }
    const loc = unitRef(PHONE_ENGINE_ID)
    const rows = sanitizeRows(body).filter((row) => !bindingConflict(row.id, loc))
    patchEntry(PHONE_ENGINE_ID, { sessions: rows, fetchedAt: Date.now(), loading: false })
  } catch {
    if (!stale()) patchEntry(PHONE_ENGINE_ID, { loading: false })
  }
}

/** 终局态(不会自己好,自动重试只是空耗 / 打扰):调用方身份取不到 / 验不过、设备已移除、凭据被拒。 */
function terminalProbe(p: ProbeResult | undefined): boolean {
  if (!p || p.ok) return false
  const v = classify(p.status, { code: p.code })
  return v === 'caller-unavailable' || v === 'gone' || v === 'account-auth?'
}

/** 拉失败时这台的行怎么办:只是暂时连不上(网络 / 超时 / 隧道 5xx)→ 留着上一份(状态照样显示「暂时连不上」,点开照常按绑定路由);
 *  离线 / 引擎没起 / 被拒 → 清空(D6:离线电脑的会话不可见;引擎没起时列表本来就拿不到)。 */
function keepOnTransient(unitId: string, probe: ProbeResult): SessionRecord[] {
  return statusFromError(probe) === 'unreachable' ? (useDeviceSessions.getState().byUnit[unitId]?.sessions ?? []) : []
}

/** 列表行 → 已注入那条要跟着变的几样:标题 / 更新时间 / 摘要,失败、问句、在跑(那台上改了名、跑了新一轮)。没变就回 null。 */
function freshFields(x: SessionRecord, f: SessionRecord): Partial<SessionRecord> | null {
  // 这句问话在这一端已经看过、引擎也确认了:看之前发出的列表请求晚回来,不把它再点亮
  const seen = !x.awaiting_user && !!x.last_question && x.last_question.id === f.last_question?.id
  const next = {
    title: f.title, updated_at: f.updated_at, summary: f.summary,
    awaiting_user: !!f.awaiting_user && !seen,
    last_question: f.last_question ?? (seen ? x.last_question : undefined),
    last_failure: f.last_failure,
    busy: !!x.busy && !!f.busy, // 只往下落:这份列表不常拉,点亮了没人及时熄
  }
  return next.title === x.title && next.updated_at === x.updated_at && next.summary === x.summary
    && next.awaiting_user === !!x.awaiting_user && next.busy === !!x.busy
    && next.last_question?.id === x.last_question?.id && next.last_failure?.run_id === x.last_failure?.run_id ? null : next
}

/** 已注入 appStore 的远端会话:用最新列表回填。 */
function syncInjected(): void {
  const byUnit = useDeviceSessions.getState().byUnit
  const fresh = new Map<string, SessionRecord>()
  for (const [unitId, e] of Object.entries(byUnit)) {
    for (const row of e.sessions) if (sameRef(locationOf(row.id), unitRef(unitId))) fresh.set(row.id, row)
  }
  if (!fresh.size) return
  const st = useApp.getState()
  let changed = false
  const sessions = st.sessions.map((x) => {
    const f = x.location?.kind === 'unit' ? fresh.get(x.id) : undefined
    const next = f && freshFields(x, f)
    if (!next) return x
    changed = true
    return { ...x, ...next }
  })
  if (changed) useApp.setState({ sessions })
}

/** 一台电脑此刻的状态(名册 × 最近探针 × 粘滞拒绝,services/deviceStatus 的口径)。 */
export function statusOfUnit(u: UnitInfo, now = Date.now()): { status: DeviceStatus; refusal?: RefusalDetail } {
  const m = useDeviceMarks.getState()
  const id = u.id.toLowerCase()
  const d = describeDevice(u, m.probes[id] ?? null, m.sticky[id] ?? null, now)
  // 手机还没登记、没探过:按名册自报的引擎态显示(同 K8 弹层的 capsReady),不显示永远的「正在连接」
  if (d.status === 'checking' && useDeviceSessions.getState().selfRegistered === false && capsSaysReady(u)) return { status: 'ready' }
  return d
}

/** 按 id 找名册里的电脑(没拉过 / 不在名册 → null)。 */
export function unitById(unitId: string): UnitInfo | null {
  const id = unitId.toLowerCase()
  return useDeviceSessions.getState().units?.find((u) => u.id.toLowerCase() === id) ?? null
}

/**
 * 打开那台电脑上的一条会话(inject-on-open,R-17):先绑定(先到先得;conflict = 这个 id 已属于本端 / 别的电脑 → 拒绝,不改绑,R-16),
 * 再经 withLocation 打标插进 appStore.sessions(必须在 openSession 之前:setActiveId → loadSessionHistory 按绑定路由),最后打开。
 */
// ── 「这台手机」给侧栏(Tangu 界面)的口径 ──
// phoneEngine.ts 留在宿主;Tangu 的侧栏只经这里拿「这台手机」那一组要的几样,不为它多开一个宿主依赖(check:tanguboundary)。

/** 这台手机在会话列表里的键(= 保留 id,和电脑的 unitId 同一张表)。 */
export const PHONE_DEVICE_ID = PHONE_ENGINE_ID

export type PhoneDeviceEngine = 'running' | 'starting' | 'failed' | 'stopped'

/** 侧栏这一组:装好了才出现;engine = 本机引擎进程的状态(不是经 hub 的设备口径)。 */
export function usePhoneDevice(): { shown: boolean; name: string; engine: PhoneDeviceEngine } {
  const shown = usePhoneEngine((s) => phoneEngineInstalled(s.state))
  const raw = usePhoneEngine((s) => s.state?.engine || 'stopped')
  const engine: PhoneDeviceEngine = raw === 'running' || raw === 'starting' || raw === 'failed' ? raw : 'stopped'
  return { shown, name: phoneEngineName(), engine }
}

/** 「在哪运行」能不能列出这台手机(包里带启动器、配了环境包地址;没装也列,点开走安装)。 */
export function usePhoneOffered(): boolean {
  return usePhoneEngine((s) => phoneEngineOffered(s.state))
}

/** 位置是不是这台手机 / 它的展示名(「在哪运行」药丸用)。 */
export const isPhoneDeviceRef = isPhoneRef
export const phoneDeviceName = phoneEngineName

/** 打开这台手机上的一条会话:引擎没在跑就先启动(等它健康)再按绑定打开 —— 原生不为 GET 拉起没人要的引擎。 */
export function openPhoneSession(rec: SessionRecord, onStartFailed: () => void): void {
  const host = phoneEngineHost()
  const loc = PHONE_REF as UnitRef
  if (!host || usePhoneEngine.getState().state?.engine === 'running') { adoptRemoteSession(rec, loc); return }
  void host.start().then(() => { adoptRemoteSession(rec, loc) }, onStartFailed)
}

export function adoptRemoteSession(rec: SessionRecord, loc: UnitRef): boolean {
  if (!rec?.id || !isUnitIdShape(loc.unitId)) return false
  const ref = unitRef(loc.unitId)
  if (bindSession(rec.id, ref) === 'conflict') {
    console.warn(`[device-sessions] refused to open ${rec.id} on ${ref.unitId}: that id already belongs to another location`)
    return false
  }
  const { location: _drop, ...clean } = rec as SessionRecord & { location?: unknown }
  void _drop
  const tagged = withLocation(clean as SessionRecord)
  useApp.setState((s) => ({
    sessions: [tagged, ...s.sessions.filter((x) => x.id !== rec.id)],
    // 列表行自带 agent_config:历史拉回来之前先按它渲染(同 refreshSessions 的预填)
    configBySession: s.configBySession[rec.id] || !rec.agent_config ? s.configBySession : { ...s.configBySession, [rec.id]: rec.agent_config },
  }))
  if (useSpaceStore.getState().activeSpaceId === 'home' || useSpaceStore.getState().activeSpaceId === 'inbox') setActiveSpace('tangu')
  openSessionHome(rec.id)
  return true
}

/**
 * 按 (设备, 会话 id) 打开(K3 收件箱审批提醒信的「打开会话」,R-20)。已注入 / 已绑在那台 → 直接开;设备分组里列着 → 注入;
 * 否则经那台拉一次 `GET /agent/sessions/:id/detail` 再注入。那个 id 属于本端 / 别的电脑、这一端不能连别的电脑、拉不到 → false。
 */
export async function openRemoteSession(unitId: string, sessionId: string): Promise<boolean> {
  if (!runLocationsAvailable() || !isUnitIdShape(unitId) || !sessionId) return false
  const ref = unitRef(unitId)
  if (bindingConflict(sessionId, ref)) return false
  const st = useApp.getState()
  const injected = st.sessions.find((x) => x.id === sessionId) ?? st.archivedSessions.find((x) => x.id === sessionId)
  if (injected && sameRef(locationOf(sessionId), ref)) {
    if (useSpaceStore.getState().activeSpaceId === 'home' || useSpaceStore.getState().activeSpaceId === 'inbox') setActiveSpace('tangu')
    openSessionHome(sessionId)
    return true
  }
  const listed = useDeviceSessions.getState().byUnit[ref.unitId]?.sessions.find((x) => x.id === sessionId)
  if (listed) return adoptRemoteSession(listed, ref)
  const t = targetForRef(ref)
  if (!t) return false
  try {
    const rec = await getSessionDetail(t, sessionId)
    if (!rec || rec.id !== sessionId) return false
    return adoptRemoteSession(rec, ref)
  } catch {
    return false
  }
}

/** 远端行的重命名(PATCH title)。已注入的记录一并改(乐观)。 */
export async function renameRemote(unitId: string, sessionId: string, title: string): Promise<void> {
  const ref = unitRef(unitId)
  const t = targetForRef(ref)
  if (!t || bindingConflict(sessionId, ref)) return
  const apply = (x: SessionRecord): SessionRecord => (x.id === sessionId ? { ...x, title } : x)
  const e = useDeviceSessions.getState().byUnit[ref.unitId]
  const cur = e?.sessions.find((x) => x.id === sessionId) ?? useApp.getState().sessions.find((x) => x.id === sessionId)
  if (cur && (cur.title || '') === title) return // 没改字:不算改名(同 renameSession)
  if (e) patchEntry(ref.unitId, { sessions: e.sessions.map(apply) })
  useApp.setState((s) => ({ sessions: s.sessions.map((x) => (x.location?.kind === 'unit' ? apply(x) : x)) }))
  try { await updateSession(t, sessionId, { title, title_source: 'user' }) } catch (err: any) {
    useApp.getState().toast(useApp.getState().tr('app.renameFail', { e: err?.message || err }), true)
  }
}

/** 远端图标保存成功后才同步列表；不改变会话绑定或焦点。 */
export async function setRemoteSessionEmoji(unitId: string, sessionId: string, value: string | null): Promise<boolean> {
  const ref = unitRef(unitId)
  const t = targetForRef(ref)
  if (!t || bindingConflict(sessionId, ref)) return false
  const emoji = normalizeSessionEmoji(value)
  if (value !== null && !emoji) { useApp.getState().toast(useApp.getState().tr('session.icon.invalid'), true); return false }
  try {
    const result = await updateSession(t, sessionId, { emoji })
    const apply = (x: SessionRecord): SessionRecord => x.id === sessionId ? { ...x, emoji: result.emoji } : x
    const e = useDeviceSessions.getState().byUnit[ref.unitId]
    if (e) patchEntry(ref.unitId, { sessions: e.sessions.map(apply) })
    useApp.setState((s) => ({
      sessions: s.sessions.map((x) => x.location && sameRef(x.location, ref) ? apply(x) : x),
      archivedSessions: s.archivedSessions.map((x) => x.location && sameRef(x.location, ref) ? apply(x) : x),
    }))
    return true
  } catch (err: any) {
    useApp.getState().toast(useApp.getState().tr('session.icon.saveFail', { e: err?.message || err }), true)
    return false
  }
}

/** 远端行的归档(PATCH archived:true;永不 DELETE —— 远端硬删是 deny-remote)。 */
export async function archiveRemote(unitId: string, sessionId: string): Promise<void> {
  const ref = unitRef(unitId)
  const t = targetForRef(ref)
  if (!t || bindingConflict(sessionId, ref)) return
  try {
    await updateSession(t, sessionId, { archived: true })
  } catch (err: any) {
    useApp.getState().toast(err?.message || String(err), true)
    return
  }
  const e = useDeviceSessions.getState().byUnit[ref.unitId]
  if (e) patchEntry(ref.unitId, { sessions: e.sessions.filter((x) => x.id !== sessionId) })
  useApp.setState((s) => ({ sessions: s.sessions.filter((x) => !(x.id === sessionId && x.location?.kind === 'unit')) }))
  if (useApp.getState().activeId === sessionId) useApp.getState().setActiveId(null)
}

// 换号 / 登出:整份作废(在飞的回包按代丢弃)。手机换号是整页重载,这里兜住同页的 token 变化。
let lastToken = useApp.getState().cfg?.token ?? ''
useApp.subscribe((s) => {
  const tok = s.cfg?.token ?? ''
  if (tok === lastToken) return
  lastToken = tok
  useDeviceSessions.getState().reset()
})
// 桌面:cfg.token 是本机引擎的令牌,云端账号变了它未必变 —— 以主进程中转口的换代为准(到位 / 换号 / 登出)。
useRemoteCapability.subscribe(() => useDeviceSessions.getState().reset())
