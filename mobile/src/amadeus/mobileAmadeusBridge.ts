/**
 * 移动端 window.amadeus 桥:实现 AmadeusApi 全表面,底层 = 移植的 VaultManager/VaultIndex(Capacitor
 * Filesystem,Directory.Data/vault)+ 复用的 @amadeus-shared 编译器/索引依赖。逻辑镜像 desktop 的
 * electron/amadeus/ipc.ts handler 体。桌面渲染层经 amadeus/api.ts 的 `window.amadeus` 门面零改接管。
 *
 * 落地范围:20 纯文件 I/O + 7 派生索引全实现;9 个 OS/事件方法 no-op(渲染层已 `?.` 兜底)。
 * 图片 / 音视频的显示地址:本桥装自己的一对「构建 + 解析」(localAssets.ts)—— 库根经 Capacitor 的本地文件服务
 * 变成与页面同源的地址。安卓原生层**没有** `amadeus-asset://` 的拦截器(旧注释说有,从来没有),别指望那个协议。
 */
import path from 'path-browserify'
import { loadPage, newPage, pageFileName, savePage } from '@amadeus-shared/compiler'
import type { PageManifest } from '@amadeus-shared/compiler'
import { parseFmObject, setFmExtraOnSource } from '@amadeus-shared/db/pageFrontmatter'
import { extractFrontmatterExtra } from '@amadeus-shared/compiler/split'
import { renameDbMetadata } from '@amadeus-shared/db/renameMetadata'
import { dbFileSchema, parseDb, serializeDb } from '@amadeus-shared/db/schema'
import { dbRenameBareNames, rewriteDbRefs, snapshotDbRefs } from '@amadeus-shared/db/rewriteDbRefs'
import type { DbFile } from '@amadeus-shared/db/schema'
import type { AmadeusApi, DbReadResult, DbWriteCasResult, LinkMeta, PageProps, TextWriteResult, VaultInfo } from '@amadeus-shared/ipc'
import { storedTrashDays, storedTrashSince, TRASH_DAY_CHOICES, type TrashPolicy } from '@amadeus-shared/trashPolicy'
import { VaultManager } from './vaultManager'
import { VaultIndex } from './vaultIndex'
import { installLocalAssetUrls } from './localAssets'
import { createStructureQueue, propagateNoteRenames, queueStructureOps } from '@amadeus-shared/propagateNoteRenames'
import { attachmentRenamePath } from '@amadeus-shared/attachmentRenamePath'
import { checkStrictTextWrite, textFingerprint } from '@amadeus-shared/writeConflict'
import { toastRenameRewriteFailed } from '@/amadeus/lib/renameLinksToast'
import { translate } from '@/i18n'
import '@/amadeus/lib/bridgeMessages' // amxbridge.* 文案与 web 桥共用一份(G2-14)

// Switching from cloud back to local can create a second bridge over the same directory.
const localStructureQueue = createStructureQueue()
const pathChains = new Map<string, Promise<unknown>>()
// 同一页面的桥只记录 renameDbFile 移走的路径。旧路径仍缺失时只拦截带非空票据的 CAS 写入。
const renamedDbPaths = new Set<string>()
const ROOT = '/vault' // 虚拟绝对根;实际落 Capacitor Data/vault/
const LAST_PAGE_KEY = 'amadeus_last_page'
const nowIso = (): string => new Date().toISOString()
const rememberPage = (p: string): void => { try { localStorage.setItem(LAST_PAGE_KEY, p) } catch { /* ignore */ } }
const TRASH_DAYS_KEY = 'amadeus.trashDays'
const TRASH_SINCE_KEY = 'amadeus.trashSince'
/** 回收站自动清理的设置。存储读不出或天数认不出 = 不知道用户怎么选的,给 null,这一轮不清。
 *  起算时间只在真要清的那一刻记下(start),同桌面 trashJanitor。 */
function trashPolicy(start = false): TrashPolicy | null {
  try {
    const raw = localStorage.getItem(TRASH_DAYS_KEY)
    const days = storedTrashDays(raw === null ? undefined : raw === '' ? NaN : Number(raw))
    if (days === null) return null
    const known = storedTrashSince(Number(localStorage.getItem(TRASH_SINCE_KEY)))
    const since = known ?? Date.now()
    if (start && known === null && days) localStorage.setItem(TRASH_SINCE_KEY, String(since))
    return { days, since }
  } catch { return null }
}
const lastPage = (): string | undefined => { try { return localStorage.getItem(LAST_PAGE_KEY) || undefined } catch { return undefined } }

/** cfg 可选:提供后端基址与 token 时,fetchLinkMeta 走 server 代理(书签卡);缺省优雅降级 null。
 *  pluginExts = 插件声明的文件后缀(见 VaultManager):这些 .md 不算笔记。 */
export function createMobileAmadeusBridge(cfg?: { apiBase?: () => string; getToken?: () => string; pluginExts?: () => string[] }): AmadeusApi {
  const vault = new VaultManager(cfg?.pluginExts)
  const index = new VaultIndex(vault)
  let built = false
  // 资源的显示地址(成对:构建 + 解析)。**每次建桥都重装**:它是模块级的全局状态,先开过云端库再切到本地库时,
  // 云桥装的那一对还留着 —— 本地图片会被指到云端,存盘时云端地址被写进本地笔记(仪器:npm run e2e:localasset 场景 B)。
  // 库根的可加载地址要到开库才拿得到;那之前构建器退回默认协议(显示不出,存盘往返是好的)。
  let assetBase = ''
  installLocalAssetUrls(() => assetBase)

  /** 打开后一次,之后每天一次(手机上应用常驻后台,靠下一次操作触发)。 */
  let trashSweptAt = 0
  function sweepTrash(): void {
    if (Date.now() - trashSweptAt < 864e5) return
    trashSweptAt = Date.now()
    void (async () => {
      if (trashPolicy(true)?.days) await vault.purgeExpiredTrash(() => trashPolicy())
    })().catch((e) => console.warn('[amadeus] trash cleanup skipped', e)) // 清理出错不挡开库
  }
  async function ensureVault(): Promise<void> {
    if (vault.getRoot()) { if (!built) { await index.build(); built = true } sweepTrash(); return }
    vault.setRoot(ROOT)
    await vault.makeDir('') // 确保 Data/vault 存在
    // 取不到(或宿主给不出)就留空:图片显示不出,别的照常。typeof 判断是给单测里的 VaultManager 替身留的。
    if (typeof vault.assetBase === 'function') assetBase = await vault.assetBase().catch(() => '')
    await index.build()
    built = true
    sweepTrash()
  }
  // ---- 同一路径的文本写串行化 + 比对交换写(评审 G2-04 复核 P0)----
  // 改名重写原先「读盘比对 → 写」之间隔着 await,编辑器恰在其间存盘 → 新正文被旧快照整篇盖掉、还报成功;
  // writeTextFile 也不认 base。单进程够用:按路径的 promise 链;编辑器保存(writeTextFile / savePage / 外科写 fm)
  // 与链接重写都经过它,锁内 读 → 比对 → 写(契约同桌面 / web:盘上不是基线 → 不写,交回 { ok:false, current })。
  // 不可重入:只包最底层那段读改写,锁里别再调会拿锁的东西。
  const withPathLock = <T>(p: string, fn: () => Promise<T>): Promise<T> => {
    const key = path.resolve(ROOT, p.replace(/\\/g, '/'))
    const prev = pathChains.get(key) ?? Promise.resolve()
    const run = prev.then(fn, fn)
    const tail = run.catch(() => {})
    pathChains.set(key, tail)
    void tail.then(() => { if (pathChains.get(key) === tail) pathChains.delete(key) })
    return run
  }
  /** base 缺省 = 老语义(无条件写,返回 void,可新建)。带 base 而文件已不在 → 不写、{ ok:false, current:null }(同桌面,
   *  Codex 复核 inst P0-2:base 是读到过的那版,没了 = 写发出后被删 / 挪走,照写就重建幽灵文件);existingOnly(改名重写专用)
   *  → 'gone'。 */
  const writeText = (p: string, text: string, opts?: { base?: string; existingOnly?: boolean; create?: boolean }): Promise<void | TextWriteResult | 'gone'> =>
    withPathLock(p, async () => {
      await ensureVault()
      if (opts?.create) {
        // 仅新建(与桌面同契约,Codex 复核返修 P1-1,优先于 base):锁内判存在 —— 已存在 → 不写、交回现文;
        // 此前 create 被忽略:带 base 的新建(birthNoteFile)撞上「不在 = 拒写」,不带 base 的(冲突副本)照写覆盖。
        if (await vault.pathExists(p)) {
          return { ok: false as const, current: await vault.readTextAbs(vault.absPath(p)).catch(() => null) }
        }
        await vault.writeTextFile(p, text)
        return { ok: true as const }
      }
      const base = typeof opts?.base === 'string' ? opts.base : null
      if (base != null || opts?.existingOnly) {
        const exists = await vault.pathExists(p)
        if (!exists && opts?.existingOnly) return 'gone' as const
        if (!exists && base != null) return { ok: false as const, current: null }
        const cur = exists ? await vault.readTextAbs(vault.absPath(p)) : null
        if (base != null && cur != null && textFingerprint(cur) !== base) return { ok: false as const, current: cur }
      }
      await vault.writeTextFile(p, text)
      return base != null ? { ok: true as const } : undefined
    })

  /** 只有 statEntry 确认文件不存在才返回 null。文件仍在或父目录也读不到时保留读取错误。 */
  async function readDbText(rel: string): Promise<string | null> {
    const abs = vault.absPath(rel)
    try { return await vault.readTextAbs(abs) }
    catch (err) {
      if (await vault.statEntry(rel) === null) return null
      throw err
    }
  }

  // 先排结构队列，再拿路径锁，与改名更新表名的顺序一致。锁内直接写 vault，不能再调桥的写口。
  function saveDatabase(dbPath: string, data: DbFile, baseVersion: string | null): Promise<DbWriteCasResult> {
    return localStructureQueue(() => withPathLock(dbPath, async () => {
      const parsed = dbFileSchema.parse(data)
      let cur: string | null
      try {
        await ensureVault()
        cur = await readDbText(dbPath)
      } catch (err) {
        if (baseVersion === null) throw err
        return { ok: false, version: '' }
      }
      const abs = vault.absPath(dbPath)
      if (baseVersion !== null) {
        if (cur === null && baseVersion && renamedDbPaths.has(abs)) return { ok: false, version: '' }
        // 零字节文件没有内容可丢。非空文件即使解析失败也要按原文比对。
        if (cur) {
          const version = textFingerprint(cur)
          if (version !== baseVersion) return { ok: false, version }
        }
      }
      // 重建整表的写入者可能没有带上宿主管理的表标识。
      if (parsed.tableId === undefined && cur) {
        let id: unknown
        try { id = JSON.parse(cur)?.tableId } catch { /* 原文不是 JSON，没有可保留的标识 */ }
        if (typeof id === 'string' && id) parsed.tableId = id
      }
      const text = serializeDb(parsed)
      await vault.writeTextFile(dbPath, text)
      renamedDbPaths.delete(abs)
      return { ok: true, version: textFingerprint(text) }
    }))
  }

  // ---- 改名 / 移动之后的全库 [[链接]] 重写(评审 G2-04;桌面 = 主进程 vaultHandlers.propagateRenames)----
  // 此前移动端只做纯移动 → 所有引用断链,点进去新建一篇空笔记。写走上面带锁的比对交换写(existingOnly)。
  // 本地库没有 watcher:改写过的笔记由这里通知开着它们的编辑器回灌(onExternalChange 原本是空实现)。
  // 没能改写的 → 提示,绝不静默吞。
  const extCbs = new Set<(p: string) => void>()
  // 同一趟里重算正文的图片 / 附件相对引用(assets.rebaseFileRefs)。folder = 挪 / 改名文件夹时的 [旧, 新];空文件夹不扫。
  const propagateRenames = async (pairs: Record<string, string>, pagesBefore: string[], moved?: readonly [string, string], filesBefore?: string[]): Promise<void> => {
    const folder = moved && (await vault.listChildren(moved[1])).length ? moved : undefined
    const res = await propagateNoteRenames(
      {
        exists: (f) => vault.pathExists(f),
        read: async (p) => ((await vault.pathExists(p)) ? vault.readTextAbs(vault.absPath(p)) : null),
        write: async (p, text, base) => {
          const r = await writeText(p, text, { base, existingOnly: true })
          if (r && r !== 'gone' && r.ok) await index.update(p)
          return r
        },
      },
      pairs,
      pagesBefore,
      { folder, filesBefore },
    )
    for (const p of res.rewritten) for (const cb of [...extCbs]) { try { cb(p) } catch { /* 单回调失败不断链 */ } }
    toastRenameRewriteFailed(res.failed.map((f) => f.path))
  }
  /** 文件夹改名 / 移动 → 树下每一页一对 old→new(同桌面 folderPairs)。 */
  const folderPairs = (pages: string[], oldFolder: string, newFolder: string): Record<string, string> => {
    const pre = `${oldFolder}/`
    const out: Record<string, string> = {}
    for (const p of pages) if (p.startsWith(pre)) out[p] = `${newFolder}/${p.slice(pre.length)}`
    return out
  }

  async function vaultInfo(): Promise<VaultInfo> {
    const pages = await vault.listPages()
    const lp = lastPage()
    return { root: ROOT, pages, folders: await vault.listFolders(), lastPage: lp && pages.includes(lp) ? lp : undefined }
  }

  // 结构操作(改名 / 移动 / 删除 / 回收站)连同其链接重写走库级有序队列(G2-04 复核 P1,见 queueStructureOps)。
  return queueStructureOps<AmadeusApi>({
    openVault: async () => { await ensureVault(); return vaultInfo() },
    restoreVault: async () => { await ensureVault(); return vaultInfo() },

    listPages: async () => { await ensureVault(); return vault.listPages() },
    listFiles: async () => { await ensureVault(); return vault.listFiles() },
    listFolders: async () => { await ensureVault(); return vault.listFolders() },

    loadPage: async (pagePath) => {
      await ensureVault()
      const page = await loadPage(vault.pageIO(pagePath), pagePath, nowIso(), { createIfMissing: false })
      rememberPage(pagePath)
      return page
    },
    readPage: async (pagePath) => {
      await ensureVault()
      const io = vault.pageIO(pagePath)
      if (!(await io.exists(pageFileName(pagePath)))) throw new Error(`note not found: ${pagePath}`)
      // 只读:旧格式迁移 / 补号只在内存里做,不写不删(与桌面 page:read 同契约)。
      return loadPage(io, pagePath, nowIso(), { createIfMissing: false, persist: false })
    },
    newPage: async (pagePath) => {
      await ensureVault()
      const page = await newPage(vault.pageIO(pagePath), pagePath, nowIso())
      rememberPage(pagePath)
      await index.update(pagePath)
      return page
    },
    savePage: (pagePath, manifest: PageManifest, contents: Record<string, string>) =>
      withPathLock(pagePath, async () => {
        await ensureVault()
        await savePage(vault.pageIO(pagePath), pagePath, manifest, { contents })
        await index.update(pagePath)
      }),
    renamePage: async (oldPath, newName, manifest: PageManifest, contents: Record<string, string>) => {
      await ensureVault()
      const dir = path.dirname(oldPath)
      let base = newName.trim().replace(/[\\/]/g, '')
      if (!base) throw new Error(translate('amxbridge.pageNameEmpty'))
      if (base.toLowerCase().endsWith('.md')) base = base.slice(0, -3)
      const newPath = dir === '.' ? `${base}.md` : `${dir}/${base}.md`
      if (newPath === oldPath) {
        return { newPath: oldPath, page: await loadPage(vault.pageIO(oldPath), oldPath, nowIso(), { createIfMissing: false }) }
      }
      if (await vault.pathExists(newPath)) throw new Error(translate('amxbridge.pageExists'))
      const pagesBefore = await vault.listPages() // 引用重写要的「操作前」快照,须在移动前取
      await savePage(vault.pageIO(oldPath), oldPath, manifest, { contents })
      await vault.moveEntry(oldPath, newPath)
      await index.rename(oldPath, newPath)
      rememberPage(newPath)
      await propagateRenames({ [oldPath]: newPath }, pagesBefore) // 先重写再 loadPage:自链接也进返回值(桌面同序)
      const page = await loadPage(vault.pageIO(newPath), newPath, nowIso(), { createIfMissing: false })
      return { newPath, page }
    },
    reconcilePage: async (pagePath) => {
      await ensureVault()
      const page = await loadPage(vault.pageIO(pagePath), pagePath, nowIso(), { createIfMissing: false })
      await index.update(pagePath)
      return page
    },

    saveAsset: async (pagePath, fileName, bytes) => { await ensureVault(); return vault.writeAsset(pagePath, fileName, bytes) },
    saveAttachment: async (pagePath, fileName, bytes, opts) => { await ensureVault(); return vault.writeAttachment(pagePath, fileName, bytes, opts) },

    deletePage: async (pagePath) => { await ensureVault(); await vault.removeEntry(pagePath); index.remove(pagePath) },
    movePage: async (pagePath, destFolder) => {
      await ensureVault()
      const fileName = pageFileName(pagePath)
      const dstRel = destFolder.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
      const newPath = dstRel ? `${dstRel}/${fileName}` : fileName
      if (newPath === pagePath) return pagePath
      if (await vault.pathExists(newPath)) throw new Error(translate('amxbridge.fileExistsAtTarget'))
      const pagesBefore = await vault.listPages()
      const filesBefore = !pagesBefore.includes(pagePath) ? await vault.listFiles() : undefined
      await vault.moveEntry(pagePath, newPath)
      if (newPath.endsWith('.md')) {
        index.remove(pagePath)
        await index.update(newPath)
        rememberPage(newPath)
      }
      await propagateRenames({ [pagePath]: newPath }, pagesBefore, undefined, filesBefore)
      return newPath
    },
    createFolder: async (parentFolder, name) => {
      await ensureVault()
      const clean = name.trim().replace(/[\\/]/g, '')
      if (!clean) throw new Error(translate('amxbridge.folderNameEmpty'))
      const parent = parentFolder.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
      const rel = parent ? `${parent}/${clean}` : clean
      if (await vault.pathExists(rel)) throw new Error(translate('amxbridge.folderExists'))
      await vault.makeDir(rel)
      return rel
    },
    renameFolder: async (folderPath, newName) => {
      await ensureVault()
      const clean = newName.trim().replace(/[\\/]/g, '')
      if (!clean) throw new Error(translate('amxbridge.folderNameEmpty'))
      const parentDir = path.dirname(folderPath)
      const parentRel = parentDir === '.' ? '' : parentDir
      const newPath = parentRel ? `${parentRel}/${clean}` : clean
      if (newPath === folderPath) return folderPath
      if (await vault.pathExists(newPath)) throw new Error(translate('amxbridge.folderExists'))
      const pagesBefore = await vault.listPages()
      const filesBefore = await vault.listFiles()
      await vault.moveEntry(folderPath, newPath)
      await index.build(folderPath)
      await propagateRenames(folderPairs(pagesBefore, folderPath, newPath), pagesBefore, [folderPath, newPath], filesBefore)
      return newPath
    },
    deleteFolder: async (folderPath) => { await ensureVault(); await vault.removeEntry(folderPath); await index.build(folderPath) },
    moveFolder: async (folderPath, destFolder) => {
      await ensureVault()
      const src = folderPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
      const name = src.split('/').pop()
      if (!name) throw new Error(translate('amxbridge.folderPathEmpty'))
      const dst = destFolder.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
      const newPath = dst ? `${dst}/${name}` : name
      if (newPath === src) return src
      if (dst === src || dst.startsWith(`${src}/`)) throw new Error(translate('amxbridge.moveIntoSelf'))
      if (await vault.pathExists(newPath)) throw new Error(translate('amxbridge.folderExistsAtTarget'))
      const pagesBefore = await vault.listPages()
      const filesBefore = await vault.listFiles()
      await vault.moveEntry(src, newPath)
      await index.build(src)
      await propagateRenames(folderPairs(pagesBefore, src, newPath), pagesBefore, [src, newPath], filesBefore)
      return newPath
    },

    // 外科式 frontmatter 写(镜像 electron ipc.ts 的 setPageFrontmatter;.fd children 同步依赖)。
    setPageFrontmatter: (pagePath, patch, strict = false) =>
      withPathLock(pagePath, async () => {
        await ensureVault()
        const io = vault.pageIO(pagePath)
        const name = pageFileName(pagePath)
        if (!strict && !(await io.exists(name))) return // 普通调用保留笔记已删除时的静默跳过
        const raw = await io.readFile(name)
        await vault.writeTextFile(pagePath, setFmExtraOnSource(raw, patch))
        await index.update(pagePath)
      }),

    // 派生索引
    search: async (query) => { await ensureVault(); return index.search(query) },
    noteReplaceCandidates: async (query) => { await ensureVault(); return index.noteReplaceCandidates(query) },
    backlinks: async (pagePath) => { await ensureVault(); return index.backlinks(pagePath) },
    reindex: async () => { await ensureVault(); await index.build() },
    listTags: async () => { await ensureVault(); return index.listTags() },
    pagesByTag: async (tag) => { await ensureVault(); return index.pagesByTag(tag) },
    pageAliases: async () => { await ensureVault(); return index.pageAliases() },
    unresolvedLinks: async () => { await ensureVault(); return index.unresolvedLinks() },
    unlinkedMentions: async (pagePath) => { await ensureVault(); return index.unlinkedMentions(pagePath) },
    resolveEmbed: async (target, sourcePath) => {
      await ensureVault()
      const hit = index.resolveBlock(target, sourcePath)
      return hit ? { owner: hit.path, content: hit.content, type: hit.type } : null
    },
    blockBacklinks: async (target) => { await ensureVault(); return index.blockBacklinks(target) },

    // .db 数据库块
    readDatabase: async (pagePath, ref): Promise<DbReadResult> => {
      let rel: string
      let text: string | null
      try {
        await ensureVault()
        const abs = await vault.resolveAttachment(pagePath, ref, { strict: true })
        if (!abs) return { status: 'missing' }
        rel = path.relative(ROOT, abs)
        text = await readDbText(rel)
      } catch { return { status: 'missing', reason: 'unknown' } }
      if (text === null) return { status: 'missing' }
      const r = parseDb(text)
      return r.ok ? { status: 'ok', path: rel, data: r.data, version: textFingerprint(text) } : { status: 'corrupt', path: rel, message: r.error }
    },
    writeDatabase: async (dbPath, data) => { await saveDatabase(dbPath, data, null) },
    writeDatabaseCas: async (dbPath, data, baseVersion, opts) => {
      // 本机库无法按标识定位表，不能把绑定写降为按路径写。
      if (opts?.table !== undefined) return { ok: false, version: '', table: 'unreadable' }
      return saveDatabase(dbPath, data, baseVersion)
    },

    // ---- 字节读写(PDF 阅读器 getDocument({data}) 等) ----
    saveVaultBytes: (p, bytes) => withPathLock(p, async () => { await ensureVault(); await vault.writeVaultBytes(p, bytes) }),
    readVaultBytes: async (p) => { await ensureVault(); return vault.readVaultBytes(p) },
    statPath: async (p) => { await ensureVault(); return vault.statEntry(p) },

    // ---- Excalidraw 画板(desktop ipc.ts drawingRead/drawingWrite 同款) ----
    readDrawing: async (pagePath, ref) => {
      await ensureVault()
      // Obsidian 链接省略 .md:`![[Foo.excalidraw]]` 实指 `Foo.excalidraw.md` → 原样先试,落空再补 .md。
      const abs =
        (await vault.resolveAttachment(pagePath, ref)) ?? (await vault.resolveAttachment(pagePath, `${ref}.md`))
      const root = vault.getRoot()
      if (!abs || !root) return { status: 'missing' }
      try {
        return { status: 'ok', path: path.relative(root, abs), source: await vault.readTextAbs(abs) }
      } catch {
        return { status: 'missing' }
      }
    },
    // 带 base = 盘上还是读到的那一份才写(与桌面 / web 同契约):存白板会等停笔,读和写之间隔得下别的应用改这份文件。
    writeDrawing: async (drawingPath, source, base) => {
      const r = await writeText(drawingPath, source, { base })
      return r === 'gone' ? { ok: false as const, current: null } : r
    },

    // ---- 插件自定义文件类型的纯文本读写(desktop ipc.ts readTextFile/writeTextFile 同款) ----
    // 越界/不存在一律返回 null:absPath 走 resolveInVault(越界即抛),读不到也抛,catch 兜成 null。
    readTextFile: async (p) => {
      await ensureVault()
      try { return await vault.readTextAbs(vault.absPath(p)) } catch { return null }
    },
    // 带 base = 比对交换写(与桌面 / web 同契约);编辑器保存与改名重写同走一把按路径的锁(见 writeText)。
    // 写成了就更新这一篇的索引(桌面主进程写盘即更索引,fs/pageWrite.ts):v4 编辑器存盘走的就是这条,
    // 不更新的话标签、全文检索要等重开智库才看得到刚写的字,全文只剩标题能命中(手机走查 2026-11-19)。
    // 索引在锁外读盘(同 propagateRenames 的写口);读失败不影响这次写的结果,下次 build 会补上。
    scopedTextWrites: true,
    writeTextFile: async (p, text, opts) => {
      // 限定库的写(expectedRoot;宿主据 scopedTextWrites 给插件 writeFileScoped):手机只有这一个本地库,根恒为 ROOT,
      // 对不上 = 调用方拿着的是别的库,不写(同桌面主进程 vaultHandlers 的 checkRoot)。
      if (typeof opts?.expectedRoot === 'string' && opts.expectedRoot !== ROOT) throw new Error('Vault changed before text save')
      if (opts?.strictExisting) checkStrictTextWrite(opts, ROOT)
      const r = await writeText(p, text, { base: opts?.base, create: opts?.create })
      if (r === undefined || (r !== 'gone' && r.ok)) await index.update(p).catch(() => {})
      return r as void | TextWriteResult
    },

    // ---- 回收站(.trash 语义在 vaultManager;desktop 同款 trash 后全量重建索引) ----
    trashEntry: async (rel) => { await ensureVault(); await vault.trashEntry(rel); await index.build(rel) },
    listTrash: async () => { await ensureVault(); return vault.listTrash() },
    restoreTrash: async (name) => {
      await ensureVault()
      const restored = await vault.restoreTrash(name)
      await index.build()
      return restored
    },
    deleteTrashEntry: async (name) => { await ensureVault(); await vault.deleteTrashEntry(name) },
    emptyTrash: async () => { await ensureVault(); await vault.emptyTrash() },
    getTrashPolicy: async () => trashPolicy(),
    setTrashDays: async (days) => {
      if (!(TRASH_DAY_CHOICES as readonly number[]).includes(days)) throw new Error('Bad trash retention')
      if (days && !trashPolicy()?.days) localStorage.removeItem(TRASH_SINCE_KEY) // 从「从不」改回来:重新起算
      localStorage.setItem(TRASH_DAYS_KEY, String(days))
      return trashPolicy()
    },

    // ---- 笔记视图(Bases)/页面图标(desktop ipc.ts listPageProps/pageIcons 同款) ----
    listPageProps: async (folder) => {
      await ensureVault()
      const prefix = folder.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
      const inFolder = (await vault.listPages()).filter((p) => {
        if (prefix === '') return !p.includes('/') // 整库:仅顶层笔记
        if (!p.startsWith(`${prefix}/`)) return false
        return !p.slice(prefix.length + 1).includes('/') // 仅直属子级,不递归子文件夹
      })
      const out: PageProps[] = []
      for (const p of inFolder) {
        let raw: string
        try { raw = await vault.readTextAbs(vault.absPath(p)) } catch { continue }
        out.push({ path: p, title: path.basename(p).replace(/\.md$/i, ''), fm: parseFmObject(extractFrontmatterExtra(raw)) })
      }
      return out
    },
    pageIcons: async () => { await ensureVault(); return index.pageIcons() },

    // ---- 文件级改名(desktop ipc.ts renamePageFile/renameDbFile 同款) ----
    renamePageFile: async (oldPath, newBaseName, rememberOpened) => {
      await ensureVault()
      const dir = path.dirname(oldPath)
      let base = newBaseName.trim().replace(/[\\/]/g, '')
      if (!base) throw new Error(translate('amxbridge.noteNameEmpty'))
      if (base.toLowerCase().endsWith('.md')) base = base.slice(0, -3)
      const newPath = dir === '.' ? `${base}.md` : `${dir}/${base}.md`
      if (newPath === oldPath) return oldPath
      if (await vault.pathExists(newPath)) throw new Error(translate('amxbridge.noteExists'))
      const pagesBefore = await vault.listPages()
      const filesBefore = !pagesBefore.includes(oldPath) ? await vault.listFiles() : undefined
      await vault.moveEntry(oldPath, newPath) // 纯移动:不落 v3,外来 .md 不被收编
      index.remove(oldPath)
      await index.update(newPath)
      if (rememberOpened) rememberPage(newPath)
      await propagateRenames({ [oldPath]: newPath }, pagesBefore, undefined, filesBefore)
      return newPath
    },
    renameAttachmentFile: async (oldPath, name) => {
      await ensureVault()
      const newPath = attachmentRenamePath(oldPath, name)
      if (!newPath) throw new Error(translate('entryRename.invalidAttachmentName'))
      if (newPath === oldPath) return { newPath }
      const filesBefore = await vault.listFiles()
      if (!filesBefore.includes(oldPath)) throw new Error(translate('amxbridge.fileMissing'))
      if (await vault.pathExists(newPath)) throw new Error(translate('amxbridge.fileExists'))
      const pagesBefore = await vault.listPages()
      await vault.moveEntry(oldPath, newPath)
      await propagateRenames({ [oldPath]: newPath }, pagesBefore, undefined, filesBefore)
      return { newPath }
    },
    renameDbFile: async (oldPath, newBaseName) => {
      await ensureVault()
      const norm = (s: string): string => s.replace(/\\/g, '/')
      const oldRel = norm(oldPath)
      let base = newBaseName.trim().replace(/[\\/]/g, '')
      if (base.toLowerCase().endsWith('.db')) base = base.slice(0, -3)
      if (!base) throw new Error(translate('amxbridge.nameEmpty'))
      const dir = path.dirname(oldRel)
      const newPath = dir === '.' ? `${base}.db` : `${dir}/${base}.db`
      if (newPath === oldRel) return { newPath, rewrittenPages: [] }
      if (await vault.pathExists(newPath)) throw new Error(translate('amxbridge.fileExists'))
      // 引用去向快照须在移动前取(desktop vaultHandlers renameDbFile 同款,规则见 rewriteDbRefs 注释)
      const bareNames = dbRenameBareNames(oldRel, newPath)
      const refIo = {
        listFiles: () => vault.listFiles(),
        listPages: () => vault.listPages(),
        resolveBare: async (n: string): Promise<string | null> => {
          const abs = await vault.resolveAttachment('', n)
          const root = vault.getRoot()
          return abs && root ? path.relative(root, abs) : null
        },
      }
      const refsBefore = await snapshotDbRefs(bareNames, refIo, oldRel)
      await vault.moveEntry(oldRel, newPath)
      renamedDbPaths.add(vault.absPath(oldRel))
      renamedDbPaths.delete(vault.absPath(newPath))
      await withPathLock(newPath, async () => {
        const raw = await vault.readTextAbs(vault.absPath(newPath))
        const next = renameDbMetadata(raw, ref => ref === oldRel ? newPath : ref, base)
        if (next !== raw) await vault.writeTextFile(newPath, next)
      }).catch(e => console.warn('[amadeus] db title update failed', e))
      // 引用重写(纯函数 rewriteDbRefs;desktop 同款朴素全库扫描,个人 vault 规模足够)
      const plan = { oldRel, newRel: newPath, before: refsBefore, after: await snapshotDbRefs(bareNames, refIo, newPath) }
      // 写走带锁的比对交换写(同 propagateRenames):读完到写下之间编辑器存了一版 → 拒写、重读重算,不拿旧正文盖掉它。
      // 改写过的通知开着的编辑器回灌(本地库没有 watcher);三轮都没写成的提示,不静默吞。
      const rewrittenPages: string[] = []
      const failed: string[] = []
      for (const p of await vault.listPages()) {
        const pRel = norm(p)
        let settled = false
        for (let i = 0; i < 3 && !settled; i++) {
          let raw: string
          try { raw = await vault.readTextAbs(vault.absPath(p)) } catch { settled = true; break }
          const next = rewriteDbRefs(raw, pRel, plan)
          if (next === raw) { settled = true; break }
          const r = await writeText(p, next, { base: textFingerprint(raw), existingOnly: true })
          if (r === 'gone') { settled = true; break }
          if (r && r.ok) {
            await index.update(p)
            rewrittenPages.push(p)
            settled = true
          }
        }
        if (!settled) failed.push(p)
      }
      for (const p of rewrittenPages) for (const cb of [...extCbs]) { try { cb(p) } catch { /* 单回调失败不断链 */ } }
      toastRenameRewriteFailed(failed)
      return { newPath, rewrittenPages }
    },

    // ---- 书签卡/封面搜索(server 代理 + Openverse 直连;web cloudBridge 同款) ----
    fetchLinkMeta: async (url) => {
      const base = cfg?.apiBase?.()
      const token = cfg?.getToken?.()
      if (!base || !token) return null
      try {
        const r = await fetch(`${base}/amadeus/link-meta?url=${encodeURIComponent(url)}`, {
          headers: { Authorization: `Bearer ${token}` },
        })
        if (!r.ok) return null
        return (await r.json()) as LinkMeta | null
      } catch {
        return null
      }
    },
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

    // OS 集成 / 事件 —— 移动端 no-op(渲染层已 `?.` 兜底)。
    // 这三件 no-op 的入口一律不渲染(评审 G2-13:⋯ 菜单与附件卡上的死键),判据单源 amadeus/lib/hostCaps.ts。
    hostCaps: { revealInFileManager: false, exportPdf: false, openAttachment: false },
    openAttachment: async () => { /* no-op(可后续接系统分享) */ },
    openVaultFile: async () => { /* no-op */ },
    exportPdf: async () => null,
    revealInFileManager: async () => { /* no-op */ },
    listPlugins: async () => [],
    openPluginsFolder: async () => { /* no-op */ },
    scaffoldSamplePlugin: async () => { /* no-op */ },
    // 没有 watcher;唯一的来源是本桥自己改名后重写的笔记(G2-04 propagateRenames),开着它们的编辑器据此回灌。
    onExternalChange: (cb) => {
      extCbs.add(cb)
      return () => { extCbs.delete(cb) }
    },
    onDbExternalChange: () => () => { /* 无 watcher */ },
    onStructureChange: () => () => { /* 无 watcher */ },
  }, localStructureQueue)
}
