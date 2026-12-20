import { Copy, FolderOpen, Link2, LocateFixed } from 'lucide-react'
import { canLocateHostFile, locateHostFile } from './hostFileLocate'
import { buildObjectMenu, registerTabMenuItems, useSpaceStore, useWorkspace, type TabMenuProvider } from '@lcl/engine'
import { amadeus } from '@amadeus/api'
import { canRevealInFileManager } from '@amadeus/lib/hostCaps'
import { usePageStore } from '@amadeus/store/pageStore'
import { vaultKindOf } from '@amadeus/store/vaultKind'
import { readTanguShell } from '@amadeus/plugins/tanguSeam'
import { registerMessages, translate } from './i18n'
import { fileMenuTarget } from './fileMenuTarget'
import { noteRef } from './objects/note'
import { clearNoteClip } from './noteClipboard'
import { revealInTree } from './services/marketContent'
import { sidebarHasNoteTree } from './amadeusLocate'
import { windowKind } from './windowKind'

registerMessages({
  'fileTab.copyPath': { zh: '复制路径', en: 'Copy path' },
  'fileTab.links': { zh: '复制链接与路径', en: 'Copy link or path' },
  'fileTab.locate': { zh: '在文件中显示', en: 'Show in files' },
})

export const fileTabMenu: TabMenuProvider = ({ id, type, params }) => {
  const target = fileMenuTarget(type, params)
  if (!target) return []
  const { path } = target
  const root = usePageStore.getState().vaultRoot
  const valid = () => {
    const panel = useWorkspace.getState().api?.getPanel(id)
    return panel?.params?.__type === type && fileMenuTarget(type, panel.params)?.path === path &&
      (target.kind === 'host' || root === usePageStore.getState().vaultRoot)
  }
  const items: ReturnType<TabMenuProvider> = []
  if (target.kind === 'host') {
    if (canLocateHostFile()) {
      items.push({ id: 'locate-file', label: translate('fileTab.locate'), icon: <LocateFixed size={13} />, run: () => { if (valid()) locateHostFile(path) } })
    }
    if (window.tangu?.revealHostPath) {
      items.push({ id: 'reveal-file', label: translate('panel.action.revealInFileManager'), icon: <FolderOpen size={13} />, run: () => { if (valid()) void window.tangu?.revealHostPath?.(path) } })
    }
    items.push({ id: 'copy-path', label: translate('fileTab.copyPath'), icon: <Copy size={13} />,
      run: async () => { if (valid()) { await navigator.clipboard.writeText(path); clearNoteClip() } } })
    return items
  }
  const vault = usePageStore.getState()
  if (!vault.vaultRoot && !vault.onlineVault) return items
  const canLocate = windowKind() === 'main'
    ? sidebarHasNoteTree() || useSpaceStore.getState().spaces.some((space) => space.id === 'amadeus')
    : !!window.tangu?.requestMainAction
  if (canLocate) items.push({ id: 'locate-file', label: translate('fileTab.locate'), icon: <LocateFixed size={13} />, run: () => { if (valid()) revealInTree(path) } })
  const kind = vaultKindOf(vault)
  if ((kind === 'local' || kind === 'legacy-mirror') && canRevealInFileManager() && typeof window.amadeus?.revealInFileManager === 'function') {
    items.push({ id: 'reveal-file', label: translate('panel.action.revealInFileManager'), icon: <FolderOpen size={13} />, run: () => { if (valid() && canRevealInFileManager()) void amadeus.revealInFileManager(path) } })
  }
  const links = buildObjectMenu({ refs: [noteRef(path)], place: { kind: 'tab' } }).sections.flatMap(s => s.items)
    .filter(it => ['note.copyPath', 'note.copyAbsolutePath', 'note.copyWiki'].includes(it.id))
    .map(it => ({ ...it, run: () => { if (valid()) it.run?.() } }))
  if (links.length) items.push({ id: 'links', label: translate('fileTab.links'), icon: <Link2 size={13} />, children: [{ items: links }] })
  return items
}

export function installFileTabMenu(): void { registerTabMenuItems(fileTabMenu) }
