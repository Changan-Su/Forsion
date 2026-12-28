/** Right-panel Library tab of the whiteboard (plan B): the library of the whiteboard in front of the main area, drawn by Xuan
 *  into this panel through the shell handle. It follows the front whiteboard (boardShell.ts registry); with no handle — no
 *  whiteboard in front, a Desk preview, or a Xuan without the host shell — it says where the library is instead. */
import { useEffect, useRef } from 'react'
import { activeMainPanel, inSingleColumnShell, useWorkspace } from '@lcl/engine'
import { registerMessages, useI18n } from '../i18n'
import { useFrontBoardShell } from '@amadeus/blocks/excalidraw/boardShell'

registerMessages({
  'drawview.library': { zh: '素材库', en: 'Library' },
  'drawview.library.none': { zh: '打开一块白板后，它的素材库显示在这里。', en: 'Open a whiteboard to see its library here.' },
  'drawview.library.inCanvas': { zh: '这块白板的素材库在画布里。', en: "This whiteboard's library is on its canvas." },
})

/** A whiteboard is in front but sent no handle (a Xuan without the host shell, or the phone shell, which keeps its own). */
function useWhiteboardInFront(): boolean {
  useWorkspace((s) => s.mainTabs)
  if (inSingleColumnShell()) return true
  const api = useWorkspace.getState().api
  const main = api ? activeMainPanel(api) : null
  return ['amadeus-drawing', 'amadeus-notebook'].includes(((main?.params ?? {}) as { __type?: string }).__type ?? '')
}

export function BoardLibraryView() {
  const { t } = useI18n()
  const front = useFrontBoardShell()
  const boardInFront = useWhiteboardInFront()
  const hostRef = useRef<HTMLDivElement>(null)
  const shell = front?.shell ?? null
  useEffect(() => {
    const el = hostRef.current
    if (!shell || !el) return
    return shell.mountLibrary(el)
  }, [shell])
  if (!front) {
    return (
      <div className="amx-boardlib amx-boardlib--empty" data-board-library="">
        <p className="amx-boardlib-empty">{t(boardInFront ? 'drawview.library.inCanvas' : 'drawview.library.none')}</p>
      </div>
    )
  }
  // keyed by leaf: another whiteboard gets a fresh container, never one the previous canvas still tears down
  return <div key={front.leafId} ref={hostRef} className="amx-boardlib" data-board-library={front.leafId} />
}
