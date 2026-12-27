/** 两种翻法(左右翻、上下滚动)共用的几样:手里的笔、预读邻页、画布翻不了页时宿主画的页码。 */
import { useCallback, useEffect, useRef } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import type { BookView } from '@forsion/xuan/canvas'
import { notebookPagePath } from '@amadeus-shared/notebook'
import { notifyApp } from '../../stores/notificationStore'
import { registerMessages, translate, useI18n } from '../../i18n'
import type { BookHost } from '../blocks/excalidraw/ExcalidrawEmbed'
import type { ShellProps } from '../blocks/excalidraw/boardShell'
import { useDrawStore } from '../store/drawingStore'
import { addPage, useNotebooks } from '../store/notebookStore'

registerMessages({
  'notebook.addFailed': { zh: '没能加上新的一页，本子没有改动。', en: 'The new page could not be added. The notebook is unchanged.' },
  'notebook.prev': { zh: '上一页', en: 'Previous page' },
  'notebook.next': { zh: '下一页', en: 'Next page' },
  'notebook.pages': { zh: '页面', en: 'Pages' },
})

export interface NotebookPagesProps { path: string; shell: ShellProps; onOverview: () => void }

const TOOLS_KEY = 'amx.notebook.tools'
export const tools: BookHost['tools'] = {
  read() {
    try {
      const v = JSON.parse(localStorage.getItem(TOOLS_KEY) ?? '{}') as unknown
      return v && typeof v === 'object' ? v as Record<string, unknown> : {}
    } catch { return {} }
  },
  write(patch) {
    try { localStorage.setItem(TOOLS_KEY, JSON.stringify({ ...tools.read(), ...patch })) } catch { /* 存不下:这次的笔只在这块画布上有效 */ }
  },
}

/** 整页图的宽,设备像素。 */
export const faceWidth = (): number => Math.min(1500, Math.round(820 * Math.min(2, typeof devicePixelRatio === 'number' ? devicePixelRatio : 1)))

/** `near` 这几页先读好;离开了的放掉,一本翻到底不会把每一页都留在内存里。 */
export function useNearPages(path: string, near: readonly string[]): void {
  const loaded = useRef(new Set<string>())
  useEffect(() => {
    const store = useDrawStore.getState()
    const keep = new Set(near.map((file) => notebookPagePath(path, file)))
    for (const page of keep) { loaded.current.add(page); void store.load(page, page) }
    const timer = setTimeout(() => {
      for (const page of loaded.current) {
        if (keep.has(page)) continue
        useDrawStore.getState().release(page)
        if (!useDrawStore.getState().entries[page]) loaded.current.delete(page)
      }
    }, 3000)
    return () => clearTimeout(timer)
  }, [near, path])
}

/** 在 `file` 后面加一页,纸和它一样,然后过去。 */
export function useAddPage(path: string, file: string, open: (file: string, view: BookView) => boolean | Promise<boolean>): (view: BookView) => Promise<boolean> {
  return useCallback(async (view) => {
    const paper = useDrawStore.getState().entries[notebookPagePath(path, file)]?.settings
    const added = paper ? await addPage(path, paper, file) : null
    if (added) return open(added, view)
    notifyApp({ text: translate('notebook.addFailed'), level: 'error', receipt: true, sticky: false })
    return false
  }, [path, file, open])
}

/** 画布翻不了页(Xuan 太旧),或者这一页压根没有画布(缺失、坏档)时的页码和前后。 */
export function HostPill({ path, pages, index, next, onOverview }: { path: string; pages: readonly string[]; index: number; next: string | undefined; onOverview: () => void }): React.JSX.Element {
  const { t } = useI18n()
  const prev = pages[index - 1]
  const go = (file: string | undefined): void => { if (file) useNotebooks.getState().goTo(path, file) }
  return (
    <div className="amx-book-pill">
      <button type="button" aria-label={t('notebook.prev')} title={t('notebook.prev')} disabled={!prev} onClick={() => go(prev)}><ChevronLeft size={16} /></button>
      <button type="button" className="amx-book-pill-n" aria-label={t('notebook.pages')} title={t('notebook.pages')} onClick={onOverview}>{index + 1} / {pages.length}</button>
      <button type="button" aria-label={t('notebook.next')} title={t('notebook.next')} disabled={!next} onClick={() => go(next)}><ChevronRight size={16} /></button>
    </div>
  )
}
