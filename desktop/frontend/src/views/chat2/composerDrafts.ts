import { useRef, type Dispatch, type SetStateAction } from 'react'
import { create } from 'zustand'
import type { Attachment, SkillInfo } from '../../../../../tangu-agent/src/contracts/clientTypes'
import type { RefChip } from './Composer2'
import { NO_QUOTE_DRAFT, noteOf, type QuoteDraft } from './quotes'
import type { ElementPick } from './elementPick'
import type { useApp } from '../../stores/appStore'
import type { AuthStatusInfo } from '../../types'

/** 一个会话里写了还没发出去的那份输入:输入框里的字,连同挂在它上面的附件 / 引用 / 技能和 @ 选出来的绑定。
 *  它们是一份东西 —— 只按会话存文字的话,切走再回来 `@某人` 三个字还在,绑定却已经被别的会话里的打字清掉了。 */
export interface ComposerDraft {
  /** Inbox handoffs and drafts restored after a switch keep their original owner. */
  inboxAccount?: string | symbol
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

/** 还没有会话的「新对话」那一份:主页、主区的空白对话、侧栏聊天共用。会话 id 是 UUID,撞不上。 */
export const NEW_CHAT_DRAFT = 'new'

/** 草稿按会话存在这里,输入框(Composer2)只是它的视图:同一个会话开在主区和侧栏是同一份;切会话、关标签、换 Space 都不丢。
 *  ponytail: 只放内存 —— 重启即清,多窗口各一份。要跨重启就把 text 落 localStorage(附件是 base64,别落)。 */
export const useComposerDrafts = create<Record<string, ComposerDraft>>(() => ({}))

// 只在待发跨项目时分开空白对话。没有寄存草稿的项目继续和主页共用输入。
export const projectDraftKey = (project?: string) => 'new:' + (project ?? '')
export function useNewDraftKey(project?: string): string {
  const key = projectDraftKey(project)
  return useComposerDrafts(all => all[key] ? key : NEW_CHAT_DRAFT)
}

export function setDraftField<K extends keyof ComposerDraft>(key: string, field: K, value: SetStateAction<ComposerDraft[K]>, editStart = 0): void {
  useComposerDrafts.setState((all) => {
    const cur = all[key] ?? EMPTY
    const next = typeof value === 'function' ? value(cur[field]) : value
    const holder = pendingReplies.getState().get(key)
    if (field === 'text' && holder?.startup && editStart < holder.submittedEnd) holder.submittedEnd = 0
    return next === cur[field] ? all : { ...all, [key]: { ...cur, [field]: next } }
  }, true)
}

/** 发出去了 → 清掉那一份。keepText:这次发的不是输入框里的字(实时转写),字留着。 */
export function clearDraft(key: string, keepText = false, sentText?: string, sentElements?: readonly ElementPick[]): void {
  useComposerDrafts.setState((all) => {
    const cur = all[key]
    if (!cur) return all
    const { [key]: _sent, ...rest } = all
    // A review or another view may append text while the send is pending.
    const text = keepText ? cur.text : sentText !== undefined && cur.text !== sentText
      ? (cur.text.startsWith(sentText) ? cur.text.slice(sentText.length).replace(/^\n\n/, '') : cur.text)
      : ''
    const elements = sentElements ? cur.elements.filter(el => !sentElements.includes(el)) : []
    return text || elements.length ? { ...rest, [key]: { ...EMPTY, text, elements, ...(cur.inboxAccount && { inboxAccount: cur.inboxAccount }) } } : rest
  }, true)
}

const isBlank = (d: ComposerDraft | undefined): boolean =>
  !d || (!d.text && !d.quoteDraft.list.length && !d.attachments.length && !d.wsFiles.length && !d.refChips.length && !d.pinnedSkills.length && !d.pastes.length && !d.elements.length)

export function hasDraftInput(key: string): boolean {
  return pendingReplies.getState().has(key) || !isBlank(useComposerDrafts.getState()[key])
}

// 同文长粘贴可以出现多次。成功只扣已提交的份数，失败也只补缺少的份数。
function remaining<T>(current: T[], submitted: T[]): T[] {
  const counts = new Map<T, number>()
  for (const item of submitted) counts.set(item, (counts.get(item) ?? 0) + 1)
  return current.filter(item => {
    const n = counts.get(item)
    if (!n) return true
    counts.set(item, n - 1)
    return false
  })
}

// 工作区按文件名写入。只给恢复的副本分配未占用的名字，保留后来添加的文件和它的上传状态。
function restoreWorkspaceFiles(now: Attachment[], sent: Attachment[], revive?: (file: Attachment) => Attachment): Attachment[] {
  const late = remaining(now, sent)
  const pathKey = (name: string) => name.normalize('NFC').toLowerCase()
  const taken = new Set(late.map(file => pathKey(file.name)))
  const restored = sent.map(file => {
    const item = revive ? revive(file) : file
    const dot = item.name.lastIndexOf('.')
    const base = dot > 0 ? item.name.slice(0, dot) : item.name
    const ext = item.name.slice(base.length)
    let name = item.name
    for (let n = 2; taken.has(pathKey(name)); ++n) name = `${base} (${n})${ext}`
    taken.add(pathKey(name))
    return name === item.name ? item : { ...item, name }
  })
  return [...restored, ...late]
}

export function settleStartupDraft(key: string, submitted: Partial<ComposerDraft>, accepted: boolean, sid: string | null, restoreFile?: (file: Attachment) => Attachment): void {
  const sent = { ...EMPTY, ...submitted }
  useComposerDrafts.setState(all => {
    const current = all[key] ?? EMPTY
    const reconcile = <T,>(now: T[], submitted: T[], restore?: (item: T) => T) => {
      const late = remaining(now, submitted)
      return accepted ? late : [...(restore ? submitted.map(restore) : submitted), ...late]
    }
    const { text, quoteDraft, mentionedSlug } = current
    const intact = pendingReplies.getState().get(key)?.submittedEnd === sent.text.length
    const original = sent.quoteDraft
    const list = accepted
      ? quoteDraft.list.filter(q => !original.list.includes(q) || noteOf(quoteDraft.notes, q) !== noteOf(original.notes, q))
      : reconcile(quoteDraft.list, original.list)
    const notes: Record<string, string> = Object.create(null)
    for (const q of list) {
      const prior = noteOf(original.notes, q)
      const next = noteOf(quoteDraft.notes, q)
      const note = accepted ? next : prior && next && prior !== next ? prior + '\n' + next : next ?? prior
      if (note) notes[q] = note
    }
    const draft: ComposerDraft = {
      ...current,
      text: !sent.text ? text : accepted
        ? intact ? text.slice(sent.text.length).replace(/^\n\n/, '') : text
        : intact || text === sent.text ? text : [sent.text, text].filter(Boolean).join('\n\n'),
      quoteDraft: list.length ? { sid, list, notes } : NO_QUOTE_DRAFT,
      attachments: reconcile(current.attachments, sent.attachments, restoreFile),
      wsFiles: accepted ? remaining(current.wsFiles, sent.wsFiles) : restoreWorkspaceFiles(current.wsFiles, sent.wsFiles, restoreFile),
      pastes: reconcile(current.pastes, sent.pastes),
      refChips: reconcile(current.refChips, sent.refChips),
      elements: reconcile(current.elements, sent.elements),
      pinnedSkills: reconcile(current.pinnedSkills, sent.pinnedSkills),
      mentionAgents: reconcile(current.mentionAgents, sent.mentionAgents),
      mentionedProjects: reconcile(current.mentionedProjects, sent.mentionedProjects),
      mentionedSlug: accepted ? (mentionedSlug === sent.mentionedSlug ? '' : mentionedSlug) : mentionedSlug || sent.mentionedSlug,
    }
    if (!isBlank(draft) || draft.mentionedSlug || draft.mentionAgents.length || draft.mentionedProjects.length) return { ...all, [key]: draft }
    const { [key]: _done, ...rest } = all
    return rest
  }, true)
}

export function fillBlankDraft(key: string, text: string, account: string): boolean {
  const draft = useComposerDrafts.getState()[key]
  if (!account || !isBlank(draft) || draft?.mentionedSlug || draft?.mentionAgents.length || draft?.mentionedProjects.length) return false
  const inserted = { ...(draft ?? EMPTY), text, inboxAccount: account }
  useComposerDrafts.setState({ [key]: inserted })
  return useComposerDrafts.getState()[key] === inserted
}

const signedOut = Symbol()
export const draftAccount = (auth: AuthStatusInfo | null): string | symbol | null =>
  auth?.loggedIn === false ? signedOut : auth?.accountId || null
const parked = new Map<string, Map<string | symbol, ComposerDraft>>()
type DraftOwner = string | symbol
interface HeldDraft { key: string; draft: ComposerDraft; candidate?: DraftOwner; next?: DraftOwner }
const unconfirmed = new Set<HeldDraft>()
let stopWatching: (() => void) | undefined

// 只接受握手前发起的查询，且返回值必须能和切换后的首个账号区分开。
function identifyHeld(held: HeldDraft, active: DraftOwner | null): void {
  if (!unconfirmed.has(held)) return
  if (active) held.next ??= active
  const { candidate, next, key, draft } = held
  if (!candidate || !next || candidate === next) return
  const byAccount = parked.get(key)
  if (!byAccount || byAccount.has(candidate)) return
  unconfirmed.delete(held)
  if (active === candidate && !useComposerDrafts.getState()[key]) {
    useComposerDrafts.setState({ [key]: { ...draft, inboxAccount: candidate } })
  } else byAccount.set(candidate, draft)
}

/** Switching starts before the new identity is known. Do not expose a pending draft to the next account. */
export function parkStartupDraft(app: typeof useApp, key: string, owner: DraftOwner | null, identity?: Promise<DraftOwner | null>): void {
  const draft = useComposerDrafts.getState()[key]
  if (!draft) return
  watchInboxDraftAccounts(app)
  const byAccount = parked.get(key) ?? new Map<string | symbol, ComposerDraft>()
  if (owner) byAccount.set(owner, draft)
  else {
    const held: HeldDraft = { key, draft }
    unconfirmed.add(held)
    void identity?.then(candidate => {
      if (!candidate) return
      held.candidate = candidate
      identifyHeld(held, draftAccount(app.getState().authInfo))
    })
  }
  parked.set(key, byAccount)
  useComposerDrafts.setState(({ [key]: _held, ...rest }) => rest, true)
}

/** Keep parked drafts out of the active store and its snapshot readers, even after edits or a chat move. */
export function watchInboxDraftAccounts(app: typeof useApp): () => void {
  if (stopWatching) return stopWatching
  const off = app.subscribe((current, previous) => {
    if (current.authInfo === previous.authInfo) return
    const account = draftAccount(current.authInfo)
    const prior = draftAccount(previous.authInfo)
    if (account === prior) return
    for (const held of unconfirmed) identifyHeld(held, account)
    useComposerDrafts.setState(all => {
      const next = { ...all }
      let changed = false
      for (const [key, draft] of Object.entries(all)) {
        // When another account used this slot while the handoff was away, keep its work too.
        const owner = draft.inboxAccount || (parked.has(key) && prior)
        if (!owner || owner === account) continue
        const byAccount = parked.get(key) ?? new Map<string | symbol, ComposerDraft>()
        byAccount.set(owner, draft)
        parked.set(key, byAccount)
        delete next[key]
        changed = true
      }
      if (account) for (const [key, byAccount] of parked) {
        const draft = byAccount.get(account)
        if (!draft || next[key]) continue
        next[key] = { ...draft, inboxAccount: account }
        byAccount.delete(account)
        if (!byAccount.size && ![...unconfirmed].some(held => held.key === key)) parked.delete(key)
        changed = true
      }
      return changed ? next : all
    }, true)
  })
  stopWatching = () => { off(); parked.clear(); unconfirmed.clear(); stopWatching = undefined }
  return stopWatching
}

/** 把一份草稿挪到另一个会话名下;那边已经有东西就不动(谁的草稿都不许被顶掉)。 */
export function moveDraft(from: string, to: string): void {
  useComposerDrafts.setState((all) => {
    const cur = all[from]
    if (from === to || isBlank(cur) || !isBlank(all[to])) return all
    const { [from]: _moved, ...rest } = all
    return { ...rest, [to]: cur }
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
  setDraftField(key, 'text', prev => prev ? `${prev}\n\n${text}` : text, Infinity)
}

export function appendReviewDraft(key: string, text: string) {
  for (const restore of recalls.get(key) ?? []) restore()
  setDraftField(key, 'text', prev => prev.includes(text) ? prev : [prev, text].filter(Boolean).join('\n\n'), Infinity)
}

// A pending send can outlive its composer or overlap another view of the same draft.
// Each key maps to the send that holds it, so a send still releases its own lock after the lock has moved.
const pendingReplies = create<ReadonlyMap<string, { startup: boolean; submittedEnd: number }>>(() => new Map())
export const useDraftSending = (key: string) => pendingReplies(keys => keys.has(key))
export const useStartupSending = (key: string) => pendingReplies(keys => !!keys.get(key)?.startup)
export async function sendReplyOnce(key: string, send: () => Promise<boolean> | undefined, startup = false): Promise<boolean> {
  if (pendingReplies.getState().has(key)) return false
  const mine = { startup, submittedEnd: useComposerDrafts.getState()[key]?.text.length ?? 0 }
  pendingReplies.setState(keys => new Map(keys).set(key, mine), true)
  try { return (await send()) ?? false }
  finally { pendingReplies.setState(keys => new Map([...keys].filter(([, holder]) => holder !== mine)), true) }
}

/** The first message of a new chat creates its session partway through the send, and the composer on screen switches to
 *  that session. What is being sent and its lock go along, so the message stays in view until the engine has it. */
export function moveDraftSend(from: string, to: string, toSession = true): void {
  const draft = useComposerDrafts.getState()[from]
  moveDraft(from, to)
  if (toSession && draft?.quoteDraft.list.length && draft.quoteDraft.sid === null && useComposerDrafts.getState()[to] === draft) {
    setDraftField(to, 'quoteDraft', { ...draft.quoteDraft, sid: to })
  }
  pendingReplies.setState(keys => {
    const mine = keys.get(from)
    if (!mine || keys.has(to)) return keys
    const next = new Map(keys).set(to, mine)
    next.delete(from)
    return next
  }, true)
}
