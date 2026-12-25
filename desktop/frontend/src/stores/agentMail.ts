import { create } from 'zustand'
import { request } from '../services/backendService'
import { homeTarget } from '../services/engine/targets'
import { holdPageRelease } from '../../../../tangu-agent/src/contracts/pageRelease'

export type Mailbox = { key: string; slug: string; unread: number }
export type Envelope = { id: string; sender: string; title: string; sent_at: string; read_at: string | null; archived_at: string | null }
export function mailRequest<T>(args: object) {
  return request<T>(homeTarget(), '/agent/activity/mail', { method:'POST', body:JSON.stringify(args) })
}
export const useMailboxes = create(() => ({ boxes: [] as Mailbox[], generation: 0, failed: false, revision: 0 }))
// Renderer-only drafts. Never serialize them into workspace layouts.
export const agentDrafts = new Map<string, { title:string; body:string; nonce:string }>()
holdPageRelease(() => [...agentDrafts.values()].some((d) => !!(d.title || d.body)))
let sequence = 0
export function clearMailboxes() {
  agentDrafts.clear()
  sequence++
  useMailboxes.setState(s => ({ boxes: [], generation: s.generation + 1, failed: false }))
}
export async function refreshMailboxes() {
  const ticket = ++sequence
  try {
    const boxes = await mailRequest<Mailbox[]>({ op: 'directory' })
    if (!Array.isArray(boxes)) throw Error('Unavailable')
    if (ticket === sequence) useMailboxes.setState(s => ({ boxes, failed:false, revision:s.revision+1 }))
  } catch {
    if (ticket === sequence) useMailboxes.setState({ boxes: [], failed: true })
  }
}

// For trusted bundled plugins only. Explicit agent delivery must never fall
// back to a human notification when an identity disappears or a request fails.
export async function postAgentLetter(recipient: string, title: string, body: string, nonce: string, plugin?: string) {
  const result = await mailRequest<{ id:string }>({ op:'send', recipient, title, body, nonce, plugin })
  if (!result?.id) throw Error('Unavailable')
  void refreshMailboxes()
  return result.id
}
