/**
 * Pre-publish check for a Forsion web page: what cannot be uploaded, what will not work once published, and what the page stores.
 *
 * This file is kept byte-identical in two repositories: Forsion Extend `src/core/pageCheck.ts` (the publish dialog) and
 * Tangu `tangu-agent/src/tools/builtin/pageCheck.ts` (the publish_web_page tool). Change both together.
 *
 * Pure: no imports, no IO, no wording. Callers feed it the files that would be uploaded and turn the findings into text.
 * Page content is untrusted, so every scanner is a single forward pass; regular expressions only run on text whose
 * whitespace has been collapsed and never nest quantifiers.
 */

export const PAGE_MAX_FILES = 300
export const PAGE_MAX_FILE_BYTES = 5 * 1024 * 1024
/** Used when the server answers but does not say how large a page may be (servers before plan-based sizes). */
export const PAGE_DEFAULT_MAX_BYTES = 20 * 1024 * 1024
/** The largest page size any plan can have on the server. */
export const PAGE_CEILING_BYTES = 64 * 1024 * 1024
/** Text scanned per page. Files past this are reported as unscanned, never as clean. */
export const PAGE_SCAN_BUDGET = 24 * 1024 * 1024

export type StorageApi = 'localStorage' | 'forsion.storage' | 'indexedDB' | 'document.cookie'
export type ResourceKind = 'script' | 'style' | 'font'
export interface ExternalRef { path: string; host: string; kind: ResourceKind; name?: string }
export interface SizedFile { path: string; size: number }

/** stop = the server would refuse the upload; advise = it uploads but visitors run into trouble; note = worth knowing. */
export type PageFinding =
  | { level: 'stop'; kind: 'large_files'; files: SizedFile[]; limit: number }
  | { level: 'stop'; kind: 'too_many_files'; count: number; more: boolean; limit: number }
  | { level: 'stop'; kind: 'page_too_large'; size: number; more: boolean; limit: number }
  /** The server keeps page data, but not for these APIs. */
  | { level: 'advise'; kind: 'storage_unsupported'; apis: StorageApi[]; files: string[] }
  /** The server does not keep page data, so nothing the page stores survives. */
  | { level: 'advise'; kind: 'storage_lost'; apis: StorageApi[]; files: string[] }
  | { level: 'advise'; kind: 'external'; refs: ExternalRef[] }
  | { level: 'note'; kind: 'storage_kept'; apis: StorageApi[]; files: string[] }
  /** The server could not be asked. Covers every storage API the page uses: what to suggest depends on the answer. */
  | { level: 'note'; kind: 'storage_unknown'; apis: StorageApi[]; files: string[] }

export interface PageCheck {
  findings: PageFinding[]
  /** Text files whose content was not looked at (scan budget, or the folder has more entries than the walk covers). */
  unscanned: string[]
  /** The walk stopped early: counts and sizes are lower bounds. */
  partial: boolean
  /** false = the server could not be asked, so the page size limit and data storage were not checked. */
  serverKnown: boolean
}

export interface PageServer {
  /** Total size allowed for one page; null = could not be determined. */
  maxPageBytes: number | null
  /** Whether published pages can store data. true only when the server says so; null = the server could not be asked. */
  pageStorage: boolean | null
}

/** Read the two facts from a successful `GET /api/connect/apps` body. */
export function pageServerOf(list: { maxPageBytes?: unknown; pageStorage?: unknown }): PageServer {
  const n = list.maxPageBytes
  return {
    maxPageBytes: typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.min(n, PAGE_CEILING_BYTES) : PAGE_DEFAULT_MAX_BYTES,
    pageStorage: list.pageStorage === true,
  }
}
export const PAGE_SERVER_UNKNOWN: PageServer = { maxPageBytes: null, pageStorage: null }

const JS_FILE = /\.(?:js|mjs|cjs|ts|tsx|jsx|mts|cts)$/i
const HTML_FILE = /\.html?$/i
const CSS_FILE = /\.css$/i
export const isScannable = (path: string): boolean => JS_FILE.test(path) || HTML_FILE.test(path) || CSS_FILE.test(path)

// ── JavaScript ──

const STORAGE_NAMES: Record<string, StorageApi> = { localStorage: 'localStorage', indexedDB: 'indexedDB' }
const REGEX_AFTER_WORD = new Set(['return', 'typeof', 'case', 'in', 'of', 'delete', 'void', 'throw', 'new', 'else', 'do', 'yield', 'await'])
/** How far to look for the end of a regular expression, and how much of that may come up empty per file before every slash
 *  counts as a division. Keeps a file full of unmatched slashes from costing quadratic time. */
const REGEX_MAX = 4096
const REGEX_MISSES = 4_000_000
const OPEN = '\u0001'
const CLOSE = '\u0002'

/**
 * Drops comments, collapses whitespace, and replaces every string literal with a numbered marker, so that later matching
 * sees neither commented-out code nor text that merely mentions an API. For a template with `${}` only its leading text is kept.
 */
function maskJs(src: string): { code: string; strings: string[] } {
  const strings: string[] = []
  const out: string[] = []
  const n = src.length
  let i = 0
  let misses = 0
  let tail = '' // last few characters of code, for telling a regular expression from a division
  /** One entry per open `${`: how many `{` are open inside it. */
  const templates: number[] = []
  const emit = (s: string): void => { out.push(s); tail = s.length >= 16 ? s.slice(-16) : (tail + s).slice(-16) }
  const literal = (value: string): void => { strings.push(value); emit(`${OPEN}${strings.length - 1}${CLOSE}`) }
  const space = (): void => { if (out.length && out[out.length - 1] !== ' ') out.push(' ') }
  const regexHere = (): boolean => {
    if (!tail) return true
    const c = tail[tail.length - 1]
    if (/[\w$]/.test(c)) return REGEX_AFTER_WORD.has((/[\w$]+$/.exec(tail) as RegExpExecArray)[0])
    return c !== ')' && c !== ']' && c !== CLOSE
  }
  /** Reads template text from `from`; returns the index after the closing backtick or after `${`. */
  const template = (from: number, record: boolean): number => {
    let j = from
    while (j < n) {
      const c = src[j]
      if (c === '\\') { j += 2; continue }
      if (c === '`') { if (record) literal(src.slice(from, j)); return j + 1 }
      if (c === '$' && src[j + 1] === '{') { if (record) literal(src.slice(from, j)); templates.push(0); emit('('); return j + 2 }
      j++
    }
    return n
  }
  while (i < n) {
    const c = src[i]
    if (c === '"' || c === "'") {
      let j = i + 1
      while (j < n && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1
      literal(src.slice(i + 1, Math.min(j, n)))
      i = src[j] === c ? j + 1 : j
    } else if (c === '`') {
      i = template(i + 1, true)
    } else if (c === '/' && src[i + 1] === '/') {
      const e = src.indexOf('\n', i)
      i = e < 0 ? n : e
    } else if (c === '/' && src[i + 1] === '*') {
      const e = src.indexOf('*/', i + 2)
      i = e < 0 ? n : e + 2
      space()
    } else if (c === '/') {
      let end = -1
      if (misses < REGEX_MISSES && regexHere()) {
        let inClass = false
        let j = i + 1
        for (const stop = Math.min(n, i + REGEX_MAX); j < stop && src[j] !== '\n'; j++) {
          const d = src[j]
          if (d === '\\') j++
          else if (d === '[') inClass = true
          else if (d === ']') inClass = false
          else if (d === '/' && !inClass) { end = j; break }
        }
        if (end < 0) misses += j - i
      }
      if (end < 0) { emit('/'); i++ } else { emit(')'); i = end + 1 }
    } else if (c === '{' || c === '}') {
      i++
      if (templates.length) {
        const top = templates.length - 1
        if (c === '{') templates[top]++
        else if (templates[top] === 0) { templates.pop(); emit(')'); i = template(i, false); continue }
        else templates[top]--
      }
      emit(c)
    } else if (c <= ' ' || c === '\u00a0' || c === '\u2028' || c === '\u2029') {
      i++
      space()
    } else {
      let j = i + 1
      while (j < n) {
        const d = src[j]
        if (d <= ' ' || d === '"' || d === "'" || d === '`' || d === '/' || d === '{' || d === '}' || d === '\u00a0' || d === '\u2028' || d === '\u2029') break
        j++
      }
      emit(src.slice(i, j))
      i = j
    }
  }
  return { code: out.join(''), strings }
}

// ── Collecting ──

interface Facts { storage: Map<StorageApi, Set<string>>; refs: Map<string, ExternalRef> }

const SCRIPT_URL = /\.(?:js|mjs|cjs)$/i
const FONT_URL = /\.(?:woff2?|ttf|otf|eot)$/i

/** Parses an address on another site. Relative addresses, data: and blob: give null, and so do Forsion's own hosts. */
function externalUrl(raw: string): URL | null {
  const s = raw.trim()
  if (!/^(?:https?:)?\/\//i.test(s)) return null
  let u: URL
  try { u = new URL(s.startsWith('//') ? `https:${s}` : s) } catch { return null }
  const h = u.hostname.toLowerCase()
  if (!h || h === 'localhost' || h.endsWith('.localhost') || h === '127.0.0.1') return null
  if (h === 'forsion.net' || h.endsWith('.forsion.net')) return null
  return u
}

/** The package name in a CDN address, when the CDN's layout gives it away: esm.sh/peerjs@1.5.4 → peerjs. */
function libraryOf(u: URL): string | undefined {
  const parts = u.pathname.split('/').filter(Boolean)
  const h = u.hostname.toLowerCase()
  if (h === 'cdnjs.cloudflare.com' || h === 'cdn.bootcdn.net') return parts[0] === 'ajax' ? parts[2] : undefined
  if (h === 'cdn.jsdelivr.net') { if (parts[0] !== 'npm') return undefined; parts.shift() }
  else if (h !== 'esm.sh' && h !== 'unpkg.com' && h !== 'cdn.skypack.dev' && h !== 'esm.run') return undefined
  if (!parts.length) return undefined
  if (h === 'esm.sh' && /^v\d+$/.test(parts[0]) && parts.length > 1) parts.shift()
  const name = parts[0].startsWith('@') && parts[1] ? `${parts[0]}/${parts[1]}` : parts[0]
  return name.replace(/^\*/, '').replace(/(.)@.*$/, '$1').slice(0, 80) || undefined
}

function addRef(f: Facts, path: string, raw: string, kind: ResourceKind): void {
  const u = externalUrl(raw)
  if (!u) return
  const name = libraryOf(u)
  const key = `${path}\n${u.host}\n${kind}\n${name ?? ''}`
  if (!f.refs.has(key)) f.refs.set(key, { path, host: u.host, kind, ...(name ? { name } : {}) })
}
function addStorage(f: Facts, path: string, api: StorageApi): void {
  let s = f.storage.get(api)
  if (!s) f.storage.set(api, s = new Set())
  s.add(path)
}

function scanJs(f: Facts, path: string, src: string): void {
  const { code, strings } = maskJs(src)
  for (const m of code.matchAll(/(?<![\w$])(localStorage|indexedDB)(?![\w$])/g)) addStorage(f, path, STORAGE_NAMES[m[1]])
  if (/(?<![\w$])document ?\?? ?\. ?cookie(?![\w$])/.test(code)) addStorage(f, path, 'document.cookie')
  if (/(?<![\w$])forsion ?\?? ?\. ?storage(?![\w$])/.test(code)) addStorage(f, path, 'forsion.storage')
  // window['localStorage']
  for (const m of code.matchAll(/(?<![\w$])(window|self|globalThis|document) ?\[ ?\u0001(\d+)\u0002 ?\]/g)) {
    const v = strings[Number(m[2])]
    if (m[1] === 'document') { if (v === 'cookie') addStorage(f, path, 'document.cookie') }
    else if (Object.prototype.hasOwnProperty.call(STORAGE_NAMES, v)) addStorage(f, path, STORAGE_NAMES[v])
  }
  // import x from '…', import '…', import('…'), export … from '…', importScripts('…'), new Worker('…')
  for (const m of code.matchAll(/(?<![\w$.])(?:from|import|importScripts|Worker|SharedWorker) ?\(? ?\u0001(\d+)\u0002/g)) addRef(f, path, strings[Number(m[1])], 'script')
  for (const s of strings) {
    if (s.length < 8 || !s.includes('//')) continue
    if (s.includes('@import') || s.includes('@font-face')) { scanCss(f, path, s); continue }
    // A bare address of a script, stylesheet or font: assigned to script.src, handed to a loader, and so on
    if (s.length > 2048 || !/^(?:https?:)?\/\/\S+$/i.test(s)) continue
    const u = externalUrl(s)
    if (!u) continue
    if (SCRIPT_URL.test(u.pathname)) addRef(f, path, s, 'script')
    else if (/\.css$/i.test(u.pathname)) addRef(f, path, s, 'style')
    else if (FONT_URL.test(u.pathname)) addRef(f, path, s, 'font')
  }
}

// ── CSS ──

function stripCssComments(src: string): string {
  const out: string[] = []
  let at = 0
  for (;;) {
    const s = src.indexOf('/*', at)
    if (s < 0) { out.push(src.slice(at)); break }
    out.push(src.slice(at, s), ' ')
    const e = src.indexOf('*/', s + 2)
    if (e < 0) break
    at = e + 2
  }
  return out.join('').replace(/\s+/g, ' ')
}

function scanCss(f: Facts, path: string, src: string): void {
  const css = stripCssComments(src)
  for (const m of css.matchAll(/@import ?(?:url\( ?)?["']?([^"')\s;]+)/gi)) addRef(f, path, m[1], 'style')
  const face = /@font-face/gi
  for (let m = face.exec(css); m; m = face.exec(css)) {
    const close = css.indexOf('}', m.index)
    const end = close < 0 ? css.length : close
    for (const u of css.slice(m.index, end).matchAll(/url\( ?["']?([^"')\s]+)/gi)) addRef(f, path, u[1], 'font')
    face.lastIndex = end
  }
}

// ── HTML ──

const decodeAttr = (s: string): string => s.replace(/&(amp|quot|#39|lt|gt);/g, (_m, e: string) => ({ amp: '&', quot: '"', '#39': "'", lt: '<', gt: '>' })[e] as string)

/** Reads the attributes of the tag whose name ends at `from`; returns them and the index after the closing `>`. */
function readAttrs(src: string, from: number): { attrs: Map<string, string>; end: number } {
  const attrs = new Map<string, string>()
  const n = src.length
  const blank = (c: string): boolean => c === ' ' || c === '\n' || c === '\t' || c === '\r' || c === '\f'
  let i = from
  while (i < n) {
    while (i < n && (blank(src[i]) || src[i] === '/')) i++
    if (i >= n) break
    if (src[i] === '>') return { attrs, end: i + 1 }
    const s = i++
    while (i < n && !blank(src[i]) && src[i] !== '=' && src[i] !== '>' && src[i] !== '/') i++
    const name = src.slice(s, i).toLowerCase()
    while (i < n && blank(src[i])) i++
    let value = ''
    if (src[i] === '=') {
      i++
      while (i < n && blank(src[i])) i++
      const q = src[i]
      if (q === '"' || q === "'") {
        const e = src.indexOf(q, i + 1)
        value = src.slice(i + 1, e < 0 ? n : e)
        i = e < 0 ? n : e + 1
      } else {
        const v = i
        while (i < n && !blank(src[i]) && src[i] !== '>') i++
        value = src.slice(v, i)
      }
    }
    if (!attrs.has(name)) attrs.set(name, decodeAttr(value))
  }
  return { attrs, end: n }
}

function scanImportMap(f: Facts, path: string, text: string): void {
  let map: any
  try { map = JSON.parse(text) } catch { return }
  const tables = [map?.imports, ...Object.values(map?.scopes && typeof map.scopes === 'object' ? map.scopes : {})]
  for (const t of tables) if (t && typeof t === 'object') for (const v of Object.values(t)) if (typeof v === 'string') addRef(f, path, v, 'script')
}

function scanHtml(f: Facts, path: string, src: string): void {
  const n = src.length
  let i = 0
  while (i < n) {
    const lt = src.indexOf('<', i)
    if (lt < 0) return
    if (src.startsWith('<!--', lt)) {
      const e = src.indexOf('-->', lt + 4)
      if (e < 0) return
      i = e + 3
      continue
    }
    let j = lt + 1
    while (j < n && /[a-z0-9:-]/i.test(src[j])) j++
    if (j === lt + 1) { i = lt + 1; continue }
    const tag = src.slice(lt + 1, j).toLowerCase()
    const { attrs, end } = readAttrs(src, j)
    i = end
    for (const [k, v] of attrs) if (k.startsWith('on') && v) scanJs(f, path, v)
    if (tag === 'link') {
      const rel = ` ${(attrs.get('rel') ?? '').toLowerCase()} `
      const as = (attrs.get('as') ?? '').toLowerCase()
      const kind: ResourceKind | null = rel.includes(' stylesheet ') ? 'style' : rel.includes(' modulepreload ') ? 'script'
        : rel.includes(' preload ') && (as === 'script' || as === 'style' || as === 'font') ? as : null
      if (kind) addRef(f, path, attrs.get('href') ?? '', kind)
    } else if (tag === 'script' || tag === 'style') {
      const close = tag === 'script' ? /<\/script/gi : /<\/style/gi
      close.lastIndex = end
      const e = close.exec(src)?.index ?? n
      const body = src.slice(end, e)
      i = e
      if (tag === 'style') { scanCss(f, path, body); continue }
      const type = (attrs.get('type') ?? '').trim().toLowerCase()
      if (attrs.get('src')) addRef(f, path, attrs.get('src') as string, 'script')
      if (type === 'importmap') scanImportMap(f, path, body)
      else if (!type || type === 'module' || type.includes('javascript') || type === 'text/babel' || type === 'text/jsx') scanJs(f, path, body)
    }
  }
}

// ── The check ──

/** File names end up in text shown to people and to the model: one line, bounded length. */
const oneLine = (path: string): string => path.replace(/[\u0000-\u001f\u007f\u0085\u2028\u2029]+/g, ' ').slice(0, 300)

const STORAGE_ORDER: StorageApi[] = ['forsion.storage', 'localStorage', 'indexedDB', 'document.cookie']

export interface PageChecker {
  /** One file that would be uploaded, with its uploaded size. `text` is its content; leave it out for files isScannable rejects
   *  and for files over PAGE_MAX_FILE_BYTES. A scannable file within the limit that comes without text counts as unscanned. */
  add(path: string, size: number, text?: string): void
  /** The caller stopped walking before it had seen every file. */
  truncated(): void
  /** Whether there is room to scan this many more bytes of text; callers can skip reading the file when there is not. */
  room(size: number): boolean
  result(server: PageServer): PageCheck
}

export function createPageCheck(): PageChecker {
  const f: Facts = { storage: new Map(), refs: new Map() }
  const large: SizedFile[] = []
  const unscanned: string[] = []
  let count = 0
  let total = 0
  let budget = PAGE_SCAN_BUDGET
  let partial = false
  const room = (size: number): boolean => size <= budget
  return {
    room,
    add(rawPath, size, text) {
      const path = oneLine(rawPath)
      count++
      total += size
      if (size > PAGE_MAX_FILE_BYTES) { large.push({ path, size }); return }
      if (!isScannable(path)) return
      if (text === undefined || !room(size)) { unscanned.push(path); return }
      budget -= size
      if (HTML_FILE.test(path)) scanHtml(f, path, text)
      else if (CSS_FILE.test(path)) scanCss(f, path, text)
      else scanJs(f, path, text)
    },
    truncated() { partial = true },
    result(server) {
      const findings: PageFinding[] = []
      if (large.length) findings.push({ level: 'stop', kind: 'large_files', files: [...large].sort((a, b) => b.size - a.size), limit: PAGE_MAX_FILE_BYTES })
      if (count > PAGE_MAX_FILES) findings.push({ level: 'stop', kind: 'too_many_files', count, more: partial, limit: PAGE_MAX_FILES })
      const limit = server.maxPageBytes ?? PAGE_CEILING_BYTES
      if (total > limit) findings.push({ level: 'stop', kind: 'page_too_large', size: total, more: partial, limit })

      const used = STORAGE_ORDER.filter((a) => f.storage.has(a))
      const filesOf = (apis: StorageApi[]): string[] => [...new Set(apis.flatMap((a) => [...(f.storage.get(a) as Set<string>)]))]
      const never = used.filter((a) => a === 'indexedDB' || a === 'document.cookie')
      const kept = used.filter((a) => a === 'localStorage' || a === 'forsion.storage')
      if (server.pageStorage === false && used.length) findings.push({ level: 'advise', kind: 'storage_lost', apis: used, files: filesOf(used) })
      if (server.pageStorage && never.length) findings.push({ level: 'advise', kind: 'storage_unsupported', apis: never, files: filesOf(never) })
      if (f.refs.size) findings.push({ level: 'advise', kind: 'external', refs: [...f.refs.values()] })
      if (server.pageStorage && kept.length) findings.push({ level: 'note', kind: 'storage_kept', apis: kept, files: filesOf(kept) })
      if (server.pageStorage === null && used.length) findings.push({ level: 'note', kind: 'storage_unknown', apis: used, files: filesOf(used) })
      return { findings, unscanned, partial, serverKnown: server.maxPageBytes !== null && server.pageStorage !== null }
    },
  }
}
