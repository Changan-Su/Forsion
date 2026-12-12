/**
 * 拓展自带的样例:什么时候跑、结果怎么用(插件拓展第 2 期第 4 步,2026-12-09;方案 4.5 末段、第五节检查第 6 条)。
 * 样例的格式、比对在 shared/addonSamples.ts;在哪儿跑(样例自己的沙箱槽位,排队、不截图、跑完清空)在 electron/addonSamples.ts。
 *
 * 什么时候跑(只有主窗发起;只看带样例的拓展 —— manifest `samples`,而且要有 IPC 桥、拓展不是开发副本、不在沙箱里):
 *   原插件的版本和这个拓展上次体检记下的不同(刚升级 / 刚退回),或者拓展自己换了版(surface.ts 的 checked.v1:同一个原插件,
 *   baseVersion 或 addonVersion 和此刻不同)。新装的拓展(还没体检记录)不跑:没有「上次」可比,装的那一刻就照常启用。
 *   跑过的「拓展版本 @ 原插件版本」这一对记下结果,同一对不再跑(过了的不重跑;跑不起来的也不在每次启动重跑 ——
 *   否则每次启动都先扣着它;拓展或原插件再换版时重跑)。
 *
 * 结果怎么用(先扣着、再启用):要跑的拓展跑完之前不启用(addonHoldReason → 'sample-checking',整体状态「正在核对样例」)。
 *   过了       → 照常启用。
 *   没过       → 「已暂停 · 样例没过」('sample-failed'):设置页那一行写明哪条用例、期望什么、得到什么,带「仍然启用」
 *                (按「拓展版本 @ 原插件版本」记,同 dataOk;退回到过了的那一版自动恢复:那一对的结果是过了,或根本不触发)。
 *   跑不起来   → 不算没过:照常启用,那一行小字「样例没法自动检查:原因」,原因也写进开发日志。原因:沙箱没起来、原插件是开发副本
 *                (不发起,当场算)、整轮超时、样例读不了、找不到装着的原插件 / 版本对不上。
 *
 * 落盘(只记结论,不记返回值原文以外的东西;都是截短的文字):
 *   `forsion.pluginAddons.samples.v1.<拓展运行身份>`    { v: 1, base, results: { "<拓展版本>@<原插件版本>": AddonSampleRun + at } },留最近 6 对。
 *                                                       **只主窗写**(主窗发起、主窗收结果)。
 *   `forsion.pluginAddons.samplesOk.v1.<拓展运行身份>`  { v: 1, base, versions: { "<拓展版本>@<原插件版本>": { at } } },留 3 对。
 *                                                       用户点「仍然启用」,**哪个窗口点的哪个窗口写**。
 * 适配拓展(叠在两个插件上,第 2 期第 5 步):两个原插件当成一个「合起来的原插件」(addonSampleBase):运行身份 `<A>+<B>`、
 *   版本 `<A 的版本> + <B 的版本>`,所以结论按「拓展版本 @ 两个原插件版本」记;任何一边换了版(和那一边上次体检记下的不同)都重跑;
 *   样例沙箱把两个原插件都拷进去(请求带 bases:包名 + 此刻的版本),读数据的结论按原插件各给一项(baseDataBy)。少装一个时不跑
 *   (拓展本来就起不来,是「等它装上」)。
 * 读失败 = 不知道:结果读不出来 → 当没跑过(要跑就再跑一遍;写之前先把原文另存成 `<key>.unreadable.<时间>`,另存不成就不写、只记内存);
 * 放行记录读不出来 → 当没放行(没过的保持暂停)。结果写不进去(存储满)→ 这个窗口记在内存里照样用(别的窗口看不到:
 * 它们会一直「正在核对」到下次启动 —— 只发生在存储写不进去时)。沙箱里两份都只记内存(surface.ts 那一对)。
 */
import { parseAddonSampleRun, type AddonSampleRun, type AddonSampleUnrunnable } from '../../../../../shared/addonSamples'
import type { AmadeusPlugin } from '../types'
import { addonsEnabled } from './flag'
import { addonLastCheckup, getRaw, readAddonRecord, setRaw } from './surface'
import { addonPairKey } from './adapter'

export const ADDON_SAMPLES_PREFIX = 'forsion.pluginAddons.samples.v1.'
export const ADDON_SAMPLES_OK_PREFIX = 'forsion.pluginAddons.samplesOk.v1.'
/** 每个拓展留几对的结果。 */
export const ADDON_SAMPLES_KEEP = 6
/** 每个拓展留几对的「仍然启用」。 */
export const ADDON_SAMPLES_OK_KEEP = 3
/** 渲染层这边最多等一轮多久(主进程自己有 180 秒的整轮超时;这里兜 IPC 一直不回)。主窗这边也一个个发:
 *  轮到它才发、才开始计时(Codex 12-09:排在主进程队里的时间不能算进去,不然排在后面的被当成超时、记成「跑不起来」)。 */
export const ADDON_SAMPLES_CLIENT_MS = 240_000

/** 一对存下来的结果。`grant` = 跑的时候样例沙箱照哪一档读原插件的数据(addonSampleGrantKey;R2 P1-5:用户后来改了选择,这个结果不再作数)。
 *  没有 = 这个修复之前记的 / 换上适配副本时记的:照旧认。 */
export type AddonSampleStored = AddonSampleRun & { at: number; grant?: string }
interface ResultsRecord { v: 1; base: string; results: Record<string, AddonSampleStored> }
interface OkRecord { v: 1; base: string; versions: Record<string, { at: number }> }

/** 一个拓展此刻在样例这件事上的情况(整体状态、设置页、信都读它)。 */
export type AddonSampleView =
  | { kind: 'none' }
  /** `stalled: 'choices'` = 商店拓展,这台设备的读数据选择读了上限那么多次还读不出来:不跑(不拿「不给」凑一次)、照旧扣着,
   *  设置页写「核对不了」,汇总信算「没在跑」;读得出来后接着核对(control.ts;F2 返修第二轮)。 */
  | { kind: 'checking'; stalled?: 'choices' }
  | { kind: 'passed'; cases: number }
  | { kind: 'failed'; run: Extract<AddonSampleRun, { result: 'failed' }>; waived: boolean; baseVersion: string }
  | { kind: 'unrunnable'; reason: AddonSampleUnrunnable | 'base-dev'; detail?: string }

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)
const isTime = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x)
const dict = <T>(src?: Record<string, T>): Record<string, T> => Object.assign(Object.create(null) as Record<string, T>, src ?? {})
const pairKey = (addonVersion: string, baseVersion: string): string => `${addonVersion}@${baseVersion}`

/** 样例这件事里的「原插件」:单原插件的拓展就是那个原插件;适配拓展是两个合起来的那一份(parts = 两个原插件和各自的包名)。 */
export type AddonSampleBase = Pick<AmadeusPlugin, 'id' | 'version' | 'dev'> & { parts?: readonly { plugin: AmadeusPlugin; packageId: string }[] }

/** 适配拓展的两个原插件合起来(两个都装着才有;顺序同 extends)。单原插件 → 那个原插件本身。 */
export function addonSampleBase(bases: readonly { plugin: AmadeusPlugin; packageId: string }[]): AddonSampleBase | undefined {
  if (!bases.length) return undefined
  if (bases.length === 1) return bases[0].plugin
  return {
    id: bases.map((b) => b.plugin.id).join('+'),
    version: bases.every((b) => b.plugin.version) ? bases.map((b) => b.plugin.version).join(' + ') : '',
    dev: bases.some((b) => b.plugin.dev),
    parts: bases,
  }
}

const isCount = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 0
/** 存下来的一条结果严格对得上形状(Codex 12-09:IPC 那边宽松兜底,落盘的不能 —— 坏了一半的「过了」不能当过了)。 */
function storedRunOk(x: Record<string, unknown>, run: AddonSampleRun): boolean {
  if (run.result !== x.result) return false
  if (run.result === 'passed') return isCount(x.cases)
  if (run.result === 'failed') return typeof x.case === 'string' && isCount(x.index) && typeof x.expected === 'string' && typeof x.got === 'string'
    && (x.step === undefined || isCount(x.step)) && (x.path === undefined || typeof x.path === 'string')
  return run.reason === x.reason && (x.detail === undefined || typeof x.detail === 'string')
}

/** 只认整份都对得上形状的(哪一条不对就整份当读不出来)。 */
function parseResults(v: unknown): ResultsRecord | null {
  if (!isObj(v) || v.v !== 1 || typeof v.base !== 'string' || !isObj(v.results)) return null
  const results = dict<AddonSampleStored>()
  for (const [k, x] of Object.entries(v.results)) {
    if (!isObj(x) || !isTime(x.at) || !['passed', 'failed', 'unrunnable'].includes(x.result as string)) return null
    const run = parseAddonSampleRun(x)
    if (!storedRunOk(x, run) || (x.grant !== undefined && typeof x.grant !== 'string')) return null
    results[k] = { ...run, at: x.at, ...(typeof x.grant === 'string' ? { grant: x.grant } : {}) }
  }
  return { v: 1, base: v.base, results }
}
function parseOk(v: unknown): OkRecord | null {
  if (!isObj(v) || v.v !== 1 || typeof v.base !== 'string' || !isObj(v.versions)) return null
  const versions = dict<{ at: number }>()
  for (const [k, x] of Object.entries(v.versions)) {
    if (!isObj(x) || !isTime(x.at)) return null
    versions[k] = { at: x.at }
  }
  return { v: 1, base: v.base, versions }
}

/** 写不进存储的结果(这个窗口照样用):拓展 → 对 → 结果。 */
const memResults = new Map<string, Map<string, AddonSampleStored>>()
/** 这次运行里主窗跑出来的(拓展|对):换版的汇总信只认这一次跑出来的「没过」(上次启动的结论已经说过了,不再进信)。 */
const ranHere = new Set<string>()
/** 主窗正在跑的(拓展|对;含排着还没发的)。 */
const inFlight = new Set<string>()
/** 主窗这边的队:一个跑完才发下一个。 */
let queue: Promise<unknown> = Promise.resolve()

/** 读不出来的原文另存到哪把 key(同一毫秒另存过就往后编号,不盖掉上一份)。 */
function backupKey(k: string, now: number): string {
  for (let i = 0; i < 100; i++) {
    const b = `${k}.unreadable.${now}${i ? `-${i}` : ''}`
    if (getRaw(b) === null) return b
  }
  return `${k}.unreadable.${now}-${Math.random().toString(36).slice(2, 8)}`
}

const inSandbox = (): boolean => {
  try { return typeof window !== 'undefined' && !!window.tangu?.sandbox?.self } catch { return false }
}
type SampleRequest = { folder: string; id: string; version: string; baseVersion: string; baseData: boolean; bases?: { id: string; version: string }[]; baseDataBy?: Record<string, boolean> }
const bridge = (): ((req: SampleRequest) => Promise<unknown>) | null => {
  try { const fn = typeof window !== 'undefined' ? window.tangu?.addonsRunSamples : undefined; return typeof fn === 'function' ? fn : null } catch { return null }
}

/** 这个拓展的样例这件事宿主管不管:带样例、开关开着、有桥、不是开发副本、不在沙箱里、知道它在哪个目录。别的拓展一个 key 都不读。 */
export function addonSamplesApply(a: AmadeusPlugin): boolean {
  return !!a.samples && !!a.extends?.length && !a.dev && !!a.dir && addonsEnabled() && !inSandbox() && !!bridge()
}

function storedResult(addonId: string, baseId: string, key: string): AddonSampleStored | undefined {
  const mem = memResults.get(addonId)?.get(key)
  if (mem) return mem
  const r = readAddonRecord(`${ADDON_SAMPLES_PREFIX}${addonId}`, parseResults)
  if (r.kind !== 'ok' || r.value.base !== baseId) return undefined
  return Object.prototype.hasOwnProperty.call(r.value.results, key) ? r.value.results[key] : undefined
}

function waivedPair(addonId: string, baseId: string, key: string): boolean {
  const r = readAddonRecord(`${ADDON_SAMPLES_OK_PREFIX}${addonId}`, parseOk)
  return r.kind === 'ok' && r.value.base === baseId && Object.prototype.hasOwnProperty.call(r.value.versions, key)
}

/** 原插件(或拓展自己)和上次体检记下的不同:该跑样例了。还没体检记录(新装)/ 记录读不出来 = 不跑。
 *  适配拓展:两边各看各的上次体检(按原插件分开记),任何一边换了就跑。 */
function triggered(a: AmadeusPlugin, base: AddonSampleBase): boolean {
  if (base.parts) return base.parts.some((x) => triggered(a, x.plugin))
  const prev = addonLastCheckup(addonPairKey(a, base.id))
  if (prev.kind !== 'ok') return false
  return prev.value.base !== base.id || prev.value.baseVersion !== base.version || prev.value.addonVersion !== a.version
}
/** 上次体检的时刻(适配拓展取两边里最晚的那次;一边都没有 = undefined)。 */
function lastCheckupAt(a: AmadeusPlugin, base: AddonSampleBase): number | undefined {
  const ats = (base.parts ? base.parts.map((x) => x.plugin.id) : [base.id]).flatMap((id) => {
    const prev = addonLastCheckup(addonPairKey(a, id))
    return prev.kind === 'ok' ? [prev.value.at] : []
  })
  return ats.length ? Math.max(...ats) : undefined
}

/** 样例沙箱读原插件数据的那一档(startAddonSampleRun 的 baseData)→ 存进结果、和此刻比的签名:单原插件 '1' / '0';
 *  适配拓展按原插件包名排好 `<包名>=1,<包名>=0`。undefined = 此刻不知道(商店拓展的选择还在读 / 读不出来)。 */
export type AddonSampleGrant = boolean | Readonly<Record<string, boolean>>
/** 第一轮构建在选择还不知道时记下的那一档(现在不再这样记):这样的结论不作数(G-ui ⑫)。 */
const UNKNOWN_GRANT = '?'
export function addonSampleGrantKey(grant: AddonSampleGrant | undefined): string | undefined {
  if (grant === undefined) return undefined
  if (typeof grant === 'boolean') return grant ? '1' : '0'
  return Object.keys(grant).sort().map((k) => `${k}=${grant[k] === true ? 1 : 0}`).join(',')
}

/** 一个拓展此刻在样例这件事上的情况。`base` = 它叠着的原插件(适配拓展:两个合起来的那份,addonSampleBase;control.ts sampleBaseOf)。
 *  `grant` = 此刻样例沙箱该照哪一档读原插件的数据(control.ts sampleGrant;不知道 = undefined):存着的结果是照另一档跑出来的
 *  (用户后来改了「读取数据」的选择)→ 不再作数,该跑的再跑一遍(R2 P1-5)。结果没记那一档、或此刻不知道:照旧认。 */
export function addonSampleView(a: AmadeusPlugin, base: AddonSampleBase | undefined, grant?: AddonSampleGrant): AddonSampleView {
  if (!base?.version || !addonSamplesApply(a)) return { kind: 'none' }
  const key = pairKey(a.version, base.version)
  if (base.dev) return triggered(a, base) ? { kind: 'unrunnable', reason: 'base-dev' } : { kind: 'none' }
  const stored = storedResult(a.id, base.id, key)
  // 第一轮构建照「不知道」跑出来、记成 grant:'?' 的结论(G-ui ⑫):当没核过 —— 不放行、不推进上次体检,知道那一档后重跑
  if (stored?.grant === UNKNOWN_GRANT) return { kind: 'checking' }
  const now = addonSampleGrantKey(grant)
  const r = stored && stored.grant !== undefined && now !== undefined && stored.grant !== now ? undefined : stored
  if (r?.result === 'passed') return { kind: 'passed', cases: r.cases }
  if (r?.result === 'failed') return { kind: 'failed', run: r, waived: waivedPair(a.id, base.id, key), baseVersion: base.version }
  if (r?.result === 'unrunnable') return { kind: 'unrunnable', reason: r.reason, ...(r.detail ? { detail: r.detail } : {}) }
  return triggered(a, base) ? { kind: 'checking' } : { kind: 'none' }
}

/** 宿主为样例扣着它吗(addonHoldReason 用):正在核对 / 没过且没放行。`grant` 同 addonSampleView。 */
export function addonSampleHold(a: AmadeusPlugin, base: AddonSampleBase | undefined, grant?: AddonSampleGrant): 'sample-checking' | 'sample-failed' | null {
  if (!a.samples) return null // 快路:没带样例的拓展一个 key 都不读
  const v = addonSampleView(a, base, grant)
  return v.kind === 'checking' ? 'sample-checking' : v.kind === 'failed' && !v.waived ? 'sample-failed' : null
}

/** 这一对的「没过」是这次运行里主窗跑出来的吗(汇总信只认这一次跑出来的)。 */
export function addonSampleFailedHere(a: AmadeusPlugin, base: AddonSampleBase): boolean {
  return ranHere.has(`${a.id}|${pairKey(a.version, base.version)}`)
}

/** 这一对有没有存着的结论(不论过没过)、又不是这次运行跑出来的:换版那一轮已经在上次启动说过了。
 *  只算上次体检之后才有的结论(扣着的拓展不写体检,那一轮的结论比体检记录新);比体检记录旧的是更早一轮留下的
 *  (比如 2.0 过了、升到 3.0、又退回 2.0):这一次换版(3.0 → 2.0)还没说过,照常记进汇总信(Codex 12-09)。 */
export function addonSampleSettledBefore(a: AmadeusPlugin, base: AddonSampleBase): boolean {
  if (!base.version || !addonSamplesApply(a) || base.dev) return false
  const key = pairKey(a.version, base.version)
  const r = storedResult(a.id, base.id, key)
  if (!r || r.grant === UNKNOWN_GRANT || ranHere.has(`${a.id}|${key}`)) return false
  const at = lastCheckupAt(a, base)
  return !(at !== undefined && r.at < at)
}

/** 主窗此刻有没有在跑的样例。 */
export function addonSamplesInFlight(): number {
  return inFlight.size
}

/** 记下一对的结果(只主窗写)。原文读不出来 → 先另存再写;写不进去 → 记内存。`grant` = 跑的时候读原插件数据的那一档(addonSampleGrantKey)。 */
function record(addonId: string, baseId: string, key: string, run: AddonSampleRun, now = Date.now(), grant?: string): void {
  const stored: AddonSampleStored = { ...run, at: now, ...(grant !== undefined ? { grant } : {}) }
  const k = `${ADDON_SAMPLES_PREFIX}${addonId}`
  const raw = getRaw(k)
  let cur: ResultsRecord | null = null
  let ok = raw !== undefined
  if (raw !== undefined && raw !== null) {
    try { cur = parseResults(JSON.parse(raw)) } catch { cur = null }
    if (!cur && !setRaw(backupKey(k, now), raw)) { console.warn(`[amadeus] ${k} is unreadable and could not be backed up; result kept in memory`); ok = false }
  }
  if (ok) {
    const next: ResultsRecord = cur && cur.base === baseId ? cur : { v: 1, base: baseId, results: dict() }
    next.results[key] = stored
    next.results = dict(Object.fromEntries(Object.entries(next.results).sort((a, b) => a[1].at - b[1].at).slice(-ADDON_SAMPLES_KEEP)))
    ok = setRaw(k, JSON.stringify(next))
  }
  if (ok) memResults.get(addonId)?.delete(key)
  else {
    const m = memResults.get(addonId) ?? new Map<string, AddonSampleStored>()
    m.set(key, stored)
    memResults.set(addonId, m)
  }
}

/** 主窗:发起一轮(同一对正在跑就不再发)。跑完记下结果、写开发日志,再回调(重算状态、对齐、体检)。
 *  baseData = 这个拓展在这一份里此刻能不能读原插件另存的数据(data.ts addonBaseDataAllowed),样例沙箱照它放行 / 拒绝。
 *  适配拓展给按原插件包名的一张表(两边各判各的),请求里带上两个原插件的包名和版本(bases)。 */
export function startAddonSampleRun(a: AmadeusPlugin, base: AddonSampleBase, done: () => void, baseData: AddonSampleGrant = false): boolean {
  const run = bridge()
  if (!run || !a.dir || !base.version) return false
  const key = pairKey(a.version, base.version)
  const tag = `${a.id}|${key}`
  if (inFlight.has(tag)) return false
  inFlight.add(tag)
  const by = typeof baseData === 'object' ? baseData : null
  const req: SampleRequest = base.parts
    ? {
      folder: a.dir, id: a.id, version: a.version, baseVersion: base.version,
      baseData: by?.[base.parts[0].packageId] === true,
      bases: base.parts.map((x) => ({ id: x.packageId, version: x.plugin.version })),
      baseDataBy: Object.fromEntries(base.parts.map((x) => [x.packageId, by?.[x.packageId] === true])),
    }
    : { folder: a.dir, id: a.id, version: a.version, baseVersion: base.version, baseData: baseData === true }
  // 轮到它才发、才开始计时(见 ADDON_SAMPLES_CLIENT_MS)
  const turn = queue.then(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<AddonSampleRun>((resolve) => {
      timer = setTimeout(() => resolve({ result: 'unrunnable', reason: 'timeout', detail: `no answer from the sample runner within ${ADDON_SAMPLES_CLIENT_MS / 1000} s` }), ADDON_SAMPLES_CLIENT_MS)
    })
    const ask = Promise.resolve()
      .then(() => run(req))
      .then((raw) => parseAddonSampleRun(raw), (e: unknown): AddonSampleRun => ({ result: 'unrunnable', reason: 'error', detail: (e instanceof Error ? e.message : String(e)).slice(0, 300) }))
    return Promise.race([ask, timeout]).finally(() => clearTimeout(timer))
  })
  queue = turn.catch(() => {})
  const grant = addonSampleGrantKey(baseData)
  void turn.then((out) => {
    record(a.id, base.id, key, out, Date.now(), grant)
    ranHere.add(tag)
    inFlight.delete(tag)
    if (out.result === 'unrunnable') console.warn(`[amadeus] add-on "${a.id}" ${a.version}: its samples can't run automatically on ${base.id} ${base.version} (${out.reason}${out.detail ? `: ${out.detail}` : ''}); it is turned on as usual`)
    else if (out.result === 'failed') console.warn(`[amadeus] add-on "${a.id}" ${a.version}: sample "${out.case}" failed on ${base.id} ${base.version} (expected ${out.expected}, got ${out.got}); paused`)
    else console.info(`[amadeus] add-on "${a.id}" ${a.version}: ${out.cases} sample(s) passed on ${base.id} ${base.version}`)
    try { done() } catch (e) { console.error('[amadeus] add-on samples listener failed', e) }
  })
  return true
}

/** 「仍然启用」:记下用户放行这个拓展在这一对上(任何窗口写)。原文读不出来 → 先另存再写;另存不成 / 写不进去 → false(保持暂停)。 */
export function waiveAddonSamples(a: AmadeusPlugin, base: AddonSampleBase, now = Date.now()): boolean {
  if (!base.version) return false
  const k = `${ADDON_SAMPLES_OK_PREFIX}${a.id}`
  const raw = getRaw(k)
  if (raw === undefined) return false
  let cur: OkRecord | null = null
  if (raw !== null) {
    try { cur = parseOk(JSON.parse(raw)) } catch { cur = null }
    if (!cur && !setRaw(backupKey(k, now), raw)) {
      console.warn(`[amadeus] ${k} is unreadable and could not be backed up; left as it is`)
      return false
    }
  }
  const next: OkRecord = cur && cur.base === base.id ? cur : { v: 1, base: base.id, versions: dict() }
  next.versions[pairKey(a.version, base.version)] = { at: now }
  next.versions = dict(Object.fromEntries(Object.entries(next.versions).sort((x, y) => x[1].at - y[1].at).slice(-ADDON_SAMPLES_OK_KEEP)))
  return setRaw(k, JSON.stringify(next))
}

/** 「让 Tangu 适配」换上之后(第 2 期第 6 步,rebase.ts;只主窗):同版本换了代码,这一对的旧结论不再作数 ——
 *  记下宿主在样例沙箱里拿换上的那份跑出来的结果(核对时跑的就是这一套:同一个样例运行器、同一份样例文件)。 */
export function recordAddonSampleResultForRebase(a: Pick<AmadeusPlugin, 'id' | 'version'>, base: AddonSampleBase, run: AddonSampleRun): void {
  if (!base.version) return
  record(a.id, base.id, pairKey(a.version, base.version), run)
}

/** 换回去时(rebase.ts 把本机记录原样写回之后):这个窗口内存里另记的结果也不能再用。 */
export function forgetAddonSampleMemory(addonId: string): void {
  memResults.delete(addonId)
}

/** 只给测试用。 */
export function resetAddonSamplesForTest(): void {
  memResults.clear()
  ranHere.clear()
  inFlight.clear()
  queue = Promise.resolve()
}
