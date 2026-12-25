/** 白板的「纸张 + 网格」设置,存 frontmatter。
 *
 *  为什么不放进场景的 appState:serializeAsJSON 按白名单裁剪 appState,自定义键一个都留不下。
 *  而 frontmatter 是 format.ts 逐字节保留的区域(只换 `## Drawing` 段),往里加几个 YAML 键
 *  在 Obsidian 那边完全无害 —— 场景 JSON 一个字节不动,两边互开的契约不破。
 *
 *  纯字符串进出,不引 @excalidraw/excalidraw,与 format.ts 同级(主进程/单测都能用)。 */

import { isMap, parseDocument } from 'yaml'

import { type Paper, type PaperPattern, type GridDir, type BoardSettings, DEFAULT_BOARD, MIN_STEP, MAX_STEP, isPaper } from '@forsion/xuan/geometry'
// Named exports also work with Vite's development-time CommonJS interop.
export {
  PAPER_IDS, DEFAULT_BOARD, PAGE_GAP, DEFAULT_STEP, MIN_STEP, MAX_STEP, MARGIN,
  GRID_MIN, GRID_MAX, DEFAULT_MAJOR,
  paperSize, elementBounds, pageRect, pageIndexAt, pageRange, stripRect, reflowPoint,
  clampViewport, clampGrid, overlayModel, overlayFields, legacyToEngine, engineDirection, engineGridColor,
  PAPERS, PAPER_KINDS, paperKind, isPaper,
} from '@forsion/xuan/geometry'
export type { Paper, PaperId, PaperKind, PaperPattern, PaperFlow, GridDir, BoardSettings, Bounds, Viewport, GridModel } from '@forsion/xuan/geometry'

// ── frontmatter ──────────────────────────────────────────────────────────────
const FM_RE = /^---\r?\n([\s\S]*?)\r?\n---/
const KEY_H = 'forsion-grid-h'
const KEY_V = 'forsion-grid-v'
const KEY_PAPER = 'forsion-paper'
const KEY_LAND = 'forsion-paper-landscape'
const KEY_FLOW = 'forsion-paper-flow'
const KEY_OPACITY = 'forsion-grid-opacity'
const KEY_FIRST = 'forsion-page-first'
const KEY_LAST = 'forsion-page-last'
const KEY_DIR = 'forsion-grid-dir'
const KEY_TOOLS = 'forsion-drawing-tools'
/** 'dots' | 'cornell'. The line spacing is written beside it, so a version that does not know this key draws a grid or lines. */
const KEY_PATTERN = 'forsion-paper-pattern'

// A YAML editor can quote the key or expand the mapping over several lines.
function toolMapping(fm: string) {
  const doc = parseDocument(fm)
  if (doc.errors.length || (doc.contents && !isMap(doc.contents))) throw new Error('Unreadable drawing frontmatter')
  const node = doc.get(KEY_TOOLS, true)
  if (node === undefined) return null
  if (!isMap(node) || !node.range) throw new Error('Unreadable drawing tool settings')
  return { values: node.toJS(doc) as Record<string, unknown>, range: node.range }
}

function readTools(fm: string): Record<string, unknown> | undefined {
  if (!fm.includes(KEY_TOOLS)) return undefined
  try { return toolMapping(fm)?.values } catch { return undefined }
}

/** Splice only our value. Keep the rest of the YAML and the Drawing payload byte-for-byte. */
export function withToolChanges(source: string, patch: Record<string, unknown>): string {
  const front = /^---[ \t]*(\r?\n)([\s\S]*?)(?<=\n)---[ \t]*(?=\r?\n|$)/.exec(source)
  if (!front) {
    if (/^---[ \t]*(?:\r?\n|$)/.test(source)) throw new Error('Unreadable drawing frontmatter')
    return `---\n${KEY_TOOLS}: ${JSON.stringify(patch)}\n---\n${source}`
  }
  const [, nl, fm] = front
  const mapping = toolMapping(fm)
  const value = JSON.stringify({ ...mapping?.values, ...patch })
  const offset = front[0].indexOf('\n') + 1
  if (!mapping) {
    const end = offset + fm.length
    return source.slice(0, end) + KEY_TOOLS + ': ' + value + nl + source.slice(end)
  }
  const [start, end] = mapping.range
  const trailing = fm.slice(start, end).endsWith('\n') ? nl : ''
  return source.slice(0, offset + start) + value + trailing + source.slice(offset + end)
}
/** 手动加页的上限,防手滑按住不放把页带撑到天边。 */
const MAX_PAGES = 200

const lineRe = (k: string): RegExp => new RegExp(`^${k}:[ \\t]*(.*)$`, 'm')

const step = (fm: string, k: string): number => {
  const n = Number(lineRe(k).exec(fm)?.[1]?.trim())
  return Number.isFinite(n) && n >= MIN_STEP ? Math.min(Math.round(n), MAX_STEP) : 0
}

/** 读不出 / 没有 frontmatter → 全缺省(无限画布、无网格),即既有白板的现状。 */
export function readBoard(source: string): BoardSettings {
  const fm = FM_RE.exec(source)?.[1]
  if (!fm) return DEFAULT_BOARD
  const p = lineRe(KEY_PAPER).exec(fm)?.[1]?.trim()
  const paper: Paper | null = isPaper(p?.toUpperCase()) ? p!.toUpperCase() as Paper : isPaper(p?.toLowerCase()) ? p!.toLowerCase() as Paper : null
  return {
    tools: readTools(fm),
    gridH: step(fm, KEY_H),
    gridV: step(fm, KEY_V),
    paper,
    ...(paper && patternOf(fm) ? { pattern: patternOf(fm) } : {}),
    landscape: /^(true|yes|1)$/i.test(lineRe(KEY_LAND).exec(fm)?.[1]?.trim() ?? ''),
    flow: /^h(orizontal)?$/i.test(lineRe(KEY_FLOW).exec(fm)?.[1]?.trim() ?? '') ? 'h' : 'v',
    gridOpacity: opacityOf(fm),
    gridDir: dirOf(fm),
    pageFirst: pageKey(fm, KEY_FIRST, -MAX_PAGES, 0),
    pageLast: pageKey(fm, KEY_LAST, 0, MAX_PAGES),
  }
}

function pageKey(fm: string, key: string, lo: number, hi: number): number {
  const n = Number(lineRe(key).exec(fm)?.[1]?.trim())
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : 0
}

function patternOf(fm: string): PaperPattern | null {
  const v = lineRe(KEY_PATTERN).exec(fm)?.[1]?.trim().toLowerCase()
  return v === 'dots' || v === 'cornell' ? v : null
}

function dirOf(fm: string): GridDir {
  const v = lineRe(KEY_DIR).exec(fm)?.[1]?.trim().toLowerCase()
  return v === 'h' || v === 'v' ? v : 'both'
}

function opacityOf(fm: string): number {
  const n = Number(lineRe(KEY_OPACITY).exec(fm)?.[1]?.trim())
  return Number.isFinite(n) ? Math.min(100, Math.max(10, Math.round(n))) : 100
}

/** 写回 frontmatter:缺省值删键(别在文件里留一堆 `: 0`),其余字节原样。
 *  没有 frontmatter 的源原样返回 —— 那不是画板,不该被我们加料。 */
export function writeBoard(source: string, s: BoardSettings): string {
  const m = FM_RE.exec(source)
  if (!m) return source
  let fm = m[1]
  fm = upsert(fm, KEY_H, s.gridH >= MIN_STEP ? String(Math.round(s.gridH)) : null)
  fm = upsert(fm, KEY_V, s.gridV >= MIN_STEP ? String(Math.round(s.gridV)) : null)
  fm = upsert(fm, KEY_PAPER, s.paper)
  fm = upsert(fm, KEY_PATTERN, s.paper && (s.pattern === 'dots' || s.pattern === 'cornell') ? s.pattern : null)
  fm = upsert(fm, KEY_LAND, s.paper && s.landscape ? 'true' : null)
  fm = upsert(fm, KEY_FLOW, s.paper && s.flow === 'h' ? 'h' : null)
  fm = upsert(fm, KEY_OPACITY, s.gridOpacity >= 100 ? null : String(Math.min(100, Math.max(10, Math.round(s.gridOpacity)))))
  fm = upsert(fm, KEY_DIR, s.gridDir === 'h' || s.gridDir === 'v' ? s.gridDir : null)
  fm = upsert(fm, KEY_FIRST, s.paper && s.pageFirst < 0 ? String(Math.max(-MAX_PAGES, Math.round(s.pageFirst))) : null)
  fm = upsert(fm, KEY_LAST, s.paper && s.pageLast > 0 ? String(Math.min(MAX_PAGES, Math.round(s.pageLast))) : null)
  const nl = m[0].includes('\r\n') ? '\r\n' : '\n'
  return `${source.slice(0, m.index)}---${nl}${fm}${nl}---${source.slice(m.index + m[0].length)}`
}

/** ⚠️ 匹配范围必须含**缩进续行**:YAML 的多行值(`key:\n  A4`)只删标题行会留下一条孤儿缩进行,
 *  整个 frontmatter 在 Obsidian 侧当场解析不了。宁可整块换掉,也不能留半截。 */
const keyBlockRe = (key: string): RegExp => new RegExp(`^${key}:[^\\n]*(?:\\n[ \\t]+[^\\n]*)*\\n?`, 'm')

function upsert(fm: string, key: string, val: string | null): string {
  const re = keyBlockRe(key)
  if (val === null) return fm.replace(re, '')
  if (re.test(fm)) return fm.replace(re, (hit) => `${key}: ${val}${hit.endsWith('\n') ? '\n' : ''}`)
  // 追加到正文末尾,但保留原有的尾部空行 —— 插件模板里 `---` 前那个空行是它的字节形态,别动。
  const trail = /\s*$/.exec(fm)?.[0] ?? ''
  return `${fm.slice(0, fm.length - trail.length)}\n${key}: ${val}${trail}`
}
