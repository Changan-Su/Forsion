/**
 * 设置台架的「设置 › 同步」假引擎(dev-only,只给 settings-harness.html?desktop&vaultsync 用,不进 APK):
 * 给 window.tangu 补 cloudInvoke(回一份写死的 vaultsync:get)和最小的 window.amadeusSync,同步页就能不连 Extend 摆出来截图。
 *   ?vaultsync      = 新版 Extend(带 cadenceV2):三个智库,一个被蓬洲云后台下限抬高、一个跟默认、一个网盘单独设
 *   ?vaultsync=old  = 老 Extend(没有 cadenceV2):只有原来的四档
 * 写进来的设置(setCadence / setBindingCadence)记在 window.__vaultSyncCalls 里,台架脚本可以读。
 */
type Win = { tangu?: Record<string, unknown>; amadeusSync?: unknown; __vaultSyncCalls?: Array<[string, unknown]> }

export function installVaultSyncFixture(flavor: string): void {
  const w = window as unknown as Win
  const old = flavor === 'old'
  const st = { phase: 'idle', lastSyncAt: Date.now() - 120_000, pendingChanges: 0, held: 0, deletesPending: 0, failures: 0 }
  const vault = (id: string, name: string, target: unknown, cadence: unknown) => ({
    id, generation: 1, root: `/Users/me/Vaults/${name}`, name, target, scope: { mode: 'all' }, enabled: true, paused: false,
    state: 'active', role: 'primary', status: st, lastRound: null, ...(old ? {} : { cadence }),
  })
  const penzor = (id: string, name: string) => ({ kind: 'penzor', vaultId: id, vaultName: name, placement: 'own', prefix: 'Amadeus/' })
  const bindings = [
    vault('b-work', 'Work', penzor('v-work', 'Work'), { setting: { kind: 'interval', seconds: 60 }, effective: { kind: 'interval', seconds: 300 }, raisedBy: 'server_floor' }),
    vault('b-reading', 'Reading', penzor('v-reading', 'Reading'), { setting: null, effective: { kind: 'interval', seconds: 600 } }),
    vault('b-archive', 'Archive', { kind: 'remote', targetId: 't1', backend: 'webdav', label: 'NAS', dir: 'Archive', direction: 'both', conditionalWrites: true },
      { setting: { kind: 'interval', seconds: 1800 }, effective: { kind: 'interval', seconds: 1800 } }),
  ]
  const data = {
    version: 2, mode: 'full', cadence: { kind: 'interval', minutes: 10 }, device: { id: 'harness-device', name: 'MacBook Pro' },
    ...(old ? {} : { cadenceV2: { default: { kind: 'interval', seconds: 600 }, penzorFloor: { seconds: 300, source: 'server' }, remoteFloorSeconds: 60, minSeconds: 10, maxSeconds: 86_400 } }),
    bindings, localVaults: bindings.map((b) => ({ root: b.root, name: b.name, bindingId: b.id })), cloudVaults: [],
    serverCaps: { vaults: true, realMove: true }, sealed: { agents: true, plugins: true }, takeover: [], recoveryCount: 0,
  }
  const calls: Array<[string, unknown]> = (w.__vaultSyncCalls = [])
  Object.assign(w.tangu ?? (w.tangu = {}), {
    cloudInvoke: async (channel: string, arg?: unknown) => {
      calls.push([channel, arg])
      if (channel === 'vaultsync:get') return { ok: true, value: data }
      if (channel === 'vaultsync:status') return { ok: true, value: { mode: 'full', bindings: [] } }
      if (channel === 'vaultsync:recovery:list') return { ok: true, value: [] }
      if (channel === 'vaultsync:libraries') return { ok: true, value: { list: { generatedAt: new Date().toISOString(), libraries: [] }, fetchedAt: Date.now(), stale: false } }
      if (channel === 'vaultsync:setCadence' || channel === 'vaultsync:setBindingCadence') return { ok: true }
      return { ok: false, error: 'harness_fixture' }
    },
    onAuthChanged: () => () => {},
    // 「Forsion 云端」那一页只在有 Extend 的登录桥键时列出来
    forsionLogin: async () => ({ ok: false }),
  })
  const legacy = { enabled: false, state: 'idle', lastSyncAt: null, pending: 0, conflicts: 0, skipped: [], error: null }
  w.amadeusSync = { get: async () => legacy, onStatus: () => () => {}, setEnabled: async () => legacy, confirmDeletions: async () => legacy, resolveHeld: async () => legacy }
  // 「同步」一级页要有笔记桥(window.amadeus)和网盘桥(window.remoteSync);台架只要它们在,网盘设成关
  const ww = w as Win & { amadeus?: unknown; remoteSync?: unknown }
  ww.amadeus ??= {}
  ww.remoteSync = { get: async () => ({ config: { backend: 'off' }, root: null, rootError: null, running: false, lastReport: null }), onStatus: () => () => {}, onDropboxAuth: () => () => {} }
}
