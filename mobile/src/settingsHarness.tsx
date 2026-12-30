/**
 * Dev-only 移动设置视觉台架:
 *   PORT=5284 npm run dev → /settings-harness.html (加 ?dark 看暗色，?desktop 看桌面设置侧栏，
 *   ?onboarding 看首启引导——台架 window.tangu 无 envCheck，走的正是 web/移动端的收缩步骤序)
 *   ?phone 看「高级 → 测试性功能」里的手机操控设置行(真机才注册;台架给 PhoneControl 挂假 web 实现)
 *   ?phone=missing|signature_mismatch|disabled|proto_mismatch|ready 预置 T2 伴随包状态(&sdk=31 看受限设置引导)
 *   ?tab=notifications 直达某一页(SettingsModal 的 initialTab,手机上也直达二级页)
 *   ?pg=wizard|panel|welcome 看手机首次引导的真组件(假原生能力,参数见 mountPhoneGuideHarness;scripts/phone-guide.e2e.cjs 用)
 *   ?parts 看设置零件(ctx.ui.mountSettingsPage 那套)的演示页:额度条、步进器、输入框 + 按钮、「选了就执行」→ 手机半屏
 *   ?desktop&vaultsync&tab=sync/s-remote 看「设置 › 同步」(假引擎:三个智库 + 自定义间隔;=old 是老 Extend 的样子),见 vaultSyncHarnessFixture.ts
 *   ?phoneengine=stopped|running|old|relay-error 看「这台手机」详情里的资料同步开关
 *
 * 裸挂生产 SettingsModal + 生产主题/CSS,绕过移动端登录与后端启动,供两层 IA 截图和触控回归。
 * Vite 的 build 入口只有 index.html,本文件不进 APK 产物。
 */
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import '@/styles/base.css'
// 手机上「选了就执行」的网页半屏用 mb-sheet(真机 / 网页手机壳里 SingleColumnHost 总会带上这份样式,台架没有那层壳)
import '@lcl/engine/singleColumn.css'
import { SettingsModal } from '@/components/SettingsModal'
import { OnboardingWizard } from '@/components/OnboardingWizard'
import { LocaleProvider } from '@/i18n'
import '@/i18n.generated'
import { applyTheme } from '@/theme/loader'
import { resolveInitialLang, resolveInitialSkin, resolveInitialBg } from '@/theme/registry'
import type { TanguDesktopConfig } from '@/types'
import { registerPlugin } from '@capacitor/core'
import { registerClientSurface } from '@/services/clientSurfaces'
import { SettingsPage } from '@/components/SettingsPage'
import type { PluginSettingsPageSchema } from '../../desktop/shared/settingsPage'
import { setTanguPrefs } from '@/amadeus/plugins/tanguSeam'
import { isChatAvatarsOn, setChatAvatarsOn } from '@tangu/ui/views/chat2/chatAvatars'
import { isPromptSuggestOn, setPromptSuggest } from '@tangu/ui/views/chat2/promptSuggest'
import { installVaultSyncFixture } from './vaultSyncHarnessFixture'
import { PhoneEngineRow } from './PhoneEngineRow'
import { setPhoneEngineState, type PhoneEngineState } from '@/services/engine/phoneEngine'
import '@/components/mobileSheet.css'
import './unitsSheet.css'
import '@tangu/ui/tangu/store/standalone' // 不走 installEngine:自己装 Tangu 的 store 半身(界面热更新 3c);排在最后,别早于上面那些打桩的 import

// 裸挂绕过了 installEngine:Tangu 交给设置页的偏好槽(核心插件化 2e-2)照 features/tangu.tsx 注入一份,聊天头像 / 输入建议开关才摆得出来
setTanguPrefs({ chatAvatars: { get: isChatAvatarsOn, set: setChatAvatarsOn }, promptSuggest: { get: isPromptSuggestOn, set: setPromptSuggest } })

const dark = new URLSearchParams(location.search).has('dark')
const desktop = new URLSearchParams(location.search).has('desktop')
const onboarding = new URLSearchParams(location.search).has('onboarding')
const phone = new URLSearchParams(location.search).has('phone')
const phoneHands = new URLSearchParams(location.search).get('phone') || ''
const phoneSdk = Number(new URLSearchParams(location.search).get('sdk')) || 35
const parts = new URLSearchParams(location.search).has('parts')
const phoneEngine = new URLSearchParams(location.search).get('phoneengine')
const initialTab = new URLSearchParams(location.search).get('tab') ?? undefined
const initialMode = dark ? 'dark' : 'light'
const initialLang = resolveInitialLang()
const initialSkin = resolveInitialSkin()
const initialBg = resolveInitialBg()

// 手机面与生产 mobileShim 同能力；?desktop 只补设置导航所需的最小宿主桥，让常规设置的
// 连接 / Forsion / 收件箱三层真实渲染出来，不启动 Electron 与本地后端。
const desktopConfig = {
  mode: 'external', backendUrl: `${location.origin}/api`, token: 'harness', sandbox: 'none',
  cloudUrl: '', inboxNotifyEnabled: true,
}
const mobileConfig = { mode: 'external', backendUrl: `${location.origin}/api`, token: 'harness', modelId: '', sandbox: 'none' }
;(window as unknown as { tangu: Record<string, unknown> }).tangu = desktop ? {
  mobile: false,
  cloudWeb: false,
  appVersion: async () => 'harness',
  getConfig: async () => desktopConfig,
  setConfig: async (patch: Record<string, unknown>) => Object.assign(desktopConfig, patch),
  backendStatus: async () => ({ state: 'ready', mode: 'external', url: location.origin }),
} : {
  mobile: true,
  cloudWeb: true,
  appVersion: async () => 'harness',
  // 与生产 mobileShim 同面(那边落 localStorage,台架只在会期内并):少了它,共享层里
  // `window.tangu?.setConfig(…)` 那类漏写方法可选链的调用点在台架上照样绿,漏掉真机上的 TypeError。
  getConfig: async () => mobileConfig,
  setConfig: async (patch: Record<string, unknown>) => Object.assign(mobileConfig, patch),
}
applyTheme(initialLang, initialSkin, initialBg, initialMode)
const vaultSyncFlavor = new URLSearchParams(location.search).get('vaultsync')
if (desktop && vaultSyncFlavor !== null) installVaultSyncFixture(vaultSyncFlavor)

function installPhoneEngineFixture(mode: string) {
  const phone: PhoneEngineState = {
    available: true, configured: true, installed: true, signedIn: true, phase: 'idle',
    engine: mode === 'stopped' ? 'stopped' : 'running', engineVersion: '0.1.0', baseVersion: '1',
  }
  let on = true
  const state = async () => phone
  const stop = async () => {
    phone.engine = 'stopped'
    setPhoneEngineState({ ...phone })
    return phone
  }
  const host = window.tangu
  if (!host) throw new Error('Settings harness host is missing')
  host.localEngine = {
    state, check: state, install: state, update: state, pause: state, resume: state, start: state, stop,
    remove: async () => undefined,
    usage: async () => ({ environment: 750, home: 42 }),
    metered: async () => ({ metered: false }),
    configure: async () => undefined,
    onState: () => () => {},
    humanSync: async () => ({ on, accountSession: 'harness' }),
    setHumanSync: async (next) => {
      on = next
      if (mode === 'relay-error' && phone.engine === 'running') await stop()
      return { on }
    },
  }
  setPhoneEngineState({ ...phone })
}

if (phoneEngine) installPhoneEngineFixture(phoneEngine)

function SettingsHarness() {
  const [cfg, setCfg] = useState<TanguDesktopConfig>({ backendUrl: `${location.origin}/api`, token: 'harness', modelId: '' })
  const [lang, setLang] = useState(initialLang)
  const [skin, setSkin] = useState(initialSkin)
  const [mode, setMode] = useState<'light' | 'dark'>(initialMode)
  const [flat, setFlat] = useState(false)
  const [glass, setGlass] = useState(true)
  const [seed, setSeed] = useState('#8b7fd6')

  if (phoneEngine) {
    return <div className="us-section"><PhoneEngineRow selected={false} onPick={() => {}} /></div>
  }

  const onTheme = (nextLang: string, nextSkin: string, nextMode: 'light' | 'dark' | 'system'): void => {
    const effective = nextMode === 'system' ? mode : nextMode
    setLang(nextLang)
    setSkin(nextSkin)
    setMode(effective)
    applyTheme(nextLang, nextSkin, initialBg, effective)
  }

  if (parts) {
    return (
      <div className={`settings-page${desktop ? '' : ' settings-page--mobile'}`} style={{ position: 'fixed', inset: 0, display: 'block' }}>
        <div className="settings-body" style={{ height: '100%' }}><PartsDemo /></div>
      </div>
    )
  }

  if (onboarding) {
    return (
      <div style={{ position: 'fixed', inset: 0, background: 'var(--bg)' }}>
        <OnboardingWizard
          themeLang={lang}
          themeSkin={skin}
          themeMode={mode}
          themeModePref={mode}
          themeSeed={seed}
          onThemeChange={onTheme}
          onSeedChange={setSeed}
          onReconnect={() => undefined}
          onFinish={() => undefined}
        />
      </div>
    )
  }

  return (
    <SettingsModal
      open
      initialTab={initialTab as never}
      cfg={cfg}
      themeLang={lang}
      themeSkin={skin}
      themeMode={mode}
      themeModePref={mode}
      flatOn={flat}
      glassOn={glass}
      themeSeed={seed}
      onClose={() => undefined}
      onConfigChange={(patch) => setCfg((value) => ({ ...value, ...patch }))}
      onThemeChange={onTheme}
      onFlatChange={(on) => {
        setFlat(on)
        document.documentElement.dataset.flat = on ? '1' : '0'
      }}
      onGlassChange={(on) => {
        setGlass(on)
        document.documentElement.dataset.glass = on ? 'on' : 'off'
      }}
      onSeedChange={setSeed}
      onReconnect={() => undefined}
    />
  )
}

/** ?parts:设置零件演示页(内容照 Extend 0.8.3 的「额度与积分」,数据是演示用的)。回调只改本地状态,看排法与交互用。 */
function PartsDemo() {
  const [fallback, setFallback] = useState(true)
  const [cards, setCards] = useState(1)
  const [log, setLog] = useState('')
  const schema: PluginSettingsPageSchema = {
    groups: [
      { id: 'ai', icon: 'gauge', title: 'AI 额度', desc: '今日和本周各还剩多少；用完后可以用额度重置卡恢复', items: [
        { type: 'meters', id: 'm', meters: [{ label: '今日', value: 0.69, caption: '每天 0:00 重置（北京时间）' }, { label: '本周', value: 0.62, caption: '10月20日 0:00 重置（北京时间）' }] },
        { type: 'button', id: 'reset', title: '额度重置卡', desc: '持有 2 张，用一张把今日和本周的 AI 额度恢复到 100%', buttons: [{ label: '使用一张', confirm: { title: '使用一张额度重置卡？', confirmLabel: '使用', danger: false }, onClick: () => setLog('用了一张重置卡') }] },
        { type: 'stepper', id: 'buy', title: '用积分兑换', desc: '每张 100 积分，一次 1–50 张', value: cards, min: 1, max: 50, onChange: setCards, button: { label: `兑换 · ${cards * 100} 积分`, onClick: (n) => setLog(`兑换 ${n} 张`) } },
      ] },
      { id: 'credits', icon: 'coins', title: '积分', desc: '积分可以兑换额度重置卡', actions: [{ label: '充值积分', kind: 'primary', onClick: () => setLog('充值') }], items: [
        { type: 'value', id: 'balance', title: '余额', value: '1,280' },
      ] },
      { id: 'bg', icon: 'clock', title: '后台额度', desc: 'Super Agent 和自动化使用云端默认后台模型时用，和 AI 额度分开计算', items: [
        { type: 'meters', id: 'm', meters: [{ label: '今日', value: 0.84, caption: '每天 0:00 重置' }, { label: '本周', value: 0.75, caption: '10月20日 0:00 重置' }] },
        { type: 'switch', id: 'fallback', title: '用完后改用 AI 额度继续', desc: '关着时，后台额度用完后，使用云端默认后台模型的 Super Agent 和自动化会暂停', value: fallback, onChange: setFallback },
        { type: 'choice', id: 'convert', title: '从 AI 额度转入', desc: '按 AI 额度上限的比例转入，本周期内有效', button: '转入…', sheetTitle: '从 AI 额度转入（本周期内有效）',
          options: [{ value: '5', label: '转入 5%', detail: '后台额度 +50,000' }, { value: '10', label: '转入 10%', detail: '后台额度 +100,000' }, { value: '20', label: '转入 20%', detail: '后台额度 +200,000' }], onPick: (v) => setLog(`转入 ${v}%`) },
        { type: 'segmented', id: 'mode', title: '转入方式', value: 'manual', options: [{ value: 'manual', label: '手动' }, { value: 'auto', label: '自动' }], onChange: () => undefined },
      ] },
      { id: 'invite', icon: 'gift', title: '邀请与兑换', desc: '邀请好友注册，或兑换你收到的码', items: [
        { type: 'code', id: 'code', title: '我的邀请码', desc: '已邀请 3 人', value: 'FX7Q2M', copyLabel: '复制' },
        { type: 'input', id: 'redeem', title: '兑换码', desc: '兑换积分、会员或其他奖励', placeholder: '输入兑换码', button: { label: '兑换', onClick: (v) => setLog(`兑换码 ${v}`) } },
      ] },
    ],
  }
  return <><SettingsPage schema={schema} />{log && <p className="hint" data-parts-log>{log}</p>}</>
}

/**
 * ?phone:手机操控的设置行只在真机注册(installPhoneControl 要 Capacitor 原生)。台架抢先给 PhoneControl 挂一个
 * 假 web 实现(Capacitor 同名插件先注册者赢),再按生产的组件与状态源登记 surface —— 开关读的仍是「原生」回报。
 */
async function mountPhoneRow(): Promise<void> {
  let enabled = !!phoneHands
  const t2 = phoneHands ? { hands: phoneHands, sdk: phoneSdk } : {}
  registerPlugin('PhoneControl', {
    web: {
      status: async () => ({
        enabled,
        capabilities: enabled ? ['phone.intents', ...(phoneHands === 'ready' ? ['phone.ui'] : [])] : [],
        foreground: true,
        proto: 1,
        ...t2,
      }),
      setEnabled: async (o: { enabled: boolean }) => { enabled = o.enabled; return { enabled } },
      configure: async () => ({}),
      exec: async () => ({ accepted: false }),
      openAccessibilitySettings: async () => { console.info('[harness] openAccessibilitySettings') },
    },
  })
  const [{ setPhoneControlEnabled }, { PhoneControlRow }] = await Promise.all([import('./phoneControl'), import('./PhoneControlRow')])
  registerClientSurface('phone', { capabilities: () => [], exec: () => undefined, SettingsRow: PhoneControlRow })
  await setPhoneControlEnabled(enabled) // 顺带拉一次状态
}

/**
 * ?pg=wizard|panel|welcome:手机首次引导的真组件 + 假原生能力(e2e:phoneguide 用)。
 *   每项能力 ?notify= / ?control= / ?voice= 写「初值[,ask 的结果]」:初值 on|off|blocked|unknown(读不到),
 *   ask 结果 on|off|blocked|throw,缺省 off,on;?caps=notify,voice 只列这几项(缺省三项都在)。
 *   ?where=1 让「在哪运行」屏算有内容(缺省没有;台架没有名册);?user=fresh|existing|done 先种本机记号(同一标签页只种一次,
 *   刷新不重种);?step=<step> 一起种「做到哪」;?returning=1 看登录前那屏的回头客版;?skin=<id> 换主题色与背景色。
 *   假能力每次 ask / openSettings 都记进 window.__pg.log,onFinish / onSignIn 记次数。
 */
type PgWindow = Window & { __pg?: { log: string[]; finished: number; signIn: number; plan?: string } }
const pgMode = new URLSearchParams(location.search).get('pg')

async function mountPhoneGuideHarness(el: HTMLElement): Promise<void> {
  const q = new URLSearchParams(location.search)
  const w = window as PgWindow
  const pg: NonNullable<PgWindow['__pg']> = { log: [], finished: 0, signIn: 0 }
  w.__pg = pg
  const skin = q.get('skin')
  if (skin) applyTheme(initialLang, skin, skin, initialMode)

  // 本机记号:同一标签页只种一次(刷新要看到上一轮写下的)
  const user = q.get('user')
  if (user && !sessionStorage.getItem('pg-seeded')) {
    sessionStorage.setItem('pg-seeded', '1')
    for (const k of ['forsion_tangu_onboarding_done', 'forsion_tangu_onboarding_version', 'forsion_phone_guide_rev', 'forsion_phone_guide_step', 'forsion_phone_guide_suggest']) localStorage.removeItem(k)
    if (user === 'existing' || user === 'done') localStorage.setItem('forsion_tangu_onboarding_done', '1')
    if (user === 'existing') localStorage.setItem('forsion_tangu_onboarding_version', '2.13.8')
    const step = q.get('step')
    if (step) localStorage.setItem('forsion_phone_guide_step', step)
  }

  if (pgMode === 'welcome') {
    const { mountSignInWelcome } = await import('./signInWelcome')
    mountSignInWelcome({ el, returning: q.has('returning'), auto: q.has('returning'), onSignIn: async () => { pg.signIn++ } })
    return
  }

  const [{ setPhoneCapsForTest }, { PermsScreen, PermissionsPanel }, { WhereScreen }, guide] = await Promise.all([
    import('./phoneGuide/caps'), import('./phoneGuide/PermsScreen'), import('./phoneGuide/WhereScreen'), import('@/components/onboarding/phoneGuide'),
  ])
  type CapId = 'notify' | 'control' | 'voice'
  type St = 'on' | 'off' | 'blocked'
  const ids = (q.get('caps') ?? 'notify,control,voice').split(',').filter(Boolean) as CapId[]
  const caps = ids.map((id) => {
    const [init = 'off', ask = 'on'] = (q.get(id) ?? '').split(',').filter(Boolean)
    let state: St | null = init === 'unknown' ? null : (init as St)
    return {
      id,
      read: async () => state,
      ask: async () => {
        pg.log.push(`ask:${id}`)
        if (ask === 'throw') throw new Error('fake ask failed')
        state = ask as St
        return state
      },
      ...(id === 'control' ? {} : { openSettings: async () => { pg.log.push(`openSettings:${id}`) } }),
    }
  })
  setPhoneCapsForTest(caps)

  if (pgMode === 'panel') {
    // 设置页那一行「操作这台手机」是真的 PhoneControlRow(不认假能力):照 ?phone 挂假的 PhoneControl web 实现
    let enabled = false
    registerPlugin('PhoneControl', {
      web: {
        status: async () => ({ enabled, capabilities: enabled ? ['phone.intents'] : [], foreground: true, proto: 1 }),
        setEnabled: async (o: { enabled: boolean }) => { pg.log.push(`phoneControl:${o.enabled}`); enabled = o.enabled; return { enabled } },
        configure: async () => ({}),
        exec: async () => ({ accepted: false }),
      },
    })
    createRoot(el).render(
      <LocaleProvider>
        <div className="settings-page settings-page--mobile" style={{ position: 'fixed', inset: 0, display: 'block', background: 'var(--bg)' }}>
          <div className="settings-body" style={{ height: '100%', padding: 16 }} data-harness-panel=""><PermissionsPanel /></div>
        </div>
      </LocaleProvider>,
    )
    return
  }

  const host = {
    prepare: async () => {},
    available: (step: 'where' | 'perms') => step === 'perms' ? caps.length > 0 : q.get('where') === '1',
    screens: { where: WhereScreen, perms: PermsScreen },
    PermissionsPanel,
  }
  guide.installPhoneGuide(host)
  // 开不开向导照 appStore 的手机分支:没有完成记号 = 开;有 = 只在手机引导要补看时开
  const keys = guide.readPhoneGuideKeys()
  const open = !keys || !keys.done || guide.phoneGuidePlan(keys, host.available).mode === 'update'
  pg.plan = keys ? guide.phoneGuidePlan(keys, host.available).mode : 'unknown'
  createRoot(el).render(
    <LocaleProvider>
      {open ? <PhoneGuideWizard onFinish={() => { pg.finished++ }} /> : <div data-harness-nowizard="" />}
    </LocaleProvider>,
  )
}

function PhoneGuideWizard({ onFinish }: { onFinish: () => void }) {
  const [lang, setLang] = useState(initialLang)
  const [skin, setSkin] = useState(() => new URLSearchParams(location.search).get('skin') ?? initialSkin)
  const [mode, setMode] = useState<'light' | 'dark'>(initialMode)
  const [seed, setSeed] = useState('#8b7fd6')
  const [done, setDone] = useState(false)
  if (done) return <div data-harness-finished="" />
  return (
    <div style={{ position: 'fixed', inset: 0, background: 'var(--bg)' }}>
      <OnboardingWizard
        themeLang={lang}
        themeSkin={skin}
        themeMode={mode}
        themeModePref={mode}
        themeSeed={seed}
        onThemeChange={(nextLang, nextSkin, nextMode) => {
          const effective = nextMode === 'system' ? mode : nextMode
          setLang(nextLang); setSkin(nextSkin); setMode(effective)
          applyTheme(nextLang, nextSkin, initialBg, effective)
        }}
        onSeedChange={setSeed}
        onReconnect={() => undefined}
        onFinish={() => { onFinish(); setDone(true) }}
      />
    </div>
  )
}

if (pgMode) {
  void mountPhoneGuideHarness(document.getElementById('root')!)
} else void (phone ? mountPhoneRow() : Promise.resolve()).finally(() => {
  createRoot(document.getElementById('root')!).render(
    <LocaleProvider>
      <SettingsHarness />
    </LocaleProvider>,
  )
})
