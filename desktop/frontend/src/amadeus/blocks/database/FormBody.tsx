/**
 * 表单视图体(view.type='form'):字段纵排,填一份本地草稿,提交 = **一次** addRow(draft)
 * (整行一个 mutate / 一次落盘 / 引擎一次 row_added;绝不 addRow 后逐 setCell)。
 *
 * 单元格复用表格同款 <Cell>(照 RowEditor 那条路,不造第三个分发点)—— Cell / OptionsPop / CellEnv
 * 都是 DatabaseEmbed 的模块私有,这里经 renderCell / renderOptions 回调拿到,别反向 import 成环。
 * 字段集 / 必填 / 清洗的规则全在 formLogic.ts(纯逻辑,有单测)。
 */
import { Fragment, useEffect, useId, useRef, useState, type FocusEvent, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import type { CellValue, DbColumn, DbFile, DbRow, DbView } from '@amadeus-shared/db/schema'
import { coerceForDisplay } from '@amadeus-shared/db/coerce'
import { formColumns, formLabel, questionOf } from '@amadeus-shared/db/formView'
import { AnimatedCollapse } from '../../../components/AnimatedUI'
import { FormControl, openFills } from './FormControl'
import { currentDraft, formDefaults, formFields, onScreen, readyRow } from './formLogic'
import { resolveBaseType } from './propertyTypes'
import { registerMessages, useI18n } from '../../../i18n'
import './formBody.css'

registerMessages({
  'dbform.noFields': { zh: '没有可填写的字段（计算列与自动编号/创建时间不进表单）。', en: 'No fillable fields — formula, auto-number and created-time columns never appear in a form.' },
  'dbform.required': { zh: '必填', en: 'Required' },
  'dbform.submit': { zh: '提交', en: 'Submit' },
  'dbform.notSaved': { zh: '没有交成，填的内容还在，请再试一次', en: "Not submitted. Your answers are still here, so you can try again" },
  'dbform.done': { zh: '已提交 {n} 条', en: '{n} submitted' },
  'dbform.defaultUnsupported': { zh: '不支持', en: 'Not supported' },
  'dbform.defaultChecked': { zh: '默认勾选', en: 'Checked by default' },
  'dbform.defaultValue': { zh: '无', en: 'None' },
  'dbform.default': { zh: '默认值', en: 'Default value' },
  'dbform.defaultNoOptions': { zh: '还没有选项', en: 'No options yet' },
  'dbform.defaultNone': { zh: '无', en: 'None' },
})

export type FormSetCell = (rowId: string, colId: string, v: CellValue | undefined) => void
/** 草稿行的 id(Cell 的 setCell 契约带 rowId;草稿只有这一行,值不落盘)。 */
export const FORM_DRAFT_ROW_ID = '__form_draft'

/** 填到一半的内容放在外面:这份问卷卸载了再挂上来,写的字还在。 */
export interface FormMemo { get(): Record<string, CellValue> | undefined; set(v: Record<string, CellValue> | undefined): void }

export function FormBody({ db, view, renderCell, renderOptions, colIcon, onSubmit, onGoTable, ownTitle, memo }: {
  db: DbFile
  view: DbView
  /** 渲染一格(DatabaseEmbed 里包一层 <Cell>)。 */
  renderCell: (row: DbRow, col: DbColumn, setCell: FormSetCell, openOptions: (e: ReactMouseEvent) => void) => ReactNode
  /** select/多选的选项弹层(DatabaseEmbed 里包一层 <OptionsPop>)。 */
  renderOptions: (p: { col: DbColumn; row: DbRow; x: number; y: number; anchorTop?: number; setCell: FormSetCell; onClose: () => void }) => ReactNode
  colIcon: (type: string) => ReactNode
  /** 提交:调用方就是 addRow(draft),盖章在它里面压最后。回一个 Promise = 等写成了才清空,false = 没写成,填的字留着。 */
  onSubmit: (draft: Record<string, CellValue>) => void | Promise<boolean>
  /** after='table' 时跳到本库第一个表格视图。 */
  onGoTable: () => void
  /** 只写问卷自己起的标题;没起就不写,不拿视图名顶上。 */
  ownTitle?: boolean
  memo?: FormMemo
}) {
  const { t } = useI18n()
  const columns = formColumns(db), fields = formFields(columns, view)
  const cfg = view.form ?? {}
  /** 一份空白的问卷。默认值照对外那份的口径:换过题型、对不上的不带。 */
  const blank = (): Record<string, CellValue> => {
    const all = formDefaults(view, fields)
    for (const c of fields) { const q = questionOf(view, c); if (q && q.value === undefined) delete all[c.id] }
    return all
  }
  const [typed, setDraft] = useState<Record<string, CellValue>>(() => memo?.get() ?? blank())
  const touched = useRef(!!memo?.get())
  useEffect(() => { memo?.set(touched.current ? typed : undefined) }, [typed]) // eslint-disable-line react-hooks/exhaustive-deps -- 只在填的内容变了时记
  const draft = currentDraft(fields, typed) // 屏幕上、条件里和交上去的,都按题目现在的选项算
  const [errs, setErrs] = useState<Set<string>>(new Set())
  const [done, setDone] = useState(0) // 本次挂载已提交条数(留在表单时给个回执)
  const [opt, setOpt] = useState<{ colId: string; x: number; y: number; anchorTop: number } | null>(null)
  const uid = useId()
  const row: DbRow = { id: FORM_DRAFT_ROW_ID, cells: draft }
  const optCol = opt ? fields.find((c) => c.id === opt.colId) : undefined

  // Cell 清空一格给的是 undefined:必须 delete 键,存成 { k: undefined } 会让写盘校验静默拒掉整行。
  const setCell: FormSetCell = (_rowId, colId, v) => {
    touched.current = true
    setDraft((d) => {
      const n = { ...d }
      if (v === undefined) delete n[colId]
      else n[colId] = v
      return n
    })
    if (errs.has(colId)) setErrs((e) => { const n = new Set(e); n.delete(colId); return n })
  }
  const [sending, setSending] = useState(false)
  const [failed, setFailed] = useState(false)
  const submit = (): void => {
    if (sending) return
    const { missing, cells } = readyRow(db, view, draft)
    if (missing.length) { setErrs(new Set(missing)); return }
    const wait = onSubmit(cells)
    if (!wait) { finish(); return }
    setSending(true)
    setFailed(false)
    void wait.catch((e: unknown) => { console.error('[database] submitting the form failed', e); return false }).then((ok) => { setSending(false); if (ok) finish(); else setFailed(true) })
  }
  const finish = (): void => {
    // 先清草稿再跳:库里没有表格视图时 onGoTable 是空操作,表单仍挂着,留着刚提交的值 = 再点一下就重复建行
    touched.current = false
    memo?.set(undefined) // 等写成的时候可能已经切走了,那边的 effect 不会再跑
    setDraft(blank())
    setErrs(new Set())
    setDone((n) => n + 1)
    if (cfg.after === 'table') onGoTable()
  }

  if (!fields.length) return <div className="amx-db-state">{t('dbform.noFields')}</div>
  const required = new Set(cfg.required ?? [])
  const shown = new Set(onScreen(db, view, draft).fields)
  return (
    <div className="amx-db-form" data-view={view.id}>
      {(cfg.title?.trim() || !ownTitle) && <div className="amx-db-form-title">{cfg.title?.trim() || view.name}</div>}
      {cfg.intro?.trim() && <div className="amx-db-form-intro">{cfg.intro.trim()}</div>}
      <div className="amx-db-form-fields" inert={sending}>{fields.map((col) => {
        const bad = errs.has(col.id)
        // 单选、多选只能从已有的选项里挑:表格的选项弹层能新建,填一份问卷不该改到这一列的选项
        const q = col.type === 'select' || col.type === 'multiselect' ? questionOf(view, col, columns) : null
        const short = q ? openFills(q, draft[col.id]).filter((f) => errs.has(f.id)) : []
        const field = (
          <div className="amx-db-form-field" data-col={col.id} data-required={required.has(col.id) || undefined} data-err={bad || undefined}>
            <span className="amx-db-form-label" id={`${uid}-${col.id}`}>
              <span className="amx-db-th-icon" aria-hidden>{colIcon(col.type)}</span>
              {formLabel(view, col)}
              {required.has(col.id) && <span className="amx-db-form-req" aria-label={t('dbform.required')}>*</span>}
            </span>
            {cfg.desc?.[col.id] && <span className="amx-db-form-desc">{cfg.desc[col.id]}</span>}
            {q ? <FormControl q={q} value={draft[col.id]} bad={bad} labelId={`${uid}-${col.id}`} nameOf={(o) => col.optionLabels?.[o] ?? o} onChange={(v) => setCell(row.id, col.id, v)}
              fills={draft} onFill={(id, v) => setCell(row.id, id, v)} badFills={Object.fromEntries(short.map((f) => [f.id, true]))} hintId={bad || short.length ? `${uid}-${col.id}-bad` : undefined} /> : <div className="amx-db-form-cell">
              {renderCell(row, col, setCell, (e) => {
                const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
                setOpt({ colId: col.id, x: r.left, y: r.bottom + 4, anchorTop: r.top - 4 }) // 落位交给 PopShell 里的 OverlayAt:量真实尺寸,下方放不下翻到格子上方(上下都留 4px)
              })}
            </div>}
            {(bad || short.length > 0) && <span className="amx-db-form-err" id={`${uid}-${col.id}-bad`}>{t(bad ? 'dbform.required' : 'dbq.fillMissing')}</span>}
          </div>
        )
        return cfg.when?.[col.id] ? <AnimatedCollapse key={col.id} open={shown.has(col)}>{field}</AnimatedCollapse> : <Fragment key={col.id}>{field}</Fragment>
      })}</div>
      <div className="amx-db-form-foot">
        <button className="amx-db-newbtn amx-db-form-submit" aria-disabled={sending || undefined} onClick={submit}>{cfg.submitText?.trim() || t('dbform.submit')}</button>
        {failed && <span className="amx-db-form-err" role="alert">{t('dbform.notSaved')}</span>}
        {done > 0 && !failed && <span className="amx-db-form-done">{t('dbform.done', { n: done })}</span>}
      </div>
      {opt && optCol && renderOptions({ col: optCol, row, x: opt.x, y: opt.y, anchorTop: opt.anchorTop, setCell, onClose: () => setOpt(null) })}
    </div>
  )
}

/** 一道题的「默认值」:按列基类给最朴素的控件(勾选/数字/日期/单选/文本;多选从选项里点)。
 *  值语义与 coerceForDisplay 同款。关联表/附件列不给默认值(picker 太重,表单里现选)。
 *  ⚠️ 换过题型以后存着的默认值可能显示不出来(数字题存着「30 分钟」):框里的字没动过就不写,不能因为点一下就清掉。 */
export function FormDefaultInput({ col, value, onChange }: { col: DbColumn; value: CellValue | undefined; onChange: (v: CellValue | undefined) => void }) {
  const { t } = useI18n()
  const base = resolveBaseType(col.type)
  const blurEnter = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    const at = e.currentTarget
    if (e.key === 'Enter') at.blur()
    if (e.key === 'Escape') { e.preventDefault(); at.value = at.defaultValue; at.closest<HTMLElement>('.amx-fe-q')?.focus({ preventScroll: true }); at.blur() }
  }
  /** defaultValue = 打开时框里的字。 */
  const save = (parse: (text: string) => CellValue | undefined) => (e: FocusEvent<HTMLInputElement>): void => { if (e.target.value !== e.target.defaultValue) onChange(parse(e.target.value)) }
  if (col.type === 'rowlink' || col.type === 'file') return <span className="amx-db-blank amx-db-formcfg-na">{t('dbform.defaultUnsupported')}</span>
  const k = JSON.stringify(value ?? null) // 外部值变了(切视图 / 别处改)重置非受控输入
  const shown = coerceForDisplay(value, base)
  switch (base) {
    case 'checkbox':
      return <label className="amx-db-formcfg-chk"><input type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked ? true : undefined)} /> {t('dbform.defaultChecked')}</label>
    case 'number':
      return <input key={k} type="number" className="amx-db-pop-input" aria-label={t('dbform.default')} placeholder={t('dbform.defaultValue')} defaultValue={typeof value === 'number' ? value : ''} onKeyDown={blurEnter}
        onBlur={save((s) => { const n = Number.parseFloat(s); return Number.isFinite(n) ? n : undefined })} />
    case 'date':
      return <input key={k} type="date" className="amx-db-pop-input" aria-label={t('dbform.default')} defaultValue={typeof value === 'string' ? value : ''} onKeyDown={blurEnter} onBlur={save((s) => s || undefined)} />
    case 'select': {
      const now = typeof shown === 'string' ? shown : '', options = col.options ?? []
      return (
        <select className="amx-db-pop-input" aria-label={t('dbform.default')} value={now} onChange={(e) => onChange(e.target.value || undefined)}>
          <option value="">{t('dbform.defaultNone')}</option>
          {(now && !options.includes(now) ? [now, ...options] : options).map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
      )
    }
    case 'multiselect': {
      const now = Array.isArray(shown) ? shown.map(String) : [], options = [...new Set([...(col.options ?? []), ...now])]
      if (!options.length) return <span className="amx-db-blank amx-db-formcfg-na">{t('dbform.defaultNoOptions')}</span>
      return (
        <div className="amx-db-formcfg-picks" role="group" aria-label={t('dbform.default')}>
          {options.map((o) => {
            const on = now.includes(o), next = on ? now.filter((x) => x !== o) : [...now, o]
            return <button key={o} type="button" aria-pressed={on} onClick={() => onChange(next.length ? next : undefined)}>{o}</button>
          })}
        </div>
      )
    }
    default:
      return <input key={k} className="amx-db-pop-input" aria-label={t('dbform.default')} placeholder={t('dbform.defaultValue')} defaultValue={typeof value === 'string' ? value : ''} onKeyDown={blurEnter} onBlur={save((s) => s.trim() || undefined)} />
  }
}
