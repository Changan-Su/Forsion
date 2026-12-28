// Owns the filesystem and the vault security boundary: path clamping, atomic writes,
// page discovery, and a self-write ledger so the watcher can ignore our own writes.

import { promises as fs, lstatSync } from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { withTrashLock } from './trashLock'
import type { TrashEntry } from '@amadeus-shared/ipc'
import { trashedTable } from '@amadeus-shared/db/trashedTable'
import { isTrashRecord, trashExpiry, type TrashPolicy } from '@amadeus-shared/trashPolicy'
import type { CompilerIO } from '@amadeus-shared/compiler'
import { isDrawingPath } from '@amadeus-shared/excalidraw/format'
import { attachmentPaths } from './attachmentPaths'
import { BareAttachmentIndex } from './bareAttachmentIndex'
import { vaultRel } from './vaultRel'
import { publishNew } from './publishNew'
import { renameAtomic, writeFileDurable } from './renameAtomic'

export interface VaultManagerHost {
  openDirectory?: () => Promise<string | null>
  logActivity?: (action: 'file.create', data: { f: string; b: number }) => void
  /** Network-facing local hosts must reject symlinks as well as lexical traversal. */
  strictPaths?: boolean
}

/** Runs before a move touches the disk. The move waits for it, then calls the returned release exactly once. */
type BeforeMoveHook = (from: string, to: string) => (() => void) | undefined | Promise<(() => void) | undefined>

/** 自写账本里的一笔。对象本身就是凭据:同一路径每写一次换一个。 */
export type SelfWrite = { readonly fingerprint: string; readonly generation: number }
const fingerprint = (text: string): string => createHash('sha256').update(text).digest('hex')
// A bounded cache: evicted echoes may trigger a harmless reread, never hide an edit.
const MAX_SELF_WRITES = 2048
const trashTransactions = new Map<string, Promise<unknown>>()

/** Windows accepts either separator. On POSIX a backslash can be part of a filename. */
export function bareAttachmentKey(ref: string): string | null {
  const r = ref.replace(/^<|>$/g, '').trim()
  return r.includes('/') || (process.platform === 'win32' && r.includes('\\')) ? null : r.toLowerCase()
}

export class VaultManager {
  constructor(private readonly host: VaultManagerHost = {}) {}
  readonly bareAttachments = new BareAttachmentIndex()
  private root: string | null = null
  private counter = 0
  private rootGeneration = 0
  /** absolutePath -> fingerprint of the last content WE wrote, used to suppress echo events in the watcher.
   *  每次写都换一个新对象:监听器拿对象本身当「读盘前是哪一笔账」的凭据(见 wasSelfWrite)。 */
  private lastWritten = new Map<string, SelfWrite>()
  /** 插件声明的文件类型扩展名(小写;经 listPlugins → setPluginFileExtensions 注入)。这些 .md 文件
   *  是插件的自定义类型(如 `.mindmap.md`)、不是笔记,须排出 listPages 免被 compiler 改写=毁档。 */
  private pluginExts: string[] = []
  /** 应用侧写盘钩子(云同步推送触发):自写走台账不进 watcher,同步引擎靠它感知应用内改动。 */
  private onMutate: ((rel: string, kind: 'write' | 'remove') => void) | null = null
  private onBeforeMove: BeforeMoveHook | null = null
  private moveQueue: Promise<void> = Promise.resolve()
  private migrationQueue: Promise<unknown> = Promise.resolve()
  private migrationActive = false
  private structuralJobs = new Set<Promise<unknown>>()

  /** Structural operations reject during the short upgrade window rather than
   * waiting while holding a file lock (which would deadlock migration publication). */
  private structural<T>(fn: () => Promise<T>): Promise<T> {
    if (this.migrationActive) return Promise.reject(new Error('A work-folder migration is in progress; retry the file operation shortly'))
    const job = fn()
    this.structuralJobs.add(job)
    void job.then(() => this.structuralJobs.delete(job), () => this.structuralJobs.delete(job))
    return job
  }
  withMigrationGuard<T>(fn: () => Promise<T>): Promise<T> {
    const job = this.migrationQueue.catch(() => {}).then(async () => {
      this.migrationActive = true
      try { await Promise.allSettled([...this.structuralJobs]); return await fn() }
      finally { this.migrationActive = false }
    })
    this.migrationQueue = job
    return job
  }
  private onMove: ((fromRel: string, toRel: string, kind?: 'file' | 'folder') => void | Promise<void>) | null = null
  private moveListeners = new Set<(root: string, fromRel: string, toRel: string) => void>()
  /** Observers of committed in-app moves (document ids follow them). Called after the move and its registration succeeded;
   *  an observer's error is logged, never fails the move. Paths are vault-relative with `/`. */
  addMoveListener(fn: (root: string, fromRel: string, toRel: string) => void): () => void {
    this.moveListeners.add(fn)
    return () => { this.moveListeners.delete(fn) }
  }

  setMutationHooks(
    onMutate: (rel: string, kind: 'write' | 'remove') => void,
    onMove: (fromRel: string, toRel: string, kind?: 'file' | 'folder') => void | Promise<void>,
    onBeforeMove?: BeforeMoveHook,
  ): void {
    this.onMutate = onMutate
    this.onMove = onMove
    this.onBeforeMove = onBeforeMove ?? null
  }

  private emitMutate(abs: string, kind: 'write' | 'remove'): void {
    if (!this.root) return
    const rel = path.relative(this.root, abs)
    if (!rel.split(path.sep).some(part => part.startsWith('.') || part === 'node_modules')) this.bareAttachments.invalidate()
    if (rel && !rel.startsWith('..')) this.onMutate?.(rel, kind)
  }

  /** Notify sync after verified exclusive migration copies. */
  reportCopiedFiles(rels: string[]): void { for (const rel of rels) this.emitMutate(this.resolveInVault(rel), 'write') }

  getRoot(): string | null {
    return this.root
  }

  setRoot(p: string | null): void {
    if (this.root !== p) {
      this.rootGeneration++
      this.lastWritten.clear()
      this.bareAttachments.invalidate()
    }
    this.root = p
  }

  /** 只选目录,不换根:换根由调用方在校验、等完在途写之后做(ipc.ts switchLocalVault)。 */
  async openDialog(): Promise<string | null> {
    return (await this.host.openDirectory?.()) ?? null
  }

  private requireRoot(): string {
    if (!this.root) throw new Error('No vault is open')
    return this.root
  }

  /** Resolve a vault-relative path, rejecting anything that escapes the vault root. */
  private resolveInVault(relOrSegs: string): string {
    const root = this.requireRoot()
    const abs = path.resolve(root, relOrSegs)
    const rel = path.relative(root, abs)
    if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
      if (abs !== root) throw new Error('Path escapes vault: ' + abs)
    }
    this.assertStrictPath(abs)
    return abs
  }

  /** Resolve each existing component before an I/O operation. The Unit root is
   * canonicalized once at construction; children may not redirect into host state. */
  private assertStrictPath(abs: string): void {
    if (!this.host.strictPaths) return
    const root = this.requireRoot()
    const rel = path.relative(root, abs)
    if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) throw new Error('Path escapes vault')
    let current = root
    for (const part of [root, ...rel.split(path.sep).filter(Boolean)]) {
      current = part === root ? root : path.join(current, part)
      try {
        if (lstatSync(current).isSymbolicLink()) throw new Error('Symlinks are not available in this vault')
      } catch (error: any) {
        if (error?.code === 'ENOENT') break
        throw error
      }
    }
  }

  /** Bound the number of outstanding directory reads, including across nested folders.
   * Carry the vault-relative prefix: on Windows this avoids resolving and folding
   * two full paths per leaf just to turn the result back into forward slashes. */
  private async scan(want: 'pages' | 'files' | 'folders' | 'tree', strict = false) {
    const root = this.requireRoot()
    const pages: string[] = [], files: string[] = [], folders: string[] = []
    const pending = ['']
    const read = async (dir: string): Promise<void> => {
      let entries: import('node:fs').Dirent[]
      try {
        entries = await fs.readdir(dir ? path.join(root, dir) : root, { withFileTypes: true })
      } catch (error) {
        // Strict callers must distinguish "unreadable" from "missing".
        if (strict) throw error
        return
      }
      const prefix = dir ? dir + '/' : ''
      for (const e of entries) {
        if (e.name.startsWith('.') || e.name === 'node_modules') continue
        if (e.isDirectory()) {
          const child = prefix + e.name
          pending.push(child)
          if (want === 'tree' || want === 'folders') folders.push(child)
        } else if (want !== 'folders' && e.isFile()) {
          if (this.isPagePath(e.name)) {
            if (want !== 'files') pages.push(prefix + e.name)
          } else if (want === 'files') files.push(prefix + e.name)
        }
      }
    }
    while (pending.length) await Promise.all(pending.splice(-8).map(read))
    return { pages: pages.sort(), folders: folders.sort(), files: files.sort() }
  }

  async listPageTree(): Promise<{ pages: string[]; folders: string[] }> {
    const { pages, folders } = await this.scan('tree')
    return { pages, folders }
  }

  /** All page (.md) files, vault-relative.
   *  `*.excalidraw.md`(Excalidraw 画板)磁盘上虽是 .md,却绝不是笔记:放进来就会被笔记树收录、被
   *  compiler 当页面解析,一存就把插件的载荷改写成 `<!-- a id -->` 块 + amadeus_* frontmatter
   *  —— 对 Obsidian 侧即毁档。页面侧的消费方(树/索引/搜索/反链/tags)全从这一个口取,挡这里就够。 */
  async listPages(): Promise<string[]> {
    return (await this.scan('pages')).pages
  }

  /** 「这条路径算不算一篇笔记」的**单一判据** —— listPages 与「写盘后要不要更索引」共用这一份。
   *  两处各写各的话,插件文件类型(`.mindmap.md` 等)一边被排掉、另一边被当页面读进索引,
   *  正是本仓明令要挡的那件事(见 listPages 顶注:页面侧消费方全从这一个口取)。 */
  isPagePath(rel: string): boolean {
    const n = rel.replace(/\\/g, '/')
    return n.endsWith('.md') && !isDrawingPath(n) && !this.isPluginFile(n)
  }

  /** All non-page files (attachments/.db/画板/思维导图/插件文件类型/…), vault-relative — for the vault tree. */
  async listFiles(strict = false): Promise<string[]> {
    return (await this.scan('files', strict)).files
  }

  /** 由 listPlugins 注入插件声明的文件类型扩展名(见 pluginExts)。 */
  setPluginFileExtensions(exts: string[]): void {
    this.pluginExts = exts.map((e) => e.toLowerCase()).filter(Boolean)
  }

  /** 该文件名是否命中某个插件声明的文件类型扩展名(小写后缀匹配)。 */
  private isPluginFile(name: string): boolean {
    if (!this.pluginExts.length) return false
    const n = name.toLowerCase()
    return this.pluginExts.some((ext) => n.endsWith(ext))
  }

  /** 监听器读盘**之前**取:这个路径眼下那笔自写账,读完原样传回 wasSelfWrite。 */
  selfWriteEntry(abs: string): SelfWrite | undefined {
    return this.lastWritten.get(abs)
  }

  /** True if `content` matches what we last wrote to `abs` (i.e. not an external edit).
   *  对不上 = 这次读回来的不是我们写的,那笔账作废:之后别人再原样改回,照样是外部改动(还按旧账压掉,订阅方就停在中间那一版)。
   *  只作废读盘前就在的那一笔(`seen`)—— 读盘途中我们自己新记的账不能删(删了,新写的回声就被报成外部改动)。
   *  报不报只看对不对得上**现在**的账,不认 `seen` 的内容:读盘途中账变了、读回来的是我们早先写的那份时照报。
   *  多报只是让订阅方多重读一遍;不报,则可能漏掉这段时间里别人那次改动的唯一通知(chokidar 会丢掉 50ms 内的后续事件)。 */
  wasSelfWrite(abs: string, content: string, seen: SelfWrite | undefined): boolean {
    const entry = this.lastWritten.get(abs)
    if (entry?.generation === this.rootGeneration && entry.fingerprint === fingerprint(content)) return true
    if (entry && entry === seen) this.lastWritten.delete(abs)
    return false
  }

  private rememberWrite(abs: string, text: string, generation: number): void {
    if (generation !== this.rootGeneration) return
    this.lastWritten.delete(abs)
    this.lastWritten.set(abs, { fingerprint: fingerprint(text), generation })
    while (this.lastWritten.size > MAX_SELF_WRITES) this.lastWritten.delete(this.lastWritten.keys().next().value!)
  }

  private forgetTree(abs: string): void {
    for (const key of this.lastWritten.keys()) {
      const rel = path.relative(abs, key)
      if (!rel || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))) this.lastWritten.delete(key)
    }
  }

  absPath(pagePath: string): string {
    return this.resolveInVault(pagePath)
  }

  private async atomicWrite(abs: string, data: string): Promise<void> {
    const generation = this.rootGeneration
    // 仪器(2026-09-06):凭空出现的文件(本地库里的 `<云名>/X.md`、改名后复活的旧名空白页)全是
    // 应用自己写出来的 0 字节/骨架文件,但活动日志只记 note.create/note.edit,看不见「谁在往一个不存在
    // 的路径写」。这里对**新建**(写前不存在)记一条 file.create f=… b=字节数,下次不用再推演世界。
    const existed = await fs.access(abs).then(() => true, () => false)
    await fs.mkdir(path.dirname(abs), { recursive: true })
    await writeFileDurable(abs, `${abs}.tmp-${process.pid}-${Date.now()}-${this.counter++}`, data) // 名字形状 watcher 认得出
    this.rememberWrite(abs, data, generation)
    if (!existed && this.root) this.host.logActivity?.('file.create', { f: path.relative(this.root, abs), b: Buffer.byteLength(data) })
    this.emitMutate(abs, 'write')
  }

  /** 仅新建(writeTextFile 的 create 语义,Codex 复核返修 P1-1 / P0-2):文件已在 → 抛 EEXIST、一个字节不动。
   *  `wx` 独占创建由内核保证原子 —— 同名的两发(两个窗口 / 两个进程)只有一个建得成,另一个拿到 EEXIST;
   *  「先查在不在、再写」那种两步做法在两步之间会被别人抢先,后写的整份盖掉先写的。 */
  async createTextFile(rel: string, text: string): Promise<void> {
    const generation = this.rootGeneration
    const abs = this.resolveInVault(rel)
    await fs.mkdir(path.dirname(abs), { recursive: true })
    await fs.writeFile(abs, text, { encoding: 'utf8', flag: 'wx' })
    this.rememberWrite(abs, text, generation)
    if (this.root) this.host.logActivity?.('file.create', { f: path.relative(this.root, abs), b: Buffer.byteLength(text) })
    this.emitMutate(abs, 'write')
  }

  /** Write a UTF-8 text file at a vault-relative path (clamped + atomic;供 .db 等非页面文件写回)。 */
  async writeTextFile(rel: string, text: string): Promise<void> {
    await this.atomicWrite(this.resolveInVault(rel), text)
  }

  /** Overwrite a binary file in place at a vault-relative path (clamped + atomic;供 PDF 批注写回等)。
   *  与 writeAsset 不同:不重命名、不落 .amadeus/,原地覆盖既有文件;emit mutate 让同步/watcher 重传。 */
  async writeVaultBytes(rel: string, bytes: Uint8Array): Promise<void> {
    const abs = this.resolveInVault(rel) // 越界即抛
    await fs.mkdir(path.dirname(abs), { recursive: true })
    await writeFileDurable(abs, `${abs}.tmp-${process.pid}-${Date.now()}-${this.counter++}`, bytes)
    this.emitMutate(abs, 'write')
  }

  /** Create a binary file that must not exist yet (doc:commit with expected null). Temp file + fsync, then a hard link onto
   *  the target, which fails with EEXIST instead of replacing a file someone created meanwhile. Volumes without hard links
   *  fall back to an exclusive copy. Returns false when the target exists. */
  async createVaultBytes(rel: string, bytes: Uint8Array): Promise<boolean> {
    const abs = this.resolveInVault(rel)
    await fs.mkdir(path.dirname(abs), { recursive: true })
    const tmp = `${abs}.tmp-${process.pid}-${Date.now()}-${this.counter++}`
    const handle = await fs.open(tmp, 'wx')
    try {
      try { await handle.writeFile(bytes); await handle.sync() } finally { await handle.close() }
      try { await publishNew(tmp, abs) }
      catch (e) { if ((e as NodeJS.ErrnoException)?.code === 'EEXIST') return false; throw e }
    } finally { await fs.rm(tmp, { force: true }).catch(() => {}) }
    if (this.root) this.host.logActivity?.('file.create', { f: path.relative(this.root, abs), b: bytes.byteLength })
    this.emitMutate(abs, 'write')
    return true
  }

  /** Read a vault file's raw bytes by vault-relative path (clamped;供 PDF 阅读器 getDocument({data}))。 */
  async readVaultBytes(rel: string): Promise<Uint8Array> {
    const abs = this.resolveInVault(rel) // 越界即抛
    return fs.readFile(abs)
  }

  /** Kind / size / times of a vault-relative path (ctx.app.stat). Missing (ENOENT / ENOTDIR) → null; escaping the
   *  vault and every other IO error throw — "could not read" must not look like "not there". ctime = birthtime
   *  (Node's ctimeMs is the inode-change time, not creation); 0 = the file system doesn't record it → null. */
  async statEntry(rel: string): Promise<{ kind: 'file' | 'folder'; size: number; mtime: number; ctime: number | null } | null> {
    const abs = this.resolveInVault(rel) // 越界即抛
    let st: import('node:fs').Stats
    try {
      st = await fs.stat(abs)
    } catch (e: any) {
      if (e?.code === 'ENOENT' || e?.code === 'ENOTDIR') return null
      throw e
    }
    const folder = st.isDirectory()
    const born = Number.isFinite(st.birthtimeMs) && st.birthtimeMs > 0 ? st.birthtimeMs : null
    return { kind: folder ? 'folder' : 'file', size: folder ? 0 : st.size, mtime: st.mtimeMs, ctime: born }
  }

  /** Write a binary asset under the page's .amadeus/ folder; returns its page-relative path. */
  async writeAsset(pagePath: string, fileName: string, bytes: Uint8Array): Promise<string> {
    const root = this.requireRoot()
    const folderAbs = path.resolve(root, path.dirname(pagePath))
    const ext = (path.extname(fileName) || '.png').toLowerCase().replace(/[^.a-z0-9]/g, '')
    const stem =
      path.basename(fileName, path.extname(fileName)).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'img'
    const unique = `${stem}-${Date.now().toString(36)}-${(this.counter++).toString(36)}${ext || '.png'}`
    const assetsAbs = path.join(folderAbs, '.amadeus')
    const fileAbs = path.join(assetsAbs, unique)

    const rel = path.relative(root, fileAbs)
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Asset escapes vault')
    this.assertStrictPath(fileAbs)

    await fs.mkdir(assetsAbs, { recursive: true })
    await fs.writeFile(fileAbs, bytes)
    this.emitMutate(fileAbs, 'write')
    return `.amadeus/${unique}`
  }

  /** Import a dragged-in file to the configured location, keeping its name (de-duped on collision).
   *  mode: attachments=<pageDir>/attachments/;same=<pageDir>/;vault=<folder>/ (vault-relative). */
  async writeAttachment(
    pagePath: string,
    fileName: string,
    bytes: Uint8Array,
    opts: { mode: 'attachments' | 'same' | 'vault'; folder: string },
  ): Promise<{ pageRel: string; base: string }> {
    this.requireRoot() // 无 vault 即抛
    const safeName = (path.basename(fileName) || 'file').replace(/[\\/]/g, '') // 保留原名(允许空格/中文)
    const { destDirRel } = attachmentPaths(pagePath, safeName, opts) // destDir 与文件名无关,可先算
    const absDir = this.resolveInVault(destDirRel || '.')
    await fs.mkdir(absDir, { recursive: true })

    for (;;) {
      const base = await this.uniqueName(absDir, safeName)
      const { pageRel } = attachmentPaths(pagePath, base, opts)
      const abs = path.join(absDir, base)
      let handle: Awaited<ReturnType<typeof fs.open>>
      try { handle = await fs.open(abs, 'wx') }
      catch (error: any) { if (error?.code === 'EEXIST') continue; throw error }
      try {
        await handle.writeFile(bytes)
        await handle.close()
      } catch (error) {
        await handle.close().catch(() => {})
        await fs.unlink(abs).catch(() => {}) // Only remove the file exclusively created by this call.
        throw error
      }
      this.emitMutate(abs, 'write')
      return { pageRel, base }
    }
  }

  /** Resolve an attachment ref (page-relative path OR bare basename) to an absolute path, vault-clamped. */
  async resolveAttachment(pagePath: string, ref: string): Promise<string | null> {
    const root = this.requireRoot()
    // Standalone views and CAS rereads pass the resolved path twice. That is a file
    // identity, not a reference: take it literally, and never fall back to a
    // same-named file elsewhere, whose path would then become the write target.
    if (pagePath && pagePath.replace(/\\/g, '/') === ref.replace(/\\/g, '/')) {
      return this.checkedAttachment(root, path.resolve(root, ref))
    }
    const r = ref.replace(/^<|>$/g, '').trim()
    // 文件名可含裸 '%'(如 "100% done.png"),decodeURIComponent 会抛 → 原样回退。
    const safeDecode = (s: string): string => { try { return decodeURIComponent(s) } catch { return s } }
    let abs: string
    const key = bareAttachmentKey(ref)
    if (key === null) {
      abs = path.resolve(root, path.dirname(pagePath), safeDecode(r))
      // 页相对解析落空 → 回退按 vault 根解析:笔记里也会写完整 vault 相对路径。
      try {
        await fs.access(abs)
      } catch {
        const rootAbs = path.resolve(root, safeDecode(r))
        try {
          await fs.access(rootAbs)
          abs = rootAbs
        } catch {
          /* 两处都不存在:保留页相对语义,由调用方按 missing 处理 */
        }
      }
    } else {
      return (await this.resolveBareAttachments(new Set([key])))[0] ?? null
    }
    return this.checkedAttachment(root, abs)
  }

  private checkedAttachment(root: string, abs: string): string | null {
    const rel = path.relative(root, abs)
    if (rel.startsWith('..') || path.isAbsolute(rel)) return null
    try { this.assertStrictPath(abs) } catch { return null }
    return abs
  }

  /** A collision-free filename inside `absDir` (adds "-1", "-2"… before the extension).
   *  复合后缀类型(内置的 `x.excalidraw.md`,以及插件声明的 `x.mindmap.md` 一类)必须整段视为扩展名:
   *  按 path.extname 只认最后一段 `.md`,撞名会写出 `x.mindmap-1.md` —— 后缀一破就掉出该类型的判定、
   *  混回笔记树被 page compiler 当普通笔记改写 = 毁档(Codex)。
   *  插件声明的后缀走 pluginExts(listPlugins 注入),所以新插件的复合后缀自动受同一保护。 */
  private async uniqueName(absDir: string, name: string): Promise<string> {
    const lower = name.toLowerCase()
    // 最长匹配优先:`.excalidraw.md` 与 `.md` 同时命中时要取长的那个。
    const composite = ['.excalidraw.md', '.notebook.md', ...this.pluginExts]
      .filter((s) => lower.endsWith(s))
      .sort((a, b) => b.length - a.length)[0]
    const ext = composite ?? path.extname(name)
    const stem = name.slice(0, name.length - ext.length) || 'file'
    for (let i = 0; i < 1000; i++) {
      const candidate = i === 0 ? name : `${stem}-${i}${ext}`
      try {
        await fs.access(path.join(absDir, candidate))
      } catch {
        return candidate // doesn't exist → free
      }
    }
    return `${stem}-${Date.now().toString(36)}${ext}`
  }

  /** One traversal per preview, with the same first-match DFS order as single
   * attachment reads. Stop as soon as every requested basename has been found. */
  async resolveBareAttachments(keys: ReadonlySet<string>): Promise<string[]> {
    const root = this.requireRoot()
    const pending = new Set(keys)
    const found: string[] = []
    const walk = async (dir: string): Promise<void> => {
      let entries: import('node:fs').Dirent[]
      try {
        entries = await fs.readdir(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const e of entries) {
        if (e.name.startsWith('.') || e.name === 'node_modules') continue
        if (e.isDirectory()) {
          await walk(path.join(dir, e.name))
        } else if (e.isFile() && pending.delete(e.name.toLowerCase())) {
          const abs = this.checkedAttachment(root, path.join(dir, e.name))
          if (abs) found.push(abs)
        }
        if (!pending.size) return
      }
    }
    if (pending.size) await walk(root)
    return found
  }

  /** All sub-folders, vault-relative, ignoring dot-dirs and node_modules. */
  async listFolders(): Promise<string[]> {
    return (await this.scan('folders')).folders
  }

  /** Names (not paths) of the immediate children of a vault-relative dir ('' = root). */
  async listChildren(relDir: string): Promise<string[]> {
    const abs = relDir ? this.resolveInVault(relDir) : this.requireRoot()
    try {
      return await fs.readdir(abs)
    } catch {
      return []
    }
  }

  async pathExists(rel: string): Promise<boolean> {
    try {
      await fs.access(this.resolveInVault(rel))
      return true
    } catch {
      return false
    }
  }

  /** Create a folder (recursive). */
  async makeDir(rel: string): Promise<void> {
    const created = await fs.mkdir(this.resolveInVault(rel), { recursive: true })
    if (created) this.bareAttachments.invalidate()
  }

  /** Move/rename a file or folder within the vault (both ends clamped). */
  moveEntry(srcRel: string, dstRel: string, collisionMessage?: string): Promise<void> {
    return this.structural(() => {
      const work = this.moveQueue.then(() => this.performMove(srcRel, dstRel, collisionMessage))
      this.moveQueue = work.catch(() => {})
      return work
    })
  }

  private async performMove(srcRel: string, dstRel: string, collisionMessage?: string): Promise<void> {
    const srcAbs = this.resolveInVault(srcRel)
    const dstAbs = this.resolveInVault(dstRel)
    let caseAlias = false
    if (collisionMessage && await this.pathExists(dstRel)) {
      const sourceParent = path.dirname(srcAbs)
      const sourceName = path.basename(srcAbs)
      const targetName = path.basename(dstAbs)
      // Restrict aliases to a rename within the same directory spelling. On a
      // case-insensitive volume both paths resolve, but only the source name is listed.
      // Distinct directory entries still collide, even if they are hard links to the same file.
      if (sourceParent === path.dirname(dstAbs) && sourceName !== targetName && sourceName.toLowerCase() === targetName.toLowerCase()) {
        const names = await fs.readdir(sourceParent)
        caseAlias = names.includes(sourceName) && !names.includes(targetName)
      }
      if (!caseAlias) throw new Error(collisionMessage)
    }
    await fs.mkdir(path.dirname(dstAbs), { recursive: true })
    const movedKind = (await fs.stat(srcAbs)).isDirectory() ? 'folder' : 'file'
    const wasFree = !(await this.pathExists(dstRel))
    const finishMove = await this.onBeforeMove?.(srcRel, dstRel)
    try {
    // The hook may write to disk first. Another program can take the target name during that time.
    if ((collisionMessage || wasFree) && !caseAlias && await this.pathExists(dstRel)) throw new Error(collisionMessage ?? 'Name conflict')
    await fs.rename(srcAbs, dstAbs)
    this.bareAttachments.invalidate()
    this.forgetTree(srcAbs)
    if (this.onMove && this.root) {
      const from = path.relative(this.root, srcAbs)
      const to = path.relative(this.root, dstAbs)
      if (!from.startsWith('..') && !to.startsWith('..')) {
        try { await this.onMove(from, to, movedKind) }
        catch (error) {
          // The local registration failed before cloud mutation was queued.
          // Restore the source so the renderer can safely keep its old path.
          if (caseAlias || !(await this.pathExists(srcRel))) {
            await fs.rename(dstAbs, srcAbs)
            this.bareAttachments.invalidate()
          }
          throw error
        }
      }
    }
    if (this.root && this.moveListeners.size) {
      const from = vaultRel(path.relative(this.root, srcAbs)), to = vaultRel(path.relative(this.root, dstAbs))
      if (!from.startsWith('..') && !to.startsWith('..')) {
        for (const fn of this.moveListeners) { try { fn(this.root, from, to) } catch (error) { console.warn('[amadeus] move listener failed', error) } }
      }
    }
    } finally { finishMove?.() }
  }

  /** Recursively remove a file or folder within the vault (never the root). */
  removeEntry(rel: string): Promise<void> { return this.structural(() => this.performRemoveEntry(rel)) }

  private async performRemoveEntry(rel: string): Promise<void> {
    const abs = this.resolveInVault(rel)
    if (abs === this.requireRoot()) throw new Error('Refusing to remove the vault root')
    await fs.rm(abs, { recursive: true, force: true })
    this.forgetTree(abs)
    this.emitMutate(abs, 'remove')
  }

  // ── 回收站(.trash):删除默认可恢复。点开头目录被扫描/索引天然跳过 → 树/搜索/链接全免疫。
  //    布局:扁平存放(撞名加 " (N)")+ .meta.json 记原相对路径与删除时间,恢复按 meta 回原位。 ──

  /** All trash operations share a vault transaction, including independent hosts.
   * The lock lives outside .trash so emptyTrash cannot delete a held lock. */
  private trashTransaction<T>(fn: () => Promise<T>): Promise<T> {
    const root = this.requireRoot()
    return this.structural(async () => {
      const key = await fs.realpath(root)
      const previous = trashTransactions.get(key) ?? Promise.resolve()
      const run = previous.catch(() => {}).then(() => withTrashLock(key, async () => {
        if (this.root !== root) throw new Error('Vault changed before trash operation')
        return fn()
      }))
      trashTransactions.set(key, run)
      try { return await run }
      finally { if (trashTransactions.get(key) === run) trashTransactions.delete(key) }
    })
  }

  private trashDir(): string {
    return this.resolveInVault('.trash')
  }

  /** trash 条目名来自渲染端,须为纯 basename(防路径穿越)。 */
  private trashItemAbs(name: string): string {
    if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\\')) {
      throw new Error('Bad trash entry name')
    }
    return this.resolveInVault(path.join('.trash', name))
  }

  private async readTrashMeta(): Promise<Record<string, { original: string; deletedAt: number }>> {
    try {
      const raw = JSON.parse(await fs.readFile(path.join(this.trashDir(), '.meta.json'), 'utf8')) as unknown
      return raw && typeof raw === 'object' ? (raw as Record<string, { original: string; deletedAt: number }>) : {}
    } catch (error: any) {
      if (error?.code === 'ENOENT') return {}
      throw error // Corrupt/unreadable metadata must never be replaced with an empty index.
    }
  }

  private async writeTrashMeta(meta: Record<string, { original: string; deletedAt: number }>): Promise<void> {
    await fs.mkdir(this.trashDir(), { recursive: true })
    const dest = path.join(this.trashDir(), '.meta.json')
    const temp = `${dest}.${randomUUID()}.tmp`
    try {
      const handle = await fs.open(temp, 'wx')
      try { await handle.writeFile(`${JSON.stringify(meta, null, 2)}\n`); await handle.sync() }
      finally { await handle.close() }
      await renameAtomic(temp, dest)
    } finally { await fs.unlink(temp).catch(() => {}) }
  }

  /** 撞名找空位:在扩展名前追加 " (N)"。probe 返回 true = 已占用。 */
  private async freeName(base: string, probe: (candidate: string) => Promise<boolean>): Promise<string> {
    let name = base
    for (let i = 2; await probe(name); i++) {
      const ext = path.extname(base)
      name = `${base.slice(0, base.length - ext.length)} (${i})${ext}`
    }
    return name
  }

  /** 移入回收站(文件或文件夹)。`expectedRoot`:轮到它时打开的必须还是这个库(内容拓展退订按库核过摘要,换了库就不挪)。 */
  trashEntry(rel: string, expectedRoot?: string): Promise<void> { return this.trashTransaction(() => this.performTrashEntry(rel, expectedRoot)) }

  private async performTrashEntry(rel: string, expectedRoot?: string): Promise<void> {
    if (expectedRoot !== undefined && this.getRoot() !== expectedRoot) throw new Error('The vault changed')
    const srcAbs = this.resolveInVault(rel)
    if (srcAbs === this.requireRoot()) throw new Error('Refusing to trash the vault root')
    await fs.mkdir(this.trashDir(), { recursive: true })
    const name = randomUUID()
    const meta = await this.readTrashMeta()
    // Write-ahead identity: even termination immediately after rename preserves
    // the original path. A prepared record without a file is harmless/invisible.
    meta[name] = { original: rel.replace(/\\/g, '/'), deletedAt: Date.now() }
    await this.writeTrashMeta(meta)
    await fs.rename(srcAbs, this.trashItemAbs(name))
    this.forgetTree(srcAbs)
    this.emitMutate(srcAbs, 'remove')
  }

  listTrash(): Promise<TrashEntry[]> {
    return this.trashTransaction(() => this.performListTrash())
  }

  private async performListTrash(): Promise<TrashEntry[]> {
    let entries
    try {
      entries = await fs.readdir(this.trashDir(), { withFileTypes: true })
    } catch {
      return []
    }
    const meta = await this.readTrashMeta()
    const out: TrashEntry[] = []
    for (const e of entries) {
      if (e.name.startsWith('.meta.json')) continue
      // 无 meta 的孤儿(外部塞进来的)也可见可恢复,原位视为 vault 根同名
      out.push({ name: e.name, original: meta[e.name]?.original ?? e.name, deletedAt: meta[e.name]?.deletedAt ?? 0, dir: e.isDirectory(), ...(await trashedTable(e.name, () => fs.readFile(this.trashItemAbs(e.name), 'utf8'))) })
    }
    out.sort((a, b) => b.deletedAt - a.deletedAt)
    return out
  }

  /** 恢复:回 meta 记录的原位(父目录补建);原位被占在文件名后加 " (N)"。返回恢复后的相对路径。 */
  restoreTrash(name: string): Promise<string> { return this.trashTransaction(() => this.performRestoreTrash(name)) }

  private async performRestoreTrash(name: string): Promise<string> {
    const root = this.requireRoot()
    const srcAbs = this.trashItemAbs(name)
    const meta = await this.readTrashMeta()
    const original = (meta[name]?.original ?? name).replace(/\\/g, '/')
    const occupied = async (rel: string): Promise<boolean> => {
      try {
        await fs.access(path.resolve(root, rel))
        return true
      } catch {
        return false
      }
    }
    const dir = original.includes('/') ? original.slice(0, original.lastIndexOf('/')) : ''
    const base = await this.freeName(original.slice(original.lastIndexOf('/') + 1), (n) => occupied(dir ? `${dir}/${n}` : n))
    const dstRel = dir ? `${dir}/${base}` : base
    const dstAbs = this.resolveInVault(dstRel)
    await fs.mkdir(path.dirname(dstAbs), { recursive: true })
    await fs.rename(srcAbs, dstAbs)
    this.bareAttachments.invalidate()
    delete meta[name]
    await this.writeTrashMeta(meta)
    this.emitMutate(dstAbs, 'write')
    return dstRel
  }

  /** 彻底删除单条。 */
  deleteTrashEntry(name: string): Promise<void> { return this.trashTransaction(() => this.performDeleteTrashEntry(name)) }

  private async performDeleteTrashEntry(name: string): Promise<void> {
    await fs.rm(this.trashItemAbs(name), { recursive: true, force: true })
    const meta = await this.readTrashMeta()
    if (meta[name]) {
      delete meta[name]
      await this.writeTrashMeta(meta)
    }
  }

  /** 清空回收站。 */
  emptyTrash(): Promise<void> {
    return this.trashTransaction(() => fs.rm(this.trashDir(), { recursive: true, force: true }))
  }

  /** 删掉到期的条目,返回删了几条。只认账本里有删除时间的:没有记录的文件可能是 Obsidian 等别的应用放进来的,不知道放了多久,不碰。
   *  账本读不出就抛,这一轮什么都不删。`.trash` 是软链也不删:那是别处的目录。
   *  policy 轮到它时才读:排队期间用户可能刚改成「从不」。 */
  purgeExpiredTrash(readPolicy: () => Promise<TrashPolicy | null>, expectedRoot: string, now = Date.now()): Promise<number> {
    return this.trashTransaction(async () => {
      if (this.root !== expectedRoot) return 0
      const dir = this.trashDir() // 先定下目录:中途换了库也不会按名字删到另一个库里
      if (!(await fs.lstat(dir).catch(() => null))?.isDirectory()) return 0
      const present = new Set(await fs.readdir(dir))
      const meta = await this.readTrashMeta()
      const policy = await readPolicy()
      if (!policy?.days || Array.isArray(meta)) return 0
      let removed = 0
      let changed = false
      for (const [name, rec] of Object.entries(meta)) {
        if (this.root !== expectedRoot) return removed
        if (!isTrashRecord(rec)) continue
        // 文件已经不在的记录一起清掉:留着的话,以后放进来的同名文件会被当成它、提前删掉。
        if (!present.has(name)) { delete meta[name]; changed = true; continue }
        const at = trashExpiry(rec.deletedAt, policy)
        if (at === null || now < at || name.startsWith('.meta.json') || path.basename(name) !== name) continue
        try { await fs.rm(path.join(dir, name), { recursive: true, force: true }) } catch { continue } // 被占用:下一轮再删
        delete meta[name]
        changed = true
        removed++
      }
      if (changed && this.root === expectedRoot) await this.writeTrashMeta(meta)
      return removed
    })
  }

  /** A CompilerIO bound to a page's folder (paths are relative to that folder). */
  pageIO(pagePath: string): CompilerIO {
    const root = this.requireRoot()
    const folderAbs = path.resolve(root, path.dirname(pagePath))
    const folderRel = path.relative(root, folderAbs)
    if (folderRel.startsWith('..') || path.isAbsolute(folderRel)) {
      throw new Error('Page escapes vault: ' + pagePath)
    }
    const within = (name: string): string => {
      const abs = path.resolve(folderAbs, name)
      const rel = path.relative(folderAbs, abs)
      if (rel.startsWith('..') || path.isAbsolute(rel)) {
        throw new Error('Block path escapes page folder: ' + name)
      }
      this.assertStrictPath(abs)
      return abs
    }
    return {
      readFile: (n) => fs.readFile(within(n), 'utf8'),
      writeFile: (n, d) => this.atomicWrite(within(n), d),
      deleteFile: async (n) => {
        try {
          await fs.unlink(within(n))
          this.lastWritten.delete(within(n))
          this.emitMutate(within(n), 'remove')
        } catch {
          /* already gone */
        }
      },
      exists: async (n) => {
        try {
          await fs.access(within(n))
          return true
        } catch {
          return false
        }
      },
      listDir: async (rel) => {
        try {
          return await fs.readdir(rel ? within(rel) : folderAbs)
        } catch {
          return []
        }
      },
      removeEmptyDir: async (rel) => {
        try {
          await fs.rmdir(within(rel))
          this.forgetTree(within(rel))
          this.emitMutate(within(rel), 'remove')
        } catch {
          /* already gone */
        }
      },
    }
  }
}
