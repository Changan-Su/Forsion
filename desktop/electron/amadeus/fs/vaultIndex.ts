// In-memory index for global search, backlinks, tags, and `![[ ]]` block-embed resolution.
// Lives in the main process (it reads files); the renderer queries it over IPC.
//
// v3 format: a note's content lives inline in its one `.md` (blocks delimited by
// `<!-- a id -->` markers), so we index the note's own text directly, parse its markers to
// expose each block for cross-note embeds, and record which blocks each note embeds.

import { promises as fs } from 'node:fs'
import path from 'node:path'
import { decodeCharRefs, pageKey, parseEmbeds, parseTags, plainSnippet, resolvePageName, stripForIndex, tagMatches } from '@amadeus-shared/links'
import { backlinkHits, mentionHits, noteFmMeta, noteLinkTargets, unresolvedLinkNames, type FmLinkProp, type UnresolvedLink } from '@amadeus-shared/linkIndex'
import { parseBody, stripFrontmatter } from '@amadeus-shared/compiler'
import { sliceEmbedSubpath, splitNoteEmbed } from '@amadeus-shared/noteEmbed'
import { assetKey, assetRefs } from '@amadeus-shared/assets'
import type { BacklinkHit, BacklinkRef, SearchHit, TagCount, UnlinkedMention } from '@amadeus-shared/ipc'
import { parseMdMarks, type MdMark } from '@amadeus-shared/mdMarks'
import { hasTagFilter, parseSearchQuery, tagCounts, tagSearch } from '@amadeus-shared/tagQuery'
import type { VaultManager } from './vaultManager'
import { vaultRel } from './vaultRel'

interface Entry {
  path: string
  title: string
  key: string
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

export class VaultIndex {
  private entries = new Map<string, Entry>()
  /** 在途重建期间被增量 update/remove 过的路径:换表时以增量为准(重建更早读到的可能是改前盘面)。 */
  private touched: Set<string> | null = null
  private building: Promise<void> | null = null
  private again = false
  /** 每路径的增量序号(update/remove 各 +1),迟到的旧读据此作废。
   *  ponytail: 碰过的路径各常驻一个数,规模 = 库里出现过的路径数;真嫌大再在换表时清。 */
  private seq = new Map<string, number>()

  constructor(private readonly vault: VaultManager) {}

  /** Full rebuild from disk. Safe to call before a vault is open (no-ops).
   *  ⚠️ 建在新表上、读完一次性换:原先先 clear 再分片重读,读者(pageIcons/search/marks)撞上半截索引,
   *  渲染端拿残表整表覆盖图标 = 「有图标的笔记不显示图标」(2026-09-16 实报)。
   *  并发调用合并成「在途这遍跑完再来一遍」,await 返回时索引一定反映调用之后的盘面。 */
  build(): Promise<void> {
    this.again = true
    this.building ??= (async () => {
      try {
        while (this.again) {
          this.again = false
          await this.rebuild()
        }
      } finally {
        this.building = null
      }
    })()
    return this.building
  }

  private async rebuild(): Promise<void> {
    const touched = (this.touched = new Set<string>())
    try {
      let pages: string[]
      try {
        pages = await this.vault.listPages()
      } catch {
        // 只有「还没开库」会抛(collectFiles 逐目录吞掉 fs 错误),此时空表就是对的
        this.entries = new Map()
        return
      }
      const next = new Map<string, Entry>()
      for (let i = 0; i < pages.length; i += READ_CONCURRENCY) {
        const slice = pages.slice(i, i + READ_CONCURRENCY)
        const read = await Promise.all(slice.map((p) => this.readEntry(p)))
        for (const e of read) if (e) next.set(e.path, e)
      }
      for (const p of touched) {
        const e = this.entries.get(p)
        if (e) next.set(p, e)
        else next.delete(p)
      }
      this.entries = next
    } finally {
      this.touched = null
    }
  }

  // 键一律 `/`(vaultRel):调用方递来的可能是渲染层老标签里的 `\` 写法,原样当键就是同一篇两条。
  async update(pagePathIn: string): Promise<void> {
    const pagePath = vaultRel(pagePathIn)
    const mine = this.bump(pagePath)
    const root = this.vault.getRoot()
    const e = await this.readEntry(pagePath)
    // 读盘期间被更晚的 update/remove 取代,或库根换了:旧读不许回写(删掉的页会被塞回来 / 旧库同名页串进新库)
    if (this.seq.get(pagePath) !== mine || this.vault.getRoot() !== root) return
    if (e) this.entries.set(pagePath, e)
    else this.entries.delete(pagePath)
    this.touched?.add(pagePath)
  }

  remove(pagePathIn: string): void {
    const pagePath = vaultRel(pagePathIn)
    this.bump(pagePath)
    this.entries.delete(pagePath)
    this.touched?.add(pagePath)
  }

  private bump(pagePath: string): number {
    const n = (this.seq.get(pagePath) ?? 0) + 1
    this.seq.set(pagePath, n)
    return n
  }

  async rename(oldPath: string, newPath: string): Promise<void> {
    this.remove(oldPath)
    await this.update(newPath)
  }

  private async readEntry(p: string): Promise<Entry | null> {
    let raw: string
    try {
      raw = await fs.readFile(this.vault.absPath(p), 'utf8')
    } catch {
      return null
    }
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
    const allPages = [...this.entries.keys()].sort()
    const byNfc = new Map(allPages.map((p) => [nfc(p), p]))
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
    // 镜像 shared/amadeus/assets.ts 的 IMG_RE(未导出;落盘形态标准 md 图片不在 links/embeds 里)。
    const IMG_RE = /!\[[^\]]*\]\(([^)\s]+)(?:\s+"(?:[^"\\]|\\[\s\S])*")?\)/g
    const isExternal = (u: string): boolean => /^(https?:|data:|amadeus-asset:|blob:|\/)/.test(u)
    const addFile = async (pagePath: string, ref: string): Promise<void> => {
      if (!vaultRoot) return
      const abs = await this.vault.resolveAttachment(pagePath, ref).catch(() => null)
      if (!abs) return
      const alive = await fs.stat(abs).then((s) => s.isFile()).catch(() => false)
      if (!alive) return
      const rel = path.relative(vaultRoot, abs).split(path.sep).join('/')
      if (rel.startsWith('..')) return
      files.add(rel)
    }
    while (queue.length) {
      const p = queue.pop()!
      if (visited.has(p)) continue
      visited.add(p)
      const e = this.entries.get(p)
      if (!e) continue
      const fd = `${p.replace(/\.md$/i, '')}.fd/`
      for (const q of allPages) if (nfc(q).startsWith(nfc(fd)) && !visited.has(q)) queue.push(q)
      for (const t of e.links) {
        const hit = resolvePageName(t, allPages, p)
        if (hit && !visited.has(hit)) queue.push(hit)
      }
      for (const raw of e.embeds) {
        const hash = raw.lastIndexOf('#')
        const base = (hash >= 0 ? raw.slice(0, hash) : raw).trim()
        if (!base) continue // 本笔记内块嵌入
        const ext = /\.([a-z0-9]+)$/i.exec(base)?.[1]
        if (!ext || /^md$/i.test(ext)) {
          const hit = resolvePageName(base.replace(/\.md$/i, ''), allPages, p) ?? byNfc.get(nfc(base))
          if (hit && !visited.has(hit)) queue.push(hit)
        } else {
          await addFile(p, base)
        }
      }
      let m: RegExpExecArray | null
      IMG_RE.lastIndex = 0
      while ((m = IMG_RE.exec(e.text))) {
        const u = m[1].trim()
        if (!isExternal(u)) await addFile(p, u)
      }
    }
    return {
      pages: [...visited].filter((p) => !inSeedScope(p)).sort(),
      files: [...files].filter((f) => !inSeedScope(f)).sort(),
      // 文件夹条目的「子页面」= 整棵子树,列出来只是噪音(勾选粒度按文件夹走),故仅页面条目给。
      subPages: kind === 'page' ? seeds.filter((p) => nfc(p) !== root).sort() : [],
    }
  }

  /** Resolve a `![[note#id]]` embed to its content + owning note (note-scoped by id). */
  resolveBlock(target: string, sourcePathIn?: string): { path: string; content: string; type: string } | null {
    const sourcePath = sourcePathIn && vaultRel(sourcePathIn)
    // `|别名` / `|宽度` 不参与解析(评审 L-15:`![[笔记|300]]` 原先整条拿去匹配 → 恒「嵌入丢失」)。
    const { note, subpath } = splitNoteEmbed(target)
    const bare = subpath ? `${note}#${subpath}` : note
    // 被嵌笔记按**源笔记所在处**就近解析(同目录 → 源的 .fd 子笔记 → 全库,四级规则同 `[[链接]]`);
    // 原先不带 sourcePath,同名笔记一律取全库第一篇 = 嵌错。笔记名为空(`![[#标题]]`)= 源笔记自己。
    const pages = [...this.entries.keys()].sort()
    const ownerPath = note ? resolvePageName(note, pages, sourcePath) : sourcePath && this.entries.has(sourcePath) ? sourcePath : null
    const owner = ownerPath ? this.entries.get(ownerPath) : undefined
    // ① v3 标记块 `![[笔记#3]]`(按 id,笔记名限域):先看就近解析到的那篇,再退回按名扫全库(与从前逐字一致)。
    const { noteKey, id } = parseEmbedTarget(bare)
    const own = owner?.blocks.find((x) => x.id === id)
    if (owner && own) return { path: owner.path, content: own.content, type: 'markdown' }
    for (const e of this.entries.values()) {
      if (noteKey && e.key !== noteKey) continue
      const b = e.blocks.find((x) => x.id === id)
      if (b) return { path: e.path, content: b.content, type: 'markdown' }
    }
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

  /** 全库正文里带 `@` 时间标记的行(只读)。索引已持有清洗后的全文(stripForIndex 只剥
   *  frontmatter 与注释,`- [ ]` 与 `#` 标题原样留着)且随 watcher 逐文件增量更新 ——
   *  这里只遍历内存字符串,不读盘、不碰 build()。解析口径单源在 @amadeus-shared/mdMarks。 */
  marks(): MdMark[] {
    const out: MdMark[] = []
    for (const e of [...this.entries.values()].sort((a, b) => a.path.localeCompare(b.path))) {
      out.push(...parseMdMarks(e.text, e.path, e.title))
    }
    return out
  }

  noteReplaceCandidates(query: string): string[] {
    return query ? [...this.entries.values()].filter((e) => e.text.includes(query)).map((e) => e.path) : []
  }

  search(query: string): SearchHit[] {
    const parsed = parseSearchQuery(query)
    if (hasTagFilter(parsed)) {
      const text = parsed.text.toLowerCase()
      const textTerms = text ? searchTerms(text) : []
      return tagSearch(this.entries.values(), parsed, (e) => this.textHit(e, text, textTerms), textTerms)
    }
    const q = query.trim().toLowerCase()
    if (!q) return []
    // 多词 = **模糊到词一级**:全部词都出现即命中,顺序不论、隔着什么符号也不论
    // (用户实报:「moc forsion」要能找到 moc-forsion)。单词查询与从前逐字节一致。
    const terms = searchTerms(q)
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
    const bodyIdx = e.lower.indexOf(q) >= 0 ? e.lower.indexOf(q) : terms.map((t) => e.lower.indexOf(t)).find((i) => i >= 0) ?? -1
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
        if (n > 20) break
      }
      score += Math.min(5, n)
    }
    if (titleHit) {
      score += 12
      if (terms.length > 1 && !title.includes(q)) score -= 4 // 分词命中不如整串命中
      if (!snippet) snippet = e.plain.replace(/\s+/g, ' ').trim().slice(0, 120)
      if (e.title.toLowerCase() === q) score += 8
    }
    return { path: e.path, title: e.title, snippet, line, score }
  }

  backlinks(targetPathIn: string): BacklinkRef[] {
    const targetPath = vaultRel(targetPathIn)
    if (!pageKey(targetPath)) return []
    // 逐条把原始链接按「源笔记上下文」重解析,只有真正解析到 targetPath 的才算反链
    // (重名笔记不再互相污染)。pages 排序 = 解析规则(4)的确定性并列序。
    // ponytail: O(entries×links×pages) 朴素扫,个人 vault 规模足够。
    const pages = [...this.entries.keys()].sort()
    const out: BacklinkRef[] = []
    for (const e of this.entries.values()) {
      if (e.path === targetPath) continue
      const isMatch = (l: string): boolean => resolvePageName(l, pages, e.path) === targetPath
      if (!e.links.some(isMatch)) continue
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
    const targetPath = vaultRel(targetPathIn)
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
    const mine = assetRefs(self.text)
    if (!mine.length) return []
    const shared = new Set<string>()
    for (const e of this.entries.values()) {
      if (e.path === pagePath) continue
      for (const r of assetRefs(e.text)) shared.add(assetKey(r))
    }
    const out: string[] = []
    for (const ref of mine) {
      if (shared.has(assetKey(ref))) continue
      const abs = await this.vault.resolveAttachment(pagePath, ref)
      if (!abs) continue
      // 附件只认普通文件:引用解析到目录(`[子](x.fd)`)时整棵连带删是误删(Codex 评审 09-17)
      if (!(await fs.stat(abs).then((st) => st.isFile(), () => false))) continue
      const rel = path.relative(root, abs)
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel) && !out.includes(vaultRel(rel))) out.push(vaultRel(rel))
    }
    return out.sort()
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

/** 查询串 → 词表。空白/连字符/下划线/斜杠/点一律当分隔符 —— 用户不该记得原名里到底用的哪一种
 *  (实报:「moc forsion」要找得到 moc-forsion)。切不出多个词时返回原串,行为与从前逐字节一致。 */
export function searchTerms(q: string): string[] {
  const parts = q.split(/[\s\-_/.]+/).filter(Boolean)
  return parts.length > 1 ? parts : [q]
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
