import { getView, useWorkspace, workspaceOpen } from '@lcl/engine'
import { create } from 'zustand'
import { desktopActivityAvailable } from '../../features/runtime'
import { useInbox } from '../../stores/inboxStore'

export const activityEnabled = desktopActivityAvailable

// Private to this renderer. Never serialize drafts, search text or receipt state into layout params.
export const useActivity = create(() => ({
  recipient: null as string | null,
  discussion: null as string | null,
  mail: null as string | null,
  filter: 'all' as 'all' | 'letters' | 'chats' | 'archive' | 'unread',
  query: '',
  reply: null as string | null,
  scroll: 0,
  listScroll: 0,
}))

export function chooseLetter(id: string, mark = true) {
  useActivity.setState({ mail: id, recipient: null, discussion: null, reply: null, scroll: 0 })
  if (mark) useInbox.getState().select(id, { preserveSelection: true })
}

export async function openActivity(id?: string, options?: { mark?: boolean }) {
  if (!getView('activity')) return false
  const inbox = useInbox.getState()
  const archived = inbox.archived.some(m => m.id === id)
  if (id && !archived && !inbox.messages.some(m => m.id === id)) return false
  const ws = useWorkspace.getState()
  const existing = ws.mainTabs.find(t => t.type === 'activity')
  if (existing) ws.activateLeaf(existing.id)
  else {
    const result = await workspaceOpen({ type: 'activity' }, { mode: 'preview' })
    if (!result.ok) return false
  }
  if (id) {
    useActivity.setState({ filter: archived ? 'archive' : 'all', query: '' })
    chooseLetter(id, options?.mark ?? true)
  }
  return true
}
