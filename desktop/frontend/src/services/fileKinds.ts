/**
 * 文件类型工具:图标 / 预览种类 / 语言识别 / CSV 解析 / base64↔字节。
 * 移植精简自 Forsion-AI-Studio client/services/fileTypes.ts(去掉 hljs 直依赖,
 * 代码高亮交给现有 <Markdown> 围栏渲染)。供 WorkspaceFilePreview 与 RightPanel 共用。
 */
import {
  FileText, FileImage, FileCode, FileSpreadsheet, FileVideo, FileAudio, FileArchive, Presentation,
  PenTool, LayoutDashboard, Database, BookOpen, Notebook,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'

// ── 路径 / 体积 ────────────────────────────────────────────────────────────────

export function extOf(path: string): string {
  const base = path.split('/').pop() ?? ''
  const i = base.lastIndexOf('.')
  return i > 0 ? base.slice(i + 1).toLowerCase() : ''
}

export function baseOf(path: string): string {
  const i = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return i < 0 ? path : path.slice(i + 1)
}

export function fmtSize(n: number): string {
  if (!Number.isFinite(n) || n < 0) return ''
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

/** base64(无 dataURL 前缀)→ 字节。 */
export function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes
}

// ext → 最可信 MIME。服务端推断常不准:云端未知类型回 text/plain、本机回 octet-stream,
// 媒体直接喂进 <video>/<audio> 会因 type 错而拒播,故按扩展名兜底。
const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  svg: 'image/svg+xml', bmp: 'image/bmp', ico: 'image/x-icon', avif: 'image/avif', heic: 'image/heic', heif: 'image/heif',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mkv: 'video/x-matroska', m4v: 'video/mp4', avi: 'video/x-msvideo',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', flac: 'audio/flac', m4a: 'audio/mp4', aac: 'audio/aac',
  pdf: 'application/pdf',
}
/** ext → MIME(媒体 / PDF 的 blob type 用;认不出回 null)。 */
export function mimeForExt(path: string): string | null {
  return MIME_BY_EXT[extOf(path)] ?? null
}
/** Some OS pickers return an empty/generic type for AirDropped photos. */
export function imageMimeForFile(file: { type: string; name?: string }): string | null {
  if (file.type.startsWith('image/')) return file.type
  const inferred = mimeForExt(file.name || '')
  return inferred?.startsWith('image/') ? inferred : null
}
const IMG_EXT = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif', 'heic', 'heif']
const VID_EXT = ['mp4', 'webm', 'mov', 'mkv', 'm4v', 'avi']
const AUD_EXT = ['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac']

// ── 图标 ───────────────────────────────────────────────────────────────────────

const CODE_EXTS = [
  'js', 'ts', 'tsx', 'jsx', 'mjs', 'cjs', 'py', 'go', 'rs', 'java', 'kt', 'swift',
  'cpp', 'cc', 'c', 'h', 'hpp', 'rb', 'php', 'sh', 'bash', 'yaml', 'yml',
  'xml', 'toml', 'ini', 'css', 'scss', 'sass', 'less', 'sql', 'vue',
]

export function iconForFile(mime: string, path: string): LucideIcon {
  const ext = extOf(path)
  if (mime.startsWith('image/')) return FileImage
  if (mime.startsWith('video/')) return FileVideo
  if (mime.startsWith('audio/')) return FileAudio
  if (['zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2'].includes(ext)) return FileArchive
  if (['xls', 'xlsx', 'csv', 'tsv', 'numbers', 'ods'].includes(ext)) return FileSpreadsheet
  if (['ppt', 'pptx', 'key', 'odp'].includes(ext)) return Presentation
  if (CODE_EXTS.includes(ext) || ['html', 'htm', 'json'].includes(ext)) return FileCode
  return FileText
}

/** 只有路径时按种类取图标(Desk 名字胶囊、库外文件 / PDF 标签共用,11-23 Desk 标签栏互通方案 ③):
 *  先认文件树那几种(白板 / 仪表盘 / 数据库),PDF 用书本(同聊天引用),其余按扩展名补上文件类型再交给 iconForFile ——
 *  直接传空 MIME 的话图片、音视频都落成一张纸(方案实测)。 */
export function iconForPath(path: string): LucideIcon {
  const p = path.replace(/\\/g, '/')
  if (/\.excalidraw(\.md)?$/i.test(p)) return PenTool
  if (/\.notebook\.md$/i.test(p)) return Notebook
  if (/\.dashboard\.md$/i.test(p)) return LayoutDashboard
  const ext = extOf(p)
  if (ext === 'db') return Database
  if (ext === 'pdf') return BookOpen
  return iconForFile(mimeForExt(p) ?? '', p)
}

// ── 预览种类(单一出处) ─────────────────────────────────────────────────────────

export type PreviewKind =
  | 'html' | 'code' | 'markdown' | 'image' | 'pdf' | 'csv' | 'json'
  | 'video' | 'audio' | 'text' | 'docx' | 'xlsx' | 'pptx' | 'diff' | 'binary'

const TEXT_CODE_EXTS = [...CODE_EXTS, 'log']

export function previewKindFor(mime: string, path: string): PreviewKind {
  const ext = extOf(path)
  const m = (mime || '').toLowerCase()
  if (m.startsWith('image/') || IMG_EXT.includes(ext)) return 'image'
  if (m.startsWith('video/') || VID_EXT.includes(ext)) return 'video'
  if (m.startsWith('audio/') || AUD_EXT.includes(ext)) return 'audio'
  if (m === 'application/pdf' || ext === 'pdf') return 'pdf'
  // OOXML(zip 容器)— 懒加载 mammoth/SheetJS/JSZip 渲染。旧二进制 .doc/.ppt 走 binary 兜底。
  if (ext === 'docx') return 'docx'
  if (['xlsx', 'xls', 'xlsm'].includes(ext)) return 'xlsx'
  if (ext === 'pptx') return 'pptx'
  if (m === 'text/html' || ext === 'html' || ext === 'htm') return 'html'
  if (['md', 'markdown', 'mdx'].includes(ext)) return 'markdown'
  if (['diff', 'patch'].includes(ext)) return 'diff'
  if (['csv', 'tsv'].includes(ext)) return 'csv'
  if (m === 'application/json' || ext === 'json') return 'json'
  if (TEXT_CODE_EXTS.includes(ext)) return 'code'
  if (m.startsWith('text/') || ['txt'].includes(ext)) return 'text'
  return 'binary'
}

// 围栏代码高亮的语言提示(对齐 rehype-highlight 默认 common 语言集)。
const LANG_ALIASES: Record<string, string> = {
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  ts: 'typescript', tsx: 'typescript',
  py: 'python', rb: 'ruby', kt: 'kotlin', rs: 'rust',
  html: 'xml', htm: 'xml', xml: 'xml', svg: 'xml', vue: 'xml',
  scss: 'css', sass: 'css', less: 'css',
  json5: 'json', jsonc: 'json',
  sh: 'bash', zsh: 'bash', shell: 'bash',
  yml: 'yaml', toml: 'ini',
}

/** ext → 一个 highlight.js 认得的语言名(认不出就回 ext 原样)。 */
export function languageForExt(ext: string): string {
  return LANG_ALIASES[ext] ?? ext
}

// ── CSV / TSV(支持引号字段 + 转义引号) ─────────────────────────────────────────

export function parseDelimited(text: string, delim: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cur = ''
  let inQ = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (inQ) {
      if (c === '"') {
        if (text[i + 1] === '"') { cur += '"'; i++ } else inQ = false
      } else cur += c
    } else if (c === '"') inQ = true
    else if (c === delim) { row.push(cur); cur = '' }
    else if (c === '\n') { row.push(cur); rows.push(row); row = []; cur = '' }
    else if (c !== '\r') cur += c
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row) }
  return rows.filter((r) => r.length > 1 || (r.length === 1 && r[0] !== ''))
}

/** 剥离 YAML frontmatter(工作区 .md 编辑:Milkdown 不识别 `---` 块,喂正文、存盘原样拼回)。
 *  仅匹配文件头部的 `---\n…\n---\n`;无 frontmatter 时 fm=''。往返恒等:fm + body === 原文。 */
export function splitFrontmatter(text: string): { fm: string; body: string } {
  // 闭合 --- 必须独占一行(否则 `---xyz` 会被从中劈开);内容组可选(空 frontmatter `---\n---\n` 也识别)。
  // 文件头 BOM 随 fm 一起认走(D-01,口径同 split.ts):认不出 = 整块 fm 喂进 Milkdown,首存成水平线+标题。
  const m = text.match(/^\uFEFF?---\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*\r?(?:\n|$)/)
  const fm = m?.[0] ?? ''
  return { fm, body: text.slice(fm.length) }
}
