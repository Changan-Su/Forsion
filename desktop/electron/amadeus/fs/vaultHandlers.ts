/** Filesystem-backed Amadeus operations shared by desktop IPC and standalone Unit RPC.
 * Host integration (dialogs, cloud identity, transport authentication) belongs to callers.
 */
import { promises as fs } from 'node:fs'
import { transferEntry } from './entryTransfer'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { IPC, type DbFindResult, type DbReadResult, type DbWriteCasResult, type DrawingReadResult, type PageProps, type TextWriteOptions } from '@amadeus-shared/ipc'
import { renameDbMetadata } from '@amadeus-shared/db/renameMetadata'
import { dbFileSchema, parseDb, serializeDb } from '@amadeus-shared/db/schema'
import { dbRenameBareNames, rewriteDbRefs, snapshotDbRefs } from '@amadeus-shared/db/rewriteDbRefs'
import { fileRenameTargets, markdownAttachmentTarget } from '@amadeus-shared/fileRenameTargets'
import { attachmentRenamePath } from '@amadeus-shared/attachmentRenamePath'
import { rewriteNoteRefs } from '@amadeus-shared/rewriteNoteRefs'
import { rebaseFileRefs } from '@amadeus-shared/assets'
import { createStructureQueue, movedUnder, STRUCTURE_OPS } from '@amadeus-shared/propagateNoteRenames'
import { parseFmObject, setFmExtraOnSource } from '@amadeus-shared/db/pageFrontmatter'
import { extractFrontmatterExtra } from '@amadeus-shared/compiler/split'
import { loadPage, newPage, pageFileName, savePage, type PageManifest } from '@amadeus-shared/compiler'
import { findMarkLine } from '@amadeus-shared/mdMarks'
import { linkMentionInText } from '@amadeus-shared/linkIndex'
import type { VaultManager } from './vaultManager'
import type { VaultIndex } from './vaultIndex'
import { withDbLock } from './dbLock'
import { withTextWriteLock } from './textWriteLock'
export { withTextWriteLock } from './textWriteLock'
import { writeVaultText } from './pageWrite'
import { registerPageHistoryHandlers, type PageHistory } from './pageHistory'
import { registerDocHandlers } from './docCommit'
import type { DocStore } from './docStore'
import { checkStrictTextWrite, textFingerprint } from '@amadeus-shared/writeConflict'
import { vaultRel } from './vaultRel'
import { pluginTakeoverSuffix } from '@amadeus-shared/builtinTypes'
import { migrateWorkFolder } from './workFolderMigration'
import type { WorkFolderMigration } from '@amadeus-shared/ipc'
import type { StructureEvent } from './watcher'

const nowIso = (): string => new Date().toISOString()
function dbVersion(text: string): string {
  return createHash('sha1').update(text).digest('hex').slice(0, 16)
}
/** The table a `db:write-cas` is bound to (4th argument `{ table }`), or null for an ordinary CAS. The queueing wrapper
 *  and the handler read it through this one function, so they can never disagree about which writes are bound. */
const boundTable = (opts: unknown): string | null => {
  const table = (opts as { table?: unknown } | null | undefined)?.table
  return typeof table === 'string' && table ? table : null
}

/** Unit 设备页(unitWeb /vault/*)拿到的本地 vault 面:同一套 handler,HTTP RPC 起源。 */
export interface VaultFace {
  /** origin = 远端客户端自报的 clientId(回声按 origin 判,不按路径时间窗——Codex P1)。 */
  call: (channel: string, args: unknown[], origin?: string | null) => Promise<unknown>
  onEvent: (cb: (channel: string, payload: unknown, origin: string | null) => void) => () => void
  assetAbs: (page: string | null, ref: string) => Promise<string | null>
  absPath: (rel: string) => string
  /** 当前 vault 根(远程 asset 面做 realpath 边界校验用);无库 = null。 */
  root: () => string | null
}

/** 写通道 → 回灌事件。isPagePath = VaultManager.isPagePath(笔记判据,插件文件类型 / 画板不算),
 *  **必传**:两个派发口(ipc.ts 的 handle 与 vaultFace.call)漏传就是类型错,不会静默退回旧映射。 */
export const VAULT_WRITE_EVENTS: Record<string, (a: unknown[], isPagePath: (rel: string) => boolean) => [string, unknown?]> = {
  [IPC.savePage]: (a) => [IPC.externalChange, a[0]],
  [IPC.setPageFrontmatter]: (a) => [IPC.externalChange, a[0]],
  // v4 笔记唯一的落盘通道就是它,而开着的 UnifiedPage 只听 externalChange:映射成 fileChange = 只进插件
  // watchFile,Unit 另一端写的改动本机编辑器永不回灌、下一击键整篇盖掉;反方向同理(评审 G1-04)。
  // 非笔记文件(按 isPagePath:插件片段、画板、插件自定义的 `.md` 文件类型)照旧 fileChange,进插件 watchFile。
  // ⚠️ 这与 watcher 的分流**不一样**:watcher 对一切 .md(含 .excalidraw.md / 插件 .mindmap.md)都发 externalChange,
  //    只有非 .md 才发 fileChange;这里按笔记判据分,插件自定义 .md 类型走 fileChange。
  [IPC.writeTextFile]: (a, isPagePath) => [typeof a[0] === 'string' && isPagePath(a[0]) ? IPC.externalChange : IPC.fileChange, a[0]],
  [IPC.drawingWrite]: (a) => [IPC.externalChange, a[0]],
  [IPC.saveVaultBytes]: (a) => [IPC.fileChange, a[0]],
  [IPC.docCommit]: (a) => [IPC.fileChange, a[0]],
  [IPC.dbWrite]: (a) => [IPC.dbChange, a[0]],
  [IPC.dbWriteCas]: (a) => [IPC.dbChange, a[0]],
  [IPC.newPage]: () => [IPC.structureChange],
  [IPC.deletePage]: () => [IPC.structureChange],
  [IPC.transferEntry]: () => [IPC.structureChange],
  [IPC.movePage]: () => [IPC.structureChange],
  [IPC.renamePage]: () => [IPC.structureChange],
  [IPC.createFolder]: () => [IPC.structureChange],
  [IPC.renameFolder]: () => [IPC.structureChange],
  [IPC.deleteFolder]: () => [IPC.structureChange],
  [IPC.moveFolder]: () => [IPC.structureChange],
  [IPC.trashEntry]: () => [IPC.structureChange],
  [IPC.trashIfSame]: () => [IPC.structureChange],
  [IPC.restoreTrash]: () => [IPC.structureChange],
  [IPC.deleteTrashEntry]: () => [IPC.structureChange],
  [IPC.emptyTrash]: () => [IPC.structureChange],
  [IPC.renamePageFile]: () => [IPC.structureChange],
  [IPC.renameAttachmentFile]: () => [IPC.structureChange],
  [IPC.renameDbFile]: () => [IPC.structureChange],
  [IPC.restorePageHistory]: (a) => [IPC.externalChange, a[0]], // 版本历史恢复 = 一次笔记写(C-20)
  [IPC.saveAttachment]: () => [IPC.structureChange],
  [IPC.saveAsset]: () => [IPC.structureChange],
}

/** 比对交换写被拒(带 base 的 writeTextFile / dbWriteCas 回 `{ ok:false }`)= 什么都没写:派发口据此**不发**
 *  VAULT_WRITE_EVENTS 映射的回灌事件 —— 发了就是叫别的编辑器 / 设备去重读一份没变过的盘面(收口 N-9)。
 *  三个派发口共用这一份判据:ipc.ts 的 handle 与 vaultFace.call、unit/localVault 的 call。 */
export function casRejected(channel: string, result: unknown): boolean {
  return (channel === IPC.drawingWrite || channel === IPC.dbWriteCas || channel === IPC.writeTextFile || channel === IPC.restorePageHistory || channel === IPC.docCommit) && (result as { ok?: unknown } | null | undefined)?.ok === false
}

export interface VaultHandlerDependencies {
  /** Optional host check, after acquiring the file lock and before committing a text write. */
  beforeTextCommit?: () => Promise<void>
  vault: VaultManager
  index: VaultIndex
  desktopTransfer?: boolean
  handle: (channel: string, fn: (event: unknown, ...args: any[]) => unknown) => void
  rememberPage: (page: string) => Promise<void>
  notifyAll: (channel: string, payload?: unknown) => void
  logActivity?: (action: 'file.save', data: { f: string }) => void
  logNoteEdit?: (page: string, before: string, after: string) => void
  /** 把一条回灌事件发给**除发起窗口以外**的本机窗口(G1-01 跨窗同篇)。origin = handler 收到的事件对象:
   *  渲染层 IPC 起源是真 IpcMainInvokeEvent(带 sender),Unit RPC 起源是 null(那条由 vaultFace.call 的
   *  VAULT_WRITE_EVENTS 映射负责,这里不插手)。缺省 = 不发(测试 / 无窗口宿主)。 */
  notifyPeers?: (origin: unknown, channel: string, payload?: unknown) => void
  /** 页面版本历史(评审 C-20,fs/pageHistory)。缺省 = 不留快照、不注册历史通道(Unit 独立宿主 / 测试)。 */
  pageHistory?: PageHistory
  /** Document ids and pre-write backups (fs/docStore). Absent = the conditional document write channels are not registered. */
  docStore?: DocStore
  /** Remember the watcher events caused by an operation that has already refreshed the index. */
  rememberStructureEcho?: (root: string, events: readonly StructureEvent[]) => void
  /** Remove a reserved watcher echo when the index refresh fails. */
  forgetStructureEcho?: (root: string, events: readonly StructureEvent[]) => void
}

export function registerVaultHandlers(deps: VaultHandlerDependencies) {
  const { vault, index, rememberPage: persistLastPage, notifyAll } = deps
  const serializeStructure = createStructureQueue()
  const structureChannels = new Set<string>([...STRUCTURE_OPS.map((name) => IPC[name]), IPC.trashIfSame, IPC.transferEntry])
  const handle: VaultHandlerDependencies['handle'] = (channel, fn) => {
    deps.handle(channel, (event, ...args) => {
      const invoke = () => fn(event, ...args)
      // A table-bound CAS and the lookup by table id run in the same library-wide queue as renames, moves, deletes and trash
      // operations: the identity check and the write then see one consistent tree (no write lands on a path being renamed).
      // An ordinary CAS stays out of the queue (a folder rename can hold it for seconds).
      if (structureChannels.has(channel) || (channel === IPC.writeTextFile && args[2]?.strictExisting) ||
          (channel === IPC.dbWriteCas && boundTable(args[3]) !== null) || channel === IPC.dbFindByTableId) {
        const root = vault.getRoot()
        return serializeStructure(async () => {
          if (vault.getRoot() !== root) throw new Error('Vault changed before queued operation')
          return invoke()
        })
      }
      return invoke()
    })
  }
  // The file operation has already committed when most callers remember its
  // location. A device preference failure must not masquerade as a failed move
  // and make the renderer resume writing the now-missing source path.
  const rememberPage = async (page: string): Promise<void> => {
    try { await persistLastPage(page) }
    catch (error) { console.warn('[amadeus] rememberPage failed; file operation is committed', page, error) }
  }
  const refreshStructure = async (events: readonly StructureEvent[], fallback: () => Promise<void> = () => index.build()): Promise<void> => {
    if (!deps.rememberStructureEcho) return fallback()
    const root = vault.getRoot()
    if (root) deps.rememberStructureEcho?.(root, events)
    try {
      await index.build()
    } catch (error) {
      if (root) deps.forgetStructureEcho?.(root, events)
      throw error
    }
  }
  const fileMoveEvents = (oldPath: string, newPath: string): StructureEvent[] => [
    { path: oldPath.replace(/\\/g, '/'), kind: 'unlink' },
    { path: newPath.replace(/\\/g, '/'), kind: 'add' },
  ]
  const folderMoveEvents = (oldPath: string, newPath: string, pages: readonly string[] = [], files: readonly string[] = []): StructureEvent[] => {
    const oldPrefix = `${oldPath.replace(/\\/g, '/').replace(/\/+$/, '')}/`
    const newPrefix = `${newPath.replace(/\\/g, '/').replace(/\/+$/, '')}/`
    const events: StructureEvent[] = [
      { path: oldPath.replace(/\\/g, '/'), kind: 'unlinkDir' },
      { path: newPath.replace(/\\/g, '/'), kind: 'addDir' },
    ]
    for (const p of [...pages, ...files]) {
      const rel = p.replace(/\\/g, '/')
      if (!rel.startsWith(oldPrefix)) continue
      events.push({ path: rel, kind: 'unlink' }, { path: `${newPrefix}${rel.slice(oldPrefix.length)}`, kind: 'add' })
    }
    return events
  }
  const transferEvents = (mode: 'copy' | 'cut', pairs: Record<string, string>, folder: readonly [string, string] | undefined, pages: readonly string[], files: readonly string[]): StructureEvent[] => {
    const mapped = new Map(Object.entries(pairs).map(([from, to]) => [from.replace(/\\/g, '/'), to.replace(/\\/g, '/')]))
    const subtree = folder && [folder[0].replace(/\\/g, '/'), folder[1].replace(/\\/g, '/')] as const
    const movePath = (raw: string): string => {
      const rel = raw.replace(/\\/g, '/')
      if (mapped.has(rel)) return mapped.get(rel)!
      if (subtree && (rel === subtree[0] || rel.startsWith(`${subtree[0]}/`))) return `${subtree[1]}${rel.slice(subtree[0].length)}`
      return rel
    }
    const events: StructureEvent[] = []
    const seen = new Set<string>()
    const addFile = (raw: string): void => {
      const from = raw.replace(/\\/g, '/'), to = movePath(from)
      if (from === to) return
      const sourceKey = `unlink\0${from}`
      if (mode === 'cut' && !seen.has(sourceKey)) { events.push({ path: from, kind: 'unlink' }); seen.add(sourceKey) }
      const targetKey = `add\0${to}`
      if (!seen.has(targetKey)) { events.push({ path: to, kind: 'add' }); seen.add(targetKey) }
    }
    for (const p of [...pages, ...files]) addFile(p)
    if (subtree) {
      const oldKey = `unlinkDir\0${subtree[0]}`, newKey = `addDir\0${subtree[1]}`
      if (mode === 'cut' && !seen.has(oldKey)) { events.push({ path: subtree[0], kind: 'unlinkDir' }); seen.add(oldKey) }
      if (!seen.has(newKey)) { events.push({ path: subtree[1], kind: 'addDir' }); seen.add(newKey) }
    }
    return events
  }
  const logActivity = deps.logActivity ?? (() => {})
  const logNoteEdit = deps.logNoteEdit ?? (() => {})
  /** 按 vault 相对路径拿同篇写锁(键 = 绝对路径,各种写法归一)。越界 / 无库时 absPath 会抛:那就不上锁直接跑,
   *  fn 里照旧撞上同一个错误(或按原语义静默跳过)—— 行为与没加锁前逐字一致。 */
  const withPathLock = <T>(rel: string, fn: () => Promise<T>): Promise<T> => {
    let key: string
    try { key = vault.absPath(rel) } catch { return fn() }
    return withTextWriteLock(key, fn)
  }
  /** 写原文件只走一条通道(2026-12-19,文档插件第 2 期规矩 1):一份 .docx / .xlsx / .pptx 一旦有了文档身份(有插件经
   *  readVersioned / commitBytes / documentId 认领过它),盲写通道(writeBytes / writeFile)就不许再覆盖它 —— 不然旧插件或
   *  陈旧的保存能把刚经条件提交写进去的那版无声盖掉。没被认领过的文件照旧(旧插件导出、覆盖自己的产物不受影响)。
   *  身份表读不出来 = 不知道,按拒绝处理。 */
  const refuseBlindDocWrite = async (rel: string): Promise<void> => {
    const store = deps.docStore, root = vault.getRoot()
    if (!store || !root || !pluginTakeoverSuffix(rel)) return
    let rootRel: string
    try { rootRel = vaultRel(path.relative(root, vault.absPath(rel))) } catch { return } // escaping paths fail later as before
    if (!(await vault.pathExists(rootRel).catch(() => true))) return
    if ((await store.status(root, rootRel)) === 'live') throw new Error('This document is written through commitBytes only')
  }
  /** 同时持几条路径的写锁(Codex 复核返修 P0-3:改名 / 移动 / 删除要与同篇的 CAS 保存互斥)。按键排序后逐层嵌套取锁 ——
   *  所有多锁调用方都按同一顺序取,不会互等成死锁;单锁的保存只拿一把,也成不了环。不可重入:fn 里别再拿这几把。 */
  const withPathLocks = <T>(rels: string[], fn: () => Promise<T>): Promise<T> => {
    const files = rels.flatMap((r) => { try { return [vault.absPath(r)] } catch { return [] } })
    return withTextWriteLock(files, fn)
  }
  handle(IPC.migrateWorkFolder, async (_e, request: WorkFolderMigration) => {
    const result = await migrateWorkFolder(vault, request, withPathLocks)
    if (vault.getRoot() === request.expectedRoot && result.status === 'complete') {
      try { await index.build(); notifyAll(IPC.structureChange) }
      catch (error) { console.warn('[migration] committed; index refresh failed', error) }
    }
    return result
  })
  handle(IPC.listPages, () => vault.listPages())
  handle(IPC.listFiles, () => vault.listFiles())

  handle(IPC.loadPage, async (_e, pagePath: string) => {
    // 打开会落盘(旧格式迁移 / 补号):与同篇的 CAS 保存、改名、移动互斥,别在它们中间重写 note.md。
    // io 在排队前取定:等锁期间切了库,这次打开仍只碰发起时那个库(Codex 评审 P1)。
    const root = vault.getRoot()
    const io = vault.pageIO(pagePath)
    const page = await withPathLock(pagePath, () => loadPage(io, pagePath, nowIso(), { createIfMissing: false }))
    if (vault.getRoot() === root) await rememberPage(pagePath) // 期间切了库:别把旧库的路径记成新库的「上次打开」
    return page
  })

  // 只读加载(悬停预览、模板读取、远程锁定期间的读):不写 lastPage,不当成「打开」;文件不存在直接报错;
  // persist:false —— 旧格式迁移与补号只在内存里做,一个字节都不写不删(读一眼不该改用户文件)。
  // 仪器:electron/amadeus/fs/readPageNoWrite.test.ts。
  handle(IPC.readPage, async (_e, pagePath: string) => {
    const io = vault.pageIO(pagePath)
    return loadPage(io, pagePath, nowIso(), { createIfMissing: false, persist: false })
  })

  handle(IPC.newPage, async (_e, pagePath: string) => {
    const page = await newPage(vault.pageIO(pagePath), pagePath, nowIso())
    await rememberPage(pagePath)
    await refreshStructure([{ path: pagePath, kind: 'add' }], () => index.update(pagePath))
    return page
  })

  handle(
    IPC.savePage,
    async (_e, pagePath: string, manifest: PageManifest, contents: Record<string, string>) =>
      withPathLock(pagePath, async () => {
        const io = vault.pageIO(pagePath)
        // 活动日志 note.edit:保存前后各读一次盘算行差(文件小,开销可忽略;失败不阻断保存)。
        const oldText = await io.readFile(pageFileName(pagePath)).catch(() => '')
        await savePage(io, pagePath, manifest, { contents })
        await index.update(pagePath)
        try {
          const newText = await io.readFile(pageFileName(pagePath))
          logNoteEdit(pagePath, String(oldText ?? ''), String(newText ?? ''))
        } catch { /* 装饰性数据 */ }
      }),
  )

  /** 改名/移动后的全库引用重写(renameDbFile 同款先例):快照「操作前」页面表,物理移动完成后
   *  逐页跑纯函数 rewriteNoteRefs,判定「解析目标变了」才动笔;改动页原子写 + 更索引 +
   *  externalChange 回灌(打开着的编辑器由既有回灌机制接住)。
   *  同一趟里把正文按相对路径写的图片 / 附件引用也照新位置重算(assets.rebaseFileRefs):挪单篇笔记时图片留在原处,
   *  引用不改就指向新文件夹下不存在的路径。`folder` = 挪 / 改名的是文件夹时的 `[旧, 新]`(夹里的附件跟着换了位置);
   *  夹里没有笔记(只装附件)也照样扫 —— 别的笔记里指向它的引用要跟着改;空文件夹不扫。
   *  仪器:electron/amadeus/ipc.moveFileRefs.test.ts。
   *  ponytail: 朴素全库读扫,与 backlinks 同一量级,个人 vault 规模足够。 */
  const propagateRenames = async (pairsIn: Record<string, string>, pagesBefore: string[], folder?: readonly [string, string], filesBefore?: string[], unchanged?: (p: string) => Promise<boolean>): Promise<void> => {
    const norm = (p: string): string => p.replace(/\\/g, '/')
    const pairs = new Map(Object.entries(pairsIn).map(([o, n]) => [norm(o), norm(n)]))
    if (!pairs.size && !(folder && (await fs.readdir(vault.absPath(folder[1])).catch(() => [])).length)) return
    if (pairs.size) void deps.pageHistory?.move(vault.getRoot(), pairsIn) // 版本历史跟着改名 / 移动走(C-20;五条改名路径都汇到这里)
    const backMap = new Map([...pairs].map(([o, n]) => [n, o]))
    const before = pagesBefore.map(norm).sort()
    const after = before.map((p) => pairs.get(p) ?? p).sort()
    const moved = folder ? movedUnder(folder) : filesBefore ? (p: string) => pairs.get(p) ?? p : null
    const fileTarget = filesBefore && moved ? fileRenameTargets(filesBefore, moved) : undefined
    const attachmentTarget = !folder && filesBefore ? markdownAttachmentTarget(filesBefore) : undefined
    for (const p of after) {
      const changed = await withPathLock(p, async () => {
        if (unchanged && !await unchanged(p)) return false
        let raw: string
        try {
          raw = await fs.readFile(vault.absPath(p), 'utf8')
        } catch {
          return false
        }
        const src = backMap.get(p) ?? p
        const links = rewriteNoteRefs(raw, src, p, { pairs, pagesBefore: before, pagesAfter: after, fileTarget, attachmentTarget })
        const next = await rebaseFileRefs(links, src, p, moved, (f) => vault.pathExists(f))
        if (next === raw) return false
        await vault.writeTextFile(p, next)
        await index.update(p)
        return true
      })
      if (changed) notifyAll(IPC.externalChange, p)
    }
  }

  /** 文件夹改名/移动 → 树下每一页一对 old→new(引用重写按页粒度进行)。 */
  const folderPairs = (pages: string[], oldFolder: string, newFolder: string): Record<string, string> => {
    const pre = `${oldFolder.replace(/\\/g, '/')}/`
    const out: Record<string, string> = {}
    for (const raw of pages) {
      const p = raw.replace(/\\/g, '/')
      if (p.startsWith(pre)) out[p] = `${newFolder.replace(/\\/g, '/')}/${p.slice(pre.length)}`
    }
    return out
  }

  handle(
    IPC.renamePage,
    async (
      _e,
      oldPath: string,
      newName: string,
      manifest: PageManifest,
      contents: Record<string, string>,
    ) => {
      // Same folder only; sanitize the name (no path separators / traversal).
      const dir = path.dirname(oldPath)
      let base = newName.trim().replace(/[\\/]/g, '')
      if (!base) throw new Error('页面名不能为空')
      if (base.toLowerCase().endsWith('.md')) base = base.slice(0, -3)
      const newPath = dir === '.' ? `${base}.md` : `${dir}/${base}.md`
      if (newPath === oldPath) {
        return { newPath: oldPath, page: await loadPage(vault.pageIO(oldPath), oldPath, nowIso()) }
      }
      if (await vault.pathExists(newPath)) throw new Error('目标页面已存在')
      // v3 is single-file: persist in-flight edits, then move the one .md.
      const pagesBefore = await vault.listPages() // 引用重写要的「操作前」快照,须在移动前取
      await withPathLock(oldPath, () => savePage(vault.pageIO(oldPath), oldPath, manifest, { contents }))
      await vault.moveEntry(oldPath, newPath)
      await refreshStructure(fileMoveEvents(oldPath, newPath), () => index.rename(oldPath, newPath))
      await rememberPage(newPath)
      await propagateRenames({ [oldPath]: newPath }, pagesBefore) // 先重写再 loadPage:自链接也进返回值
      const page = await loadPage(vault.pageIO(newPath), newPath, nowIso())
      return { newPath, page }
    },
  )

  handle(
    IPC.reconcilePage,
    async (_e, pagePath: string, _prevManifest: PageManifest, _prevContents: Record<string, string>) => {
      // v3 is single-file: an external edit just reloads (the .md is the single source).
      const page = await loadPage(vault.pageIO(pagePath), pagePath, nowIso(), { createIfMissing: false })
      await index.update(pagePath)
      return page
    },
  )

  handle(
    IPC.saveAsset,
    (_e, pagePath: string, fileName: string, bytes: Uint8Array) =>
      vault.writeAsset(pagePath, fileName, bytes),
  )

  handle(IPC.saveVaultBytes, async (_e, filePath: string, bytes: Uint8Array) => {
    const root = vault.getRoot()
    await withPathLock(filePath, async () => {
      if (vault.getRoot() !== root) throw new Error('Vault changed before byte write')
      await refuseBlindDocWrite(filePath)
      await vault.writeVaultBytes(filePath, bytes)
    })
    logActivity('file.save', { f: filePath })
  })

  handle(IPC.readVaultBytes, (_e, filePath: string) => vault.readVaultBytes(filePath))
  // ctx.app.stat(2026-11-16):无库 = null(同 readTextFile);越界 / 别的 IO 错照抛。只读,不进 VAULT_WRITE_EVENTS;
  // 也没进 Unit 远程白名单(unitWeb VAULT_RPC_ALLOW)—— 网页端连 Unit 时 ctx.app.stat 缺席。
  handle(IPC.statPath, (_e, filePath: string) => (vault.getRoot() ? vault.statEntry(filePath) : null))

  handle(
    IPC.saveAttachment,
    async (_e, pagePath: string, fileName: string, bytes: Uint8Array, opts: { mode: 'attachments' | 'same' | 'vault'; folder: string }) => {
      const r = await vault.writeAttachment(pagePath, fileName, bytes, opts)
      // 活动日志:附件/非 md 文件落盘;.db 跳过(renderer 已记 base.create,免重复)。
      if (!/\.db$/i.test(fileName || '')) logActivity('file.save', { f: fileName })
      return r
    },
  )

  // Database(.db JSON):read 按 ref 解析(与附件同一 basename 语义),write 按 read 返回的精确相对路径。
  handle(IPC.dbRead, async (_e, pagePath: string, ref: string): Promise<DbReadResult> => {
    const abs = await vault.resolveAttachment(pagePath, ref)
    if (!abs) return { status: 'missing' }
    const root = vault.getRoot()
    if (!root) return { status: 'missing' }
    const rel = vaultRel(path.relative(root, abs))
    let text: string
    try {
      text = await fs.readFile(abs, 'utf8')
    } catch {
      return { status: 'missing' }
    }
    const r = parseDb(text)
    return r.ok
      ? { status: 'ok', path: rel, data: r.data, version: dbVersion(text) }
      : { status: 'corrupt', path: rel, message: r.error }
  })

  /** DbFile.tableId is host-owned (a card's to-do target is bound to it): a full-file write whose payload has no tableId keeps
   *  the one the file on disk carries, so a writer rebuilding the table cannot make it look deleted. A payload that sets one
   *  keeps its own. cur = the file's current text ('' = none / unreadable: nothing to keep). */
  const keepTableId = (parsed: ReturnType<typeof dbFileSchema.parse>, cur: string): ReturnType<typeof dbFileSchema.parse> => {
    if (parsed.tableId !== undefined || !cur) return parsed
    let id: unknown
    try { id = (JSON.parse(cur) as { tableId?: unknown } | null)?.tableId } catch { return parsed }
    return typeof id === 'string' && id ? { ...parsed, tableId: id } : parsed
  }

  handle(IPC.dbWrite, async (_e, dbPath: string, data: unknown) => {
    const parsed = dbFileSchema.parse(data) // 防御性校验:坏数据拒写,绝不落半截文件
    // Unconditional write, no lock (as before): read the file only to keep its identity.
    const cur = parsed.tableId === undefined ? await fs.readFile(vault.absPath(dbPath), 'utf8').catch(() => '') : ''
    await vault.writeTextFile(dbPath, serializeDb(keepTableId(parsed, cur)))
  })

  // 比对交换写:baseVersion 与磁盘现状不符就**不写**,把最新 version 回给渲染端去重载+重放。
  // 目标是那条真实竞态 —— 渲染端 500ms 防抖握着旧快照落盘,把这期间引擎/自动化加的行整个抹掉
  // (反向亦然:引擎读改写覆盖用户刚敲的格子)。写本身仍走 vault 的原子 tmp+rename。
  //
  // 「读→比对→写」这三步**在本进程内**是原子的(单线程,中间没有 await 让给别的 handler),
  // 但引擎是另一个进程 —— 它完全可以插在比对与写之间。所以整段再裹一层跨进程锁,
  // 与引擎 `mutateDb` 用的是同一个锁文件(见 dbLock.ts 里的路径约定)。
  /** A .db file for an identity check. Only ENOENT is missing; any other read error, or text that is not a JSON object, is
   *  unreadable (could not tell), never "not there". tableId is read from the raw JSON, so a file the schema rejects still
   *  tells which table it is. */
  type DbOnDisk = { kind: 'missing' } | { kind: 'unreadable'; text?: string } | { kind: 'ok'; text: string; tableId: unknown }
  const readDbOnDisk = async (rel: string): Promise<DbOnDisk> => {
    let text: string
    try { text = await fs.readFile(vault.absPath(rel), 'utf8') }
    catch (err) { return (err as NodeJS.ErrnoException | null)?.code === 'ENOENT' ? { kind: 'missing' } : { kind: 'unreadable' } }
    let raw: unknown
    try { raw = JSON.parse(text) } catch { return { kind: 'unreadable', text } }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { kind: 'unreadable', text }
    return { kind: 'ok', text, tableId: Object.prototype.hasOwnProperty.call(raw, 'tableId') ? (raw as { tableId: unknown }).tableId : undefined }
  }

  /** CAS bound to a table identity (#1086 desktop to-do target). Runs inside the structure queue (see `handle`), then under the
   *  cross-process db lock: the file must exist at this exact path and carry this tableId (claim: or none yet), and only then
   *  is the version compared. Refusals never write and never create the file. */
  const boundDbWriteCas = async (dbPath: string, parsed: ReturnType<typeof dbFileSchema.parse>, baseVersion: string, table: string, claim: boolean): Promise<DbWriteCasResult> => {
    if (parsed.tableId !== table) return { ok: false, version: '', table: 'mismatch' }
    const abs = vault.absPath(dbPath)
    let entered = false
    try {
      return await withDbLock(abs, async (): Promise<DbWriteCasResult> => {
        entered = true
        const disk = await readDbOnDisk(dbPath)
        if (disk.kind === 'missing') return { ok: false, version: '', table: 'missing' }
        if (disk.kind === 'unreadable') return { ok: false, version: disk.text ? dbVersion(disk.text) : '', table: 'unreadable' }
        const curVersion = dbVersion(disk.text)
        if (claim ? disk.tableId !== undefined && disk.tableId !== table : disk.tableId !== table) return { ok: false, version: curVersion, table: 'mismatch' }
        if (curVersion !== baseVersion) return { ok: false, version: curVersion }
        const text = serializeDb(parsed)
        await vault.writeTextFile(dbPath, text)
        return { ok: true, version: dbVersion(text) }
      })
    } catch (e) {
      if (entered) throw e // failed inside the lock (the write itself): the caller cannot tell whether it landed
      // No lock: an ordinary conflict, nothing written (the caller re-reads, re-checks the identity and retries).
      console.warn('[amadeus] bound db:write-cas could not take the cross-process lock; treated as a conflict:', (e as Error)?.message)
      return { ok: false, version: '' }
    }
  }

  handle(IPC.dbWriteCas, async (_e, dbPath: string, data: unknown, baseVersion: string, opts?: unknown) => {
    const parsed = dbFileSchema.parse(data)
    const table = boundTable(opts)
    if (table !== null) return boundDbWriteCas(dbPath, parsed, baseVersion, table, (opts as { claim?: unknown }).claim === true)
    try {
      return await withDbLock(vault.absPath(dbPath), async () => {
        let cur = ''
        try { cur = Buffer.from(await vault.readVaultBytes(dbPath)).toString('utf8') } catch { cur = '' } // 文件不在=新建,视为无冲突
        const curVersion = cur ? dbVersion(cur) : ''
        if (cur && curVersion !== baseVersion) return { ok: false, version: curVersion }
        const text = serializeDb(keepTableId(parsed, cur)) // under the lock, against the text just compared
        await vault.writeTextFile(dbPath, text)
        return { ok: true, version: dbVersion(text) }
      })
    } catch (e) {
      // 拿不到锁(对方持锁超过 5s)= 当作一次冲突回给渲染端:它会重读磁盘、重放 pendingOps、再写。
      // 这正是既有的冲突通道,不必新开一条错误路径;**绝不能**因为锁没拿到就直接写下去。
      console.warn('[amadeus] db:write-cas 未能取得跨进程锁,按冲突处理:', (e as Error)?.message)
      let cur = ''
      try { cur = Buffer.from(await vault.readVaultBytes(dbPath)).toString('utf8') } catch { cur = '' }
      return { ok: false, version: cur ? dbVersion(cur) : '' }
    }
  })

  // Which table carries this tableId now (it follows renames and moves). Queued like the bound CAS, so it sees one tree.
  // "none" only when every .db in the vault was read and none carries it; any folder or file that could not be read = unknown.
  handle(IPC.dbFindByTableId, async (_e, tableId: unknown, hintPath?: unknown): Promise<DbFindResult> => {
    if (typeof tableId !== 'string' || !tableId || !vault.getRoot()) return { status: 'unknown' }
    let files: string[]
    try { files = (await vault.listFiles(true)).filter((f) => /\.db$/i.test(f)) } catch { return { status: 'unknown' } }
    const hits: string[] = []
    let unreadable = false
    for (const f of files) {
      const disk = await readDbOnDisk(f).catch((): DbOnDisk => ({ kind: 'unreadable' }))
      if (disk.kind !== 'ok') unreadable = true // listed a moment ago and gone now also counts: it may have moved elsewhere
      else if (disk.tableId === tableId) hits.push(f)
    }
    const hint = typeof hintPath === 'string' ? hintPath.replace(/\\/g, '/') : null
    if (hint && hits.includes(hint)) return { status: 'found', path: hint } // a copy carries the id too: the known path wins
    if (unreadable) return { status: 'unknown' }
    if (hits.length === 1) return { status: 'found', path: hits[0] }
    return hits.length ? { status: 'ambiguous' } : { status: 'none' }
  })

  // Excalidraw 画板(`.excalidraw.md`,Obsidian 插件同款格式;裸 `.excalidraw` 也认)。
  // 只搬字节:解析/序列化是纯函数,在渲染端与编辑器同侧(见 shared/amadeus/excalidraw)。
  handle(IPC.drawingRead, async (_e, pagePath: string, ref: string): Promise<DrawingReadResult> => {
    // Obsidian 链接省略 .md:`![[Foo.excalidraw]]` 实指 `Foo.excalidraw.md` → 原样先试,落空再补 .md。
    const abs =
      (await vault.resolveAttachment(pagePath, ref)) ?? (await vault.resolveAttachment(pagePath, `${ref}.md`))
    const root = vault.getRoot()
    if (!abs || !root) return { status: 'missing' }
    try {
      return { status: 'ok', path: vaultRel(path.relative(root, abs)), source: await fs.readFile(abs, 'utf8') }
    } catch {
      return { status: 'missing' }
    }
  })

  // 必须走 writeTextFile 而非 saveVaultBytes:后者不记自写账本,而 .excalidraw.md 命中 watcher 的
  // `.md` 分支 → 每次自动保存都会被当成外部改动回弹。
  handle(IPC.drawingWrite, (_e, drawingPath: string, source: string, base?: string) =>
    withPathLock(drawingPath, async () => {
      if (typeof base === 'string') {
        let current: string | null
        try { current = await fs.readFile(vault.absPath(drawingPath), 'utf8') }
        catch (error: any) { if (error?.code !== 'ENOENT') throw error; current = null }
        if (current === null || textFingerprint(current) !== base) return { ok: false, current }
      }
      await vault.writeTextFile(drawingPath, source)
      return { ok: true }
    }))

  // 通用 vault 文本读写(插件文件类型:ctx.app.readFile/writeFile)。读越界即 null;
  // 写同 drawingWrite 走 writeTextFile(记自写账本,插件保存不被 watcher 当外部改动回弹)。
  handle(IPC.readTextFile, async (_e, filePath: string): Promise<string | null> => {
    if (!vault.getRoot()) return null
    try {
      return await fs.readFile(vault.absPath(filePath), 'utf8')
    } catch {
      return null
    }
  })
  handle(IPC.writeTextFile, async (e, filePath: string, text: string, opts?: TextWriteOptions) => {
    const base = typeof opts?.base === 'string' ? opts.base : null
    return withPathLock(filePath, async () => {
      const expectedRoot = typeof opts?.expectedRoot === 'string' ? opts.expectedRoot : null
      const checkRoot = (): void => { if (expectedRoot !== null && vault.getRoot() !== expectedRoot) throw new Error('Vault changed before text save') }
      checkRoot()
      await refuseBlindDocWrite(filePath)
      if (opts?.strictExisting) checkStrictTextWrite(opts, vault.getRoot())
      if (opts?.create === true) {
        // 仅新建(Codex 复核返修 P1-1,优先于 base):`wx` 独占创建,已存在 → 不写,交回现文(调用方据此打开它 / 换下一个名字);
        // 现文读不出来 → current:null,调用方按「没建成」提示,绝不当成已存在。
        try {
          if (deps.beforeTextCommit) { await deps.beforeTextCommit(); checkRoot() }
          await vault.createTextFile(filePath, text)
          checkRoot()
        } catch (err) {
          if ((err as NodeJS.ErrnoException | null)?.code !== 'EEXIST') throw err
          return { ok: false as const, current: await fs.readFile(vault.absPath(filePath), 'utf8').catch(() => null) }
        }
        if ((expectedRoot === null || vault.getRoot() === expectedRoot) && vault.isPagePath(filePath)) {
          await refreshStructure([{ path: filePath, kind: 'add' }], () => index.update(filePath))
        }
        if (e != null && vault.isPagePath(filePath)) deps.notifyPeers?.(e, IPC.externalChange, filePath)
        return { ok: true as const }
      }
      if (base != null) {
        // 比对交换写(G1-01):盘上已不是调用方的基线 → 不写,把现文交回去(回灌 / 冲突副本由渲染层定)。
        // 文件不在(ENOENT)也拒写、current:null(Codex 复核 inst P0-2):base 是调用方**读到过的**那版的指纹 = 它以为文件在;
        // 此刻没了 = 写发出之后被别处删除 / 挪走,照写就把旧路径重建出来(幽灵文件)。渲染层据此另存副本并提示。
        // 真新建不带 base(冲突副本 / 改名后补写 / 插件文件都是这样),不受影响。
        // ⚠️ 只有 ENOENT 才算「不在」(Codex g3#4):文件读不了(EACCES / EIO / EISDIR…)而目录可写时,原子 rename
        //    照样盖得掉它 —— 基线没验证就丢了盘上版本。其余读错原样抛出:渲染层按写失败处理(提示 + 退避重试)。
        let cur: string
        try {
          cur = await fs.readFile(vault.absPath(filePath), 'utf8')
        } catch (err) {
          if ((err as NodeJS.ErrnoException | null)?.code !== 'ENOENT') throw err
          return { ok: false as const, current: null }
        }
        if (textFingerprint(cur) !== base) return { ok: false as const, current: cur }
        // 版本历史(C-20):手里的盘上旧文就是快照,不额外读盘;不等它(排队 + 出错只记日志,绝不拖慢保存)。
        if (cur !== text && vault.isPagePath(filePath)) void deps.pageHistory?.snapshot(vault.getRoot(), filePath, cur)
      }
      // ⚠️ 必须走 writeVaultText:这是 **v4/unified 笔记唯一的落盘通道**,只写盘不更索引的话
      //    图标/搜索/反链/tags 全部停在上次启动时的样子(见 pageWrite.ts 顶注)。
      if (deps.beforeTextCommit) await deps.beforeTextCommit()
      checkRoot()
      if (expectedRoot !== null) {
        // The vault resolves its absolute target synchronously before awaiting disk IO.
        await vault.writeTextFile(filePath, text)
        checkRoot()
        if (vault.getRoot() === expectedRoot && vault.isPagePath(filePath)) await index.update(filePath)
      } else await writeVaultText(vault, index, filePath, text)
      // 同篇开在别的窗口:自写账本把 watcher 的回声压掉了(整个进程一本账),不补这一声它们永远停在旧内容,
      // 下一次保存再把这次写的整篇盖掉。发起窗口不回发 —— 它自己的同窗实例由渲染层 lifecycle 通知。
      // Unit RPC 起源(e = null)不走这里:它的本机广播由 vaultFace.call 按 VAULT_WRITE_EVENTS 负责。
      if (e != null && vault.isPagePath(filePath)) deps.notifyPeers?.(e, IPC.externalChange, filePath)
      return base != null ? { ok: true as const } : undefined
    })
  })

  // 「笔记视图」(Bases):行 = 目标文件夹直属笔记,frontmatter 是唯一真源。
  handle(IPC.listPageProps, async (_e, folder: string): Promise<PageProps[]> => {
    if (!vault.getRoot()) return []
    const prefix = folder.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    const inFolder = (await vault.listPages()).filter((p) => {
      if (prefix === '') return !p.includes('/') // 整库:仅顶层笔记
      if (!p.startsWith(`${prefix}/`)) return false
      return !p.slice(prefix.length + 1).includes('/') // 仅直属子级,不递归子文件夹
    })
    const out: PageProps[] = []
    for (const p of inFolder) {
      let raw: string
      try {
        raw = await fs.readFile(vault.absPath(p), 'utf8')
      } catch {
        continue
      }
      out.push({ path: p, title: path.basename(p).replace(/\.md$/i, ''), fm: parseFmObject(extractFrontmatterExtra(raw)) })
    }
    return out
  })

  // 读改写整段在同篇路径锁内(Codex g3#2):锁外读到的旧全文会把编辑器刚 CAS 写入的新正文整篇盖回去。
  handle(IPC.setPageFrontmatter, (e, pagePath: string, patch: Record<string, unknown>, strict = false) =>
    withPathLock(pagePath, async () => {
      let raw: string
      try {
        raw = await fs.readFile(vault.absPath(pagePath), 'utf8')
      } catch (error) {
        if (strict) throw error
        return // 普通调用保留笔记已删除时的静默跳过
      }
      const next = setFmExtraOnSource(raw, patch)
      if (next === raw) return
      await vault.writeTextFile(pagePath, next) // 原子写 + 自写账本 → watcher 不回声
      await index.update(pagePath)
      // 评审 G1-05:自写账本把 watcher 的回声压掉了,别的窗口开着这篇的 v4 实例就停在旧 fm,下一次击键把刚改的属性
      // 整篇写回旧值。与 writeTextFile 同口径补发给发起窗口以外的窗口;发起窗口自己的实例由渲染层直接走实例的 fm
      // 写口(lifecycle.unifiedPatchFm),根本不走到这条外科写。
      if (e != null && vault.isPagePath(pagePath)) deps.notifyPeers?.(e, IPC.externalChange, pagePath)
    }))

  if (deps.docStore) registerDocHandlers({ vault, store: deps.docStore, handle, withPathLock })
  if (deps.pageHistory) registerPageHistoryHandlers({ vault, index, handle, withPathLock, notifyPeers: deps.notifyPeers, history: deps.pageHistory })

  handle(IPC.renamePageFile, async (_e, oldPath: string, newBaseName: string, rememberOpened?: boolean): Promise<string> => {
    const dir = path.dirname(oldPath)
    let base = newBaseName.trim().replace(/[\\/]/g, '')
    if (!base) throw new Error('笔记名不能为空')
    if (base.toLowerCase().endsWith('.md')) base = base.slice(0, -3)
    const newPath = dir === '.' ? `${base}.md` : `${dir}/${base}.md`
    if (newPath === oldPath) return oldPath
    const pagesBefore = await vault.listPages()
    const filesBefore = !pagesBefore.includes(oldPath) ? await vault.listFiles() : undefined
    // 物理改名持旧 / 新两条路径的写锁(Codex 复核返修 P0-3):与同篇的 CAS 保存互斥 —— 否则保存「读到基线 → 写」之间文件被挪走,
    // 原子写照样落到旧路径 = 旧名复活成一篇幽灵笔记。引用重写在锁外(它按页自己拿锁,新路径也在其中,锁不可重入)。
    await withPathLocks([oldPath, newPath], async () => {
      await vault.moveEntry(oldPath, newPath, '目标笔记已存在') // 纯移动:不落 v3,外来 .md 不被收编
      await refreshStructure(fileMoveEvents(oldPath, newPath), async () => {
        index.remove(oldPath)
        await index.update(newPath)
      })
    })
    if (rememberOpened) await rememberPage(newPath)
    await propagateRenames({ [oldPath]: newPath }, pagesBefore, undefined, filesBefore)
    return newPath
  })

  handle(IPC.renameAttachmentFile, async (_e, oldPath: string, name: string): Promise<{ newPath: string; rewriteError?: string }> => {
    const root = vault.getRoot()
    const newPath = attachmentRenamePath(oldPath, name)
    if (!newPath) throw new Error('Invalid attachment name')
    if (newPath === oldPath) return { newPath }
    const filesBefore = await vault.listFiles()
    if (!filesBefore.includes(oldPath)) throw new Error('Attachment no longer exists')
    const pagesBefore = await vault.listPages()
    await withPathLocks([oldPath, newPath], () => vault.moveEntry(oldPath, newPath, 'A file with that name already exists'))
    try {
      await propagateRenames({ [oldPath]: newPath }, pagesBefore, undefined, filesBefore)
    } catch (err) {
      // The move has committed. Open viewers must follow the new path even if reindexing a reference failed.
      return { newPath, rewriteError: err instanceof Error ? err.message : String(err) }
    } finally {
      if (!_e && root) notifyAll(IPC.pathGone, { from: oldPath, to: newPath, kind: 'file', root })
    }
    return { newPath }
  })

  handle(IPC.renameDbFile, async (_e, oldPath: string, newBaseName: string): Promise<{ newPath: string; rewrittenPages: string[] }> => {
    const norm = (s: string): string => s.replace(/\\/g, '/')
    const oldRel = norm(oldPath)
    let base = newBaseName.trim().replace(/[\\/]/g, '')
    if (base.toLowerCase().endsWith('.db')) base = base.slice(0, -3)
    if (!base) throw new Error('名称不能为空')
    const dir = path.dirname(oldRel)
    const newPath = dir === '.' ? `${base}.db` : `${dir}/${base}.db`
    if (newPath === oldRel) return { newPath, rewrittenPages: [] }
    if (await vault.pathExists(newPath)) throw new Error('目标文件已存在')
    // 引用重写按「每条引用改名前指向哪份」判(同名不同文件夹只改确实指向这份的):去向快照须在移动前取,
    // 同 propagateRenames 的 pagesBefore。裸名嵌入的去向只有 resolveAttachment 自己知道(遍历序),照问。
    const bareNames = dbRenameBareNames(oldRel, newPath)
    const refIo = {
      listFiles: () => vault.listFiles(),
      listPages: () => vault.listPages(),
      resolveBare: async (n: string): Promise<string | null> => {
        const abs = await vault.resolveAttachment('', n)
        return abs ? vaultRel(path.relative(vault.getRoot()!, abs)) : null
      },
    }
    const refsBefore = await snapshotDbRefs(bareNames, refIo, oldRel)
    await vault.moveEntry(oldRel, newPath)

    const moved = (ref: string) => ref === oldRel ? newPath : ref
    const readTable = async (file: string) => Buffer.from(await vault.readVaultBytes(file)).toString('utf8')
    // Re-read under the same lock as automation and CAS saves. A rename changes
    // only the title and relation paths, including a self-reference in the table.
    const patchTable = (file: string, title?: string) => withDbLock(vault.absPath(file), async () => {
      const raw = await readTable(file)
      const next = renameDbMetadata(raw, moved, title)
      if (next === raw) return false
      await vault.writeTextFile(file, next)
      return true
    })
    // The move already succeeded. A temporarily unreadable title must not block page rewrites.
    await patchTable(newPath, base).catch(e => console.warn('[amadeus] db title update failed', e))

    // 引用重写(纯函数 rewriteDbRefs,规则见其注释)。
    // ponytail: 朴素全库扫描,个人 vault 规模足够;[名](rel.db) 形式的 md 链接 v1 不重写。
    const plan = { oldRel, newRel: newPath, before: refsBefore, after: await snapshotDbRefs(bareNames, refIo, newPath) }
    const rewrittenPages: string[] = []
    for (const p of await vault.listPages()) {
      const pRel = norm(p)
      const changed = await withPathLock(p, async () => {
        let raw: string
        try { raw = await fs.readFile(vault.absPath(p), 'utf8') } catch { return false }
        const next = rewriteDbRefs(raw, pRel, plan)
        if (next === raw) return false
        await vault.writeTextFile(p, next)
        await index.update(p)
        return true
      })
      if (changed) {
        notifyAll(IPC.externalChange, p)
        rewrittenPages.push(p)
      }
    }

    // 关联表列(rowlink)的 refDb 存的是 vault 相对路径:别的 .db 指向本表的,一并迁移,
    // 否则改个名整列 chip 变「已失联」、lookup 全空(codex 抓的)。同一趟朴素全库扫描。
    for (const f of await vault.listFiles()) {
      const fRel = norm(f)
      if (!/\.db$/i.test(fRel) || fRel === newPath) continue
      let raw: string
      try { raw = await readTable(fRel) } catch { continue }
      // Do not acquire a cross-process lock for every unrelated table.
      if (renameDbMetadata(raw, moved) !== raw && await patchTable(fRel)) notifyAll(IPC.dbChange, fRel)
    }
    return { newPath, rewrittenPages }
  })

  handle(IPC.search, (_e, query: string, mode?: string) => mode === 'replace-candidates' ? index.noteReplaceCandidates(query) : index.search(query))
  handle(IPC.backlinks, (_e, pagePath: string) => index.backlinks(pagePath))
  handle(IPC.exclusiveAssets, (_e, pagePath: string) => index.exclusiveAssets(pagePath))
  handle(IPC.reindex, () => index.build())
  handle(IPC.listTags, () => index.listTags())
  handle(IPC.listMarks, () => index.marks())
  /** 改写一条 `@` 标记所在的整行(待办就地勾、日历拖动改期)。
   *  定位**按内容**(raw + 同文行序号),不按行号 —— 行号是清洗文本的坐标系。找不到就返回 false,
   *  由渲染层退回「跳到笔记里改」;**绝不模糊匹配**,宁可改不动也不能改错行。
   *  写盘 → 更索引 → externalChange 广播,与 propagateRenames / renameDbFile 同一条既有路子。 */
  handle(IPC.patchMark, async (_e, pagePath: string, raw: string, occ: number, next: string) => {
    if (!vault.isPagePath(pagePath)) return false
    // 读改写在同篇路径锁内(Codex g3#2,同 setPageFrontmatter);广播放到锁外。
    const wrote = await withPathLock(pagePath, async (): Promise<boolean | null> => {
      let text: string
      try { text = await fs.readFile(vault.absPath(pagePath), 'utf8') } catch { return false }
      const at = findMarkLine(text, raw, occ)
      if (at < 0) return false
      const eol = text.includes('\r\n') ? '\r\n' : '\n'
      const lines = text.split(/\r?\n/)
      if (lines[at] === next) return null // 幂等:拖回原位不写盘、不惊动打开着的编辑器
      lines[at] = next
      await writeVaultText(vault, index, pagePath, lines.join(eol))
      return true
    })
    if (wrote === false) return false
    if (wrote) notifyAll(IPC.externalChange, pagePath)
    return true
  })
  handle(IPC.pagesByTag, (_e, tag: string) => index.pagesByTag(tag))

  handle(IPC.listFolders, () => vault.listFolders())

  handle(IPC.resolveEmbed, (_e, target: string, sourcePath?: string) => {
    // The inline index already holds each block's content + owning note.
    // sourcePath(可选,评审 L-15):嵌入所在笔记 → 被嵌笔记就近解析;旧 preload / 远端 RPC 不带时照旧全库解析。
    const hit = index.resolveBlock(target, typeof sourcePath === 'string' && sourcePath ? sourcePath : undefined)
    return hit ? { owner: hit.path, content: hit.content, type: hit.type } : null
  })

  handle(IPC.blockBacklinks, (_e, target: string) => index.blockBacklinks(target))

  handle(IPC.deletePage, async (_e, pagePath: string) => {
    await withPathLock(pagePath, () => vault.removeEntry(pagePath)) // v3: a note is a single .md;锁同改名(P0-3)
    await refreshStructure([{ path: pagePath, kind: 'unlink' }], async () => { index.remove(pagePath) })
  })

  if (deps.desktopTransfer) handle(IPC.transferEntry, async (_e, request) => {
    let transferRefreshEvents: StructureEvent[] | null = null
    return transferEntry(vault, request, withPathLocks, async (pairs, pages, folder, files) => {
      await propagateRenames(pairs, pages, folder, files)
      transferRefreshEvents = transferEvents(request.mode, pairs, folder, pages, files)
    }, async () => {
      if (transferRefreshEvents) await refreshStructure(transferRefreshEvents)
      else await index.build()
    })
  })

  handle(IPC.movePage, async (_e, pagePath: string, destFolder: string) => {
    const t0 = Date.now()
    const fileName = pageFileName(pagePath)
    const dstRel = destFolder.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    const newPath = dstRel ? `${dstRel}/${fileName}` : fileName
    if (newPath === pagePath) return pagePath
    if (await vault.pathExists(newPath)) throw new Error('目标位置已存在同名文件')
    const pagesBefore = await vault.listPages()
    const filesBefore = !pagesBefore.includes(pagePath) ? await vault.listFiles() : undefined
    const tl = Date.now()
    await withPathLocks([pagePath, newPath], () => vault.moveEntry(pagePath, newPath)) // 锁同改名(P0-3)
    const t1 = Date.now()
    // 树里的附件(非 .md)也走本通道移动:不进索引(index.update 会把二进制按 utf8 读成巨串)、不记 lastPage。
    if (newPath.endsWith('.md')) {
      await refreshStructure(fileMoveEvents(pagePath, newPath), async () => {
        index.remove(pagePath)
        await index.update(newPath)
      })
      await rememberPage(newPath)
    }
    const t2 = Date.now()
    await propagateRenames({ [pagePath]: newPath }, pagesBefore, undefined, filesBefore)
    // 仪器(2026-10-19):这段期间渲染层按住着这篇的编辑器(holdUnifiedPath)。慢到人会在中途打字时记一笔各段耗时 ——
    // Windows CI 上一个 4 篇的库挪了 >12s,原因没查明(e2e:notemove 会把这行转印到台架输出)。
    const t3 = Date.now()
    if (t3 - t0 > 1500) console.warn(`[amadeus] movePage slow: list ${tl - t0}ms, move+hook ${t1 - tl}ms, index ${t2 - t1}ms, propagate ${t3 - t2}ms`)
    return newPath
  })

  handle(IPC.createFolder, async (_e, parentFolder: string, name: string) => {
    const clean = name.trim().replace(/[\\/]/g, '')
    if (!clean) throw new Error('文件夹名不能为空')
    const parent = parentFolder.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    const rel = parent ? `${parent}/${clean}` : clean
    if (await vault.pathExists(rel)) throw new Error('同名文件夹已存在')
    await vault.makeDir(rel)
    return rel
  })

  handle(IPC.renameFolder, async (_e, folderPath: string, newName: string) => {
    const clean = newName.trim().replace(/[\\/]/g, '')
    if (!clean) throw new Error('文件夹名不能为空')
    const parentDir = path.dirname(folderPath)
    const parentRel = parentDir === '.' ? '' : parentDir
    const newPath = parentRel ? `${parentRel}/${clean}` : clean
    if (newPath === folderPath) return folderPath
    if (await vault.pathExists(newPath)) throw new Error('同名文件夹已存在')
    const pagesBefore = await vault.listPages()
    const filesBefore = await vault.listFiles()
    await vault.moveEntry(folderPath, newPath)
    await refreshStructure(folderMoveEvents(folderPath, newPath, pagesBefore, filesBefore))
    await propagateRenames(folderPairs(pagesBefore, folderPath, newPath), pagesBefore, [folderPath, newPath], filesBefore)
    return newPath
  })

  handle(IPC.deleteFolder, async (_e, folderPath: string) => {
    const kind = (await vault.statEntry(folderPath))?.kind
    await vault.removeEntry(folderPath)
    await refreshStructure([{ path: folderPath.replace(/\\/g, '/'), kind: kind === 'folder' ? 'unlinkDir' : 'unlink' }])
  })

  handle(IPC.moveFolder, async (_e, folderPath: string, destFolder: string) => {
    const src = folderPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    const name = src.split('/').pop()
    if (!name) throw new Error('文件夹路径不能为空')
    const dst = destFolder.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    const newPath = dst ? `${dst}/${name}` : name
    if (newPath === src) return src
    if (dst === src || dst.startsWith(`${src}/`)) throw new Error('不能移动到自身内部')
    if (await vault.pathExists(newPath)) throw new Error('目标位置已存在同名文件夹')
    const pagesBefore = await vault.listPages()
    const filesBefore = await vault.listFiles()
    await vault.moveEntry(src, newPath)
    await refreshStructure(folderMoveEvents(src, newPath, pagesBefore, filesBefore))
    await propagateRenames(folderPairs(pagesBefore, src, newPath), pagesBefore, [src, newPath], filesBefore)
    return newPath
  })

  // ── 回收站:移入/列出/恢复/彻底删/清空(.trash 点目录对扫描天然隐身,动索引的只有移入与恢复) ──
  handle(IPC.trashEntry, async (_e, rel: string) => {
    const kind = (await vault.statEntry(rel))?.kind
    await withPathLock(rel, () => vault.trashEntry(rel)) // 锁同改名(P0-3):笔记删除走这条;文件夹的键碰不上任何笔记写,无害
    await refreshStructure([{ path: rel.replace(/\\/g, '/'), kind: kind === 'folder' ? 'unlinkDir' : 'unlink' }])
  })
  // 内容拓展退订(C7,主进程经 vaultFace 调):每个文件还和装的时候一模一样(摘要对得上、是普通文件、路上没有链接)才进回收站。
  // 核对与挪走在同一把路径写锁里:同篇的保存排在它前面或后面,不会夹在「核完」和「挪走」之间。回每个挪没挪。
  handle(IPC.trashIfSame, async (_e, items: unknown) => {
    const list = Array.isArray(items) ? items.slice(0, 5000) : []
    const root = vault.getRoot()
    const realRoot = root ? await fs.realpath(root).catch(() => null) : null
    if (!root || !realRoot) return list.map(() => false)
    const out: boolean[] = []
    let failed = false // 核对过了、挪的时候出错(回收站读不出、换了库……):不能当「改过、留下」报,整次报错,记录留着可以再退
    for (const it of list) {
      const { rel, sha256 } = (it ?? {}) as { rel?: unknown; sha256?: unknown }
      if (typeof rel !== 'string' || typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) { out.push(false); continue }
      out.push(await withPathLock(rel, async () => {
        const abs = vault.absPath(rel)
        const st = await fs.lstat(abs).catch(() => null)
        if (!st?.isFile()) return false
        if ((await fs.realpath(abs).catch(() => null)) !== path.join(realRoot, path.relative(root, abs))) return false
        if (createHash('sha256').update(await fs.readFile(abs)).digest('hex') !== sha256) return false
        try { await vault.trashEntry(rel, root) } catch { failed = true; return false }
        return true
      }).catch(() => false))
    }
    if (out.some(Boolean)) {
      const events = list.flatMap((it, i) => out[i] && typeof (it as { rel?: unknown } | null)?.rel === 'string'
        ? [{ path: (it as { rel: string }).rel.replace(/\\/g, '/'), kind: 'unlink' as const }]
        : [])
      await refreshStructure(events)
    }
    if (failed) throw new Error('trash: some unchanged files could not be moved to the trash')
    return out
  })
  handle(IPC.listTrash, async () => vault.listTrash())
  handle(IPC.restoreTrash, async (_e, name: string) => {
    const restored = await vault.restoreTrash(name)
    const kind = (await vault.statEntry(restored))?.kind
    if (kind) await refreshStructure([{ path: restored.replace(/\\/g, '/'), kind: kind === 'folder' ? 'addDir' : 'add' }])
    else await index.build()
    return restored
  })
  handle(IPC.deleteTrashEntry, async (_e, name: string) => vault.deleteTrashEntry(name))
  handle(IPC.emptyTrash, async () => vault.emptyTrash())
  handle(IPC.pageIcons, () => index.pageIcons())
  handle(IPC.pageAliases, () => index.pageAliases())
  handle(IPC.unresolvedLinks, () => index.unresolvedLinks())
  handle(IPC.unlinkedMentions, (_e, pagePath: string) => index.unlinkedMentions(pagePath))
  /** 未链接提及 → `[[inner]]`(L-16):按内容定位(同 patchMark),对不上返回 false 不写;写盘 → 更索引 → externalChange 广播。 */
  handle(IPC.linkMention, async (_e, pagePath: string, hit: { raw: string; occ: number; col: number; match: string }, inner: string) => {
    if (!vault.isPagePath(pagePath)) return false
    const wrote = await withPathLock(pagePath, async (): Promise<boolean> => {
      let text: string
      try { text = await fs.readFile(vault.absPath(pagePath), 'utf8') } catch { return false }
      const next = linkMentionInText(text, hit, inner)
      if (next === null || next === text) return false
      await writeVaultText(vault, index, pagePath, next)
      return true
    })
    if (wrote) notifyAll(IPC.externalChange, pagePath)
    return wrote
  })
  return propagateRenames
}
