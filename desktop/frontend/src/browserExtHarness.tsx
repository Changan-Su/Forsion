/**
 * Dev-only visual harness:设置 → 浏览器 →「浏览器扩展」卡片 —— 真 BrowserExtensionPanel + 生产 CSS;
 * 引擎端点与 openHostPath / clipExtension / startHostDrag 都是桩,不连后端。?connected / ?busy(端口被占)/ ?external(外部引擎)/
 * ?noclip(壳里没有 clipExtension,退回老的「打开扩展文件夹」)/ ?notfound(浏览器没找到,复制地址)/
 * ?launched(Windows:开了新窗口、地址待粘贴)/ ?both / ?edgeonly / ?nobrowser(认到的浏览器,缺省只有 Chrome)/
 * ?platform=win32|darwin(选择框的系统提示)/ ?stale(副本是旧版)/
 * ?copyfail(副本准备失败)/ ?installed(连上过、现在没连)/ ?hoston(「允许其他设备连接本机」开着)/ ?dark / ?lang=en;
 * 按网站放行(12-07):卡片下面接着画「已放行的网站」(真 BrowserSitesPanel,名单在 __extHarness.sites;?sitesbroken = 名单读不了 → 500);
 * ?cards 再画三张用户标签上的审批卡(允许 <网站> / 页内运行 JS / 说不准网站),点了记进 __extHarness.decided。
 * __extHarness.holdPolls / holdResets = true 扣住之后的状态轮询(按发出时刻的状态作答)/ 换码请求,release() 放行 ——
 * 复现「旧轮询晚到」竞态、验证换码进行中不可再点。
 * 跑法:node scripts/e2e-editor.cjs --check=browserext-settings --shot
 */
import { createRoot } from 'react-dom/client'
import { LocaleProvider, setLocaleGlobal } from './i18n'
import './i18n.generated'
import './styles/base.css'
import { applyTheme } from './theme/loader'
import { BrowserExtensionPanel } from './components/BrowserExtensionPanel'
import { BrowserSitesPanel } from './components/BrowserSitesPanel'
import { ApprovalCard } from './components/ApprovalCard'
import './views/chat2/composer2.css'
import type { ApprovalRequest, TanguDesktopConfig } from './types'
import { installEngineHost } from './services/engine/targets'
import { useApp } from './stores/appStore'
import './tangu/store/standalone' // 不走 installEngine:自己装 Tangu 的 store 半身(界面热更新 3c);排在最后,别早于上面那些打桩的 import

const params = new URLSearchParams(location.search)
setLocaleGlobal(params.get('lang') === 'en' ? 'en' : 'zh')
applyTheme('genesis-2', 'cream', 'cream', params.has('dark') ? 'dark' : 'light')

const BACKEND = 'http://stub.local'
useApp.setState({ desktopConfig: { unitHostEnabled: params.has('hoston') } as never }) // ?hoston = 「允许其他设备连接本机」开着(一次配对能用)
installEngineHost({ cfg: () => ({ backendUrl: BACKEND, token: 'stub' } as TanguDesktopConfig), desktopConfig: () => ({ mode: params.has('external') ? 'external' : 'managed' }) })
const harness = {
  opened: [] as string[], dragged: [] as string[], prepares: [] as boolean[], pagesOpened: [] as string[], resets: 0, code: 'tangu:47655:3f9c2a71d04b8e56a1c7f02d9e4b6a8c13e5f7092b4d6c8e',
  holdPolls: false, holdResets: false, held: [] as Array<() => void>,
  sites: [{ origin: 'https://mail.example.com', grantedAt: '2026-12-01T09:30:00.000Z' }, { origin: 'http://localhost:8080', grantedAt: '2026-12-07T10:05:00.000Z' }] as Array<{ origin: string; grantedAt: string }>,
  revoked: [] as string[], decided: [] as string[],
  release() { harness.holdPolls = harness.holdResets = false; for (const r of harness.held.splice(0)) r() },
}
;(window as unknown as { __extHarness: typeof harness }).__extHarness = harness
const status = () => ({
  enabled: true, port: 47655, listening: !params.has('busy'), error: params.has('busy') ? 'EADDRINUSE' : '',
  connected: params.has('connected'), clients: params.has('connected') ? [{ version: '2.1.0', connectedAt: Date.now() }] : [],
  lastClient: params.has('connected') || params.has('installed') ? { version: '2.1.0', at: Date.now() } : null, // ?installed = 连上过、现在没连
  extensionId: 'gpajikakdmhjebadgcbmhidkkajclfoi', extensionDir: '/Applications/Forsion.app/Contents/Resources/tangu-server/browser-extension', code: harness.code,
})
const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
const realFetch = window.fetch.bind(window)
window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  if (!url.startsWith(BACKEND)) return realFetch(input, init)
  const path = new URL(url).pathname
  if (path === '/agent/browser-extension/sites') {
    if (params.has('sitesbroken')) return new Response(JSON.stringify({ detail: 'browser-sites.json is not valid JSON', unreadable: true }), { status: 500, headers: { 'Content-Type': 'application/json' } })
    if (params.has('sitesodd')) return json({ ok: true })
    if ((init?.method || 'GET') === 'DELETE') {
      const origin = new URL(url).searchParams.get('origin') || ''
      harness.revoked.push(origin)
      const before = harness.sites.length
      harness.sites = harness.sites.filter((s) => s.origin !== origin)
      return json({ removed: harness.sites.length < before, sites: harness.sites })
    }
    return json({ sites: harness.sites })
  }
  if (path === '/agent/browser-extension/reset-code') {
    if (harness.holdResets) await new Promise<void>((r) => harness.held.push(r))
    harness.resets++; harness.code = `tangu:47655:${'ab'.repeat(24)}`; return json(status())
  }
  if (path === '/agent/browser-extension') {
    if (params.has('offline')) return new Response(null, { status: 503 })
    const snap = status() // 请求发出那一刻的状态(含当时的码)
    if (harness.holdPolls) await new Promise<void>((r) => harness.held.push(r))
    return json(snap)
  }
  return json({})
}
const CLIP_DIR = '/Users/me/Library/Application Support/Forsion/Forsion Clip'
window.tangu = {
  ...(params.get('platform') ? { platform: params.get('platform') } : {}),
  openHostPath: async (p: string) => { harness.opened.push(p); return { ok: true } },
  startHostDrag: async (p: string | Promise<string | null>) => { const dir = await p; if (dir) harness.dragged.push(dir) },
  ...(params.has('noclip') ? {} : {
    clipExtension: {
      prepare: async (update?: boolean) => {
        harness.prepares.push(!!update)
        if (params.has('copyfail')) return { error: 'EACCES', fallbackDir: status().extensionDir }
        return { dir: CLIP_DIR, version: params.has('stale') && !update ? '2.0.9' : '2.1.0', bundled: '2.1.0' }
      },
      browsers: async () => (params.has('nobrowser') ? [] : params.has('edgeonly') ? ['edge'] : params.has('both') ? ['chrome', 'edge'] : ['chrome']),
      openExtensionsPage: async (browser: string) => {
        harness.pagesOpened.push(browser)
        return params.has('notfound') ? { ok: false, copied: true, reason: 'not-found' } : params.has('launched') ? { ok: false, copied: true, reason: 'launched' } : { ok: true }
      },
    },
  }),
} as unknown as NonNullable<Window['tangu']>

const card = (approvalId: string, name: string, browser: ApprovalRequest['browser'], args: Record<string, unknown>): ApprovalRequest => ({
  approvalId, runId: 'r1', name, arguments: JSON.stringify(args), preview: `${name} ${JSON.stringify(args)}`,
  status: 'pending', reason: { kind: 'mode', mode: 'auto-edit' }, ...(browser ? { browser } : {}),
} as ApprovalRequest)
const CARDS = [
  card('site', 'browser_click', { site: 'https://www.bilibili.com', siteGrant: true }, { ref: 'e12' }),
  card('console', 'browser_console', { site: 'https://www.bilibili.com', siteGrant: false }, { expression: 'document.title' }),
  card('unknown', 'browser_type', { siteGrant: false }, { ref: 'e3', text: 'hello' }),
]
const CFG = { backendUrl: BACKEND, token: 'stub' } as TanguDesktopConfig

createRoot(document.getElementById('root')!).render(
  <LocaleProvider>
    <main className="settings-body" style={{ maxWidth: 760, margin: '0 auto', padding: '24px 16px' }}>
      <BrowserExtensionPanel cfg={CFG} managed={!params.has('external')} />
      <BrowserSitesPanel cfg={CFG} />
      {params.has('cards') && (
        <div data-testid="harness-approval-cards" style={{ display: 'grid', gap: 12, marginTop: 16 }}>
          {CARDS.map((req) => (
            <div key={req.approvalId} className="t2c-apv" data-harness-card={req.approvalId}>
              <div className="t2c-apv-body">
                <ApprovalCard req={req} onDecide={(a) => { harness.decided.push(`${req.approvalId}:${a}`) }} />
              </div>
            </div>
          ))}
        </div>
      )}
    </main>
  </LocaleProvider>,
)
