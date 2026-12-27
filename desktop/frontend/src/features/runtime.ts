import { usesClientInbox } from '../services/platform'
import { PRODUCT } from '../product'
import { nativeFeatureEnabled, type NativeFeatureId } from '../../../shared/nativeFeatures'
import { remoteTargetsSupported } from '../services/engine/targets' // P1-K7a

export const hasNativeFeature = (feature: NativeFeatureId): boolean => nativeFeatureEnabled(PRODUCT, feature)
/** Legacy hosts expose editor helpers wherever a vault bridge exists. A Unit's
 * plugin-data bridge alone must not activate the Amadeus editing capability. */
export const amadeusAvailable = (): boolean => !!window.amadeus && nativeFeatureEnabled(PRODUCT, 'amadeus', true)
export const miniFeatureAvailable = (feature: NativeFeatureId): boolean => nativeFeatureEnabled(PRODUCT, feature, true)

export const sessionsAvailable = (): boolean => nativeFeatureEnabled(PRODUCT, 'tangu', true)
/** 插件拿得到 ctx.tangu(模型 / agent / startChat)的档案:老档案一律有;新档案要 Tangu 或 Automation 包。
 *  比 Tangu 界面的门宽 —— automation-only 没有对话那几块,探针照装(features/tangu.tsx 的 activateTangu)。 */
export const tanguProbeAvailable = (): boolean => PRODUCT.nativeFeatures === undefined || hasNativeFeature('tangu') || hasNativeFeature('automation')

/** Inbox and Muse are faces of the local Tangu backend (`/agent/inbox`, `/agent/special/muse`).
 * Legacy profiles opt in through `spaces`; a Unit host empties `spaces` and grants both with the
 * tangu package. Muse needs a local engine. Ordinary Web/mobile also have a client inbox for cloud letters;
 * a cloud-only Unit still has no inbox transport. */
const tanguLocalFace = (space: 'inbox' | 'muse'): boolean => nativeFeatureEnabled(PRODUCT, 'tangu', PRODUCT.spaces.includes(space))
export const inboxAvailable = (): boolean => tanguLocalFace('inbox') && (!!window.tangu?.backendStatus || !!window.tangu?.engineInbox || usesClientInbox())
export const desktopActivityAvailable = (): boolean => typeof window !== 'undefined' && !!window.tangu?.backendStatus
  && !window.tangu.mobile && !window.tangu.unitPage && window.navigator.userAgent.includes('Electron/') && inboxAvailable()
export const museAvailable = (): boolean => tanguLocalFace('muse') && !!window.tangu?.backendStatus

/** 本机多 Unit(shared/localUnits.ts):同一份安装在这台电脑上另跑的文件夹 Unit。只有桌面主窗、有本机引擎、不是插件沙箱时
 *  preload 才给这把钥匙;手机 / 网页 / 设备页都没有。有它 = 头像面板的 Unit 段一定出现(不看登录、不看 Extend)。
 *  ⚠️ 门控字面量逐字写成 `window.tangu?.X`(platform-parity 的 D 段靠正则扫它)。 */
export const localUnitsAvailable = (): boolean => !!window.tangu?.localUnits

/** 账号能力的桥键:Forsion Extend 装好的 authStatus(登录 / 登出 / 切号 / 状态那几条通道住在 Extend),
 *  或 Unit 网页投射装了账号提供方时的 tangu.account。账号卡挂不挂另看本机多 Unit(AccountCard 的 accountCardWanted)。 */
export const accountBridgeAvailable = (): boolean => !!(window.tangu?.authStatus || window.tangu?.account)

// P1-K7a ── 跨设备会话聚合 / 「在哪运行」选择器的两道闸(规格 K7 §3.9;INTEGRATION K7 U1 / U2 缺省)
// ⚠️ 门控字面量逐字写成 `window.tangu?.X`(platform-parity 的 D 段靠正则扫它)。
/** 名册可读(设备分组要列哪些电脑):手机 App / 桌面有 unitsList;网页版与设备页没有。设备页**无条件**关(§4.7 b6:不得经 A 的隧道再驱动 B)。 */
export const rosterAvailable = (): boolean => !!window.tangu?.unitsList && !window.tangu?.unitPage
/** 选择器、设备分组、逐台拉会话列表:名册可读 **且** 这一端能把会话建到别的电脑上(K6:手机 / 网页版已登录;
 *  桌面主窗口 = 主进程的中转口已到位,2026-10-14 起,K7 U1 改判)。网页版(U2,无名册)、设备页恒 false。
 *  ⚠️ 不是响应式的:桌面的中转口是启动后异步到的,只在渲染期读它的组件要订阅 useRemoteCapability。 */
export const runLocationsAvailable = (): boolean => rosterAvailable() && remoteTargetsSupported()
