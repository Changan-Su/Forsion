/** ⌘P 快速查找右栏:笔记 / 多维表 / 库内文件的只读预览(12-11 用户要求「其他文件支持的也加上预览」)。
 *  会话那两种(正文命中 / 名称命中)仍由 quickFind.tsx 的 ContentPreview 出;本文件懒加载,面板不开不进主包。
 *
 *  ⚠️ 只做「看一眼」:不挂编辑器交互、不画 PDF 全文。正文层 pointer-events:none(滚轮落到外层滚动容器照样能滚),
 *  这样预览里的 [[双链]] 不会被全局 WikiHoverPreview 接住弹浮卡、也不会按下就跳走,输入框的焦点一直在。
 *  ⚠️ 读失败 ≠ 空:读不到 / 坏文件一律显示「读不了」,不当成空笔记、空表。 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { isMacPlatform } from '@lcl/engine'
import type { DbFile, CellValue } from '@amadeus-shared/db/schema'
import { toAssetUrl } from '@amadeus-shared/assets'
import { amadeus } from './amadeus/api'
import { usePageStore } from './amadeus/store/pageStore'
import { clipContent } from './amadeus/components/WikiHoverPreview'
import { PlainMarkdownEditor } from './amadeus/blocks/markdown/MarkdownBlock'
import { useI18n } from './i18n'
import type { PreviewOf } from './quickFind'
// ⚠️legacy 构建:同 WorkspaceFilePreview / PdfAnnotator(Electron 的 V8 缺 pdf.js 5.7 用到的新 API)。
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'

/** 选中停留这么久才去读:方向键一路按下去时不为每一行都读一遍文件、挂一个编辑器。 */
const SETTLE_MS = 140
const TEXT_CAP = 6000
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
    if (kind === 'note') return { kind: 'note', md: clipContent(await amadeus.readPage(path)) }
    if (kind === 'text') {
      const s = await amadeus.readTextFile(path)
      if (s == null) return { kind: 'failed' }
      return { kind: 'text', text: s.slice(0, TEXT_CAP), clipped: s.length > TEXT_CAP }
    }
    if (kind === 'db') {
      const r = await amadeus.readDatabase(path, path)
      return r.status === 'ok' ? { kind: 'db', db: r.data } : { kind: 'failed' }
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
    let doc: { destroy(): unknown; getPage(n: number): Promise<any> } | null = null
    void (async () => {
      try {
        const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs')
        pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl
        doc = await pdfjs.getDocument({ data: bytes.slice() }).promise
        if (cancelled || !doc) return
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
    return () => { cancelled = true; if (doc) { try { void doc.destroy() } catch { /* ignore */ } } }
  }, [bytes]) // eslint-disable-line react-hooks/exhaustive-deps
  return <canvas ref={ref} className="amx-qf-pv-pdf" />
}

export default function QuickFilePreview({ kind, path, title, sub }: { kind: PreviewOf; path: string; title: string; sub: string }) {
  const { t } = useI18n()
  const vaultReady = usePageStore((s) => !!s.vaultRoot)
  const [got, setGot] = useState<{ path: string; v: Loaded } | null>(null)
  useEffect(() => {
    let live = true
    const timer = setTimeout(() => { void load(kind, path).then((v) => { if (live) setGot({ path, v }) }) }, SETTLE_MS)
    return () => { live = false; clearTimeout(timer) }
  }, [kind, path])
  const v = got?.path === path ? got.v : null
  const fail = (): void => setGot({ path, v: { kind: 'failed' } })

  let body: ReactNode = null
  if (kind === 'none') body = <div className="amx-qf-pv-msg">{t('quickfind.pvNone')}</div>
  else if (v?.kind === 'failed') body = <div className="amx-qf-pv-msg">{t('quickfind.pvFailed')}</div>
  else if (v?.kind === 'note') body = <div className="amx-qf-pv-note-md am-app"><PlainMarkdownEditor key={path} initial={v.md} onChange={() => {}} readOnly /></div>
  else if (v?.kind === 'text') body = <pre className="amx-qf-pv-text">{v.text}{v.clipped ? '\n…' : ''}</pre>
  else if (v?.kind === 'db') body = <DbPreview db={v.db} />
  else if (v?.kind === 'pdf') body = <PdfFirstPage key={path} bytes={v.bytes} onFail={fail} />
  else if (v?.kind === 'image' && vaultReady) body = <img className="amx-qf-pv-img" src={toAssetUrl(path)} alt={title} draggable={false} onError={fail} />

  return (
    <div className="amx-qf-preview" data-testid="qf-preview" data-pv={kind}>
      <div className="amx-qf-pv-head"><span>{title}</span><span>{sub}</span></div>
      <div className="amx-qf-pv-body amx-qf-pv-doc"><div className="amx-qf-pv-inert">{body}</div></div>
      <div className="amx-qf-pv-hint">{t('quickfind.previewOpenHint', { newTab: isMacPlatform() ? '⌘↵' : 'Ctrl+↵' })}</div>
    </div>
  )
}
