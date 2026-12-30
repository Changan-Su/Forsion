/** 笔记本视图(`X.notebook.md`,params.notebookPath 认领文件并随布局持久化)。一页一份普通白板文件,画布和它的外壳
 *  与独立白板视图共用;翻到哪一页在 notebookStore,不在视图参数里:右栏的「页面」、链接、最近使用都要能带着翻。
 *  `params.page` 是「打开时停在这一页」(链接预览、拆分、新窗口给的),翻过去就清掉,不然重开会一直回到它。 */
import { useCallback, useEffect, useState } from 'react'
import { ArrowDownUp, FileDown, Notebook } from 'lucide-react'
import { type ViewProps } from '@lcl/engine'
import { notebookName, notebookPagePath } from '@amadeus-shared/notebook'
import { openDrawing, openNotebook } from '../amadeusNav'
import { ExcalidrawEmbed } from '@amadeus/blocks/excalidraw/ExcalidrawEmbed'
import { registerMessages, useI18n } from '../i18n'
import { useVisualTheme as useTheme } from '../stores/themeStore'
import { revealRightView } from './revealRight'
import { usePageStore } from '@amadeus/store/pageStore'
import { addPage, useNotebooks } from '@amadeus/store/notebookStore'
import { PAPERS } from '@amadeus-shared/excalidraw/board'
import { NotebookPages } from '@amadeus/notebook/NotebookPages'
import { PageOverview } from '@amadeus/notebook/PageOverview'
import { useViewSwitch } from '@amadeus/notebook/viewSwitch'
import { askExportPdf } from '@amadeus/notebook/exportPdf'
import { BoardHead, useBoardShell } from './boardShellHost'
import { useVaultRelParam } from './vaultRelParam'

registerMessages({
  'notebook.noFile': { zh: '未指定笔记本文件。', en: 'No notebook file was given.' },
  'notebook.loading': { zh: '读取笔记本…', en: 'Loading notebook…' },
  'notebook.missing': { zh: '读不到这个笔记本：', en: 'This notebook cannot be read: ' },
  'notebook.bad': { zh: '这份文件里没有页面目录，已停在只读，不会改它：', en: 'This file has no page list, so it is left untouched: ' },
  'notebook.empty': { zh: '这个笔记本一页都没有。', en: 'This notebook has no pages.' },
  'notebook.open': { zh: '在笔记本中打开', en: 'Open in notebook' },
  'notebook.pdf': { zh: '导出 PDF', en: 'Export as PDF' },
  'notebook.firstPage': { zh: '加第一页', en: 'Add the first page' },
})

export function AmadeusNotebookView({ leaf, extendView }: ViewProps) {
  const path = useVaultRelParam(leaf, 'notebookPath')
  const mode = useTheme((s) => s.mode)
  const { t } = useI18n()
  const vault = usePageStore((s) => s.vaultRoot)
  const book = useNotebooks((s) => s.books[path])
  const turning = useViewSwitch(path)
  // Desk 磁贴:只看上次停的那一页,要写就「在笔记本中打开」(同白板)
  const preview = leaf.params.preview === true
  const { shellHost, shell, canvas, root } = useBoardShell({
    leaf, extendView, preview,
    rows: () => (book?.pages.length ? [
      ...(turning.can ? [{ id: 'notebook-scroll', label: t('pageOverview.vertical'), icon: ArrowDownUp, on: turning.view === 'vertical', run: () => turning.change(turning.view === 'vertical' ? 'flip' : 'vertical') }] : []),
      { id: 'notebook-pdf', label: t('notebook.pdf'), icon: FileDown, run: () => askExportPdf(path) },
    ] : []),
  })
  const at = useNotebooks((s) => s.at[path])
  const asked = typeof leaf.params.page === 'string' ? leaf.params.page : ''
  // 右栏的「页面」跟着主区前台那一本;主区以外、手机和平板的单列壳用盖满这一页的总览
  const [overview, setOverview] = useState(false)
  const openOverview = useCallback(() => { if (shellHost) revealRightView('notebook-pages'); else setOverview(true) }, [shellHost])
  const closeOverview = useCallback(() => setOverview(false), [])
  useEffect(() => {
    if (!path) return
    let live = true
    void useNotebooks.getState().load(path).then(() => {
      const now = useNotebooks.getState().books[path]
      if (!live || !asked || preview || !now) return // 库还没打开时没有这一本,等 vault 变了再来
      if (now.pages.includes(asked)) useNotebooks.getState().goTo(path, asked)
      leaf.setParams({ page: undefined })
    })
    return () => { live = false }
  }, [path, vault, asked]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (path) leaf.setTitle(notebookName(path)) }, [path]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!path) return <div className="amx-draw-state">{t('notebook.noFile')}</div>
  if (preview && (asked || at)) {
    const page = notebookPagePath(path, asked || at)
    const open = (): void => { if (asked) openDrawing(page); else openNotebook(path) }
    return (
      <div className="am-app tangu-lovable amx-pane amx-drawview" data-mode={mode}>
        <ExcalidrawEmbed target={page} pagePath={page} preview />
        <div className="amx-drawpreview-shield" onDoubleClick={open} />
        <button type="button" className="amx-drawpreview-open" onClick={open}><Notebook size={14} />{t('notebook.open')}</button>
      </div>
    )
  }
  return (
    <div className="am-app tangu-lovable amx-pane amx-drawview" data-mode={mode} {...root}>
      {!asked && book?.status === 'ok' && book.pages.length ? <NotebookPages key={path} path={path} shell={canvas} onOverview={openOverview} /> : (
        <div className="amx-draw amx-draw-state">
          {asked || !book || book.status === 'loading' ? t('notebook.loading') : book.status === 'ok' ? t('notebook.empty') : <>{t(book.status === 'bad' ? 'notebook.bad' : 'notebook.missing')}<code>{path}</code></>}
          {!asked && book?.status === 'ok' && <button className="amx-db-linkbtn" onClick={() => { void addPage(path, { ...PAPERS.lined, paper: 'A4', landscape: false }) }}>{t('notebook.firstPage')}</button>}
          {(book?.status === 'missing' || book?.status === 'bad') && <button className="amx-db-linkbtn" onClick={() => { void useNotebooks.getState().load(path) }}>{t('common.retry')}</button>}
        </div>
      )}
      {shellHost && shell && !!book?.pages.length && <BoardHead leafId={leaf.id} path={path} shell={shell} t={t} />}
      {overview && <PageOverview path={path} layout="full" onClose={closeOverview} />}
    </div>
  )
}
