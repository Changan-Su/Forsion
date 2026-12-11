// @vitest-environment happy-dom
/**
 * 「让 Tangu 适配」渲染层这一半(rebaseState.ts / rebase.ts / control.ts 的记录助手)不靠模型的单测,每条带负对照:
 *  ① 按钮什么时候出(没对上 / 数据格式变了 / 样例没过 / 适配拓展一边必需的没对上);别的状态、内置、没有安装目录的不出;
 *  ② 设置窗交给主窗的请求:形状不对的丢掉;
 *  ③ 结局 → 信:少了几处写进标题;说过的不再说;
 *  ④ 换上 / 换回时的本机记录:换回只写这个拓展的那几种 key(别的拓展同前缀的、别的命名空间的不碰);
 *  ⑤ 模型够不到「换上」:不是工具、不是命令、不在 ctx 里;唯一的调用方是收件箱卡;主进程只收主窗(静态核对,自带负对照)。
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import type { AmadeusPlugin } from '../types'
import { addonRebaseReason, parseAddonRebaseRequest, type RebaseJobView } from './rebaseState'
import { addonRebaseSessionConfig, rebaseNotice, rebaseNoticeKind } from './rebase'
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
    expect(rebaseNotice(job({ phase: 'failed', failure: { code: 'cannot', tangu: 'the feature is gone' } }), 'failed').body).toContain('the feature is gone')
    expect(rebaseNotice(job({ phase: 'failed', failure: { code: 'timeout' } }), 'failed').body).toContain('30')
    expect(rebaseNotice(job({ phase: 'failed', failure: { code: 'checks', detail: 'hook x: mismatch' } }), 'failed').body).toContain('hook x: mismatch')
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
