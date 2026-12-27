/**
 * 应用内登录:从底部升起的登录半屏。界面在 Forsion Extend 里(随 App 打包,manifest 的 `mobileSignIn: 1`),这里只负责
 * 在登录前也能取到它,并给它几样原生能力。取不到、挂不上 → 返回 false,调用方照旧开浏览器登录,不把人关在门外。
 *
 * 代码只有两个来源,都验过签:随包的那份(构建时核过签名),和上次更新换上的更新版(readActiveCoreUpdates 每次现验)。
 * ⚠️ 不能换成 prepareCoreUpdates:它给这次启动记一笔、等插件都起来了才销账;登录前没人销账,两次就把好版本判坏。
 * 令牌只经 completeLogin 落盘,登录成功之前旧账号的登录态不动。
 */
import { App } from '@capacitor/app'
import { Browser } from '@capacitor/browser'
import { Capacitor, registerPlugin } from '@capacitor/core'
import { currentLocale, subscribeLocale } from '@/i18n'
import { APP_VERSION } from '@/changelog'
import { apiOrigin, clientTag, completeLogin, startNativeLogin } from './capacitorAuth'
import { installIosKeyboard } from './iosKeyboard'
import { installKeyboardRise, keyboardRise, type ImeRise } from './keyboardRise'
import { bundledExtendCode, extendCoreBundle } from './plugins/bundledExtend'
import { capacitorPluginFs } from './plugins/capacitorPluginFs'
import { readActiveCoreUpdates } from './plugins/coreUpdates'
import { extendFromVerifiedFiles } from './plugins/extendVerify'
import { isSignInOpen, setSignInOpen } from './signInState'

/** 给登录界面的宿主接口(Extend src/renderer/signIn/native.tsx 的 NativeSignInHost)。成员只增不改。 */
export interface SignInHost {
  version: 1
  cloudUrl: string
  clientTag(): Promise<string | undefined>
  save(token: string, wanted?: () => boolean): Promise<void>
  browser(): Promise<void>
  openUrl(url: string): Promise<void>
  onBack(cb: () => void): () => void
  closed(): void
}

interface SignInCode { manifest: { mobileSignIn?: unknown }; code: string }

/** 读更新版最多等这么久:读不动存储时先用随包的那份,不让人对着没反应的按钮。 */
const READ_UPDATE_MS = 1500

/** 能用的登录界面,新的在前。每次打开都重读重验:更新版可能刚换上,也可能刚被判坏。 */
async function signInCode(): Promise<SignInCode[]> {
  const updated = await Promise.race([
    readActiveCoreUpdates(capacitorPluginFs(), [extendCoreBundle], APP_VERSION || null)
      .then((m) => m.get(extendCoreBundle.manifest.id)?.files ?? null),
    new Promise<null>((resolve) => { setTimeout(() => resolve(null), READ_UPDATE_MS) }),
  ]).catch((err) => { console.warn('[tangu-mobile] updated Extend unreadable, using the bundled one:', err); return null })
  const found: SignInCode[] = updated ? [extendFromVerifiedFiles(updated) as SignInCode, bundledExtendCode()] : [bundledExtendCode()]
  return found.filter((s) => s.manifest.mobileSignIn === 1 && !!s.code)
}

/** 系统返回。登录后由 MobileRoot 问各浮层(forsion:mobile-back,probe 只答「我接」);登录前没人接,自己听。 */
function onBack(cb: () => void, beforeApp: boolean): () => void {
  if (beforeApp) {
    const handle = App.addListener('backButton', cb)
    return () => { void handle.then((h) => h.remove()).catch(() => {}) }
  }
  const back = (e: Event): void => {
    e.preventDefault()
    e.stopImmediatePropagation() // 半屏盖在最上面:底下的面板别跟着退
    if (!(e as CustomEvent<{ probe?: boolean } | null>).detail?.probe) cb()
  }
  window.addEventListener('forsion:mobile-back', back, true)
  return () => window.removeEventListener('forsion:mobile-back', back, true)
}

let keyboardReady = false
/** 登录前 mobileEntry 还没跑:半屏跟着键盘走的那一套自己装上(登录后整页重载,不会装两遍)。 */
function followKeyboard(): void {
  if (keyboardReady) return
  keyboardReady = true
  if (Capacitor.getPlatform() === 'ios') { installIosKeyboard(); return }
  installKeyboardRise()
  if (Capacitor.isPluginAvailable('NativeChrome')) {
    void registerPlugin<{ addListener(event: 'ime', cb: (e: ImeRise) => void): Promise<unknown> }>('NativeChrome').addListener('ime', keyboardRise).catch(() => {})
  }
}

export interface SignInSheetOptions {
  /** 登录前的欢迎屏上:App 主体还没挂。 */
  beforeApp?: boolean
  /** 退到浏览器登录时先清掉网页上的登录(退出 / 换账号之后,别悄悄又登回原来那个)。 */
  force?: boolean
}

/** 升起登录半屏。true = 在屏上了(或另一次调用正在挂);false = 没有登录界面可用。 */
export async function openSignInSheet({ beforeApp = false, force = false }: SignInSheetOptions = {}): Promise<boolean> {
  if (isSignInOpen()) return true
  setSignInOpen(true)
  try {
    if (beforeApp) followKeyboard()
    for (const { code } of await signInCode()) {
      try {
        const signInHost: SignInHost = {
          version: 1,
          cloudUrl: apiOrigin(),
          clientTag,
          save: completeLogin,
          browser: () => startNativeLogin(force),
          openUrl: async (url) => { await Browser.open({ url }) },
          onBack: (cb) => onBack(cb, beforeApp),
          closed: () => setSignInOpen(false),
        }
        const mount = new Function('ctx', `${code}\n//# sourceURL=forsion-extend-sign-in.js`) as (ctx: unknown) => unknown
        if (typeof mount({ getLocale: currentLocale, subscribeLocale, signInHost }) !== 'function') throw new Error('no sign-in screen')
        return true
      } catch (err) { console.error('[tangu-mobile] sign-in sheet failed:', err) }
    }
  } catch (err) { console.error('[tangu-mobile] sign-in sheet unavailable:', err) }
  setSignInOpen(false)
  return false
}
