/**
 * 问卷里的一道题怎么填。公开的填写页和应用里的问卷编辑页(预览,disabled)共用。
 * ⚠️ 填写页不加载应用,这里只能依赖 i18n 和 shared,不能 import dbStore / propertyTypes。
 *
 * 值是「正在填的样子」:数字题存原文字符串(填到一半的 "1." 也要留得住),交之前用 answerOf 换成答案。
 */
import { useId, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { CellValue } from '@amadeus-shared/db/schema'
import type { FormQuestion } from '@amadeus-shared/db/formView'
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
})

/** 填写时的值 → 交给 checkAnswers 的答案。数字填得不对时原样交出去,由它报「格式不对」。 */
export function answerOf(q: Pick<FormQuestion, 'type'>, raw: CellValue | undefined): CellValue | undefined {
  if (q.type !== 'number' || typeof raw !== 'string') return raw
  const text = raw.normalize('NFKC').trim() // 全角数字也认
  return text === '' ? undefined : Number.isFinite(Number(text)) ? Number(text) : text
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

export function FormControl({ q, value, onChange, disabled, labelId, hintId, bad, nameOf = (o) => o }: {
  q: FormQuestion
  value?: CellValue
  onChange?: (v: CellValue | undefined) => void
  disabled?: boolean
  labelId?: string
  /** 说明或报错那段文字的 id。 */
  hintId?: string
  bad?: boolean
  /** 选项的显示名(插件给的翻译);缺 = 选项原文。 */
  nameOf?: (option: string) => string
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
  const common = { className: 'fq-input', disabled, ...aria }
  if (q.type === 'select' || q.type === 'multiselect') {
    const options = q.options ?? []
    const multi = q.type === 'multiselect', menu = q.layout === 'menu'
    const picked = multi ? (Array.isArray(value) ? value.map(String).filter((x) => options.includes(x)) : []) : text ? [text] : []
    if (menu && !multi) {
      return (
        <select {...common} value={text} data-empty={!text || undefined} onChange={(e) => set(e.target.value || undefined)}>
          <option value="">{t('dbq.pick')}</option>
          {options.map((o) => <option key={o} value={o}>{nameOf(o)}</option>)}
        </select>
      )
    }
    return (
      <div className="fq-tiles" ref={tiles} data-menu={menu || undefined} data-stacked={stacked || undefined} role={multi ? 'group' : 'radiogroup'} {...aria} aria-required={multi ? undefined : q.required}>
        {options.map((o) => {
          const on = picked.includes(o)
          return (
            <label key={o} className="fq-tile" data-on={on || undefined}>
              <input type={multi ? 'checkbox' : 'radio'} name={name} checked={on} disabled={disabled}
                // 单选再点一次就取消:没有「不选」这一项时,点错了也退得回去
                onClick={() => { if (!multi && on) set(undefined) }}
                onChange={() => set(multi ? (on ? picked.filter((x) => x !== o) : [...picked, o]) : o)} />
              <i className="fq-mark" data-multi={multi || undefined} aria-hidden />
              <span>{nameOf(o)}</span>
            </label>
          )
        })}
        {!options.length && <span className="fq-empty">{t('dbq.noOptions')}</span>}
      </div>
    )
  }
  if (q.type === 'checkbox') {
    return (
      <label className="fq-tile fq-check" data-on={value === true || undefined}>
        <input type="checkbox" checked={value === true} disabled={disabled} {...aria} onChange={(e) => set(e.target.checked || undefined)} />
        <i className="fq-mark" data-multi aria-hidden />
        <span>{t('dbq.yes')}</span>
      </label>
    )
  }
  if (q.type === 'text') return <textarea {...common} ref={area} rows={1} value={text} placeholder={t('dbq.text')} onChange={(e) => set(e.target.value || undefined)} />
  if (q.type === 'date') return <input {...common} type="date" value={text} data-empty={!text || undefined} onChange={(e) => set(e.target.value || undefined)} />
  return <input {...common} type={q.type === 'url' ? 'url' : 'text'} inputMode={q.type === 'number' ? 'decimal' : 'url'} value={text}
    placeholder={t(q.type === 'number' ? 'dbq.number' : 'dbq.url')} onChange={(e) => set(e.target.value || undefined)} />
}
