import React from 'react'
import { Link2, NotebookPen } from 'lucide-react'
import type { SheetMenuItem } from '@lcl/engine'
import { desktopActivityAvailable } from '../../features/runtime'
import { activityLink } from '../../amadeus/plugins/tanguSeam'
import { canTurnChatIntoNote, turnChatIntoNote } from './chatToNote'
import { useApp } from '../../stores/appStore'
import { registerMessages, type useI18n } from '../../i18n'

registerMessages({
  'session.menu.copy': { zh: '复制会话链接', en: 'Copy session link' },
  'session.menu.copied': { zh: '已复制会话链接', en: 'Session link copied' },
  'session.menu.failed': { zh: '未能复制会话链接', en: 'Could not copy session link' },
})

export function localSessionActions(t: ReturnType<typeof useI18n>['t'], id: string): SheetMenuItem[] {
  const items: SheetMenuItem[] = []
  if (canTurnChatIntoNote()) items.push({ id: 'to-note', label: t('chat.toNote.action'), icon: <NotebookPen size={13} />, run: () => { void turnChatIntoNote(id) } })
  if (desktopActivityAvailable() && typeof activityLink === 'function' && navigator.clipboard?.writeText) {
    items.push({ id: 'copy-link', label: t('session.menu.copy'), icon: <Link2 size={13} />, run: async () => {
      try {
        await navigator.clipboard.writeText(activityLink({ session: id }))
        useApp.getState().toast(t('session.menu.copied'))
      } catch {
        useApp.getState().toast(t('session.menu.failed'), true)
      }
    } })
  }
  return items
}
