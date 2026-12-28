import { createHostPreload } from '../pluginHostPreload'
import { ONLINE_LANDING_IPC as LANDING } from '@amadeus-shared/onlineLanding'
// The only bridge between the sandboxed renderer and the main process.
// Exposes a minimal, typed `window.amadeusLocal` surface — no raw ipcRenderer, no Node.
// 渲染层的 window.amadeus 是 frontend amadeus/bridgeShell.ts 装的转发壳,转发到这里(智库同步第 3 步 U3a):
// contextBridge 暴露的键能不能改写不赌,所以本机桥换了名字,壳自己占 window.amadeus。

import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { IPC, type AmadeusApi } from '@amadeus-shared/ipc'
import { VAULT_CREATE_IPC, type VaultFolderRequest, type VaultFolderStatus } from '@amadeus-shared/vaultCreate'
import { ASSET_SCHEME } from '@amadeus-shared/assets'
import { SYNC_IPC } from './sync/ipcKeys'
import { ACTIVE_VAULT_IPC } from './activeVaultKeys'
import { cloudPresent } from '../cloudPresent'

export const hostPreload = createHostPreload(ipcRenderer)

const subscribe = <T>(channel: string, cb: (payload: T) => void): (() => void) => {
  const listener = (_event: IpcRendererEvent, payload: T): void => cb(payload)
  ipcRenderer.on(channel, listener)
  return () => { ipcRenderer.removeListener(channel, listener) }
}

const floating = new URLSearchParams(globalThis.location.search).get('window') === 'floating'
async function folderInvoke<T>(request: VaultFolderRequest): Promise<T> {
  const id = globalThis.crypto.randomUUID()
  let status: VaultFolderStatus = await ipcRenderer.invoke(VAULT_CREATE_IPC.request, id, request)
  while (status.state === 'pending') {
    await new Promise((resolve) => setTimeout(resolve, 150))
    status = await ipcRenderer.invoke(VAULT_CREATE_IPC.status, id)
  }
  if (status.state === 'failed') throw new Error(status.error)
  return status.value as T
}

if (!floating) {
  ipcRenderer.on(VAULT_CREATE_IPC.relay, (_event, id: string) => {
    void ipcRenderer.invoke(VAULT_CREATE_IPC.accept, id).catch(() => {})
  })
}

const api: AmadeusApi = {
  openVault: () => ipcRenderer.invoke(IPC.openVault),
  restoreVault: (reuseActive?: boolean) => ipcRenderer.invoke(IPC.restoreVault, reuseActive),
  listVaults: () => ipcRenderer.invoke(IPC.listVaults),
  listVaultsForMenu: () => ipcRenderer.invoke(IPC.listVaultsForMenu),
  switchVault: (root, landing) => landing ? ipcRenderer.invoke(IPC.switchVault, root, landing) : ipcRenderer.invoke(IPC.switchVault, root),
  createVault: (name) => ipcRenderer.invoke(IPC.createVault, name),
  vaultCreate: (args) => folderInvoke({ kind: 'create', args }),
  vaultSyncActions: () => {
    const channels = cloudPresent()
    return { download: channels.has('vaultsync:downloadCheck') && channels.has('vaultsync:download'), create: channels.has('vaultsync:create'), unbind: channels.has('vaultsync:unbind') }
  },
  vaultDefaultParent: () => folderInvoke({ kind: 'parent' }),
  vaultEnsureDefaultParent: () => folderInvoke({ kind: 'ensureParent' }),
  vaultRollback: (operationId) => folderInvoke({ kind: 'rollback', operationId }),
  onlineLandingTrack: (download) => ipcRenderer.invoke(LANDING.track, download),
  onOnlineLandingTracked: (cb) => subscribe(LANDING.tracked, cb),
  onlineLandingMounted: (ref) => ipcRenderer.invoke(LANDING.mounted, ref),
  onlineLandingWait: (id) => ipcRenderer.invoke(LANDING.wait, id),
  holdLocalVaultForStop: (root) => ipcRenderer.invoke(LANDING.stop, root),
  onlineLandingSeal: (ref, options) => ipcRenderer.invoke(LANDING.seal, ref, options),
  onlineLandingRelease: (id) => ipcRenderer.invoke(LANDING.release, id),
  onlineLandingPrepared: (id, ok) => ipcRenderer.invoke(LANDING.prepared, id, ok),
  onOnlineLandingPrepare: (cb) => subscribe(LANDING.prepare, cb),
  onOnlineLandingReleased: (cb) => subscribe(LANDING.released, cb),
  vaultFileHashes: (root, paths) => ipcRenderer.invoke(VAULT_CREATE_IPC.hashes, root, paths),
  moveSyncVaultPin: (root, check) => folderInvoke({ kind: 'movePin', root, check }),
  forgetVault: (root) => ipcRenderer.invoke(IPC.forgetVault, root),
  revealVault: (root) => ipcRenderer.invoke(IPC.revealVault, root),
  pluginVaults: () => ipcRenderer.invoke(IPC.pluginVaults),
  // 在线库(智库同步第 3 步 H3):读写当前在线库、主窗收「在线打开」并报失败 / 报装好了转发壳
  activeVaultGet: (forRestore) => ipcRenderer.invoke(ACTIVE_VAULT_IPC.get, forRestore),
  activeVaultSet: (ref, requestId) => ipcRenderer.invoke(ACTIVE_VAULT_IPC.set, ref, requestId),
  onActiveVaultChanged: (cb) => subscribe(ACTIVE_VAULT_IPC.changed, cb),
  onOpenOnline: (cb) => subscribe(ACTIVE_VAULT_IPC.openOnline, cb),
  openOnlineResult: (r) => ipcRenderer.send(ACTIVE_VAULT_IPC.openOnlineResult, r),
  onlineCapable: () => ipcRenderer.send(ACTIVE_VAULT_IPC.onlineCapable),
  onlineOpened: (ref, version) => ipcRenderer.invoke(ACTIVE_VAULT_IPC.onlineOpened, ref, version),
  activeVaultMigrate: (forRestore?: true) => ipcRenderer.invoke(ACTIVE_VAULT_IPC.migrate, forRestore),
  switchLegacyMirror: () => ipcRenderer.invoke(IPC.switchLegacyMirror),
  calendarLegacyMirrorRoot: (accountId) => ipcRenderer.invoke(IPC.calendarLegacyMirrorRoot, accountId),
  listPages: () => ipcRenderer.invoke(IPC.listPages),
  listFiles: () => ipcRenderer.invoke(IPC.listFiles),
  loadPage: (pagePath) => ipcRenderer.invoke(IPC.loadPage, pagePath),
  readPage: (pagePath) => ipcRenderer.invoke(IPC.readPage, pagePath),
  newPage: (pagePath) => ipcRenderer.invoke(IPC.newPage, pagePath),
  savePage: (pagePath, manifest, contents) =>
    ipcRenderer.invoke(IPC.savePage, pagePath, manifest, contents),
  renamePage: (oldPath, newName, manifest, contents) =>
    ipcRenderer.invoke(IPC.renamePage, oldPath, newName, manifest, contents),
  reconcilePage: (pagePath, prevManifest, prevContents) =>
    ipcRenderer.invoke(IPC.reconcilePage, pagePath, prevManifest, prevContents),
  saveAsset: (pagePath, fileName, bytes) =>
    ipcRenderer.invoke(IPC.saveAsset, pagePath, fileName, bytes),
  saveVaultBytes: (filePath, bytes) => ipcRenderer.invoke(IPC.saveVaultBytes, filePath, bytes),
  readVaultBytes: (filePath) => ipcRenderer.invoke(IPC.readVaultBytes, filePath),
  statPath: (filePath) => ipcRenderer.invoke(IPC.statPath, filePath),
  docCommit: (filePath, bytes, options) => ipcRenderer.invoke(IPC.docCommit, filePath, bytes, options),
  docRead: (filePath) => ipcRenderer.invoke(IPC.docRead, filePath),
  docId: (filePath) => ipcRenderer.invoke(IPC.docId, filePath),
  docVersions: (filePath) => ipcRenderer.invoke(IPC.docVersions, filePath),
  docReadVersion: (filePath, versionId) => ipcRenderer.invoke(IPC.docReadVersion, filePath, versionId),
  exportExternalPdf: (p, name, bytes) => ipcRenderer.invoke(IPC.exportExternalPdf, p, name, bytes),
  readExternalPdf: (p, annotations) => ipcRenderer.invoke(IPC.readExternalPdf, p, annotations),
  readExternalOffice: (p) => ipcRenderer.invoke(IPC.readExternalOffice, p),
  openExternalWithSystem: (p) => ipcRenderer.invoke(IPC.openExternalWithSystem, p),
  openVaultFileWithSystem: (rel) => ipcRenderer.invoke(IPC.openVaultFileWithSystem, rel),
  writeExternalPdfAnnotations: (p, bytes, backup) => ipcRenderer.invoke(IPC.writeExternalPdfAnnotations, p, bytes, backup),
  saveAttachment: (pagePath, fileName, bytes, opts) =>
    ipcRenderer.invoke(IPC.saveAttachment, pagePath, fileName, bytes, opts),
  openAttachment: (pagePath, ref) => ipcRenderer.invoke(IPC.openAttachment, pagePath, ref),
  copyAttachment: (pagePath, ref, reference) => ipcRenderer.invoke(IPC.copyAttachment, pagePath, ref, reference),
  openVaultFile: (vaultRel) => ipcRenderer.invoke(IPC.openVaultFile, vaultRel),
  exportPdf: (defaultName) => ipcRenderer.invoke(IPC.exportPdf, defaultName),
  exportCsv: (defaultName, csv) => ipcRenderer.invoke(IPC.exportCsv, defaultName, csv),
  onExternalChange: (cb) => {
    const listener = (_event: IpcRendererEvent, pagePath: string): void => cb(pagePath)
    ipcRenderer.on(IPC.externalChange, listener)
    return () => {
      ipcRenderer.removeListener(IPC.externalChange, listener)
    }
  },
  search: (query) => ipcRenderer.invoke(IPC.search, query),
  noteReplaceCandidates: (query) => ipcRenderer.invoke(IPC.search, query, 'replace-candidates'),
  backlinks: (pagePath) => ipcRenderer.invoke(IPC.backlinks, pagePath),
  exclusiveAssets: (pagePath) => ipcRenderer.invoke(IPC.exclusiveAssets, pagePath),
  reindex: () => ipcRenderer.invoke(IPC.reindex),
  listTags: () => ipcRenderer.invoke(IPC.listTags),
  listMarks: () => ipcRenderer.invoke(IPC.listMarks),
  patchMark: (pagePath: string, raw: string, occ: number, next: string) => ipcRenderer.invoke(IPC.patchMark, pagePath, raw, occ, next),
  pagesByTag: (tag) => ipcRenderer.invoke(IPC.pagesByTag, tag),
  deletePage: (pagePath) => ipcRenderer.invoke(IPC.deletePage, pagePath),
  transferEntry: (request) => ipcRenderer.invoke(IPC.transferEntry, request),
  movePage: (pagePath, destFolder) => ipcRenderer.invoke(IPC.movePage, pagePath, destFolder),
  resolveEmbed: (target, sourcePath) => ipcRenderer.invoke(IPC.resolveEmbed, target, sourcePath),
  blockBacklinks: (target) => ipcRenderer.invoke(IPC.blockBacklinks, target),
  listFolders: () => ipcRenderer.invoke(IPC.listFolders),
  createFolder: (parentFolder, name) => ipcRenderer.invoke(IPC.createFolder, parentFolder, name),
  renameFolder: (folderPath, newName) => ipcRenderer.invoke(IPC.renameFolder, folderPath, newName),
  deleteFolder: (folderPath) => ipcRenderer.invoke(IPC.deleteFolder, folderPath),
  moveFolder: (folderPath, destFolder) => ipcRenderer.invoke(IPC.moveFolder, folderPath, destFolder),
  trashEntry: (rel) => ipcRenderer.invoke(IPC.trashEntry, rel),
  listTrash: () => ipcRenderer.invoke(IPC.listTrash),
  restoreTrash: (name) => ipcRenderer.invoke(IPC.restoreTrash, name),
  deleteTrashEntry: (name) => ipcRenderer.invoke(IPC.deleteTrashEntry, name),
  emptyTrash: () => ipcRenderer.invoke(IPC.emptyTrash),
  getTrashPolicy: () => ipcRenderer.invoke(IPC.trashPolicy),
  setTrashDays: (days) => ipcRenderer.invoke(IPC.setTrashDays, days),
  listPageHistory: (pagePath) => ipcRenderer.invoke(IPC.listPageHistory, pagePath),
  readPageHistory: (pagePath, id) => ipcRenderer.invoke(IPC.readPageHistory, pagePath, id),
  restorePageHistory: (pagePath, id, base) => ipcRenderer.invoke(IPC.restorePageHistory, pagePath, id, base),
  pageIcons: () => ipcRenderer.invoke(IPC.pageIcons),
  pageAliases: () => ipcRenderer.invoke(IPC.pageAliases),
  unresolvedLinks: () => ipcRenderer.invoke(IPC.unresolvedLinks),
  unlinkedMentions: (pagePath) => ipcRenderer.invoke(IPC.unlinkedMentions, pagePath),
  linkMention: (pagePath, hit, inner) => ipcRenderer.invoke(IPC.linkMention, pagePath, hit, inner),
  fetchLinkMeta: (url) => ipcRenderer.invoke(IPC.fetchLinkMeta, url),
  searchImages: (q) => ipcRenderer.invoke(IPC.searchImages, q),
  onStructureChange: (cb) => {
    const listener = (): void => cb()
    ipcRenderer.on(IPC.structureChange, listener)
    return () => {
      ipcRenderer.removeListener(IPC.structureChange, listener)
    }
  },
  broadcastPathGone: (event) => { void ipcRenderer.invoke(IPC.pathGone, event) },
  onPathGone: (cb) => {
    const listener = (_event: IpcRendererEvent, e: Parameters<typeof cb>[0]): void => cb(e)
    ipcRenderer.on(IPC.pathGone, listener)
    return () => {
      ipcRenderer.removeListener(IPC.pathGone, listener)
    }
  },
  onDbExternalChange: (cb) => {
    const listener = (_event: IpcRendererEvent, dbPath: string): void => cb(dbPath)
    ipcRenderer.on(IPC.dbChange, listener)
    return () => {
      ipcRenderer.removeListener(IPC.dbChange, listener)
    }
  },
  onFileExternalChange: (cb) => {
    const listener = (_event: IpcRendererEvent, filePath: string): void => cb(filePath)
    ipcRenderer.on(IPC.fileChange, listener)
    return () => {
      ipcRenderer.removeListener(IPC.fileChange, listener)
    }
  },
  readPluginData: hostPreload.data.readPluginData,
  peekPluginData: hostPreload.data.peekPluginData,
  pluginStorage: hostPreload.data.pluginStorage,
  // 地址同步拼(img / video 直接用),主进程资源协议按同一格式解:amadeus-asset://plugin-data/<id>/<逐段编码的路径>
  pluginStorageUrl: (pluginId, rootRel) => `${ASSET_SCHEME}://plugin-data/${encodeURIComponent(pluginId)}/${String(rootRel).split('/').map(encodeURIComponent).join('/')}`,
  writePluginData: hostPreload.data.writePluginData,
  listPlugins: () => ipcRenderer.invoke(IPC.listPlugins),
  inspectLocalPlugins: () => ipcRenderer.invoke(IPC.listPlugins, 'inspect'),
  pluginFileExtensions: () => ipcRenderer.invoke(IPC.pluginFileExtensions),
  onPluginFileExtensionsChanged: (cb) => subscribe(IPC.pluginFileExtensionsChanged, cb),
  openPluginsFolder: (dir) => ipcRenderer.invoke(IPC.openPluginsFolder, dir),
  scaffoldSamplePlugin: () => ipcRenderer.invoke(IPC.scaffoldPlugin),
  uninstallPlugin: (id, opts) => ipcRenderer.invoke(IPC.uninstallPlugin, id, opts),
  trashRestore: (id) => ipcRenderer.invoke(IPC.trashRestore, id),
  bundleAgentOwned: (pluginId, slug) => ipcRenderer.invoke(IPC.bundleAgentOwned, pluginId, slug),
  pluginNetRequest: (pluginId, url, init) => ipcRenderer.invoke(IPC.pluginNetRequest, pluginId, url, init),
  pluginNetDownload: (id, pluginId, url, path, init, onProgress) => {
    const off = onProgress && subscribe<{ id: string; bytes: number; total: number | null }>(IPC.pluginNetDownloadProgress, (p) => { if (p.id === id) onProgress({ bytes: p.bytes, total: p.total }) })
    return ipcRenderer.invoke(IPC.pluginNetDownload, id, pluginId, url, path, init).finally(() => off?.())
  },
  pluginNetDownloadCancel: (id, vaultSwitch) => ipcRenderer.invoke(IPC.pluginNetDownloadCancel, id, vaultSwitch === true),
  pluginSecrets: (op, pluginId, key, value) => ipcRenderer.invoke(IPC.pluginSecrets, op, pluginId, key, value),
  revealInFileManager: (targetPath) => ipcRenderer.invoke(IPC.revealInFileManager, targetPath),
  readDatabase: (pagePath, ref) => ipcRenderer.invoke(IPC.dbRead, pagePath, ref),
  writeDatabase: (dbPath, data) => ipcRenderer.invoke(IPC.dbWrite, dbPath, data),
  writeDatabaseCas: (dbPath, data, baseVersion, opts) => ipcRenderer.invoke(IPC.dbWriteCas, dbPath, data, baseVersion, opts),
  findDatabaseByTableId: (tableId, hintPath) => ipcRenderer.invoke(IPC.dbFindByTableId, tableId, hintPath),
  readDrawing: (pagePath, ref) => ipcRenderer.invoke(IPC.drawingRead, pagePath, ref),
  writeDrawing: (drawingPath, source, base) => ipcRenderer.invoke(IPC.drawingWrite, drawingPath, source, base),
  readTextFile: (filePath) => ipcRenderer.invoke(IPC.readTextFile, filePath),
  writeTextFile: (filePath, text, opts) => ipcRenderer.invoke(IPC.writeTextFile, filePath, text, opts),
  scopedTextWrites: true,
  migrateWorkFolder: (request) => ipcRenderer.invoke(IPC.migrateWorkFolder, request),
  listPageProps: (folder) => ipcRenderer.invoke(IPC.listPageProps, folder),
  setPageFrontmatter: (pagePath, patch, strict) => ipcRenderer.invoke(IPC.setPageFrontmatter, pagePath, patch, strict),
  renamePageFile: (oldPath, newBaseName, rememberOpened) => ipcRenderer.invoke(IPC.renamePageFile, oldPath, newBaseName, rememberOpened),
  renameAttachmentFile: (oldPath, name) => ipcRenderer.invoke(IPC.renameAttachmentFile, oldPath, name),
  renameDbFile: (oldPath, newBaseName) => ipcRenderer.invoke(IPC.renameDbFile, oldPath, newBaseName),
}

contextBridge.exposeInMainWorld('amadeusLocal', api)

// 云同步(桌面专属,不进三端共享的 AmadeusApi 契约;web/mobile 下为 undefined)。
// 0.4 起引擎与这 11 个通道住在内置包 Forsion Extend 的主进程半身:没装载(缺包 / 验签失败)通道就没人接 →
// 两个桥都不暴露,渲染层按 window.amadeusSync / amadeusCollab 是否存在自动隐藏云端笔记库 / 同步 / 分享(与 window.tangu 的云键同一套口径)。
const syncPresent = cloudPresent().has(SYNC_IPC.get)
const collabPresent = cloudPresent().has(SYNC_IPC.collabCall)
if (syncPresent) contextBridge.exposeInMainWorld('amadeusSync', {
  get: () => ipcRenderer.invoke(SYNC_IPC.get),
  // 全部旧引擎(含空闲的条目同步);老 Extend 不接 → 不暴露,状态源回落 get() + 事件
  ...(cloudPresent().has(SYNC_IPC.getAll) ? { getAll: () => ipcRenderer.invoke(SYNC_IPC.getAll) } : {}),
  setEnabled: (on: boolean) => ipcRenderer.invoke(SYNC_IPC.setEnabled, on),
  syncNow: () => ipcRenderer.invoke(SYNC_IPC.syncNow),
  confirmDeletions: () => ipcRenderer.invoke(SYNC_IPC.confirmDeletions),
  // 两边不一样、又没有同步记录的文件先放着,等用户选。旧 Extend 不接这个通道 → 不暴露,界面按缺位隐藏按钮
  ...(cloudPresent().has(SYNC_IPC.resolveHeld)
    ? { resolveHeld: (payload: unknown) => ipcRenderer.invoke(SYNC_IPC.resolveHeld, payload) }
    : {}),
  switchSide: (side: 'local' | 'cloud') => ipcRenderer.invoke(SYNC_IPC.switchSide, side),
  onStatus: (cb: (s: unknown) => void) => {
    const listener = (_e: IpcRendererEvent, s: unknown): void => cb(s)
    ipcRenderer.on(SYNC_IPC.status, listener)
    return () => {
      ipcRenderer.removeListener(SYNC_IPC.status, listener)
    }
  },
  // 按条目云同步(本地 vault 子集 ↔ 云端 <Vault名>/)
  entrySyncGet: () => ipcRenderer.invoke(SYNC_IPC.entryGet),
  otherSideCalDbs: () => ipcRenderer.invoke(SYNC_IPC.otherSideDbs),
  entrySyncEnable: (payload: unknown) => ipcRenderer.invoke(SYNC_IPC.entryEnable, payload),
  entrySyncDisable: (p: string) => ipcRenderer.invoke(SYNC_IPC.entryDisable, p),
  entrySyncMark: (name: string, on: boolean) => ipcRenderer.invoke(SYNC_IPC.entryMark, name, on),
  entrySyncClosure: (rootRel: string, kind: 'page' | 'folder') => ipcRenderer.invoke(SYNC_IPC.entryClosure, rootRel, kind),
  onEntrySyncChange: (cb: () => void) => {
    const listener = (): void => cb()
    ipcRenderer.on(SYNC_IPC.entryChange, listener)
    return () => {
      ipcRenderer.removeListener(SYNC_IPC.entryChange, listener)
    }
  },
})

// 页面级共享/发布/presence(与 web 的 cloudCollab 同构;HTTP 在主进程,token 不下发)。
const collabCall = (fn: string, ...args: unknown[]): Promise<any> => ipcRenderer.invoke(SYNC_IPC.collabCall, fn, args)
if (collabPresent) contextBridge.exposeInMainWorld('amadeusCollab', {
  listVaults: () => collabCall('listVaults'),
  activeVaultId: () => collabCall('activeVaultId'),
  // 桌面无「切库」:共享内容在镜像的 与我共享/ 里,SharedWithMeSection 用 localPath 直开。
  switchVault: () => {},
  fileUrl: (vaultId: string, path: string) => `${linkBase}/?${new URLSearchParams({ vault: vaultId, note: path })}`,
  pageShare: (path: string) => collabCall('pageShare', path),
  createPageShare: (path: string, opts: unknown) => collabCall('createPageShare', path, opts),
  updatePageShare: (id: string, patch: unknown, vaultId?: string) => collabCall('updatePageShare', id, patch, vaultId),
  revokePageShare: (id: string) => collabCall('revokePageShare', id),
  setParticipantRole: (id: string, userId: string, role: string, vaultId?: string) => collabCall('setParticipantRole', id, userId, role, vaultId),
  removeParticipant: (id: string, userId: string, vaultId?: string) => collabCall('removeParticipant', id, userId, vaultId),
  relatedItems: (id: string) => collabCall('relatedItems', id),
  setShareItem: (id: string, path: string, included: boolean) => collabCall('setShareItem', id, path, included),
  sharedWithMe: () => collabCall('sharedWithMe'),
  leaveShare: (id: string, vaultId?: string) => collabCall('leaveShare', id, vaultId),
  // 下面三个地址是同步拼的,用这份缓存;启动以后才登录、换了服务器时靠它重取
  linkBase: async () => (linkBase = String((await collabCall('linkBase')) ?? '')),
  inviteUrl: (token: string) => `${linkBase}/invite/${token}`,
  publishes: () => collabCall('publishes'),
  listAllShares: () => collabCall('listAllShares'),
  createPublish: (mode: string, path: string) => collabCall('createPublish', mode, path),
  revokePublish: (token: string) => collabCall('revokePublish', token),
  revokePublishIn: (vaultId: string, token: string) => collabCall('revokePublishIn', vaultId, token),
  revokePageShareIn: (vaultId: string, id: string) => collabCall('revokePageShareIn', vaultId, id),
  publishUrl: (token: string) => `${linkBase}/share/${token}`,
  viewPublishes: (path: string) => collabCall('viewPublishes', path),
  publishView: (path: string, viewId: string, guard?: string) => collabCall('publishView', path, viewId, guard),
  revokeViewPublish: (token: string, vaultId?: string) => collabCall('revokeViewPublish', token, vaultId),
  updateViewPublish: (token: string, patch: Record<string, unknown>, vaultId?: string) => collabCall('updateViewPublish', token, patch, vaultId),
  publishesOfView: (viewId: string) => collabCall('publishesOfView', viewId),
  pendingResponses: () => collabCall('pendingResponses'),
  setFormWriter: (writer: unknown) => collabCall('setFormWriter', writer),
  claimResponses: (target: unknown, device: string) => collabCall('claimResponses', target, device),
  readCloudTable: (target: unknown) => collabCall('readCloudTable', target),
  writeCloudTable: (target: unknown, content: string, base: unknown) => collabCall('writeCloudTable', target, content, base),
  ackResponses: (ids: string[]) => collabCall('ackResponses', ids),
  heartbeat: (page: string | null) => {
    void collabCall('heartbeat', page)
    if (!hbTimer) hbTimer = setInterval(() => void collabCall('heartbeat', page), 30_000)
    hbPage = page
  },
  stopHeartbeat: () => {
    if (hbTimer) { clearInterval(hbTimer); hbTimer = null }
  },
  onPresence: (cb: (list: unknown) => void) => {
    const listener = (_e: IpcRendererEvent, list: unknown): void => cb(list)
    ipcRenderer.on(SYNC_IPC.presence, listener)
    return () => {
      ipcRenderer.removeListener(SYNC_IPC.presence, listener)
    }
  },
  myUserId: () => cachedUserId,
})

// userId:preload 加载时一次性取(登录态变化重启 app 生效;sync 面同款语义)。linkBase 加载时先取一次,分享动作发请求前再取。
let linkBase = ''
let cachedUserId: string | null = null
let hbTimer: ReturnType<typeof setInterval> | null = null
let hbPage: string | null = null
void hbPage
if (collabPresent) {
  void collabCall('linkBase').then((b) => { linkBase = String(b ?? '') }).catch(() => {})
  void collabCall('myUserId').then((u) => { cachedUserId = (u as string | null) ?? null }).catch(() => {})
}
