// @vitest-environment happy-dom
/**
 * 「让 Tangu 适配」渲染层这一半(rebaseState.ts / rebase.ts / control.ts 的记录助手)不靠模型的单测,每条带负对照:
 *  ① 按钮什么时候出(没对上 / 数据格式变了 / 样例没过 / 适配拓展一边必需的没对上);别的状态、内置、没有安装目录的不出;
 *  ② 设置窗交给主窗的请求:形状不对的丢掉;
 *  ③ 结局 → 信:少了几处写进标题;说过的不再说;
 *  ④ 换上 / 换回时的本机记录:换回只写这个拓展的那几种 key(别的拓展同前缀的、别的命名空间的不碰);
 *  ⑤ 模型够不到「换上」:不是工具、不是命令、不在 ctx 里;唯一的调用方是收件箱卡;主进程只收主窗(静态核对,自带负对照)。
 *  ⑦ 换上后的再体检等拓展和原插件的 setup 都落定才判过(第 2 期第 7 步);⑧ 信发不出去时按 1 / 2 / 4 / 8 分钟再试(第 2 期第 7 步)。
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AmadeusPlugin } from '../types'
import { addonRebaseReason, parseAddonRebaseRequest, useAddonRebase, type RebaseJobView } from './rebaseState'
import { rebaseSurface, addonRebaseSessionConfig, addonSetupUnsettled, notifyAll, postCheckAddon, rebaseNotice, rebaseNoteText, rebaseNoticeKind, resetAddonRebaseForTest, type PostCheckIo } from './rebase'
import { postInboxMessage } from '../../../services/backendService'
import { useApp } from '../../../stores/appStore'

// ⑧ 只换掉发信这一个出口(引擎 / 云端收件箱),别的照真的走
vi.mock('../../../services/backendService', async (orig) => ({ ...(await orig<typeof import('../../../services/backendService')>()), postInboxMessage: vi.fn() }))
import { sanitizeExtends } from '../../../../../shared/amadeus/ipc'
import { extendsEntries } from '../../../../../../tangu-agent/src/contracts/addonRebase'
import { stickyDefaults } from '../../../../../../tangu-agent/src/contracts/sessionDefaults'
import { addonRebaseRecordKeys, restoreAddonRebaseRecords, snapshotAddonRebaseRecords } from './control'

const addon = (over: Partial<AmadeusPlugin> = {}): AmadeusPlugin => ({
  id: 'review-boost', name: 'Review boost', version: '1.0.0', dir: 'review-boost', extends: [{ id: 'flashcards' }], setup: () => {}, ...over,
} as unknown as AmadeusPlugin)
const st = (state: string, o: { required?: number; data?: number } = {}) => ({
  state, mismatched: { required: Array.from({ length: o.required ?? 0 }, () => ({}) as never), optional: [] }, ...(o.data ? { dataChanges: Array.from({ length: o.data }, () => ({ path: 'a', was: 'number', now: 'string' })) } : {}),
}) as Parameters<typeof addonRebaseReason>[1]

describe('① 按钮什么时候出', () => {
  it('没对上 / 数据格式变了 / 样例没过 → 出,按那种原因', () => {
    expect(addonRebaseReason(addon(), st('mismatch'))).toBe('mismatch')
    expect(addonRebaseReason(addon(), st('data-changed'))).toBe('data-changed')
    expect(addonRebaseReason(addon(), st('sample-failed'))).toBe('sample-failed')
    expect(addonRebaseReason(addon(), st('failed', { data: 1 }))).toBe('data-changed')
  })
  it('适配拓展「少一处」:一边必需的没对上才出;单原插件的「少一处」(只少可有可无的)不出', () => {
    const adapter = addon({ extends: [{ id: 'flashcards' }, { id: 'pomodoro' }] as never })
    expect(addonRebaseReason(adapter, st('partial', { required: 1 }))).toBe('partial')
    expect(addonRebaseReason(adapter, st('partial'))).toBeNull()
    expect(addonRebaseReason(addon(), st('partial', { required: 1 }))).toBeNull()
  })
  it('负对照:照常跑 / 加载失败(不是数据停的)/ 内置 / 没有安装目录又不是开发副本 / 不是拓展 → 不出', () => {
    for (const s of ['running', 'waiting', 'not-shown', 'faulted', 'off', 'base-missing']) expect(addonRebaseReason(addon(), st(s))).toBeNull()
    expect(addonRebaseReason(addon(), st('failed'))).toBeNull()
    expect(addonRebaseReason(addon({ builtin: true }), st('mismatch'))).toBeNull()
    expect(addonRebaseReason(addon({ dir: undefined }), st('mismatch'))).toBeNull()
    expect(addonRebaseReason(addon({ dir: undefined, dev: true }), st('mismatch'))).toBe('mismatch')
    expect(addonRebaseReason(addon({ extends: undefined }), st('mismatch'))).toBeNull()
  })
})

describe('② 交给主窗的请求', () => {
  it('收:start 带拓展 id;cancel / open / restore 带 16 位作业 id', () => {
    expect(parseAddonRebaseRequest(JSON.stringify({ op: 'start', addonId: 'review-boost' }))).toEqual({ op: 'start', addonId: 'review-boost' })
    expect(parseAddonRebaseRequest(JSON.stringify({ op: 'open', jobId: '0123456789abcdef' }))).toEqual({ op: 'open', jobId: '0123456789abcdef' })
  })
  it('负对照:没有「换上」这一种;作业 id 不对、坏 JSON 都丢', () => {
    expect(parseAddonRebaseRequest(JSON.stringify({ op: 'swap', jobId: '0123456789abcdef' }))).toBeNull()
    expect(parseAddonRebaseRequest(JSON.stringify({ op: 'cancel', jobId: '../x' }))).toBeNull()
    expect(parseAddonRebaseRequest('{')).toBeNull()
  })
})

const job = (over: Partial<RebaseJobView>): RebaseJobView => ({
  id: '0123456789abcdef', addon: { id: 'review-boost', packageId: 'review-boost', name: 'Review boost', version: '1.0.0' }, source: { kind: 'plain', dir: '/x' },
  copyDir: '/x/copy', bases: [{ id: 'flashcards', version: '2.0.0', dir: '/b' }], reason: 'mismatch', createdAt: 1, updatedAt: 1, phase: 'running', inbox: [], ...over,
})
const changes = (o: { lost?: number; demoted?: number; decl?: number } = {}) => ({
  baseline: 'known' as const, lost: Array.from({ length: o.lost ?? 0 }, () => ({ kind: 'signal', base: 'flashcards', target: 'reviewed', optional: false })),
  demoted: Array.from({ length: o.demoted ?? 0 }, () => ({ kind: 'signal', base: 'flashcards', target: 'x', optional: true })), added: [], retargeted: [], declarations: Array.from({ length: o.decl ?? 0 }, () => 'network +a'), samplesChanged: 0,
})

describe('③ 结局 → 信', () => {
  it('每种结局一种信;用户自己点的退回、已换上、在跑不发', () => {
    expect(rebaseNoticeKind({ phase: 'ready' })).toBe('ready')
    expect(rebaseNoticeKind({ phase: 'waiting-approval' })).toBe('approval')
    expect(rebaseNoticeKind({ phase: 'failed' })).toBe('failed')
    expect(rebaseNoticeKind({ phase: 'interrupted' })).toBe('interrupted')
    expect(rebaseNoticeKind({ phase: 'void' })).toBe('void')
    expect(rebaseNoticeKind({ phase: 'restored', failure: { code: 'post-check' } })).toBe('restored')
    for (const phase of ['running', 'verifying', 'swapped', 'expired', 'dismissed'] as const) expect(rebaseNoticeKind({ phase })).toBeNull()
    expect(rebaseNoticeKind({ phase: 'restored', failure: { code: 'user' } })).toBeNull()
  })
  it('适配好了:少了几处写进标题(负对照:一处没少就是「适配好了」)', () => {
    const verify = (c: ReturnType<typeof changes>) => ({ at: 1, pass: true, problems: [], samples: { source: 'none' as const, result: 'none' as const }, changes: c, check: null })
    expect(rebaseNotice(job({ phase: 'ready', verify: verify(changes({ lost: 1 })) }), 'ready').title).toBe('「Review boost」适配好了，但少了 1 处')
    expect(rebaseNotice(job({ phase: 'ready', verify: verify(changes({ demoted: 2 })) }), 'ready').title).toContain('2 处改成了可有可无')
    expect(rebaseNotice(job({ phase: 'ready', verify: verify(changes({ decl: 1 })) }), 'ready').title).toContain('多要了 1 项')
    expect(rebaseNotice(job({ phase: 'ready', verify: verify(changes()) }), 'ready').title).toBe('「Review boost」适配好了')
  })
  it('没适配成:写原因(Tangu 说做不到 / 核对没过 / 超时)', () => {
    expect(rebaseNotice(job({ phase: 'failed', failure: { code: 'cannot', tangu: 'the feature is gone' } }), 'failed').body).toContain('Tangu 没能适配')
    expect(rebaseNotice(job({ phase: 'failed', failure: { code: 'timeout' } }), 'failed').body).toContain('30')
    expect(rebaseNotice(job({ phase: 'failed', failure: { code: 'checks', detail: 'hook x: mismatch' } }), 'failed').body).toContain('核对')
  })
})

describe('④ 换上 / 换回时的本机记录', () => {
  beforeEach(() => localStorage.clear())
  it('换回只写这个拓展的那几种 key;别的拓展同前缀的、别的命名空间的不碰', () => {
    const a = addon()
    localStorage.setItem('forsion.pluginAddons.hold.review-boost', 'held')
    localStorage.setItem('forsion.pluginAddons.samples.v1.review-boost', 'results')
    const snap = snapshotAddonRebaseRecords(a)!
    expect(Object.keys(snap).sort()).toEqual(addonRebaseRecordKeys(a).sort())
    // 换上后被改掉
    localStorage.removeItem('forsion.pluginAddons.hold.review-boost')
    localStorage.setItem('forsion.pluginAddons.samples.v1.review-boost', 'new')
    localStorage.setItem('forsion.pluginAddons.hold.review-boost-2', 'other add-on')
    // 主进程交回来的原文里混进了别人的 key(负对照:不该被写)
    const back = { ...snap, 'forsion.pluginAddons.hold.review-boost-2': null, 'amadeus.secret': 'x', 'forsion.pluginAddons.dataOk.v1.review-boost~market-1': '{"v":1}' }
    restoreAddonRebaseRecords(a, back)
    expect(localStorage.getItem('forsion.pluginAddons.hold.review-boost')).toBe('held')
    expect(localStorage.getItem('forsion.pluginAddons.samples.v1.review-boost')).toBe('results')
    expect(localStorage.getItem('forsion.pluginAddons.hold.review-boost-2')).toBe('other add-on')
    expect(localStorage.getItem('amadeus.secret')).toBeNull()
    // 适配拓展的数据确认按 <拓展>~<原插件> 记:这一种收
    expect(localStorage.getItem('forsion.pluginAddons.dataOk.v1.review-boost~market-1')).toBe('{"v":1}')
  })

  it('商店同版本重装(R1 P0-5):只写回从重装开始到现在没被别处改过的键;下载期间另一个窗口点的「仍然启用」留着', () => {
    const a = addon()
    const OK = 'forsion.pluginAddons.samplesOk.v1.review-boost'
    const RES = 'forsion.pluginAddons.samples.v1.review-boost'
    const HOLD = 'forsion.pluginAddons.hold.review-boost'
    // 重装开始那一刻(适配过的那份在用):样例结论是适配副本的,没放行过
    localStorage.setItem(RES, 'adapted results')
    localStorage.setItem(HOLD, 'adapted hold')
    const since = snapshotAddonRebaseRecords(a)!
    // 下载期间:另一个窗口点了样例没过那一行的「仍然启用」,还删了熔断那条
    localStorage.setItem(OK, 'waived during download')
    localStorage.removeItem(HOLD)
    // 主进程交回来的:换上适配副本之前的原文
    const back = { [OK]: null, [RES]: 'store results', [HOLD]: 'store hold' }
    restoreAddonRebaseRecords(a, back, { reinstall: true, since })
    expect(localStorage.getItem(OK)).toBe('waived during download') // 别处改过:不拿旧记录盖掉
    expect(localStorage.getItem(HOLD)).toBeNull() // 别处删了:不写回来
    expect(localStorage.getItem(RES)).toBe('store results') // 没人动过:照旧写回换上前的原文
  })

  it('商店同版本重装(F2 返修第二轮第 5 条):没拍到 since,或 since 里没有这把 key → 此刻有值的不覆盖,只补空的', () => {
    const a = addon()
    const OK = 'forsion.pluginAddons.samplesOk.v1.review-boost'
    const RES = 'forsion.pluginAddons.samples.v1.review-boost'
    const HOLD = 'forsion.pluginAddons.hold.review-boost'
    const PAIR = 'forsion.pluginAddons.dataOk.v1.review-boost~flashcards'
    const back = { [OK]: 'store waiver', [RES]: 'store results', [HOLD]: null, [PAIR]: 'store pair' }
    // ① 没拍到 since(重装开始时读不了存储):此刻有值的(用户设过的)留着,空的补上
    localStorage.setItem(OK, 'user waived')
    localStorage.setItem(HOLD, 'current hold')
    restoreAddonRebaseRecords(a, back, { reinstall: true })
    expect(localStorage.getItem(OK)).toBe('user waived')
    expect(localStorage.getItem(HOLD)).toBe('current hold') // 交回来的是「删掉」也不删此刻有的
    expect(localStorage.getItem(RES)).toBe('store results')
    expect(localStorage.getItem(PAIR)).toBe('store pair')
    // ② since 拍到了,但里头没有这把 key(这一对 dataOk 是重装开始后才出现的):有值不覆盖
    localStorage.clear()
    const since = { [OK]: null, [RES]: null, [HOLD]: null }
    localStorage.setItem(PAIR, 'set after the reinstall began')
    restoreAddonRebaseRecords(a, back, { reinstall: true, since })
    expect(localStorage.getItem(PAIR)).toBe('set after the reinstall began')
    expect(localStorage.getItem(OK)).toBe('store waiver') // since 里是空、此刻也空:没人动过,写回
  })

  it('不带 since(退回适配前 / 换上后没过自动换回):照旧整份写回', () => {
    const a = addon()
    const OK = 'forsion.pluginAddons.samplesOk.v1.review-boost'
    localStorage.setItem(OK, 'changed after the swap')
    restoreAddonRebaseRecords(a, { [OK]: null })
    expect(localStorage.getItem(OK)).toBeNull()
  })

  it('requires an observed snapshot value to restore a record during Undo reinstall', () => {
    const a = addon()
    const hold = 'forsion.pluginAddons.hold.review-boost'
    const waiver = 'forsion.pluginAddons.samplesOk.v1.review-boost'
    restoreAddonRebaseRecords(a, { [hold]: 'old pause', [waiver]: 'old waiver' }, { since: { [waiver]: null } })
    expect(localStorage.getItem(hold)).toBeNull()
    expect(localStorage.getItem(waiver)).toBe('old waiver')
  })
})

describe('④b 商店来的拓展:换上前后读原插件数据的判定一致(给 / 不给 / 没表态三档)', () => {
  // 宿主从磁盘认插件:运行身份 = 文件夹名(商店的是 market-<条目 id>),包名 = manifest.id,extends 照抄。
  // 换上守住的就是这三样(文件夹不换、manifest.id 不变、extends 的原插件集合不变;主进程 addonRebase.test 的商店那条与身份几条钉住)。
  const asPlugin = (folder: string, manifest: { id: string; extends: unknown }) => ({ id: folder, packageId: manifest.id, dev: false, extends: [manifest.extends] } as never)
  const before = { id: 'review-boost', extends: { id: 'flashcards', minVersion: '1.0.0' } }
  const after = { id: 'review-boost', extends: { id: 'flashcards', minVersion: '2.0.0' } } // 适配后最低版本往上调:允许
  const folder = 'market-0f8f3c1e-2d4b-4c6a-9b1e-7a2f5d3c4b1a'
  const plugins = [{ id: 'flashcards', packageId: 'flashcards' }, { id: folder, packageId: 'review-boost' }]
  it('三档逐一:换上前后一样', async () => {
    const { addonBaseDataAllowed, setAddonDataGrantForTest } = await import('./data')
    try {
      for (const tier of [true, false, undefined]) {
        // 用户的选择按(运行身份, 原插件包名)存
        setAddonDataGrantForTest((id, base) => (id === folder && base === 'flashcards' ? tier : undefined))
        const v0 = addonBaseDataAllowed(asPlugin(folder, before), plugins, 'flashcards')
        const v1 = addonBaseDataAllowed(asPlugin(folder, after), plugins, 'flashcards')
        expect({ tier, v0, v1 }).toEqual({ tier, v0: tier === true, v1: tier === true })
      }
    } finally { setAddonDataGrantForTest(null) }
  })
  it('负对照:要是换成了另一个文件夹(另一个运行身份),「给」那一档就丢了 —— 换上恰恰不许换文件夹', async () => {
    const { addonBaseDataAllowed, setAddonDataGrantForTest } = await import('./data')
    try {
      setAddonDataGrantForTest((id, base) => (id === folder && base === 'flashcards' ? true : undefined))
      expect(addonBaseDataAllowed(asPlugin(folder, after), plugins, 'flashcards')).toBe(true)
      expect(addonBaseDataAllowed(asPlugin('market-11111111-2222-3333-4444-555555555555', after), plugins, 'flashcards')).toBe(false)
    } finally { setAddonDataGrantForTest(null) }
  })
})

// ── ⑤ 模型够不到「换上」 ─────────────────────────────────────────────────────────
const GENESIS = join(__dirname, '../../../../../..')
function walk(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    if (n === 'node_modules' || n === 'dist' || n.startsWith('.')) continue
    const p = join(dir, n)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (/\.(ts|tsx|cjs|mjs|js)$/.test(n) && !/\.test\.(ts|tsx)$/.test(n)) out.push(p)
  }
  return out
}
/** 一份源码里有没有通向「换上」的东西:IPC 名、桥、换上函数。 */
const reachesSwap = (text: string): boolean => /addons:rebase:swap|addonsRebase\s*[?!]?\.\s*swap|swapAddonRebase/.test(text)

describe('⑤ 模型够不到「换上」(静态核对)', () => {
  it('负对照:核对认得出它要找的东西', () => {
    expect(reachesSwap('ctx.addonsRebase.swap(id)')).toBe(true)
    expect(reachesSwap('window.tangu?.addonsRebase?.swap(id)')).toBe(true)
    expect(reachesSwap("ipcRenderer.invoke('addons:rebase:swap', id)")).toBe(true)
    expect(reachesSwap('addonsRebase.list()')).toBe(false)
  })
  it('引擎(工具、命令、技能)里没有', () => {
    const hits = walk(join(GENESIS, 'tangu-agent/src')).filter((f) => reachesSwap(readFileSync(f, 'utf8')))
    expect(hits.map((f) => relative(GENESIS, f))).toEqual([])
  })
  it('渲染层里只有收件箱卡调「换上」(定义在 rebase.ts,桥的类型在 types.ts);插件的 ctx、命令表、沙箱窗口都没有', () => {
    const src = join(GENESIS, 'desktop/frontend/src')
    const hits = walk(src).filter((f) => reachesSwap(readFileSync(f, 'utf8'))).map((f) => relative(src, f)).sort()
    expect(hits).toEqual([join('amadeus', 'plugins', 'addons', 'rebase.ts'), join('components', 'AddonRebaseCard.tsx')])
    const rebase = readFileSync(join(src, 'amadeus/plugins/addons/rebase.ts'), 'utf8')
    // rebase.ts 里「换上」只经桥的 swap 这一处
    expect((rebase.match(/\.swap\(/g) ?? []).length).toBe(1)
  })
  it('主进程:换上的 IPC 只收主窗(rebaseMain);设置窗交过来的请求里没有「换上」', () => {
    const main = readFileSync(join(GENESIS, 'desktop/electron/main.ts'), 'utf8')
    const handler = main.slice(main.indexOf("ipcMain.handle('addons:rebase:swap'"), main.indexOf("ipcMain.handle('addons:rebase:restore'"))
    expect(handler).toContain('rebaseMain(e)')
    expect(main).toMatch(/const rebaseMain = \(e: Electron\.IpcMainInvokeEvent\): boolean => isTrustedSender\(e\) && !!addonRebase && !!mainWindow && !mainWindow\.isDestroyed\(\) && e\.sender === mainWindow\.webContents/)
  })
})

describe('⑥ 交付前评审(Codex 12-11 第二轮)之后补的', () => {
  it('后台会话的审批档最多到「替我批准」:full-auto / 自定义 → auto-edit,只读照旧;负对照:不封顶时 full-auto 原样过去', () => {
    const cfg = (m: string | undefined) => addonRebaseSessionConfig(m ? { lastApprovalMode: m } as never : null, '/tmp/copy')
    expect(cfg('full-auto')).toMatchObject({ approvalMode: 'auto-edit', execMode: 'host', cwd: '/tmp/copy' })
    expect(cfg('custom').approvalMode).toBe('auto-edit')
    expect(cfg('auto-edit').approvalMode).toBe('auto-edit')
    expect(cfg('readonly').approvalMode).toBe('readonly')
    expect(cfg(undefined).approvalMode).toBe('auto-edit')
    // 负对照:起步档本身确实会把 full-auto 带过来(封顶是 addonRebaseSessionConfig 做的,不是 stickyDefaults 本来就不给)
    expect(stickyDefaults({ lastApprovalMode: 'full-auto' } as never, true).approvalMode).toBe('full-auto')
  })
  it('最低版本的读法和载入器一字不差(契约 extendsEntries ↔ 载入器 sanitizeExtends)', () => {
    for (const v of ['1.0.0', ' 2.0.0 ', 'v1.2', '1.1.0-beta.1', '1.0.0+build.1', '1.2.3.4', '1.2.3.4.5', '2.invalid', '', '  ', 'latest', `1.${'0'.repeat(40)}`]) {
      const loader = sanitizeExtends({ id: 'a', minVersion: v }).bases[0]?.minVersion
      const contract = extendsEntries({ extends: { id: 'a', minVersion: v } })[0]?.minVersion
      expect({ v, contract }).toEqual({ v, contract: loader })
    }
  })
})

describe('⑦ 换上后的再体检等拓展和原插件的 setup 都落定才判过(第 2 期第 7 步)', () => {
  /** 假的读口:t = 从再体检开始过了多少毫秒(sleep 推时钟),script(t) 给那一刻的状态和还没落定的那几个。 */
  const io = (script: (t: number) => { state: string; required?: number; setupError?: string; unsettled?: string[] }): PostCheckIo & { t: () => number } => {
    let t = 0
    return {
      t: () => t,
      plugin: () => addon(),
      status: () => { const x = script(t); return { state: x.state, setupError: x.setupError, mismatched: { required: Array.from({ length: x.required ?? 0 }, () => ({}) as never), optional: [] } } as never },
      unsettled: () => script(t).unsettled ?? [],
      sleep: async (ms) => { t += ms },
      now: () => t,
    }
  }
  it('原插件的 async setup 还没落定(命令没登记,等它登记):不先判过;落定后命令真没了 → 没过', async () => {
    const r = await postCheckAddon('review-boost', io((t) => (t < 10_000 ? { state: 'waiting', unsettled: ['flashcards'] } : { state: 'mismatch', required: 1 })))
    expect(r.pass).toBe(false)
    expect(r.detail).toContain('mismatch')
  })
  it('落定后对得上 → 过(而且是在落定之后才判的)', async () => {
    const f = io((t) => (t < 10_000 ? { state: 'waiting', unsettled: ['flashcards'] } : { state: 'running' }))
    expect(await postCheckAddon('review-boost', f)).toEqual({ pass: true, detail: 'running' })
    expect(f.t()).toBeGreaterThanOrEqual(10_000)
  })
  it('拓展自己的 setup 没落定也等;一直不落定 → 超时算没过,不判过', async () => {
    const f = io(() => ({ state: 'waiting', unsettled: ['review-boost'] }))
    const r = await postCheckAddon('review-boost', f)
    expect(r.pass).toBe(false)
    expect(f.t()).toBeGreaterThanOrEqual(120_000)
  })
  it('没过的那几种不等落定:加载失败当场判没过', async () => {
    const f = io(() => ({ state: 'failed', setupError: 'boom', unsettled: ['flashcards'] }))
    const r = await postCheckAddon('review-boost', f)
    expect(r.pass).toBe(false)
    expect(r.detail).toContain('boom')
    expect(f.t()).toBeLessThan(5_000)
  })
  it('一直不落定的那几个写进原因(说是谁没起来完)', async () => {
    const r = await postCheckAddon('review-boost', io(() => ({ state: 'waiting', unsettled: ['flashcards'] })))
    expect(r.detail).toContain('Review boost') // 假读口里每个 id 都叫这个名字
    expect(r.detail).toContain('没起来完')
  })
  it('等过落定、之后状态一直在变到超时:原因说超时,不说「没起来完」', async () => {
    const r = await postCheckAddon('review-boost', io((t) => (t < 5_000 ? { state: 'waiting', unsettled: ['flashcards'] } : { state: Math.floor(t / 500) % 2 ? 'running' : 'partial' })))
    expect(r.pass).toBe(false)
    expect(r.detail).not.toContain('没起来完')
  })
  it('真读口(addonSetupUnsettled):只算开着的;原插件关着 / 适配拓展只开着一边时不干等(负对照:不按开着过滤就会等关着的那个)', () => {
    const base = (id: string) => ({ id, name: id, version: '2.0.0', dir: id, setup: () => {} }) as unknown as AmadeusPlugin
    const pair = addon({ extends: [{ id: 'flashcards' }, { id: 'calendar' }] })
    const plugins = [base('flashcards'), base('calendar'), pair]
    const notYet = (id: string) => id === 'review-boost' // settled():拓展自己落定了,两个原插件都还没
    expect(addonSetupUnsettled(pair, { plugins, activeIds: ['flashcards', 'calendar', 'review-boost'] }, notYet)).toEqual(['flashcards', 'calendar'])
    expect(addonSetupUnsettled(pair, { plugins, activeIds: ['flashcards', 'review-boost'] }, notYet)).toEqual(['flashcards'])
    expect(addonSetupUnsettled(pair, { plugins, activeIds: [] }, notYet)).toEqual([])
    // 拓展自己没开(关着 / 只跑原版):不等开着的原插件(负对照:不先看拓展开没开就会等 flashcards)
    expect(addonSetupUnsettled(pair, { plugins, activeIds: ['flashcards', 'calendar'] }, () => false)).toEqual([])
    expect(addonSetupUnsettled(addon(), { plugins: [base('flashcards'), addon()], activeIds: ['flashcards', 'review-boost'] }, () => true)).toEqual([])
    expect(addonSetupUnsettled(addon(), { plugins: [base('flashcards'), addon()], activeIds: ['flashcards', 'review-boost'] }, (id) => id === 'flashcards')).toEqual(['review-boost'])
  })
  it('等着的原插件这一趟 setup 失败了(R3 P1-8):拓展跟着停成 base-off、自己没有报错,也判没过、写明是哪个原插件', async () => {
    const f = io((t) => (t < 4_000 ? { state: 'waiting', unsettled: ['flashcards'] } : { state: 'base-off' }))
    const r = await postCheckAddon('review-boost', { ...f, setupError: (id) => (id === 'flashcards' && f.t() >= 4_000 ? 'base exploded' : undefined) })
    expect(r.pass).toBe(false)
    expect(r.detail).toContain('base exploded')
    expect(r.detail).toContain('Review boost') // 假读口里每个 id 都叫这个名字
  })
  it('换上之前就开始等、头一眼就没落定的原插件(sleep 之前)失败了:同样判没过', async () => {
    const f = io((t) => (t === 0 ? { state: 'waiting', unsettled: ['flashcards'] } : { state: 'base-off' }))
    const r = await postCheckAddon('review-boost', { ...f, setupError: (id) => (id === 'flashcards' && f.t() > 0 ? 'base exploded' : undefined) })
    expect(r.pass).toBe(false)
    expect(r.detail).toContain('base exploded')
  })
  it('原插件不是这一趟在等的(之前就带着报错 / 用户自己关的):照旧按 base-off 判过(负对照:不看「这一趟等过」就会误判)', async () => {
    const f = io(() => ({ state: 'base-off' }))
    expect(await postCheckAddon('review-boost', { ...f, setupError: (id) => (id === 'flashcards' ? 'old error' : undefined) })).toEqual({ pass: true, detail: 'base-off' })
  })
  it('留着(第 2 期第 7 步记下,没改):拓展换上后停在关着 / 原插件关着 / 只跑原版 / 原插件没装,再体检照旧判过 —— 钉住现状,改这条要连同说明一起改', async () => {
    for (const state of ['off', 'base-off', 'original-only', 'base-missing']) {
      const r = await postCheckAddon('review-boost', io(() => ({ state })))
      expect(r).toEqual({ pass: true, detail: state })
    }
  })
  it('都落定了、照常跑:和以前一样,两次一样就判过', async () => {
    const f = io(() => ({ state: 'running' }))
    expect(await postCheckAddon('review-boost', f)).toEqual({ pass: true, detail: 'running' })
    expect(f.t()).toBeLessThan(5_000)
  })
})

describe('⑧ 信发不出去(第 2 期第 7 步)', () => {
  const post = vi.mocked(postInboxMessage)
  let toast: ReturnType<typeof vi.spyOn>
  const report = vi.fn(async () => ({ ok: true }))
  beforeEach(() => {
    resetAddonRebaseForTest()
    post.mockReset()
    report.mockClear()
    toast = vi.spyOn(useApp.getState(), 'toast').mockImplementation(() => {})
    ;(window as unknown as { tangu?: unknown }).tangu = { addonsRebase: { report } }
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(1_000_000)
  })
  afterEach(() => {
    vi.useRealTimers()
    toast.mockRestore()
    delete (window as unknown as { tangu?: unknown }).tangu
    useAddonRebase.setState({ jobs: [] })
  })
  it('信发不出去:第一次弹一句,之后按 1 / 2 / 4 / 8 分钟再试,不到点不试;第 5 次还不成记成说过(不带信的 id),之后不再发', async () => {
    post.mockResolvedValue({ ok: false, id: '' } as never)
    useAddonRebase.setState({ jobs: [job({ phase: 'ready' })] })
    const t0 = 1_000_000
    const at = [0, 60_000, 180_000, 420_000, 900_000] // 累计:1、2、4、8 分钟的间隔
    for (const [i, dt] of at.entries()) {
      if (i) { vi.setSystemTime(t0 + dt - 1); await notifyAll(); expect(post).toHaveBeenCalledTimes(i) }
      vi.setSystemTime(t0 + dt); await notifyAll(); expect(post).toHaveBeenCalledTimes(i + 1)
    }
    expect(toast).toHaveBeenCalledTimes(1)
    expect(report).toHaveBeenCalledTimes(1)
    expect(report).toHaveBeenCalledWith('0123456789abcdef', { noticed: 'ready' })
    useAddonRebase.setState({ jobs: [job({ phase: 'ready', noticed: 'ready' })] }) // 主进程记下「说过了」后镜像过来的样子
    vi.setSystemTime(t0 + 10 * 60 * 60_000); await notifyAll()
    expect(post).toHaveBeenCalledTimes(5)
  })
  it('再试时发出去了:报说过 + 信的 id,计数清零;同一作业换了一种结局从第一次算(又弹一句)', async () => {
    post.mockResolvedValueOnce({ ok: false, id: '' } as never).mockResolvedValueOnce({ ok: true, id: 'letter-1' } as never)
    useAddonRebase.setState({ jobs: [job({ phase: 'ready' })] })
    await notifyAll()
    vi.setSystemTime(1_000_000 + 60_000); await notifyAll()
    expect(report).toHaveBeenLastCalledWith('0123456789abcdef', { noticed: 'ready', inbox: 'letter-1' })
    expect(toast).toHaveBeenCalledTimes(1)
    post.mockResolvedValue({ ok: false, id: '' } as never)
    useAddonRebase.setState({ jobs: [job({ phase: 'failed', noticed: 'ready', failure: { code: 'checks', detail: 'x' } })] })
    await notifyAll()
    expect(post).toHaveBeenCalledTimes(3)
    expect(toast).toHaveBeenCalledTimes(2)
    await notifyAll() // 不到 1 分钟:不试
    expect(post).toHaveBeenCalledTimes(3)
  })
})

describe('⑨ 卡上「Tangu：」那句(12-11 走查)', () => {
  it('中文句子里的英文 hook 换成「挂接」,行内代码里的不动、收尾反引号还在;英文原样', async () => {
    const { parseAddonRebaseResult } = await import('../../../../../../tangu-agent/src/contracts/addonRebase')
    const r = parseAddonRebaseResult('已将“生成后提示”的必需命令 hook 改好了。\n\nResult: adapted - 已将生成后提示 hook 指向新命令 `flashcards-generate`')!
    expect(rebaseNoteText(r.text)).toBe('已将生成后提示挂接指向新命令 `flashcards-generate`')
    expect(rebaseNoteText('2 个 hooks 跟到了新命令，`ctx.base.hook` 没动')).toBe('2 个挂接跟到了新命令，`ctx.base.hook` 没动')
    expect(rebaseNoteText('把 onReady hook 改成 after')).toBe('把 onReady 挂接改成 after')
    expect(rebaseNoteText('pointed the hook at `flashcards-generate`')).toBe('pointed the hook at `flashcards-generate`')
    expect(rebaseNoteText('Hooked 不算')).toBe('Hooked 不算')
    expect(rebaseNoteText('改了 ctx.base.hooks 和 pre-hook 的写法')).toBe('改了 ctx.base.hooks 和 pre-hook 的写法')
  })
})

describe('G2 B10 reinstall recovery after the plugin inventory loaded', () => {
  const key = 'forsion.pluginAddons.hold.review-boost'
  const row = { jobId: '0123456789abcdef', addonId: 'review-boost', records: { [key]: 'original' }, since: { [key]: null } }
  const ack = vi.fn(async (_id: string) => ({ ok: false }))
  beforeEach(() => {
    localStorage.clear()
    ack.mockClear()
    ;(window as any).tangu = { addonsRebase: { pendingRecords: async () => [row, { ...row, addonId: 'gone', jobId: '1111111111111111' }], ackPendingRecords: ack } }
  })
  afterEach(() => { vi.restoreAllMocks(); delete (window as any).tangu; localStorage.clear() })

  it.each(['undone', 'unreadable'])('G3 C2 skips a job %s while awaiting the previous ACK', async (state) => {
    const { recoverPendingAddonRecords } = await import('./rebaseState')
    const first = { ...row, addonId: 'gone', jobId: '1111111111111111' }
    let pending = true
    ;(window as any).tangu.addonsRebase.pendingRecords = async () => {
      if (pending) return [first, row]
      if (state === 'unreadable') throw Error('read failed')
      return []
    }
    ack.mockImplementationOnce(async () => {
      pending = false
      localStorage.removeItem(key) // undo restored the blank value
      return { ok: true }
    })
    await recoverPendingAddonRecords(() => [addon()], () => true)
    expect(localStorage.getItem(key)).toBeNull()
    expect(ack.mock.calls.flat()).toEqual([first.jobId])
  })

  it('G2 B10 failed ack and a later user deletion: ack again without replay, also acknowledge absent plugins', async () => {
    const m = await import('./rebaseState')
    await m.recoverPendingAddonRecords(() => [addon()], () => true)
    expect(localStorage.getItem(key)).toBe('original')
    localStorage.removeItem(key)
    await m.recoverPendingAddonRecords(() => [addon()], () => true)
    expect(localStorage.getItem(key)).toBeNull()
    expect(ack.mock.calls.flat()).toEqual([row.jobId, '1111111111111111', row.jobId, '1111111111111111'])
  })

  it('G2 B10 a failed local write stays pending and does not block the next job', async () => {
    const m = await import('./rebaseState')
    const save = localStorage.setItem.bind(localStorage)
    vi.spyOn(localStorage, 'setItem').mockImplementation((k, v) => { if (k === key) throw Error('full'); save(k, v) })
    await m.recoverPendingAddonRecords(() => [addon()], () => true)
    expect(ack.mock.calls.flat()).toEqual(['1111111111111111'])
    vi.restoreAllMocks()
    await m.recoverPendingAddonRecords(() => [addon()], () => true)
    expect(localStorage.getItem(key)).toBe('original')
  })

  it('G2 B10 immediate store restore also prevents a later startup replay', async () => {
    const m = await import('./rebaseState')
    const pending = m.applyReinstallRecords(addon(), row)
    expect(localStorage.getItem(key)).toBe('original')
    localStorage.removeItem(key)
    await pending
    await m.recoverPendingAddonRecords(() => [addon()], () => true)
    expect(localStorage.getItem(key)).toBeNull()
    expect(ack.mock.calls.flat()).toEqual([row.jobId, row.jobId, '1111111111111111'])
  })
})

it('G2 B registers both recovery probes and the update fault suite', () => {
  const table = require('../../../../../scripts/lib/addon-final-table.cjs')
  expect.soft(table.REBASE_IDS).toEqual(expect.arrayContaining(['RBG1', 'RBG2']))
  expect(Object.values(table.UNIT_FILES)).toContainEqual(['desktop', 'electron/marketPluginUpdates.faults.test.ts'])
})

it('offers a deep recheck for a paused rule and sends only the affected replacement commands', async () => {
  expect(addonRebaseReason(addon({ deep: {} as never }), st('confirm'))).toBe('confirm')
  expect(addonRebaseReason(addon(), st('confirm'))).toBeNull()
  const { setAddonsEnabledForTest } = await import('./flag')
  setAddonsEnabledForTest(true)
  window.tangu = { pluginAddonPointsEnabled: () => true } as typeof window.tangu
  const { noteAddonSurface } = await import('./surface')
  const obs = { packageId: 'notes', baseId: 'notes', events: [], views: [], logged: [] }
  const from = { name: 'records', kind: 'data' as const, version: 1 }
  const to = { ...from, version: 2 }
  noteAddonSurface({ ...obs, version: '1', commands: ['export', 'other'], points: [from] }, { transition: true })
  noteAddonSurface({ ...obs, version: '2', commands: ['new'], points: [to] }, { transition: true })
  const result = rebaseSurface(addon({ id: 'notes', version: '2' }), ['export'])
  setAddonsEnabledForTest(undefined)
  delete window.tangu
  expect(result).toMatchObject({
    oldVersion: '1', surface: { points: { changed: [{ from, to }] }, replace: { added: [], removed: ['export'] } },
  })
})
