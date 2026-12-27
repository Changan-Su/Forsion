// Local indexing is shared by Electron, Unit and mobile. Only the host reads files.
import { decodeCharRefs, pageKey, parseEmbeds, parseTags, plainSnippet, stripForIndex, tagMatches } from './links'
import { backlinkHits, mentionHits, noteFmMeta, noteLinkTargets, unresolvedLinkNames, type FmLinkProp, type UnresolvedLink } from './linkIndex'
import { resolveSnapshotPage } from './pageLookup'
import { parseBody, stripFrontmatter } from './compiler'
import { sliceEmbedSubpath, splitNoteEmbed } from './noteEmbed'
import type { BacklinkHit, BacklinkRef, SearchHit, TagCount, UnlinkedMention } from './ipc'
import { hasTagFilter, parseSearchQuery, tagCounts, tagSearch } from './tagQuery'

interface Entry {
  path: string
  title: string
  key: string
  raw: string
  /** 剥 frontmatter / 注释后的**原文**:`@` 标记(按原文 raw+occ 回写)、嵌入转写、附件引用读它。 */
  text: string
  /** text 解开数字字符引用后的副本(与 text 逐行对齐):搜索 / 摘要 / 标签 / 双链读它,见 decodeCharRefs。 */
  plain: string
  lower: string
  links: string[] // distinct outgoing [[link]] targets(正文 + fm 属性值里的,代码里的不算)
  embeds: string[] // distinct raw `![[note#id]]` targets this note embeds
  tags: string[] // 正文 #标签 + fm `tags:`(L-14)
  /** 只在 fm `tags:` 里的那份:`tag:` 搜索要把它们列成 line 0 那一条。 */
  fmTags: string[]
  /** fm `aliases:`(L-13 补全 / L-16 未链接提及)。 */
  aliases: string[]
  /** fm 里值带 `[[ ]]` 的属性(C-19):反链逐处命中要把它们列成「属性」那一条。 */
  fmLinks: FmLinkProp[]
  blocks: { id: string; content: string }[] // inline blocks this note owns
  /** fm `icon:` 的页面 emoji(树/标题展示);缺 = 无。 */
  icon?: string
}

/** 从原文抠 frontmatter 的 icon 键(带引号可容;不整套解析 YAML,一个键不值得)。 */
function parseFmIcon(raw: string): string | undefined {
  const fm = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(raw)?.[1] // 容文件头 BOM(口径同 split.ts)
  if (!fm) return undefined
  const m = /^icon:[ \t]*["']?([^"'\r\n]+?)["']?[ \t]*$/m.exec(fm)
  const v = m?.[1]?.trim()
  return v || undefined
}

const READ_CONCURRENCY = 16

function normId(s: string): string {
  return s.trim().replace(/\.block$/i, '').toLowerCase() // tolerate a v2-style basename
}

/** Split a `![[ ]]` target into its note (by key, or null) + block id. Block ids are only
 *  unique WITHIN a note, so `note#3` must resolve note-scoped — the note part is required. */
function parseEmbedTarget(target: string): { noteKey: string | null; id: string } {
  const hash = target.lastIndexOf('#')
  if (hash < 0) return { noteKey: null, id: normId(target) }
  const note = target.slice(0, hash).trim()
  return { noteKey: note ? pageKey(note) : null, id: normId(target.slice(hash + 1)) }
}

function embedMatches(rawTarget: string, ownerKey: string | null, id: string): boolean {
  const t = parseEmbedTarget(rawTarget)
  return t.id === id && (t.noteKey === null || t.noteKey === ownerKey)
}

interface LocalVault {
  listPages(onUnreadable?: (dir: string) => void): Promise<string[]>
  getRoot(): string | null
}

export abstract class LocalVaultIndex<V extends LocalVault> {
  protected entries = new Map<string, Entry>()
  private sortedPages?: string[]
  private legacyBlocks?: Map<string, { entry: Entry; content: string }[]>
  private incoming?: Map<string, string[]>

  protected get pages(): readonly string[] {
    return this.sortedPages ??= [...this.entries.keys()].sort()
  }

  private publish(entries: Map<string, Entry>): void {
    this.entries = entries
    this.sortedPages = this.legacyBlocks = this.incoming = undefined
  }

  private replace(path: string, entry: Entry | null): void {
    const old = this.entries.get(path)
    if (!!old !== !!entry) {
      // Adding a nearby note can redirect other notes' bare links.
      this.sortedPages = this.incoming = undefined
    } else if (old && entry && (old.links.length !== entry.links.length || old.links.some((link, i) => link !== entry.links[i]))) {
      this.incoming = undefined
    }
    if (entry) this.entries.set(path, entry)
    else this.entries.delete(path)
    this.legacyBlocks = undefined
    this.touched?.add(path)
    this.missing?.delete(path)
  }

  /** 在途重建期间被增量 update/remove 过的路径:换表时以增量为准(重建更早读到的可能是改前盘面)。 */
  private touched: Set<string> | null = null
  private building: Promise<void> | null = null
  private detached?: Promise<void>
  private releaseJoined?: () => void
  private again = false
  private generation = 0
  private indexedRoot: string | null = null
  private complete = false
  private readable = false
  private missing: Set<string> | null = null
  private updatesDone?: () => void
  /** A source can be recreated and removed again while the scan is reading it. */
  scannedRemoval(source: string, folder: boolean): boolean {
    if (!this.complete || this.building || this.pending.size || this.indexedRoot !== this.vault.getRoot()) return false
    const rel = this.relative(source)
    if (this.entries.has(rel)) return false
    if (folder) {
      const prefix = rel + '/'
      for (const p of this.entries.keys()) if (p.startsWith(prefix)) return false
    }
    return true
  }
  // Only in-flight reads need a token. Removing a path or resetting the index
  // invalidates them without retaining the names of every deleted note.
  private readonly pending = new Map<string, symbol>()

  protected discardSubtree(root: string): void {
    const removed = (p: string) => p === root || p.startsWith(root + '/')
    for (const p of this.pending.keys()) if (removed(p)) this.pending.delete(p)
    // Replacing the map also invalidates a previous scan of the moved paths.
    const kept = new Map(this.entries)
    for (const p of kept.keys()) if (removed(p)) kept.delete(p)
    this.publish(kept)
  }

  /** Hosts that serve reads through a readiness promise only publish fully verified scans. */
  constructor(protected readonly vault: V, private readonly onBuild?: (ready: Promise<void>) => void) {}

  protected abstract readText(path: string): Promise<string>
  protected relative(path: string): string { return path }
  protected terms(q: string): string[] { return [q] }

  /** After a switch is committed, writes must still finish on the old root. Their post-write
   *  refresh need not wait for the opening scan. A detached scan cannot prove a removal. */
  releaseJoinedBuilds(): void {
    this.releaseJoined?.()
  }

  /** Detach the old scan immediately, even if the same root is opened again before its reads finish. */
  resetForRoot(): void {
    this.generation++
    this.releaseJoinedBuilds()
    this.releaseJoined = undefined
    this.detached = undefined
    this.building = this.touched = null
    this.missing = null
    this.again = this.complete = this.readable = false
    this.pending.clear()
    this.updatesDone?.()
    this.updatesDone = undefined
    this.indexedRoot = null
    this.publish(new Map())
  }

  /** Full rebuild from disk. Safe to call before a vault is open (no-ops).
   *  ⚠️ 建在新表上、读完一次性换:原先先 clear 再分片重读,读者(pageIcons/search/marks)撞上半截索引,
   *  渲染端拿残表整表覆盖图标 = 「有图标的笔记不显示图标」(2026-09-16 实报)。
   *  并发调用合并成「在途这遍跑完再来一遍」,await 返回时索引一定反映调用之后的盘面。 */
  build(): Promise<void> {
    this.again = true
    if (this.building) return this.detached ? Promise.race([this.building, this.detached]) : this.building
    const generation = this.generation
    this.building = (async () => {
      try {
        while (this.again && generation === this.generation) {
          this.again = false
          await this.rebuild()
        }
      } finally {
        if (generation === this.generation) {
          this.building = null
          this.detached = undefined
          this.releaseJoined = undefined
        }
      }
    })()
    // A committed file operation must not fail just because its subsequent scan was incomplete.
    if (this.onBuild) this.detached = new Promise<void>(resolve => { this.releaseJoined = resolve })
    this.onBuild?.(this.building.then(() => {
      if (generation !== this.generation) throw new Error('vault-scope-changed')
      if (!this.readable || this.indexedRoot !== this.vault.getRoot()) throw new Error('vault-index-incomplete')
    }))
    return this.building
  }

  private async rebuild(): Promise<void> {
    this.complete = false
    this.readable = false
    const root = this.vault.getRoot()
    const snapshot = this.entries
    const sameRoot = root !== null && this.indexedRoot === root
    const unreadable = new Set<string>()
    let complete = !this.pending.size
    const touched = (this.touched = new Set<string>())
    const missing = (this.missing = new Set<string>())
    try {
      let pages: string[]
      try {
        pages = await this.vault.listPages(dir => unreadable.add(dir))
      } catch {
        if (!this.onBuild && !sameRoot && snapshot === this.entries && root === this.vault.getRoot()) {
          this.publish(new Map())
          this.indexedRoot = root
        }
        return
      }
      if (snapshot !== this.entries || root !== this.vault.getRoot()) return
      const next = new Map<string, Entry>()
      // Preserve only the unreadable subtrees of this vault. Other paths can still have been removed.
      if (sameRoot && unreadable.size) {
        for (const [p, entry] of snapshot) {
          let dir = p
          do {
            dir = dir.slice(0, Math.max(0, dir.lastIndexOf('/')))
            if (unreadable.has(dir)) { next.set(p, entry); break }
          } while (dir)
        }
      }
      for (let i = 0; i < pages.length; i += READ_CONCURRENCY) {
        const slice = pages.slice(i, i + READ_CONCURRENCY)
        const read = await Promise.all(slice.map((p) => this.readEntry(p)))
        if (snapshot !== this.entries || root !== this.vault.getRoot()) return
        for (const [j, entry] of read.entries()) {
          if (!entry) {
            complete = false
            if (!touched.has(slice[j])) missing.add(slice[j])
          }
          const e = entry ?? (sameRoot ? snapshot.get(slice[j]) : undefined)
          if (e) next.set(e.path, e)
        }
      }
      // An edit can start after its batch was read. Only a successful update or explicit removal
      // can supersede an unreadable edit, even when the scan has an older copy of the page.
      if (this.onBuild) {
        while (this.pending.size && snapshot === this.entries) {
          await new Promise<void>(resolve => { this.updatesDone = resolve })
        }
        if (snapshot !== this.entries || root !== this.vault.getRoot() || unreadable.size || missing.size) return
      }
      for (const p of touched) {
        const e = this.entries.get(p)
        if (e) next.set(p, e)
        else next.delete(p)
      }
      this.publish(next)
      this.indexedRoot = root
      this.readable = !unreadable.size && !missing.size
      this.complete = complete && !unreadable.size && !touched.size
    } finally {
      if (this.touched === touched) {
        this.touched = this.missing = null
        this.updatesDone = undefined
      }
    }
  }

  async update(pagePathIn: string): Promise<void> {
    const pagePath = this.relative(pagePathIn)
    const mine = Symbol()
    this.pending.set(pagePath, mine)
    const scanning = !!this.touched
    const root = this.vault.getRoot()
    let e: Entry | null = null
    try {
      e = await this.readEntry(pagePath)
      // 读盘期间被更晚的 update/remove 取代,或库根换了:旧读不许回写(删掉的页会被塞回来 / 旧库同名页串进新库)
      if (this.pending.get(pagePath) !== mine || this.vault.getRoot() !== root) return
      if (!e && (scanning || this.touched)) return
      this.replace(pagePath, e)
    } finally {
      if (this.pending.get(pagePath) === mine) {
        if (!e) this.missing?.add(pagePath)
        this.pending.delete(pagePath)
        if (!this.pending.size) this.updatesDone?.()
      }
    }
  }

  remove(pagePathIn: string): void {
    const pagePath = this.relative(pagePathIn)
    this.pending.delete(pagePath)
    if (!this.pending.size) this.updatesDone?.()
    this.replace(pagePath, null)
  }

  async rename(oldPath: string, newPath: string): Promise<void> {
    this.remove(oldPath)
    await this.update(newPath)
  }

  private async readEntry(p: string): Promise<Entry | null> {
    let raw: string
    try {
      raw = await this.readText(p)
    } catch {
      return null
    }
    // Always reread the file, including notes beyond the watcher's depth limit.
    // Reuse parsing only on an exact raw-text match; never trust timestamps or a stripped body.
    const old = this.entries.get(p)
    if (old?.raw === raw) return old
    const text = stripForIndex(raw) // frontmatter + marker comments stripped → clean content
    const plain = decodeCharRefs(text) // `**注意：**&#x540E;面` → 能搜到「后面」、`#项&#x76EE;` → 标签 `#项目`
    const blocks = parseBody(stripFrontmatter(raw))
      .filter((b) => b.id)
      .map((b) => ({ id: b.id!.toLowerCase(), content: b.content }))
    const title = (p.split(/[\\/]/).pop() ?? p).replace(/\.md$/i, '')
    const meta = noteFmMeta(raw) // fm 的 tags / aliases / 链接属性(stripForIndex 已把 fm 剥掉,只能从原文取)
    return {
      path: p,
      title,
      key: pageKey(p),
      raw,
      text,
      plain,
      lower: plain.toLowerCase(),
      links: mergeCi(noteLinkTargets(plain), meta.links.flatMap((l) => l.targets)),
      embeds: parseEmbeds(raw), // raw `note#id` targets (matched note-scoped on demand)
      tags: mergeCi(parseTags(plain), meta.tags),
      fmTags: meta.tags,
      aliases: meta.aliases,
      fmLinks: meta.links,
      blocks,
      icon: parseFmIcon(raw),
    }
  }

  /** 全库页面 emoji 图标(path → icon;只含设置了的)。 */
  pageIcons(): Record<string, string> {
    const out: Record<string, string> = {}
    for (const e of this.entries.values()) if (e.icon) out[e.path] = e.icon
    return out
  }

  /** 全库 fm 别名(path → aliases;只含设置了的)。`[[` 补全按别名命中(L-13)。 */
  pageAliases(): Record<string, string[]> {
    const out: Record<string, string[]> = {}
    for (const e of this.entries.values()) if (e.aliases.length) out[e.path] = e.aliases
    return out
  }

  /** 全库指向还没建的笔记的双链名(`[[` 补全的「未创建」候选;口径见 linkIndex.unresolvedLinkNames)。 */
  unresolvedLinks(): UnresolvedLink[] {
    return unresolvedLinkNames(this.entries.values(), [...this.entries.keys()])
  }

  /** Resolve a `![[note#id]]` embed to its content + owning note (note-scoped by id). */
  resolveBlock(target: string, sourcePathIn?: string): { path: string; content: string; type: string } | null {
    const sourcePath = sourcePathIn && this.relative(sourcePathIn)
    // `|别名` / `|宽度` 不参与解析(评审 L-15:`![[笔记|300]]` 原先整条拿去匹配 → 恒「嵌入丢失」)。
    const { note, subpath } = splitNoteEmbed(target)
    const bare = subpath ? `${note}#${subpath}` : note
    // 被嵌笔记按**源笔记所在处**就近解析(同目录 → 源的 .fd 子笔记 → 全库,四级规则同 `[[链接]]`);
    // 原先不带 sourcePath,同名笔记一律取全库第一篇 = 嵌错。笔记名为空(`![[#标题]]`)= 源笔记自己。
    const pages = this.pages
    const ownerPath = note ? resolveSnapshotPage(note, pages, sourcePath) : sourcePath && this.entries.has(sourcePath) ? sourcePath : null
    const owner = ownerPath ? this.entries.get(ownerPath) : undefined
    // ① v3 标记块 `![[笔记#3]]`(按 id,笔记名限域):先看就近解析到的那篇,再退回按名扫全库(与从前逐字一致)。
    const { noteKey, id } = parseEmbedTarget(bare)
    if (!this.legacyBlocks) {
      // Fallback for v3 markers follows entry insertion order, not sorted path order.
      this.legacyBlocks = new Map()
      for (const entry of this.entries.values()) {
        for (const block of entry.blocks) {
          const matches = this.legacyBlocks.get(block.id) ?? []
          matches.push({ entry, content: block.content })
          this.legacyBlocks.set(block.id, matches)
        }
      }
    }
    const matches = this.legacyBlocks.get(id)
    const found = matches?.find(b => b.entry === owner) ?? matches?.find(b => !noteKey || b.entry.key === noteKey)
    if (found) return { path: found.entry.path, content: found.content, type: 'markdown' }
    // ② v4 素文件:`#标题` 只读切出那一节,`#^块` 只读解析已有的块锚(shared/noteEmbed)。
    if (subpath) {
      const content = owner ? sliceEmbedSubpath(owner.text, subpath) : null
      return content != null && owner ? { path: owner.path, content, type: 'markdown' } : null
    }
    // ③ 整篇笔记转写:`text` 已剥 frontmatter/marker → 干净 md,交前端 markdown 块只读渲染。
    // ponytail: 被嵌笔记里的 `![[db]]`/画板/二次嵌入只作源码行渲染(块级重解析在 BlockHost,不在本层)。
    return owner ? { path: owner.path, content: owner.text, type: 'markdown' } : null
  }

  /** Notes that embed the given block (passed as its own `note#id`), for safe-delete warnings. */
  blockBacklinks(target: string): BacklinkRef[] {
    const { noteKey, id } = parseEmbedTarget(target)
    const out: BacklinkRef[] = []
    for (const e of this.entries.values()) {
      if (noteKey && e.key === noteKey) continue // the home note isn't a backlink
      if (!e.embeds.some((raw) => embedMatches(raw, noteKey, id))) continue
      out.push({ path: e.path, title: e.title, snippet: e.title })
    }
    out.sort((a, b) => a.title.localeCompare(b.title))
    return out
  }

  noteReplaceCandidates(query: string): string[] {
    return query ? [...this.entries.values()].filter((e) => e.text.includes(query)).map((e) => e.path) : []
  }

  search(query: string): SearchHit[] {
    const parsed = parseSearchQuery(query)
    if (hasTagFilter(parsed)) {
      const text = parsed.text.toLowerCase()
      const textTerms = text ? this.terms(text) : []
      return tagSearch(this.entries.values(), parsed, (e) => this.textHit(e, text, textTerms), textTerms)
    }
    const q = query.trim().toLowerCase()
    if (!q) return []
    // Desktop/Unit split words; mobile retains literal phrase matching.
    const terms = this.terms(q)
    const hits: SearchHit[] = []
    for (const e of this.entries.values()) {
      const hit = this.textHit(e, q, terms)
      if (hit) hits.push(hit)
    }
    hits.sort((a, b) => b.score - a.score)
    return hits.slice(0, 50)
  }

  /** 一篇对普通关键词的命中:算摘要、行号、分数。q 是整串小写,terms 是切好的词。 */
  private textHit(e: Entry, q: string, terms: string[]): SearchHit | null {
    const title = e.title.toLowerCase()
    if (!terms.every((t) => e.lower.includes(t) || title.includes(t))) return null
    // 摘要/行号锚在**第一个能在正文里找到的词**上(整串找不到时退到词)。
    const phrase = e.lower.indexOf(q)
    const bodyIdx = phrase >= 0 ? phrase : terms.map((t) => e.lower.indexOf(t)).find((i) => i >= 0) ?? -1
    const titleHit = title.includes(q) || terms.every((t) => title.includes(t))
    if (bodyIdx < 0 && !titleHit) return null

    let snippet = ''
    let line = 1
    let score = 0

    if (bodyIdx >= 0) {
      const anchor = e.lower.startsWith(q, bodyIdx) ? q : (terms.find((t) => e.lower.startsWith(t, bodyIdx)) ?? q)
      const start = Math.max(0, bodyIdx - 40)
      const end = Math.min(e.plain.length, bodyIdx + anchor.length + 80)
      snippet =
        (start > 0 ? '…' : '') +
        e.plain.slice(start, end).replace(/\s+/g, ' ').trim() +
        (end < e.plain.length ? '…' : '')
      line = countNewlines(e.plain, bodyIdx) + 1
      score += 5 - Math.min(4, bodyIdx / 200)
      let n = 0
      let from = 0
      while ((from = e.lower.indexOf(anchor, from)) >= 0) {
        n++
        from += anchor.length
        if (n === 5) break
      }
      score += n
    }
    if (titleHit) {
      score += 12
      if (terms.length > 1 && !title.includes(q)) score -= 4 // 分词命中不如整串命中
      if (!snippet) snippet = e.plain.replace(/\s+/g, ' ').trim().slice(0, 120)
      if (title === q) score += 8
    }
    return { path: e.path, title: e.title, snippet, line, score }
  }

  // Build once on first use. Store only paths, never excerpts or Entry objects:
  // an ordinary save with unchanged targets still needs fresh lines and frontmatter.
  private backlinkSources(target: string): readonly string[] {
    if (!this.incoming) {
      const incoming = new Map<string, string[]>()
      const pages = this.pages
      for (const e of this.entries.values()) {
        for (const link of e.links) {
          const path = resolveSnapshotPage(link, pages, e.path)
          if (!path || path === e.path) continue
          const sources = incoming.get(path)
          if (!sources) incoming.set(path, [e.path])
          // All links from one source are visited together (bare and qualified
          // spellings can point to the same file). Preserve insertion order on ties.
          else if (sources[sources.length - 1] !== e.path) sources.push(e.path)
        }
      }
      this.incoming = incoming
    }
    return this.incoming.get(target) ?? []
  }

  backlinks(targetPathIn: string): BacklinkRef[] {
    const targetPath = this.relative(targetPathIn)
    if (!pageKey(targetPath)) return []
    if (!this.entries.has(targetPath)) return []
    const pages = this.pages
    const out: BacklinkRef[] = []
    for (const path of this.backlinkSources(targetPath)) {
      const e = this.entries.get(path)!
      const isMatch = (l: string): boolean => resolveSnapshotPage(l, pages, e.path) === targetPath
      // 逐处命中(L-16):属性区的链接排最前(line 0),正文按行;摘录去掉 md 语法。
      const hits: BacklinkHit[] = [
        ...e.fmLinks.filter((l) => l.targets.some(isMatch)).map((l) => ({ line: 0, text: `${l.key}: ${plainSnippet(l.text)}` })),
        ...backlinkHits(e.plain, isMatch),
      ]
      out.push({ path: e.path, title: e.title, snippet: hits[0]?.text ?? '', hits })
    }
    out.sort((a, b) => a.title.localeCompare(b.title))
    return out
  }

  /** 提到目标页标题 / 别名、却没加 [[ ]] 的笔记(L-16 未链接提及)。代码、已有链接、URL 里的不算;fm 不参与。 */
  unlinkedMentions(targetPathIn: string): UnlinkedMention[] {
    const targetPath = this.relative(targetPathIn)
    const target = this.entries.get(targetPath)
    if (!target) return []
    const names = [target.title, ...target.aliases]
    const out: UnlinkedMention[] = []
    for (const e of this.entries.values()) {
      if (e.path === targetPath) continue
      const hits = mentionHits(e.plain, e.text, names)
      if (hits.length) out.push({ path: e.path, title: e.title, hits })
    }
    out.sort((a, b) => a.title.localeCompare(b.title))
    return out
  }

  listTags(): TagCount[] {
    return tagCounts(this.entries.values())
  }

  /** 带该标签的笔记。嵌套标签按前缀(L-14,Obsidian 口径):查 `work` 也命中 `work/urgent`。 */
  pagesByTag(tag: string): string[] {
    const out: string[] = []
    for (const e of this.entries.values()) {
      if (e.tags.some((t) => tagMatches(t, tag))) out.push(e.path)
    }
    return out.sort()
  }
}

function countNewlines(s: string, end: number): number {
  let n = 0
  const stop = Math.min(end, s.length)
  for (let i = 0; i < stop; i++) if (s[i] === '\n') n++
  return n
}

/** 大小写不敏感去重合并(保首见写法与顺序)。 */
function mergeCi(a: string[], b: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const x of [...a, ...b]) {
    const k = x.toLowerCase()
    if (seen.has(k)) continue
    seen.add(k)
    out.push(x)
  }
  return out
}
