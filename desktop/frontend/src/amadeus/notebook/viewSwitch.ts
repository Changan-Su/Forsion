/** 这一本现在怎么翻,以及换一种看法。画布、「页面」总览的标题行、白板的「⋯」用同一份,不会各说各的。 */
import type { NotebookView } from '@amadeus-shared/notebook'
import { useApp } from '../../stores/appStore'
import { notifyApp } from '../../stores/notificationStore'
import { registerMessages, translate } from '../../i18n'
import { useXuanCanScroll } from '../blocks/excalidraw/xuanRuntime'
import { effectiveNotebookView, useNotebookScrollPref } from '../lib/notebookScroll'
import { flushPages, setNotebookView, useNotebooks } from '../store/notebookStore'

registerMessages({
  'notebook.viewFailed': { zh: '没能换成另一种翻法，笔记本没有改动。', en: 'The scrolling mode could not be changed. The notebook is unchanged.' },
})

const openSetting = (): void => { useApp.getState().openSettings('notes/notebook-scroll' as Parameters<ReturnType<typeof useApp.getState>['openSettings']>[0]) }

async function change(path: string, view: NotebookView): Promise<void> {
  const pages = useNotebooks.getState().books[path]?.pages
  if (!pages) return
  // 换了翻法画布要重挂,没写下去的先写下去
  const unsaved = await flushPages(path, pages)
  if (unsaved.length || !(await setNotebookView(path, view))) notifyApp({ text: translate('notebook.viewFailed'), level: 'error', receipt: true, sticky: false })
}

export interface ViewSwitch {
  /** 想要的翻法(设备优先,其次笔记本自己的),不管组件支不支持。 */
  asked: NotebookView
  /** 实际在用的。 */
  view: NotebookView
  /** 白板组件支不支持上下滚动。null = 还没装好,不知道。 */
  can: boolean | null
  /** 这台设备固定了翻法:换的话要去设置里换。 */
  fixed: boolean
  change(view: NotebookView): void
  openSetting(): void
}

export function useViewSwitch(path: string): ViewSwitch {
  const pref = useNotebookScrollPref()
  const own = useNotebooks((s) => s.books[path]?.view ?? 'flip')
  const can = useXuanCanScroll()
  const fixed = pref !== 'follow'
  const { view } = effectiveNotebookView(pref, own, can === true)
  return {
    asked: effectiveNotebookView(pref, own, true).view, view, can, fixed, openSetting,
    change: (next) => { if (fixed) openSetting(); else if (next !== view) void change(path, next) },
  }
}
