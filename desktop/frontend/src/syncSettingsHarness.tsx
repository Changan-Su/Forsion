/**
 * Dev-only visual harness:设置 › 同步(完整模式)的「我的资料」那一行(卡三 §9)——真 SyncSettings + 生产 CSS + SettingsModal 里的外层 class。
 * Extend 的 vaultsync:* 通道(window.tangu.cloudInvoke)与引擎的 /agent/sync/status 都是桩,不连任何后端、不碰凭证。
 * 一个本机库绑在蓬洲云(Notes,1 分钟前同步过)+ get().kinds.human:
 *   ?state=running|off|paused|waiting(缺省 running)/ &reason=<waiting 的原因码>(缺省 legacy_active)/ &paused=<暂停码>(缺省 root-changed)/
 *   &ask=partial|unknown-off(off 时问一句)/ &error=<码>&scope=files|round(在跑时的出错)/ &held=<n> / &renamed=<n> /
 *   &unreadable=<逗号分隔的槽>(引擎旧同步上一轮跳过的槽,缺省 human/,agents/helper/;给空串 = 没有)/ &synced=<几秒前>(缺省 60;none = 没同步过)/
 *   ?held=2 / ?state=paused&paused=ledger-lost / ?deletes=2 / ?recovery=result&restored=2&skipped=1 / ?recovery=error
 *   &conflicts=2 / &cancelSave / &recovery=list / &nokinds(老 Extend:get() 不带 kinds)/ &lang=en / &dark / &w=<卡宽>(缺省 760)/
 *   &mode=compat(get() 回 compat,整页画桩出来的旧界面 [data-harness-legacy])/ &legacyStop=1(penzor:sync:status 报旧同步已停,store.legacyStop = {n1, delivered})。
 *   ?decide=<all|one|many|occupied|gone|newcomer|parked|working|failed|blocked|latched>(移走 / 找不到的文件,sync/v2/decideFixture.ts)/ &slow(决定收下了但一直没动静)/ &target=folder(去处是本地文件夹)。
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
import { useVaultSyncRaw, type LegacyStopLite } from './sync/vaultSyncStore'
import { installEngineHost } from './services/engine/targets'
import type { TanguDesktopConfig } from './types'
import type { BindingView, HumanKindView, RecoveryEventView, VaultSyncGet } from './sync/v2/types'
import { DECIDE_SCENES, countsOf, fakeDecide } from './sync/v2/decideFixture'
import './tangu/store/standalone' // 不走 installEngine:自己装 Tangu 的 store 半身;排在打桩 import 之后

const params = new URLSearchParams(location.search)
setLocaleGlobal(params.get('lang') === 'en' ? 'en' : 'zh')
applyTheme('genesis-2', params.get('skin') || 'cream', 'cream', params.has('dark') ? 'dark' : 'light')

const BACKEND = 'http://stub.local'
installEngineHost({ cfg: () => ({ backendUrl: BACKEND, token: 'stub' } as TanguDesktopConfig), desktopConfig: () => ({ mode: 'managed' }) })

const harness = { calls: [] as Array<{ channel: string; arg: unknown }>, engine: [] as string[] }
;(window as unknown as { __syncHarness: typeof harness }).__syncHarness = harness

const compat = params.get('mode') === 'compat'
const legacyStop: LegacyStopLite | null = params.has('legacyStop') ? { noticeId: 'n1', delivered: true } : null
if (legacyStop) useVaultSyncRaw.setState({ legacyStop })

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

const decide = DECIDE_SCENES[params.get('decide') ?? '']?.() ?? null
const decideFake = decide && fakeDecide(decide, params.has('slow'))
if (params.get('target') === 'folder') binding.target = { kind: 'remote', targetId: 'f-1', backend: 'folder', label: 'Backup', dir: '/Backup/Notes', direction: 'both', conditionalWrites: true } as BindingView['target']
// 每次现算:假引擎会改 decide。旧字段照给(新界面不许拿它再画一遍)
const statusBinding = () => !decide ? binding : { ...binding, status: { ...binding.status, deletesPending: 3, toDecide: countsOf(decide) }, review: { decide: structuredClone(decide), deletes: { count: 3, latched: true, token: 'old-token', items: [{ path: 'Travel/map.png', side: 'cloud' }] } } }

const state = (['running', 'off', 'paused', 'waiting'] as const).find((s) => s === params.get('state')) ?? 'running'
const ask = params.get('ask')
const ref = (path: string) => ({ bindingId: 'kind-human', path, generation: 'fixture-' + path })
const held = Array.from({ length: Math.max(0, Math.min(50, num('held', 0))) }, (_, i) => {
  const path = i === 0 ? 'human/CALENDAR.db' : i === 1 ? 'human/Settings/calendar.db' : `human/WidgetData/widget-${i}/data.db`
  return { path, ref: ref(path), reason: i ? 'unmergeable' : 'base-missing', actions: i ? ['cloud'] : ['cloud', 'both'], canSaveOriginal: i === 1 }
}) as HumanKindView['held']
const paused = params.get('paused') || 'root-changed'
const pauseActions: Record<string, HumanKindView['actions']> = {
  'ledger-lost': ['cloud', 'both'], 'owner-mismatch': ['claim'], 'legacy-paused': ['resume'], 'root-changed': ['cloud'],
}
const count = params.has('deletes') ? Math.max(1, Math.min(50, num('deletes', 2) || 2)) : 0
const recovery = params.get('recovery')
const reasons = ['conflict', 'first-contact', 'use-cloud', 'merge-both', 'legacy-held'] as const
const events: RecoveryEventView[] = !params.has('recovery') ? [] : reasons.map((reason, i) => ({
  eventId: 'event-' + i, bindingId: 'kind-human', target: 'profile', hash: 'fixture', size: 42, at: now - (i + 1) * 60000,
  reason, side: i === 2 ? 'cloud' : 'local',
  path: ['human/CALENDAR.db', 'human/MEMORY.md', 'human/Settings/calendar.db', 'human/WidgetData/clock/data.db', 'human/.legacy-held/Calendar-0123456789abcdef.db'][i],
  actions: i === 0 ? ['view', 'saveOriginal', 'recoverRows'] : ['view', 'saveOriginal'],
}))
const human: HumanKindView = {
  id: 'kind-human', state, root: '/Users/test/.tangu/human',
  ...(state === 'waiting' ? { reason: params.get('reason') || 'legacy_active' } : {}),
  ...(state === 'paused' ? { paused, pauseRef: ref(''), actions: pauseActions[paused] } : {}),
  held,
  deletes: count ? { token: 'fixture-delete', count, latched: true, items: Array.from({ length: Math.min(20, count) }, (_, i) => ({
    side: i % 2 ? 'local' : 'cloud', path: `human/WidgetData/widget-${i + 1}/data.db`,
  })) } : null,
  ...(state === 'off' && (ask === 'partial' || ask === 'unknown-off') ? { ask } : {}),
  status: {
    phase: 'idle', lastSyncAt, pendingChanges: 0, failures: params.get('scope') === 'files' ? 2 : 0, held: num('held', 0),
    ...(params.get('error') ? { error: params.get('error')!, errorScope: params.get('scope') === 'round' ? 'round' as const : params.get('scope') === 'files' ? 'files' as const : undefined } : {}),
  },
  lastRound: params.has('conflicts') ? { startedAt: now - 5000, endedAt: now, completed: true, failures: 0, skipped: 0, held: 0, conflicts: num('conflicts', 2) } : null,
  cadence: { setting: null, effective: { kind: 'interval', seconds: 60 } },
  skippedOther: 0, renamedByOld: num('renamed', 0),
}

const data: VaultSyncGet = {
  version: 2, mode: 'full', ...(decide ? { decideV1: true as const } : {}), cadence: { kind: 'interval', minutes: 5 }, device: { id: 'dev', name: 'Test MacBook' },
  cadenceV2: { default: { kind: 'interval', seconds: 300 }, penzorFloor: { seconds: 60, source: 'server' }, remoteFloorSeconds: 60, minSeconds: 10, maxSeconds: 86400 },
  bindings: [binding], localVaults: [{ root: ROOT, name: 'Notes', bindingId: 'b-1' }], cloudVaults: [{ id: 'v-1', name: 'Notes', kind: 'own', devices: 1 }],
  serverCaps: { vaults: true, realMove: false }, sealed: { agents: true, plugins: true }, takeover: [], recoveryCount: recovery === 'error' ? null : events.length,
  ...(recovery === 'error' ? { recoveryError: 'recovery_ledger_corrupt' } : {}),
  ...(params.has('nokinds') ? {} : { kinds: { human } }),
}

const WRITES = new Set(['vaultsync:setEnabled', 'vaultsync:setBindingCadence', 'vaultsync:setCadence', 'vaultsync:run', 'vaultsync:resolve', 'vaultsync:deletes:confirm', 'vaultsync:deletes:abandon'])
const cloudInvoke = async (channel: string, arg?: unknown): Promise<unknown> => {
  if (WRITES.has(channel)) { harness.calls.push({ channel, arg }); return { ok: true, value: {} } }
  switch (channel) {
    case 'vaultsync:get': return { ok: true, value: compat ? { ...data, mode: 'compat' } : data }
    case 'penzor:sync:status':
      if (!legacyStop) throw new Error(`not a Forsion Extend channel: ${channel}`)
      return { ok: true, value: { legacyStop: { state: 'legacy-disabled', ...legacyStop } } }
    case 'vaultsync:status': return { ok: true, value: { mode: 'full', ...(decide ? { decideV1: true } : {}), bindings: [statusBinding()] } }
    case 'vaultsync:decide:list': if (decideFake) return { ok: true, value: decideFake.list(arg as Parameters<typeof decideFake.list>[0]) }; break
    case 'vaultsync:decide:apply': if (decideFake) { harness.calls.push({ channel, arg }); return { ok: true, value: decideFake.apply(arg as Parameters<typeof decideFake.apply>[0]) } }; break
    case 'vaultsync:libraries': return { ok: true, value: { list: { generatedAt: new Date(now).toISOString(), libraries: [] }, fetchedAt: now, stale: false } }
    case 'vaultsync:recovery:list': return { ok: true, value: (arg as { includeHuman?: boolean })?.includeHuman ? events : [] }
    case 'vaultsync:recovery:restore': {
      harness.calls.push({ channel, arg })
      const { eventId, action, destination } = arg as { eventId: string; action: string; destination?: string }
      const path = events.find(e => e.eventId === eventId)?.path
      return { ok: true, value: action === 'view' ? { path, text: JSON.stringify({ path, rows: [] }, null, 2) }
        : action === 'saveOriginal' ? { saved: true, path: destination }
          : { path, restored: num('restored', 2), skipped: num('skipped', 1) } }
    }
    case 'vaultsync:resolveName': return { ok: true, value: { candidates: [] } }
    case 'penzor:device': return { ok: true, name: 'Test MacBook' }
  }
  throw new Error(`not a Forsion Extend channel: ${channel}`)
}
window.tangu = {
  cloudInvoke,
  pickNewFile: async (name: string) => params.has('cancelSave') ? null : `/exports/${name}`,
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
          <SyncSettings legacy={compat ? (
            // 桩:compat 时宿主给的「今天的整页」(旧规则的操作)。停旧时不该画出来
            <div data-harness-legacy=""><button type="button" className="btn sm" data-harness-legacy-rule="">Legacy sync rules</button></div>
          ) : null} />
        </div>
      </div>
    </section>
  </LocaleProvider>,
)

// Drive the real result state using only the fixture bridge.
if (recovery === 'result') {
  const observer = new MutationObserver(() => {
    const button = document.querySelector<HTMLButtonElement>('[data-ssync-recovery-action="recoverRows"]')
    if (!button) return
    observer.disconnect()
    const original = window.confirm
    try { window.confirm = () => true; button.click() } finally { window.confirm = original }
  })
  observer.observe(document.body, { childList: true, subtree: true })
}
