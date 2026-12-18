/**
 * 拓展带自己的工具和技能(插件二次拓展第 5 期第 3 步):主窗口按拓展状态算出「此刻在跑、且包里带引擎那一半」的拓展,
 * 把它们的**目录名**整份点名给引擎(PUT /agent/plugin-addons),引擎的回报按拓展存着(第 4 步的界面直接读)。
 *
 * 开关和点名是宿主的策略,不是安全边界,和现有的装插件、开关插件接口同级。
 *
 * - 开关(本次启动的 pluginAddonEngineEnabled,缺省关)或「插件拓展」关着:引擎支持点名、且名单里还留着上次的,发一次空名单,之后不再发。
 * - 点不点名只看 ADDON_ENGINE_NOMINATE(对着 types.ts 的状态全集逐个定;拿不准的不点名)。
 * - 先 GET 探测:404 / supported:false / 别的非 200 → 不点名,在跑的这几个记「没装上」加原因;没连上 → 按重试节奏补。
 *   PUT 没成功 → 同样记「没装上」并重试,不当成已经装上。回报里 has.tanguPlugins 却没有引擎插件 → 也算没装上。
 * - 什么时候发:状态一变(合并掉连着的变化)、引擎启动 / 重连(名单只在引擎内存里)、装包 / 重扫之后(包的目录 / 版本变了)。
 * - 从沙箱「安装到我的 Forsion」装了一个拓展(第 5 步,addonEngineReinstalled):先让引擎重扫(POST /agent/plugins/rescan)再强制点名。
 *   同目录同版本重装时名单和内容键都不变,引擎对还在名单里的条目也不重读代码 —— 不重扫,改过的工具代码装上了也不会跑;
 *   重扫换得了代码就换,换不了引擎在回报里标需重启(设置页那一行显示「重启后生效」)。
 *   只在主窗口发;一条串行链,同一时刻只有一个请求在飞。
 * - 插件清单还没读到 / 读得不完整:什么都不发(不拿一份残缺的清单去撤掉引擎里在跑的)。
 */
import { create } from 'zustand'
import { translate } from '../../../i18n'
import type { PluginAddonPackageReport, PluginAddonsOutcome } from '../../../services/backendService'
import type { EngineTarget } from '../../../services/engine/targets'
import type { AddonState } from './types'
import './messages'

/** 状态 → 点不点名(状态全集逐个定;state.test 风格的全表测试钉住它和 ADDON_RUNNING_STATES 一致)。
 *  点名:整体在跑的,含部分在跑的(少一处、等它登记、还没出现、没法自动检查、数据格式变了只停读数据那几条)。
 *  不点名:其余全部。 */
export const ADDON_ENGINE_NOMINATE: Readonly<Record<AddonState, boolean>> = {
  unreadable: false,
  blocked: false,
  off: false,
  'original-only': false,
  faulted: false,
  failed: false,
  'base-too-old': false,
  'base-missing': false,
  'base-waiting': false,
  'base-off': false,
  'sample-failed': false,
  'sample-checking': false,
  mismatch: false,
  partial: true,
  waiting: true,
  'not-shown': true,
  unchecked: true,
  running: true,
  'data-changed': true,
  confirm: false,
  merged: false,
}

/** 没装上的原因(界面那句小字的 why.<key>)。 */
export type AddonEngineMiss = 'old-engine' | 'unsupported' | 'unreachable' | 'not-local' | 'dev-copy' | 'not-recognized' | 'engine-failed' | 'not-found' | 'unknown'

/** 一个拓展的引擎那一半此刻怎样(只记「该点名」的那些:没在跑的拓展那一行本来就说了为什么没在跑)。 */
export interface AddonEngineRecord {
  /** 点名用的目录名(装载器给的 `dir`,原样)。 */
  folder?: string
  outcome: 'installed' | 'missing'
  miss?: AddonEngineMiss
  /** 原因的细节(supported:false 的 reason、HTTP 状态、ignored 的 reason、没跑起来的引擎插件状态)。 */
  detail?: string
  /** 引擎回报里这个包那一项(装上了哪些工具 / 技能 / MCP、哪些因撞名没装、要不要重启)。 */
  report?: PluginAddonPackageReport
}

export const useAddonEngine = create<{ byId: Record<string, AddonEngineRecord> }>(() => ({ byId: {} }))

/** 交给计划的一个拓展(只有装载器报了 addonEngineHalf 的才算)。state = null:状态算不出来。 */
export interface AddonEngineCandidate {
  id: string
  dir?: string
  dev?: boolean
  version?: string
  state: AddonState | null
}

export interface AddonEnginePlan {
  /** 发给引擎的整份名单:目录名、去重、排好序。 */
  addons: string[]
  /** 该点名的:拓展 id → 目录名。 */
  named: Map<string, string>
  /** 该点名、但这一侧就知道点不了的(开发副本、没有目录名、状态算不出来)。 */
  missing: Map<string, AddonEngineMiss>
  /** 内容键:名单 + 相关包的目录 / 版本(装包、换版之后键变了就重发)。 */
  key: string
}

/** 目录名能不能原样发(共享 plugins/ 下的一层目录名;不改大小写)。 */
function plainFolder(dir: string | undefined): dir is string {
  return typeof dir === 'string' && dir.length > 0 && dir.length <= 255 && !dir.startsWith('.') && !/[\\/\0]/.test(dir)
}

export function planAddonEngines(cands: readonly AddonEngineCandidate[]): AddonEnginePlan {
  const named = new Map<string, string>()
  const missing = new Map<string, AddonEngineMiss>()
  for (const c of cands) {
    if (c.state === null) { missing.set(c.id, 'unknown'); continue }
    if (!Object.hasOwn(ADDON_ENGINE_NOMINATE, c.state) || !ADDON_ENGINE_NOMINATE[c.state]) continue
    // 开发副本在项目目录里跑,不在共享 plugins/ 下:引擎只认那里的目录名,点不了(也不替它点被它遮住的那份安装版)
    if (c.dev) { missing.set(c.id, 'dev-copy'); continue }
    if (!plainFolder(c.dir)) { missing.set(c.id, 'not-found'); continue }
    named.set(c.id, c.dir)
  }
  const addons = [...new Set(named.values())].sort()
  const pkgs = cands.map((c) => `${c.id}\u0000${c.dir ?? ''}\u0000${c.version ?? ''}`).sort()
  return { addons, named, missing, key: JSON.stringify([addons, pkgs, [...missing].sort()]) }
}

/** 引擎的回报(或探测 / 点名失败)落到每个该点名的拓展上。 */
export function addonEngineRecords(plan: AddonEnginePlan, outcome: PluginAddonsOutcome | { kind: 'not-local' }): Record<string, AddonEngineRecord> {
  const out: Record<string, AddonEngineRecord> = {}
  for (const [id, miss] of plan.missing) out[id] = { outcome: 'missing', miss }
  for (const [id, folder] of plan.named) {
    if (outcome.kind !== 'ok') {
      out[id] = outcome.kind === 'old-engine' ? { folder, outcome: 'missing', miss: 'old-engine' }
        : outcome.kind === 'unsupported' ? { folder, outcome: 'missing', miss: 'unsupported', detail: outcome.reason }
          : outcome.kind === 'refused' ? { folder, outcome: 'missing', miss: 'unsupported', detail: `HTTP ${outcome.status}` }
            : outcome.kind === 'not-local' ? { folder, outcome: 'missing', miss: 'not-local' }
              : { folder, outcome: 'missing', miss: 'unreachable' }
      continue
    }
    const report = outcome.report.packages.find((p) => p.folder === folder)
    if (!report || !report.nominated) {
      const ignored = outcome.report.ignored.find((x) => x.entry === folder)
      out[id] = { folder, outcome: 'missing', miss: 'not-found', ...(ignored ? { detail: ignored.reason } : {}), ...(report ? { report } : {}) }
      continue
    }
    const engines = report.enginePlugins ?? []
    // 装上了 = 至少一个引擎插件在跑(或等重启)、或带进了技能 / MCP;别的(入口缺了、全撞名、加载失败)都不算
    const live = engines.some((e) => e.state === 'active' || e.state === 'pending') || !!report.skills?.length || !!report.mcpServers?.length
    if (live) { out[id] = { folder, outcome: 'installed', report }; continue }
    // 入口缺了或没构建:引擎静悄悄跳过,回报里只剩 has.tanguPlugins
    if (report.has?.tanguPlugins && !engines.length) { out[id] = { folder, outcome: 'missing', miss: 'not-recognized', report }; continue }
    const detail = [...engines.map((e) => `${e.id}: ${e.state}`), ...(report.skipped ?? []).map((x) => `${x.kind} ${x.name}: skipped`)].join(', ')
    out[id] = { folder, outcome: 'missing', miss: 'engine-failed', ...(detail ? { detail } : {}), report }
  }
  return out
}

/** 设置页那一行下面的小字:没装上 / 要重启才生效;装上了、或这个拓展不该点名 = undefined。 */
export function addonEngineNote(id: string, byId: Record<string, AddonEngineRecord> = useAddonEngine.getState().byId): { text: string; title?: string } | undefined {
  const r = Object.hasOwn(byId, id) ? byId[id] : undefined
  if (!r) return undefined
  if (r.outcome === 'installed') return r.report?.needsRestart ? { text: translate('settings.amadeusPlugins.addons.engine.restart') } : undefined
  const reason = translate(`settings.amadeusPlugins.addons.engine.why.${r.miss ?? 'unknown'}`)
  return { text: translate('settings.amadeusPlugins.addons.engine.missing', { reason }), ...(r.detail ? { title: r.detail } : {}) }
}

// ── 主窗口里的点名循环 ────────────────────────────────────────────────

/** 宿主(pluginStore)接上的那几样。 */
export interface AddonEngineHost {
  /** 本次启动「拓展的工具和技能」开着(且插件拓展开着)。 */
  enabled(): boolean
  /** 这个窗口是主窗口(只有它发)。 */
  isMain(): boolean
  /** 插件清单读到了、而且是完整的一份。 */
  ready(): boolean
  /** 引擎在这台电脑上(本机托管)。外接引擎的插件目录不是这一份,不点名。 */
  local(): boolean
  /** 等引擎可用;等不到 = null。 */
  target(): Promise<EngineTarget | null>
  candidates(): AddonEngineCandidate[]
  call(t: EngineTarget, addons?: readonly string[]): Promise<PluginAddonsOutcome>
  /** 让引擎按磁盘重扫一遍插件(POST /agent/plugins/rescan);没成功 = false。 */
  rescan?(t: EngineTarget): Promise<boolean>
  /** 装上的东西变了(引擎那头的工具 / 技能清单要刷新)。 */
  changed?(): void
  /** 订阅拓展状态 / 插件表的变化(开关开着时第一次排对齐时挂上,只挂一次)。 */
  subscribe?(listener: () => void): () => void
}

const DEBOUNCE_MS = 400
/** 主窗口算出的记录放这里,设置浮窗(另一个渲染进程)读它、跟着 storage 事件刷新。只有开关开着才读写。 */
export const ADDON_ENGINE_RECORDS_KEY = 'forsion.pluginAddons.engine.v1'
let host: AddonEngineHost | null = null
/** 引擎就绪边沿的代数:飞行中的请求回来时代数变了,结果作废(引擎已经换了一个,另有一轮强制重发)。 */
let gen = 0
let offStorage: (() => void) | null = null
let retryMs = 30_000
let retryMax = 3
let debounceMs = DEBOUNCE_MS
/** 上一次成功点名时的内容键(引擎重启 / 重连后作废)。 */
let lastOk: string | null = null
/** 开关关着时那一次清理做完了(引擎答了;没连上的下次就绪再试)。 */
let clearedOff = false
let chain: Promise<void> = Promise.resolve()
let queued = false
let force = false
/** 沙箱刚装了拓展:下一次点名之前先让引擎重扫(没扫成就留着,跟着重试再扫)。按代数记:扫的时候又装了一次,
 *  那一轮只算扫到开扫时的那一代,后装的那次还要再扫。 */
let rescanWant = 0
let rescanDone = 0
let attempt = 0
let debounceTimer: ReturnType<typeof setTimeout> | null = null
let retryTimer: ReturnType<typeof setTimeout> | null = null
let unsubscribe: (() => void) | null = null

export function attachAddonEngineHost(h: AddonEngineHost): void {
  host = h
  if (!h.enabled()) return
  if (h.isMain()) { publish({}); return }
  // 别的窗口(设置浮窗):只读主窗口发布的那一份
  hydrate()
  if (!offStorage && typeof window !== 'undefined') {
    const onStorage = (e: StorageEvent): void => { if (e.key === ADDON_ENGINE_RECORDS_KEY) hydrate() }
    window.addEventListener('storage', onStorage)
    offStorage = () => window.removeEventListener('storage', onStorage)
  }
}

function publish(byId: Record<string, AddonEngineRecord>): void {
  try { localStorage.setItem(ADDON_ENGINE_RECORDS_KEY, JSON.stringify(byId)) } catch { /* 存不下:浮窗里少一句小字,主窗口照常 */ }
}

/** 读不到 / 解析不了 = 不知道:保留手上的,不当成「全都装上了」清空。 */
function hydrate(): void {
  let v: unknown
  try {
    const raw = localStorage.getItem(ADDON_ENGINE_RECORDS_KEY)
    if (raw === null) return
    v = JSON.parse(raw)
  } catch { return }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return
  const byId: Record<string, AddonEngineRecord> = {}
  for (const [id, r] of Object.entries(v as Record<string, unknown>)) {
    const o = r as Partial<AddonEngineRecord> | null
    if (o && (o.outcome === 'installed' || o.outcome === 'missing')) byId[id] = o as AddonEngineRecord
  }
  useAddonEngine.setState({ byId })
}

/** 沙箱「安装到我的 Forsion」装了一个拓展(主进程的 extensions-changed 带 addonEngine,主窗口收到、插件重载之后调):
 *  下一次点名前先让引擎重扫,并强制发一次(内容键没变也发)。只有主窗口、开关开着才管。 */
export function addonEngineReinstalled(): void {
  if (!host || !host.isMain() || !host.enabled()) return
  rescanWant++
  force = true
  scheduleAddonEngineSync('change')
}

/** 排一次对齐。'change' = 拓展状态或插件表变了(合并连着的变化);'ready' = 引擎刚启动 / 重连(一定重发);'retry' = 失败后的补发。 */
export function scheduleAddonEngineSync(why: 'change' | 'ready' | 'retry' = 'change'): void {
  if (!host || !host.isMain()) return
  if (!unsubscribe && host.subscribe && host.enabled()) unsubscribe = host.subscribe(() => scheduleAddonEngineSync('change'))
  if (why === 'ready') { gen++; lastOk = null; clearedOff = false; force = true }
  if (why !== 'retry') attempt = 0
  // 合并连着的变化:已经排着的那一次照常跑(最多晚 debounceMs),不一直往后推
  if (debounceTimer && why === 'change') return
  if (debounceTimer) clearTimeout(debounceTimer)
  debounceTimer = setTimeout(() => { debounceTimer = null; enqueue() }, why === 'change' ? debounceMs : 0)
}

function enqueue(): void {
  if (queued) return
  queued = true
  const run = async (): Promise<void> => {
    queued = false
    const forced = force
    force = false
    await syncOnce(forced)
  }
  chain = chain.then(run, run).catch((e) => { console.warn('[addons] 拓展引擎那一半点名失败', e) })
}

function retryLater(): void {
  if (attempt >= retryMax) return
  attempt++
  if (retryTimer) clearTimeout(retryTimer)
  retryTimer = setTimeout(() => { retryTimer = null; scheduleAddonEngineSync('retry') }, retryMs)
}

function setRecords(byId: Record<string, AddonEngineRecord>): void {
  const before = useAddonEngine.getState().byId
  if (JSON.stringify(before) === JSON.stringify(byId)) return
  useAddonEngine.setState({ byId })
  if (host?.enabled()) publish(byId)
}

async function syncOnce(forced: boolean): Promise<void> {
  const h = host
  if (!h || !h.isMain()) return
  if (!h.enabled()) {
    setRecords({})
    if (clearedOff || !h.local()) return
    const t = await h.target()
    if (!t) return
    // 引擎支持点名、且名单里还留着上次的:发一次空名单清掉,之后不再发
    const probe = await h.call(t)
    if (probe.kind === 'unreachable') return
    clearedOff = true
    if (probe.kind === 'ok' && probe.report.nominated.length) {
      const put = await h.call(t, [])
      if (put.kind !== 'ok') clearedOff = false
      else h.changed?.()
    }
    return
  }
  if (!h.ready()) return
  const g = gen
  const plan = planAddonEngines(h.candidates())
  if (!h.local()) { setRecords(addonEngineRecords(plan, { kind: 'not-local' })); lastOk = null; return }
  if (!forced && lastOk === plan.key) return
  const t = await h.target()
  if (g !== gen) return
  if (!t) { lastOk = null; setRecords(addonEngineRecords(plan, { kind: 'unreachable', error: 'engine not ready' })); retryLater(); return }
  const probe = await h.call(t)
  if (g !== gen) return
  if (probe.kind !== 'ok') {
    lastOk = null
    setRecords(addonEngineRecords(plan, probe))
    if (probe.kind === 'unreachable') retryLater()
    return
  }
  // 等引擎这段时间插件清单重读了、还没读完:这次不发(不拿残缺的清单撤掉在跑的),强制标记留给下一次
  if (!h.ready()) { if (forced) force = true; return }
  // 刚从沙箱装了拓展:先让引擎按磁盘重扫(点着名的那份换上新代码,换不了就标需重启),再发名单拿回报
  if (rescanDone < rescanWant && h.rescan) {
    const want = rescanWant
    const scanned = await h.rescan(t).catch(() => false)
    if (g !== gen) return
    // 没扫成:不留上一次「装好了」的记录(那是旧代码的),照「引擎没答上」记,跟着重试
    if (!scanned) { lastOk = null; force = true; setRecords(addonEngineRecords(plan, { kind: 'unreachable', error: 'the engine did not reload the add-on code' })); retryLater(); return }
    rescanDone = Math.max(rescanDone, want)
    // 扫的工夫插件清单重读了、还没读完:同上,这次不发
    if (!h.ready()) { force = true; return }
  }
  // 排队期间状态又变了:按此刻的发(名单整份替换,晚到的那一份就是对的)
  const now = planAddonEngines(h.candidates())
  const put = await h.call(t, now.addons)
  // 发的时候引擎重启了:这份回报说的是旧引擎,作废(就绪边沿那一轮会强制重发)
  if (g !== gen) return
  if (put.kind !== 'ok') {
    lastOk = null
    // PUT 没成功:不当成已经装上;按现成的重试节奏补
    setRecords(addonEngineRecords(now, put))
    retryLater()
    return
  }
  lastOk = now.key
  attempt = 0
  setRecords(addonEngineRecords(now, put))
  h.changed?.()
}

/** 只给测试用。 */
export function resetAddonEngineForTest(opts?: { retryMs?: number; retryMax?: number; debounceMs?: number }): void {
  if (debounceTimer) clearTimeout(debounceTimer)
  if (retryTimer) clearTimeout(retryTimer)
  debounceTimer = null
  retryTimer = null
  unsubscribe?.()
  unsubscribe = null
  offStorage?.()
  offStorage = null
  host = null
  gen = 0
  lastOk = null
  clearedOff = false
  chain = Promise.resolve()
  queued = false
  force = false
  rescanWant = 0
  rescanDone = 0
  attempt = 0
  retryMs = opts?.retryMs ?? 30_000
  retryMax = opts?.retryMax ?? 3
  debounceMs = opts?.debounceMs ?? DEBOUNCE_MS
  useAddonEngine.setState({ byId: {} })
}

/** 只给测试用:等串行链上排着的都跑完。 */
export function addonEngineIdleForTest(): Promise<void> {
  return chain
}
