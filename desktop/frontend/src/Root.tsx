import { useSpaceAmbient } from './theme/spaceAmbient'
import { amadeusAvailable } from './features/runtime'
/** App 根:启动副作用(连接/轮询/更新)+ 主题桥接给纯引擎 Shell + 设置/引导/更新横幅浮层。 */
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { Shell, UI_MODE, setActiveSpace, useSpaceStore, useWorkspace } from '@lcl/engine'
import { useApp } from './stores/appStore'
import { useTheme, useVisualTheme } from './stores/themeStore'
import { getLanguage } from './theme/registry'
import { useBootstrap } from './stores/bootstrap'
import { buildDefaultLayout } from './bootstrapEngine'
import { TopBar } from './views/TopBar'
import { StartupHold } from './components/StartupHold'
import { SettingsModal } from './components/SettingsModal'
import { sendTestNotification } from './components/NotificationsTab'
import { AmadeusOverlays } from './amadeusOverlays'
import { QuickFind } from './quickFind'
import { FindBar } from './findInPage'
import { MarketModal } from './components/MarketModal'
import { revealHere } from './services/marketContent'
import { PluginOnboardingHost } from './components/PluginOnboardingModal'
import { OnboardingWizard } from './components/OnboardingWizard'
import { FeedbackModal, draftInMainChat, requestFeedbackClose } from './components/FeedbackModal'
import { AchievementsModal } from './achievements/AchievementsModal'
import { AchievementToast } from './achievements/AchievementToast'
import { useAchievementsShown } from './achievementsEntry'
import { debugFireToast } from './achievements/store'
import { forgetUserSpace, pluginOfSpace, useStartupHold } from './userSpaces'
import { whenWorkspaceReady } from './deepLinkInstall'
import { NotificationHost } from './components/NotificationHost'
import { SandboxChrome } from './sandbox/SandboxChrome'
import { WhatsNewHost } from './components/WhatsNewDialog'
import { DesktopWidgetHost } from './components/DesktopWidgetHost'
import { SyncSetupHost } from './components/SyncSetupCard'
import { SyncQuitCard } from './components/SyncQuitCard'
import { UnitOpening } from './components/UnitOpening'
import { TermsUpdateHost } from './components/TermsUpdateDialog'
import { setPopupsBlocked } from './stores/popupQueue'
import { DesktopStatusBar, installStatusBarItems } from './statusbar/items'
import { UnitRemoteSurface, runUnitRoutePayload } from './components/UnitSwitcher'
import { installNotificationWiring } from './stores/notificationWiring'
import { useShallow } from 'zustand/react/shallow'
import { installFileDropGuard } from './fileDropGuard'
import { syncDevCommands } from './devCommands'
import { adoptDraftHandoff, openAgentProfile, openHumanProfile } from './views/agentProfileNav'
import { openSolo } from './sessionNav'
import { listSkills } from './services/backendService'
import { FloatingPanelFrame } from './components/FloatingPanelFrame'
import { FloatingViewSurface } from './components/FloatingViewSurface'
import { closeWebFloatingPanel, getWebFloatingPanel, subscribeWebFloatingPanel } from './pluginPanelSeam'
import { homeTarget } from './services/engine/targets'
import { readTanguShell, TanguBtwHost } from './amadeus/plugins/tanguSeam'
import { openAsideSpace } from './businessPlace'

const PREVIEW_SIZES: Array<[number, string]> = [[390, 'iPhone'], [414, 'Max'], [768, 'iPad']]
/** 桌面/web 移动预览「手机框」:套在整个 app 外(引擎壳 + 设置/商店/成就等 fixed 浮层),
 *  靠 .sc-device 的 transform 包含块把框内所有 fixed 后代收进设备框,二级界面不再撑满桌面窗口。
 *  非 mobile 预览态直接透传 children(桌面路径零改);真机走 MobileRoot 不经此处。 */
function MobilePreviewFrame({ children }: { children: ReactNode }) {
  const [w, setW] = useState(390)
  if (UI_MODE !== 'mobile') return <>{children}</>
  // 视口本身就是手机尺寸(真手机浏览器访问 web / 极窄窗口)→ 全屏裸壳,预览框只服务宽屏桌面预览。
  // 挂载时一次判定(UI_MODE 同为 reload 制,行为一致)。
  if (window.innerWidth <= 820) return <>{children}</>
  return (
    <div className="sc-frame">
      <div className="sc-bar">
        {PREVIEW_SIZES.map(([px, name]) => (
          <button key={px} className={`sc-size${w === px ? ' on' : ''}`} onClick={() => setW(px)}>{name} · {px}</button>
        ))}
      </div>
      <div className="sc-device" style={{ width: w }}>{children}</div>
    </div>
  )
}

// 取色需要随每次切换重选内容区，工作台本身只需跟随实际生效的外观。
function SpaceAmbient() {
  useSpaceAmbient()
  return null
}

export function Root() {
  useEffect(()=>{
    if (!window.tangu?.platform || !window.tangu.backendStatus) return
    let active=true
    let stop:(()=>void)|undefined
    void import('./views/homeWidgetPublisher').then(m=>{if(active)stop=m.installPublisher()})
    return ()=>{active=false;stop?.()}
  },[])
  useBootstrap()
  useEffect(() => installFileDropGuard(), []) // 全局 OS 文件拖放守卫:未被任何视图接手的拖放不再把 SPA 导航冲掉
  useEffect(() => { installStatusBarItems(); installNotificationWiring() }, []) // 状态栏内置项 + 通知事件接线(幂等)
  const held = useStartupHold((s) => s.held)
  useEffect(() => window.tangu?.onMainAction?.(function run(action, payload) {
    // 工作区还没挂上:切 Space、开视图都落不下去。等它挂上再做,点名的去处才不会被启动落点盖掉
    if (useStartupHold.getState().held) { void whenWorkspaceReady().then(() => run(action, payload)); return }
    if (action === 'onboarding') useApp.getState().setOnboarding(true)
    // 设置浮窗里拨了开发者选项的 ⌘K 开关:命令注册表每个渲染进程各一份,得由主窗自己重算。
    if (action === 'dev-commands') syncDevCommands()
    // 设置浮窗里点「发送测试通知」:通知卡只有主窗渲染,由主窗来弹才是真预览。
    if (action === 'test-notification') sendTestNotification()
    // 以下同理:浮窗 = 独立渲染进程 + 独立 store,作用在工作台上的动作由主窗自己做(09-21)。
    if (action === 'reset-layout') useWorkspace.getState().resetLayout({ undoable: true })
    if (action === 'achievement-toast') debugFireToast()
    if (action === 'space-removed' && payload) forgetUserSpace(payload)
    if (action === 'chat-draft' && payload) draftInMainChat(payload)
    // 旁聊浮窗「引用到对话」:回答挂成主窗输入框的引用,不动草稿
    if (action === 'chat-quote' && payload) readTanguShell()?.quoteInMainChat(payload)
    if (action === 'agents-changed') {
      void useApp.getState().refreshAgents()
      window.dispatchEvent(new Event('forsion:agents-changed'))
    }
    // 浮窗里导入了会话(插件 ctx.tangu.importSessions,2026-11-16):主窗的会话列表各握一份,由主窗自己重拉
    if (action === 'sessions-changed') { const s = useApp.getState(); if (s.cfg) void s.refreshSessions(s.cfg).catch(() => {}) }
    if (action === 'skills-changed') {
      void listSkills(homeTarget()).then((skillsList) => useApp.setState({ skillsList })).catch(() => {})
      window.dispatchEvent(new Event('forsion:skills-changed'))
    }
    if (action === 'open-agents') openAgentProfile(useApp.getState().defaultAgentSlug || '')
    if (action === 'open-agent' && payload && /^[a-z0-9][a-z0-9-]{0,63}$/.test(payload)) { adoptDraftHandoff(payload); openAgentProfile(payload) }
    // Agent 资料浮动面板里点「发消息」:私聊在主窗开
    if (action === 'open-agent-solo' && payload && /^[a-z0-9][a-z0-9-]{0,63}$/.test(payload)) openSolo('agent', payload)
    // 设置 › 记忆 的三行「管理」(浮窗里点的,工作台在主窗)
    if (action === 'open-me') openHumanProfile({ at: Date.now(), section: 'portrait' })
    if (action === 'open-muse-super') openAgentProfile('muse','super')
    if (action === 'open-agent-memory') openAgentProfile(useApp.getState().defaultAgentSlug || '', 'memory')
    if (action === 'open-project-memory' && payload) readTanguShell()?.openProjectMemory?.(payload)
    // 设置 › 设备(浮窗)里选了去处:远程面 / vaultSide 在主窗,由主窗执行。
    if (action === 'unit-route' && payload) runUnitRoutePayload(payload)
    // 设置浮窗里「在蓬洲云中查看」:切到那个 Space(只认已注册的;选中哪个库由 Extend 自己接,见 RemoteSyncSection)
    if (action === 'open-studio-item' && payload) void import('./views/tanguPageNav').then(m => m.openStudioItem(payload))
    if (action === 'open-space' && payload) {
      if (useSpaceStore.getState().spaces.some((x) => x.id === payload)) setActiveSpace(payload)
      else openAsideSpace(payload)
    }
    // 商店浮窗里放好内容拓展后「在文件树里看看」(C7):切到有笔记树的 Space,定位那个文件夹
    if (action === 'reveal-in-tree' && payload) revealHere(payload)
    // 设置浮窗「自动化」组(插件附带自动化第 2 步):开规则 / 要审阅的模板草稿都在主窗的自动化页落地
    if ((action === 'open-automation-rule' || action === 'open-automation-template') && payload) void import('./views/automation/pluginTemplates').then(m => m.handleTemplateMainAction(action, payload))
    if (action === 'open-automation-market' && payload) void import('./views/automation/marketAutomation').then(m => m.handleMarketMainAction(payload))
    // 插件沙箱「在我的 Forsion 打开」(沙箱窗口回执卡 / 对话卡,11-28):切到插件自己的 Space,没有 Space(或点名要设置)就开它的设置页
    if (action === 'open-plugin' && payload) {
      let req: { id?: unknown; settings?: unknown } = {}
      try { req = JSON.parse(payload) } catch { /* 坏的不理 */ }
      const id = typeof req.id === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(req.id) ? req.id : ''
      const space = id && req.settings !== true ? useSpaceStore.getState().spaces.find((x) => pluginOfSpace(x.id) === id) : undefined
      if (space) setActiveSpace(space.id)
      else if (id) useApp.getState().openSettings(`fplugin:${id}`)
    }
    // 插件浮窗(活动面板「去完成」)点的链接:deep link 只在主窗落地,经同一道解析和白名单
    if (action === 'open-link' && payload) {
      void Promise.all([import('./deepLinkPlan'), import('./deepLinkInstall')]).then(([{ parseDeepLink }, { resolveDeepLink }]) => {
        const intent = parseDeepLink(payload)
        return intent ? resolveDeepLink(intent) : false
      }).catch(() => {})
    }
  }), [])
  const theme = useTheme()
  const visualTheme = useVisualTheme()
  const a = useApp(useShallow((s) => ({
    // 只有设置和反馈要显示当前会话。面板关闭时，切会话无需重绘整个工作台。
    activeSession: s.settingsOpen || s.feedbackOpen
      ? s.sessions.find(row => row.id === s.activeId) ?? s.archivedSessions.find(row => row.id === s.activeId) ?? null
      : null,
    settingsOpen: s.settingsOpen,
    settingsTab: s.settingsTab,
    settingsSkillKey: s.settingsSkillKey,
    settingsNonce: s.settingsNonce,
    onboarding: s.onboarding,
    feedbackOpen: s.feedbackOpen,
    marketOpen: s.marketOpen,
    marketTarget: s.marketTarget,
    closeMarket: s.closeMarket,
    achievementsOpen: s.achievementsOpen,
    cfg: s.cfg,
    tr: s.tr,
    openSettings: s.openSettings,
    closeSettings: s.closeSettings,
    patchConfig: s.patchConfig,
    connect: s.connect,
    setOnboarding: s.setOnboarding,
    closeFeedback: s.closeFeedback,
  })))
  const pluginFloating = useSyncExternalStore(subscribeWebFloatingPanel, getWebFloatingPanel, getWebFloatingPanel)

  // 引导结束 → 主界面入场动画(一次性):onboarding true→false 时给外壳挂 .main-enter,放完即移除。
  const [revealMain, setRevealMain] = useState(false)
  const prevOnboarding = useRef(a.onboarding)
  useEffect(() => {
    const was = prevOnboarding.current
    prevOnboarding.current = a.onboarding
    if (was && !a.onboarding) {
      setRevealMain(true)
      const id = setTimeout(() => setRevealMain(false), 650)
      return () => clearTimeout(id)
    }
  }, [a.onboarding])
  // 全屏引导开着时,自己弹出来的弹窗(协议更新 / What's new / 插件公告)先排着,引导结束再按顺序出
  useEffect(() => setPopupsBlocked(!!a.onboarding), [a.onboarding])

  // 只有首启引导仍是全屏任务空间。设置/市场/成就/反馈改为 Floating Panel 后主工作台保持可见。
  const achievementsShown = useAchievementsShown() // 成就入口缺省隐藏(开发者选项),解锁 toast 跟着它
  const overlayOpen = a.settingsOpen || a.marketOpen || a.achievementsOpen || a.feedbackOpen || !!pluginFloating || a.onboarding

  return (
    <MobilePreviewFrame>
      <div
        className={`shell-host${revealMain ? ' main-enter' : ''}`}
        style={a.onboarding ? { visibility: 'hidden' } : undefined}
      >
        {held ? <StartupHold /> : <Shell dark={visualTheme.mode === 'dark'} soft={!!getLanguage(visualTheme.lang)?.manifest.panelGap} buildDefault={buildDefaultLayout} header={<TopBar />} footer={<DesktopStatusBar />} />}
      </div>

      {/* Amadeus 全局浮层(快速切换等):须在 shell-host 之后(拖窗区 DOM 顺序,同下)。 */}
      {amadeusAvailable() && <AmadeusOverlays />}
      {/* 设备远程面(Forsion Unit「整个主区切过去」):portal 进 .shell-work,未连过设备时渲染 null。
          web 复用本 Root 也带着它 —— 没有 units 桥就永远不激活,零可见影响。 */}
      <UnitRemoteSurface />
      <QuickFind />
      {/* 页内查找浮条(mod+f)。挂在这里而不是编辑器里 —— 它服务所有 View。 */}
      <FindBar />


      {/* 更新提示已改为检测到新版自动弹出「更新」标签页(见 stores/bootstrap.ts),不再用顶部横幅。 */}

      <AnimatePresence>
        {a.settingsOpen && (
        <FloatingPanelFrame key="settings" title={a.tr('settings.title')} onClose={() => a.closeSettings()}>
          <SettingsModal
            key={a.settingsNonce}
            open
            initialTab={a.settingsTab ?? undefined}
            initialSkillKey={a.settingsSkillKey ?? undefined}
            cfg={a.cfg}
            activeSession={a.activeSession}
            themeLang={theme.lang}
            themeSkin={theme.skin}
            themeMode={theme.mode}
            themeModePref={theme.modePref}
            flatOn={theme.flat}
            glassOn={theme.glass}

            themeSeed={theme.seed}
            onClose={() => a.closeSettings()}
            onConfigChange={a.patchConfig}
            onThemeChange={(lang, skin, mode) => theme.setTheme(lang, skin, theme.bg, mode)}
            onFlatChange={theme.setFlat}
            onGlassChange={(on) => theme.setGlass(on)}

            onSeedChange={(hex) => theme.setSeedValue(hex)}
            onReloadThemes={() => theme.reloadThemes()}
            onReconnect={(patch) => void a.connect({ ...a.cfg, ...(patch || {}) })}
            onRelaunchOnboarding={() => {
              a.closeSettings()
              a.setOnboarding(true)
            }}
          />
        </FloatingPanelFrame>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {a.onboarding && (
          <motion.div
            key="onboarding"
            style={{ position: 'fixed', inset: 0, zIndex: 60, background: 'var(--bg)' }}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, scale: 1.06 }}
            transition={{ duration: 0.45, ease: [0.2, 0.8, 0.2, 1] }}
          >
          <OnboardingWizard
            themeLang={theme.lang}
            themeSkin={theme.skin}
            themeMode={theme.mode}
            themeModePref={theme.modePref}
            themeSeed={theme.seed}
            // 与设置页同一根语义:onThemeChange 只动主题色轴,背景色轴原样保留 ——
            // 引导里的背景色一排直接读写 themeStore.setBg,不经这条 props 链(2026-08-30 起两轴都露出)。
            onThemeChange={(lang, skin, mode) => theme.setTheme(lang, skin, theme.bg, mode)}
            onSeedChange={(hex) => theme.setSeedValue(hex)}
            onReconnect={() => {
              void window.tangu?.getConfig().then((c) => {
                const eff = { backendUrl: c.backendUrl, token: c.token, modelId: c.modelId, imageModelId: c.imageModelId }
                useApp.setState({ cfg: eff, desktopMode: 'managed' })
                void useApp.getState().connect(eff)
              })
            }}
            onFinish={() => {
              a.setOnboarding(false)
              void window.tangu?.getConfig().then((c) => {
                const eff = {
                  backendUrl: c.backendUrl, token: c.token, modelId: c.modelId, imageModelId: c.imageModelId,
                  ...(window.tangu?.modelConfigOnly ? { visionModelId: c.visionModelId } : {}),
                }
                useApp.setState({ cfg: eff, homeDir: c.homeDir, defaultWsDir: c.defaultWorkspaceDir || '' })
                void useApp.getState().connect(eff)
              })
            }}
          />
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {a.marketOpen && (
        <FloatingPanelFrame key="market" title={a.tr('market.title')} onClose={() => a.closeMarket()}>
          <MarketModal key={a.marketTarget?.nonce} initialQuery={a.marketTarget?.q} initialItemId={a.marketTarget?.itemId} initialDetailTab={a.marketTarget?.detailTab} initialTab={a.marketTarget?.tab} initialStoreView={a.marketTarget?.storeView} onClose={() => a.closeMarket()} />
        </FloatingPanelFrame>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {a.achievementsOpen && (
        <FloatingPanelFrame key="achievements" title={a.tr('achievements.title')} onClose={() => useApp.getState().closeAchievements()}>
          <AchievementsModal onClose={() => useApp.getState().closeAchievements()} />
        </FloatingPanelFrame>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {a.feedbackOpen && <FloatingPanelFrame key="feedback" compact title={a.tr('feedback.title')} onClose={requestFeedbackClose}>
          <FeedbackModal surface="panel" cfg={a.cfg} activeSession={a.activeSession} onClose={() => a.closeFeedback()} />
        </FloatingPanelFrame>}
      </AnimatePresence>

      {/* 旁聊(/btw)在 Web 上的居中窄浮层;桌面走原生 Floating Panel,这里恒为空 */}
      <TanguBtwHost />

      <WhatsNewHost />
      {/* macOS 系统桌面小组件:今日待办快照(组件自己判平台 / 主窗) */}
      <DesktopWidgetHost />
      <TermsUpdateHost />

      {/* 首登同步卡片:只在桌面主窗(要本地库远程同步);手机 / 网页没有,组件自己判 */}
      <SyncSetupHost />
      {/* 退出卡(智库同步第 2 步 5C):主进程退出门禁问到时才出;旧主进程没有 quitGate 就不挂 */}
      <SyncQuitCard />
      {/* 从头像切到「个人」或组织、对方还没准备好时;没有本机 Unit 的端上恒为空 */}
      <UnitOpening />

      <AnimatePresence>
        {pluginFloating?.view && <FloatingPanelFrame key={pluginFloating.id} title={pluginFloating.title} onClose={closeWebFloatingPanel}>
          <FloatingViewSurface target={pluginFloating.view} onUnavailable={closeWebFloatingPanel} />
        </FloatingPanelFrame>}
      </AnimatePresence>

      {/* 全屏二级界面是单任务空间:插件引导、成就延后到回到主应用后再出现(通知见下)。 */}
      {!overlayOpen && <PluginOnboardingHost />}

      {!overlayOpen && achievementsShown && <AchievementToast onOpen={() => useApp.getState().openAchievements()} />}

      {/* 通知只在首启引导(仍是全屏)时让位:设置 / 市场 / 成就 / 反馈在 web 上是居中浮层、主工作台可见,
          卡片(z 100)压在浮层(z 55)上正常弹 —— 否则浮层开着时「发送测试通知」等于没按(Codex 评审 P1)。
          web 只有一个渲染进程,不存在与别的窗口重复;面板自己的操作结果照旧走面板提示条(panelToast)。 */}
      {!a.onboarding && <NotificationHost />}
      {window.tangu?.sandbox && !window.tangu.sandbox.self.stage && <SandboxChrome />}
      <SpaceAmbient />
    </MobilePreviewFrame>
  )
}
