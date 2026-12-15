import { accountStorageId } from '../../services/engine/targets'
import { pinInboxReference, useInbox } from '../../stores/inboxStore'
import { mailRequest, refreshMailboxes, useMailboxes, type Envelope } from '../../stores/agentMail'
import { openActivity, useActivity } from './activity'

export function letterLink(id:string) {
  return 'forsion://open?view=activity&letter=' + encodeURIComponent(id)
}

// Look up the letter only in the current inbox. A reference confers no
// authority, carries no body, and never invokes a card or attachment.
export async function openLetterReference(params: Record<string,string>) {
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
  if (!params.letter) return openActivity()
  const id = params.letter
  if (!/^[a-zA-Z0-9_.:-]{1,160}$/.test(id)) return false
  const owner = accountStorageId()
  pinInboxReference(id)
  const inbox = useInbox.getState()
  await Promise.all([inbox.refreshList(), inbox.refreshArchived()])
  if (owner !== accountStorageId()) return false
  return openActivity(id)
}
