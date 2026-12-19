/**
 * 升级体检补上引擎那一半(插件二次拓展第 5 期第 6 步):原插件这一版的引擎工具名从哪来、拓展声明用到的工具在不在。
 *
 * 开关和点名是宿主的策略,不是安全边界,和现有的装插件、开关插件接口同级。
 *
 * - 只在本次启动「拓展的工具和技能」开着(engineHalf 的宿主 enabled)、引擎在本机时问;关着什么都不问、不记、不说。
 * - 工具名只有运行期来源:引擎 `GET /agent/plugins` 里原插件包内每个引擎插件(`bundle.enginePlugins`)那一行的 `tools`。
 *   读失败 ≠ 工具没了:引擎没答、回的不是列表、包清单读不出来(没有 bundle)、某个引擎插件不在列表里 / 关着 / 没在跑 /
 *   要重启(老实例还在跑,报的是旧名字)/ 等前置 / 上次出错 / 还在收尾 —— 一律「不知道」,不记、不说「受影响」。
 * - 引擎把同名工具从插件名下剔掉(和核心或别的插件撞名):不在原插件名下 ≠ 没了。所以「没了」还要引擎此刻的全部工具
 *   (`GET /agent/tools`)里也找不到声明的名字(含商店别名);全部工具读不到 = 不知道。作者没声明 `extends[].uses.tools` = 不推断。
 * - 商店装的包,引擎给工具起别名(`market_<原名前 16 位>_<sha256(引擎插件 id + ':' + 原名) 前 32 位>`,tangu-agent
 *   plugins/bootstrap.ts makeContext):作者写的是原名,按包里每个引擎插件 id 都算一遍别名再比。
 * - 只报,不停:结论只进同一次启动的汇总信(control.ts),不改拓展状态、不撤点名。
 */
import type { PluginInfo } from '../../../services/backendService'

/** 原插件这一版的引擎工具表:'ok' = 全的(可以拿来判「没了」);'unknown' = 不知道(带原因,只给日志和测试看)。 */
export type AddonBaseTools = { kind: 'ok'; tools: string[]; all?: string[] } | { kind: 'unknown'; why: string }

/** 引擎插件列表(读不出来 = null)× 原插件包里的引擎插件 id(包清单读不出来 = undefined)→ 这一版的工具表。 */
/** `all` = 引擎此刻的全部工具名(GET /agent/tools;不给 = 不用它判,只给快照用;null = 读不到 = 不知道)。 */
export function addonBaseToolsOf(list: readonly PluginInfo[] | null, enginePlugins: readonly string[] | undefined, all?: readonly string[] | null): AddonBaseTools {
  if (!list) return { kind: 'unknown', why: 'engine-unread' }
  if (!enginePlugins) return { kind: 'unknown', why: 'bundle-unread' }
  if (all === null) return { kind: 'unknown', why: 'tools-unread' }
  const tools = new Set<string>()
  for (const id of enginePlugins) {
    const rows = list.filter((p) => p?.id === id)
    if (!rows.length) return { kind: 'unknown', why: `not-listed:${id}` }
    if (rows.length > 1) return { kind: 'unknown', why: `duplicate:${id}` }
    const row = rows[0]
    // 回包按字面认:开关、在跑都得是真的 true;工具名单得是字符串数组(畸形回包 ≠ 「没有工具」)
    if (row.enabled !== true || row.active !== true) return { kind: 'unknown', why: `not-running:${id}` }
    if (row.needsRestart || row.waitingFor?.length || row.lastError || row.settling) return { kind: 'unknown', why: `not-settled:${id}` }
    if (row.tools !== undefined && (!Array.isArray(row.tools) || !row.tools.every((t) => typeof t === 'string' && t))) return { kind: 'unknown', why: `bad-tools:${id}` }
    for (const t of row.tools ?? []) tools.add(t)
  }
  return { kind: 'ok', tools: [...tools].sort(), ...(all ? { all: [...new Set(all)].sort() } : {}) }
}

async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('')
}

/** 引擎给商店包的工具起的别名(同 tangu-agent plugins/bootstrap.ts makeContext 的 marketScoped)。 */
export async function marketToolAlias(engineId: string, name: string): Promise<string> {
  return `market_${name.slice(0, 16)}_${(await sha256Hex(`${engineId}:${name}`)).slice(0, 32)}`
}

/** 声明的每个工具名 → 它在引擎名单里可能叫什么(原名,和包里每个引擎插件给它起的商店别名)。 */
export async function addonToolCandidates(declared: readonly string[], enginePlugins: readonly string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>()
  for (const name of declared) out.set(name, [name, ...(await Promise.all(enginePlugins.map((e) => marketToolAlias(e, name))))])
  return out
}

/** 拓展声明用到的原插件工具,这一版里在不在。 */
export type AddonToolUses =
  | { kind: 'ok' }
  /** 这几个(作者写的原名)在这一版的工具表里一个都对不上:更新通知里点名。 */
  | { kind: 'missing'; tools: string[] }
  /** 工具表不知道(见文件头):不说。 */
  | { kind: 'unknown' }
  /** 作者没声明:不推断。 */
  | { kind: 'undeclared' }

/** 纯函数:declared = extends[].uses.tools;candidates = addonToolCandidates 的结果(没给的名字只按原名比)。 */
export function addonToolUses(declared: readonly string[] | undefined, base: AddonBaseTools | undefined, candidates?: ReadonlyMap<string, readonly string[]>): AddonToolUses {
  if (!declared?.length) return { kind: 'undeclared' }
  if (!base || base.kind !== 'ok') return { kind: 'unknown' }
  // 原插件名下 + 引擎此刻的全部工具:撞名被剔出名下的仍算在
  const have = new Set([...base.tools, ...(base.all ?? [])])
  const missing = declared.filter((name) => !(candidates?.get(name) ?? [name]).some((n) => have.has(n)))
  return missing.length ? { kind: 'missing', tools: missing } : { kind: 'ok' }
}

// ── 主窗里的探测(体检时排;结果按原插件存着,体检和汇总信读) ──────────────────────────────

/** 探测要的那几样(engineHalf 的宿主那一面 + 引擎插件列表)。没接 = 开关关着:什么都不问。 */
export interface AddonBaseToolsDeps {
  /** 本次启动「拓展的工具和技能」开着(且插件拓展开着)、这是主窗。 */
  on(): boolean
  /** 本机引擎;等不到 / 不在本机 = null。 */
  target(): Promise<import('../../../services/engine/targets').EngineTarget | null>
  list(t: import('../../../services/engine/targets').EngineTarget): Promise<PluginInfo[] | null>
  /** 引擎此刻的全部工具名;读不到 = null。 */
  tools(t: import('../../../services/engine/targets').EngineTarget): Promise<string[] | null>
}

/** 一个原插件要问的:签名(版本 + 包里的引擎插件 + 声明的名字,变了就重问)。 */
export interface AddonBaseToolsWant {
  baseId: string
  sig: string
  /** 包清单里的引擎插件 id;undefined = 包清单读不出来。 */
  enginePlugins: readonly string[] | undefined
  /** 叠在它上面的拓展声明用到的工具名(并集)。 */
  declared: readonly string[]
}

interface Entry { sig: string; read: AddonBaseTools; candidates: Map<string, string[]>; tries: number; misses: number; at: number }
/** 不知道时最多问几次(引擎那一半比桌面那一半晚起来;之后汇总信到上限照「不知道」写)。 */
export const ADDON_BASE_TOOLS_TRIES = 6
/** 引擎还没连上(没答)时最多再问几次:不算进上面的次数(引擎比桌面晚起来很常见),只防一直问下去。 */
export const ADDON_BASE_TOOLS_MISSES = 24
/** 不知道时隔多久再问。 */
let addonBaseToolsRetryMs = 5_000
const cache = new Map<string, Entry>()
let deps: AddonBaseToolsDeps | null = null
let inflight = false
let retryTimer: ReturnType<typeof setTimeout> | null = null

export function attachAddonBaseToolsDeps(d: AddonBaseToolsDeps | null): void { deps = d }

/** 这一版此刻记下的结果(签名对得上才算)。 */
export function addonBaseToolsFor(baseId: string, sig: string): { read: AddonBaseTools; candidates: ReadonlyMap<string, readonly string[]> } | undefined {
  const e = cache.get(baseId)
  return e && e.sig === sig ? e : undefined
}

/** 还在等结论的(没问过,或不知道、还能再问)。开关关着 = 不等。 */
export function addonBaseToolsPending(wants: readonly AddonBaseToolsWant[]): boolean {
  if (!deps?.on()) return false
  return wants.some((w) => {
    const e = cache.get(w.baseId)
    return !e || e.sig !== w.sig || retryable(e)
  })
}

/** 不知道、还能再问:引擎答了但不全的问满 ADDON_BASE_TOOLS_TRIES 次为止;引擎没答的另数,问满 ADDON_BASE_TOOLS_MISSES 次为止。 */
const retryable = (e: Entry): boolean => e.read.kind !== 'ok' && e.tries < ADDON_BASE_TOOLS_TRIES && e.misses < ADDON_BASE_TOOLS_MISSES

/** 问一轮(同一时刻只有一轮在飞)。问完、或该再问的时候调 `after`(体检再跑一次)。 */
export function probeAddonBaseTools(wants: readonly AddonBaseToolsWant[], after: () => void): void {
  const d = deps
  if (!d?.on() || inflight || !wants.length) return
  const now = Date.now()
  const due = wants.filter((w) => {
    const e = cache.get(w.baseId)
    return !e || e.sig !== w.sig || (retryable(e) && now - e.at >= addonBaseToolsRetryMs)
  })
  if (!due.length) {
    // 还有不知道的、没到时候:到点再来
    if (!retryTimer && addonBaseToolsPending(wants)) retryTimer = setTimeout(() => { retryTimer = null; after() }, addonBaseToolsRetryMs)
    return
  }
  inflight = true
  void (async () => {
    let list: PluginInfo[] | null = null
    let all: string[] | null = null
    try {
      const t = await d.target()
      if (t) [list, all] = await Promise.all([d.list(t), d.tools(t)])
    } catch { list = null; all = null }
    for (const w of due) {
      const prev = cache.get(w.baseId)
      let read = addonBaseToolsOf(list, w.enginePlugins, all)
      let candidates = new Map<string, string[]>()
      // 算不出商店别名:不能只按原名比(商店包的工具名都是别名,会全判成没了)→ 不知道
      try { candidates = await addonToolCandidates(w.declared, w.enginePlugins ?? []) } catch { if (w.declared.length && w.enginePlugins?.length) read = { kind: 'unknown', why: 'alias' } }
      const same = prev && prev.sig === w.sig
      // 引擎没答(没连上 / 读失败):不算「问过一次」,另数
      const answered = list !== null
      cache.set(w.baseId, { sig: w.sig, read, candidates, tries: (same ? prev.tries : 0) + (answered ? 1 : 0), misses: (same ? prev.misses : 0) + (answered ? 0 : 1), at: Date.now() })
      if (read.kind !== 'ok') console.warn(`[amadeus] add-on upgrade check: tools of ${w.baseId} unknown (${read.why})`)
    }
  })().finally(() => { inflight = false; after() })
}

/** 只给测试用。 */
export function resetAddonBaseToolsForTest(opts?: { retryMs?: number }): void {
  cache.clear()
  deps = null
  inflight = false
  if (retryTimer) clearTimeout(retryTimer)
  retryTimer = null
  addonBaseToolsRetryMs = opts?.retryMs ?? 5_000
}

/** 只给测试用:等在飞的那一轮问完。 */
export async function addonBaseToolsIdleForTest(): Promise<void> {
  while (inflight) await new Promise((r) => setTimeout(r, 0))
}

/** 开关开着、这是主窗(问引擎、记工具名、在汇总信里说「用到的工具没了」都只在这时)。 */
export function addonBaseToolsOn(): boolean {
  return !!deps?.on()
}
