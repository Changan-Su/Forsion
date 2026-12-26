/** 「导出 PDF」:选整本还是选中的几页、带不带纸纹,然后一页一页做,存到「下载」(手机走系统的保存)。
 *  Host 挂在 AmadeusOverlays(三端共用)。 */
import { useEffect, useRef, useState } from 'react'
import { create } from 'zustand'
import { notebookName, notebookPagePath } from '@amadeus-shared/notebook'
import { registerMessages, translate, useI18n } from '../../i18n'
import { saveResponseAs } from '../../services/nativeDownload'
import { notifyApp } from '../../stores/notificationStore'
import { amadeus } from '../api'
import { DialogFrame } from '../components/DialogFrame'
import { usePageStore } from '../store/pageStore'
import { flushPages, useNotebooks } from '../store/notebookStore'
import { loadXuanPrint } from '../blocks/excalidraw/xuanRuntime'
import { PageError, buildPdf } from './pagePdf'

registerMessages({
  'notebookPdf.title': { zh: '导出 PDF', en: 'Export as PDF' },
  'notebookPdf.pages': { zh: '页面', en: 'Pages' },
  'notebookPdf.all': { zh: '整本（{n} 页）', en: 'Whole notebook ({n} pages)' },
  'notebookPdf.some': { zh: '选中的 {n} 页', en: '{n} selected' },
  'notebookPdf.paper': { zh: '纸纹', en: 'Paper lines' },
  'notebookPdf.withLines': { zh: '带纸纹', en: 'Include' },
  'notebookPdf.noLines': { zh: '不带纸纹', en: 'Leave out' },
  'notebookPdf.export': { zh: '导出', en: 'Export' },
  'notebookPdf.cancel': { zh: '取消', en: 'Cancel' },
  'notebookPdf.progress': { zh: '正在导出第 {i} 页，共 {n} 页', en: 'Exporting page {i} of {n}' },
  'notebookPdf.unsaved': { zh: '第 {n} 页还有没存好的笔迹，没有导出。等它存好再试。', en: 'Page {n} still has unsaved ink, so nothing was exported. Try again once it is saved.' },
  'notebookPdf.unreadable': { zh: '第 {n} 页读不出，没有导出。', en: 'Page {n} cannot be read, so nothing was exported.' },
  'notebookPdf.undrawable': { zh: '第 {n} 页里有画不进 PDF 的内容，没有导出。', en: 'Page {n} has something that cannot be drawn in a PDF, so nothing was exported.' },
  'notebookPdf.oldBoard': { zh: '白板组件没有加载出来，没法导出。', en: 'The whiteboard did not load, so nothing could be exported.' },
  'notebookPdf.failed': { zh: '没有导出：{e}', en: 'Nothing was exported: {e}' },
})

interface Req { path: string; picked: string[] }
const useStore = create<{ req: Req | null }>(() => ({ req: null }))

/** 打开对话框。`picked` = 总览里选中的页;给了就缺省只导出这几页。 */
export const askExportPdf = (path: string, picked: readonly string[] = []): void => useStore.setState({ req: { path, picked: [...picked] } })

/** 做出 PDF。先把没存的笔迹写下去再从盘上读:少几笔的 PDF 看不出来。 */
export async function notebookPdf(path: string, files: readonly string[], opts: { lines: boolean; onPage?: (done: number) => void; signal?: AbortSignal }): Promise<Blob> {
  const vault = usePageStore.getState().vaultRoot
  const pages = useNotebooks.getState().books[path]?.pages ?? []
  const chosen = pages.filter((f) => files.includes(f))
  const numbers = chosen.map((f) => pages.indexOf(f) + 1)
  if (!chosen.length) throw new Error('No pages')
  const [stuck] = await flushPages(path, chosen)
  if (stuck) throw new Error(translate('notebookPdf.unsaved', { n: String(pages.indexOf(stuck) + 1) }))
  const engine = await loadXuanPrint()
  if (!engine) throw new Error(translate('notebookPdf.oldBoard'))
  async function* texts(): AsyncGenerator<string | null> {
    for (const file of chosen) {
      if (usePageStore.getState().vaultRoot !== vault) throw new DOMException('Vault changed', 'AbortError')
      yield await amadeus.readTextFile(notebookPagePath(path, file)).catch(() => null)
    }
  }
  try {
    return await buildPdf(texts(), numbers, engine, { ...opts, title: notebookName(path) })
  } catch (error) {
    if (error instanceof PageError) {
      console.warn('[notebook] pdf export', error)
      throw new Error(translate(`notebookPdf.${error.reason}`, { n: String(error.page) }))
    }
    throw error
  }
}

export function ExportPdfHost(): React.JSX.Element | null {
  const req = useStore((s) => s.req)
  if (!req) return null
  return (
    <div className="am-app tangu-lovable" style={{ display: 'contents' }}>
      <Dialog key={req.path} req={req} close={() => { if (useStore.getState().req === req) useStore.setState({ req: null }) }} />
    </div>
  )
}

function Dialog({ req, close }: { req: Req; close: () => void }): React.JSX.Element {
  const { t } = useI18n()
  const pages = useNotebooks((s) => s.books[req.path]?.pages) ?? []
  const picked = pages.filter((f) => req.picked.includes(f))
  const partial = picked.length > 0 && picked.length < pages.length
  const [some, setSome] = useState(partial)
  const [lines, setLines] = useState(true)
  const [done, setDone] = useState<number | null>(null)
  const files = some && partial ? picked : pages
  const stop = useRef<AbortController | null>(null)
  useEffect(() => () => stop.current?.abort(), [])
  const run = (): void => {
    const control = stop.current = new AbortController()
    setDone(0)
    void notebookPdf(req.path, files, { lines, signal: control.signal, onPage: setDone })
      .then(async (blob) => {
        if (control.signal.aborted) return
        await saveResponseAs(`${notebookName(req.path)}.pdf`, new Response(blob))
        close()
      })
      .catch((error: unknown) => {
        if (control.signal.aborted) return
        const text = error instanceof Error ? error.message : String(error)
        notifyApp({ text: Object.hasOwn(error as object, 'code') || /[。.]$/.test(text) ? text : t('notebookPdf.failed', { e: text }), level: 'error', receipt: true, sticky: false })
        setDone(null)
      })
  }
  const busy = done !== null
  const chip = (on: boolean, label: string, pick: () => void, id: string): React.JSX.Element => (
    <button type="button" role="radio" aria-checked={on} className="amx-bs-chip" data-pdf={id} data-on={on || undefined} disabled={busy} onClick={pick}>{label}</button>
  )
  return (
    <DialogFrame title={t('notebookPdf.title')} onClose={close} footer={
      <div className="dialog-actions">
        <button className="dialog-btn" onClick={close}>{t('notebookPdf.cancel')}</button>
        <button className="dialog-btn" data-primary data-initial-focus data-pdf="go" disabled={busy || !files.length} onClick={run}>{t('notebookPdf.export')}</button>
      </div>
    }>
      <div className="dialog-msg">{t('notebookPdf.pages')}</div>
      <div className="amx-bs-row" role="radiogroup" aria-label={t('notebookPdf.pages')}>
        {chip(!some || !partial, t('notebookPdf.all', { n: String(pages.length) }), () => setSome(false), 'all')}
        {partial && chip(some, t('notebookPdf.some', { n: String(picked.length) }), () => setSome(true), 'some')}
      </div>
      <div className="dialog-msg">{t('notebookPdf.paper')}</div>
      <div className="amx-bs-row" role="radiogroup" aria-label={t('notebookPdf.paper')}>
        {chip(lines, t('notebookPdf.withLines'), () => setLines(true), 'lines')}
        {chip(!lines, t('notebookPdf.noLines'), () => setLines(false), 'nolines')}
      </div>
      {busy && <div className="dialog-msg" role="status">{t('notebookPdf.progress', { i: String(Math.min(done + 1, files.length)), n: String(files.length) })}</div>}
    </DialogFrame>
  )
}
