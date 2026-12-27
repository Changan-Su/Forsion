import { pluginHostIdentity } from '../pluginHostIdentity'
import { contentSyncOwned, contentSyncOwnedStrict, readMaskedAmadeusConfig } from '../contentSyncHost'
import { readLegacyCutoverRoots } from '../legacyCutoverRoots'
import { onQuitProceeding } from '../syncQuitGate'
import { readExternalPdf, writeExternalPdfAnnotations, exportExternalPdfCopy } from './externalPdf'
import { externalSystemOpenPath, openCheckedWithSystem, readExternalOffice, vaultSystemOpenPath } from './externalFile'
import { constants as fsConstants, promises as fs, readdirSync, readFileSync } from 'node:fs'
import { execFile } from 'node:child_process'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeImage, safeStorage, shell, type IpcMainInvokeEvent, type WebContents } from 'electron'
import { declaredSourcesOf } from '../../shared/storeSources'
import { IPC, ADDON_ENGINE_ALLOWED_DIRS, EMPTY_INCOMPLETE_PLUGIN_INVENTORY, declaresExtends, gateDesktopPlugin, gatePluginManifest, sanitizeGuide, sanitizeOnboarding, sanitizeEvents, sanitizeRequiresPlugins, sanitizeInternalsVerified, PLUGIN_CAPABILITIES,type OnlineVaultRef, type ExternalPluginSource, type SupersededInstall } from '@amadeus-shared/ipc'
import { parseOnlineLandingRound } from '@amadeus-shared/onlineLanding'
import { addonOverlayOf, addonSamplesOf, extendsOf, extensionFieldsOf, installedPluginFields, type InstalledPluginManifest } from '@amadeus-shared/pluginSource'
import { pluginAddonEngineEnabled, pluginAddonsEnabled, pluginAddonPointsEnabled, pluginAddonDeepEnabled } from '../pluginAddonsFlag'
import { addonFolderDigest, projectTreeDigest } from '../addonDigest'
import { createHash } from 'node:crypto'
import { readPluginWidgets } from './pluginWidgets'
import { isSafePluginExt } from '@amadeus-shared/pluginFiles'
import { VaultManager } from './fs/vaultManager'
import { trashSeedCalendar } from './fs/seedCalendar'
import { createTrashJanitor } from './trashJanitor'
import { recoverNoteMove } from './fs/entryTransfer'
import { casRejected, registerVaultHandlers, VAULT_WRITE_EVENTS, type VaultFace } from './fs/vaultHandlers'
import { createPageHistory } from './fs/pageHistory'
import { renameOnce, writeFileDurable } from './fs/renameAtomic'
import { createDocStore, sha256File } from './fs/docStore'
import { pluginTakeoverSuffix } from '@amadeus-shared/builtinTypes'
export type { VaultFace } from './fs/vaultHandlers'
import { StructureEchoLedger, VaultWatcher } from './fs/watcher'
import { VaultIndex } from './fs/vaultIndex'
import { vaultRel } from './fs/vaultRel'
import { adoptLegacyCloudState, currentCloudAccountId, looseConfigReadFailed, quarantineCorruptConfig, readConfig, readConfigStrict, readSyncOwnershipV2, readVaultMenuRegistry, parseOnlineVaultRef, readActiveVault, selectLegacyMirror, updateConfig, updateLocalVaultConfig, withVaultRegistry, writeConfig, type AmadeusConfig } from './settings'
import type { createOnlineLandingHost } from './onlineLanding'
import { registerVaultCreateIpc } from './vaultCreate'
import { ACTIVE_VAULT_IPC } from './activeVaultKeys'
import { defaultWorkspaceDir, forsionHomeDir, isDevMode, tanguDataDir } from '../forsionHome'
import { getProduct } from '../productsRegistry'
import { externalCreations } from '../productTrust'
import { effectivePluginId } from '../../shared/products'
import { supersededPluginDirs } from '../supersededPlugins'
import { MARKET_INSTALL_DIR } from '../../shared/pluginAliases'
import { isDevLoaded, readDevLoads } from '../devLoadStore'
import { builtinPluginIds, bundleOff, bundleRestartPending, lockedPluginIds } from '../builtinPlugins'
import { logActivity, logNoteEdit } from '../activityLog'
import { loadTanguCreds } from '../forsionAuth'
import { fetchLinkMeta, searchImages } from './linkMeta'
import { cloudVaultDir, isManagedCloudVault, migrateCloudMirrorDir } from './cloudPaths'
import { forgetPatch, normalizeLocal, pluginVaultRows, samePath, switchPatch, syncVaultRoot, vaultDirName, vaultList, type VaultFields } from './vaultList'
import { cloudSyncLifecycle, type AmadeusSyncFactory } from './cloudSeam'
import { readPluginIconDataUrl } from '../pluginIcon'
import { mt } from '../mainI18n'
import { moveToDesktopTrash, restoreDesktopTrash } from '../trashWriter'
import { createManifestPatternLookup, pluginNetRequest } from '../pluginNet'
import { createPluginDownloads, VAULT_GONE, type DownloadVault } from '../pluginNetDownload'
import { createPluginHandoffs, type PluginHandoffs } from '../pluginHandoff'
import { canonicalRel, resolvesInside } from './fs/docCommit'
import { withTextWriteLock } from './fs/textWriteLock'
import { createPluginSecrets, type PluginSecrets } from '../pluginSecrets'
import { createPluginStorageHost } from './pluginStorage'
import { addonReadAllowed, createAddonDataAccess } from '../addonDataAccess'
import { engineHalfDirsIn, engineHalfIn, gateInstalledPlugin, pluginEntryOptional, readPluginBundle } from '../marketInstall'
import { sandboxSelf } from '../sandboxChild'
import { backfillStoreRecords, identityVerdict, readPluginInstallRecord } from '../pluginInstallRecord'
import { appendAssetTrace, PLUGIN_MAIN_OUTSIDE, pluginAssetInfo, resolvePluginMain, setPluginAssetRoots, verifyDeclaredEntry, type AssetRoot } from '../pluginAssetProtocol'
import { currentOnlineRoot } from './activeVault'
import type { PluginStorageRequest } from '@amadeus-shared/pluginStorage'
import { writePrivateJson } from '../configWrite'
import { networkOf } from '@amadeus-shared/pluginSource'
import '../mainMessages' // P1-K5:main.dialog.openVault 在这里登记(main.ts 也 import,重复登记同值无害)

const runFile = promisify(execFile)

// Electron 的 clipboard.writeBuffer 每调用一次都会清掉之前的 flavor;依次写 text / file-url 的
// 结果永远只剩最后一项。macOS 用 AppKit 的单枚 NSPasteboardItem 一次写齐所有表示,才能同时满足
// 「Forsion 内粘引用」与「外部 App 粘真实文件/图片」。参数从 argv 传入,不拼脚本、不执行用户文本。
const MAC_ATTACHMENT_CLIPBOARD_JXA = `ObjC.import('AppKit')
function run(argv) {
  const pb = $.NSPasteboard.generalPasteboard
  pb.clearContents
  const item = $.NSPasteboardItem.alloc.init
  item.setStringForType($(argv[0]), $.NSPasteboardTypeString)
  item.setStringForType($(argv[0]), $('application/x-forsion-attachment-reference'))
  item.setStringForType($(argv[1]), $('public.file-url'))
  item.setStringForType($(argv[1] + '\\r\\n'), $('text/uri-list'))
  item.setStringForType($(argv[2]), $.NSPasteboardTypeHTML)
  if (argv[3]) {
    const image = $.NSImage.alloc.initWithContentsOfFile($(argv[3]))
    if (image) item.setDataForType(image.TIFFRepresentation, $.NSPasteboardTypeTIFF)
  }
  pb.writeObjects($.NSArray.arrayWithObject(item))
}`

async function writeMacAttachmentClipboard(md: string, url: string, html: string, imagePath: string): Promise<boolean> {
  try {
    await runFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', MAC_ATTACHMENT_CLIPBOARD_JXA, '--', md, url, html, imagePath], { timeout: 5_000 })
    return true
  } catch {
    return false
  }
}


const SAMPLE_MANIFEST = `{
  "id": "hello-amadeus",
  "name": "Hello Amadeus",
  "version": "1.0.0",
  "apiVersion": 1,
  "description": "示例插件：演示命令、slash 项、主题与自定义视图四种贡献点。",
  "main": "main.js"
}
`

// The plugin body runs with \`ctx\` in scope and may return a disposer (see PluginContext).
const SAMPLE_MAIN = `// Hello Amadeus —— 示例插件。文件体即 setup(ctx)，可 return 一个清理函数。
// ⚠️ 命令/slash 的 id 处于全局命名空间（与其他插件共享），必须带自己的插件前缀，
//    如 'hello-amadeus-greet'——裸 id（'start'/'hello'）两个插件一撞就互相顶掉。
ctx.registerCommand({
  id: 'hello-amadeus-greet',
  title: 'Hello：打个招呼',
  keywords: 'hello hi 你好 shili',
  run: async () => {
    ctx.app.notify('你好，来自示例插件 👋')
    // 插件产出的文件写进自己的「工作文件夹」（设置页每个插件自动有一条，默认=插件名；整库可读写、越界被拒）
    if (ctx.app.workFolder) await ctx.app.writeFile(ctx.app.workFolder() + '/你好.md', '# 你好\\n\\n由示例插件写入。\\n')
  },
})
ctx.registerSlashItem({
  id: 'hello-amadeus-signature',
  label: '示例签名',
  icon: '✶',
  group: '示例',
  scaffold: '> —— 由 Amadeus 示例插件插入\\n\\n',
  keywords: 'sign 签名 shili sample',
})
// 主题 id 同样要独一无二（它就是 data-theme 的值，也是样式注入的键）。
ctx.registerTheme({
  id: 'sky',
  label: '天蓝',
  swatch: '#38bdf8',
  css: "[data-theme='sky'][data-mode='light']{--primary:#0284c7;--primary-2:#0369a1;--on-primary:#ffffff} [data-theme='sky'][data-mode='dark']{--primary:#38bdf8;--primary-2:#7dd3fc;--on-primary:#04283b}",
})
// 自定义视图：纯 DOM mount，宿主注册为 plugin:hello-amadeus:hello-board——
// Space 配方可用这个名字组合它；mount 里起的定时器/监听在返回的清理函数里收掉。
ctx.registerView({
  id: 'hello-board',
  title: 'Hello 面板',
  mount(el) {
    el.style.padding = '16px'
    el.textContent = '来自示例插件的自定义视图 ✶'
    return () => { /* 清理定时器/监听 */ }
  },
})
ctx.registerCommand({
  id: 'hello-amadeus-open-board',
  title: 'Hello：打开示例视图',
  keywords: 'board view 视图 shili',
  run: () => ctx.openView('hello-board'),
})
// 通知 + 全局状态栏（2026-07-23 起；老宿主没有这两个 API——可选链让插件在老宿主静默降级）。
// 通知：右上角卡片，来源自动标插件名，用户可在设置里按插件静音——当提示用，别当数据通道。
ctx.registerCommand({
  id: 'hello-amadeus-notify',
  title: 'Hello：弹一条通知',
  keywords: 'notify toast 通知 shili',
  run: () => ctx.notify?.('来自示例插件的通知 ✶', { level: 'success' }),
})
// 状态栏项：数据驱动（无需 React）；返回 handle 可随时 update；禁用插件时宿主自动清理。
const sbHandle = ctx.registerStatusItem?.({
  id: 'hello',
  side: 'right',
  text: '✶ hello',
  title: 'Hello Amadeus 示例状态项（点击打开示例视图）',
  onClick: () => ctx.openView('hello-board'),
})
// 轮询类插件把持续状态写进状态栏（sbHandle?.update({ text: '…' })），瞬时事件才用 notify。
void sbHandle
// Tangu 侧的只读探针：当前对话用的模型 / 当前 Space。
// ⚠️ ctx.tangu 在非 Tangu 宿主上**整个不存在**（纯 Amadeus 壳、unit 设备页）——一律可选链，
//    并且要有降级路径；直接 ctx.tangu.activeModel() 会让整个插件装载失败。
ctx.registerCommand({
  id: 'hello-amadeus-whichmodel',
  title: 'Hello：我在跟哪个模型说话？',
  keywords: 'model tangu 模型 shili',
  run: () => {
    const m = ctx.tangu?.activeModel()
    ctx.notify?.(m ? \`\${m.name}（\${m.id}）· Space=\${ctx.tangu?.activeSpace()}\` : '这个宿主没有 Tangu 对话')
  },
})
// 模型/Space 变了才回调（不是每次 store 变更）。退订宿主也会兜，但自己也收。
const offTangu = ctx.tangu?.subscribe(() => { /* 重画你的 UI */ })
// 想做「按某个裸字母弹出自己的全屏浮层」？两条纪律：浮层根要 -webkit-app-region:no-drag 且
// append 到 body；按键自挂 keydown（宿主热键表没有输入焦点闸，绑裸字母会在打字时触发）。
// 完整写法见技能 forsion-plugin 的「全屏浮层」节。
return () => { offTangu?.() }
`

/** quitHeld:这一次 before-quit 正被同步门禁拦着问用户(main.ts 递 syncGateChain 在不在)。旧引擎的退出钩子那次不停同步,
 *  放行时才停;「取消退出」= 旧引擎一直在跑(syncQuitGate.onQuitProceeding)。缺省恒假 = 和原来的 app.once 一样。 */
export function registerIpc(isTrustedSender: (e: IpcMainInvokeEvent) => boolean,
  getWindow: () => BrowserWindow | null, cloudFactory: AmadeusSyncFactory | null = null, quitHeld: () => boolean = () => false, getSettingsWindow: () => BrowserWindow | null = () => null,
  landingHost?: Pick<ReturnType<typeof createOnlineLandingHost>, 'commitGuard' | 'committed' | 'localMounted' | 'blocksLocalWrite' | 'waitForLocalMount'>,
  engine: () => Promise<{ url: string; token: string } | null> = async () => null): {
  getVaultRoot: () => string | null
  bareAttachments: VaultManager['bareAttachments']
  resolveSharedAsset: (vaultRel: string) => string | null
  restartSync: () => Promise<void>
  stopSync: () => Promise<void>
  readExternalPlugins: (opts?: { dev: true; addons: true; inspect: true }) => Promise<ExternalPluginSource[]>
  devPluginRoots: () => Promise<Array<{ id: string; dir: string }>>
  vaultFace: VaultFace
  drainLocalWrites(): Promise<void>
  closeWatcher(): Promise<void>
} {
  const vault = new VaultManager({
    openDirectory: async () => {
      const res = await dialog.showOpenDialog({ title: mt('main.dialog.openVault'), properties: ['openDirectory', 'createDirectory'] })
      return res.canceled ? null : res.filePaths[0] ?? null
    },
    logActivity,
  })
  const indexReads = new Set<string>([
    IPC.search, IPC.backlinks, IPC.exclusiveAssets, IPC.listTags, IPC.listMarks, IPC.pagesByTag,
    IPC.resolveEmbed, IPC.blockBacklinks, IPC.pageIcons, IPC.pageAliases, IPC.unresolvedLinks, IPC.unlinkedMentions,
  ])
  // Install the wait before the first await after setRoot. Another window can already query this root.
  const beginIndex = () => {
    let finish!: () => void, fail!: (error: unknown) => void
    const ready = new Promise<void>((resolve, reject) => { finish = resolve; fail = reject })
    const wait = { ready, finish, fail, pending: true }
    const settled = () => { wait.pending = false }
    void ready.then(settled, settled)
    return wait
  }
  let indexMount: { wait: ReturnType<typeof beginIndex>; started: boolean; notify: boolean; scan?: Promise<void> } | undefined
  const readIndex = async (read: () => unknown) => {
    const mount = indexMount
    const wait = mount?.wait
    if (wait) await wait.ready
    if (mount !== indexMount) throw new Error('vault-scope-changed')
    if (mount?.wait !== wait) throw new Error('vault-index-incomplete')
    const result = await read()
    // Attachment lookups can yield to another switch after the index is ready.
    if (mount !== indexMount) throw new Error('vault-scope-changed')
    if (mount?.wait !== wait) throw new Error('vault-index-incomplete')
    return result
  }
  let structureTimer: ReturnType<typeof setTimeout> | null = null
  const structureEchoes = new StructureEchoLedger()
  let pendingScan: Promise<boolean> | undefined
  let watcherGeneration = 0
  const resetStructure = () => {
    indexMount?.wait.fail(new Error('vault-scope-changed'))
    indexMount = undefined
    watcherGeneration++
    if (structureTimer) clearTimeout(structureTimer)
    structureTimer = null
    pendingScan = undefined
    structureEchoes.reset()
  }

  // 文件变更回灌播给**所有**窗口:拖出的 detached 窗里同样有编辑器/画板/日历,
  // 只发主窗 = 那些窗永远显示旧内容(getWindow() 恒为主窗)。
  // 2026-08-24 起同时扇出给 Unit 设备页的 SSE 订阅(watcher 外部改动、改名引用重写都借此到远端);
  // SSE 事件带 origin(写入者的 clientId / 'host'=B 的渲染层 / null=watcher 等无主来源),
  // 远端桥按 origin 丢自己的回声 —— 路径时间窗方案有预臂竞态+误吞真改动,已废(Codex P1)。
  const vaultEventSubs = new Set<(channel: string, payload: unknown, origin: string | null) => void>()
  // 带库内路径的回灌事件一律 `/`(vaultRel):payload 常是调用方递进来的原样路径,可能是渲染层老标签的 `\` 写法。
  const PATH_EVENTS = new Set<string>([IPC.externalChange, IPC.fileChange, IPC.dbChange])
  const relPayload = (channel: string, payload: unknown): unknown => (PATH_EVENTS.has(channel) && typeof payload === 'string' ? vaultRel(payload) : payload)
  const emitRemote = (channel: string, payload: unknown, origin: string | null): void => {
    payload = relPayload(channel, payload)
    for (const s of [...vaultEventSubs]) { try { s(channel, payload, origin) } catch { /* 订阅者自理 */ } }
  }
  const notifyWindows = (channel: string, payload?: unknown): void => {
    payload = relPayload(channel, payload)
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(channel, payload)
  }
  const notifyAll = (channel: string, payload?: unknown): void => {
    notifyWindows(channel, payload)
    emitRemote(channel, payload, null)
  }
  const index = new VaultIndex(vault, ready => {
    const mount = indexMount
    if (!mount) { void ready.catch(() => {}); return }
    // Watcher, structure and manual scans can all repair a failed index or invalidate a good one.
    if (!mount.wait.pending) mount.wait = beginIndex()
    const wait = mount.wait
    mount.scan = ready
    void ready.then(() => {
      if (!mount.started || mount !== indexMount || mount.scan !== ready) return
      wait.finish()
      if (!mount.notify) return
      mount.notify = false
      const root = vault.getRoot()
      for (const w of BrowserWindow.getAllWindows()) {
        if (w.isDestroyed() || rendererRoots.get(w.webContents.id) !== root) continue
        try { w.webContents.send(IPC.indexReady, root) } catch { /* Window closed during delivery. */ }
      }
    }, error => {
      if (!mount.started || mount !== indexMount || mount.scan !== ready) return
      mount.notify = true
      wait.fail(error)
    })
  })
  const buildIndex = (mount: NonNullable<typeof indexMount>) => {
    mount.started = true
    if (!mount.wait.pending) mount.wait = beginIndex()
    const wait = mount.wait
    try { void index.build().catch(wait.fail) }
    catch (error) { mount.notify = true; wait.fail(error) }
    return wait.ready
  }
  // 渲染层的路径广播(树上改名 / 挪走 / 删除)转给**其它**窗口:标签、scope、多维表白板条目的跟随都只在
  // 发起窗口的 realm 里跑,structureChange 又不带路径 → 分离窗 / Mini 卡一直攥着旧路径。发起窗口已处理过,不回发。
  // 直接挂 ipcMain,不走下面的 handle():那个会进 /vault/rpc 派发表,远端设备不该能往本机窗口里灌路径广播。
  ipcMain.handle(IPC.pathGone, (e, event) => {
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed() && w.webContents !== e.sender) w.webContents.send(IPC.pathGone, event)
  })
  /**
   * 写通道 → 回灌事件映射。为什么需要它:savePage 一类的写不广播(本窗自己知道),watcher 又按
   * 自写账本压掉主进程落盘 —— 设备互联后「另一端」就永远听不到。两个派发口各补一半:
   *   渲染层 IPC 起源 → 只发 SSE 给远端(本机各窗维持既有静默,不动外部回灌 P0 契约);
   *   RPC 起源(远端写) → 本机窗口回灌 + SSE(带写入者 origin,远端桥据此丢自己的回声)。
   * 笔记写(savePage / 外科 fm / v4 的 writeTextFile)一律 externalChange —— 编辑器只听这一条;非笔记文件
   * 走 fileChange 给插件 watchFile。判据 = vault.isPagePath(评审 G1-04:v4 笔记曾被映射成 fileChange)。
   * ⚠️ reconcilePage 是只读重载(本身就是 externalChange 的响应),映射它=回灌风暴+带新打字的
   *    窗口被旧盘面回灌丢字,绝不能进这张表(Codex P1)。
   */

  // vault 面 handler 统一注册口:落 ipcMain + 进派发表(unitWeb 的 /vault/rpc 走 callVault)。
  // A detached renderer may still hold a document from a previous cloud root.
  // Its late relative-path IPC must fail instead of targeting the new root.
  const rendererRoots = new Map<number, string | null>()
  // A closing or reloading page sends its last edits on these, when its frame may already be gone. No sender check.
  const UNLOAD_SAVES = new Set<string>([IPC.writeTextFile, IPC.drawingWrite, IPC.dbWrite, IPC.dbWriteCas])
  const BINDS_ROOT = new Set<string>([IPC.restoreVault, IPC.openVault, IPC.switchVault, IPC.createVault, IPC.switchLegacyMirror])
  const remoteRoots = new Map<string, string | null>()
  const pendingVaultWrites = new Set<Promise<unknown>>()
  /** ctx.net.download 正在下的那些;建在下面登记通道的地方。 */
  let downloads: ReturnType<typeof createPluginDownloads> | null = null
  let handoffs: PluginHandoffs | null = null
  const drainLocalWrites = async () => {
    while (pendingVaultWrites.size) await Promise.allSettled([...pendingVaultWrites])
  }
  const writesVault = (channel: string): boolean => !!VAULT_WRITE_EVENTS[channel] ||
    channel === IPC.reconcilePage || channel === IPC.patchMark
  const vaultHandlers = new Map<string, (e: unknown, ...args: any[]) => unknown>()
  const isPagePath = (rel: string): boolean => vault.isPagePath(rel)
  const handle = (channel: string, fn: (e: unknown, ...args: any[]) => unknown, desktopOnly = false): void => {
    if (indexReads.has(channel)) {
      const query = fn
      fn = (e, ...args) => readIndex(() => query(e, ...args))
    } else if (channel === IPC.reindex) {
      fn = () => {
        if (!indexMount) return index.build()
        return indexMount.started ? buildIndex(indexMount) : indexMount.wait.ready
      }
    }
    if (!desktopOnly && channel !== IPC.transferEntry) vaultHandlers.set(channel, fn)
    ipcMain.handle(channel, async (e, ...a) => {
      if (!UNLOAD_SAVES.has(channel) && !isTrustedSender(e)) throw new Error('forbidden')
      if (channel === IPC.transferEntry && (!vault.getRoot() || isManagedCloudVault(vault.getRoot()!))) throw Error('Local vault required')
      const mayBind = BINDS_ROOT.has(channel)
      if (!mayBind && rendererRoots.has(e.sender.id) && rendererRoots.get(e.sender.id) !== vault.getRoot()) {
        throw new Error('The active vault changed; reload the current account before editing')
      }
      if (writesVault(channel) && landingHost?.blocksLocalWrite(vault.getRoot(), e.sender)) throw new Error('vault-scope-changed')
      const operation = Promise.resolve(fn(e, ...a))
      if (writesVault(channel)) pendingVaultWrites.add(operation)
      try {
        let r = await operation
        if (channel === IPC.restoreVault) {
          let waiting: Promise<void> | undefined
          while (r && (waiting = landingHost?.waitForLocalMount(e, (r as { root: string }).root))) {
            await waiting
            r = await fn(e, ...a)
          }
        }
        if (mayBind && r) {
          const mountedRoot = (r as { root: string }).root
          rendererRoots.set(e.sender.id, mountedRoot)
          landingHost?.localMounted(e, mountedRoot)
        }
        const inspecting = channel === IPC.transferEntry && a[0]?.mode === 'inspect'
        const ev = inspecting || casRejected(channel, r) ? undefined : VAULT_WRITE_EVENTS[channel]?.(a, isPagePath) // 被拒的 CAS 没写,不叫人回灌
        if (ev) {
          emitRemote(ev[0], ev[1], 'host')
          // Drawing echoes are suppressed by the watcher. Other local renderers
          // need the same committed scene notification as Unit clients.
          if (channel === IPC.drawingWrite) {
            for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed() && w.webContents !== e.sender) w.webContents.send(ev[0], relPayload(ev[0], ev[1]))
          }
        }
        return r
      } finally { pendingVaultWrites.delete(operation) }
    })
  }

  // 云镜像迁移到隐藏目录:必须早于任何引擎创建/启动(整目录 rename,保 shadow 一致)。
  migrateCloudMirrorDir()

  const watcher = new VaultWatcher(
    vault,
    (pagePath) => {
      void index.update(pagePath) // keep search/backlinks/embeds fresh on external edits
      notifyAll(IPC.externalChange, pagePath)
    },
    (pagePath, kind, root) => {
      if (root !== vault.getRoot()) return
      const generation = watcherGeneration
      const scan = structureEchoes.match(root, pagePath, kind)
      // A single successful scan must cover the entire burst, including both sides of a move.
      if (!structureTimer) pendingScan = scan
      else {
        if (pendingScan !== scan) pendingScan = undefined
        clearTimeout(structureTimer)
      }
      structureTimer = setTimeout(async () => {
        structureTimer = null
        const covered = pendingScan
        pendingScan = undefined
        const current = () => generation === watcherGeneration && root === vault.getRoot()
        if (!covered || !await covered) {
          if (!current()) return
          await index.build().catch(() => {})
        }
        // Windows fetch icons as soon as they receive this event.
        if (current()) notifyAll(IPC.structureChange)
      }, 300)
    },
    (dbPath) => {
      // 外部改 .db(如 agent 直连磁盘改日历)→ 通知渲染端热重载对应 dbStore 条目。
      notifyAll(IPC.dbChange, dbPath)
    },
    (filePath) => {
      // 外部改其余文件(插件片段库 .js 之类)→ 渲染端 ctx.app.watchFile 按路径分发。
      notifyAll(IPC.fileChange, filePath)
      if (pluginTakeoverSuffix(filePath)) void docEntryChanged(filePath, 'change')
    },
    undefined,
    (filePath, kind) => { void docEntryChanged(filePath, kind) },
  )
  // 文档身份(2026-12-19,fs/docStore):库外的 id 表跟着库内挪动 / 外部改名走;改名后的旧路径 / 新路径都会进这里。
  const docStore = createDocStore({
    root: () => path.join(tanguDataDir(), 'doc-store'),
    // Only ENOENT counts as gone: a permission or I/O error on the original must not let a copy take its id.
    exists: (root, rel) => fs.lstat(path.join(root, rel)).then(() => true, (e: NodeJS.ErrnoException) => e?.code !== 'ENOENT' && e?.code !== 'ENOTDIR'),
  })
  vault.addMoveListener((root, from, to) => { void docStore.moved(root, from, to).catch((e) => console.warn('[amadeus] doc id move failed', e)) })
  const docEntryChanged = async (filePath: string, kind: 'add' | 'unlink' | 'change'): Promise<void> => {
    const root = vault.getRoot()
    if (!root) return
    try {
      if (kind === 'unlink') return await docStore.removed(root, filePath)
      // Hash only when it can matter: a change to a document with an id (keeps its content hash fresh for later rename
      // matching), or an add while other ids exist (could be one of them renamed). Streamed, off the main thread's heap.
      const status = await docStore.status(root, filePath)
      if (kind === 'change' ? status !== 'live' : status !== 'other') return
      const sha = await sha256File(vault.absPath(filePath))
      if (vault.getRoot() !== root) return
      if (kind === 'change') await docStore.noteContent(root, filePath, sha)
      else await docStore.added(root, filePath, sha)
    } catch (e) { console.warn('[amadeus] doc id update failed', filePath, e) }
  }

  // registerVaultHandlers 统一捕获并记录 lastPage 写失败;已提交的笔记操作仍然成功。
  const rememberPage = (pagePath: string): Promise<void> => writeConfig({ lastPage: vaultRel(pagePath) })
  const defaultVaultRoot = (): string => path.join(defaultWorkspaceDir(), 'Amadeus')
  // 云镜像不清:那里的删除会同步出去,别的设备和成员也在用。
  const trashJanitor = createTrashJanitor({
    vault,
    eligible: (root) => !isManagedCloudVault(root),
    track: (work) => { pendingVaultWrites.add(work); const done = (): void => { pendingVaultWrites.delete(work) }; work.then(done, done) },
    onRemoved: () => notifyAll(IPC.structureChange),
  })
  // 只给本机窗口,不进 /vault/rpc 派发表:远端改短天数等于能远程彻底删除。
  handle(IPC.trashPolicy, () => trashJanitor.policy(), true)
  handle(IPC.setTrashDays, (_e, days: number) => trashJanitor.setDays(days), true)

  const mountedTree = async (root: string, keepLastPage: boolean) => {
    const mount = indexMount
    const [{ pages, folders }, { lastPage: stored }] = await Promise.all([vault.listPageTree(), readConfig()])
    if (mount !== indexMount) throw new Error('vault-scope-changed')
    const lastPage = stored && vaultRel(stored) // 老版本在 Windows 上记的是 `\` 写法
    return {
      root, pages, folders, strictExistingWrites: true as const,
      lastPage: keepLastPage && lastPage && pages.includes(lastPage) ? lastPage : undefined,
    }
  }

  /** 切到某个根:统一收口(setRoot + watcher + index + 返回渲染端所需载荷)。 */
  const activateRoot = async (root: string, keepLastPage: boolean): Promise<{ root: string; pages: string[]; folders: string[]; lastPage?: string; strictExistingWrites: true }> => {
    if (root === vault.getRoot() && indexMount?.started && indexMount.wait.pending) return mountedTree(root, keepLastPage)
    if (root !== vault.getRoot() && pendingVaultWrites.size && indexMount?.notify) index.releaseJoinedBuilds()
    while (pendingVaultWrites.size) await Promise.allSettled([...pendingVaultWrites])
    const switched = vault.getRoot() !== root
    resetStructure()
    vault.setRoot(root)
    const mount = indexMount = { wait: beginIndex(), started: false, notify: true }
    try {
      if (switched) {
        index.resetForRoot()
        downloads?.vaultChanged(root)
        handoffs?.vaultChanged(root)
      }
      if (!isManagedCloudVault(root)) void downloads?.sweep(root)
      if (switched && !isManagedCloudVault(root)) {
        await recoverNoteMove(vault, root, replayMove).catch(e => console.warn('[amadeus] interrupted move requires attention', e))
        if (mount !== indexMount) throw new Error('vault-scope-changed')
      }
      watcher.start(root)
      // 只有默认库是我们种过的;失败不挡开库,下次再试
      if (path.resolve(root) === defaultVaultRoot()) await trashSeedCalendar(vault).catch((e) => console.warn('[amadeus] seed calendar cleanup failed', e))
      const tree = await mountedTree(root, keepLastPage)
      if (mount !== indexMount) throw new Error('vault-scope-changed')
      // Take a fresh listing after returning the tree. The watcher can still
      // suppress additions made during its initial directory traversal.
      setImmediate(() => { if (mount === indexMount) void buildIndex(mount) })
      trashJanitor.sweepSoon()
      return tree
    } catch (error) {
      mount.wait.fail(error)
      throw error
    }
  }

  /** 首启无 lastVault:自带默认工作区 ~/Forsion/Amadeus(dev→~/Forsion-Dev/Amadeus)。不种日历,默认日历是引擎的 human/CALENDAR.db。
   *  幂等:目录已存在不动(用户后来选过别的 vault 则走不到这里)。 */
  const ensureDefaultVault = async (): Promise<{ root: string; pages: string[]; folders: string[] }> => {
    const root = defaultVaultRoot()
    await fs.mkdir(root, { recursive: true })
    // restoreVault / Extend switchSide 的 IPC 接收 reject:配置没存上就不切根。回落不清在线库。
    await writeConfig({ lastVault: root, localVault: root, lastPage: undefined }, undefined, { keepActiveVault: true })
    return activateRoot(root, false)
  }

  const localConfig = async (): Promise<AmadeusConfig> => normalizeLocal(await readConfig(), isManagedCloudVault)
  /** 本地侧换库:校验 → 记清单、钉同步库(vaultList.ts)→ 等在途写落盘 → 换根。
   *  ⚠️ 等写的循环退出到 activateRoot 里的 setRoot 之间不许有 await:否则旧窗口的写能在空档里通过根校验,
   *  读的是旧库、落盘时根已换成新库(Codex 评审 P0)。setRoot 之后旧窗口的写一律被 handle() 的根校验拒掉。 */
  const switchLocalVault = async (root: string, landing?: { ref: OnlineVaultRef; guard(): Promise<(() => boolean) | null>; committed(): void }): Promise<Awaited<ReturnType<typeof activateRoot>>> => {
    if (isManagedCloudVault(root)) throw new Error('cloud-vault-forbidden')
    if (!(await fs.stat(root).then((s) => s.isDirectory(), () => false))) throw new Error('vault-missing')
    // 切本机库 = 不再恢复在线库:和 switchPatch 同一次落盘清掉 activeVault(H3 定稿第 2 节)
    const physicalRoot = await fs.realpath(root)
    const canCommit = await landing?.guard()
    if (landing && !canCommit) throw new Error('vault-scope-changed')
    const leftOnline = await updateLocalVaultConfig((cfg) => {
      if (landing && !vaultList(normalizeLocal(cfg, isManagedCloudVault)).some((v) => samePath(v.root, root))) throw new Error('vault-not-listed')
      Object.assign(cfg, switchPatch(normalizeLocal(cfg, isManagedCloudVault), root))
    }, undefined, landing && canCommit ? { ref: landing.ref, canCommit } : undefined)
    if (leftOnline) landing?.committed()
    adoptVaultCreation(physicalRoot)
    // 换完根再广播:别的窗口收到就 restoreVault(true),拿到的得是新根
    try { return await activateRoot(root, true) } finally { if (leftOnline) notifyWindows(ACTIVE_VAULT_IPC.changed, { ref: null }) } // 同步跑到 vault.setRoot
  }

  handle(IPC.switchLegacyMirror, async () => {
    const account = currentCloudAccountId()
    if (!account) throw new Error('legacy-mirror-unavailable')
    const root = cloudVaultDir(account)
    await selectLegacyMirror(account, root, isManagedCloudVault)
    while (pendingVaultWrites.size) await Promise.allSettled([...pendingVaultWrites])
    if (currentCloudAccountId() !== account) throw new Error('account_changed')
    try { return await activateRoot(root, false) }
    finally { notifyWindows(ACTIVE_VAULT_IPC.changed, { ref: null, legacyMirrorRoot: root }) }
  }, true)

  handle(IPC.openVault, async () => {
    const root = await vault.openDialog()
    return root ? switchLocalVault(root) : null
  })

  handle(IPC.switchVault, async (e, root: unknown, rawLanding?: {
    id?: unknown; ref?: unknown; binding?: { id?: unknown; root?: unknown; generation?: unknown }; round?: unknown,
  }) => {
    const listed = vaultList(await localConfig()).find((v) => typeof root === 'string' && samePath(v.root, root))
    if (!listed) throw new Error('vault-not-listed')
    const event = e as Electron.IpcMainInvokeEvent
    if (e && landingHost?.waitForLocalMount(event, listed.root)) throw new Error('vault-scope-changed')
    if (rawLanding === undefined) return switchLocalVault(listed.root)
    const ref = parseOnlineVaultRef(rawLanding?.ref)
    const binding = rawLanding?.binding
    const id = rawLanding?.id
    const round = parseOnlineLandingRound(rawLanding?.round)
    if (!e || !ref || !landingHost || !round || typeof id !== 'string' || typeof binding?.id !== 'string' ||
      binding.root !== listed.root || typeof binding.generation !== 'number' || !Number.isSafeInteger(binding.generation)) {
      throw new Error('vault-scope-changed')
    }
    const proof = { id: binding.id, root: binding.root, generation: binding.generation }
    const guard = () => landingHost.commitGuard(event, { id, ref, binding: proof, round })
    return switchLocalVault(listed.root, { ref, guard, committed: () => landingHost.committed(id) })
  })

  // 新建 = <工作区>/Vaults/<名>;同名文件夹已在就报错,不悄悄并进别人的文件夹。
  handle(IPC.createVault, async (_e, name: unknown) => {
    const dir = vaultDirName(name)
    if (!dir) throw new Error('invalid-name')
    const parent = path.join(defaultWorkspaceDir(), 'Vaults')
    await withVaultRegistry(async () => {})
    await fs.mkdir(parent, { recursive: true })
    const root = path.join(parent, dir)
    await fs.mkdir(root)
    return switchLocalVault(root)
  })

  const adoptVaultCreation = registerVaultCreateIpc(ipcMain, getWindow, getSettingsWindow, async (root) => {
    while (pendingVaultWrites.size) await Promise.allSettled([...pendingVaultWrites])
    if (samePath(vault.getRoot() ?? undefined, root)) {
      resetStructure()
      watcher.stop()
      vault.setRoot(null)
      index.resetForRoot()
      downloads?.vaultChanged(null)
      handoffs?.vaultChanged(null)
    }
  })

  // 清单 / 移出 / 显示不绑根:别的窗口还停在旧库时也要能看菜单。
  const listVaultRows = async (fields: VaultFields) => {
    const cfg = normalizeLocal(fields, isManagedCloudVault)
    const pinned = syncVaultRoot(cfg)
    const owned = contentSyncOwned(currentCloudAccountId())
    const home = app.getPath('home')
    return Promise.all(vaultList(cfg).filter((v) => !isManagedCloudVault(v.root)).map(async (v) => ({
      root: v.root,
      name: path.basename(v.root),
      display: v.root.startsWith(home + path.sep) ? `~${v.root.slice(home.length)}` : v.root,
      current: samePath(v.root, cfg.localVault),
      sync: owned && samePath(v.root, pinned),
      pinned: samePath(v.root, pinned),
      exists: await fs.stat(v.root).then((s) => s.isDirectory(), () => false),
    })))
  }
  ipcMain.handle(IPC.listVaults, async (e) => {
    if (!isTrustedSender(e)) throw new Error('forbidden')
    return listVaultRows(await withVaultRegistry(async (stored) => stored))
  })
  ipcMain.handle(IPC.listVaultsForMenu, async (e) => {
    if (!isTrustedSender(e)) throw new Error('forbidden')
    const { config, degraded } = await readVaultMenuRegistry()
    return { rows: await listVaultRows(config), degraded }
  })
  // 插件 ctx.app.vaults(2026-11-27+):同一份清单 + 当前挂着的根,标出云端镜像。配置读失败或清单待恢复时 reject(readConfigStrict)。
  // ⚠️ 直接 ipcMain.handle、不走 handle():那张派发表会经 /vault/rpc 交给设备页,这里全是本机绝对路径。
  ipcMain.handle(IPC.pluginVaults, async (e) => {
    if (!isTrustedSender(e)) throw new Error('forbidden')
    return pluginVaultRows(normalizeLocal(await readConfigStrict(), isManagedCloudVault), vault.getRoot(), isManagedCloudVault)
  })
  ipcMain.handle(IPC.forgetVault, async (_e, root: unknown) => {
    if (!isTrustedSender(_e)) throw new Error('forbidden')
    if (typeof root !== 'string') return false
    let ok = false
    try {
      const physicalRoot = await fs.realpath(root).catch(() => path.resolve(root))
      await withVaultRegistry(async (cfg, save) => {
        const patch = forgetPatch(normalizeLocal(cfg, isManagedCloudVault), root)
        if (!patch) return
        await save(patch.vaults)
        adoptVaultCreation(physicalRoot)
        ok = true
      })
    } catch {
      console.warn('[amadeus] could not save the vault list')
      return false
    }
    return ok
  })
  ipcMain.handle(IPC.revealVault, async (_e, root: unknown) => {
    if (!isTrustedSender(_e)) throw new Error('forbidden')
    const listed = vaultList(await localConfig()).find((v) => typeof root === 'string' && samePath(v.root, root))
    if (listed) shell.showItemInFolder(listed.root)
  })

  let bootRestoreDone = false // 只有启动那一下(第一次真去读配置的 restoreVault)才会把内容坏了的配置挪到一边
  handle(IPC.restoreVault, async (_e, reuseActive?: boolean) => {
    // A new View window shares the mounted vault. Do not switch the global root or restart its watcher.
    const root = reuseActive === true ? vault.getRoot() : null
    const account = currentCloudAccountId()
    if (root && (!isManagedCloudVault(root) || (account && root === cloudVaultDir(account)))) {
      const { pages, folders } = await vault.listPageTree()
      return { root, pages, folders, strictExistingWrites: true }
    }
    const atBoot = !bootRestoreDone
    bootRestoreDone = true
    let { lastVault } = await readConfig()
    if (!lastVault && looseConfigReadFailed()) ({ lastVault } = await readConfig()) // 配置读失败过:再读一次盘
    if (!lastVault && looseConfigReadFailed() && atBoot) {
      // 启动时内容确定坏了(零字节 / 解析不了 / 不是对象):原样挪到一边、从空配置起;I/O 读不了的不挪,照旧拒绝
      const moved = await quarantineCorruptConfig()
      if (moved) console.warn(`[amadeus] config at startup was unreadable content; moved aside as ${moved}, starting from an empty config`)
      ;({ lastVault } = await readConfig())
    }
    if (!lastVault) {
      // 读不出 ≠ 首启:不拿默认库盖掉用户选过的库(写会重读,读得到就以真底稿为底写默认库)
      if (looseConfigReadFailed()) throw new Error('amadeus-config-unreadable')
      // An explicit online selection can have no parked local root after a successful stop.
      // Keep that state across startup and offline fallback.
      if (Array.isArray((await readConfig()).vaults) && await readActiveVault()) return null
      return ensureDefaultVault() // 首启:自带默认工作区(不再落欢迎页)
    }
    // A saved cloud root may belong to a previous account (or the old unowned
    // mirror). Never mount it for a different account, including signed-out boot.
    if (isManagedCloudVault(lastVault) && (!cloud || !currentCloudAccountId() || lastVault !== cloudVaultDir())) {
      const cfg = await readConfig()
      if (!cfg.localVault || isManagedCloudVault(cfg.localVault)) return ensureDefaultVault()
      lastVault = cfg.localVault
      // restoreVault 的 IPC 将失败传给渲染层;先确认写成功再切根。回落不清在线库。
      await writeConfig({ lastVault, lastPage: undefined }, undefined, { keepActiveVault: true })
    }
    try {
      const stat = await fs.stat(lastVault)
      if (!stat.isDirectory()) return null
    } catch {
      // 活动根曾是云镜像但目录还没建(如换机):兜底重建再进
      if (lastVault === cloudVaultDir()) {
        await fs.mkdir(lastVault, { recursive: true })
        return activateRoot(lastVault, true)
      }
      return null
    }
    return activateRoot(lastVault, true)
  })

  // 发给「发起窗口以外」的本机窗口(v4 笔记写盘后的跨窗回灌,G1-01)。只认渲染层起源:Unit RPC 的
  // origin 是 null,那条的本机广播由 vaultFace.call 按 VAULT_WRITE_EVENTS 负责,这里不重复发。
  const notifyPeers = (origin: unknown, channel: string, payload?: unknown): void => {
    const sender = (origin as { sender?: unknown } | null)?.sender
    if (!sender) return
    payload = relPayload(channel, payload)
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed() && w.webContents !== sender) w.webContents.send(channel, payload)
  }
  const replayMove = registerVaultHandlers({ desktopTransfer: true, vault, index, handle, rememberPage, notifyAll, notifyPeers, logActivity, logNoteEdit, docStore, pageHistory: createPageHistory({ root: () => path.join(tanguDataDir(), 'amadeus-history') }), structureEchoes }) // 版本历史存库外(C-20)

  handle(IPC.openAttachment, async (_e, pagePath: string, ref: string) => {
    const abs = await vault.resolveAttachment(pagePath, ref)
    if (abs) await shell.openPath(abs)
  })

  // 附件复制是双口径:渲染层的 copy 事件先写 markdown 引用(库内粘贴无复制文件),随后主进程
  // 把同一剪贴板补成原生图片 / 文件 URL(库外聊天、文档、Finder 等直接拿到附件本体)。
  // `reference` 由当前 PM 选区序列化,绝不在主进程猜 `![[...]]` / `![](...)` 的磁盘形态。
  handle(IPC.copyAttachment, async (_e, pagePath: string, ref: string, reference: string) => {
    const abs = await vault.resolveAttachment(pagePath, ref)
    const md = typeof reference === 'string' ? reference.trim() : ''
    if (!abs || !md) return false
    const stat = await fs.stat(abs).catch(() => null)
    if (!stat?.isFile()) return false
    const url = pathToFileURL(abs).toString()
    const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    const image = nativeImage.createFromPath(abs)
    const html = image.isEmpty()
      ? `<a href="${esc(url)}">${esc(path.basename(abs))}</a>`
      : `<img src="${esc(url)}" alt="${esc(path.basename(abs))}">`
    if (process.platform === 'darwin' && await writeMacAttachmentClipboard(md, url, html, image.isEmpty() ? '' : abs)) return true

    // 非 macOS 先保证文本 + HTML + 原生图片能共存;Electron 没有跨平台的 file-list 写入 API。
    // 不再追加 writeBuffer —— 它会把前面三种格式全部清掉。
    clipboard.clear()
    clipboard.write({
      text: md,
      html,
      ...(image.isEmpty() ? {} : { image }),
    })
    return true
  })

  // 树/侧栏点开:路径已知且精确 → 直接钳制解析,不走 markdown ref 的 decode/basename 兜底
  // (否则根级同名文件会开错、含字面 %xx 的文件名会被解码到不存在的路径)。
  handle(IPC.openVaultFile, async (_e, vaultRel: string) => {
    const err = await shell.openPath(vault.absPath(vaultRel))
    if (err) throw new Error(err)
  })

  // 导出 PDF:渲染端已把编辑器克隆挂到 #amx-print-root,@media print 只呈现它(见 amadeus-host.css);
  // printToPDF 走打印媒体查询,同文档内 amadeus-asset://、KaTeX 字体全部可用,无需隐藏窗口二次渲染。
  handle(IPC.exportPdf, async (_e, defaultName: string) => {
    const win = getWindow()
    if (!win) return null
    const safe = (defaultName || 'note').replace(/[\\/:*?"<>|]/g, ' ').trim() || 'note'
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      defaultPath: `${safe}.pdf`,
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    })
    if (canceled || !filePath) return null
    const data = await win.webContents.printToPDF({ printBackground: true, pageSize: 'A4' })
    await fs.writeFile(filePath, data)
    shell.showItemInFolder(filePath)
    return filePath
  })

  // 导出 CSV(多维表当前视图):文本已由渲染层算好(含 BOM),这里只负责保存对话框 + 落盘。
  // ⚠️ 落点是**用户自己选的路径**,不经 vault —— 所以不走 vault.writeTextFile 那套(它会钳到库内)。
  handle(IPC.exportCsv, async (_e, defaultName: string, csv: string) => {
    const win = getWindow()
    if (!win) return null
    const safe = (defaultName || 'database').replace(/[\\/:*?"<>|]/g, ' ').trim() || 'database'
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      defaultPath: `${safe}.csv`,
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    })
    if (canceled || !filePath) return null
    await fs.writeFile(filePath, typeof csv === 'string' ? csv : '', 'utf8')
    shell.showItemInFolder(filePath)
    return filePath
  })

  handle(IPC.fetchLinkMeta, (_e, url: string) => fetchLinkMeta(url))
  handle(IPC.searchImages, (_e, q: string) => searchImages(q))

  // Forsion(UI)插件单一目录(market type='amadeus-plugin' 装到同目录)。vault 级装载已砍——
  // Amadeus 只是一个 Space,插件属于 Forsion 桌面本体,不属于某个 vault。
  const globalPluginsDir = (): string => path.join(forsionHomeDir(), 'plugins')

  // 插件 id 统一门禁:manifest id 合法用它,否则回退目录名,两者皆非法 → 拒载。发现与卸载共用同一
  // 规则,否则会出现「能列出/能运行、点卸载却被 id 校验拒绝」的卸不掉插件(codex P1-9);
  // 该 id 还进 localStorage 键与 Space 归属,必须先掐住。
  const SAFE_PLUGIN_ID = /^[a-z0-9][a-z0-9-]{0,63}$/
  const pluginIdOf = effectivePluginId // 单源:与产物注册表同一条规则(shared/products.ts)

  // 卸载墓碑:被卸载插件声明过的文件扩展名**永久**留在 listPages 排除集(毁档防线不随卸载失效——
  // 库里的数据文件还在,掉回笔记被 compiler 改写=毁档,codex P1-1)。文件在共享域顶层,
  // 用户确认迁移/清理数据后可手动删除。
  const extTombstonesFile = (): string => path.join(forsionHomeDir(), 'plugins-ext-tombstones.json')
  const readExtTombstones = (): string[] => {
    try {
      const v = JSON.parse(readFileSync(extTombstonesFile(), 'utf8')) as unknown
      return Array.isArray(v) ? v.filter(isSafePluginExt) : []
    } catch {
      return []
    }
  }

  // 同步预扫插件目录的 manifest.json,收集并校验其 fileExtensions —— 只读 manifest,不依赖 main.js(插件坏了也保住
  // 扩展名保护,Codex #3);同步执行以便在任何 listPages 之前就绪,关掉「listPages 先于 listPlugins 注入」的启动竞态(Codex #2)。
  const collectPluginExts = (): string[] => {
    const exts = new Set<string>(readExtTombstones()) // 已卸载插件的扩展名豁免持久生效
    let entries: import('node:fs').Dirent[]
    try {
      entries = readdirSync(globalPluginsDir(), { withFileTypes: true })
    } catch {
      return [...exts] // 插件目录没了,墓碑(已卸载插件的后缀豁免)照样要生效 —— 返回 [] 会让那些文件掉回笔记管线
    }
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith('.')) continue
      try {
        const m = JSON.parse(readFileSync(path.join(globalPluginsDir(), e.name, 'manifest.json'), 'utf8')) as {
          fileExtensions?: unknown
        }
        if (Array.isArray(m.fileExtensions))
          for (const x of m.fileExtensions) if (isSafePluginExt(x)) exts.add(x.trim().toLowerCase())
      } catch {
        /* skip malformed */
      }
    }
    return [...exts]
  }

  let registeredPluginExts: string[] = []
  const refreshPluginExts = (): void => {
    const extensions = collectPluginExts().sort()
    vault.setPluginFileExtensions(extensions)
    if (extensions.join('\n') === registeredPluginExts.join('\n')) return
    registeredPluginExts = extensions
    notifyWindows(IPC.pluginFileExtensionsChanged, extensions)
  }
  ipcMain.handle(IPC.pluginFileExtensions, () => registeredPluginExts)

  // 捆绑包(bundle)内嵌内容清点:marketInstall.ts 的 readPluginBundle,商店更新器认「是不是捆绑包」用同一个(12-12 返修 E 第二轮第 9 条,A7)。
  const collectBundleInfo = readPluginBundle
  // 随包自动化模板(插件附带自动化第 2 步):只看 automations/ 下有没有 .json,给设置左栏一个「有东西可设」的信号;读不出就当没有(只影响列不列一项,内容和判定都在引擎)
  const hasAutomationTemplates = async (pdir: string): Promise<boolean> => {
    try { return (await fs.readdir(path.join(pdir, 'automations'))).some((n) => n.endsWith('.json') && !n.startsWith('.')) } catch { return false }
  }
  // 拓展包带没带引擎那一半(engineHalfIn)、已安装的门禁(gateInstalledPlugin)、入口可省(pluginEntryOptional)在 marketInstall.ts:
  // 商店更新器暂存 / 换上 / 回退用同一份(12-12 返修 E,R1 P1-4)。按顶层名判、不按 collectBundleInfo 的认法,因为引擎还认点开头的技能目录、跟符号链接。
  /** 拓展没写 main 时 main.js 可以没有;只有「文件不存在」算没有,别的读失败照样报错(读失败 ≠ 空)。 */
  const missingFile = (err: unknown): boolean => (err as NodeJS.ErrnoException | null)?.code === 'ENOENT'

  /** Agent 自建 Space 插件(2026-09-11):`<tanguDataDir>/agents/<slug>/Space/{manifest.json,main.js}` 当外置插件装载。
   *  · id 固定 `agent-<slug>`(manifest 写什么都不认,防顶掉真插件;主根同 id 先扫先赢);
   *  · capabilities / fileExtensions / requiresApp / onboarding / events / bundle 一律不带 —— 没有「用户点安装」这一步授权,
   *    引擎也只认一个 bundle 根(子目录放了也不生效);不可卸载,想不用关开关;
   *  · 目录空 / 无 Space → 不列;有 main.js 但 manifest 缺失或坏 → 列出为 blocked:'invalid' 带原因,让桌面把失败回写给 agent
   *    (agentSpaceSync),而不是静默消失。只有桌面 IPC 路径带它(unit 设备页不带:Space 主槽在桌面)。 */
  const readAgentSpacePlugins = async (seen: Set<string>, addonBaseDirs?: Map<string, string>): Promise<ExternalPluginSource[]> => {
    const out: ExternalPluginSource[] = []
    const root = path.join(tanguDataDir(), 'agents')
    let entries: import('node:fs').Dirent[]
    try {
      entries = await fs.readdir(root, { withFileTypes: true })
    } catch {
      return out
    }
    type SpaceManifest = { name?: unknown; nameEn?: unknown; version?: unknown; description?: unknown; descriptionEn?: unknown; main?: unknown; apiVersion?: unknown; minAppVersion?: unknown; extends?: unknown }
    for (const e of entries) {
      if (!e.isDirectory() || !/^[a-z0-9][a-z0-9-]{0,40}$/.test(e.name)) continue
      // 2026-11-08 方案 D(用户定):Muse Space 主区换成宿主画的「今日简报」,卜算子以前写的 main.js 留在原处、不再装载 ——
      // 装上了没人看,它的报错还会经 agentSpaceSync 回灌成 [feedback],卜算子就会继续改一个不显示的文件。
      if (e.name === 'muse') continue
      const id = `agent-${e.name}`
      if (seen.has(id)) continue
      const sdir = path.join(root, e.name, 'Space')
      let m: SpaceManifest | null = null
      let invalid = ''
      try {
        const parsed: unknown = JSON.parse(await fs.readFile(path.join(sdir, 'manifest.json'), 'utf8'))
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) invalid = 'manifest.json must be a JSON object'
        else m = parsed as SpaceManifest
      } catch (err) {
        try { await fs.access(path.join(sdir, 'main.js')) } catch { continue } // 没有 Space(目录空)→ 不列
        invalid = `manifest.json missing or unparsable: ${err instanceof Error ? err.message : String(err)}`
      }
      const str = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined)
      const blocked = invalid ? 'invalid' : gatePluginManifest({ apiVersion: m?.apiVersion, minAppVersion: m?.minAppVersion, extends: m?.extends }, app.getVersion()) // 拓展不进 agent 自建 Space(缺省拒)
      let code = ''
      if (!blocked) {
        const mainName = str(m?.main, 120)
        const rel = mainName && !mainName.includes('..') && !path.isAbsolute(mainName) ? mainName : 'main.js'
        try {
          code = await fs.readFile(path.join(sdir, rel), 'utf8')
        } catch (err) {
          invalid = `${rel} unreadable: ${err instanceof Error ? err.message : String(err)}`
        }
      }
      const [readme, changelog, iconUrl] = await Promise.all([
        fs.readFile(path.join(sdir, 'README.md'), 'utf8').then((s) => s.slice(0, 65536), () => undefined),
        fs.readFile(path.join(sdir, 'CHANGELOG.md'), 'utf8').then((s) => s.slice(0, 65536), () => undefined),
        readPluginIconDataUrl(sdir),
      ])
      seen.add(id)
      if (!invalid && !blocked) addonBaseDirs?.set(id, sdir)
      out.push({
        id,
        name: str(m?.name, 120) || `${e.name} Space`,
        version: str(m?.version, 40) || '0.0.0',
        description: str(m?.description, 2000),
        nameEn: str(m?.nameEn, 120),
        descriptionEn: str(m?.descriptionEn, 2000),
        iconUrl,
        code: invalid ? '' : code,
        apiVersion: typeof m?.apiVersion === 'number' ? m.apiVersion : 1,
        minAppVersion: str(m?.minAppVersion, 40),
        readme,
        changelog,
        blocked: invalid ? 'invalid' : blocked ?? undefined,
        blockedReason: invalid || undefined,
        agent: e.name,
      })
    }
    return out
  }

  /** Coding Space 的托管项目根(~/Forsion/Project;dev 家 = ~/Forsion-Dev/Project)。与 main.ts 的
   *  `projectsRoot` 同一推导(defaultWorkspaceDir() + 'Project'),别在这里硬编码 ~。 */
  const projectsRootDir = (): string => path.join(defaultWorkspaceDir(), 'Project')

  /**
   * Forsion Sandbox 的**开发态插件来源**(2026-09-21):托管根下开了 `devLoad` 的插件项目,免安装直接进插件宿主。
   * 纪律:
   *  · **不是隔离沙箱** —— 跑在真应用、真笔记库,权限与已安装插件完全相同(所以 capabilities / onboarding / events
   *    一律照发,开发者才测得出自己声明的能力);「安全」由「用户自己在自己的项目上开了这个开关」承担,UI 如实写明。
   *  · 判据是**磁盘上有没有 manifest.json**,不是 product.kind:清单写坏的那一刻 detectKind 会把项目判回 web/unknown,
   *    按 kind 过滤等于「JSON 打错一个逗号,插件从列表里凭空消失、安装版还悄悄顶上来」。没有 manifest.json 才算不是插件。
   *  · 清单坏 / main 读不到 → 列出为 blocked:'invalid' 带原因(与 agent Space 同款),绝不静默消失。
   *  · 声明了 fileExtensions → blocked:'dev-fileext' 且**不读代码**:扩展名保护(collectPluginExts → listPages 排除)
   *    只扫全局 plugins 目录,开发副本造出来的自定义类型文件没人护着,会被笔记 compiler 改写 = 毁档。
   *  · bundle 一律不收:内嵌 agent/技能/引擎插件是「安装」这一步的播种动作,开发态加载不该往引擎里种东西。
   */
  const readDevPlugins = async (seen: Set<string>, addonsOn: boolean, engineOn = false): Promise<ExternalPluginSource[]> => {
    const out: ExternalPluginSource[] = []
    // ⚠️来源名单 = **宿主家目录里的授权**(devLoadStore),不是项目 sidecar 里的标志:项目目录不可信,
    //   克隆 / 解压来的文件夹自带一个 `devLoad:true` 就能零点击以插件权限执行 —— 第一版就是这么漏的(评审 HIGH)。
    //   授权按「产物 id + 授权当时的真实根」双钥匙核对;复制出来的项目(id 被重铸)与搬了家的 sidecar 都对不上。
    const products: Array<{ id: string; root: string; name: string; updatedAt: number }> = []
    const authorizedPluginId = new Map<string, string | null>() // 产物 id → 授权当时的生效插件 id(清单写坏期间沿用)
    // 插件沙箱子进程:唯一的开发来源 = 父进程 spawn 时指定的那个插件目录(pluginSandbox.ts)。授权在父进程那侧(起沙箱要审批)。
    const sandboxDir = process.env.FORSION_SANDBOX === '1' ? process.env.FORSION_SANDBOX_PLUGIN?.trim() : undefined // = isSandboxMode()(测试 mock 掉了 forsionHome,这里直读)
    if (sandboxDir) products.push({ id: 'plugin-sandbox', root: sandboxDir, name: path.basename(sandboxDir), updatedAt: 0 })
    const loads = sandboxDir ? {} : readDevLoads(forsionHomeDir())
    for (const [pid, grant] of Object.entries(loads)) {
      // 原地加入的外部插件项目也在造物里:同一份经目录身份核过的登记(productTrust),否则授权过的外部插件永远加载不出来
      const product = await getProduct(projectsRootDir(), pid, externalCreations(forsionHomeDir())).catch(() => null) // 托管根不存在 / 扫不动 → 当没有
      // 按目录身份(dev+ino)核,不比路径:项目文件夹改了名授权照旧;同 id 的 sidecar 搬进别的文件夹不算。
      if (product && isDevLoaded(loads, product)) { products.push(product); authorizedPluginId.set(product.id, grant.pluginId) }
    }
    products.sort((a, b) => b.updatedAt - a.updatedAt) // 两个项目声明同一个插件 id 时先到先得,顺序得确定
    type DevManifest = {
      id?: unknown; name?: unknown; nameEn?: unknown; version?: unknown; description?: unknown; descriptionEn?: unknown
      main?: unknown; apiVersion?: unknown; minAppVersion?: unknown; requiresApp?: unknown; requiresPlugins?: unknown
      capabilities?: unknown; onboarding?: unknown; guide?: unknown; events?: unknown; fileExtensions?: unknown; widgets?: unknown; storeSources?: unknown
      network?: unknown; internalsVerified?: unknown; extends?: unknown; overlay?: unknown
      extensionPoints?: unknown; extensible?: unknown
    }
    for (const product of products) {
      const pdir = product.root
      let m: DevManifest | null = null
      let invalid = ''
      let manifestUnreadable = false // 清单本身解析不了(不是门禁不收):叠在它上面的拓展说「读不到」
      let raw: string
      try {
        raw = await fs.readFile(path.join(pdir, 'manifest.json'), 'utf8')
      } catch {
        continue // 没有清单 = 这个项目压根不是 Forsion 插件(web 项目误开了开关)→ 不列
      }
      try {
        const parsed: unknown = JSON.parse(raw)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) { invalid = 'manifest.json must be a JSON object'; manifestUnreadable = true }
        else m = parsed as DevManifest
      } catch (err) {
        invalid = `manifest.json unparsable: ${err instanceof Error ? err.message : String(err)}`
        manifestUnreadable = true
      }
      // 清单读不出来时**沿用授权当时的 id**:否则少一个逗号,身份就从 `my-plugin` 漂成目录名 `cool-project`,
      // 被影子住的安装版悄悄回来、开发副本的报错挂到一个没人看的 id 上(Codex 评审)。
      const id = (m ? pluginIdOf(path.basename(pdir), m.id) : null) ?? authorizedPluginId.get(product.id) ?? pluginIdOf(path.basename(pdir), undefined)
      if (!id) {
        console.warn(`[amadeus] 开发态项目 "${path.basename(pdir)}" 的 manifest id 与目录名均非法(须 kebab-case),拒载`)
        continue
      }
      if (seen.has(id)) continue // 两个项目声明同一个插件 id:先扫到的赢(scanProducts 按 updatedAt 倒序,确定)
      const str = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined)
      const declaresExts = Array.isArray(m?.fileExtensions) && m.fileExtensions.some((x) => typeof x === 'string' && !!x)
      // 拓展包(manifest extends,2026-12-05+):门禁与已安装同一套(gateDesktopPlugin);开发副本本来不收 bundle,
      // 但带了引擎那一半的拓展照样拒 —— 装上之后旧引擎会照跑它。
      const isAddon = !invalid && declaresExtends(m)
      // 「拓展的工具和技能」开着:开发副本照样按顶层引擎目录判(引擎那一半点不了名:不在共享 plugins/ 下,渲染层照实说没装上)
      const engineDirs = engineOn && isAddon ? await engineHalfDirsIn(pdir) : undefined
      const gate = invalid ? null : gateDesktopPlugin({ id: m?.id, apiVersion: m?.apiVersion, minAppVersion: m?.minAppVersion, extends: m?.extends, overlay: m?.overlay }, app.getVersion(),
        engineDirs !== undefined
          ? { addons: addonsOn, selfId: id, engine: { dirs: engineDirs } }
          : { addons: addonsOn, selfId: id, engineHalf: isAddon && await engineHalfIn(pdir) })
      if (gate?.reason) invalid = gate.reason
      let blocked: ExternalPluginSource['blocked'] | null = invalid && !gate?.blocked
        ? 'invalid'
        : gate?.blocked ?? (declaresExts ? 'dev-fileext' : null)
      let code = ''
      let entryHash: string | undefined
      if (!blocked) {
        const mainName = str(m?.main, 120) || 'main.js'
        const rel = !mainName.includes('..') && !path.isAbsolute(mainName) ? mainName : 'main.js'
        try {
          const bytes = await fs.readFile(path.join(pdir, rel))
          code = bytes.toString('utf8')
          if (addonsOn && !isAddon && pluginAddonDeepEnabled()) entryHash = createHash('sha256').update(bytes).digest('hex')
        } catch (err) {
          // 只做纯数据调整的拓展(没写 main、也没有 main.js)照样装:代码为空,setup 什么都不做(方案 4.3 门一)
          if (!(isAddon && !str(m?.main, 120) && missingFile(err))) {
            invalid = `${rel} unreadable: ${err instanceof Error ? err.message : String(err)}`
            blocked = 'invalid'
          }
        }
      }
      const [readme, changelog, iconUrl, widgets] = await Promise.all([
        fs.readFile(path.join(pdir, 'README.md'), 'utf8').then((s) => s.slice(0, 65536), () => undefined),
        fs.readFile(path.join(pdir, 'CHANGELOG.md'), 'utf8').then((s) => s.slice(0, 65536), () => undefined),
        readPluginIconDataUrl(pdir),
        blocked ? undefined : readPluginWidgets(pdir, m?.widgets),
      ])
      seen.add(id)
      out.push({
        id,
        name: str(m?.name, 120) || product.name,
        version: str(m?.version, 40) || '0.0.0',
        description: str(m?.description, 2000),
        nameEn: str(m?.nameEn, 120),
        descriptionEn: str(m?.descriptionEn, 2000),
        iconUrl,
        code: blocked ? '' : code,
        apiVersion: typeof m?.apiVersion === 'number' ? m.apiVersion : 1,
        minAppVersion: str(m?.minAppVersion, 40),
        requiresApp: str(m?.requiresApp, 120),
        requiresPlugins: sanitizeRequiresPlugins(m?.requiresPlugins, id),
        extends: m ? extendsOf(m, id) : undefined,
        overlay: m ? addonOverlayOf(m) : undefined,
        samples: m ? addonSamplesOf(m) : undefined,
        capabilities: Array.isArray(m?.capabilities)
          ? PLUGIN_CAPABILITIES.filter((c) => (m.capabilities as unknown[]).includes(c))
          : undefined,
        internalsVerified: sanitizeInternalsVerified(m?.internalsVerified),
        readme,
        changelog,
        onboarding: sanitizeOnboarding(m?.onboarding),
        guide: sanitizeGuide(m?.guide),
        storeSources: declaredSourcesOf(id, m?.storeSources).length ? declaredSourcesOf(id, m?.storeSources) : undefined,
        network: networkOf(m?.network),
        widgets,
        events: sanitizeEvents(m?.events),
        ...extensionFieldsOf(m ?? {}),
        ...(entryHash && { entryHash }),
        ...(!blocked && isAddon && addonsOn && (pluginAddonPointsEnabled() || pluginAddonDeepEnabled()) && {
          addonDigest: await projectTreeDigest(pdir, ['.git', 'node_modules', '.forsion']) ?? null,
        }),
        // fileExtensions 刻意不透出:声明了就已经 blocked,再把它传下去只会让下游误以为这套后缀受保护。
        blocked: blocked ?? undefined,
        ...(manifestUnreadable ? { manifestUnreadable: true } : {}),
        blockedReason: invalid || (blocked === 'dev-fileext'
          ? 'fileExtensions are only protected for installed plugins; install this plugin to claim custom file types'
          : undefined),
        dev: true,
        devRoot: pdir,
        ...(engineDirs?.some((d) => ADDON_ENGINE_ALLOWED_DIRS.includes(d)) ? { addonEngineHalf: true } : {}),
        devProductId: product.id,
        // preinstalled 一律不给:开发副本哪怕与随 App 播种的插件同 id,也不是那份内置包(标了就没有任何按钮可点)。
      })
    }
    return out
  }

  /** ctx.net 的白名单和拓展代读数据时的作者声明从哪个目录读 = 装载器最近一次(桌面 IPC 那条,带开发态来源)实际选中、且没拒载的那一份:
   *  插件 id → 目录。渲染层每次重载插件都会经 listPlugins 重算它;agent 自建 Space 不在其中(没有「用户点安装」这一步授权)。 */
  let pluginSourceDirs: Map<string, string> | null = null
  // Agent Space 也能作原插件。单独记录目录供拓展代读，ctx.net 仍只查 pluginSourceDirs。
  let agentSpaceDirs: Map<string, string> | undefined

  /** 外置插件全量读取(manifest 门禁 + bundle 收集 + 代码/文档)。IPC listPlugins 与
   *  unitHost 的 /__unit/plugins 自服面共用 —— 设备互联把同一份插件面分发给远端渲染器。
   *  opts.agents:附带 agent 自建 Space 插件;opts.dev:附带开发态来源(**只有桌面 IPC 传 true**)。 */
  // assets:这份清单是给本机渲染层装载用的 → 下发包内资产根并整表替换协议登记(pluginAssetProtocol.ts)。
  // 设备页(unitWeb /unit/plugins)与 inspect 不带:设备页那头没有 forsion-plugin: 协议,ctx.assets.url 本就该是 null。
  const readExternalPlugins = async (opts: { agents?: boolean; dev?: boolean; addons?: boolean; inspect?: boolean; assets?: boolean } = {}): Promise<ExternalPluginSource[]> => {
    // 「插件拓展」本次启动的值(运行中拨开关不变,渲染层同一个值)。只有本机桌面 IPC 传 addons: true;
    // Unit 的 /__unit/plugins 等其它调用方不传 → 拓展一律列成 blocked 'api'、代码不读不发。
    const addonsOn = opts.addons === true && pluginAddonsEnabled()
    // 「拓展的工具和技能」本次启动的值(缺省关;只在插件拓展也开着时算开)
    const engineOn = addonsOn && pluginAddonEngineEnabled()
    const seen = new Set<string>()
    const out: ExternalPluginSource[] = []
    // 这一轮下发了资产根的插件 → 安装目录;正式清单结束时整表替换协议的登记(pluginAssetProtocol.ts)
    const assetRoots = new Map<string, AssetRoot>()
    // 开发态来源**先扫**:同 id 时先扫先赢(seen),于是开发副本遮蔽安装版 —— 这正是「改完立刻看到自己的版本」。
    const devSources = opts.dev ? await readDevPlugins(seen, addonsOn, engineOn) : []
    const devById = new Map(devSources.map((s) => [s.id, s]))
    out.push(...devSources)
    let inventoryIncomplete = false
    let entries: import('node:fs').Dirent[] = []
    try {
      entries = await fs.readdir(globalPluginsDir(), { withFileTypes: true })
    } catch {
      // 仍返回能读到的开发来源。目录没读到，不能用这次扫描确认卸载。
      inventoryIncomplete = true
    }
    // 同一个包的普通目录 + 商店安装:只列商店那份(引擎扫捆绑包、readSpacesList、手机同一条规则)。
    const replaced = await supersededPluginDirs(globalPluginsDir(), entries.filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name))
    // 反过来:商店目录 → 它取代的旧普通目录(设置页的注记 / 「旧的本地安装」一节)。同一个包有两份普通目录时取排在前面的那份,
    // 清掉它下一份才露出来 —— 和按 id 卸载找目录的顺序一致。
    const supersededBy = new Map<string, string>()
    for (const [plain, store] of [...replaced].sort(([a], [b]) => a.localeCompare(b))) if (!supersededBy.has(store)) supersededBy.set(store, plain)
    const supersededInfo = async (store: string): Promise<SupersededInstall | undefined> => {
      const plain = supersededBy.get(store)
      if (!plain) return undefined
      try {
        const om = JSON.parse(await fs.readFile(path.join(globalPluginsDir(), plain, 'manifest.json'), 'utf8')) as { id?: unknown; version?: unknown; name?: unknown; nameEn?: unknown }
        const oid = pluginIdOf(plain, om.id)
        if (!oid) return undefined
        const text = (v: unknown, n: number): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : undefined)
        return { id: oid, dir: plain, version: text(om.version, 40) ?? '0.0.0', name: text(om.name, 120) ?? oid, ...(text(om.nameEn, 120) ? { nameEn: text(om.nameEn, 120) } : {}) }
      } catch {
        return undefined // 判得出取代就说明读得到 id;这里再读失败只是不给注记
      }
    }
    // 旧安装(没有安装记录的商店目录)补记一次,之后按记录核身份(pluginInstallRecord.ts);补不成的这一轮下次再补
    await backfillStoreRecords(forsionHomeDir(), (line) => console.warn(line)).catch((err) => console.warn('[plugin-installs] backfill failed:', err))
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith('.') || replaced.has(e.name)) continue
      const pdir = path.join(globalPluginsDir(), e.name)
      try {
        // 原字节留着:资产根要用同一份字节核签名清单(pluginAssetInfo)
        const manifestRaw = await fs.readFile(path.join(pdir, 'manifest.json'))
        const m = JSON.parse(manifestRaw.toString('utf8')) as InstalledPluginManifest & {
          id?: string
          main?: string
        }
        const id = pluginIdOf(e.name, m.id)
        if (!id) {
          inventoryIncomplete = true
          console.warn(`[amadeus] 插件目录 "${e.name}" 的 manifest id 与目录名均非法(须 kebab-case),拒载`)
          continue
        }
        // 普通目录的 manifest id 写成 market-<UUID>:会顶上那个商店安装的运行 id(启用状态、数据身份),还会在下面的去重里
        // 把真正的商店目录挤掉 —— 赶在去重之前拒(安装记录口径,pluginInstallRecord.ts)
        if (!MARKET_INSTALL_DIR.test(e.name) && MARKET_INSTALL_DIR.test(id)) {
          inventoryIncomplete = true
          console.warn(`[amadeus] 插件目录 "${e.name}" 的 manifest id 用了商店安装 id "${id}",不是商店目录,拒载`)
          continue
        }
        // 开发副本正顶着这个 id:告诉渲染层「你遮住了一份安装版」(Studio 要显示,卸载也要据此拒绝),
        // 必须赶在下面那句 seen 去重之前 —— 开发态 id 已经在 seen 里了,晚一行就永远标不上。
        // 商店安装按 market-<UUID> 跑、包 id 记在 manifest 里:开发副本的 id 等于这个包 id 也算遮住它(插件作者开发自己已上架的插件),
        // 否则两份同跑、随包 Space 同 id 先到先得 —— 和本地包 + 商店版并存是同一个病。
        const shadowed = devById.get(id) ?? (MARKET_INSTALL_DIR.test(e.name) && typeof m.id === 'string' ? devById.get(m.id) : undefined)
        if (shadowed) {
          shadowed.shadowsInstalled = true
          // 「拓展的工具和技能」开着:报出被遮住的目录名,点名据此撤掉之前点过的那份(开发副本不替它点名)
          if (engineOn) shadowed.shadowedDirs = [...(shadowed.shadowedDirs ?? []), e.name]
          if (shadowed.id !== id) inventoryIncomplete = true
          continue
        }
        if (seen.has(id)) continue
        // 门禁:apiVersion 不匹配 / 应用太旧 → 列出但不可加载(blocked 徽章),code 不读不发。
        // 拓展包(extends,2026-12-05+)只在「插件拓展」开着时收,且只叠一个原插件、不带引擎那一半(gateDesktopPlugin)。
        const bundle = await collectBundleInfo(pdir)
        const gate = await gateInstalledPlugin(pdir, m, app.getVersion(), { addons: addonsOn, selfId: id, ...(engineOn ? { addonEngine: true } : {}) })
        // 「拓展的工具和技能」开着、拓展包带了 tangu-plugins/ 或 skills/:渲染层据此把它的目录名点名给引擎
        // (按顶层目录判,和门禁同一口径;入口缺了 / 没构建的由引擎回报里 enginePlugins 为空看出来,算没装上)
        const engineDirs = engineOn && declaresExtends(m) ? await engineHalfDirsIn(pdir) : undefined
        // 读不到顶层目录 ≠ 没带:这一轮清单算不完整,渲染层不拿它去撤引擎里在跑的
        if (engineDirs === null) inventoryIncomplete = true
        // 入口验签没过(见下)也会变成 blocked,所以是 let;addonEngineHalf 等最终 blocked 定了再算
        let fromStore = false
        let blocked: ExternalPluginSource['blocked'] | null = gate.blocked
        let blockedReason = gate.reason
        // main.js 仅在「未显式声明 main 且确是捆绑包」时可省(空代码 no-op);显式声明的 main 读不到 /
        // 非捆绑包缺 main 仍整体拒载——否则坏插件伪装成「已启用的空壳」,功能静默缺失(codex P2-2)。
        // 只做纯数据调整的拓展(没写 main)同样可省(方案 4.3 门一)。
        let code = ''
        // 入口原字节:交给渲染层的 code 由它解码,资产根用同一份字节核签名清单里入口的摘要(不另读一遍)
        let entryBytes: Buffer | null = null
        let assets: { base: string; files: string[] } | null = null
        if (!blocked) {
          // m.main 装载时也校越界(以前只在本地 zip 安装时校):绝对路径 / .. / 指向外面的符号链接 → 整个插件拒载
          try {
            entryBytes = await fs.readFile(await resolvePluginMain(pdir, m.main))
            code = entryBytes.toString('utf8')
          } catch (err) {
            if ((err as Error)?.message === PLUGIN_MAIN_OUTSIDE) console.warn(`[amadeus] 插件 "${e.name}" 的 main 指到插件目录外,拒载`)
            if (!pluginEntryOptional(m, { bundle: !!bundle, missing: missingFile(err) })) throw err
          }
          // 入口加载时验签(2026-12-19):随包清单声明了签名的包(desktop / 只验签的 signingKey),用这一轮读到、要交出去的
          // manifest 与入口字节对签名清单;对不上 → 代码不交给渲染层,按「签名核对不过」拒载(blocked:'signature'),
          // 资产根、小组件、ctx.net 白名单都随 blocked 一起不给。没声明签名的插件不经这道闸。口径见 verifyDeclaredEntry。
          const trust = await verifyDeclaredEntry(id, pdir, manifestRaw, entryBytes)
            .catch((err): Awaited<ReturnType<typeof verifyDeclaredEntry>> => ({ declared: true, id, ok: false, reason: `signature check failed to run (${(err as Error)?.message ?? err})` }))
          if (trust.declared && !trust.ok) {
            // 恢复:删掉这个目录重启,随包那份会种回来(普通目录);商店那份卸载即可
            console.warn(`[amadeus] 插件 "${e.name}"(${trust.id})入口验签不过,不交给渲染层,按加载失败列出:${trust.reason}`)
            blocked = 'signature'
            blockedReason = trust.reason
            code = ''
            entryBytes = null
          }
        }
        // 设置页的来源标(「商店」):只认读得出、写着 store 的记录;没记录 / 读不出都不标(读失败 ≠ 不是商店装的,也不说是)。
        // 拒载的那份也读,好照样标出来源
        const record = await readPluginInstallRecord(forsionHomeDir(), e.name)
        fromStore = record.state === 'ok' && record.record.source === 'store'
        if (!blocked) {
          // 安装身份(2026-12-19):目录里 manifest 的 id 要和宿主装它时记下的包 id 一致。商店目录没有可用记录 = 不知道,拒载;
          // 随包目录有记录就核,手动目录不核(口径见 pluginInstallRecord.ts)。拒了同样不交代码、不给资产根。
          const verdict = identityVerdict(e.name, record, m.id)
          if (!verdict.ok) {
            console.warn(`[amadeus] 插件 "${e.name}" 安装身份对不上,不交给渲染层,按加载失败列出:${verdict.reason}`)
            blocked = 'identity'
            blockedReason = verdict.reason
            code = ''
            entryBytes = null
          }
        }
        if (!blocked) {
          // 包内资产根(只给钉了公钥的官方签名包;核 SIGNATURE、manifest 与入口这两份已读字节,不读分块)。
          // 运行 id(商店装的是 market-<UUID>)路由,签过名的包 id 查公钥:登记时两者与安装目录绑在一起
          if (opts.assets) {
            const info = await pluginAssetInfo(id, pdir, manifestRaw, entryBytes).catch(() => null)
            if (info) { assets = { base: info.base, files: info.files }; assetRoots.set(id, { dir: pdir, signedId: info.signedId }) }
            await appendAssetTrace({ kind: 'list', id, mainBytes: Buffer.byteLength(code), assets: !!assets })
          }
        }
        const addonEngineHalf = !blocked && !!engineDirs?.some((d) => ADDON_ENGINE_ALLOWED_DIRS.includes(d))
        // README 给设置详情页;blocked 也读(无害,帮用户了解这插件是什么)。CHANGELOG 同款,渲染成「更新日志」段。
        const [readme, changelog, iconUrl, widgets] = await Promise.all([
          fs.readFile(path.join(pdir, 'README.md'), 'utf8').then((s) => s.slice(0, 65536), () => undefined),
          fs.readFile(path.join(pdir, 'CHANGELOG.md'), 'utf8').then((s) => s.slice(0, 65536), () => undefined),
          readPluginIconDataUrl(pdir),
          blocked ? undefined : readPluginWidgets(pdir, (m as { widgets?: unknown }).widgets),
        ])
        seen.add(id)
        out.push({
          id,
          dir: e.name,
          // manifest 推导的展示 / 门禁字段(名称回落目录名、英文镜像、能力白名单、onboarding / events 消毒、
          // fileExtensions、isDesktopOnly)与 Android App 的插件宿主同一份映射(shared/amadeus/pluginSource.ts)。
          // isDesktopOnly 在桌面只是信息位,照常装载。
          ...installedPluginFields(m, e.name, id),
          ...(!blocked && addonsOn && declaresExtends(m) && (pluginAddonPointsEnabled() || pluginAddonDeepEnabled()) && {
            addonDigest: await addonFolderDigest(pdir) ?? null,
          }),
          ...(entryBytes && addonsOn && pluginAddonDeepEnabled() && !declaresExtends(m) && {
            entryHash: createHash('sha256').update(entryBytes).digest('hex'),
          }),
          iconUrl,
          code,
          readme,
          changelog,
          widgets,
          blocked: blocked ?? undefined,
          ...(blockedReason ? { blockedReason } : {}),
          bundle,
          ...(await hasAutomationTemplates(pdir) ? { automations: true as const } : {}),
          ...(addonEngineHalf ? { addonEngineHalf: true } : {}),
          ...(engineDirs === null ? { addonEngineHalfUnknown: true as const } : {}),
          ...(fromStore ? { installedFrom: 'store' as const } : {}),
          ...(id === 'forsion-xuan' && builtinPluginIds().has(id)
            ? { xuanAssetBase: 'forsion-xuan://runtime/' + encodeURIComponent(String(m.version)) + '/' } : {}),
          ...(assets ? { assetBase: assets.base, assetFiles: assets.files } : {}),
          preinstalled: builtinPluginIds().has(id) || undefined, // 随 App 播种的捆绑包(electron/builtinPlugins.ts)
          supersedes: await supersededInfo(e.name),
          // 其中带主进程半身的(Forsion Extend):开关管的是下次开机装不装那一半(桌面配置 disabledBundles),拨了要重启
          ...(lockedPluginIds().has(id) ? { locked: true, bundleOff: bundleOff(id), restartPending: bundleRestartPending(id) } : {}),
        })
      } catch {
        inventoryIncomplete = true
      }
    }
    // 主进程 listPages 排除的扩展名 → 用独立的 manifest 预扫(不依赖各插件 main.js 是否可读,Codex #3),
    // 而非从 out 派生。按 manifest 声明豁免(与启用态无关):禁用/坏掉的插件也不能让其文件掉回笔记被 compiler 改写=毁档。
    if (!opts.inspect) refreshPluginExts()
    if (opts.assets) setPluginAssetRoots(assetRoots)
    const spaceDirs = opts.agents && addonsOn ? new Map<string, string>() : undefined
    const spaces = opts.agents ? await readAgentSpacePlugins(seen, spaceDirs) : [] // 主根之后:同 id 主根先赢
    if (opts.dev && !opts.inspect) {
      pluginSourceDirs = new Map(out.flatMap((s): Array<[string, string]> => (s.blocked ? []
        : s.dev ? (s.devRoot ? [[s.id, s.devRoot]] : [])
          : s.dir ? [[s.id, path.join(globalPluginsDir(), s.dir)]] : [])))
      agentSpaceDirs = spaceDirs
    }
    out.push(...spaces)
    if (addonsOn && inventoryIncomplete) {
      // Keep the array IPC contract. The context bridge copies elements, not custom properties on an array.
      if (!out.length) throw new Error(EMPTY_INCOMPLETE_PLUGIN_INVENTORY)
      out[0].inventoryIncomplete = true
    }
    return out
  }
  handle(IPC.listPlugins, (e, mode?: unknown) => mode === 'inspect'
    ? readExternalPlugins({ dev: true, addons: true, inspect: true })
    : pluginHostIdentity.list(e, () => readExternalPlugins({ agents: true, dev: true, addons: true, assets: true })))

  handle(IPC.openPluginsFolder, async (_e, sub?: unknown) => {
    const dir = globalPluginsDir()
    await fs.mkdir(dir, { recursive: true })
    // 指名一个插件目录(设置页「旧的本地安装」的「在访达中显示」):只认插件根下一层的真目录,别的一律退回打开根目录
    if (typeof sub === 'string' && sub && !sub.startsWith('.') && path.basename(sub) === sub && (await fs.lstat(path.join(dir, sub)).catch(() => null))?.isDirectory()) {
      shell.showItemInFolder(path.join(dir, sub))
      return
    }
    await shell.openPath(dir)
  })

  // Desktop-only file-view bridge; deliberately absent from Unit's remote vault allowlist.
  handle(IPC.exportExternalPdf, async (e, p: string, name: string, bytes: Uint8Array) => {
    await readExternalPdf(p) // validate the source before showing a save dialog
    const options = { defaultPath: path.join(path.dirname(p), path.basename(name)), filters: [{ name: 'PDF', extensions: ['pdf'] }] }
    const win = e ? BrowserWindow.fromWebContents((e as Electron.IpcMainInvokeEvent).sender) : null
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return null
    await exportExternalPdfCopy(p, result.filePath, bytes)
    return path.basename(result.filePath)
  })
  handle(IPC.readExternalPdf, (_e, p: string, annotations?: boolean) => readExternalPdf(p, annotations))
  // Office files outside the vault: read only. Deliberately no write / sidecar / export handler.
  handle(IPC.readExternalOffice, (_e, p: string) => readExternalOffice(p))
  // file.openWithSystem for an external file view: only a validated .pdf/.docx/.xlsx/.pptx path, never an arbitrary one.
  handle(IPC.openExternalWithSystem, (_e, p: string) => openCheckedWithSystem(() => externalSystemOpenPath(p), (t) => shell.openPath(t)))
  // file.openWithSystem for a vault file view: realpath'd target must stay inside the vault and be .pdf/.docx/.xlsx/.pptx.
  // The file tree's own "open with system app" keeps IPC.openVaultFile.
  handle(IPC.openVaultFileWithSystem, (_e, rel: string) => openCheckedWithSystem(() => vaultSystemOpenPath(vault.getRoot(), vault.absPath(rel)), (t) => shell.openPath(t)))
  handle(IPC.writeExternalPdfAnnotations, (_e, p: string, bytes: Uint8Array, backup?: number) => writeExternalPdfAnnotations(p, bytes, backup))

  // ── 插件私有数据 blob(ctx.loadData / ctx.saveData)。~/.forsion/plugins-data/<id>.json。
  // 为什么不复用 registerSetting:那是「每键一个字符串塞 localStorage」,装不下几十 KB 的
  // 片段库,也没有原子性。为什么不落 vault:插件数据跟着**应用**走,不跟着某个笔记库走
  // (换库不该丢配置),与 plugins/ 目录同域。
  // ⚠️id 必须过 SAFE_PLUGIN_ID —— 它直接拼进文件名,`../` 就是任意写。
  // 拓展读原插件数据的主进程闸(C3):用户选择只读这份文件(写在 main.ts 那一份里,这里每次现读,改了下一次读就生效)
  const addonDataChoices = createAddonDataAccess({ home: forsionHomeDir })
  const sandboxInfo = sandboxSelf()
  const assertAddonMayRead = async (addonId: unknown, baseId: string): Promise<void> => {
    const gate = await addonReadAllowed({
      home: forsionHomeDir(), addonId, baseRuntimeId: baseId, sandbox: sandboxInfo, grant: addonDataChoices.grant,
      baseDir: pluginSourceDirs ? pluginSourceDirs.get(baseId) ?? agentSpaceDirs?.get(baseId) ?? null : undefined,
    })
    if (!gate.ok) throw new Error(`addon-data-denied: ${gate.reason}`)
  }
  const pluginDataFile = (id: unknown): string | null =>
    typeof id === 'string' && SAFE_PLUGIN_ID.test(id)
      ? path.join(forsionHomeDir(), 'plugins-data', `${id}.json`)
      : null

  // 读失败 ≠ 没写过(用户 10-28 定的规矩):只有文件不存在才回 null,其余读错误照实抛给渲染层
  // (渲染层 pluginLocalData.ts 统一判:读错误 / 不是合法 JSON → ctx.loadData reject,不再当空)。
  // 读不出来的那份记在 unreadablePluginData 里:插件拿到读失败后若自己决定按默认值继续、再 saveData,
  // 写之前先把原件另存成 <id>.json.unreadable-<时间>,原件在旁边留着;连原件都拷不出来就拒绝这次写。
  // 读不排队。别处读成功时，读失败的窗口手里仍可能是默认值，备份要求要保留。
  // 开始备份时取走记号，失败再补回。保存期间新增的记号留给下一次写入。
  const unreadablePluginData = new Set<string>()
  // 同一个文件的写排队:两次写挤在同一毫秒时临时文件 / 备份名会撞,后一次要么写坏前一次的临时文件、要么被拒
  const pluginDataWrites = new Map<string, Promise<void>>()
  let pluginDataSeq = 0
  handle(IPC.pluginDataRead, pluginHostIdentity.observe(IPC.pluginDataRead, async (_e, id: string): Promise<string | null> => {
    const f = pluginDataFile(id)
    if (!f) return null
    let text: string
    try {
      text = await fs.readFile(f, 'utf8')
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') { unreadablePluginData.delete(f); return null }
      unreadablePluginData.add(f)
      throw e
    }
    // 不是合法 JSON(零字节、写到一半、被手改坏):原文照回,由渲染层判成读失败;这里只记下来,写之前先另存原件
    try { JSON.parse(text) } catch { unreadablePluginData.add(f) }
    return text
  }))

  // 插件拓展读原插件那份(addons/data.ts,2026-12-05):只读快照,**不碰 unreadablePluginData** —— 拓展读到坏文件不该让
  // 原插件下一次保存先另存原件(另存不成那次保存就被拒,原本能成的写变成失败)。坏 JSON 原文照回,由渲染层判成读失败。
  // 只在本机桌面(desktopOnly:不进 /vault/rpc 的派发表,远端调不到),只在「插件拓展」开着时(启动快照)。
  // 那份文件是符号链接的不读(12-05 Codex 终审:别让一份能读的 JSON 指到封存插件那份上)。
  // C3(12-11):带上代哪个拓展读(addonId),主进程自己按用户选择(addon-data-access.json)和封存名单再判一次(addonDataAccess.ts),不信渲染层的结论。
  handle(IPC.pluginDataPeek, pluginHostIdentity.observe(IPC.pluginDataPeek, async (_e, id: string, addonId?: unknown): Promise<string | null> => {
    if (!pluginAddonsEnabled()) throw new Error('Plugin add-ons are turned off')
    const f = pluginDataFile(id)
    if (!f) return null
    await assertAddonMayRead(addonId, id)
    try {
      if ((await fs.lstat(f)).isSymbolicLink()) throw new Error('Plugin data is a symbolic link')
      return await fs.readFile(f, 'utf8')
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return null
      throw e
    }
  }), true)

  // opts.backup(渲染层同步拉云端那份、盖「读失败后插件按默认值存下的」本机数据时要):写之前把现有那份另存成
  // <id>.json.replaced-<时间>,读失败之后用户在默认值上做的修改不随这次覆盖消失;拷不出来同样拒写。
  handle(IPC.pluginDataWrite, pluginHostIdentity.observe(IPC.pluginDataWrite, async (_e, id: string, text: string, opts?: { backup?: boolean }): Promise<void> => {
    const f = pluginDataFile(id)
    if (!f) throw new Error('非法插件 id')
    const backupFirst = opts?.backup === true
    const run = async (): Promise<void> => {
      await fs.mkdir(path.dirname(f), { recursive: true })
      const n = ++pluginDataSeq
      const keep = unreadablePluginData.delete(f) ? 'unreadable' : backupFirst ? 'replaced' : null
      try {
        if (keep) {
          const stamp = new Date().toISOString().replace(/[:.]/g, '-')
          try {
            await fs.copyFile(f, `${f}.${keep}-${stamp}-${n}`, fsConstants.COPYFILE_EXCL)
          } catch (e) {
            // 仅原件不存在时允许跳过备份。
            if ((e as NodeJS.ErrnoException)?.code !== 'ENOENT') throw new Error(`Saved data of plugin "${id}" could not be read or backed up; not overwriting it`)
          }
        }
        const tmp = `${f}.tmp-${process.pid}-${Date.now()}-${n}`
        await writeFileDurable(f, tmp, String(text ?? ''), renameOnce)
      } catch (e) {
        if (keep === 'unreadable') unreadablePluginData.add(f)
        throw e
      }
    }
    const next = (pluginDataWrites.get(f) ?? Promise.resolve()).then(run, run)
    pluginDataWrites.set(f, next)
    try { await next } finally { if (pluginDataWrites.get(f) === next) pluginDataWrites.delete(f) }
  }))

  // ── 插件数据文件夹(ctx.storage,2026-11-26):<tanguDataDir>/plugin-data/<id>/,与同 ID 引擎插件的 paths.dataDir 同一个。
  // 智库外,不需要打开的库;库那一层(vaults/<库标识>/)按当前库核。实现与纪律见 ./pluginStorage.ts。
  const pluginStorage = createPluginStorageHost({
    base: () => path.join(tanguDataDir(), 'plugin-data'),
    vaultRoot: () => vault.getRoot(),
    openFolder: (abs) => shell.openPath(abs),
    // 在线库:只认主窗转发壳实际换好以后报的那个(amadeus:online-opened),不看盘上的 activeVault(回落时它还在)
    onlineRoot: currentOnlineRoot,
  })
  // 代拓展读原插件的数据文件夹(addons/data.ts 带 addon;只读 readText / list):主进程同样按用户选择再判一次。不带 addon 的是插件读自己那份,照旧。
  // 代读只给跟应用的那一层(ctx.base.storage 的契约):带 vault 一律拒。只传 id / op / path,由存储宿主再核真实路径。
  handle(IPC.pluginStorage, pluginHostIdentity.observe(IPC.pluginStorage, async (_e, req: PluginStorageRequest) => {
    if (req && typeof req === 'object' && Object.prototype.hasOwnProperty.call(req, 'addon')) {
      if (!pluginAddonsEnabled()) throw new Error('Plugin add-ons are turned off')
      if (req.op !== 'readText' && req.op !== 'list') throw new Error('addon-data-denied: read-only')
      if (req.vault !== undefined) throw new Error('addon-data-denied: app-layer-only')
      await assertAddonMayRead((req as { addon?: unknown }).addon, req.id)
      return pluginStorage.readForAddon(req.id, req.op, req.path)
    }
    return pluginStorage.handle(req)
  }))

  handle(IPC.revealInFileManager, async (_e, targetPath: string) => {
    // Clamp to the vault, then select the item in the OS file manager. showItemInFolder
    // opens the parent and highlights the entry — works for both files and folders.
    const abs = vault.absPath(targetPath)
    shell.showItemInFolder(abs)
  })

  handle(IPC.scaffoldPlugin, async () => {
    const pdir = path.join(globalPluginsDir(), 'hello-amadeus')
    await fs.mkdir(pdir, { recursive: true })
    await fs.writeFile(path.join(pdir, 'manifest.json'), SAMPLE_MANIFEST, 'utf8')
    await fs.writeFile(path.join(pdir, 'main.js'), SAMPLE_MAIN, 'utf8')
  })

  // 卸载 Forsion 插件:按 manifest id 定位目录(id 可与目录名不同;与 listPlugins 同一 pluginIdOf 门禁)整删。
  // 只动 ~/.forsion/plugins;内嵌 agent 已播种进引擎的按「播种一次」语义保留(活体),
  // 内嵌引擎插件需重启引擎后消失(调用方负责提示/重启)。
  handle(IPC.uninstallPlugin, async (_e, id: string, opts?: { keepSettings?: boolean; vaultFolder?: string; prefs?: Record<string, string>; engineTrash?: string[]; withSuperseded?: boolean; dir?: string }) => {
    if (typeof id !== 'string' || !SAFE_PLUGIN_ID.test(id)) throw new Error('invalid-plugin-id') // 原因码,渲染层 ipcErrorText 译
    // ⚠️开发副本正遮蔽同 id 的安装版时必须拒绝:这里只扫全局目录,删掉的是**安装版**,而跑着的是开发副本 ——
    // 用户看到「已卸载」,插件却还在;等哪天撤下开发副本,它才凭空消失(且没有任何提示)。先撤开发副本再卸载。
    // 消息前缀 `dev-shadowed:` 是给渲染层认的机器码(用户可见文案在设置页按当前语言渲染)。
    if ((await readDevPlugins(new Set(), pluginAddonsEnabled())).some((s) => s.id === id)) {
      throw new Error(`dev-shadowed: unload the development copy of "${id}" before uninstalling the installed one`)
    }
    const root = globalPluginsDir()
    let target: string | null = null
    let entries: import('node:fs').Dirent[] = []
    try {
      entries = await fs.readdir(root, { withFileTypes: true })
    } catch { /* 目录不存在 → 下面按未找到报错 */ }
    // dir:调用方指名哪一个目录(清理旧副本:同一个 id 可能有两份普通目录,界面上显示的是哪份就清哪份)。
    // 只是在同 id 的目录里挑一个 —— 生效 id 对不上照样找不到,渲染层借它挪不动别的插件。
    const wantDir = typeof opts?.dir === 'string' && opts.dir ? opts.dir : null
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith('.')) continue
      if (wantDir && e.name !== wantDir) continue
      let manifestId: unknown
      try {
        manifestId = (JSON.parse(await fs.readFile(path.join(root, e.name, 'manifest.json'), 'utf8')) as { id?: string }).id
      } catch { /* manifest 坏/缺:按目录名兜底 */ }
      if (pluginIdOf(e.name, manifestId) === id) { target = path.join(root, e.name); break }
    }
    if (!target) throw new Error('plugin-not-found')
    // 被这份商店安装取代的旧普通目录(只在 withSuperseded 时):主进程按 supersededPlainInstalls 自己判,不收渲染层递来的目录名。
    // 不一起挪走的话,卸掉商店版后它不再被取代,下一次列插件就重新运行(方案页 A ③ 实拍过)。
    const superseded: Array<{ dir: string; id: string }> = []
    if (opts?.withSuperseded === true) {
      const names = entries.filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name)
      for (const [plain, store] of await supersededPluginDirs(root, names)) {
        if (store !== path.basename(target)) continue
        const pid = pluginIdOf(plain, await fs.readFile(path.join(root, plain, 'manifest.json'), 'utf8').then((x) => (JSON.parse(x) as { id?: unknown } | null)?.id, () => undefined))
        if (pid) superseded.push({ dir: plain, id: pid })
      }
    }
    // 墓碑:声明过的扩展名永久保留豁免(库里数据文件还在,掉回笔记=毁档),再删目录。旧副本声明的一样记。
    for (const dir of [target, ...superseded.map((x) => path.join(root, x.dir))]) {
      try {
        const m = JSON.parse(await fs.readFile(path.join(dir, 'manifest.json'), 'utf8')) as { fileExtensions?: unknown }
        const claimed = Array.isArray(m.fileExtensions)
          ? m.fileExtensions.filter(isSafePluginExt).map((x) => x.trim().toLowerCase())
          : []
        if (claimed.length) {
          const merged = [...new Set([...readExtTombstones(), ...claimed])].sort()
          await fs.writeFile(extTombstonesFile(), JSON.stringify(merged, null, 2), 'utf8')
        }
      } catch { /* manifest 坏/缺 → 无可声明 */ }
    }
    // 进回收站(10-28 手动卸载规范,electron/trashWriter):插件文件 + 设置(勾了「保留设置」就不挪)+ 勾了才挪的库里工作文件夹,
    // 一条恢复。工作文件夹由渲染层按 ctx.app.workFolder() 同口径算出(相对库根),这里只认库里、不是库根的真目录。
    const paths: Array<{ path: string; role: string }> = [{ path: target, role: 'files' }]
    if (!opts?.keepSettings) paths.push({ path: path.join(forsionHomeDir(), 'plugins-data', `${id}.json`), role: 'settings' })
    // 插件数据文件夹跟着「设置」走(勾了保留就都留着)。带引擎那半、引擎插件同 ID 的,前面引擎自己的卸载已经挪过它
    // (renderer 先调引擎 takePluginData)—— 这里只挪还在的,别同一路径挪两遍(第二遍 ENOENT 会让整次卸载回滚)。
    const storageDir = (pid: string): string => path.join(tanguDataDir(), 'plugin-data', pid)
    const pushStorage = async (pid: string): Promise<void> => {
      const dir = storageDir(pid)
      if (paths.some((p) => p.path === dir)) return
      // 只有「确实没有」才跳过;读不出来(EACCES 等)照抛,别悄悄把数据留下又告诉用户删了
      const st = await fs.lstat(dir).catch((e: NodeJS.ErrnoException) => { if (e?.code === 'ENOENT') return null; throw e })
      if (st?.isDirectory()) paths.push({ path: dir, role: 'settings' })
    }
    if (!opts?.keepSettings) await pushStorage(id)
    // 旧副本:文件(role superseded,恢复时同 files 一样查「原处是否又装了」)+ 它自己的设置(跟着 keepSettings)
    for (const x of superseded) {
      paths.push({ path: path.join(root, x.dir), role: 'superseded' })
      // 两份普通目录可能同一个 id:设置文件只记一次(同一路径挪两遍,第二遍 ENOENT 会让整次卸载回滚)
      const settings = path.join(forsionHomeDir(), 'plugins-data', `${x.id}.json`)
      if (!opts?.keepSettings && x.id !== id && !paths.some((p) => p.path === settings)) paths.push({ path: settings, role: 'settings' })
      if (!opts?.keepSettings && x.id !== id) await pushStorage(x.id)
    }
    const vaultRoot = vault.getRoot()
    const rel = typeof opts?.vaultFolder === 'string' ? opts.vaultFolder.replace(/^\/+|\/+$/g, '') : ''
    if (vaultRoot && rel && !rel.split('/').some((seg) => !seg || seg === '.' || seg === '..')) {
      const abs = path.resolve(vaultRoot, rel)
      // 按真实路径比:中间某一层是指向库外的软链时,字面上在库里、实际挪走的是库外的目录
      const [realAbs, realRoot] = await Promise.all([fs.realpath(abs).catch(() => ''), fs.realpath(vaultRoot).catch(() => '')])
      const inside = realAbs && realRoot ? path.relative(realRoot, realAbs) : ''
      if (inside && !inside.startsWith('..') && !path.isAbsolute(inside) && (await fs.lstat(abs).catch(() => null))?.isDirectory()) paths.push({ path: abs, role: 'vault' })
    }
    const prefs = !opts?.keepSettings && opts?.prefs && typeof opts.prefs === 'object'
      ? Object.fromEntries(Object.entries(opts.prefs).filter(([k, v]) => typeof k === 'string' && typeof v === 'string')) : undefined
    let name = id
    try { name = String((JSON.parse(await fs.readFile(path.join(target, 'manifest.json'), 'utf8')) as { name?: unknown }).name || id) } catch { /* 用 id */ }
    // engineTrash:内嵌引擎插件的设置在引擎那边的回收站条目,恢复时渲染层连带放回
    const engineTrash = Array.isArray(opts?.engineTrash) ? opts.engineTrash.filter((x): x is string => typeof x === 'string').slice(0, 50) : []
    const entry = await moveToDesktopTrash({ ref: id, name, paths, extra: { pluginId: id, dirName: path.basename(target), ...(superseded.length ? { superseded: superseded.map((x) => x.dir) } : {}), ...(prefs && Object.keys(prefs).length ? { prefs } : {}), ...(engineTrash.length ? { engineTrash } : {}) } })
    refreshPluginExts() // 重算(含墓碑):保护不随卸载失效
    // 密钥(ctx.secrets)跟着「设置」走:没勾「保留设置」就删掉;不进回收站(恢复插件后要重新填 —— 密钥不该多躺一处)。
    // 连带卸掉的旧普通副本(superseded)也各有一份;删不掉就回 secretsLeft,渲染层告诉用户(Codex 评审 #5)。
    let secretsLeft = false
    if (!opts?.keepSettings) {
      for (const pid of new Set([id, ...superseded.map((x) => x.id)])) {
        if (!(await pluginSecrets().removePlugin(pid).catch(() => false))) secretsLeft = true
      }
    }
    return { ...(entry ? { trashId: entry.id } : {}), ...(secretsLeft ? { secretsLeft: true } : {}), dirName: path.basename(target), ...(superseded.length ? { superseded: superseded.map((x) => x.dir) } : {}) }
  })

  // 恢复主进程写的回收站条目(Forsion 插件):文件放回原处,重算扩展名保护;偏好交回渲染层写 localStorage、重载插件。
  handle(IPC.trashRestore, async (_e, id: string) => {
    const entry = await restoreDesktopTrash(String(id))
    refreshPluginExts()
    return { kind: entry.kind, ref: entry.ref, ...(entry.extra ? { extra: entry.extra } : {}) }
  })

  // ctx.tangu.startChat 的 send:true 归属判定(2026-09-19)。bundle.agents 只说明「插件目录里有 agents/<slug>/」,
  // 不说明引擎播种的是它 —— 同 slug 已存在(用户自建 / 默认 xyra / 别家插件先播)时 seedBundleAgents 永不覆盖,
  // 插件却照样能对别人的 Agent 直发。引擎只在**新播种**时写 agents/<slug>/.bundle-origin = bundle 目录名
  // (tangu-agent/src/plugins/bundles.ts 的 BUNDLE_ORIGIN_FILE,改一边必须改另一边),这里拿它比本插件的目录名。
  // 目录按 readExternalPlugins 同一口径定位(manifest 可解析 + pluginIdOf,先扫先赢;manifest id 可与目录名不同,
  // 两侧都用目录名)。agents 根 = tanguDataDir()/agents(= backendManager 传给引擎的 TANGU_HOME)。
  // 任何异常 / 缺标记(含本修复之前播种的老 agent)→ false,渲染层降级为预填(fail closed)。
  const BUNDLE_AGENT_SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/ // = 引擎 bundles.ts 的 SAFE_SLUG
  const pluginDirNameOf = async (id: string): Promise<string | null> => {
    let entries: import('node:fs').Dirent[]
    try {
      entries = await fs.readdir(globalPluginsDir(), { withFileTypes: true })
    } catch {
      return null
    }
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith('.')) continue
      try {
        const m = JSON.parse(await fs.readFile(path.join(globalPluginsDir(), e.name, 'manifest.json'), 'utf8')) as { id?: unknown }
        if (pluginIdOf(e.name, m?.id) === id) return e.name
      } catch { /* manifest 坏/缺:readExternalPlugins 同样不列 */ }
    }
    return null
  }
  handle(IPC.bundleAgentOwned, async (_e, pluginId: unknown, slug: unknown): Promise<boolean> => {
    if (typeof pluginId !== 'string' || !SAFE_PLUGIN_ID.test(pluginId)) return false
    if (typeof slug !== 'string' || !BUNDLE_AGENT_SLUG.test(slug)) return false
    try {
      const dirName = await pluginDirNameOf(pluginId)
      if (!dirName) return false
      const marker = path.join(tanguDataDir(), 'agents', slug, '.bundle-origin')
      const st = await fs.lstat(marker)
      if (!st.isFile() || st.size > 256) return false
      return (await fs.readFile(marker, 'utf8')).trim() === dirName
    } catch {
      return false
    }
  })

  // ctx.net(2026-11-16+,electron/pluginNet.ts):主进程代插件请求它在 manifest `network` 里声明过的 https 域名。
  // 白名单只从磁盘读(插件代码跑在渲染层主世界,能直接调这条通道,渲染层递来的清单一个字都不信);目录 = 装载器选中的那份(pluginSourceDirs)。
  // 直接挂 ipcMain:不走 handle() —— 那条带「库换了就拒」的闸,还会进 Unit 设备页的派发表,联网跟库无关、也不给远端。
  const pluginNetworkPatterns = createManifestPatternLookup({
    sourceDir: async (id) => {
      if (!pluginSourceDirs) await readExternalPlugins({ dev: true, addons: true }) // 渲染层拿代码之前必经 listPlugins,这里只是兜底
      return pluginSourceDirs?.get(id) ?? null
    },
    idOf: (dirName, manifestId) => pluginIdOf(dirName, manifestId),
    warn: (m) => console.warn(m),
  })
  /** 只认我们自己窗口的顶层页面(同 main.ts isTrustedSender):webview 访客页 / 子 frame 拿不到联网代理。 */
  const ownTopPage = (e: IpcMainInvokeEvent): boolean => {
    const wc = e.sender
    return !!wc && !wc.isDestroyed() && wc.getType() !== 'webview' && !!BrowserWindow.fromWebContents(wc) && (!e.senderFrame || e.senderFrame === wc.mainFrame)
  }
  ipcMain.handle(IPC.pluginNetRequest, (e, pluginId: unknown, url: unknown, init: unknown) => {
    if (!ownTopPage(e)) return { ok: false, code: 'net_failed', message: 'untrusted sender' }
    return pluginNetRequest(pluginId, url, init, { patternsFor: pluginNetworkPatterns, userAgent: `Forsion/${app.getVersion()}` })
  })

  // ctx.net.download(electron/pluginNetDownload.ts)。也直接挂 ipcMain:整个下载要几分钟,走 handle() 会算成在途写,换库就得等它下完。
  // 这里只有最后「放进库里」那一步算在途写;换了根,没下完的由 downloads.vaultChanged 停掉。
  const downloadSenders = new Map<number, WebContents>()
  const canWriteFrom = (owner: number): boolean => {
    const wc = downloadSenders.get(owner), root = vault.getRoot()
    return !!root && !!wc && !wc.isDestroyed() && !currentOnlineRoot() && !isManagedCloudVault(root) &&
      (!rendererRoots.has(owner) || rendererRoots.get(owner) === root) && !landingHost?.blocksLocalWrite(root, wc)
  }
  /** ctx.net.download 和 ctx.handoff 往当前本机智库里放文件的规矩,两边同一份。 */
  const streamVault: DownloadVault = {
    root: (owner) => (canWriteFrom(owner) ? vault.getRoot() : null),
    resolve: (p) => { const rel = canonicalRel(vault, p); return { rel, abs: vault.absPath(rel) } },
    resolvesInside,
    publish: async (owner, root, rel, fn) => {
      // 核对和登记之间不许有 await(同 switchLocalVault 的说明):登记之后换库会等它,登记之前换了库就进不来
      if (!canWriteFrom(owner) || vault.getRoot() !== root) throw new Error(VAULT_GONE)
      const operation = withTextWriteLock(vault.absPath(rel), fn)
      pendingVaultWrites.add(operation)
      try { await operation } finally { pendingVaultWrites.delete(operation) }
    },
    committed: (rel, bytes) => {
      logActivity('file.create', { f: rel, b: bytes })
      vault.reportCopiedFiles([rel])
      emitRemote(isPagePath(rel) ? IPC.externalChange : IPC.fileChange, rel, 'host')
    },
  }
  downloads = createPluginDownloads({
    patternsFor: pluginNetworkPatterns,
    get userAgent() { return `Forsion/${app.getVersion()}` },
    warn: (m) => console.warn(m),
    vault: streamVault,
  })
  /** 页面没了(关窗、崩溃、重新载入),没人收得到结果,也就没人知道文件进来了:手上的都停掉、收拾掉。 */
  const watchDownloadSender = (wc: WebContents): number => {
    const owner = wc.id
    if (!downloadSenders.has(owner)) {
      downloadSenders.set(owner, wc)
      const gone = (): void => { downloads!.cancelOwner(owner); handoffs?.ownerGone(owner) }
      wc.on('did-navigate', gone)
      wc.on('render-process-gone', gone)
      wc.once('destroyed', () => { gone(); downloadSenders.delete(owner) })
    }
    return owner
  }
  ipcMain.handle(IPC.pluginNetDownload, (e, id: unknown, pluginId: unknown, url: unknown, rel: unknown, init: unknown) => {
    // 要写盘,所以比 request 严(同 ctx.secrets):发送帧已经没了 = 页面导航后才排到的旧调用,也拒
    if (!ownTopPage(e) || e.senderFrame !== e.sender.mainFrame) return { ok: false, code: 'net_failed', message: 'untrusted sender' }
    const wc = e.sender, owner = watchDownloadSender(wc)
    return downloads!.run(owner, id, pluginId, url, rel, init, (p) => { if (!wc.isDestroyed()) wc.send(IPC.pluginNetDownloadProgress, { id, ...p }) })
  })
  ipcMain.handle(IPC.pluginNetDownloadCancel, (e, id: unknown, vaultSwitch: unknown) => {
    if (ownTopPage(e)) downloads!.cancel(e.sender.id, id, vaultSwitch === true ? 'vault' : 'cancelled')
  })

  // ctx.handoff(electron/pluginHandoff.ts):同上,拷大文件要一阵,不走 handle();放进库里的每一步各自算在途写
  handoffs = createPluginHandoffs({ vault: streamVault, engine, pending: path.join(forsionHomeDir(), 'pending-plugin-handoffs'), warn: (m) => console.warn(m) })
  // 只收宿主自己发的:插件脚本自己发一条到不了这里
  ipcMain.handle(IPC.pluginHandoff, pluginHostIdentity.hostOnly((e, op: unknown, ...args: unknown[]) =>
    handoffs!.call(watchDownloadSender(e.sender), op, ...args)))

  // ctx.secrets(2026-11-24+,electron/pluginSecrets.ts):插件的第三方 API 密钥进 safeStorage,按插件 id 分开、不同步。
  // 同 ctx.net:直接挂 ipcMain(与库无关、也不给 Unit 设备页远端),只认我们自己窗口的顶层页面。
  ipcMain.handle(IPC.pluginSecrets, (e, op: unknown, pluginId: unknown, key: unknown, value: unknown) => {
    const wc = e.sender
    // 比 ctx.net 严:发送帧已经没了(senderFrame 为 null,排队中的调用在导航后才到)也拒,不放行没核过的写(Codex 评审 #2)。
    // 顶层页面能是什么由 hardenNav 管(SPA 不整页导航到别的源)。
    if (!wc || wc.isDestroyed() || wc.getType() === 'webview' || !BrowserWindow.fromWebContents(wc) || !e.senderFrame || e.senderFrame !== wc.mainFrame) {
      return { ok: false, code: 'secrets_failed', message: 'untrusted sender' }
    }
    const s = pluginSecrets()
    switch (op) {
      case 'get': return s.get(pluginId, key)
      case 'set': return s.set(pluginId, key, value)
      case 'delete': return s.delete(pluginId, key)
      case 'has': return s.has(pluginId, key)
      case 'keys': return s.keys(pluginId)
      default: return { ok: false, code: 'secrets_failed', message: 'unknown operation' }
    }
  })

  // 启动即同步预扫插件扩展名 → 早于渲染端 restoreVault→listPages,关掉「.mindmap.md 被当页面加载」的启动竞态(Codex #2)。
  refreshPluginExts()

  // 云同步 + collab(Forsion Extend 0.4 起,cloudSeam.ts):vault / watcher / index 都建好了才递接缝、拿回引擎面并启动。
  // 没装 Extend(缺包 / 验签失败 / 老版本)= 本机没有云同步:11 个通道没人接,preload 不暴露 amadeusSync / amadeusCollab,渲染层自动隐藏。
  const cloud = cloudFactory?.({
    readCreds: () => { const c = loadTanguCreds(); return { cloudUrl: c.cloudUrl || '', token: c.token || '' } },
    accountId: currentCloudAccountId,
    homeDir: forsionHomeDir,
    workspaceDir: defaultWorkspaceDir,
    userDataDir: () => app.getPath('userData'),
    isDevMode,
    // 认领遮罩(智库同步第 2 步,契约 §3.7):有 syncOwnershipV2 只滤掉接手的根;老的全局认领(.owned)或配置读不了 = 整份遮掉。磁盘上一条不动。
    // 遮罩依赖的读(这次宽松读的底稿、syncOwnershipV2、新同步状态文件的 .owned)任何一样读不出也整份遮掉(H3 清单第 6 件)
    readConfig: () => readMaskedAmadeusConfig({
      readConfig: () => readConfig(),
      looseReadFailed: looseConfigReadFailed,
      readV2: readSyncOwnershipV2,
      legacyOwned: contentSyncOwnedStrict,
      reservedRoots: () => readLegacyCutoverRoots()?.roots ?? null,
    }),
    // Extend 取得写入 Promise,由它的 IPC / 引擎调用方处理失败;宿主不吞掉失败。
    writeConfig, updateConfig, adoptLegacyCloudState,
    cloudVaultDir, isManagedCloudVault,
    vaultRoot: () => vault.getRoot(),
    setMutationHooks: (onMutate, onMove, onBeforeMove) => vault.setMutationHooks(onMutate, onMove, onBeforeMove),
    activateRoot,
    ensureDefaultVault,
    bindRenderer: (senderId, root) => { rendererRoots.set(senderId, root) },
    awaitPendingVaultWrites: async () => { while (pendingVaultWrites.size) await Promise.allSettled([...pendingVaultWrites]) },
    relatedClosure: (rootRel, kind) => readIndex(() => index.relatedClosure(rootRel, kind)),
    notifyAll,
    onBeforeQuit: (cb) => onQuitProceeding(app, quitHeld, cb),
    log: (m) => console.warn(m),
  }) ?? null
  cloud?.start() // 云镜像同步独立于活动 vault,应用启动即拉起(未登录/显式停用时安静待命)

  return {
    getVaultRoot: () => vault.getRoot(),
    bareAttachments: vault.bareAttachments,
    drainLocalWrites,
    /** Before the notes folder is deleted: the watcher holds its folders open, and Windows cannot remove an open folder on exFAT or a network drive. */
    closeWatcher: () => { resetStructure(); return watcher.close() },
    resolveSharedAsset: (vaultRel) => cloud?.resolveSharedAsset?.(vaultRel) ?? null,
    /** 登录成功后由 main 调:重读凭据、拉起云端双向同步(修「已登录仍显示登录提示 + 同步没开」)。 */
    ...cloudSyncLifecycle(cloud),
    readExternalPlugins,
    /** 开发副本(插件沙箱 / 开发态加载)的根目录:Space 清单据此收它们带的 spaces/,并遮住同 id 的安装版。拒载的不算。 */
    devPluginRoots: async (): Promise<Array<{ id: string; dir: string }>> =>
      (await readDevPlugins(new Set(), pluginAddonsEnabled())).flatMap((s) => (!s.blocked && s.devRoot ? [{ id: s.id, dir: s.devRoot }] : [])),
    // Unit 设备页的本地 vault 面(unitWeb /vault/*):白名单在 unitWeb.ts(default-deny),这里只管派发。
    vaultFace: {
      call: async (channel, args, origin) => {
        const fn = vaultHandlers.get(channel)
        if (!fn) throw new Error(`unknown vault channel: ${channel}`)
        const key = origin ?? 'remote'
        const mayBind = BINDS_ROOT.has(channel)
        if (!mayBind && remoteRoots.has(key) && remoteRoots.get(key) !== vault.getRoot()) {
          throw new Error('The active vault changed; reload the current account before editing')
        }
        if (writesVault(channel) && landingHost?.blocksLocalWrite(vault.getRoot())) throw new Error('vault-scope-changed')
        const operation = Promise.resolve(fn(null, ...args))
        if (writesVault(channel)) pendingVaultWrites.add(operation)
        try {
          const r = await operation
          if (mayBind && r) remoteRoots.set(key, (r as { root: string }).root)
          const ev = casRejected(channel, r) ? undefined : VAULT_WRITE_EVENTS[channel]?.(args, isPagePath) // 同上
          if (ev) {
            notifyWindows(ev[0], ev[1])
            emitRemote(ev[0], ev[1], origin ?? null)
          }
          return r
        } finally { pendingVaultWrites.delete(operation) }
      },
      onEvent: (cb) => { vaultEventSubs.add(cb); return () => { vaultEventSubs.delete(cb) } },
      assetAbs: (page, ref) => vault.resolveAttachment(page ?? '', ref),
      absPath: (rel) => vault.absPath(rel),
      root: () => vault.getRoot(),
    },
  }
}

/** ctx.secrets 的存储单例(第一次用到才建;所有插件都没存过时不碰加密后端)。 */
let pluginSecretsStore: PluginSecrets | null = null
function pluginSecrets(): PluginSecrets {
  return (pluginSecretsStore ??= createPluginSecrets({
    file: path.join(app.getPath('userData'), 'plugin-secrets.json'),
    crypto: {
      available: () => safeStorage.isEncryptionAvailable(),
      backend: () => (process.platform === 'linux' ? safeStorage.getSelectedStorageBackend() : process.platform === 'darwin' ? 'keychain' : process.platform === 'win32' ? 'dpapi' : 'none'),
      encrypt: (v) => safeStorage.encryptString(v),
      decrypt: (b) => safeStorage.decryptString(b),
    },
    platform: process.platform,
    read: async (f) => {
      try { return await fs.readFile(f, 'utf8') } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw e
      }
    },
    write: writePrivateJson,
  }))
}
