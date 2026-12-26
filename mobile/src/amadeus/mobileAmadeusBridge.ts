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
import { dbRenameBareNames, snapshotDbRefs } from '@amadeus-shared/db/rewriteDbRefs'
import { rewriteCloudDbPage } from '../../../web/src/amadeus/cloudDbRename'
import type { DbFile } from '@amadeus-shared/db/schema'
import type { AmadeusApi, DbReadResult, DbWriteCasOptions, DbWriteCasResult, LinkMeta, PageProps, TextWriteResult, VaultInfo } from '@amadeus-shared/ipc'
import { VaultManager } from './vaultManager'
import { VaultIndex } from './vaultIndex'
import { installLocalAssetUrls } from './localAssets'
import { createStructureQueue, propagateNoteRenames, queueStructureOps, rewriteExistingFiles, type RenamePropagationIO } from '@amadeus-shared/propagateNoteRenames'
import { isDrawingPath, parseDrawing } from '@amadeus-shared/excalidraw/format'
import { reconcileElements, type SceneElement } from '@amadeus-shared/excalidraw/reconcile'
import { attachmentRenamePath } from '@amadeus-shared/attachmentRenamePath'
import { checkStrictTextWrite, conflictCopyPath, conflictCopyVariant, textFingerprint } from '@amadeus-shared/writeConflict'
import { toastRenameRewriteFailed } from '@/amadeus/lib/renameLinksToast'
import { registerMessages, translate } from '@/i18n'
import '@/amadeus/lib/bridgeMessages' // amxbridge.* 文案与 web 桥共用一份(G2-14)

// Switching from cloud back to local can create a second bridge over the same directory.
const localStructureQueue = createStructureQueue()
const pathChains = new Map<string, Promise<unknown>>()
const guardedFile = (p: string): boolean => {
  const key = path.resolve(ROOT, p)
  return /\.db$/i.test(key) || isDrawingPath(key)
}

registerMessages({
  'mobilevault.copy': { zh: '两个版本有冲突，已保留副本「{path}」。', en: 'The versions conflict. A copy was saved as “{path}”.' },
  'mobilevault.tableChanged': { zh: '这张表已被替换，修改未保存。', en: 'This database was replaced. Your changes weren’t saved.' },
  'mobilevault.version': { zh: '无法确认本地表的版本，修改未保存。', en: 'Couldn’t verify the local database version. Your changes weren’t saved.' },
  'mobilevault.format': { zh: '当前应用无法读取要保存的表，文件未写入。', en: 'This app can’t read that database format. The file wasn’t written.' },
  'mobilevault.inactive': { zh: '原智库未打开，请打开后再试。', en: 'Open the original vault and try again.' },
  'mobilevault.switchPending': { zh: '无法确认所有修改都已保存，仍在当前智库。请确认保存成功后再切换。', en: 'Some changes may be unsaved. Check that they’re saved before switching vaults.' },
  'mobilevault.copiesFull': { zh: '同一分钟内的冲突副本已达上限，请稍后再保存。', en: 'Too many conflict copies were created this minute. Try saving again shortly.' },
})

function notify(text: string): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('amadeus:toast', { detail: { text, level: 'error' } }))
}

function drawingElements(source: string): SceneElement[] | null {
  try {
    const parsed = parseDrawing(source)
    if (!parsed) return null
    const scene = JSON.parse(parsed.sceneJson)
    return Array.isArray(scene?.elements) && scene.elements.every((el: SceneElement) => typeof el?.id === 'string') ? scene.elements : null
  } catch { return null }
}

// 同源窗口共享本地库。先锁目录结构，再锁文件，避免比对后父目录被移走、写入又把它建回来。
function withStructureLock<T>(mode: LockMode, run: () => Promise<T>): Promise<T> {
  if (globalThis.navigator?.locks) return navigator.locks.request('forsion-mobile-vault-structure', { mode }, run)
  return localStructureQueue(run)
}

const ROOT = '/vault' // 虚拟绝对根;实际落 Capacitor Data/vault/
const LAST_PAGE_KEY = 'amadeus_last_page'
const nowIso = (): string => new Date().toISOString()
const rememberPage = (p: string): void => { try { localStorage.setItem(LAST_PAGE_KEY, p) } catch { /* ignore */ } }
const lastPage = (): string | undefined => { try { return localStorage.getItem(LAST_PAGE_KEY) || undefined } catch { return undefined } }

/** cfg 可选:提供后端基址与 token 时,fetchLinkMeta 走 server 代理(书签卡);缺省优雅降级 null。
 *  pluginExts = 插件声明的文件后缀(见 VaultManager):这些 .md 不算笔记。 */
export function createMobileAmadeusBridge(cfg?: { apiBase?: () => string; getToken?: () => string; pluginExts?: () => string[]; activeRoot?: () => string | null }): AmadeusApi {
  const vault = new VaultManager(cfg?.pluginExts)
  const index = new VaultIndex(vault)
  const checkActive = (): void => {
    if (cfg?.activeRoot && cfg.activeRoot() !== ROOT) throw new Error(translate('mobilevault.inactive'))
  }
  let built = false
  // 资源的显示地址(成对:构建 + 解析)。**每次建桥都重装**:它是模块级的全局状态,先开过云端库再切到本地库时,
  // 云桥装的那一对还留着 —— 本地图片会被指到云端,存盘时云端地址被写进本地笔记(仪器:npm run e2e:localasset 场景 B)。
  // 库根的可加载地址要到开库才拿得到;那之前构建器退回默认协议(显示不出,存盘往返是好的)。
  let assetBase = ''
  installLocalAssetUrls(() => assetBase)

  async function ensureVault(): Promise<void> {
    if (vault.getRoot()) { if (!built) { await index.build(); built = true } return }
    vault.setRoot(ROOT)
    await vault.makeDir('') // 确保 Data/vault 存在
    // 取不到(或宿主给不出)就留空:图片显示不出,别的照常。typeof 判断是给单测里的 VaultManager 替身留的。
    if (typeof vault.assetBase === 'function') assetBase = await vault.assetBase().catch(() => '')
    await index.build()
    built = true
  }
  // 路径锁不可重入。文本、字节和专用写入口必须共用同一个键，读盘比对后一直持有到写完。
  const withPathLock = <T>(p: string, fn: () => Promise<T>): Promise<T> => {
    const key = path.resolve(ROOT, p.replace(/\\/g, '/'))
    if (globalThis.navigator?.locks && guardedFile(key)) {
      return navigator.locks.request(`forsion-mobile-vault-path:${key}`, fn)
    }
    const prev = pathChains.get(key) ?? Promise.resolve()
    const run = prev.then(fn, fn)
    const tail = run.catch(() => {})
    pathChains.set(key, tail)
    void tail.then(() => { if (pathChains.get(key) === tail) pathChains.delete(key) })
    return run
  }
  const withStablePath = <T>(p: string, fn: () => Promise<T>): Promise<T> =>
    withStructureLock('shared', () => withPathLock(p, async () => {
      await ensureVault()
      return fn()
    }))
  const readPath = <T>(p: string, read: () => Promise<T>): Promise<T> =>
    guardedFile(p) ? withStablePath(p, read) : ensureVault().then(read)

  // pathExists 也会吞掉权限等错误。只有 statEntry 确认不存在，才允许按新文件处理。
  const readExistingText = async (p: string): Promise<string | null> => {
    const abs = vault.absPath(p)
    try { return await vault.readTextAbs(abs) }
    catch (error) {
      if (await vault.statEntry(p) === null) return null
      throw error
    }
  }

  // 解析引用时还不知道该锁哪个文件。不能在旧文件暂时移开的间隙退回另一份同名文件。
  const readAttachment = (page: string, ref: string, drawing = false) =>
    withStructureLock(page && page === ref ? 'shared' : 'exclusive', async () => {
      await ensureVault()
      const abs = await vault.resolveAttachment(page, ref)
        ?? (drawing ? await vault.resolveAttachment(page, `${ref}.md`) : null)
      if (!abs) return null
      const rel = path.relative(ROOT, abs)
      const text = await withPathLock(rel, () => readExistingText(rel))
      return text === null ? null : { path: rel, text }
    })

  // 同一分钟的副本只复用相同原文。替换文件时借用的备份名必须是空位，不能清理已有副本。
  const withCopyPath = async (p: string, use: (copy: string) => Promise<void>, reuse?: string): Promise<string> => {
    const suffix = /\.excalidraw\.md$/i.test(p) ? p.slice(-3) : ''
    const first = conflictCopyPath(p.slice(0, p.length - suffix.length), new Date())
    for (let n = 1; n <= 50; n++) {
      const copy = conflictCopyVariant(first, n) + suffix
      const used = await withPathLock(copy, async () => {
        if (await vault.statEntry(copy)) return reuse !== undefined && await readExistingText(copy) === reuse
        await use(copy)
        return true
      })
      if (used) return copy
    }
    throw new Error(translate('mobilevault.copiesFull'))
  }
  const preserve = async (p: string, text: string): Promise<void> => {
    const copy = await withCopyPath(p, target => vault.replaceTextFile(target, text, null, undefined, checkActive), text)
    notify(translate('mobilevault.copy', { path: copy }))
  }
  const replace = async (p: string, text: string, current: string | null): Promise<void> => {
    if (current === null) return vault.replaceTextFile(p, text, null, undefined, checkActive)
    await withCopyPath(p, backup => vault.replaceTextFile(p, text, current, backup, checkActive))
  }

  // 区分新增和删行需要原文。每条路径保留最近两版和编辑器仍在用的基线，插件提交不能挤掉它。
  let editor: typeof import('@/amadeus/store/dbStore') | undefined
  const bases = new Map<string, Map<string, string>>()
  const rememberDb = (p: string, version: string, text: string): void => {
    const key = path.resolve(ROOT, p)
    const open = editor?.useDbStore.getState().entries[path.relative(ROOT, key)]?.version
    const versions = bases.get(key) ?? new Map<string, string>()
    const latest = [...versions.keys()].pop()
    for (const v of versions.keys()) if (v !== open && v !== latest) versions.delete(v)
    versions.delete(version)
    versions.set(version, text)
    bases.set(key, versions)
  }
  // 编辑器和插件都会在普通冲突后立即按原路径重读，只能重放到锁内检查过的那一版。
  const retries = new Map<string, { data: DbFile; version: string }>()
  const copied = new WeakSet<DbFile>()
  const writeDb = (p: string, data: DbFile, cas?: DbWriteCasOptions & { version: string }): Promise<DbWriteCasResult> =>
    withStablePath(p, async (): Promise<DbWriteCasResult> => {
      checkActive()
      const parsed = dbFileSchema.parse(data)
      const table = cas?.table
      // 云端序号不能走本地的冲突重读，否则插件会把另一个库的操作重放到同名表。
      if (cas && cas.version !== '' && !/^[a-z0-9]+-[a-z0-9]+$/.test(cas.version)) throw new Error(translate('mobilevault.version'))
      let raw: string | null
      try { raw = await readExistingText(p) }
      catch (error) {
        if (table) return { ok: false, version: '', table: 'unreadable' }
        throw error
      }
      const version = raw === null ? '' : textFingerprint(raw)
      const current = raw === null ? null : parseDb(raw)
      if (current && !current.ok) {
        if (table) return { ok: false, version, table: 'unreadable' }
        if (cas) {
          if (cas.version && cas.version !== version) throw new Error(translate('mobilevault.version'))
          return { ok: false, version }
        }
        throw new Error(current.error)
      }
      const id = current?.data.tableId
      if (table) {
        if (!current) return { ok: false, version, table: 'missing' }
        if (parsed.tableId !== table || (id !== table && !(id === undefined && cas?.claim === true))) {
          return { ok: false, version, table: 'mismatch' }
        }
      }
      const incomingId = parsed.tableId
      if (!table && id && incomingId && id !== incomingId) {
        throw new Error(translate('mobilevault.tableChanged'))
      }
      if (parsed.tableId === undefined && id !== undefined) parsed.tableId = id
      const text = serializeDb(parsed)
      if (!parseDb(text).ok) throw new Error(translate('mobilevault.format'))
      if (cas && cas.version !== version) {
        if (!cas.version) return { ok: false, version }
        if (!current || raw === null) throw new Error(translate('amxbridge.fileMissing'))
        if (!table && (!id || incomingId !== id)) throw new Error(translate('mobilevault.version'))
        const key = path.resolve(ROOT, p)
        const disk = new Map(current.data.rows.map(row => [row.id, row]))
        const absent = parsed.rows.filter(row => !disk.has(row.id))
        if (absent.length) {
          const source = bases.get(key)?.get(cas.version)
          if (source === undefined) throw new Error(translate('mobilevault.version'))
          const original = parseDb(source)
          if (!original.ok || original.data.tableId !== id) throw new Error(translate('mobilevault.version'))
          const before = new Map(original.data.rows.map(row => [row.id, row]))
          if (absent.some(row => before.has(row.id) && JSON.stringify(before.get(row.id)) !== JSON.stringify(row))) {
            // 自动保存会重试同一份待写数据。已另存过的编辑不重复生成副本。
            if (!copied.has(data)) {
              await preserve(p, text)
              copied.add(data)
            }
            throw new Error(translate('mobilevault.version'))
          }
        }
        if (parsed.rows.some(row => {
          const other = disk.get(row.id)
          return other && (row.body !== other.body || JSON.stringify(row.cells) !== JSON.stringify(other.cells))
        })) await preserve(p, raw)
        return { ok: false, version }
      }
      await replace(p, text, raw)
      const saved = textFingerprint(text)
      if (parsed.tableId) rememberDb(p, saved, text)
      return { ok: true, version: saved }
    })

  /** base 缺省 = 老语义(无条件写,返回 void,可新建)。带 base 而文件已不在 → 不写、{ ok:false, current:null }(同桌面,
   *  Codex 复核 inst P0-2:base 是读到过的那版,没了 = 写发出后被删 / 挪走,照写就重建幽灵文件);existingOnly(改名重写专用)
   *  → 'gone'。 */
  const writeText = (p: string, text: string, opts?: { base?: string; existingOnly?: boolean; create?: boolean }): Promise<void | TextWriteResult | 'gone'> =>
    withPathLock(p, async () => {
      await ensureVault()
      if (guardedFile(p)) {
        const current = await readExistingText(p)
        if (opts?.existingOnly && current === null) return 'gone' as const
        const checked = typeof opts?.base === 'string'
        if (opts?.create ? current !== null : checked && (current === null || textFingerprint(current) !== opts?.base)) {
          return { ok: false as const, current }
        }
        await replace(p, text, current)
        return checked || opts?.create ? { ok: true as const } : undefined
      }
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

  // ---- 改名 / 移动之后的全库 [[链接]] 重写(评审 G2-04;桌面 = 主进程 vaultHandlers.propagateRenames)----
  // 此前移动端只做纯移动 → 所有引用断链,点进去新建一篇空笔记。写走上面带锁的比对交换写(existingOnly)。
  // 本地库没有 watcher:改写过的笔记由这里通知开着它们的编辑器回灌(onExternalChange 原本是空实现)。
  // 没能改写的 → 提示,绝不静默吞。
  const extCbs = new Set<(p: string) => void>()
  const dbCbs = new Set<(p: string) => void>()
  const rewriteIO: RenamePropagationIO = {
    exists: (f) => vault.pathExists(f),
    read: async (p) => ((await vault.pathExists(p)) ? vault.readTextAbs(vault.absPath(p)) : null),
    write: async (p, text, base) => {
      const r = await writeText(p, text, { base, existingOnly: true })
      if (r && r !== 'gone' && r.ok) await index.update(p)
      return r
    },
  }
  // 同一趟里重算正文的图片 / 附件相对引用(assets.rebaseFileRefs)。folder = 挪 / 改名文件夹时的 [旧, 新];空文件夹不扫。
  const propagateRenames = async (pairs: Record<string, string>, pagesBefore: string[], moved?: readonly [string, string], filesBefore?: string[]): Promise<void> => {
    const folder = moved && (await vault.listChildren(moved[1])).length ? moved : undefined
    const res = await propagateNoteRenames(rewriteIO, pairs, pagesBefore, { folder, filesBefore })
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

  const loadExistingPage = (p: string) => loadPage(vault.pageIO(p), p, nowIso(), { createIfMissing: false })

  // 结构操作(改名 / 移动 / 删除 / 回收站)连同其链接重写走库级有序队列(G2-04 复核 P1,见 queueStructureOps)。
  return queueStructureOps<AmadeusApi>({
    openVault: async () => { await ensureVault(); return vaultInfo() },
    restoreVault: async () => { await ensureVault(); return vaultInfo() },

    listPages: async () => { await ensureVault(); return vault.listPages() },
    listFiles: () => withStructureLock('exclusive', async () => { await ensureVault(); return vault.listFiles() }),
    listFolders: async () => { await ensureVault(); return vault.listFolders() },

    loadPage: async (pagePath) => {
      const page = await withStablePath(pagePath, () => loadExistingPage(pagePath))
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
        return { newPath: oldPath, page: await loadExistingPage(oldPath) }
      }
      if (await vault.pathExists(newPath)) throw new Error(translate('amxbridge.pageExists'))
      const pagesBefore = await vault.listPages() // 引用重写要的「操作前」快照,须在移动前取
      await savePage(vault.pageIO(oldPath), oldPath, manifest, { contents })
      await vault.moveEntry(oldPath, newPath)
      await index.rename(oldPath, newPath)
      rememberPage(newPath)
      await propagateRenames({ [oldPath]: newPath }, pagesBefore) // 先重写再 loadPage:自链接也进返回值(桌面同序)
      const page = await loadExistingPage(newPath)
      return { newPath, page }
    },
    reconcilePage: async (pagePath) => {
      const page = await withStablePath(pagePath, () => loadExistingPage(pagePath))
      await index.update(pagePath)
      return page
    },

    saveAsset: async (pagePath, fileName, bytes) => { await ensureVault(); return vault.writeAsset(pagePath, fileName, bytes) },
    saveAttachment: (pagePath, fileName, bytes, opts) => {
      const add = async () => { await ensureVault(); return vault.writeAttachment(pagePath, fileName, bytes, opts) }
      // 新建时要选空闲文件名，不能占用另一份表或画板换名期间的空位。
      return guardedFile(fileName) ? withStructureLock('exclusive', add) : add()
    },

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
    readDatabase: async function readDatabase(pagePath, ref): Promise<DbReadResult> {
      checkActive()
      const key = path.resolve(ROOT, ref)
      const retry = pagePath === ref ? retries.get(key) : undefined
      try {
        const file = await readAttachment(pagePath, ref)
        // 代理安装之后才能加载编辑器。按路径刷新也会重放待写操作，不能绕开写入时的检查。
        if (typeof window !== 'undefined' && window.amadeus?.readDatabase === readDatabase) {
          editor ??= await import('@/amadeus/store/dbStore')
        }
        checkActive()
        const version = file ? textFingerprint(file.text) : ''
        if (retry && version !== retry.version) throw new Error(translate('mobilevault.version'))
        const target = file?.path ?? ref
        const pending = editor?.dbBusy(target) && editor.useDbStore.getState().entries[target]
        // 重读会重放整条队列，期间新增的编辑还没有检查过删行冲突。
        if (pending && pending.version !== version && pending.data !== retry?.data) throw new Error(translate('mobilevault.version'))
        if (!file) return { status: 'missing' }
        const r = parseDb(file.text)
        if (!r.ok) return { status: 'corrupt', path: file.path, message: r.error }
        if (r.data.tableId) rememberDb(file.path, version, file.text)
        return { status: 'ok', path: file.path, data: r.data, version }
      } finally {
        if (retry && retries.get(key) === retry) retries.delete(key)
      }
    },
    writeDatabase: async (dbPath, data) => { await writeDb(dbPath, data) },
    writeDatabaseCas: async (dbPath, data, version, opts) => {
      const result = await writeDb(dbPath, data, { ...opts, version })
      if (!result.ok) {
        checkActive()
        if (!opts?.table && version && result.version !== version) {
          retries.set(path.resolve(ROOT, dbPath), { data, version: result.version })
        }
      }
      return result
    },

    // ---- 字节读写(PDF 阅读器 getDocument({data}) 等) ----
    saveVaultBytes: (p, bytes) => guardedFile(p)
      ? withStablePath(p, () => vault.writeVaultBytes(p, bytes))
      : withPathLock(p, async () => { await ensureVault(); await vault.writeVaultBytes(p, bytes) }),
    readVaultBytes: (p) => readPath(p, () => vault.readVaultBytes(p)),
    statPath: (p) => readPath(p, () => vault.statEntry(p)),

    // ---- Excalidraw 画板(desktop ipc.ts drawingRead/drawingWrite 同款) ----
    readDrawing: async (pagePath, ref) => {
      // Obsidian 链接省略 .md:`![[Foo.excalidraw]]` 实指 `Foo.excalidraw.md` → 原样先试,落空再补 .md。
      const file = await readAttachment(pagePath, ref, true)
      return file ? { status: 'ok', path: file.path, source: file.text } : { status: 'missing' }
    },
    writeDrawing: (drawingPath, source, base) => withStablePath(drawingPath, async (): Promise<TextWriteResult> => {
      const current = await readExistingText(drawingPath)
      if (base !== undefined && (current === null || textFingerprint(current) !== base)) {
        if (current !== null) {
          // 同一图形只会保留一个版本。不同图形可直接合并，无需另存。
          const local = drawingElements(source)
          const remote = drawingElements(current)
          if (!local || !remote) return { ok: false, current }
          const winners = new Set(reconcileElements(local, remote))
          const byId = new Map(remote.map(element => [element.id, element]))
          const changed = local.filter(element => byId.has(element.id) && JSON.stringify(element) !== JSON.stringify(byId.get(element.id)))
          if (changed.some(element => winners.has(element))) await preserve(drawingPath, current)
          if (changed.some(element => !winners.has(element))) await preserve(drawingPath, source)
        }
        return { ok: false, current }
      }
      await replace(drawingPath, source, current)
      return { ok: true }
    }),

    // ---- 插件自定义文件类型的纯文本读写(desktop ipc.ts readTextFile/writeTextFile 同款) ----
    // 越界/不存在一律返回 null:absPath 走 resolveInVault(越界即抛),读不到也抛,catch 兜成 null。
    readTextFile: (p) => readPath(p, async () => {
      try { return await vault.readTextAbs(vault.absPath(p)) } catch { return null }
    }),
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
      // strictExisting 已由 queueStructureOps 取得结构锁，改名内部的重写也不能再取一次。
      const save = () => writeText(p, text, { base: opts?.base, create: opts?.create })
      const r = guardedFile(p) && !opts?.strictExisting ? await withStructureLock('shared', save) : await save()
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
      if (await vault.statEntry(newPath)) throw new Error(translate('amxbridge.fileExists'))
      // 引用去向快照须在移动前取(desktop vaultHandlers renameDbFile 同款,规则见 rewriteDbRefs 注释)
      const bareNames = dbRenameBareNames(oldRel, newPath)
      const refIo = {
        listFiles: () => vault.listFiles(true),
        listPages: () => vault.listPages(true),
        resolveBare: async (n: string): Promise<string | null> => {
          const abs = await vault.resolveAttachment('', n)
          const root = vault.getRoot()
          return abs && root ? path.relative(root, abs) : null
        },
      }
      const refsBefore = await snapshotDbRefs(bareNames, refIo, oldRel)
      await vault.moveEntry(oldRel, newPath)
      // 文件已经移动。后续更新失败也要让调用方跟到新路径，避免用旧路径继续保存。
      const incomplete = () => notify(translate('amxbridge.dbRenameIncomplete', { path: newPath }))
      const moved = (p: string) => p === oldRel ? newPath : p
      const tables = new Set(refsBefore.files.filter(p => /\.db$/i.test(p)).map(moved))
      tables.add(newPath)
      const result = await rewriteExistingFiles({
        read: readExistingText,
        write: (p, text, base) => writeText(p, text, { base, existingOnly: true }),
      }, [...tables], p => raw => {
        if (!parseDb(raw).ok) throw new Error('Unreadable database')
        return renameDbMetadata(raw, moved, p === newPath ? base : undefined)
      }, { attempts: 1 })
      for (const p of result.rewritten) for (const cb of [...dbCbs]) { try { cb(p) } catch { /* 单回调失败不断链 */ } }
      if (result.failed.some(f => f.path === newPath)) incomplete()
      const failedTables = result.failed.map(f => f.path).filter(p => p !== newPath)
      if (failedTables.length) notify(translate('amxbridge.dbRefsIncomplete', { paths: failedTables.join(', ') }))
      try {
        const plan = { oldRel, newRel: newPath, before: refsBefore, after: await snapshotDbRefs(bareNames, refIo, newPath) }
        const { rewritten: rewrittenPages, failed } = await rewriteExistingFiles(rewriteIO, plan.after.pages, p => rewriteCloudDbPage(p, plan))
        for (const p of rewrittenPages) for (const cb of [...extCbs]) { try { cb(p) } catch { /* 单回调失败不断链 */ } }
        toastRenameRewriteFailed(failed.map(f => f.path))
        return { newPath, rewrittenPages }
      } catch {
        incomplete()
        return { newPath, rewrittenPages: [] }
      }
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
    onDbExternalChange: (cb) => {
      dbCbs.add(cb)
      return () => { dbCbs.delete(cb) }
    },
    onStructureChange: () => () => { /* 无 watcher */ },
  }, run => withStructureLock('exclusive', run))
}
