import { create } from 'zustand'
import { duringUserPress } from '@lcl/components'
import type { AmadeusApi } from '@amadeus-shared/ipc'
import type { GrantOperations } from '../../../../shared/addonDataAccess'
import { grantWrites, type DataBridge, type GrantWrite, type HostFactory, type HostUsageSummary, type IssuedBridge, type TakeHostFactory } from '../../../../shared/pluginHostChannels'
import { pluginFrames } from '../../../../shared/legacyCaller'
import type { HandoffCall } from '../../../../shared/pluginHandoff'
import type { PluginSitesAdmin, PluginSitesCall, VideoFailure } from '../../../../shared/pluginSites'
import { getBridgeShell } from '../bridgeShell'
import { registerMessages, translate } from '../../i18n'
import { recordDevLog } from './devRecords'
import type { EffectScope } from './effectScope'

registerMessages({
  'pluginhost.legacyData': {
    zh: '此插件可能尝试通过旧接口访问其他插件的数据（{op}，{count} 次）。自己的数据请用 ctx.host.data，读取原插件的数据请用 ctx.base。',
    en: 'This plugin may have tried to access another plugin’s data through the legacy {op} API ({count} attempts). Use ctx.host.data for your own data and ctx.base for a base plugin.',
  },
  'pluginhost.legacyGrant': {
    zh: '此插件可能尝试通过旧接口更改数据读取授权（{op}，{count} 次）。请让用户在设置里选择。',
    en: 'This plugin may have tried to change data access through the legacy {op} API ({count} attempts). Let users choose in Settings.',
  },
})

type Notice = { operation: string; count: number }
export const useHostUsage = create<{ rows: Map<string, Notice[]> }>(() => ({ rows: new Map() }))
const devWarnings = new Map<string, Set<string>>()
export function legacyNotice({ operation: op, count }: Notice) {
  return translate(Object.hasOwn(grantWrites, op) ? 'pluginhost.legacyGrant' : 'pluginhost.legacyData', { op, count })
}

function receive(rows: HostUsageSummary, initial: boolean) {
  const before = useHostUsage.getState().rows
  const next = new Map<string, Notice[]>()
  for (const { caller, operation, count } of rows) {
    if (caller.kind === 'unknown') continue
    const list = next.get(caller.id) ?? []
    list.push({ operation, count })
    next.set(caller.id, list)
    const warned = devWarnings.get(caller.id)
    if (!initial && warned && !warned.has(operation) && before.get(caller.id)?.find(r => r.operation === operation)?.count !== count) {
      warned.add(operation)
      recordDevLog(caller.id, 'warn', [legacyNotice({ operation, count })])
    }
  }
  useHostUsage.setState({ rows: next })
}

function claim(): HostFactory | null {
  if (typeof window === 'undefined') return null
  const take = (window as Window & { takePluginHost?: TakeHostFactory }).takePluginHost
  if (!take) return null
  let probe = false
  try { probe = sessionStorage.getItem('forsion.hostProbe') === '1' } catch { /* unavailable */ }
  try {
    const factory = take(() => pluginFrames(new Error().stack), probe
      ? (channel, preload, main) => console.debug('[host-probe]', JSON.stringify({ channel, preload, main }))
      : undefined)
    if (factory) return factory
  } catch { /* keep the public bridge */ }
  console.debug('[plugin-host] Issuance unavailable, using the legacy bridge')
  return null
}

// Eager module initialization precedes pluginStore.init and all external evaluation.
const factory = claim()
try { factory?.watch(receive) } catch { /* diagnostics are optional */ }
const activations = new WeakMap<EffectScope, { issued?: IssuedBridge; untrack?: () => void; warnings?: Set<string> }>()
let sequence = 0

export function openHost(scope: EffectScope, version: string, dev: boolean) {
  if (!factory) return
  const warnings = dev ? new Set<string>() : undefined
  if (warnings) devWarnings.set(scope.pluginId, warnings)
  let issued: IssuedBridge | undefined
  try { issued = factory.open(scope.pluginId, version) ?? undefined } catch { /* original bridge below */ }
  if (!issued) {
    const message = 'Host identity unavailable, using the legacy bridge for this activation'
    if (dev) recordDevLog(scope.pluginId, 'debug', [message])
    else console.debug('[plugin-host]', message)
  }
  activations.set(scope, { issued, warnings })
}

export function sourceFor(scope: EffectScope | undefined, code: string, url = 'forsion-host/' + (++sequence) + '/main.js') {
  const activation = scope && activations.get(scope)
  if (scope && activation) {
    try { activation.untrack = factory?.track(url, scope.pluginId) } catch { /* unknown */ }
  }
  return code + '\n//# sourceURL=' + url
}

export function closeHost(scope: EffectScope) {
  const activation = activations.get(scope)
  if (!activation) return
  if (devWarnings.get(scope.pluginId) === activation.warnings) devWarnings.delete(scope.pluginId)
  try { activation.untrack?.() } catch { /* closing document */ }
  try { activation.issued?.close() } catch { /* closing document */ }
  // Keep the revoked bridge for stale continuations. They cannot fall through to a new activation.
}

/** Route signed local calls through the same hold/drain gate as the public proxy. */
function localBridge(bridge: DataBridge): DataBridge {
  const shell = getBridgeShell(window)
  if (!shell) return bridge
  return {
    pluginStorage: req => shell.runLocal(() => bridge.pluginStorage(req)),
    readPluginData: id => shell.runLocal(() => bridge.readPluginData(id)),
    writePluginData: (id, text, options) => shell.runLocal(() => bridge.writePluginData(id, text, options)),
    peekPluginData: (id, addon) => shell.runLocal(() => bridge.peekPluginData(id, addon)),
  }
}

let handoff: HandoffCall | null | undefined
/** ctx.handoff 的主进程半边。没领到钥匙(网页、手机、设备页、旧外壳)→ null。 */
export function hostHandoff(): HandoffCall | null {
  if (handoff !== undefined) return handoff
  const send = factory?.handoff as ((op: string, ...args: unknown[]) => Promise<unknown>) | undefined
  if (!send) return handoff = null
  const shell = getBridgeShell(window), moving = new Set<unknown>()
  // 拷大文件要一阵:换库时叫停,不干等它拷完
  shell?.onDrain(() => { const ids = [...moving]; moving.clear(); return Promise.allSettled(ids.map((id) => send('stop', id, 'library'))) })
  return handoff = (async (op: string, ...args: unknown[]) => {
    if (op === 'stop') { moving.delete(args[0]); return send(op, ...args) } // 换库时别的都挡着,只有它放行:它就是来收拾的
    if (op === 'start') moving.add(args[0])
    return shell ? shell.runLocal(() => send(op, ...args)) : send(op, ...args)
  }) as HandoffCall
}

/** ctx.sites 的主进程半边,签着这次启用的印章。没领到印章(网页、手机、设备页、旧外壳)→ null。 */
export function sitesFor(scope: EffectScope): PluginSitesCall | null {
  return activations.get(scope)?.issued?.sites ?? null
}
/** 设置 → 插件里看和收回允许过的网站。插件拿不到这一份。 */
export const hostSites = (): PluginSitesAdmin | null => factory?.sites ?? null

const videoWatchers = new Map<string, (failure: VideoFailure) => void>()
factory?.watchVideo?.((handle, failure) => videoWatchers.get(handle)?.(failure))
export function watchVideo(handle: string, cb: (failure: VideoFailure) => void): () => void {
  videoWatchers.set(handle, cb)
  return () => { videoWatchers.delete(handle) }
}

const siteWatchers = new Set<(pluginId: string) => void>()
try { factory?.watchSites?.((id) => { for (const cb of [...siteWatchers]) try { cb(id) } catch { /* 一个听众抛错不挡别的 */ } }) } catch { /* 旧外壳 */ }
export function watchSites(cb: (pluginId: string) => void): () => void {
  siteWatchers.add(cb)
  return () => { siteWatchers.delete(cb) }
}

/** 一次按下能签多久。比「拍剩下的」一批(videoBoard.ts 的 BATCH_MS)长一点。 */
const PRESS_MS = 5 * 60_000
let claimed = false
/** 开拍凭证(tangu-agent/src/contracts/shootPermit.ts)的领取口。一页只给一次:装插件之前由 bootstrapEngine 领走、交给 Tangu 界面,
 *  之后谁再来领都是 undefined。领到的函数在用户按着按钮的那一下调,换来的签名函数 PRESS_MS 后失效。
 *  没有宿主钥匙(网页、手机、设备页)时换来 null。
 *  本文件不进共享模块表(coreTangu/sharedModules.generated.ts):那张表插件也读得到。 */
export function claimShootPress(): (() => HostFactory['signShoot'] | null) | undefined {
  if (claimed) return undefined
  claimed = true
  return () => {
    if (!duringUserPress()) throw new Error('only a real press on the button films a video')
    const sign = factory?.signShoot, until = Date.now() + PRESS_MS
    return sign ? async (...ticket) => (Date.now() < until ? sign(...ticket) : null) : null
  }
}

export function dataFor(fallback: AmadeusApi, scope?: EffectScope): Partial<DataBridge> {
  const bridge = scope ? activations.get(scope)?.issued : factory?.host
  return bridge ? localBridge(bridge) : fallback
}

type GrantBridge = NonNullable<NonNullable<typeof window.tangu>['addonDataAccess']>
const signedWrites = factory && Object.fromEntries(
  (Object.keys(grantWrites) as GrantWrite[]).map(op => [op, (...args: unknown[]) => factory.grant(op, ...args)]),
) as Pick<GrantBridge, GrantWrite>

export function hostGrantOperations(fallback: GrantBridge): GrantOperations {
  if (!signedWrites) return fallback
  return { ...signedWrites, digest: addon => fallback.digest(addon) }
}

export function hostGrant(fallback: GrantBridge): GrantBridge['set'] {
  return signedWrites?.set ?? fallback.set.bind(fallback)
}
