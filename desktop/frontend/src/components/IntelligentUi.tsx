import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { Check, ChevronDown, CircleAlert, Copy, ExternalLink, ListPlus, Maximize2, Minimize2, Minus, PencilLine, Plus, RotateCcw, Zap } from 'lucide-react'
import { safeUIUrl, snapUIValue, UI_VERSION, type UIAction, type UIBlock, type UIDocument, type UIInput, type UIInputValue, type UIResource, type UISetStep } from '../../../../tangu-agent/src/contracts/intelligentUi'
import { applyUISteps, documentEnv, EXPR_LIMITS, sameValue, TABLE_RECORDS_MAX, truthy, UI_SLOT, uiTableRows, uiText, type DocumentEnv, type UIRecordRow, type UIValue } from '../../../../tangu-agent/src/contracts/intelligentUiExpr'
import type { ToolEvent } from '../../../../tangu-agent/src/contracts/clientTypes'
import { uiActionIdentity, useIntelligentDocument } from './intelligentUiStream'
import { registerMessages, useI18n } from '../i18n'
import { ChatWebLink } from './ChatWikiLink'
import { ReadOnlyMarkdown } from './Markdown'
import { commitUIPicks, deriveChecklist, emptyUIState, formatUIQuantity, handOffUIState, inputValues, noTouches, noteUITouches, readUIState, readUIStateIfKnown, stateVars, subscribeUIState, uiExpansionKey, uiStateKey, visible, writeUIState, type UIUserState } from './intelligentUiState'
import { noteUICardInMessage, uiCardSignature, uiCardState, type UICardState } from './intelligentUiSnapshot'
import { dateText } from '../views/chat2/TableRowsView'
import './IntelligentUi.css'
import { IntelligentAppCard } from './IntelligentAppCard'
import { CarryFromLine, CarryHistoryLine, CarryStatusLine, useCardCarry, type CardCarry } from './intelligentUiCarry'
import { consumeUIArrival, uiArrivalKey } from '../tangu/store/intelligentUiArrivals'
import { flashChangedBlocks, VersionBody } from './intelligentUiVersions'
import { Checklist, planListKey, planOf, planText, PlanReady, PlanRow, usePlanFocus, type ListMode, type PlanList } from './intelligentUiPlan'
import { addTodos, probeTodos, useTodoCommandAvailability, type UICommandFailure, type UICommandTarget, type UITodoItem, type UITodoSource } from './intelligentUiCommands'
import { ShortForm } from './IntelligentUiInputs'
import { NativeChart, NativeTimeline, SliderNumber, SourceLink } from './IntelligentUiData'
import { NativeLayers } from './IntelligentUiLayers'
import { reducedMotion } from '@lcl/engine'

registerMessages({
  'iui.loading': { zh: '正在组织内容…', en: 'Composing…' },
  'iui.moreRows': { zh: '还有 {n} 行', en: '{n} more rows' },
  'iui.moreRow1': { zh: '还有 1 行', en: '1 more row' },
  'iui.incomplete': { zh: '内容尚未完整，已保留可用部分。', en: 'This answer is incomplete. Available content is preserved.' },
  'iui.invalid': { zh: '这部分界面未能生成，请查看工具结果或重新提问。', en: 'This view could not be generated. Check the tool result or try again.' },
  'iui.copy': { zh: '复制清单', en: 'Copy list' },
  'iui.copied': { zh: '已复制', en: 'Copied' },
  'iui.copyFailed': { zh: '复制失败，请重试', en: 'Copy failed. Try again.' },
  'iui.multi.unsaved': { zh: '尚未保存，选择仍保留在这里。', en: 'Not saved yet. Your selections are still here.' },
  'iui.multi.conflict': { zh: '尚未保存。合并其他窗口的选择后超过上限，请取消部分选择。', en: 'Not saved yet. Combined selections exceed the limit. Deselect some options.' },
  'iui.multi.retry': { zh: '重试保存', en: 'Retry saving' },
  'iui.reset': { zh: '清空勾选', en: 'Clear checks' },
  'iui.progress': { zh: '已完成 {done}/{total} 项', en: '{done} of {total} complete' },
  'iui.remaining': { zh: '还需 {quantity}', en: '{quantity} still needed' },
  'iui.expand': { zh: '展开原图', en: 'View full image' },
  'iui.collapse': { zh: '收起原图', en: 'Collapse image' },
  'iui.retry': { zh: '重新加载图片', en: 'Retry image' },
  'iui.failedImage': { zh: '图片暂时无法加载', en: 'Image unavailable' },
  'iui.current': { zh: '当前选择', en: 'Current selections' },
  'iui.modelAction': { zh: '继续提问', en: 'Ask a follow-up' },
  'iui.newer': { zh: '这张卡要新版 Forsion 才能显示。', en: 'This card needs a newer version of Forsion.' },
  'iui.setFailed': { zh: '这一步没法完成，内容保持原样。', en: "That step couldn't be done; nothing changed." },
  'iui.state': { zh: '卡片里改过的', en: 'Changed in the card' },
  'iui.compose': { zh: '放进输入框，改好再发', en: 'Puts this in your message box to edit before sending' },
  'iui.todo.intent': { zh: '把 {count} 条加进你的待办', en: 'Adds {count} to your to-dos' },
  'iui.todo.none': { zh: '没有要加的条目', en: 'Nothing left to add' },
  'iui.todo.chatOnly': { zh: '在这张卡所在的对话里才能存成待办', en: 'Open this card in its chat to save to-dos' },
  'iui.todo.saving': { zh: '正在加进待办…', en: 'Adding to your to-dos…' },
  'iui.todo.saved': { zh: '已加进「{target}」：{count} 条待办', en: 'Added {count} to-dos to {target}' },
  'iui.todo.savedSome': { zh: '已加进「{target}」{added} 条，另有 {kept} 条原本就在', en: 'Added {added} to {target}; {kept} were already there' },
  'iui.todo.there': { zh: '这张卡的 {count} 条待办在「{target}」里', en: '{count} to-dos from this card are in {target}' },
  'iui.todo.unknown': { zh: '还没确认有没有存上。', en: 'Not confirmed yet whether they were saved.' },
  'iui.todo.pending': { zh: '上一次结果还不确定，请再查一次或按原来的勾选重试。', en: 'The last result is still uncertain. Check again or retry with the original selection.' },
  'iui.todo.check': { zh: '再查一次', en: 'Check again' },
  'iui.todo.notSaved': { zh: '没有存上，可以再试一次。', en: 'They were not saved. You can try again.' },
  'iui.todo.noTarget': { zh: '没有能写入待办的日历。', en: 'There is no calendar to add to-dos to.' },
  'iui.todo.unavailable': { zh: '日历暂时读不到，什么都没改。', en: "The calendar can't be read right now. Nothing changed." },
  'iui.todo.failed': { zh: '没能加进待办，什么都没改。', en: "Couldn't add the to-dos. Nothing changed." },
  'iui.todo.starred': { zh: '这张卡只能写入云端的「我的日历」。你已星标其他日历。', en: 'This card can only add to My calendar in the cloud. You starred a different calendar.' },
  'iui.todo.merged': { zh: '清单合并了多个条目，无法逐项添加到云端日历。', en: 'This list combines several items into one row. They cannot be added individually to the cloud calendar.' },
  'iui.todo.conflict': { zh: '这次请求与之前的记录冲突，请核对日历。', en: 'This request conflicts with an earlier one. Check your calendar.' },
  'iui.todo.invalid': { zh: '无法核对这张卡的清单，请检查原对话。', en: 'The checklist could not be verified. Check the original chat.' },
  'iui.todo.not-found': { zh: '在原对话中找不到这张卡。', en: 'This card could not be found in the original chat.' },
  'iui.todo.too-large': { zh: '日历文件过大，无法添加待办。', en: 'The calendar file is too large to add more to-dos.' },
  'iui.todo.ambiguous': { zh: '原对话中有多张匹配的卡，无法确定要添加哪一张。', en: 'More than one card matches in the original chat.' },
  'iui.todo.denied': { zh: '当前账号无权向这本日历添加待办。', en: 'This account cannot add to-dos to this calendar.' },
  'iui.todo.busy': { zh: '日历服务繁忙，请稍后重试。', en: 'The calendar service is busy. Try again later.' },
  'iui.todo.checking': { zh: '正在核对…', en: 'Checking…' },
  'iui.todo.gone': { zh: '这张卡之前存进的日历已经不在了，不会改存到别的日历。', en: 'The calendar this card saved to no longer exists. Nothing will be added to another calendar.' },
})

export { intelligentDocumentOf } from './intelligentUiStream'

/** head = 标题下一行(小组件卡头的版本、归属、去处);records = 小组件 data.db 的行(原生文档的只读 `records`);
 *  stateKey = 界面状态的存放键:小组件按 id 存一份,对话 / 卡片区 / 仪表盘 / 主页共用。
 *  onCompose = 把文字放进这段对话的输入框(compose 动作);actionScope = 卡所在的会话 id,领域命令(todo.add)靠它算出
 *  每条待办固定的行 id —— 没有就不能存(卡片区 / 仪表盘里的那份没有所在的对话)。 */
/** A card whose records are the rows of one of the user's tables (components/WidgetTable): `state` = whether the rows are there to draw
 *  (`wait` = still reading, `hide` = the table cannot be read, the head says why). */
export interface CardTable { state: 'ok' | 'wait' | 'hide'; /** The view sorts, so a long list keeps its first rows. */ sorted?: boolean; /** Values of the table's date columns. */ dates?: ReadonlySet<string> }
/** sessionId + messageId = where the card sits in a chat: a card a follow-up carried, or one continuing such a card, says so (#1097). */
export function IntelligentUi({ event, messageEvents, live, stateScope, onAsk, onCompose, actionScope, head, foot, table, records, stateKey, sessionId, messageId }: { event: ToolEvent; messageEvents?: readonly ToolEvent[]; live: boolean; stateScope?: string; onAsk?: (text: string) => void; onCompose?: (text: string) => void; actionScope?: string; head?: React.ReactNode; foot?: React.ReactNode; table?: CardTable; records?: readonly UIRecordRow[]; stateKey?: string; sessionId?: string; messageId?: string }): React.JSX.Element {
  const { t } = useI18n()
  const current = useIntelligentDocument(event, live, sessionId, messageId)
  const doc = current.doc
  // A document from a later Forsion: show its title and opening text, and say why the rest is missing.
  const newer = useMemo(() => {
    if (doc || !event.done) return undefined
    try {
      const d = JSON.parse(JSON.parse(event.arguments || '{}').document)
      if (!(typeof d?.version === 'number' && d.version > UI_VERSION)) return undefined
      const lead = Array.isArray(d.blocks) ? d.blocks.find((b: { kind?: unknown; markdown?: unknown }) => b?.kind === 'text' && typeof b.markdown === 'string')?.markdown : undefined
      return { title: typeof d.title === 'string' ? d.title : '', lead: typeof lead === 'string' ? lead : '' }
    } catch { return undefined }
  }, [doc, event.done, event.arguments])
  const carry = useCardCarry(sessionId, messageId, event.id, doc)
  const arrival = !live && current.complete && sessionId && messageId && carry?.version?.changed?.length
    ? uiArrivalKey(sessionId, messageId, event.id) : undefined
  if (newer) return <section className="intelligent-ui">{newer.title && <h3 className="iui-title">{newer.title}</h3>}{newer.lead && <div className="iui-prose"><RichText text={newer.lead} /></div>}<div className="iui-status" role="status">{t('iui.newer')}</div></section>
  if (!doc) return live && !event.done ? <section className="intelligent-ui" aria-label={current.title}>{current.title && <h3 className="iui-title">{current.title}</h3>}<Skeleton /></section> : <div className="iui-status" role="status">{t('iui.invalid')}</div>
  const chatKey = stateScope ? uiStateKey(stateScope, event.id, doc.id) : undefined
  const key = stateKey ?? chatKey
  // Mounted once per call and document: the storage key may change under it (a chat card saved as a widget, #1090 07a).
  // Same card action, same to-do rows, whichever message id or storage key the card is shown under (#1086 03b).
  // Content too: some providers and the text fallback reuse call ids across turns (call_0, call_fb_0), and a revised card keeps its ids.
  // The whole document, not a short hash of it: the row ids already come from SHA-256 over this, and a 32-bit hash collides.
  const actionIdentity = actionScope && current.complete ? uiActionIdentity(actionScope, event, doc) : undefined
  // Scope by the owning message and event object. Never look up a call id in the current session,
  // which may have changed, or attribute a page fetched later to an earlier card.
  const index = messageEvents?.indexOf(event) ?? -1
  const sources = messageEvents && index > 0 ? messageEvents.slice(0, index).filter(ev => {
    if (!ev.sources?.length || (event.parallelGroup && ev.parallelGroup === event.parallelGroup)) return false
    return event.startedAt == null || ev.startedAt == null || ev.elapsedMs == null || ev.startedAt + ev.elapsedMs <= event.startedAt
  }) : []
  return <NativeDocument sourceEvents={sources} key={uiStateKey(sessionId ?? '', event.id, doc.id)} handOffFrom={stateKey && chatKey !== stateKey ? chatKey : undefined} doc={doc} complete={current.complete} live={live && !event.done} stateKey={key} onAsk={onAsk} onCompose={onCompose} actionIdentity={actionIdentity} todoCall={actionScope ? { sessionId: actionScope, callId: event.id } : undefined} head={head} foot={foot} table={table} records={records} carry={carry} sessionId={sessionId} arrival={arrival} />
}

type MdNode = { type: string; value?: string; url?: string; children?: MdNode[]; data?: { hChildren?: MdNode[] } }
/** Computed values stay text even inside math or wiki labels; never interpolate destinations. */
const remarkSlots = (values: string[]) => () => (tree: MdNode): void => {
  const plain = (text: string) => text.replace(UI_SLOT, (_, i: string) => values[Number(i)] ?? '')
  const texText = (text: string) => text.replace(/[\\{}%$&#_^~]/g, c => ({ '\\': '\\textbackslash{}', '^': '\\textasciicircum{}', '~': '\\textasciitilde{}' }[c] ?? `\\${c}`)).replace(/\r?\n/g, ' ')
  const math = (text: string) => text.replace(UI_SLOT, (_, i: string) => `\\text{${texText(values[Number(i)] ?? '')}}`)
  const walk = (node: MdNode): void => {
    if (node.type === 'math' || node.type === 'inlineMath') {
      if (node.value) node.value = math(node.value)
      // remark-math also stores the TeX in the hast code children consumed by KaTeX.
      const update = (child: MdNode): void => { if (child.value) child.value = math(child.value); child.children?.forEach(update) }
      node.data?.hChildren?.forEach(update)
      return
    }
    if ((node.type === 'text' || node.type === 'inlineCode') && node.value) node.value = plain(node.value)
    node.children?.forEach(walk)
    if (node.type === 'link' && node.url?.startsWith('#wiki=')) {
      let inner: string
      try { inner = decodeURIComponent(node.url.slice(6)) } catch { return }
      const bar = inner.indexOf('|'), target = bar < 0 ? inner : inner.slice(0, bar)
      if (target.includes('\uE000')) {
        node.type = 'text'; node.value = (node.children || []).map(c => c.value || '').join('')
        delete node.url; delete node.children
      } else if (bar >= 0) node.url = '#wiki=' + encodeURIComponent(target + '|' + plain(inner.slice(bar + 1)))
    }
  }
  walk(tree)
}

function RichText({ text, values }: { text: string; values?: string[] }): React.JSX.Element {
  return <ReadOnlyMarkdown content={text} transforms={values ? [remarkSlots(values)] : []} allowWebLink={safeUIUrl} />
}

function Picture({ resource, sources, expanded, onExpand, flip }: { resource: Extract<UIResource, { kind: 'image' }>; sources: Map<string, UIResource>; expanded: boolean; onExpand: (expanded: boolean) => void; flip: string }): React.JSX.Element {
  const { t } = useI18n()
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const source = resource.sourceId ? sources.get(resource.sourceId) : undefined
  return <figure className="iui-picture" data-expanded={expanded || undefined} data-flip={flip}>
    {failed ? <div className="iui-image-error"><span>{resource.alt}</span><small>{t('iui.failedImage')}</small><button type="button" onClick={() => { setFailed(false); setAttempt(v => v + 1) }}>{t('iui.retry')}</button></div>
      : <button type="button" className="iui-image-toggle" aria-label={t(expanded ? 'iui.collapse' : 'iui.expand')} aria-expanded={expanded} onClick={() => onExpand(!expanded)}>
        <img key={`${resource.url}:${attempt}`} src={resource.url} alt={resource.alt} loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
      </button>}
    <figcaption>{resource.alt}{source?.kind === 'source' && <ChatWebLink href={source.url} quote="">{new URL(source.url).hostname}</ChatWebLink>}</figcaption>
  </figure>
}

/** These blocks draw their own heading row; an app card is named by the app, not by the model. */
const OWN_TITLE = new Set<UIBlock['kind']>(['disclosure', 'checklist', 'app-card', 'layers'])
type ImageResource = Extract<UIResource, { kind: 'image' }>
type ChoiceInput = Extract<UIInput, { kind: 'choice' }>
function Skeleton(): React.JSX.Element {
  const { t } = useI18n()
  return <div className="iui-skeleton" role="status" aria-label={t('iui.loading')}><i /><i /><i /></div>
}
/** One selectable picture card. The radio owns selection and arrow keys; expanding the picture is a
 * separate corner button so looking closer never changes the choice. */
function PickCard({ name, multiple, disabled, option, resource, source, selected, onSelect, expanded, onExpand, flip }: { name: string; multiple?: boolean; disabled?: boolean; option: ChoiceInput['options'][number]; resource: ImageResource; source?: UIResource; selected: boolean; onSelect: () => void; expanded: boolean; onExpand: (expanded: boolean) => void; flip: string }): React.JSX.Element {
  const { t } = useI18n()
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  return <div className="iui-pick-card" data-selected={selected || undefined} data-expanded={expanded || undefined} data-flip={flip}>
    <label>
      <input type={multiple ? 'checkbox' : 'radio'} disabled={disabled} name={name} value={option.id} checked={selected} onChange={onSelect} />
      {failed ? <span className="iui-image-error"><span>{resource.alt}</span><small>{t('iui.failedImage')}</small></span>
        : <img key={`${resource.url}:${attempt}`} src={resource.url} alt={resource.alt} loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} />}
      <span className="iui-pick-text"><strong>{option.label}</strong>{option.description && <small>{option.description}</small>}</span>
    </label>
    {failed ? <button type="button" className="iui-pick-tool" onClick={() => { setFailed(false); setAttempt(v => v + 1) }}>{t('iui.retry')}</button>
      : <button type="button" className="iui-pick-tool" aria-label={t(expanded ? 'iui.collapse' : 'iui.expand')} title={t(expanded ? 'iui.collapse' : 'iui.expand')} aria-expanded={expanded} onClick={() => onExpand(!expanded)}>{expanded ? <Minimize2 size={13} /> : <Maximize2 size={13} />}</button>}
    {source?.kind === 'source' && <ChatWebLink href={source.url} quote="">{new URL(source.url).hostname}</ChatWebLink>}
  </div>
}
/** Short, description-free options read as one segmented control. CJK glyphs count double so the
 * row still fits the 480px container where the narrow layout takes over. */
const segmented = (input: ChoiceInput): boolean => input.options.length <= 4 && input.options.every(o => !o.description)
  && input.options.reduce((n, o) => n + [...o.label].reduce((w, ch) => w + (ch > '\u2e7f' ? 2 : 1), 0), 0) <= 36

/** A change that moves things (a picture growing to full width, blocks appearing or leaving) glides
 * instead of jumping: FLIP over the document's own blocks and pictures. What only moved slides from
 * where it was; what is new or changed width fades in. Rects are viewport pixels, transforms are not,
 * hence the CSS zoom divisor (the interface zoom setting). */
const FLIP = 'iui-flip'
function reflow(root: HTMLElement | null, apply: () => void): void {
  if (!root || typeof root.animate !== 'function' || reducedMotion()) return apply()
  const parts = (): HTMLElement[] => [...root.querySelectorAll<HTMLElement>('[data-flip]')]
  // Where things are on screen now: mid-glide positions included, so a second click continues from there.
  const before = new Map(parts().map(el => [el.dataset.flip, el.getBoundingClientRect()]))
  flushSync(apply)
  const after = parts()
  // Final rects for everything before anything starts moving: a glide still running, or one just started on a
  // block, would shift what the pictures inside it measure.
  for (const el of after) for (const running of el.getAnimations()) if (running.id === FLIP) running.cancel()
  const rects = new Map(after.map(el => [el, el.getBoundingClientRect()]))
  const tokens = getComputedStyle(root), zoom = (root as HTMLElement & { currentCSSZoom?: number }).currentCSSZoom || 1
  const timing = { id: FLIP, duration: parseFloat(tokens.getPropertyValue('--duration-slow')) * 1000 || 250, easing: tokens.getPropertyValue('--ease-out').trim() || 'ease-out' }
  const moved = new Map<HTMLElement, { x: number; y: number }>()
  for (const el of after) {
    const was = before.get(el.dataset.flip), now = rects.get(el)!
    if (!was || Math.abs(was.width - now.width) > 1) { el.animate([{ opacity: 0, transform: 'scale(.98)' }, { opacity: 1, transform: 'none' }], timing); continue }
    // A picture inside a block that is itself sliding already travels with it.
    const host = el.parentElement?.closest<HTMLElement>('[data-flip]'), carried = host && moved.get(host)
    const shift = { x: (was.left - now.left) / zoom, y: (was.top - now.top) / zoom }
    moved.set(el, shift)
    const x = shift.x - (carried?.x ?? 0), y = shift.y - (carried?.y ?? 0)
    if (Math.abs(x) > .5 || Math.abs(y) > .5) el.animate([{ transform: `translate(${x}px, ${y}px)` }, { transform: 'none' }], timing)
  }
}

/** The card as the user left it, for the visible follow-up message: inputs, ticked and part-done items, changed state. */
function cardStateLines(now: UICardState, t: (key: string, vars?: Record<string, string | number>) => string): string[] {
  // Card text is the model's or a web page's: one line each, so it cannot start a line of its own in the user's message.
  const one = (text: string): string => text.replace(/[\x00-\x1f\x7f\u2028\u2029]+/g, ' ').trim()
  const lines = now.inputs.map(i => `${one(i.label)}: ${one(i.value)}`)
  for (const c of now.checklists) {
    // Progress goes in even at zero: clearing every tick is a change too.
    lines.push(`${c.title ? `${one(c.title)} · ` : ''}${t('iui.progress', { done: c.items.filter(i => i.done).length, total: c.items.length + (c.omitted || 0) })}`)
    for (const i of c.items) if (i.done) lines.push(`☑ ${one(i.label)}`)
    for (const i of c.items) if (!i.done && i.remaining) lines.push(`◐ ${one(i.label)} (${t('iui.remaining', { quantity: i.remaining })})`)
  }
  if (now.state.length) lines.push(`${t('iui.state')}:`, ...now.state.map(v => `${v.id}: ${one(v.value)}`))
  return lines
}
/** Folding key of a disclosure whose text is computed: new text starts folded again. */
const contentKey = (text: string): string => { let h = 5381; for (let i = 0; i < text.length; i++) h = (h * 33 + text.charCodeAt(i)) | 0; return (h >>> 0).toString(36) }
/** Columns whose cells read as numbers are right-aligned. */
const numericColumns = (rows: string[][], count: number): boolean[] => Array.from({ length: count }, (_, i) => rows.some(r => /^[-+−]?\d/.test(r[i])) && rows.every(r => /^[-+−]?\d/.test(r[i]) || r[i] === '' || r[i] === '—'))
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2})?$/
/** Rough width in half-width characters. */
const cellWidth = (text: string): number => [...text].reduce((w, ch) => w + (ch.charCodeAt(0) > 0x2e7f ? 2 : 1), 0)
function Table({ block, env, table }: { block: Extract<UIBlock, { kind: 'table' }>; env: DocumentEnv; table?: CardTable }): React.JSX.Element {
  const { t } = useI18n()
  const [open, setOpen] = useState(-1)
  let rows: string[][] | undefined
  if (typeof block.rows !== 'string') rows = block.rows.map(row => row.map(cell => cell.includes('{{') ? env.text(cell) : cell))
  else {
    const c = env.cell(block.rows)
    try { if (c.ok) rows = uiTableRows(c.value, block.columns.length, table ? TABLE_RECORDS_MAX : undefined) } catch { /* shown as a dash */ }
  }
  if (!rows) return <div className="iui-status">—</div>
  // A real table can hold more rows than a card lists: the newest (or, in a sorted view, the first) are drawn, the rest counted.
  const left = Math.max(0, rows.length - EXPR_LIMITS.rows)
  if (left) rows = table?.sorted ? rows.slice(0, EXPR_LIMITS.rows) : rows.slice(-EXPR_LIMITS.rows)
  // Dates of the user's table are written as its change card writes them. Text that only looks like a date stays as it is.
  const dates = block.columns.map((_, i) => !!table && rows!.some(r => ISO_DATE.test(r[i])) && rows!.every(r => (ISO_DATE.test(r[i]) && table.dates?.has(r[i])) || r[i] === '' || r[i].startsWith('—')))
  if (dates.some(Boolean)) rows = rows.map(r => r.map((cell, i) => (dates[i] ? dateText(cell) : cell)))
  const numeric = numericColumns(rows, block.columns.length).map((n, i) => n && !dates[i])
  // In a narrow card only these columns give way; numbers, dates and short values keep one line (IntelligentUi.css).
  const wide = block.columns.map((_, i) => !numeric[i] && !dates[i] && rows!.some(r => cellWidth(r[i]) > 10))
  const attrs = (i: number) => ({ 'data-num': numeric[i] || undefined, 'data-wide': wide[i] || undefined })
  // Never narrower than its header, up to 12em (a longer header wraps).
  const least = (i: number): number => Math.max(table ? 5 : 8, Math.min(12, Math.ceil(cellWidth(block.columns[i]) * .58 + 2)))
  const cols = wide.map((w, i) => (w ? `minmax(${least(i)}em, max-content)` : 'max-content')).join(' ')
  // A row whose text is cut to one line shows all of it when it is pressed.
  const press = (j: number): void => { if (!window.getSelection()?.toString()) setOpen(open === j ? -1 : j) }
  return <div className="iui-table-wrap"><table className="iui-table" data-records={table ? '' : undefined} style={{ '--iui-cols': cols } as React.CSSProperties}>
    <thead><tr>{block.columns.map((col, i) => <th key={i} {...attrs(i)}>{col}</th>)}</tr></thead>
    <tbody>{rows.map((row, j) => <tr key={j} data-open={open === j || undefined} onClick={table && wide.some(Boolean) ? () => press(j) : undefined}>{row.map((cell, i) => <td key={i} {...attrs(i)} title={table && wide[i] ? cell : undefined}>{cell}</td>)}</tr>)}</tbody>
  </table>{left > 0 && <div className="iui-status">{t(left === 1 ? 'iui.moreRow1' : 'iui.moreRows', { n: left })}</div>}</div>
}

type TodoPhase =
  | { phase: 'idle' } | { phase: 'saving' } | { phase: 'checking' }
  | { phase: 'saved'; added: number; kept: number; target: UICommandTarget }
  | { phase: 'there'; count: number; target: UICommandTarget }
  | { phase: 'unknown'; ids: string[]; path?: string; receiptKey?: string }
  | { phase: 'error'; reason: UICommandFailure | 'not-saved' }
/** A todo.add button (#1086 03b). Saving runs only on a press; a replayed card only looks up what is already there. Row ids come
 *  from the card action and item, so pressing again, retrying after a timeout or pressing on another device adds nothing twice.
 *  Local feedback and the calendar's answer are kept apart: "saved" only after the write is confirmed, "unknown" until checked. */
function TodoCommand({ action, identity, source, ready, items, allIds }: { action: Extract<UIAction, { kind: 'command' }>; identity?: string; source?: UITodoSource; ready: boolean; items: UITodoItem[]; allIds: string[] }): React.JSX.Element {
  const { t } = useI18n()
  const [st, setSt] = useState<TodoPhase>({ phase: 'idle' })
  const running = useRef(false)
  const { available: supported, blocked, cloud } = useTodoCommandAvailability(source, items)
  const [replayed, setReplayed] = useState<string>()
  const available = supported && !!identity
  const context = { source, items, date: action.date }
  const receiptKey = st.phase === 'unknown' ? st.receiptKey : undefined
  const idsKey = allIds.join('\u0000')
  useEffect(() => {
    if (!ready || !available || !identity) { setReplayed(undefined); return }
    let gone = false
    void probeTodos({ ...context, identity, itemIds: allIds }).then(p => {
      if (gone) return
      setReplayed(identity)
      setSt(s => s.phase !== 'idle' ? s
        : p.status === 'found' ? { phase: 'there', count: p.found, target: p.target }
        : p.status === 'error' ? { phase: 'error', reason: p.reason }
        : p.status === 'gone' ? { phase: 'error', reason: 'gone' }
        : p.status === 'unknown' && p.receiptKey ? { phase: 'unknown', ids: items.map(i => i.id), receiptKey: p.receiptKey } : s)
    }, () => {})
    return () => { gone = true }
  }, [ready, available, identity, idsKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const settle = async <T,>(phase: TodoPhase, work: () => Promise<T>, done: (r: T) => TodoPhase): Promise<void> => {
    if (!identity || running.current) return
    running.current = true
    setSt(phase)
    try { setSt(done(await work())) } catch { setSt({ phase: 'unknown', ids: items.map(i => i.id), path: st.phase === 'unknown' ? st.path : undefined, receiptKey }) } finally { running.current = false }
  }
  const run = (): Promise<void> => {
    const ids = items.map(i => i.id)
    const pinned = st.phase === 'unknown' ? st.path : undefined
    return settle({ phase: 'saving' }, () => addTodos({ ...context, identity: identity!, path: pinned, receiptKey }), r =>
      r.status === 'success' ? (r.added ? { phase: 'saved', added: r.added, kept: r.kept, target: r.target } : { phase: 'there', count: r.kept, target: r.target })
      : r.status === 'unknown' ? { phase: 'unknown', ids, path: r.target?.path ?? pinned, receiptKey: r.receiptKey } : { phase: 'error', reason: r.reason })
  }
  const check = (ids: string[], path?: string): Promise<void> => settle({ phase: 'checking' }, () => probeTodos({ ...context, identity: identity!, itemIds: ids, path, receiptKey }), p =>
    // Some but not all of them there is not saved: pressing again adds only the missing ones.
    p.status === 'error' ? { phase: 'error', reason: p.reason }
      : p.status === 'gone' ? { phase: 'error', reason: 'gone' }
      : p.status === 'found' && (p.confirmed || p.found >= ids.length) ? { phase: 'there', count: p.found, target: p.target }
      : p.status === 'unknown' ? { phase: 'unknown', ids, path, receiptKey: p.receiptKey ?? receiptKey } : { phase: 'error', reason: 'not-saved' })
  // After "gone": read again as on mount (the table may be back from the trash); anything but gone re-enables the button.
  const recheck = (): Promise<void> => settle({ phase: 'checking' }, () => probeTodos({ ...context, identity: identity!, itemIds: allIds }), p =>
    p.status === 'found' ? { phase: 'there', count: p.found, target: p.target }
      : p.status === 'gone' ? { phase: 'error', reason: 'gone' }
      : p.status === 'error' ? { phase: 'error', reason: p.reason } : { phase: 'idle' })
  const busy = st.phase === 'saving' || st.phase === 'checking' || (cloud && replayed !== identity)
  const reason = blocked ?? (st.phase === 'error' ? st.reason : undefined)
  const line = reason ? t(reason === 'not-saved' ? 'iui.todo.notSaved' : reason === 'no-target' ? 'iui.todo.noTarget' : `iui.todo.${reason}`)
    : st.phase === 'saving' ? t('iui.todo.saving') : st.phase === 'checking' ? t('iui.todo.checking')
    : st.phase === 'saved' ? (st.kept ? t('iui.todo.savedSome', { added: st.added, kept: st.kept, target: st.target.name }) : t('iui.todo.saved', { count: st.added, target: st.target.name }))
    : st.phase === 'there' ? t('iui.todo.there', { count: st.count, target: st.target.name })
    : st.phase === 'unknown' ? t(st.receiptKey ? 'iui.todo.pending' : 'iui.todo.unknown') : ''
  // The calendar this card is pinned to is gone: never offer to write elsewhere. "Check again" looks once more (restored from the trash).
  const pinGone = reason === 'gone'
  const title = !identity ? t('iui.todo.chatOnly') : blocked || pinGone ? line : !available ? t('iui.todo.noTarget') : items.length ? t('iui.todo.intent', { count: items.length }) : t('iui.todo.none')
  return <>
    <button type="button" disabled={!ready || !available || busy || pinGone || !items.length} title={title} aria-busy={busy || undefined} onClick={() => void run()}><ListPlus size={14} />{action.label}</button>
    {line && <div className="iui-action-result" role="status" data-tone={reason || st.phase === 'unknown' ? 'warn' : undefined}>
      {reason || st.phase === 'unknown' ? <CircleAlert size={14} /> : st.phase === 'saved' || st.phase === 'there' ? <Check size={14} /> : null}
      <span>{line}</span>
      {available && st.phase === 'unknown' && <button type="button" className="iui-inline" onClick={() => void check(st.ids, st.path)}>{t('iui.todo.check')}</button>}
      {available && pinGone && <button type="button" className="iui-inline" onClick={() => void recheck()}>{t('iui.todo.check')}</button>}
    </div>}
  </>
}

export function NativeDocument({ doc, sourceEvents = [], complete, live, stateKey, handOffFrom, onAsk, onCompose, actionIdentity, todoCall, head, foot, table, records, carry, sessionId, contentRevision, arrival }: { doc: UIDocument; sourceEvents?: readonly ToolEvent[]; complete: boolean; live: boolean; stateKey?: string; handOffFrom?: string; contentRevision?: string | number; onAsk?: (text: string) => void; onCompose?: (text: string) => void; actionIdentity?: string; todoCall?: Pick<UITodoSource, 'sessionId' | 'callId'>; head?: React.ReactNode; foot?: React.ReactNode; table?: CardTable; records?: readonly UIRecordRow[]; carry?: CardCarry; sessionId?: string; arrival?: string }): React.JSX.Element {
  const { t, locale } = useI18n()
  // Hydrate before the first paint. Model defaults are never written over the user's state.
  // A card first seen under its widget key picks up what was changed under its chat key while it streamed (the chat may
  // have been closed before the save result came back).
  const [state, setState] = useState<UIUserState>(() => !stateKey ? emptyUIState() : handOffFrom ? handOffUIState(handOffFrom, stateKey, undefined, undefined, doc) : readUIState(stateKey, undefined, doc))
  const [notice, setNotice] = useState('')
  // Failed edits are visible and retryable, but never promoted to the card's semantic state.
  const [unsaved, setUnsaved] = useState(() => new Map<string, { edits: Map<string, boolean>; saving: boolean }>())
  const root = useRef<HTMLElement>(null)
  const readOnlyChecks = !!carry?.version?.latest
  // A newer version can finish while this card's multi-select is waiting for the write lock.
  const checksLocked = useRef(readOnlyChecks)
  useLayoutEffect(() => { checksLocked.current = readOnlyChecks }, [readOnlyChecks])
  const flash = carry?.version?.changed
  useLayoutEffect(() => {
    const el = root.current
    if (!el || !arrival || !flash?.length || document.hidden) return
    // The old card above may still be collapsing synchronously in this commit.
    requestAnimationFrame(() => {
      if (el.isConnected && consumeUIArrival(arrival)) flashChangedBlocks(el, flash)
    })
  }, [arrival, flash])
  const self = useRef({}).current
  // What the user changed here, so a move to another storage key carries those entries and nothing else.
  const touched = useRef(noTouches()).current
  const heldKey = useRef(stateKey)
  // Fields stored under another shape (a revision changed them) read as unset for this document (#1091).
  const docRef = useRef(doc)
  docRef.current = doc
  useLayoutEffect(() => {
    const from = heldKey.current
    if (from === stateKey) return
    heldKey.current = stateKey
    if (!stateKey || !from) return
    // Before paint: the new key's stored state (a widget's, shared with its other places) under this view's own edits.
    setState(handOffUIState(from, stateKey, { state, touched }, undefined, doc))
  }, [stateKey]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => stateKey ? subscribeUIState((key, from) => {
    if (key !== stateKey || from === self) return
    const latest = readUIStateIfKnown(stateKey, undefined, docRef.current)
    if (latest) setState(latest)
  }) : undefined, [stateKey, self])
  // Blocks fade in only for a document that was seen arriving; replayed history stays still.
  const streamed = useRef(live).current
  const values = inputValues(doc, state)
  const vars = stateVars(doc, state)
  // v2: every derived value and expression of this render, computed lazily against one step budget.
  const env = documentEnv(doc, values, vars, locale === 'en' ? 'en' : 'zh', records, !!table)
  const shows = (when: UIBlock['when']): boolean => visible(when, values, env)
  const resources = new Map(doc.resources.map(r => [r.id, r]))
  // Sources a visible sources block already lists; a hidden block must not strip a picture of its attribution.
  const listed = new Set(doc.blocks.flatMap(b => b.kind === 'sources' && shows(b.when) ? b.resourceIds : []))
  // Pictures an option row already shows. Models sometimes list them again in a gallery or a comparison; each is drawn once.
  const optionImages = new Set(doc.blocks.flatMap(b => b.kind === 'controls' ? b.inputIds : []).flatMap(id => {
    const input = doc.inputs.find(i => i.id === id)
    return input?.kind === 'choice' ? input.options.flatMap(o => o.imageId ?? []) : []
  }))
  // A card of three or more one-sentence lists reads as a plan: one progress row, the first unfinished list open, the
  // others one row each (#1097, design C). Lists keep their document order and ids; only how they are drawn changes.
  const lists: PlanList[] = doc.blocks.flatMap(b => b.kind === 'checklist' && shows(b.when) ? [{ block: b, rows: deriveChecklist(b, values, state, env) }] : [])
  const plan = planOf(lists)
  // The list that folds may hold keyboard focus (its last box was just ticked): hand it to the list that opens, else to the
  // folded row, so focus never drops to the page.
  const focus = usePlanFocus(plan?.focus ?? null, live || !plan, (apply, from) => {
    const folding = from ? root.current?.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(from)}"]`) : null
    const held = !!folding && folding.contains(document.activeElement)
    reflow(root.current, apply)
    if (held) (root.current?.querySelector<HTMLElement>('[data-plan="focus"] input[type=checkbox]:not(:checked)') ?? folding.querySelector<HTMLElement>('.iui-list-row'))?.focus({ preventScroll: true })
  })
  const modeOf = (blockId: string): ListMode => !plan?.ids.includes(blockId) ? 'flat' : blockId === focus ? 'focus' : 'row'
  const storeChanges = (previous: UIUserState, next: UIUserState): boolean =>
    !stateKey || writeUIState(stateKey, next, undefined, self, { doc, previous, contentRevision })
  const confirmForm = (changes: Record<string, string>): boolean => {
    const next = { ...state, values: { ...state.values, ...changes } }
    if (!storeChanges(state, next)) return false
    noteUITouches(touched, state, next)
    setState(next)
    return true
  }
  const update = (fn: (s: UIUserState) => UIUserState): void => setState(previous => {
    const next = fn(previous)
    noteUITouches(touched, previous, next)
    // Only what this update changed goes over a fresh read: another view's or window's changes stay.
    storeChanges(previous, next)
    return next
  })
  const copy = async (text: string): Promise<void> => {
    try { await navigator.clipboard.writeText(text); setNotice(t('iui.copied')) } catch { setNotice(t('iui.copyFailed')) }
  }
  const expand = (id: string, expanded: boolean): void => update(s => s.expanded[id] === expanded ? s : ({ ...s, expanded: { ...s.expanded, [id]: expanded } }))
  // A computed disclosure keeps one folding entry per block: the one for the text it shows now.
  const foldPrefix = (blockId: string): string => JSON.stringify(['disclosure', blockId]).slice(0, -1) + ','
  const fold = (blockId: string, key: string, open: boolean): void => update(s => {
    if (!!s.expanded[key] === open) return s
    return { ...s, expanded: { ...Object.fromEntries(Object.entries(s.expanded).filter(([k]) => !k.startsWith(foldPrefix(blockId)))), ...(open ? { [key]: true } : {}) } }
  })
  // When a computed disclosure's text changes, the entry for the old text goes too, so coming back to
  // that text later starts folded. Filled while drawing below; read after the render commits.
  const foldKeys = new Map<string, string>()
  useEffect(() => {
    const stale = Object.keys(state.expanded).filter(k => [...foldKeys].some(([id, key]) => k !== key && k.startsWith(foldPrefix(id))))
    if (stale.length) update(s => ({ ...s, expanded: Object.fromEntries(Object.entries(s.expanded).filter(([k]) => !stale.includes(k))) }))
  })
  // Layout moves (blocks or rows appearing, tables changing length) glide; v1 only when visibility changes.
  const moves = (nextValues: Record<string, UIInputValue>, nextVars: Map<string, UIValue>): boolean => {
    if (live) return false
    if (doc.version === 2) return true
    const next = documentEnv(doc, nextValues, nextVars, env.locale, records, !!table)
    return doc.blocks.some(b => visible(b.when, values, env) !== visible(b.when, nextValues, next) || (b.kind === 'checklist' && b.items.some(i => visible(i.when, values, env) !== visible(i.when, nextValues, next))))
  }
  const runSteps = (steps: UISetStep[]): void => {
    let next: Map<string, UIValue>
    try { next = applyUISteps(doc, steps, values, vars, env.locale, records, !!table) } catch { setNotice(t('iui.setFailed')); return }
    const apply = (): void => update(s => ({ ...s, vars: Object.fromEntries(next) }))
    if (moves(values, next)) reflow(root.current, apply); else apply()
  }
  /** What a todo.add button would save now: the checklist's visible rows, unticked ones only unless it says all. Ids are the rows' own keys. */
  const todoItems = (action: Extract<UIAction, { kind: 'command' }>): UITodoItem[] => {
    const list = doc.blocks.find((b): b is Extract<UIBlock, { kind: 'checklist' }> => b.kind === 'checklist' && b.id === action.checklist)
    if (!list || !shows(list.when)) return []
    return deriveChecklist(list, values, state, env).filter(r => action.items === 'all' || !r.checked)
      .map(r => ({ id: r.key, itemId: r.itemId, label: r.amount === undefined ? r.label : `${r.label} ${formatUIQuantity(r.shortfall ?? r.amount)} ${r.unit}` }))
  }
  // A picture changing size reflows its row and everything below it. Folds animate in CSS and keep using expand().
  const zoom = (id: string, expanded: boolean): void => live ? expand(id, expanded) : reflow(root.current, () => expand(id, expanded))
  const draw = (block: UIBlock): React.ReactNode => {
    switch (block.kind) {
      case 'text': { const md = doc.version === 2 ? env.slots(block.markdown) : undefined; return <div className="iui-prose"><RichText text={md?.markdown ?? block.markdown} values={md?.values} /></div> }
      case 'stats': return <dl className="iui-stats">{block.items.map((item, i) => <div key={i}><dt>{item.label}</dt><dd aria-live="polite">{env.text(item.value)}</dd></div>)}</dl>
      case 'table': return <Table block={block} env={env} table={table} />
      case 'chart': return <NativeChart block={block} env={env} resources={resources} events={sourceEvents} />
      case 'form': return <ShortForm block={block} ready={complete && !live} readOnly={readOnlyChecks} values={state.values} onConfirm={confirmForm} />
      case 'timeline': return <NativeTimeline block={block} />
      case 'layers': return <NativeLayers block={block} />
      case 'controls': return <div className="iui-controls">{block.inputIds.map(id => {
        const input = doc.inputs.find(i => i.id === id)!
        const setValue = (value: UIInputValue): void => {
          const apply = (): void => update(s => ({ ...s, values: { ...s.values, [id]: value } }))
          // Only a pick that shows or hides blocks or list rows is a reflow; a plain selection stays a plain update.
          if (moves({ ...values, [id]: value }, vars)) reflow(root.current, apply); else apply()
        }
        if (input.kind === 'number' && input.control === 'slider') return <SliderNumber key={id} input={input} value={Number(values[id])} onChange={setValue} />
        if (input.kind === 'number') return <div key={id} className="iui-number" role="group" aria-label={input.label}>
          <span>{input.label}</span><div className="iui-stepper">
            <button type="button" aria-label={`${input.label} −`} disabled={Number(values[id]) <= input.min} onClick={() => setValue(snapUIValue(Number(values[id]) - input.step, input))}><Minus size={16} /></button>
            <output aria-live="polite">{formatUIQuantity(Number(values[id]))}{input.unit && <small> {input.unit}</small>}</output>
            <button type="button" aria-label={`${input.label} +`} disabled={Number(values[id]) >= input.max} onClick={() => setValue(snapUIValue(Number(values[id]) + input.step, input))}><Plus size={16} /></button>
          </div>
        </div>
        const name = `${stateKey || doc.id}:${id}`, pictured = !!input.options[0]?.imageId
        // Four pictures sit two by two: three in a row would leave the fourth alone on the next line.
        const columns = pictured && input.options.length === 4 ? 2 : Math.min(3, input.options.length)
        const value = values[id], saved = Array.isArray(value) ? value : []
        const pending = input.multiple ? unsaved.get(id) : undefined
        const draft = pending?.edits
        const picksWith = (edits?: Map<string, boolean>): string[] => {
          const next = new Set(saved)
          edits?.forEach((checked, key) => { if (checked) next.add(key); else next.delete(key) })
          return [...next]
        }
        const picks = draft ? picksWith(draft) : saved
        const savePicks = async (edits: Map<string, boolean>): Promise<void> => {
          if (!input.multiple || readOnlyChecks) return
          const wanted = picksWith(edits)
          const next = { ...state, values: { ...state.values, [id]: wanted } }
          setUnsaved(previous => new Map(previous).set(id, { edits, saving: true }))
          const result = wanted.length <= input.max && (stateKey
            ? await commitUIPicks(stateKey, doc, input, edits, self, contentRevision, () => !checksLocked.current)
            : next)
          if (heldKey.current !== stateKey) return
          setUnsaved(previous => {
            // A later click already includes these edits. Do not clear its draft on this completion.
            if (previous.get(id)?.edits !== edits) return previous
            const updated = new Map(previous)
            if (result) updated.delete(id); else updated.set(id, { edits, saving: false })
            return updated
          })
          if (!result) {
            // A concurrent edit may have filled the last slot. Show it alongside the local draft.
            const latest = stateKey && readUIStateIfKnown(stateKey, undefined, doc)
            if (latest) setState(latest)
            return
          }
          noteUITouches(touched, state, next)
          const apply = () => setState(result)
          if (moves(inputValues(doc, result), vars)) reflow(root.current, apply); else apply()
        }
        const short = input.multiple && picks.length < input.min
        return <fieldset key={id} aria-busy={pending?.saving || undefined} className={`iui-choice${pictured ? ' iui-pick' : !input.multiple && segmented(input) ? ' iui-seg' : ''}`}>
          <legend>{input.label}{input.multiple && <small aria-live="polite">
            {t('iui.multi.count', { min: input.min, max: input.max, count: picks.length })}
            {short && <span className="iui-field-error"> {t('iui.multi.min', { min: input.min })}</span>}
          </small>}</legend>
          <div className="iui-parallel" data-columns={columns}>{input.options.map(option => {
            const selected = input.multiple ? picks.includes(option.id) : value === option.id
            const disabled = input.multiple && (readOnlyChecks || (!selected && picks.length >= input.max))
            const onSelect = (): void => {
              if (!input.multiple) setValue(option.id)
              else if (!disabled) void savePicks(new Map(draft).set(option.id, !selected))
            }
            const image = option.imageId && resources.get(option.imageId) as ImageResource
            // The source host stays on the card only when no sources block already lists that source.
            if (image) return <PickCard key={option.id} name={name} option={option} resource={image} source={image.sourceId && !listed.has(image.sourceId) ? resources.get(image.sourceId) : undefined} selected={selected} multiple={input.multiple} disabled={disabled} onSelect={onSelect}
              expanded={!!state.expanded[uiExpansionKey('image', block.id, option.imageId)]} onExpand={value => zoom(uiExpansionKey('image', block.id, option.imageId), value)} flip={`p:${block.id}:${option.imageId}`} />
            return <label key={option.id} data-selected={selected || undefined}>
              <input type={input.multiple ? 'checkbox' : 'radio'} disabled={disabled} name={name} value={option.id} checked={selected} onChange={onSelect} />
              <span><strong>{option.label}</strong>{option.description && <small>{option.description}</small>}</span>
            </label>
          })}</div>
          {draft && !pending?.saving && input.multiple && <div role="alert" className="iui-field-error">
            {t(picks.length > input.max ? 'iui.multi.conflict' : 'iui.multi.unsaved')}
            <button type="button" disabled={readOnlyChecks || picks.length > input.max} onClick={() => void savePicks(draft)}>{t('iui.multi.retry')}</button>
          </div>}
        </fieldset>
      })}</div>
      case 'gallery': return <div className="iui-gallery">{block.resourceIds.filter(id => !optionImages.has(id)).map(id => <Picture key={id} resource={resources.get(id) as Extract<UIResource, { kind: 'image' }>} sources={resources} expanded={!!state.expanded[uiExpansionKey('image', block.id, id)]} onExpand={value => zoom(uiExpansionKey('image', block.id, id), value)} flip={`p:${block.id}:${id}`} />)}</div>
      case 'sources': return <div className="iui-sources">{block.resourceIds.map(id => {
        const r = resources.get(id) as Extract<UIResource, { kind: 'source' }>
        // The summary itself is the two-line preview; opening it only lifts the clamp.
        return <div key={id} className="iui-source"><SourceLink resource={r} events={sourceEvents} list />{r.description && <details open={!!state.expanded[uiExpansionKey('source', block.id, id)]} onToggle={e => expand(uiExpansionKey('source', block.id, id), e.currentTarget.open)}><summary><span>{r.description}</span></summary></details>}</div>
      })}</div>
      case 'app-card': return complete ? <IntelligentAppCard cardId={block.cardId} query={block.query} /> : live ? <Skeleton /> : <div className="iui-status">{t('iui.incomplete')}</div>
      case 'comparison': return <div className="iui-parallel iui-comparison" data-columns={Math.min(3, block.items.length)}>{block.items.map(item => <article key={item.id}>
        {item.imageId && !optionImages.has(item.imageId) && <Picture resource={resources.get(item.imageId) as Extract<UIResource, { kind: 'image' }>} sources={resources} expanded={!!state.expanded[uiExpansionKey('image', block.id, item.imageId)]} onExpand={value => zoom(uiExpansionKey('image', block.id, item.imageId), value)} flip={`p:${block.id}:${item.imageId}`} />}
        <strong>{item.title}</strong><p>{item.description}</p><ul>{item.facts.map((fact, i) => <li key={i}>{fact}</li>)}</ul>
      </article>)}</div>
      case 'checklist': {
        const rows = lists.find(l => l.block.id === block.id)?.rows ?? deriveChecklist(block, values, state, env), key = planListKey(block.id)
        return <Checklist block={block} rows={rows} mode={modeOf(block.id)} open={!!state.expanded[key]} state={state} update={update} readOnly={readOnlyChecks} onToggle={() => expand(key, !state.expanded[key])} onCopy={text => void copy(text)} />
      }
      case 'disclosure': {
        const md = doc.version === 2 ? env.slots(block.markdown) : undefined
        const key = uiExpansionKey('disclosure', block.id, md?.values.length ? contentKey(md.values.join('\u0000')) : undefined)
        if (md?.values.length) foldKeys.set(block.id, key)
        return <details key={key} open={!!state.expanded[key]} onToggle={e => fold(block.id, key, e.currentTarget.open)}><summary>{block.title}<ChevronDown size={16} /></summary><div className="iui-detail-content iui-prose"><RichText text={md?.markdown ?? block.markdown} values={md?.values} /></div></details>
      }
      case 'actions': return <div className="iui-actions">{block.items.map(action => action.kind === 'open'
        ? <ChatWebLink key={action.id} href={resources.get(action.resourceId)!.url} quote="">{action.label}<ExternalLink size={14} /></ChatWebLink>
        : action.kind === 'copy' ? <button type="button" key={action.id} onClick={() => void copy(action.text)}>{action.label}<Copy size={14} /></button>
        // Changes this card only: no message, no model. A condition that fails keeps the button off.
        : action.kind === 'set' ? <button type="button" key={action.id} disabled={live || !complete || (action.disabled !== undefined && (() => { const c = env.cell(action.disabled); return !c.ok || truthy(c.value) })())} onClick={() => runSteps(action.steps)}>{action.label}</button>
        // Fills the message box and stops there. The card's changes ride along when the user sends (03a ui_state), not in the text.
        : action.kind === 'compose' ? <button type="button" key={action.id} disabled={!complete || !onCompose || live} title={t('iui.compose')} onClick={() => onCompose?.(action.prompt)}><PencilLine size={14} />{action.label}</button>
        // Keyed by the checklist, not the button: two buttons on one list (remaining / all, or repeated) share row ids.
        : action.kind === 'command' ? <TodoCommand key={action.id} action={action} identity={actionIdentity && JSON.stringify([actionIdentity, action.checklist])}
          source={todoCall && actionIdentity ? { ...todoCall, documentId: doc.id, checklistId: action.checklist } : undefined} ready={complete && !live} items={todoItems(action)} allIds={todoItems({ ...action, items: 'all' }).map(i => i.id)} />
        // Same chip as the suggestions under an answer: it sends a visible user message.
        : <button type="button" key={action.id} className="t2-suggest-chip" disabled={!complete || !onAsk || live} title={t('iui.modelAction')} onClick={() => {
          // Inputs as set, what is ticked, and state the card's buttons changed, in full (#1086 03a); derived values stay out
          // (the model computes its own). The card counts as seen, so the next typed message does not send it again.
          // Noted first: the send reads pending cards before it returns. It skips this card and marks it seen once the run starts.
          const now = uiCardState(doc, state, locale === 'en' ? 'en' : 'zh', records, !!table)
          if (stateKey) noteUICardInMessage(stateKey, uiCardSignature(now))
          onAsk?.(`${action.prompt}\n\n${t('iui.current')} (${doc.title}):\n${cardStateLines(now, t).join('\n')}`)
          // Done with the card: the transcript may follow the answer again (focus inside a card pauses following).
          if (document.activeElement instanceof HTMLElement && root.current?.contains(document.activeElement)) document.activeElement.blur()
        }}><Zap size={13} />{action.label}</button>)}</div>
    }
  }
  const body = <>
    <h3 className="iui-title">{doc.title}</h3>
    {head}
    {(carry?.version || (plan && carry?.from)) && <CarryFromLine from={carry?.from} revision={carry?.version?.revision} sessionId={sessionId} />}
    {table?.state === 'wait' ? <Skeleton /> : table?.state === 'hide' ? null : doc.blocks.filter(b => shows(b.when) && !(b.kind === 'gallery' && b.resourceIds.length && b.resourceIds.every(id => optionImages.has(id)))).flatMap(block => [
      // The plan's own row sits where its first list starts.
      ...(plan && block.id === plan.ids[0] ? [<div key="iui-plan" className="iui-block iui-block-plan" data-flip="b:iui-plan">
        <PlanRow plan={plan} lists={plan.ids.length} arriving={live && !complete} onCopy={() => void copy(planText(lists, plan))}
          canClear={!readOnlyChecks && lists.some(l => plan.ids.includes(l.block.id) && l.rows.some(r => state.purchased[r.key] !== undefined))}
          onClear={() => update(s => ({ ...s, purchased: Object.fromEntries(Object.entries(s.purchased).filter(([key]) => !lists.some(l => plan.ids.includes(l.block.id) && l.rows.some(r => r.key === key)))) }))}
          status={carry?.status && <CarryStatusLine status={carry.status} sessionId={sessionId} />} />
        {carry?.from && <CarryHistoryLine from={carry.from} />}
      </div>] : []),
      <div key={block.id} className={`iui-block iui-block-${block.kind}`} data-block-id={block.id} data-flip={`b:${block.id}`} data-plan={block.kind === 'checklist' && plan?.ids.includes(block.id) ? modeOf(block.id) : undefined}>
        {block.title && !OWN_TITLE.has(block.kind) && <h4>{block.title}</h4>}{draw(block)}
      </div>,
    ])}
    {plan && streamed && complete && table?.state !== 'hide' && <PlanReady plan={plan} lists={plan.ids.length} />}
    {!complete && (live ? <Skeleton /> : <div className="iui-status" role="status">{t('iui.incomplete')}</div>)}
    {foot}
    {notice && <div className="iui-notice" role="status"><Check size={14} />{notice}</div>}
  </>
  return <section ref={root} className={readOnlyChecks ? 'intelligent-ui iui10-previous' : 'intelligent-ui'} aria-label={doc.title} data-document-id={doc.id} data-complete={complete} data-streamed={streamed || undefined} data-follow-hold="" data-iui-key={carry?.version ? stateKey : undefined}>
    {sessionId ? <VersionBody version={carry?.version} title={doc.title} sessionId={sessionId}>{body}</VersionBody> : body}
  </section>
}
