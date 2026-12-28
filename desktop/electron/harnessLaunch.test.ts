/**
 * 台架一律经 scripts/lib/launch-electron.cjs 起 Electron(macOS 上它追加 -ApplePersistenceIgnoreState YES,
 * 否则共用的 Electron.app 崩过一次后,之后每个台架都卡在「重新打开窗口」模态框里,firstWindow 超时)。
 * 这里钉住:scripts/ 里没有脚本再直接从 playwright-core 解构 _electron。
 */
import { readdirSync, readFileSync, realpathSync } from 'fs'
import { tmpdir } from 'os'
import { join, parse, sep } from 'path'
import { parseArgs, type ParseArgsConfig } from 'node:util'
import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defaultWorkspaceDir, setDevMode } from './forsionHome'
const { workspaceEnv } = require('../scripts/lib/launch-electron.cjs') as { workspaceEnv: (env?: NodeJS.ProcessEnv) => NodeJS.ProcessEnv | undefined }

const SCRIPTS = join(__dirname, '../scripts')
const ALLOWED = new Set([
  'lib/launch-electron.cjs', // 入口本身
  'env-install.windows-probe.cjs', // 只在 Windows CI 上跑,flag 只对 macOS 有意义
])

describe('Electron 台架启动入口', () => {
  it('笔记退出只测明确的延时，其他离开方式仍可指定延时', () => {
    const source = readFileSync(join(SCRIPTS, 'unsaved-exit.check.cjs'), 'utf8')
    // 只求值参数解析，避免加载脚本入口启动 Electron。
    const code = source.slice(source.indexOf('const files ='), source.indexOf('function fixture('))
    const plan = (...args: string[]) => runInNewContext(code + '\nplan()', {
      parseArgs: (options: ParseArgsConfig) => parseArgs({ ...options, args }),
    }) as { trials: { mode: string; delay: number; untouched?: boolean; race?: boolean }[]; jobs: number }
    const { trials, jobs } = plan('--kind=note')
    expect(jobs).toBe(1)
    expect(trials.map(t => [t.mode, t.race ? 'race' : t.untouched ? 'untouched' : t.delay])).toEqual([
      ['exit', 0], ['exit', 300], ['exit', 1500], ['quit', 0], ['close', 0], ['reload', 0], ['exit', 'untouched'], ['exit', 'race'],
    ])
    expect(plan('--kind=note', '--case=race').trials).toHaveLength(1)
    expect(plan('--kind=note', '--case=edit').trials).toHaveLength(6)
    expect(plan('--kind=board,db').trials).toHaveLength(10)
    expect(() => plan('--kind=note', '--mode=exit', '--delay=0,1000')).toThrow(/--delay/)
    expect(plan('--kind=note', '--mode=reload', '--delay=1000').trials).toHaveLength(1)
    expect(plan('--kind=board', '--mode=exit', '--case=edit', '--delay=100').trials).toHaveLength(1)
  })

  it('笔记立即 quit 也要核对文件原字节，重开并恢复，关窗和重载仍核对已保存正文', async () => {
    const source = readFileSync(join(SCRIPTS, 'unsaved-exit.check.cjs'), 'utf8')
    const start = source.indexOf("    if (kind === 'note') {", source.indexOf('async function trial('))
    const code = source.slice(start, source.indexOf("\n    if (mode === 'exit' || mode === 'quit')", start))
    const launch = vi.fn(async () => 'window')
    const checkReopenedNote = vi.fn()
    const verify = (mode: string, text: string, delay = 0) => runInNewContext(`(async () => { ${code} })()`, {
      kind: 'note', mode, delay, untouched: false, file: 'Work.md', noteText: 'Draft', noteLatest: 'Draft LASTEDIT',
      fs: { readFileSync: () => Buffer.from(text + '\n') }, Buffer, assert: require('node:assert/strict'), launch, checkReopenedNote,
    })
    await verify('quit', 'Draft')
    expect(launch).toHaveBeenCalledExactlyOnceWith(true)
    expect(checkReopenedNote).toHaveBeenCalledExactlyOnceWith('window', 'Draft', true)
    await expect(verify('quit', 'Draft LASTEDIT')).rejects.toThrow(/文件内容/)
    for (const mode of ['close', 'reload', 'quit']) {
      await verify(mode, 'Draft LASTEDIT', mode === 'quit' ? 1500 : 0)
      await expect(verify(mode, 'Draft', mode === 'quit' ? 1500 : 0)).rejects.toThrow(/文件内容/)
    }
    expect(launch).toHaveBeenCalledOnce()
  })

  it('双窗记录必须同键、各问答一次，拒绝后写覆盖和提前回执', () => {
    const source = readFileSync(join(SCRIPTS, 'unsaved-exit.check.cjs'), 'utf8')
    const code = source.slice(source.indexOf('function checkNoteRace('), source.indexOf('async function withTimeout('))
    const check = runInNewContext(code + '\n(json, editors) => checkNoteRace(JSON.parse(json), editors)', {
      assert: require('node:assert/strict'), console: { log: vi.fn() },
    })
    const editors = [{ id: 1, text: 'First' }, { id: 2, text: 'Second' }]
    const key = 'Notes'
    const raw = JSON.stringify({ text: 'First', base: 'base', at: 1 })
    const verify = (second: unknown[][]) => check(JSON.stringify({
      asks: [[1, 'request'], [2, 'request']], replies: [[1, 'request'], [2, 'request']], beforeUnload: [],
      trace: [[1, 'ask'], [2, 'ask'], [1, 'getItem', key, null], [1, 'setItem', key, raw], [1, 'reply'], ...second],
    }), editors)
    expect(verify([[2, 'getItem', key, raw], [2, 'reply']])).toEqual({ key, raw })
    expect(() => verify([[2, 'getItem', key, null], [2, 'setItem', key, '{"text":"Second"}'], [2, 'reply']])).toThrow(/只能写入/)
    expect(() => verify([[2, 'getItem', 'Other', null], [2, 'reply']])).toThrow(/不同的草稿键/)
    expect(() => verify([[2, 'reply'], [2, 'getItem', key, raw]])).toThrow()
  })

  it('scripts/ 里除入口外没有直接用 playwright 的 _electron', () => {
    const files = readdirSync(SCRIPTS, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.cjs')).map((f) => f.split(sep).join('/'))
    expect(files.length).toBeGreaterThan(50)
    const direct = files.filter((f) => !ALLOWED.has(f) && /\{[^}]*\b_electron\b[^}]*\}\s*=\s*require\(/.test(readFileSync(join(SCRIPTS, f), 'utf8')))
    expect(direct).toEqual([])
  })
})

/** 台架的默认工作区(默认笔记库 / Project 的根)跟着临时 TANGU_HOME 走,不落到开发者真实的 ~/Forsion-Dev。 */
describe('台架的默认工作区隔离', () => {
  afterEach(() => { vi.unstubAllEnvs(); setDevMode(false) })
  const home = join(tmpdir(), 'forsion-bench-x')
  const base = { ...process.env, FORSION_WORKSPACE_DIR: undefined }

  it('临时 TANGU_HOME → 补出它旁边的工作区,主进程的 defaultWorkspaceDir() 读到的就是这个', () => {
    const env = workspaceEnv({ ...base, TANGU_HOME: home })!
    expect(env.FORSION_WORKSPACE_DIR).toBe(`${home}-workspace`)
    // TANGU_HOME 叫 tangu 时 Forsion 根是它的父目录(forsionHomeDir 同一条规则):工作区放在根的旁边,不放进根里
    expect(workspaceEnv({ ...base, TANGU_HOME: join(home, 'tangu') })!.FORSION_WORKSPACE_DIR).toBe(`${home}-workspace`)
    vi.stubEnv('FORSION_WORKSPACE_DIR', env.FORSION_WORKSPACE_DIR!)
    setDevMode(true)
    expect(defaultWorkspaceDir()).toBe(`${home}-workspace`)
  })

  it('认漏了只会悄悄回落到真实目录,所以两种写法都要认:realpath 过的临时路径、继承来的空白值', () => {
    const realHome = join(realpathSync(tmpdir()), 'forsion-bench-x') // macOS:/private/var/folders/…,os.tmpdir() 给的是 /var/folders/…
    expect(workspaceEnv({ ...base, TANGU_HOME: realHome })!.FORSION_WORKSPACE_DIR).toBe(`${realHome}-workspace`)
    expect(workspaceEnv({ ...base, TANGU_HOME: home, FORSION_WORKSPACE_DIR: '  ' })!.FORSION_WORKSPACE_DIR).toBe(`${home}-workspace`)
  })

  it('调用方自己安排了的不动:显式给了工作区 / 覆写了 HOME / TANGU_HOME 不在临时目录下 / 没给 env', () => {
    expect(workspaceEnv({ ...base, TANGU_HOME: home, FORSION_WORKSPACE_DIR: '/x' })!.FORSION_WORKSPACE_DIR).toBe('/x')
    expect(workspaceEnv({ ...base, TANGU_HOME: home, HOME: home })!.FORSION_WORKSPACE_DIR).toBeUndefined()
    expect(workspaceEnv({ ...base, TANGU_HOME: join(parse(tmpdir()).root, 'forsion-not-tmp') })!.FORSION_WORKSPACE_DIR).toBeUndefined()
    expect(workspaceEnv({ ...base, TANGU_HOME: join(tmpdir(), 'tangu') })!.FORSION_WORKSPACE_DIR).toBeUndefined() // 根 = 临时目录本身
    expect(workspaceEnv({ ...base })!.FORSION_WORKSPACE_DIR).toBeUndefined()
    expect(workspaceEnv(undefined)).toBeUndefined()
  })
})
