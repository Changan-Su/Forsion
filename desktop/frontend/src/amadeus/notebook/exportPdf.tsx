/** 「导出 PDF」:选整本还是选中的几页、带不带纸纹,然后一页一页做,存到「下载」(手机走系统的保存)。
 *  Host 挂在 AmadeusOverlays(三端共用)。 */
import { useEffect, useRef, useState } from 'react'
import { create } from 'zustand'
import { notebookName, notebookPagePath } from '@amadeus-shared/notebook'
import { registerMessages, translate, useI18n } from '../../i18n'
import { saveResponseAs } from '../../services/nativeDownload'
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
  'notebookPdf.noBook': { zh: '读不到这本笔记本的目录，没有导出。', en: 'The page list of this notebook cannot be read, so nothing was exported.' },
  'notebookPdf.changed': { zh: '选中的页已经不在这本里了，没有导出。请重新选一次。', en: 'The selected pages are no longer in this notebook, so nothing was exported. Select them again.' },
  'notebookPdf.oldBoard': { zh: '白板组件没有加载出来，没法导出。', en: 'The whiteboard did not load, so nothing could be exported.' },
  'notebookPdf.failed': { zh: '没有导出：{e}', en: 'Nothing was exported: {e}' },
})

interface Req { path: string; picked: string[]; vault: string | null }
const useStore = create<{ req: Req | null }>(() => ({ req: null }))

/** 打开对话框。`picked` = 总览里选中的页;给了就缺省只导出这几页。 */
export const askExportPdf = (path: string, picked: readonly string[] = []): void => useStore.setState({ req: { path, picked: [...picked], vault: usePageStore.getState().vaultRoot } })

/** 已经写成给人看的话,不再套「没有导出：」。 */
class Told extends Error {}
const told = (key: string, vars?: Record<string, string>): Told => new Told(translate(`notebookPdf.${key}`, vars))

/** 做出 PDF。`files` = 哪几页;null = 整本。先重读目录、把没存的笔迹写下去,再从盘上读:少几页少几笔的 PDF 看不出来。 */
export async function notebookPdf(path: string, files: readonly string[] | null, opts: { lines: boolean; onPage?: (done: number, total: number) => void; signal?: AbortSignal }): Promise<Blob> {
  const vault = usePageStore.getState().vaultRoot
  const same = (): void => { if (usePageStore.getState().vaultRoot !== vault) throw new DOMException('Vault changed', 'AbortError') }
  await useNotebooks.getState().load(path)
  same()
  const book = useNotebooks.getState().books[path]
  if (book?.status !== 'ok') throw told('noBook')
  const { pages } = book
  if (files?.some((f) => !pages.includes(f))) throw told('changed')
  const chosen = files ? pages.filter((f) => files.includes(f)) : pages
  if (!chosen.length) throw told('changed')
  const numbers = chosen.map((f) => pages.indexOf(f) + 1)
  const [stuck] = await flushPages(path, chosen)
  if (stuck) throw told('unsaved', { n: String(pages.indexOf(stuck) + 1) })
  const engine = await loadXuanPrint()
  if (!engine) throw told('oldBoard')
  async function* texts(): AsyncGenerator<string | null> {
    for (const file of chosen) {
      same()
      const text = await amadeus.readTextFile(notebookPagePath(path, file)).catch(() => null)
      same() // 读的途中换了库,读到的可能是另一本
      yield text
    }
  }
  try {
    return await buildPdf(texts(), numbers, engine, { ...opts, onPage: (done) => opts.onPage?.(done, chosen.length), title: notebookName(path) })
  } catch (error) {
    if (error instanceof PageError) {
      console.warn('[notebook] pdf export', error)
      throw told(error.reason, { n: String(error.page) })
    }
    throw error
  }
}

export function ExportPdfHost(): React.JSX.Element | null {
  const req = useStore((s) => s.req)
  if (!req) return null
  return (
    <div className="am-app tangu-lovable" style={{ display: 'contents' }}>
      <Dialog key={`${req.path}\n${req.picked.join()}`} req={req} close={() => { if (useStore.getState().req === req) useStore.setState({ req: null }) }} />
    </div>
  )
}

function Dialog({ req, close }: { req: Req; close: () => void }): React.JSX.Element {
  const { t } = useI18n()
  const pages = useNotebooks((s) => s.books[req.path]?.pages) ?? []
  const partial = req.picked.length > 0 && req.picked.length < pages.length
  const [some, setSome] = useState(partial)
  const [lines, setLines] = useState(true)
  const [done, setDone] = useState<{ i: number; n: number } | null>(null)
  const [wrong, setWrong] = useState('')
  const stop = useRef<AbortController | null>(null)
  const quit = useRef(close)
  quit.current = close
  useEffect(() => () => stop.current?.abort(), [])
  // 换了库:这个对话框问的是另一座库里的本子
  const vault = usePageStore((s) => s.vaultRoot)
  useEffect(() => { if (vault !== req.vault) quit.current() }, [vault, req])
  // 手机的返回键先关这一层,不去动底下的总览
  useEffect(() => {
    const back = (e: Event): void => {
      e.preventDefault()
      e.stopImmediatePropagation()
      if (!(e as CustomEvent<{ probe?: boolean } | undefined>).detail?.probe) quit.current()
    }
    window.addEventListener('forsion:mobile-back', back, true)
    return () => window.removeEventListener('forsion:mobile-back', back, true)
  }, [])
  const run = (): void => {
    if (stop.current) return
    const control = stop.current = new AbortController()
    setWrong('')
    setDone({ i: 0, n: some ? req.picked.length : pages.length })
    void notebookPdf(req.path, some ? req.picked : null, { lines, signal: control.signal, onPage: (i, n) => setDone({ i, n }) })
      .then(async (blob) => {
        if (control.signal.aborted) return
        await saveResponseAs(`${notebookName(req.path)}.pdf`, new Response(blob))
        if (!control.signal.aborted) quit.current()
      })
      .catch((error: unknown) => {
        if (control.signal.aborted) return
        stop.current = null
        setDone(null)
        if (error instanceof DOMException && error.name === 'AbortError') return // 换了库,对话框自己会关
        const text = error instanceof Error ? error.message : String(error)
        // 存文件那一步的报错带 code,本来就是给人看的话
        setWrong(error instanceof Told || Object.hasOwn(error as object, 'code') ? text : t('notebookPdf.failed', { e: text }))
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
        <button className="dialog-btn" data-primary data-initial-focus data-pdf="go" disabled={busy || !pages.length} onClick={run}>{t('notebookPdf.export')}</button>
      </div>
    }>
      <div className="dialog-msg">{t('notebookPdf.pages')}</div>
      <div className="amx-bs-row" role="radiogroup" aria-label={t('notebookPdf.pages')}>
        {chip(!some || !partial, t('notebookPdf.all', { n: String(pages.length) }), () => setSome(false), 'all')}
        {partial && chip(some, t('notebookPdf.some', { n: String(req.picked.length) }), () => setSome(true), 'some')}
      </div>
      <div className="dialog-msg">{t('notebookPdf.paper')}</div>
      <div className="amx-bs-row" role="radiogroup" aria-label={t('notebookPdf.paper')}>
        {chip(lines, t('notebookPdf.withLines'), () => setLines(true), 'lines')}
        {chip(!lines, t('notebookPdf.noLines'), () => setLines(false), 'nolines')}
      </div>
      {busy && <div className="dialog-msg" role="status">{t('notebookPdf.progress', { i: String(Math.min(done.i + 1, done.n)), n: String(done.n) })}</div>}
      {wrong && <div className="dialog-msg" role="alert" data-pdf="error">{wrong}</div>}
    </DialogFrame>
  )
}
