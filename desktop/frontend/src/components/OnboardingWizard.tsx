/**
 * 桌面首次引导:
 * 欢迎 → 接入 AI → 外观 → 关于你 → 可选插件 → 认识你的 Agents 团队。网页 / 手机只有外观(账号跟着主机走;human/ 与卜算子设置只接受本机写)。
 * - 每屏自己管草稿;「继续」时调用那一屏挂上来的 commitRef(关于你写 human/MEMORY.md),写失败停在这一屏报错。
 *   开始 / 外观即点即生效;团队那一屏在「开始使用」时一起写。「跳过引导」不写当前这一屏,并记下「电脑历史没问到」,
 *   主页输入框下面之后再问一次(computerHistoryAskMark.ts;走完引导清掉)。
 * - 已走过的桌面用户只看升级，手动回看不再迁移主题。
 * - 换屏有动效(11-08):外壳 data-nav 记方向,新的一屏从前进方向滑进,旧的那屏留一个替身(useExitGhost)往反方向滑出;
 *   减少动态效果 / 只淡入淡出时由全局规则收成瞬间。引导开着时 html 挂 data-ob-open,把菜单层抬到引导上面(模型选择器的下拉 portal 到 body)。
 * - 手机 App(11-13,方案 docs/ToBeImproved/手机首次引导方案_2026-11-13,做法 A):手机入口登记了 phoneGuide 才走这条 ——
 *   先只画外壳底子(data-step="pending")等 host.prepare() 读名册(最多 2.5 秒),再按 phoneGuidePlan 定一次步骤序:
 *   在哪运行 → 外观(手机版:没有风格和预览)→ 想让它做哪些事;走过旧引导的只补新屏。做到哪一屏记在本机,App 被杀后接着来。
 *   系统返回 = 上一屏;第一屏上不接,交给 MobileRoot 收起 App。没登记(桌面、网页版、设备页)= 和以前一模一样,同步挂载。
 * 台架靠的名字:.ob-shell.ob-flow、data-step、data-mode、.ob-skip(「跳过引导」);手机引导多一个 data-phone(full / update)。
 */
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, CircleAlert, Loader2, RotateCcw } from 'lucide-react'
import { useI18n } from '../i18n'
import { useExitGhost } from '@lcl/engine'
import { useReducedMotionPref } from '../theme/motionTheme'
import { PRODUCT } from '../product'
import { APP_VERSION } from '../changelog'
import { ChangelogEntries } from '../views/ChangelogView'
import { HomeWallpaperArt } from '../views/homepageWallpaperArt'
import { LocaleToggle } from './LocaleToggle'
import { ErrorBoundary } from './ErrorBoundary'
import { needsFullGuide, stepOrder, updateOrder, type Step } from './onboardingFlow'
import { readTelemetry } from './OnboardingImprove'
import { StartScreen, ImproveRow, type SyncBase } from './onboarding/StartScreen'
import { ThemeScreen } from './onboarding/ThemeScreen'
import { YouScreen } from './onboarding/YouScreen'
import { TeamScreen } from './onboarding/TeamScreen'
import { openAgentsSpace } from '../views/agentProfileNav'
import { clearChAskOnFinish, markChAskSkipped } from './computerHistoryAskMark'
import { useApp } from '../stores/appStore'
import { connectionTarget } from '../services/engine/targets'
import { applyOnboardingSync, type SyncKind } from '../services/syncSetup'
import { createOnboardingTracker, onboardingMode } from './onboarding/onboardingTelemetry'
import { finishPhoneGuide, notePhoneGuideStep, phoneGuide, phoneGuidePlan, readPhoneGuideKeys, resumePhoneGuideAt,
  type PhoneGuideHost, type PhoneGuidePlan } from './onboarding/phoneGuide'
import { useMobileBackClose } from '../amadeus/lib/mobileBack'
import './onboardingMessages'
import './onboarding/messages'
import './onboarding/welcomeMessages'
import { Signature, WelcomeWash } from './onboarding/Signature'
import { Upgrade } from './onboarding/Upgrade'
import { initialGoals } from './onboarding/recommendations'
import type { Selection } from './onboarding/PluginScreen'
import { PluginPermissionNote } from './MarketLabels'
import { pluginRunsCode } from '../services/marketCollected'
import { hasAppearanceMarker, recordAppearance } from './onboarding/appearanceUpgrade'
import { useTheme } from '../stores/themeStore'
import '../views/homepage.css'
import './onboarding/onboarding3.css'
import './onboarding/welcome.css'

const Plugins = React.lazy(() => import('./onboarding/PluginScreen').then(m => ({ default: m.PluginScreen })))
const HomeChoice = React.lazy(() => import('../views/HomeWorkspace').then(m => ({ default: m.HomeChoice })))

export const likelyMainlandChina = (): boolean => {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''
    // forsion_region = 语言四级链里 IP 探测缓存下的国家码(i18n.tsx):兜住「国内用户跑英文系统 + 非中国时区」。
    return navigator.language.toLowerCase() === 'zh-cn' || /^Asia\/(Shanghai|Chongqing|Harbin|Urumqi)$/.test(tz)
      || localStorage.getItem('forsion_region') === 'CN'
  } catch { return false }
}
export const ONBOARDING_DISMISS_KEY = 'forsion_tangu_onboarding_done'
export const ONBOARDING_VERSION_KEY = 'forsion_tangu_onboarding_version'
export const SUB_PROVIDER_LABELS: Record<string, string> = { codex: 'Codex', xai: 'xAI · Grok' }

/** 每屏进来时现读主机连接(登录 / 加渠道之后 token 可能刚换过)。 */
const onboardingTarget = async () => {
  if (!window.tangu?.getConfig) throw new Error('Host unavailable')
  const c = await window.tangu.getConfig()
  return connectionTarget({ backendUrl: c.backendUrl, token: c.token, modelId: '' })
}
/** 桌面本机(有本机环境探测 envCheck 的宿主)才有开始 / 关于你 / 团队三屏。网页 / 手机 / Unit 页的垫片也有 getConfig,不能拿它判。 */
const onHost = (): boolean => !!PRODUCT.agentBackend && typeof window.tangu?.envCheck === 'function'
const readKey = (key: string): string | null => {
  try { return localStorage.getItem(key) } catch { return null }
}
const errText = (e: unknown): string => String((e as Error)?.message || e).replace(/^Error invoking remote method '[^']+': Error: /, '')
const FOOT_WIDTH: Partial<Record<Step, string>> = { start: 'mid', theme: 'mid', you: 'narrow', team: 'team' }
/** 等手机入口读名册最多这么久:读不到也要画出第一屏,不能让人对着空底子干等(名册没读到时「在哪运行」那屏自己说明并给重试)。 */
const PHONE_PREPARE_CAP_MS = 2500

interface WizardProps {
  themeLang: string; themeSkin: string; themeMode: 'light' | 'dark'; themeModePref: 'light' | 'dark' | 'system'; themeSeed: string
  onThemeChange: (lang: string, skin: string, pref: 'light' | 'dark' | 'system') => void
  onSeedChange: (hex: string) => void; onReconnect: () => void; onFinish: () => void
}
/** 手机引导这一次的安排(准备完定一次,之后不变)。mode 'none' = 照常走没登记时的步骤序。 */
type PhoneRun = PhoneGuidePlan & { host: PhoneGuideHost }

export const OnboardingWizard: React.FC<WizardProps> = (props) => {
  // 挂载时读一次:登记只在手机入口挂载前做,之后不会变;没登记就是原来那条路,同步画出第一屏(单测和桌面台架都靠它)。
  const [host] = useState(phoneGuide)
  return host ? <PhoneGate host={host} {...props} /> : <WizardFlow {...props} phone={null} />
}

/** 手机:先只画外壳底子,等 host.prepare()(最多 PHONE_PREPARE_CAP_MS)回来再定步骤序、画真引导。 */
function PhoneGate({ host, ...props }: WizardProps & { host: PhoneGuideHost }) {
  const [run, setRun] = useState<PhoneRun | null>(null)
  const reduceMotion = useReducedMotionPref()
  useEffect(() => {
    let live = true
    let settled = false
    const settle = (): void => {
      if (!live || settled) return
      settled = true
      clearTimeout(timer)
      // 本机记号读不出来 = 不知道这个人走没走过:不当成新人去走完整的手机引导,也不据此记手机引导的版本和主页建议 ——
      // 落回没登记时的步骤序(只有外观一屏)。正常走不到这里:记号读不了时 appStore 那边根本不会打开引导。
      const keys = readPhoneGuideKeys()
      setRun({ host, ...(keys ? phoneGuidePlan(keys, (s) => host.available(s)) : { mode: 'none' as const, order: [] }) })
    }
    const timer = setTimeout(settle, PHONE_PREPARE_CAP_MS)
    let ready: Promise<void>
    try { ready = Promise.resolve(host.prepare()) } catch { ready = Promise.resolve() }
    void ready.catch(() => {}).then(settle)
    return () => { live = false; clearTimeout(timer) }
  }, [host])
  if (run) return <WizardFlow {...props} phone={run} />
  return <div className="ob-shell ob-flow ob3" data-step="pending">
    <div className="ob3-paper" aria-hidden="true"><div className="hp-wallpaper-art"><HomeWallpaperArt preset="orbit" hour={12} minute={0} still={reduceMotion} /></div></div>
  </div>
}

function WizardFlow({ themeLang, themeSkin, themeMode, themeModePref, themeSeed, onThemeChange, onSeedChange, onReconnect, onFinish, phone }: WizardProps & { phone: PhoneRun | null }) {
  const { t } = useI18n()
  /** 手机引导这一趟(full / update);'none' 和没登记一样走下面原来的步骤序。 */
  const phoneRun = phone && phone.mode !== 'none' ? phone : null
  // 挂载时定死:结束时 store 会清掉标志,退场动效那半秒里不能变回完整版;步骤序也不能中途变。
  const finished = useRef(false)
  const [updateMode] = useState(() => useApp.getState().onboardingUpdate)
  /** 以前走过 / 跳过过引导(有完成记号):完整引导第一屏叫「欢迎回来」,电脑历史不替他预开。 */
  const [returning] = useState(() => readKey(ONBOARDING_DISMISS_KEY) !== null)
  const [desktop] = useState(() => !phone && onHost() && !!window.tangu?.appVersion)
  const [selection, setSelection] = useState<Selection>({ goals: [], picked: [] })
  const customized = useRef(false)
  const selectPlugins = useCallback((value: Selection) => { customized.current = true; setSelection(value) }, [])
  const [order] = useState<Step[]>(() => {
    if (phoneRun) return phoneRun.order
    if (desktop && updateMode) {
      return updateMode === 'replay' || !hasAppearanceMarker() ? ['intro', 'welcome'] : ['welcome']
    }
    const market = !!(window.tangu?.marketList && window.tangu.marketInstalled && window.tangu.marketInstall)
    const full = stepOrder({ host: onHost(), desktop, market })
    const seen = readKey(ONBOARDING_VERSION_KEY)
    return updateMode && !needsFullGuide(seen) ? updateOrder(full, seen) : full
  })
  /** 升级只看变化。后续版本继续使用更新日志。 */
  const brief = order.includes('welcome')
  useEffect(() => {
    if (!desktop || updateMode === 'replay' || (returning && !updateMode)) return
    const migrate = () => {
      const theme = useTheme.getState()
      if (!theme.themesVersion || finished.current) return
      try {
        if (recordAppearance(theme, updateMode && returning, window.localStorage)) theme.applyWelcomeLanguage()
      } catch { /* Storage access can be denied. */ }
    }
    migrate()
    if (!useTheme.getState().themesVersion) {
      const stop = useTheme.subscribe(state => {
        if (state.themesVersion) { stop(); migrate() }
      })
      return stop
    }
  }, [desktop, returning, updateMode])
  // 匿名遥测:每屏停留、往回跳、收尾方式,关掉时发一条(onboarding/onboardingTelemetry.ts)
  const [tele] = useState(() => createOnboardingTracker(onboardingMode({ brief, updateMode: !!updateMode, returning })))
  // 手机:App 被杀前做到哪一屏就从哪一屏接着来(前面那几屏算到过,进度点能点回去)
  const [startAt] = useState(() => phoneRun ? resumePhoneGuideAt(order) : 0)
  const [step, setStep] = useState<Step>(order[startAt])
  const [furthest, setFurthest] = useState(startAt)
  const idx = order.indexOf(step)
  const last = idx === order.length - 1
  const [saving, setSaving] = useState(false)
  const [screenBusy, setScreenBusy] = useState(false)
  const [saveError, setSaveError] = useState('')
  /** 返回 false = 留在这一屏、不报错(手机权限那屏刚过完系统框,要让人看到结果)。 */
  const commitRef = useRef<(() => Promise<void | boolean>) | null>(null)
  /** 这一屏换掉的主按钮文字(手机屏:「开启 2 项」「跳过」);换屏时在 go() 里清掉。 */
  const [screenLabel, setScreenLabel] = useState<string | null>(null)
  const mainRef = useRef<HTMLElement | null>(null)
  /** 上一次换屏的方向(第一屏没有,不动)。 */
  const [nav, setNav] = useState<'fwd' | 'back' | null>(null)
  useEffect(() => {
    const root = document.documentElement
    root.setAttribute('data-ob-open', '')
    return () => root.removeAttribute('data-ob-open')
  }, [])

  const [appVer, setAppVer] = useState('')
  useEffect(() => { void window.tangu?.appVersion?.().then((v) => setAppVer(v || '')).catch(() => {}) }, [])
  const version = appVer || APP_VERSION

  // 登录状态:开始那一屏会实时报上来;没有开始那屏(升级短引导)就自己读一次。团队屏的说明和模型行跟着它。
  const [signedIn, setSignedIn] = useState(false)
  useEffect(() => { void window.tangu?.authStatus?.().then((a) => setSignedIn(!!a?.loggedIn)).catch(() => {}) }, [])
  const [connected, setConnected] = useState(false)
  // 登录后的同步勾(10-20):真露出来过才在结束时按勾的开关,没看到不替用户开(留给首登卡片问)。
  // 11-08 用户定:标 Beta、缺省关。null = 还没读到现在的同步状态,开始那一屏读到后按现状种初值(开着的显示开,
  // 不然收尾时「没勾的关」会关掉用户自己开的);读不到就一直是 null,收尾不动同步。
  // Agents 那个勾在旧同步里是账号总闸;11-06 第四轮从界面拿掉(新同步里逐个选),初值照现状原样传回去,不替用户开也不替他关。
  const [syncPick, setSyncPick] = useState<Record<SyncKind, boolean> | null>(null)
  /** 读到的现状:收尾只把和它不一样的那几项交给 applyOnboardingSync(没露出来的智库那项不动)。 */
  const [syncBase, setSyncBase] = useState<SyncBase | null>(null)
  const onSyncSeed = useCallback((pick: Record<SyncKind, boolean>, base: SyncBase) => { setSyncPick(pick); setSyncBase(base) }, [])
  const syncSeen = useRef(false)
  const onSyncSeen = useCallback(() => { syncSeen.current = true }, [])
  /** 团队屏「在 Agents 里管理」:引导盖在最上面,点了先记下,引导关掉之后再去 Agents。 */
  const openAgents = useRef(false)
  // 升级短引导:登录了、还没看过「帮助改进」的告知 → 「更新了什么」那屏底下补一行(挂载时读一次定死,看过之后不收起)
  const [improveNotice, setImproveNotice] = useState(false)
  useEffect(() => {
    if (!brief) return
    let live = true
    void readTelemetry().then((v) => { if (live && v && !v.noticeSeen) setImproveNotice(true) })
    return () => { live = false }
  }, [brief])

  // 换屏:清掉上一屏的错误,焦点落在这一屏的标题上(读屏器从标题读起)
  useEffect(() => {
    tele.enter(step, order.indexOf(step))
    if (phoneRun) notePhoneGuideStep(step)
    setSaveError('')
    const id = requestAnimationFrame(() => {
      mainRef.current?.querySelector<HTMLElement>('[data-ob-title]')?.focus({ preventScroll: true })
      mainRef.current?.scrollTo?.({ top: 0 })
    })
    return () => cancelAnimationFrame(id)
  }, [step])

  // 结束只走一次:退场动效那半秒里引导还挂着,再按一次回车 / 再点一次按钮不能重复收尾。
  /** @param skipped 「跳过引导」(或最后一屏崩了点跳过):团队屏没写,电脑历史没问到 → 主页之后再问一次。
   *  @param viaError 最后一屏崩了点的跳过:匿名遥测记 error-skip,不记成「跳过引导」。 */
  const close = (skipped: boolean, viaError = false): void => {
    if (finished.current) return
    finished.current = true
    const pick = signedIn && syncSeen.current ? syncPick : null
    tele.finish(skipped && !viaError ? 'skip' : 'finish', { signedIn, sync: pick, addedAgent: openAgents.current })
    if (order.includes('team')) {
      if (skipped) markChAskSkipped(); else clearChAskOnFinish()
    }
    if (updateMode !== 'replay' && !(desktop && returning && !updateMode)) {
      try {
        localStorage.setItem(ONBOARDING_DISMISS_KEY, '1')
        localStorage.setItem(ONBOARDING_VERSION_KEY, version)
      } catch { /* 隐私窗口里可能写不了 */ }
    }
    // 手机:记下看过这一版手机引导、清掉「做到哪」;走的是完整引导才让主页出那四条建议(老用户补看不出)
    if (phoneRun) finishPhoneGuide(phoneRun.mode === 'full')
    // 后台去开,不挡收尾。不跳蓬洲云「同步」页(11-08):云端已有数据要用户定的,回主页由首登卡片带着数字问
    if (pick && syncBase && window.remoteSync) {
      // 封着的那项(暂不同步)勾是锁住的,不交出去:applyOnboardingSync 对它本来也什么都不写
      const kinds = (['notes', 'plugins'] as const).filter((k) => (k !== 'notes' || syncBase.notesShown) && !(k === 'plugins' && syncBase.sealed?.plugins) && pick[k] !== syncBase[k])
      void applyOnboardingSync(pick, kinds)
    }
    onFinish()
    if (openAgents.current) setTimeout(() => openAgentsSpace(), 0)
  }
  /** 写这一屏挂上来的选择;没写上就停在这一屏。 */
  const committing = useRef(false)
  const commit = async (): Promise<boolean> => {
    if (committing.current) return false
    const run = commitRef.current
    if (!run) return true
    committing.current = true
    setSaving(true); setSaveError('')
    try { return (await run()) !== false } catch (e) {
      setSaveError(t('ob3.saveFail', { error: errText(e) }))
      return false
    } finally { committing.current = false; setSaving(false) }
  }
  const go = (next: number): void => {
    if (next < 0 || next >= order.length) return
    setFurthest((f) => Math.max(f, next))
    setNav(next > idx ? 'fwd' : 'back')
    // 和换屏同一批清掉:新一屏自己的挂载效果先于外壳的效果跑,放到换屏效果里清会把它刚设的字冲掉
    setScreenLabel(null)
    setStep(order[next])
  }
  const forward = async (): Promise<void> => {
    if (saving || finished.current) return
    if (!(await commit())) return
    if (last) close(false); else go(idx + 1)
  }
  /** 点进度点跳回到过的屏:往前跳时先存当前这一屏,和点「继续」一样。 */
  const needsInstall = step === 'plugins' && selection.picked.length > 0
  const jump = async (target: number): Promise<void> => {
    if (saving || finished.current || target === idx || target > furthest) return
    if (target > idx && (needsInstall || !(await commit()))) return
    go(target)
  }
  const locked = saving || screenBusy

  // 手机系统返回 = 上一屏。第一屏上不接(交给 MobileRoot 收起 App);锁着时接住但不动,免得落到下面去收起 App。
  // 返回永远不关引导:退出只走「跳过引导」,那条会记完成记号。
  useMobileBackClose(!!phone && idx > 0, () => { if (!finished.current && !locked) go(idx - 1) })

  // 回车 = 右下角的主按钮。焦点在输入框、按钮、开关这类自己要吃回车的控件上,或有弹窗开着时不接。
  const primaryRef = useRef({ run: forward, disabled: locked })
  primaryRef.current = { run: forward, disabled: locked || needsInstall }
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Enter' || event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
      const target = event.target as Element | null
      if (target?.closest?.('button, a, input, select, textarea, summary, dialog, [role="dialog"], [role="radio"], [role="switch"], [contenteditable="true"]')) return
      // 「从其他 AI 搬过来」的审阅单是 div[role=dialog][aria-modal]:开着时焦点落在遮罩上回车,不能在它背后「继续」并写 MEMORY.md
      if (finished.current || document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]') || primaryRef.current.disabled) return
      event.preventDefault()
      void primaryRef.current.run()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const onConnected = useCallback((v: boolean) => setConnected(v), [])
  const onSignedIn = useCallback((v: boolean) => setSignedIn(v), [])
  const onBusyChange = useCallback((v: boolean) => setScreenBusy(v), [])
  const onOpenAgents = useCallback((v: boolean) => { openAgents.current = v }, [])

  const primaryLabel = step === 'intro' && brief ? t('guide.explore') : screenLabel ?? (last
    ? t(brief ? (order.length === 1 ? 'onboarding.update.continue' : 'onboarding.update.finish') : 'ob3.getStarted')
    : step === 'start' && !connected ? t('ob3.skipConnect') : t('ob3.next'))
  const hint = step === 'plugins' ? t('guide.optional') : step === 'start' ? t('ob3.changeLater') : step === 'theme' ? t('ob3.theme.fontHint')
    : step === 'you' ? t('ob3.you.skipHint') : step === 'team' ? t('ob3.team.skipHint') : ''
  const reduceMotion = useReducedMotionPref()

  const screen = (): React.ReactNode => {
    switch (step) {
      case 'intro': return <div className="ob-welcome">
        <h1 tabIndex={-1} data-ob-title="">{t(brief || returning ? 'guide.back' : 'guide.hello')}</h1>
        <Signature animate />
        <span>{version}</span>
      </div>
      case 'plugins': return <React.Suspense fallback={<span>{t('guide.loading')}</span>}>
        <Plugins value={selection} change={selectPlugins} version={version} commitRef={commitRef} setLabel={setScreenLabel} locked={locked} />
      </React.Suspense>
      case 'welcome': return desktop && order.includes('intro') ? <Upgrade version={version} notice={improveNotice && signedIn && <section className="ob3-card"><ImproveRow signedIn={signedIn} /></section>}>
        <section className="ob3-card ob3-update changelog"><ChangelogEntries /></section>
      </Upgrade> : <div className="ob3-col narrow">
        <div className="ob3-head"><div className="ob3-brand" aria-hidden="true">Forsion is All You Need</div>
          <h1 tabIndex={-1} data-ob-title="">{t('onboarding.update.title', { version })}</h1>
          <p>{t(last ? 'onboarding.update.description' : 'onboarding.update.descriptionNew')}</p></div>
        <section className="ob3-card ob3-update changelog"><ChangelogEntries /></section>
        {improveNotice && signedIn && <section className="ob3-card"><ImproveRow signedIn={signedIn} /></section>}
      </div>
      case 'start': return <StartScreen welcomed={desktop} resolveTarget={onboardingTarget} returning={returning} syncPick={syncPick} syncBase={syncBase} onSyncPick={setSyncPick} onSyncSeed={onSyncSeed} onSyncSeen={onSyncSeen}
        onConnected={onConnected} onSignedIn={onSignedIn} onReconnect={onReconnect} onBusyChange={onBusyChange} />
      case 'theme': return <ThemeScreen homeChoice={desktop && <React.Suspense fallback={null}><HomeChoice commitRef={commitRef} /></React.Suspense>} themeLang={themeLang} themeSkin={themeSkin} themeMode={themeMode} themeModePref={themeModePref} themeSeed={themeSeed}
        onThemeChange={onThemeChange} onSeedChange={onSeedChange} variant={phoneRun ? 'phone' : undefined} />
      case 'you': return <YouScreen onWorks={works => {
        if (!customized.current) setSelection({ goals: initialGoals(works), picked: [] })
      }} resolveTarget={onboardingTarget} commitRef={commitRef as React.MutableRefObject<(() => Promise<void>) | null>} />
      case 'team': return <TeamScreen resolveTarget={onboardingTarget} commitRef={commitRef as React.MutableRefObject<(() => Promise<void>) | null>} signedIn={signedIn} fresh={!returning && !brief}
        onOpenAgents={onOpenAgents} onBusyChange={onBusyChange} />
      case 'where': case 'perms': {
        // 手机特有的两屏由手机入口登记进来(共用代码不 import mobile/src);步骤序里有它们就一定登记过
        const Screen = phone?.host.screens[step]
        return Screen ? <Screen commitRef={commitRef} setPrimaryLabel={setScreenLabel} onBusyChange={onBusyChange} /> : null
      }
    }
  }

  const progress = desktop ? order.slice(1) : order
  return <div className="ob-shell ob-flow ob3" data-desktop={desktop || undefined} data-step={step} data-mode={brief ? 'update' : 'full'} data-nav={nav || undefined} data-phone={phoneRun?.mode}>
    {desktop ? <WelcomeWash /> :
      <div className="ob3-paper" aria-hidden="true"><div className="hp-wallpaper-art"><HomeWallpaperArt preset="orbit" hour={12} minute={0} still={reduceMotion} /></div></div>}
    <header className="ob3-top">
      {progress.length > 1 && step !== 'intro' ? <nav className="ob3-dots" aria-label={t('ob3.progress', { n: progress.indexOf(step) + 1, total: progress.length })}>
        {progress.map((s, i) => <button key={s} type="button" className={s === step ? 'on' : order.indexOf(s) <= furthest ? 'done' : ''}
          aria-label={t('ob3.progress', { n: i + 1, total: progress.length })} aria-current={s === step ? 'step' : undefined}
          disabled={locked || (needsInstall && order.indexOf(s) > idx) || s === step || order.indexOf(s) > furthest} onClick={() => void jump(order.indexOf(s))} />)}
      </nav> : <span />}
      <div className="ob3-top-r"><LocaleToggle compact />
        {order.length > 1 && <button type="button" className="ob-skip" disabled={locked} onClick={() => close(true)}>{t('onboarding.nav.skip')}</button>}</div>
    </header>
    <StepPane key={step} mainRef={mainRef}>
      {/* 每屏各自兜底:某一屏渲染出错只换掉这一块,顶栏和底栏照常(走查续六 6.19) */}
      <ErrorBoundary fallback={(error, retry) => <StepErrorCard step={step} error={error} onRetry={retry}
        onSkip={() => { tele.errorSkipped(); commitRef.current = null; if (last) close(true, true); else go(idx + 1) }} />}>
        {screen()}
      </ErrorBoundary>
    </StepPane>
    <footer className="ob3-foot">
      {/* the permission line sits right above Install, not below the scrolling catalog */}
      {step === 'plugins' && selection.picked.some((p) => pluginRunsCode(p)) && <div className={`ob3-foot-in ob3-foot-note ${(phoneRun ? undefined : FOOT_WIDTH[step]) || 'narrow'}`}><PluginPermissionNote id="guide-picked" /></div>}
      <div className={`ob3-foot-in ${(phoneRun ? undefined : FOOT_WIDTH[step]) || 'narrow'}`}>
        <button type="button" className="ob3-back" disabled={idx === 0 || locked} onClick={() => go(idx - 1)}><ArrowLeft size={14} aria-hidden="true" />{t('onboarding.nav.prev')}</button>
        <span className="ob3-foot-hint">{saveError ? <span className="ob3-error" role="alert">{saveError}</span> : hint}</span>
        <button type="button" className="btn primary" data-ob-primary="" disabled={locked} onClick={() => void forward()}>
          {primaryLabel}{saving ? <Loader2 size={15} className="spin" aria-hidden="true" /> : <ArrowRight size={15} aria-hidden="true" />}
        </button>
      </div>
    </footer>
  </div>
}

/** 每屏一块(换屏 = 换 key 整块重挂):卸下时留一个替身做退场,样式在 onboarding3.css「换屏」。 */
function StepPane({ mainRef, children }: { mainRef: React.MutableRefObject<HTMLElement | null>; children: React.ReactNode }) {
  const ref = useRef<HTMLElement | null>(null)
  useExitGhost(ref)
  return <main className="ob3-main" ref={(el) => { ref.current = el; mainRef.current = el }}>{children}</main>
}

/** 某一屏崩了时的错误卡:「重试」重新挂载这一屏;「跳过这一步」= 去下一屏、不保存这一屏。堆栈收进「错误详情」。 */
function StepErrorCard({ step, error, onRetry, onSkip }: { step: Step; error: Error; onRetry: () => void; onSkip: () => void }) {
  const { t } = useI18n()
  return <div className="ob-step-error ob3-card" role="alert" data-step-error={step}>
    <strong><CircleAlert size={16} />{t('onboarding.stepError.title')}</strong>
    <p>{t('onboarding.stepError.body')}</p>
    <div className="ob-step-error-actions">
      <button type="button" className="btn sm" onClick={onRetry}><RotateCcw size={13} />{t('onboarding.stepError.retry')}</button>
      <button type="button" className="btn ghost sm" onClick={onSkip}>{t('onboarding.stepError.skip')}</button>
    </div>
    <details><summary>{t('onboarding.stepError.details')}</summary><pre>{`${error.message}\n\n${error.stack || ''}`.trim()}</pre></details>
  </div>
}
