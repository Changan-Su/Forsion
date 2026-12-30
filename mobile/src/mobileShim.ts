/**
 * Tangu Mobile 垫片:把 WebView 伪装成极简「外部后端」host,让复用的 desktop 渲染层零改云连。
 *
 * 两条路(installMobileShim 异步):
 * - **native(Capacitor/Android)**:token 走 @capacitor/preferences 安全存储;无 token → 系统浏览器开
 *   Forsion 登录页,深链 tangu://auth-callback?token=… 回跳(见 capacitorAuth.ts)。API 基址缺省烤入
 *   生产网关(location.origin=https://localhost 不能同源),VITE_API_ORIGIN 覆盖。
 * - **web(dev/preview)**:localStorage token + 同源/代理 /auth 跳转(等价 webShim),便于不出包快速联调。
 *
 * 其余 host 能力(文件系统/providers/mcp/market…)缺省 → 共享组件 `window.tangu?.X` 可选链自然隐藏。
 *
 * **更新检查是例外**(2026-09-15 补):`checkForUpdates`/`onUpdaterStatus`/`downloadUpdate` 三件
 * 共享 UI(bootstrap 的启动静默检查→自动弹「更新」页、设置-关于的按钮)全靠可选链探测,移动端缺席
 * = 装了旧版也永远没有任何提示。安装仍由系统完成(下载 APK 手动安装),故不实现 installUpdate。
 */
import { Capacitor, registerPlugin } from '@capacitor/core'
import { App } from '@capacitor/app'
import { Browser } from '@capacitor/browser'
import { InAppBrowser, ToolbarPosition, iOSViewStyle, iOSAnimation } from '@capacitor/inappbrowser'
import { registerMessages, translate } from '@/i18n'
import { APP_VERSION } from '@/changelog'
import { isNewer, isPrerelease } from '../../desktop/shared/updateVersion'
import {
  parseMainland, parseSourcePref, parseWebsiteInstallers, pickLatest, selectGitHubRelease, sourceOrder,
  type SideAnswer, type SourceVersions, type UpdateSourcePref,
} from '../../desktop/shared/updateSource'
import { quotaEntry } from '../../desktop/shared/telemetryKeys'
import { clearCloudAccountCache, syncCloudAccountCache } from '@/services/cloudAccountCache'
import { isNative, apiBase, forsionWebOrigin, getStoredToken, clearStoredToken, startNativeLogin, bindDeepLinkAuth, NATIVE_AUTH_CHANGE, refreshStoredToken, clientTag } from './capacitorAuth'
import { createUnitBridge, type ForsionUnitPlugin } from './unitBridge'
import { NATIVE_DOWNLOAD_MAX_BYTES } from '@/services/nativeDownload'
import { cloudVoiceInput } from '@/services/voiceInputStream'
import type { OpenVoiceInput } from '../../desktop/shared/voiceInputStream'
import { createSaveDownload, iosFileName, savedToAccount, type ForsionDownloadsPlugin } from './saveDownload'
import { createCloudFetch } from './cloudFetch'
import { createSocialShare, type SocialSharePlugin } from '@/services/socialShare'
import { createMobileAccount } from './pluginAccount'
import { pickAndroidApk } from './releaseApk'
// 只有本机记号和纯逻辑(类型以外不带依赖),登录前读「走没走过引导」用。
import { readPhoneGuideKeys } from '@/components/onboarding/phoneGuide'

// 语音转写失败时给用户看的话。服务端的 detail 只有中文(brain-api/routes.ts),不原样透出,按状态码换成这几句。
registerMessages({
  'mobile.voice.signin': { zh: '请先登录，再用语音输入', en: 'Sign in to use voice input' },
  'mobile.voice.quota': { zh: '额度不够，这段语音没有转写', en: 'Not enough quota — this recording was not transcribed' },
  'mobile.voice.tooLong': { zh: '这段录音太长了，分几段说', en: 'That recording is too long — try shorter takes' },
  'mobile.voice.offline': { zh: '连不上服务器，这段语音没有转写', en: 'Could not reach the server — this recording was not transcribed' },
  'mobile.voice.failed': { zh: '语音转写失败（{code}）', en: 'Voice transcription failed ({code})' },
})
const voiceError = (status: number): string =>
  status === 401 ? translate('mobile.voice.signin')
    : status === 402 ? translate('mobile.voice.quota')
    : status === 413 ? translate('mobile.voice.tooLong')
    : status === 0 ? translate('mobile.voice.offline')
    : translate('mobile.voice.failed', { code: status })

const TOKEN_KEY = 'forsion_token'
// 本机偏好(默认模型 / 生图模型 / 上次审批档与思考档…)。移动端没有引擎的 ~/.tangu/config.json,
// 缺了这份落盘,设置页每一项都是「点了有勾、重启回默认」的假保存(mobileEntry 的丝滑光标同款病)。
const PREFS_KEY = 'forsion_mobile_config'
// 连接身份一律由垫片现算,永不接受落盘覆盖:native 的 token 刻意住 Capacitor Preferences,
// 放任 `{token}` 的 patch 镜像进 localStorage 等于自己开一道后门。
const IDENTITY_KEYS = ['mode', 'backendUrl', 'token', 'cloudUrl', 'cloudApiBase', 'sandbox']

function readPrefs(): Record<string, unknown> {
  try {
    const v = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}')
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
  } catch { return {} }
}

function readWebToken(): string {
  try { return localStorage.getItem(TOKEN_KEY) || '' } catch { return '' }
}
function gotoWebLogin(force = false): void {
  const ret = location.origin + (import.meta.env.BASE_URL || '/')
  location.replace('/auth?redirect=' + encodeURIComponent(ret) + '&app=tangu-mobile' + (force ? '&logout=1' : ''))
}

/** 用 token + 后端基址装 window.tangu(两条路共用)。login/logout 落点按 native/web 分。 */
function setWindowTangu(backendUrl: string, token: string, native: boolean): void {
  // P1-K6 S1:两个基址分家。cloudApiBase = Forsion 云端 API(登录态 / 额度 / 名册 / 更新源 / 云桥),
  // backendUrl = 本端引擎。手机的 home 引擎就是云网关,所以今天两者同值;引擎切到「我的电脑」时只换 backendUrl。
  // 云端读者一律读 cloudApiBase(源码守卫:desktop/frontend/src/services/engine/cloudBase.test.ts)。
  const cloudApiBase = backendUrl
  const origFetch = window.fetch.bind(window)
  // P1-K8:手机作为 Unit —— 远端引擎请求经原生中继(调用方票只在原生)+ 本机登记三件。启动即握手:断言原生 apiBase === cloudApiBase、
  // 并让原生收掉上一个页面遗留的在途中继。web 路径(dev / preview)不装中继(没有原生身份,同 Genesis web 走原 fetch)。
  const nativeUnit = native ? registerPlugin<ForsionUnitPlugin>('ForsionUnit') : null
  const unit = createUnitBridge(cloudApiBase, nativeUnit, location.origin)
  syncCloudAccountCache(cloudApiBase, token)
  const authListeners = new Set<() => void>()

  const authStatus = async (): Promise<Record<string, unknown>> => {
    const base = { cloudUrl: cloudApiBase, tokenSource: 'config' as const }
    if (!token) return { ...base, loggedIn: false, tokenValid: null, username: null, tokenSource: null }
    const requestToken = token
    try {
      const r = await origFetch(`${cloudApiBase}/auth/me`, { headers: { Authorization: `Bearer ${token}` } })
      if (r.status === 401 || r.status === 403) return { ...base, loggedIn: false, tokenValid: false, username: null }
      if (!r.ok) return { ...base, loggedIn: true, tokenValid: null, username: null }
      const u = await r.json().catch(() => ({} as Record<string, unknown>))
      if (requestToken !== token) return { ...base, loggedIn: false, tokenValid: null, username: null }
      return { ...base, loggedIn: true, tokenValid: true, userId: u.id ?? u.userId ?? null, username: u.username ?? null, nickname: u.nickname ?? null, avatar: u.avatar ?? null, membershipTier: (u as { membershipTier?: unknown }).membershipTier ?? null }
    } catch {
      return { ...base, loggedIn: true, tokenValid: null, username: null }
    }
  }

  const login = async (): Promise<void> => { if (native) await signInNative({ force: true }); else gotoWebLogin(true) }
  const logout = async (expected?: string): Promise<void> => {
    if (native && !await clearStoredToken(expected)) { location.reload(); return }
    token = ''
    clearCloudAccountCache()
    authListeners.forEach((listener) => { try { listener() } catch { /* isolated */ } })
    if (!native) { try { localStorage.removeItem(TOKEN_KEY) } catch { /* ignore */ } }
    await login()
  }

  // /account 与 /pay 是 Forsion 站点的**网页**(与登录页 /auth 同一处),不在 `/api` 下 ——
  // 拿 cloudApiBase 拼会得到 /api/account = 404 =「个人中心无法跳转」。用网页源。
  const webOrigin = forsionWebOrigin()
  // 外开页面:native 走系统浏览器(Capacitor Browser),web 新标签。带 token 是账号中心的登录交接方式(桌面同款)。
  const openExternal = async (url: string): Promise<{ ok: boolean }> => {
    if (native) { try { await Browser.open({ url }) } catch { /* ignore */ } }
    else window.open(url, '_blank', 'noopener')
    return { ok: true }
  }

  /** 设备页(Forsion Unit)专用:开在**本 app 内的 WebView**,不是系统浏览器。
   *
   *  与 openExternal 分家的理由:账号中心 / 付费页是 Forsion 自己的网页,交给系统浏览器天经地义;
   *  而设备页是「用另一台设备的 Forsion」——被弹进 Chrome 自定义标签页(带 ✕ ∨ 分享 翻译 那条壳)
   *  观感上就是**离开了 App**,与桌面端「整个主区切过去」(UnitRemoteSurface)完全不是一回事,
   *  用户 2026-09-03 实报。
   *
   *  为什么必须是插件而不是 iframe:app 自己跑在 `https://localhost`(androidScheme),LAN 页是
   *  `http://<ip>:<port>` → mixed content 直接被拦;中转那侧的隧道 cookie 是 `SameSite=Lax`,
   *  跨站 iframe 根本不发 → 框里恒 401。插件开的是**顶级导航**,两条路都天然成立。
   *
   *  ⚠️ clearCache / clearSessionCache 必须为 false:中转是靠引导页换来的 HttpOnly cookie 进隧道的,
   *     清了 = 每次开都退回「请先登录」。
   *  ⚠️ android.hardwareBack:true —— 返回键先在 WebView 历史里后退,没得退了才关掉。这是原生视图、
   *     不是 DOM 浮层,`forsion:mobile-back` 那条契约管不到它。 */
  const openUnitPage = async (url: string): Promise<{ ok: boolean }> => {
    if (!native) { window.open(url, '_blank', 'noopener'); return { ok: true } }
    // ⚠️ 地址栏(showURL)只对**我们自己的中转页**关:那条 URL 带 `#token=`,显出来等于把登录态
    //    摆在屏幕上。LAN 直连 / 手输地址是**明文 http 的第三方来源**,名册里的 lanUrl 是对方设备
    //    自报的、手输的更是用户现敲的 —— 把它们塞进一个没有地址栏的 Forsion 外壳里,等于替一个
    //    来源不明的页面背书(Codex 评审 medium)。这两种一律露出 scheme + host。
    await InAppBrowser.openInWebView({
      url,
      options: {
        showURL: !url.startsWith(cloudApiBase),
        showToolbar: true,       // 只为那枚关闭钮:全屏无出口 = 只能杀进程
        clearCache: false,
        clearSessionCache: false,
        mediaPlaybackRequiresUserAction: false,
        closeButtonText: translate('common.close'),
        toolbarPosition: ToolbarPosition.TOP,
        showNavigationButtons: false, // 设备页自带导航;前进/后退钮只会和它打架
        leftToRight: false,
        android: { allowZoom: false, hardwareBack: true, pauseMedia: true },
        iOS: {
          allowOverScroll: false,
          enableViewportScale: false,
          allowInLineMediaPlayback: true,
          surpressIncrementalRendering: false,
          viewStyle: iOSViewStyle.FULL_SCREEN,
          animationEffect: iOSAnimation.COVER_VERTICAL,
          allowsBackForwardNavigationGestures: true,
        },
      },
    })
    return { ok: true }
  }
  // 账号菜单的云端调用(电文形状对齐 electron 的 account:quota / account:useResetCard —— AccountCard 靠
  // `window.tangu?.accountQuota` 探测本能力,此前移动端缺席 → 点头像走 openAccountCenter 也缺席 = 点了没反应)。
  // ⚠️ cloudApiBase 已经含 `/api`(= apiBase()),path 一律从 `/api` **之后**写起。
  //    写成 '/api/token-quota/my' 会拼出 /api/api/… = 404 =「额度加载失败」(2026-08-08 实翻)。
  const cloudJson = async (method: string, path: string, body?: unknown): Promise<{ status: number; json: unknown }> => {
    if (!token) return { status: 401, json: null }
    try {
      const r = await origFetch(`${cloudApiBase}${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      })
      return { status: r.status, json: await r.json().catch(() => null) }
    } catch (e) {
      return { status: 0, json: { detail: String((e as Error)?.message || e) } }
    }
  }

  // ── 更新检查 ──────────────────────────────────────────────────────────────
  // 规则同桌面(desktop/shared/updateSource.ts):看哪边的版本、从哪边下,都按「更新来源」(自动 / 官网 / GitHub)。
  // 官网看 `/website/config` 的安卓安装包(大陆可达,下载走 dl.forsion.net);GitHub 看 release,而且里面要有 APK 才算数
  // (build-android 失败时 release 里可能压根没有 APK)。
  // 全程不抛:bootstrap 用 `void checkForUpdates()`,抛出去就是 unhandledrejection(移动端 e2e 直接红)。
  type UpdStatus = { installedVersion?: string; phase: string; version?: string; error?: string; source?: 'website' | 'github'; canSwitch?: boolean; sourceVersions?: SourceVersions }
  const updListeners = new Set<(st: UpdStatus) => void>()
  let updStatus: UpdStatus = { phase: 'idle' }
  type ApkSource = 'website' | 'github'
  let apk: { version: string; source: ApkSource; urls: Partial<Record<ApkSource, string>> } | undefined
  const openApkUpdate = async (version: string, source: ApkSource | 'auto'): Promise<boolean> => {
    if (!apk || version !== apk.version || updStatus.phase !== 'available') return false
    const url = apk.urls[source === 'auto' ? apk.source : source]
    if (!url) return false
    try {
      if (native) await Browser.open({ url })
      else window.open(url, '_blank', 'noopener')
      return true
    } catch { return false }
  }
  /** 两边现在各是什么版本(emitUpd 统一带上);没答上的那边没有这一格 */
  let sourceVersions: SourceVersions = {}
  const emitUpd = (next: UpdStatus): UpdStatus => {
    const st = { ...next, sourceVersions: Object.keys(sourceVersions).length ? sourceVersions : undefined }
    updStatus = st
    for (const cb of updListeners) { try { cb(st) } catch { /* 一个订阅者炸了不连累别人 */ } }
    return st
  }

  /** 装机版本。本机 gradle 缺省 "1.0"、非 tag 的 CI 构建是 "0.0.0-ci.N" —— 都不是发布号,退回包内 CHANGELOG。 */
  const installedVersion = async (): Promise<string> => {
    try {
      const v = (await App.getInfo()).version
      if (v && /^\d+\.\d+\.\d+/.test(v) && !/-ci\./.test(v)) return v
    } catch { /* web(dev/preview)没有 Capacitor */ }
    return APP_VERSION
  }

  /** 取一份 JSON;失败(超时 / 断网 / 非 2xx / 坏 JSON)返回 null —— 调用方要能区分「没答上」和「答了没有新版」。 */
  const getJson = async (url: string, ms = 6000): Promise<any> => {
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), ms)
    try {
      const r = await origFetch(url, { signal: ac.signal })
      return r.ok ? await r.json() : null
    } catch { return null } finally { clearTimeout(timer) }
  }
  /** 一个 GitHub release 里的安卓本体 APK(伴随包 Hands 不算)。 */
  const apkAsset = (rel: any): string => {
    const asset = pickAndroidApk(rel?.assets)
    return String(asset?.browser_download_url || '')
  }

  const updaterPrefs = (): { beta?: unknown; source?: unknown } => (readPrefs().updater as { beta?: unknown; source?: unknown } | undefined) ?? {}
  type ApkVersion = { version: string; url: string }
  let updInflight: Promise<UpdStatus> | null = null
  /** 在途的检查还没出结果时改了更新来源:它查到的不作数,setUpdateSource 等它结束后按新的来源重查 */
  let superseded = false
  let versionsSeq = 0
  const runCheck = async (): Promise<UpdStatus> => {
    // iOS 只能经 App Store / TestFlight 更新:这里查到的是安卓安装包,不能拿来提示。
    if (Capacitor.getPlatform() === 'ios') return emitUpd({ phase: 'not-available' })
    apk = undefined
    const seq = ++versionsSeq
    emitUpd({ phase: 'checking' })
    try {
      const current = await installedVersion()
      const beta = updaterPrefs().beta === true
      const pref = parseSourcePref(updaterPrefs().source)
      const GH = 'https://api.github.com/repos/Changan-Su/Forsion/releases'
      // ⚠️ cloudApiBase 已含 /api,路径从 /api 之后写起(同 cloudJson 的坑)。两边同时查。
      const siteAnswer = getJson(`${cloudApiBase}/website/config`).then(parseWebsiteInstallers)
      const releases = getJson(beta ? GH : `${GH}/latest`)
      /** 没有 APK 资产 = 这个 tag 的 build-android 挂了(它不阻断发版),当这一版不存在。 */
      const githubSide = async (onlyPre: boolean): Promise<SideAnswer<ApkVersion>> => {
        const body = await releases
        if (!body) return undefined
        const rel = selectGitHubRelease(body, beta, onlyPre, item => !!apkAsset(item))
        return rel && { version: rel.version, url: apkAsset(rel.release) }
      }
      const githubAnswer = githubSide(false)
      const site = await siteAnswer
      const siteVersion = site?.android?.version
      // 官网答了、没挂安卓包 = 官网没有新版可提示(不是没答上)。
      const website: SideAnswer<ApkVersion> = !site ? undefined
        : siteVersion && (beta || !isPrerelease(siteVersion)) ? { version: siteVersion, url: `${cloudApiBase}/website/download/android` } : null
      const record = (github: SourceVersions['github']): void => {
        sourceVersions = { ...(website !== undefined ? { website: website && website.version } : {}), ...(github !== undefined ? { github } : {}) }
      }
      let github: SideAnswer<ApkVersion>
      let githubPre: SideAnswer<ApkVersion>
      if (pref === 'website' && !beta && website !== undefined) {
        // 官网答上就够定了,不等 GitHub;它的版本只用来显示,到了再补
        record(sourceVersions.github)
        void githubAnswer.then(late => { if (seq === versionsSeq) { record(late && late.version); emitUpd(updStatus) } })
      } else {
        github = await githubAnswer
        if (pref === 'website' && beta) githubPre = await githubSide(true)
        record(github && github.version)
      }
      if (superseded) return updStatus // 停在「检查中」,紧接着按新的来源重查
      const latest = pickLatest(pref, { website, github, githubPre })
      // **两个源都没答上**(离线 / 网关挂了 + GitHub 在大陆不可达)不能报「已是最新版」——
      // 那会把一次失败伪装成「检查过了,没新版」,用户永远等不到提醒(Codex 09-15)。
      if (latest === undefined) return emitUpd({ phase: 'error', error: translate('about.update.unreachable') })
      if (!latest || !isNewer(latest.version, current)) return emitUpd({ phase: 'not-available' })
      const { version } = latest
      const urls: Partial<Record<ApkSource, string>> = {}
      if (website?.version === version) urls.website = website.url
      for (const side of [github, githubPre]) if (side?.version === version) urls.github = side.url
      // 只在两边都有、又选了「自动」时才用得上地区
      const region = pref === 'auto' && urls.website && urls.github ? parseMainland(await getJson(`${cloudApiBase}/auth/region`, 3000)) : null
      if (superseded) return updStatus
      const source = sourceOrder(pref, region).find(side => urls[side])!
      apk = { version, source, urls }
      // 官网有、GitHub 最高的不是这一版:到同一个 tag 上找 APK,找到了才能换。GitHub 慢或连不上不拖住提醒。
      if (!urls.github) {
        void getJson(`${GH}/tags/v${version}`).then(rel => {
          const url = rel?.tag_name === `v${version}` && !rel.draft ? apkAsset(rel) : ''
          if (!url || apk?.urls !== urls || updStatus.phase !== 'available') return
          urls.github = url
          emitUpd({ ...updStatus, canSwitch: true })
        })
      }
      return emitUpd({ phase: 'available', version, source, installedVersion: current, canSwitch: !!urls.website && !!urls.github })
    } catch (e) {
      return emitUpd({ phase: 'error', error: String((e as Error)?.message || e) })
    }
  }
  /** 启动静默检查与「更新」页打开时的检查会撞在一起:复用在途那一次,避免后发先至把 available 覆盖回 not-available。 */
  const checkForUpdates = (): Promise<UpdStatus> => {
    if (!updInflight) updInflight = runCheck().finally(() => { updInflight = null })
    return updInflight
  }
  /** 长期设置「更新来源」,存在本机偏好的 updater.source;存好马上按新的来源重查。本机偏好读不出来时不写,免得把别的设置冲掉。 */
  const setUpdateSource = async (v: UpdateSourcePref): Promise<{ ok: boolean }> => {
    try {
      const raw = localStorage.getItem(PREFS_KEY)
      const prefs = raw ? JSON.parse(raw) : {}
      if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs)) return { ok: false }
      localStorage.setItem(PREFS_KEY, JSON.stringify({ ...prefs, updater: { ...prefs.updater, source: parseSourcePref(v) } }))
    } catch { return { ok: false } }
    if (updInflight) {
      superseded = true
      void updInflight.then(() => { superseded = false; void checkForUpdates() })
    } else void checkForUpdates()
    return { ok: true }
  }

  // 身份字段压在最后:落盘偏好(可能是旧号 / 被人改过的 localStorage)绝不该盖掉连接与鉴权。
  // realtimeModelUnset = 从没动过语音通话那个开关(键不在落盘偏好里;与桌面 main.ts 同一个判法)→ 已登录就默认用云端的通话模型
  // (口径在共享渲染层的 services/realtimeModel.ts)。写过(选了模型,或关掉 = 存了 '')就听他的。
  const config = (): Record<string, unknown> => {
    const prefs = readPrefs()
    return {
      modelId: '', ...prefs, realtimeModelUnset: !('realtimeModelId' in prefs), ttsModelUnset: !('ttsModelId' in prefs),
      mode: 'external', backendUrl, token, cloudUrl: cloudApiBase, cloudApiBase, sandbox: 'none',
    }
  }

  const ios = native && Capacitor.getPlatform() === 'ios'
  const saveDownload = native ? createSaveDownload(registerPlugin<ForsionDownloadsPlugin>('ForsionDownloads'), { maxBytes: NATIVE_DOWNLOAD_MAX_BYTES, ...(ios ? { fileName: iosFileName } : {}) }) : undefined
  const account = createMobileAccount({
    cloudApiBase: () => cloudApiBase, token: () => token, status: authStatus, login, logout,
    onAuthChanged: (cb) => { authListeners.add(cb); return () => { authListeners.delete(cb) } },
    fetch: (input, init) => origFetch(input, init),
    async saveDownload(blob, name) {
      if (ios && saveDownload) return savedToAccount(saveDownload(name, blob.type, blob))
      try {
        if (saveDownload) await saveDownload(name, blob.type, blob)
        else {
          const url = URL.createObjectURL(blob), a = document.createElement('a')
          a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove()
          setTimeout(() => URL.revokeObjectURL(url), 30_000)
        }
        return { ok: true }
      } catch (e) { return { ok: false, error: String((e as Error)?.message || e) } }
    },
  })
  ;(window as unknown as { tangu: unknown }).tangu = {
    cloudWeb: true,
    mobile: true,
    mobilePlatform: native && Capacitor.getPlatform() === 'ios' ? 'ios' : 'android',
    // A failed anonymous card request must not trigger the signed-in session's 401 handler.
    socialShare: native && Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('SocialShare')
      ? createSocialShare(registerPlugin<SocialSharePlugin>('SocialShare'), cloudApiBase, origFetch)
      : undefined,
    account,
    // 这台设备上没有本机引擎(聊天接的是云端,或隧道到「我的电脑」—— 那也不是本机)。共享渲染层据此不把
    // 只有本机引擎才有的接口挂给插件(ctx.automation:规则存在引擎的本机档案里,云端引擎答 404)。
    executionCapabilities: { host: false },
    // 桌面图标能跟随内置应用图标(只有 App 里有;设置页据此出那一行说明,实际切换在 launcherIcon.ts)。
    launcherIcon: (native && Capacitor.isPluginAvailable('LauncherIcon')) || undefined,
    getConfig: async () => config(),
    // 契约同 electron 的 config:set —— 并入并回全份快照。共享渲染层的 patchConfig / rememberDefaults /
    // setDefaultModel 都打这里,移动端此前整个缺席(可选链不短路 → 直接 TypeError,见 e2e:settingscfg)。
    setConfig: async (patch: Record<string, unknown>) => {
      const next = { ...readPrefs(), ...(patch || {}) }
      for (const k of IDENTITY_KEYS) delete next[k]
      try { localStorage.setItem(PREFS_KEY, JSON.stringify(next)) } catch { /* private mode:本次会期内仍生效 */ }
      return config()
    },
    authStatus,
    onAuthChanged: (listener: () => void) => { authListeners.add(listener); return () => authListeners.delete(listener) },
    forsionLogin: login,
    forsionLogout: logout,
    accountQuota: () => cloudJson('GET', '/token-quota/my'),
    // 插件以当前账号调 Forsion 云端 API 的通用接口(契约同桌面的 cloud:fetch,见 cloudFetch.ts)。此前手机上没有:
    // 通话室一调就抛 no_seam,活动停在「不支持」。走 origFetch:不经下面的中继前置 / 401 登出兜底(那是给引擎请求的)。
    cloudFetch: createCloudFetch({ cloudApiBase: () => cloudApiBase, token: () => token, fetch: (input, init) => origFetch(input, init) }),
    openExternal,
    openUnitPage,
    ...(nativeUnit && Capacitor.getPlatform() === 'android' ? { openOwnUnitPage: (opts: Parameters<NonNullable<ForsionUnitPlugin['openOwnPage']>>[0]) => nativeUnit.openOwnPage!(opts) } : {}),
    checkForUpdates,
    // iOS 只经 App Store / TestFlight 更新,没有来源可选:两件都缺席,关于页就不出那一行。
    ...(native && Capacitor.getPlatform() === 'ios' ? {} : { getUpdateSource: async () => parseSourcePref(updaterPrefs().source), setUpdateSource }),
    // 订阅即补发最近一次状态:设置-关于只在挂载时 subscribe(不重新检查),不补发就永远停在 idle。
    onUpdaterStatus: (cb: (st: UpdStatus) => void) => {
      updListeners.add(cb)
      if (updStatus.phase !== 'idle') { try { cb(updStatus) } catch { /* ignore */ } }
      return () => updListeners.delete(cb)
    },
    // 安装交给系统:开系统浏览器下载 APK(网关那条会 302 到 dl.forsion.net),用户点一下安装。
    // 刻意不实现 installUpdate —— 应用内安装要 REQUEST_INSTALL_PACKAGES + FileProvider,另立项。
    openApkUpdate,
    downloadUpdate: async () => { if (apk) await openApkUpdate(apk.version, 'auto') },
    // 账号名下设备名册(Forsion Unit):互联入口 UnitsSheet 的数据面;与桌面 units:list IPC 同形 {status,json}。
    unitsList: (opts?: { shared?: boolean }) => cloudJson('GET', opts?.shared ? '/units?shared=1' : '/units'),
    // 统一名册(设备 + 组织 + 公共一张表,v1);老服务端回 404,调用方退回上面那条(shared/unitDirectory.ts readUnitDirectory)。
    unitsDirectory: () => cloudJson('GET', '/units/directory'),
    // P1-K8 手机本机的 Unit 身份(懒登记:首次选电脑 / 首个中继请求时才登记;web 路径回「仅手机 App」)。
    // 中继模式下刻意**没有** unitCallerHeaders(INTEGRATION R-05):调用方票不进 JS。
    unitSelf: unit.unitSelf,
    unitEnsureSelf: unit.unitEnsureSelf,
    unitForgetSelf: unit.unitForgetSelf,
    // P1-DL 存到系统「下载」:Capacitor WebView 没有 DownloadListener,`<a download>` 在 App 里是哑弹。只装 native 路径 ——
    // web(dev / preview)是真浏览器,缺席 → 调用方回落 <a download>(见 services/nativeDownload.ts)。
    saveDownload,
    // entry 追加在末尾(遥测 v3):表外的值当没给,绝不因此拒绝
    accountUseResetCard: (type?: string, entry?: string) => {
      if (type !== undefined && type !== 'both' && type !== 'weekly') {
        return Promise.resolve({ status: 400, json: { error: 'invalid_type', detail: `invalid reset card type: ${type}` } })
      }
      const e = quotaEntry(entry)
      return cloudJson('POST', '/token-quota/reset-card/use', { type: type ?? 'both', ...(e ? { entry: e } : {}) })
    },
    openAccountCenter: (section?: string) => {
      const hash = section && /^[a-z0-9-]+$/i.test(section) ? `#${section}` : ''
      return openExternal(`${webOrigin}/account${token ? `?token=${encodeURIComponent(token)}` : ''}${hash}`)
    },
    // entry(遥测 v3):付款页 pay.js 读 ?from=;表外的值不带
    openPayCenter: (opts?: { entry?: string }) => {
      const entry = quotaEntry(opts?.entry)
      return openExternal(`${webOrigin}/pay?tab=membership${token ? `&token=${encodeURIComponent(token)}` : ''}${entry ? `&from=${entry}` : ''}&redirect=${encodeURIComponent(`${webOrigin}/account`)}`)
    },
    // 语音输入:共享 hook(hooks/useVoiceInput)只探测这一个方法 —— 此前移动端缺席,麦克风键一直是灰的。
    // 直连云端转写端点,与桌面「Forsion 云端」那条同一路由、同一份计费;不带 modelId = 服务端用 tangu 应用的 asr 默认槽。
    // 只给 native:录音靠 WebView 的 getUserMedia,权限由 Capacitor 向系统申请(清单里的 RECORD_AUDIO)。
    // 只回纯文本(语音输入用的那一档);带时间戳的分段转写是桌面视频转录的事,这里不接。
    openVoiceInput: native ? ((modelId, listener) => cloudVoiceInput(cloudApiBase, token, `mobile/${APP_VERSION}`)(modelId, listener)) as OpenVoiceInput : undefined,
    transcribeAudio: native ? async (req: { audioBase64: string; mime?: string; modelId?: string; language?: string }): Promise<string> => {
      const client = await clientTag()
      const r = await cloudJson('POST', '/brain/transcribe', {
        audioBase64: req.audioBase64, mime: req.mime || 'audio/wav', projectSource: 'tangu',
        ...(req.modelId ? { modelId: req.modelId } : {}), ...(req.language ? { language: req.language } : {}), ...(client ? { client } : {}),
      })
      if (r.status === 409 && (r.json as { detail?: unknown } | null)?.detail === 'asr_streaming_required') throw new Error('asr_streaming_required')
      if (r.status !== 200) throw new Error(voiceError(r.status))
      const text = (r.json as { text?: unknown } | null)?.text
      return typeof text === 'string' ? text.trim() : ''
    } : undefined,
  }

  // P1-K8 中继前置:`{cloudApiBase}/units/<id>/proxy/(engine…|unit/remote-access…)` 交原生中继(带调用方票);
  // 冲着中继面去但语法不过的失败关闭;其余照旧走下面的原 fetch(web 路径 unit.relay 恒为 null)。中继 URL 不含 /api/agent/,
  // 不会误触 401 登出(换票撞 401 时中继合成的 401 交给渲染层的复检账号去判)。
  // 401 兜底:/api/agent/* 鉴权失败 → 清 token 重新登录。
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const relayed = unit.relay(input, init)
    if (relayed) return relayed
    const requestToken = token
    const res = await origFetch(input, init)
    try {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (requestToken && requestToken === token && res.status === 401 && (url.includes('/api/agent/') || url.includes('/api/amadeus/'))) { void logout(requestToken) }
    } catch { /* ignore */ }
    return res
  }
  window.addEventListener('storage', (event) => {
    if (event.key !== (native ? NATIVE_AUTH_CHANGE : TOKEN_KEY) || event.oldValue === event.newValue) return
    token = ''
    clearCloudAccountCache()
    authListeners.forEach((listener) => { try { listener() } catch { /* isolated */ } })
    location.reload()
  })
}

/**
 * 原生壳里登录:升起应用内的登录半屏(signInSheet.ts,界面由 Forsion Extend 提供);没有可用的就开浏览器登录页。
 * 半屏所在的块动态 import:登录前的包图不为它多带东西,块加载失败也能退到浏览器。
 */
async function signInNative(opts: { beforeApp?: boolean; force?: boolean }): Promise<'sheet' | 'browser'> {
  const shown = await import('./signInSheet').then((m) => m.openSignInSheet(opts))
    .catch((err) => { console.error('[tangu-mobile] sign-in sheet not loaded:', err); return false })
  if (shown) return 'sheet'
  await startNativeLogin(opts.force)
  return 'browser'
}

/**
 * 原生壳没登录时的那一屏(手机首次引导第 0 屏)。登录界面背后总要垫着它:把登录关掉之后还有按钮可按,不是一张白纸。
 * - 第一次打开(本机没有引导完成记号):不自动登录,先画欢迎,按「登录并开始」才升起登录半屏。
 * - 走过引导的人(或本机记号读不出来 = 不知道,按走过的算):背后垫一屏简版(标题 + 登录按钮),登录半屏自动升起。
 * 欢迎屏所在的块是动态 import 的;块加载失败时主题样式也没进来,画不了半屏,直接开浏览器登录页。
 * 登录成功后整页 reload(半屏 completeLogin / 浏览器回跳 bindDeepLinkAuth),这一屏随整页丢掉。
 */
async function showSignInWelcome(): Promise<void> {
  const keys = readPhoneGuideKeys()
  const returning = keys === null || keys.done
  const autoLogin = returning && !new URLSearchParams(location.search).has('space') && !document.hidden
  try {
    const el = document.getElementById('root')
    if (!el) throw new Error('#root missing')
    const { mountSignInWelcome } = await import('./signInWelcome')
    mountSignInWelcome({
      el,
      returning,
      auto: autoLogin,
      onSignIn: () => signInNative({ beforeApp: true }),
      // 从登录页回来(没登成)= App 回到前台:把按钮放回来,好再按一次
      onResume: (cb) => {
        const handle = App.addListener('resume', cb)
        return () => { void handle.then((h) => h.remove()).catch(() => {}) }
      },
    })
  } catch (err) {
    console.error('[tangu-mobile] sign-in welcome failed:', err)
    if (!document.hidden) await startNativeLogin()
  }
}

/** 装垫片。返回 true=已就绪可挂载;false=未登录(原生壳已画登录前那一屏、按需开了登录页 / web 已跳 /auth),调用方停止挂载。 */
export async function installMobileShim(): Promise<boolean> {
  if (isNative()) {
    // 深链回跳:拿到 token 后 reload,本函数再跑一遍即带 token 挂载。
    bindDeepLinkAuth(() => { location.reload() })
    const token = await getStoredToken()
    if (!token) {
      // Login callbacks always return to the main Activity, including logins begun in a Space.
      window.addEventListener('storage', (event) => { if (event.key === NATIVE_AUTH_CHANGE) location.reload() })
      await showSignInWelcome()
      return false
    }
    // 滑动续期(2 周窗口):不阻塞启动——本次仍用手上这枚(还有效,续期不吊销旧的),换来的下次启动吃到。
    void refreshStoredToken()
    setWindowTangu(apiBase(), token, true)
    return true
  }

  // web(dev/preview):捕获 /auth 回跳的 ?token=,落 localStorage。
  try {
    const u = new URL(location.href)
    const tok = u.searchParams.get('token')
    if (tok) { localStorage.setItem(TOKEN_KEY, tok); u.searchParams.delete('token'); history.replaceState(null, '', u.toString()) }
  } catch { /* private mode */ }
  const token = readWebToken()
  if (!token) { gotoWebLogin(); return false }
  setWindowTangu(apiBase(), token, false)
  return true
}
