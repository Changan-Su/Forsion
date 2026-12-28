// 移植自 desktop/electron/amadeus/fs/vaultManager.ts。逻辑照搬,只换 IO:
//  node:fs → ./fsAdapter(Capacitor Filesystem);node:path → path-browserify;删 electron.dialog;
//  atomicWrite 直写(Android rename 不覆盖已存在文件,故不用 tmp+rename);process.platform→false。
// 虚拟绝对根 = '/vault'(见 mobileAmadeusBridge)。
import path from 'path-browserify'
import { fs, type Dirent } from './fsAdapter'
import type { TrashEntry } from '@amadeus-shared/ipc'
import { trashedTable } from '@amadeus-shared/db/trashedTable'
import { isTrashRecord, trashExpiry, type TrashPolicy } from '@amadeus-shared/trashPolicy'
import type { CompilerIO } from '@amadeus-shared/compiler'
import { isDrawingPath } from '@amadeus-shared/excalidraw/format'
import { attachmentPaths } from './attachmentPaths'

export class VaultManager {
  /** pluginExts:插件声明的文件后缀(小写),由 mobile/src/main.tsx 在建桥**之前**从各插件 manifest 清点好
   *  (pluginHost.fileExtensions)。给的是取值函数:装 / 卸插件后名单会变,这里每次现取。 */
  constructor(private readonly pluginExts: () => string[] = () => []) {}

  private root: string | null = null
  private counter = 0
  private lastWritten = new Map<string, string>()

  getRoot(): string | null { return this.root }
  setRoot(p: string): void { this.root = p }

  private requireRoot(): string {
    if (!this.root) throw new Error('No vault is open')
    return this.root
  }

  private resolveInVault(relOrSegs: string): string {
    const root = this.requireRoot()
    const abs = path.resolve(root, relOrSegs)
    const rel = path.relative(root, abs)
    if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
      if (abs !== root) throw new Error('Path escapes vault: ' + abs)
    }
    return abs
  }

  private async collectFiles(pred: (name: string) => boolean): Promise<string[]> {
    const root = this.requireRoot()
    const out: string[] = []
    const walk = async (dir: string): Promise<void> => {
      let entries: Dirent[]
      try { entries = await fs.readdir(dir, { withFileTypes: true }) } catch { return }
      for (const e of entries) {
        if (e.name.startsWith('.') || e.name === 'node_modules') continue
        const abs = path.join(dir, e.name)
        if (e.isDirectory()) await walk(abs)
        else if (e.isFile() && pred(e.name)) out.push(path.relative(root, abs))
      }
    }
    await walk(root)
    return out.sort()
  }

  /** 「这条路径算不算一篇笔记」的单一判据(desktop vaultManager.isPagePath 同款):白板(.excalidraw.md)与插件声明的
   *  文件类型(`.deck.md` 等)磁盘上是 .md,却绝不是笔记 —— 进了 pages 就被索引 / 改名重写 / 笔记编辑器按笔记的写法
   *  改写 = 毁档。页面侧的消费方(树 / 索引 / 搜索 / 反链)全从 listPages 取,索引的单篇更新也问这里(VaultIndex.update)。 */
  isPagePath(rel: string): boolean {
    const n = rel.replace(/\\/g, '/')
    const lower = n.toLowerCase()
    return n.endsWith('.md') && !isDrawingPath(n) && !this.pluginExts().some((ext) => lower.endsWith(ext))
  }
  async listPages(): Promise<string[]> { return this.collectFiles((n) => this.isPagePath(n)) }
  /** 笔记以外的全部文件(附件 / .db / 白板 / 插件文件类型),给文件树用:插件文件挪出 pages 之后还得在树上看得见。 */
  async listFiles(): Promise<string[]> { return this.collectFiles((n) => !this.isPagePath(n)) }

  wasSelfWrite(abs: string, content: string): boolean { return this.lastWritten.get(abs) === content }

  absPath(pagePath: string): string { return this.resolveInVault(pagePath) }

  /** VaultIndex 读文件用(移动端 fs 只 utf8)。 */
  readTextAbs(abs: string): Promise<string> { return fs.readFile(abs, 'utf8') }

  private async atomicWrite(abs: string, data: string): Promise<void> {
    // 移动端:Capacitor writeFile(recursive) 直接写;不用 tmp+rename(Android rename 不覆盖已存在)。
    await fs.writeFile(abs, data)
    this.lastWritten.set(abs, data)
  }

  async writeTextFile(rel: string, text: string): Promise<void> {
    await this.atomicWrite(this.resolveInVault(rel), text)
  }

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
    await fs.mkdir(assetsAbs, { recursive: true })
    await fs.writeFile(fileAbs, bytes)
    return `.amadeus/${unique}`
  }

  async writeAttachment(
    pagePath: string,
    fileName: string,
    bytes: Uint8Array,
    opts: { mode: 'attachments' | 'same' | 'vault'; folder: string },
  ): Promise<{ pageRel: string; base: string }> {
    this.requireRoot()
    const safeName = (path.basename(fileName) || 'file').replace(/[\\/]/g, '')
    const { destDirRel } = attachmentPaths(pagePath, safeName, opts)
    const absDir = this.resolveInVault(destDirRel || '.')
    await fs.mkdir(absDir, { recursive: true })
    const base = await this.uniqueName(absDir, safeName)
    const { fileVaultRel, pageRel } = attachmentPaths(pagePath, base, opts)
    const abs = this.resolveInVault(fileVaultRel)
    await fs.writeFile(abs, bytes)
    return { pageRel, base }
  }

  /** 解析结果要用作表的写回地址时，只有确认缺失才可继续找同名文件。 */
  async resolveAttachment(pagePath: string, ref: string, opts?: { strict?: boolean }): Promise<string | null> {
    const root = this.requireRoot()
    // 独立视图和重读把已解析的路径传两遍:这是文件身份,不是引用(桌面 vaultManager 同款)。按原文只认这一个文件,
    // 不去试页相对或全库同名 —— 那会把另一份文件的路径当成写回地址。
    if (pagePath && pagePath === ref) {
      const exact = path.resolve(root, pagePath)
      const exactRel = path.relative(root, exact)
      return exactRel.startsWith('..') || path.isAbsolute(exactRel) ? null : exact
    }
    const r = ref.replace(/^<|>$/g, '').trim()
    const safeDecode = (s: string): string => { try { return decodeURIComponent(s) } catch { return s } }
    let abs: string
    const looksLikePath = r.includes('/') // 移动端(Android)无 win32 '\\' 分隔
    if (looksLikePath) {
      const pageDirAbs = path.resolve(root, path.dirname(pagePath))
      abs = path.resolve(pageDirAbs, safeDecode(r))
      // 页相对落空 → 回退按 vault 根解析(桌面 vaultManager 同款):笔记里也会写完整 vault 相对路径。
      const exists = async (candidate: string): Promise<boolean> => {
        if (opts?.strict) return (await this.statEntry(candidate)) !== null
        try { await fs.access(candidate); return true } catch { return false }
      }
      if (!await exists(abs)) {
        const rootAbs = path.resolve(root, safeDecode(r))
        if (await exists(rootAbs)) abs = rootAbs
      }
    } else {
      const found = await this.findByBasename(root, r, opts?.strict)
      if (!found) return null
      abs = found
    }
    const rel = path.relative(root, abs)
    if (rel.startsWith('..') || path.isAbsolute(rel)) return null
    return abs
  }

  private async uniqueName(absDir: string, name: string): Promise<string> {
    const ext = path.extname(name)
    const stem = name.slice(0, name.length - ext.length) || 'file'
    for (let i = 0; i < 1000; i++) {
      const candidate = i === 0 ? name : `${stem}-${i}${ext}`
      try { await fs.access(path.join(absDir, candidate)) } catch { return candidate }
    }
    return `${stem}-${Date.now().toString(36)}${ext}`
  }

  private async findByBasename(root: string, basename: string, strict = false): Promise<string | null> {
    const target = basename.toLowerCase()
    const walk = async (dir: string): Promise<string | null> => {
      let entries: Dirent[]
      try { entries = await fs.readdir(dir, { withFileTypes: true }) }
      catch (err) {
        if (strict) throw err
        return null
      }
      for (const e of entries) {
        if (e.name.startsWith('.') || e.name === 'node_modules') continue
        const abs = path.join(dir, e.name)
        if (e.isDirectory()) { const hit = await walk(abs); if (hit) return hit }
        else if (e.isFile() && e.name.toLowerCase() === target) return abs
      }
      return null
    }
    return walk(root)
  }

  async listFolders(): Promise<string[]> {
    const root = this.requireRoot()
    const out: string[] = []
    const walk = async (dir: string): Promise<void> => {
      let entries: Dirent[]
      try { entries = await fs.readdir(dir, { withFileTypes: true }) } catch { return }
      for (const e of entries) {
        if (e.name.startsWith('.') || e.name === 'node_modules') continue
        if (e.isDirectory()) { const abs = path.join(dir, e.name); out.push(path.relative(root, abs)); await walk(abs) }
      }
    }
    await walk(root)
    return out.sort()
  }

  async listChildren(relDir: string): Promise<string[]> {
    const abs = relDir ? this.resolveInVault(relDir) : this.requireRoot()
    try { return await fs.readdir(abs) } catch { return [] }
  }

  async pathExists(rel: string): Promise<boolean> {
    try { await fs.access(this.resolveInVault(rel)); return true } catch { return false }
  }

  async makeDir(rel: string): Promise<void> {
    await fs.mkdir(this.resolveInVault(rel), { recursive: true })
  }

  async moveEntry(srcRel: string, dstRel: string): Promise<void> {
    const srcAbs = this.resolveInVault(srcRel)
    const dstAbs = this.resolveInVault(dstRel)
    await fs.mkdir(path.dirname(dstAbs), { recursive: true })
    await fs.rename(srcAbs, dstAbs)
    this.lastWritten.delete(srcAbs)
  }

  async removeEntry(rel: string): Promise<void> {
    const abs = this.resolveInVault(rel)
    if (abs === this.requireRoot()) throw new Error('Refusing to remove the vault root')
    await fs.rm(abs, { recursive: true, force: true })
    this.lastWritten.delete(abs)
  }

  // ── 二进制读写(PDF 阅读器/字节资产;desktop writeVaultBytes/readVaultBytes 同款,IO 走 fsAdapter) ──

  async writeVaultBytes(rel: string, bytes: Uint8Array): Promise<void> {
    const abs = this.resolveInVault(rel) // 越界即抛
    await fs.mkdir(path.dirname(abs), { recursive: true })
    await fs.writeFile(abs, bytes)
  }

  async readVaultBytes(rel: string): Promise<Uint8Array> {
    return fs.readFile(this.resolveInVault(rel)) // 无 encoding = Uint8Array
  }

  /** ctx.app.stat 的底座(desktop statEntry 同款):不存在 → null;越界与别的 IO 错照抛(读不到 ≠ 不存在)。
   *  Capacitor 的错没有 code,按消息认「不存在」;认不出时看父目录:父目录读得到、里面没有它 = 不存在。 */
  async statEntry(rel: string): Promise<{ kind: 'file' | 'folder'; size: number; mtime: number; ctime: number | null } | null> {
    const abs = this.resolveInVault(rel) // 越界即抛
    try {
      const st = await fs.stat(abs)
      const folder = st.isDirectory()
      return { kind: folder ? 'folder' : 'file', size: folder ? 0 : st.size, mtime: st.mtimeMs, ctime: st.birthtimeMs ?? null }
    } catch (e) {
      if (/not exist|no such|not found/i.test(String((e as Error)?.message ?? e))) return null
      let names: unknown[]
      try { names = await fs.readdir(path.dirname(abs)) } catch { throw e }
      if (!names.includes(path.basename(abs))) return null
      throw e
    }
  }

  /** 库根在 WebView 里可直接加载的地址(图片 / 音视频的显示地址以它为前缀,见 localAssets.ts)。 */
  assetBase(): Promise<string> {
    return fs.webUrl(this.requireRoot())
  }

  // ── 回收站(.trash):desktop vaultManager 同款(扁平存放,撞名加 " (N)",.meta.json 记原位;
  //    点开头目录被扫描/索引天然跳过 → 树/搜索/链接全免疫)。差异:无 watcher → 无 emitMutate。 ──

  /** 改 .trash 的操作排队:账本是整份读改写,自动清理和用户删除同时进行会丢记录。
   *  所有实例共用一条:切到云库再切回来会新建一个 VaultManager,指的还是同一个目录。 */
  private static trashQueue: Promise<unknown> = Promise.resolve()
  private trashOp<T>(fn: () => Promise<T>): Promise<T> {
    const run = VaultManager.trashQueue.then(fn, fn)
    VaultManager.trashQueue = run.catch(() => {})
    return run
  }

  private trashDir(): string {
    return path.join(this.requireRoot(), '.trash')
  }

  /** trash 条目名来自渲染端,须为纯 basename(防路径穿越)。 */
  private trashItemAbs(name: string): string {
    if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\\')) {
      throw new Error('Bad trash entry name')
    }
    return path.join(this.trashDir(), name)
  }

  /** 账本写到一半应用被系统杀掉会留下半份,所以先写一份备份;主文件读不出时读备份。 */
  private async readTrashMeta(): Promise<Record<string, { original: string; deletedAt: number }>> {
    for (const file of ['.meta.json', '.meta.json.bak']) {
      try {
        const raw = JSON.parse(await fs.readFile(path.join(this.trashDir(), file), 'utf8')) as unknown
        if (raw && typeof raw === 'object') return raw as Record<string, { original: string; deletedAt: number }>
      } catch { /* 换备份 */ }
    }
    return {}
  }

  private async writeTrashMeta(meta: Record<string, { original: string; deletedAt: number }>): Promise<void> {
    await fs.mkdir(this.trashDir(), { recursive: true })
    const text = `${JSON.stringify(meta, null, 2)}\n`
    await fs.writeFile(path.join(this.trashDir(), '.meta.json.bak'), text)
    await fs.writeFile(path.join(this.trashDir(), '.meta.json'), text)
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

  /** 移入回收站(文件或文件夹)。 */
  trashEntry(rel: string): Promise<void> { return this.trashOp(() => this.performTrashEntry(rel)) }

  private async performTrashEntry(rel: string): Promise<void> {
    const srcAbs = this.resolveInVault(rel)
    if (srcAbs === this.requireRoot()) throw new Error('Refusing to trash the vault root')
    await fs.mkdir(this.trashDir(), { recursive: true })
    const exists = async (n: string): Promise<boolean> => {
      try { await fs.access(this.trashItemAbs(n)); return true } catch { return false }
    }
    const meta = await this.readTrashMeta()
    // 账本里还有记录的名字也算占用:沿用旧记录的删除时间会让刚删的提前被清
    const name = await this.freeName(path.basename(rel), async (n) => Object.hasOwn(meta, n) || exists(n))
    await fs.rename(srcAbs, this.trashItemAbs(name))
    this.lastWritten.delete(srcAbs)
    meta[name] = { original: rel.replace(/\\/g, '/'), deletedAt: Date.now() }
    await this.writeTrashMeta(meta)
  }

  async listTrash(): Promise<TrashEntry[]> {
    let entries: Dirent[]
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
  restoreTrash(name: string): Promise<string> { return this.trashOp(() => this.performRestoreTrash(name)) }

  private async performRestoreTrash(name: string): Promise<string> {
    const root = this.requireRoot()
    const srcAbs = this.trashItemAbs(name)
    const meta = await this.readTrashMeta()
    const original = (meta[name]?.original ?? name).replace(/\\/g, '/')
    const occupied = async (rel: string): Promise<boolean> => {
      try { await fs.access(path.resolve(root, rel)); return true } catch { return false }
    }
    const dir = original.includes('/') ? original.slice(0, original.lastIndexOf('/')) : ''
    const base = await this.freeName(original.slice(original.lastIndexOf('/') + 1), (n) => occupied(dir ? `${dir}/${n}` : n))
    const dstRel = dir ? `${dir}/${base}` : base
    const dstAbs = this.resolveInVault(dstRel)
    await fs.mkdir(path.dirname(dstAbs), { recursive: true })
    await fs.rename(srcAbs, dstAbs)
    delete meta[name]
    await this.writeTrashMeta(meta)
    return dstRel
  }

  /** 彻底删除单条。 */
  deleteTrashEntry(name: string): Promise<void> { return this.trashOp(() => this.performDeleteTrashEntry(name)) }

  private async performDeleteTrashEntry(name: string): Promise<void> {
    await fs.rm(this.trashItemAbs(name), { recursive: true, force: true })
    const meta = await this.readTrashMeta()
    if (meta[name]) {
      delete meta[name]
      await this.writeTrashMeta(meta)
    }
  }

  /** 清空回收站。 */
  emptyTrash(): Promise<void> { return this.trashOp(() => this.performEmptyTrash()) }

  private async performEmptyTrash(): Promise<void> {
    await fs.rm(this.trashDir(), { recursive: true, force: true })
  }

  /** 删掉到期的条目,返回删了几条(同桌面 purgeExpiredTrash):没有删除记录的文件不碰;账本读不出 = 空账本,什么都不删。 */
  purgeExpiredTrash(readPolicy: () => TrashPolicy | null, now = Date.now()): Promise<number> {
    return this.trashOp(async () => {
      const policy = readPolicy()
      const meta = await this.readTrashMeta()
      if (!policy?.days || Array.isArray(meta) || !Object.keys(meta).length) return 0
      const present = new Set<string>(await fs.readdir(this.trashDir()))
      const expired: string[] = []
      let changed = false
      for (const [name, rec] of Object.entries(meta)) {
        if (!isTrashRecord(rec)) continue
        // 文件已经不在的记录一起清掉:留着的话,以后放进来的同名文件会被当成它、提前删掉。
        if (!present.has(name)) { delete meta[name]; changed = true; continue }
        const at = trashExpiry(rec.deletedAt, policy)
        if (at === null || now < at || name.startsWith('.meta.json')) continue
        try { await fs.rm(this.trashItemAbs(name), { recursive: true, force: true }); expired.push(name) } catch { /* 下一轮再删 */ }
      }
      // fsAdapter 的 rm 带 force 时把错误全吞了,删没删成要再看一眼;没删掉的留着记录
      const left = expired.length ? new Set<string>(await fs.readdir(this.trashDir())) : new Set<string>()
      const gone = expired.filter((name) => !left.has(name))
      for (const name of gone) delete meta[name]
      if (changed || gone.length) await this.writeTrashMeta(meta)
      return gone.length
    })
  }

  pageIO(pagePath: string): CompilerIO {
    const root = this.requireRoot()
    const folderAbs = path.resolve(root, path.dirname(pagePath))
    const folderRel = path.relative(root, folderAbs)
    if (folderRel.startsWith('..') || path.isAbsolute(folderRel)) throw new Error('Page escapes vault: ' + pagePath)
    const within = (name: string): string => {
      const abs = path.resolve(folderAbs, name)
      const rel = path.relative(folderAbs, abs)
      if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Block path escapes page folder: ' + name)
      return abs
    }
    return {
      readFile: (n) => fs.readFile(within(n), 'utf8'),
      writeFile: (n, d) => this.atomicWrite(within(n), d),
      deleteFile: async (n) => { try { await fs.unlink(within(n)); this.lastWritten.delete(within(n)) } catch { /* gone */ } },
      exists: async (n) => { try { await fs.access(within(n)); return true } catch { return false } },
      listDir: async (rel) => { try { return await fs.readdir(rel ? within(rel) : folderAbs) } catch { return [] } },
      removeEmptyDir: (rel) => fs.rmdir(within(rel)),
    }
  }
}
