import { useEffect } from 'react'
import { useSpaceStore, useWorkspace } from '@lcl/engine'

/** The workbench supplies the companion views. Restore a previously folded bar on exit. */
export function useStudioSidebar(front: boolean): void {
  useEffect(() => {
    const ws = useWorkspace.getState()
    if (!front || !ws.api || ws.rightVisible) return
    ws.toggleSidebar('right')
    return () => {
      const current = useWorkspace.getState()
      if (current.rightVisible && useSpaceStore.getState().activeSpaceId === 'tangu') current.toggleSidebar('right')
    }
  }, [front])
}
