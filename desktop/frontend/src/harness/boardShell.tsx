/** `?board-shell`(check:boardshell):真 AmadeusDrawingView —— 白板外壳 B + D 的宿主那半(头行「⋯」、右栏属性、素材库标签)。
 *  `?board` 直挂 ExcalidrawCanvas、不传 registerShell,测的是无外壳路径(嵌入卡也是那条);这里走白板文件视图那条。
 *  右边一条假右栏:上半是临时 View 的落点(真 ExtendViewHost + 一个往这里放的呈现器),下半是真 BoardLibraryView。
 *  参数:`&two` 两块白板并排(素材库标签跟最近用过的那块);`&nocollab` 不立 amadeusCollab(没有「共享」钮);
 *  `&dark` / `&skin=teal`:走真 applyTheme(画布外的弹层吃根上的 token,只改视图 data-mode 截出来的深色是假的)。
 *  调试口:window.__boardShell(front() 拿到当前句柄,见 seam-ready 说明)。 */
import { useMemo } from 'react'
import { ExtendViewHost } from '@lcl/engine'
import type { ExtendViewPresenter } from '@lcl/engine/extendView'
import type { Leaf } from '@lcl/engine/types'
import { blankDrawing, BLANK_SCENE_JSON } from '@amadeus-shared/excalidraw/format'
import { usePageStore } from '../amadeus/store/pageStore'
import { useDrawStore } from '../amadeus/store/drawingStore'
import { frontBoardShell } from '../amadeus/blocks/excalidraw/boardShell'
import { useVisualTheme } from '../stores/themeStore'
import { applyTheme } from '../theme/loader'
import '../theme/skins.css'
import { AmadeusDrawingView } from '../views/AmadeusDrawingView'
import { BOARD_PROPS_DISMISSED } from '../views/boardShellHost'
import { BoardLibraryView } from '../views/BoardLibraryView'

const params = new URLSearchParams(location.search)
const PATHS = params.has('two') ? ['Shell-A.excalidraw.md', 'Shell-B.excalidraw.md'] : ['Shell.excalidraw.md']

const setTheme = (mode: 'light' | 'dark', skin = params.get('skin') ?? 'cream'): void => {
  applyTheme('genesis-2', skin, 'cream', mode)
  useVisualTheme.setState({ mode })
}

export function installBoardShellHarness(): void {
  setTheme(params.has('dark') ? 'dark' : 'light')
  usePageStore.setState({ vaultRoot: '/harness', status: 'ready' })
  const bridge = window.amadeus!
  bridge.readDrawing = async (_page, ref) => {
    const path = PATHS.find((p) => ref.endsWith(p)) ?? ref
    return { status: 'ok', path, source: sessionStorage.getItem(path) ?? blankDrawing(BLANK_SCENE_JSON) }
  }
  bridge.writeDrawing = async (path, source) => { sessionStorage.setItem(path, source) }
  // ShareCard only opens on click; the checks only need the button to be there.
  if (!params.has('nocollab')) (window as unknown as { amadeusCollab?: object }).amadeusCollab ??= {}
  ;(window as unknown as { __boardShell: unknown }).__boardShell = {
    /** The whiteboard the Library tab follows: { leafId, shell } or null (no handle: old Xuan / preview). */
    front: () => frontBoardShell(),
    dismissed: () => localStorage.getItem(BOARD_PROPS_DISMISSED),
    setTheme,
    /** Live elements of whiteboard i (pending edits included), deleted ones left out. */
    elements: (i = 0) => {
      const store = useDrawStore.getState()
      const entry = Object.values(store.entries).find((e) => e.path === PATHS[i] && e.identity)
      const scene = entry?.identity ? store.seedFor(entry.identity) : null
      return ((scene?.elements ?? []) as { isDeleted?: boolean }[]).filter((e) => !e.isDeleted)
    },
  }
}

const leafOf = (id: string, path: string): Leaf => ({ id, type: 'amadeus-drawing', loc: 'main', params: { drawingPath: path }, setTitle() {}, setParams() {}, close() {} })

export function BoardShellHarness() {
  // One presenter for the page: it puts the temporary View into the fake right panel's upper half.
  const present = useMemo<ExtendViewPresenter>(() => () => {
    const slot = document.querySelector<HTMLElement>('.bsh-props')!
    const element = document.createElement('div')
    element.className = 'wb-extend-target'
    slot.appendChild(element)
    return { element, dispose() { element.remove() } }
  }, [])
  return (
    <div style={{ position: 'fixed', inset: 0, display: 'flex' }}>
      {PATHS.map((path, i) => (
        <div key={path} className="bsh-main" data-leaf={`board-${i}`} style={{ flex: 1, minWidth: 0, height: '100%', display: 'flex' }}>
          <ExtendViewHost present={present} ownerKey={`board-${i}`}>
            {(extendView) => <AmadeusDrawingView leaf={leafOf(`board-${i}`, path)} params={{ drawingPath: path }} extendView={extendView} />}
          </ExtendViewHost>
        </div>
      ))}
      <aside className="am-app tangu-lovable bsh-right" style={{ width: 300, flex: 'none', display: 'flex', flexDirection: 'column', borderLeft: '1px solid var(--border)', background: 'var(--bg)' }}>
        <div className="bsh-props" style={{ flex: 1, minHeight: 0, display: 'flex' }} />
        <div className="bsh-lib" style={{ flex: 1, minHeight: 0, borderTop: '1px solid var(--border)' }}><BoardLibraryView /></div>
      </aside>
    </div>
  )
}
