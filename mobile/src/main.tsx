/**
 * Tangu Mobile 入口:先装垫片(异步:native 读 Preferences token / web 读 localStorage),就绪后再
 * 动态 import 移动启动模块。动态 import 保证「垫片先于渲染层求值」。
 * 注意:不 import '@/main'(那是 desktop 的 Dockview 外壳启动);移动端走自己的 mobileEntry。
 *
 * Amadeus 桥按持久化模式二选一(本地 Capacitor vault / 云端 vault 直连,后者复用 web 的
 * cloudBridge 全管道:SSE 实时/回收站/白板合并/presence)。
 *
 * `window.amadeus` 是一个**恒定的转发壳**(Proxy → 当前 impl):渲染层的 amadeus/api.ts 在模块求值时
 * 就把它捕获走了,换实现只换壳里的那一层,捕获到的引用照样指向新桥。切库因此不再需要 location.reload()
 * (旧做法整页重刷:白屏一瞬 + 引擎重连 + 丢当前 tab/滚动位置)。
 * 切换 = 旧桥落盘 → 换 impl → 作废各面板编辑器状态 → restoreVault() 重拉新库(与桌面 switchVaultSide 同构)。
 */
import { installMobileShim } from './mobileShim'
import type { AmadeusApi } from '@amadeus-shared/ipc'
import { createMobileAmadeusBridge } from './amadeus/mobileAmadeusBridge'
import { createCloudAmadeusBridge, setCloudNotify } from '@webamadeus/cloudBridge'
import { installCloudCollab } from '@webamadeus/cloudCollab'
import { cloudApiBaseOf } from '@/services/engine/cloudBase'
import { translate } from '@/i18n'
import { installMobilePlugins } from './plugins/installMobilePlugins'
import { capacitorPluginStorageFs, pluginStorageBaseUrl } from './plugins/capacitorPluginFs'
import { createMobilePluginStorage } from './plugins/pluginStorageHost'
import { isSafePluginExt } from '../../desktop/shared/amadeus/pluginFiles'

const VAULT_MODE_KEY = 'amadeus_vault_mode' // 'cloud'(缺省,移动端主打云客户端) | 'local'(显式选过才本地)
const vaultMode = (): 'local' | 'cloud' => {
  try {
    return localStorage.getItem(VAULT_MODE_KEY) === 'local' ? 'local' : 'cloud'
  } catch {
    return 'cloud'
  }
}

void installMobileShim().then(async (ok) => {
  if (!ok) return // 未就绪:native 已画登录前那一屏(走过引导的人同时开了登录页)/ web 已跳 /auth,不挂载。
  const cfg = await (window as unknown as {
    tangu: { getConfig(): Promise<{ backendUrl: string; token: string; cloudApiBase?: string; cloudUrl?: string }> }
  }).tangu.getConfig()
  const getToken = (): string => cfg.token
  // Amadeus 云桥 / 协作打的是**云端 API**,不是引擎:读 cloudApiBase(P1-K6 S1)。今天两者同值,
  // 手机把引擎切到「我的电脑」后 backendUrl 就变成隧道地址了,云桥不能跟着走。
  const cloudApi = cloudApiBaseOf(cfg)

  // Forsion 插件宿主 + 应用市场(2026-10-02):插件住在应用私有目录、不属于任何库 —— 叠在下面的转发壳上,
  // 云端库 / 本地库两种模式(以及切库之后)同一份,不往两座库桥里各抄一遍。市场桥挂到 window.tangu,
  // 必须早于 import('./mobileEntry')(bootstrapEngine 按 window.tangu?.marketList 注册入口)。
  const plugins = installMobilePlugins({ cloudApiBase: () => cloudApi })

  // 插件声明的文件后缀(`.deck.md` 之类:磁盘上是 .md,内容归插件管)。两座库桥都按它把这些文件排出笔记列表。
  // ⚠️ 必须在建桥**之前**清点好(桌面主进程同理,同步预扫 manifest):本地库一建桥就按 listPages 建索引,云端库
  // 先拿上次的树快照渲染首屏 —— 名单晚到一拍,这些文件就已经当笔记进了树和索引。
  // 读不出来(私有目录一时 I/O 失败)不挡启动,但也不退成空名单 —— 那等于这一次启动里所有插件文件都当笔记开:
  // 用上一次成功清点时记下的那份(localStorage),下一趟 listPlugins 再对齐。
  // 名单**只增不减**:每次清点的结果与记下的那份取并集。墓碑文件本来就只增不减,这里是它的第二份底 —— 原生层的
  // stat 把「一时读不到」也报成「不存在」,墓碑槽因此被缩水的名单盖掉时(Codex 二轮评审 P1),这台设备上的保护不跟着缩。
  // (代价:插件更新后不再声明的后缀也留着 —— 与「卸载后留着」同一个取向:宁可多拦,不让文件掉回笔记编辑器。)
  const EXTS_KEY = 'forsion.mobile.pluginExts'
  const lastKnownExts = (): string[] => {
    try {
      const v: unknown = JSON.parse(localStorage.getItem(EXTS_KEY) || '[]')
      return Array.isArray(v) ? v.filter(isSafePluginExt) : []
    } catch { return [] }
  }
  const scanExts = async (fallback: () => string[]): Promise<string[]> => {
    try {
      const exts = [...new Set([...lastKnownExts(), ...(await plugins.host.fileExtensions())])].sort()
      try { localStorage.setItem(EXTS_KEY, JSON.stringify(exts)) } catch { /* 存不下:下次读失败时退到更旧的一份 */ }
      return exts
    } catch { return fallback() }
  }
  let pluginExts: string[] = await scanExts(lastKnownExts)
  const refreshPluginExts = async (): Promise<void> => {
    const next = await scanExts(() => pluginExts)
    if (next.join('\n') === pluginExts.join('\n')) return
    pluginExts = next
    // 装 / 卸插件改了名单:本地库的索引按新口径重建,树重列一遍(云端库的树每次现分,不用管)。
    if (side === 'local') await (impl.reindex as (() => Promise<void>) | undefined)?.().catch(() => {})
    void import('@/amadeus/store/pageStore').then((ps) => ps.usePageStore.getState().refreshStructure()).catch(() => {})
  }

  type Bridge = Record<string, unknown> & Partial<Pick<AmadeusApi, 'onDbExternalChange' | 'writeDatabaseCas'>>
  let activeRoot: () => string | null = () => null
  const makeLocalBridge = (): Bridge => {
    const local: Bridge = createMobileAmadeusBridge({
      apiBase: () => cloudApi, getToken, pluginExts: () => pluginExts,
      activeRoot: () => impl === local ? activeRoot() : null,
    }) as unknown as Bridge
    return local
  }
  const makeBridge = (side: 'local' | 'cloud'): Bridge =>
    side === 'cloud'
      ? (createCloudAmadeusBridge({
          apiBase: cloudApi,
          getToken,
          onAuthError: () => {
            void (window as unknown as { tangu?: { forsionLogout?: () => Promise<void> } }).tangu?.forsionLogout?.()
          },
          pluginExts: () => pluginExts,
          migratePluginStorage: storage.migrateVaultRoot,
          pausePluginStorageMigration: storage.pauseVaultMigration,
        }) as unknown as Bridge)
      : makeLocalBridge()

  // 插件数据文件夹(ctx.storage,2026-11-26):Data/plugin-data/<id>/,不属于任何库 —— 同插件宿主一样叠在转发壳上,两种库模式共用。
  // 库那一层核对的「当前库」= 渲染层发请求时用的同一个 pageStore.vaultRoot(本地 `/vault`,云端 `cloud://<v>`)。
  // 复制进来只认本地库:虚拟根 `/vault` 落在 Data/vault(同 fsAdapter 的去前导斜杠);云端库 → 宿主明确拒绝。
  // url() 要同步:`plugin-data/` 的可加载地址启动时取一次,取到之前 / 浏览器台架里 url() 回 null。
  let storageBase: string | null = null
  void pluginStorageBaseUrl().then((b) => { storageBase = b }).catch(() => {})
  const storage = createMobilePluginStorage({
    fs: capacitorPluginStorageFs(),
    vaultRoot: async () => (await import('@/amadeus/store/pageStore')).usePageStore.getState().vaultRoot,
    vaultDir: (root) => (/^\/[^/]/.test(root) ? root.replace(/^\/+/, '') : null),
    baseUrl: () => storageBase,
  })

  const pluginHost: Record<string, unknown> = {
    // 渲染层装 / 卸 / 更新插件之后都会重新 listPlugins(pluginStore.reloadExternal)—— 借这一趟把后缀名单对齐。
    listPlugins: async () => {
      await refreshPluginExts()
      return plugins.host.listPlugins()
    },
    inspectLocalPlugins: plugins.host.inspectLocalPlugins,
    uninstallPlugin: plugins.host.uninstallPlugin,
    readPluginData: plugins.host.readPluginData,
    writePluginData: plugins.host.writePluginData,
    pluginStorage: storage.handle,
    pluginStorageUrl: storage.url,
  }

  let side = vaultMode()
  let impl = makeBridge(side)
  // 表缓存只在模块加载时订阅一次。换桥后仍需接收当前库的改名通知。
  const dbListeners = new Map<(path: string) => void, (() => void) | undefined>()
  const onDbExternalChange: AmadeusApi['onDbExternalChange'] = cb => {
    if (!dbListeners.has(cb)) dbListeners.set(cb, impl.onDbExternalChange?.(cb))
    return () => { dbListeners.get(cb)?.(); dbListeners.delete(cb) }
  }
  const replaceBridge = (next: Bridge): void => {
    impl = next
    for (const [cb, off] of dbListeners) {
      off?.()
      dbListeners.set(cb, next.onDbExternalChange?.(cb))
    }
  }
  // 插件收到普通冲突就会从代理重读。旧桥在切库后才返回的冲突不能触发新库重试。
  const dbWriter = (bridge: Bridge): AmadeusApi['writeDatabaseCas'] => {
    const write = bridge.writeDatabaseCas
    if (!write) return undefined
    return async (...args) => {
      const root = activeRoot()
      if (!root || impl !== bridge) throw new Error(translate('mobilevault.inactive'))
      const result = await write(...args)
      if (!result.ok && (impl !== bridge || activeRoot() !== root)) throw new Error(translate('mobilevault.inactive'))
      return result
    }
  }
  window.tangu?.onAuthChanged?.(() => {
    // The bridge and collaboration callbacks close over cfg; revoke that credential immediately.
    cfg.token = ''
    window.amadeusCollab?.stopHeartbeat?.()
    if (side !== 'cloud') return
    replaceBridge(makeBridge('cloud'))
    void import('@/amadeus/store/pageStore').then((ps) => {
      ps.resetAllScopeDocs()
      ps.invalidateVaultRestore() // 旧账号那趟在途的断网重开作废,也别再按它的失败去重试
      ps.usePageStore.setState({ vaultRoot: null, pages: [], folders: [], files: [], icons: {} })
    })
  })
  // 恒定壳:`in` 也要转发 —— 渲染层多处用 `'x' in window.amadeus` 探能力(云/本地两桥方法集不同)。
  // 插件宿主那几件(pluginHost:清点 / 卸载 / saveData / ctx.storage)压在库桥之上;hostCaps 是**合并**不是替换:库桥自己的 revealInFileManager:false 等
  // 必须保留,只叠一条 pluginsFolder:false(插件页不渲染「打开插件文件夹 / 创建示例插件」)。
  // 自有键判断(别用 `in`:pluginHost 是普通对象,'toString' / 'constructor' 也会命中原型链)
  const hostKey = (k: string | symbol): boolean => typeof k === 'string' && Object.prototype.hasOwnProperty.call(pluginHost, k)
  const view = (k: string | symbol): unknown => {
    if (hostKey(k)) return pluginHost[k as string]
    if (k === 'onDbExternalChange') return onDbExternalChange
    if (k === 'writeDatabaseCas') return dbWriter(impl)
    if (k === 'hostCaps') return { ...((impl.hostCaps as Record<string, unknown> | undefined) ?? {}), pluginsFolder: false }
    return impl[k as string]
  }
  const keys = (): Array<string | symbol> => [...new Set([...Reflect.ownKeys(impl), ...Object.keys(pluginHost), 'hostCaps'])]
  ;(window as unknown as { amadeus: unknown }).amadeus = new Proxy({} as Bridge, {
    get: (_t, k) => view(k),
    has: (_t, k) => k === 'hostCaps' || hostKey(k) || k in impl,
    ownKeys: () => keys(),
    // configurable 必须为 true:目标是个空对象,报一个不可配置的属性会被 Proxy 不变式判非法直接抛。
    getOwnPropertyDescriptor: (_t, k) => {
      if (k === 'hostCaps' || hostKey(k)) return { value: view(k), writable: true, enumerable: true, configurable: true }
      const d = Reflect.getOwnPropertyDescriptor(impl, k)
      return d ? { ...d, configurable: true } : undefined
    },
  })

  let collabInstalled = false
  const ensureCollab = (): void => {
    if (collabInstalled) return
    collabInstalled = true
    installCloudCollab({ apiBase: cloudApi, getToken })
  }
  if (side === 'cloud') ensureCollab()

  let switching = false
  ;(window as unknown as { amadeusVaultMode?: unknown }).amadeusVaultMode = {
    get side() {
      return side
    },
    async switch(next: 'local' | 'cloud'): Promise<void> {
      if (switching || next === side) return
      switching = true
      try {
        const ps = await import('@/amadeus/store/pageStore')
        // ① 待存内容先在【旧桥】落盘 —— 换完桥再写就是写进另一个库(桌面同款泄漏,见 pageStore 注释)。
        try { await ps.flushAllScopes(true) }
        catch (cause) { throw new Error(translate('mobilevault.switchPending'), { cause }) }
        replaceBridge(makeBridge(next))
        // amadeusCloudVaults 由云桥挂在 window 上(侧栏据它判「这是云端库」并切分同步 Vault 分区)。
        // 切回本地必须撤掉,否则本地树会被当云端树渲染出幽灵分区。切回云端时 makeBridge 会重挂。
        if (next === 'local') delete (window as unknown as { amadeusCloudVaults?: unknown }).amadeusCloudVaults
        side = next
        try {
          localStorage.setItem(VAULT_MODE_KEY, next)
        } catch {
          /* private mode */
        }
        if (next === 'cloud') ensureCollab()
        // ② 各面板编辑器状态作废 + 清掉旧库的树,再重拉新库(restoreVault 两桥都实现)。
        ps.resetAllScopeDocs()
        ps.usePageStore.setState({ vaultSurface: next === 'cloud' ? 'online' : 'local', vaultRoot: null, pages: [], folders: [], files: [], icons: {} })
        await ps.usePageStore.getState().restoreVault()
      } finally {
        switching = false
      }
    },
  }

  const { usePageStore } = await import('@/amadeus/store/pageStore')
  activeRoot = () => usePageStore.getState().vaultRoot
  usePageStore.setState({ vaultSurface: side === 'cloud' ? 'online' : 'local' })
  await import('./mobileEntry')
  // 云端桥提示(保存冲突/仅桌面可用…)接应用 toast(web main 同款,appStore 到位后)。
  const { useApp } = await import('@/stores/appStore')
  setCloudNotify((text, isError) => useApp.getState().toast(text, isError))
})
