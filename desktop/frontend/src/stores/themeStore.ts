/**
 * 主题 store(语言 genesis-2|soft|<磁盘主题> × 主题色 × 背景色 × 明暗 + glass/flat;两根颜色轴共用
 * cream/coral/teal/lavender/zhi/custom 这张表,各取一半 token)。
 * 包 theme/loader.applyTheme(已 FOUC 安全 + 自持久化)。Shell 据 mode/lang 派生 dark/soft。
 * glass 只是 documentElement 上的 data 属性(+localStorage),对齐 App.tsx 的 onGlassChange。
 * 磁盘主题(~/.tangu/themes)经 initThemes/reloadThemes 异步合并进 registry,themesVersion 触发 UI 重渲染。
 */
import { create } from 'zustand'
import { shallow } from 'zustand/vanilla/shallow'
import { track } from '../achievements/store'
import { applyTheme, removeInjectedThemeStyles, syncWindowMaterial } from '../theme/loader'
import {
  resolveInitialLang, resolveInitialSkin, resolveInitialBg, resolveInitialEffectiveMode, resolveInitialModePref, systemMode,
  forcedSchemeForLanguage, listSkins, listLanguages, hasLanguage, hasSkin, mergeDiskThemes, clearDiskThemes, getLanguage,
  DEFAULT_SEED, DEFAULT_LANG,
} from '../theme/registry'
import { settingTelemetry } from '../telemetrySend'
import type { ThemeAxes, UiSyncPayload } from '../../../shared/uiSync'
import { storeUnitLook } from '../../../shared/unitSwitch'
import { applyPrefs } from '../uiPrefsApply'
import { useSpaceStore } from '@lcl/engine/spaceRegistry'
import { useSpaceAppearance, receiveSpaceAppearance, setSpaceAppearance } from './spaceAppearanceStore'
import { resolveSpaceAppearance } from '../theme/spaceAppearance'
import { adoptMigratedLanguage, markLanguageChosen } from '../theme/migratedLanguage'
import { retiredLanguageTarget } from '../theme/retiredLanguage'
import { paletteForLanguageSwitch } from '../theme/languagePalette'
import { glassDefaultFor, hostPlatform, resolveGlass } from '../theme/glassDefault'
import '../theme/calm' // 「呼吸感」三个外观开关:落 <html data-calm-*>,每个窗口加载一次(见该文件)
import { suggestMotionTheme } from '../theme/motionTheme' // 动效主题:落 <html data-motion-theme>,每个窗口加载一次(见该文件)
import { reducedMotion } from '@lcl/engine/spring'

type Mode = 'light' | 'dark'
type ModePref = 'light' | 'dark' | 'system'
const SKIN_IDS: string[] = listSkins().map((s) => s.id)
/** 匿名遥测 setting_change(契约 §9):主题四轴里真变了的那几根各报一条。内置语言(打包进来的主题)报 id,
 *  磁盘主题(用户自己做的)报 custom;配色只有内置那几个 id(含 custom)。 */
function themeTelemetry(cur: { lang: string; skin: string; bg: string; modePref: string }, next: { lang?: string; skin?: string; bg?: string; pref?: string }): void {
  try {
    if (next.lang !== undefined && next.lang !== cur.lang) settingTelemetry('ui.designLanguage', getLanguage(next.lang)?.cssUrl ? next.lang : 'custom')
    if (next.skin !== undefined && next.skin !== cur.skin) settingTelemetry('ui.skin', hasSkin(next.skin) ? next.skin : 'custom')
    if (next.bg !== undefined && next.bg !== cur.bg) settingTelemetry('ui.bg', hasSkin(next.bg) ? next.bg : 'custom')
    if (next.pref !== undefined && next.pref !== cur.modePref) settingTelemetry('ui.themeMode', next.pref)
  } catch { /* 遥测不影响换主题 */ }
}

/** 主题锁定的 colorScheme(校验版,store 与设置面板共用同一判定)。 */
const langForcedScheme = forcedSchemeForLanguage

/** 持久化用户明暗偏好。**只在用户显式动作里调**(setModePref/setTheme)——启动/重载/换语言不写,
 * 否则新装机会把默认 light 写成「看似用户选过」,且多窗口初始化互相盖(codex Medium-1)。 */
function persistPref(pref: ModePref): void {
  try { localStorage.setItem('forsion_theme_pref', pref) } catch { /* private mode */ }
}

/**
 * 明暗切换走 View Transition(整页交叉淡入,连 logo 明暗也一起淡);不支持/reduced-motion 时直接执行。
 * 返回「fn 已经跑完」的 promise:startViewTransition 的回调是**下一帧**才跑,同步读 store 拿到的是旧值
 * (2026-09-05 实报:agent 把明暗切成 light,回执却报「now dark」,模型据此判定失败反复翻)。
 * ⚠️ 别改成 ready / finished:连续切换会把前一个过渡 skip 成 AbortError,那两个 promise 会 reject,
 *    而 fn 其实照样跑了(规范:skip 仍调度 update callback)。所以在自己的回调里 resolve,不依赖返回对象的形状。
 */
function withModeTransition(fn: () => void): Promise<void> {
  const doc = document as Document & { startViewTransition?: (cb: () => void) => { ready?: Promise<void> } | undefined }
  const reduce = reducedMotion()
  if (typeof doc.startViewTransition === 'function' && !reduce) {
    return new Promise<void>((resolve, reject) => {
      const vt = doc.startViewTransition!(() => { try { fn(); resolve() } catch (e) { reject(e); throw e } })
      vt?.ready?.catch(() => { /* 被下一次切换 skip 时 reject(AbortError),不是错误;不接会变成 unhandledrejection 噪音 */ })
    })
  }
  fn()
  return Promise.resolve()
}

interface ThemeState {
  lang: string
  /** 主题色(accent 轴) */
  skin: string
  /** 背景色(bg 轴);与 skin 同 id = 拆轴前的整套配色 */
  bg: string
  /** 落地明暗(偏好=system 时=系统当前值);Shell/组件消费这个,语义不变。 */
  mode: Mode
  /** 用户明暗偏好(可为 system);被主题 colorScheme 强制时=强制值。设置面板据此高亮。 */
  modePref: ModePref
  /** 当前语言是否锁定了明暗(colorScheme);锁定时明暗切换禁用。 */
  modeLocked: boolean
  seed: string
  /** custom 配色的独立背景色 seed(''=未设,背景跟随强调色微染——旧单色行为)。 */
  bgSeed: string
  /** 强调色(--signal):'' = 跟随主题色 / registry SIGNALS 的 id / '#rrggbb' 自定义。全局一份,Space 不单独覆盖。 */
  signal: string
  glass: boolean
  /** 侧栏透出桌面:主题要原生窗口玻璃时真开(mac vibrancy / Windows 11 Acrylic)。缺省开;用户拨过就存 'on' / 'off'。 */
  glassWindow: boolean
  flat: boolean
  /** 外壳随内容取色(Genesis + 毛玻璃下才有意义)。缺省开(12-13 起;旧版误存的 'off' 由 migrateLegacyAmbient 清一次)。 */
  ambient: boolean
  /** 磁盘主题合并/重载后自增,驱动设置面板/引导/Shell 重渲染。 */
  themesVersion: number
  setLang(lang: string): void
  /** One-time desktop migration. No user action, achievement or setting telemetry. */
  applyWelcomeLanguage(): void
  setSkin(skin: string): void
  setBg(bg: string): void
  /** 设明暗偏好(light|dark|system);主题锁定 colorScheme 时忽略。resolve = 已真正落地(store 与 DOM 都写完)。 */
  setModePref(pref: ModePref): Promise<void>
  /** lang+skin+bg+偏好一次设定;末参是**偏好**(可 system),非落地明暗。 */
  setTheme(lang: string, skin: string, bg: string, pref: ModePref): void
  setSeed(seed: string): void
  setSeedValue(seed: string): void
  /** 设/清自定义背景色 seed(''=清除恢复跟随主题色);背景轴为 custom 时即时重应用。 */
  setBgSeedValue(bg: string): void
  setSignal(signal: string): void
  setGlass(on: boolean): void
  setGlassWindow(on: boolean): void
  setFlat(on: boolean): void
  setAmbient(on: boolean): void
  /** 快捷明暗翻转;resolve = 已落地(同 setModePref)。 */
  toggleMode(): Promise<void>
  cycleSkin(): void
  cycleLang(): void
  /** 启动后合并磁盘主题;persistedLang=首屏被 FOUC 回退前的原始持久化语言(承接磁盘语言)。 */
  initThemes(persistedLang?: string | null): Promise<void>
  /** 用户拖入/编辑主题后重扫并重应用。 */
  reloadThemes(): Promise<void>
  /** 收到别的窗口(通常是设置浮窗)的界面变更 → 校验后原样重放;**不回广播**。 */
  syncFromWindow(payload: UiSyncPayload): void
}

function readSeed(): string {
  try { return localStorage.getItem('forsion_theme_seed') || DEFAULT_SEED } catch { return DEFAULT_SEED }
}
function readBgSeed(): string {
  try { return localStorage.getItem('forsion_theme_bg_seed') || '' } catch { return '' }
}
function readSignal(): string {
  try { return localStorage.getItem('forsion_theme_signal') || '' } catch { return '' }
}
/** 侧栏透出桌面:存过 'off' 才关;没存过、读不到都按开(它还受毛玻璃总开关和平台能力管着)。 */
function readGlassWindow(): boolean {
  try { return localStorage.getItem('forsion_glass_window') !== 'off' } catch { return true }
}
function readGlass(): boolean {
  // 读不到 ≠ 用户选了关:按平台缺省走,也不写回(规则见 theme/glassDefault.ts)。
  try { return resolveGlass(localStorage.getItem('forsion_glass'), hostPlatform()) } catch { return glassDefaultFor(hostPlatform()) }
}
function readFlat(): boolean {
  try { return localStorage.getItem('forsion_theme_flat') === '1' } catch { return false }
}
/**
 * 2.13–2.15.0 的跨窗广播每次换外观都带着 ambient=false,收方又会存盘:没碰过开关的老用户也被写成 'off'。
 * 2.15.2 起缺省开,用户定「老用户升上来直接开启」:没跑过这次迁移的配置清掉旧值一次,回到缺省;
 * 迁移后再关的照存照用。读写失败就跳过(读失败 ≠ 空,不据此写回)。
 */
export const AMBIENT_RESET_MARK = 'forsion_theme_ambient_reset_2152'
export function migrateLegacyAmbient(): void {
  try {
    if (localStorage.getItem(AMBIENT_RESET_MARK) === '1') return
    if (localStorage.getItem('forsion_theme_ambient') === 'off') localStorage.removeItem('forsion_theme_ambient')
    localStorage.setItem(AMBIENT_RESET_MARK, '1')
  } catch { /* 无 localStorage:按缺省走 */ }
}
function readAmbient(fallback = false): boolean {
  try { return localStorage.getItem('forsion_theme_ambient') !== 'off' } catch { return fallback }
}

function hasForcedSchemeHint(): boolean {
  try { const v = localStorage.getItem('forsion_theme_forced_scheme'); return v === 'light' || v === 'dark' || v === 'system' } catch { return false }
}

/** 读 <home>/themes(无 preload/出错 → 空,渲染端纯 bundle 运行)。 */
async function fetchDiskThemes(): Promise<Array<{ id: string; manifest: Record<string, unknown>; css: string; migratedFrom?: string }>> {
  try { return (await window.tangu?.listThemes?.()) ?? [] } catch { return [] }
}

export const useTheme = create<ThemeState>((set, get) => {
  // 纯「应用视觉 + 派生状态」:userPref 原样保留在 state;主题锁定 colorScheme 则**落地明暗**取强制值。
  // 只写派生的 forced_scheme hint(给 index.html 首屏脚本防闪);**不写 forsion_theme_pref**——
  // 那是用户偏好,仅由 setModePref/setTheme 经 persistPref 写(见 Medium-1)。
  // customBg 只在跨窗重放时显式给(发方的值);视觉层始终显式传入 store 的两份 seed。
  const apply = (lang: string, skin: string, bg: string, userPref: ModePref, seed: string, customBg?: string): void => {
    const forced = langForcedScheme(lang)
    const eff = forced ?? userPref
    const mode: Mode = eff === 'system' ? systemMode() : eff
    // Persist the global axes without rendering an intermediate global frame.
    // The visual projection below applies the current Space exactly once.
    try {
      localStorage.setItem('forsion_theme_lang', lang)
      localStorage.setItem('forsion_theme_skin', skin)
      localStorage.setItem('forsion_theme_bg', bg)
      localStorage.setItem('forsion_theme', mode)
      if (skin === 'custom') localStorage.setItem('forsion_theme_seed', seed)
      if (customBg !== undefined) {
        if (customBg) localStorage.setItem('forsion_theme_bg_seed', customBg)
        else localStorage.removeItem('forsion_theme_bg_seed')
      }
    } catch { /* private mode */ }
    try {
      if (forced) localStorage.setItem('forsion_theme_forced_scheme', forced)
      else localStorage.removeItem('forsion_theme_forced_scheme')
    } catch { /* private mode */ }
    set({ lang, skin, bg, mode, modePref: userPref, modeLocked: forced !== undefined, seed })
    // 全局设计语言建议的动效主题(用户从没选过时才生效;Space 外观不参与)
    suggestMotionTheme(getLanguage(lang)?.manifest.motionTheme)
  }
  /**
   * 把本窗的主题态吼给其余窗口。**只在用户显式动作里调**(与 persistPref / track 同一条线):
   * 启动 / 磁盘主题重载 / 跟随系统明暗都是每个窗口各自会做的事,广播只会互相盖。
   * 收方走 syncFromWindow(不回吼),故不会来回弹。web/移动无 host → 天然 no-op。
   * 字体/缩放/光标/语言那半走 uiPrefsBus.broadcastPrefs(挂在各自的 setter 里)。
   */
  // glassWindow 只随它自己的开关动作广播:每次换外观都带上的话,别的窗口拿着旧值(或读失败落的缺省)会把刚关掉的开关拨回去。
  const notify = (ambient?: boolean, glassWindow?: boolean): void => {
    const s = get()
    try {
      window.tangu?.broadcastUi?.({ theme: { lang: s.lang, skin: s.skin, bg: s.bg, modePref: s.modePref,
        seed: s.seed, bgSeed: s.bgSeed, signal: s.signal, glass: s.glass, flat: s.flat, ...(ambient === undefined ? {} : { ambient }),
        ...(glassWindow === undefined ? {} : { glassWindow }) } })
    } catch { /* 无 preload */ }
  }
  // glass 只是 <html> 上的属性;抽出来给「本窗动作」和「跨窗重放」共用(后者不能带 notify)。
  // persist=false 给跨窗重放用:发方是用户动作时已写过同源 localStorage;收方再写一遍会把「没设过、走平台缺省」
  // 定格成用户值(notify 每次换外观都带着 glass),以后平台缺省就再也落不到这台机器上。
  const applyGlass = (on: boolean, persist = true): void => {
    try { document.documentElement.dataset.glass = on ? 'on' : 'off' } catch { /* ignore */ }
    if (persist) { try { localStorage.setItem('forsion_glass', on ? 'on' : 'off') } catch { /* ignore */ } }
    syncWindowMaterial()
    set({ glass: on })
  }
  // 同 applyGlass:跨窗重放不写存储(同源 localStorage 归发方写)。
  const applyGlassWindow = (on: boolean, persist = true): void => {
    try { document.documentElement.dataset.glassWindow = on ? 'on' : 'off' } catch { /* ignore */ }
    if (persist) { try { localStorage.setItem('forsion_glass_window', on ? 'on' : 'off') } catch { /* ignore */ } }
    syncWindowMaterial()
    set({ glassWindow: on })
  }
  const applyFlat = (on: boolean): void => {
    try { document.documentElement.dataset.flat = on ? '1' : '0' } catch { /* ignore */ }
    try { localStorage.setItem('forsion_theme_flat', on ? '1' : '0') } catch { /* ignore */ }
    set({ flat: on })
  }
  const applyAmbient = (on: boolean): void => {
    try { document.documentElement.dataset.ambient = on ? 'on' : 'off' } catch { /* ignore */ }
    set({ ambient: on })
  }
  // Storage propagation can arrive after the IPC notification.
  if (typeof window !== 'undefined') window.addEventListener?.('storage', (event) => {
    if (event.key === 'forsion_theme_ambient') applyAmbient(readAmbient(get().ambient))
  })
  /** 重放别处的外观态。载荷已在主进程重建,这里再按**本窗 registry** 查一遍(轴不认识就保留现状)。
   *  明暗只同步**偏好**,落地值各窗自解析(system 要按本机系统值,主题强制优先)。持久化不用管——
   *  发方已写进同源 localStorage。也不走 View Transition:那是本窗用户动作的观感,不是被动跟随的。 */
  const replayFromWindow = (p: ThemeAxes): void => {
    const s = get()
    // 退役语言的载荷:磁盘重扫之后注册表里仍没有它,才按接手的语言重放。
    const retired = typeof p?.lang === 'string' && !hasLanguage(p.lang) ? retiredLanguageTarget(p.lang) : undefined
    const lang = typeof p?.lang === 'string' && hasLanguage(p.lang) ? p.lang : retired && hasLanguage(retired) ? retired : s.lang
    const skin = typeof p?.skin === 'string' && hasSkin(p.skin) ? p.skin : s.skin
    const bg = typeof p?.bg === 'string' && hasSkin(p.bg) ? p.bg : s.bg
    const pref: ModePref = p?.modePref === 'light' || p?.modePref === 'dark' || p?.modePref === 'system' ? p.modePref : s.modePref
    // 空串 seed = 主进程判定非法后归零 → 保留本窗现值;bgSeed 的空串则是真语义(跟随主题色)。
    const seed = typeof p?.seed === 'string' && p.seed ? p.seed : s.seed
    const bgSeed = typeof p?.bgSeed === 'string' ? p.bgSeed : s.bgSeed
    set({ bgSeed })
    apply(lang, skin, bg, pref, seed, bgSeed)
    if (typeof p?.glassWindow === 'boolean' && p.glassWindow !== s.glassWindow) applyGlassWindow(p.glassWindow, false)
    if (typeof p?.glass === 'boolean') applyGlass(p.glass, false)
    if (typeof p?.flat === 'boolean') applyFlat(p.flat)
    if (typeof p?.signal === 'string') set({ signal: p.signal }) // 发方已写同源 localStorage
  }
  // 设置面板自 2026-09-20 起住在独立浮窗(独立渲染进程 = 独立 store 与 DOM):没有这条订阅,
  // 在设置里换肤只有设置窗自己变色(2.11.1 实报)。主进程只转给其余窗口,故收到的必是别处的改动。
  // 订阅落在 store 工厂里 = 每个窗口开一次,三端自动继承(不碰 main.tsx / Root.tsx)。
  try { window.tangu?.onUiChanged?.((payload) => get().syncFromWindow(payload)) } catch { /* 无 preload */ }
  // 从「个人」或组织那边切过来:外观和语言两边共用。那是另一份 Forsion,localStorage 不通,先写进自己的再按跨窗那套重放。
  try {
    window.tangu?.localUnits?.onLook?.((look) => {
      if (!storeUnitLook(look, localStorage)) return
      get().syncFromWindow({
        theme: { lang: resolveInitialLang(), skin: resolveInitialSkin(), bg: resolveInitialBg(), modePref: resolveInitialModePref(),
          seed: readSeed(), bgSeed: readBgSeed(), signal: readSignal(), glass: readGlass(), glassWindow: readGlassWindow(), flat: readFlat(), ambient: readAmbient() },
        prefs: Object.fromEntries(Object.entries(look).filter(([k]) => !k.startsWith('forsion_theme') && !k.startsWith('forsion_glass'))),
      })
    })
  } catch { /* 无 preload */ }
  // 偏好=system(或被主题强制 system)时,跟随 OS 明暗实时切换。监听器只装一次(store 工厂只跑一次)。
  try {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onSysChange = (): void => {
      const s = get()
      const eff = langForcedScheme(s.lang) ?? s.modePref
      if (eff !== 'system') return
      const next = systemMode()
      if (next === s.mode) return
      void withModeTransition(() => {
        try { localStorage.setItem('forsion_theme', next) } catch { /* private mode */ }
        set({ mode: next })
      })
    }
    if (mq.addEventListener) mq.addEventListener('change', onSysChange)
    else mq.addListener(onSysChange) // 老 WebKit 兜底
  } catch { /* 无 matchMedia:system 偏好退化为首屏解析后固定 */ }

  const initialLang = resolveInitialLang()
  // 首帧脚本读 localStorage 抛错时会整段跳过、不设 data-glass(CSS 当它开着);这里按同一规则补上,
  // 免得 Windows 上设置显示「关」而界面在磨砂。只落 DOM,不写存储。
  const initialGlass = readGlass()
  try { document.documentElement.dataset.glass = initialGlass ? 'on' : 'off' } catch { /* ignore */ }
  const initialGlassWindow = readGlassWindow()
  try { document.documentElement.dataset.glassWindow = initialGlassWindow ? 'on' : 'off' } catch { /* ignore */ }
  return {
    lang: initialLang,
    skin: resolveInitialSkin(),
    bg: resolveInitialBg(),
    mode: resolveInitialEffectiveMode(), // 含 forced_scheme hint,与首屏一致(codex High-1)
    modePref: resolveInitialModePref(),  // 用户偏好(不含强制),换走锁定主题后恢复它
    // 磁盘主题的清单要等 initThemes 才到;首帧先认上次留下的 forced_scheme 提示(mode 那行也是按它解析的),
    // 否则这段时间里「没锁」会让 Space 自己的明暗偏好先生效、清单到了再变回去。
    modeLocked: langForcedScheme(initialLang) !== undefined || hasForcedSchemeHint(),
    seed: readSeed(),
    bgSeed: readBgSeed(),
    signal: readSignal(),
    glass: initialGlass,
    glassWindow: initialGlassWindow,
    flat: readFlat(),
    ambient: (migrateLegacyAmbient(), readAmbient()),
    themesVersion: 0,
    // 换语言时顺手切 / 还原语言自带的配色(manifest.palette,Genesis 2.0;见 theme/languagePalette.ts)。只在这两个用户动作里。
    applyWelcomeLanguage: () => {
      const { lang, skin, bg, seed, modePref } = get()
      const next = paletteForLanguageSwitch(lang, 'genesis-2', skin, bg)
      apply('genesis-2', next.skin, next.bg, modePref, seed)
      notify()
    },
    setLang: (lang) => {
      if (lang !== get().lang) markLanguageChosen()
      const { skin, bg } = paletteForLanguageSwitch(get().lang, lang, get().skin, get().bg)
      themeTelemetry(get(), { lang }); apply(lang, skin, bg, get().modePref, get().seed); notify()
    },
    // 成就打点只在用户显式换主题/配色的动作里(setTheme/setSkin/setBg);严禁挪进 apply——启动初始化也走 apply 会误计。
    // 遥测的设置改动(themeTelemetry)同理:只在这几个用户动作里报,启动 / 跨窗同步(initThemes / syncFromWindow)不报。
    setSkin: (skin) => { track('theme.change'); themeTelemetry(get(), { skin }); apply(get().lang, skin, get().bg, get().modePref, get().seed); notify() },
    setBg: (bg) => { track('theme.change'); themeTelemetry(get(), { bg }); apply(get().lang, get().skin, bg, get().modePref, get().seed); notify() },
    // 主题锁定 colorScheme 时,用户改不动明暗(setModePref 忽略);过渡动画仅在真正切换时放。
    // 用户显式动作 → persistPref 写入偏好(apply 不写,见 Medium-1)。
    setModePref: (pref) => {
      if (langForcedScheme(get().lang)) return Promise.resolve()
      if (pref === get().modePref) return Promise.resolve()
      themeTelemetry(get(), { pref })
      persistPref(pref)
      return withModeTransition(() => { apply(get().lang, get().skin, get().bg, pref, get().seed); notify() })
    },
    setTheme: (lang, skin0, bg0, pref) => {
      if (lang !== get().lang) markLanguageChosen()
      const { skin, bg } = paletteForLanguageSwitch(get().lang, lang, skin0, bg0)
      track('theme.change'); themeTelemetry(get(), { lang, skin, bg, pref }); persistPref(pref); apply(lang, skin, bg, pref, get().seed); notify()
    },
    setSeed: (seed) => { apply(get().lang, 'custom', get().bg, get().modePref, seed); notify() },
    // 只更新 seed 值 + 持久化(若当前是 custom 则即时重应用);不强行切到 custom——对齐 App.tsx onSeedChange。
    setSeedValue: (seed) => {
      try { localStorage.setItem('forsion_theme_seed', seed) } catch { /* ignore */ }
      set({ seed })
      // 背景轴为 custom 且未单独设背景色时,背景「跟随主题色」—— 故换 seed 也要重跑背景一侧。
      notify()
    },
    setBgSeedValue: (bg) => {
      set({ bgSeed: bg })
      // 非 custom 时也保存，之后切到 custom 生效。
      try {
        if (bg) localStorage.setItem('forsion_theme_bg_seed', bg)
        else localStorage.removeItem('forsion_theme_bg_seed')
      } catch { /* ignore */ }
      notify()
    },
    setSignal: (signal) => {
      track('theme.change')
      try {
        if (signal) localStorage.setItem('forsion_theme_signal', signal)
        else localStorage.removeItem('forsion_theme_signal')
      } catch { /* ignore */ }
      set({ signal })
      notify()
    },
    setGlass: (on) => { applyGlass(on); notify() },
    setGlassWindow: (on) => { applyGlassWindow(on); notify(undefined, on) },
    setFlat: (on) => { applyFlat(on); notify() },
    setAmbient: (on) => {
      applyAmbient(on)
      try { localStorage.setItem('forsion_theme_ambient', on ? 'on' : 'off') } catch { return }
      notify(on)
    },
    // 快捷明暗(ribbon/命令面板/插件):主题锁定时静默无效;否则翻到当前落地明暗的反面(显式覆盖 system)。
    toggleMode: () => { if (get().modeLocked) return Promise.resolve(); return get().setModePref(get().mode === 'dark' ? 'light' : 'dark') },
    cycleSkin: () => {
      const i = SKIN_IDS.indexOf(get().skin)
      get().setSkin(SKIN_IDS[(i + 1) % SKIN_IDS.length])
    },
    cycleLang: () => {
      const langs = listLanguages().map((e) => e.manifest.id)
      if (!langs.length) return
      const i = langs.indexOf(get().lang)
      get().setLang(langs[(i + 1) % langs.length])
    },
    initThemes: async (persistedLang) => {
      refreshVisualTheme() // Apply bundled Space overrides before the first React frame.
      const list = await fetchDiskThemes()
      if (list.length) mergeDiskThemes(list)
      // 承接首屏:持久化语言若是刚合并的磁盘主题(首屏被回退到缺省语言),现重应用其结构。
      // 走 apply(而非裸 applyTheme):磁盘 manifest 此刻才可见,借它按 colorScheme 强制/解锁明暗
      //(如锁了 colorScheme 的磁盘主题,首屏还不知道要锁,合并后这里才补上——配合 forced_scheme 首屏 hint 防闪)。
      const persisted = persistedLang && hasLanguage(persistedLang) ? persistedLang : get().lang
      // 主进程把改过的旧 Soft 另存成了 soft-custom:正用 soft 的人(含单独设了 soft 的 Space)切过去,观感不变;
      // 用户之后自己换过语言(setLang / setTheme 里 markLanguageChosen)就不再切。
      const adopted = adoptMigratedLanguage(list, persisted, useSpaceAppearance.getState().byId, hasLanguage)
      for (const s of adopted.spaces) setSpaceAppearance(s.id, s.appearance)
      apply(adopted.lang, get().skin, get().bg, get().modePref, get().seed)
      set({ themesVersion: get().themesVersion + 1 })
    },
    reloadThemes: async () => {
      clearDiskThemes()
      removeInjectedThemeStyles() // 清掉旧注入,让编辑过的 CSS 能重建
      const list = await fetchDiskThemes()
      if (list.length) mergeDiskThemes(list)
      const target = hasLanguage(get().lang) ? get().lang : DEFAULT_LANG // 当前语言被删 → 回退缺省语言
      // 同样走 apply:用户编辑了 theme.json 的 colorScheme 后重载即生效。
      apply(target, get().skin, get().bg, get().modePref, get().seed)
      set({ themesVersion: get().themesVersion + 1 })
      // 不 notify:别的窗口的 registry 里没有刚被编辑的磁盘主题,重放只会被 hasLanguage 回落成默认。
    },
    syncFromWindow: (payload) => {
      if (payload?.spaceAppearance) {
        // 只当「这个 Space 变了」的信号:值以同源存储为准(见 spaceAppearanceStore)。
        receiveSpaceAppearance(payload.spaceAppearance)
        const lang = payload.spaceAppearance.appearance.lang
        if (lang && !hasLanguage(lang)) void fetchDiskThemes().then((list) => {
          if (list.length) { mergeDiskThemes(list); set({ themesVersion: get().themesVersion + 1 }) }
        })
      }
      // 字体 / 缩放 / 丝滑光标 / 界面语言 / 主题旋钮那半:与主题轴同一条广播,各自的 applier 重放。
      applyPrefs(payload?.prefs)
      const p = payload?.theme
      if (!p) return
      // Only an explicit tint change signals peers. Re-read shared storage so a
      // delayed notification cannot undo a newer choice or persist the default.
      if (typeof p.ambient === 'boolean') applyAmbient(readAmbient(get().ambient))
      // 磁盘主题可能是**别的窗口刚装上 / 刚编辑**的,本窗 registry 里还没有它:直接重放会被 hasLanguage
      // 判为非法而保留现状 —— 症状与本次修的 bug 一模一样(只有设置窗变色)。先重扫一遍磁盘再重放。
      if (typeof p.lang === 'string' && !hasLanguage(p.lang)) {
        void fetchDiskThemes().then((list) => {
          if (list.length) { mergeDiskThemes(list); set({ themesVersion: get().themesVersion + 1 }) }
          replayFromWindow(p)
        })
        return
      }
      replayFromWindow(p)
    },
  }
})

/** Visual consumers read this projection. Settings and commands keep the global
 * store, so entering a Space never persists or broadcasts its effective axes. */
// 取色开关不进首帧脚本(三端各有一份 index.html):它管的 .shell 要等 React 挂载才出现,而本模块那时早已求值,
// 在这里把属性落到 <html> 上就不会闪。
try { document.documentElement.dataset.ambient = useTheme.getState().ambient ? 'on' : 'off' } catch { /* 无 DOM(测试) */ }

export const useVisualTheme = create<ThemeState>(() => useTheme.getState())

function refreshVisualTheme(previousSpace?: string): void {
  const global = useTheme.getState()
  const kind = typeof location === 'undefined' ? '' : new URLSearchParams(location.search).get('window')
  // Settings / independent View windows have no Space; they retain global appearance.
  const spaceId = !kind || kind === 'mini' ? useSpaceStore.getState().activeSpaceId : ''
  const local = useSpaceAppearance.getState().byId[spaceId]
  const effective = resolveSpaceAppearance(global, local)
  const visual = { ...global, ...effective }
  if (typeof document !== 'undefined') {
    const root = document.documentElement
    // 同一套外观跨 Space 只换设置归属。首帧、主题重载和系统变化仍完整应用。
    if (previousSpace !== undefined && root.dataset.spaceAppearance === previousSpace && shallow(visual, useVisualTheme.getState())) {
      root.dataset.spaceAppearance = spaceId
      return
    }
    applyTheme(effective.lang, effective.skin, effective.bg, effective.mode, {
      customColor: effective.seed, customBg: effective.bgSeed, signal: global.signal, persist: false,
    })
    root.dataset.spaceAppearance = spaceId
  }
  useVisualTheme.setState(visual)
}

const refresh = () => refreshVisualTheme()
useTheme.subscribe(refresh)
useSpaceAppearance.subscribe(refresh)
useSpaceStore.subscribe((next, prev) => { if (next.activeSpaceId !== prev.activeSpaceId) refreshVisualTheme(prev.activeSpaceId) })
try { window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', refresh) } catch { /* old WebKit */ }

/** Ribbon shortcut changes a locally selected mode in that Space; inherited modes
 * keep following the global toggle. Agent/global settings still use useTheme. */
export function toggleVisibleMode(): Promise<void> {
  const visible = useVisualTheme.getState()
  if (visible.modeLocked) return Promise.resolve()
  const id = typeof document === 'undefined' ? '' : document.documentElement.dataset.spaceAppearance || ''
  const local = useSpaceAppearance.getState().byId[id]
  const mode = visible.mode === 'dark' ? 'light' : 'dark'
  // 全局语言锁了明暗、而本 Space 换成了不锁的语言:全局 setModePref 会直接返回(那条闸管着设置 / 引导 / Agent 命令,
  // 不在这里放松),按钮就成了摆设。这时把明暗记在本 Space 上。
  if (id && (local?.modePref !== undefined || useTheme.getState().modeLocked)) {
    // 回调晚一帧才跑:重读而不是展开点击那一刻的值,别把另一个窗口刚「恢复全局外观」删掉的覆盖写回去。
    return withModeTransition(() => { setSpaceAppearance(id, { ...useSpaceAppearance.getState().byId[id], modePref: mode }) })
  }
  return useTheme.getState().setModePref(mode)
}
