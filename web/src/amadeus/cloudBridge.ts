/**
 * Amadeus Cloud 桥:在浏览器里实现完整 AmadeusApi(window.amadeus),底层 = Forsion server 的
 * /api/amadeus REST + SSE。桌面渲染层(经 '@' 别名复用)零改接管 —— 照 mobile 的
 * mobileAmadeusBridge 先例:同步工厂,先挂 window.amadeus 再动态 import '@/main'。
 *
 * 语义镜像 desktop/electron/amadeus/ipc.ts 的 handler 体(名称清洗/报错文案/ref 解析),
 * 编译器纯函数(parsePageSource/compile/newPage)在浏览器本地跑:
 *   loadPage = GET + parsePageSource;savePage = compile + PUT(乐观并发 baseSeq)。
 *
 * 库视图(智库同步第 3 步,cloudScope.ts):打开的是 /libraries 里的一项。原位置库以 `X/` 为根(桥内路径 rel ↔ 服务端 `X/rel`),
 * 云端笔记(默认库)的视图排除原位置库的前缀。记账一律按视图路径,换算只在 toWire / fromWire。
 * 每个请求带 X-Content-Caps: vaults,vault-moves:写到分走的前缀上服务端回 409 VAULT_MOVED {vaultId, prefix} ——
 * 它**不是冲突**(isConflict409 排除它):不重载、不换名,按新库换路由再写一次;还不行就这一篇停写(调用方保留草稿)。
 * 410 VAULT_DELETED / SSE vault-deleted:停写、停事件流,本机什么都不删,状态交给上层(onCloudLibraryState)。
 *
 * 并发模型:
 * - per-path 串行写队列(promise 链;rename/move 占旧新两个 key)—— 防同径写乱序;
 * - path→seq 表只由自己的 GET/PUT 响应更新(不吃 SSE 的 seq,否则 409 冲突检测失明);
 * - PUT 409 CONFLICT → 更新 seq + 触发该 path 的 onExternalChange(pageStore.reconcileExternal
 *   既有 LWW 通道,服务端版本胜) + toast;savePage 仍正常 resolve(镜像桌面「保存不抛」体感)。
 * - 树缓存(pages/files/folders)~200ms 去重:pageStore.refreshStructure 的
 *   Promise.all([listPages,listFolders,listFiles]) 三连击只打一次 GET /tree。
 */
import {
  compile,
  newPage as compilerNewPage,
  pageFileName,
  parsePageSource,
  type CompilerIO,
  type LoadedPage,
  type PageManifest,
} from '@amadeus-shared/compiler'
import { joinRel } from '@amadeus-shared/assets'
import { contentStorageKey } from '@lcl/engine/contentStorageScope'
import { CLOUD_ROOT_MOVE_KEY } from '@/services/cloudAccountCache'
import { cloudVaultMarkerPath, cloudVaultNamesFrom, parseCloudVaultMarker, type CloudVaultDevice } from '@amadeus-shared/entrySync'
import { dbFileSchema, parseDb, serializeDb, type DbFile } from '@amadeus-shared/db/schema'
import { dbRenameBareNames, type DbRefSnapshot } from '@amadeus-shared/db/rewriteDbRefs'
import { renameDbMetadata, rewriteCloudDbPage } from './cloudDbRename'
import { parseFmObject, setFmExtraOnSource } from '@amadeus-shared/db/pageFrontmatter'
import type {
  AmadeusApi,
  BacklinkRef,
  CloudReadOptions,
  DbReadResult,
  DrawingReadResult,
  EmbedResolved,
  LinkMeta,
  PageProps,
  PathGoneEvent,
  SearchHit,
  TagCount,
  TextWriteOptions,
  TextWriteResult,
  TrashEntry,
  VaultInfo,
} from '@amadeus-shared/ipc'
import { checkStrictTextWrite, textFingerprint } from '@amadeus-shared/writeConflict'
import { pageKey, resolvePageName, stripForIndex } from '@amadeus-shared/links'
import { hasTagFilter, parseSearchQuery, tagSearchRemote } from '@amadeus-shared/tagQuery'
import { sliceEmbedSubpath, splitNoteEmbed } from '@amadeus-shared/noteEmbed'
import { findEmbedBlock } from './shareBridge'
import { movedUnder, propagateNoteRenames, queueStructureOps, rewriteExistingFiles, type RenamePropagationIO } from '@amadeus-shared/propagateNoteRenames'
import { attachmentRenamePath } from '@amadeus-shared/attachmentRenamePath'
import { toastRenameRewriteFailed } from '@/amadeus/lib/renameLinksToast'
import { createCloudHttp, is404, isConflict409, isVaultDeleted, isVaultMoved, HttpError, trackCloudDownload, type CloudHttp } from './cloudHttp'
import { startCloudEvents } from './cloudEventsWithDetails'
import { patchCloudTree, type CloudTreePatch, type CloudTreeSnapshot } from './cloudTreePatch'
import {
  CLOUD_CONTENT_CAPS,
  cloudLibraryKeys,
  emitCloudLibraryState,
  followCloudLibraryMove,
  httpPrefix,
  libraryRootPrefix,
  legacyPrefixOfLibrary,
  readCloudLibrary,
  pendingOpenNote,
  sameLibrary,
  underPrefix,
  vaultIdOfLibrary,
  type CloudLibraryScope,
  type CloudLibraryIdentity,
  type CloudLibraryState,
  type LibraryDto,
} from './cloudScope'
import { cloudLibraryRoot } from '@/amadeus/lib/cloudLibraryRoot'
import { migrateDraftRoot } from '@/amadeus/unified/draftStorage'
import { withRootMigration } from '@/amadeus/lib/localStorageMigration'
import { unifiedPaths } from '@/amadeus/unified/lifecycle'
import { pushPresence, setRoster } from './cloudPresence'
import type { CloudTransport } from './cloudTransport'
import { buildAssetUrl, installCloudAssetUrls } from './cloudAssets'
import { translate } from '@/i18n'
import '@/amadeus/lib/bridgeMessages' // amxbridge.* 文案(G2-14)
import {
  attachmentPaths,
  basenamePosix,
  dirnamePosix,
  extnamePosix,
  findByBasenameIn,
  isCloudTextPath,
  normalizePosix,
  safeDecode,
  stripRefWrappers,
  uniqueNameAmong,
} from './cloudPaths'

// ---------------------------------------------------------------------------
// REST DTO(冻结契约)
// ---------------------------------------------------------------------------

interface VaultDto { id: string; name: string; lastChangeSeq: number; sizeBytes: number; createdAt: string }
interface TreeDto {
  pages: string[]; files: Array<{ path: string; size: number }>; folders: string[]; seq: number; maxFileBytes?: number
  /** 每个文件一行(含点开头的、含 binary):seq 是该文件自己的版本号,二进制比对交换写的基准取自这里。 */
  entries?: Array<{ path: string; kind: string; seq: number; hash?: string | null; size?: number; updatedAt?: string | null }>
  /** 声明了 vault-moves 才有(第 3 步 S3b):这个库分出去的前缀(HTTP `X/`)和新库。树里已经没有它们。 */
  moved?: Array<{ prefix: string; vaultId: string; at?: string }>
}
interface FileDto { id?: string; path: string; kind: string; content: string; seq: number; hash: string; updatedAt: string }
interface PutResultDto { seq: number; hash: string }
interface MoveResultDto { path: string; seq: number; complete: boolean }
interface FolderResultDto { path: string; complete: boolean }
interface ConflictBody { code?: 'EXISTS' | 'CONFLICT' | 'VAULT_MOVED' | 'VAULT_DELETED'; seq?: number; content?: string; vaultId?: string; prefix?: string; purgeAt?: string }
interface PagePropsDto { path: string; title: string; fmExtra: string }

export interface CloudBridgeCfg {
  /** 如 https://host/api(无尾斜杠)。 */
  apiBase: string
  getToken?(): string
  transport?: CloudTransport
  accountScope?: string
  onLibraryState?(state: CloudLibraryState): void
  onAuthError(): void
  request?(path: string, init?: RequestInit): Promise<Response>
  signal?: AbortSignal
  /** 插件声明的文件后缀(小写,如 `.deck.md`):这些文件服务端按 .md 记成 page,但内容归插件管,不是笔记。
   *  给了就把它们从页面列表挪进文件列表(树上还在,不进笔记管线)。服务端不知道这台设备装了哪些插件,所以在这里分。
   *  今天只有 Android App 传(mobile/src/main.tsx,名单来自 pluginHost.fileExtensions);不传 = 行为不变。 */
  pluginExts?(): string[]
  /** Mobile's vault-layer plugin files must be ready before the new root is published. */
  migratePluginStorage?(from: string, to: string): Promise<void>
  pausePluginStorageMigration?(to: string): void
  /** 直接指定要开的库(桌面在线打开给 OnlineVaultRef 的 vaultId / libraryId)。不给 = 网页 / 手机按 localStorage 选库(cloudScope)。 */
  library?: { vaultId: string; libraryId: string }
  /** 原位置库以 `<X>/` 为根打开(契约 §3.3):'Amadeus/X/'、'X/'、'X' 都认。只在给了 library 时用;不给 library 时从 /libraries 推。 */
  rootPrefix?: string
  /** 整库视图里不显示的前缀(云端笔记排除各原位置库)。只在给了 library 时用。 */
  excludePrefixes?: string[]
}

// ---------------------------------------------------------------------------
// 全局通知钩子(main.tsx 在 '@/stores/appStore' 可用后接到 useApp.toast)
// ---------------------------------------------------------------------------

let notifyFn: (text: string, isError?: boolean) => void = () => { /* 装配前静默 */ }

export function setCloudNotify(fn: (text: string, isError?: boolean) => void): void {
  notifyFn = fn
}

const notify = (text: string, isError = false): void => {
  try { notifyFn(text, isError) } catch { /* toast 失败不影响数据通路 */ }
}

const nowIso = (): string => new Date().toISOString()

// ── 活动 vault / 库(P2 共享:可以打开别人的共享库;第 3 步:原位置库)────────────────────────
/** localStorage 键:老键存 vault id、新键存 libraryId(读写都走 cloudScope 的 readCloudLibrary / rememberCloudLibrary)。 */
export { ACTIVE_VAULT_KEY, ACTIVE_LIBRARY_KEY, rememberCloudLibrary } from './cloudScope'

interface ActiveBridge {
  scope(): Promise<CloudLibraryScope>
  checkedScope(): Promise<CloudLibraryScope>
  /** 视图路径 → 服务端路径(同步,桥没解析出库时原样)。 */
  toWirePath(rel: string): string
  wireLocation(rel: string): { vaultId: string; path: string }
  /** 服务端路径 → 视图路径;不在这个视图里 → null。 */
  toViewPath(path: string, vaultId?: string): string | null
}
let activeBridge: ActiveBridge | null = null

/** 活动 vault id(与桥内 ensureVault 同源;cloudCollab 复用,勿自行解析防两套真相)。 */
export function ensureActiveVault(): Promise<string> {
  return activeBridge ? activeBridge.checkedScope().then((s) => s.vaultId) : Promise.resolve('default')
}
/** 活动库的 libraryId(/libraries 的 id;默认库 / 独立库 = vault id)。 */
export function ensureActiveLibrary(): Promise<string> {
  return activeBridge ? activeBridge.checkedScope().then((s) => s.libraryId) : Promise.resolve('default')
}
/** 共享 / 发布 / 在场 / 文件地址要的是服务端路径:原位置库视图里补上 `X/`。没有活动桥 = 原样。 */
export const activeCloudWirePath = (rel: string): string => activeBridge?.toWirePath(rel) ?? rel
/** 反方向(服务端回的共享路径 → 视图路径);不在当前视图里 → null。 */
export const activeCloudViewPath = (path: string, vaultId?: string): string | null =>
  activeBridge ? activeBridge.toViewPath(path, vaultId) : vaultId === undefined ? path : null

export function activeCloudNoteLocation(path: string): { vaultId: string; path: string } | null {
  try { return activeBridge?.wireLocation(path) ?? null } catch { return null }
}

export async function activeCloudFileLocation(path: string): Promise<{ vaultId: string; path: string }> {
  const bridge = activeBridge
  if (!bridge) return { vaultId: 'default', path }
  await bridge.checkedScope()
  if (bridge !== activeBridge) throw new Error(translate('amxbridge.connectFailed'))
  return bridge.wireLocation(path)
}

/** 同步工厂:内部状态全在闭包;网络在各方法内 ensureVault() 后才发生。 */
export function createCloudAmadeusBridge(cfg: CloudBridgeCfg): AmadeusApi & { activate(): void } {
  // Capture once: callbacks from an older bridge must only update its own account's cache.
  const libraryKeys = cloudLibraryKeys()
  const TREE_SNAP_KEY = cfg.accountScope ? `amadeus_tree_snap:desktop:${cfg.accountScope}` : contentStorageKey('amadeus_tree_snap')
  const LAST_PAGE_KEY = cfg.accountScope ? `amadeus_last_page:desktop:${cfg.accountScope}` : contentStorageKey('amadeus_last_page')
  const rootMoveKey = contentStorageKey(CLOUD_ROOT_MOVE_KEY)
  // randomUUID 需要 secure context(https/localhost);http 内网部署兜底随机串,别让工厂抛挂白屏。
  const clientId =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `web-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  const rawHttp = createCloudHttp({
    apiBase: cfg.apiBase,
    getToken: cfg.getToken,
    transport: cfg.transport,
    clientId,
    onUnauthorized: cfg.onAuthError,
    request: cfg.request,
    signal: cfg.signal,
    caps: CLOUD_CONTENT_CAPS,
  })

  // ---- 库视图 ----------------------------------------------------------------
  let scope: CloudLibraryScope | null = null
  let scopePromise: Promise<CloudLibraryScope> | null = null
  /** 整库视图(rootPrefix '')里分走的前缀 `X/` → 新库 id:落在里面的单个文件读写改投新库(去掉前缀),树 / 搜索里不显示。 */
  const movedByVault = new Map<string, Map<string, string>>()
  const movesFor = (vaultId: string): Map<string, string> => {
    let routes = movedByVault.get(vaultId)
    if (!routes) movedByVault.set(vaultId, routes = new Map())
    return routes
  }
  /** 库被删进回收站以后:不再发任何请求(停写),等上层处理。 */
  let deleted: { purgeAt: string | null } | null = null
  /** 这个桥实例上屏时报给 pageStore 的根(换库以后照旧用它,直到上层按新库重开)。 */
  let openedRoot: string | null = null
  let rootMove: { from: string; to: string } | null = null
  let mounted: CloudLibraryIdentity | null = null
  let verifiedScope: CloudLibraryScope | null = null
  let mountedOnline = false
  let pluginMigrationRetry: ReturnType<typeof setTimeout> | undefined
  let lateRestoreMove: Extract<CloudLibraryState, { kind: 'moved' }> | null = null
  const vid = (): string => scope?.vaultId ?? 'default' // 契约:字面量 'default' 可用
  const rootId = (): string => openedRoot ?? cloudLibraryRoot(vid(), scope?.libraryId ?? vid())
  const vbase = (v: string): string => `/amadeus/vaults/${encodeURIComponent(v)}`

  const assertMountedScope = (): void => {
    if (mounted && (!scope || !sameLibrary(mounted, scope) || !mountedOnline)) {
      throw new Error(translate('amxbridge.connectFailed'))
    }
  }

  /** 服务端路径。via = 整库视图里经分走的前缀改投到新库时的那个前缀(回包里的路径要拼回去)。 */
  interface Wire { v: string; p: string; via?: string }
  /** 视图路径 → 服务端(库 + 路径)。原位置库视图里不许越出 `X/`(契约:新建 / 移动出前缀一律拒绝)。 */
  const toWire = (rel: string): Wire => {
    assertMountedScope()
    const s = scope
    if (!s) return { v: vid(), p: rel }
    if (s.rootPrefix && (/^[\\/]/.test(rel) || rel.replace(/\\/g, '/').split('/').includes('..'))) {
      throw new Error(translate('amxbridge.pathOutsideVault'))
    }
    const full = rel ? `${s.rootPrefix}${rel}` : s.rootPrefix.replace(/\/$/, '')
    if (!s.rootPrefix) {
      for (const [prefix, to] of movesFor(s.vaultId)) {
        if (underPrefix(full, prefix)) return { v: to, p: full.length < prefix.length ? '' : full.slice(prefix.length), via: prefix }
      }
    }
    return { v: s.vaultId, p: full }
  }
  /** 当前库回的服务端路径 → 视图路径;不在这个视图里(前缀外 / 被排除 / 分走了)→ null。 */
  const fromWire = (p: string): string | null => {
    const s = scope
    if (!s) return p
    let rel = p
    if (s.rootPrefix) {
      if (!p.startsWith(s.rootPrefix)) return null
      rel = p.slice(s.rootPrefix.length)
      if (!rel) return null
    }
    for (const e of s.exclude) if (underPrefix(rel, e)) return null
    for (const m of movesFor(s.vaultId).keys()) if (underPrefix(rel, m)) return null
    return rel
  }
  /** 回包里的路径按这一发的去处换回视图路径。 */
  const backOf = (w: Wire) => (p: string): string | null => (w.via ? `${w.via}${p}` : fromWire(p))
  const sameWire = (a: Wire[], b: Wire[]): boolean => a.every((w, i) => w.v === b[i].v && w.p === b[i].p)
  /** 一串路径映射回视图并丢掉视图外的。 */
  const viewPaths = (ps: string[]): string[] => ps.map(fromWire).filter((x): x is string => x !== null)
  const viewItems = <T extends { path: string }>(xs: T[]): T[] =>
    xs.flatMap((x) => { const p = fromWire(x.path); return p === null ? [] : [{ ...x, path: p }] })

  function rememberRootMove(from: string, to: string): void {
    rootMove = { from, to }
    if (!isActive() || cfg.signal?.aborted) return
    // Record confirmed lineage before the selection changes. The old editor may stash on unload.
    const key = `${rootMoveKey}:${to}`
    try {
      if (localStorage.getItem(key) === null) localStorage.setItem(key, from)
    } catch { /* An online reopen can still resolve splitFrom. */ }
  }

  function readRootMoveFrom(to: string): string | null {
    try {
      const from = localStorage.getItem(`${rootMoveKey}:${to}`)
      return from && /^cloud:\/\/([^/]+)\/\1:Amadeus\/.+\/$/.test(from) ? from : null
    } catch { return null }
  }

  /** 打开哪个库:给了 cfg.library 就是它;否则 /libraries(老服务端 404 → GET /vaults)+ localStorage 选的那个。 */
  async function resolveScope(): Promise<CloudLibraryScope> {
    if (cfg.library) {
      const rootPrefix = libraryRootPrefix(cfg.library.vaultId, cfg.library.libraryId)
      if (rootPrefix === null || (cfg.rootPrefix !== undefined &&
          httpPrefix(cfg.rootPrefix) !== rootPrefix && (!rootPrefix || httpPrefix(`Amadeus/${cfg.rootPrefix}`) !== rootPrefix))) {
        throw new Error(translate('amxbridge.pathOutsideVault'))
      }
      return {
        vaultId: cfg.library.vaultId,
        libraryId: cfg.library.libraryId,
        rootPrefix,
        exclude: rootPrefix ? [] : (cfg.excludePrefixes ?? []).map(httpPrefix).filter((x): x is string => !!x),
        movesPossible: true, // 不知道是哪种库:多一次 404 时的拉树,不漏认分库
      }
    }
    const want = readCloudLibrary(libraryKeys)
    let libs: LibraryDto[] | null = null
    try {
      const response = await http.get<{ libraries: LibraryDto[] }>('/amadeus/libraries')
      if (!Array.isArray(response?.libraries)) throw new Error(translate('amxbridge.connectFailed'))
      libs = response.libraries
    } catch (e) {
      if (!is404(e)) throw e // 只有 404 才是老服务端;别的失败 ≠ 空清单,抛给调用方重试,不写回选的库
    }
    if (libs) {
      const live = libs.filter((l) => !l.deleted)
      const legacy = live.filter((l) => l.kind === 'legacy')
      const pick = (l: LibraryDto): CloudLibraryScope => {
        const rootPrefix = libraryRootPrefix(l.vaultId, l.id)
        if (rootPrefix === null || l.prefix !== `Amadeus/${rootPrefix}` || Boolean(rootPrefix) !== (l.kind === 'legacy')) {
          throw new Error(translate('amxbridge.pathOutsideVault'))
        }
        return {
          vaultId: l.vaultId, libraryId: l.id, rootPrefix,
          exclude: l.kind === 'default' ? legacy.filter((x) => x.vaultId === l.vaultId).map((x) => libraryRootPrefix(x.vaultId, x.id)).filter((x): x is string => !!x) : [],
          movesPossible: l.kind !== 'own',
        }
      }
      let hit = want ? live.find((l) => l.id === want) : undefined
      if (hit?.kind === 'default') {
        // 深链要开的那篇落在某个原位置库里:云端笔记的视图把它排除了,改开那个库(openTargetWhenReady 再换算路径)
        const open = pendingOpenNote()
        const inLegacy = open && open.vault === hit.vaultId ? legacy.find((l) => underPrefix(open.note, httpPrefix(l.prefix) ?? '')) : undefined
        if (inLegacy) hit = inLegacy
      }
      if (!hit && want) {
        // 选的原位置库已经分成独立的库:跟到那个库(splitFrom 对得上),不回落到云端笔记
        const legacyPrefix = legacyPrefixOfLibrary(want)
        if (legacyPrefix) hit = live.find((l) => l.splitFrom?.vaultId === vaultIdOfLibrary(want) && l.splitFrom.prefix === legacyPrefix)
      }
      if (!hit && want && !legacyPrefixOfLibrary(want)) {
        // 不在自己的清单里:可能是别人共享给我的库(/libraries 只列自有),经 shared-with-me 验证后采用
        if (await isSharedVault(want)) return { vaultId: want, libraryId: want, rootPrefix: '', exclude: [], movesPossible: false }
      }
      hit ??= live.find((l) => l.kind === 'default') ?? live[0]
      if (hit) {
        const selected = pick(hit)
        const from = hit.splitFrom
        const prefix = httpPrefix(from?.prefix)
        if (hit.kind === 'own' && hit.id === hit.vaultId && from?.vaultId && from.vaultId !== hit.vaultId &&
            prefix && from.prefix === `Amadeus/${prefix}`) {
          const oldLibrary = { vaultId: from.vaultId, libraryId: `${from.vaultId}:${from.prefix}` }
          const oldRoot = cloudLibraryRoot(oldLibrary.vaultId, oldLibrary.libraryId)
          rememberRootMove(oldRoot, cloudLibraryRoot(hit.vaultId, hit.id))
          if (isActive()) followCloudLibraryMove(oldLibrary.libraryId, hit.id, libraryKeys)
          if (openedRoot === oldRoot) {
            const name = typeof hit.name === 'string' ? hit.name.trim() : ''
            lateRestoreMove = { kind: 'moved', from: oldLibrary, to: { vaultId: hit.vaultId, libraryId: hit.id, name }, prefix, reopen: true }
          }
        }
        return selected
      }
    }
    // 老服务端(或清单是空的):照旧 GET /vaults(服务端自动建 default + 种子 Calendar.db)
    const r = await http.get<{ vaults: VaultDto[] }>('/amadeus/vaults')
    // P2:localStorage 可指定活动 vault(含别人共享给我的);不在列表 → 可能是共享库(listVaults 只回自有),
    // 经 shared-with-me 验证后采用;仍无 → 静默回落自己的(被移出共享/失效)。
    const wantVault = want ? vaultIdOfLibrary(want) : null
    const plain = (id: string): CloudLibraryScope => ({ vaultId: id, libraryId: id, rootPrefix: '', exclude: [], movesPossible: false })
    if (wantVault && !r.vaults.some((x) => x.id === wantVault)) {
      if (await isSharedVault(wantVault)) return plain(wantVault)
    }
    const v =
      (wantVault ? r.vaults.find((x) => x.id === wantVault) : undefined) ??
      r.vaults.find((x) => x.id === 'default') ??
      r.vaults[0]
    return plain(v?.id ?? 'default')
  }

  async function isSharedVault(vaultId: string): Promise<boolean> {
    try {
      const shared = await http.get<{ items: Array<{ vaultId: string }> }>('/amadeus/shared-with-me')
      return shared.items.some((item) => item.vaultId === vaultId)
    } catch (e) {
      if (is404(e)) return false
      throw e
    }
  }

  async function ensureScope(): Promise<CloudLibraryScope> {
    if (scope) return scope
    if (scopePromise) return scopePromise
    const p = (async () => {
      const s = await resolveScope()
      scope ??= s
      if (lateRestoreMove && isActive()) {
        const move = lateRestoreMove
        lateRestoreMove = null
        // A cold start already published the legacy snapshot. Keep that editor's root until the host reopens.
        emitState(move)
      }
      return scope
    })()
    scopePromise = p
    p.catch(() => { if (scopePromise === p) scopePromise = null }) // 失败可重试
    return p
  }
  const ensureVault = async (): Promise<string> => {
    const selected = await ensureScope()
    assertMountedScope()
    return selected.vaultId
  }

  // ---- 请求闸:410 VAULT_DELETED → 停写;409 VAULT_MOVED → 记下分库(路由跟着变) -------------------
  const vaultOfPath = (path: string): string | null => {
    const m = /^\/amadeus\/vaults\/([^/?]+)/.exec(path)
    if (!m) return null
    try { return decodeURIComponent(m[1]) } catch { return null }
  }
  const guard = <A extends unknown[]>(fn: (path: string, ...a: A) => Promise<unknown>) => async (path: string, ...a: A): Promise<unknown> => {
    const v = vaultOfPath(path)
    if (v !== null && !/\/(tree|asset-token|events)$/.test(path)) assertMountedScope()
    if (deleted && v !== null && v === scope?.vaultId) throw new HttpError(410, { code: 'VAULT_DELETED', purgeAt: deleted.purgeAt }, 'Vault deleted')
    try {
      return await fn(path, ...a)
    } catch (e) {
      if (v !== null && v === scope?.vaultId) {
        const body = (e as HttpError).body as ConflictBody | null
        if (isVaultDeleted(e)) noteDeleted(typeof body?.purgeAt === 'string' ? body.purgeAt : null)
        else if (isVaultMoved(e) && typeof body?.vaultId === 'string' && typeof body.prefix === 'string') noteMoved(body.prefix, body.vaultId, 'write')
      }
      throw e
    }
  }
  const http = {
    get: guard(rawHttp.get),
    checkEventStream: guard(rawHttp.checkEventStream),
    post: guard(rawHttp.post),
    postForm: guard(rawHttp.postForm),
    put: guard(rawHttp.put),
    del: guard(rawHttp.del),
  } as CloudHttp

  /** Retry confirmed moves once. A read can report absence only after its route is checked. */
  const routed = async <T,>(rels: string[], run: (ws: Wire[]) => Promise<T>, probe404 = false): Promise<T> => {
    const ws = rels.map(toWire)
    try {
      return await run(ws)
    } catch (e) {
      if (isVaultMoved(e)) {
        const next = rels.map(toWire)
        if (!sameWire(ws, next)) return run(next)
      } else if (probe404 && is404(e) && (scope?.movesPossible || ws.some((w) => w.via))) {
        await learnMoves()
        const next = rels.map(toWire)
        if (!sameWire(ws, next)) return run(next)
      }
      throw e
    }
  }

  /** 认一次分库:拉一次树(树的 moved[] 是真源,事件只负责叫醒)。同时只发一个。 */
  let learning: Promise<void> | null = null
  const learnMoves = (): Promise<void> => (learning ??= fetchTree(true).then(() => undefined, (error: unknown) => {
    // A missing tree is a failed route lookup, not a missing file.
    if (is404(error)) throw new Error(translate('amxbridge.connectFailed'), { cause: error })
    throw error
  }).finally(() => { learning = null }))

  const movedPrefix = (prefix: string): string | null => httpPrefix(`Amadeus/${prefix}`)

  /** 分库了(写回的 409、SSE vault-moved、树的 moved[] 三个来源同一个口子)。prefix 是这个库里的服务端前缀。 */
  function noteMoved(prefixRaw: string, toVaultId: string, source: 'write' | 'event' | 'tree'): boolean {
    const prefix = movedPrefix(prefixRaw)
    const s = scope
    if (!prefix || !s || !toVaultId || toVaultId === s.vaultId || deleted) return false
    const from = { vaultId: s.vaultId, libraryId: s.libraryId }
    if (s.rootPrefix) {
      // 以 X/ 为根打开的原位置库整个搬走了:就地换到新库(视图路径不变,seq 跟着行走,分库只改了 vault_id 和路径)
      if (!underPrefix(s.rootPrefix.slice(0, -1), prefix)) return false
      const rest = s.rootPrefix.slice(prefix.length)
      scope = { vaultId: toVaultId, libraryId: rest ? `${toVaultId}:Amadeus/${rest}` : toVaultId, rootPrefix: rest, exclude: [], movesPossible: !!rest }
      // A live split explicitly preserves this view's relative namespace and file identities.
      if (mountedOnline && mounted && sameLibrary(mounted, s)) mounted = scope
      if (s.libraryId === `${s.vaultId}:Amadeus/${s.rootPrefix}`) {
        rememberRootMove(cloudLibraryRoot(s.vaultId, s.libraryId), cloudLibraryRoot(scope.vaultId, scope.libraryId))
      }
      if (!cfg.library && isActive()) followCloudLibraryMove(s.libraryId, scope.libraryId, libraryKeys)
      invalidateTree()
      pageCache.clear()
      iconsCache = null
      clearAssetVault(s.vaultId)
      restartEvents()
      void refreshAssetToken()
      emitState({ kind: 'moved', from, to: { vaultId: scope.vaultId, libraryId: scope.libraryId }, prefix, reopen: true })
      fireStructure()
      return true
    }
    const routes = movesFor(s.vaultId)
    if (routes.get(prefix) === toVaultId) return false
    routes.set(prefix, toVaultId)
    invalidateTree()
    // 打开时就已经分走的(树里第一次看到)不算一件事;写 / 事件撞上的才告诉上层
    if (source !== 'tree') emitState({ kind: 'moved', from, to: { vaultId: toVaultId, libraryId: toVaultId }, prefix, reopen: false })
    fireStructure()
    return true
  }

  /** 库被删进回收站(410 / SSE vault-deleted):停写、停事件流;本机什么都不删(树快照、页面缓存、草稿原样留着)。 */
  function noteDeleted(purgeAt: string | null): void {
    const s = scope
    if (!s || deleted) return
    deleted = { purgeAt }
    eventsWanted = false
    stopEvents?.()
    stopEvents = null
    clearAssetVault(s.vaultId)
    emitState({ kind: 'deleted', vaultId: s.vaultId, libraryId: s.libraryId, purgeAt })
  }

  const binding: ActiveBridge = {
    scope: ensureScope,
    checkedScope: async () => { const selected = await ensureScope(); assertMountedScope(); return selected },
    toWirePath: (rel) => toWire(rel).p,
    wireLocation: (rel) => {
      if (!scope) throw new Error(translate('amxbridge.connectFailed'))
      const wire = toWire(rel)
      return { vaultId: wire.v, path: wire.p }
    },
    toViewPath: (p, vaultId) => {
      if (vaultId !== undefined && scope?.vaultId !== vaultId) return null
      try { assertMountedScope(); return fromWire(p) } catch { return null }
    },
  }
  const isActive = (): boolean => activeBridge?.scope === ensureScope
  /** 只有活动的桥往外发状态(换号 / 退役的旧桥闭嘴)。 */
  const emitState = (st: CloudLibraryState): void => {
    if (!isActive()) return
    if (cfg.transport) cfg.onLibraryState?.(st)
    else emitCloudLibraryState(st, libraryKeys)
  }
  if (cfg.signal && !cfg.transport) setRoster([])

  // ---- 页面内容缓存(SWR:切页命中立即渲染,后台比对 seq;写路径/SSE 失效) --------
  // 高 RTT(实测 ~285ms/往返)下切回看过的页零等待。值是 parsePageSource 产物,
  // pageStore.hydrate 复制 blocks、manifest 恒不可变替换,缓存对象不会被渲染层就地篡改。
  const PAGE_CACHE_MAX = 50
  const pageCache = new Map<string, LoadedPage>()
  const cachePage = (path: string, page: LoadedPage): void => {
    pageCache.delete(path) // Map 插入序当 LRU:重插到队尾
    pageCache.set(path, page)
    if (pageCache.size > PAGE_CACHE_MAX) pageCache.delete(pageCache.keys().next().value as string)
  }

  // ---- path → seq(乐观并发基准;只由自己的 GET/PUT 更新) ---------------------
  const seqMap = new Map<string, number>()
  /** 本端经 GET/PUT 最后见到的内容指纹(textFingerprint),连同当时的 seq。**只在 seq 与 seqMap 对得上时可信**
   *  (seq 被迁移 / 别的途径推进过就当不知道,由调用方重新拉)。writeTextFile 的比对交换写(base)靠它认出
   *  「seq 是新的、调用方的基线却是旧的」—— 同端两个实例 / 一次 GET 推进了 seq 而编辑器还没回灌,服务端不会 409。 */
  const seqFp = new Map<string, { seq: number; fp: string }>()
  const knownFp = (path: string, seq: number): string | undefined => {
    const e = seqFp.get(path)
    return e && e.seq === seq && seqMap.get(path) === seq ? e.fp : undefined
  }
  /** 本会话从服务端拿到过 seq 的路径。只由**本端**的删除/改名(forgetSeq/migrateSeq)清掉,别处的删除不清。
   *  用途:自动保存撞上 404 时区分「新文件」与「别处删掉了」—— 后者绝不能按 baseSeq 0 重建。
   *  2026-09-05 幽灵旧名空白页的真因:桌面把 A 改名成 B 后,手机端开着 A 的编辑器一保存,
   *  baseSeqFor(A) 404 → 0 → 把 A 重新造出来;桌面删一次它造一次。 */
  const everKnown = new Set<string>()
  /** 别处改名/移走:旧路径 → 新路径(SSE move 明细)。写到旧路径的自动保存改投新路径。 */
  const movedTo = new Map<string, string>()
  /** 已提示过「别处删了/挪了」的路径,免得每次防抖保存都弹一条。 */
  const vanishedToasted = new Set<string>()
  class VanishedError extends Error { constructor(readonly path: string) { super(`vanished elsewhere: ${path}`) } }
  const noteSeq = (path: string, seq: number): void => { seqMap.set(path, seq); everKnown.add(path); movedTo.delete(path) }
  const forgetSeq = (path: string): void => { seqMap.delete(path); pageCache.delete(path); everKnown.delete(path) }
  const migrateSeq = (from: string, to: string, seq?: number): void => {
    const s = seq ?? seqMap.get(from)
    seqMap.delete(from) // everKnown(from) **保留**:旧路径此后 404 = 挪走了,任何打开/回灌都不许当新文件重建
    if (s !== undefined) { seqMap.set(to, s); everKnown.add(to) }
    pageCache.delete(from) // 缓存值内嵌 pagePath,迁移会带错路径 → 两端直接作废
    pageCache.delete(to)
  }
  /** 自动保存的落点:别处挪走了 → 跟到新路径;别处删了 → 抛 VanishedError(调用方提示 + 不写)。 */
  const writeTargetFor = async (path: string): Promise<{ target: string; base: number }> => {
    const target = resolveMoved(path)
    if (target !== path && !vanishedToasted.has(path)) {
      vanishedToasted.add(path)
      notify(translate('amxbridge.renamedElsewhere', { name: target.split('/').pop() }))
    }
    return { target, base: await baseSeqFor(target) }
  }
  const noteVanished = (path: string): void => {
    if (vanishedToasted.has(path)) return
    vanishedToasted.add(path)
    notify(translate('amxbridge.deletedElsewhere'), true)
  }
  /** 别名链跟到底(A→B→C;有环/超长即止)。 */
  const resolveMoved = (path: string): string => {
    let cur = path
    const seen = new Set<string>([path])
    for (let i = 0; i < 16; i++) {
      const next = movedTo.get(cur)
      if (!next || seen.has(next)) break
      seen.add(next)
      cur = next
    }
    return cur
  }
  /** 写队列锁键:旧路径与其别名落点共用一把锁 —— 否则旧编辑器按 A 排队、新编辑器按 B 排队,实际都写 B,
   *  同一 baseSeq 并发 PUT,一方 409 丢改动(Codex 终审 P0)。 */
  const keysFor = (path: string): string[] => {
    const t = resolveMoved(path)
    return t === path ? [path] : [path, t]
  }
  /** 目标被删/复用时清掉所有指向它的别名:旧编辑器此后按自己的路径 404 → vanished,不会写进复用者。 */
  const dropAliasesTo = (target: string): void => {
    for (const k of [...movedTo.keys()]) if (resolveMoved(k) === target) movedTo.delete(k) // 整条上游链(A→B→C 删 C 也清 A)
  }
  /** 落点锁:入队时按当时的别名取锁,任务真正跑时别名可能已变(排队期间收到 A→B)。目标不在手里的锁里
   *  → 再按目标排一次队,否则与 B 的编辑器同 baseSeq 并发 PUT(Codex 终审 P0)。 */
  const underTarget = <T,>(held: string[], target: string, fn: () => Promise<T>): Promise<T> =>
    held.includes(target) ? fn() : enqueue([target], fn)
  /** 别处删掉了、本端还有未保存正文:另存为「X (recovered 日期 时分).md」,此后这个编辑器的保存都落到那份
   *  (别名)。不按原路径重建 —— 那就是用户报的「删了还会出现」;空白正文没什么可保,提示后放弃。 */
  const recoverVanished = async (path: string, text: string, meaningful: boolean): Promise<string | null> => {
    if (!meaningful) { noteVanished(path); return null }
    const d = new Date()
    const two = (n: number): string => String(n).padStart(2, '0')
    const stamp = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}${two(d.getMinutes())}`
    const stem = path.replace(/\.md$/i, '')
    for (let n = 0; n < 5; n++) {
      const rp = `${stem} (recovered ${stamp}${n ? `-${n + 1}` : ''}).md`
      try {
        await putFile(rp, text, 0)
      } catch (e) {
        if (isConflict409(e, 'EXISTS')) continue // 同名已存在(同一分钟第二次)→ 换后缀;VAULT_MOVED 不是撞名(putFile 已换路由重发过),照抛
        throw e
      }
      movedTo.set(path, rp)
      invalidateTree()
      if (!vanishedToasted.has(path)) {
        vanishedToasted.add(path)
        notify(translate('amxbridge.deletedElsewhereSaved', { name: rp.split('/').pop() }), true)
      }
      return rp
    }
    // 同一分钟五个候选都撞了:抛错让调用方保留脏状态(返回 null 会被当成保存成功,草稿随卸载丢失)。
    noteVanished(path)
    throw new VanishedError(path)
  }
  const migrateSeqPrefix = (fromDir: string, toDir: string): void => {
    const fromPrefix = `${fromDir}/`
    for (const [k, v] of [...seqMap]) {
      if (k.startsWith(fromPrefix)) {
        seqMap.delete(k)
        seqMap.set(`${toDir}/${k.slice(fromPrefix.length)}`, v)
      }
    }
    for (const k of [...pageCache.keys()]) if (k.startsWith(fromPrefix)) pageCache.delete(k)
    // 前缀下见过的路径:新路径也算见过,旧路径记别名 —— 否则文件夹改名后旧路径的编辑器一保存就按 404→0 重建。
    for (const k of [...everKnown]) {
      if (!k.startsWith(fromPrefix) || movedTo.has(k)) continue // 已别名到别处的旧路径(docs/A→other/B)不许被前缀迁移改指
      const nk = `${toDir}/${k.slice(fromPrefix.length)}`
      everKnown.add(nk)
      movedTo.set(k, nk)
    }
  }
  const forgetSeqPrefix = (dir: string): void => {
    const prefix = `${dir}/`
    for (const k of [...seqMap.keys()]) if (k === dir || k.startsWith(prefix)) seqMap.delete(k)
    for (const k of [...pageCache.keys()]) if (k === dir || k.startsWith(prefix)) pageCache.delete(k)
    for (const k of [...everKnown]) if (k === dir || k.startsWith(prefix)) { everKnown.delete(k); dropAliasesTo(k) } // 本端删的文件夹:同名可重建
  }
  /** 别处删了整个文件夹:前缀下 seq/缓存作废、指向它们的别名清掉,everKnown 保留(不许按旧路径重建)。 */
  const vanishPrefix = (dir: string): void => {
    const prefix = `${dir}/`
    for (const k of [...seqMap.keys()]) if (k === dir || k.startsWith(prefix)) { seqMap.delete(k); pageCache.delete(k); dropAliasesTo(k) }
  }

  // ---- 树缓存(60s;SSE onStructureChange 即时 invalidate,写路径各自 invalidate) ----
  // 200ms 时代每次 refreshStructure 都真发 GET;失效通道齐备后放长,断线兜底最多陈旧 60s。
  // 缓存的是**视图**里的树(前缀外 / 排除的都去掉了,路径是视图路径)。树的 moved[] 顺手认分库。
  const TREE_TTL_MS = 60_000
  const treeIdentities = new WeakMap<TreeDto, CloudLibraryScope>()
  let treeState: { at: number; promise: Promise<TreeDto>; settled: boolean; tree?: TreeDto } | null = null
  const invalidateTree = (): void => { treeState = null }
  const viewTree = (t: TreeDto): TreeDto => ({
    ...t,
    pages: viewPaths(t.pages ?? []),
    files: viewItems(t.files ?? []),
    folders: viewPaths(t.folders ?? []),
    ...(t.entries ? { entries: viewItems(t.entries) } : {}),
  })
  const loadTree = async (): Promise<TreeDto> => {
    for (let attempt = 0; ; attempt++) {
      const s = await ensureScope()
      const raw = await http.get<TreeDto>(`${vbase(s.vaultId)}/tree`)
      if (!Array.isArray(raw?.pages) || !Array.isArray(raw.files) || !Array.isArray(raw.folders) ||
          (raw.moved !== undefined && !Array.isArray(raw.moved))) throw new Error(translate('amxbridge.connectFailed'))
      if (scope === s && s.rootPrefix) {
        for (const m of raw.moved ?? []) {
          if (typeof m?.prefix === 'string' && typeof m.vaultId === 'string' && noteMoved(m.prefix, m.vaultId, 'tree')) break
        }
      } else if (scope === s) {
        const routes = new Map<string, string>()
        for (const m of raw.moved ?? []) {
          const prefix = typeof m?.prefix === 'string' ? movedPrefix(m.prefix) : null
          if (prefix && typeof m.vaultId === 'string' && m.vaultId && m.vaultId !== s.vaultId) routes.set(prefix, m.vaultId)
        }
        movedByVault.set(s.vaultId, routes)
      }
      if (scope === s) {
        verifiedScope = s
        const tree = viewTree(raw)
        treeIdentities.set(tree, s)
        saveTreeSnap(s, tree)
        return tree
      }
      // 拉的时候换了库(以 X/ 为根打开的原位置库正好分走了):这棵树是旧位置的,X/ 已经不在里面,到新库重拉
      if (attempt >= 2) throw new Error(translate('amxbridge.connectFailed'))
    }
  }
  async function fetchTree(force = false): Promise<TreeDto> {
    const now = Date.now()
    if (!force && treeState && (!treeState.settled || now - treeState.at < TREE_TTL_MS)) return treeState.promise
    await ensureScope()
    const entry: NonNullable<typeof treeState> = {
      at: Date.now(),
      promise: loadTree(),
      settled: false,
    }
    treeState = entry
    entry.promise.then(
      (tree) => { entry.settled = true; entry.tree = tree },
      () => { if (treeState === entry) treeState = null }, // 失败不缓存
    )
    return entry.promise
  }
  // ---- 树的 localStorage 快照(冷启动 SWR:先渲染上次的树,真启动后台跑) ----------
  // 单 blob 含 vault id + libraryId(视图里的树);每次 fetchTree 成功即覆盖。陈旧窗口=到 revalidate 完成的几秒;
  // 期间点开远端已删的笔记只会读到「不存在」(loadExisting 不写盘),不再 create-on-open 把它复活。
  const saveTreeSnap = (s: CloudLibraryScope, tree: TreeDto): void => {
    if (cfg.transport) return // Desktop opens only a verified live tree.
    try { localStorage.setItem(TREE_SNAP_KEY, JSON.stringify({ v: s.vaultId, lib: s.libraryId, prefix: s.rootPrefix, tree })) } catch { /* 配额/私有模式 */ }
  }
  let structuralPatches = 0
  let structureRefreshRequired = false
  const appliedStructuralEvents = new Set<string>()
  const commitTree = (tree: TreeDto, fromEvent = false): boolean => {
    const s = scope
    if (!s) return false
    treeIdentities.set(tree, s)
    treeState = { at: Date.now(), promise: Promise.resolve(tree), settled: true, tree }
    saveTreeSnap(s, tree)
    iconsCache = null
    structureRefreshRequired = false
    if (fromEvent) structuralPatches++
    return true
  }
  const patchMountedTree = (patch: CloudTreePatch, fromEvent = false): boolean => {
    const current = treeState?.tree
    if (!current || !treeState?.settled || treeIdentities.get(current) !== scope) return false
    const next = patchCloudTree(current as CloudTreeSnapshot, patch)
    return next ? commitTree(next as TreeDto, fromEvent) : false
  }
  const setMountedTreeSeq = (seq: number): void => {
    const current = treeState?.tree
    if (!current || !treeState?.settled || treeIdentities.get(current) !== scope || current.seq === seq) return
    commitTree({ ...current, seq })
  }
  const advanceMountedTreeSeq = (): void => {
    const current = treeState?.tree
    if (current && treeState?.settled && treeIdentities.get(current) === scope) setMountedTreeSeq(current.seq + 1)
  }
  const structuralEventKey = (kind: string, from: string, to: string): string => `${kind}\u0000${from}\u0000${to}`
  const consumeAppliedStructuralEvent = (kind: string, from: string, to: string): boolean => {
    const key = structuralEventKey(kind, from, to)
    if (!appliedStructuralEvents.has(key)) return false
    appliedStructuralEvents.delete(key)
    return true
  }
  const requireTreeRefresh = (): void => {
    structuralPatches = 0
    appliedStructuralEvents.clear()
    structureRefreshRequired = true
    invalidateTree()
  }
  const readTreeSnap = (): { identity: CloudLibraryIdentity; tree: TreeDto } | null => {
    try {
      const raw = localStorage.getItem(TREE_SNAP_KEY)
      if (!raw) return null
      const blob = JSON.parse(raw) as { v?: unknown; lib?: unknown; prefix?: unknown; tree?: { pages?: unknown; files?: unknown; folders?: unknown } }
      if (typeof blob.v !== 'string' || !blob.tree || !Array.isArray(blob.tree.pages) || !Array.isArray(blob.tree.files) || !Array.isArray(blob.tree.folders)) return null
      // 第 3 步以前的快照没有 lib:那时只有整库视图,lib = vault id
      if (blob.lib !== undefined && (typeof blob.lib !== 'string' || !blob.lib)) return null
      const lib = blob.lib ?? blob.v
      const rootPrefix = libraryRootPrefix(blob.v, lib)
      if (rootPrefix === null || (blob.prefix !== undefined && blob.prefix !== rootPrefix)) return null
      if (cfg.library && cfg.library.vaultId !== blob.v) return null
      const want = cfg.library?.libraryId ?? readCloudLibrary(libraryKeys)
      if (want && want !== lib) return null // 刚切过库:旧库快照不认
      return { identity: { vaultId: blob.v, libraryId: lib, rootPrefix }, tree: blob.tree as TreeDto }
    } catch { return null }
  }

  async function treeForMountedView(): Promise<TreeDto> {
    const tree = await fetchTree()
    assertMountedScope()
    if (treeIdentities.get(tree) !== scope) throw new Error(translate('amxbridge.connectFailed'))
    return tree
  }

  const allTreePaths = (t: TreeDto): string[] => [...t.pages, ...t.files.map((f) => f.path)]
  /** 点开头路径段(.amadeus/.trash/.forsion-vault…)对树/搜索隐身 —— 镜像桌面主进程扫描
   *  「点目录天然跳过」语义。只滤 list* 出口;原始 tree(fetchTree)不滤,ref 解析/回收站仍可寻址。 */
  const visiblePath = (p: string): boolean => !p.split('/').some((seg) => seg.startsWith('.'))
  /** 这条 page 其实是插件的文件(cfg.pluginExts)。 */
  const isPluginFile = (p: string): boolean => {
    const exts = cfg.pluginExts?.() ?? []
    if (!exts.length) return false
    const n = p.toLowerCase()
    return exts.some((ext) => n.endsWith(ext))
  }
  /** 「树上看得见的笔记」的单一判据:首屏载荷、listPages、改名重写的页表、嵌入解析全用这一把尺子。 */
  const visiblePage = (p: string): boolean => visiblePath(p) && !isPluginFile(p)

  function dbRefSnapshot(tree: TreeDto, names: string[], movedPath: string): DbRefSnapshot {
    const paths = allTreePaths(tree)
    return {
      exactPaths: true,
      files: tree.files.map((f) => f.path).filter(visiblePath),
      pages: tree.pages.filter(visiblePage),
      bareEmbeds: new Map(names.map((n) => [n.toLowerCase(), findByBasenameIn(paths, n)])),
      also: [...tree.files.filter((f) => !visiblePath(f.path)).map((f) => f.path), movedPath],
    }
  }

  // ---- per-path 串行写队列(rename/move 占两个 key) ---------------------------
  const queues = new Map<string, Promise<unknown>>()
  function enqueue<T>(keys: string[], task: () => Promise<T>): Promise<T> {
    const prev = Promise.allSettled(keys.map((k) => queues.get(k) ?? Promise.resolve()))
    const run = prev.then(() => task())
    const guard = run.then(() => undefined, () => undefined)
    for (const k of keys) queues.set(k, guard)
    void guard.then(() => {
      for (const k of keys) if (queues.get(k) === guard) queues.delete(k)
    })
    return run
  }

  // ---- 事件回调三组 + 派发 ----------------------------------------------------
  const extCbs = new Set<(p: string) => void>()
  const structCbs = new Set<() => void>()
  const dbCbs = new Set<(p: string) => void>()
  const fileCbs = new Set<(p: string) => void>()
  const fireExternal = (p: string): void => { for (const cb of [...extCbs]) { try { cb(p) } catch { /* 单回调失败不断链 */ } } }
  const fireStructure = (): void => { for (const cb of [...structCbs]) { try { cb() } catch { /* 同上 */ } } }
  const fireDb = (p: string): void => { for (const cb of [...dbCbs]) { try { cb(p) } catch { /* 同上 */ } } }
  /** 别处改名 / 挪走(评审 G2-03):交给 pageStore 的 onPathGone —— 退休旧路径的 v4 实例(未落盘的字存成新路径的草稿)、
   *  标签改指新路径。不转的话开着旧路径的编辑器成僵尸:保存经 movedTo 改投新路径,回灌却只认旧路径、永远落空。 */
  const pathGoneCbs = new Set<(e: PathGoneEvent) => void>()
  const firePathGone = (e: PathGoneEvent): void => { for (const cb of [...pathGoneCbs]) { try { cb(e) } catch { /* 同上 */ } } }

  // ---- lastPage(localStorage,按 vault 分键)+ 资源 URL 的活动页基准 ------------
  let lastLoadedPage: string | null = null
  /** 按库分键(默认库 / 独立库的 libraryId 就是 vault id,与第 3 步以前的键一样)。 */
  const lastPageKey = (library = scope?.libraryId ?? vid()): string => `${LAST_PAGE_KEY}:${library}`
  const rememberPage = (p: string): void => {
    lastLoadedPage = p
    try { localStorage.setItem(lastPageKey(), p) } catch { /* private mode */ }
  }

  // ---- asset token(<img> 带不了 Bearer → 短时 ?at= token,ttl/2 自续) ----------
  interface VaultAsset { token: string; grant?: string; timer?: ReturnType<typeof setTimeout>; inflight?: Promise<void> }
  const assets = new Map<string, VaultAsset>()
  const activeAssetToken = (): string => assets.get(vid())?.token ?? ''

  function clearAssetVault(vaultId: string): void {
    const timer = assets.get(vaultId)?.timer
    if (timer) clearTimeout(timer)
    assets.delete(vaultId)
  }

  async function refreshAssetToken(): Promise<void> {
    try {
      const selected = await ensureScope()
      const vaultId = selected.vaultId
      if (deleted || cfg.signal?.aborted || scope !== selected) return
      let asset = assets.get(vaultId)
      if (!asset) assets.set(vaultId, asset = { token: '' })
      if (asset.inflight) return asset.inflight
      if (asset.timer) clearTimeout(asset.timer)
      const current = asset
      const retry = (ms: number): void => {
        if (assets.get(vaultId) === current && !deleted && !cfg.signal?.aborted && scope === selected) {
          current.timer = setTimeout(() => { void refreshAssetToken() }, ms)
        }
      }
      if (cfg.transport) {
        // The relay returns a vault-wide short-lived grant. Only the ref is replaced by the synchronous display builder.
        current.inflight = cfg.transport.assetUrl(vaultId, 'Amadeus').then((grant) => {
          if (assets.get(vaultId) !== current || scope !== selected || cfg.signal?.aborted || deleted) return
          current.grant = grant.url
          retry(Math.max(1000, grant.expiresAt - Date.now()))
        }, () => retry(30_000)).finally(() => { current.inflight = undefined })
        return current.inflight
      }
      current.inflight = http.post<{ token: string; ttlSec: number }>(`${vbase(vaultId)}/asset-token`).then((r) => {
        if (assets.get(vaultId) !== current || scope !== selected || cfg.signal?.aborted || deleted) return
        current.token = r.token
        if (r.token) verifiedScope = selected
        retry(Math.max(60, r.ttlSec || 600) * 500)
      }, () => retry(30_000)).finally(() => { current.inflight = undefined })
      await current.inflight
    } catch { /* Scope lookup is retried by the open / reconnect path. */ }
  }

  function activate(): void {
    // 换桥后到首次打开之间，界面不能补发上一个智库的状态。
    if (!cfg.transport && !isActive()) emitCloudLibraryState(null)
    activeBridge = binding
    installCloudAssetUrls({
    apiBase: cfg.apiBase,
    vaultId: () => mounted?.vaultId ?? vid(),
    ...(cfg.transport ? { assetGrant: () => assets.get(vid())?.grant } : {}),
    assetToken: () => mounted && (!mountedOnline || !scope || !sameLibrary(mounted, scope)) ? '' : activeAssetToken(),
    activePage: () => lastLoadedPage,
    toWirePath: (rel) => { try { return toWire(rel).p } catch { return `${mounted?.rootPrefix ?? ''}${rel}` } },
    fromWirePath: (p) => fromWire(p),
    })
  }
  if (!cfg.transport) activate()

  // 「同步 Vault 分区」识别:桌面开启按条目云同步时会在云端 vault 根写标记文件(见 CLOUD_VAULT_MARKER),
  // web/移动端据此把这些根级文件夹提升为侧边栏分区(与桌面云端侧的注册表分区对齐)。
  // 标记是 .md → 落在 tree 的 pages 里;files 也扫一遍,兼容将来换扩展名。
  if (!cfg.transport) (window as unknown as { amadeusCloudVaults?: () => Promise<string[]> }).amadeusCloudVaults = async () => {
    const t = await fetchTree()
    return cloudVaultNamesFrom([...t.pages, ...t.files.map((f) => f.path)])
  }
  // 标记正文记着在同步各库的设备(与桌面镜像读法同一个 parseCloudVaultMarker);逐个 GET,库一般只有几个。
  if (!cfg.transport) (window as unknown as { amadeusCloudVaultDevices?: (names: string[]) => Promise<Record<string, CloudVaultDevice[]>> }).amadeusCloudVaultDevices = async (names) => {
    await ensureVault()
    const out: Record<string, CloudVaultDevice[]> = Object.create(null) // 库名可以叫 __proto__ / constructor
    await Promise.all(names.map(async (name) => {
      try {
        const w = toWire(cloudVaultMarkerPath(name))
        const f = await http.get<FileDto>(`${vbase(w.v)}/file`, { path: w.p })
        const devs = parseCloudVaultMarker(f.content)
        if (devs?.length) out[name] = devs
      } catch { /* 读不到就不画设备标签 */ }
    }))
    return out
  }

  // ---- SSE ------------------------------------------------------------------
  let stopEvents: (() => void) | null = null
  /** restoreVault 起过事件流(换库时据此在新库上重起;删库以后不再起)。 */
  let eventsWanted = false
  cfg.signal?.addEventListener('abort', () => {
    for (const vaultId of assets.keys()) clearAssetVault(vaultId)
    eventsWanted = false
    stopEvents?.()
    stopEvents = null
    if (pluginMigrationRetry) clearTimeout(pluginMigrationRetry)
    if (isActive()) { activeBridge = null; if (!cfg.transport) { setRoster([]); emitCloudLibraryState(null) } }
  }, { once: true })
  const treeHasPath = (path: string): boolean => {
    const tree = treeState?.tree
    return !!tree && (tree.pages.includes(path) || tree.files.some((file) => file.path === path) || tree.folders.includes(path))
  }
  const handleStructuralEvent = (event: {
    path: string | null
    newPath: string | null
    op: string
    kind: string
    seq: number | null
    fileSeq: number | null
    size: number | null
    own: boolean
  }): void => {
    const { path, newPath, op, kind, seq, fileSeq, size, own } = event
    const folder = kind === 'folder' || kind === 'structure' && /^(mkdir|rmdir|rename-folder|move-folder|delete-folder)$/.test(op) || op.includes('folder')
    const pageEvent = (candidate: string): boolean => kind === 'page' && /\.md$/i.test(candidate) && !/\.excalidraw\.md$/i.test(candidate)
    let patch: CloudTreePatch | null = null
    if (path && newPath && (op === 'move' || op === 'rename' || op === 'rename-folder' || op === 'move-folder')) {
      patch = folder
        ? { kind: 'move-folder', from: path, to: newPath }
        : { kind: 'move-file', from: path, to: newPath, ...(fileSeq === null ? {} : { seq: fileSeq }), ...(seq === null ? {} : { vaultSeq: seq }) }
    } else if (path && !newPath && (op === 'move' || op === 'rename' || op === 'rename-folder' || op === 'move-folder')) {
      patch = folder ? { kind: 'delete-folder', path } : { kind: 'delete-file', path }
    } else if (path && (op === 'delete' || op === 'remove')) {
      patch = folder ? { kind: 'delete-folder', path } : { kind: 'delete-file', path }
    } else if (path && (op === 'delete-folder' || op === 'rmdir')) {
      patch = { kind: 'delete-folder', path }
    } else if (newPath && !path) {
      if (folder) patch = { kind: 'add-folder', path: newPath }
      else if (pageEvent(newPath)) patch = { kind: 'add-page', path: newPath }
      else if (size !== null && fileSeq !== null) patch = { kind: 'add-file', path: newPath, size }
    } else if (path && (op === 'create' || op === 'mkdir' || op === 'rmdir' || kind === 'folder')) {
      if (folder) patch = { kind: 'add-folder', path }
      else if (pageEvent(path)) patch = { kind: 'add-page', path }
      else if (size !== null && fileSeq !== null) patch = { kind: 'add-file', path, size }
    }
    if (patch && patch.kind === 'move-file' && seq !== null) {
      patch = { ...patch, vaultSeq: seq }
    }
    if (patch && patchMountedTree(patch, true)) {
      setMountedTreeSeq(seq)
      if (own && path && newPath) appliedStructuralEvents.add(structuralEventKey(patch.kind, path, newPath))
      else if (own && patch.kind === 'add-folder') appliedStructuralEvents.add(structuralEventKey(patch.kind, patch.path, patch.path))
      return
    }
    // A local write can be echoed back after its tree patch. The operation was already applied.
    if (own && path && newPath && !treeHasPath(path) && treeHasPath(newPath)) {
      setMountedTreeSeq(seq)
      structuralPatches++
      appliedStructuralEvents.add(structuralEventKey(folder ? 'move-folder' : 'move-file', path, newPath))
      return
    }
    if ((path && treeHasPath(path)) || (newPath && treeHasPath(newPath))) {
      if (own && (patch?.kind === 'add-page' || patch?.kind === 'add-folder' || patch?.kind === 'add-file')) {
        setMountedTreeSeq(seq)
        structuralPatches++
        if (patch.kind === 'add-folder') appliedStructuralEvents.add(structuralEventKey(patch.kind, patch.path, patch.path))
        return
      }
    }
    requireTreeRefresh()
  }
  function startEvents(v: string): void {
    eventsWanted = true
    if (stopEvents || cfg.signal?.aborted || deleted) return
    let checkingHandshake = false
    stopEvents = startCloudEvents({
      signal: cfg.signal,
      // 能力走 ?caps=(EventSource 设不了头):声明了 vault-moves 才收得到 vault-moved
      relaySource: cfg.transport ? () => cfg.transport!.events(v) : undefined,
      url: () => `${cfg.apiBase}${vbase(v)}/events?token=${encodeURIComponent(cfg.getToken?.() ?? '')}&caps=${encodeURIComponent(CLOUD_CONTENT_CAPS)}`,
      clientId,
      knownSeq: (p) => seqMap.get(p),
      lastLoadedPage: () => lastLoadedPage,
      // 兜底补课(服务端 reset)连开着的 v4 笔记一起回灌:它们主要经 readTextFile 打开,不保证设 lastLoadedPage
      // (web 原地分支会设,移动端单列导航 / 分屏其余实例不设;评审 G2-01)。
      openPages: unifiedPaths,
      mapPath: (p) => (v === vid() ? fromWire(p) : null),
      onPageChange: (p) => { pageCache.delete(p); fireExternal(p) },
      onDbChange: (p) => fireDb(p),
      onFileChange: (p) => { for (const cb of [...fileCbs]) { try { cb(p) } catch { /* Isolate event consumers. */ } } },
      // 别处改名:seq 随路径迁移,旧路径记「已挪走」→ 开着旧路径的编辑器下一次保存跟到新路径,而不是
      // 按旧路径 404→baseSeq 0 把旧名文件重新造出来。别处删除:忘掉 seq 但**留着** everKnown,
      // 使 baseSeqFor 对它抛 VanishedError 而不是当新文件创建。
      // 账先记(seq 迁到新路径)再转给编辑器:新路径上挂起来的实例一读就是对的基线。
      onPageMoved: (from, to, seq, own) => {
        movedTo.set(from, to)
        migrateSeq(from, to, seq ?? undefined)
        if (!own) firePathGone({ from, kind: 'file', to, root: rootId() })
      },
      onPageDeleted: (p) => { seqMap.delete(p); pageCache.delete(p); dropAliasesTo(p) },
      onFolderMoved: (from, to, own) => {
        migrateSeqPrefix(from, to)
        if (!own) firePathGone({ from, kind: 'prefix', to, root: rootId() })
      },
      onFolderDeleted: (dir) => vanishPrefix(dir),
      onStructuralEvent: handleStructuralEvent,
      onSequenceGap: requireTreeRefresh,
      // 结构事件没有可用明细时才整体作废。带路径的事件已在上面按路径提交树补丁。
      onStructureChange: () => {
        if (structureRefreshRequired) {
          structureRefreshRequired = false
          structuralPatches = 0
          pageCache.clear()
          fireStructure()
          return
        }
        if (structuralPatches > 0) {
          structuralPatches = 0
          pageCache.clear()
          fireStructure()
          return
        }
        invalidateTree()
        pageCache.clear()
        fireStructure()
      },
      onPresence: cfg.transport ? undefined : pushPresence,
      onPresenceRoster: cfg.transport ? undefined : setRoster,
      onVaultMoved: (e) => { if (v === vid()) noteMoved(e.prefix, e.vaultId, 'event') },
      onVaultDeleted: (e) => { if (v === vid()) noteDeleted(e.purgeAt) },
      onHandshakeFailure: () => {
        if (checkingHandshake || v !== vid() || !isActive()) return
        // EventSource hides the HTTP status. Probe the same handshake and close a successful stream at headers.
        checkingHandshake = true
        void http.checkEventStream(`${vbase(v)}/events`).catch(() => {}).finally(() => { checkingHandshake = false })
      },
    })
    if (!cfg.transport) window.addEventListener('beforeunload', () => { stopEvents?.() })
  }
  /** 换了库(分库):旧库的流停掉,在新库上重起。 */
  function restartEvents(): void {
    stopEvents?.()
    stopEvents = null
    if (eventsWanted && scope) startEvents(scope.vaultId)
  }

  // ---- 文件级 REST 原语 --------------------------------------------------------
  // 路径一律是视图路径;toWire 换成服务端的库 + 路径,409 VAULT_MOVED 换路由重发一次(routed)。

  /** probe:读不到时先认一次分库再下结论(本会话见过的路径自动算;旁挂文件「读不到 = 没有」的判断也要)。 */
  const getFile = async (path: string, options?: CloudReadOptions): Promise<FileDto> => {
    const f = await routed([path], ([w]) => {
      options?.onProgress?.(0, null) // A vault move may restart the transfer at a new URL.
      return http.get<FileDto>(`${vbase(w.v)}/file`, { path: w.p }, options)
    }, true)
    noteSeq(path, f.seq)
    seqFp.set(path, { seq: f.seq, fp: textFingerprint(f.content) })
    return { ...f, path }
  }

  const putFile = async (path: string, content: string, baseSeq: number, force = false, expectedHash?: string, expectedFileId?: string): Promise<PutResultDto> => {
    const r = await routed([path], ([w]) => http.put<PutResultDto>(`${vbase(w.v)}/file`, { path: w.p, content, baseSeq, ...(force ? { force: true } : {}), ...(expectedHash ? { expectedHash } : {}), ...(expectedFileId ? { expectedFileId } : {}) }))
    noteSeq(path, r.seq)
    seqFp.set(path, { seq: r.seq, fp: textFingerprint(content) })
    pageCache.delete(path) // 单点咽喉:任何文本写(fm 外科写/画板/trash meta…)后缓存失效;savePage 随手回填
    return r
  }

  const delFile = (path: string): Promise<unknown> => routed([path], ([w]) => http.del(`${vbase(w.v)}/file`, { path: w.p }))

  /** 文件改名 / 移动(同一个库里)。回新路径(视图)。 */
  const moveFile = (from: string, to: string): Promise<MoveResultDto> =>
    routed([from, to], async ([a, b]) => {
      if (a.v !== b.v) throw new Error(translate('amxbridge.pathOutsideVault'))
      const r = await http.post<Partial<MoveResultDto>>(`${vbase(a.v)}/move`, { from: a.p, to: b.p })
      const returnedPath = typeof r?.path === 'string' && r.path ? backOf(b)(r.path) : null
      const path = returnedPath ?? to
      const seq = typeof r?.seq === 'number' && Number.isSafeInteger(r.seq) && r.seq >= 0 ? r.seq : 0
      return { ...r, path, seq, complete: returnedPath !== null && typeof r?.seq === 'number' && Number.isSafeInteger(r.seq) }
    })

  /** 文件夹操作(folders / folders/rename / folders/move):body 里的路径字段换成服务端路径,回的 path 换回视图。 */
  const folderOp = (op: '' | '/rename' | '/move', rels: { path?: string; parent?: string; dest?: string }, extra: Record<string, string> = {}): Promise<FolderResultDto> => {
    const keys = (['path', 'parent', 'dest'] as const).filter((k) => rels[k] !== undefined)
    return routed(keys.map((k) => rels[k]!), async (ws) => {
      if (ws.some((w) => w.v !== ws[0].v)) throw new Error(translate('amxbridge.pathOutsideVault'))
      const body: Record<string, string> = { ...extra }
      keys.forEach((k, i) => { body[k] = ws[i].p })
      const r = await http.post<Partial<FolderResultDto>>(`${vbase(ws[0].v)}/folders${op}`, body)
      const fallback = rels.path ?? rels.parent ?? ''
      const returnedPath = typeof r?.path === 'string' && r.path ? backOf(ws[0])(r.path) : null
      return { ...r, path: returnedPath ?? fallback, complete: returnedPath !== null }
    })
  }
  const applyFileMoveTree = (from: string, result: MoveResultDto, expectedTo: string): void => {
    if (!result.complete || result.path !== expectedTo) { requireTreeRefresh(); return }
    if (consumeAppliedStructuralEvent('move-file', from, expectedTo)) return
    if (patchMountedTree({ kind: 'move-file', from, to: result.path, seq: result.seq })) { advanceMountedTreeSeq(); return }
    requireTreeRefresh()
  }
  const applyFolderMoveTree = (from: string, result: FolderResultDto, expectedTo: string): void => {
    if (!result.complete || result.path !== expectedTo) { requireTreeRefresh(); return }
    if (consumeAppliedStructuralEvent('move-folder', from, expectedTo)) return
    requireTreeRefresh()
  }
  const applyFolderCreateTree = (result: FolderResultDto, expectedPath: string): void => {
    if (!result.complete || result.path !== expectedPath) { requireTreeRefresh(); return }
    if (consumeAppliedStructuralEvent('add-folder', expectedPath, expectedPath)) return
    requireTreeRefresh()
  }
  const delFolder = (path: string): Promise<unknown> => routed([path], ([w]) => http.del(`${vbase(w.v)}/folders`, { path: w.p }))

  /** 已知 seq 用之;未知(本会话没 GET 过)先 GET 学习;404 = 创建(baseSeq 0)——
   *  **除非**本会话见过这个路径(everKnown):那是别处删掉/挪走了,抛 VanishedError,绝不重建。 */
  const baseSeqFor = async (path: string): Promise<number> => {
    const known = seqMap.get(path)
    if (known !== undefined) return known
    try {
      const f = await getFile(path)
      return f.seq
    } catch (e) {
      if (!is404(e)) throw e
      if (everKnown.has(path)) throw new VanishedError(path)
      return 0
    }
  }

  // ---- 页面装载(GET + parsePageSource;404 = 不存在,只读不建;新建只在 newPage) ----------
  const fetchAndParse = async (pagePath: string): Promise<LoadedPage> => {
    const f = await getFile(pagePath)
    const page = parsePageSource(pagePath, f.content, nowIso())
    cachePage(pagePath, page)
    return page
  }

  /** SWR 后台校验:seq 没变零动作;变了刷缓存 + 走既有 LWW 外部变更通道重载。 */
  const revalidatePage = async (pagePath: string): Promise<void> => {
    try {
      const before = seqMap.get(pagePath)
      const f = await getFile(pagePath)
      if (f.seq === before) return
      cachePage(pagePath, parsePageSource(pagePath, f.content, nowIso()))
      fireExternal(pagePath) // pageStore.reconcileExternal → reconcilePage(fetchAndParse 会再对齐缓存)
    } catch { /* 校验失败不打扰;下次真加载自会暴露 */ }
  }

  /** 显式新建(newPage):编译器 newPage + 一次性 IO(writeFile → PUT baseSeq=0)。
   *  并发撞车(409 EXISTS)→ 改为装载既有文件,绝不覆盖。 */
  const createViaCompiler = async (pagePath: string): Promise<LoadedPage> => {
    const writes: Array<{ name: string; data: string }> = []
    const io: CompilerIO = {
      readFile: async () => { throw new Error('not found') },
      writeFile: async (n, d) => { writes.push({ name: n, data: d }) },
      deleteFile: async () => { /* no-op */ },
      exists: async () => false,
      listDir: async () => [],
    }
    const page = await compilerNewPage(io, pagePath, nowIso())
    for (const w of writes) {
      const target = joinRel(dirnamePosix(pagePath), w.name)
      try {
        await putFile(target, w.data, 0)
      } catch (e) {
        if (isConflict409(e, 'EXISTS')) return fetchAndParse(target) // 别处刚创建 → 装载现状(VAULT_MOVED 不是「别处刚创建」:照抛,不装载)
        throw e
      }
    }
    invalidateTree() // 新文件出现
    cachePage(pagePath, page)
    return page
  }

  /** 读就是读:404 = 这篇不存在,**绝不写盘**(与桌面主进程 loadPage 的 createIfMissing:false 同契约)。
   *  见过(everKnown)的路径抛 VanishedError(别处删掉/挪走了),没见过的抛 `Note not found`(措辞同编译器)。
   *  此前没见过的 404 会「打开即创建」:冷启动时 everKnown 是空的,树快照还列着别处刚删的那篇,restoreVault 读上次那篇
   *  → 按 baseSeq 0 在被删的路径上写回一篇空笔记(2026-11-25)。新建只走显式入口:birthNoteFile(writeTextFile create)、newPage。
   *  树缓存顺手作废:下一次 listPages 拉新树(fetchTree 成功即重写快照),幽灵条目从侧栏和下次冷启动里消失。 */
  const loadExisting = async (pagePath: string): Promise<LoadedPage> => {
    try {
      return await fetchAndParse(pagePath)
    } catch (e) {
      // 读失败(404 或别的)都作废树缓存:调用方(restoreVault 的回落)接着问列表时拿新树下判断,不用失败之前缓存的那份。
      invalidateTree()
      if (is404(e)) {
        if (everKnown.has(pagePath)) throw new VanishedError(pagePath)
        throw new Error(`Note not found: ${pagePath}`)
      }
      throw e
    }
  }

  // ---- ref 解析(镜像 vaultManager.resolveAttachment,树缓存替代磁盘走查) --------
  /** 候选路径,按优先级排:调用方逐个 GET,404 再试下一个。 */
  async function resolveRef(pagePath: string, ref: string): Promise<string[]> {
    // 独立视图和 CAS 重读把已解析的路径传两遍:这是文件身份,不是引用。只认这一个文件(按原文,不解码),读不到就是 missing;
    // 再去试页相对或全库同名,会把另一份文件的路径当成写回地址。
    const page = pagePath.replace(/\\/g, '/')
    if (page && page === ref.replace(/\\/g, '/')) {
      const exact = normalizePosix(page)
      return exact ? [exact] : []
    }
    const r = stripRefWrappers(ref)
    if (!r) return []
    if (r.includes('/')) {
      // 页面目录拼接 + '..' 归一化;越出 vault → 无候选(桌面同款钳制)。
      // 页相对落空 → 再按 vault 根解析(桌面 resolveAttachment 同款):笔记里也会写完整 vault 相对路径。
      // 存在与否交给真 GET 判,别用树缓存 —— 缓存陈旧时会把页相对的新文件判成不在、改读写库根那份(Codex 评审)。
      const rel = normalizePosix(joinRel(dirnamePosix(pagePath), safeDecode(r)))
      const rootRel = normalizePosix(safeDecode(r))
      return [...new Set([rel, rootRel])].filter((p): p is string => !!p)
    }
    // 裸 basename → 全库大小写不敏感搜索(树缓存);未中 → 强刷树重试一次。
    const t1 = await fetchTree()
    const hit = findByBasenameIn(allTreePaths(t1), r) ?? findByBasenameIn(allTreePaths(await fetchTree(true)), r)
    return hit ? [hit] : []
  }

  // ---- binary 上传 -------------------------------------------------------------
  const postBinary = async (path: string, fileName: string, bytes: Uint8Array, ifAbsent: boolean, onProgress?: (sent: number, total: number) => void, baseSeq?: number): Promise<{ path: string; size: number; seq: number }> => {
    const r = await routed([path], ([w]) => {
      // 表单每发一次重建:路径字段是服务端路径(换了路由要跟着换)
      const form = new FormData()
      form.append('file', new Blob([bytes as BlobPart]), fileName)
      form.append('path', w.p)
      if (ifAbsent) form.append('ifAbsent', '1')
      if (baseSeq !== undefined) form.append('baseSeq', String(baseSeq)) // 与文本 PUT 同契约:0 = 仅创建,>0 = 必须等于现 seq,不符 409
      return http.postForm<{ path: string; size: number; seq: number }>(`${vbase(w.v)}/binary`, form, onProgress)
        .then((res) => ({ ...res, path: (res?.path ? backOf(w)(res.path) : null) ?? path }))
    })
    noteSeq(r.path ?? path, r.seq)
    invalidateTree()
    return r
  }

  // ---- 非 .md / .db 的文本文件(插件的旁挂 .json:索引 / 缓存 / 快照;导出的 .canvas …) ----
  // 这类文件在云端是 binary 行:桌面同步引擎(Forsion-Extend engine.ts pushBinary)就是按二进制传的,文本端点对它们
  // 一律 400(写 BINARY_PATH / 读 BINARY)。所以文本读写落到字节通道 + UTF-8,两端看到的是同一行。
  /** 按 vault 相对路径**精确**取这个文件的字节;没有这个文件 → null,读失败照抛(插件拿「读不到」当「没有」,下一步
   *  就是把现有文件整份盖掉)。服务端这个端点只认 `ref`(带 `path` 是 400 ref required)。 */
  const fetchAssetExact = async (norm: string, options?: CloudReadOptions): Promise<Uint8Array | null> => {
    await ensureVault()
    for (let attempt = 0; ; attempt++) {
      options?.signal?.throwIfAborted()
      cfg.signal?.throwIfAborted()
      options?.onProgress?.(0, null)
      const w = toWire(norm)
      if (deleted && w.v === vid()) throw new HttpError(410, { code: 'VAULT_DELETED', purgeAt: deleted.purgeAt }, 'Vault deleted')
      // ref 末尾带 '/':对不含 '/' 的 ref,服务端在精确路径找不到时会按文件名全库兜底(给 `![[pic.png]]` 用的),会把别的
      // 目录里的同名文件读成库根这一个。带上 '/' 就只做精确匹配(server routes.ts 的 /asset:normalizePath 剥掉尾斜杠,
      // 兜底只在原始 ref 不含 '/' 时才走)。
      // 限制无数据的等待时间，慢速下载只要仍有数据就继续。
      const ctrl = new AbortController()
      const abort = () => ctrl.abort()
      let timer = setTimeout(abort, 30_000)
      options?.signal?.addEventListener('abort', abort, { once: true })
      cfg.signal?.addEventListener('abort', abort, { once: true })
      let r: Response
      try {
        if (cfg.transport) {
          const grant = await cfg.transport.assetUrl(w.v, `${w.p}/`)
          r = await fetch(grant.url, { signal: ctrl.signal, credentials: 'omit' })
        } else r = await (cfg.request ?? fetch)(
          `${cfg.apiBase}${vbase(w.v)}/asset?ref=${encodeURIComponent(`${w.p}/`)}`,
          // assetAuth 收 Bearer 主 token,无需等 asset-token;能力头同 cloudHttp(这条不经它)
          { headers: { Authorization: `Bearer ${cfg.getToken?.() ?? ''}`, 'X-Content-Caps': CLOUD_CONTENT_CAPS }, signal: ctrl.signal },
        )
        if (r.ok) {
          const body = trackCloudDownload(r, ctrl.signal, (received, total) => {
            clearTimeout(timer)
            timer = setTimeout(abort, 30_000)
            options?.onProgress?.(received, total)
          }, options?.onProgress && treeState?.tree?.files.find((f) => f.path === norm)?.size)
          return new Uint8Array(await body.arrayBuffer())
        }
        if (r.status === 410 && w.v === vid()) {
          let body: ConflictBody | null = null
          try { body = (await r.json()) as ConflictBody } catch { /* 非 JSON */ }
          if (body?.code === 'VAULT_DELETED') noteDeleted(typeof body.purgeAt === 'string' ? body.purgeAt : null)
        } else void r.body?.cancel().catch(() => {})
      } catch (e) {
        options?.signal?.throwIfAborted()
        cfg.signal?.throwIfAborted()
        if (e instanceof HttpError) throw e
        throw new HttpError(0, null, ctrl.signal.aborted
          ? translate('amxbridge.timeout', { s: 30 })
          : translate('amxbridge.network', { msg: e instanceof Error ? e.message : String(e) }))
      } finally {
        clearTimeout(timer)
        options?.signal?.removeEventListener('abort', abort)
        cfg.signal?.removeEventListener('abort', abort)
      }
      if (r.status !== 404) throw new HttpError(r.status, null, translate('amxbridge.readFailed', { status: r.status }))
      // 404 有两种:没有这一行;行在、对象取不到(别处正好在覆盖:查到的是旧对象,旧对象随即被删)。后一种不能当「没有」。
      // 用文本端点按精确路径分辨:404 = 真没有;400 BINARY / 200 = 行在 → 重取一次,还取不到就抛。
      // 分库刚提交时也是 404(新客户端不读影子):这一问会先认一次分库(probe),路由变了就到新库再取。
      try {
        await routed([norm], ([pw]) => http.get<FileDto>(`${vbase(pw.v)}/file`, { path: pw.p }, { signal: options?.signal }), true)
      } catch (e) {
        if (is404(e)) return null
        if (!(e instanceof HttpError && (e.body as { code?: unknown } | null)?.code === 'BINARY')) throw e
      }
      if (attempt >= 1 && sameWire([w], [toWire(norm)])) throw new Error(translate('amxbridge.readFailed', { status: 404 }))
      if (attempt >= 2) throw new Error(translate('amxbridge.readFailed', { status: 404 }))
    }
  }
  /** UTF-8 解码并**保留 BOM**(`Response.text()` 会吞掉它):与文本端点、桌面读盘同口径,读了再写回不改字节,base 指纹也对得上。 */
  const readBinaryText = async (norm: string, options?: CloudReadOptions): Promise<string | null> => {
    const bytes = await fetchAssetExact(norm, options)
    return bytes ? new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes) : null
  }
  /** 无 base = 原地覆盖、后写胜(桌面本地写盘的语义,也是下面文本分支「409 后按最新 seq 强写」的语义);别处删了就照写
   *  重建 —— movedTo / recovered 那一套是给开着的笔记编辑器用的,旁挂文件不走。
   *  create = 仅新建,已存在 → 不写、交回现文。base = 调用方以为盘上是什么的指纹:先取这一行的 seq、再取现文比对、
   *  带 baseSeq 写 —— 取 seq 之后别处又写了一版,服务端 409 → 不写、交回现文,不盖掉没见过的内容。
   *  ponytail: 文件的 seq 在「删了又新建」后从 1 重新数;取 seq 与写之间别处删掉并重建、恰好落回同一个 seq 时这层比对
   *  挡不住(文本端点的 baseSeq 同此)。要堵死得服务端给不复用的版本号 / 行身份。今天没有调用方对非 .md / .db 路径带 base。 */
  /** 限定库的写(`expectedRoot`;宿主据 scopedTextWrites 给插件 writeFileScoped):出队时、每次发写之前,这个桥报给上层的根
   *  必须还是调用方那一个,不是就不写、抛错(同桌面主进程 vaultHandlers 的 checkRoot)。分库跟随照旧由 toWire 负责。 */
  const checkWriteRoot = (expectedRoot: string | undefined): void => {
    if (typeof expectedRoot === 'string' && expectedRoot !== rootId()) throw new Error('Vault changed before text save')
  }
  const writeBinaryText = (p: string, text: string, opts?: { base?: string; create?: boolean; expectedRoot?: string }): Promise<void | TextWriteResult> => {
    const norm = normalizePosix(p.replace(/\\/g, '/'))?.normalize('NFC') // 服务端存的是 NFC:下面按路径对 tree 的行
    if (!norm) return Promise.reject(new Error(translate('amxbridge.pathOutsideVault')))
    return enqueue([norm], async (): Promise<void | TextWriteResult> => {
      await ensureVault()
      checkWriteRoot(opts?.expectedRoot)
      const bytes = new TextEncoder().encode(text)
      const name = basenamePosix(norm)
      const refused = async (e: unknown, code: 'EXISTS' | 'CONFLICT'): Promise<TextWriteResult> => {
        if (!isConflict409(e, code)) throw e // VAULT_MOVED 不是「已存在 / 被抢先写了」:不交回现文当冲突,照抛
        return { ok: false, current: await readBinaryText(norm) }
      }
      if (opts?.create) return postBinary(norm, name, bytes, true).then(() => ({ ok: true }), (e) => refused(e, 'EXISTS'))
      if (typeof opts?.base !== 'string') { await postBinary(norm, name, bytes, false); return }
      const seq = (await fetchTree(true)).entries?.find((e) => e.path === norm)?.seq ?? 0
      const current = await readBinaryText(norm)
      if (textFingerprint(current ?? '') !== opts.base) return { ok: false, current }
      checkWriteRoot(opts.expectedRoot)
      return postBinary(norm, name, bytes, false, undefined, seq).then(() => ({ ok: true }), (e) => refused(e, seq === 0 ? 'EXISTS' : 'CONFLICT'))
    })
  }

  // ---- 回收站(.trash/ 约定,镜像桌面 vaultManager 语义:.meta.json 记原位) --------
  // server 无回收站概念:move 进 .trash/ 前缀实现;点前缀经 visiblePath 对树隐身。
  const TRASH_DIR = '.trash'
  const TRASH_META = `${TRASH_DIR}/.meta.json`
  type TrashMetaMap = Record<string, { original: string; deletedAt: number; dir: boolean }>

  const TRASH_LEDGER = basenamePosix(TRASH_META)
  // 账本是 .json = 云端的 binary 行,文本端点对它答 400。2026-10-09 之前这里走 getFile / putFile,账本**从来没写上去过**:
  // 文件搬进 .trash/ 之后抛错、回收站恒为空、恢复不了。所以存量条目全都没有记录 —— 见 trashRecOf。
  /** 账本原文 → 记录表;认不出是账本(坏 JSON / 不是「名字 → { original }」的表)→ null。开头的 BOM 先剥掉。 */
  const parseTrashMeta = (text: string): TrashMetaMap | null => {
    try {
      const p = JSON.parse(text.replace(/^\uFEFF/, '')) as unknown
      if (!p || typeof p !== 'object' || Array.isArray(p)) return null
      return Object.values(p).every((v) => !!v && typeof (v as { original?: unknown }).original === 'string') ? (p as TrashMetaMap) : null
    } catch {
      return null
    }
  }
  /** 只读的一面:没有账本 / 认不出 → 空表(条目靠 trashRecOf 按实存照样列得出)。读失败照抛(readBinaryText)。 */
  const readTrashMeta = async (): Promise<TrashMetaMap> => {
    const text = await readBinaryText(TRASH_META)
    return (text ? parseTrashMeta(text) : null) ?? {}
  }
  /** 读-改-写,全程带 baseSeq:409(别的设备先动了账本)→ 按它回的最新 seq 重读、把这次改动重放上去再写;一直抢不到就
   *  报错,不撤掉比对去硬盖(硬盖会抹掉第三台设备刚记上去的那条)。seq 用本端上次写回来的;本会话还没写过就向 tree 学
   *  (可能是旧的 —— 旧了无非多走一次 409)。每一轮都是 seq 先定、账本后读,读到的内容不会比 seq 旧。本端的更新走同一条队列。 */
  const updateTrashMeta = (mut: (m: TrashMetaMap) => void): Promise<void> =>
    enqueue([TRASH_META], async () => {
      let seq = seqMap.get(TRASH_META) ?? (await fetchTree()).entries?.find((e) => e.path === TRASH_META)?.seq ?? 0
      for (let attempt = 0; ; attempt++) {
        const text = await readBinaryText(TRASH_META)
        let meta = text ? parseTrashMeta(text) : {}
        if (!meta) {
          // 这个名字上躺着的不是账本(写坏了 / 别的东西落在了这里):不覆盖 —— 改个名留在回收站里,它会作为一条普通条目列出来。
          await moveFile(TRASH_META, `${TRASH_DIR}/${Date.now().toString(36)}-${TRASH_LEDGER}`)
            .catch((e) => { if (!is404(e)) throw e })
          seqMap.delete(TRASH_META)
          invalidateTree()
          meta = {}
          seq = 0
        }
        const before = JSON.stringify(meta)
        mut(meta)
        if (JSON.stringify(meta) === before) return // 没改到账本(恢复 / 彻底删一条本来就没记录的):不写
        try {
          await postBinary(TRASH_META, TRASH_LEDGER, new TextEncoder().encode(`${JSON.stringify(meta, null, 2)}\n`), false, undefined, seq)
          return
        } catch (e) {
          if (!isConflict409(e, seq === 0 ? 'EXISTS' : 'CONFLICT') || attempt >= 3) throw e // VAULT_MOVED:postBinary 已换路由重发过,还不行就别拿它的回包当 seq 重放
          seq = Number(((e as HttpError).body as { seq?: unknown } | null)?.seq) || 0
        }
      }
    })
  /** 这棵树里还没有账本 → 空账本,不白发请求(listTrash 每次结构变更都会被叫到)。 */
  const trashMetaIn = async (tree: TreeDto): Promise<TrashMetaMap> => (allTreePaths(tree).includes(TRASH_META) ? readTrashMeta() : {})
  /** .trash/ 下第一层的名字(账本自己不算条目)。 */
  const trashNames = (tree: TreeDto): Set<string> => {
    const names = new Set<string>()
    for (const p of [...allTreePaths(tree), ...tree.folders]) {
      if (p.startsWith(`${TRASH_DIR}/`)) names.add(p.slice(TRASH_DIR.length + 1).split('/')[0])
    }
    names.delete(TRASH_LEDGER)
    return names
  }
  /** 回收站里这个条目的记录:以实存为准(不在 .trash/ 下 → null;是不是文件夹也看实存)。账本里有就用账本的;没有 ——
   *  存量全是这种,move 成了而账本没写成也是 —— 就按现名回库根(同手机本地库 vaultManager.listTrash)。扁平名里的 `__`
   *  不反推成目录:它和名字里本来就带的 `__` 分不开,猜错了文件会换个名字落进别的目录。删除时间不知道,记 0(排在最后)。 */
  const trashRecOf = (tree: TreeDto, meta: TrashMetaMap, name: string): TrashMetaMap[string] | null => {
    if (!trashNames(tree).has(name)) return null
    const dir = tree.folders.includes(`${TRASH_DIR}/${name}`)
    return Object.prototype.hasOwnProperty.call(meta, name) ? { ...meta[name], dir } : { original: name, deletedAt: 0, dir }
  }

  // ---- restoreVault(openVault 同体;web 无目录对话框) ---------------------------
  let assetCounter = 0
  let iconsCache: { seq: number; icons: Record<string, string> } | null = null
  /** 等 ms 再重试;网络回来(online)或 app 回到前台时提前醒,桥退役(signal abort)立即醒。 */
  const waitForRetry = (ms: number): Promise<void> => new Promise<void>((resolve) => {
    const onVisible = () => { if (document.visibilityState === 'visible') done() }
    const done = () => {
      clearTimeout(timer)
      cfg.signal?.removeEventListener('abort', done)
      window.removeEventListener('online', done)
      document.removeEventListener('visibilitychange', onVisible)
      resolve()
    }
    const timer = setTimeout(done, ms)
    cfg.signal?.addEventListener('abort', done, { once: true })
    window.addEventListener('online', done)
    document.addEventListener('visibilitychange', onVisible)
    if (cfg.signal?.aborted) done()
  })
  const scopeRoot = (s: CloudLibraryIdentity): string => cloudLibraryRoot(s.vaultId, s.libraryId)
  const scopeIsVerified = (s: CloudLibraryScope): boolean => scope === s && verifiedScope === s
  async function migrateRootState(selected: CloudLibraryScope): Promise<void> {
    const root = scopeRoot(selected)
    const from = rootMove?.to === root ? rootMove.from : readRootMoveFrom(root)
    const confirmed = (): boolean => !deleted && isActive() && !cfg.signal?.aborted && scope === selected && verifiedScope === selected
    if (!confirmed() || (!from && !selected.rootPrefix)) return
    const { migrateNoteMemoryRoot } = await import('@/amadeus/unified/viewMemory')
    if (!confirmed()) return
    const migratePluginStorage = cfg.migratePluginStorage
    const retryPluginStorage = async (): Promise<void> => {
      if (!confirmed() || !from || !migratePluginStorage) return
      try { await withRootMigration(root, async () => { if (confirmed()) await migratePluginStorage(from, root) }) }
      catch { if (confirmed()) pluginMigrationRetry = setTimeout(() => { void retryPluginStorage() }, 3000) }
    }
    await withRootMigration(root, async (migration) => {
      if (!confirmed()) return
      if (from && from !== root && migratePluginStorage) {
        if (pluginMigrationRetry) clearTimeout(pluginMigrationRetry)
        try { await migratePluginStorage(from, root) }
        catch { pluginMigrationRetry = setTimeout(() => { void retryPluginStorage() }, 3000) }
      }
      if (!confirmed()) return
      if (from && from !== root) {
        migrateDraftRoot(from, root, '', migration)
        migrateNoteMemoryRoot(from, root, '', migration)
      }
      // Old installations stored the legacy subtree under the whole-vault root.
      if (selected.rootPrefix) {
        const whole = cloudLibraryRoot(selected.vaultId, selected.vaultId)
        migrateDraftRoot(whole, root, selected.rootPrefix, migration)
        migrateNoteMemoryRoot(whole, root, selected.rootPrefix, migration)
      }
    })
  }

  function viewInfo(identity: CloudLibraryIdentity, tree: TreeDto): VaultInfo {
    const pages = tree.pages.filter(visiblePage)
    let lastPage: string | undefined
    try { lastPage = localStorage.getItem(lastPageKey(identity.libraryId)) || undefined } catch { /* private mode */ }
    return { root: scopeRoot(identity), pages, folders: tree.folders.filter(visiblePath), lastPage: lastPage && pages.includes(lastPage) ? lastPage : undefined }
  }

  async function reconnectSnapshot(identity: CloudLibraryIdentity): Promise<void> {
    for (let attempt = 0; !cfg.signal?.aborted && isActive(); attempt++) {
      try {
        const selected = await ensureScope()
        const tree = await fetchTree(true)
        if (!scope || !sameLibrary(identity, scope) || selected !== scope || treeIdentities.get(tree) !== selected || deleted) return
        if (!mountedOnline) await migrateRootState(selected)
        // 迁移期间可能已换桥，或并行的资源授权请求已经确认智库被删除。
        if (deleted || cfg.signal?.aborted || !isActive() || !scopeIsVerified(selected) || !mounted || !sameLibrary(mounted, selected)) return
        mountedOnline = true
        if (!cfg.transport && !activeAssetToken()) void refreshAssetToken()
        startEvents(selected.vaultId)
        emitState({ kind: 'open', vaultId: selected.vaultId, libraryId: selected.libraryId })
        fireStructure()
        return
      } catch {
        if (cfg.signal?.aborted || deleted) return
        if (attempt === 2) notify(translate('amxbridge.connectFailed'), true)
        await waitForRetry([3000, 10000][attempt] ?? 60_000)
      }
    }
  }

  const openCloud = async (): Promise<VaultInfo> => {
    verifiedScope = null
    if (cfg.library) await ensureScope() // Explicit configuration errors cannot fall back to a snapshot.
    const snap = cfg.transport ? null : readTreeSnap()
    if (snap) {
      // Scope resolution can fail offline. A snapshot in that state stays pinned and write-locked.
      let timer: ReturnType<typeof setTimeout> | undefined
      const timeout = new Promise<void>((resolve) => { timer = setTimeout(resolve, 3000) })
      try {
        await Promise.race([refreshAssetToken(), timeout])
        if (!deleted && (!scope || sameLibrary(scope, snap.identity))) {
          const selected = scope
          if (selected && verifiedScope !== selected) {
            // A failed asset grant says nothing about the tree. Confirm it before opening where possible.
            await Promise.race([fetchTree(true).then(() => undefined, () => {}), timeout])
          }
          if (!deleted && (!scope || sameLibrary(scope, snap.identity))) {
            if (selected && verifiedScope === selected) await migrateRootState(selected)
            if (!deleted && (!scope || sameLibrary(scope, snap.identity))) {
              mounted = snap.identity
              mountedOnline = !!scope && verifiedScope === scope
              const info = viewInfo(snap.identity, snap.tree)
              if (!mountedOnline && readRootMoveFrom(info.root)) cfg.pausePluginStorageMigration?.(info.root)
              openedRoot = info.root
              void reconnectSnapshot(snap.identity)
              return info
            }
          }
        }
      } finally {
        if (timer) clearTimeout(timer)
      }
    }

    const token = cfg.transport ? undefined : refreshAssetToken()
    for (let attempt = 0; attempt < 3; attempt++) {
      const tree = await fetchTree(true)
      const selected = treeIdentities.get(tree)
      if (!selected || !scopeIsVerified(selected)) continue
      if (cfg.transport) await refreshAssetToken()
      else await Promise.all([token, migrateRootState(selected)])
      if (!scopeIsVerified(selected) || deleted) continue
      if (!cfg.transport && !activeAssetToken()) void refreshAssetToken()
      mounted = selected
      mountedOnline = true
      const info = viewInfo(selected, tree)
      openedRoot = info.root
      startEvents(selected.vaultId)
      emitState({ kind: 'open', vaultId: selected.vaultId, libraryId: selected.libraryId })
      return info
    }
    throw new Error(translate('amxbridge.connectFailed'))
  }

  // ---- 改名 / 移动之后的全库 [[链接]] 重写(评审 G2-04;桌面 = 主进程 vaultHandlers.propagateRenames)----
  // 三端行为此前不一致:桌面改名会重写引用,web 只做纯移动 → 所有引用断链、点进去新建一篇空笔记。
  // 判定照 shared/rewriteNoteRefs;写走下面的 updateExisting(比对交换 + 只更新已存在的文件,与编辑器同一条
  // per-path 队列,盘上刚被编辑器 / 别的设备写过就按现文重算,不盲盖)。自己写的 SSE 被回声抑制吃掉 → 开着这些笔记的编辑器
  // 由这里 fireExternal 叫它们回灌(桌面那边是 notifyAll(externalChange))。没能改写的 → 提示,绝不静默吞。
  // ⚠️ 必须在 rename/move 的队列任务**之外**调用:任务占着新旧路径的 key,里面再 writeTextFile(newPath) = 自锁。
  // 单篇改名 / 移动先问服务端 /ref-candidates 拿候选(一次请求):此前全库逐篇 GET,几百篇的库一改标题就打穿全局限流
  // (200/分/IP),扫描自己的读 + 在途保存一起 429,还把读失败的几十篇报成「链接没能更新」(11-04)。
  // ponytail: 文件夹操作仍全库扫 —— 夹里附件换了位置,别的笔记里指向它们的是 `](相对路径)`,不是笔记名,服务端候选认不出;
  // 大库挪文件夹照样会撞限流,正解是服务端 /move 带 rewriteLinks。旧服务端没有这个端点 → 回落全库扫(行为同以前)。
  // 候选随附原文 + seq:改一篇被上百篇引用的笔记时一篇只剩一次 PUT(此前读 + 再读 + 写三次,台架 120 篇引用 → 59 篇没改上)。
  // 还撞限流(429)就等一等再发,等够一个限流窗才算失败:宁可改名慢,不留断链。
  type Known = { content: string; seq: number; hash?: string; id?: string }
  const patient = async <T,>(fn: () => Promise<T>): Promise<T> => {
    for (const ms of [2_000, 5_000, 10_000, 20_000, 30_000]) {
      try {
        return await fn()
      } catch (e) {
        if (!(e instanceof HttpError && e.status === 429)) throw e
      }
      await new Promise((r) => setTimeout(r, ms))
    }
    return fn()
  }
  /** 传播专用写口(G2-04 复核 P1):**只更新已存在的文件**的比对交换写。不能借 writeTextFile —— 读完之后那篇被别处
   *  删了 / 挪进 .trash,SSE 的 forgetSeq 清掉状态后它按 baseSeq 0 把原路径重建,或走 recovered 另存,还记成「改写成功」。
   *  这里现取现比:不在了 → 'gone'(路径已变,记入失败清单);内容不是读到的那版 → 交回现文重算;
   *  PUT 恒带取到的 seq(>0,服务端对不存在的路径只会 409 不会创建),409 就回头重取。
   *  known = 候选随附的那版:第一发直接拿它的 seq + content_hash 写,省掉现取;过期了就是 409,照常回头重取。
   *  只带 seq 不够(评审复现):那篇被换成另一份新文件也从 seq 1 数起,旧原文会把它盖掉 —— 没 hash 就不走这条捷径。 */
  const updateExisting = (p: string, text: string, base: string, known?: Known, strict?: TextWriteOptions): Promise<TextWriteResult | 'gone'> =>
    enqueue([p], async () => {
      await ensureVault()
      if (strict) checkStrictTextWrite(strict, rootId())
      let fileId = strict?.expectedFileId
      for (let attempt = 0; attempt < 3; attempt++) {
        let f: Known
        try {
          f = attempt === 0 && known?.hash ? known : await patient(() => getFile(p))
        } catch (e) {
          if (is404(e)) return 'gone' as const
          throw e
        }
        if (textFingerprint(f.content) !== base || (fileId && f.id !== fileId)) return { ok: false as const, current: f.content }
        if (strict) fileId ??= f.id
        try {
          if (strict && (!fileId || !f.hash || f.seq <= 0)) throw new Error('Missing file identity or revision')
          await patient(() => putFile(p, text, f.seq, false, f.hash, fileId))
          return { ok: true as const }
        } catch (e) {
          if (!isConflict409(e, 'CONFLICT')) throw e // 取完之后别处抢先写了 / 删了:回头重取(删了就是 'gone');VAULT_MOVED 照抛
        }
      }
      throw new Error('conflict')
    })
  // 同一趟里重算正文的图片 / 附件相对引用(assets.rebaseFileRefs):「文件在不在」问操作之后那棵树的原始文件表
  // (点目录里的 .amadeus/ 也在里面;visiblePath 滤掉的那份不能用)。只在真有引用要改时才取一次。
  const refCandidates = async (pairs: Record<string, string>): Promise<Map<string, Known> | undefined> => {
    const names = [...new Set(Object.entries(pairs).flatMap(([o, n]) => [pageKey(o), pageKey(n)]))]
    try {
      const r = await patient(() => http.post<{ files?: unknown }>(`${vbase(vid())}/ref-candidates`, { names }))
      if (!Array.isArray(r?.files)) return undefined
      const out = new Map<string, Known>()
      for (const f of r.files as Array<Partial<FileDto>>) {
        const p = typeof f?.path === 'string' ? fromWire(f.path) : null // 视图外的候选不改
        if (p !== null && typeof f.content === 'string' && typeof f.seq === 'number') {
          out.set(p, { content: f.content, seq: f.seq, hash: typeof f.hash === 'string' ? f.hash : undefined })
        }
      }
      return out
    } catch {
      return undefined // 旧服务端(404)/ 一时失败:全库扫,宁慢不漏
    }
  }
  const rewriteIO = (known?: Map<string, Known>): RenamePropagationIO => ({
    read: async (p) => {
      const k = known?.get(p)
      if (k) return k.content
      try { return (await patient(() => getFile(p))).content }
      catch (e) { if (is404(e)) return null; throw e }
    },
    write: (p, text, base) => {
      const k = known?.get(p)
      known?.delete(p) // A conflict must retry against the latest revision.
      return updateExisting(p, text, base, k)
    },
  })
  const rewriteRelatedTables = async (files: readonly string[], moved: (p: string) => string, renamed?: { path: string; title: string }): Promise<void> => {
    const paths = new Set(files.filter(p => /\.db$/i.test(p) && visiblePath(p)).map(moved))
    if (renamed) paths.add(renamed.path)
    const result = await rewriteExistingFiles(rewriteIO(), [...paths], p => (raw, attempt) => {
      // Newly added relations may intentionally target a replacement table at the old path.
      if (attempt) throw new Error('Concurrent database edit')
      return renameDbMetadata(raw, moved, p === renamed?.path ? renamed.title : undefined)
    })
    for (const p of result.rewritten) fireDb(p)
    if (result.failed.length) notify(translate('amxbridge.dbRefsIncomplete', { paths: result.failed.map(f => f.path).join(', ') }), true)
  }
  const propagateRenames = async (pairs: Record<string, string>, pagesBefore: string[], folder?: readonly [string, string], treeBefore?: TreeDto): Promise<void> => {
    let paths: Promise<Set<string>> | null = null
    const known = folder ? undefined : await refCandidates(pairs)
    let only = known && new Set(known.keys())
    if (only) {
      try {
        // The wiki index omits Markdown links. Both inline destinations and reference definitions
        // can encode the complete filename, so search for their literal delimiters.
        for (const query of ['](', ']:']) {
          const hits = await patient(() => http.post<{ paths: string[] }>(`${vbase(vid())}/replace-candidates`, { query }))
          for (const path of viewPaths(hits.paths)) only.add(path)
        }
      } catch { only = undefined }
    }
    const res = await propagateNoteRenames(
      {
        ...rewriteIO(known),
        exists: async (f) => (await (paths ??= fetchTree().then((t) => new Set(t.files.map((x) => x.path))))).has(f),
      },
      pairs,
      pagesBefore,
      {
        folder, only,
        filesBefore: treeBefore && (folder || Object.keys(pairs).some(p => !pagesBefore.includes(p)))
          ? [...treeBefore.files.map(f => f.path), ...treeBefore.pages.filter(isPluginFile)].filter(visiblePath)
          : undefined,
      },
    )
    if (treeBefore) {
      const moved = folder ? movedUnder(folder) : (p: string) => pairs[p] ?? p
      const paths = treeBefore.files.map(f => f.path)
      if (paths.some(p => /\.db$/i.test(p) && moved(p) !== p)) await rewriteRelatedTables(paths, moved)
    }
    for (const p of res.rewritten) fireExternal(p)
    toastRenameRewriteFailed(res.failed.map((f) => f.path))
  }
  /** 这个文件夹下有没有文件(笔记或附件,点目录里的也算):有才值得为「指向它的引用」扫全库。 */
  const holdsFiles = (tree: TreeDto, folder: string): boolean =>
    tree.pages.some((p) => p.startsWith(`${folder}/`)) || tree.files.some((f) => f.path.startsWith(`${folder}/`))
  /** 文件夹改名 / 移动 → 树下每一页一对 old→new(引用重写按页粒度进行,同桌面 folderPairs)。 */
  const folderPairs = (pages: string[], oldFolder: string, newFolder: string): Record<string, string> => {
    const pre = `${oldFolder}/`
    const out: Record<string, string> = {}
    for (const p of pages) if (p.startsWith(pre)) out[p] = `${newFolder}/${p.slice(pre.length)}`
    return out
  }

  // ===========================================================================
  // AmadeusApi 实现
  // ===========================================================================
  // 结构操作(改名 / 移动 / 删除 / 回收站)连同其链接重写走库级有序队列(G2-04 复核 P1,见 queueStructureOps):
  // 前一次的重写没跑完,下一次改名就按旧页表扫,留下指向已不存在路径的 [[链接]]。
  return queueStructureOps<AmadeusApi & { activate(): void }>({
    activate,
    openVault: () => openCloud(),
    restoreVault: () => openCloud(),

    listPages: async () => (await treeForMountedView()).pages.filter(visiblePage),
    listFiles: async () => {
      const t = await treeForMountedView()
      const files = t.files.map((f) => f.path).filter(visiblePath)
      const pluginFiles = t.pages.filter((p) => visiblePath(p) && isPluginFile(p)) // 挪出 pages 的那些:树上照样列
      return pluginFiles.length ? [...files, ...pluginFiles].sort() : files
    },
    listFolders: async () => (await treeForMountedView()).folders.filter(visiblePath),

    loadPage: async (pagePath) => {
      await ensureVault()
      const cached = pageCache.get(pagePath)
      if (cached) {
        rememberPage(pagePath)
        void revalidatePage(pagePath) // SWR:先渲染缓存,后台比对;高 RTT 下切回 = 零等待
        return cached
      }
      const page = await loadExisting(pagePath)
      rememberPage(pagePath)
      return page
    },

    // 只读加载(模板等):不写 lastPage;文件不存在直接报错(只读语义不允许悄悄造文件)。
    readPage: async (pagePath) => {
      await ensureVault()
      try {
        return await fetchAndParse(pagePath)
      } catch (e) {
        if (is404(e)) throw new Error(`note not found: ${pagePath}`)
        throw e
      }
    },

    newPage: async (pagePath) => {
      await ensureVault()
      const page = await enqueue([pagePath], () => createViaCompiler(pagePath))
      rememberPage(pagePath)
      return page
    },

    savePage: (pagePath, manifest: PageManifest, contents) => {
      const held = keysFor(pagePath)
      return enqueue(held, async () => {
        await ensureVault()
        const content = compile(manifest, contents)
        const meaningful = Object.values(contents).some((c) => typeof c === 'string' && c.trim().length > 0)
        let target: string
        let base: number
        try {
          ({ target, base } = await writeTargetFor(pagePath))
        } catch (e) {
          // 别处删了:不按原路径重建、不 reconcile(那条会 404→newPage 又造回来);有正文就另存为 recovered 副本
          if (e instanceof VanishedError) { await recoverVanished(pagePath, content, meaningful); return }
          throw e
        }
        await underTarget(held, target, async () => {
        try {
          await putFile(target, content, base)
          cachePage(target, parsePageSource(target, content, nowIso())) // 写后回填,切回零请求
        } catch (e) {
          // VAULT_MOVED(分库了)不是「云端更新了」:不重载、不另存 —— putFile 已按新库重发过一次,还不行就抛,
          // savePage 拒掉 = pageStore 保留这篇的内存内容(saveFailure),下一次保存再来(契约 P-8 二-3)。
          if (isConflict409(e, base === 0 ? 'EXISTS' : 'CONFLICT')) {
            const body = (e as HttpError).body as ConflictBody | null
            if (body?.code === 'CONFLICT' && body.seq === 0) {
              // 基线还在、文件已不在 = 别处删掉/挪走了(SSE 还没到)。采纳 seq 0 就是下一次保存把它重建。
              seqMap.delete(target)
              await recoverVanished(pagePath, content, meaningful)
              return
            }
            // 云端已被别处更新(EXISTS/CONFLICT 同治):采纳服务端 seq,走既有 LWW 通道
            // (onExternalChange → pageStore.reconcileExternal 重载服务端版本)。
            if (body && typeof body.seq === 'number') noteSeq(target, body.seq)
            pageCache.delete(pagePath) // 服务端为准,reconcile 会重拉
            notify(translate('amxbridge.conflictReloaded'), true)
            // 必须晚于 pageStore.save() 的收尾 set(否则本地旧 manifest 会盖回 reconcile 结果)。
            setTimeout(() => fireExternal(pagePath), 0)
            return // savePage 正常 resolve(镜像桌面「保存不抛」体感)
          }
          if (e instanceof HttpError && e.status === 413) {
            notify(translate('amxbridge.tooLarge'), true)
          }
          throw e
        }
        })
      })
    },

    renamePage: (oldPath, newName, manifest: PageManifest, contents) => {
      let pagesBefore: string[] | null = null // 引用重写要的「操作前」页表(G2-04),须在移动前取
      return enqueue(
        // 新旧两个 key 都占位;新名要先算 —— 与任务体内保持同一清洗逻辑。
        [oldPath, sanitizedSiblingPath(oldPath, newName, translate('amxbridge.pageNameEmpty'))],
        async () => {
          await ensureVault()
          const newPath = sanitizedSiblingPath(oldPath, newName, translate('amxbridge.pageNameEmpty'))
          if (newPath === oldPath) {
            return { newPath: oldPath, page: await fetchAndParse(oldPath) }
          }
          const tree = await fetchTree()
          pagesBefore = tree.pages.filter(visiblePage) // 点目录(.trash 等)与桌面 listPages 同样不算:否则裸名链接会被解析到回收站那份
          if (allTreePaths(tree).includes(newPath) || tree.folders.includes(newPath)) throw new Error(translate('amxbridge.pageExists'))
          // v3 单文件:先把在途编辑落到旧路径(重命名是显式用户动作 → force,桌面同款「无条件落盘再移动」)。
          const content = compile(manifest, contents)
          await putFile(oldPath, content, await baseSeqFor(oldPath), true)
          let moved: MoveResultDto
          try {
            moved = await moveFile(oldPath, newPath)
          } catch (e) {
            if (isConflict409(e, 'EXISTS')) throw new Error(translate('amxbridge.pageExists'))
            throw e
          }
          migrateSeq(oldPath, newPath, moved.seq)
          applyFileMoveTree(oldPath, moved, newPath)
          rememberPage(newPath)
          return { newPath, page: null as LoadedPage | null }
        },
      ).then(async (r) => {
        if (r.page) return { newPath: r.newPath, page: r.page }
        // 先重写再取页(桌面同序):自链接的改写也进返回值。队列任务之外调用(见 propagateRenames 注释)。
        if (pagesBefore) await propagateRenames({ [oldPath]: r.newPath }, pagesBefore)
        return { newPath: r.newPath, page: await fetchAndParse(r.newPath) }
      })
    },

    // 外部改动 reconcile:v3 单文件,重载即是全部(服务端即真源)。不在了照样不重建(桌面同款 createIfMissing:false)。
    reconcilePage: async (pagePath) => {
      await ensureVault()
      return loadExisting(pagePath)
    },

    // 粘贴/拖入的图片落页面 .amadeus/ 文件夹(镜像 vaultManager.writeAsset 的命名)。
    saveAsset: async (pagePath, fileName, bytes, onProgress) => {
      await ensureVault()
      const rawExt = extnamePosix(fileName)
      const ext = (rawExt || '.png').toLowerCase().replace(/[^.a-z0-9]/g, '')
      const stem =
        basenamePosix(fileName).slice(0, basenamePosix(fileName).length - rawExt.length)
          .replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'img'
      for (let attempt = 0; attempt < 5; attempt++) {
        const unique = `${stem}-${Date.now().toString(36)}-${(assetCounter++).toString(36)}${ext || '.png'}`
        const vaultRel = normalizePosix(joinRel(dirnamePosix(pagePath), `.amadeus/${unique}`))
        if (vaultRel === null) throw new Error('Asset escapes vault')
        try {
          await postBinary(vaultRel, unique, bytes, true, onProgress)
          return `.amadeus/${unique}`
        } catch (e) {
          if (isConflict409(e, 'EXISTS')) continue // 时间戳+计数器撞车近乎不可能;真撞了换名重试(VAULT_MOVED 不是撞名:postBinary 已换路由重发过,照抛)
          throw e
        }
      }
      throw new Error(translate('amxbridge.imageNameFailed'))
    },

    attachmentUploadLimit: async (fileName, size) => {
      if (isCloudTextPath(fileName)) return null
      const overLimit = (tree: TreeDto): number | null => {
        const cap = tree.maxFileBytes
        return typeof cap === 'number' && Number.isSafeInteger(cap) && cap > 0 && size > cap ? cap : null
      }
      if (overLimit(await treeForMountedView()) === null) return null
      // Limits can change without a tree event. Confirm a rejection with the active vault before reading the file.
      const fresh = await fetchTree(true)
      assertMountedScope()
      return treeIdentities.get(fresh) === scope ? overLimit(fresh) : null
    },

    // 拖入附件:保留原名、撞名 -1/-2(镜像 vaultManager.writeAttachment + uniqueName)。
    saveAttachment: async (pagePath, fileName, bytes, opts, onProgress) => {
      await ensureVault()
      const safeName = (basenamePosix(fileName) || 'file').replace(/[\\/]/g, '')
      const { destDirRel } = attachmentPaths(pagePath, safeName, opts)
      const tree = await fetchTree(true)
      const existing = new Set(
        allTreePaths(tree).filter((p) => dirnamePosix(p) === destDirRel).map((p) => basenamePosix(p).toLowerCase()),
      )
      let base = uniqueNameAmong(existing, safeName)
      // .db/.md 是文本文件:server kindForPath 按扩展名分 kind,binary 通道会被拒 → 走文本 PUT(seq 0 = 仅创建)。
      const isText = isCloudTextPath(safeName)
      for (let attempt = 0; attempt < 20; attempt++) {
        const { fileVaultRel, pageRel } = attachmentPaths(pagePath, base, opts)
        const clamped = normalizePosix(fileVaultRel)
        if (clamped === null) throw new Error('Asset escapes vault')
        try {
          if (isText) await putFile(clamped, new TextDecoder().decode(bytes), 0)
          else await postBinary(clamped, base, bytes, true, onProgress)
          return { pageRel, base }
        } catch (e) {
          if (isConflict409(e, 'EXISTS')) { // VAULT_MOVED 不是撞名,不换名(上传已按新库重发过一次)
            existing.add(base.toLowerCase()) // 服务端比树缓存新:占用该名再取下一个
            base = uniqueNameAmong(existing, safeName)
            continue
          }
          throw e
        }
      }
      throw new Error(translate('amxbridge.attachmentNameFailed'))
    },

    // 浏览器没有「系统默认程序」:新标签页打开资源 URL(服务端给对 MIME,PDF/图片/音视频原生呈现)。
    openAttachment: async (pagePath, ref) => {
      await ensureVault()
      window.open(buildAssetUrl(stripRefWrappers(ref), pagePath), '_blank', 'noopener')
    },
    openVaultFile: async (vaultRel) => {
      await ensureVault()
      window.open(buildAssetUrl(vaultRel, null), '_blank', 'noopener')
    },

    // 渲染层已把编辑器克隆挂 #amx-print-root(@media print 只呈现它)→ 浏览器打印对话框可存 PDF。
    exportPdf: async () => {
      window.print()
      return null // null = 桌面语义的「未落盘路径」,调用方不弹「已导出」toast
    },

    onExternalChange: (cb) => { extCbs.add(cb); return () => { extCbs.delete(cb) } },
    onStructureChange: (cb) => { structCbs.add(cb); return () => { structCbs.delete(cb) } },
    ...(cfg.transport ? {
      onFileExternalChange: (cb: (p: string) => void) => { fileCbs.add(cb); return () => { fileCbs.delete(cb) } },
    } : {}),
    onDbExternalChange: (cb) => { dbCbs.add(cb); return () => { dbCbs.delete(cb) } },
    onPathGone: (cb) => { pathGoneCbs.add(cb); return () => { pathGoneCbs.delete(cb) } },

    // ---- 派生索引(服务端计算) ------------------------------------------------
    readNoteReplaceSources: async (paths) => {
      const root = await ensureVault()
      const result = await patient(() => http.post<{ files: Array<{ path: string; source: string; fileId: string }> }>(
        `${vbase(root)}/replace-sources`, { paths: paths.map((p) => toWire(p).p) }))
      return viewItems(result.files)
    },
    readNoteReplaceSource: async (path) => {
      await ensureVault()
      try {
        const file = await patient(() => getFile(path))
        return { source: file.content, fileId: file.id }
      } catch (error) {
        if (is404(error)) return null
        throw error
      }
    },
    noteReplaceCandidates: async (query) => {
      const root = await ensureVault()
      try {
        const { paths } = await http.post<{ paths: string[] }>(
          `${vbase(root)}/replace-candidates`, { query })
        return viewPaths(paths).filter(visiblePage)
      } catch (error) {
        if (!is404(error)) throw error
        // The same server version introduced identity-checked PUTs. Older servers silently
        // ignore expectedFileId, so a scan of the legacy tree cannot safely enable replacement.
        throw Object.assign(new Error('Cloud note replacement requires a newer server'), { code: 'NOTE_REPLACE_SERVER_UPDATE' })
      }
    },
    search: async (query) => {
      await ensureVault()
      // 服务端按 path ILIKE 也算命中 → 点开头路径(.trash/、库标记)会漏进结果;与树同一把 visiblePath 尺子。
      // 原位置库视图:服务端只搜 X/ 下(?prefix=,S3a);回来的路径换回视图、视图外的(排除的前缀)滤掉
      const prefix = scope?.rootPrefix ? scope.rootPrefix.replace(/\/$/, '') : ''
      const textSearch = async (q: string): Promise<SearchHit[]> =>
        viewItems(await http.get<SearchHit[]>(`${vbase(vid())}/search`, prefix ? { q, prefix } : { q })).filter((h) => visiblePath(h.path))
      const parsed = parseSearchQuery(query)
      if (!hasTagFilter(parsed)) return textSearch(query)
      // 服务端不懂 `tag:`,/tags/pages 也只认确切标签:在这里拼,结果与本地索引同形(含 hits),但只看前 50 篇。
      const base = vbase(vid())
      return tagSearchRemote(parsed, {
        listTags: () => http.get<TagCount[]>(`${base}/tags`),
        pagesByTag: async (tag) => viewPaths((await http.get<{ paths: string[] }>(`${base}/tags/pages`, { tag })).paths).filter(visiblePath),
        allPages: async () => (await fetchTree()).pages.filter(visiblePage),
        textSearch,
        readText: async (p) => (await getFile(p)).content,
      })
    },
    backlinks: async (pagePath) => {
      await ensureVault()
      const w = toWire(pagePath)
      return viewItems(await http.get<BacklinkRef[]>(`${vbase(w.v)}/backlinks`, { path: w.p }))
    },
    reindex: async () => {
      await ensureVault()
      await http.post(`${vbase(vid())}/reindex`)
    },
    listTags: async () => {
      await ensureVault()
      return http.get<TagCount[]>(`${vbase(vid())}/tags`) // ponytail: 计数是整个库的(原位置库视图里偏大);服务端 /tags 不认前缀
    },
    pagesByTag: async (tag) => {
      await ensureVault()
      const r = await http.get<{ paths: string[] }>(`${vbase(vid())}/tags/pages`, { tag })
      return viewPaths(r.paths)
    },
    resolveEmbed: async (target, sourcePath) => {
      await ensureVault()
      // 评审 L-15:服务端 /embed 按 page_key 扫同名笔记、不认 sourcePath,也不认 `|别名/宽度`、`^块`、嵌套标题链。
      // 客户端先用树按**源笔记所在处**就近解析出确切那篇(同目录 → .fd 子笔记 → 全库,同 `[[链接]]`;
      // 空笔记名 `![[#标题]]` = 源笔记自己),解析到了就拉原文在本端切:v3 标记块 / 标题小节与服务端同口径
      // (shareBridge.findEmbedBlock 是它的镜像),其余(`^块`、嵌套链、带格式标题)走 shared/noteEmbed。
      // 解析不到才退回服务端(`|` 已剥),保留它对老目标形态的兜底。
      const { note, subpath } = splitNoteEmbed(target)
      // 点目录(.trash / .amadeus)不参与解析,与桌面索引、listPages 同一把尺子 —— 否则删了再建的同名笔记会嵌到回收站那份。
      const pages = (await fetchTree()).pages.filter(visiblePage).sort()
      const owner = note ? resolvePageName(note, pages, sourcePath) : sourcePath && pages.includes(sourcePath) ? sourcePath : null
      if (owner) {
        let raw: string | null = null
        try {
          raw = (await getFile(owner)).content
        } catch (e) {
          if (!is404(e)) throw e
        }
        if (raw != null) {
          if (!subpath) return { owner, content: stripForIndex(raw), type: 'markdown' }
          const content = findEmbedBlock(raw, subpath.trim().replace(/\.block$/i, '').toLowerCase()) ?? sliceEmbedSubpath(stripForIndex(raw), subpath)
          return content == null ? null : { owner, content, type: 'markdown' }
        }
      }
      const wire = subpath ? `${note}#${subpath}` : note
      if (!wire) return null
      const r = await http.get<EmbedResolved | null>(`${vbase(vid())}/embed`, { target: wire })
      if (!r) return null
      const at = fromWire(r.owner)
      return at === null ? null : { ...r, owner: at } // 解析到视图外的同名笔记:当解析不到
    },
    blockBacklinks: async (target) => {
      await ensureVault()
      return viewItems(await http.get<BacklinkRef[]>(`${vbase(vid())}/block-backlinks`, { target }))
    },

    // ---- 结构操作(名称清洗/文案镜像 electron ipc.ts) ---------------------------
    deletePage: (pagePath) =>
      enqueue([pagePath], async () => {
        await ensureVault()
        await delFile(pagePath)
        forgetSeq(pagePath)
        invalidateTree()
      }),

    movePage: (pagePath, destFolder) => {
      let treeBefore: TreeDto | undefined
      return enqueue([pagePath], async () => {
        await ensureVault()
        const fileName = pageFileName(pagePath)
        const dstRel = destFolder.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
        const newPath = dstRel ? `${dstRel}/${fileName}` : fileName
        if (newPath === pagePath) return pagePath
        treeBefore = await fetchTree()
        let moved: MoveResultDto
        try {
          moved = await moveFile(pagePath, newPath)
        } catch (e) {
          if (isConflict409(e, 'EXISTS')) throw new Error(translate('amxbridge.fileExistsAtTarget'))
          throw e
        }
        migrateSeq(pagePath, newPath, moved.seq)
        applyFileMoveTree(pagePath, moved, newPath)
        if (newPath.endsWith('.md')) rememberPage(newPath)
        return newPath
      }).then(async (newPath) => {
        if (newPath !== pagePath && treeBefore) await propagateRenames({ [pagePath]: newPath }, treeBefore.pages.filter(visiblePage), undefined, treeBefore)
        return newPath
      })
    },

    createFolder: async (parentFolder, name) => {
      await ensureVault()
      const clean = name.trim().replace(/[\\/]/g, '')
      if (!clean) throw new Error(translate('amxbridge.folderNameEmpty'))
      const parent = parentFolder.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
      try {
        const r = await folderOp('', { parent }, { name: clean })
        applyFolderCreateTree(r, parent ? `${parent}/${clean}` : clean)
        return r.path
      } catch (e) {
        if (isConflict409(e, 'EXISTS')) throw new Error(translate('amxbridge.folderExists'))
        throw e
      }
    },

    renameFolder: async (folderPath, newName) => {
      await ensureVault()
      const clean = newName.trim().replace(/[\\/]/g, '')
      if (!clean) throw new Error(translate('amxbridge.folderNameEmpty'))
      const parent = dirnamePosix(folderPath)
      const newPath = parent ? `${parent}/${clean}` : clean
      if (newPath === folderPath) return folderPath
      const tree = await fetchTree()
      const pagesBefore = tree.pages.filter(visiblePage) // G2-04 引用重写的「操作前」页表(点目录不算)
      const hasFiles = holdsFiles(tree, folderPath)
      let r: FolderResultDto
      try {
        r = await folderOp('/rename', { path: folderPath }, { newName: clean })
      } catch (e) {
        if (isConflict409(e, 'EXISTS')) throw new Error(translate('amxbridge.folderExists'))
        throw e
      }
      migrateSeqPrefix(folderPath, r.path)
      if (lastLoadedPage && lastLoadedPage.startsWith(`${folderPath}/`)) {
        rememberPage(`${r.path}${lastLoadedPage.slice(folderPath.length)}`)
      }
      applyFolderMoveTree(folderPath, r, newPath)
      await propagateRenames(folderPairs(pagesBefore, folderPath, r.path), pagesBefore, hasFiles ? [folderPath, r.path] : undefined, tree)
      return r.path
    },

    deleteFolder: async (folderPath) => {
      await ensureVault()
      await delFolder(folderPath)
      forgetSeqPrefix(folderPath)
      invalidateTree()
    },

    moveFolder: async (folderPath, destFolder) => {
      await ensureVault()
      const src = folderPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
      const name = basenamePosix(src)
      if (!name) throw new Error(translate('amxbridge.folderPathEmpty'))
      const dst = destFolder.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
      const newPath = dst ? `${dst}/${name}` : name
      if (newPath === src) return src
      if (dst === src || dst.startsWith(`${src}/`)) throw new Error(translate('amxbridge.moveIntoSelf'))
      const tree = await fetchTree()
      const pagesBefore = tree.pages.filter(visiblePage) // G2-04 引用重写的「操作前」页表(点目录不算)
      const hasFiles = holdsFiles(tree, src)
      let r: FolderResultDto
      try {
        r = await folderOp('/move', { path: src, dest: dst })
      } catch (e) {
        if (isConflict409(e, 'EXISTS')) throw new Error(translate('amxbridge.folderExistsAtTarget'))
        throw e
      }
      migrateSeqPrefix(src, r.path)
      if (lastLoadedPage && lastLoadedPage.startsWith(`${src}/`)) {
        rememberPage(`${r.path}${lastLoadedPage.slice(src.length)}`)
      }
      applyFolderMoveTree(src, r, newPath)
      await propagateRenames(folderPairs(pagesBefore, src, r.path), pagesBefore, hasFiles ? [src, r.path] : undefined, tree)
      return r.path
    },

    // ---- 回收站(五件套;树/搜索经 visiblePath 对 .trash 免疫,同桌面点目录语义) ----
    trashEntry: async (rel) => {
      await ensureVault()
      const norm = rel.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
      if (!norm || norm === TRASH_DIR || norm.startsWith(`${TRASH_DIR}/`)) throw new Error(translate('amxbridge.invalidPath'))
      const tree = await fetchTree(true)
      const isDir = tree.folders.includes(norm)
      const stamp = Date.now().toString(36)
      try {
        if (isDir) {
          // folders/move 只保持 basename(server 无「移动即改名」)→ 撞名先原地改唯一名再移。
          let src = norm
          let base = basenamePosix(norm)
          if (base === TRASH_LEDGER || tree.folders.includes(`${TRASH_DIR}/${base}`)) { // 账本名也算撞名:落在它上面会被账本盖掉
            const r = await folderOp('/rename', { path: norm }, { newName: `${base} (${stamp})` })
            src = r.path
            base = basenamePosix(r.path)
          }
          await folderOp('/move', { path: src, dest: TRASH_DIR })
          forgetSeqPrefix(norm)
          await updateTrashMeta((m) => { m[base] = { original: norm, deletedAt: Date.now(), dir: true } })
        } else {
          // 文件一步 move(.trash 父目录由服务端物化);扁平名防嵌套路径,撞名带时间戳前缀。
          let name = norm.replace(/\//g, '__')
          if (name === TRASH_LEDGER || allTreePaths(tree).includes(`${TRASH_DIR}/${name}`)) name = `${stamp}-${name}` // 账本名也算撞名
          await moveFile(norm, `${TRASH_DIR}/${name}`)
          forgetSeq(norm)
          await updateTrashMeta((m) => { m[name] = { original: norm, deletedAt: Date.now(), dir: false } })
        }
      } finally {
        invalidateTree() // 搬走之后账本没写成也要作废:调用方(pageStore.entryGone)按刷新后的树判断它是不是已经不在了
      }
    },

    // 以 .trash/ 下的实存为准(另一端可能已恢复 / 清空;账本里没有的也列,同手机本地库 vaultManager.listTrash)。
    listTrash: async (): Promise<TrashEntry[]> => {
      await ensureVault()
      const tree = await fetchTree()
      const meta = await trashMetaIn(tree)
      return [...trashNames(tree)]
        .map((name) => ({ name, ...trashRecOf(tree, meta, name)! }))
        .sort((a, b) => b.deletedAt - a.deletedAt)
    },

    restoreTrash: async (name) => {
      await ensureVault()
      const tree = await fetchTree(true)
      const rec = trashRecOf(tree, await trashMetaIn(tree), name)
      if (!rec) throw new Error(translate('amxbridge.trashMissing'))
      const taken = (p: string): boolean => allTreePaths(tree).includes(p) || tree.folders.includes(p)
      // 原位被占 → 占位加 " (N)"(桌面同款;文件夹整名加,文件在扩展名前加)。
      let target = rec.original
      for (let n = 2; taken(target); n++) {
        if (rec.dir) target = `${rec.original} (${n})`
        else {
          const ext = extnamePosix(rec.original)
          target = `${rec.original.slice(0, rec.original.length - ext.length)} (${n})${ext}`
        }
      }
      if (rec.dir) {
        // folders/move 保持 basename → 名字要变时得另改一次名。
        const src = `${TRASH_DIR}/${name}`
        const wantBase = basenamePosix(target)
        const parent = dirnamePosix(target)
        const mv = (path: string, dest: string): Promise<{ path: string }> => folderOp('/move', { path, dest })
        const rn = (path: string, newName: string): Promise<{ path: string }> => folderOp('/rename', { path }, { newName })
        if (name === wantBase) await mv(src, parent)
        else if (wantBase !== TRASH_LEDGER && !trashNames(tree).has(wantBase)) {
          // 原位被占、要落成 "X (2)":目标父目录里有 X,所以先在 .trash 里改成目标名再移。
          await mv((await rn(src, wantBase)).path, parent)
        } else {
          // 回收站里已有叫这个名字的(同名文件夹先后删进来,后一条带着时间戳;或者目标名就是账本名):先移出去再改名。
          await mv(src, parent)
          await rn(parent ? `${parent}/${name}` : name, wantBase)
        }
      } else {
        await moveFile(`${TRASH_DIR}/${name}`, target)
      }
      await updateTrashMeta((m) => { delete m[name] })
      invalidateTree()
      return target
    },

    deleteTrashEntry: async (name) => {
      await ensureVault()
      const tree = await fetchTree(true)
      // 只认 .trash/ 下第一层确实在的条目(账本自己、带 '/' 的名字都不是);文件夹与否看实存,不看账本(账本里可能没有这条)。
      if (trashNames(tree).has(name)) {
        if (tree.folders.includes(`${TRASH_DIR}/${name}`)) {
          await delFolder(`${TRASH_DIR}/${name}`).catch((e) => { if (!is404(e)) throw e })
        } else {
          await delFile(`${TRASH_DIR}/${name}`).catch((e) => { if (!is404(e)) throw e })
        }
      }
      await updateTrashMeta((m) => { delete m[name] })
      invalidateTree()
    },

    emptyTrash: async () => {
      await ensureVault()
      await delFolder(TRASH_DIR).catch((e) => { if (!is404(e)) throw e })
      forgetSeqPrefix(TRASH_DIR)
      invalidateTree()
    },

    // ---- 字节读写(PDF 批注写回 / 阅读器 getDocument({data})) --------------------
    // binary 端点按扩展名分 kind,文本类(.md/.db)会被拒 —— web 消费面只有二进制(PDF),够用。
    saveVaultBytes: async (vaultRel, bytes) => {
      await ensureVault()
      const norm = normalizePosix(vaultRel.replace(/\\/g, '/'))
      if (!norm) throw new Error(translate('amxbridge.pathOutsideVault'))
      await postBinary(norm, basenamePosix(norm), bytes, false) // 无 ifAbsent = 原地覆盖
    },
    readVaultBytes: async (vaultRel, options) => {
      const norm = normalizePosix(vaultRel.replace(/\\/g, '/'))
      const bytes = norm ? await fetchAssetExact(norm, options) : null
      if (!bytes) throw new Error(translate('amxbridge.readFailed', { status: 404 }))
      return bytes
    },

    // ---- 书签卡 / 封面图搜索 -----------------------------------------------------
    // 浏览器抓任意网页必撞 CORS → og 元数据走 server 代理;失败一律 null(渲染端降级纯链接卡,桌面同款)。
    fetchLinkMeta: async (url) => {
      try {
        return await http.get<LinkMeta | null>('/amadeus/link-meta', { url })
      } catch {
        return null
      }
    },
    // Openverse 公开 API 自带 CORS,浏览器直连(桌面 linkMeta.ts 的精简版:无进程内缓存,失败即抛)。
    searchImages: async (query) => {
      const q = query.trim()
      if (!q) return []
      const res = await fetch(`https://api.openverse.org/v1/images/?q=${encodeURIComponent(q)}&page_size=20`, {
        headers: { accept: 'application/json' },
      })
      if (!res.ok) throw new Error(`openverse HTTP ${res.status}`)
      const j = (await res.json()) as { results?: Array<{ thumbnail?: string; url?: string; creator?: string }> }
      return (j.results ?? [])
        .map((r) => ({ thumb: r.thumbnail ?? '', full: r.url ?? '', author: r.creator }))
        .filter((x) => x.thumb && x.full)
    },

    // ---- 插件 / OS 集成:web 端 no-op(渲染层 `?.` 兜底 / 明确提示) --------------
    listPlugins: async () => [],
    openPluginsFolder: async () => { notify(translate('amxbridge.desktopOnly')) },
    scaffoldSamplePlugin: async () => { notify(translate('amxbridge.desktopOnly')) },
    revealInFileManager: async () => { notify(translate('amxbridge.desktopOnly')) },
    // 网页 / 移动端云模式没有文件管理器:入口不渲染(G2-13;上面的提示只兜老调用方)。
    hostCaps: { revealInFileManager: false },

    // ---- Database(.db) ---------------------------------------------------------
    readDatabase: async (pagePath, ref): Promise<DbReadResult> => {
      await ensureVault()
      for (const resolved of await resolveRef(pagePath, ref)) {
        let f: FileDto
        try {
          f = await getFile(resolved)
        } catch (e) {
          if (is404(e)) continue
          if (e instanceof HttpError && e.status === 400) return { status: 'corrupt', path: resolved, message: translate('amxbridge.notText') }
          throw e
        }
        const r = parseDb(f.content)
        return r.ok
          ? { status: 'ok', path: resolved, data: r.data, version: String(f.seq) } // path = 解析后的 vault 相对路径(写回锚点)
          : { status: 'corrupt', path: resolved, message: r.error }
      }
      return { status: 'missing' }
    },

    writeDatabase: (dbPath, data: DbFile) =>
      enqueue([dbPath], async () => {
        await ensureVault()
        const parsed = dbFileSchema.parse(data) // 防御性校验:坏数据拒写(抛给 dbStore 静默重试)
        const content = serializeDb(parsed)
        const base = await baseSeqFor(dbPath)
        await putFile(dbPath, content, base)
      }),
    writeDatabaseCas: (dbPath, data, baseVersion) =>
      enqueue([dbPath], async () => {
        await ensureVault()
        if (!/^(0|[1-9]\d*)$/.test(baseVersion) || !Number.isSafeInteger(Number(baseVersion))) {
          throw new Error('Invalid database version')
        }
        const content = serializeDb(dbFileSchema.parse(data))
        try {
          const result = await putFile(dbPath, content, Number(baseVersion))
          return { ok: true, version: String(result.seq) }
        } catch (e) {
          if (!isConflict409(e, baseVersion === '0' ? 'EXISTS' : 'CONFLICT')) throw e // VAULT_MOVED is not a newer version: reloading would replay into the old place
          // Keep pending operations in dbStore; it reloads and replays them on this version.
          return { ok: false, version: baseVersion }
        }
      }),

    // ---- Excalidraw 画板(.excalidraw.md;解析/序列化是渲染端纯函数,这里只搬文本) ----
    readDrawing: async (pagePath, ref): Promise<DrawingReadResult> => {
      await ensureVault()
      // Obsidian 链接省略 .md:`![[Foo.excalidraw]]` 实指 Foo.excalidraw.md → 原样先试,落空补 .md(桌面同款)。
      // 每个候选先补 .md 再轮下一个:页相对的 `x.excalidraw.md` 要排在库根同名之前。
      const bases = await resolveRef(pagePath, ref)
      const resolved = bases.length ? bases : await resolveRef(pagePath, `${ref}.md`)
      for (const candidate of resolved.flatMap((p) => (p.endsWith('.md') ? [p] : [p, `${p}.md`]))) {
        try {
          const f = await getFile(candidate)
          return { status: 'ok', path: candidate, source: f.content }
        } catch (e) {
          if (!is404(e)) throw e
        }
      }
      return { status: 'missing' }
    },
    writeDrawing: (drawingPath, source, fingerprint) =>
      enqueue([drawingPath], async (): Promise<TextWriteResult> => {
        await ensureVault()
        let base: number
        try {
          const fresh = await getFile(drawingPath)
          if (fingerprint !== undefined && textFingerprint(fresh.content) !== fingerprint) {
            return { ok: false, current: fresh.content }
          }
          base = fresh.seq
        } catch (e) {
          if (!is404(e)) throw e
          if (fingerprint !== undefined || everKnown.has(drawingPath)) return { ok: false, current: null }
          base = 0
        }
        try {
          await putFile(drawingPath, source, base)
          return { ok: true }
        } catch (e) {
          if (!isConflict409(e, base === 0 ? 'EXISTS' : 'CONFLICT')) throw e // VAULT_MOVED: putFile already re-sent to the new vault once; do not merge-loop
          // The shared drawing store owns bounded re-read/merge/retry. Never force stale text.
          try { return { ok: false, current: (await getFile(drawingPath)).content } }
          catch (readError) { if (is404(readError)) return { ok: false, current: null }; throw readError }
        }
      }),

    // ---- 插件自定义文件类型的纯文本读写(desktop ipc.ts readTextFile/writeTextFile 同款) ----
    // 不存在返回 null(桌面语义);写走同一条 enqueue 串行队列,避免与笔记保存互相踩 seq。
    readTextFile: async (p, options): Promise<string | null> => {
      await ensureVault()
      if (!isCloudTextPath(p)) {
        const norm = normalizePosix(p.replace(/\\/g, '/'))
        return norm ? readBinaryText(norm, options) : null
      }
      try {
        return (await getFile(p, options)).content
      } catch (e) {
        if (is404(e)) return null
        throw e
      }
    },
    scopedTextWrites: true,
    writeTextFile: (p, text, opts) => {
      if (opts?.strictExisting) {
        if (!isCloudTextPath(p) || typeof opts.base !== 'string') throw new Error('Expected an existing text file and base')
        return updateExisting(p, text, opts.base, undefined, opts).then((r) => r === 'gone' ? { ok: false as const, current: null } : r)
      }
      if (!isCloudTextPath(p)) return writeBinaryText(p, text, opts)
      const held = keysFor(p)
      // 比对交换写(Codex g3#1,契约见 ipc.ts writeTextFile):调用方以为盘上是什么的指纹。云端的乐观并发是按 seq 的,
      // 这里把它补成与桌面主进程同形的内容 CAS —— 盘上不是基线就**不写**,回 { ok:false, current } 让 UnifiedPage
      // 已有的拒写路径接管(回灌 / 冲突副本);不带 base 的调用方(插件文件类型等)下面那条老路一字不变。
      const casBase = typeof opts?.base === 'string' ? opts.base : null
      const done = (): void | TextWriteResult => (casBase != null ? { ok: true } : undefined)
      const guard = (): void => checkWriteRoot(opts?.expectedRoot)
      return enqueue(held, async (): Promise<void | TextWriteResult> => {
        await ensureVault()
        guard()
        if (opts?.create) {
          // 新建意图(素文件出生 / 模板 / 种子笔记 / 冲突副本):按新文件创建,绕过「本会话见过、现 404 = 别处删了」的
          // 重建禁令 —— 别处删了 untitled.md 后本端再新建一篇同名是合法的。
          // 仅新建(与桌面 / 移动同契约,Codex 复核返修 P1-1):已存在(别处刚建了同名)→ 不写,交回现文;此前落回普通写 =
          // 把别人刚建的那篇整份盖掉(两个设备同时另存冲突副本时正好撞上)。现文取不到(又被删了)→ current:null。
          try {
            await putFile(p, text, 0)
            movedTo.delete(p)
            invalidateTree()
            return { ok: true }
          } catch (e) {
            if (!isConflict409(e, 'EXISTS')) throw e // VAULT_MOVED 不是「已存在」:不交回现文
          }
          try {
            return { ok: false, current: (await getFile(p)).content }
          } catch (e2) {
            if (is404(e2)) return { ok: false, current: null }
            throw e2
          }
        }
        // v4/unified 笔记的唯一落盘通道也是它:别处挪走 → 跟到新路径;别处删了 → 有正文就另存为 recovered 副本
        // (此后这个编辑器的保存都落到那份),绝不按 baseSeq 0 把旧路径重新造出来。
        const meaningful = text.trim().length > 0
        let target: string
        let base: number
        try {
          ({ target, base } = await writeTargetFor(p))
        } catch (e) {
          if (e instanceof VanishedError) { guard(); await recoverVanished(p, text, meaningful); return done() }
          throw e
        }
        if (casBase != null) {
          const cas = casBase
          return underTarget(held, target, async (): Promise<void | TextWriteResult> => {
            /** 拉服务端现文比基线:不符 → 拒写交回现文;符 → 换成它的 seq 接着写。别处删了 → 同下面老路另存 recovered。 */
            const recheck = async (): Promise<TextWriteResult | 'vanished' | number> => {
              let f: FileDto
              try {
                f = await getFile(target) // 顺带对齐 seq / 指纹
              } catch (e2) {
                if (is404(e2)) return 'vanished'
                throw e2
              }
              return textFingerprint(f.content) === cas ? f.seq : { ok: false, current: f.content }
            }
            // 本端最后见到的这版(seq = base)不是调用方的基线,或者不知道是什么 → 写前先拉一次(服务端不会替我们 409:
            // seq 是本端自己推进的)。稳态(上一发就是本实例自己写的)指纹对得上,零额外请求。base 0 = 服务端没有 = 无冲突。
            if (base > 0 && knownFp(target, base) !== cas) {
              const r = await recheck()
              if (r === 'vanished') { guard(); await recoverVanished(p, text, meaningful); return done() }
              if (typeof r !== 'number') return r
              base = r
            }
            for (let attempt = 0; ; attempt++) {
              try {
                guard()
                await putFile(target, text, base)
                return { ok: true }
              } catch (e) {
                // 409 = 预读之后别处抢先写了:内容变了就拒写(绝不强写);内容恰好还是基线(别处写了同样的字)→ 按新 seq 重试。
                if (!isConflict409(e, base === 0 ? 'EXISTS' : 'CONFLICT')) throw e // VAULT_MOVED:putFile 已换路由重发过,照抛(调用方保留草稿)
                const r = await recheck()
                if (r === 'vanished') { guard(); await recoverVanished(p, text, meaningful); return done() }
                if (typeof r !== 'number') return r
                if (attempt >= 2) throw e // seq 一直在跳、内容却一直是基线:按写失败交给渲染层退避,不空转
                base = r
              }
            }
          })
        }
        await underTarget(held, target, async () => {
        try {
          guard()
          await putFile(target, text, base)
        } catch (e) {
          // 409 = 预读 seq 后被别人抢先写了。纯文本没有 drawing 那种元素级可合并结构,
          // 所以按桌面语义(本地原子写,后写胜)拉最新 seq 重写一次 —— 不能就这么抛给插件调用方,
          // 那等于用户这次修改静默消失(插件未必展示错误、更未必重试)。
          if (!isConflict409(e, base === 0 ? 'EXISTS' : 'CONFLICT')) throw e // VAULT_MOVED 不是「被抢先写了」:绝不 force 重写,照抛
          let f: FileDto
          try {
            f = await getFile(target) // 顺带对齐 noteSeq
          } catch (e2) {
            if (is404(e2)) { guard(); await recoverVanished(p, text, meaningful); return } // 基线在、文件没了 = 别处删掉
            throw e2
          }
          guard()
          await putFile(target, text, f.seq, true)
        }
        })
      })
    },

    // ---- 笔记视图(Bases) -------------------------------------------------------
    listPageProps: async (folder): Promise<PageProps[]> => {
      await ensureVault()
      const w = toWire(folder)
      const rows = viewItems(await http.get<PagePropsDto[]>(`${vbase(w.v)}/page-props`, { folder: w.p }))
      return rows.map((r) => ({ path: r.path, title: r.title, fm: parseFmObject(r.fmExtra || '') }))
    },

    // 页面 emoji 图标表:page-props 的全库形态(all=1)+ 渲染端抠 fm icon 键(桌面=索引供给,这里按需拉)。
    // refreshStructure 每次都调它 → 用 vault seq 做门:库没变(树缓存/SSE 同源)直接回上次结果,
    // 免掉结构事件风暴里的反复全库 payload。
    pageIcons: async () => {
      await ensureVault()
      const t = await fetchTree()
      if (iconsCache && iconsCache.seq === t.seq) return iconsCache.icons
      const rows = viewItems(await http.get<PagePropsDto[]>(`${vbase(vid())}/page-props`, { folder: toWire('').p, all: '1' }))
      const out: Record<string, string> = {}
      for (const r of rows) {
        const icon = parseFmObject(r.fmExtra || '').icon
        if (typeof icon === 'string' && icon) out[r.path] = icon
      }
      iconsCache = { seq: t.seq, icons: out }
      return out
    },

    // 外科式 frontmatter 写:客户端 RMW(GET raw → setFmExtraOnSource → PUT);409 换新基准重试一次。
    setPageFrontmatter: (pagePath, patch, strict = false) =>
      enqueue([pagePath], async () => {
        await ensureVault()
        const attempt = async (): Promise<'ok' | 'conflict'> => {
          let f: FileDto
          try {
            f = await getFile(pagePath)
          } catch (e) {
            if (!strict && is404(e)) return 'ok' // 普通调用保留笔记已删除时的静默跳过
            throw e
          }
          const next = setFmExtraOnSource(f.content, patch)
          if (next === f.content) return 'ok'
          try {
            await putFile(pagePath, next, f.seq)
            return 'ok'
          } catch (e) {
            if (isConflict409(e, 'CONFLICT')) return 'conflict'
            throw e
          }
        }
        if ((await attempt()) !== 'conflict') return
        if ((await attempt()) === 'conflict' && strict) {
          throw new Error('write-conflict')
        }
      }),

    // 同目录纯重命名(不落 v3、外来 .md 不被收编 —— move 是纯移动,服务端不重写内容)。
    renamePageFile: (oldPath, newBaseName, rememberOpened) => {
      let treeBefore: TreeDto | undefined
      return enqueue([oldPath, sanitizedSiblingPath(oldPath, newBaseName, translate('amxbridge.noteNameEmpty'))], async () => {
        await ensureVault()
        const newPath = sanitizedSiblingPath(oldPath, newBaseName, translate('amxbridge.noteNameEmpty'))
        if (newPath === oldPath) return oldPath
        treeBefore = await fetchTree()
        let moved: MoveResultDto
        try {
          moved = await moveFile(oldPath, newPath)
        } catch (e) {
          if (isConflict409(e, 'EXISTS')) throw new Error(translate('amxbridge.noteExists'))
          throw e
        }
        migrateSeq(oldPath, newPath, moved.seq)
        applyFileMoveTree(oldPath, moved, newPath)
        return newPath
      }).then(async (newPath) => {
        // 队列任务之外调用:任务占着 [oldPath, newPath],里面 writeTextFile(newPath) 会自锁(见 propagateRenames)。
        if (rememberOpened) rememberPage(newPath)
        if (newPath !== oldPath && treeBefore) await propagateRenames({ [oldPath]: newPath }, treeBefore.pages.filter(visiblePage), undefined, treeBefore)
        return newPath
      })
    },

    renameAttachmentFile: async (oldPath, name) => {
      const newPath = attachmentRenamePath(oldPath, name)
      if (!newPath) throw new Error(translate('entryRename.invalidAttachmentName'))
      if (newPath === oldPath) return { newPath }
      const treeBefore = await enqueue([oldPath, newPath], async () => {
        await ensureVault()
        const tree = await fetchTree()
        if (!tree.files.some(f => f.path === oldPath)) throw new Error(translate('amxbridge.fileMissing'))
        try {
          const moved = await moveFile(oldPath, newPath)
          migrateSeq(oldPath, newPath, moved.seq)
          applyFileMoveTree(oldPath, moved, newPath)
        } catch (e) {
          if (isConflict409(e, 'EXISTS')) throw new Error(translate('amxbridge.fileExists'))
          throw e
        }
        return tree
      })
      try {
        await propagateRenames({ [oldPath]: newPath }, treeBefore.pages.filter(visiblePage), undefined, treeBefore)
      } catch (err) {
        return { newPath, rewriteError: err instanceof Error ? err.message : String(err) }
      }
      return { newPath }
    },
    renameDbFile: async (oldPath, newBaseName) => {
      const oldRel = oldPath.replace(/\\/g, '/')
      const base = newBaseName.trim().replace(/[\\/]/g, '').replace(/\.db$/i, '')
      if (!base) throw new Error(translate('amxbridge.nameEmpty'))
      const newPath = joinRel(dirnamePosix(oldRel), `${base}.db`)
      if (newPath === oldRel) return { newPath, rewrittenPages: [] }
      const names = dbRenameBareNames(oldRel, newPath)
      const before = await enqueue([oldRel, newPath], async () => {
        const snapshot = dbRefSnapshot(await fetchTree(), names, oldRel)
        let moved: MoveResultDto
        try {
          moved = await moveFile(oldRel, newPath)
        } catch (e) {
          if (isConflict409(e, 'EXISTS')) throw new Error(translate('amxbridge.fileExists'))
          throw e
        }
        migrateSeq(oldRel, newPath, moved.seq)
        applyFileMoveTree(oldRel, moved, newPath)
        return snapshot
      })
      // The move has committed. Even if a later read fails, consumers must follow the new path.
      let pages = before.pages
      try {
        const after = dbRefSnapshot(await patient(() => fetchTree()), names, newPath)
        pages = after.pages
        const known = await refCandidates({ [oldRel]: newPath })
        if (known) {
          try {
            // The wiki index uses literal basenames. Path embeds can also spell them with % escapes.
            const escaped = await patient(() => http.post<{ paths: string[] }>(`${vbase(vid())}/replace-candidates`, { query: '%' }))
            const hits = new Set([...known.keys(), ...viewPaths(escaped.paths)])
            pages = pages.filter((p) => hits.has(p))
          } catch { /* older server: use the full visible page list */ }
        }
        const plan = { oldRel, newRel: newPath, before, after }
        await rewriteRelatedTables(before.files, p => p === oldRel ? newPath : p, { path: newPath, title: base })
        const result = await rewriteExistingFiles(rewriteIO(known), pages, p => rewriteCloudDbPage(p, plan))
        const rewrittenPages = result.rewritten
        for (const p of rewrittenPages) fireExternal(p)
        toastRenameRewriteFailed(result.failed.map(f => f.path))
        return { newPath, rewrittenPages }
      } catch {
        notify(translate('amxbridge.dbRenameIncomplete', { path: newPath }), true)
        return { newPath, rewrittenPages: [] }
      }
    },
  })
}

/** 同目录改名的路径清洗(镜像 electron ipc.ts:剥路径分隔符、去 .md 后缀、空名报错)。 */
function sanitizedSiblingPath(oldPath: string, newName: string, emptyError: string): string {
  const dir = dirnamePosix(oldPath)
  let base = newName.trim().replace(/[\\/]/g, '')
  if (!base) throw new Error(emptyError)
  if (base.toLowerCase().endsWith('.md')) base = base.slice(0, -3)
  return dir ? `${dir}/${base}.md` : `${base}.md`
}
