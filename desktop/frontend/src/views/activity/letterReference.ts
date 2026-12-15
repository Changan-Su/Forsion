import { closePreview, setActiveSpace } from '@lcl/engine'
import { useApp, currentAuthGeneration } from '../../stores/appStore'
import { useFeed, refreshFeed } from '../../stores/activitySource'
import { getSessionDetail } from '../../services/backendService'
import { openSession } from '../../sessionNav'
import { activityLink, parseActivityTarget } from './references'
import { accountStorageId, homeTarget, targetForSession } from '../../services/engine/targets'
import { pinInboxReference, useInbox } from '../../stores/inboxStore'
import { mailRequest, refreshMailboxes, useMailboxes, type Envelope } from '../../stores/agentMail'
import { openActivity, useActivity } from './activity'

export function letterLink(id:string) {
  return activityLink({letter:id})
}

// Look up the letter only in the current inbox. A reference confers no
// authority, carries no body, and never invokes a card or attachment.
export async function openLetterReference(params: Record<string,string>) {
  if (!Object.keys(params).length) return openActivity()
  const target = parseActivityTarget(params)
  if (!target) return false
  const epoch = currentAuthGeneration()
  if ('event' in target) {
    await refreshFeed()
    const { source, data } = useFeed.getState()
    const person = data?.recipients.find(r => r.uid === target.recipient)
    if (!source || epoch !== currentAuthGeneration() || !person?.events?.some(e => e.id === target.event)) return false
    try {
      closePreview()
      return await source.open(person.uid,target.event)
    } catch { return false }
    finally { void refreshFeed() }
  }
  if ('session' in target) {
    const sid = target.session
    const app = useApp.getState()
    const local = () => epoch === currentAuthGeneration() && targetForSession(sid).key === homeTarget().key
    if (!local()) return false
    if (![...app.sessions,...app.archivedSessions].some(s => s.id === sid)) {
      try {
        const row = await getSessionDetail(homeTarget(),sid)
        if (!local() || row.id !== sid) return false
        useApp.getState().adoptSession(row)
      } catch { return false }
    }
    if (!local()) return false
    closePreview()
    setActiveSpace('tangu')
    useApp.getState().setJumpTarget(sid,target.message)
    openSession(sid)
    return true
  }
  if ('mailbox' in params) {
    const { mailbox, letter } = params
    if (!/^[a-f0-9]{64}$/.test(mailbox) || !/^[a-f0-9]{32}$/.test(letter)) return false
    const generation = useMailboxes.getState().generation
    const valid = () => generation === useMailboxes.getState().generation && useMailboxes.getState().boxes.some(b => b.key === mailbox)
    try {
      await refreshMailboxes()
      if (!valid()) return false
      const item = await mailRequest<Envelope>({ op:'read', recipient:mailbox, id:letter })
      if (item.id !== letter || !valid() || !await openActivity() || !valid()) return false
      useActivity.setState({ recipient:'box:' + mailbox, discussion:'letter:' + mailbox + ':' + letter,
        mail:null, reply:null, query:'', filter:item.archived_at ? 'archive' : 'all', listScroll:0 })
      return true
    } catch { return false }
  }
  const id = params.letter
  const owner = accountStorageId()
  pinInboxReference(id)
  const inbox = useInbox.getState()
  await Promise.all([inbox.refreshList(), inbox.refreshArchived()])
  if (epoch !== currentAuthGeneration() || owner !== accountStorageId()) return false
  return openActivity(id)
}
