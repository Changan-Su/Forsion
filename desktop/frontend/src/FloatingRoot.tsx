import { useEffect, useLayoutEffect } from 'react'
import { create } from 'zustand'
import { parseSyncFocus } from './sync/v2/openSyncSettings'
import { useShallow } from 'zustand/react/shallow'
import { useApp } from './stores/appStore'
import { useTheme } from './stores/themeStore'
import { useI18n } from './i18n'
import { SettingsModal } from './components/SettingsModal'
import { MarketModal } from './components/MarketModal'
import { AchievementsModal } from './achievements/AchievementsModal'
import { FeedbackModal } from './components/FeedbackModal'
import { ONBOARDING_DISMISS_KEY } from './components/OnboardingWizard'
import { ensureAmadeusReady } from './amadeusPlugins'
import { installFileDropGuard } from './fileDropGuard'
import { floatingId, windowKind } from './windowKind'
import type { FloatingPanelOpenOptions } from '../../shared/floatingPanel'
import type { SessionRecord } from './types'
import { FloatingViewSurface } from './components/FloatingViewSurface'
import { PluginOnboardingHost } from './components/PluginOnboardingModal'
import { listSkills } from './services/backendService'
import { floatingPanelTitle } from './floatingPanelTitle'
import { homeTarget } from './services/engine/targets'
import { AskStringHost } from './amadeus/components/askString'
import { readTanguShell } from './amadeus/plugins/tanguSeam'

// One target per native window. Subscribe before the initial pull so a
// retarget during engine startup wins, and the first render already has data.
const useTarget = create<{ target: FloatingPanelOpenOptions | null }>(() => ({ target: null }))
if (windowKind() === 'floating') {
  const off = window.tangu?.onFloatingTarget?.((target) => useTarget.setState({ target }))
  void window.tangu?.floatingReady?.(floatingId()).then((target) => {
    if (target && !useTarget.getState().target) useTarget.setState({ target })
  })
  if (import.meta.hot) import.meta.hot.dispose(() => off?.())
}

export function FloatingRoot() {
  const { t } = useI18n()
  const theme = useTheme()
  const target = useTarget((state) => state.target)
  useLayoutEffect(() => { if (target) window.tangu?.contentReady?.() }, [!!target])
  const app = useApp(useShallow((s) => ({
    cfg: s.cfg, cfgLoaded: s.cfgLoaded, closeSettings: s.closeSettings, closeMarket: s.closeMarket,
    closeAchievements: s.closeAchievements, closeFeedback: s.closeFeedback,
    patchConfig: s.patchConfig, connect: s.connect,
  })))
  // 面板一律只认开窗方递来的那条会话:本窗口的 activeId 兜底是列表第一条,拿它当「当前会话」会挂错人
  // (反馈会挂错会话、设置的「导出日志」会导错会话)。递不到就老实显示「未关联会话」/ 禁用导出。
  const panelSession = (target?.params?.session as SessionRecord | undefined)?.id ? target!.params!.session as SessionRecord : null
  const close = (): void => window.tangu?.closeSelf?.()
  const shell = readTanguShell()
  const btwSeed = target?.builtin === 'btw' ? shell?.btwSeedOf(target.params) ?? null : null
  // 内置面板的标题每次渲染按当前语言现译(切语言后标题栏与原生窗口标题跟着变);document.title 驱动原生窗口标题
  const title = target ? floatingPanelTitle(target, t) : ''
  useEffect(() => { if (target?.builtin && title) document.title = title }, [target?.builtin, title])

  useEffect(() => { useApp.getState().setTr((k, vars) => t(k, vars as Record<string, string | number> | undefined)) }, [t])
  useEffect(() => { void useApp.getState().boot() }, [])
  useEffect(() => { if (window.amadeus) ensureAmadeusReady() }, [])
  useEffect(() => installFileDropGuard(), [])
  useEffect(() => window.tangu?.onMainAction?.((action) => {
    if (action === 'agents-changed') {
      void useApp.getState().refreshAgents()
      window.dispatchEvent(new Event('forsion:agents-changed'))
    }
    if (action === 'skills-changed') {
      void listSkills(homeTarget()).then((skillsList) => useApp.setState({ skillsList })).catch(() => {})
      window.dispatchEvent(new Event('forsion:skills-changed'))
    }
  }), [])
  useEffect(() => {
    if (target?.builtin === 'feedback' && typeof target.params?.description === 'string') {
      useApp.setState({ feedbackDraft: target.params.description })
    }
  }, [target])

  // BrowserWindow stays hidden until ready-to-show; do not flash an app-level loading screen
  // while the local IPC handshake resolves.
  if (!target) return <div className="floating-native-root" />
  const onSettingsClose = (): void => { app.closeSettings(); close() }
  const onMarketClose = (): void => { app.closeMarket(); close() }
  const onAchievementsClose = (): void => { app.closeAchievements(); close() }
  const onFeedbackClose = (): void => { app.closeFeedback(); close() }
  return <div className="floating-native-root">
    {window.tangu?.platform === 'darwin' && <header className="floating-native-chrome"><span title={title}>{title}</span></header>}
    <main className="floating-native-content">
      {target.builtin === 'settings' && <SettingsModal key={JSON.stringify(target.params ?? {})}
        open initialTab={typeof target.params?.tab === 'string' ? target.params.tab as never : undefined}
        initialSkillKey={typeof target.params?.skillKey === 'string' ? target.params.skillKey : undefined}
        initialSyncFocus={parseSyncFocus(target.params?.syncFocus)}
        cfg={app.cfg} activeSession={panelSession}
        themeLang={theme.lang} themeSkin={theme.skin} themeMode={theme.mode} themeModePref={theme.modePref}
        flatOn={theme.flat} glassOn={theme.glass} themeSeed={theme.seed}
        onClose={onSettingsClose} onConfigChange={app.patchConfig}
        onThemeChange={(lang, skin, mode) => theme.setTheme(lang, skin, theme.bg, mode)}
        onFlatChange={theme.setFlat} onGlassChange={theme.setGlass} onSeedChange={theme.setSeedValue}
        onReloadThemes={theme.reloadThemes}
        onReconnect={(patch) => void app.connect({ ...app.cfg, ...(patch || {}) })}
        onRelaunchOnboarding={() => {
          try { localStorage.removeItem(ONBOARDING_DISMISS_KEY) } catch { /* ignore */ }
          window.tangu?.requestMainAction?.('onboarding'); close()
        }}
      />}
      {target.builtin === 'market' && <MarketModal key={String(target.params?.nonce ?? target.params?.itemId ?? target.params?.q ?? target.params?.tab ?? target.params?.storeView ?? '')} initialItemId={typeof target.params?.itemId === 'string' ? target.params.itemId : undefined} initialDetailTab={typeof target.params?.detailTab === 'string' ? target.params.detailTab : undefined} initialQuery={typeof target.params?.q === 'string' ? target.params.q : undefined} initialTab={typeof target.params?.tab === 'string' ? target.params.tab : undefined} initialStoreView={typeof target.params?.storeView === 'string' ? target.params.storeView : undefined} onClose={onMarketClose} />}
      {target.builtin === 'achievements' && <AchievementsModal onClose={onAchievementsClose} />}
      {target.builtin === 'feedback' && app.cfgLoaded && <FeedbackModal key={panelSession?.id || ''} surface="panel" cfg={app.cfg} activeSession={panelSession} onClose={onFeedbackClose} />}
      {/* 旁聊:不按 params 挂 key —— 同一扇窗再收到定向(新的引用 / 问题)只是往线程里追加,重挂会把线程丢了 */}
      {target.builtin === 'btw' && app.cfgLoaded && btwSeed && shell && <shell.BtwPanel seed={btwSeed} onClose={close} />}
      {target.view && <FloatingViewSurface target={target.view} onUnavailable={close} />}
    </main>
    {/* 插件检查卡:设置 / 市场自 2026-09-20 住在这个独立窗口里,「运行引导」、手动启用、市场装完都在这里
        触发 —— 检查卡的 store 每个渲染进程一份,只挂在主窗 Root 里的话,这边点了什么都不会出现。 */}
    {(target.builtin === 'settings' || target.builtin === 'market') && <PluginOnboardingHost />}
    {/* 设置 › 设备的「通过地址连接」「自定义图标」走 askString:prompt store 每个渲染进程一份,浮窗得自己挂宿主 */}
    {target.builtin === 'settings' && <AskStringHost />}
  </div>
}
