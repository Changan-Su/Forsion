import { useRef, type Dispatch, type SetStateAction } from 'react'
import { create } from 'zustand'
import type { Attachment, SkillInfo } from '../../../../../tangu-agent/src/contracts/clientTypes'
import type { RefChip } from './Composer2'
import { NO_QUOTE_DRAFT, noteOf, type QuoteDraft } from './quotes'
import type { ElementPick } from './elementPick'
import type { useApp } from '../../stores/appStore'

/** 一个会话里写了还没发出去的那份输入:输入框里的字,连同挂在它上面的附件 / 引用 / 技能和 @ 选出来的绑定。
 *  它们是一份东西 —— 只按会话存文字的话,切走再回来 `@某人` 三个字还在,绑定却已经被别的会话里的打字清掉了。 */
export interface ComposerDraft {
  /** Only drafts originating from an account's inbox are scoped by default. */
  inboxAccount?: string
  text: string
  quoteDraft: QuoteDraft
  attachments: Attachment[]
  wsFiles: Attachment[]
  /** 显式加的引用芯片(自动那条是主区当前文件的派生量,不存)。 */
  refChips: RefChip[]
  pinnedSkills: SkillInfo[]
  mentionedSlug: string
  mentionAgents: string[]
  mentionedProjects: Array<{ name: string; path: string }>
  /** 长粘贴磁贴里的原文(借 Comma,≥ PASTE_TILE_MIN 字的纯文本粘贴),发送时接在正文后面。 */
  pastes: string[]
  /** 内置浏览器点选的网页元素(elementPick.ts):发送时文字接在正文后、截图并进图片附件。 */
  elements: ElementPick[]
}

const EMPTY: ComposerDraft = { quoteDraft: NO_QUOTE_DRAFT, text: '', attachments: [], wsFiles: [], refChips: [], pinnedSkills: [], mentionedSlug: '', mentionAgents: [], mentionedProjects: [], pastes: [], elements: [] }

/** 还没有会话的「新对话」那一份:主页和主区的空白对话共用。未固定会话的侧栏按文档单独存。会话 id 是 UUID,撞不上。 */
export const NEW_CHAT_DRAFT = 'new'

export const panelDraftKey = (scope: string, id: string | null) => 'panel:' + JSON.stringify(scope) + ':' + (id ?? '')

/** 草稿按会话存在这里,输入框(Composer2)只是它的视图:跟随文档的侧栏有独立的草稿键，固定会话的侧栏与主区共用。
 *  ponytail: 只放内存 —— 重启即清,多窗口各一份。要跨重启就把 text 落 localStorage(附件是 base64,别落)。 */
export const useComposerDrafts = create<Record<string, ComposerDraft>>(() => ({}))

export function setDraftField<K extends keyof ComposerDraft>(key: string, field: K, value: SetStateAction<ComposerDraft[K]>): void {
  useComposerDrafts.setState((all) => {
    const cur = all[key] ?? EMPTY
    const next = typeof value === 'function' ? value(cur[field]) : value
    return next === cur[field] ? all : { ...all, [key]: { ...cur, [field]: next } }
  }, true)
}

/** 发出去了 → 清掉那一份。keepText:这次发的不是输入框里的字(实时转写),字留着。 */
export function clearDraft(key: string, keepText = false, sentText?: string, sentElements?: readonly ElementPick[],
  sentRefs?: { quotes: readonly string[]; notes?: Record<string, string>; chips: readonly RefChip[] }): void {
  useComposerDrafts.setState((all) => {
    const cur = all[key]
    if (!cur) return all
    const { [key]: _sent, ...rest } = all
    // A review or another view may append text while the send is pending.
    const text = keepText ? cur.text : sentText !== undefined && cur.text !== sentText
      ? (cur.text.startsWith(sentText) ? cur.text.slice(sentText.length).replace(/^\n\n/, '') : cur.text)
      : ''
    const elements = sentElements ? cur.elements.filter(el => !sentElements.includes(el)) : []
    // An editor selection can arrive while the first send is waiting for a session or a receipt.
    const refChips = sentRefs ? cur.refChips.filter(chip => !sentRefs.chips.includes(chip)) : []
    const list = sentRefs ? cur.quoteDraft.list.filter(q =>
      !sentRefs.quotes.includes(q) || noteOf(cur.quoteDraft.notes, q) !== noteOf(sentRefs.notes, q)) : []
    const quoteDraft = list.length ? { ...cur.quoteDraft, list,
      notes: Object.fromEntries(Object.entries(cur.quoteDraft.notes ?? {}).filter(([q]) => list.includes(q))),
    } : NO_QUOTE_DRAFT
    return text || elements.length || list.length || refChips.length
      ? { ...rest, [key]: { ...EMPTY, text, elements, refChips, quoteDraft, ...(cur.inboxAccount && { inboxAccount: cur.inboxAccount }) } }
      : rest
  }, true)
}

export const isBlankDraft = (d: ComposerDraft | undefined): boolean =>
  !d || (!d.text && !d.quoteDraft.list.length && !d.attachments.length && !d.wsFiles.length && !d.refChips.length && !d.pinnedSkills.length && !d.pastes.length && !d.elements.length)

export function fillBlankDraft(key: string, text: string, account: string): boolean {
  const draft = useComposerDrafts.getState()[key]
  if (!account || !isBlankDraft(draft) || draft?.mentionedSlug || draft?.mentionAgents.length || draft?.mentionedProjects.length) return false
  const inserted = { ...(draft ?? EMPTY), text, inboxAccount: account }
  useComposerDrafts.setState({ [key]: inserted })
  return useComposerDrafts.getState()[key] === inserted
}

/** Keep parked drafts out of the active store and its snapshot readers, even after edits or a chat move. */
export function watchInboxDraftAccounts(app: typeof useApp): () => void {
  const parked = new Map<string, Map<string, ComposerDraft>>()
  return app.subscribe((current, previous) => {
    if (current.authInfo === previous.authInfo) return
    const account = current.authInfo?.loggedIn ? current.authInfo.accountId : null
    const prior = previous.authInfo?.loggedIn ? previous.authInfo.accountId : null
    if (account === prior) return
    useComposerDrafts.setState(all => {
      const next = { ...all }
      let changed = false
      for (const [key, draft] of Object.entries(all)) {
        // When another account used this slot while the handoff was away, keep its work too.
        const owner = draft.inboxAccount || (parked.has(key) && prior)
        if (!owner || owner === account) continue
        const byAccount = parked.get(key) ?? new Map<string, ComposerDraft>()
        byAccount.set(owner, draft)
        parked.set(key, byAccount)
        delete next[key]
        changed = true
      }
      if (account) for (const [key, byAccount] of parked) {
        const draft = byAccount.get(account)
        if (!draft || next[key]) continue
        next[key] = draft
        byAccount.delete(account)
        if (!byAccount.size) parked.delete(key)
        changed = true
      }
      return changed ? next : all
    }, true)
  })
}

/** 把一份草稿挪到另一个会话名下;那边已经有东西就不动(谁的草稿都不许被顶掉)。 */
export function moveDraft(from: string, to: string, quoteSessionId?: string): void {
  useComposerDrafts.setState((all) => {
    const cur = all[from]
    if (from === to || isBlankDraft(cur) || !isBlankDraft(all[to])) return all
    const { [from]: _moved, ...rest } = all
    const quote = cur.quoteDraft
    const moved = quoteSessionId && quote.list.length && quote.sid === null
      ? { ...cur, quoteDraft: { ...quote, sid: quoteSessionId } } : cur
    return { ...rest, [to]: moved }
  }, true)
}

/** 草稿里一个字段的 [值, setter],用法同 useState。setter 写的是**调用那一刻**输入框对着的那个会话(与原先的组件内 state
 *  同语义:语音转写、撤回插话这类迟到的写入落在眼前这个输入框里);要写指定会话用上面三个函数。 */
export function useDraftField<K extends keyof ComposerDraft>(key: string, field: K): [ComposerDraft[K], Dispatch<SetStateAction<ComposerDraft[K]>>] {
  const value = useComposerDrafts((all) => (all[key] ?? EMPTY)[field])
  const keyRef = useRef(key)
  keyRef.current = key
  const set = useRef<Dispatch<SetStateAction<ComposerDraft[K]>>>((v) => setDraftField(keyRef.current, field, v)).current
  return [value, set]
}

// A recalled message is a temporary preview, not the user's draft. Restore the stash
// before an external review action edits the session, even with two views open.
const recalls = new Map<string, Set<() => void>>()
export function bindDraftRecall(key: string, restore: () => void) {
  const set = recalls.get(key) ?? new Set()
  set.add(restore)
  recalls.set(key, set)
  return () => { set.delete(restore); if (!set.size) recalls.delete(key) }
}
export function appendCanvasReferences(key: string, files: Attachment[]) {
  for (const restore of recalls.get(key) ?? []) restore()
  setDraftField(key, 'attachments', prev => [...prev, ...files])
}

export function appendCreationPick(key: string, pick: ElementPick) {
  for (const restore of recalls.get(key) ?? []) restore()
  setDraftField(key, 'elements', prev => [...prev, pick])
}

/** 接到指定会话的草稿末尾,已有的字原样保留(不一定是眼前这个会话)。 */
export function appendToDraft(key: string, text: string) {
  for (const restore of recalls.get(key) ?? []) restore()
  setDraftField(key, 'text', prev => prev ? `${prev}\n\n${text}` : text)
}

/** A rejected in-flight steer can still be present in the shared draft. */
export function restoreStoppedInput(key: string, items: { text: string; attachments?: Attachment[] }[], inFlight = false) {
  for (const restore of recalls.get(key) ?? []) restore()
  const text = items.map(item => item.text).join('\n\n')
  const files = items.flatMap(item => item.attachments ?? [])
  if (text) setDraftField(key, 'text', prev => inFlight && prev === text ? prev : prev ? `${text}\n\n${prev}` : text)
  if (files.length) setDraftField(key, 'attachments', prev => [...files.filter(file => !prev.includes(file)), ...prev])
}

export function appendReviewDraft(key: string, text: string) {
  for (const restore of recalls.get(key) ?? []) restore()
  setDraftField(key, 'text', prev => prev.includes(text) ? prev : [prev, text].filter(Boolean).join('\n\n'))
}

// A pending send can outlive its composer or overlap another view of the same draft.
// Each key maps to the send that holds it, so a send still releases its own lock after the lock has moved.
const pendingReplies = create<ReadonlyMap<string, symbol>>(() => new Map<string, symbol>())
export const useDraftSending = (key: string) => pendingReplies(keys => keys.has(key))
export async function sendReplyOnce(key: string, send: () => Promise<boolean> | undefined): Promise<boolean> {
  if (pendingReplies.getState().has(key)) return false
  const mine = Symbol(key)
  pendingReplies.setState(keys => new Map(keys).set(key, mine), true)
  try { return (await send()) ?? false }
  finally { pendingReplies.setState(keys => new Map([...keys].filter(([, holder]) => holder !== mine)), true) }
}

// First messages whose session does not exist yet, by the exact text handed to the store. The session is matched to its
// send by that text: other sessions can be created or opened while the request is out.
const firstSends = new Map<string, (sessionId: string) => void>()
export function awaitSession(outgoing: string, onCreated: (sessionId: string) => void): () => void {
  firstSends.set(outgoing, onCreated)
  return () => { if (firstSends.get(outgoing) === onCreated) firstSends.delete(outgoing) }
}
/** Called by the store when a send has created its session, before that session is shown. */
export function sessionCreatedFor(outgoing: string, sessionId: string): void { firstSends.get(outgoing)?.(sessionId) }

/** The first message of a new chat creates its session partway through the send, and the composer on screen switches to
 *  that session. What is being sent and its lock go along, so the message stays in view until the engine has it. */
export function moveDraftSend(from: string, to: string, quoteSessionId?: string): void {
  moveDraft(from, to, quoteSessionId)
  pendingReplies.setState(keys => {
    const mine = keys.get(from)
    if (!mine || keys.has(to)) return keys
    const next = new Map(keys).set(to, mine)
    next.delete(from)
    return next
  }, true)
}
