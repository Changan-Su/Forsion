// Throwaway experiment. Keep this contract out of the plugin API.
export const CALENDAR = 'forsion-calendar'
export const SOURCE = 'forsion-spike://forsion-calendar/main.js'
export const WORLD_NAME = 'Forsion spike / forsion-calendar'

// @forsion/calendar 0.1.15 main.js, including aliases of ctx, calendar, events, ics and widgets.
// Paths not used by a fresh, empty calendar are sampled for shape only. No synthetic writes.
export const calendarPaths = [
  'getLocale', 'subscribeLocale', 'registerView', 'registerListSource', 'openView', 'notify',
  'achievements.track', 'widgets.provide', 'widgets.invalidate',
  ...['vaultRoot', 'listPages', 'listTags', 'openNote', 'openFile', 'workFolder', 'writeFile', 'mutateDb'].map(k => 'app.' + k),
  ...['subscribe', 'setCell', 'readBody', 'setBody', 'addColumn', 'addRow', 'deleteRow'].map(k => 'databases.' + k),
  'noteTasks.subscribe', 'noteTasks.update',
  ...['subscribe', 'ensureMember', 'setColor', 'setDefault', 'setHidden', 'setMember', 'removeMember', 'ics', 'events'].map(k => 'calendar.' + k),
  ...['add', 'importText', 'refresh', 'rename', 'remove'].map(k => 'calendar.ics.' + k),
  ...['scope', 'clipboard', 'subscribe', 'clearClipboard', 'copy', 'clone', 'paste', 'remove', 'reschedule',
    'rescheduleNote', 'canUndo', 'canRedo', 'undo', 'redo'].map(k => 'calendar.events.' + k),
  ...['mountChatBox', 'mountRecord', 'chatBoxCapabilities', 'parseInlineMarkdown', 'claimHeader', 'haptic',
    'setViewModes'].map(k => 'ui.' + k),
]

export type Mode = 'main' | 'isolated'
export function spikeMode(flag?: string): Mode | undefined {
  if (flag === CALENDAR) return 'isolated'
  if (flag === 'main:' + CALENDAR) return 'main'
}
export type Shape = { kind: string; getter?: boolean; frozen?: boolean; keys?: string[] }
export type Shapes = Record<string, Shape>
export type Dispose = () => void
export type Read = (key: string) => unknown
export interface SpikeBridge {
  mode: Mode
  start?(code: string, read: Read, accept: (dispose: Dispose) => void): Promise<void>
  inspect?(paths: string[], read: Read, cases: string[], messageNonce?: string): Promise<string>
}

// Sent as source to the isolated world. Keep these functions self-contained.
export function describeMembers(ctx: unknown, paths: string[]): Shapes {
  const out: Shapes = {}
  for (const path of paths) {
    try {
      const parts = path.split('.')
      const key = parts.pop()!
      let owner = ctx as Record<string, unknown>
      for (const part of parts) owner = owner?.[part] as Record<string, unknown>
      const d = owner && Object.getOwnPropertyDescriptor(owner, key)
      if (!d) { out[path] = { kind: 'absent' }; continue }
      const v = owner[key]
      const kind = v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v
      out[path] = { kind, getter: !!d.get }
      if (v && typeof v === 'object') {
        out[path].frozen = Object.isFrozen(v)
        out[path].keys = Object.keys(v).sort()
      }
    } catch { out[path] = { kind: 'error' } }
  }
  return out
}

export function visibility() {
  const host = globalThis as unknown as Record<string, unknown>
  return Object.fromEntries(['tangu', 'amadeusLocal', 'amadeus', 'remoteSync', 'syncRecords', '__worldSpikeReport']
    .map(name => [name, typeof host[name]]))
}

export function benchmark(ctx: { getLocale?(): unknown }) {
  const expected = ctx.getLocale?.()
  if (typeof expected !== 'string') throw new Error('getLocale did not return a string')
  const sample = (batch: number) => {
    const times: number[] = []
    for (let i = -50; i < 1000; i++) {
      const start = performance.now()
      for (let j = 0; j < batch; j++) {
        if (ctx.getLocale!() !== expected) throw new Error('getLocale changed during timing')
      }
      const us = (performance.now() - start) * 1000 / batch
      if (i >= 0) times.push(us)
    }
    times.sort((a, b) => a - b)
    return { n: times.length, batch, medianUs: (times[499] + times[500]) / 2, p95Us: times[949],
      zeroSamples: times.filter(t => t === 0).length }
  }
  return { single: sample(1), amortized: sample(64) }
}

export function compareMembers(main: Shapes, preload: Shapes, isolated: Shapes) {
  return Object.entries(main).map(([path, source]) => {
    const via = preload[path], target = isolated[path]
    const row = { path, calendar: calendarPaths.some(k => k === path || k.startsWith(path + '.')), source, via, target }
    if (source.kind === 'absent' || source.kind === 'error')
      return { ...row, status: 'unknown', reason: 'host ' + source.kind }
    const hops = [['preload', via], ['isolated', target]] as const
    for (const [hop, s] of hops) {
      if (!s) return { ...row, status: 'unknown', reason: hop + ' not measured' }
      if (s.kind === 'absent' || s.kind === 'error' || (s.kind === 'undefined' && source.kind !== 'undefined'))
        return { ...row, status: 'failed', reason: hop + ' ' + s.kind }
    }
    const changes: string[] = []
    for (const [hop, s] of hops) {
      if (s.kind !== source.kind) changes.push(hop + ' type ' + s.kind)
      if (s.getter !== source.getter) changes.push(hop + ' accessor changed')
      if (s.frozen !== source.frozen) changes.push(hop + ' mutability changed')
      if (JSON.stringify(s.keys) !== JSON.stringify(source.keys)) changes.push(hop + ' own keys changed')
    }
    if (changes.length) return { ...row, status: 'changed', reason: changes.join(', ') }
    return { ...row, status: 'same-shape', reason: source.kind === 'function' ? 'function present, signature not exercised' : 'shallow shape only' }
  })
}
