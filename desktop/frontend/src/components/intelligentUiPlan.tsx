/**
 * A card that is a plan (#1097 IUI-10, design C): three or more checklists of one sentence per row (a study week, a
 * project in phases). Instead of laying every list out flat, each with its own copy / clear and progress bar, the card
 * gets one plan row (overall count, a thin bar, copy / clear for the whole plan), the first list that still has unticked
 * rows open, and every other list as one row (title + count) that opens in place.
 *
 * Quantity lists (shopping) are never folded: "the first one not done" means nothing for them.
 * Which lists are open is display state, stored with the folds (`expanded`), never sent to the model.
 * The model's document is unchanged: same blocks, same ids, same order.
 */
import { useEffect, useId, useRef, useState } from 'react'
import { Check, ChevronRight, Copy, RotateCcw } from 'lucide-react'
import type { UIBlock } from '../../../../tangu-agent/src/contracts/intelligentUi'
import { registerMessages, useI18n } from '../i18n'
import { formatUIQuantity, uiExpansionKey, type ShoppingRow, type UIUserState } from './intelligentUiState'

registerMessages({
  'iui.plan.done': { zh: '已完成 {done}/{total} · {lists} 天', en: '{done} of {total} done · {lists} days' },
  'iui.plan.allDone': { zh: '全部完成 {done}/{total} · {lists} 天', en: 'All done {done}/{total} · {lists} days' },
  'iui.plan.arriving': { zh: '正在排 · 已到 {lists} 天', en: 'Planning · {lists} days so far' },
  // Lists that are not days (phases, categories): the same line counted in lists.
  'iui.plan.doneLists': { zh: '已完成 {done}/{total} · {lists} 组', en: '{done} of {total} done · {lists} lists' },
  'iui.plan.allDoneLists': { zh: '全部完成 {done}/{total} · {lists} 组', en: 'All done {done}/{total} · {lists} lists' },
  'iui.plan.arrivingLists': { zh: '正在排 · 已到 {lists} 组', en: 'Planning · {lists} lists so far' },
  'iui.plan.copy': { zh: '复制整份计划', en: 'Copy the whole plan' },
  'iui.plan.reset': { zh: '清空整份计划的勾选', en: 'Clear all checks in the plan' },
  'iui.plan.ready': { zh: '计划已更新：{lists} 天，{total} 项', en: 'Plan updated: {lists} days, {total} items' },
  'iui.plan.readyLists': { zh: '计划已更新：{lists} 组，{total} 项', en: 'Plan updated: {lists} lists, {total} items' },
})

/** Below this many lists a card reads fine flat. */
export const PLAN_MIN_LISTS = 3

type ChecklistBlock = Extract<UIBlock, { kind: 'checklist' }>
export type PlanList = { block: ChecklistBlock; rows: ShoppingRow[] }
export type Plan = {
  /** Block ids of the lists in the plan, in document order. */
  ids: string[]
  done: number
  total: number
  /** First list with an unticked row; null when everything is ticked. */
  focus: string | null
  /** Every list is a day (第1天, 明天, Monday, Day 2…): the plan row counts days, otherwise lists. */
  days: boolean
}

/** One sentence per row, the renderer's reading-text test: any row without a quantity, or a long one. */
export const proseRows = (rows: readonly ShoppingRow[]): boolean => rows.some(row => row.amount === undefined || row.label.length > 80)

/** The plan in a card's visible checklists, or null when the card is not one. */
export function planOf(lists: readonly PlanList[]): Plan | null {
  // Only lists without quantities: a shopping list with one unmeasured row ("salt") is still a shopping list.
  const members = lists.filter(l => l.rows.length > 0 && l.rows.every(r => r.amount === undefined))
  if (members.length < PLAN_MIN_LISTS) return null
  let done = 0, total = 0, focus: string | null = null
  for (const l of members) {
    const d = l.rows.filter(r => r.checked).length
    done += d; total += l.rows.length
    if (focus === null && d < l.rows.length) focus = l.block.id
  }
  return { ids: members.map(l => l.block.id), done, total, focus, days: members.every(l => DAY.test(l.block.title || '')) }
}
const DAY = /天|日|星期|周[一二三四五六日天]|\b(day|today|tomorrow|mon|tues?|wed(nes)?|thu(rs)?|fri|sat(ur)?|sun)(day)?\b/i

/** Open/closed of one list row in the plan: kept with the other folds. */
export const planListKey = (blockId: string): string => uiExpansionKey('list', blockId)

/** The whole plan as text, for the clipboard. */
export function planText(lists: readonly PlanList[], plan: Plan): string {
  return lists.filter(l => plan.ids.includes(l.block.id)).map(l => [
    ...(l.block.title ? [l.block.title] : []),
    ...l.rows.map(r => `${r.checked ? '☑' : '☐'} ${r.label}${r.amount === undefined ? '' : ` ${formatUIQuantity(r.amount)} ${r.unit}`}`),
  ].join('\n')).join('\n\n')
}

/**
 * The list that is open as the focus. It follows the ticks, but one beat late: the tick that finishes a list draws
 * first, then the list folds and the next one opens (the demo's 260 ms), so the change is seen, not jumped over.
 * While the document is still arriving it follows at once.
 */
export function usePlanFocus(focus: string | null, immediate: boolean, settle: (apply: () => void, from: string | null) => void): string | null {
  const [shown, setShown] = useState(focus)
  const pending = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => {
    clearTimeout(pending.current)
    if (shown === focus) return
    if (immediate) { setShown(focus); return }
    pending.current = setTimeout(() => settle(() => setShown(focus), shown), 260)
    return () => clearTimeout(pending.current)
  }, [focus, immediate]) // eslint-disable-line react-hooks/exhaustive-deps
  return immediate ? focus : shown
}

/** The plan's top row: overall progress, one copy / clear pair. `status` = one line under it (a follow-up's state). */
export function PlanRow({ plan, lists, arriving, onCopy, onClear, canClear, status }: { plan: Plan; lists: number; arriving: boolean; onCopy: () => void; onClear: () => void; canClear: boolean; status?: React.ReactNode }): React.JSX.Element {
  const { t } = useI18n()
  const all = plan.total > 0 && plan.done === plan.total
  const vars = { done: plan.done, total: plan.total, lists }
  const unit = plan.days ? '' : 'Lists'
  // The progress ("2/27", "2 of 27") stands out; the sentence comes whole from the dictionary (word order differs).
  const emph = (key: string): React.ReactNode => {
    const text = t(key, { done: '\u0001', total: '\u0002', lists }), a = text.indexOf('\u0001'), b = text.indexOf('\u0002')
    if (a < 0 || b < a) return t(key, vars)
    return <>{text.slice(0, a)}<b>{`${plan.done}${text.slice(a + 1, b)}${plan.total}`}</b>{text.slice(b + 1)}</>
  }
  return <>
    <div className="iui-plan-row">
      {/* Not a live region: while the plan arrives it would read out every day; PlanReady says it once when it is complete. */}
      <span className="iui-plan-text">{arriving ? <><span className="proc-dots" aria-hidden="true"><i /><i /><i /></span>{emph(`iui.plan.arriving${unit}`)}</>
        : <>{all && <Check size={13} />}{emph(`iui.plan.${all ? 'allDone' : 'done'}${unit}`)}</>}</span>
      <progress value={plan.done} max={Math.max(1, plan.total)} aria-label={t(`iui.plan.${all ? 'allDone' : 'done'}${unit}`, vars)} />
      <div className="iui-plan-tools">
        <button type="button" aria-label={t('iui.plan.copy')} title={t('iui.plan.copy')} onClick={onCopy}><Copy size={14} /></button>
        <button type="button" aria-label={t('iui.plan.reset')} title={t('iui.plan.reset')} disabled={!canClear} onClick={onClear}><RotateCcw size={14} /></button>
      </div>
    </div>
    {status}
  </>
}

/** Said once when a plan that was seen arriving is complete. */
export function PlanReady({ plan, lists }: { plan: Plan; lists: number }): React.JSX.Element {
  const { t } = useI18n()
  return <span className="iui-sr" role="status">{t(plan.days ? 'iui.plan.ready' : 'iui.plan.readyLists', { lists, total: plan.total })}</span>
}

export type ListMode = 'flat' | 'focus' | 'row'

/**
 * One checklist, in every layout. The nodes keep their places whichever the mode (flat list, the plan's open list, a
 * folded row): a card that turns into a plan while it arrives, or a list that folds after its last tick, keeps its
 * checkbox nodes, focus and reading position (#1090 07a). A folded row keeps its rows mounted, hidden, so it can open
 * by height.
 */
export function Checklist({ block, rows, mode, open, state, update, readOnly, onToggle, onCopy }: {
  block: ChecklistBlock; rows: ShoppingRow[]; mode: ListMode; open: boolean; state: UIUserState; readOnly?: boolean
  update: (fn: (s: UIUserState) => UIUserState) => void; onToggle: () => void; onCopy: (text: string) => void
}): React.JSX.Element {
  const { t } = useI18n()
  const done = rows.filter(r => r.checked).length
  const all = rows.length > 0 && done === rows.length
  const prose = proseRows(rows)
  const count = <span className="iui-count" aria-live="polite">{mode === 'row' && all && <Check size={13} />}{block.title || mode !== 'flat' ? `${done}/${rows.length}` : t('iui.progress', { done, total: rows.length })}</span>
  // Two versions of a plan on one page share block ids; the DOM id must not.
  const bodyId = useId()
  return <div className="iui-checklist" data-mode={mode === 'flat' ? undefined : mode} data-open={mode === 'row' && open ? '' : undefined} data-all={all || undefined}>
    <div className="iui-list-head">{mode === 'row'
      ? <button type="button" className="iui-list-row" aria-expanded={open} aria-controls={bodyId} onClick={onToggle}><ChevronRight size={14} /><span className="iui-list-title">{block.title}</span>{count}</button>
      : <>{block.title && <h4>{block.title}</h4>}{count}</>}
      {mode === 'flat' && <div>
        <button type="button" aria-label={t('iui.copy')} title={t('iui.copy')} onClick={() => onCopy(rows.map(r => `${r.checked ? '☑' : '☐'} ${r.label}${r.amount === undefined ? '' : ` ${formatUIQuantity(r.amount)} ${r.unit}`}`).join('\n'))}><Copy size={14} /></button>
        <button type="button" aria-label={t('iui.reset')} title={t('iui.reset')} disabled={readOnly || !rows.some(r => state.purchased[r.key] !== undefined)} onClick={() => update(s => ({ ...s, purchased: Object.fromEntries(Object.entries(s.purchased).filter(([key]) => !rows.some(r => r.key === key))) }))}><RotateCcw size={14} /></button>
      </div>}
    </div>
    {mode === 'flat' && <progress value={done} max={Math.max(1, rows.length)} aria-label={t('iui.progress', { done, total: rows.length })} />}
    <div className="iui-list-body" id={bodyId} inert={mode === 'row' && !open ? true : undefined}><div>
      <div className={prose ? 'iui-check-rows iui-prose' : 'iui-check-rows'}>{rows.map(row => <label key={row.key} data-checked={row.checked || undefined}>
        <input type="checkbox" disabled={readOnly} checked={row.checked} ref={el => { if (el) el.indeterminate = !!row.shortfall }} onChange={() => update(s => {
          const purchased = { ...s.purchased }
          if (row.checked) delete purchased[row.key]; else purchased[row.key] = row.amount ?? true
          return { ...s, purchased }
        })} />
        <span>{row.label}{row.shortfall !== undefined && <small>{t('iui.remaining', { quantity: `${formatUIQuantity(row.shortfall)} ${row.unit}` })}</small>}</span>
        {row.amount !== undefined && <span className="iui-quantity">{formatUIQuantity(row.amount)} {row.unit}</span>}
      </label>)}</div>
    </div></div>
  </div>
}
