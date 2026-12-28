/**
 * Unit 设备页的 Amadeus 桥:在「B 曝出来的网页」里实现完整 AmadeusApi(window.amadeus),
 * 底层 = unitWeb 的 /vault/* —— RPC 直通 B 主进程的同一套 vault handler(desktop ipc.ts),
 * 语义天然与 B 本机一致(索引/回灌/毁档防线全在 B 侧,一处真源)。与 cloudBridge 的差别:
 * 这里不跑编译器、不管 seq —— desktop handler 返回的就是编译好的页面。
 *
 * 三件事在桥内:
 *   1. RPC:POST vault/rpc {ch,args};字节参数/返回按 {__u8: base64} 包裹(saveAsset 等)。
 *   2. 资源:<img>/<video> 带不了 Authorization → 短时资源令牌 ?at=(照 cloudAssets 先例),
 *      ttl/2 自续;setAssetUrlBuilder 接进渲染层 toAssetUrl。**首枚令牌在工厂里等到手**——
 *      否则 LAN 直连下首屏笔记先于令牌渲染,资源 URL 缺 at 全 401 且无人重渲(Codex P2)。
 *   3. 事件:GET vault/events SSE({ch,payload,origin} 直通 desktop 的回灌通道);断线自管理重连
 *      (1s→30s 退避),重连后补课 = structureChange + 开着的笔记逐篇 externalChange(v3 当前页 + 全部 v4 实例);
 *      回声按 **origin===本桥 clientId** 丢弃(RPC 带 X-Unit-Client,B 侧原样回吐)——
 *      路径时间窗方案有预臂竞态(SSE 回声先于 RPC 响应到达)且会误吞窗内真改动,已废(Codex P1)。
 *      结构事件永不抑制,照 cloud 口径。
 *
 * 桌面 UX 通道(弹框/shell)不可远程:openVault 回 null,openAttachment/openVaultFile 改开新标签,
 * exportPdf 走浏览器打印(与 cloudBridge 同口径);服务端白名单(unitWeb VAULT_RPC_ALLOW)是真闸,
 * 这里的覆盖只是给出合理的远程语义。
 */
import { unifiedPaths } from '@/amadeus/unified/lifecycle'
import { IPC } from '@amadeus-shared/ipc'
import type { AmadeusApi, PathGoneEvent, VaultInfo } from '@amadeus-shared/ipc'
import { setAssetUrlBuilder } from '@amadeus-shared/assets'
import { LOCAL_ONLY_CODE, localOnlyMessage } from '@/services/localOnly'
import { translate } from '@/i18n'
import { unitAuthHeader } from '@/services/unitToken'
import '@/amadeus/lib/bridgeMessages' // amxbridge.* 文案(G2-14)

export interface UnitBridgeCfg {
  /** 设备页基址(尾斜杠;局域网根或隧道子路径 —— 相对 base 两用)。 */
  base: string
  /** Published websites keep each visitor's plugin state in their own browser tab. */
  browserStorage?: string
  memberCalendar?: AmadeusApi['memberCalendar']
  memberPluginFiles?: AmadeusApi['memberPluginFiles']
  memberNotes?: (channel: string, args: unknown[]) => Promise<unknown>
  pluginData?: { read(id: string): Promise<string | null>; write(id: string, data: string): Promise<void> }
  /** 本页令牌;占位值 / 空串不会被当令牌发出(services/unitToken)。 */
  getToken(): string
  /** 401(配对被回收):由 unitShim 清掉本地令牌并重进配对流。 */
  onAuthError(): void
}

export async function createUnitAmadeusBridge(cfg: UnitBridgeCfg): Promise<AmadeusApi> {
  let lastLoadedPage: string | null = null
  let assetToken = ''
  let strictRoot: string | null = null
  /** 本桥身份:随每次 RPC 发出(body.client),B 侧把它标进对应事件的 origin。
   *  ⚠️ T1 是明文 http://<LAN IP>(非安全上下文),crypto.randomUUID 在那里**不存在**——
   *  直接调会在挂桥前抛掉整页(getRandomValues 不限安全上下文,用它兜底)。 */
  const clientId = typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : Array.from(crypto.getRandomValues(new Uint8Array(16)), (x) => x.toString(16).padStart(2, '0')).join('')

  // ---- RPC ------------------------------------------------------------------
  const enc = (a: unknown): unknown => {
    if (!(a instanceof Uint8Array)) return a
    let bin = '' // 分块:整段展开 fromCharCode(...bytes) 在几 MB 附件上直接爆调用栈
    for (let i = 0; i < a.length; i += 0x8000) bin += String.fromCharCode(...a.subarray(i, i + 0x8000))
    return { __u8: btoa(bin) }
  }
  const dec = (r: unknown): unknown => {
    const u8 = (r as { __u8?: unknown } | null)?.__u8
    if (typeof u8 !== 'string') return r
    const bin = atob(u8)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  }
  const rpc = async <T>(ch: string, args: unknown[] = []): Promise<T> => {
    if (cfg.browserStorage) {
      const key = `unit:${cfg.browserStorage}:plugin:${String(args[0])}`
      if (ch === IPC.pluginDataRead) return (cfg.pluginData ? await cfg.pluginData.read(String(args[0])) : sessionStorage.getItem(key)) as T
      if (ch === IPC.pluginDataWrite) {
        if (cfg.pluginData) return await cfg.pluginData.write(String(args[0]), String(args[1])) as T
        sessionStorage.setItem(key, String(args[1]))
        return undefined as T
      }
      if (cfg.memberNotes) return await cfg.memberNotes(ch, args) as T
      if (ch === IPC.restoreVault) return null as T
      if ([IPC.listPages, IPC.listFiles, IPC.listFolders].includes(ch as never)) return [] as T
      if (ch === IPC.pageIcons) return {} as T
      throw new Error('This Unit does not publish a vault')
    }
    const hasBytes = args.some((a) => a instanceof Uint8Array)
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), hasBytes ? 120_000 : 30_000)
    let res: Response
    try {
      // clientId 走 body 而非自定义头:T2 隧道信封只带 method/path/ct/accept/body,头会被剥掉,
      // body 原样过 —— 走头的话隧道页事件 origin 恒 null,自己的回声全被当外部改动回灌。
      res = await fetch(new URL('vault/rpc', cfg.base), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...unitAuthHeader(cfg.getToken()) },
        body: JSON.stringify({ ch, args: args.map(enc), client: clientId }),
        signal: ctrl.signal,
      })
    } catch (e) {
      throw new Error(ctrl.signal.aborted ? translate('amxbridge.deviceTimeout') : translate('amxbridge.deviceUnreachable', { msg: e instanceof Error ? e.message : String(e) }))
    } finally {
      clearTimeout(timer)
    }
    if (res.status === 401) { cfg.onAuthError(); throw new Error(translate('amxbridge.deviceRevoked')) }
    if (res.status === 413) throw new Error(translate('amxbridge.deviceTooLarge'))
    const body = (await res.json().catch(() => null)) as { ok?: boolean; result?: unknown; error?: string; code?: string } | null
    if (res.status === 403 && body?.code === LOCAL_ONLY_CODE) throw new Error(localOnlyMessage()) // 不可逆删除只许本机
    if (!res.ok || !body) throw new Error(translate('amxbridge.deviceHttpError', { status: res.status }))
    if (!body.ok) throw new Error(body.error || translate('amxbridge.deviceCallFailed'))
    return dec(body.result) as T
  }

  // ---- 资源令牌 + URL 接缝 -----------------------------------------------------
  const assetUrl = (ref: string, page?: string | null): string => {
    const u = new URL('vault/asset', cfg.base)
    u.searchParams.set('ref', ref)
    const p = page === undefined ? lastLoadedPage : page
    if (p) u.searchParams.set('page', p)
    if (assetToken) u.searchParams.set('at', assetToken)
    return u.href
  }
  let assetTimer: ReturnType<typeof setTimeout> | null = null
  const refreshAssetToken = async (): Promise<void> => {
    // 10s 封顶:工厂 await 首枚令牌,这个 fetch 一旦挂死(链路断/隧道 dispatch 悬置),
    // 整页永远挂不上 window.amadeus —— 超时落 catch(30s 重试),降级放行。
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 10_000)
    try {
      const r = await fetch(new URL('vault/asset-token', cfg.base), {
        method: 'POST',
        headers: { ...unitAuthHeader(cfg.getToken()) },
        signal: ctrl.signal,
      })
      const j = (await r.json()) as { token?: string; ttlSec?: number }
      if (!r.ok || !j.token) throw new Error(`HTTP ${r.status}`)
      assetToken = j.token
      startEvents() // 首枚令牌到手才起 SSE(events 同用 ?at=)
      assetTimer = setTimeout(() => { void refreshAssetToken() }, (Math.max(60, j.ttlSec || 600) / 2) * 1000)
    } catch {
      assetTimer = setTimeout(() => { void refreshAssetToken() }, 30_000)
    } finally {
      clearTimeout(timer)
    }
  }
  // ⚠️ 首枚令牌的 await 在事件段**之后**(文件底部):refreshAssetToken 成功即调 startEvents,
  // 若此刻 `let es` 还在暂时性死区,抛错会被 catch 吞成「30 秒后再试」—— SSE 静默迟到半分钟。

  // ---- 事件(SSE → 四条回灌通道) ---------------------------------------------
  const extCbs = new Set<(p: string) => void>()
  const structCbs = new Set<(reason?: 'replay-gap') => void>()
  const dbCbs = new Set<(p: string) => void>()
  const fileCbs = new Set<(p: string) => void>()
  const pathCbs = new Set<(event: PathGoneEvent) => void>()
  let es: EventSource | null = null
  let backoff = 1000
  let hadSession = false
  const fire = (set: Set<(p: string) => void>, p: unknown): void => {
    if (typeof p !== 'string') return
    for (const cb of [...set]) cb(p)
  }
  function startEvents(): void {
    if (es) return
    const src = new EventSource(new URL(`vault/events?at=${encodeURIComponent(assetToken)}`, cfg.base))
    es = src
    src.onopen = () => {
      backoff = 1000
      if (hadSession) {
        // 断线补课:结构刷一次 + 开着的笔记逐篇走既有回灌(掉线期间的事件丢了,Unit SSE 没有 seq 可重放)。
        // v4 笔记主要经 readTextFile 打开、不保证设 lastLoadedPage(同 cloudBridge)—— 只补它 = 开着的 v4 编辑器漏补,
        // 下一击键把掉线期间 B 侧的改动整篇盖掉(评审 G1-04)。开着哪些以 unified 登记处为准。
        for (const cb of [...structCbs]) cb('replay-gap')
        for (const p of new Set([lastLoadedPage, ...unifiedPaths()])) if (p) fire(extCbs, p)
      }
      hadSession = true
    }
    src.onmessage = (ev) => {
      let d: { ch?: string; payload?: unknown; origin?: string | null } = {}
      try { d = JSON.parse(ev.data) } catch { return }
      // 自己的写回声按 origin 丢;结构事件永不抑制(照 cloud:树刷新幂等,漏真事件才是事故)。
      const own = d.origin === clientId
      if (d.ch === IPC.externalChange) { if (!own) fire(extCbs, d.payload) }
      else if (d.ch === IPC.structureChange) { for (const cb of [...structCbs]) cb() }
      else if (d.ch === IPC.dbChange) { if (!own) fire(dbCbs, d.payload) }
      else if (d.ch === IPC.fileChange) { if (!own) fire(fileCbs, d.payload) }
      else if (d.ch === IPC.pathGone && !own && d.payload && typeof d.payload === 'object') {
        const event = d.payload as Partial<PathGoneEvent>
        if (typeof event.from === 'string' && typeof event.to === 'string' && typeof event.root === 'string' && event.kind === 'file') {
          for (const cb of [...pathCbs]) cb(event as PathGoneEvent)
        }
      }
    }
    src.onerror = () => {
      // ?at= 过期后 EventSource 自带重试会沿用旧 URL → 自管理重连,拿新令牌重建。
      src.close()
      es = null
      const wait = backoff
      backoff = Math.min(30_000, backoff * 2)
      setTimeout(() => { if (!es) startEvents() }, wait + Math.random() * 500)
    }
  }
  window.addEventListener('beforeunload', () => { es?.close(); if (assetTimer) clearTimeout(assetTimer) })

  if (!cfg.browserStorage) await refreshAssetToken() // Published shells have no shared vault or event stream.
  // 成对装(构建 + 解析):存盘时要靠解析把显示地址换回页相对路径,否则带令牌的地址会被写进设备上的笔记
  // (见 shared/amadeus/assets.ts 接缝的说明)。只认本设备这一个资源端点,逐字前缀比对。
  const assetEndpoint = `${new URL('vault/asset', cfg.base).href}?`
  // exact(笔记正文里的 `![](…)`:ref 已经是完整的库内路径)不带 page —— 带着的话设备先按「页目录 + ref」再拼一遍,
  // notes/ 下的笔记引用库根的 `../attachments/x.png` 会取到 notes/attachments/x.png(同路径的另一个文件)。
  // `..` 不用在这里折叠:设备端是词法解析(resolveAttachment),地址里原样带着,存盘才能逐字换回。
  setAssetUrlBuilder(
    (ref, exact) => assetUrl(ref, exact ? null : undefined),
    (url) => (url.startsWith(assetEndpoint) && !url.includes('#') ? new URLSearchParams(url.slice(assetEndpoint.length)).get('ref') || null : null),
  )

  // what 是 thunk:抛出那一刻才按当前界面语言取词(模块装配时求值会定格在装配那一刻的语言)。
  const notSupported = (what: () => string) => (): never => { throw new Error(translate('amxbridge.remoteOnly', { what: what() })) }

  return {
    memberCalendar: cfg.memberCalendar,
    memberPluginFiles: cfg.memberPluginFiles,
    openVault: async () => null, // 换库是 B 自己的事,远程页不弹对方的目录选择框
    restoreVault: async () => {
      const info = await rpc<VaultInfo | null>(IPC.restoreVault)
      strictRoot = info?.strictExistingWrites ? info.root : null
      return info
    },
    listPages: () => rpc(IPC.listPages),
    listFiles: () => rpc(IPC.listFiles),
    loadPage: async (pagePath) => {
      const page = await rpc<Awaited<ReturnType<AmadeusApi['loadPage']>>>(IPC.loadPage, [pagePath])
      lastLoadedPage = pagePath
      return page
    },
    readPage: (pagePath) => rpc(IPC.readPage, [pagePath]),
    newPage: (pagePath) => rpc(IPC.newPage, [pagePath]),
    savePage: (pagePath, manifest, contents) => rpc(IPC.savePage, [pagePath, manifest, contents]),
    patchMark: (pagePath, raw, occ, next) => rpc(IPC.patchMark, [pagePath, raw, occ, next]),
    renamePage: (oldPath, newName, manifest, contents) => rpc(IPC.renamePage, [oldPath, newName, manifest, contents]),
    reconcilePage: (pagePath, prevManifest, prevContents) => rpc(IPC.reconcilePage, [pagePath, prevManifest, prevContents]),
    saveAsset: (pagePath, fileName, bytes) => rpc(IPC.saveAsset, [pagePath, fileName, bytes]),
    saveVaultBytes: (filePath, bytes) => rpc(IPC.saveVaultBytes, [filePath, bytes]),
    readVaultBytes: (filePath) => rpc(IPC.readVaultBytes, [filePath]),
    saveAttachment: (pagePath, fileName, bytes, opts) => rpc(IPC.saveAttachment, [pagePath, fileName, bytes, opts]),
    openAttachment: async (pagePath, ref) => {
      window.open(assetUrl(ref.replace(/^!?\[\[|\]\]$/g, ''), pagePath), '_blank', 'noopener')
    },
    openVaultFile: async (vaultRel) => {
      const u = new URL('vault/asset', cfg.base)
      u.searchParams.set('path', vaultRel)
      if (assetToken) u.searchParams.set('at', assetToken)
      window.open(u.href, '_blank', 'noopener')
    },
    exportPdf: async () => { window.print(); return null }, // 与 cloudBridge 同口径:@media print 呈现编辑器克隆
    onExternalChange: (cb) => { extCbs.add(cb); return () => { extCbs.delete(cb) } },
    search: (query) => rpc(IPC.search, [query]),
    backlinks: (pagePath) => rpc(IPC.backlinks, [pagePath]),
    exclusiveAssets: (pagePath) => rpc(IPC.exclusiveAssets, [pagePath]),
    reindex: () => rpc(IPC.reindex),
    listTags: () => rpc(IPC.listTags),
    pagesByTag: (tag) => rpc(IPC.pagesByTag, [tag]),
    deletePage: (pagePath) => rpc(IPC.deletePage, [pagePath]),
    movePage: (pagePath, destFolder) => rpc(IPC.movePage, [pagePath, destFolder]),
    resolveEmbed: (target, sourcePath) => rpc(IPC.resolveEmbed, sourcePath ? [target, sourcePath] : [target]),
    blockBacklinks: (target) => rpc(IPC.blockBacklinks, [target]),
    listFolders: () => rpc(IPC.listFolders),
    createFolder: (parentFolder, name) => rpc(IPC.createFolder, [parentFolder, name]),
    renameFolder: (folderPath, newName) => rpc(IPC.renameFolder, [folderPath, newName]),
    deleteFolder: (folderPath) => rpc(IPC.deleteFolder, [folderPath]),
    moveFolder: (folderPath, destFolder) => rpc(IPC.moveFolder, [folderPath, destFolder]),
    trashEntry: (rel) => rpc(IPC.trashEntry, [rel]),
    listTrash: () => rpc(IPC.listTrash),
    restoreTrash: (name) => rpc(IPC.restoreTrash, [name]),
    deleteTrashEntry: (name) => rpc(IPC.deleteTrashEntry, [name]),
    emptyTrash: () => rpc(IPC.emptyTrash),
    pageIcons: () => rpc(IPC.pageIcons),
    fetchLinkMeta: (url) => rpc(IPC.fetchLinkMeta, [url]),
    searchImages: (q) => rpc(IPC.searchImages, [q]),
    onStructureChange: (cb) => { structCbs.add(cb); return () => { structCbs.delete(cb) } },
    onPathGone: (cb) => { pathCbs.add(cb); return () => { pathCbs.delete(cb) } },
    onDbExternalChange: (cb) => { dbCbs.add(cb); return () => { dbCbs.delete(cb) } },
    onFileExternalChange: (cb) => { fileCbs.add(cb); return () => { fileCbs.delete(cb) } },
    readPluginData: (pluginId) => rpc(IPC.pluginDataRead, [pluginId]),
    writePluginData: (pluginId, text) => rpc(IPC.pluginDataWrite, [pluginId, text]),
    listPlugins: async () => [], // 设备页插件清单走 /unit/plugins(pluginStore.resolveExternalSources)
    openPluginsFolder: notSupported(() => translate('amxbridge.op.openPluginsFolder')),
    scaffoldSamplePlugin: notSupported(() => translate('amxbridge.op.scaffoldSamplePlugin')),
    uninstallPlugin: notSupported(() => translate('amxbridge.op.uninstallPlugin')),
    revealInFileManager: notSupported(() => translate('amxbridge.op.reveal')),
    hostCaps: { revealInFileManager: false, get batchReplace() { return strictRoot !== null } }, // 远端设备的文件管理器够不着:入口不渲染(G2-13)
    readDatabase: (pagePath, ref) => rpc(IPC.dbRead, [pagePath, ref]),
    writeDatabase: (dbPath, data) => rpc(IPC.dbWrite, [dbPath, data]),
    writeDatabaseCas: (dbPath, data, baseVersion) => rpc(IPC.dbWriteCas, [dbPath, data, baseVersion]),
    readDrawing: (pagePath, ref) => rpc(IPC.drawingRead, [pagePath, ref]),
    writeDrawing: (drawingPath, source, base) => rpc(IPC.drawingWrite, [drawingPath, source, base]),
    readTextFile: (filePath) => rpc(IPC.readTextFile, [filePath]),
    // opts 原样转给本机宿主:base(CAS,G1-01)由桌面主进程比对,冲突结果 { ok:false, current } 原样回来。
    writeTextFile: (filePath, text, opts) => {
      if (opts?.strictExisting && (!strictRoot || opts.expectedRoot !== strictRoot)) {
        return Promise.reject(new Error('Unit has not confirmed support for a guarded write to this vault'))
      }
      return rpc(IPC.writeTextFile, opts ? [filePath, text, opts] : [filePath, text])
    },
    listPageProps: (folder) => rpc(IPC.listPageProps, [folder]),
    setPageFrontmatter: (pagePath, patch, strict) => rpc(IPC.setPageFrontmatter, strict ? [pagePath, patch, strict] : [pagePath, patch]),
    renamePageFile: (oldPath, newBaseName, rememberOpened) => rpc(IPC.renamePageFile, [oldPath, newBaseName, rememberOpened]),
    renameAttachmentFile: (oldPath, name) => rpc(IPC.renameAttachmentFile, [oldPath, name]),
    renameDbFile: (oldPath, newBaseName) => rpc(IPC.renameDbFile, [oldPath, newBaseName]),
  }
}
