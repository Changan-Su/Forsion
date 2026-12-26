/**
 * 桌面的 `window.amadeus` 转发壳(智库同步第 3 步 U3a,契约 step34 §3.3「换桥」)。
 * preload 把本机桥暴露成 `window.amadeusLocal`(contextBridge 暴露过的键能不能改写不赌),这里装一个恒定的
 * `window.amadeus` = Proxy → 当前 impl。渲染层 amadeus/api.ts 等在模块求值时就把 window.amadeus 捕获走了,
 * 以后换 impl(在线库)只换壳里那一格,捕获到的引用照样指向新桥。形状照手机 mobile/src/main.tsx 的壳。
 *
 * ⚠️ 必须在 main.tsx 里紧跟 `./sandbox/seed` 之后、早于任何顺着 import 链走到 amadeus/api.ts 的模块,
 *    所以本文件只许 `import type`(同 seed 的纪律),装壳是模块求值时的副作用。
 * 这个键照 contextBridge 暴露键的属性装:只读、删不掉、可枚举(check:vaultmenu 段 A 实测 contextBridge 是这样,本机桥本身也是冻结的)——
 * 换成壳以后插件照样改不了、删不掉 window.amadeus;读写方法照旧落到(冻结的)本机桥上。
 * ⚠️ 没有 `window.amadeusLocal` 时什么都不做:网页(web/src/main.tsx 先赋云桥再进桌面启动)、台架、e2e、
 *    vault-integrity 的自带 preload 都自己设 window.amadeus,有的还是 contextBridge 的只读键 —— 不盖、也不在只读键上抛
 *    (ESM 是严格模式,模块求值抛错 = main.tsx 整个不跑、白屏)。
 */
import type { AmadeusApi } from '@amadeus-shared/ipc'

type ShellWindow = { amadeus?: AmadeusApi; amadeusLocal?: AmadeusApi }

const subscriptions = new Set<PropertyKey>([
  'onExternalChange', 'onStructureChange', 'onPathGone', 'onDbExternalChange', 'onFileExternalChange',
])
// These operate on application data or the local vault registry. Vault content APIs never fall through.
const localOnly = new Set<PropertyKey>([
  'listVaults', 'listVaultsForMenu', 'vaultSyncActions', 'vaultDefaultParent', 'vaultEnsureDefaultParent',
  'vaultCreate', 'vaultRollback', 'vaultFileHashes', 'onlineLandingTrack', 'forgetVault', 'revealVault', 'moveSyncVaultPin',
  'readPluginData', 'peekPluginData', 'writePluginData', 'pluginStorage', 'pluginStorageUrl', 'listPlugins', 'inspectLocalPlugins', 'openPluginsFolder',
  'scaffoldSamplePlugin', 'uninstallPlugin', 'pluginNetRequest', 'pluginNetDownload', 'pluginNetDownloadCancel', 'pluginSecrets', 'bundleAgentOwned',
])

interface Subscription {
  key: PropertyKey
  callback: (...args: unknown[]) => void
  off?: () => void
}
interface BridgeShell {
  local: AmadeusApi
  replace(next: AmadeusApi): void
  holdStartup(ready: Promise<void>): () => void
  hold(): () => void
  runLocal<T>(invoke: () => T): T
  /** Called when a vault switch starts to drain: end long work that must not carry over. Its promise is waited for. */
  onDrain(stop: () => Promise<unknown>): void
  drain(): Promise<void>
}
const shells = new WeakMap<ShellWindow, BridgeShell>()
export const getBridgeShell = (win: ShellWindow): BridgeShell | undefined => shells.get(win)

/** The proxy keeps its identity, including for modules that subscribe before the first vault is attached. */
export function installBridgeShell(win: ShellWindow): boolean {
  if (!win.amadeusLocal) return false
  const local = win.amadeusLocal
  try { if (win.amadeus !== undefined || Object.prototype.hasOwnProperty.call(win, 'amadeus')) return false } catch { return false }
  let impl = local
  let gen = 0
  let held = false
  let startup: { ready: Promise<void>; parked: boolean } | undefined
  const blocked = () => held || (startup?.parked && impl === local)
  const listeners = new Set<Subscription>()
  const running = new Set<Promise<unknown>>()
  /** Ids of ctx.net.download calls in flight. They can take many minutes, so a vault switch ends them instead of waiting. */
  const downloads = new Set<string>()
  const stops: Array<() => Promise<unknown>> = []
  const owner = (key: PropertyKey) => localOnly.has(key) ? local : impl
  const bind = (entry: Subscription) => {
    const generation = gen
    const subscribe = Reflect.get(impl, entry.key)
    entry.off = typeof subscribe === 'function' ? subscribe.call(impl, (...args: unknown[]) => {
      if (!blocked() && generation === gen && listeners.has(entry)) entry.callback(...args)
    }) : undefined
  }
  function subscribe(key: PropertyKey, callback: Subscription['callback']): () => void {
    const entry: Subscription = { key, callback }
    listeners.add(entry)
    bind(entry)
    return () => {
      listeners.delete(entry)
      entry.off?.()
    }
  }
  function runLocal<T>(invoke: () => T): T {
    if (blocked()) throw new Error('vault-scope-changed')
    const result = invoke()
    if (result && typeof (result as { then?: unknown }).then === 'function') {
      const promise = Promise.resolve(result)
      running.add(promise)
      void promise.then(() => running.delete(promise), () => running.delete(promise))
    }
    return result
  }
  function value(key: PropertyKey): unknown {
    const bridge = owner(key)
    const original = Reflect.get(bridge, key)
    if (subscriptions.has(key)) {
      return typeof original === 'function' || typeof Reflect.get(local, key) === 'function'
        ? (cb: Subscription['callback']) => subscribe(key, cb)
        : undefined
    }
    if (typeof original !== 'function') return original
    const generation = gen
    return (...args: unknown[]) => {
      // Plugin setup can read the vault synchronously. Wait outside the set of calls a switch drains.
      if (startup && (key === 'listPlugins' || key === 'listVaults')) {
        return startup.ready.then(() => runLocal(() => Reflect.apply(original, bridge, args)))
      }
      if (startup && key === 'vaultSyncActions') return Reflect.apply(original, bridge, args)
      // A callback captured before a switch cannot deliver old relative paths to the next vault.
      if (held || (!localOnly.has(key) && generation !== gen)) throw new Error('vault-scope-changed')
      // Plugin installation is app-scoped. An online request cannot move a folder from the parked local vault.
      if (key === 'uninstallPlugin' && bridge !== impl && args[1] && typeof args[1] === 'object') {
        const { vaultFolder: _onlineFolder, ...opts } = args[1] as NonNullable<Parameters<NonNullable<AmadeusApi['uninstallPlugin']>>[1]>
        args[1] = opts
      }
      if (key === 'pluginNetDownload') {
        const id = args[0] as string
        return runLocal(() => {
          downloads.add(id)
          return Promise.resolve(Reflect.apply(original, bridge, args)).finally(() => { downloads.delete(id) })
        })
      }
      return runLocal(() => Reflect.apply(original, bridge, args))
    }
  }
  const shell = new Proxy({} as AmadeusApi, {
    get: (_t, key) => value(key),
    has: (_t, key) => value(key) !== undefined || Reflect.has(owner(key), key),
    ownKeys: () => [...new Set([...Reflect.ownKeys(impl), ...Reflect.ownKeys(local).filter((key) => localOnly.has(key) || subscriptions.has(key))])],
    getOwnPropertyDescriptor: (_t, key) => {
      const d = Reflect.getOwnPropertyDescriptor(owner(key), key) ?? (subscriptions.has(key) ? Reflect.getOwnPropertyDescriptor(local, key) : undefined)
      if (startup && d && typeof d.value === 'function') return { ...d, value: value(key), configurable: true }
      return d ? { ...d, configurable: true } : undefined
    },
    set: (_t, key, next) => Reflect.set(owner(key), key, next),
    deleteProperty: (_t, key) => Reflect.deleteProperty(owner(key), key),
    defineProperty: (_t, key, desc) => desc.configurable === true && Reflect.defineProperty(owner(key), key, desc),
    preventExtensions: () => false,
    getPrototypeOf: () => Reflect.getPrototypeOf(impl),
  })
  try { Object.defineProperty(win, 'amadeus', { value: shell, writable: false, configurable: false, enumerable: true }) } catch { return false }
  shells.set(win, {
    local, runLocal,
    replace(next) {
      if (next === impl) return
      gen++
      for (const entry of listeners) entry.off?.()
      impl = next
      for (const entry of listeners) bind(entry)
    },
    holdStartup(ready) {
      const opening = { ready, parked: true }
      startup = opening
      const clear = () => { startup = undefined }
      void ready.then(clear, clear)
      // After publication the store needs file and page reads. Plugins still wait for the last queued switch.
      return () => { opening.parked = false }
    },
    hold() {
      held = true
      return () => { held = false }
    },
    onDrain(stop) { stops.push(stop) },
    async drain() {
      for (const id of downloads) void local.pluginNetDownloadCancel?.(id, true).catch(() => {}) // each settles once its temporary file is gone
      const stopped = stops.map((stop) => stop())
      await Promise.allSettled([...running, ...stopped])
    },
  })
  return true
}

if (typeof window !== 'undefined') installBridgeShell(window as unknown as ShellWindow)
