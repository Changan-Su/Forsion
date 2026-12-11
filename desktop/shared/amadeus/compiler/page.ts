// High-level page orchestration for the v3 single-file format. Pure of Node/Electron:
// all disk access goes through an injected CompilerIO (paths relative to the note's parent
// folder; the main process supplies a vault-clamped, atomic-write impl).
//
// A note is ONE `.md`: frontmatter (id + layout) + inline block content with `<!-- a id -->`
// markers. Save = write that one file. Load = parse it (no projection, no reconcile). Older
// formats (v1 sidecars, v2 folder bundle) are migrated to inline on first open.

import { compile } from './compile'
import { parseLayout } from './manifest'
import { parseBody } from './markers'
import {
  bumpNextId,
  generateColumnId,
  generatePageId,
  generateRowId,
  nextBlockId,
  pageFileName,
  stripPageBasename,
} from './names'
import { extractFrontmatterExtra, parseFrontmatter, schemaMajorOf, stripFrontmatter } from './split'
import {
  COMPILER_VERSION,
  PAGE_SCHEMA,
  type BlockId,
  type ColumnNode,
  type LoadedBlock,
  type LoadedPage,
  type PageManifest,
  type RowNode,
  type StackNode,
} from './types'

/** Disk surface, relative to the note's parent folder. Implemented in the main process. */
export interface CompilerIO {
  readFile(relPath: string): Promise<string>
  writeFile(relPath: string, data: string): Promise<void>
  deleteFile(relPath: string): Promise<void>
  exists(relPath: string): Promise<boolean>
  /** File/dir names (not paths) in the given subfolder ('' / omitted = the note's parent folder). */
  listDir(relPath?: string): Promise<string[]>
  /** Recursively remove a subfolder (best-effort; optional — used by v2 migration cleanup). */
  removeDir?(relPath: string): Promise<void>
}

export interface SavePageOptions {
  contents: Record<BlockId, string>
}

const EMPTY_STACK: StackNode = { type: 'stack', children: [] }

/** Major version this compiler understands (from PAGE_SCHEMA 'amadeus.page/3'). */
const SCHEMA_MAJOR = 3

function normalizeWidths(cols: ColumnNode[]): ColumnNode[] {
  const sum = cols.reduce((s, c) => s + (c.width > 0 ? c.width : 0), 0)
  if (sum <= 0) {
    const w = 1 / Math.max(1, cols.length)
    return cols.map((c) => ({ ...c, width: w }))
  }
  return cols.map((c) => ({ ...c, width: (c.width > 0 ? c.width : 0) / sum }))
}

/** Make the layout consistent with the blocks actually present in the body: drop refs whose
 *  block is gone, and append any present-but-unplaced block as a trailing full-width row.
 *  Also rebuilds the full-width column when the frontmatter layout is missing entirely. */
function reconcileRoot(root: StackNode, present: Set<BlockId>): StackNode {
  const placed = new Set<BlockId>()
  const children: RowNode[] = []

  for (const row of root.children) {
    const cols: ColumnNode[] = []
    for (const col of row.columns) {
      const kids = col.children.filter((ref) => {
        if (present.has(ref.ref)) {
          placed.add(ref.ref)
          return true
        }
        return false
      })
      if (kids.length) cols.push({ ...col, children: kids })
    }
    if (cols.length) children.push({ ...row, columns: normalizeWidths(cols) })
  }

  const missing = [...present].filter((id) => !placed.has(id))
  if (missing.length) {
    children.push({
      type: 'row',
      id: generateRowId(),
      columns: [{ id: generateColumnId(), width: 1, children: missing.map((id) => ({ ref: id })) }],
    })
  }
  return { type: 'stack', children }
}

/** Rewrite layout refs through an id remap (used by the one-time legacy-id cleanup). */
function remapLayout(root: StackNode, remap: Map<string, string>): StackNode {
  return {
    type: 'stack',
    children: root.children.map((row) => ({
      type: 'row',
      id: row.id,
      columns: row.columns.map((col) => ({
        id: col.id,
        width: col.width,
        children: col.children.map((ref) => ({ ref: remap.get(ref.ref) ?? ref.ref })),
      })),
    })),
  }
}

function hydrate(
  manifest: PageManifest,
  contents: Record<BlockId, string>,
): Record<BlockId, LoadedBlock> {
  const blocks: Record<BlockId, LoadedBlock> = {}
  for (const [id, entry] of Object.entries(manifest.blocks)) {
    blocks[id] = { id, type: entry.type, content: contents[id] ?? '' }
  }
  return blocks
}

/** Build an in-memory page from a set of block ids + contents + a (possibly empty) layout. */
function buildPage(
  pagePath: string,
  id: string,
  layout: StackNode,
  blockTypes: Record<BlockId, string>,
  contents: Record<BlockId, string>,
  createdAt: string,
  now: string,
  fmExtra?: string,
  nextId?: number,
  order?: BlockId[],
): LoadedPage {
  // order = 源文档序。Object.keys 会把整数形键按数值升序枚举(JS 语义),缺布局时未放置块
  // 若按键序接尾行,正文顺序被静默重排(Codex #6)——调用方能给源序就给。
  const present = new Set(order ?? Object.keys(blockTypes))
  const manifest: PageManifest = {
    schema: PAGE_SCHEMA,
    id,
    title: stripPageBasename(pagePath),
    createdAt,
    updatedAt: now,
    compiler: { version: COMPILER_VERSION },
    root: reconcileRoot(layout, present),
    blocks: Object.fromEntries(Object.entries(blockTypes).map(([bid, t]) => [bid, { type: t }])),
    ...(fmExtra ? { fmExtra } : {}),
    ...(nextId && nextId > 0 ? { nextId } : {}),
  }
  return { manifest, blocks: hydrate(manifest, contents) }
}

export async function savePage(
  io: CompilerIO,
  pagePath: string,
  manifest: PageManifest,
  opts: SavePageOptions,
): Promise<void> {
  await io.writeFile(pageFileName(pagePath), compile(manifest, opts.contents))
}

/** Create a brand-new note with a single empty markdown block. */
export async function newPage(io: CompilerIO, pagePath: string, now: string): Promise<LoadedPage> {
  const id = nextBlockId([])
  const page = buildPage(pagePath, generatePageId(), EMPTY_STACK, { [id]: 'markdown' }, { [id]: '' }, now, now)
  await savePage(io, pagePath, page.manifest, { contents: { [id]: '' } })
  return page
}

/** A foreign / not-yet-Amadeus note (no `amadeus_page` frontmatter): load it in memory as a
 *  SINGLE markdown block (块只由 `<!-- a id -->` 标记切分,不按段落/空行拆分),preserving the
 *  raw body verbatim (no remark re-stringify) so Obsidian 等来源的 .md 原样呈现、不被拆成奇怪的多块。
 *  DO NOT write — only adopt to v3 on the first real edit. */
function importForeign(pagePath: string, raw: string, now: string): LoadedPage {
  // 掐首尾空行但保住首个非空行的行首横向空白:行首制表符是段落缩进档(indentIo,2026-08-14)。
  // trimEnd 而非 /\s+$/(长空白 run 二次方回溯,评审 P1);\r? 防 CRLF 垃圾前缀。
  const body = stripFrontmatter(raw).replace(/^(?:[ \t]*\r?\n)+/, '').trimEnd()
  const id = nextBlockId([])
  // 外来 fm(如 Obsidian properties)进 fmExtra,否则首次编辑落盘即被销毁。
  return buildPage(pagePath, generatePageId(), EMPTY_STACK, { [id]: 'markdown' }, { [id]: body }, now, now, extractFrontmatterExtra(raw))
}

/** A note whose `amadeus_schema` major is newer than this compiler: load it VERBATIM as a
 *  single read-only-ish block and flag it — compile() refuses to write flagged pages, so an
 *  old client can never "repair" (renumber + rewrite) a future-format note into v3. */
function futureSchemaPage(
  pagePath: string,
  raw: string,
  fm: Record<string, string>,
  now: string,
): LoadedPage {
  const page = importForeign(pagePath, raw, now)
  page.manifest.id = fm.amadeus_page
  page.manifest.schemaTooNew = true
  return page
}

/** Parse a v3 note: frontmatter (id + layout) + inline marker-delimited block content.
 *  `renumbered` is true when pathological blocks were healed — loadPage persists that
 *  one-time cleanup. 病理只有两类:无标记内容(id=null 的前导/游离段)与重复 id(不补号则
 *  后者静默覆盖前者,内容丢失)。合法且唯一的 id——含 agent/mindmap 插件写的字母 id——
 *  一律保号:layout 之外 frontmatter 里还有块 id 树(mindmap:/dashboard 键),那条链不在
 *  compiler 手里,重编号会把它们悄悄剪断(2026-08-13 前这里对任何非数字 id 全篇重编号)。 */
function parseV3(
  pagePath: string,
  raw: string,
  fm: Record<string, string>,
  now: string,
): { page: LoadedPage; renumbered: boolean } {
  const parsed = parseBody(stripFrontmatter(raw))
  const layout = parseLayout(fm.amadeus_layout)
  const fmExtra = extractFrontmatterExtra(raw)
  const fmNextId = Number.parseInt(fm.amadeus_next_id ?? '', 10)

  // 补号的分配池必须先装入全部现存 id(而非边扫边加):否则给前导内容补的号可能撞上
  // 文档后部尚未扫到的数字 id,把无辜块挤成「重复」。
  const present = new Set<BlockId>()
  for (const b of parsed) if (b.id != null) present.add(b.id)

  // 高水位超出安全整数按不存在处理:以它当 floor 分配会因浮点 +1 不动而撞号。
  let nextId: number | undefined = Number.isSafeInteger(fmNextId) && fmNextId > 0 ? fmNextId : undefined
  let healed = false
  const seenOnce = new Set<BlockId>()
  const blockTypes: Record<BlockId, string> = {}
  const contents: Record<BlockId, string> = {}
  const order: BlockId[] = []
  for (const b of parsed) {
    let id: BlockId
    // `__proto__` 是普通对象上的原型访问器:赋值不产生自有键,Object.keys 看不见,整块内容
    // 会从解析结果里消失(Codex #1)——按病理块补号,不保留。
    if (b.id != null && b.id !== '__proto__' && !seenOnce.has(b.id)) {
      seenOnce.add(b.id)
      id = b.id
    } else {
      // 补号同样尊重并推进高水位:绝不复用已退役号段(外部 `![[note#N]]` 会静默错绑)。
      id = nextBlockId(present, nextId)
      // 兜底闸:任何路径算出的「新」号若与现存同号,退回带后缀的字母 id(合法字符集,
      // 永不重编号)——补号绝不允许覆盖既有内容。
      for (let i = 2; present.has(id); i++) id = `${nextBlockId(present, nextId)}-${i}`
      present.add(id)
      nextId = bumpNextId(nextId, id)
      healed = true
    }
    blockTypes[id] = 'markdown'
    contents[id] = b.content
    order.push(id)
  }
  // 重复 id 的 layout ref 天然归首个保号块;补号块无 ref → buildPage 的 reconcileRoot
  // 把它们按源序接到尾部整宽行。
  return { page: buildPage(pagePath, fm.amadeus_page, layout, blockTypes, contents, now, now, fmExtra, nextId, order), renumbered: healed }
}

/** Open a note: migrate v1/v2 if present, else parse v3, else adopt a foreign note, else create new.
 *  `persist: false` = 只读加载(page:read:悬停预览、模板、远程只读通道):迁移 / 补号只在内存里做,
 *  一个字节都不写、不删 —— 读一眼不该顺手改用户文件。缺文件照 createIfMissing 抛或建(只读调用方都传 false)。
 *
 *  旧格式迁移会重写 note.md 并删旧文件,所以「读不全 ≠ 空」:任何一块缺失 / 读失败、清单读不了、
 *  或迁出来全空而 note.md 有正文,一律不迁 —— note.md 在就照它打开(不写不删,旧文件留着待恢复),
 *  不在而又有块读失败就抛错。note.md 已声明 amadeus.page/3 时旧文件只是残留(上次清理没删干净、同步盘
 *  复活了隐藏文件),v3 赢,绝不让旧内容盖回去。仪器:compiler/migrateSafety.test.ts。 */
export async function loadPage(
  io: CompilerIO, pagePath: string, now: string,
  options: { createIfMissing?: boolean; persist?: boolean } = {},
): Promise<LoadedPage> {
  const pageFile = pageFileName(pagePath)
  const persist = options.persist !== false

  // 版本闸必须先于 v1/v2 迁移:残留的旧 sidecar/bundle 会让 migrate 直接重写 main.md,
  // 未来格式的笔记就这样被「修复」回 v3(Codex)。
  // 存在却读不了的 note.md 在这里直接抛:不能当「没有 note.md」往下走去迁移 / 新建覆盖它。
  const raw = (await io.exists(pageFile)) ? await io.readFile(pageFile) : null
  // Navigation/reload can arrive after a move. Only an explicit creation flow
  // may materialize a missing path; even leftover legacy sidecars must not
  // resurrect the old note during a read.
  if (raw == null && options.createIfMissing === false) throw new Error(`Note not found: ${pagePath}`)
  const rawFm = raw != null ? parseFrontmatter(raw) : null
  if (rawFm?.amadeus_page) {
    const major = schemaMajorOf(rawFm)
    if (major != null && major > SCHEMA_MAJOR) return futureSchemaPage(pagePath, raw!, rawFm, now)
  }

  // note.md 已声明 amadeus.page/3 → 旧文件只是残留,不碰(也不删:留着不伤人,删错了收不回)。
  // 不看正文里有没有块标记:外部编辑器删掉标记、零块页都还是 v3,拿旧文件盖它就是丢新正文;
  // 宁可让极少数「头是 v3、正文仍是旧投影」的笔记显示投影(旧文件原样在盘上),也不冒覆盖的险。
  const alreadyV3 = rawFm != null && schemaMajorOf(rawFm) === SCHEMA_MAJOR
  let legacyHeld = false // 有旧文件但没迁(数据不全):这次打开整篇不落盘
  if (!alreadyV3) {
    const legacy = await readLegacy(io, pagePath, now, raw)
    if (legacy.kind === 'unreadable') {
      if (raw == null) throw legacy.error
      legacyHeld = true
    } else if (legacy.kind === 'ok') {
      const { page, missing, failed, cleanup } = legacy
      const contents = Object.values(page.blocks).map((b) => b.content)
      const rawBody = raw != null ? legacyProjectionBody(raw, stripPageBasename(pagePath)) : ''
      const blankOverBody = rawBody !== '' && contents.every((c) => c.trim() === '')
      if (raw == null) {
        // 没有 note.md 可盖。读失败的块不知道是什么 → 抛,不写。缺块(或清单外还有块文件)→ 只在内存里给,
        // 不落盘:等缺的块同步回来,下次打开还能完整迁移;用户真编辑了才由保存写出 v3(旧文件仍留着)。
        if (failed) throw new Error(`amadeus: legacy note data could not be read, not migrating: ${pagePath}`)
        if (persist && !missing) {
          await savePage(io, pagePath, page.manifest, { contents: contentsOf(page) })
          await cleanup()
        }
        return page
      }
      if (!missing && !failed && !blankOverBody) {
        if (persist) {
          await savePage(io, pagePath, page.manifest, { contents: contentsOf(page) })
          await cleanup()
        }
        return page
      }
      legacyHeld = true
    }
  }
  if (legacyHeld) console.warn('[amadeus] legacy note data incomplete; opened note.md as-is without migrating', pagePath)

  if (raw == null) return newPage(io, pagePath, now)
  const fm = rawFm!
  if (!fm.amadeus_page) return importForeign(pagePath, raw, now)

  const { page, renumbered } = parseV3(pagePath, raw, fm, now)
  if (renumbered && persist && !legacyHeld) {
    // Persist the one-time legacy-id cleanup so the file shows clean numbers too.
    await savePage(io, pagePath, page.manifest, { contents: contentsOf(page) })
  }
  return page
}

/** 旧投影 note.md 去掉**本页**旧块文件的嵌入(`![[note.amadeus/x.block.md]]`、`![[.note.b_x.md]]`)和
 *  `<!-- a id -->` 块标记后剩下的正文:完整但内容为空的旧笔记,其投影只有这些自动生成的东西,不算「有正文」
 *  (Codex 评审 P2)。别的页的嵌入、普通 HTML 注释都是用户正文,一律留着算数。 */
function legacyProjectionBody(raw: string, base: string): string {
  const b = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const ownEmbed = new RegExp(`!\\[\\[(?:[^\\]\\n|]*/)?(?:${b}\\.amadeus/[^\\]\\n|/]+\\.block\\.md|\\.${b}\\.b_[^\\]\\n|/]+\\.md)(?:\\|[^\\]\\n]*)?\\]\\]`, 'g')
  return stripFrontmatter(raw).replace(ownEmbed, '').replace(/<!--\s*a\s+\S+\s*-->/g, '').trim()
}

function contentsOf(page: LoadedPage): Record<BlockId, string> {
  const contents: Record<BlockId, string> = {}
  for (const [id, b] of Object.entries(page.blocks)) contents[id] = b.content
  return contents
}

/** Parse a full page-source string (frontmatter + `<!-- a id -->` marker body, or foreign
 *  markdown without markers) into an in-memory page — the inverse of compile(). Pure (no disk);
 *  used by the renderer's source-Markdown editor to round-trip raw edits back into the model. */
export function parsePageSource(pagePath: string, raw: string, now: string): LoadedPage {
  const fm = parseFrontmatter(raw)
  if (!fm.amadeus_page) return importForeign(pagePath, raw, now)
  const major = schemaMajorOf(fm)
  if (major != null && major > SCHEMA_MAJOR) return futureSchemaPage(pagePath, raw, fm, now)
  return parseV3(pagePath, raw, fm, now).page
}

type LegacyRead =
  | { kind: 'none' }
  /** 清单 / 索引存在但读不了或不是 JSON(断电后的零字节文件等):不知道里面是什么。 */
  | { kind: 'unreadable'; error: unknown }
  /** missing = 有块文件确实不在了;failed = 有块文件在但读失败。cleanup 删旧文件(只在读全且已写成 v3 后调)。 */
  | { kind: 'ok'; page: LoadedPage; missing: boolean; failed: boolean; cleanup: () => Promise<void> }

async function readLegacy(io: CompilerIO, pagePath: string, now: string, raw: string | null): Promise<LegacyRead> {
  const base = stripPageBasename(pagePath)
  if (await io.exists(`.${base}.amadeus.json`)) return readV1(io, pagePath, now, raw)
  if (await io.exists(`${base}.amadeus/index.json`)) return readV2(io, pagePath, now, raw)
  return { kind: 'none' }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v != null && typeof v === 'object' && !Array.isArray(v)
}

/** 旧布局树至少得是 `{type:'stack', children: []}`,否则 remapLayout 会抛 TypeError(note.md 永远打不开);
 *  不像样就丢几何,块由 reconcileRoot 按序接回。 */
function legacyRoot(root: unknown): StackNode {
  return isPlainObject(root) && Array.isArray(root.children) ? ({ ...root, type: 'stack' } as unknown as StackNode) : EMPTY_STACK
}

/** remapLayout 对坏几何会抛:先按原样试,抛了就丢几何(块由 reconcileRoot 按序接回),内容不受影响。 */
function remapLayoutSafe(root: StackNode, remap: Map<string, string>): StackNode {
  try {
    return remapLayout(root, remap)
  } catch {
    return EMPTY_STACK
  }
}

/** 旧系统文件不算「清单外的块」(Finder / 资源管理器自己生成的)。 */
const OS_JUNK = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini'])

/** 清单里的侧车路径 → 笔记文件夹里的文件名;带子路径 / `..` 的一律不认(不会被当成已读,更不会被清理删掉)。 */
function sidecarName(file: string): string | null {
  const n = file.replace(/^(?:\.\/)+/, '')
  return /[\\/]/.test(n) || n === '..' ? null : n
}

async function readJson<T>(io: CompilerIO, relPath: string): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> {
  try {
    const value = JSON.parse(await io.readFile(relPath)) as unknown
    if (!isPlainObject(value)) throw new Error(`amadeus: legacy manifest is not an object: ${relPath}`)
    // 清单里每个块条目都得是对象:`"b_aa": null` 之类说明清单坏了,按读不了处理(旧代码在这里也会抛)。
    const blocks = value.blocks
    // 块 id 会拼进文件路径(v2 的 `<folder>/<id>.block.md` 还会被清理删掉):带路径分隔或 `..` 的按坏清单处理。
    if (blocks !== undefined && (!isPlainObject(blocks) || !Object.values(blocks).every(isPlainObject) || Object.keys(blocks).some((k) => /[\\/]|\.\./.test(k)))) {
      throw new Error(`amadeus: legacy manifest has malformed block entries: ${relPath}`)
    }
    return { ok: true, value: value as T }
  } catch (error) {
    return { ok: false, error }
  }
}

/** 读一个旧块文件:不在 → missing;在但读不了 → failed(不知道 ≠ 空)。 */
async function readLegacyBlock(io: CompilerIO, relPath: string): Promise<{ content: string; missing: boolean; failed: boolean }> {
  try {
    if (!(await io.exists(relPath))) return { content: '', missing: true, failed: false }
    return { content: await io.readFile(relPath), missing: false, failed: false }
  } catch {
    return { content: '', missing: false, failed: true }
  }
}

/** Read an old v1 page (`.<base>.amadeus.json` manifest + `.<base>.b_*.md` sidecars) into memory. */
async function readV1(io: CompilerIO, pagePath: string, now: string, raw: string | null): Promise<LegacyRead> {
  const base = stripPageBasename(pagePath)
  const oldName = `.${base}.amadeus.json`
  const read = await readJson<{
    id?: string
    createdAt?: string
    root?: StackNode
    blocks?: Record<string, { type?: string; file?: string }>
  }>(io, oldName)
  if (!read.ok) return { kind: 'unreadable', error: read.error }
  const old = read.value
  const blockTypes: Record<BlockId, string> = {}
  const contents: Record<BlockId, string> = {}
  const remap = new Map<string, string>()
  const readFiles = new Set<string>()
  let missing = false
  let failed = false
  let i = 0
  for (const [oldId, entry] of Object.entries(old.blocks ?? {})) {
    const id = String(++i) // migrate straight to clean numeric ids
    remap.set(oldId, id)
    blockTypes[id] = typeof entry.type === 'string' ? entry.type : 'markdown'
    const file = typeof entry.file === 'string' ? entry.file : `.${base}.${oldId}.md`
    const r = await readLegacyBlock(io, file)
    const name = sidecarName(file)
    if (!r.missing && !r.failed && name) readFiles.add(name)
    contents[id] = r.content
    missing ||= r.missing
    failed ||= r.failed
  }
  // 清单外还躺着块侧车(清单坏了 / 半截写入):它们的内容迁不进来 → 按不完整处理,不写不删。
  try {
    if ((await io.listDir()).some((n) => n.startsWith(`.${base}.b_`) && !readFiles.has(n))) missing = true
  } catch {
    missing = true
  }
  // 迁移会立刻重写 main.md——外来 frontmatter(Obsidian properties)必须先捞出来,否则一次打开即销毁。
  const fmExtra = raw != null ? extractFrontmatterExtra(raw) : '' // v1 可能没有 main.md 投影
  let page: LoadedPage
  try {
    page = buildPage(pagePath, typeof old.id === 'string' ? old.id : generatePageId(), remapLayoutSafe(legacyRoot(old.root), remap), blockTypes, contents, typeof old.createdAt === 'string' ? old.createdAt : now, now, fmExtra)
  } catch (error) {
    return { kind: 'unreadable', error }
  }
  // 只删清单本身和这次真读进来的块侧车(文件名形如 `.<base>.b_*.md`,不带路径),清单外的文件一个不碰。
  const pageFile = pageFileName(pagePath)
  const cleanup = async (): Promise<void> => {
    try {
      for (const n of [...readFiles].filter((f) => f.startsWith(`.${base}.b_`) && f.endsWith('.md') && f !== pageFile)) await io.deleteFile(n)
      await io.deleteFile(oldName)
    } catch {
      /* best-effort cleanup */
    }
  }
  return { kind: 'ok', page, missing, failed, cleanup }
}

/** Read a v2 folder bundle (`<base>.amadeus/index.json` + `<id>.block.md` files) into memory. */
async function readV2(io: CompilerIO, pagePath: string, now: string, raw: string | null): Promise<LegacyRead> {
  const base = stripPageBasename(pagePath)
  const folder = `${base}.amadeus`
  const read = await readJson<{
    ownerId?: string
    createdAt?: string
    blocks?: Record<string, { type?: string }>
  }>(io, `${folder}/index.json`)
  if (!read.ok) return { kind: 'unreadable', error: read.error }
  const idx = read.value
  let layout: StackNode = EMPTY_STACK
  let fmExtra = ''
  if (raw != null) {
    try {
      layout = parseLayout(parseFrontmatter(raw).amadeus_layout)
    } catch {
      layout = EMPTY_STACK // 排版坏了只丢几何,不丢内容(reconcileRoot 会把块接回去)
    }
    fmExtra = extractFrontmatterExtra(raw) // 迁移即重写文件,外来 fm 必须保留
  }
  const blockTypes: Record<BlockId, string> = {}
  const contents: Record<BlockId, string> = {}
  const remap = new Map<string, string>()
  let missing = false
  let failed = false
  let i = 0
  const readFiles = new Set<string>(['index.json'])
  for (const [oldId, entry] of Object.entries(idx.blocks ?? {})) {
    const id = String(++i) // migrate straight to clean numeric ids
    remap.set(oldId, id)
    blockTypes[id] = typeof entry.type === 'string' ? entry.type : 'markdown'
    const r = await readLegacyBlock(io, `${folder}/${oldId}.block.md`)
    if (!r.missing && !r.failed) readFiles.add(`${oldId}.block.md`)
    contents[id] = r.content
    missing ||= r.missing
    failed ||= r.failed
  }
  // 目录里还有清单外的文件:迁不全 → 不写不删(下面的清理是整目录删除,必须先确认里面只剩读过的)。
  try {
    if ((await io.listDir(folder)).some((n) => !readFiles.has(n) && !OS_JUNK.has(n))) missing = true
  } catch {
    missing = true
  }
  let page: LoadedPage
  try {
    page = buildPage(pagePath, typeof idx.ownerId === 'string' ? idx.ownerId : generatePageId(), remapLayoutSafe(layout, remap), blockTypes, contents, typeof idx.createdAt === 'string' ? idx.createdAt : now, now, fmExtra)
  } catch (error) {
    return { kind: 'unreadable', error }
  }
  // 逐个删读过的文件;删完复查目录里只剩系统杂项才整目录移除 —— 检查之后同步才落下的块不会被一并删掉。
  const cleanup = async (): Promise<void> => {
    try {
      for (const n of readFiles) if (n !== 'index.json') await io.deleteFile(`${folder}/${n}`)
      await io.deleteFile(`${folder}/index.json`)
      const rest = await io.listDir(folder)
      if (rest.every((n) => OS_JUNK.has(n))) {
        if (io.removeDir) await io.removeDir(folder)
        else for (const n of rest) await io.deleteFile(`${folder}/${n}`)
      }
    } catch {
      /* best-effort cleanup */
    }
  }
  return { kind: 'ok', page, missing, failed, cleanup }
}
