/**
 * 拓展样例的运行器(主进程;插件拓展第 2 期第 4 步,2026-12-09)。格式与比对在 shared/addonSamples.ts。
 *
 * 主窗见原插件换了版(或拓展自己换了版)、拓展带样例时经 IPC `addons:runSamples` 请这里跑一轮:
 *   1. 核对请求:只收插件目录名(不收路径),目录要在 <forsionHome>/plugins 下、不是链接;之后只按一次算出的真实路径读清单、
 *      读样例、拷包(中途被换成链接也拷不到别处);清单的生效 id / 版本要和请求一致;
 *      样例文件读得出来(manifest `samples`,包里、不是链接、≤ 64 KB、格式对)。读不了 = 「跑不起来 · 样例读不了」。
 *   2. 用户那份装着的原插件(沙箱照开发沙箱的规矩拷进去)版本要正好是渲染层要核对的那一版,不然「跑不起来」。
 *      适配拓展(extends 两项,12-09 起)两个原插件逐个核:请求带 `bases`(按 extends 的顺序),哪个没装 / 版本不对就点名哪个。
 *   3. 在**样例自己的沙箱槽位**(<forsionHome>/samples/<拓展 id>,单独一个实例,不顶掉 Agent / 用户开着的开发沙箱,也不被它顶掉)里:
 *      先清空槽位,把拓展包拷进 <槽位>/pkg/<包名>(目录名就是包名:清单没写 id 的拓展在沙箱里也还是这个身份;
 *      跑的是拷贝,用户那份的拓展目录一个字节不动),起沙箱(不截图、窗口压在下面、不抢前台),
 *      确认拓展和原插件都在沙箱里起来了,逐条跑用例(第一条没过就停),最后停掉、清空槽位。
 *   4. 一轮一个拓展,排队一个个跑;同一个请求(目录 + 身份 + 两个版本)正在排 / 在跑就并进那一轮,不再排一次。
 *      每轮从轮到它开始计时,超过 `roundMs`(缺省 180 秒,要盖得住沙箱起进程 45 秒 + 落定 30 秒)= 「跑不起来 · 超时」;
 *      超时时还在拷包就等拷完再收拾(不和拷贝同时删),已经起了沙箱就先停掉它;子进程真退出了才清槽位(pluginSandbox wipe)。
 *
 * 沙箱里的记录、落盘都在槽位里(沙箱的 home / userData 是槽位下的目录),写不到用户那份。
 * 「跑不起来」不等于「没过」:渲染层照常启用拓展,只标「没法自动检查」。
 */
import { lstat, readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { effectivePluginId, MARKET_ITEM_ID } from '../shared/products'
import { SEALED_BASES } from '../shared/addonDataAccess'
import { parseAddonSamples, runAddonSampleCases, type AddonSampleRun } from '../shared/addonSamples'
import { findSandboxBase, readSamplesFile, sandboxExtendsIds, sandboxPaths, type PluginSandbox } from './pluginSandbox'

export const ADDON_SAMPLE_ROUND_MS = 180_000

export interface AddonSampleRequest {
  /** 拓展在 <forsionHome>/plugins 下的目录名。 */
  folder: string
  /** 拓展的运行身份(渲染层的 p.id)。 */
  id: string
  /** 拓展的版本(渲染层看到的)。 */
  version: string
  /** 要核对的原插件版本(渲染层此刻装着的那一版)。 */
  baseVersion: string
  /** 这个拓展在用户那份里此刻能不能读原插件另存的数据(主窗按真实的闸算好带来;12-09)。沙箱照它放行 / 拒绝,
   *  不按开发副本给「本机做的」—— 不然样例在沙箱里读得到、用户那份读不到,出假绿。
   *  ⚠️ 只能收窄:运行器再和主进程自己的结论(installedAddonBaseDataGrant)取「且」。 */
  baseData: boolean
  // ── 适配拓展(叠在两个原插件上;第 2 期第 5 步,12-09)。单原插件的拓展不看这两项,照旧只看 baseVersion / baseData ──
  /** 原插件包名 → 渲染层此刻装着的版本,按 extends 的顺序。拓展清单 extends 两项时必须带、且两项的包名和清单对得上。 */
  bases?: { id: string; version: string }[]
  /** 按原插件包名的读数据结论(同 baseData,只能收窄)。 */
  baseDataBy?: Record<string, boolean>
}

/** 主进程这一侧的读数据闸(12-09 Codex):渲染层带来的结论只能收窄、不能放宽 —— 插件代码就跑在主窗渲染层里,
 *  能自己调 addons:runSamples 带上 baseData: true。运行器只跑装在 plugins/ 里的包,它们都不是开发副本(「本机做的」那一支不适用);
 *  C3(12-11)起商店来的拓展(market-<条目 id>)按主进程那份用户选择(addonDataAccess.ts)算:点过「给」才给,
 *  没表态 / 不给 / 读不出 / 封存的原插件 = 不给。别的(手放进插件文件夹的)照旧不给。
 *  baseId = 原插件包名(适配拓展逐个原插件问一次;12-09)。 */
export async function installedAddonBaseDataGrant(baseId: string, addonFolder?: string, grant?: (addonId: string, basePackage: string) => Promise<boolean | undefined>): Promise<boolean> {
  if (!addonFolder || !grant || !MARKET_ITEM_ID.test(addonFolder) || SEALED_BASES.has(baseId)) return false
  return (await grant(addonFolder, baseId).catch(() => undefined)) === true
}

const PKG_ID = /^[a-z0-9][a-z0-9-]{0,63}$/

/** IPC `addons:runSamples` 请求里适配拓展那两项的消毒(main.ts 追加进运行器的请求;运行器自己也再过一遍):
 *  bases 1–2 项、包名合规且不重复、version 是 ≤ 40 的字符串,有一项不合格整组不收;baseDataBy 只收 bases 里那些包名的布尔值。
 *  都没有 = {}(单原插件的请求原样,不多出键)。 */
export function addonSampleAdapterFields(r: unknown): Pick<AddonSampleRequest, 'bases' | 'baseDataBy'> {
  const o = r && typeof r === 'object' ? (r as Record<string, unknown>) : {}
  const raw = Array.isArray(o.bases) ? o.bases : null
  if (!raw || !raw.length || raw.length > 2) return {}
  const bases: { id: string; version: string }[] = []
  for (const x of raw) {
    const b = x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : null
    if (!b || typeof b.id !== 'string' || !PKG_ID.test(b.id) || typeof b.version !== 'string' || b.version.length > 40 || bases.some((y) => y.id === b.id)) return {}
    bases.push({ id: b.id, version: b.version })
  }
  const by = o.baseDataBy && typeof o.baseDataBy === 'object' && !Array.isArray(o.baseDataBy) ? (o.baseDataBy as Record<string, unknown>) : null
  const baseDataBy: Record<string, boolean> = {}
  for (const b of bases) if (by && Object.prototype.hasOwnProperty.call(by, b.id) && typeof by[b.id] === 'boolean') baseDataBy[b.id] = by[b.id] as boolean
  return { bases, ...(Object.keys(baseDataBy).length ? { baseDataBy } : {}) }
}

export interface AddonSampleRunnerDeps {
  sandbox: Pick<PluginSandbox, 'startQuiet' | 'step' | 'wipe'>
  forsionHome(): string
  /** 「插件拓展」开关(本次启动的快照)。关着:不跑。 */
  addonsEnabled(): boolean
  /** 把拓展包拷进槽位(缺省 pluginStage.copyPluginPackage:不跟链接、跳过 node_modules / .git)。 */
  copyPackage(src: { dir: string; folder: string }, toDir: string): Promise<void>
  log(msg: string): void
  roundMs?: number
  /** 商店来的拓展读原插件数据的用户选择(C3:主进程那份 addonDataAccess.grant)。不给 = 一律不给。 */
  dataGrant?(addonId: string, basePackage: string): Promise<boolean | undefined>
}

/** 这一轮走到哪一步了(超时时据此决定能不能马上停沙箱)。 */
interface Signal { timedOut: boolean; phase: 'check' | 'copy' | 'sandbox'; slot?: string }

const SAFE_FOLDER = (name: string): boolean => !!name && name.length <= 200 && !name.startsWith('.') && !/[\\/\0]/.test(name)
const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, 300)

export function createAddonSampleRunner(o: AddonSampleRunnerDeps) {
  const roundMs = o.roundMs ?? ADDON_SAMPLE_ROUND_MS
  let chain: Promise<unknown> = Promise.resolve()
  let disposed = false
  /** 正在排 / 在跑的请求:同一个再来并进去(Codex 12-09:别让同一对排好几轮)。 */
  const inflight = new Map<string, Promise<AddonSampleRun>>()

  async function once(req: AddonSampleRequest, signal: Signal): Promise<AddonSampleRun> {
    if (!o.addonsEnabled()) return { result: 'unrunnable', reason: 'off', detail: 'Plugin add-ons are switched off' }
    const home = o.forsionHome()
    if (!SAFE_FOLDER(req.folder)) return { result: 'unrunnable', reason: 'error', detail: 'bad plugin folder' }
    const pluginsDir = join(home, 'plugins')
    const st = await lstat(join(pluginsDir, req.folder)).catch(() => null)
    if (!st || !st.isDirectory()) return { result: 'unrunnable', reason: 'error', detail: 'the add-on folder is missing (or is a link)' }
    // 真实路径只算这一次:后面读清单、读样例、拷包都用它(Codex 12-09:核完之后目录被换成链接,也拷不到别处)
    const [pluginsReal, dir] = await Promise.all([realpath(pluginsDir).catch(() => null), realpath(join(pluginsDir, req.folder)).catch(() => null)])
    if (!pluginsReal || !dir || dir !== join(pluginsReal, req.folder)) return { result: 'unrunnable', reason: 'error', detail: 'the add-on folder is missing (or is a link)' }
    let m: Record<string, unknown>
    try { m = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8')) as Record<string, unknown> } catch { return { result: 'unrunnable', reason: 'error', detail: 'the add-on manifest can\'t be read' } }
    if (!m || typeof m !== 'object' || effectivePluginId(req.folder, m.id) !== req.id || m.version !== req.version) return { result: 'unrunnable', reason: 'error', detail: 'the add-on on disk is not the version being checked' }
    let text: string
    try { text = await readSamplesFile(dir) } catch (e) { return { result: 'unrunnable', reason: 'unreadable', detail: msg(e) } }
    const parsed = parseAddonSamples(text)
    if (!parsed.ok) return { result: 'unrunnable', reason: 'unreadable', detail: parsed.error }
    const extendsIds = sandboxExtendsIds(m)
    if (!extendsIds.length) return { result: 'unrunnable', reason: 'error', detail: 'not an add-on' }
    // 适配拓展(extends 两项,12-09):请求要按 extends 的顺序点名两个原插件和各自的版本;单原插件照旧只看 baseVersion
    const adapter = extendsIds.length > 1
    if (adapter && (!req.bases || req.bases.length !== extendsIds.length || req.bases.some((b, i) => b.id !== extendsIds[i]))) {
      return { result: 'unrunnable', reason: 'error', detail: `this add-on sits on ${extendsIds.map((id) => `"${id}"`).join(' and ')}: the request must name both base plugins and their versions, in that order` }
    }
    const wanted = adapter ? req.bases! : [{ id: extendsIds[0], version: req.baseVersion }]
    for (const w of wanted) {
      const base = await findSandboxBase(home, w.id).catch(() => null)
      if (!base) return { result: 'unrunnable', reason: 'base-missing', detail: `no installed copy of "${w.id}" to copy into the sandbox (a development copy can't be used)` }
      if (base.version !== w.version) return { result: 'unrunnable', reason: 'base-version', detail: adapter ? `the installed base "${w.id}" is ${base.version || '?'}, not ${w.version}` : `the installed base is ${base.version || '?'}, not ${w.version}` }
    }
    // 读原插件数据的闸:渲染层带来的结论只能收窄,这里按清单里的原插件逐个和主进程自己的结论取「且」(包名在这里才确定)。
    // 适配拓展的 baseData = 第一个原插件那一项(和状态的 addon 同一个口径);单原插件不带 baseDataBy
    const allowed = async (id: string, asked: boolean): Promise<boolean> => asked && (await installedAddonBaseDataGrant(id, req.folder, o.dataGrant))
    const baseDataBy = adapter ? Object.fromEntries(await Promise.all(extendsIds.map(async (id) => [id, await allowed(id, req.baseDataBy?.[id] === true)] as const))) as Record<string, boolean> : undefined
    const baseData = baseDataBy ? baseDataBy[extendsIds[0]] === true : await allowed(extendsIds[0], req.baseData === true)
    // 槽位按包名(沙箱 readSandboxManifest 的 pluginId):跑的是拷进槽位的那一份
    const pkgId = typeof m.id === 'string' && PKG_ID.test(m.id) ? m.id : req.folder
    if (!PKG_ID.test(pkgId)) return { result: 'unrunnable', reason: 'error', detail: 'the add-on id is not a valid package id' }
    signal.slot = pkgId
    if (!(await o.sandbox.wipe(pkgId))) return { result: 'unrunnable', reason: 'sandbox', detail: 'the samples sandbox folder could not be cleared (not a plain folder, or the last run is still exiting)' }
    // 拷到 <槽位>/pkg/<包名>:目录名就是包名,清单没写 id 的拓展在沙箱里推出来的身份(readSandboxManifest 回落目录名)也是它
    const stage = join(sandboxPaths(home, pkgId, 'samples').root, 'pkg')
    try {
      signal.phase = 'copy'
      await o.copyPackage({ dir, folder: pkgId }, stage)
      signal.phase = 'sandbox'
      if (signal.timedOut) return { result: 'unrunnable', reason: 'timeout' }
      // 跑的是拷进来的那一份:按它再核一遍版本、从它读样例(Codex 12-09:核完到拷之间用户换了版,结果不能记在旧版头上)
      const staged = join(stage, pkgId)
      const sm = await readFile(join(staged, 'manifest.json'), 'utf8').then((t) => JSON.parse(t) as Record<string, unknown>, () => null)
      if (!sm || typeof sm !== 'object' || sm.version !== req.version || effectivePluginId(req.folder, sm.id) !== req.id) return { result: 'unrunnable', reason: 'error', detail: 'the add-on changed while it was being copied' }
      let stagedText: string
      try { stagedText = await readSamplesFile(staged) } catch (e) { return { result: 'unrunnable', reason: 'unreadable', detail: msg(e) } }
      const samples = parseAddonSamples(stagedText)
      if (!samples.ok) return { result: 'unrunnable', reason: 'unreadable', detail: samples.error }
      const started = await o.sandbox.startQuiet(staged, { baseData, ...(baseDataBy ? { baseDataBy } : {}) })
      if (signal.timedOut) return { result: 'unrunnable', reason: 'timeout' }
      if (!started.ok) return { result: 'unrunnable', reason: 'sandbox', detail: started.error ?? 'the sandbox did not start' }
      type Addon = { base?: string; found?: boolean; version?: string }
      const status = (() => { try { return JSON.parse(started.text ?? '') as { state?: string; setupError?: string | null; blocked?: string | null; addon?: Addon | null; addons?: Addon[] | null } } catch { return null } })()
      if (!status || status.state !== 'running') return { result: 'unrunnable', reason: 'sandbox', detail: `the add-on did not start in the sandbox${status?.setupError ? `: ${status.setupError.slice(0, 200)}` : status?.blocked ? `: ${status.blocked.slice(0, 200)}` : ''}` }
      if (!adapter) {
        if (!status.addon?.found) return { result: 'unrunnable', reason: 'base-missing', detail: 'the base was not copied into the sandbox' }
        if (status.addon.version !== req.baseVersion) return { result: 'unrunnable', reason: 'base-version', detail: `the sandbox got ${status.addon.version || '?'}, not ${req.baseVersion}` }
      } else {
        // 适配拓展:按包名对 status.addons(不按下标),每个请求的原插件都要拷进来、版本对
        const got = Array.isArray(status.addons) ? status.addons : []
        for (const w of wanted) {
          const a = got.find((x) => !!x && typeof x === 'object' && x.base === w.id)
          if (!a?.found) return { result: 'unrunnable', reason: 'base-missing', detail: `the base "${w.id}" was not copied into the sandbox` }
          if (a.version !== w.version) return { result: 'unrunnable', reason: 'base-version', detail: `the sandbox got "${w.id}" ${a.version || '?'}, not ${w.version}` }
        }
      }
      const run = await runAddonSampleCases(samples.samples, (step) => (signal.timedOut ? Promise.resolve({ kind: 'infra' as const, error: 'timed out', timeout: true }) : o.sandbox.step(step.command, step.args)), { stopAtFirstFailure: true })
      if (signal.timedOut) return { result: 'unrunnable', reason: 'timeout' }
      if (run.infra) return { result: 'unrunnable', reason: run.infra.timeout ? 'timeout' : 'sandbox', detail: run.infra.error }
      const bad = run.cases.findIndex((c) => c.outcome !== 'passed')
      if (bad < 0) return { result: 'passed', cases: run.cases.length }
      const c = run.cases[bad]
      return { result: 'failed', case: c.name, index: bad, ...(c.step ? { step: c.step } : {}), expected: c.expected ?? '', got: c.got ?? '' }
    } finally {
      await o.sandbox.wipe(pkgId).catch(() => false)
    }
  }

  /** 跑一轮(排队;从轮到它开始计时;同一个请求在排 / 在跑就并进去)。永不抛错:出了岔子都是「跑不起来」。 */
  function run(asked: AddonSampleRequest): Promise<AddonSampleRun> {
    // 读数据的闸在 once() 里按清单的原插件包名收窄(包名读了清单才确定);这里只把请求规整好:适配拓展那两项再消毒一遍(测试直接调运行器)
    const req: AddonSampleRequest = { folder: asked.folder, id: asked.id, version: asked.version, baseVersion: asked.baseVersion, baseData: asked.baseData === true, ...addonSampleAdapterFields(asked) }
    // 去重键:单原插件的请求和以前同样五项;带了适配拓展那两项再多一段
    const key = JSON.stringify([req.folder, req.id, req.version, req.baseVersion, req.baseData, ...(req.bases || req.baseDataBy ? [req.bases ?? null, req.baseDataBy ?? null] : [])])
    const hit = inflight.get(key)
    if (hit) return hit
    const p = chain.then(async (): Promise<AddonSampleRun> => {
      if (disposed) return { result: 'unrunnable', reason: 'error', detail: 'Forsion is quitting' }
      const signal: Signal = { timedOut: false, phase: 'check' }
      const work = once(req, signal).catch((e): AddonSampleRun => ({ result: 'unrunnable', reason: 'error', detail: msg(e) }))
      let timer: ReturnType<typeof setTimeout> | undefined
      const timeout = new Promise<AddonSampleRun>((resolve) => {
        timer = setTimeout(() => { signal.timedOut = true; resolve({ result: 'unrunnable', reason: 'timeout', detail: `the samples did not finish within ${Math.round(roundMs / 1000)} s` }) }, roundMs)
      })
      const out = await Promise.race([work, timeout])
      clearTimeout(timer)
      if (signal.timedOut) {
        // 超时:已经在起沙箱 / 跑用例 → 停掉沙箱让还在等的那一步早点回来;还在拷包 → 不动(和拷贝同时删会删一半、拷一半),
        // 拷完它自己看到超时就收尾。等这一轮自己收拾完(清槽位)再轮到下一个
        if (signal.phase === 'sandbox' && signal.slot) await o.sandbox.wipe(signal.slot).catch(() => false)
        await work
      }
      const on = req.bases && req.bases.length > 1 ? `bases ${req.bases.map((b) => `${b.id} ${b.version}`).join(', ')}` : `base ${req.baseVersion}`
      o.log(`[addon-samples] ${req.id}@${req.version} on ${on}: ${out.result}${out.result === 'unrunnable' ? ` (${out.reason}${out.detail ? `: ${out.detail}` : ''})` : out.result === 'failed' ? ` (case "${out.case}")` : ''}`)
      return out
    })
    inflight.set(key, p)
    const forget = (): void => { if (inflight.get(key) === p) inflight.delete(key) }
    void p.then(forget, forget)
    chain = p.catch(() => {})
    return p
  }

  return {
    run,
    /** 别的活(「让 Tangu 适配」的宿主核对,addonRebase.ts;第 2 期第 6 步)和样例排同一个队、用同一个沙箱实例,互不顶掉。 */
    enqueue: <T>(fn: () => Promise<T>): Promise<T> => {
      const p = chain.then(() => (disposed ? Promise.reject(new Error('Forsion is quitting')) : fn()))
      chain = p.catch(() => {})
      return p
    },
    /** 退出时:后面排着的不再跑,正在跑的那个随沙箱一起收掉(main.ts 退出时也会 dispose 沙箱实例)。 */
    dispose: (): void => { disposed = true },
  }
}

export type AddonSampleRunner = ReturnType<typeof createAddonSampleRunner>
