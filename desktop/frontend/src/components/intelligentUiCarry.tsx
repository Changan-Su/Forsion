/**
 * Feedback for card state carried by a follow-up (#1097 IUI-10, step 2).
 *
 * After the user ticks a card and types a follow-up, three places say what happened:
 *  - under the user's message: which card's ticks went along ("Carried your ticks from <title> · 2 done"), or, when the
 *    engine did not confirm it, that it is not confirmed (the next message carries it again; never a false success);
 *  - on the card that was carried: one status line, while the answer is coming, if it failed or stopped, and once done;
 *  - on a card in the answer that continues the carried one: which card it continues and the items already done there.
 *
 * The facts come from the user message's receipt (UiMessage.uiCarry: the run response while sending, the messages
 * endpoint after a reopen) and the answer's own state. Confirmed continuations use the shared surface
 * chain (#1090). Unconfirmed hints remain labelled as such and never enter the chain.
 */
import { useMemo } from 'react'
import { AlertCircle, ArrowDown, ArrowUp, Check, CornerDownRight, HelpCircle, RotateCw } from 'lucide-react'
import type { UIDocument } from '../../../../tangu-agent/src/contracts/intelligentUi'
import type { UIStateReceiptCard } from '../../../../tangu-agent/src/contracts/intelligentUiReceipt'
import type { ToolEvent, UiMessage } from '../../../../tangu-agent/src/contracts/clientTypes'
import { isContinuationRow } from '../../../../tangu-agent/src/contracts/turnResume'
import { registerMessages, useI18n } from '../i18n'
import { useApp } from '../stores/appStore'
import { savedChatWidget } from '../services/widgetClient'
import { buildUISurfaces, continues, intelligentDocOf as parseDoc, uiChecklists as checklists, uiStateKey } from '../../../../tangu-agent/src/contracts/intelligentUiSurface'
import { sameValue } from '../../../../tangu-agent/src/contracts/intelligentUiExpr'
import './IntelligentUi.css'

export { continues }

registerMessages({
  'iui.carry.ticks': { zh: '带上了「{title}」的勾选 · {n} 项已完成', en: 'Carried your ticks from "{title}" · {n} done' },
  'iui.carry.changes': { zh: '带上了「{title}」里改过的内容', en: 'Carried your changes from "{title}"' },
  'iui.carry.partial': { zh: '「{title}」已带上 {sent} 个字段，剩余 {left} 个会随下一条消息发送', en: 'Sent {sent} fields from "{title}". The remaining {left} will go with your next message.' },
  'iui.carry.unconfirmed': { zh: '没确认带上「{title}」的勾选，下一条会再带', en: 'Not confirmed that your ticks from "{title}" went along; your next message carries them again' },
  'iui.carry.unconfirmedChanges': { zh: '没确认带上「{title}」里改过的内容，下一条会再带', en: 'Not confirmed that your changes from "{title}" went along; your next message carries them again' },
  'iui.carry.pending': { zh: '正在按勾选进度续排…', en: 'Re-planning from your progress…' },
  'iui.carry.sent': { zh: '已带上勾选进度（{n} 项已完成）', en: 'Carried your progress ({n} done)' },
  'iui.carry.sentBelow': { zh: '续排在下方', en: 'Continued below' },
  'iui.carry.failed': { zh: '续排没有完成，这份计划保持原样', en: "Re-planning didn't finish; this plan is unchanged" },
  'iui.carry.retry': { zh: '重试', en: 'Retry' },
  'iui.carry.cut': { zh: '续排中断，已生成的部分在下方，这份计划保持原样', en: 'Re-planning stopped; what arrived is below and this plan is unchanged' },
  'iui.carry.unknown': { zh: '没收到 Tangu 的确认，下一条消息会再带上勾选', en: "Tangu didn't confirm it got your ticks; your next message carries them again" },
  'iui.carry.from': { zh: '接续「{title}」', en: 'Continues "{title}"' },
  'iui.carry.fromUnknown': { zh: '接续「{title}」（未确认带入勾选）', en: 'Continues "{title}" (ticks not confirmed)' },
  'iui.carry.back': { zh: '回到原计划', en: 'Back to the original plan' },
  'iui.version.number': { zh: '第 {n} 版', en: 'Version {n}' },
  'iui.version.continued': { zh: '第 {n} 版 · 接续上一版，带入已完成 {k} 项', en: 'Version {n} · continues the last one with {k} done' },
  'iui.version.previous': { zh: '看第 {n} 版', en: 'View version {n}' },
  'iui.carry.history': { zh: '上一版已完成 {n} 项', en: '{n} done in the last version' },
  'iui.carry.historyOmitted': { zh: '上一版已完成 {n} 项，不再列出', en: '{n} done in the last version, not listed again' },
  'iui.carry.more': { zh: '等 {n} 项', en: 'and {n} more' },
})

type Ref = { callId: string; documentId: string }
const same = (a: Ref, b: Ref): boolean => a.callId === b.callId && a.documentId === b.documentId
type Unconfirmed = NonNullable<NonNullable<UiMessage['uiCarry']>['unconfirmed']>[number]

// Parsing a document is a JSON parse and a validation: once per tool event object (events are replaced, not mutated).
const docs = new WeakMap<ToolEvent, UIDocument | null>()
const intelligentDocOf = (ev: ToolEvent): UIDocument | undefined => {
  if (!docs.has(ev)) docs.set(ev, parseDoc(ev) ?? null)
  return docs.get(ev) ?? undefined
}

export type CarryTone = 'pending' | 'sent' | 'failed' | 'cut' | 'unknown'
/** On a card a later message carried. answerId = the answer's last message (retry regenerates it, "below" jumps to it). */
export type CardStatus = { tone: CarryTone; done: number; continued: boolean; answerId?: string; /** The answer is the conversation's last: Retry rewrites nothing after it. */ retry?: boolean }
/** On a card that continues one its question carried. */
export type CardFrom = { title: string; done?: number; doneLabels: string[]; unknown: boolean; omitted: boolean; messageId: string }
export type CardVersion = {
  revision: number
  /** Only superseded cards have a target. Their checks stay read-only even while expanded. */
  latest?: { key: string; messageId: string; revision: number }
  changed?: string[]
}
export type CardCarry = { status?: CardStatus; from?: CardFrom; version?: CardVersion }

/** Compare the authored blocks, independent of their position and of local ticks, focus and folds. */
export function changedBlockIds(base: UIDocument, current: UIDocument): string[] {
  const previous = new Map(base.blocks.map(b => [b.id, b]))
  return current.blocks.filter(b => {
    const before = previous.get(b.id)
    return !before || !sameValue(before, b)
  }).map(b => b.id)
}

// All mounted cards in a transcript share one index. Tool events are immutable across text-only updates.
type LocatedCard = { doc: UIDocument; messageId: string; finished: boolean; chatTarget: boolean }
type RunCheck = { tailPending: boolean; blocked?: readonly string[] }
const surfaces = new WeakMap<readonly UiMessage[], RunCheck & { sessionId: string; index: ReturnType<typeof buildUISurfaces>; cards: Map<string, LocatedCard> }>()
function surfacesOf(sessionId: string, list: readonly UiMessage[], runs: RunCheck) {
  const cached = surfaces.get(list)
  if (cached?.sessionId === sessionId && cached.tailPending === runs.tailPending && cached.blocked === runs.blocked) return cached
  const index = cached?.sessionId === sessionId ? cached.index : buildUISurfaces(sessionId, list, intelligentDocOf)
  // The index owns every link. Keep the address and document for each key so jumping and comparing
  // never have to guess from a reused call id or from the last message in a multi-message answer.
  const cards = new Map<string, LocatedCard>()
  let finished = false
  for (const [i, m] of list.entries()) {
    if (m.role === 'user' && !isContinuationRow(m.content)) {
      const answer = m.uiCarry?.cards.length ? answerOf(list, i) : undefined
      finished = answer?.tone === 'sent' && answer.last?.status === 'done'
        && !(answer.atEnd && runs.tailPending)
        && answer.replies.every(r => r.status === 'done' && !r.refused && !runs.blocked?.includes(r.id))
    }
    if (m.role !== 'assistant') continue
    for (const event of m.toolEvents ?? []) {
      const doc = intelligentDocOf(event)
      if (!doc) continue
      const key = uiStateKey(`${sessionId}:${m.id}`, event.id, doc.id)
      const chatTarget = !!m.id && !!event.id && !savedChatWidget(event)
      if (!cards.has(key)) cards.set(key, { doc, messageId: m.id, finished, chatTarget })
    }
  }
  const result = { sessionId, index, cards, tailPending: runs.tailPending, blocked: runs.blocked }
  surfaces.set(list, result)
  return result
}

function sourceOf(list: readonly UiMessage[], before: number, ref: Ref): { doc: UIDocument; messageId: string } | undefined {
  let source
  for (let i = before - 1; i >= 0; i--) {
    if (list[i].role !== 'assistant') continue
    for (const e of list[i].toolEvents ?? []) {
      const doc = e.id === ref.callId ? intelligentDocOf(e) : undefined
      if (doc?.id !== ref.documentId) continue
      if (source && source.messageId !== list[i].id) return undefined
      source = { doc, messageId: list[i].id }
    }
  }
  return source
}
/** The rows that answer the user message at `at`: up to the next thing the user said (resume markers are not). */
function answerOf(list: readonly UiMessage[], at: number) {
  const out: UiMessage[] = []
  for (let j = at + 1; j < list.length; j++) {
    if (list[j].role === 'user' && !isContinuationRow(list[j].content)) break
    out.push(list[j])
  }
  const replies = out.filter(a => a.role === 'assistant'), last = replies.at(-1)
  // A later Continue followed by an answer supersedes the interruption.
  const stopped = out.slice(last ? out.lastIndexOf(last) + 1 : 0).some(a => a.role === 'user' && a.content.startsWith('<turn_interrupted>'))
  const tone: CarryTone = !last || last.status === 'streaming' ? 'pending' : last.status === 'error' ? 'failed'
    : last.status === 'stopped' || stopped ? 'cut' : 'sent'
  return { replies, last, tone, atEnd: at + out.length === list.length - 1 }
}
const failedDraw = (ev: ToolEvent): boolean => ev.name === 'intelligent_ui' && !!ev.done && (!!ev.isError || (typeof ev.result === 'string' && /^Error[:\s]/i.test(ev.result)))

/** What a card in message `messageId` (call `callId`, document `doc`) should say about carried state. */
export function cardCarryOf(list: readonly UiMessage[], messageId: string, callId: string, doc: UIDocument, sessionId = '', runs: RunCheck = { tailPending: false }): CardCarry | null {
  const here = list.findIndex(m => m.id === messageId)
  if (here < 0) return null
  const out: CardCarry = {}
  const { index, cards } = surfacesOf(sessionId, list, runs)
  const key = (id: string, call: string, document: string) => uiStateKey(`${sessionId}:${id}`, call, document)
  const hereKey = key(messageId, callId, doc.id)
  const revision = index.get(hereKey), current = cards.get(hereKey)
  if (revision && current?.chatTarget && cards.get(revision.latestKey)?.chatTarget) {
    // A tool can succeed before its answer stops or fails. Keep the last finished version editable
    // until the next answer succeeds, without reopening the earlier history of a longer chain.
    let latestKey = revision.latestKey
    while (latestKey !== hereKey && !cards.get(latestKey)?.finished) {
      const base = index.get(latestKey)?.baseKey
      if (!base) break
      latestKey = base
    }
    const latest = cards.get(latestKey), tip = index.get(latestKey)
    if (latestKey !== hereKey && latest?.finished && latest.chatTarget && tip && tip.revision > revision.revision) {
      out.version = { revision: revision.revision, latest: { key: latestKey, messageId: latest.messageId, revision: tip.revision } }
    } else if (revision.baseKey && current.finished) {
      const base = cards.get(revision.baseKey)
      out.version = { revision: revision.revision, changed: base && changedBlockIds(base.doc, current.doc) }
    }
  }
  // This card was carried: the latest message that carried it, and how its answer went.
  for (let i = list.length - 1; i > here; i--) {
    const m = list[i]
    if (m.role !== 'user' || !m.uiCarry) continue
    const ref = { callId, documentId: doc.id }
    const card = m.uiCarry.cards.find(c => same(c, ref)), unsure = !card ? m.uiCarry.unconfirmed?.find(c => same(c, ref)) : undefined
    if ((!card && !unsure) || sourceOf(list, i, ref)?.messageId !== messageId) continue
    // The lines speak of ticks and plans: a card carried for its inputs alone gets no line.
    if (!(card ? card.lists : unsure!.lists)) break
    const { replies, last, tone: answerTone, atEnd } = answerOf(list, i)
    // A user can revisit an older card. A successful answer still counts even when it starts a new surface.
    const continued = !!card && replies.some(r => r.toolEvents?.some(ev => {
      const d = intelligentDocOf(ev)
      return !!d && continues(doc, d)
    }))
    const tone = unsure ? 'unknown' : answerTone === 'sent' && !continued && replies.some(r => r.toolEvents?.some(failedDraw)) ? 'failed' : answerTone
    out.status = { tone, done: card?.done ?? 0, continued, ...(last ? { answerId: last.id } : {}), ...(tone === 'failed' && atEnd ? { retry: true } : {}) }
    break
  }
  // This card answers a message that carried another card it continues.
  let u = here - 1
  while (u >= 0 && (list[u].role !== 'user' || isContinuationRow(list[u].content))) u--
  const carry = u >= 0 ? list[u].uiCarry : undefined
  if (carry) {
    const candidates: (UIStateReceiptCard | (Unconfirmed & { unknown: true }))[] = [...carry.cards, ...(carry.unconfirmed || []).map(c => ({ ...c, unknown: true as const }))]
    for (const c of candidates) {
      const earlier = sourceOf(list, u, c)
      if (!earlier) continue
      const unknown = 'unknown' in c
      if (unknown ? !continues(earlier.doc, doc) : revision?.baseKey !== key(earlier.messageId, c.callId, c.documentId)) continue
      const doneLabels = unknown || !c.lists ? [] : c.doneLabels
      // Receipt labels carry a quantity ("Eggs 6 pcs") and may be cut ("… (n more characters)"); match them the same way.
      const listed = checklists(current?.doc ?? doc).flatMap(b => b.items.map(i => i.label.trim()))
      const isListed = (label: string): boolean => { const d = label.trim(), cut = d.indexOf('… ('); return listed.some(l => d === l || d.startsWith(`${l} `) || (cut > 0 && l.startsWith(d.slice(0, cut)))) }
      out.from = { title: c.title, done: unknown ? 0 : c.lists ? c.done : undefined, doneLabels, unknown, omitted: doneLabels.length > 0 && !doneLabels.some(isListed), messageId: earlier.messageId }
      break
    }
  }
  return out.status || out.from || out.version ? out : null
}

/** The carried-state facts for one chat card, recomputed as the conversation changes; a string key keeps the card from
 *  re-rendering on every streamed token. */
const memo = new WeakMap<readonly UiMessage[], RunCheck & { values: Map<string, string> }>()
export function useCardCarry(sessionId: string | undefined, messageId: string | undefined, callId: string, doc: UIDocument | undefined): CardCarry | undefined {
  const key = useApp(s => {
    const list = sessionId && messageId && doc ? s.messagesBySession[sessionId] : undefined
    if (!list || !sessionId) return ''
    const check = s.uiRunCheckBySession[sessionId]
    const tailPending = check === 'pending' || !!s.runningBySession[sessionId]
      || s.sessions.some(session => session.id === sessionId && session.busy)
    const blocked = check === 'pending' ? undefined : check
    // Store changes elsewhere (other sessions, settings) leave this list as it was: answer from the memo.
    let known = memo.get(list)
    if (!known || known.tailPending !== tailPending || known.blocked !== blocked) {
      known = { tailPending, blocked, values: new Map() }
      memo.set(list, known)
    }
    const id = uiStateKey(`${sessionId}:${messageId}`, callId, doc!.id) + doc!.blocks.length
    let v = known.values.get(id)
    if (v === undefined) {
      const carry = list.some(m => m.uiCarry) ? cardCarryOf(list, messageId!, callId, doc!, sessionId, known) : null
      known.values.set(id, v = carry ? JSON.stringify(carry) : '')
    }
    return v
  })
  return useMemo(() => key ? JSON.parse(key) as CardCarry : undefined, [key])
}

const jump = (sessionId: string | undefined, messageId: string | undefined): void => { if (sessionId && messageId) useApp.getState().setJumpTarget(sessionId, messageId) }

/** One line on the carried card (under the plan row, or under the title). */
export function CarryStatusLine({ status, sessionId }: { status: CardStatus; sessionId?: string }): React.JSX.Element {
  const { t } = useI18n()
  const retry = (): void => { if (sessionId && status.answerId) void useApp.getState().regenerate(status.answerId, sessionId) }
  return <div className="iui-carry-status" data-tone={status.tone} role="status">
    {status.tone === 'pending' ? <><span className="proc-dots" aria-hidden="true"><i /><i /><i /></span>{t('iui.carry.pending')}</>
      : status.tone === 'sent' ? <><Check size={13} />{t('iui.carry.sent', { n: status.done })}{status.continued && <> · <button type="button" className="iui-carry-link" onClick={() => jump(sessionId, status.answerId)}>{t('iui.carry.sentBelow')}<ArrowDown size={12} /></button></>}</>
      : status.tone === 'failed' ? <><AlertCircle size={13} />{t('iui.carry.failed')}{status.retry && status.answerId && sessionId && <button type="button" className="iui-carry-mini" onClick={retry}><RotateCw size={12} />{t('iui.carry.retry')}</button>}</>
      : status.tone === 'cut' ? <><AlertCircle size={13} />{t('iui.carry.cut')}</>
      : <><HelpCircle size={13} />{t('iui.carry.unknown')}</>}
  </div>
}

/** Under the title of a card that continues another: which one, and a way back to it. */
export function CarryFromLine({ from, sessionId, revision }: { from?: CardFrom; sessionId?: string; revision?: number }): React.JSX.Element | null {
  const { t } = useI18n()
  if (revision && revision >= 2) {
    const known = from && !from.unknown && typeof from.done === 'number' && Number.isInteger(from.done)
    const previous = known ? t('iui.version.previous', { n: revision - 1 }) : t('iui.carry.back')
    return <div className="iui-carry-meta iui10-meta"><CornerDownRight size={13} />
      <span>{known ? t('iui.version.continued', { n: revision, k: from.done }) : t('iui.version.number', { n: revision })}</span>
      {sessionId && from && !from.unknown && <button type="button" className="iui-carry-link" aria-label={previous} onClick={() => jump(sessionId, from.messageId)}><ArrowUp size={12} />{previous}</button>}
    </div>
  }
  if (!from) return null
  return <div className="iui-carry-meta"><CornerDownRight size={13} /><span>{t(from.unknown ? 'iui.carry.fromUnknown' : 'iui.carry.from', { title: from.title })}</span>
    {sessionId && <button type="button" className="iui-carry-link" onClick={() => jump(sessionId, from.messageId)}><ArrowUp size={12} />{t('iui.carry.back')}</button>}</div>
}

/** The items done in the version it continues: one line, not repeated as rows. */
export function CarryHistoryLine({ from }: { from: CardFrom }): React.JSX.Element | null {
  const { t, locale } = useI18n()
  if (!from.done) return null
  const more = from.done - from.doneLabels.length
  return <div className="iui-carry-history"><span className="iui-carry-hk"><Check size={13} />{t(from.omitted ? 'iui.carry.historyOmitted' : 'iui.carry.history', { n: from.done })}</span>
    {from.doneLabels.length > 0 && <span>{from.doneLabels.join(locale === 'en' ? '; ' : '；')}{more > 0 && ` ${t('iui.carry.more', { n: more })}`}</span>}</div>
}

/** Under the user's message: what of the cards it carried reached the model. */
export function CarryReceipt({ carry }: { carry: NonNullable<UiMessage['uiCarry']> }): React.JSX.Element {
  const { t } = useI18n()
  return <div className="t2-iui-carry">
    {carry.cards.map(c => <div key={`${c.callId}\u0000${c.documentId}`} className="t2-iui-carry-line">
      {c.pendingInputs ? <><HelpCircle size={12} />{t('iui.carry.partial', { title: c.title, sent: c.inputIds?.length ?? 0, left: c.pendingInputs })}</>
        : <><Check size={12} />{c.lists ? t('iui.carry.ticks', { title: c.title, n: c.done }) : t('iui.carry.changes', { title: c.title })}</>}
    </div>)}
    {carry.unconfirmed?.map(c => <div key={`${c.callId}\u0000${c.documentId}`} className="t2-iui-carry-line" data-tone="unknown"><HelpCircle size={12} />{t(c.lists ? 'iui.carry.unconfirmed' : 'iui.carry.unconfirmedChanges', { title: c.title })}</div>)}
  </div>
}
