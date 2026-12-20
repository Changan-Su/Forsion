import { create } from 'zustand'
import { getView, useWorkspace } from '@lcl/engine'
import { readTanguShell } from './amadeus/plugins/tanguSeam'
import { windowKind } from './windowKind'

interface FileLocate { leafId: string; path: string; n: number; handled?: boolean }
export const useFileLocate = create<{ request: FileLocate | null }>(() => ({ request: null }))

export const canLocateHostFile = () => windowKind() === 'main' && !!window.tangu?.listDir && !!readTanguShell()?.FilesPanel && !!getView('workspace')

export function locateHostFile(path: string): void {
  if (!canLocateHostFile()) return
  const ws = useWorkspace.getState()
  if (!ws.rightVisible) ws.toggleSidebar('right')
  const existing = ws.api?.panels.find((panel) => {
    const params = panel.params ?? {}
    return params.__type === 'workspace' && params.__loc === 'right' && params.mode === 'files'
  })
  const leaf = existing ? ws.leafById(existing.id) : ws.openView('workspace', { mode: 'files' }, 'right', { newTab: true })
  if (existing) { existing.api.setActive(); ws.refreshTabs() }
  if (leaf) useFileLocate.setState((s) => ({ request: { leafId: leaf.id, path, n: (s.request?.n ?? 0) + 1 } }))
}
