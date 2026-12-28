import '../../tangu/messages'
import React from 'react'
import { Archive, ArchiveRestore, Pencil, Plus, Smile, Trash2 } from 'lucide-react'
import type { SheetMenuItem, SheetMenuSection } from '@lcl/engine'
import type { useI18n } from '../../i18n'
import { businessSections } from '../../components/CtxMenuButtons'

interface SessionActions {
  count: number
  archived: boolean
  openTab?: () => void
  icon: () => void
  rename: () => void
  archive: () => void
  remove?: () => void
}

export function sessionActions(t: ReturnType<typeof useI18n>['t'], a: SessionActions): SheetMenuItem[] {
  const items: SheetMenuItem[] = []
  const n = String(a.count)
  if (a.count === 1) {
    if (a.openTab) items.push({ id: 'open-new-tab', label: t('sidebar.openInNewTab'), icon: <Plus size={13} />, run: a.openTab })
    items.push({ id: 'set-icon', label: t('session.icon.set'), icon: <Smile size={13} />, run: a.icon },
      { id: 'rename', label: t('sidebar.rename'), icon: <Pencil size={13} />, run: a.rename })
  }
  items.push({
    id: a.archived ? 'unarchive' : 'archive',
    label: a.count > 1 ? t(a.archived ? 'sidebar.unarchiveN' : 'sidebar.archiveN', { n }) : t(a.archived ? 'sidebar.unarchive' : 'sidebar.archive'),
    icon: a.archived ? <ArchiveRestore size={13} /> : <Archive size={13} />, run: a.archive,
  })
  if (a.archived && a.remove) items.push({ id: 'delete', danger: true, icon: <Trash2 size={13} />, label: a.count > 1 ? t('sidebar.deleteN', { n }) : t('sidebar.delete'), run: a.remove })
  return items
}

export function sessionSections(items: SheetMenuItem[]): SheetMenuSection[] {
  return businessSections(items, ['open-new-tab', 'open-project'], ['set-icon', 'rename', 'to-note'], ['archive', 'unarchive'])
}
