import { promises as fs } from 'node:fs'
import path from 'node:path'
import { resolveSnapshotPage } from '@amadeus-shared/pageLookup'
import { maskCode, parseEmbeds } from '@amadeus-shared/links'
import { assetKey, assetRefs, markdownImagePaths } from '@amadeus-shared/assets'
import { parseMdMarks, type MdMark } from '@amadeus-shared/mdMarks'
import { LocalVaultIndex } from '@amadeus-shared/localVaultIndex'
import { bareAttachmentKey, type VaultManager } from './vaultManager'
import { vaultRel } from './vaultRel'

export class VaultIndex extends LocalVaultIndex<VaultManager> {
  protected relative = vaultRel
  protected terms = searchTerms
  protected readText(p: string): Promise<string> {
    return fs.readFile(this.vault.absPath(p), 'utf8')
  }

  // Markdown targets are already decoded and relative to the note. A missing
  // path must never fall back to a different file at the vault root.
  private async attachmentPath(page: string, ref: string, markdown: boolean): Promise<string | null> {
    if (!markdown) return this.vault.resolveAttachment(page, ref)
    if (path.isAbsolute(ref) || /^[a-z][a-z0-9+.-]*:/i.test(ref)) return null
    try { return this.vault.absPath(path.join(path.dirname(page), ref)) }
    catch { return null }
  }

  /**
   * 「开启云同步」弹窗的递归关联闭包:从条目出发,沿 [[出链]]/![[嵌入]]/markdown 图片
   * 一路收集关联笔记与附件(visited 防环),只返回**种子范围之外**的部分
   * (范围内的东西 scope 本来就带)。另外单列 subPages = 种子页的 `<stem>.fd/` 子笔记树:
   * scope 本来就带,但用户要能看见并剔除(取消勾选 → entrySync 的 exclude)。
   */
  async relatedClosure(
    rootRel: string,
    kind: 'page' | 'folder',
  ): Promise<{ pages: string[]; files: string[]; subPages: string[] }> {
    const nfc = (s: string): string => s.replace(/\\/g, '/').normalize('NFC')
    const root = nfc(rootRel)
    const allPages = this.pages
    const byNfc = new Map<string, string>()
    const descendants = new Map<string, string[]>()
    for (const p of allPages) {
      const key = nfc(p)
      byNfc.set(key, p)
      // Keep every ancestor, even when an intermediate .fd has no owner note.
      for (const match of key.matchAll(/\.fd\//g)) {
        const prefix = key.slice(0, match.index! + 4)
        const children = descendants.get(prefix) ?? []
        children.push(p)
        descendants.set(prefix, children)
      }
    }
    const seedFd = `${root.replace(/\.md$/i, '')}.fd/`
    const inSeedScope = (rel: string): boolean => {
      const r = nfc(rel)
      if (kind === 'folder') return r === root || r.startsWith(`${root}/`)
      return r === root || r.startsWith(seedFd)
    }
    const seeds = allPages.filter((p) => inSeedScope(p))
    const vaultRoot = this.vault.getRoot()
    const visited = new Set<string>()
    const files = new Set<string>()
    const queue = [...seeds]
    const bare = new Set<string>()
    const batch: Promise<void>[] = []
    const retry = new Set<string>()
    const addFile = async (abs: string | null, bareName = false): Promise<void> => {
      if (!vaultRoot || !abs) return
      const alive = await fs.stat(abs).then((s) => s.isFile()).catch(() => false)
      if (!alive) {
        if (bareName) retry.add(path.basename(abs).toLowerCase())
        return
      }
      const rel = path.relative(vaultRoot, abs).split(path.sep).join('/')
      if (rel.startsWith('..')) return
      files.add(rel)
    }
    const resolveFile = (page: string, ref: string, markdown: boolean) => {
      if (!vaultRoot) return
      const key = markdown ? null : bareAttachmentKey(ref)
      if (key !== null) bare.add(key)
      else batch.push(this.attachmentPath(page, ref, markdown).catch(() => null).then(addFile))
    }
    const flush = async () => {
      await Promise.all(batch)
      batch.length = 0
      if (this.vault.getRoot() !== vaultRoot) throw new Error('Vault changed during sync preview')
    }
    while (queue.length) {
      const p = queue.pop()!
      if (visited.has(p)) continue
      visited.add(p)
      const e = this.entries.get(p)
      if (!e) continue
      const fd = `${p.replace(/\.md$/i, '')}.fd/`
      for (const q of descendants.get(nfc(fd)) ?? []) if (!visited.has(q)) queue.push(q)
      for (const t of e.links) {
        const hit = resolveSnapshotPage(t, allPages, p)
        if (hit && !visited.has(hit)) queue.push(hit)
      }
      const text = maskCode(e.text)
      for (const raw of text === e.text ? e.embeds : parseEmbeds(text)) {
        const hash = raw.lastIndexOf('#')
        const base = (hash >= 0 ? raw.slice(0, hash) : raw).trim()
        if (!base) continue // 本笔记内块嵌入
        const ext = /\.([a-z0-9]+)$/i.exec(base)?.[1]
        if (!ext || /^md$/i.test(ext)) {
          const hit = resolveSnapshotPage(base.replace(/\.md$/i, ''), allPages, p) ?? byNfc.get(nfc(base))
          if (hit && !visited.has(hit)) queue.push(hit)
        } else {
          resolveFile(p, base, false)
          if (batch.length >= 16) await flush()
        }
      }
      if (text.includes('![')) for (const ref of markdownImagePaths(text)) {
        resolveFile(p, ref, true)
        if (batch.length >= 16) await flush()
      }
    }
    if (bare.size) {
      for (const abs of await this.vault.resolveBareAttachments(bare)) {
        batch.push(addFile(abs, true))
        if (batch.length >= 16) await flush()
      }
    }
    if (batch.length || bare.size) await flush()
    // A first match may disappear while other folders are being scanned.
    // Give the next same-name file a chance, with one bounded retry.
    if (retry.size) {
      for (const abs of await this.vault.resolveBareAttachments(retry)) {
        batch.push(addFile(abs))
        if (batch.length >= 16) await flush()
      }
      await flush()
    }
    return {
      pages: [...visited].filter((p) => !inSeedScope(p)).sort(),
      files: [...files].filter((f) => !inSeedScope(f)).sort(),
      // 文件夹条目的「子页面」= 整棵子树,列出来只是噪音(勾选粒度按文件夹走),故仅页面条目给。
      subPages: kind === 'page' ? seeds.filter((p) => nfc(p) !== root).sort() : [],
    }
  }

  protected readonly fallback = new Map<string, ReturnType<typeof this.entries.get>>()
  private markRoot = this.vault.getRoot()
  private readonly markWaiters = new Set<() => void>()

  protected onReadSettled(): void {
    for (const check of this.markWaiters) check()
  }

  override build(): Promise<void> {
    const root = this.vault.getRoot()
    if (root !== this.markRoot) {
      this.markRoot = root
      this.pending.clear()
      this.fallback.clear()
      this.publish(new Map())
      this.onReadSettled()
    }
    return super.build()
  }

  /** 只等当前仍有效的增量读取。替换或移除后，以同一次查询的截止时间为准。 */
  async listMarks(pagePath?: string): Promise<MdMark[]> {
    const root = this.vault.getRoot()
    const path = pagePath === undefined ? undefined : vaultRel(pagePath)
    const busy = () => path === undefined ? this.pending.size > 0 : this.pending.has(path)
    if (busy()) await new Promise<void>(resolve => {
      const finish = () => {
        clearTimeout(timer)
        this.markWaiters.delete(check)
        resolve()
      }
      const check = () => { if (this.vault.getRoot() !== root || !busy()) finish() }
      const timer = setTimeout(finish, 2000)
      this.markWaiters.add(check)
    })
    if (this.vault.getRoot() !== root) throw new Error('Vault changed before reading note marks')
    return this.marks(path)
  }

  /** 整库查询沿用读失败的笔记上次的标记。单篇查询只返回已确认的正文，空数组表示该篇没有标记。 */
  marks(pagePath?: string): MdMark[] {
    if (this.vault.getRoot() !== this.markRoot) throw new Error('Vault changed before reading note marks')
    if (pagePath !== undefined) {
      const path = vaultRel(pagePath)
      const entry = this.entries.get(path)
      if (!entry || this.pending.has(path) || this.fallback.has(path)) throw new Error('Note is not indexed')
      return parseMdMarks(entry.text, entry.path, entry.title)
    }
    const entries = [...this.entries.values()]
    for (const [path, entry] of this.fallback) if (entry && !this.entries.has(path)) entries.push(entry)
    const out: MdMark[] = []
    for (const e of entries.sort((a, b) => a.path.localeCompare(b.path))) {
      out.push(...parseMdMarks(e.text, e.path, e.title))
    }
    return out
  }

  /**
   * 该笔记引用、且**全库没有第二篇笔记引用**的附件(vault 相对路径)。删除笔记时可一并清理。
   *
   * 判据刻意保守 —— 只要别的笔记提到同名文件就算共享,宁可留孤儿也绝不误删别人的图
   * (毁档防线)。索引里的 text 是「去 frontmatter/去标记注释」的原文,`![[x]]`、`[[x]]`、
   * `![](x)` 三种写法都还在,足够抽引用;.md(含画板/思维导图)一律不算附件,不参与删除。
   * ponytail: O(笔记数×引用数) 朴素扫,只在用户按删除时跑一次。
   */
  async exclusiveAssets(pagePathIn: string): Promise<string[]> {
    const pagePath = vaultRel(pagePathIn)
    const self = this.entries.get(pagePath)
    const root = this.vault.getRoot()
    if (!self || !root) return []
    const text = maskCode(self.text)
    const markdown = new Set(assetRefs(text, 'markdown'))
    const mine = new Set([...markdown, ...assetRefs(text, 'wiki')])
    if (!mine.size) return []
    const shared = new Set<string>()
    for (const e of this.entries.values()) {
      if (e.path === pagePath) continue
      for (const r of assetRefs(e.text)) shared.add(assetKey(r))
    }
    const out: string[] = []
    for (const ref of mine) {
      if (shared.has(assetKey(ref))) continue
      const abs = await this.attachmentPath(pagePath, ref, markdown.has(ref))
      if (!abs) continue
      // 附件只认普通文件:引用解析到目录(`[子](x.fd)`)时整棵连带删是误删(Codex 评审 09-17)
      if (!(await fs.stat(abs).then((st) => st.isFile(), () => false))) continue
      const rel = path.relative(root, abs)
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel) && !out.includes(vaultRel(rel))) out.push(vaultRel(rel))
    }
    return out.sort()
  }
}

/** 查询串 → 词表。空白/连字符/下划线/斜杠/点一律当分隔符 —— 用户不该记得原名里到底用的哪一种
 *  (实报:「moc forsion」要找得到 moc-forsion)。切不出多个词时返回原串,行为与从前逐字节一致。 */
export function searchTerms(q: string): string[] {
  const parts = q.split(/[\s\-_/.]+/).filter(Boolean)
  return parts.length > 1 ? parts : [q]
}
