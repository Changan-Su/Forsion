/** ⌘P 快速查找右栏:笔记 / 多维表 / 库内文件的只读预览(12-11 用户要求「其他文件支持的也加上预览」)。
 *  会话那两种(正文命中 / 名称命中)仍由 quickFind.tsx 的 ContentPreview 出;本文件懒加载,面板不开不进主包。
 *
 *  ⚠️ 只做「看一眼」:不挂编辑器交互、不画 PDF 全文。正文层 pointer-events:none(滚轮落到外层滚动容器照样能滚),
 *  这样预览里的 [[双链]] 不会被全局 WikiHoverPreview 接住弹浮卡、也不会按下就跳走;再加 inert,Tab 也进不去预览里的链接
 *  (焦点一旦落进预览,换行时那个节点被卸载,方向键 / 回车就接不到面板的处理 —— Codex 评审)。
 *  ⚠️ 读失败 ≠ 空:读不到 / 坏文件一律显示「读不了」,不当成空笔记、空表。
 *  ⚠️ 笔记**别用 readPage**:它碰到旧格式笔记会顺手迁移、回写盘上的 .md 并删 sidecar(Codex 评审 P1)——
 *  「选中停一下」不许改用户文件。这里只走纯读的 readTextFile,剥掉 frontmatter 后截一段。 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { isMacPlatform } from '@lcl/engine'
import type { DbFile, CellValue } from '@amadeus-shared/db/schema'
import { toAssetUrl } from '@amadeus-shared/assets'
import { amadeus } from './amadeus/api'
import { usePageStore } from './amadeus/store/pageStore'
import { PlainMarkdownEditor } from './amadeus/blocks/markdown/MarkdownBlock'
import { translate, useI18n } from './i18n'
import { splitFrontmatter } from './services/fileKinds'
import type { PreviewOf } from './quickFind'
// ⚠️legacy 构建:同 WorkspaceFilePreview / PdfAnnotator(Electron 的 V8 缺 pdf.js 5.7 用到的新 API)。
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'

/** 选中停留这么久才去读:方向键一路按下去时不为每一行都读一遍文件、挂一个编辑器。 */
const SETTLE_MS = 140
const TEXT_CAP = 6000
const NOTE_CAP = 2500
const DB_COLS = 5
const DB_ROWS = 8

type Loaded =
  | { kind: 'note'; md: string }
  | { kind: 'text'; text: string; clipped: boolean }
  | { kind: 'db'; db: DbFile }
  | { kind: 'pdf'; bytes: Uint8Array }
  | { kind: 'image' }
  | { kind: 'failed' }

async function load(kind: PreviewOf, path: string): Promise<Loaded> {
  try {
    if (kind === 'note') {
      const s = await amadeus.readTextFile(path)
      if (s == null) return { kind: 'failed' }
      const body = splitFrontmatter(s).body.trim()
      return { kind: 'note', md: body ? (body.length > NOTE_CAP ? `${body.slice(0, NOTE_CAP)}\n\n…` : body) : translate('wikihover.emptyNote') }
    }
    if (kind === 'text') {
      const s = await amadeus.readTextFile(path)
      if (s == null) return { kind: 'failed' }
      return { kind: 'text', text: s.slice(0, TEXT_CAP), clipped: s.length > TEXT_CAP }
    }
    if (kind === 'db') {
      const r = await amadeus.readDatabase(path, path)
      // 解析器按附件规则找表:根目录的 tasks.db 可能被解析成 A/tasks.db(Codex 评审)—— 不是这一张就当读不了。
      const same = (a: string): string => a.replace(/\\/g, '/').replace(/^\/+/, '')
      return r.status === 'ok' && same(r.path) === same(path) ? { kind: 'db', db: r.data } : { kind: 'failed' }
    }
    if (kind === 'pdf') return { kind: 'pdf', bytes: await amadeus.readVaultBytes(path) }
    if (kind === 'image') return { kind: 'image' }
  } catch { /* 落到 failed */ }
  return { kind: 'failed' }
}

const cellText = (v: CellValue | undefined): string =>
  v == null ? '' : Array.isArray(v) ? v.join(', ') : typeof v === 'boolean' ? (v ? '✓' : '') : String(v)

function DbPreview({ db }: { db: DbFile }) {
  const { t } = useI18n()
  const cols = db.columns.slice(0, DB_COLS)
  const rows = db.rows.slice(0, DB_ROWS)
  return (
    <div className="amx-qf-pv-db">
      <table>
        <thead><tr>{cols.map((c) => <th key={c.id}>{c.name}</th>)}</tr></thead>
        {rows.length > 0 && <tbody>{rows.map((r) => <tr key={r.id}>{cols.map((c) => <td key={c.id}>{cellText(r.cells[c.id])}</td>)}</tr>)}</tbody>}
      </table>
      <div className="amx-qf-pv-note">{db.source
        ? t('quickfind.pvDbFolder', { folder: db.source.folder || '/' })
        : t('quickfind.pvDbRows', { n: String(db.rows.length) })}</div>
    </div>
  )
}

/** 只画第 1 页,按栏宽适配。PdfView 会画到 100 页,方向键一走就是几十张 canvas。 */
function PdfFirstPage({ bytes, onFail }: { bytes: Uint8Array; onFail: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    let cancelled = false
    // 握住 loading task 而不是 doc:还没解析完就走开 / 关面板时 doc 还是 null,只有 task.destroy() 收得掉 worker(Codex 评审)。
    let task: { promise: Promise<any>; destroy(): unknown } | null = null
    void (async () => {
      try {
        const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs')
        if (cancelled) return
        pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl
        task = pdfjs.getDocument({ data: bytes.slice() })
        const doc = await task!.promise
        if (cancelled) return
        const page = await doc.getPage(1)
        const canvas = ref.current
        if (cancelled || !canvas) return
        const dpr = Math.min(window.devicePixelRatio || 1, 2)
        const cssW = canvas.parentElement?.clientWidth || 320
        const scale = (cssW / page.getViewport({ scale: 1 }).width) * dpr
        const viewport = page.getViewport({ scale })
        canvas.width = viewport.width
        canvas.height = viewport.height
        canvas.style.width = `${viewport.width / dpr}px`
        await page.render({ canvasContext: canvas.getContext('2d')!, viewport }).promise
      } catch { if (!cancelled) onFail() }
    })()
    return () => { cancelled = true; if (task) { try { void task.destroy() } catch { /* ignore */ } } }
  }, [bytes]) // eslint-disable-line react-hooks/exhaustive-deps
  return <canvas ref={ref} className="amx-qf-pv-pdf" />
}

export default function QuickFilePreview({ kind, path, title, sub }: { kind: PreviewOf; path: string; title: string; sub: string }) {
  const { t } = useI18n()
  const vaultRoot = usePageStore((s) => s.vaultRoot)
  const vaultReady = !!vaultRoot
  // 结果按「库 + 路径」认:面板开着时切了库,同名笔记的旧内容 / 晚到的旧读都不落地(Codex 评审)。
  const at = `${vaultRoot ?? ''}\0${path}`
  const [got, setGot] = useState<{ at: string; v: Loaded } | null>(null)
  useEffect(() => {
    let live = true
    const timer = setTimeout(() => {
      void load(kind, path).then((v) => { if (live && usePageStore.getState().vaultRoot === vaultRoot) setGot({ at, v }) })
    }, SETTLE_MS)
    return () => { live = false; clearTimeout(timer) }
  }, [kind, path, vaultRoot, at])
  const v = got?.at === at ? got.v : null
  const fail = (): void => setGot({ at, v: { kind: 'failed' } })

  let body: ReactNode = null
  if (kind === 'none') body = <div className="amx-qf-pv-msg">{t('quickfind.pvNone')}</div>
  else if (v?.kind === 'failed') body = <div className="amx-qf-pv-msg">{t('quickfind.pvFailed')}</div>
  else if (v?.kind === 'note') body = <div className="amx-qf-pv-note-md am-app"><PlainMarkdownEditor key={at} initial={v.md} onChange={() => {}} readOnly /></div>
  else if (v?.kind === 'text') body = <pre className="amx-qf-pv-text">{v.text}{v.clipped ? '\n…' : ''}</pre>
  else if (v?.kind === 'db') body = <DbPreview db={v.db} />
  else if (v?.kind === 'pdf') body = <PdfFirstPage key={at} bytes={v.bytes} onFail={fail} />
  else if (v?.kind === 'image' && vaultReady) body = <img className="amx-qf-pv-img" src={toAssetUrl(path)} alt={title} draggable={false} onError={fail} />

  return (
    <div className="amx-qf-preview" data-testid="qf-preview" data-pv={kind}>
      <div className="amx-qf-pv-head"><span>{title}</span><span>{sub}</span></div>
      <div className="amx-qf-pv-body amx-qf-pv-doc"><div className="amx-qf-pv-inert" inert>{body}</div></div>
      <div className="amx-qf-pv-hint">{t('quickfind.previewOpenHint', { newTab: isMacPlatform() ? '⌘↵' : 'Ctrl+↵' })}</div>
    </div>
  )
}
