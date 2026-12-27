/**
 * Dev-only visual harness:已下好、等重启时又出了更新的一版、主进程只提示不自动换(状态带 newerManual)的更新卡片 ——
 * 真 WhatsNewHost(底栏 UpdateFooter → UpdateActions)/ 真 ChangelogView 顶部 + 生产 CSS;window.tangu 是桩,不连任何后端。
 * ?view=changelog(更新日志页顶部;缺省 What's new 弹窗)/ ?lang=en / ?dark / ?skin=teal / ?plain(不带 newerManual,对照)。
 * 跑法:cd desktop && npx vite frontend --port 5317 --strictPort,再 URL=http://localhost:5317/updatecard-harness.html node scripts/update-card.shot.cjs
 */
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { LocaleProvider, setLocaleGlobal } from './i18n'
import './i18n.generated'
import './styles/base.css'
import { applyTheme } from './theme/loader'
import { WhatsNewHost, maybeAutoOpenWhatsNew } from './components/WhatsNewDialog'
import { ChangelogView } from './views/ChangelogView'
import type { UpdaterStatusInfo } from './types'

const params = new URLSearchParams(location.search)
setLocaleGlobal(params.get('lang') === 'en' ? 'en' : 'zh')
applyTheme('genesis-2', params.get('skin') || 'cream', 'cream', params.has('dark') ? 'dark' : 'light')

const status: UpdaterStatusInfo = {
  phase: 'downloaded', version: '2.15.3', source: 'website', manualInstall: false,
  releaseNotes: '### 新功能\n- 更新卡片:已下好时又出了更新的一版，可以改下最新版\n',
  releaseNotesEn: '### New\n- Update card: get the latest when a newer version comes out after the download\n',
  ...(params.has('plain') ? {} : { newerManual: '2.15.4' }),
}
window.tangu = {
  platform: 'win32',
  getWebsiteReleases: async () => [],
  onUpdaterStatus: (cb: (st: UpdaterStatusInfo) => void) => { setTimeout(() => cb(status), 0); return () => {} },
  getUpdaterStatus: async () => status,
  checkForUpdates: async () => status,
  installUpdate: async () => ({ ok: true }),
  getNewerUpdate: async () => ({ ok: true, state: 'ok' }),
} as any

const root = createRoot(document.getElementById('root')!)
if (params.get('view') === 'changelog') {
  root.render(createElement(LocaleProvider, null, createElement('div', { style: { height: '100vh' } }, createElement(ChangelogView))))
} else {
  root.render(createElement(LocaleProvider, null, createElement(WhatsNewHost)))
  setTimeout(() => maybeAutoOpenWhatsNew(status), 0)
}
