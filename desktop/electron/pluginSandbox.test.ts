import { describe, expect, it } from 'vitest'
import { ADDON_INSTALL_DATA_COST } from '../../tangu-agent/src/contracts/addonInstallCopy'
import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import { connect } from 'node:net'
import { chmodSync, cpSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ChildProcess } from 'node:child_process'
import type { DeepTrialRunner } from '../shared/addonDeepSource'
import { createAddonSampleRunner } from './addonSamples'
import { checkSandboxAddonSource, checkSandboxAddonTarget, SANDBOX_ADDON_INSTALL_OFF, SANDBOX_ADDON_INSTALL_OVER_PLUGIN } from './sandboxAddonInstall'
import { ADDON_ENGINE_MIN_APP_VERSION } from '../shared/amadeus/ipc'
import { PLUGIN_SANDBOX_MESSAGES, type SandboxDeps, createPluginSandbox, findSandboxBase, isSandboxRoot, pluginDigest, readSamplesFile, readSandboxManifest, sandboxAddonConfig, sandboxCopiedBase, sandboxCopiedBases, sandboxEnv, sandboxExtendsId, sandboxExtendsIds, sandboxInstalledState, sandboxNeedsKey, sandboxPaths, sandboxRequiredPlugins, sandboxSeedPlugins } from './pluginSandbox'
import { _resetBuiltinIdsForTest, seedOneBundle, type BuiltinSource } from './builtinPlugins'

const tmp = () => mkdtempSync(join(tmpdir(), 'sbx-'))
function pluginDir(id = 'reading-log'): string {
  const d = join(tmp(), id)
  mkdirSync(join(d, 'node_modules', 'x'), { recursive: true })
  writeFileSync(join(d, 'manifest.json'), JSON.stringify({ id, name: 'Reading log', version: '0.1.0', main: 'main.js', apiVersion: 1 }))
  writeFileSync(join(d, 'main.js'), 'module.exports = {}')
  writeFileSync(join(d, 'node_modules', 'x', 'big.js'), '1')
  return d
}

const status = (over: Record<string, unknown> = {}) => ({
  v: 1, state: 'running', pluginId: 'reading-log', name: 'Reading log', version: '0.1.0', dir: '/p', views: ['shelf'], spaces: [], hiddenSpaces: [],
  setupError: null, blocked: null, mountErrors: [], logs: [], warnCount: 0, errorCount: 0, loads: 1, windowVisible: false, ...over,
})

/** 假子进程:像 sandboxChild 那样用环境里的地址和令牌连回来,按行答请求。 */
function fakeSpawn(opts: { token?: (real: string) => string; states?: string[]; command?: (args: Record<string, unknown>) => Record<string, unknown>; trialRunner?: DeepTrialRunner } = {}) {
  const seen: Array<{ args: string[]; env: NodeJS.ProcessEnv }> = []
  const ops: string[] = []
  const killed: { index: number; signal: string }[] = []
  const operations: string[][] = []
  const reqs: Array<{ op: string; args: Record<string, unknown> }> = []
  const spawn = (args: string[], env: NodeJS.ProcessEnv): ChildProcess => {
    const index = seen.length
    operations.push([])
    seen.push({ args, env })
    const proc = new EventEmitter() as ChildProcess & EventEmitter
    const states = [...(opts.states ?? ['starting', 'running'])]
    const exit = () => setImmediate(() => proc.emit('exit', 0))
    ;(proc as { kill: unknown }).kill = (signal: string) => {
      killed.push({ index, signal })
      sock.destroy()
      exit()
      return true
    }
    ;(proc as { pid: number }).pid = 4242
    const sock = connect(env.FORSION_SANDBOX_SOCK!)
    sock.setEncoding('utf8')
    sock.on('connect', () => sock.write(JSON.stringify({ hello: opts.token ? opts.token(env.FORSION_SANDBOX_TOKEN!) : env.FORSION_SANDBOX_TOKEN }) + '\n'))
    let buf = ''
    sock.on('data', (c: string) => {
      buf += c
      let i: number
      while ((i = buf.indexOf('\n')) >= 0) {
        const msg = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1)
        ops.push(msg.op)
        operations[index].push(msg.op)
        reqs.push({ op: msg.op, args: msg.args ?? {} })
        if (msg.op === 'quit') { sock.end(); exit(); continue }
        if (msg.op === 'addonDeepTrial') {
          void (opts.trialRunner ?? (async () => null))(msg.args.task)
            .then(trial => sock.write(JSON.stringify({ id: msg.id, trial }) + '\n'))
          continue
        }
        const reply = msg.op === 'status' ? { status: status({ state: states.length > 1 ? states.shift() : states[0] }) }
          : msg.op === 'screenshot' ? (msg.args?.window === 'settings' ? { image: null, error: 'the settings window is not open; open it with action "settings" first' } : { image: 'data:image/jpeg;base64,AAAA' })
            : msg.op === 'command' ? (opts.command ? opts.command(msg.args ?? {}) : msg.args?.command === 'pick' ? { ok: true, pending: true } : { ok: true })
            : msg.op === 'settings' ? { action: { did: 'opened Settings > Plugins > this plugin in the settings window and read 1 element(s)', target: '', outline: '[s1] input "API key"', newLogs: [], newNotices: [] }, image: 'data:image/jpeg;base64,CCCC' }
            : msg.op === 'click' ? { action: { did: 'clicked', target: 'button "Add"', outline: '', newLogs: [], newNotices: [] }, image: 'data:image/jpeg;base64,BBBB' }
              : msg.op === 'read' ? { action: { did: 'read 1 element(s)', target: '', outline: 'x'.repeat(60_000), newLogs: [], newNotices: [] } }
                : {}
        sock.write(JSON.stringify({ id: msg.id, ...reply }) + '\n')
      }
    })
    sock.on('close', exit)
    sock.on('error', () => {})
    return proc
  }
  return { spawn, seen, ops, reqs, killed, operations }
}

function sandbox(home: string, f: ReturnType<typeof fakeSpawn>, extra: Partial<Pick<SandboxDeps, 'addonsEnabled' | 'copyPackage' | 'base' | 'addonEngineEnabled' | 'addonInstallGate' | 'addonFeatures' | 'deepTrialTimeoutMs'>> = {}) {
  return createPluginSandbox({
    forsionHome: () => home, spawn: f.spawn, appArgs: ['/app'], platform: process.platform, pid: process.pid,
    ui: () => ({ locale: 'en', storage: { forsion_theme_skin: 'blue' } }), onChange: () => {}, onChildEvent: () => {}, log: () => {}, ...extra,
  })
}

const MARKET = 'market-7c1f0d2e-4b6a-4c3e-9f1a-2d5b8e6a0c41'
/** 用户那份 Forsion 里装着的原插件:商店装的 market-<uuid>(清单 id = flashcards),外加它的数据(不该被拷进沙箱)。 */
function installBase(home: string, folder = MARKET, id = 'flashcards', version = '1.3.0', extra: Record<string, unknown> = {}): string {
  const d = join(home, 'plugins', folder)
  mkdirSync(join(d, 'spaces', 'review'), { recursive: true })
  writeFileSync(join(d, 'manifest.json'), JSON.stringify({ id, name: '记忆闪卡', version, main: 'main.js', apiVersion: 1, ...extra }))
  writeFileSync(join(d, 'main.js'), 'ctx.registerView({ id: "review" })')
  writeFileSync(join(d, 'spaces', 'review', 'space.json'), '{}')
  mkdirSync(join(home, 'plugins-data'), { recursive: true })
  writeFileSync(join(home, 'plugins-data', `${folder}.json`), '{"secret":"user data"}')
  return d
}
/** 被测的拓展项目(extends 原插件的包名)。 */
function addonDir(ext: unknown = { id: 'flashcards', minVersion: '1.3.0' }, id = 'flashcards-read-aloud'): string {
  const d = join(tmp(), id)
  mkdirSync(d, { recursive: true })
  writeFileSync(join(d, 'manifest.json'), JSON.stringify({ id, name: 'Read aloud', version: '0.1.0', main: 'main.js', apiVersion: 2, extends: ext }))
  writeFileSync(join(d, 'main.js'), 'ctx.base.view("review")')
  return d
}
const cfgOf = (home: string, id: string, ud = 'userdata') => JSON.parse(readFileSync(join(home, 'sandbox', id, ud, 'tangu-desktop-config.json'), 'utf8'))

describe('deep trial IPC', () => {
  function fixture() {
    const home = tmp()
    const dir = addonDir({ id: 'reading' }, 'adjust-reminders')
    const trial = { ok: true, rows: [{ input: 14, before: 14, after: 11 }] }
    const pkg = installBase(home, 'reading', 'reading', '1.0.0', { name: 'Reading' })
    const source = 'const interval = (amount) => Math.round(amount)'
    const hash = (s: string) => createHash('sha256').update(s).digest('hex')
    const requires = ['internals', 'internals-raw']
    writeFileSync(join(pkg, 'main.js'), source)
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
      id: 'adjust-reminders', version: '1.0.0', apiVersion: 2, extends: { id: 'reading' }, capabilities: requires,
      deep: { requires, target: {
        id: 'reading', version: '1.0.0', main: 'main.js', sha256: hash(source),
        selector: { kind: 'topLevelConstArrow', name: 'interval', parameter: 'amount', bodySha256: hash('Math.round(amount)') },
      }, replace: ['round', ['mul', 'originalDays', 0.8]], samples: trial.rows },
    }))
    const answer: DeepTrialRunner = async ({ runtimeId, declarationHash, side, code }) =>
      runtimeId === 'reading' && (side === 'before' ? code === source : code.includes('* 0.8'))
        ? { declarationHash, side, values: [side === 'before' ? 14 : 11] } : null
    return { home, dir, pkg, trial, answer, source }
  }

  it.each([true, false])('keeps explicit trials inactive with the switch set to %s and wipes the sample slot', async enabled => {
    const { home, dir, pkg, trial, answer, source } = fixture()
    const before = await Promise.all([pluginDigest(pkg), pluginDigest(dir)])
    const f = fakeSpawn({ states: ['running'], trialRunner: answer })
    const sbx = sandbox(home, f, { base: 'samples', addonFeatures: () => ({ pluginAddonDeepEnabled: enabled }) })
    try {
      const started = await sbx.startQuiet(dir)
      expect(started.ok, started.error).toBe(true)
      const resident = sbx.gen()
      expect(f.ops).not.toContain('addonDeepTrial')
      expect(await sbx.deepTrial()).toEqual({ ...trial, active: false, ...(!enabled && { blocked: 'disabled' }) })
      expect(sbx.gen()).toBe(resident)
      expect(f.operations[0]).not.toContain('addonDeepTrial')
      expect(f.operations.slice(1)).toEqual([['addonDeepTrial', 'quit'], ['addonDeepTrial', 'quit']])
      const trials = f.seen.slice(1).map(x => JSON.parse(x.env.FORSION_SANDBOX_INFO!))
      expect(new Set(trials.map(t => t.root)).size).toBe(2)
      for (const [i, t] of trials.entries()) {
        const trial = f.seen[i + 1]
        expect(trial.env.TANGU_HOME).toBe(join(t.root, 'home'))
        expect(trial.env.FORSION_WORKSPACE_DIR).toBe(join(t.root, 'workspace'))
        expect(trial.args).toContain('--user-data-dir=' + join(t.root, 'userdata'))
        expect(t.deepTrial).toBe(true)
        expect(t.dir).toBe(join(t.root, 'workspace'))
        expect(existsSync(t.root)).toBe(false)
      }
      expect(await Promise.all([pluginDigest(pkg), pluginDigest(dir)])).toEqual(before)
      writeFileSync(join(pkg, 'main.js'), source + '\n')
      expect(await sbx.deepTrial()).toMatchObject({ ok: false, active: false, reason: 'entry-hash-mismatch' })
      expect(f.ops.filter(op => op === 'addonDeepTrial')).toHaveLength(2)
      expect(await sbx.wipe('adjust-reminders')).toBe(true)
      expect(existsSync(sandboxPaths(home, 'adjust-reminders', 'samples').root)).toBe(false)
      expect(await sbx.deepTrial()).toMatchObject({ ok: false, active: false })
    } finally {
      await sbx.dispose()
      rmSync(home, { recursive: true, force: true })
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it.each(['before', 'after'])('kills only the stalled %s process at the parent deadline', async side => {
    const { home, dir, answer } = fixture()
    // A blocked renderer cannot run a timer, quit handler or finally. Model a completely silent peer.
    const f = fakeSpawn({ states: ['running'], trialRunner: task =>
      task.side === side ? new Promise(() => {}) : answer(task) })
    const sbx = sandbox(home, f, { base: 'samples', deepTrialTimeoutMs: 60 })
    try {
      expect((await sbx.startQuiet(dir)).ok).toBe(true)
      const gen = sbx.gen()
      const residentOps = [...f.operations[0]]
      expect(await sbx.deepTrial()).toMatchObject({ ok: false, reason: 'samples-not-callable', active: false })
      expect(f.killed).toEqual([{ index: side === 'before' ? 1 : 2, signal: 'SIGKILL' }])
      expect(f.operations[0]).toEqual(residentOps)
      expect(sbx.gen()).toBe(gen)
      expect((await sbx.exec('status', {})).ok).toBe(true)
      for (const x of f.seen.slice(1)) expect(existsSync(x.env.TANGU_HOME!)).toBe(false)
    } finally {
      await sbx.dispose()
      rmSync(home, { recursive: true, force: true })
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('runs without starting a resident and drops a replace-only race across the IPC round trip', async () => {
    const { home, dir, answer } = fixture()
    const file = join(dir, 'manifest.json')
    const f = fakeSpawn({ trialRunner: async task => {
      if (task.side === 'before') {
        const changed = JSON.parse(readFileSync(file, 'utf8'))
        changed.deep.replace = ['round', ['mul', 'originalDays', 0.81]]
        writeFileSync(file, JSON.stringify(changed))
      }
      return answer(task)
    } })
    const sbx = sandbox(home, f, { base: 'samples' })
    try {
      expect(await sbx.deepTrial(dir)).toMatchObject({ ok: false, reason: 'declaration-changed', active: false })
      expect(sbx.gen()).toBeNull()
      expect(f.seen.length).toBe(2)
      expect(f.reqs.filter(r => r.op === 'addonDeepTrial')).toHaveLength(2)
    } finally {
      await sbx.dispose()
      rmSync(home, { recursive: true, force: true })
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('never sends the trial operation to a development window', async () => {
    const home = tmp()
    const dir = addonDir({ id: 'reading' }, 'adjust-reminders')
    const f = fakeSpawn({ states: ['running'] })
    const sbx = sandbox(home, f)
    try {
      const started = await sbx.exec('start', { dir })
      expect(started.ok, started.error).toBe(true)
      expect(await sbx.deepTrial()).toMatchObject({ ok: false, active: false })
      expect(f.ops).not.toContain('addonDeepTrial')
    } finally {
      await sbx.dispose()
      rmSync(home, { recursive: true, force: true })
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('子进程环境与目录', () => {
  it('父进程自己的 TANGU_HOME / 工作区 / 电脑操作 socket 一律换成沙箱的', () => {
    const p = sandboxPaths('/h', 'reading-log')
    const env = sandboxEnv({ TANGU_HOME: '/real', FORSION_WORKSPACE_DIR: '/real-ws', PI_CU_SOCKET_PATH: '/real.sock', PATH: '/bin' }, p, { dir: '/p', sock: '/s', token: 't', info: '{}' })
    expect(env).toMatchObject({
      TANGU_HOME: join('/h', 'sandbox', 'reading-log', 'home'),
      FORSION_WORKSPACE_DIR: join('/h', 'sandbox', 'reading-log', 'workspace'),
      FORSION_SANDBOX: '1', PATH: '/bin',
    })
    expect(env.PI_CU_SOCKET_PATH).not.toBe('/real.sock')
    expect(env.TANGU_BACKEND_URL).toBe('http://127.0.0.1:1')
  })
  it('删目录只认 <home>/sandbox/<合法 id>', () => {
    expect(isSandboxRoot('/h', '/h/sandbox/reading-log')).toBe(true)
    for (const p of ['/h/sandbox', '/h/sandbox/../plugins', '/h/sandbox/a/b', '/h/plugins/reading-log', '/h/sandbox/Bad_Id']) expect(isSandboxRoot('/h', p), p).toBe(false)
  })
  it('清单:相对路径 / 没清单 / 商店身份 → 拒', async () => {
    await expect(readSandboxManifest('rel/p')).rejects.toThrow(/absolute/)
    await expect(readSandboxManifest(tmp())).rejects.toThrow(/manifest\.json/)
    const d = pluginDir('market-0a1b')
    await expect(readSandboxManifest(d)).rejects.toThrow(/kebab-case/)
    expect(await readSandboxManifest(pluginDir())).toEqual({ pluginId: 'reading-log', name: 'Reading log', version: '0.1.0' })
  })
})

describe('控制通道', () => {
  it('start:等装载落定 → 回状态 + 截图;起前写好隔离配置(两份 userData),带上语言与主题', async () => {
    const home = tmp(); const dir = pluginDir(); const f = fakeSpawn()
    const sbx = sandbox(home, f)
    const r = await sbx.exec('start', { dir }, { sessionId: 's1' })
    expect(r.ok).toBe(true)
    expect(JSON.parse(r.text!).state).toBe('running')
    expect(r.image).toMatch(/^data:image\/jpeg/)
    expect(f.seen[0].args).toEqual(expect.arrayContaining(['/app', `--user-data-dir=${join(home, 'sandbox/reading-log/userdata')}`, '--lang=en']))
    expect(JSON.parse(f.seen[0].env.FORSION_SANDBOX_INFO!).ui.storage).toEqual({ forsion_theme_skin: 'blue' })
    for (const d of ['userdata', 'userdata-dev']) {
      expect(JSON.parse(readFileSync(join(home, 'sandbox/reading-log', d, 'tangu-desktop-config.json'), 'utf8')).mode).toBe('external')
    }
    expect(sbx.state()).toMatchObject({ running: true, pluginId: 'reading-log', sessionId: 's1' })
    await sbx.dispose()
    expect(f.ops).toContain('quit')
    expect(sbx.state().running).toBe(false)
  })

  it('同一个插件再 start = 就地重载,不起第二个进程', async () => {
    const f = fakeSpawn({ states: ['running'] })
    const sbx = sandbox(tmp(), f); const dir = pluginDir()
    await sbx.exec('start', { dir })
    await sbx.exec('start', { dir })
    expect(f.seen).toHaveLength(1)
    expect(f.ops).toContain('reload')
    await sbx.dispose()
  })

  it('改了 requiresPlugins 再 start → 重起(内置包只在启动时播种),没改就地重载', async () => {
    const f = fakeSpawn({ states: ['running'] })
    const sbx = sandbox(tmp(), f); const dir = pluginDir()
    await sbx.exec('start', { dir })
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ id: 'reading-log', name: 'Reading log', version: '0.1.0', main: 'main.js', apiVersion: 1, requiresPlugins: ['forsion-calendar'] }))
    await sbx.exec('start', { dir })
    expect(f.seen).toHaveLength(2)
    await sbx.exec('start', { dir })
    expect(f.seen).toHaveLength(2)
    await sbx.dispose()
  })

  it('负对照:令牌不对 → 不收这个连接,start 报没起来', async () => {
    const f = fakeSpawn({ token: () => 'wrong' })
    const sbx = createPluginSandbox({
      forsionHome: () => tmp(), spawn: f.spawn, appArgs: [], platform: process.platform, pid: process.pid,
      ui: () => ({ locale: 'zh', storage: {} }), onChange: () => {}, onChildEvent: () => {}, log: () => {},
    })
    const r = await sbx.exec('start', { dir: pluginDir() })
    expect(r.ok).toBe(false)
    expect(sbx.state().running).toBe(false)
  }, 60_000)

  it('闲置:窗口不在前台、超过闲置时长 → 先提示一个间隔再停;提示期间有人用 → 收回提示、从头算', async () => {
    const { vi } = await import('vitest')
    vi.useFakeTimers({ toFake: ['setInterval', 'Date'] })
    try {
      const f = fakeSpawn({ states: ['running'] })
      const sbx = createPluginSandbox({
        forsionHome: () => tmp(), spawn: f.spawn, appArgs: [], platform: process.platform, pid: process.pid, idleMs: 180_000,
        ui: () => ({ locale: 'zh', storage: {} }), onChange: () => {}, onChildEvent: () => {}, log: () => {},
      })
      await sbx.exec('start', { dir: pluginDir() })
      const warns = () => f.reqs.filter((r) => r.op === 'idleWarn').map((r) => r.args.on)
      // 闲置 3 分钟、检查间隔 1 分钟:2 分钟时先推「快自动停了」,不停
      vi.advanceTimersByTime(121_000) // 窗口不在前台(假子进程的状态 windowVisible:false)
      await vi.waitFor(() => expect(warns()).toEqual([true]), { timeout: 3_000 })
      expect(f.reqs.find((r) => r.op === 'idleWarn')?.args).toMatchObject({ idleMinutes: 3 })
      expect(f.ops).not.toContain('quit')
      // 有人用了(agent 看了一眼状态)→ 提示收回,从头算
      await sbx.exec('status', {})
      expect(warns()).toEqual([true, false])
      vi.advanceTimersByTime(60_000)
      await new Promise((r) => setImmediate(r))
      expect(warns()).toEqual([true, false])
      // 又闲置下去(从 121s 那次用起再过 2 分钟):再提示一次,提示挂满一个间隔才停
      vi.advanceTimersByTime(120_000)
      await vi.waitFor(() => expect(warns()).toEqual([true, false, true]), { timeout: 3_000 })
      expect(f.ops).not.toContain('quit')
      vi.advanceTimersByTime(60_000)
      await vi.waitFor(() => expect(f.ops).toContain('quit'), { timeout: 5_000 })
      await vi.waitFor(() => expect(sbx.state()).toMatchObject({ running: false, last: { reason: 'idle' } }), { timeout: 5_000 })
    } finally { vi.useRealTimers() }
  })

  it('动手(click / read):转给子进程,回执挂在 text 的 action 上;最近一步 + 截图记下来,只给发起的对话;大纲太长先削它', async () => {
    const f = fakeSpawn({ states: ['running'] })
    const sbx = sandbox(tmp(), f)
    await sbx.exec('start', { dir: pluginDir() }, { sessionId: 's1' })
    const info = JSON.parse(f.seen[0].env.FORSION_SANDBOX_INFO!)
    expect(info.vault).toMatch(/sandbox[\\/]reading-log[\\/]vault$/)
    expect(info.root).toMatch(/sandbox[\\/]reading-log$/)
    const r = await sbx.exec('click', { target: 'e1' })
    expect(f.ops).toContain('click')
    expect(JSON.parse(r.text!)).toMatchObject({ state: 'running', action: { did: 'clicked' } })
    expect(r.image).toBe('data:image/jpeg;base64,BBBB')
    expect(sbx.state()).toMatchObject({ lastOp: { op: 'click', target: 'button "Add"' }, shotAt: expect.any(Number) })
    expect(sbx.lastShot('s1')?.image).toBe('data:image/jpeg;base64,BBBB')
    expect(sbx.lastShot('s2')).toBeNull()
    const read = await sbx.exec('read', {})
    expect(read.text!.length).toBeLessThanOrEqual(46_000)
    expect(JSON.parse(read.text!).action.outline).toMatch(/… \(cut\)$/)
    await sbx.exec('status', {})
    expect(sbx.state().lastOp?.op).toBe('read') // 看状态不算一步
    await sbx.stop()
    expect(sbx.state()).toMatchObject({ running: false, last: { pluginId: 'reading-log', reason: 'stopped', sessionId: 's1' } })
  })

  // 11-15:命令在等它自己弹的框 → pending 挂在 text 的 command 键上;设置窗口:settings 转给子进程,screenshot 带 window,没开着的话说清楚
  it('command 还在跑 → text 带 command.pending;settings 原样转给子进程;screenshot 的 window 带过去,失败原因回给引擎', async () => {
    const f = fakeSpawn({ states: ['running'] })
    const sbx = sandbox(tmp(), f)
    await sbx.exec('start', { dir: pluginDir() }, { sessionId: 's1' })
    const pending = await sbx.exec('command', { command: 'pick', allowPending: true })
    expect(f.reqs.find((x) => x.op === 'command')?.args).toEqual({ command: 'pick', args: {}, allowPending: true })
    expect(JSON.parse(pending.text!)).toMatchObject({ state: 'running', command: { pending: true } })
    const done = await sbx.exec('command', { command: 'ping' })
    expect(f.reqs.filter((x) => x.op === 'command').at(-1)?.args).toEqual({ command: 'ping', args: {} }) // 老引擎不带就不加
    expect(JSON.parse(done.text!).command).toBeUndefined()
    const opened = await sbx.exec('settings', {})
    expect(JSON.parse(opened.text!).action).toMatchObject({ outline: '[s1] input "API key"' })
    expect(opened.image).toBe('data:image/jpeg;base64,CCCC')
    const shot = await sbx.exec('screenshot', { window: 'settings' })
    const lastShot = () => f.reqs.filter((x) => x.op === 'screenshot').at(-1)
    expect(lastShot()).toEqual({ op: 'screenshot', args: { window: 'settings' } })
    expect(shot).toMatchObject({ ok: true, error: expect.stringMatching(/settings window is not open/) })
    expect(shot.image).toBeUndefined()
    await sbx.exec('screenshot', {})
    expect(lastShot()).toEqual({ op: 'screenshot', args: {} })
    await sbx.stop()
  })

  it('沙箱只播种被测插件点名的内置包:requiresPlugins 两种写法都认;清单坏 / 没有 = 一个也不要', async () => {
    const d = pluginDir()
    writeFileSync(join(d, 'manifest.json'), JSON.stringify({ id: 'reading-log', requiresPlugins: ['forsion-extend', { id: 'forsion-calendar', minVersion: '0.1.0' }, 'reading-log'] }))
    expect([...await sandboxRequiredPlugins(d)].sort()).toEqual(['forsion-calendar', 'forsion-extend'])
    writeFileSync(join(d, 'manifest.json'), '{ broken')
    expect(await sandboxRequiredPlugins(d)).toEqual(new Set())
    expect(await sandboxRequiredPlugins(join(d, 'missing'))).toEqual(new Set())
  })

  it('builds a sandbox config from the add-on snapshot without changing ordinary launches', () => {
    const features = { pluginAddonPointsEnabled: true, pluginAddonReplaceEnabled: true }
    const deps = { addonFeatures: () => features, addonEngineEnabled: () => true }
    expect(sandboxAddonConfig(false, deps)).toEqual({})
    expect(sandboxAddonConfig(true, {})).toEqual({ pluginAddonsEnabled: true })
    expect(sandboxAddonConfig(true, deps)).toEqual({ pluginAddonsEnabled: true, pluginAddonEngineEnabled: true, ...features })
    expect(sandboxAddonConfig(true, { addonFeatures: () => { throw Error('unavailable') } })).toEqual({ pluginAddonsEnabled: true })
  })

  it('拓展(12-05):原插件从用户那份拷进沙箱(商店目录名原样、只拷包不带数据),沙箱的「插件拓展」开关写开,状态带 addon 与用户那份的开关', async () => {
    const home = tmp(); installBase(home); const dir = addonDir(); const f = fakeSpawn({ states: ['running'] })
    const sbx = sandbox(home, f, { addonsEnabled: () => false })
    const r = await sbx.exec('start', { dir })
    expect(r.ok).toBe(true)
    const plugins = join(home, 'sandbox', 'flashcards-read-aloud', 'home', 'plugins')
    expect(readdirSync(plugins)).toEqual([MARKET])
    expect(JSON.parse(readFileSync(join(plugins, MARKET, 'manifest.json'), 'utf8')).id).toBe('flashcards')
    expect(existsSync(join(plugins, MARKET, 'spaces', 'review', 'space.json'))).toBe(true)
    // 原插件的数据不跟过去
    expect(existsSync(join(home, 'sandbox', 'flashcards-read-aloud', 'home', 'plugins-data'))).toBe(false)
    for (const ud of ['userdata', 'userdata-dev']) expect(cfgOf(home, 'flashcards-read-aloud', ud)).toMatchObject({ mode: 'external', pluginAddonsEnabled: true })
    expect(JSON.parse(r.text!).addon).toEqual({ base: 'flashcards', found: true, folder: MARKET, version: '1.3.0', hostSwitch: false })
    // 用户那份的原插件一个字节没动
    expect(JSON.parse(readFileSync(join(home, 'plugins', MARKET, 'manifest.json'), 'utf8')).version).toBe('1.3.0')
    await sbx.dispose()
  })

  it('拓展:用户那份没装原插件 → 不拷、状态说找不到;换了原插件(extends 变了)→ 重起,上一次拷进来的那份删掉', async () => {
    const home = tmp(); const f = fakeSpawn({ states: ['running'] })
    const sbx = sandbox(home, f, { addonsEnabled: () => true })
    const dir = addonDir()
    const r = await sbx.exec('start', { dir })
    expect(JSON.parse(r.text!).addon).toEqual({ base: 'flashcards', found: false, folder: '', version: '', hostSwitch: true })
    expect(readdirSync(join(home, 'sandbox', 'flashcards-read-aloud', 'home', 'plugins'))).toEqual([])
    installBase(home); installBase(home, 'reading-log', 'reading-log', '2.0.0')
    // 12-06 第 7 步改了预期:原插件后来装上了(找到的目录 / 版本变了)→ 重起、这回拷进来。以前 extends 没变就就地重载,
    // 原插件只在起沙箱时拷,这个沙箱里就一直没有原插件
    const r1 = await sbx.exec('start', { dir })
    expect(f.seen).toHaveLength(2)
    expect(readdirSync(join(home, 'sandbox', 'flashcards-read-aloud', 'home', 'plugins'))).toEqual([MARKET])
    expect(JSON.parse(r1.text!).addon).toMatchObject({ found: true, folder: MARKET, version: '1.3.0' })
    // 什么都没变再 start = 就地重载,不起新进程
    await sbx.exec('start', { dir })
    expect(f.seen).toHaveLength(2)
    expect(f.ops.filter((o) => o === 'reload')).toHaveLength(1)
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ id: 'flashcards-read-aloud', name: 'x', version: '0.1.0', main: 'main.js', apiVersion: 2, extends: 'reading-log' }))
    const r2 = await sbx.exec('start', { dir })
    expect(f.seen).toHaveLength(3)
    expect(readdirSync(join(home, 'sandbox', 'flashcards-read-aloud', 'home', 'plugins'))).toEqual(['reading-log'])
    expect(JSON.parse(r2.text!).addon).toMatchObject({ base: 'reading-log', found: true, folder: 'reading-log', version: '2.0.0' })
    await sbx.dispose()
  })

  it('负对照:被测的是普通插件 → 配置和以前逐项相同(没有 pluginAddonsEnabled 这个键)、沙箱插件文件夹里没有别的包、状态 addon = null', async () => {
    const home = tmp(); installBase(home); const dir = pluginDir(); const f = fakeSpawn({ states: ['running'] })
    const sbx = sandbox(home, f, { addonsEnabled: () => true })
    const r = await sbx.exec('start', { dir })
    for (const ud of ['userdata', 'userdata-dev']) expect(cfgOf(home, 'reading-log', ud)).toEqual({ mode: 'external', backendUrl: 'http://127.0.0.1:1', token: 'sandbox' })
    expect(readdirSync(join(home, 'sandbox', 'reading-log', 'home', 'plugins'))).toEqual([])
    expect(JSON.parse(r.text!).addon).toBeNull()
    // 子进程播种的和以前一样:普通插件不看 addon-base.json(就算留着一份标记、指着一个点名了内置包的原插件也不看)
    const sbxHome = join(home, 'sandbox', 'reading-log', 'home')
    installBase(sbxHome, MARKET, 'flashcards', '1.3.0', { requiresPlugins: ['forsion-calendar'] })
    writeFileSync(join(home, 'sandbox', 'reading-log', 'addon-base.json'), JSON.stringify({ folder: MARKET }))
    expect(await sandboxCopiedBase(sbxHome)).toBe(join(sbxHome, 'plugins', MARKET))
    expect(await sandboxSeedPlugins(dir, sbxHome)).toEqual(new Set())
    await sbx.dispose()
  })

  it('拓展的原插件:extends 的三种写法都认、写坏的不认;商店目录优先于同包名的普通目录;requiresPlugins 里带上原插件(内置包照样播种)', async () => {
    expect(sandboxExtendsId({ extends: 'flashcards' })).toBe('flashcards')
    expect(sandboxExtendsId({ extends: { id: 'flashcards' } })).toBe('flashcards')
    expect(sandboxExtendsId({ extends: [{ id: 'flashcards' }, { id: 'other' }] })).toBe('flashcards')
    for (const bad of [undefined, null, '', 'Bad Id', { id: 3 }, [], ['../x']]) expect(sandboxExtendsId({ extends: bad })).toBe('')
    const home = tmp()
    installBase(home, 'flashcards', 'flashcards', '1.0.0')
    expect(await findSandboxBase(home, 'flashcards')).toMatchObject({ folder: 'flashcards', version: '1.0.0' })
    installBase(home)
    expect(await findSandboxBase(home, 'flashcards')).toMatchObject({ folder: MARKET, version: '1.3.0' })
    expect(await findSandboxBase(home, 'missing')).toBeNull()
    expect(await findSandboxBase(home, '../plugins')).toBeNull()
    const d = addonDir({ id: 'forsion-calendar' })
    expect([...await sandboxRequiredPlugins(d)]).toEqual(['forsion-calendar'])
    expect((await readSandboxManifest(d)).extendsId).toBe('forsion-calendar')
    expect((await readSandboxManifest(pluginDir())).extendsId).toBeUndefined()
  })

  it('原插件认法和宿主一样(Codex 12-05):两个商店目录都声明它 → 认不准,只用生效 id 正好是它的普通目录;软链目录不认;原插件自己是拓展不认', async () => {
    const home = tmp()
    const other = 'market-0a0b0c0d-1111-4222-8333-444455556666'
    installBase(home); installBase(home, other)
    expect(await findSandboxBase(home, 'flashcards')).toBeNull()
    installBase(home, 'Flashcards Local', 'flashcards', '0.9.0')
    expect(await findSandboxBase(home, 'flashcards')).toMatchObject({ folder: 'Flashcards Local', version: '0.9.0' })
    // 软链进来的目录(比如链到一份本地检出):装载器不认,这里也不认
    const linked = tmp(); installBase(linked, 'reading-log', 'reading-log')
    symlinkSync(join(linked, 'plugins', 'reading-log'), join(home, 'plugins', 'reading-log'), process.platform === 'win32' ? 'junction' : 'dir')
    expect(await findSandboxBase(home, 'reading-log')).toBeNull()
    // 原插件自己又是拓展 → 当没装
    const chain = join(home, 'plugins', 'chain-base'); mkdirSync(chain, { recursive: true })
    writeFileSync(join(chain, 'manifest.json'), JSON.stringify({ id: 'chain-base', version: '1.0.0', apiVersion: 2, main: 'main.js', extends: { id: 'flashcards' } }))
    expect(await findSandboxBase(home, 'chain-base')).toBeNull()
  })

  it('标记坏了不挡沙箱起来,目录名带空格的原插件拷得进也删得掉;普通插件改成拓展(点名集合不变)→ 重起、拷原插件、开开关(Codex 12-05)', async () => {
    const home = tmp(); const f = fakeSpawn({ states: ['running'] })
    const sbx = sandbox(home, f, { addonsEnabled: () => false })
    // 普通插件,requiresPlugins 里已点名 flashcards;沙箱根里留着一份写坏的标记
    installBase(home, 'Flashcards Local', 'flashcards', '0.9.0')
    const dir = pluginDir('flashcards-read-aloud')
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ id: 'flashcards-read-aloud', name: 'x', version: '0.1.0', main: 'main.js', apiVersion: 1, requiresPlugins: ['flashcards'] }))
    mkdirSync(join(home, 'sandbox', 'flashcards-read-aloud'), { recursive: true })
    writeFileSync(join(home, 'sandbox', 'flashcards-read-aloud', 'addon-base.json'), '{"fold')
    const r1 = await sbx.exec('start', { dir })
    expect(r1.ok).toBe(true)
    expect(JSON.parse(r1.text!).addon).toBeNull()
    expect(existsSync(join(home, 'sandbox', 'flashcards-read-aloud', 'addon-base.json'))).toBe(false)
    // 改成拓展:extends 原插件 → 重起,原插件(目录名带空格)拷进来、开关写开
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ id: 'flashcards-read-aloud', name: 'x', version: '0.1.0', main: 'main.js', apiVersion: 2, extends: { id: 'flashcards' } }))
    const r2 = await sbx.exec('start', { dir })
    expect(f.seen).toHaveLength(2)
    const plugins = join(home, 'sandbox', 'flashcards-read-aloud', 'home', 'plugins')
    expect(readdirSync(plugins)).toEqual(['Flashcards Local'])
    expect(JSON.parse(r2.text!).addon).toMatchObject({ found: true, folder: 'Flashcards Local' })
    expect(cfgOf(home, 'flashcards-read-aloud')).toMatchObject({ pluginAddonsEnabled: true })
    // 改回普通插件 → 重起,拷进来的那份删掉、开关不写
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ id: 'flashcards-read-aloud', name: 'x', version: '0.1.0', main: 'main.js', apiVersion: 1, requiresPlugins: ['flashcards'] }))
    const r3 = await sbx.exec('start', { dir })
    expect(f.seen).toHaveLength(3)
    expect(readdirSync(plugins)).toEqual([])
    expect(JSON.parse(r3.text!).addon).toBeNull()
    expect('pluginAddonsEnabled' in cfgOf(home, 'flashcards-read-aloud')).toBe(false)
    await sbx.dispose()
  })

  it('拓展(12-06 第 7 步):原插件自己 requiresPlugins 点名的内置包也播种 —— 子进程读拷进沙箱的那份(经 addon-base.json),父进程 needs 带上,原插件换了依赖 → 重起', async () => {
    const home = tmp(); const f = fakeSpawn({ states: ['running'] })
    // 原插件点名一个随包内置包,外加点名自己 / 写坏的(口径同 sanitizeRequiresPlugins:不认)
    installBase(home, MARKET, 'flashcards', '1.3.0', { requiresPlugins: ['forsion-calendar', { id: 'flashcards' }, 'Bad Id'] })
    const dir = addonDir()
    const sbx = sandbox(home, f)
    await sbx.exec('start', { dir })
    const root = join(home, 'sandbox', 'flashcards-read-aloud'); const sbxHome = join(root, 'home')
    // 子进程那边 forsionHomeDir() = 环境里的 TANGU_HOME = 沙箱 home
    expect(f.seen[0].env.TANGU_HOME).toBe(sbxHome)
    expect(await sandboxCopiedBase(sbxHome)).toBe(join(sbxHome, 'plugins', MARKET))
    expect([...await sandboxSeedPlugins(dir, sbxHome)].sort()).toEqual(['flashcards', 'forsion-calendar'])
    // 被测插件自己点名的不变(只有 extends 的原插件)
    expect([...await sandboxRequiredPlugins(dir)]).toEqual(['flashcards'])
    // 读的是沙箱里那份:用户那份换了依赖(版本、目录都没变),没重拷之前子进程那边还是旧的
    installBase(home, MARKET, 'flashcards', '1.3.0', { requiresPlugins: ['forsion-xuan'] })
    expect([...await sandboxSeedPlugins(dir, sbxHome)].sort()).toEqual(['flashcards', 'forsion-calendar'])
    // 父进程的 needs 带上原插件点名的:原插件换了依赖 → 重起、重拷,子进程那边读到新的
    await sbx.exec('start', { dir })
    expect(f.seen).toHaveLength(2)
    expect([...await sandboxSeedPlugins(dir, sbxHome)].sort()).toEqual(['flashcards', 'forsion-xuan'])
    // 依赖没再变 = 就地重载
    await sbx.exec('start', { dir })
    expect(f.seen).toHaveLength(2)
    // 标记指到沙箱外 / 写坏 / 没有沙箱 home → 不认,只剩被测插件自己点名的
    for (const bad of [JSON.stringify({ folder: '..' }), JSON.stringify({ folder: '../../plugins' }), '{"fold']) {
      writeFileSync(join(root, 'addon-base.json'), bad)
      expect(await sandboxCopiedBase(sbxHome), bad).toBeNull()
      expect([...await sandboxSeedPlugins(dir, sbxHome)], bad).toEqual(['flashcards'])
    }
    expect([...await sandboxSeedPlugins(dir, '')]).toEqual(['flashcards'])
    await sbx.dispose()
  })

  it('拓展(12-06 第 7 步):用户那份的原插件换了版本 → 再 start 重起、重拷新版本;换了目录也重起;什么都没变 → 就地重载', async () => {
    const home = tmp(); installBase(home); const dir = addonDir(); const f = fakeSpawn({ states: ['running'] })
    const sbx = sandbox(home, f)
    await sbx.exec('start', { dir })
    await sbx.exec('start', { dir })
    expect(f.seen).toHaveLength(1) // 什么都没变 = 就地重载
    expect(f.ops.filter((o) => o === 'reload')).toHaveLength(1)
    // 用户那份升级(商店原地换包:目录名不变,版本和文件变了;依赖没变)
    installBase(home, MARKET, 'flashcards', '1.4.0')
    writeFileSync(join(home, 'plugins', MARKET, 'main.js'), 'ctx.registerView({ id: "review" }) // v1.4.0')
    const r = await sbx.exec('start', { dir })
    expect(f.seen).toHaveLength(2)
    const plugins = join(home, 'sandbox', 'flashcards-read-aloud', 'home', 'plugins')
    expect(JSON.parse(readFileSync(join(plugins, MARKET, 'manifest.json'), 'utf8')).version).toBe('1.4.0')
    expect(readFileSync(join(plugins, MARKET, 'main.js'), 'utf8')).toMatch(/v1\.4\.0/)
    expect(JSON.parse(r.text!).addon).toMatchObject({ found: true, folder: MARKET, version: '1.4.0' })
    // 换了目录(卸了商店那份,换成本地装的同包名、同版本)→ 重起,上一次拷进来的那份删掉
    rmSync(join(home, 'plugins', MARKET), { recursive: true }); installBase(home, 'flashcards', 'flashcards', '1.4.0')
    await sbx.exec('start', { dir })
    expect(f.seen).toHaveLength(3)
    expect(readdirSync(plugins)).toEqual(['flashcards'])
    await sbx.dispose()
  })

  it('拓展(Codex 12-06 第 5 条):原插件只改了自己的依赖(版本、目录都没变)也重起 —— 多点名一个拓展已点名的包(并集不变)、只改 minVersion;重起之后什么都没变 = 就地重载', async () => {
    const home = tmp(); installBase(home); const f = fakeSpawn({ states: ['running'] })
    // 拓展自己已经点名日历
    const dir = addonDir()
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ id: 'flashcards-read-aloud', name: 'Read aloud', version: '0.1.0', main: 'main.js', apiVersion: 2, extends: { id: 'flashcards', minVersion: '1.3.0' }, requiresPlugins: ['forsion-calendar'] }))
    const sbx = sandbox(home, f)
    await sbx.exec('start', { dir })
    const copied = join(home, 'sandbox', 'flashcards-read-aloud', 'home', 'plugins', MARKET, 'manifest.json')
    const reloads = () => f.ops.filter((o) => o === 'reload').length
    expect(JSON.parse(readFileSync(copied, 'utf8')).requiresPlugins).toBeUndefined()
    // 原插件也点名日历:被测插件点名的 ∪ 原插件点名的 = {flashcards, forsion-calendar},和之前一样;但沙箱里那份原插件的清单是旧的
    installBase(home, MARKET, 'flashcards', '1.3.0', { requiresPlugins: ['forsion-calendar'] })
    await sbx.exec('start', { dir })
    expect(f.seen).toHaveLength(2)
    expect(JSON.parse(readFileSync(copied, 'utf8')).requiresPlugins).toEqual(['forsion-calendar'])
    await sbx.exec('start', { dir })
    expect(f.seen).toHaveLength(2) // 不会每次都重起
    expect(reloads()).toBe(1)
    // 只改依赖的 minVersion
    installBase(home, MARKET, 'flashcards', '1.3.0', { requiresPlugins: [{ id: 'forsion-calendar', minVersion: '0.2.0' }] })
    await sbx.exec('start', { dir })
    expect(f.seen).toHaveLength(3)
    expect(JSON.parse(readFileSync(copied, 'utf8')).requiresPlugins).toEqual([{ id: 'forsion-calendar', minVersion: '0.2.0' }])
    await sbx.exec('start', { dir })
    expect(f.seen).toHaveLength(3)
    expect(reloads()).toBe(2)
    // 只多写一个展示用的 name:规范化之后 id + minVersion 一样 = 就地重载(键只认会影响装载的那两项)
    installBase(home, MARKET, 'flashcards', '1.3.0', { requiresPlugins: [{ id: 'forsion-calendar', minVersion: '0.2.0', name: 'Calendar' }] })
    await sbx.exec('start', { dir })
    expect(f.seen).toHaveLength(3)
    expect(reloads()).toBe(3)
    await sbx.dispose()
  })

  it('拓展(Codex 12-06 第 6 条):原插件本身是随包内置包 —— 子进程先用真播种器只播原插件,读胜出那份点名的:随包那份更新 → 读随包的;拷进来的更新 → 读拷进来的;用户那份没有 → 读随包的;不是内置包 / 播种出错 → 读拷进来的', async () => {
    // 随包来源:同 id 的原插件,依赖和用户那份不一样
    const bundled = (version: string, requires: string[]): string => {
      const d = join(tmp(), 'bundled-flashcards')
      mkdirSync(d, { recursive: true })
      writeFileSync(join(d, 'manifest.json'), JSON.stringify({ id: 'flashcards', name: 'Flashcards', version, main: 'main.js', apiVersion: 1, requiresPlugins: requires }))
      writeFileSync(join(d, 'main.js'), `// bundled ${version}`)
      return d
    }
    const run = async (userVersion: string | null, bundledVersion: string) => {
      const home = tmp(); const f = fakeSpawn({ states: ['running'] })
      // 内置包在用户那份里落在 plugins/<id>(播种器的目录名);null = 用户那份没有(父进程起来之后被删了)
      if (userVersion) installBase(home, 'flashcards', 'flashcards', userVersion, { requiresPlugins: ['forsion-calendar'] })
      const dir = addonDir()
      const sbx = sandbox(home, f)
      await sbx.exec('start', { dir })
      await sbx.dispose()
      const sbxHome = join(home, 'sandbox', 'flashcards-read-aloud', 'home')
      // 和 main.ts 同一个 seedOneBundle(找随包来源 → seedBuiltinBundles 只播这一个 → installedDirFor),只是随包来源换成临时目录
      const sources: BuiltinSource[] = [{ pkg: '@forsion/flashcards', id: 'flashcards', platforms: [process.platform], dir: bundled(bundledVersion, ['forsion-xuan']) }]
      const seeded: string[] = []
      const seedBase = (id: string): Promise<string | null> => { seeded.push(id); return seedOneBundle(join(sbxHome, 'plugins'), sources, id, { log: () => {} }) }
      return { home, dir, sbxHome, seedBase, seeded }
    }
    try {
      // 随包那份更新(1.4.0 > 拷进来的 1.3.0):播种器把拷进来的换掉,沙箱里跑的是随包那份 → 播种它点名的 forsion-xuan,不是旧的日历
      const a = await run('1.3.0', '1.4.0')
      expect([...await sandboxSeedPlugins(a.dir, a.sbxHome)].sort()).toEqual(['flashcards', 'forsion-calendar']) // 不给 seedBase = 改之前的读法(读的是被换掉的那份)
      expect([...await sandboxSeedPlugins(a.dir, a.sbxHome, { seedBase: a.seedBase })].sort()).toEqual(['flashcards', 'forsion-xuan'])
      expect(a.seeded).toEqual(['flashcards'])
      expect(JSON.parse(readFileSync(join(a.sbxHome, 'plugins', 'flashcards', 'manifest.json'), 'utf8')).version).toBe('1.4.0')
      // 用户那份没被动过(换的是沙箱里那份)
      expect(JSON.parse(readFileSync(join(a.home, 'plugins', 'flashcards', 'manifest.json'), 'utf8')).version).toBe('1.3.0')
      // 拷进来的更新(1.5.0 > 随包 1.4.0):不降级,读拷进来的那份
      const b = await run('1.5.0', '1.4.0')
      expect([...await sandboxSeedPlugins(b.dir, b.sbxHome, { seedBase: b.seedBase })].sort()).toEqual(['flashcards', 'forsion-calendar'])
      expect(JSON.parse(readFileSync(join(b.sbxHome, 'plugins', 'flashcards', 'manifest.json'), 'utf8')).version).toBe('1.5.0')
      // 用户那份没有这个内置原插件(父进程起来之后被删了):不拷、没有 addon-base.json,沙箱里播种的是随包那份 → 读它点名的
      const d = await run(null, '1.4.0')
      expect(await sandboxCopiedBase(d.sbxHome)).toBeNull()
      expect([...await sandboxSeedPlugins(d.dir, d.sbxHome)].sort()).toEqual(['flashcards']) // 改之前:原插件的依赖一个也没有
      expect([...await sandboxSeedPlugins(d.dir, d.sbxHome, { seedBase: d.seedBase })].sort()).toEqual(['flashcards', 'forsion-xuan'])
      expect(JSON.parse(readFileSync(join(d.sbxHome, 'plugins', 'flashcards', 'manifest.json'), 'utf8')).version).toBe('1.4.0')
      // 不是内置包(seedOneBundle 认不得这个 id → null)/ 播种出错:读拷进来的那份
      const c = await run('1.3.0', '1.4.0')
      expect(await seedOneBundle(join(c.sbxHome, 'plugins'), [], 'flashcards')).toBeNull()
      expect([...await sandboxSeedPlugins(c.dir, c.sbxHome, { seedBase: async () => null })].sort()).toEqual(['flashcards', 'forsion-calendar'])
      expect([...await sandboxSeedPlugins(c.dir, c.sbxHome, { seedBase: async () => { throw new Error('seed failed') } })].sort()).toEqual(['flashcards', 'forsion-calendar'])
      // 被测的是普通插件:seedBase 一次都不调
      const plain = pluginDir()
      const calls: string[] = []
      expect([...await sandboxSeedPlugins(plain, c.sbxHome, { seedBase: async (id) => { calls.push(id); return null } })]).toEqual([])
      expect(calls).toEqual([])
    } finally {
      _resetBuiltinIdsForTest()
    }
  })

  it('拓展(Codex 12-06 第 5 条):重起键记的是这次真正拷进沙箱的那份 —— 拷的那一刻用户那份正好变了,之后又改回去,再 start 照样重起重拷', async () => {
    const home = tmp(); installBase(home); const dir = addonDir(); const f = fakeSpawn({ states: ['running'] })
    let changeDuringCopy = true
    const sbx = sandbox(home, f, {
      copyPackage: async (src, pluginsDir) => {
        // start 已经按「没有依赖」那份算过键;拷之前用户那份换成点名日历的(同版本、同目录)
        if (changeDuringCopy) { changeDuringCopy = false; installBase(home, MARKET, 'flashcards', '1.3.0', { requiresPlugins: ['forsion-calendar'] }) }
        cpSync(src.dir, join(pluginsDir, src.folder), { recursive: true })
      },
    })
    await sbx.exec('start', { dir })
    const copied = join(home, 'sandbox', 'flashcards-read-aloud', 'home', 'plugins', MARKET, 'manifest.json')
    expect(JSON.parse(readFileSync(copied, 'utf8')).requiresPlugins).toEqual(['forsion-calendar'])
    // 用户那份又改回没有依赖:和 start 当时算的键一样,但沙箱里拷的是点名日历的那份 → 要重起重拷
    installBase(home)
    await sbx.exec('start', { dir })
    expect(f.seen).toHaveLength(2)
    expect(JSON.parse(readFileSync(copied, 'utf8')).requiresPlugins).toBeUndefined()
    await sbx.exec('start', { dir })
    expect(f.seen).toHaveLength(2)
    await sbx.dispose()
  })

  it('没在跑时看状态 → no_sandbox', async () => {
    const r = await sandbox(tmp(), fakeSpawn()).exec('status', {})
    expect(r).toMatchObject({ ok: false, code: 'no_sandbox' })
  })

  it('安装:拷进 plugins/<id>,不带 node_modules', async () => {
    const home = tmp(); const dir = pluginDir()
    const sbx = sandbox(home, fakeSpawn({ states: ['running'] }))
    await sbx.exec('start', { dir })
    // 确认框给用户看的是别的插件(等确认的工夫换了)→ 不拿这次同意去装
    expect((await sbx.install({ pluginId: 'other', dir })).ok).toBe(false)
    expect(await sbx.install({ pluginId: 'reading-log', dir })).toMatchObject({ ok: true, pluginId: 'reading-log', installed: { state: 'same', version: '0.1.0' } })
    expect(existsSync(join(home, 'plugins/reading-log/main.js'))).toBe(true)
    expect(existsSync(join(home, 'plugins/reading-log/node_modules'))).toBe(false)
    await sbx.dispose()
  })

  it('拓展装上的代价那句(读数据口径):确认框照抄的和正本 addonInstallCopy.ts 逐字一致(改口径只改正本,这里跟着红)', () => {
    const m = PLUGIN_SANDBOX_MESSAGES['main.pluginSandbox.installAddon']
    expect(m.zh.endsWith(ADDON_INSTALL_DATA_COST.zh)).toBe(true)
    expect(m.en.endsWith(ADDON_INSTALL_DATA_COST.en)).toBe(true)
  })

  it('拓展(插件拓展第 5 期第 5 步):开关关着 / 没接闸 → 不装(code addon,插件文件夹一个字节不动);开着且带 → 装、状态 addonInstall;装着普通插件 → 不原地改', async () => {
    const home = tmp(); installBase(home)
    const dir = addonDir()
    const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ ...manifest, minAppVersion: ADDON_ENGINE_MIN_APP_VERSION }))
    mkdirSync(join(dir, 'tangu-plugins', 'kit-tools'), { recursive: true })
    writeFileSync(join(dir, 'tangu-plugins', 'kit-tools', 'tangu-plugin.json'), '{"id":"kit-tools","entry":"index.js"}')
    let engineOn = false
    const gate = {
      source: (d: string) => checkSandboxAddonSource(d, { engineOn, appVersion: '9.9.9' }),
      target: (d: string) => checkSandboxAddonTarget(d),
    }
    const pluginsNow = () => readdirSync(join(home, 'plugins')).sort()
    const before = pluginsNow()
    // 没接闸(演示舞台 / 样例那几个实例)= 拓展一律不装
    const f0 = fakeSpawn({ states: ['running'] })
    const bare = sandbox(home, f0, { addonsEnabled: () => true })
    await bare.exec('start', { dir })
    expect(await bare.install({ pluginId: 'flashcards-read-aloud', dir })).toMatchObject({ ok: false, code: 'addon', error: SANDBOX_ADDON_INSTALL_OFF })
    expect(bare.state().status?.addonInstall).toBe(false)
    await bare.dispose()
    // 开关关着:不装,状态不放开,沙箱配置里不带这个开关(和以前一样)
    const sbx = sandbox(home, fakeSpawn({ states: ['running'] }), { addonsEnabled: () => true, addonEngineEnabled: () => engineOn, addonInstallGate: gate })
    await sbx.exec('start', { dir })
    expect(sbx.state().status?.addonInstall).toBe(false)
    expect(cfgOf(home, 'flashcards-read-aloud').pluginAddonEngineEnabled).toBeUndefined()
    expect(await sbx.install({ pluginId: 'flashcards-read-aloud', dir })).toMatchObject({ ok: false, code: 'addon', error: SANDBOX_ADDON_INSTALL_OFF })
    expect(pluginsNow()).toEqual(before)
    await sbx.dispose()
    // 开着:状态放开、沙箱配置带上开关(拓展在沙箱里跑得起来)、装进 plugins/<id>,结果带 addon
    engineOn = true
    const on = sandbox(home, fakeSpawn({ states: ['running'] }), { addonsEnabled: () => true, addonEngineEnabled: () => engineOn, addonInstallGate: gate })
    await on.exec('start', { dir })
    expect(on.state().status?.addonInstall).toBe(true)
    expect(cfgOf(home, 'flashcards-read-aloud')).toMatchObject({ pluginAddonsEnabled: true, pluginAddonEngineEnabled: true })
    expect(await on.install({ pluginId: 'flashcards-read-aloud', dir })).toMatchObject({ ok: true, addon: true, installed: { state: 'same' } })
    expect(existsSync(join(home, 'plugins', 'flashcards-read-aloud', 'tangu-plugins', 'kit-tools', 'tangu-plugin.json'))).toBe(true)
    // 重装是整目录替换:上一版有、这一版删了的文件不留
    writeFileSync(join(home, 'plugins', 'flashcards-read-aloud', 'stale.js'), 'old')
    expect(await on.install({ pluginId: 'flashcards-read-aloud', dir }, { force: true })).toMatchObject({ ok: true, addon: true })
    expect(existsSync(join(home, 'plugins', 'flashcards-read-aloud', 'stale.js'))).toBe(false)
    // 确认框按普通插件问的,拷出来的却是拓展(等用户点的工夫改成了拓展):不拿这次同意去装
    writeFileSync(join(home, 'plugins', 'flashcards-read-aloud', 'stale.js'), 'old')
    expect(await on.install({ pluginId: 'flashcards-read-aloud', dir, addon: false }, { force: true })).toMatchObject({ ok: false, code: 'changed' })
    expect(existsSync(join(home, 'plugins', 'flashcards-read-aloud', 'stale.js'))).toBe(true)
    expect(await on.install({ pluginId: 'flashcards-read-aloud', dir, addon: true }, { force: true })).toMatchObject({ ok: true, addon: true })
    // 装着的是同 id 的普通插件:不原地改成拓展
    writeFileSync(join(home, 'plugins', 'flashcards-read-aloud', 'manifest.json'), JSON.stringify({ id: 'flashcards-read-aloud', version: '0.0.1' }))
    expect(await on.install({ pluginId: 'flashcards-read-aloud', dir }, { force: true })).toMatchObject({ ok: false, code: 'addon', error: SANDBOX_ADDON_INSTALL_OVER_PLUGIN })
    expect(JSON.parse(readFileSync(join(home, 'plugins', 'flashcards-read-aloud', 'manifest.json'), 'utf8')).version).toBe('0.0.1')
    expect(readdirSync(join(home, 'plugins')).filter((n) => n.startsWith('.'))).toEqual([]) // 临时目录不留
    await on.dispose()
  })

  it('装没装(11-28):none → 装完 same(状态 / 广播 / 推给子进程都带上)→ 再装不覆盖(code same),force 才装;改了文件 → older', async () => {
    const home = tmp(); const dir = pluginDir()
    const f = fakeSpawn({ states: ['running'] })
    const seen: Array<unknown> = []
    const sbx = createPluginSandbox({
      forsionHome: () => home, spawn: f.spawn, appArgs: ['/app'], platform: process.platform, pid: process.pid,
      ui: () => ({ locale: 'en', storage: {} }), onChange: (st) => seen.push(st.installed ?? null), onChildEvent: () => {}, log: () => {},
    })
    const started = await sbx.exec('start', { dir })
    expect(JSON.parse(started.text!).installed).toMatchObject({ state: 'none' })
    expect(sbx.state().installed).toMatchObject({ state: 'none' })
    expect(f.reqs.find((r) => r.op === 'installed')?.args).toMatchObject({ installed: { state: 'none' } })
    await sbx.install({ pluginId: 'reading-log', dir })
    expect(sbx.state().installed).toMatchObject({ state: 'same', version: '0.1.0', changed: 0 })
    expect(seen.some((v) => (v as { state?: string } | null)?.state === 'same')).toBe(true)
    // 装的就是这一份:不悄悄覆盖,force 才装
    expect(await sbx.install({ pluginId: 'reading-log', dir })).toMatchObject({ ok: false, code: 'same' })
    expect(await sbx.install({ pluginId: 'reading-log', dir }, { force: true })).toMatchObject({ ok: true })
    // 沙箱里改了一个、加了一个 → older,changed = 2(版本号没变也按内容算)
    writeFileSync(join(dir, 'main.js'), 'module.exports = { v: 2 }'); writeFileSync(join(dir, 'extra.js'), '1')
    expect(await sandboxInstalledState(home, dir, 'reading-log')).toMatchObject({ state: 'older', version: '0.1.0', changed: 2 })
    await sbx.dispose()
  })

  it('装没装:同一个插件以别的目录名装着(商店 market-…)→ store,安装回 code store;临时目录 / 超上限 / node_modules 不算', async () => {
    const home = tmp(); const dir = pluginDir()
    mkdirSync(join(home, 'plugins', 'reading-log.installing-ab12'), { recursive: true })
    writeFileSync(join(home, 'plugins', 'reading-log.installing-ab12', 'manifest.json'), JSON.stringify({ id: 'reading-log', version: '9' }))
    expect(await sandboxInstalledState(home, dir, 'reading-log')).toMatchObject({ state: 'none' })
    mkdirSync(join(home, 'plugins', 'market-3f2a'), { recursive: true })
    writeFileSync(join(home, 'plugins', 'market-3f2a', 'manifest.json'), JSON.stringify({ id: 'reading-log', version: '0.0.9' }))
    expect(await sandboxInstalledState(home, dir, 'reading-log')).toEqual({ state: 'store', version: '0.0.9', changed: 0, folder: 'market-3f2a' })
    const sbx = sandbox(home, fakeSpawn({ states: ['running'] }))
    await sbx.exec('start', { dir })
    expect(await sbx.install({ pluginId: 'reading-log', dir })).toMatchObject({ ok: false, code: 'store' })
    await sbx.dispose()
    // node_modules 不进摘要;超过文件数上限 → null(unknown)
    const d = await pluginDigest(dir)
    expect([...d!.keys()].sort()).toEqual(['main.js', 'manifest.json'])
    expect(await pluginDigest(dir, { files: 1, bytes: 1e9 })).toBeNull()
  })

  it('装没装(评审补):真商店目录 market-<uuid> 按目录名跑,同 manifest id 也算 store;目标清单写坏 = older 能修;读不了的子目录 = unknown;重置换了一个沙箱不拿旧同意装', async () => {
    const home = tmp(); const dir = pluginDir()
    const market = 'market-0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b'
    mkdirSync(join(home, 'plugins', market), { recursive: true })
    writeFileSync(join(home, 'plugins', market, 'manifest.json'), JSON.stringify({ id: 'reading-log', version: '1.0.0' }))
    expect(await sandboxInstalledState(home, dir, 'reading-log')).toMatchObject({ state: 'store', folder: market })
    rmSync(join(home, 'plugins', market), { recursive: true })
    // 别的目录清单写坏:跳过,不让整个判断抛出去
    mkdirSync(join(home, 'plugins', 'junk'), { recursive: true }); writeFileSync(join(home, 'plugins', 'junk', 'manifest.json'), '{ broken')
    mkdirSync(join(home, 'plugins', 'reading-log'), { recursive: true }); writeFileSync(join(home, 'plugins', 'reading-log', 'manifest.json'), '{ broken')
    expect(await sandboxInstalledState(home, dir, 'reading-log')).toMatchObject({ state: 'older', version: '' })
    const sbx = sandbox(home, fakeSpawn({ states: ['running'] }))
    await sbx.exec('start', { dir })
    const gen = sbx.gen()!
    expect(await sbx.install({ pluginId: 'reading-log', dir, gen: gen + 1 })).toMatchObject({ ok: false, code: 'changed' })
    expect(await sbx.install({ pluginId: 'reading-log', dir, gen })).toMatchObject({ ok: true, installed: { state: 'same' } })
    // 临时目录以点开头,装完不留
    expect(readdirSync(join(home, 'plugins')).filter((n) => n.includes('installing') || n.includes('.old-'))).toEqual([])
    await sbx.dispose()
    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      mkdirSync(join(dir, 'locked')); writeFileSync(join(dir, 'locked', 'a.js'), '1'); chmodSync(join(dir, 'locked'), 0o000)
      try { expect(await pluginDigest(dir)).toBeNull() } finally { chmodSync(join(dir, 'locked'), 0o755) }
    }
  })

  it('沙箱窗口自己的「关闭 / 重置」带着发出它的那一个:排到时换成了别的就不动', async () => {
    const sbx = sandbox(tmp(), fakeSpawn({ states: ['running'] }))
    await sbx.exec('start', { dir: pluginDir() })
    const gen = sbx.gen()!
    expect(await sbx.reset(gen + 1)).toMatchObject({ ok: false, code: 'no_sandbox' })
    await sbx.stop(gen + 1)
    expect(sbx.state().running).toBe(true)
    await sbx.stop(gen)
    expect(sbx.state().running).toBe(false)
  })

  it('叫到前面:用户在界面上点的启动 / 重置起好后 show;agent 起的不叫', async () => {
    const f = fakeSpawn({ states: ['running'] })
    const sbx = sandbox(tmp(), f); const dir = pluginDir()
    await sbx.exec('start', { dir })
    expect(f.ops).not.toContain('show')
    await sbx.exec('start', { dir }, { reveal: true })
    expect(f.ops.filter((o) => o === 'show')).toHaveLength(1)
    await sbx.reset() // 卡片 / Coding Studio / 沙箱窗口自己的按钮
    expect(f.ops.filter((o) => o === 'show')).toHaveLength(2)
    await sbx.dispose()
  })

  it('起停排队:start 还在路上就点了 stop → 最后是停着的,不留一个起来的', async () => {
    const f = fakeSpawn({ states: ['running'] })
    const sbx = sandbox(tmp(), f)
    const [a, b] = await Promise.all([sbx.exec('start', { dir: pluginDir() }), sbx.exec('stop', {})])
    expect(a.ok && b.ok).toBe(true)
    expect(f.ops).toContain('quit')
    expect(sbx.state().running).toBe(false)
  })

  it('spawn 失败(只有 error + close,没有 exit)→ 马上报失败,不干等握手', async () => {
    const spawn = (): ChildProcess => {
      const proc = new EventEmitter() as ChildProcess & EventEmitter
      ;(proc as { kill: unknown }).kill = () => true
      setImmediate(() => { proc.emit('error', new Error('ENOENT')); proc.emit('close', -2) })
      return proc
    }
    const sbx = createPluginSandbox({
      forsionHome: () => tmp(), spawn, appArgs: [], platform: process.platform, pid: process.pid,
      ui: () => ({ locale: 'zh', storage: {} }), onChange: () => {}, onChildEvent: () => {}, log: () => {},
    })
    const t0 = Date.now()
    const r = await sbx.exec('start', { dir: pluginDir() })
    expect(r.ok).toBe(false)
    expect(Date.now() - t0).toBeLessThan(5_000)
    expect(sbx.state().running).toBe(false)
  })
})

// ── 拓展样例(第 2 期第 4 步,12-09):命令带回返回值、样例自己的槽位、samples 动作 ─────────────────────────────
describe('拓展样例', () => {
  /** 带样例的拓展项目。 */
  function sampleAddon(samples: unknown, manifestSamples: unknown = 'samples.json'): string {
    const d = addonDir()
    const m = JSON.parse(readFileSync(join(d, 'manifest.json'), 'utf8'))
    writeFileSync(join(d, 'manifest.json'), JSON.stringify({ ...m, samples: manifestSamples }))
    if (samples !== undefined) writeFileSync(join(d, 'samples.json'), typeof samples === 'string' ? samples : JSON.stringify(samples))
    return d
  }
  const copy = async (src: { dir: string; folder: string }, to: string): Promise<void> => { cpSync(src.dir, join(to, src.folder), { recursive: true }) }

  it('command 跑完带回返回值:挂在 text 的 command.result 上;不是纯数据的值说清楚;老子进程不带就不加', async () => {
    const replies: Record<string, Record<string, unknown>> = {
      ok: { ok: true, result: { kind: 'value', value: { days: 1 } } },
      odd: { ok: true, result: { kind: 'value', value: new Array(3).fill({ a: 1 }) } },
      cls: { ok: true, result: { kind: 'not-serializable', reason: 'a Map is not plain data' } },
      old: { ok: true },
    }
    const f = fakeSpawn({ states: ['running'], command: (a) => replies[String(a.command)] ?? { ok: false, error: 'no command' } })
    const sbx = sandbox(tmp(), f)
    await sbx.exec('start', { dir: pluginDir() })
    expect(JSON.parse((await sbx.exec('command', { command: 'ok' })).text!).command).toEqual({ result: { kind: 'value', value: { days: 1 } } })
    expect(JSON.parse((await sbx.exec('command', { command: 'odd' })).text!).command.result.value).toHaveLength(3)
    expect(JSON.parse((await sbx.exec('command', { command: 'cls' })).text!).command).toEqual({ result: { kind: 'not-serializable', reason: 'a Map is not plain data' } })
    expect(JSON.parse((await sbx.exec('command', { command: 'old' })).text!).command).toBeUndefined()
    await sbx.dispose()
  })

  it('readSamplesFile:只认拓展包、包里的相对路径、不是链接、不超上限;说清哪一样不对', async () => {
    expect(await readSamplesFile(sampleAddon({ cases: [] }))).toBe('{"cases":[]}')
    await expect(readSamplesFile(sampleAddon(undefined))).rejects.toThrow(/missing/)
    await expect(readSamplesFile(sampleAddon({}, '../x.json'))).rejects.toThrow(/relative path/)
    await expect(readSamplesFile(sampleAddon({}, '/etc/x.json'))).rejects.toThrow(/relative path/)
    await expect(readSamplesFile(sampleAddon({}, 'x.txt'))).rejects.toThrow(/relative path/)
    await expect(readSamplesFile(pluginDir())).rejects.toThrow(/only an add-on/)
    const noField = addonDir()
    await expect(readSamplesFile(noField)).rejects.toThrow(/no samples/)
    const big = sampleAddon('x'.repeat(64 * 1024 + 1))
    await expect(readSamplesFile(big)).rejects.toThrow(/larger than 64 KB/)
    const linked = sampleAddon(undefined)
    const outside = join(tmp(), 'outside.json'); writeFileSync(outside, '{"cases":[]}')
    symlinkSync(outside, join(linked, 'samples.json'))
    await expect(readSamplesFile(linked)).rejects.toThrow(/missing \(or is a link\)/)
  })

  it('samples 动作:逐条跑完、逐条报(过 / 没过 / 出错);命令按顺序、等到跑完(waitMs,不带 allowPending)', async () => {
    const home = tmp(); installBase(home)
    const dir = sampleAddon({ cases: [
      { name: 'one day', steps: [{ command: 'flashcards-sample-review', args: { rating: 3 } }, { command: 'next-review' }], expect: { contains: { days: 1 } } },
      { name: 'seconds', steps: [{ command: 'interval' }], expect: { equals: 86400 } },
      { name: 'throws', steps: [{ command: 'boom' }], expect: { equals: 1 } },
    ] })
    const f = fakeSpawn({ states: ['running'], command: (a) => (
      a.command === 'next-review' ? { ok: true, result: { kind: 'value', value: { days: 1, at: 'x' } } }
        : a.command === 'interval' ? { ok: true, result: { kind: 'value', value: 86400000 } }
          : a.command === 'boom' ? { ok: false, error: 'kaboom' }
            : { ok: true, result: { kind: 'undefined' } }) })
    const sbx = sandbox(home, f, { copyPackage: copy })
    await sbx.exec('start', { dir })
    const r = await sbx.exec('samples', {})
    expect(r.ok).toBe(true)
    expect(JSON.parse(r.text!).samples).toEqual({ cases: [
      { name: 'one day', outcome: 'passed' },
      { name: 'seconds', outcome: 'failed', step: 1, expected: '86400', got: '86400000' },
      { name: 'throws', outcome: 'error', step: 1, expected: '1', got: 'error: kaboom' },
    ] })
    const cmds = f.reqs.filter((x) => x.op === 'command').map((x) => x.args)
    expect(cmds.map((x) => x.command)).toEqual(['flashcards-sample-review', 'next-review', 'interval', 'boom'])
    expect(cmds[0]).toEqual({ command: 'flashcards-sample-review', args: { rating: 3 }, waitMs: 20_000 })
    expect(cmds.every((x) => x.allowPending === undefined)).toBe(true)
    await sbx.dispose()
  })

  it('samples 动作:样例读不了 → error、没有用例;某一步跑不完 → 停在那一条,说清哪条哪步,前面跑完的照报', async () => {
    const home = tmp(); installBase(home)
    const bad = sampleAddon('{ not json')
    const f1 = fakeSpawn({ states: ['running'] })
    const s1 = sandbox(home, f1, { copyPackage: copy })
    await s1.exec('start', { dir: bad })
    expect(JSON.parse((await s1.exec('samples', {})).text!).samples).toMatchObject({ error: expect.stringMatching(/can't be read: the samples file is not valid JSON/), cases: [] })
    await s1.dispose()
    const dir = sampleAddon({ cases: [
      { name: 'fine', steps: [{ command: 'a' }], expect: { equals: 1 } },
      { name: 'hangs', steps: [{ command: 'a' }, { command: 'stuck' }], expect: { equals: 1 } },
      { name: 'never', steps: [{ command: 'a' }], expect: { equals: 1 } },
    ] })
    const f = fakeSpawn({ states: ['running'], command: (a) => (a.command === 'stuck' ? { error: 'the command did not finish within 20s', timeout: true } : { ok: true, result: { kind: 'value', value: 1 } }) })
    const sbx = sandbox(home, f, { copyPackage: copy })
    await sbx.exec('start', { dir })
    const rep = JSON.parse((await sbx.exec('samples', {})).text!).samples
    expect(rep.cases).toEqual([{ name: 'fine', outcome: 'passed' }])
    expect(rep.error).toMatch(/^case "hangs", step 2: the command did not finish/)
    await sbx.dispose()
  })

  it('样例实例起的子进程带 samples 段:baseData 照 startQuiet 给的(缺省 false);开发沙箱不带;样例实例每次都起新的', async () => {
    const home = tmp(); installBase(home)
    const info = (f: ReturnType<typeof fakeSpawn>, i: number) => JSON.parse(f.seen[i].env.FORSION_SANDBOX_INFO!)
    const f = fakeSpawn({ states: ['running'] })
    const sbx = sandbox(home, f, { copyPackage: copy, base: 'samples' })
    const dir = pluginDir()
    expect((await sbx.startQuiet(dir)).ok).toBe(true)
    expect(info(f, 0).samples).toEqual({ baseData: false })
    expect((await sbx.startQuiet(dir, { baseData: true })).ok).toBe(true)
    expect(f.seen).toHaveLength(2) // 同一个目录也重起:授权在起进程时写进去
    expect(info(f, 1).samples).toEqual({ baseData: true })
    await sbx.dispose()
    const fd = fakeSpawn({ states: ['running'] })
    const dev = sandbox(home, fd, { copyPackage: copy })
    await dev.exec('start', { dir: pluginDir() })
    expect(info(fd, 0).samples).toBeUndefined()
    await dev.dispose()
  })

  it('经子进程到运行器:子进程回「setup 等不到」(commandAnswer 的 timeout)→ 运行器判跑不起来 · 超时,不判没过;请求带着 waitMs', async () => {
    const home = tmp(); installBase(home)
    const addon = sampleAddon({ cases: [{ name: 'late', steps: [{ command: 'late' }], expect: { equals: 1 } }] })
    cpSync(addon, join(home, 'plugins', 'flashcards-read-aloud'), { recursive: true })
    const f = fakeSpawn({ states: ['running'], command: () => ({ error: 'the add-on or its base plugin was still setting up (its setup had not finished)', timeout: true }) })
    const sbx = sandbox(home, f, { copyPackage: copy, base: 'samples' })
    const r = createAddonSampleRunner({ sandbox: sbx, forsionHome: () => home, addonsEnabled: () => true, copyPackage: copy, log: () => {} })
    expect(await r.run({ folder: 'flashcards-read-aloud', id: 'flashcards-read-aloud', version: '0.1.0', baseVersion: '1.3.0', baseData: false }))
      .toEqual({ result: 'unrunnable', reason: 'timeout', detail: 'the add-on or its base plugin was still setting up (its setup had not finished)' })
    expect(f.reqs.filter((x) => x.op === 'command').map((x) => x.args)).toEqual([{ command: 'late', args: {}, waitMs: expect.any(Number) }])
    expect(JSON.parse(f.seen[0].env.FORSION_SANDBOX_INFO!).samples).toEqual({ baseData: false })
    expect(existsSync(sandboxPaths(home, 'flashcards-read-aloud', 'samples').root)).toBe(false) // 跑完清空
    await sbx.dispose()
  })

  it('样例自己的槽位(base samples):startQuiet 不截图;step 分清命令的回答和沙箱没回答;wipe 停掉并清空槽位', async () => {
    const home = tmp(); installBase(home)
    const f = fakeSpawn({ states: ['running'], command: (a) => (
      a.command === 'v' ? { ok: true, result: { kind: 'value', value: 3 } }
        : a.command === 'gone' ? { ok: false, error: 'no command "gone"' }
          : a.command === 'slow' ? { error: 'the command did not finish within 20s', timeout: true }
            : a.command === 'notready' ? { error: 'the sandbox page is not ready', infra: true }
              : { ok: true }) })
    const sbx = sandbox(home, f, { copyPackage: copy, base: 'samples' })
    // 槽位里的拓展拷贝(运行器的做法):<home>/samples/<包名>/addon
    const root = sandboxPaths(home, 'flashcards-read-aloud', 'samples').root
    mkdirSync(root, { recursive: true })
    cpSync(sampleAddon({ cases: [{ name: 'x', steps: [{ command: 'v' }], expect: { equals: 3 } }] }), join(root, 'addon'), { recursive: true })
    const started = await sbx.startQuiet(join(root, 'addon'))
    expect(started.ok).toBe(true)
    expect(started.image).toBeUndefined()
    expect(f.ops).not.toContain('screenshot')
    expect(JSON.parse(started.text!)).toMatchObject({ state: 'running', addon: { found: true, version: '1.3.0' } })
    expect(f.seen[0].args).toEqual(expect.arrayContaining([`--user-data-dir=${join(root, 'userdata')}`]))
    expect(await sbx.step('v')).toEqual({ kind: 'answer', ok: true, result: { kind: 'value', value: 3 } })
    expect(await sbx.step('gone')).toEqual({ kind: 'answer', ok: false, error: 'no command "gone"', result: null })
    expect(await sbx.step('slow')).toMatchObject({ kind: 'infra', timeout: true })
    expect(await sbx.step('notready')).toMatchObject({ kind: 'infra', error: 'the sandbox page is not ready' })
    expect(await sbx.step('plain')).toEqual({ kind: 'answer', ok: true, result: null }) // 老子进程:没带返回值
    expect(existsSync(root)).toBe(true)
    expect(await sbx.wipe('flashcards-read-aloud')).toBe(true)
    expect(f.ops).toContain('quit')
    expect(existsSync(root)).toBe(false)
    expect(sbx.state().running).toBe(false)
    expect(await sbx.step('v')).toEqual({ kind: 'infra', error: 'the sandbox is not running' })
    // 开发沙箱那个父目录一个字节没碰
    expect(existsSync(join(home, 'sandbox'))).toBe(false)
    await sbx.dispose()
  })

  it('wipe:槽位是软链出去的 → 不删(回 false),链出去的那头原样留着;没有槽位 = 已经清了', async () => {
    const home = tmp()
    const sbx = sandbox(home, fakeSpawn(), { base: 'samples' })
    expect(await sbx.wipe('nothing-here')).toBe(true)
    const outside = tmp(); writeFileSync(join(outside, 'keep.txt'), 'user file')
    mkdirSync(join(home, 'samples'), { recursive: true })
    symlinkSync(outside, join(home, 'samples', 'linked'), process.platform === 'win32' ? 'junction' : 'dir')
    expect(await sbx.wipe('linked')).toBe(false)
    expect(readFileSync(join(outside, 'keep.txt'), 'utf8')).toBe('user file')
    // samples 父目录自己是软链出去的:同样不删;槽位在那头还不存在时也回 false(不然调用方会接着往链出去的那头拷)
    const home2 = tmp(); const out2 = tmp(); mkdirSync(join(out2, 'x'), { recursive: true }); writeFileSync(join(out2, 'x', 'keep.txt'), '1')
    symlinkSync(out2, join(home2, 'samples'), process.platform === 'win32' ? 'junction' : 'dir')
    expect(await sandbox(home2, fakeSpawn(), { base: 'samples' }).wipe('x')).toBe(false)
    expect(existsSync(join(out2, 'x', 'keep.txt'))).toBe(true)
    expect(await sandbox(home2, fakeSpawn(), { base: 'samples' }).wipe('not-there')).toBe(false)
    // 不合规的插件 id:不碰
    expect(await sandbox(home, fakeSpawn(), { base: 'samples' }).wipe('../sandbox')).toBe(false)
  })

  it('两个实例互不顶掉:开发沙箱开着时样例槽位起停,开发沙箱照旧在跑', async () => {
    const home = tmp(); installBase(home)
    const fDev = fakeSpawn({ states: ['running'] })
    const dev = sandbox(home, fDev, { copyPackage: copy })
    await dev.exec('start', { dir: pluginDir() }, { sessionId: 's1' })
    const fS = fakeSpawn({ states: ['running'] })
    const smp = sandbox(home, fS, { copyPackage: copy, base: 'samples' })
    const root = sandboxPaths(home, 'flashcards-read-aloud', 'samples').root
    mkdirSync(root, { recursive: true })
    cpSync(sampleAddon({ cases: [] }), join(root, 'addon'), { recursive: true })
    expect((await smp.startQuiet(join(root, 'addon'))).ok).toBe(true)
    expect(await smp.wipe('flashcards-read-aloud')).toBe(true)
    expect(dev.state()).toMatchObject({ running: true, pluginId: 'reading-log', sessionId: 's1' })
    expect(fDev.ops).not.toContain('quit')
    await dev.dispose()
  })
})

// ── 适配拓展(叠在两个原插件上;插件拓展第 2 期第 5 步,12-09)──
describe('适配拓展', () => {
  const PAIR = 'flashcards-reading-bridge'
  /** 被测的适配拓展:extends 两项(第一个是商店装的 flashcards,第二个是普通目录的 reading-log)。 */
  const adapterDir = (): string => addonDir([{ id: 'flashcards' }, { id: 'reading-log' }], PAIR)
  const rootOf = (home: string) => join(home, 'sandbox', PAIR)
  const pluginsOf = (home: string) => join(rootOf(home), 'home', 'plugins')
  const markOf = (home: string) => JSON.parse(readFileSync(join(rootOf(home), 'addon-base.json'), 'utf8'))

  it('sandboxExtendsIds:按 extends 的顺序、最多两个;第一项写坏 = 不是拓展(和 sandboxExtendsId 一致);后面写坏 / 重复 / 点名自己的跳过', async () => {
    expect(sandboxExtendsIds({ extends: 'flashcards' })).toEqual(['flashcards'])
    expect(sandboxExtendsIds({ extends: { id: 'flashcards' } })).toEqual(['flashcards'])
    expect(sandboxExtendsIds({ extends: [{ id: 'flashcards' }, { id: 'reading-log' }] })).toEqual(['flashcards', 'reading-log'])
    expect(sandboxExtendsIds({ extends: ['flashcards', 'reading-log', 'third'] })).toEqual(['flashcards', 'reading-log'])
    expect(sandboxExtendsIds({ extends: [{ id: 'flashcards' }, { id: 'Bad Id' }, { id: 'reading-log' }] })).toEqual(['flashcards', 'reading-log'])
    expect(sandboxExtendsIds({ extends: [{ id: 'flashcards' }, ['reading-log']] })).toEqual(['flashcards'])
    expect(sandboxExtendsIds({ extends: [{ id: 'flashcards' }, { id: 'flashcards' }] })).toEqual(['flashcards'])
    expect(sandboxExtendsIds({ id: PAIR, extends: [{ id: 'flashcards' }, { id: PAIR }] })).toEqual(['flashcards'])
    // 第一项写坏:两个都当没写(sandboxExtendsId 也是 '',函数体没动)
    expect(sandboxExtendsIds({ extends: [{ id: 'Bad Id' }, { id: 'reading-log' }] })).toEqual([])
    expect(sandboxExtendsId({ extends: [{ id: 'Bad Id' }, { id: 'reading-log' }] })).toBe('')
    for (const bad of [undefined, null, '', 'Bad Id', { id: 3 }, [], ['../x']]) expect(sandboxExtendsIds({ extends: bad })).toEqual([])
    // 清单:适配拓展带 extendsIds(第一项 = extendsId);单原插件 = [extendsId];普通插件没有这个键
    expect(await readSandboxManifest(adapterDir())).toMatchObject({ extendsId: 'flashcards', extendsIds: ['flashcards', 'reading-log'] })
    expect((await readSandboxManifest(addonDir())).extendsIds).toEqual(['flashcards'])
    expect('extendsIds' in await readSandboxManifest(pluginDir())).toBe(false)
    expect([...await sandboxRequiredPlugins(adapterDir())].sort()).toEqual(['flashcards', 'reading-log'])
  })

  it('重起键:单原插件 / 普通插件和以前逐字节相同(手写的字面量);适配拓展多一段 [第二个原插件的包名, 它那一段],没找到 = null', async () => {
    const home = tmp()
    const fc = installBase(home, MARKET, 'flashcards', '1.3.0', { requiresPlugins: [{ id: 'forsion-xuan' }, { id: 'forsion-calendar', minVersion: '0.2.0' }] })
    const single = addonDir()
    expect(await sandboxNeedsKey(single, 'flashcards', { dir: fc, folder: MARKET }))
      .toBe('[["flashcards"],"flashcards",["market-7c1f0d2e-4b6a-4c3e-9f1a-2d5b8e6a0c41","1.3.0",[["forsion-calendar","0.2.0"],["forsion-xuan",""]]]]')
    expect(await sandboxNeedsKey(single, 'flashcards', null)).toBe('[["flashcards"],"flashcards",null]')
    expect(await sandboxNeedsKey(pluginDir(), undefined, null)).toBe('[[],"",null]')
    const rl = installBase(home, 'reading-log', 'reading-log', '2.0.0')
    expect(await sandboxNeedsKey(adapterDir(), 'flashcards', { dir: fc, folder: MARKET }, { id: 'reading-log', base: { dir: rl, folder: 'reading-log' } }))
      .toBe('[["flashcards","reading-log"],"flashcards",["market-7c1f0d2e-4b6a-4c3e-9f1a-2d5b8e6a0c41","1.3.0",[["forsion-calendar","0.2.0"],["forsion-xuan",""]]],["reading-log",["reading-log","2.0.0",[]]]]')
    expect(await sandboxNeedsKey(adapterDir(), 'flashcards', null, { id: 'reading-log', base: null })).toBe('[["flashcards","reading-log"],"flashcards",null,["reading-log",null]]')
  })

  it('两个原插件都拷进沙箱(目录名原样、只拷包),标记记全部;状态 addon = 第一个、addons 两项,开关每项都填;什么都没变 = 就地重载;第二个升级 → 重起重拷;改回单原插件 → 第二个删掉', async () => {
    const home = tmp(); installBase(home); installBase(home, 'reading-log', 'reading-log', '2.0.0')
    const dir = adapterDir(); const f = fakeSpawn({ states: ['running'] })
    const sbx = sandbox(home, f, { addonsEnabled: () => false })
    const r = await sbx.exec('start', { dir })
    expect(r.ok).toBe(true)
    expect(readdirSync(pluginsOf(home)).sort()).toEqual([MARKET, 'reading-log'].sort())
    expect(existsSync(join(rootOf(home), 'home', 'plugins-data'))).toBe(false)
    expect(markOf(home)).toEqual({ folder: MARKET, folders: [MARKET, 'reading-log'] })
    const A = { base: 'flashcards', found: true, folder: MARKET, version: '1.3.0', hostSwitch: false }
    const B = { base: 'reading-log', found: true, folder: 'reading-log', version: '2.0.0', hostSwitch: false }
    expect(JSON.parse(r.text!).addon).toEqual(A)
    expect(JSON.parse(r.text!).addons).toEqual([A, B])
    expect(sbx.state().status?.addons).toEqual([A, B])
    for (const ud of ['userdata', 'userdata-dev']) expect(cfgOf(home, PAIR, ud)).toMatchObject({ pluginAddonsEnabled: true })
    // 子进程那边:标记里的两份都认得,第一项 = sandboxCopiedBase
    const sbxHome = join(rootOf(home), 'home')
    expect(await sandboxCopiedBase(sbxHome)).toBe(join(sbxHome, 'plugins', MARKET))
    expect(await sandboxCopiedBases(sbxHome)).toEqual([join(sbxHome, 'plugins', MARKET), join(sbxHome, 'plugins', 'reading-log')])
    await sbx.exec('start', { dir })
    expect(f.seen).toHaveLength(1)
    expect(f.ops.filter((o) => o === 'reload')).toHaveLength(1)
    installBase(home, 'reading-log', 'reading-log', '2.1.0')
    const r2 = await sbx.exec('start', { dir })
    expect(f.seen).toHaveLength(2)
    expect(JSON.parse(readFileSync(join(pluginsOf(home), 'reading-log', 'manifest.json'), 'utf8')).version).toBe('2.1.0')
    expect(JSON.parse(r2.text!).addons[1]).toMatchObject({ base: 'reading-log', found: true, version: '2.1.0' })
    await sbx.exec('start', { dir })
    expect(f.seen).toHaveLength(2)
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ id: PAIR, name: 'x', version: '0.1.0', main: 'main.js', apiVersion: 2, extends: { id: 'flashcards' } }))
    const r3 = await sbx.exec('start', { dir })
    expect(f.seen).toHaveLength(3)
    expect(readdirSync(pluginsOf(home))).toEqual([MARKET])
    expect(markOf(home)).toEqual({ folder: MARKET, folders: [MARKET] })
    expect(JSON.parse(r3.text!).addons).toEqual([A])
    // 用户那份的两个原插件一个字节没动
    expect(JSON.parse(readFileSync(join(home, 'plugins', MARKET, 'manifest.json'), 'utf8')).version).toBe('1.3.0')
    await sbx.dispose()
  })

  it('某一个原插件用户那份没装:那一项 found = false、另一个照拷;什么都没变 = 就地重载;装上了 → 重起拷进来;只剩第二个时标记的 folder 记它', async () => {
    const home = tmp(); installBase(home); const dir = adapterDir(); const f = fakeSpawn({ states: ['running'] })
    const sbx = sandbox(home, f, { addonsEnabled: () => true })
    const r = await sbx.exec('start', { dir })
    expect(JSON.parse(r.text!).addons).toEqual([
      { base: 'flashcards', found: true, folder: MARKET, version: '1.3.0', hostSwitch: true },
      { base: 'reading-log', found: false, folder: '', version: '', hostSwitch: true },
    ])
    expect(readdirSync(pluginsOf(home))).toEqual([MARKET])
    expect(markOf(home)).toEqual({ folder: MARKET, folders: [MARKET] })
    await sbx.exec('start', { dir })
    expect(f.seen).toHaveLength(1)
    installBase(home, 'reading-log', 'reading-log', '2.0.0')
    await sbx.exec('start', { dir })
    expect(f.seen).toHaveLength(2)
    expect(readdirSync(pluginsOf(home)).sort()).toEqual([MARKET, 'reading-log'].sort())
    // 第一个卸了:addon(第一个)found = false,第二个照拷;标记的 folder = 拷进来的第一个
    rmSync(join(home, 'plugins', MARKET), { recursive: true })
    const r3 = await sbx.exec('start', { dir })
    expect(f.seen).toHaveLength(3)
    expect(readdirSync(pluginsOf(home))).toEqual(['reading-log'])
    expect(JSON.parse(r3.text!).addon).toEqual({ base: 'flashcards', found: false, folder: '', version: '', hostSwitch: true })
    expect(markOf(home)).toEqual({ folder: 'reading-log', folders: ['reading-log'] })
    await sbx.exec('start', { dir })
    expect(f.seen).toHaveLength(3)
    // 两个都没装:不拷、不写标记
    rmSync(join(home, 'plugins', 'reading-log'), { recursive: true })
    await sbx.exec('start', { dir })
    expect(f.seen).toHaveLength(4)
    expect(readdirSync(pluginsOf(home))).toEqual([])
    expect(existsSync(join(rootOf(home), 'addon-base.json'))).toBe(false)
    await sbx.dispose()
  })

  it('标记:只有 folder 的旧标记照删;folders 里写坏的(.. / 带路径 / 点开头 / 不是字符串)不删也不认,沙箱 home 里别的东西一个字节不动', async () => {
    const home = tmp(); installBase(home); installBase(home, 'reading-log', 'reading-log', '2.0.0')
    const plugins = pluginsOf(home)
    mkdirSync(join(plugins, 'stale-old'), { recursive: true }); mkdirSync(join(plugins, 'stale-new'), { recursive: true })
    writeFileSync(join(rootOf(home), 'home', 'keep.txt'), 'keep')
    writeFileSync(join(rootOf(home), 'addon-base.json'), JSON.stringify({ folder: 'stale-old', folders: ['stale-new', '..', '../../plugins', 3, '.hidden'] }))
    const f = fakeSpawn({ states: ['running'] })
    const sbx = sandbox(home, f)
    await sbx.exec('start', { dir: adapterDir() })
    expect(readdirSync(plugins).sort()).toEqual([MARKET, 'reading-log'].sort())
    expect(readFileSync(join(rootOf(home), 'home', 'keep.txt'), 'utf8')).toBe('keep')
    expect(existsSync(join(home, 'plugins', MARKET, 'manifest.json'))).toBe(true)
    // 只有 folder 的旧标记(12-09 之前写的):照认、照删
    await sbx.dispose()
    writeFileSync(join(rootOf(home), 'addon-base.json'), JSON.stringify({ folder: 'reading-log' }))
    const f2 = fakeSpawn({ states: ['running'] })
    const sbx2 = sandbox(home, f2)
    await sbx2.exec('start', { dir: addonDir(undefined, PAIR) })
    expect(readdirSync(plugins).sort()).toEqual([MARKET].sort()) // reading-log 删了;MARKET 是这回拷进来的
    // sandboxCopiedBases:坏的跳过、去重,顺序照记的
    const sbxHome = join(rootOf(home), 'home')
    writeFileSync(join(rootOf(home), 'addon-base.json'), JSON.stringify({ folder: 'reading-log', folders: ['..', 'reading-log', '../x', MARKET] }))
    expect(await sandboxCopiedBases(sbxHome)).toEqual([join(plugins, 'reading-log'), join(plugins, MARKET)])
    writeFileSync(join(rootOf(home), 'addon-base.json'), '{"fold')
    expect(await sandboxCopiedBases(sbxHome)).toEqual([])
    expect(await sandboxCopiedBases('')).toEqual([])
    await sbx2.dispose()
  })

  it('子进程播种两个原插件各自点名的内置包:逐个 seedBase,不是内置包就按清单认拷进来的那一份(不按下标);只装了第二个也认得对', async () => {
    const home = tmp()
    installBase(home, MARKET, 'flashcards', '1.3.0', { requiresPlugins: ['forsion-calendar'] })
    installBase(home, 'reading-log', 'reading-log', '2.0.0', { requiresPlugins: ['forsion-xuan'] })
    const dir = adapterDir(); const f = fakeSpawn({ states: ['running'] })
    const sbx = sandbox(home, f)
    await sbx.exec('start', { dir })
    const sbxHome = join(rootOf(home), 'home')
    const all = ['flashcards', 'forsion-calendar', 'forsion-xuan', 'reading-log']
    expect([...await sandboxSeedPlugins(dir, sbxHome)].sort()).toEqual(all)
    const seeded: string[] = []
    expect([...await sandboxSeedPlugins(dir, sbxHome, { seedBase: async (id) => { seeded.push(id); return null } })].sort()).toEqual(all)
    expect(seeded).toEqual(['flashcards', 'reading-log'])
    // 第二个原插件是随包内置包、胜出的是随包那份:读它点名的,不读拷进来的
    const bundled = join(tmp(), 'bundled-reading-log'); mkdirSync(bundled, { recursive: true })
    writeFileSync(join(bundled, 'manifest.json'), JSON.stringify({ id: 'reading-log', version: '2.5.0', main: 'main.js', apiVersion: 1, requiresPlugins: ['forsion-extend'] }))
    expect([...await sandboxSeedPlugins(dir, sbxHome, { seedBase: async (id) => (id === 'reading-log' ? bundled : null) })].sort())
      .toEqual(['flashcards', 'forsion-calendar', 'forsion-extend', 'reading-log'])
    expect([...await sandboxSeedPlugins(dir, sbxHome, { seedBase: async () => { throw new Error('seed failed') } })].sort()).toEqual(all)
    // 只装了第二个:标记里只有它,还是按清单认给第二个,不错配给第一个
    rmSync(join(home, 'plugins', MARKET), { recursive: true })
    await sbx.exec('start', { dir })
    expect([...await sandboxSeedPlugins(dir, sbxHome)].sort()).toEqual(['flashcards', 'forsion-xuan', 'reading-log'])
    await sbx.dispose()
  })

  it('单原插件逐字节不变:状态 addon 同以前、addons = [addon];普通插件 addons = [];样例实例的 samples 段原样;适配拓展的 samples 段多 baseDataBy(只收包名样的键、布尔值)', async () => {
    const home = tmp(); installBase(home); installBase(home, 'reading-log', 'reading-log', '2.0.0')
    const f = fakeSpawn({ states: ['running'] })
    const sbx = sandbox(home, f, { addonsEnabled: () => true })
    const r = await sbx.exec('start', { dir: addonDir() })
    const st = JSON.parse(r.text!)
    expect(st.addon).toEqual({ base: 'flashcards', found: true, folder: MARKET, version: '1.3.0', hostSwitch: true })
    expect(st.addons).toEqual([st.addon])
    await sbx.exec('start', { dir: pluginDir() })
    expect(sbx.state().status).toMatchObject({ addon: null, addons: [] })
    await sbx.dispose()
    // 样例实例:FORSION_SANDBOX_INFO 的原样字符串(手写字面量)
    const raw = (fs: ReturnType<typeof fakeSpawn>, i: number) => fs.seen[i].env.FORSION_SANDBOX_INFO!
    const fs = fakeSpawn({ states: ['running'] })
    const smp = sandbox(home, fs, { base: 'samples' })
    await smp.startQuiet(addonDir())
    expect(raw(fs, 0).endsWith(',"samples":{"baseData":false}}')).toBe(true)
    await smp.startQuiet(addonDir(), { baseData: true })
    expect(raw(fs, 1).endsWith(',"samples":{"baseData":true}}')).toBe(true)
    await smp.startQuiet(adapterDir(), { baseData: false, baseDataBy: { flashcards: false, 'reading-log': true } })
    expect(raw(fs, 2).endsWith(',"samples":{"baseData":false,"baseDataBy":{"flashcards":false,"reading-log":true}}}')).toBe(true)
    await smp.startQuiet(adapterDir(), { baseData: false, baseDataBy: { 'Bad Key': true, x: 'yes' as unknown as boolean } })
    expect(raw(fs, 3).endsWith(',"samples":{"baseData":false}}')).toBe(true)
    await smp.dispose()
  })

  it('经子进程到运行器:适配拓展的样例 —— 两个原插件都拷进样例沙箱,按包名核 status.addons;读数据的闸逐个收窄(请求说给,主进程不给)', async () => {
    const home = tmp(); installBase(home); installBase(home, 'reading-log', 'reading-log', '2.0.0')
    const d = addonDir([{ id: 'flashcards' }, { id: 'reading-log' }], PAIR)
    const m = JSON.parse(readFileSync(join(d, 'manifest.json'), 'utf8'))
    writeFileSync(join(d, 'manifest.json'), JSON.stringify({ ...m, samples: 'samples.json' }))
    writeFileSync(join(d, 'samples.json'), JSON.stringify({ cases: [{ name: 'pair', steps: [{ command: 'sync' }], expect: { equals: 1 } }] }))
    cpSync(d, join(home, 'plugins', PAIR), { recursive: true })
    const f = fakeSpawn({ states: ['running'], command: () => ({ ok: true, result: { kind: 'value', value: 1 } }) })
    const copy = async (src: { dir: string; folder: string }, to: string): Promise<void> => { cpSync(src.dir, join(to, src.folder), { recursive: true }) }
    const sbx = sandbox(home, f, { copyPackage: copy, base: 'samples' })
    const logs: string[] = []
    const r = createAddonSampleRunner({ sandbox: sbx, forsionHome: () => home, addonsEnabled: () => true, copyPackage: copy, log: (x) => logs.push(x) })
    const req = { folder: PAIR, id: PAIR, version: '0.1.0', baseVersion: '1.3.0', baseData: true, bases: [{ id: 'flashcards', version: '1.3.0' }, { id: 'reading-log', version: '2.0.0' }], baseDataBy: { flashcards: true, 'reading-log': true } }
    expect(await r.run(req)).toEqual({ result: 'passed', cases: 1 })
    expect(JSON.parse(f.seen[0].env.FORSION_SANDBOX_INFO!).samples).toEqual({ baseData: false, baseDataBy: { flashcards: false, 'reading-log': false } })
    expect(logs[0]).toMatch(new RegExp(`${PAIR}@0\\.1\\.0 on bases flashcards 1\\.3\\.0, reading-log 2\\.0\\.0: passed`))
    // 请求的版本和用户那份对不上(第二个):点名是哪个
    expect(await r.run({ ...req, bases: [req.bases[0], { id: 'reading-log', version: '1.9.0' }] }))
      .toEqual({ result: 'unrunnable', reason: 'base-version', detail: 'the installed base "reading-log" is 2.0.0, not 1.9.0' })
    await sbx.dispose()
  })
})
