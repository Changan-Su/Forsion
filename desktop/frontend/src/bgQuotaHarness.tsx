/**
 * Dev-only visual harness:设置 › Agent › 卜算子(「后台额度」区块)与 设置 › AI › 记忆(12-05 史官退场第 2 步)——
 * 真 SpecialAgentsTab / MemorySettings + 生产 CSS;引擎端点与账号额度都是桩,不连任何后端、不碰凭证。
 * ?page=memory(记忆页;缺省卜算子页)/ ?dark / ?skin=teal / ?lang=en / ?w=<宽>(缺省 760)/ ?other(卜算子显式选了不计入后台额度的模型)/
 * ?cloud(云端引擎:卜算子页只一句说明;记忆页只画云端做得到的几行)/ ?legacy(配 ?cloud:还没升级的云端网关,memory 段是静态缺省)/
 * ?remote(设备页:引擎对远程来源只回开关摘要 + remote:true,P1-K10b)/ ?museoff(卜算子关着)/ ?project(有当前项目的会话)/
 * ?super(还开着三个 Super Agent:行香子用别的云端模型、日记助手用自己接的、Recita 用后台模型)/
 * ?group=activity|permissions|records(卜算子设置的另外三组;缺省 heart)/
 * ?localbg=<id>(本机「设置 → 模型 → 后台任务」那格选了它:m-direct 自己接的 Key / m-pro 别的 Forsion 模型)。
 * ?managed(后台管理的项:all / hours 只管运行时段 / unreadable 读不到)
 * 跑法:node scripts/e2e-editor.cjs --check=bgquota-settings --shot
 */
import { createRoot } from 'react-dom/client'
import { LocaleProvider, setLocaleGlobal } from './i18n'
import './i18n.generated'
import './styles/base.css'
import { applyTheme } from './theme/loader'
import { ActivityLogView } from './views/ActivityLogView'
import { MusePreferences } from './components/SpecialAgentsTab'
import { MemorySettings } from './components/MemorySettings'
import './components/settingsModal.css'
import type { AccountQuotaView } from './services/accountQuota'
import { installEngineHost } from './services/engine/targets'
import type { TanguDesktopConfig } from './types'
import './tangu/store/standalone' // 不走 installEngine:自己装 Tangu 的 store 半身(界面热更新 3c);排在最后,别早于上面那些打桩的 import

const params = new URLSearchParams(location.search)
setLocaleGlobal(params.get('lang') === 'en' ? 'en' : 'zh')
applyTheme('genesis-2', params.get('skin') || 'cream', 'cream', params.has('dark') ? 'dark' : 'light')

const BACKEND = 'http://stub.local'
// 引擎请求经 homeTarget() 取地址(宿主接缝):装一个指向桩的宿主,盖掉 appStore 求值时装的那个(同 channelsHarness)
installEngineHost({ cfg: () => ({ backendUrl: BACKEND, token: 'stub' } as TanguDesktopConfig), desktopConfig: () => ({ mode: 'managed' }) })
const config = {
  historian: { enabled: true, modelId: '', everyRounds: 5, firstRoundTrigger: true, mode: 'independent', prompt: '', harnessCandidates: false, autoEmoji: true },
  muse: {
    enabled: !params.has('museoff'), modelId: params.has('other') ? 'm-pro' : '', restartWindowHours: 1, maxRestartsPerWindow: 3, maxIterationsPerCycle: 20,
    maxTodosPerWindow: 5, supervisorPollMinutes: 5, activeHours: null, allowedFolders: [], mode: 'ask', heartbeatMinutes: 120, notify: 'immediate', escalateTo: '',
  },
  // 引擎第 1 步的 memory 段 + 第 2 步的三项;云端新网关回按用户算好的(没有摘要 / 随对话改标题 / 自动整理);旧网关是静态缺省(没有 remember)
  memory: params.has('cloud') && params.has('legacy')
    ? { fillIn: false, everyRounds: 3, summary: false, autoTitle: false, titleFollows: false, autoEmoji: true, harnessCandidates: true } as Record<string, unknown>
    : params.has('cloud')
      ? { remember: true, pastSessions: true, dailyTidy: false, fillIn: true, everyRounds: 3, summary: false, autoTitle: true, titleFollows: false, autoEmoji: true, harnessCandidates: false } as Record<string, unknown>
      : { remember: true, pastSessions: true, dailyTidy: true, chatModelFallback: !params.has('nofallback'), fillIn: true, everyRounds: 3, summary: true, autoTitle: true, titleFollows: false, autoEmoji: true, harnessCandidates: true } as Record<string, unknown>,
}
const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
const realFetch = window.fetch.bind(window)
window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  if (!url.startsWith(BACKEND)) return realFetch(input, init)
  const path = new URL(url).pathname
  if (path === '/agent/special/muse/runtime') {
    if (params.has('legacy')) return new Response(null, { status: 404 })
    const empty = { input: 0, output: 0, calls: 0, cached: 0, reportedInput: 0 }
    const now = Date.now()
    return json({ rounds: params.has('empty') ? [] : [
      { startedAt: now - 3900000, endedAt: now - 3840000, status: 'done', model: 'Luna Lite', trigger: 'heartbeat',
        settings: { mode: 'ask', heartbeatMinutes: 120, cacheKeepalive: true, cacheKeepaliveMinutes: 20 },
        run: { input: 24000, output: 350, calls: 2, cached: 18000, reportedInput: 20000 },
        keepalive: { input: 42000, output: 10, calls: 2, cached: 40960, reportedInput: 42000 }, lastRefreshAt: now - 1500000 },
      { startedAt: now - 10800000, endedAt: now - 10795000, status: 'done', model: 'Luna Lite', trigger: 'manual', settings: null,
        run: { input: 10000, output: 20, calls: 1, cached: 0, reportedInput: 10000 }, keepalive: empty, lastRefreshAt: null },
      { startedAt: now - 19200000, endedAt: now - 19196000, status: 'failed', model: 'Luna Lite', trigger: 'schedule', settings: null,
        run: { input: 12000, output: 120, calls: 1, cached: 0, reportedInput: 0 }, keepalive: empty, lastRefreshAt: null },
    ] })
  }
  const managed = params.get('managed')
  if (path === '/agent/special/muse/status' && managed === 'all') return json({ status: { enabled: true, mode: 'ask', heartbeatAdvice: { active: true, minutes: 60, cacheMinutes: 20, reason: 'steady', checkedAt: Date.now() } } })
  if (path === '/agent/special/config') {
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body || '{}'))
      ;(window as unknown as { __bgHarness: { posts: unknown[] } }).__bgHarness.posts.push(body)
      Object.assign(config.historian, body.historian || {})
      if (!(params.has('cloud') && params.has('legacy'))) Object.assign(config.memory, body.memory || {}) // 旧网关不认 memory 段
      Object.assign(config.muse, params.has('legacy') ? {} : body.muse || {})
    }
    if (params.has('remote')) {
      return json({ config: { historian: { enabled: config.historian.enabled, everyRounds: config.historian.everyRounds }, muse: { enabled: false, supervisorPollMinutes: config.muse.supervisorPollMinutes } }, remote: true })
    }
    return json({ config, defaults: { historianPrompt: '' }, ...(params.has('cloud') ? { cloud: true } : {}), ...(params.has('modelout') ? { memoryModelOut: true } : {}),
      ...(managed ? { museControl: managed === 'unreadable' ? { unreadable: true, fields: ['heartbeat', 'cache', 'activeHours', 'model'], settings: {} }
        : managed === 'hours' ? { unreadable: false, fields: ['activeHours'], settings: { activeHours: { start: 22, end: 6 } } }
          : { unreadable: false, fields: ['heartbeat', 'cache', 'activeHours', 'model'], settings: { heartbeat: { mode: 'cloud' }, cache: { mode: 'cloud' }, activeHours: 'all', model: 'cloud-background' } } } : {}) })
  }
  if (path === '/agent/models') {
    return json({ models: [{ id: 'm-cheap', name: 'Luna Lite', provider: 'forsion', source: 'forsion' }, { id: 'm-pro', name: 'Opus 5.5', provider: 'forsion', source: 'forsion' },
      { id: 'm-direct', name: 'My Key', provider: 'openai', source: 'direct' }], backgroundModelId: 'm-cheap', defaultModelId: 'm-pro' })
  }
  if (path === '/agent/agents') return json({ agents: params.has('super') ? [{ slug: 'aria', name: 'Aria', nameZh: '行香子', nameEn: 'Aria' }, { slug: 'my-diary', name: '日记助手' }] : [] })
  if (path === '/agent/special/super' && params.has('super')) return json({ agents: [
    { slug: 'aria', source: 'main', model: 'm-pro' }, { slug: 'my-diary', source: 'direct', model: 'm-direct' }, { slug: 'recita', source: 'background', model: 'm-cheap' }] })
  return json({})
}

let quota: AccountQuotaView = {
  dailyLimit: 100, dailyRemaining: 70, weeklyLimit: 500, weeklyRemaining: 400,
  background: {
    sharePercent: 15, modelId: 'm-cheap', autoMain: false,
    dailyLimit: 15, dailyUsed: 13, dailyRemaining: 2, dailyPercent: 87,
    weeklyLimit: 75, weeklyUsed: 30, weeklyRemaining: 45, weeklyPercent: 40,
  },
}
window.tangu = {
  accountQuota: async () => ({ status: 200, json: quota }),
  getConfig: async () => ({ backgroundModelId: params.get('localbg') || '' }),
  // 有 Extend 的桌面:剩余量与开关 / 转入都在「Forsion 云端 → 额度与积分」,Muse 页只给跳转(记下跳到哪)
  cloudInvoke: async () => ({}),
  openFloatingPanel: async (req: { params?: { tab?: string } }) => {
    ;(window as unknown as { __bgHarness: { opened: string[] } }).__bgHarness.opened.push(String(req?.params?.tab))
  },
} as unknown as NonNullable<Window['tangu']>
;(window as unknown as { __bgHarness: { opened: string[]; posts: unknown[] } }).__bgHarness = { opened: [], posts: [] }

const harnessCfg = { backendUrl: BACKEND, token: 'stub' } as TanguDesktopConfig
const opened = (to: string) => () => { (window as unknown as { __bgHarness: { opened: string[] } }).__bgHarness.opened.push(to) }
// 记忆页的去处(SettingsModal 按端给的那份):台架只记下点了哪一个
const memoryNav = params.has('cloud')
  ? { openAgentMemory: opened('agent-memory') }
  : { openPortrait: opened('portrait'), openAgentMemory: opened('agent-memory'), openProjectMemory: (path: string) => opened(`project:${path}`)(), openMuse: opened('muse') }
document.body.style.background = 'var(--bg)'
createRoot(document.getElementById('root')!).render(
  <LocaleProvider>
    {params.get('page') === 'activity' ? <ActivityLogView /> : params.get('page') === 'memory'
      ? <section className="settings-main" style={{ maxWidth: Number(params.get('w')) || 760, margin: '0 auto' }}>
        <div className="settings-body" style={{ padding: '24px 16px' }}>
          <div className="settings-sub settings-sub--memory">
            <MemorySettings cfg={harnessCfg} nav={memoryNav} activeSession={params.has('project') ? { id: 's-1', project_path: '/Users/me/Projects/demo' } as never : null} />
          </div>
        </div>
      </section>
      : <main className="settings-body" style={{ maxWidth: Number(params.get('w')) || 760, margin: '0 auto', padding: '24px 16px' }}>
        <MusePreferences group={(params.get('group') || 'heart') as 'heart'} modelId={config.muse.modelId} cfg={harnessCfg} onOpenMemory={opened('memory')} />
      </main>}
  </LocaleProvider>,
)
