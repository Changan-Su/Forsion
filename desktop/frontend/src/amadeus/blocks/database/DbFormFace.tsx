/** 表格卡停在问卷时的卡身和卡底:里面是完整的问卷(FormBody),先折叠到和别的视图一样高,点开原地长到完整高度。
 *  收起时整份不能点、Tab 也进不去,但一直挂着:填到一半收起,写的字还在。放得下的短问卷没有折叠,直接能填。 */
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { registerMessages, useI18n } from '../../../i18n'
import type { DbCompactSpec } from './DbCompact'
import './dbCard.css'

registerMessages({
  'dbcard.unfold': { zh: '展开全部 {n} 题', en: 'Show all {n} questions' },
  'dbcard.unfold1': { zh: '展开这道题', en: 'Show the whole question' },
  'dbcard.fold': { zh: '收起', en: 'Show less' },
  'dbcard.answers': { zh: '{n} 份回答', en: '{n} answers' },
  'dbcard.answer1': { zh: '1 份回答', en: '1 answer' },
  'dbcard.openForm': { zh: '打开问卷', en: 'Open form' },
})

const scrollerOf = (el: HTMLElement): HTMLElement | null => {
  for (let n = el.parentElement; n; n = n.parentElement) if (/auto|scroll/.test(getComputedStyle(n).overflowY) && n.scrollHeight > n.clientHeight) return n
  return null
}

export function DbFormFace({ spec, questions, answers, children }: { spec: DbCompactSpec; questions: number; answers: number; children: ReactNode }) {
  const { t } = useI18n()
  const { expands, open, onToggle } = spec.form
  const face = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  const [tall, setTall] = useState<boolean | null>(null)
  const using = useRef(false)
  const last = useRef({ tall, open, onToggle })
  last.current = { tall, open, onToggle }
  useLayoutEffect(() => {
    const box = face.current
    const el = inner.current
    if (!box || !el) return
    const read = (): void => {
      if (!el.offsetHeight) return // 所在的面板藏着,量不出来
      const now = el.offsetHeight > Number.parseFloat(getComputedStyle(box).minHeight) + 0.5
      // 短问卷填着填着变长了(冒出一道题、标出没填的):接着填,别当场折起来
      if (now && last.current.tall === false && using.current && !last.current.open) last.current.onToggle(true)
      setTall(now)
    }
    read()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(read)
    ro.observe(el); ro.observe(box)
    return () => ro.disconnect()
  }, [])

  const folded = !expands || (tall !== false && !open)
  const toggle = (): void => {
    if (open) {
      // 收起时按钮跟着往上走,卡头可能还在屏幕上面:先回到卡头,不把人留在后面的内容里
      const card = face.current?.closest<HTMLElement>('.dbc')
      const view = card && scrollerOf(card)
      const above = card && view ? card.getBoundingClientRect().top - view.getBoundingClientRect().top : 0
      if (view && above < 0) view.scrollTop += above - 12
    }
    onToggle(!open)
  }
  const use = (): void => { if (!folded) using.current = true }
  return (
    // data-follow-hold:焦点在卡里时,聊天有新内容也不自己滚到底。tabIndex:点空白处焦点也留在卡里
    <div className="dbc-formbox" data-follow-hold tabIndex={-1} onPointerDownCapture={use} onFocusCapture={use}>
      <div ref={face} className="dbc-form" data-motion="collapse" data-open={!folded} data-view="form" data-fade={(folded && tall !== false) || undefined}
        onClick={folded ? () => { if (expands) toggle(); else spec.onOpen() } : undefined}>
        <div inert={folded}><div ref={inner} className="amx-db dbc-form-in">{children}</div></div>
      </div>
      <div className="dbc-foot">
        {expands && tall && (
          <button type="button" className="dbc-link dbc-fold" data-act="dbcard-fold" aria-expanded={open} onClick={toggle}>
            {open ? <ChevronUp size={13} aria-hidden /> : <ChevronDown size={13} aria-hidden />}
            {open ? t('dbcard.fold') : questions === 1 ? t('dbcard.unfold1') : t('dbcard.unfold', { n: questions })}
          </button>
        )}
        <span className="dbc-sum">{answers === 1 ? t('dbcard.answer1') : t('dbcard.answers', { n: answers })}</span>
        <button type="button" className="dbc-link" data-act="dbcard-open" onClick={() => spec.onOpen()}>{t('dbcard.openForm')}</button>
      </div>
    </div>
  )
}
