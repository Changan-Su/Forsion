/**
 * Dev-only visual harness:设置 › 同步(完整模式)的「我的资料」那一行(卡三 §9)——真 SyncSettings + 生产 CSS + SettingsModal 里的外层 class。
 * Extend 的 vaultsync:* 通道(window.tangu.cloudInvoke)与引擎的 /agent/sync/status 都是桩,不连任何后端、不碰凭证。
 * 一个本机库绑在蓬洲云(Notes,1 分钟前同步过)+ get().kinds.human:
 *   ?state=running|off|paused|waiting(缺省 running)/ &reason=<waiting 的原因码>(缺省 legacy_active)/ &paused=<暂停码>(缺省 root-changed)/
 *   &ask=partial|unknown-off(off 时问一句)/ &error=<码>&scope=files|round(在跑时的出错)/ &held=<n> / &renamed=<n> /
 *   &unreadable=<逗号分隔的槽>(引擎旧同步上一轮跳过的槽,缺省 human/,agents/helper/;给空串 = 没有)/ &synced=<几秒前>(缺省 60;none = 没同步过)/
 *   &nokinds(老 Extend:get() 不带 kinds)/ &lang=en / &dark / &w=<卡宽>(缺省 760)。
 * window.__syncHarness:calls = 发出的写通道(setEnabled / setBindingCadence / run);engine = 打到引擎的路径。
 * 跑法:npm run check:synchumanrow(自起 vite);--shot=<目录> 出 5 种状态 × 中英 × 亮暗的图。
 */
import { createRoot } from 'react-dom/client'
import { LocaleProvider, setLocaleGlobal } from './i18n'
import './i18n.generated'
import './styles/base.css'
import './components/settingsModal.css'
import { applyTheme } from './theme/loader'
import { SyncSettings } from './components/SyncSettings'
import { installEngineHost } from './services/engine/targets'
import type { TanguDesktopConfig } from './types'
import type { BindingView, HumanKindView, VaultSyncGet } from './sync/v2/types'
import './tangu/store/standalone' // 不走 installEngine:自己装 Tangu 的 store 半身;排在打桩 import 之后

const params = new URLSearchParams(location.search)
setLocaleGlobal(params.get('lang') === 'en' ? 'en' : 'zh')
applyTheme('lovable', params.get('skin') || 'cream', 'cream', params.has('dark') ? 'dark' : 'light')

const BACKEND = 'http://stub.local'
installEngineHost({ cfg: () => ({ backendUrl: BACKEND, token: 'stub' } as TanguDesktopConfig), desktopConfig: () => ({ mode: 'managed' }) })

const harness = { calls: [] as Array<{ channel: string; arg: unknown }>, engine: [] as string[] }
;(window as unknown as { __syncHarness: typeof harness }).__syncHarness = harness

const now = Date.now()
const ROOT = '/Users/test/Documents/Notes'
const num = (key: string, fallback: number): number => { const v = Number(params.get(key)); return Number.isFinite(v) && params.has(key) ? v : fallback }
const syncedParam = params.get('synced')
const lastSyncAt = syncedParam === 'none' ? null : now - num('synced', 60) * 1000

const binding: BindingView = {
  id: 'b-1', generation: 1, root: ROOT, name: 'Notes',
  target: { kind: 'penzor', vaultId: 'v-1', vaultName: 'Notes', placement: 'own', prefix: 'Amadeus/' },
  scope: { mode: 'all' }, enabled: true, paused: false, state: 'active', role: 'primary',
  status: { phase: 'idle', lastSyncAt: now - 60_000, pendingChanges: 0, held: 0, deletesPending: 0, failures: 0 },
  lastRound: null, cadence: { setting: null, effective: { kind: 'interval', seconds: 300 } },
} as BindingView

const state = (['running', 'off', 'paused', 'waiting'] as const).find((s) => s === params.get('state')) ?? 'running'
const ask = params.get('ask')
const human: HumanKindView = {
  id: 'kind-human', state, root: '/Users/test/.tangu/human',
  ...(state === 'waiting' ? { reason: params.get('reason') || 'legacy_active' } : {}),
  ...(state === 'paused' ? { paused: params.get('paused') || 'root-changed' } : {}),
  ...(state === 'off' && (ask === 'partial' || ask === 'unknown-off') ? { ask } : {}),
  status: {
    phase: 'idle', lastSyncAt, pendingChanges: 0, failures: params.get('scope') === 'files' ? 2 : 0, held: num('held', 0),
    ...(params.get('error') ? { error: params.get('error')!, errorScope: params.get('scope') === 'round' ? 'round' as const : params.get('scope') === 'files' ? 'files' as const : undefined } : {}),
  },
  lastRound: null,
  cadence: { setting: null, effective: { kind: 'interval', seconds: 60 } },
  skippedOther: 0, renamedByOld: num('renamed', 0),
}

const data: VaultSyncGet = {
  version: 2, mode: 'full', cadence: { kind: 'interval', minutes: 5 }, device: { id: 'dev', name: 'Test MacBook' },
  cadenceV2: { default: { kind: 'interval', seconds: 300 }, penzorFloor: { seconds: 60, source: 'server' }, remoteFloorSeconds: 60, minSeconds: 10, maxSeconds: 86400 },
  bindings: [binding], localVaults: [{ root: ROOT, name: 'Notes', bindingId: 'b-1' }], cloudVaults: [{ id: 'v-1', name: 'Notes', kind: 'own', devices: 1 }],
  serverCaps: { vaults: true, realMove: false }, sealed: { agents: true, plugins: true }, takeover: [], recoveryCount: 0,
  ...(params.has('nokinds') ? {} : { kinds: { human } }),
}

const WRITES = new Set(['vaultsync:setEnabled', 'vaultsync:setBindingCadence', 'vaultsync:setCadence', 'vaultsync:run'])
const cloudInvoke = async (channel: string, arg?: unknown): Promise<unknown> => {
  if (WRITES.has(channel)) { harness.calls.push({ channel, arg }); return { ok: true, value: {} } }
  switch (channel) {
    case 'vaultsync:get': return { ok: true, value: data }
    case 'vaultsync:status': return { ok: true, value: { mode: 'full', bindings: [binding] } }
    case 'vaultsync:libraries': return { ok: true, value: { list: { generatedAt: new Date(now).toISOString(), libraries: [] }, fetchedAt: now, stale: false } }
    case 'vaultsync:recovery:list': return { ok: true, value: [] }
    case 'vaultsync:resolveName': return { ok: true, value: { candidates: [] } }
    case 'penzor:device': return { ok: true, name: 'Test MacBook' }
    default: throw new Error(`not a Forsion Extend channel: ${channel}`)
  }
}
window.tangu = {
  cloudInvoke,
  getConfig: async () => ({}),
  onAuthChanged: () => () => {},
} as unknown as NonNullable<Window['tangu']>

// 引擎旧同步(Agent 文件同步)上一轮的结果:「我的资料」在等时这一行会读它
const unreadable = (params.get('unreadable') ?? 'human/,agents/helper/').split(',').map((s) => s.trim()).filter(Boolean)
const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
const realFetch = window.fetch.bind(window)
window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  if (!url.startsWith(BACKEND)) return realFetch(input, init)
  const path = new URL(url).pathname
  harness.engine.push(path)
  if (path === '/agent/sync/status') {
    return json({ available: true, running: false, lastAt: now - 120_000, lastResult: { ok: true, memory: 'in-sync', logs: [], ...(unreadable.length ? { unreadable } : {}) } })
  }
  return json({})
}

document.body.style.background = 'var(--bg)'
const width = Number(params.get('w')) || 760
// SettingsModal 里同步页的外层:.settings-main > .settings-body > .settings-sub.settings-sub--sync
createRoot(document.getElementById('root')!).render(
  <LocaleProvider>
    <section className="settings-main" style={{ maxWidth: width + 32, margin: '0 auto' }}>
      <div className="settings-body" style={{ padding: '24px 16px' }}>
        <div className="settings-sub settings-sub--sync" data-settings-sub="s-remote">
          <SyncSettings legacy={null} />
        </div>
      </div>
    </section>
  </LocaleProvider>,
)
