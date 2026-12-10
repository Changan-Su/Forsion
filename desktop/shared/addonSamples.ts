/**
 * 拓展自带的样例(插件拓展第 2 期第 4 步,2026-12-09;方案 4.5「名字没变、含义变了，体检查不出来…对策是样例」、第五节检查第 6 条)。
 *
 * 体检只证明锚点还在;原插件把同名字段从秒改成毫秒,名字和类型都没变,体检查不出来。样例补这一块:拓展包里带几条
 * 「这样操作、应该得到这个结果」,原插件换版后宿主在一个单独的沙箱里跑一遍,没过就暂停这个拓展。
 *
 * 格式(拓展包里的一个 JSON 文件,manifest `samples` 写它在包里的相对路径;只有拓展包 —— apiVersion 2 + extends —— 才认):
 *
 *   {
 *     "cases": [
 *       {
 *         "name": "复习一轮后，下次复习在一天后",
 *         "steps": [
 *           { "command": "flashcards-sample-review", "args": { "rating": 3 } },   ← 原插件的命令
 *           { "command": "next-review-days" }                                     ← 拓展自己的命令
 *         ],
 *         "expect": { "contains": { "days": 1 } }
 *       }
 *     ]
 *   }
 *
 *  · `steps`:按顺序跑的已登记命令(拓展自己的先找,再找原插件的;id 不带插件前缀,或写全 `amadeus:<插件>:<id>`),`args` 可省。
 *    只能跑命令:沙箱里不点界面、不读文件。前面几步用来摆出要比的那一刻(让原插件新版自己写一笔数据),最后一步的返回值拿来比。
 *  · `expect`:二选一。`equals` = 完全相等;`contains` = 包含这些键值(子集:对象只比写了的键,往下逐层同样;数组要一样长、逐项同样;
 *    别的值要完全相等)。值是 JSON。
 *  · 上限见 `ADDON_SAMPLE_LIMITS`。读不了(文件没有、不是 JSON、哪一条不合格式、超上限)= 「样例读不了」:当「没法自动检查」,
 *    不当「没有样例」,也不当「没过」。
 *
 * 纯函数:主进程的样例运行器(electron/addonSamples.ts)和沙箱的 samples 动作都用这里的解析和比对。
 */
import type { SandboxCommandValue, SandboxSampleCaseReport } from '../../tangu-agent/src/contracts/pluginSandbox'

export const ADDON_SAMPLE_LIMITS = {
  /** 样例文件最大字节数。 */
  fileBytes: 64 * 1024,
  /** 最多几条用例。 */
  cases: 10,
  /** 一条用例最多几步。 */
  steps: 8,
  /** 用例名最长几个字。 */
  name: 80,
  /** 命令 id 最长几个字。 */
  command: 160,
  /** 一步的参数、一条期望,序列化后最多几个字。 */
  json: 4 * 1024,
  /** 一步最多等多久(毫秒):命令这么久还没跑完 = 「跑不起来 · 超时」(多半卡在它自己弹的框上),不算没过。 */
  stepMs: 20_000,
} as const

/** manifest `samples`:包里的相对路径,只认 `a/b.json` 这种(不许 `..`、绝对路径、反斜杠)。不像就当没写。 */
const SAMPLES_PATH = /^(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*\.json$/
export function sanitizeAddonSamplesPath(raw: unknown): string | undefined {
  return typeof raw === 'string' && raw.length <= 120 && SAMPLES_PATH.test(raw) ? raw : undefined
}

export interface AddonSampleStep { command: string; args?: Record<string, unknown> }
export type AddonSampleExpect = { equals: unknown } | { contains: unknown }
export interface AddonSampleCase { name: string; steps: AddonSampleStep[]; expect: AddonSampleExpect }
export interface AddonSamples { cases: AddonSampleCase[] }

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)
const jsonSize = (v: unknown): number => { try { return JSON.stringify(v)?.length ?? 0 } catch { return Infinity } }

/** 样例文件的内容 → 用例;哪一处不合格式就整份读不了(`error` 说哪一处,英文,写进开发日志和设置页那行小字)。 */
export function parseAddonSamples(text: string): { ok: true; samples: AddonSamples } | { ok: false; error: string } {
  if (text.length > ADDON_SAMPLE_LIMITS.fileBytes) return { ok: false, error: `the samples file is larger than ${ADDON_SAMPLE_LIMITS.fileBytes / 1024} KB` }
  let raw: unknown
  try { raw = JSON.parse(text) } catch (e) { return { ok: false, error: `the samples file is not valid JSON (${(e instanceof Error ? e.message : String(e)).slice(0, 120)})` } }
  if (!isObj(raw) || !Array.isArray(raw.cases)) return { ok: false, error: 'the samples file needs a "cases" array' }
  if (!raw.cases.length) return { ok: false, error: '"cases" is empty' }
  if (raw.cases.length > ADDON_SAMPLE_LIMITS.cases) return { ok: false, error: `more than ${ADDON_SAMPLE_LIMITS.cases} cases` }
  const cases: AddonSampleCase[] = []
  for (const [i, c] of raw.cases.entries()) {
    const at = `case ${i + 1}`
    if (!isObj(c)) return { ok: false, error: `${at} is not an object` }
    if (typeof c.name !== 'string' || !c.name.trim()) return { ok: false, error: `${at} needs a "name"` }
    if (c.name.length > ADDON_SAMPLE_LIMITS.name) return { ok: false, error: `${at}: "name" is longer than ${ADDON_SAMPLE_LIMITS.name} characters` }
    if (!Array.isArray(c.steps) || !c.steps.length) return { ok: false, error: `${at} needs a non-empty "steps" array` }
    if (c.steps.length > ADDON_SAMPLE_LIMITS.steps) return { ok: false, error: `${at} has more than ${ADDON_SAMPLE_LIMITS.steps} steps` }
    const steps: AddonSampleStep[] = []
    for (const [j, st] of c.steps.entries()) {
      const sat = `${at}, step ${j + 1}`
      if (!isObj(st) || typeof st.command !== 'string' || !st.command.trim()) return { ok: false, error: `${sat} needs a "command"` }
      if (st.command.length > ADDON_SAMPLE_LIMITS.command) return { ok: false, error: `${sat}: "command" is too long` }
      if (st.args !== undefined && !isObj(st.args)) return { ok: false, error: `${sat}: "args" must be an object` }
      if (st.args !== undefined && jsonSize(st.args) > ADDON_SAMPLE_LIMITS.json) return { ok: false, error: `${sat}: "args" is larger than ${ADDON_SAMPLE_LIMITS.json / 1024} KB` }
      steps.push({ command: st.command.trim(), ...(st.args !== undefined ? { args: st.args } : {}) })
    }
    const ex = c.expect
    if (!isObj(ex)) return { ok: false, error: `${at} needs an "expect" object` }
    const has = (k: string): boolean => Object.prototype.hasOwnProperty.call(ex, k)
    if (has('equals') === has('contains')) return { ok: false, error: `${at}: "expect" needs exactly one of "equals" or "contains"` }
    const value = has('equals') ? ex.equals : ex.contains
    if (jsonSize(value) > ADDON_SAMPLE_LIMITS.json) return { ok: false, error: `${at}: the expected value is larger than ${ADDON_SAMPLE_LIMITS.json / 1024} KB` }
    cases.push({ name: c.name.trim(), steps, expect: has('equals') ? { equals: value } : { contains: value } })
  }
  return { ok: true, samples: { cases } }
}

// ── 比对 ──────────────────────────────────────────────────────────────────────

/** 比对的结论:没过时说哪一处(`path`,$ 起)、期望什么、得到什么(短文字)。 */
export type AddonSampleCompare = { pass: true } | { pass: false; path: string; expected: string; got: string }

const TEXT_MAX = 160
/** 一个 JSON 值写成短文字(给设置页、开发日志、模型看)。 */
export function sampleValueText(v: unknown, max = TEXT_MAX): string {
  let t: string
  try { t = v === undefined ? 'undefined' : JSON.stringify(v) ?? String(v) } catch { t = String(v) }
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}
const kindOf = (v: unknown): string => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v)

function diff(expected: unknown, got: unknown, subset: boolean, path: string): AddonSampleCompare {
  const miss = (): AddonSampleCompare => ({ pass: false, path, expected: sampleValueText(expected), got: sampleValueText(got) })
  if (kindOf(expected) !== kindOf(got)) return miss()
  if (Array.isArray(expected)) {
    const g = got as unknown[]
    if (expected.length !== g.length) return { pass: false, path, expected: `${expected.length} items`, got: `${g.length} items` }
    for (let i = 0; i < expected.length; i++) { const r = diff(expected[i], g[i], subset, `${path}[${i}]`); if (!r.pass) return r }
    return { pass: true }
  }
  if (isObj(expected)) {
    const g = got as Record<string, unknown>
    const keys = Object.keys(expected)
    if (!subset) {
      const extra = Object.keys(g).filter((k) => !Object.prototype.hasOwnProperty.call(expected, k))
      if (extra.length) return { pass: false, path: `${path}.${extra[0]}`, expected: '(no such key)', got: sampleValueText(g[extra[0]]) }
    }
    for (const k of keys) {
      if (!Object.prototype.hasOwnProperty.call(g, k)) return { pass: false, path: `${path}.${k}`, expected: sampleValueText(expected[k]), got: '(missing)' }
      const r = diff(expected[k], g[k], subset, `${path}.${k}`)
      if (!r.pass) return r
    }
    return { pass: true }
  }
  return Object.is(expected, got) || expected === got ? { pass: true } : miss()
}

/** 拿最后一步的返回值和期望比。返回值没报(老桌面)/ undefined / 太大 / 不能序列化:都算没过,写明得到的是什么。 */
export function compareAddonSample(expect: AddonSampleExpect, result: SandboxCommandValue | null): AddonSampleCompare {
  const expected = 'equals' in expect ? expect.equals : expect.contains
  if (!result) return { pass: false, path: '$', expected: sampleValueText(expected), got: '(the sandbox did not report a return value)' }
  if (result.kind === 'undefined') return { pass: false, path: '$', expected: sampleValueText(expected), got: '(the command returned nothing)' }
  if (result.kind === 'too-large') return { pass: false, path: '$', expected: sampleValueText(expected), got: `(the return value is too large: ${result.bytes} bytes)` }
  if (result.kind === 'not-serializable') return { pass: false, path: '$', expected: sampleValueText(expected), got: `(the return value is not plain data: ${result.reason})` }
  return diff(expected, result.value, 'contains' in expect, '$')
}

// ── 逐条跑 ────────────────────────────────────────────────────────────────────

/** 沙箱跑一步的回答:answer = 拿到了命令的回答(ok = 跑完没抛错,result = 返回值;抛错 / 没这条命令 = ok false);
 *  infra = 没拿到(沙箱没了 / 跑不完 / 页面没好):整轮停下,判「跑不起来」,不判「没过」。 */
export type AddonSampleStepAnswer =
  | { kind: 'answer'; ok: boolean; error?: string; result: SandboxCommandValue | null }
  | { kind: 'infra'; error: string; timeout?: boolean }

/**
 * 按用例逐条跑:每条按顺序跑它的几步,拿最后一步的返回值和期望比。某一步抛错 = 这条「出错」(error,算没过),比不上 = 「没过」(failed)。
 * `stopAtFirstFailure`:宿主自动跑时第一条没过就停(省时间);Tangu 在沙箱里试时全部跑完、逐条报。
 * 某一步没拿到回答(infra)→ 立刻停,带上 infra:调用方判「跑不起来」。
 */
export async function runAddonSampleCases(samples: AddonSamples, call: (step: AddonSampleStep) => Promise<AddonSampleStepAnswer>,
  opts: { stopAtFirstFailure: boolean }): Promise<{ cases: SandboxSampleCaseReport[]; infra?: { error: string; timeout?: boolean; case: string; step: number } }> {
  const cases: SandboxSampleCaseReport[] = []
  for (const c of samples.cases) {
    let last: SandboxCommandValue | null = null
    let report: SandboxSampleCaseReport | null = null
    for (const [i, st] of c.steps.entries()) {
      const a = await call(st)
      if (a.kind === 'infra') return { cases, infra: { error: a.error, ...(a.timeout ? { timeout: true } : {}), case: c.name, step: i + 1 } }
      if (!a.ok) {
        const expected = 'equals' in c.expect ? c.expect.equals : c.expect.contains
        report = { name: c.name, outcome: 'error', step: i + 1, expected: sampleValueText(expected), got: `error: ${(a.error ?? 'failed').slice(0, TEXT_MAX)}` }
        break
      }
      last = a.result
    }
    if (!report) {
      const r = compareAddonSample(c.expect, last)
      report = r.pass ? { name: c.name, outcome: 'passed' }
        : { name: c.name, outcome: 'failed', step: c.steps.length, expected: r.path === '$' ? r.expected : `${r.path} = ${r.expected}`, got: r.path === '$' ? r.got : `${r.path} = ${r.got}` }
    }
    cases.push(report)
    if (report.outcome !== 'passed' && opts.stopAtFirstFailure) break
  }
  return { cases }
}

// ── 跑一轮的结果(主进程 → 渲染层)────────────────────────────────────────────

/** 跑不起来的原因(不等于没过)。 */
export type AddonSampleUnrunnable =
  | 'unreadable' // 样例读不了
  | 'base-missing' // 用户那份里找不到装着的原插件(开发副本拷不到)
  | 'base-version' // 拷进沙箱的原插件不是要核对的那一版
  | 'sandbox' // 沙箱没起来 / 拓展在沙箱里没装上
  | 'timeout' // 整轮超时
  | 'off' // 插件拓展开关关着 / 宿主太旧
  | 'error'

export type AddonSampleRun =
  | { result: 'passed'; cases: number }
  | { result: 'failed'; case: string; index: number; step?: number; path?: string; expected: string; got: string }
  | { result: 'unrunnable'; reason: AddonSampleUnrunnable; detail?: string }

const UNRUNNABLE: readonly AddonSampleUnrunnable[] = ['unreadable', 'base-missing', 'base-version', 'sandbox', 'timeout', 'off', 'error']
const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '')

/** 主进程回来的(经 IPC)→ 规整后的;不像就当跑不起来(error)。 */
export function parseAddonSampleRun(raw: unknown): AddonSampleRun {
  if (!isObj(raw)) return { result: 'unrunnable', reason: 'error', detail: 'no answer from the sample runner' }
  if (raw.result === 'passed') return { result: 'passed', cases: typeof raw.cases === 'number' && raw.cases >= 0 ? Math.floor(raw.cases) : 0 }
  if (raw.result === 'failed' && typeof raw.case === 'string') {
    return {
      result: 'failed', case: str(raw.case, ADDON_SAMPLE_LIMITS.name), index: typeof raw.index === 'number' && raw.index >= 0 ? Math.floor(raw.index) : 0,
      ...(typeof raw.step === 'number' && raw.step > 0 ? { step: Math.floor(raw.step) } : {}),
      ...(typeof raw.path === 'string' ? { path: str(raw.path, 120) } : {}),
      expected: str(raw.expected, TEXT_MAX + 40), got: str(raw.got, TEXT_MAX + 40),
    }
  }
  if (raw.result === 'unrunnable') {
    return { result: 'unrunnable', reason: UNRUNNABLE.includes(raw.reason as AddonSampleUnrunnable) ? raw.reason as AddonSampleUnrunnable : 'error', ...(typeof raw.detail === 'string' && raw.detail ? { detail: str(raw.detail, 300) } : {}) }
  }
  return { result: 'unrunnable', reason: 'error', detail: 'unexpected answer from the sample runner' }
}
