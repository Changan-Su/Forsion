/**
 * 编号行(审批与选择卡观感 A,12-19):审批、提问、计划拍板、任务卡共用的那排选项 —— 每行一个编号格,点一行就生效,数字键直达。
 * 没有实心键、没有红键;拒绝也是普通一行。最后一行可以是输入行(提问的自由回答、计划的「打回」),回车发出。
 *
 * 键盘(焦点在这排行里才收,不从输入框抢):1–9 直接选(输入行 = 跳进去、那个数字不打进去);↑↓ 移动焦点;回车只对有焦点的行生效
 * (不预选:卡刚出现时没有任何一行带焦点);Esc = 先放着(卡片堆里翻到下一张,不等于拒绝)。输入法组合中、带修饰键时不收。
 *
 * 卡片堆(ApprovalTray)经 ChoiceDeck 下发「冷却中 / 已送出 / 选了哪行」:冷却和已送出时点击、数字键、回车一律不生效 ——
 * CSS 的 pointer-events 只挡鼠标,键盘也得挡(换卡冷却,连按两下不能把没看过的下一张也答了)。卡片堆外(收件箱、流里)缺省可点。
 * 任务卡用同一套键盘和冷却规则,画成一排按钮(variant="bar"):第一项 = 实心、排在最右、数字键 1,往左依次 2、3;数字只在悬停提示里写。
 *
 * 动效(12-19 用户定):焦点淡底是一块垫板滑过去(位置 + 高度 150ms --ease-surface,第一次出现原地淡入);选中那行留下,其余退到 .4。
 */
import React, { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CornerDownLeft } from 'lucide-react'
import { registerMessages, useI18n } from '../i18n'
import './choiceRows.css'

registerMessages({
  'choice.keys.pick': { zh: '{range} 直接选', en: 'Press {range}' },
  'choice.keys.move': { zh: '移动', en: 'to move' },
  'choice.keys.confirm': { zh: '确认', en: 'to confirm' },
  'choice.send': { zh: '发送', en: 'Send' },
  'choice.keys.later': { zh: '先放着', en: 'Later' },
  'choice.keyTip': { zh: '{label} · 按 {n}', en: '{label} · press {n}' },
})

export interface Choice {
  /** 稳定的 id:选中记录、测试钩子(data-choice)都认它。 */
  id: string
  label?: React.ReactNode
  /** 行后的灰字说明(meta 字号)。 */
  hint?: React.ReactNode
  title?: string
  /** variant="bar":实心的那一颗(一排里只有一颗)。 */
  primary?: boolean
  onPick?: () => void
  /** 不编号、数字键也选不到它(只能点,或方向键 + 回车)。带这个标记的行排在最后。 */
  noKey?: boolean
  /** 输入行:占位 + 回车发出(空的不发)。给了 text + onText = 字由外面存着(卡片重新挂载也不丢),不给就存在这排行里。 */
  input?: { placeholder: string; onSubmit: (text: string) => void; text?: string; onText?: (text: string) => void }
  /** 额外的 data-* 钩子(e2e / 单测认的老属性)。 */
  attrs?: Record<string, string | undefined>
}

/** 卡片堆下发的状态;卡片堆外缺省:可点、没送出、没有「先放着」。 */
export interface ChoiceDeckState {
  inDeck: boolean
  /** 换卡冷却结束 */
  armed: boolean
  /** 这一项已送出、等回执 */
  busy: boolean
  /** 已送出那一项选的是哪行(锁在托盘层,重挂不丢;没送达解锁时清掉) */
  chosen?: string
  onChosen?: (id: string) => void
  /** Esc = 先放着 */
  onLater?: () => void
  /** 顶行翻页旁边的空位:任务卡把 ✕(忽略)画进来。 */
  corner?: HTMLElement | null
}
const DEFAULT_DECK: ChoiceDeckState = { inDeck: false, armed: true, busy: false }
export const ChoiceDeck = createContext<ChoiceDeckState>(DEFAULT_DECK)

/** 键位提示:'always' 常显(提问 / 计划);'keyboard' 键盘进过一次后才显示(审批 / 任务卡,卡更矮);触屏一律不显示(CSS)。 */
type KeysHint = 'always' | 'keyboard' | 'never'

export function ChoiceRows({ choices, variant = 'rows', onPoint, keys = 'keyboard', busy: busyProp = false, autoFocus = false, className, ...rest }: {
  choices: Choice[]
  /** bar = 一排按钮:第一项在最右,数字只写在悬停提示里。键盘、冷却、防双击与编号行同一份。 */
  variant?: 'rows' | 'bar'
  /** 鼠标停在 / 焦点落在哪一项上(离开 = null)。 */
  onPoint?: (id: string | null) => void
  keys?: KeysHint
  /** 卡自己的「送出中」(任务卡、Muse 审批不走托盘的 submit) */
  busy?: boolean
  /** 出现时把键盘交给这排行(只聚焦容器,不高亮任何行);只在键盘空闲时 */
  autoFocus?: boolean
  className?: string
} & Record<`data-${string}`, string | undefined>) {
  const { t } = useI18n()
  const deck = useContext(ChoiceDeck)
  const busy = busyProp || deck.busy
  const locked = busy || !deck.armed
  const [focus, setFocus] = useState(-1)
  const [kb, setKb] = useState(false)
  const [localChosen, setLocalChosen] = useState<string | undefined>()
  const [texts, setTexts] = useState<Record<string, string>>({})
  const root = useRef<HTMLDivElement>(null)
  const plate = useRef<HTMLSpanElement>(null)
  const chosen = busy ? (deck.inDeck ? deck.chosen ?? localChosen : localChosen) : undefined

  useEffect(() => {
    if (autoFocus && keyboardIdle()) root.current?.focus({ preventScroll: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const rowEl = (i: number): HTMLElement | null => root.current?.querySelector<HTMLElement>(`:scope > .cr-rows > [data-cr-i="${i}"]`) ?? null
  const focusRow = (i: number): void => {
    const el = rowEl(i)
    if (!el) return
    const target = el.querySelector('input') ?? el
    target.focus({ preventScroll: false })
  }

  // 焦点垫板:跟着有焦点的行走;第一次出现原地淡入(no-move),之后位置和高度一起补间(--ease-surface,CSS)
  const shownFocus = useRef(-1)
  useLayoutEffect(() => {
    const p = plate.current
    if (!p) return
    const target = chosen !== undefined ? choices.findIndex((c) => c.id === chosen) : focus
    const el = target >= 0 ? rowEl(target) : null
    if (!el) { p.style.opacity = '0'; shownFocus.current = -1; return }
    const first = shownFocus.current < 0
    p.classList.toggle('no-move', first)
    if (first) void p.offsetWidth
    p.style.translate = `0 ${el.offsetTop}px`
    p.style.height = `${el.offsetHeight}px`
    p.style.opacity = '1'
    shownFocus.current = target
  })

  const pick = (c: Choice, i: number): void => {
    if (locked) return
    if (c.input) {
      const text = (c.input.text ?? texts[c.id] ?? '').trim()
      if (!text) { focusRow(i); return }
      setLocalChosen(c.id); deck.onChosen?.(c.id)
      c.input.onSubmit(text)
      return
    }
    setLocalChosen(c.id); deck.onChosen?.(c.id)
    c.onPick?.()
  }

  const onKey = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.nativeEvent.isComposing) return
    const target = e.target as HTMLElement
    const bar = variant === 'bar'
    const inInput = target.tagName === 'INPUT'
    // 一次决定一次新按键:按住不放的重复(答完 A,B 冷却一过下一个重复事件就把 B 也答了)和带修饰键的回车 / 空格 / 数字
    // 一律不算;焦点在按钮上时连浏览器自带的回车 / 空格激活一起取消(鼠标点击和读屏的激活不受影响)(Codex 12-19)
    const activating = e.key === 'Enter' || e.key === ' ' || /^[1-9]$/.test(e.key)
    if (activating && (e.repeat || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey)) {
      if (!inInput && (e.key === 'Enter' || e.key === ' ')) e.preventDefault()
      return
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return
    if (!inInput && locked && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); return }
    const n = choices.length
    const keyed = choices.filter((c) => !c.noKey).length
    if (inInput) {
      const i = Number(target.closest<HTMLElement>('[data-cr-i]')?.dataset.crI ?? -1)
      if (e.key === 'Enter') { e.preventDefault(); if (i >= 0) pick(choices[i], i); return }
      if (e.key === 'Escape') { e.preventDefault(); (target as HTMLInputElement).blur(); root.current?.focus({ preventScroll: true }); setFocus(i); return }
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); setKb(true); focusRow(Math.max(0, Math.min(n - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))) }
      return
    }
    if (/^[1-9]$/.test(e.key) && Number(e.key) <= keyed) {
      e.preventDefault(); setKb(true)
      const i = Number(e.key) - 1
      if (choices[i].input) { focusRow(i); return }
      focusRow(i)
      pick(choices[i], i)
      return
    }
    // 一排按钮从右往左排:← 往后、→ 往前
    const step = e.key === 'ArrowDown' || (bar && e.key === 'ArrowLeft') ? 1 : e.key === 'ArrowUp' || (bar && e.key === 'ArrowRight') ? -1 : 0
    if (step) {
      e.preventDefault(); setKb(true)
      const next = focus < 0 ? (step > 0 ? 0 : n - 1) : Math.max(0, Math.min(n - 1, focus + step))
      focusRow(next)
      return
    }
    if (e.key === 'Escape' && deck.onLater) { e.preventDefault(); deck.onLater(); return }
    // 在行上直接打字 = 跳进输入行(这个字由浏览器落进去:焦点在 keydown 里挪过去)
    const free = choices.findIndex((c) => c.input)
    if (free >= 0 && e.key.length === 1 && e.key !== ' ') { setKb(true); focusRow(free) }
  }

  const n = choices.filter((c) => !c.noKey).length
  const showKeys = variant === 'rows' && n > 0 && (keys === 'always' || (keys === 'keyboard' && kb))
  const [pickA, pickB] = t('choice.keys.pick', { range: '\u0000' }).split('\u0000')
  return (
    <div
      ref={root}
      className={`cr${variant === 'bar' ? ' cr--bar' : ''}${locked ? ' is-locked' : ''}${chosen !== undefined ? ' is-chosen-any' : ''}${className ? ` ${className}` : ''}`}
      tabIndex={-1}
      onKeyDown={onKey}
      onFocus={(e) => { const i = (e.target as HTMLElement).closest<HTMLElement>('[data-cr-i]')?.dataset.crI; if (i !== undefined) { setFocus(Number(i)); onPoint?.(choices[Number(i)]?.id ?? null) } }}
      onBlur={(e) => { if (!root.current?.contains(e.relatedTarget as Node | null)) { setFocus(-1); onPoint?.(null) } }}
      {...rest}
    >
      <div className="cr-rows">
        {variant === 'rows' && <span ref={plate} className="cr-plate" aria-hidden="true" />}
        {choices.map((c, i) => {
          const cls = `cr-row${i === focus ? ' is-focus' : ''}${c.id === chosen ? ' is-chosen' : ''}`
          const kbd = i < 9 && !c.noKey ? <kbd className="cr-kbd">{i + 1}</kbd> : <span className="cr-kbd cr-kbd-none" />
          if (c.input) {
            const input = c.input
            const text = input.text ?? texts[c.id] ?? ''
            return (
              <div key={c.id} className={`${cls} cr-free${text.trim() ? ' has-text' : ''}`} data-cr-i={i} data-choice={c.id} {...c.attrs} onClick={(e) => { if ((e.target as HTMLElement).tagName !== 'INPUT') focusRow(i) }}>
                {kbd}
                <input
                  type="text" value={text} placeholder={c.input.placeholder} disabled={busy} aria-label={c.input.placeholder}
                  onChange={(e) => { if (input.onText) input.onText(e.target.value); else setTexts((p) => ({ ...p, [c.id]: e.target.value })) }}
                />
                <button type="button" className="cr-go" aria-label={t('choice.send')} title={t('choice.send')} disabled={busy} onClick={(e) => { e.stopPropagation(); pick(c, i) }}><CornerDownLeft size={14} aria-hidden="true" /></button>
              </div>
            )
          }
          if (variant === 'bar') {
            const label = c.title || (typeof c.label === 'string' ? c.label : '')
            return (
              <button
                key={c.id} type="button" className={`${cls}${c.primary ? ' is-primary' : ''}`} data-cr-i={i} data-choice={c.id}
                title={t('choice.keyTip', { label, n: i + 1 })} aria-keyshortcuts={String(i + 1)} aria-disabled={locked || undefined}
                onClick={() => pick(c, i)} onMouseEnter={() => onPoint?.(c.id)} onMouseLeave={() => onPoint?.(null)} {...c.attrs}
              ><span className="cr-label">{c.label}</span></button>
            )
          }
          return (
            <button
              key={c.id} type="button" className={cls} data-cr-i={i} data-choice={c.id} title={c.title} aria-disabled={locked || undefined}
              onClick={() => pick(c, i)} {...c.attrs}
            >
              {kbd}
              <span className="cr-label">{c.label}</span>
              {c.hint ? <span className="cr-hint">{c.hint}</span> : null}
            </button>
          )
        })}
      </div>
      {showKeys && (
        <div className="cr-keys" aria-hidden="true">
          <span>{pickA}<kbd>1</kbd>{n > 1 && <>–<kbd>{Math.min(n, 9)}</kbd></>}{pickB}</span>
          <span><kbd>↑</kbd><kbd>↓</kbd>{t('choice.keys.move')} · <kbd>↵</kbd>{t('choice.keys.confirm')}</span>
          {deck.onLater && <span className="cr-keys-later"><kbd>Esc</kbd>{t('choice.keys.later')}</span>}
        </div>
      )}
    </div>
  )
}

/** 出现时输入框空着(或焦点不在任何输入上)才把键盘交给卡;手机(没有悬停 = 触屏)不抢。 */
export function keyboardIdle(): boolean {
  if (typeof window.matchMedia === 'function' && window.matchMedia('(hover: none)').matches) return false
  const a = document.activeElement
  return !a || a === document.body || (a instanceof HTMLTextAreaElement && a.classList.contains('t2c-ta') && !a.value.trim())
}

/** 卡顶那一行:「事由 · 为什么问你」。卡片堆里由托盘画(右边还有翻页),卡片堆外由卡自己画。 */
export function CardTop({ kind, why, whyAttrs, children }: {
  kind: React.ReactNode
  why?: React.ReactNode
  /** why 那半句上的钩子(data-approval-site 等老属性跟着它走) */
  whyAttrs?: Record<string, string | undefined>
  children?: React.ReactNode
}) {
  return (
    <div className="cr-top">
      <span className="cr-top-kind">{kind}</span>
      {why ? <><span className="cr-top-dot">·</span><span {...whyAttrs} className={`cr-top-why${whyAttrs?.className ? ` ${whyAttrs.className}` : ''}`}>{why}</span></> : null}
      {children}
    </div>
  )
}
