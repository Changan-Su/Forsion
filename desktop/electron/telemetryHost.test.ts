import { describe, expect, it } from 'vitest'
import {
  BUFFER_CAP, COMMAND_PAIR_CAP, HOURLY_CAP, INVENTORY_CAP, MODEL_PAIR_CAP, ONCE_CAP, RENDERER_REPORT_KINDS, STACK_CAP,
  appUpdateProps, coreUpdateProps, createStartupTracker, storeUpdateTelemetry, createTelemetryHost, crashFromError, engineExitProps, processGoneProps, publicPluginId, shapeRendererReport,
  telemetryPackaged, updateProps,
  type HostTelemetryEvent,
} from './telemetryHost'

const host = (packaged = true) => createTelemetryHost({
  packaged, sessionId: '00000000-0000-4000-8000-000000000000', channel: () => 'stable', coreVersion: () => '2.13.13', now: () => Date.UTC(2026, 9, 28, 9, 0, 0),
})

describe('shapeRendererReport:渲染层上报的整形与校验', () => {
  it('种类不在 §9 的清单里、或 props 不是对象 → 丢', () => {
    expect(shapeRendererReport('agent_run', { name: 'x' })).toBeNull()
    expect(shapeRendererReport('perf', { kind: 'startup' })).toBeNull()
    expect(shapeRendererReport('update', { target: 'app', outcome: 'error' })).toBeNull() // update 只由主进程自己报
    expect(shapeRendererReport('app_counts', { achChatSend: 3 })).toBeNull() // 计数只能经 count 攒
    expect(shapeRendererReport(undefined, { message: 'x' })).toBeNull()
    expect(shapeRendererReport('crash', 'boom')).toBeNull()
    expect(shapeRendererReport('crash', ['boom'])).toBeNull()
    // setting_change 不许直接当 feature 报(值没归档):只走 setting 种类
    expect(shapeRendererReport('feature', { name: 'setting_change', key: 'ui.themeMode', value: 'dark' })).toBeNull()
    expect(RENDERER_REPORT_KINDS).toEqual(['crash', 'feature', 'longtasks', 'plugin_install', 'plugin_deps', 'plugin_lifecycle', 'plugin_load', 'onboarding', 'guide_tip', 'count', 'command', 'setting',
      'quotaPrompt', 'pluginInventory', 'modelCount', 'firstRun'])
  })

  it('crash:报错原文不转发(栈头那几行也剥掉,只留「at」帧),stack 封顶 8000;错误名只留合法字符', () => {
    const head = 'Error: open /Users/me/secret "my title"\nsecond line of the message\n'
    const r = shapeRendererReport('crash', { reason: 'rejection', errorName: 'Type Error<script>', message: 'm'.repeat(5000), stack: head + '    at f (app.js:1:2)\n'.repeat(2000), extra: 'dropped' })
    expect(r).not.toBeNull()
    const props = (r as { props: Record<string, unknown> }).props
    expect(props.process).toBe('renderer')
    expect(props.reason).toBe('rejection')
    expect(props.errorName).toBe('Type-Errorscript')
    expect(props).not.toHaveProperty('message')
    expect((props.stack as string).length).toBe(STACK_CAP)
    expect(props.stack).toMatch(/^    at f /)
    expect(props.stack).not.toContain('secret')
    expect(props).not.toHaveProperty('extra')
    expect(shapeRendererReport('crash', { errorName: 'Error', stack: 'Error: no frames here' })).toEqual({ event: 'crash', props: { process: 'renderer', reason: 'exception', errorName: 'Error' } })
    expect(shapeRendererReport('crash', { message: '' })).toBeNull() // 什么都没有就不报
  })

  it('crash 的 pluginId:只有内置 / 商店的原样,其余 local', () => {
    const pid = (pluginId: unknown, pluginOfficial: unknown) => (shapeRendererReport('crash', { errorName: 'Error', pluginId, pluginOfficial }) as { props: Record<string, unknown> }).props.pluginId
    expect(pid('forsion-extend', true)).toBe('forsion-extend')
    expect(pid('my-secret-plugin', false)).toBe('local')
    expect(pid('x'.repeat(65), true)).toBe('local') // 白名单 max 64
  })

  it('space_open:内置给 Space id;插件 Space 给 plugin + 插件 id(侧载 → local);用户自建的给 custom、不带 id', () => {
    expect(shapeRendererReport('feature', { name: 'space_open', origin: 'builtin', space: 'muse' })).toEqual({ event: 'feature', props: { name: 'space_open', kind: 'muse' } })
    expect(shapeRendererReport('feature', { name: 'space_open', origin: 'plugin', pluginId: 'market-3f0c8a8e-1b2c-4d5e-8f90-123456789abc', pluginOfficial: true }))
      .toEqual({ event: 'feature', props: { name: 'space_open', kind: 'plugin', id: 'market-3f0c8a8e-1b2c-4d5e-8f90-123456789abc' } })
    expect(shapeRendererReport('feature', { name: 'space_open', origin: 'plugin', pluginId: 'my-side-loaded', pluginOfficial: false }))
      .toEqual({ event: 'feature', props: { name: 'space_open', kind: 'plugin', id: 'local' } })
    expect(shapeRendererReport('feature', { name: 'space_open', origin: 'user', space: '我的周报' })).toEqual({ event: 'feature', props: { name: 'space_open', kind: 'custom' } })
    expect(shapeRendererReport('feature', { name: 'space_open', origin: 'builtin', space: 'has space' })).toBeNull()
    expect(shapeRendererReport('feature', { name: 'space_open', space: 'muse' })).toBeNull() // 来源不明不报
  })

  it('view_open:给 View 类型;插件视图只记 plugin,不把插件 id 漏进 kind', () => {
    expect(shapeRendererReport('feature', { name: 'view_open', view: 'calendar' })).toEqual({ event: 'feature', props: { name: 'view_open', kind: 'calendar' } })
    expect(shapeRendererReport('feature', { name: 'view_open', view: 'plugin:my-side-loaded:main' })).toEqual({ event: 'feature', props: { name: 'view_open', kind: 'plugin' } })
    expect(shapeRendererReport('feature', { name: 'view_open', view: 'x'.repeat(61) })).toBeNull()
  })

  it('plugin_open:内置 / 商店的原样,侧载 / 不合规的 local', () => {
    expect(shapeRendererReport('feature', { name: 'plugin_open', pluginId: 'forsion-calendar', pluginOfficial: true })).toEqual({ event: 'feature', props: { name: 'plugin_open', id: 'forsion-calendar' } })
    expect(shapeRendererReport('feature', { name: 'plugin_open', pluginId: 'acme-notes', pluginOfficial: false })).toEqual({ event: 'feature', props: { name: 'plugin_open', id: 'local' } })
    expect(shapeRendererReport('feature', { name: 'plugin_open', pluginId: '../../etc', pluginOfficial: true })).toEqual({ event: 'feature', props: { name: 'plugin_open', id: 'local' } })
  })

  it('longtasks:只收正整数', () => {
    expect(shapeRendererReport('longtasks', { count: 7 })).toEqual({ longTasks: 7 })
    expect(shapeRendererReport('longtasks', { count: 0 })).toBeNull()
    expect(shapeRendererReport('longtasks', { count: -3 })).toBeNull()
    expect(shapeRendererReport('longtasks', { count: 1.5 })).toBeNull()
  })

  it('publicPluginId:official 必须是 true 本身', () => {
    expect(publicPluginId('forsion-extend', 'true')).toBe('local')
    expect(publicPluginId(42, true)).toBe('local')
  })
})

describe('宿主事件的形状', () => {
  it('主进程异常 → crash(main),报错原文不转发', () => {
    const e = new RangeError(`bad ${'x'.repeat(3000)} /Users/me/notes.md`)
    const p = crashFromError('main', 'exception', e, { uptimeS: 12 })
    expect(p).toMatchObject({ process: 'main', reason: 'exception', errorName: 'RangeError', uptimeS: 12 })
    expect(p).not.toHaveProperty('message')
    expect(p.stack).toMatch(/^\s+at /)
    expect(String(p.stack)).not.toContain('notes.md')
    expect(crashFromError('main', 'rejection', 'plain string')).toEqual({ process: 'main', reason: 'rejection', errorName: 'string' })
  })

  it('引擎意外退出:退出码 / 信号映射;Windows NTSTATUS 超出 int 记进 errorName', () => {
    expect(engineExitProps(1, null, 30)).toEqual({ process: 'engine', reason: 'abnormal-exit', exitCode: 1, uptimeS: 30 })
    expect(engineExitProps(null, 'SIGSEGV')).toEqual({ process: 'engine', reason: 'crashed', errorName: 'SIGSEGV' })
    expect(engineExitProps(null, 'SIGKILL')).toEqual({ process: 'engine', reason: 'killed', errorName: 'SIGKILL' })
    expect(engineExitProps(3221225477, null)).toEqual({ process: 'engine', reason: 'abnormal-exit', errorName: '0xC0000005' })
  })

  it('渲染 / 子进程没了:clean-exit 不算;未知 reason → other;子进程类型进 errorName', () => {
    expect(processGoneProps('renderer', { reason: 'clean-exit', exitCode: 0 })).toBeNull()
    expect(processGoneProps('renderer', { reason: 'oom', exitCode: 9 }, 5)).toEqual({ process: 'renderer', reason: 'oom', exitCode: 9, uptimeS: 5 })
    expect(processGoneProps('other', { type: 'Sandbox helper', reason: 'memory-eviction', exitCode: 1 })).toEqual({ process: 'other', reason: 'other', exitCode: 1, errorName: 'Sandbox-helper' })
  })

  it('Windows 结束会话被系统强杀(0x40010004)不算崩溃;别的平台同一个数照报', () => {
    // 生产遥测原样的三种:引擎 abnormal-exit、渲染进程 killed、Utility 子进程 killed
    expect(engineExitProps(1073807364, null, 39074, 'win32')).toBeNull()
    expect(processGoneProps('renderer', { reason: 'killed', exitCode: 1073807364 }, 9751, 'win32')).toBeNull()
    expect(processGoneProps('other', { type: 'Utility', reason: 'killed', exitCode: 1073807364 }, 9416, 'win32')).toBeNull()
    expect(processGoneProps('renderer', { reason: 'killed', exitCode: 1073807364 }, 1, 'darwin')).toMatchObject({ reason: 'killed', exitCode: 1073807364 })
    // 别的 killed 照报(外部 SIGTERM、别的退出码)
    expect(processGoneProps('renderer', { reason: 'killed', exitCode: 15 }, 1, 'darwin')).toMatchObject({ reason: 'killed', exitCode: 15 })
    expect(processGoneProps('renderer', { reason: 'killed', exitCode: 1 }, 1, 'win32')).toMatchObject({ reason: 'killed', exitCode: 1 })
  })

  it('退出码超出 int(Windows 崩溃码,常是负数):渲染进程记成十六进制,子进程记成「类型:码」', () => {
    expect(processGoneProps('renderer', { reason: 'crashed', exitCode: -1073741819 }, 117, 'win32')).toEqual({ process: 'renderer', reason: 'crashed', errorName: '0xC0000005', uptimeS: 117 })
    expect(processGoneProps('other', { type: 'GPU', reason: 'crashed', exitCode: 3221225477 }, 1, 'win32')).toEqual({ process: 'other', reason: 'crashed', errorName: 'GPU:0xC0000005', uptimeS: 1 })
    expect(processGoneProps('other', { type: 'GPU', reason: 'crashed', exitCode: 34 }, 1, 'win32')).toEqual({ process: 'other', reason: 'crashed', exitCode: 34, errorName: 'GPU', uptimeS: 1 })
  })
})

describe('createTelemetryHost:缓冲、回放、上限', () => {
  it('首个订阅者之前最多攒 50 条(留最早的),订阅时一次性回放;之后直接投递、不再攒', () => {
    const h = host()
    for (let i = 0; i < BUFFER_CAP + 10; i++) h.emit('perf', { kind: 'hourly', rssMb: i })
    const got: HostTelemetryEvent[] = []
    const off = h.seam.subscribe((ev) => got.push(ev))
    expect(got).toHaveLength(BUFFER_CAP)
    expect(got[0]).toEqual({ event: 'perf', ts: '2026-10-28T09:00:00.000Z', props: { kind: 'hourly', rssMb: 0 } })
    h.emit('perf', { kind: 'hourly', rssMb: 999 })
    expect(got).toHaveLength(BUFFER_CAP + 1)
    off()
    h.emit('perf', { kind: 'hourly', rssMb: 1000 })
    const late: HostTelemetryEvent[] = []
    h.seam.subscribe((ev) => late.push(ev))
    expect(late).toHaveLength(0) // 退订后没人收就丢,不再攒
    expect(got).toHaveLength(BUFFER_CAP + 1)
  })

  it('订阅者抛错不影响别的订阅者与宿主', () => {
    const h = host()
    h.seam.subscribe(() => { throw new Error('bad') })
    const got: HostTelemetryEvent[] = []
    h.seam.subscribe((ev) => got.push(ev))
    expect(() => h.emit('crash', { process: 'main' })).not.toThrow()
    expect(got).toHaveLength(1)
  })

  it('report:坏种类丢;longtasks 攒进本小时,takeHour 读走并清零;crash / feature 每小时有上限', () => {
    const h = host()
    const got: HostTelemetryEvent[] = []
    h.seam.subscribe((ev) => got.push(ev))
    h.report('nope', { message: 'x' })
    h.report('longtasks', { count: 3 })
    h.report('longtasks', { count: 4 })
    expect(got).toHaveLength(0)
    expect(h.takeHour()).toEqual({ longTasks: 7 })
    expect(h.takeHour()).toEqual({ longTasks: 0 })
    for (let i = 0; i < HOURLY_CAP.crash + 5; i++) h.report('crash', { errorName: 'Error', stack: `    at e${i}` })
    expect(got.filter((e) => e.event === 'crash')).toHaveLength(HOURLY_CAP.crash)
    h.takeHour()
    h.report('crash', { errorName: 'Error' })
    expect(got.filter((e) => e.event === 'crash')).toHaveLength(HOURLY_CAP.crash + 1)
  })

  it('接缝成员照契约 §3', () => {
    const h = host(false)
    expect(h.seam.sessionId).toBe('00000000-0000-4000-8000-000000000000')
    expect(h.seam.packaged).toBe(false)
    expect(h.seam.channel()).toBe('stable')
    expect(h.seam.coreVersion()).toBe('2.13.13')
  })
})

describe('telemetryPackaged', () => {
  it('打包版且不是台架 / 沙箱才算;force 一律算、off 一律不算', () => {
    expect(telemetryPackaged({ isPackaged: true, harness: false, sandbox: false, env: undefined })).toBe(true)
    expect(telemetryPackaged({ isPackaged: false, harness: false, sandbox: false, env: undefined })).toBe(false)
    expect(telemetryPackaged({ isPackaged: true, harness: true, sandbox: false, env: undefined })).toBe(false)
    expect(telemetryPackaged({ isPackaged: true, harness: false, sandbox: true, env: undefined })).toBe(false)
    expect(telemetryPackaged({ isPackaged: true, harness: false, sandbox: false, env: 'off' })).toBe(false)
    expect(telemetryPackaged({ isPackaged: false, harness: true, sandbox: false, env: 'force' })).toBe(true)
  })
})

describe('createStartupTracker', () => {
  const tracker = (expectEngine: boolean) => {
    const out: Array<Record<string, unknown>> = []
    let timer: (() => void) | null = null
    const t = createStartupTracker({ expectEngine, waitMs: 60_000, emit: (p) => out.push(p), setTimer: (fn) => { timer = fn } })
    return { t, out, fire: () => timer?.() }
  }
  it('首帧 + 引擎就绪都齐了发一条,只发一次', () => {
    const { t, out, fire } = tracker(true)
    t.firstFrame(1234.4)
    expect(out).toHaveLength(0)
    t.engineReady(2500.6)
    expect(out).toEqual([{ kind: 'startup', startupMs: 1234, engineReadyMs: 2501 }])
    fire(); t.firstFrame(9); t.engineReady(9)
    expect(out).toHaveLength(1)
  })
  it('引擎迟迟不就绪:等到时限只带首帧;没有托管引擎:首帧就发', () => {
    const a = tracker(true)
    a.t.firstFrame(800)
    a.fire()
    expect(a.out).toEqual([{ kind: 'startup', startupMs: 800 }])
    const b = tracker(false)
    b.t.firstFrame(700)
    expect(b.out).toEqual([{ kind: 'startup', startupMs: 700 }])
  })
  it('启动后才知道不拉起引擎(外接引擎):首帧在前在后都不空等', () => {
    const a = tracker(true)
    a.t.firstFrame(600); a.t.noEngine()
    expect(a.out).toEqual([{ kind: 'startup', startupMs: 600 }])
    const b = tracker(true)
    b.t.noEngine(); b.t.firstFrame(650)
    expect(b.out).toEqual([{ kind: 'startup', startupMs: 650 }])
  })
})

// ── v2(契约 §9)──
/** 真实值(11-07 取自 api.forsion.net 的商店目录与本仓):商店条目 id 是裸 UUID,新装目录是 market-<UUID>,老条目目录是作者自起名。 */
const STORE_ID = 'c6ff39fc-e42e-4999-9b2c-23776defd853' // better-pdf 的商店条目 id
const ev = (r: ReturnType<typeof shapeRendererReport>) => r as { event: string; props: Record<string, unknown> }

describe('v2 渲染层上报的整形', () => {
  it('plugin_install:字段按白名单过,枚举外的归 other,报错原文 / 多余字段不带;错误类只在 outcome=error 时有', () => {
    const r = ev(shapeRendererReport('plugin_install', {
      pluginId: STORE_ID, pluginOfficial: true, entry: 'muse-card', kind: 'amadeus-plugin', source: 'github', stage: 'download',
      outcome: 'error', errorClass: 'timeout', durationMs: 1234, sizeKb: 88, restart: false, message: 'github.com: timeout', path: '/Users/x',
    }))
    expect(r).toEqual({ event: 'plugin_install', props: { id: STORE_ID, entry: 'muse-card', kind: 'amadeus-plugin', source: 'github', stage: 'download', outcome: 'error', errorClass: 'timeout', durationMs: 1234, sizeKb: 88, restart: false } })
    const ok = ev(shapeRendererReport('plugin_install', { pluginId: STORE_ID, pluginOfficial: true, entry: 'weird', kind: 'x', source: 'echo', stage: 'done', outcome: 'done', errorClass: 'timeout', durationMs: 1.5 }))
    expect(ok.props).toEqual({ id: STORE_ID, entry: 'other', kind: 'other', source: 'other', stage: 'done', outcome: 'done' })
    expect(shapeRendererReport('plugin_install', { pluginId: STORE_ID, pluginOfficial: true, outcome: 'maybe' })).toBeNull()
    expect(shapeRendererReport('plugin_install', { outcome: 'done' })).toBeNull()
    expect(ev(shapeRendererReport('plugin_install', { pluginId: 'my-private', pluginOfficial: false, outcome: 'done' })).props.id).toBe('local')
  })

  it('plugin_deps / plugin_lifecycle / plugin_load', () => {
    expect(ev(shapeRendererReport('plugin_deps', { total: 3, installed: 1, failedAt: 2, outcome: 'failed', names: ['a'] })).props).toEqual({ total: 3, installed: 1, failedAt: 2, outcome: 'failed' })
    expect(shapeRendererReport('plugin_deps', { total: 3, outcome: 'meh' })).toBeNull()
    expect(ev(shapeRendererReport('plugin_lifecycle', { pluginId: 'forsion-calendar', pluginOfficial: true, action: 'disable', blockedReason: 'api' })).props).toEqual({ id: 'forsion-calendar', action: 'disable' })
    expect(ev(shapeRendererReport('plugin_lifecycle', { pluginId: 'x', pluginOfficial: false, action: 'blocked', blockedReason: 'whatever' })).props).toEqual({ id: 'local', action: 'blocked', blockedReason: 'other' })
    expect(shapeRendererReport('plugin_lifecycle', { pluginId: 'x', pluginOfficial: true, action: 'delete' })).toBeNull()
    expect(ev(shapeRendererReport('plugin_load', { pluginId: STORE_ID, pluginOfficial: true, outcome: 'error', activateMs: 42 })).props).toEqual({ id: STORE_ID, outcome: 'error', activateMs: 42 })
    expect(shapeRendererReport('plugin_load', { pluginId: STORE_ID, pluginOfficial: true, outcome: 'slow' })).toBeNull()
  })

  it('onboarding:只收 int / bool / 枚举字段', () => {
    const r = ev(shapeRendererReport('onboarding', { mode: 'returning', outcome: 'skip', screens: 2, backJumps: 1, msStart: 900, msTheme: 3000.5, youWritten: true, museOn: 'yes', aboutMe: '我是谁' }))
    expect(r.props).toEqual({ mode: 'returning', outcome: 'skip', screens: 2, backJumps: 1, msStart: 900, youWritten: true })
    expect(shapeRendererReport('onboarding', { mode: 'full', outcome: 'quit' })).toBeNull()
  })

  it('guide_tip:只发公开插件的提示;提示 id 按清单的形状', () => {
    expect(ev(shapeRendererReport('guide_tip', { pluginId: STORE_ID, pluginOfficial: true, tipId: 'drag-to-reorder', result: 'learned' })).props).toEqual({ pluginId: STORE_ID, tipId: 'drag-to-reorder', result: 'learned' })
    expect(shapeRendererReport('guide_tip', { pluginId: 'my-side-loaded', pluginOfficial: false, tipId: 'a', result: 'ok' })).toBeNull()
    expect(shapeRendererReport('guide_tip', { pluginId: STORE_ID, pluginOfficial: true, tipId: 'Has Space', result: 'ok' })).toBeNull()
    expect(shapeRendererReport('guide_tip', { pluginId: STORE_ID, pluginOfficial: true, tipId: 'a', result: 'shown' })).toBeNull()
  })

  it('count / command / setting 的形状', () => {
    expect(shapeRendererReport('count', { key: 'achChatSend' })).toEqual({ count: 'achChatSend', n: 1 })
    expect(shapeRendererReport('count', { key: 'openNote', n: 5000 })).toEqual({ count: 'openNote', n: 1000 })
    expect(shapeRendererReport('count', { key: 'plugin:demo:hi' })).toBeNull()
    expect(shapeRendererReport('count', { key: 'achChatSend', n: -1 })).toBeNull()
    expect(shapeRendererReport('command', { id: 'open-settings', source: 'hotkey' })).toEqual({ command: { id: 'open-settings', source: 'hotkey' } })
    expect(shapeRendererReport('command', { id: `amadeus:${STORE_ID}:open-reader`, source: 'nope' })).toEqual({ command: { id: `amadeus:${STORE_ID}:open-reader`, source: 'other' } })
    // 嵌着 market-<UUID> 的命令 id 会被密钥规则整条丢:这里先挡(渲染层应已换成裸 UUID)
    expect(shapeRendererReport('command', { id: 'amadeus:market-8f2a49a8-9de7-462d-864b-576c2bf1981d:x', source: 'palette' })).toBeNull()
    expect(shapeRendererReport('command', { id: 'has space', source: 'palette' })).toBeNull()
    expect(shapeRendererReport('command', { id: 'x'.repeat(81), source: 'palette' })).toBeNull()
    expect(ev(shapeRendererReport('setting', { key: 'muse.heartbeat', value: 45 })).props).toEqual({ name: 'setting_change', key: 'muse.heartbeat', value: 'other' })
    expect(ev(shapeRendererReport('setting', { key: 'computerHistory.enabled', value: true })).props).toEqual({ name: 'setting_change', key: 'computerHistory.enabled', value: 'on' })
    expect(shapeRendererReport('setting', { key: 'ui.fontFamily', value: 'serif' })).toBeNull() // 表外的键
    expect(shapeRendererReport('setting', { key: 'ui.themeMode', value: 'sepia' })).toBeNull() // 值不在枚举里
    expect(shapeRendererReport('setting', { key: 'ui.designLanguage', value: 'My Theme' })).toBeNull()
  })
})

describe('v2 宿主的攒与发', () => {
  it('count 按小时攒成一条 app_counts(只带非零的键);command 按 (id, 来源) 一条 command_use;flush 之后清零', () => {
    const h = host()
    const got: HostTelemetryEvent[] = []
    h.seam.subscribe((e) => got.push(e))
    h.report('count', { key: 'achChatSend' })
    h.report('count', { key: 'achChatSend', n: 2 })
    h.count('byokSave')
    h.report('command', { id: 'open-settings', source: 'hotkey' })
    h.report('command', { id: 'open-settings', source: 'hotkey' })
    h.report('command', { id: 'open-settings', source: 'palette' })
    expect(got).toHaveLength(0)
    h.flushCounts()
    expect(got.map((e) => [e.event, e.props])).toEqual([
      ['app_counts', { achChatSend: 3, byokSave: 1 }],
      ['command_use', { id: 'open-settings', source: 'hotkey', n: 2 }],
      ['command_use', { id: 'open-settings', source: 'palette', n: 1 }],
    ])
    h.flushCounts()
    expect(got).toHaveLength(3) // 没攒到就什么都不发
    h.count('not-a-key' as never)
    h.flushCounts()
    expect(got).toHaveLength(3)
  })

  it('一小时里不同 (命令, 来源) 的组合有上限:新组合丢、已记下的照常累加', () => {
    const h = host()
    const got: HostTelemetryEvent[] = []
    h.seam.subscribe((e) => got.push(e))
    for (let i = 0; i < COMMAND_PAIR_CAP + 20; i++) h.report('command', { id: `cmd-${i}`, source: 'palette' })
    h.report('command', { id: 'cmd-0', source: 'palette' })
    h.flushCounts()
    const uses = got.filter((e) => e.event === 'command_use')
    expect(uses).toHaveLength(COMMAND_PAIR_CAP)
    expect(uses.find((e) => e.props.id === 'cmd-0')?.props.n).toBe(2)
  })

  it('每类事件的每小时上限各算各的,takeHour 一并清零;汇总事件不受上限', () => {
    const h = host()
    const got: HostTelemetryEvent[] = []
    h.seam.subscribe((e) => got.push(e))
    for (let i = 0; i < HOURLY_CAP.plugin_install + 3; i++) h.report('plugin_install', { pluginId: STORE_ID, pluginOfficial: true, outcome: 'done' })
    for (let i = 0; i < HOURLY_CAP.update + 3; i++) h.emit('update', updateProps('engine', 'current'))
    expect(got.filter((e) => e.event === 'plugin_install')).toHaveLength(HOURLY_CAP.plugin_install)
    expect(got.filter((e) => e.event === 'update')).toHaveLength(HOURLY_CAP.update)
    h.takeHour()
    h.report('plugin_install', { pluginId: STORE_ID, pluginOfficial: true, outcome: 'done' })
    expect(got.filter((e) => e.event === 'plugin_install')).toHaveLength(HOURLY_CAP.plugin_install + 1)
    for (let i = 0; i < 700; i++) h.emit('app_counts', { openNote: 1 })
    expect(got.filter((e) => e.event === 'app_counts')).toHaveLength(700)
  })

  it('plugin_load 同一插件同一次启动只报一次;blocked 同一插件同一原因只报一次;local 不去重', () => {
    const h = host()
    const got: HostTelemetryEvent[] = []
    h.seam.subscribe((e) => got.push(e))
    for (let i = 0; i < 3; i++) h.report('plugin_load', { pluginId: STORE_ID, pluginOfficial: true, outcome: 'ok', activateMs: i })
    h.report('plugin_load', { pluginId: 'a', pluginOfficial: false, outcome: 'ok' })
    h.report('plugin_load', { pluginId: 'b', pluginOfficial: false, outcome: 'ok' })
    expect(got.filter((e) => e.event === 'plugin_load').map((e) => e.props.id)).toEqual([STORE_ID, 'local', 'local'])
    h.report('plugin_lifecycle', { pluginId: STORE_ID, pluginOfficial: true, action: 'blocked', blockedReason: 'deps' })
    h.report('plugin_lifecycle', { pluginId: STORE_ID, pluginOfficial: true, action: 'blocked', blockedReason: 'deps' })
    h.report('plugin_lifecycle', { pluginId: STORE_ID, pluginOfficial: true, action: 'blocked', blockedReason: 'min-app' })
    h.report('plugin_lifecycle', { pluginId: STORE_ID, pluginOfficial: true, action: 'disable' })
    h.report('plugin_lifecycle', { pluginId: STORE_ID, pluginOfficial: true, action: 'disable' })
    expect(got.filter((e) => e.event === 'plugin_lifecycle').map((e) => `${e.props.action}:${e.props.blockedReason ?? ''}`)).toEqual(['blocked:deps', 'blocked:min-app', 'disable:', 'disable:'])
  })

  it('主进程自己的设置改动同一张表、同一套归档', () => {
    const h = host()
    const got: HostTelemetryEvent[] = []
    h.seam.subscribe((e) => got.push(e))
    h.setting('update.channel', 'beta')
    h.setting('computerHistory.enabled', false)
    h.setting('update.channel', 'nightly')
    h.setting('secret.key', 'on')
    expect(got.map((e) => e.props)).toEqual([
      { name: 'setting_change', key: 'update.channel', value: 'beta' },
      { name: 'setting_change', key: 'computerHistory.enabled', value: 'off' },
    ])
  })
})

describe('update 的形状', () => {
  it('引擎 / 内置插件:只报有结论的阶段;报错原文换成 errorClass', () => {
    expect(coreUpdateProps({ id: 'tangu-engine', phase: 'checking' }, 'tangu-engine')).toBeNull()
    expect(coreUpdateProps({ id: 'tangu-engine', phase: 'development' }, 'tangu-engine')).toBeNull()
    expect(coreUpdateProps({ id: 'tangu-engine', phase: 'staged' }, 'tangu-engine')).toEqual({ target: 'engine', outcome: 'staged' })
    expect(coreUpdateProps({ id: 'tangu-engine', phase: 'error', error: 'integrity mismatch' }, 'tangu-engine')).toEqual({ target: 'engine', outcome: 'error', errorClass: 'integrity' })
    expect(coreUpdateProps({ id: 'forsion-extend', phase: 'error', error: 'signature: bad file /Users/me/x' }, 'tangu-engine')).toEqual({ target: 'builtin-plugin', id: 'forsion-extend', outcome: 'error', errorClass: 'signature' })
    expect(coreUpdateProps({ id: 'forsion-extend', phase: 'current' }, 'tangu-engine')).toEqual({ target: 'builtin-plugin', id: 'forsion-extend', outcome: 'current' })
  })
  it('安装包:available / not-available / downloaded → staged / error', () => {
    expect(appUpdateProps({ phase: 'checking' })).toBeNull()
    expect(appUpdateProps({ phase: 'downloading' })).toBeNull()
    expect(appUpdateProps({ phase: 'downloaded' })).toEqual({ target: 'app', outcome: 'staged' })
    expect(appUpdateProps({ phase: 'error', error: 'unreachable' })).toEqual({ target: 'app', outcome: 'error', errorClass: 'network' })
    expect(appUpdateProps({ phase: 'error', error: 'HttpError: 404 https://github.com/x?token=abc' })).toEqual({ target: 'app', outcome: 'error', errorClass: 'http' })
  })
  it('id 不是插件 id 的形状就不带', () => {
    expect(updateProps('builtin-plugin', 'current', { id: '../x' })).toEqual({ target: 'builtin-plugin', outcome: 'current' })
  })
})

describe('插件 id 规则(真实值)', () => {
  it('商店条目 id(裸 UUID)/ 内置 id / market-<UUID> 目录名原样;别的 local', () => {
    for (const id of [STORE_ID, 'bbed7431-5f4f-4063-960d-9d308b0c8ce7', 'forsion-extend', 'tangu-computer-use', 'market-8f2a49a8-9de7-462d-864b-576c2bf1981d']) expect(publicPluginId(id, true)).toBe(id)
    expect(publicPluginId('Better_PDF', true)).toBe('local')
    expect(publicPluginId(STORE_ID, false)).toBe('local')
  })
})

describe('台架旁路 tap', () => {
  it('抄到每条要交给 Extend 的事件(含启动缓冲里的),不吃缓冲:之后订阅的照样拿到回放;被上限丢的不抄;tap 抛错不影响', () => {
    const tapped: string[] = []
    const h = createTelemetryHost({ packaged: true, sessionId: 's', channel: () => 'stable', coreVersion: () => null, tap: (e) => { tapped.push(e.event); if (e.event === 'update') throw new Error('disk full') } })
    h.emit('perf', { kind: 'startup', startupMs: 10 })
    h.emit('update', updateProps('engine', 'current'))
    const got: HostTelemetryEvent[] = []
    h.seam.subscribe((e) => got.push(e))
    expect(got.map((e) => e.event)).toEqual(['perf', 'update'])
    for (let i = 0; i < HOURLY_CAP.onboarding + 2; i++) h.report('onboarding', { mode: 'full', outcome: 'finish' })
    expect(tapped.filter((e) => e === 'onboarding')).toHaveLength(HOURLY_CAP.onboarding)
    expect(tapped.slice(0, 2)).toEqual(['perf', 'update'])
  })
})

describe('storeUpdateTelemetry(商店插件更新器广播 → update store-plugin / plugins.autoUpdate)', () => {
  it('第一次广播只记基线;之后阶段变了才报;回退不算;总开关翻了报设置', () => {
    const updates: unknown[] = [], settings: unknown[] = []
    const watch = storeUpdateTelemetry({ update: (p) => updates.push(p), setting: (k, v) => settings.push([k, v]) })
    watch({ autoUpdateAll: true, items: [{ id: STORE_ID, phase: 'staged' }, { id: 'bbed7431-5f4f-4063-960d-9d308b0c8ce7', phase: 'idle' }] })
    expect(updates).toEqual([]) // 启动读回来的 staged 不算
    watch({ autoUpdateAll: true, items: [{ id: STORE_ID, phase: 'staged' }, { id: 'bbed7431-5f4f-4063-960d-9d308b0c8ce7', phase: 'checking' }] })
    watch({ autoUpdateAll: true, items: [{ id: STORE_ID, phase: 'staged' }, { id: 'bbed7431-5f4f-4063-960d-9d308b0c8ce7', phase: 'current' }] })
    watch({ autoUpdateAll: true, items: [{ id: STORE_ID, phase: 'checking' }, { id: 'bbed7431-5f4f-4063-960d-9d308b0c8ce7', phase: 'downloading' }] })
    watch({ autoUpdateAll: true, items: [{ id: STORE_ID, phase: 'error', error: 'resolve: HTTP 503 https://api.forsion.net/x?token=1' }, { id: 'bbed7431-5f4f-4063-960d-9d308b0c8ce7', phase: 'staged' }] })
    watch({ autoUpdateAll: false, items: [{ id: STORE_ID, phase: 'staged', pendingRollback: true }, { id: 'bbed7431-5f4f-4063-960d-9d308b0c8ce7', phase: 'staged' }] })
    expect(updates).toEqual([
      { target: 'store-plugin', id: 'bbed7431-5f4f-4063-960d-9d308b0c8ce7', outcome: 'current' },
      { target: 'store-plugin', id: STORE_ID, outcome: 'error', errorClass: 'http' },
      { target: 'store-plugin', id: 'bbed7431-5f4f-4063-960d-9d308b0c8ce7', outcome: 'staged' },
    ])
    expect(settings).toEqual([['plugins.autoUpdate', false]])
    expect(() => watch(null)).not.toThrow()
    expect(() => watch({ items: 'nope' })).not.toThrow()
  })
})

describe('引擎事件派生的计数按事件 id 去重(count.once)', () => {
  it('同一个 id 只数一次(几个窗口 / 回放都在主进程判);id 不转发;不同键各算各的;记满了先进先出', () => {
    const h = host()
    const got: HostTelemetryEvent[] = []
    h.seam.subscribe((e) => got.push(e))
    for (let w = 0; w < 3; w++) for (const id of ['call_1', 'call_2']) h.report('count', { key: 'achComputerUse', once: id })
    h.report('count', { key: 'achImageGenerate', once: 'call_1' })
    h.report('count', { key: 'achComputerUse', once: 'has space' }) // id 形状不对:当没带,照常数
    h.flushCounts()
    expect(got.map((e) => e.props)).toEqual([{ achComputerUse: 3, achImageGenerate: 1 }])
    expect(JSON.stringify(got)).not.toContain('call_1')
    for (let i = 0; i <= ONCE_CAP; i++) h.report('count', { key: 'achComputerUse', once: `c${i}` })
    h.report('count', { key: 'achComputerUse', once: 'c0' }) // 最早那个已经挤出去了
    h.report('count', { key: 'achComputerUse', once: `c${ONCE_CAP}` })
    h.flushCounts()
    expect(got[1].props).toEqual({ achComputerUse: ONCE_CAP + 2 })
  })
})

// ── v3(契约 §19)──
const MARKET = '7d3f0c52-6a41-4c8e-9f0b-2e5d8a1c4b67'
describe('v3 渲染层上报的整形', () => {
  it('quotaPrompt:入口 × 动作都在白名单里才收;额度数值、文案等多余字段不带', () => {
    expect(shapeRendererReport('quotaPrompt', { entry: 'chat-banner', action: 'shown', percent: 3, text: '今日 AI 额度剩余 3%' })).toEqual({ quotaPrompt: { entry: 'chat-banner', action: 'shown' } })
    expect(shapeRendererReport('quotaPrompt', { entry: 'agent-tool', action: 'card' })).toBeNull() // 额度操作的入口,不是提示的入口
    expect(shapeRendererReport('quotaPrompt', { entry: 'chat-banner', action: 'buy' })).toBeNull()
  })
  it('modelCount:模型 id 原样(公开化在 Extend)、来源类别宿主按 id 算;形状不对 / 没有模型就丢', () => {
    expect(shapeRendererReport('modelCount', { key: 'regenerate', modelId: 'pr-' + 'a'.repeat(48), providerKind: 'byok' }))
      .toEqual({ modelCount: { key: 'regenerate', modelId: 'pr-' + 'a'.repeat(48), providerKind: 'forsion' } })
    expect(shapeRendererReport('modelCount', { key: 'stop', modelId: 'my-relay/gpt-5.5' })).toEqual({ modelCount: { key: 'stop', modelId: 'my-relay/gpt-5.5', providerKind: 'byok' } })
    expect(shapeRendererReport('modelCount', { key: 'editResend', modelId: 'ollama/qwen3' })).toEqual({ modelCount: { key: 'editResend', modelId: 'ollama/qwen3', providerKind: 'local' } })
    // 用户自建渠道恰好叫 codex / pr-xxx:不认成 Codex 订阅 / 托管(Extend 会对这两类原样放行整串,渠道名 / 命名空间就出去了)
    expect(shapeRendererReport('modelCount', { key: 'stop', modelId: 'codex/private-workspace/llama3' })).toEqual({ modelCount: { key: 'stop', modelId: 'codex/private-workspace/llama3', providerKind: 'byok' } })
    expect(shapeRendererReport('modelCount', { key: 'stop', modelId: 'pr-my-relay/gpt-4o' })).toEqual({ modelCount: { key: 'stop', modelId: 'pr-my-relay/gpt-4o', providerKind: 'byok' } })
    expect(shapeRendererReport('modelCount', { key: 'stop', modelId: 'codex/gpt-6-luna' })).toEqual({ modelCount: { key: 'stop', modelId: 'codex/gpt-6-luna', providerKind: 'codex' } })
    expect(shapeRendererReport('modelCount', { key: 'stop', modelId: '' })).toBeNull()
    expect(shapeRendererReport('modelCount', { key: 'stop', modelId: 'has space/x' })).toBeNull()
    expect(shapeRendererReport('modelCount', { key: 'retry', modelId: 'codex/gpt-6-luna' })).toBeNull()
  })
  it('firstRun:报错原文只拿来归类,不转发;额度用尽归 quota(排在限流前)', () => {
    expect(shapeRendererReport('firstRun', { outcome: 'error', error: 'HTTP 402 token_quota_exceeded for /Users/me/secret', sinceFirstLaunchS: 42, durationMs: 1500 }))
      .toEqual({ event: 'first_run', props: { outcome: 'error', errorClass: 'quota', sinceFirstLaunchS: 42, durationMs: 1500 } })
    expect(shapeRendererReport('firstRun', { outcome: 'error', error: '429 Too Many Requests' })).toEqual({ event: 'first_run', props: { outcome: 'error', errorClass: 'rate_limit' } })
    expect(shapeRendererReport('firstRun', { outcome: 'aborted' })).toEqual({ event: 'first_run', props: { outcome: 'aborted', errorClass: 'aborted' } })
    expect(shapeRendererReport('firstRun', { outcome: 'done', error: 'ignored', durationMs: -1 })).toEqual({ event: 'first_run', props: { outcome: 'done' } })
    expect(shapeRendererReport('firstRun', { outcome: 'stopped' })).toBeNull()
  })
  it('plugin_lifecycle.reason:只跟卸载走,枚举外的不带', () => {
    expect(shapeRendererReport('plugin_lifecycle', { pluginId: MARKET, pluginOfficial: true, action: 'uninstall', reason: 'slow' }))
      .toEqual({ event: 'plugin_lifecycle', props: { id: MARKET, action: 'uninstall', reason: 'slow' } })
    expect(shapeRendererReport('plugin_lifecycle', { pluginId: MARKET, pluginOfficial: true, action: 'uninstall', reason: 'it is ugly' }))
      .toEqual({ event: 'plugin_lifecycle', props: { id: MARKET, action: 'uninstall' } })
    expect(shapeRendererReport('plugin_lifecycle', { pluginId: 'forsion-calendar', pluginOfficial: true, action: 'disable', reason: 'slow' }))
      .toEqual({ event: 'plugin_lifecycle', props: { id: 'forsion-calendar', action: 'disable' } })
    expect(shapeRendererReport('plugin_lifecycle', { pluginId: 'forsion-calendar', pluginOfficial: true, action: 'enable', reason: 'mistake' }))
      .toEqual({ event: 'plugin_lifecycle', props: { id: 'forsion-calendar', action: 'enable' } })
  })
  it('pluginInventory:公开 id 每个一条,核不过的并进 local 个数(排最前);同 id 合并,开着取「有一处开着」', () => {
    const r = shapeRendererReport('pluginInventory', {
      plugins: [
        { pluginId: MARKET, pluginOfficial: true, source: 'store', enabled: true },
        { pluginId: 'forsion-extend', pluginOfficial: true, source: 'builtin', enabled: false },
        { pluginId: 'forsion-extend', pluginOfficial: true, source: 'builtin', enabled: true },
        { pluginId: 'my-secret-plugin', pluginOfficial: false, source: 'store', enabled: true }, // 侧载:id 不发
        { pluginId: 'market-' + MARKET, pluginOfficial: true, source: 'weird', enabled: true }, // 来源不对:当本地
      ],
      localCount: 2,
    })
    expect(r).toEqual({ truncated: 0, inventory: [
      { id: 'local', source: 'local', localCount: 4 },
      { id: MARKET, source: 'store', installed: 1, enabled: 1 },
      { id: 'forsion-extend', source: 'builtin', installed: 1, enabled: 1 },
    ] })
    expect(JSON.stringify(r)).not.toContain('my-secret-plugin')
    expect(shapeRendererReport('pluginInventory', { plugins: [] })).toBeNull()
  })
})

describe('v3 宿主的攒与发', () => {
  it('quotaPrompt 按小时按入口攒成 quota_prompt;modelCount 按模型攒成 model_feedback;flush 后清零、不吃每小时上限', () => {
    const h = host()
    const got: HostTelemetryEvent[] = []
    h.seam.subscribe((e) => got.push(e))
    h.report('quotaPrompt', { entry: 'chat-banner', action: 'shown' })
    h.report('quotaPrompt', { entry: 'chat-banner', action: 'shown' })
    h.report('quotaPrompt', { entry: 'chat-banner', action: 'card' })
    h.report('quotaPrompt', { entry: 'run-error', action: 'upgrade' })
    h.report('modelCount', { key: 'regenerate', modelId: 'codex/gpt-6-luna' })
    h.report('modelCount', { key: 'regenerate', modelId: 'codex/gpt-6-luna' })
    h.report('modelCount', { key: 'stop', modelId: 'codex/gpt-6-luna' })
    h.report('modelCount', { key: 'editResend', modelId: 'relay/gpt-5.5' })
    expect(got).toHaveLength(0)
    h.flushCounts()
    expect(got.map((e) => [e.event, e.props])).toEqual([
      ['quota_prompt', { entry: 'chat-banner', shown: 2, card: 1 }],
      ['quota_prompt', { entry: 'run-error', upgrade: 1 }],
      ['model_feedback', { modelId: 'codex/gpt-6-luna', providerKind: 'codex', regenerate: 2, stop: 1 }],
      ['model_feedback', { modelId: 'relay/gpt-5.5', providerKind: 'byok', editResend: 1 }],
    ])
    h.flushCounts()
    expect(got).toHaveLength(4)
  })
  it('一小时里不同模型有上限', () => {
    const h = host()
    const got: HostTelemetryEvent[] = []
    h.seam.subscribe((e) => got.push(e))
    for (let i = 0; i < MODEL_PAIR_CAP + 5; i++) h.report('modelCount', { key: 'stop', modelId: `codex/m${i}` })
    h.report('modelCount', { key: 'stop', modelId: 'codex/m0' })
    h.flushCounts()
    expect(got).toHaveLength(MODEL_PAIR_CAP)
    expect(got[0].props).toEqual({ modelId: 'codex/m0', providerKind: 'codex', stop: 2 })
  })
  it('plugin_inventory:不进启动缓冲(没订阅者就丢并记日志);一天只交一份;单列上限 ≥ 160、一份 ≤ 150 条', () => {
    const logs: string[] = []
    const h = createTelemetryHost({ packaged: true, sessionId: 's', channel: () => 'stable', coreVersion: () => null, now: () => Date.UTC(2026, 10, 20, 9), log: (m) => logs.push(m) })
    const inv = { plugins: [{ pluginId: 'forsion-extend', pluginOfficial: true, source: 'builtin', enabled: true }] }
    h.report('pluginInventory', inv)
    expect(logs.some((m) => m.includes('no subscriber'))).toBe(true)
    const got: HostTelemetryEvent[] = []
    h.seam.subscribe((e) => got.push(e))
    expect(got).toHaveLength(0) // 没进缓冲,订阅时不回放
    h.report('pluginInventory', inv)
    expect(got.map((e) => [e.event, e.props])).toEqual([['plugin_inventory', { day: '2026-11-20', id: 'forsion-extend', source: 'builtin', installed: 1, enabled: 1 }]])
    h.report('pluginInventory', inv)
    expect(got).toHaveLength(1) // 同一天第二份(另一个窗口 / 重载)不交
    expect(HOURLY_CAP.plugin_inventory).toBeGreaterThanOrEqual(160)
    const many = Array.from({ length: INVENTORY_CAP + 20 }, (_, i) => ({ pluginId: `p-${i}`, pluginOfficial: true, source: 'builtin', enabled: false }))
    const r = shapeRendererReport('pluginInventory', { plugins: many })
    expect(r && 'inventory' in r && r.inventory.length).toBe(INVENTORY_CAP)
    expect(r && 'truncated' in r && r.truncated).toBe(20)
  })
  it('first_run 一个进程只交一次', () => {
    const h = host()
    const got: HostTelemetryEvent[] = []
    h.seam.subscribe((e) => got.push(e))
    h.report('firstRun', { outcome: 'done', durationMs: 10 })
    h.report('firstRun', { outcome: 'done', durationMs: 11 })
    expect(got.map((e) => e.event)).toEqual(['first_run'])
  })
})
