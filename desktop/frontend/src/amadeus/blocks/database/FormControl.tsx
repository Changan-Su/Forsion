/**
 * 问卷里的一道题怎么填。公开的填写页和应用里的问卷编辑页(预览,disabled)共用。
 * ⚠️ 填写页不加载应用,这里只能依赖 i18n 和 shared,不能 import dbStore / propertyTypes。
 *
 * 值是「正在填的样子」:数字题存原文字符串(填到一半的 "1." 也要留得住),交之前用 answerOf 换成答案。
 */
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react'
import type { CellValue } from '@amadeus-shared/db/schema'
import { shownIds, type FormFill, type FormQuestion } from '@amadeus-shared/db/formView'
import { registerMessages, useI18n } from '../../../i18n'
import { tilesFit } from './formTiles'
import './formControl.css'

registerMessages({
  'dbq.text': { zh: '填写文字', en: 'Type your answer' },
  'dbq.number': { zh: '填写数字', en: 'Enter a number' },
  'dbq.url': { zh: '填写网址', en: 'Enter a web address' },
  'dbq.pick': { zh: '请选择', en: 'Choose one' },
  'dbq.yes': { zh: '是', en: 'Yes' },
  'dbq.noOptions': { zh: '还没有选项', en: 'No options yet' },
  'dbq.required': { zh: '必填', en: 'Required' },
  'dbq.fill': { zh: '请补充', en: 'Please specify' },
  'dbq.fillMissing': { zh: '请补充一下', en: 'Please fill this in' },
})

/** 填写时的值 → 交给 checkAnswers 的答案。数字填得不对时原样交出去,由它报「格式不对」。 */
export function answerOf(q: Pick<FormQuestion, 'type'>, raw: CellValue | undefined): CellValue | undefined {
  if (q.type !== 'number' || typeof raw !== 'string') return raw
  const text = raw.normalize('NFKC').trim() // 全角数字也认
  return text === '' ? undefined : Number.isFinite(Number(text)) ? Number(text) : text
}

/** 选中了的选项后面要填的那几格。 */
export const openFills = (q: Pick<FormQuestion, 'fill'>, value: unknown): FormFill[] =>
  (q.fill ?? []).filter((f) => (Array.isArray(value) ? value.includes(f.option) : value === f.option))
/** 整张问卷交出去的答案:只带出现着的题,和其中选中的选项后面填的字。asked = 这几格的编号,没填的也算。 */
export function answersOf(questions: FormQuestion[], raw: Record<string, CellValue | null | undefined>): { asked: string[]; answers: Record<string, CellValue> } {
  const shown = shownIds(questions, raw), asked: string[] = [], answers: Record<string, CellValue> = {}
  const take = (q: Pick<FormQuestion, 'id' | 'type'>): void => {
    asked.push(q.id)
    const v = answerOf(q, raw[q.id] ?? undefined)
    if (v !== undefined) answers[q.id] = v
  }
  for (const q of questions) {
    if (!shown.has(q.id)) continue
    take(q)
    for (const f of openFills(q, raw[q.id])) take({ id: f.id, type: 'text' })
  }
  return { asked, answers }
}

/** 输入框随内容长高。认得 field-sizing 的浏览器由样式管。 */
export function useAutoHeight(ref: RefObject<HTMLTextAreaElement | null>, text: string): void {
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || CSS.supports?.('field-sizing', 'content')) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [ref, text])
}

let ruler: CanvasRenderingContext2D | null | undefined
/** 平铺的选项要不要整题竖着排。ref = 和选项等宽的那一层;宽度、字号变了重新量。 */
export function useStacked(ref: RefObject<HTMLElement | null>, options: string[], tiles: boolean): boolean {
  const [stacked, setStacked] = useState(false)
  const key = tiles ? options.join('\n') : null
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || key === null) { setStacked(false); return }
    let live = true
    const measure = (): void => {
      if (!live) return
      ruler ??= document.createElement('canvas').getContext('2d')
      if (!ruler) return
      ruler.font = getComputedStyle(el.querySelector('.fq-tile') ?? el).font
      setStacked(!tilesFit(key.split('\n').map((o) => ruler!.measureText(o).width), el.clientWidth))
    }
    measure()
    void document.fonts?.ready.then(measure)
    const seen = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    seen?.observe(el)
    return () => { live = false; seen?.disconnect() }
  }, [ref, key])
  return stacked
}

export function FormControl({ q, value, onChange, disabled, readOnly, labelId, hintId, bad, nameOf = (o) => o, fills, onFill, badFills }: {
  q: FormQuestion
  value?: CellValue
  onChange?: (v: CellValue | undefined) => void
  disabled?: boolean
  /** 只给人看:文字能选中复制,不能改,没写的补充不留空框。 */
  readOnly?: boolean
  labelId?: string
  /** 说明或报错那段文字的 id。 */
  hintId?: string
  bad?: boolean
  /** 选项的显示名(插件给的翻译);缺 = 选项原文。 */
  nameOf?: (option: string) => string
  /** 选中后填的字,按填空的编号。没选中的也留在这里,改选回来还看得到。 */
  fills?: Record<string, CellValue | null | undefined>
  onFill?: (id: string, v: string | undefined) => void
  /** 哪几格填空要看一下。 */
  badFills?: Record<string, unknown>
}) {
  const { t } = useI18n()
  const name = useId()
  const set = (v: CellValue | undefined): void => onChange?.(v)
  const text = typeof value === 'string' || typeof value === 'number' ? String(value) : ''
  const area = useRef<HTMLTextAreaElement>(null)
  useAutoHeight(area, text)
  const tiles = useRef<HTMLDivElement>(null)
  const stacked = useStacked(tiles, (q.options ?? []).map(nameOf), (q.type === 'select' || q.type === 'multiselect') && q.layout !== 'menu')
  const aria = { 'aria-labelledby': labelId, 'aria-describedby': hintId, 'aria-invalid': bad || undefined, 'aria-required': q.required }
  const common = { className: 'fq-input', disabled, ...aria }, still = disabled || readOnly, hint = (key: string) => (readOnly ? undefined : t(key))
  // 刚选中的那一项:填空框出现时光标直接进去。用方向键挑选项时只是路过,不抢焦点
  const [just, setJust] = useState('')
  const byArrow = useRef(false)
  const box = useRef<HTMLInputElement | null>(null)
  useLayoutEffect(() => { if (just && !byArrow.current) box.current?.focus({ preventScroll: true }) }, [just])
  const how = { onKeyDown: (e: ReactKeyboardEvent) => { byArrow.current = e.key.startsWith('Arrow') }, onPointerDown: () => { byArrow.current = false } }
  const open = openFills(q, value).filter((f) => !readOnly || fills?.[f.id])
  const fillBox = (f: FormFill) => {
    const now = fills?.[f.id]
    return (
      <input key={f.id} className="fq-input fq-fill" data-fill={f.id} type="text" value={typeof now === 'string' ? now : ''} disabled={disabled} readOnly={readOnly} placeholder={hint('dbq.fill')} aria-label={`${nameOf(f.option)} · ${t('dbq.fill')}`}
        aria-required={f.required || undefined} aria-invalid={!!badFills?.[f.id] || undefined} aria-describedby={badFills?.[f.id] ? hintId : undefined}
        data-motion={just === f.option ? 'enter' : undefined} ref={just === f.option ? box : undefined}
        onChange={(e) => onFill?.(f.id, e.target.value || undefined)} />
    )
  }
  if (q.type === 'select' || q.type === 'multiselect') {
    const options = q.options ?? []
    const multi = q.type === 'multiselect', menu = q.layout === 'menu'
    const picked = multi ? (Array.isArray(value) ? value.map(String).filter((x) => options.includes(x)) : []) : text ? [text] : []
    if (menu && !multi) {
      return (
        <div className="fq-menu">
          <select {...common} {...how} disabled={still} value={text} data-empty={!text || undefined} onChange={(e) => { setJust(e.target.value); set(e.target.value || undefined) }}>
            <option value="">{t('dbq.pick')}</option>
            {options.map((o) => <option key={o} value={o}>{nameOf(o)}</option>)}
          </select>
          {open.map(fillBox)}
        </div>
      )
    }
    return (
      <div className="fq-tiles" ref={tiles} data-menu={menu || undefined} data-stacked={stacked || undefined} role={multi ? 'group' : 'radiogroup'} {...how} {...aria} aria-required={multi ? undefined : q.required}>
        {options.map((o) => {
          const on = picked.includes(o), fill = open.find((f) => f.option === o)
          // 带填空的不用 label 包:点填空框会变成又点了一次这个选项
          const Tile = q.fill?.some((f) => f.option === o) ? 'div' : 'label'
          return (
            <Tile key={o} className="fq-tile" data-on={on || undefined} data-fill={fill ? '' : undefined}>
              <input type={multi ? 'checkbox' : 'radio'} name={name} checked={on} disabled={still} aria-label={Tile === 'div' ? nameOf(o) : undefined}
                // 单选再点一次就取消:没有「不选」这一项时,点错了也退得回去
                onClick={() => { if (!multi && on) { setJust(''); set(undefined) } }}
                onChange={() => { setJust(on ? '' : o); set(multi ? (on ? picked.filter((x) => x !== o) : [...picked, o]) : o) }} />
              <i className="fq-mark" data-multi={multi || undefined} aria-hidden />
              <span>{nameOf(o)}</span>
              {fill && <div className="fq-fillwrap">{fillBox(fill)}</div>}
            </Tile>
          )
        })}
        {!options.length && <span className="fq-empty">{t('dbq.noOptions')}</span>}
      </div>
    )
  }
  if (q.type === 'checkbox') {
    return (
      <label className="fq-tile fq-check" data-on={value === true || undefined}>
        <input type="checkbox" checked={value === true} disabled={still} {...aria} onChange={(e) => set(e.target.checked || undefined)} />
        <i className="fq-mark" data-multi aria-hidden />
        <span>{t('dbq.yes')}</span>
      </label>
    )
  }
  if (q.type === 'text') return <textarea {...common} ref={area} rows={1} readOnly={readOnly} value={text} placeholder={hint('dbq.text')} onChange={(e) => set(e.target.value || undefined)} />
  if (q.type === 'date') return <input {...common} readOnly={readOnly} type="date" value={text} data-empty={!text || undefined} onChange={(e) => set(e.target.value || undefined)} />
  return <input {...common} type={q.type === 'url' ? 'url' : 'text'} inputMode={q.type === 'number' ? 'decimal' : 'url'} value={text}
    readOnly={readOnly} placeholder={hint(q.type === 'number' ? 'dbq.number' : 'dbq.url')} onChange={(e) => set(e.target.value || undefined)} />
}
