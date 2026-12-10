/**
 * 「数据格式变了 · 等你确认」(插件拓展第 2 期第 2 步,2026-12-08;方案 4.5 状态表那一行)。
 *
 * 判什么:拓展上一次被放行读原插件那份 JSON(`ctx.base.data.read()`)时读过的字段(data.ts 记的「路径 + 类型」),
 * 对着原插件**现在**磁盘上的那份 JSON 看 —— 只在正面看到不一样时才判「变了」,看不出来的一律当「不知道」、不暂停。
 * 判了之后只停这个拓展的 `data.read()`(报 `addon-data-denied` / reason `data-changed`,不当空),它别的挂接照跑;
 * 用户在设置里点「仍然启用」才放行。数据文件夹(`storage`)和库里的文件(`files`)不停:字段记录只覆盖 JSON。
 *
 * 比的是哪一版(⚠️ 不是「上次体检」那份 checked.v1):基线 = **上一次放行读数据时原插件的版本**(`allowed`)。
 * 原插件此刻的版本 = allowed → 不判(「版本没变不判」;退回到放行过的那一版判定自然消失)。≠ allowed 才比;比出来一样(或没什么可比)
 * 才把 allowed 推到这一版,比出变化时 allowed 不动 —— 所以没确认就重启照样暂停;1.0→1.1(变了)→1.2 仍拿 1.0 读过的字段比;
 * 用户确认了 1.1 → allowed = 1.1,再换到 1.2 重判。checked.v1 只记在跑时的样子、开发副本不写,当不了这件事的基线。
 *
 * 字段比对的规则(`compareDataShape`,纯函数;每一支 dataCheck.test.ts 钉住):
 *   字段现在还在:    类型集合和记过的有交集 → 一样;没有交集 → 变了(类型变了)。`null` 不算类型证据(两边去掉 null 再比,
 *                    有一边只剩 null 就不比:值清空 / 头一回赋值不是格式变)。数组下标并成 `[]`,同一路径各元素的类型取并集。
 *   字段现在不在:    只在「父对象还在(按对象出现过)、这个键名像字段名、不在数组里、拓展没枚举过父对象、没探过这个键」时判「没了」。
 *                    父对象自己没了 / 换了类型 → 由父那一条判,子这一条不另算。路径经过空数组(`x[]` 不在)→ 不知道。
 *                    数组元素里的字段没了不判(元素里的可选字段常常只是这批数据里没有)。键名带数字、点、斜杠、空格 / 太长 → 像数据
 *                    (卡片 id、日期、文件名)不像字段名 → 不判。拓展 `Object.keys` / `for…in` / 展开过的对象(记作 `<路径>{}`)、
 *                    用 `in` / hasOwnProperty 探过的键(记作 `<路径>?`)→ 它本来就按「可能没有」写的 → 不判。
 *   看不出来的:      文件还没生成(没存过)、读不了、解析不了、拓展在 allowed 那一版没读过任何字段、字段记录读失败、JSON 太大(节点数封顶)
 *                    → 不知道,不暂停。
 *
 * 推基线时带过去的形状(`shape`)= 这次看到的 ∪ 基线里这次没比到的(含枚举 / 探过的标记;判出变化的那几条不带):拓展在新的这一版
 * 不再读数据时,下一次换版照样拿得到上一版的证据。同一版判过「变了」、用户还没确认 → 就按那次判定停,不再重比(探测和读的那一刻
 * 同一条规则,晚回来的旧探测放不开它)。
 *
 * 落盘(只记名字和类型,不记值):
 *   `forsion.pluginAddons.data.v1.<拓展运行身份>`    AddonDataBaseline:allowed、确认时看到的形状、等你确认的那次判定。**只主窗写**
 *                                                     (data.read 那一刻和主窗体检的探测都在主窗写;别的窗口只读着判)。
 *   `forsion.pluginAddons.dataOk.v1.<拓展运行身份>`  AddonDataConfirmations:用户点「仍然启用」的那几版(按「拓展 + 原插件版本」记,
 *                                                     留 3 版)。用户动作,**哪个窗口点的哪个窗口写**(设置浮窗)。
 * 读失败 = 不知道:基线读不出来 → 不判、不写(不暂停);确认记录读不出来 → 当没确认过(判了变化就保持暂停);点「仍然启用」时
 * 原文读不出来 → 先原样另存到 `<key>.unreadable.<时间>` 再写,另存不成就不写(不覆盖坏数据)。沙箱里两份都只记内存(surface.ts 那一对)。
 */
import { getRaw, readAddonRecord, setRaw, type AddonRecordRead } from './surface'

/** 基线与判定(只主窗写)。 */
export const ADDON_DATA_PREFIX = 'forsion.pluginAddons.data.v1.'
/** 用户点过「仍然启用」的那几版(任何窗口写)。 */
export const ADDON_DATA_OK_PREFIX = 'forsion.pluginAddons.dataOk.v1.'
/** 判定里最多列几条变化(给设置页和 Tangu 看)。 */
export const ADDON_DATA_CHANGES_CAP = 20
/** 「确认时看到的形状」最多记几条路径。 */
export const ADDON_DATA_SHAPE_CAP = 500
/** 比对时最多走多少个节点(再多当「不知道」)。 */
export const ADDON_DATA_NODE_CAP = 200_000
/** 确认记录留几版。 */
export const ADDON_DATA_OK_VERSIONS = 3

export type AddonDataType = 'string' | 'number' | 'boolean' | 'null' | 'object' | 'array'

/** 一条变化:`now` = 现在的类型(`|` 连)或 'missing'。 */
export interface AddonDataChange { path: string; was: string; now: string }

export type AddonDataVerdict =
  | { kind: 'changed'; changed: AddonDataChange[]; seen: Record<string, string> }
  | { kind: 'same'; seen: Record<string, string> }
  | { kind: 'unknown'; why: 'no-fields' | 'nothing-comparable' | 'too-big' }

/** `forsion.pluginAddons.data.v1.<拓展>` 的整份。 */
export interface AddonDataBaseline {
  v: 1
  /** 原插件的运行身份。 */
  base: string
  /** 上一次放行读数据时原插件的版本(比出来一样 / 没什么可比 / 用户确认,才推到当时那一版)。 */
  allowed: string
  /** 放行那一刻看到的形状(路径 → 类型):只对 `version === allowed` 那一版算基线,和那一版读过的字段并起来比。 */
  shape?: { version: string; fields: Record<string, string>; drop?: string[] }
  /** 等你确认的那次判定(`to` = 判出变化时原插件的版本;原插件已经不在这一版了就不算)。 */
  pending?: { to: string; at: number; changed: AddonDataChange[]; seen: Record<string, string> }
  at: number
}

/** `forsion.pluginAddons.dataOk.v1.<拓展>` 的整份。 */
export interface AddonDataConfirmations {
  v: 1
  base: string
  /** 原插件版本 → 点「仍然启用」的时间。 */
  versions: Record<string, { at: number }>
}

// ── 形状比对(纯函数) ──────────────────────────────────────────────────────────────

const typeOf = (v: unknown): AddonDataType =>
  v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v === 'object' ? 'object'
    : typeof v === 'number' ? 'number' : typeof v === 'boolean' ? 'boolean' : 'string'

/** 拓展枚举过的对象(data.ts 的视图记成 `<路径>{}`)、探过的键(`<路径>?`):标记,不是字段。 */
export const ENUMERATED_SUFFIX = '{}'
export const PROBED_SUFFIX = '?'
const isMarker = (path: string): boolean => path.endsWith(ENUMERATED_SUFFIX) || path.endsWith(PROBED_SUFFIX)

/** 像字段名(不像卡片 id、日期、文件名这类数据):只有字母、下划线、$,不超过 40 个字。 */
const FIELD_LIKE = /^[A-Za-z_$]{1,40}$/

/** JSON 里每条路径出现过的类型(和 data.ts 记字段的拼法相同:`$`、`.键`、`[]`)。节点太多 → null。 */
function observe(json: unknown): Map<string, Set<AddonDataType>> | null {
  const out = new Map<string, Set<AddonDataType>>()
  const stack: [unknown, string][] = [[json, '$']]
  let n = 0
  while (stack.length) {
    const [v, path] = stack.pop()!
    if (++n > ADDON_DATA_NODE_CAP) return null
    const t = typeOf(v)
    let set = out.get(path)
    if (!set) out.set(path, (set = new Set()))
    set.add(t)
    if (t === 'array') for (const x of v as unknown[]) stack.push([x, `${path}[]`])
    else if (t === 'object') for (const k of Object.keys(v as object)) stack.push([(v as Record<string, unknown>)[k], `${path}.${k}`])
  }
  return out
}

const withoutNull = (types: readonly string[]): string[] => types.filter((t) => t !== 'null')

/** 同一路径的两份类型并起来(`|` 连、排序;两边都没有 → 另一边)。字段记录、基线、几个窗口的记录合并都走它。 */
export function unionTypes(a: string | undefined, b: string | undefined): string {
  if (a === undefined) return b ?? ''
  if (b === undefined || a === b) return a
  return [...new Set([...a.split('|'), ...b.split('|')])].filter(Boolean).sort().join('|')
}

/** 推基线时带过去的形状:这次看到的(`seen`)优先,再补上基线里这次没比到的那几条(含枚举 / 探过的标记)——
 *  拓展在新的这一版不再读数据时,下一次换版照样拿得到上一版的证据,不会把「它按可能没有写的」误判成没了。
 *  `drop` = 这次判出变化的路径(旧类型作废,不带)。最多 ADDON_DATA_SHAPE_CAP 条。 */
function carryShape(fields: Readonly<Record<string, string>>, seen: Readonly<Record<string, string>>, drop: readonly string[] = []): Record<string, string> {
  const out: Record<string, string> = {}
  let n = 0
  const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k)
  for (const [p, t] of Object.entries(seen)) {
    if (n >= ADDON_DATA_SHAPE_CAP) break
    // 判出变化的用这次看到的;没变的和旧证据并起来(这次只看到 null 时不丢掉以前的「数字」,下一版换成文字照样判得出)
    out[p] = drop.includes(p) || !own(fields, p) ? t : unionTypes(fields[p], t)
    n++
  }
  for (const [p, t] of Object.entries(fields)) {
    if (n >= ADDON_DATA_SHAPE_CAP) break
    if (Object.prototype.hasOwnProperty.call(out, p) || drop.includes(p)) continue
    out[p] = t
    n++
  }
  return out
}

/**
 * 拓展在基线那一版读过的字段(`fields`:路径 → 类型,`|` 连)对着现在这份 JSON 比(规则见文件头)。
 * `fields` 里没有一条真字段 → 'no-fields'(拓展那一版什么都没读过);有字段但一条都判不了 → 'nothing-comparable'。
 */
export function compareDataShape(fields: Readonly<Record<string, string>>, json: unknown): AddonDataVerdict {
  const entries = Object.entries(fields).filter(([p, t]) => typeof t === 'string' && !isMarker(p))
  if (!entries.length) return { kind: 'unknown', why: 'no-fields' }
  const obs = observe(json)
  if (!obs) return { kind: 'unknown', why: 'too-big' }
  const marked = new Set(Object.keys(fields).filter(isMarker))
  const changed: AddonDataChange[] = []
  const seen: Record<string, string> = {}
  let compared = 0
  for (const [path, was] of entries) {
    const now = obs.get(path)
    if (now) {
      const nowStr = [...now].sort().join('|')
      if (Object.keys(seen).length < ADDON_DATA_SHAPE_CAP) seen[path] = nowStr
      const a = withoutNull(was.split('|')), b = withoutNull([...now])
      if (!a.length || !b.length) continue
      compared++
      if (!b.some((t) => a.includes(t))) changed.push({ path, was, now: nowStr })
      continue
    }
    // 现在不在:只在把握大的时候判「没了」(见文件头)
    if (path === '$' || path.endsWith('[]') || path.includes('[]')) continue
    const dot = path.lastIndexOf('.')
    if (dot < 1) continue
    const parent = path.slice(0, dot), key = path.slice(dot + 1)
    if (!FIELD_LIKE.test(key) || marked.has(`${parent}${ENUMERATED_SUFFIX}`) || marked.has(`${path}${PROBED_SUFFIX}`)) continue
    if (!obs.get(parent)?.has('object')) continue // 父对象自己没了 / 换了类型:由父那一条判
    compared++
    changed.push({ path, was, now: 'missing' })
  }
  if (changed.length) return { kind: 'changed', changed, seen } // 全部变化(推基线时整份剔除);记进判定 / 给人看时才截到 ADDON_DATA_CHANGES_CAP
  return compared ? { kind: 'same', seen } : { kind: 'unknown', why: 'nothing-comparable' }
}

// ── 两份记录 ────────────────────────────────────────────────────────────────────

const isStr = (x: unknown): x is string => typeof x === 'string'
const isTime = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x)
const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)
const strMap = (x: unknown): x is Record<string, string> => isObj(x) && Object.values(x).every(isStr)
const dict = <T>(from?: Record<string, T>): Record<string, T> => {
  const out = Object.create(null) as Record<string, T>
  if (from) for (const k of Object.keys(from)) out[k] = from[k]
  return out
}
const isChange = (x: unknown): x is AddonDataChange => isObj(x) && isStr(x.path) && isStr(x.was) && isStr(x.now)

/** 只认整份都对得上形状的(哪一条不对就整份当读不出来);认不得的字段原样留着。 */
function parseBaseline(v: unknown): AddonDataBaseline | null {
  if (!isObj(v) || v.v !== 1 || !isStr(v.base) || !isStr(v.allowed) || !v.allowed || !isTime(v.at)) return null
  const out: AddonDataBaseline = { ...v, v: 1, base: v.base, allowed: v.allowed, at: v.at }
  if (v.shape !== undefined) {
    const s = v.shape
    if (!isObj(s) || !isStr(s.version) || !strMap(s.fields) || (s.drop !== undefined && !(Array.isArray(s.drop) && s.drop.every(isStr)))) return null
    out.shape = { version: s.version, fields: dict(s.fields), ...(Array.isArray(s.drop) && s.drop.length ? { drop: [...s.drop as string[]] } : {}) }
  }
  if (v.pending !== undefined) {
    const p = v.pending
    if (!isObj(p) || !isStr(p.to) || !isTime(p.at) || !Array.isArray(p.changed) || !p.changed.every(isChange) || !strMap(p.seen)) return null
    out.pending = { to: p.to, at: p.at, changed: p.changed.map((c) => ({ path: c.path, was: c.was, now: c.now })), seen: dict(p.seen) }
  } else delete out.pending
  return out
}

function parseConfirmations(v: unknown): AddonDataConfirmations | null {
  if (!isObj(v) || v.v !== 1 || !isStr(v.base) || !isObj(v.versions)) return null
  const versions = dict<{ at: number }>()
  for (const [ver, x] of Object.entries(v.versions)) {
    if (!isObj(x) || !isTime(x.at)) return null
    versions[ver] = { at: x.at }
  }
  return { ...v, v: 1, base: v.base, versions }
}

export function addonDataBaseline(addonId: string): AddonRecordRead<AddonDataBaseline> {
  return readAddonRecord(`${ADDON_DATA_PREFIX}${addonId}`, parseBaseline)
}

export function addonDataConfirmations(addonId: string): AddonRecordRead<AddonDataConfirmations> {
  return readAddonRecord(`${ADDON_DATA_OK_PREFIX}${addonId}`, parseConfirmations)
}

/** 用户点过这一版的「仍然启用」吗。记录读不出来 = 没点过(保持暂停)。 */
function confirmed(addonId: string, baseId: string, version: string): boolean {
  const r = addonDataConfirmations(addonId)
  return r.kind === 'ok' && r.value.base === baseId && Object.prototype.hasOwnProperty.call(r.value.versions, version)
}

// ── 变化通知(control.ts 订阅:重算状态、主窗重新体检) ─────────────────────────────

const listeners = new Set<(addonId: string) => void>()
export function onAddonDataJudged(fn: (addonId: string) => void): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}
function judged(addonId: string): void {
  for (const l of [...listeners]) {
    try { l(addonId) } catch (e) { console.error('[amadeus] add-on data listener failed', e) }
  }
}

// ── 判:读的那一刻(data.ts)和主窗体检的探测(control.ts)走同一个函数 ─────────────────

/** 此刻这个拓展读原插件 JSON 的那几条停着吗(只看记录:主窗判过的「等你确认」、用户点没点「仍然启用」)。
 *  设置页、整体状态读它;读不出来 / 没判过 = 没停。 */
export function addonDataPaused(addonId: string, base: { id: string; version: string }): { paused: false } | { paused: true; changed: AddonDataChange[]; allowed: string } {
  if (!base.version) return { paused: false }
  const r = addonDataBaseline(addonId)
  if (r.kind !== 'ok') return { paused: false }
  const b = r.value
  if (b.base !== base.id || b.allowed === base.version || b.pending?.to !== base.version) return { paused: false }
  if (confirmed(addonId, base.id, base.version)) return { paused: false }
  return { paused: true, changed: b.pending.changed, allowed: b.allowed }
}

/** 基线那一版的字段:那一版读过的(`fieldsAt`)∪ 放行那一刻看到的形状。`fieldsAt` 回 'unknown' = 字段记录读不出来。 */
function baselineFields(b: AddonDataBaseline, fieldsAt: (version: string) => Readonly<Record<string, string>> | 'unknown'): Record<string, string> | 'unknown' {
  const read = fieldsAt(b.allowed)
  if (read === 'unknown') return 'unknown'
  const mine = b.shape?.version === b.allowed ? b.shape : undefined
  const out: Record<string, string> = { ...(mine ? mine.fields : {}) }
  const drop = new Set(mine?.drop ?? [])
  for (const [p, t] of Object.entries(read)) {
    if (drop.has(p)) continue // 那一版以前去过时读的、放行那一刻的数据已经对不上的:不算证据
    out[p] = unionTypes(Object.prototype.hasOwnProperty.call(out, p) ? out[p] : undefined, t)
  }
  return out
}

export interface AddonDataJudgeInput {
  addonId: string
  base: { id: string; version: string }
  /** 刚读到的那份 JSON;`undefined` = 这次没读(体检收到「仍然启用」时只处理确认那一支)。 */
  json?: unknown
  /** 拓展某一版读过的字段(路径 → 类型)。读不出来回 'unknown'。 */
  fieldsAt(version: string): Readonly<Record<string, string>> | 'unknown'
  /** 能不能写基线(只主窗写)。 */
  write: boolean
  now?: number
}

export type AddonDataJudgement = { paused: false; verdict?: AddonDataVerdict } | { paused: true; changed: AddonDataChange[] }

/**
 * 判这一次读能不能放行(见文件头)。`write` 时顺手推基线 / 记下等你确认的判定(只在内容真变了才写);不写的窗口只判不记。
 *  · 基线读不出来 → 放行,不写。没有基线 / 换了原插件 → 放行,(写的窗口)以这一版为起点。
 *  · 这一版就是 allowed → 放行。用户点过这一版的「仍然启用」→ 放行,(写的窗口)把 allowed 推到这一版、记下当时看到的形状。
 *  · 比:一样 → 放行、推基线(形状记成这次看到的);'no-fields' → 放行、推基线(没什么可比的旧版留着也永远比不了);
 *    别的「不知道」→ 放行、不推(下次再比);变了 → 停,记下判定(allowed 不动)。
 */
export function judgeAddonData(input: AddonDataJudgeInput): AddonDataJudgement {
  const { addonId, base } = input
  if (!base.version) return { paused: false }
  const key = `${ADDON_DATA_PREFIX}${addonId}`
  const r = addonDataBaseline(addonId)
  if (r.kind === 'unknown') return { paused: false }
  const now = input.now ?? Date.now()
  const save = (next: AddonDataBaseline): void => {
    if (!input.write) return
    if (r.kind === 'ok' && JSON.stringify(r.value) === JSON.stringify(next)) return
    if (setRaw(key, JSON.stringify(next))) judged(addonId)
  }
  /** 推基线到这一版。拿得到这次的 JSON 时,把「这一版以前去过时读过、和放行这一刻的数据对不上」的字段记进 drop:
   *  原插件退回到以前的版本时,那一版的字段记录还是当年那份数据上读的(比如新版已经把数据迁走了),不能拿来当基线。 */
  const advance = (shape?: Record<string, string>): void => {
    let drop: string[] = []
    if (input.json !== undefined) {
      const prior = input.fieldsAt(base.version)
      if (prior !== 'unknown') { const v = compareDataShape(prior, input.json); if (v.kind === 'changed') drop = v.changed.map((c) => c.path) }
    }
    const fields = shape && Object.keys(shape).length ? shape : undefined
    save({
      ...(r.kind === 'ok' ? r.value : {}), v: 1, base: base.id, allowed: base.version,
      ...(fields || drop.length ? { shape: { version: base.version, fields: fields ?? {}, ...(drop.length ? { drop } : {}) } } : { shape: undefined }),
      pending: undefined, at: r.kind === 'ok' && r.value.allowed === base.version ? r.value.at : now,
    })
  }
  if (r.kind === 'none' || r.value.base !== base.id) {
    if (input.json !== undefined || r.kind === 'ok') advance() // 换了原插件:从这一版重新起
    return { paused: false }
  }
  const b = r.value
  if (b.allowed === base.version) {
    if (b.pending) save({ ...b, pending: undefined }) // 退回到放行过的那一版:判定作废
    return { paused: false }
  }
  if (confirmed(addonId, base.id, base.version)) {
    advance(b.pending?.to === base.version ? b.pending.seen : undefined)
    return { paused: false }
  }
  // 这一版已经判过「变了」、用户还没确认:就按那次判定停(和 addonDataPaused、设置页同一条规则),不再比 ——
  // 不让字段记录读失败、或晚回来的一次旧探测把它悄悄放开(Codex 评审 12-08)
  if (b.pending?.to === base.version) return { paused: true, changed: b.pending.changed }
  if (input.json === undefined) return { paused: false }
  const fields = baselineFields(b, input.fieldsAt)
  if (fields === 'unknown') return { paused: false }
  const verdict = compareDataShape(fields, input.json)
  if (verdict.kind === 'same') { advance(carryShape(fields, verdict.seen)); return { paused: false, verdict } }
  if (verdict.kind === 'unknown') {
    if (verdict.why === 'no-fields') advance()
    return { paused: false, verdict }
  }
  const seen = carryShape(fields, verdict.seen, verdict.changed.map((c) => c.path))
  const changed = verdict.changed.slice(0, ADDON_DATA_CHANGES_CAP)
  save({ ...b, pending: { to: base.version, at: now, changed, seen } })
  return { paused: true, changed }
}

/**
 * 「仍然启用」:记下用户放行了这个拓展在原插件这一版上读数据(按「拓展 + 原插件版本」,留最近 3 版)。用户动作,哪个窗口点的哪个窗口写;
 * 主窗收到 storage 事件后体检把基线推到这一版。原文读不出来 → 先原样另存再写;另存不成 / 存储用不了 / 写不进去 → 回 false(保持暂停)。
 */
export function confirmAddonData(addonId: string, base: { id: string; version: string }, now = Date.now()): boolean {
  if (!base.version) return false
  const key = `${ADDON_DATA_OK_PREFIX}${addonId}`
  const raw = getRaw(key)
  if (raw === undefined) return false
  let cur: AddonDataConfirmations | null = null
  if (raw !== null) {
    try { cur = parseConfirmations(JSON.parse(raw)) } catch { cur = null }
    if (!cur && !setRaw(`${key}.unreadable.${now}`, raw)) {
      console.warn(`[amadeus] ${key} is unreadable and could not be backed up; left as it is`)
      return false
    }
  }
  const next: AddonDataConfirmations = cur && cur.base === base.id ? cur : { v: 1, base: base.id, versions: dict() }
  next.versions[base.version] = { at: now }
  const keep = Object.entries(next.versions).sort((a, b) => a[1].at - b[1].at).slice(-ADDON_DATA_OK_VERSIONS)
  next.versions = dict(Object.fromEntries(keep))
  if (!setRaw(key, JSON.stringify(next))) return false
  judged(addonId)
  return true
}
