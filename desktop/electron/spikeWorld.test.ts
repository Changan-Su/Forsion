// @vitest-environment happy-dom
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createContext, runInContext } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ExternalPluginSource } from '@amadeus-shared/ipc'
import type { PluginContext } from '../frontend/src/amadeus/plugins/types'
import { runSpike, selectedSpike } from '../frontend/src/amadeus/plugins/spikeWorld'
import { benchmark, CALENDAR, calendarPaths, compareMembers, describeMembers, SOURCE, spikeMode, WORLD_NAME } from '../shared/spikeWorld'
import { createWorldSpike } from './spikeWorld'

const inventory = vi.hoisted(() => ({ sources: [] as ExternalPluginSource[] }))
vi.mock('../frontend/src/amadeus/api', () => ({
  amadeus: { listPlugins: async () => inventory.sources, listPages: async () => [], listFiles: async () => [] },
}))

const src: ExternalPluginSource = {
  id: CALENDAR, apiVersion: 1, version: '0.1.15', name: 'Calendar', preinstalled: true,
  code: '"use strict"; globalThis.ran = ctx.getLocale(); return () => ctx.off()',
}
const report = () => (window as any).__worldSpikeReport
afterEach(() => {
  delete (window as any).__worldSpikeReport
  vi.unstubAllGlobals()
})

// This fake checks generated JS, branch selection and lifecycle only. No Electron copy semantics.
function fixture(rejectFull = false, omitResult = false) {
  const worlds = new Map<number, ReturnType<typeof createContext>>()
  const info = vi.fn((id: number, _info: Electron.Info) => {
    worlds.set(id, createContext({ document, localStorage, navigator, window: new EventTarget(), HTMLElement, AbortSignal, performance,
      setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask, TextEncoder }))
  })
  const expose = vi.fn((id: number, key: string, obj: any) => {
    const world = worlds.get(id)!
    if (key in world) throw new Error('cannot replace a world binding')
    if (rejectFull && obj.value?.unsupported) throw new TypeError('unsupported')
    if (key === '__sample_symbol') throw new TypeError('sample failed')
    world[key] = obj
  })
  const execute = vi.fn(async (id: number, [script]: Electron.WebSource[]) => {
    if (omitResult) return undefined
    return runInContext(script.code, worlds.get(id)!, { filename: script.url })
  })
  const bridge = createWorldSpike('isolated', { exposeInIsolatedWorld: expose },
    { setIsolatedWorldInfo: info, executeJavaScriptInIsolatedWorld: execute })
  const off = vi.fn()
  const ctx = { getLocale: () => 'en', off, unsupported: true } as unknown as PluginContext
  return { bridge, info, execute, worlds, ctx, off }
}

describe('isolated-world spike', () => {
  it('opts in only for the named installed bundle', () => {
    expect(spikeMode()).toBeUndefined()
    expect(spikeMode('other')).toBeUndefined()
    expect(spikeMode(CALENDAR)).toBe('isolated')
    expect(spikeMode('main:' + CALENDAR)).toBe('main')
    expect(selectedSpike(src)).toBeUndefined()
    vi.stubGlobal('tangu', { __worldSpike: { mode: 'isolated' } })
    expect(selectedSpike(src)?.mode).toBe('isolated')
    for (const patch of [{ preinstalled: false }, { id: 'other' }, { dev: true }, { agent: true }]) {
      expect(selectedSpike({ ...src, ...patch } as ExternalPluginSource)).toBeUndefined()
    }
  })

  it('keeps the main baseline synchronous and forwards its disposer', async () => {
    const { ctx, off } = fixture()
    const dispose = runSpike({ mode: 'main' }, { ...src, code: 'return ctx.off' }, ctx)
    expect(dispose).toBe(off)
    expect(report().phase).toBe('ready')
    expect((await report().inspect()).latency.single.n).toBe(1000)
  })

  it('evaluates only in the named world and forwards teardown on each activation', async () => {
    const f = fixture()
    for (const id of [1001, 1002]) {
      const dispose = await runSpike(f.bridge, src, f.ctx)
      expect(f.info).toHaveBeenCalledWith(id, { name: WORLD_NAME })
      expect(f.worlds.get(id)?.ran).toBe('en')
      expect((window as any).ran).toBeUndefined()
      expect(f.execute.mock.calls.at(-1)?.[1][0].url).toBe(SOURCE)
      dispose!()
    }
    expect(f.off).toHaveBeenCalledTimes(2)
  })

  it('distinguishes missing acknowledgment, setup exceptions and missing disposers from success', async () => {
    for (const code of [null, 'throw new Error("sample")', 'return undefined']) {
      const f = fixture(false, code === null)
      await expect(runSpike(f.bridge, { ...src, code: code ?? src.code }, f.ctx)).rejects.toThrow()
      expect(report().phase).toBe('failed')
      expect(f.execute).toHaveBeenCalledTimes(1)
    }
  })

  it('keeps sample failures local, checks real callback/dispose effects, and records both clocks', async () => {
    const f = fixture()
    await runSpike(f.bridge, src, f.ctx)
    const r = await report().inspect()
    expect(r.setup).toMatchObject({ full: 'exposed', ack: true })
    expect(r.setup.stack).toContain(SOURCE)
    expect(r.cases.symbol.status).toBe('failed')
    expect(r.cases.callback.status).toBe('passed')
    expect(r.cases.dispose.status).toBe('passed')
    expect(r.cases.receiver.status).toBe('passed')
    expect(r.members.find((m: any) => m.path === 'getLocale').status).toBe('same-shape')
    expect(r.latency.amortized).toMatchObject({ batch: 64, n: 1000 })
  })

  it('checks dynamic evaluation and sends only the requested marker message', async () => {
    const f = fixture()
    await runSpike(f.bridge, src, f.ctx)
    const isolatedWindow = f.worlds.get(1001)!.window as EventTarget & { postMessage: ReturnType<typeof vi.fn> }
    isolatedWindow.postMessage = vi.fn()
    const r = await report().inspect('probe-nonce')
    expect(r.dynamicEvaluation).toEqual({
      eval: { status: 'executed', tangu: 'undefined' },
      functionConstructor: { status: 'executed', tangu: 'undefined' },
    })
    expect(r.messageSent).toBe(true)
    expect(isolatedWindow.postMessage).toHaveBeenCalledOnce()
    expect(isolatedWindow.postMessage).toHaveBeenCalledWith({ kind: 'forsion-world-spike', nonce: 'probe-nonce' }, '*')
  })

  it('retries a rejected object by group without double setup or claiming full success', async () => {
    const f = fixture(true)
    await runSpike(f.bridge, { ...src, code: 'globalThis.ran = (globalThis.ran || 0) + 1; return () => {}' }, f.ctx)
    const r = await report().inspect()
    expect(r.setup.full).toContain('preload -> isolated')
    expect(r.setup.projection).toBe('exposed')
    expect(r.retryByRoot.getLocale).toBe('exposed')
    expect(r.members.find((m: any) => m.path === 'unsupported').status).toBe('failed')
    expect(f.worlds.get(1001)?.ran).toBe(1)
  })

  it('does not touch an unrelated getter on projection and reports a failed first hop', async () => {
    const f = fixture()
    const broken = vi.fn(() => { throw new Error('unavailable') })
    Object.defineProperty(f.ctx, 'unavailable', { get: broken, enumerable: true })
    const read = (key: string) => {
      if (key === 'ctx') throw new TypeError('first hop')
      if (key === 'projection') return { getLocale: () => 'en' }
      return {}
    }
    await f.bridge.start!('return () => {}', read, () => {})
    const probe = JSON.parse(await f.bridge.inspect!(['getLocale'], read, []))
    expect(probe.setup.full).toContain('main -> preload')
    const other = fixture(true)
    await runSpike(other.bridge, { ...src, code: 'return () => {}' }, f.ctx)
    expect(broken).not.toHaveBeenCalled()
  })

  it('runs cleanup if the return hop fails after setup', async () => {
    const f = fixture()
    await expect(f.bridge.start!(src.code, () => f.ctx, () => { throw new Error('return') })).rejects.toThrow('return')
    expect(f.off).toHaveBeenCalledTimes(1)
  })

  it('retains measurements if one script returns undefined', async () => {
    const f = fixture()
    await runSpike(f.bridge, src, f.ctx)
    f.execute.mockResolvedValueOnce(undefined)
    const r = await report().inspect()
    expect(r.incomplete).toEqual(['__calendarCtx'])
    expect(r.members.find((m: any) => m.path === 'getLocale').status).toBe('unknown')
    expect(r.cases.dispose.status).toBe('passed')
  })

  it('flags lost getters, missing functions, frozen objects and unmeasured or unavailable paths', () => {
    const paths = ['app', 'app.value', 'off', 'unknown', 'partial']
    const raw = describeMembers({ app: { get value() { return 7 } }, off() {}, partial: true }, paths)
    const via = describeMembers({ app: { value: 7 }, off() {}, partial: true }, paths)
    const target = describeMembers({ app: Object.freeze({ value: 7 }) }, paths.slice(0, 4))
    expect(compareMembers(raw, via, target).map(r => r.status))
      .toEqual(['changed', 'changed', 'failed', 'unknown', 'unknown'])
    expect(compareMembers(raw, via, { ...target, 'app.value': { kind: 'absent' } })[1].status).toBe('failed')
  })

  it('measures 1000 samples per series, excluding warmup and rejecting a missing getter', () => {
    let now = 0
    vi.stubGlobal('performance', { now: () => now })
    const timing = benchmark({ getLocale: () => { now += 0.125; return 'en' } })
    for (const series of [timing.single, timing.amortized]) {
      expect(series).toMatchObject({ medianUs: 125, p95Us: 125, n: 1000, zeroSamples: 0 })
    }
    expect(() => benchmark({})).toThrow()
  })

  it('evaluates the installed calendar body and cleans up its registrations and style', async () => {
    const code = readFileSync('node_modules/@forsion/calendar/main.js', 'utf8')
    const f = fixture()
    const views: string[] = [], off = vi.fn()
    const ctx = {
      databases: {}, noteTasks: {}, ui: { mountRecord() {} },
      calendar: { subscribe() {}, ics: {}, events: { clipboard: () => null, subscribe: () => off } },
      getLocale: () => 'en', subscribeLocale: () => off, registerView: (v: { id: string }) => views.push(v.id),
      registerListSource() {}, widgets: { provide: () => ({ dispose: off }) },
    } as unknown as PluginContext
    const dispose = await runSpike(f.bridge, { ...src, code }, ctx)
    expect(views).toEqual(['calendar', 'todo', 'side', 'config', 'todo-mini'])
    expect(document.head.querySelector('style[data-plugin="forsion-calendar"]')).toBeTruthy()
    expect(calendarPaths).toContain('calendar.events.subscribe')
    dispose!()
    expect(off).toHaveBeenCalledTimes(4)
    expect(document.head.querySelector('style[data-plugin="forsion-calendar"]')).toBeNull()
  })

  it('routes the real host context only when enabled and keeps unrelated plugins on the normal path', async () => {
    const { usePluginStore } = await import('../frontend/src/amadeus/plugins/pluginStore')
    const store = usePluginStore.getState
    const f = fixture()
    const globals = globalThis as any
    const code = 'globalThis.spikeLocale = ctx.getLocale(); return () => { delete globalThis.spikeLocale }'
    inventory.sources = [{ ...src, code }]
    try {
      await store().loadExternal()
      expect(globals.spikeLocale).toBe('zh')
      expect(report()).toBeUndefined()
      inventory.sources = []
      await store().loadExternal()
      expect(globals.spikeLocale).toBeUndefined()
      vi.stubGlobal('tangu', { __worldSpike: f.bridge })
      inventory.sources = [{ ...src, code }, { ...src, id: 'other', code: 'globalThis.spikeOther = true' }]
      await store().loadExternal()
      await vi.waitFor(() => expect(report()?.phase).toBe('ready'))
      expect(f.worlds.get(1001)?.spikeLocale).toBe('zh')
      expect(globals.spikeLocale).toBeUndefined()
      expect(globals.spikeOther).toBe(true)
      inventory.sources = []
      await store().loadExternal()
      expect(f.worlds.get(1001)?.spikeLocale).toBeUndefined()
    } finally {
      inventory.sources = []
      delete globals.spikeOther
      delete globals.spikeLocale
    }
  }, 20000)
})

describe('probe helpers without launching Electron', () => {
  const { classifyEvaluation, debugCalendar, profile, exercise } = require('../scripts/spike-isolated-world.electron.cjs')

  it('classifies evaluation only when world observations distinguish the result', () => {
    const probe = { globals: { tangu: 'object' }, isolatedGlobals: { tangu: 'undefined' }, dynamicEvaluation: {
      eval: { status: 'executed', tangu: 'undefined' }, functionConstructor: { status: 'executed', tangu: 'object' },
    } }
    expect(classifyEvaluation(probe)).toMatchObject({ eval: { status: 'isolated' }, functionConstructor: { status: 'main' } })
    expect(classifyEvaluation({ ...probe, isolatedGlobals: { tangu: 'object' } }).eval.status).toBe('unknown')
    expect(classifyEvaluation({ ...probe, dynamicEvaluation: { eval: { status: 'blocked', error: 'EvalError' } } }).eval.status).toBe('blocked')
  })

  it('uses disposable profiles and does not inherit host overrides', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'spike-test-'))
    try {
      const { env, user } = profile(tmp, 'http://127.0.0.1', 'isolated')
      expect(env).toMatchObject({ HOME: tmp, TANGU_HOME: join(tmp, 'state'), FORSION_WORKSPACE_DIR: join(tmp, 'Work'),
        TANGU_HARNESS_QUIET: '1', FORSION_SPIKE_WORLD: CALENDAR })
      expect(JSON.parse(readFileSync(user + '-dev/amadeus-config.dev.json', 'utf8')).localVault).toBe(join(tmp, 'Work', 'Notes'))
    } finally { rmSync(tmp, { recursive: true, force: true }) }
  })

  it('locates the Next callback in the installed source and resumes a mock breakpoint', async () => {
    const source = readFileSync('node_modules/@forsion/calendar/main.js', 'utf8')
    const session = Object.assign(new EventEmitter(), { detach: vi.fn(async () => {}), send: vi.fn(async (method, params) => {
      if (method === 'Runtime.enable') session.emit('Runtime.executionContextCreated', { context: { id: 11, name: WORLD_NAME } })
      if (method === 'Debugger.enable') session.emit('Debugger.scriptParsed', { url: SOURCE, scriptId: '7', executionContextId: 11 })
      if (method === 'Debugger.getScriptSource') return { scriptSource: source }
      if (method === 'Debugger.setBreakpoint') {
        const { lineNumber, columnNumber } = params.location
        expect(source.split('\n')[lineNumber].slice(columnNumber, columnNumber + 25)).toContain('.next()')
        return { breakpointId: 'bp', actualLocation: params.location }
      }
    }) })
    const info = {}
    const detach = await debugCalendar({ context: () => ({ newCDPSession: () => session }) }, info)
    session.emit('Debugger.paused', { hitBreakpoints: ['bp'] })
    expect(info).toMatchObject({ sourceURL: SOURCE, hit: true, context: WORLD_NAME })
    expect(session.send).toHaveBeenCalledWith('Debugger.resume')
    await detach()
    expect(session.detach).toHaveBeenCalledOnce()
  })

  it('requires a plugin-owned root and a settled return to the initial week', async () => {
    let mounted = false
    const weeks = ['W1', 'W2', 'W3']
    const win = {
      locator: (selector: string) => ({
        first() { return this }, getByRole() { return this }, isVisible: () => true, count: () => 1,
        click() {}, evaluate: () => weeks.shift(),
        waitFor() {
          if (selector.includes('.forsion-calendar.fc-view-calendar') && !mounted) throw new Error('native fallback')
        },
      }),
      waitForFunction() {}, waitForTimeout() {},
    }
    const run = { ui: {} }
    await expect(exercise(win, run)).rejects.toThrow('native fallback')
    mounted = true
    await exercise(win, run)
    expect(run.ui).toMatchObject({ plugin: true, next: true, previous: false, stillMounted: true })
  })
})
