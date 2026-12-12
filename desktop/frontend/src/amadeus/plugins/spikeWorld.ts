import { createElement } from 'react'
import { benchmark, CALENDAR, calendarPaths, compareMembers, describeMembers, visibility } from '../../../../shared/spikeWorld'
import type { Dispose, SpikeBridge } from '../../../../shared/spikeWorld'
import type { ExternalPluginSource } from '@amadeus-shared/ipc'
import type { PluginContext } from './types'

function fixtures() {
  let disposed = 0, reads = 0
  const controller = new AbortController()
  class Counter { count = 7; read() { return this.count } }
  return {
    instance: () => new Counter(),
    promise: () => Promise.resolve(7),
    callback: () => (cb: (x: number) => number) => cb(6),
    dispose: () => ({ subscribe: () => () => { disposed++ }, count: () => disposed }),
    react: () => createElement('span', null, 'sample'),
    element: () => {
      const node = document.createElement('div')
      return { node, observed: () => node.textContent === 'sample' }
    },
    bytes: () => new Uint8Array([7, 9]),
    signal: () => ({ signal: controller.signal, abort: () => controller.abort() }),
    getter: () => ({ get value() { return ++reads } }),
    symbol: () => Symbol.for('spike.sample'),
    receiver: () => ({ value: 7, read(this: { value: number }) { return this.value } }),
  }
}

type Report = { phase: string; loadMs?: number; disposer?: boolean; inspect: (messageNonce?: string) => Promise<unknown> }
type SpikeWindow = Window & { __worldSpikeReport?: Report }

export function selectedSpike(src: ExternalPluginSource): SpikeBridge | undefined {
  if (src.id !== CALENDAR || !src.preinstalled || src.dev || src.agent || typeof window === 'undefined') return
  return (window.tangu as { __worldSpike?: SpikeBridge } | undefined)?.__worldSpike
}

export function runSpike(bridge: SpikeBridge, src: ExternalPluginSource, ctx: PluginContext) {
  const read = (key: string) => {
    if (key === 'ctx') return ctx
    if (key === 'projection') {
      const roots = new Set(calendarPaths.map(path => path.split('.')[0]))
      return Object.fromEntries([...roots].filter(name => Object.hasOwn(ctx, name))
        .map(name => [name, ctx[name as keyof PluginContext]]))
    }
    // Independent top-level retry if the aggregate was rejected. Preserve the source descriptor.
    const descriptor = Object.getOwnPropertyDescriptor(ctx, key)
    if (!descriptor) throw new Error('No such ctx member')
    return Object.defineProperty({}, key, descriptor)
  }
  const report: Report = {
    phase: 'starting',
    async inspect(messageNonce) {
      const host = { mode: bridge.mode, version: src.version, globals: visibility() }
      if (bridge.mode === 'main') return { ...host, latency: benchmark(ctx) }
      const paths = [...new Set([...Object.getOwnPropertyNames(ctx), ...calendarPaths, 'app.vaultKind'])]
      const source = describeMembers(ctx, paths)
      const cases = fixtures()
      const raw = await bridge.inspect!(paths, key => {
        if (key.startsWith('case:')) return cases[key.slice(5) as keyof typeof cases]()
        return read(key)
      }, Object.keys(cases), messageNonce)
      const { via, target, ...results } = JSON.parse(raw)
      return { ...host, ...results, members: compareMembers(source, via, target) }
    },
  }
  ;(window as SpikeWindow).__worldSpikeReport = report
  const start = performance.now()
  const settle = (dispose?: Dispose) => {
    report.loadMs = performance.now() - start
    report.disposer = typeof dispose === 'function'
    report.phase = 'ready'
    return dispose
  }
  const fail = (error: unknown): never => { report.phase = 'failed'; throw error }
  if (bridge.mode === 'main') {
    // Same synchronous return and argument list as the installed plugin path.
    try { return settle(new Function('ctx', src.code)(ctx)) } catch (error) { return fail(error) }
  }
  let dispose: Dispose | undefined
  return bridge.start!(src.code, read, fn => { dispose = fn }).then(() => {
    if (typeof dispose !== 'function') return fail(new Error('Missing calendar disposer in main world'))
    return settle(dispose)
  }, fail)
}
