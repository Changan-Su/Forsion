/**
 * 问卷编辑页:中间就是填写人看到的那一页,点一道题,设置出现在旁边(窄的地方在底部)。
 *
 * 每次改动都先把题目清单写死(pinFields):表里后来加的列才不会自己跑进问卷。表里没有题目清单、又不知道发布过
 * 没有时不让改(useFormPublish):这时按表推出来的题目可能多出别的列,写回去就成了公开的内容。
 * 怎么改都在 op 里按最新的表算,写盘冲突重放时才不会用旧的盖掉别处刚改的。
 */
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ComponentType, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { ArrowRightLeft, CircleMinus, Columns3, Globe, GripVertical, LayoutList, Lock, Plus, TextQuote, Asterisk, PencilLine, X } from 'lucide-react'
import { land, dragGrab, releasePoint, type LandPoint } from '@lcl/engine/dropIndicator'
import { reducedMotion } from '@lcl/engine/spring'
import { dbId, viewsOf, type DbColumn, type DbFile, type DbView, type DbViewForm } from '@amadeus-shared/db/schema'
import { renameColumnAndFormulas } from '@amadeus-shared/db/formula'
import { formFields, formLabel, isFillable, pinFields, questionOf, withFields, withKeep, type FormQuestion } from '@amadeus-shared/db/formView'
import { SettingsSwitch } from '../../../components/SettingsPrimitives'
import { formatDateTime } from '../../../format/time'
import { registerMessages, useI18n } from '../../../i18n'
import { FormControl, useAutoHeight } from './FormControl'
import { FormDefaultInput } from './FormBody'
import type { FormPublish } from './useFormPublish'
import './formEditor.css'

registerMessages({
  'dbfe.title': { zh: '问卷标题', en: 'Form title' },
  'dbfe.intro': { zh: '写一句说明（可选）', en: 'Add a short introduction (optional)' },
  'dbfe.submitText': { zh: '提交按钮上的字', en: 'Submit button text' },
  'dbfe.untitled': { zh: '这道题问什么', en: 'Ask a question' },
  'dbfe.add': { zh: '添加题目', en: 'Add question' },
  'dbfe.addExisting': { zh: '表里还没放进来的列', en: 'Columns not in this form' },
  'dbfe.addNew': { zh: '新题目（会在表的最后加一列）', en: 'New question (adds a column to the database)' },
  'dbfe.settings': { zh: '题目设置', en: 'Question settings' },
  'dbfe.close': { zh: '收起', en: 'Close' },
  'dbfe.required': { zh: '必填', en: 'Required' },
  'dbfe.desc': { zh: '说明', en: 'Description' },
  'dbfe.descPlaceholder': { zh: '写给填写人看的提示', en: 'A hint for people filling this in' },
  'dbfe.layout': { zh: '选项摆法', en: 'Options layout' },
  'dbfe.layout.tiles': { zh: '平铺', en: 'Tiles' },
  'dbfe.layout.menu': { zh: '下拉', en: 'Dropdown' },
  'dbfe.layout.list': { zh: '列表', en: 'List' },
  'dbfe.default': { zh: '默认值', en: 'Default value' },
  'dbfe.column': { zh: '对应的列', en: 'Column' },
  'dbfe.follow': { zh: '题目跟着列名', en: 'Same as column name' },
  'dbfe.remove': { zh: '移出问卷', en: 'Remove from form' },
  'dbfe.removeHint': { zh: '列和已有的数据都留着', en: 'The column and its data stay' },
  'dbfe.addOption': { zh: '添加选项', en: 'Add option' },
  'dbfe.optionName': { zh: '选项名称', en: 'Option name' },
  'dbfe.dropOption': { zh: '去掉「{name}」', en: 'Remove “{name}”' },
  'dbfe.move': { zh: '拖动调整顺序，也可以按上下方向键', en: 'Drag to reorder, or press the up and down arrows' },
  'dbfe.appOnly': { zh: '这种列只能在应用里填，公开的问卷里不会出现', en: 'This type can only be filled in inside the app. It never appears in the public form.' },
  'dbfe.empty': { zh: '还没有题目。从下面添加第一道。', en: 'No questions yet. Add the first one below.' },
  'dbfe.pub.none': { zh: '还没有发布，只有能打开这张表的人能填', en: 'Not published. Only people who can open this database can fill it in' },
  'dbfe.pub.open': { zh: '已发布，有链接的人都能填', en: 'Published. Anyone with the link can fill it in' },
  'dbfe.pub.login': { zh: '已发布，有链接的人登录后能填', en: 'Published. Anyone with the link can fill it in after signing in' },
  'dbfe.pub.paused': { zh: '已经停止收集', en: 'No longer accepting responses' },
  'dbfe.pub.expired': { zh: '已经截止', en: 'Closed: past the deadline' },
  'dbfe.pub.full': { zh: '已经收满', en: 'Closed: response limit reached' },
  'dbfe.pub.blocked': { zh: '这份问卷因为被举报停用了', en: 'This form was disabled after a report' },
  'dbfe.pub.received': { zh: '已收到 {n} 份', en: '{n} received' },
  'dbfe.pub.closes': { zh: '{at} 截止', en: 'closes {at}' },
  'dbfe.pub.publish': { zh: '发布', en: 'Publish' },
  'dbfe.pub.change': { zh: '更改', en: 'Change' },
  'dbfe.pub.loading': { zh: '正在读取发布状态…', en: 'Reading publish status…' },
  'dbfe.pub.failed': { zh: '没有读到发布状态。', en: 'Could not read the publish status.' },
  'dbfe.pub.lost': { zh: '没有读到发布状态。读到以后才能改这张表单。', en: 'Could not read the publish status. You can edit this form once it loads.' },
  'dbfe.pub.shared': { zh: '这张表是别人共享给你的。请主人先在编辑页改一下这张表单，你才能接着改。', en: 'This database was shared with you. Ask its owner to edit this form once, then you can edit it too.' },
  'dbfe.pub.onWeb': { zh: '还没有发布。在 Forsion 网页版打开这张表可以发布', en: 'Not published. Open this database in Forsion on the web to publish it' },
  'dbfe.pub.onPage': { zh: '还没有发布。单独打开这张表可以发布', en: 'Not published. Open this database on its own page to publish it' },
  'dbfe.pub.retry': { zh: '重试', en: 'Try again' },
})

const NEW_TYPES = ['text', 'number', 'select', 'multiselect', 'calendarDate', 'checkbox', 'url'] as const
type Menu = ComponentType<{ x: number; y: number; anchorTop?: number; onClose: () => void; children: ReactNode }>

export interface FormEditorProps {
  db: DbFile
  view: DbView
  publish: FormPublish
  mutate: (fn: (d: DbFile) => DbFile) => void
  /** 撤销记录记在哪张表名下(store/dbUndo.ts)。没有 = 改动不落盘,不给「撤销」。 */
  undoKey?: string
  colIcon: (type: string) => ReactNode
  colLabel: (type: string) => string
  /** 数据库的弹层外壳。 */
  Menu: Menu
  /** 打开分享卡的「发布」页签。没有 = 这里不给发布入口(嵌在笔记里的表)。 */
  onPublish?: (e: ReactMouseEvent) => void
}

export function FormEditor({ db, view: raw, publish, mutate, colIcon, colLabel, Menu, onPublish }: FormEditorProps) {
  const { t } = useI18n()
  const keep = publish.kind === 'ok' ? publish.live?.keep : undefined
  const view = withKeep(raw, keep)
  const cfg = view.form ?? {}
  const fields = formFields(db.columns, view)
  // 清单不在表里,又不知道发布过没有
  const locked = !raw.form?.fields && ['loading', 'failed', 'unknown'].includes(publish.kind)
  // 行来自笔记的表,列编号就是笔记的属性名:题目文字只改问卷这边,也不在这里加列
  const ofNotes = !!db.source
  const [sel, setSel] = useState<string | null>(null)
  /** 收起题目设置。先让正在写的那一格失焦,它才会存下来:设置面板一卸载就收不到失焦了。 */
  const deselect = (): void => { (document.activeElement as HTMLElement | null)?.blur?.(); setSel(null) }
  const [adding, setAdding] = useState<{ x: number; y: number; anchorTop: number } | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const current = fields.find((c) => c.id === sel)

  /** 改表和这张视图。清单先写死,再改。 */
  const edit = (fn: (columns: DbColumn[], v: DbView) => { columns?: DbColumn[]; view: DbView }): void => {
    if (locked) return
    mutate((d) => {
      const v = viewsOf(d).find((x) => x.id === raw.id)
      if (!v) return d
      const r = fn(d.columns, pinFields(d.columns, v, keep))
      return { ...d, columns: r.columns ?? d.columns, views: viewsOf(d).map((x) => (x.id === raw.id ? r.view : x)) }
    })
  }
  const patch = (p: (f: DbViewForm) => Partial<DbViewForm>): void => edit((_c, v) => ({ view: { ...v, form: { ...v.form, ...p(v.form ?? {}) } } }))
  const put = <T,>(map: Record<string, T> | undefined, id: string, value: T | undefined): Record<string, T> | undefined => {
    const next = { ...map }
    if (value === undefined) delete next[id]
    else next[id] = value
    return Object.keys(next).length ? next : undefined
  }
  const patchCol = (id: string, p: (c: DbColumn) => Partial<DbColumn>): void => edit((columns, v) => ({ columns: columns.map((c) => (c.id === id ? { ...c, ...p(c) } : c)), view: v }))

  const rename = (col: DbColumn, text: string): void => {
    const name = text.trim()
    if (!name || name === formLabel(view, col)) return
    edit((columns, v) => (ofNotes || Object.hasOwn(v.form?.labels ?? {}, col.id)
      ? { view: { ...v, form: { ...v.form, labels: put(v.form?.labels, col.id, name) } } }
      : { columns: renameColumnAndFormulas(columns, col.id, name), view: v }))
  }
  const add = (id: string): void => { edit((columns, v) => ({ view: withFields(columns, v, [...(v.form?.fields ?? []).filter((x) => x !== id), id]) })); setSel(id); setAdding(null) }
  const addNew = (type: string): void => {
    const id = dbId(), name = `${colLabel(type)} ${db.columns.length + 1}`
    edit((columns, v) => {
      const next = columns.some((c) => c.id === id) ? columns : [...columns, { id, name, type } as DbColumn]
      return { columns: next, view: withFields(next, v, [...(v.form?.fields ?? []).filter((x) => x !== id), id]) }
    })
    setAdding(null); setSel(id); fresh.current = id
  }
  const remove = (id: string): void => { edit((columns, v) => ({ view: withFields(columns, v, (v.form?.fields ?? []).filter((x) => x !== id)) })); setSel(null) }
  const reorder = (id: string, to: number): void => edit((columns, v) => {
    const now = v.form?.fields ?? []
    if (!now.includes(id)) return { view: v } // 别处刚把它移出问卷
    const rest = now.filter((x) => x !== id)
    // to 按屏幕上的题目数;清单里可能还记着已删的列
    const at = rest.indexOf(fields.filter((c) => c.id !== id)[to]?.id ?? '')
    rest.splice(at < 0 ? rest.length : at, 0, id)
    return { view: withFields(columns, v, rest) }
  })

  // 新加的题直接选中题目文字,打字就改
  const fresh = useRef<string | null>(null)
  useEffect(() => {
    if (!fresh.current) return
    const el = root.current?.querySelector<HTMLTextAreaElement>(`[data-col="${CSS.escape(fresh.current)}"] .amx-fe-label`)
    if (el) { fresh.current = null; el.focus(); el.select(); el.scrollIntoView({ block: 'nearest' }) }
  })

  // 点到别处就收起题目设置
  useEffect(() => {
    if (!sel) return
    const down = (e: PointerEvent): void => {
      const at = e.target as Element | null
      if (!at?.closest?.('[data-fe-keep]') && root.current?.contains(at)) deselect()
    }
    document.addEventListener('pointerdown', down)
    return () => document.removeEventListener('pointerdown', down)
  }, [sel]) // eslint-disable-line react-hooks/exhaustive-deps

  // ── 拖动排序 ──
  const [drag, setDrag] = useState<{ id: string; to: number } | null>(null)
  const live = useRef<{ id: string; to: number; from: number; grab: LandPoint } | null>(null)
  const landing = useRef<{ id: string; at: LandPoint } | null>(null)
  const items = (): HTMLElement[] => [...(root.current?.querySelectorAll<HTMLElement>('.amx-fe-q') ?? [])]
  const startDrag = (e: ReactPointerEvent<HTMLElement>, id: string): void => {
    if (e.button !== 0 || locked) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    const from = fields.findIndex((c) => c.id === id), row = items()[from]
    live.current = { id, to: from, from, grab: dragGrab(row, e) }
    deselect()
  }
  const moveDrag = (e: ReactPointerEvent<HTMLElement>): void => {
    const d = live.current
    if (!d) return
    // 落在第几道题前面(按去掉自己以后数)
    const to = items().filter((el) => el.dataset.col !== d.id).filter((el) => { const r = el.getBoundingClientRect(); return e.clientY > r.top + r.height / 2 }).length
    d.to = to
    setDrag((x) => (x?.to === to ? x : { id: d.id, to }))
  }
  const endDrag = (e: ReactPointerEvent<HTMLElement>, commit: boolean): void => {
    const d = live.current
    live.current = null
    setDrag(null)
    if (!d || !commit || d.to === d.from) return
    landing.current = { id: d.id, at: releasePoint(e, d.grab) }
    reorder(d.id, d.to)
  }
  useLayoutEffect(() => {
    const l = landing.current
    if (!l) return
    landing.current = null
    land(items().find((el) => el.dataset.col === l.id), l.at)
  })
  const gripKey = (e: ReactKeyboardEvent, id: string): void => {
    const by = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0
    const at = fields.findIndex((c) => c.id === id)
    if (!by || at + by < 0 || at + by >= fields.length) return
    e.preventDefault()
    reorder(id, at + by)
  }
  /** 落点线画在哪道题上面(末尾 = fields.length)。 */
  const line = drag ? (() => { const rest = fields.filter((c) => c.id !== drag.id); const next = rest[drag.to]; return next ? fields.indexOf(next) : fields.length })() : -1

  const unused = db.columns.filter((c) => isFillable(c.type) && !fields.includes(c))
  return (
    <div className="amx-fe" ref={root} data-view={view.id} data-locked={locked || undefined} data-panel={current ? '' : undefined}
      onKeyDown={(e) => { if (e.key === 'Escape' && sel && !e.defaultPrevented) { e.preventDefault(); deselect() } }}>
      <div className="amx-fe-page">
        <EditText className="amx-fe-title" value={cfg.title ?? ''} placeholder={view.name || t('dbfe.title')} label={t('dbfe.title')} disabled={locked} onCommit={(v) => patch(() => ({ title: v || undefined }))} />
        <EditText className="amx-fe-intro" value={cfg.intro ?? ''} placeholder={t('dbfe.intro')} label={t('dbfe.intro')} disabled={locked} multiline onCommit={(v) => patch(() => ({ intro: v || undefined }))} />
        <PublishBar publish={publish} locked={locked} onPublish={onPublish} />
        {!fields.length && <div className="amx-fe-none">{t('dbfe.empty')}</div>}
        {fields.map((col, i) => {
          const q = questionOf(view, col)
          const on = sel === col.id
          return (
            <Fragment key={col.id}>
              {line === i && <div className="amx-fe-line" aria-hidden />}
              <Question col={col} q={q} label={formLabel(view, col)} on={on} required={!!cfg.required?.includes(col.id)} desc={cfg.desc?.[col.id]} dragging={drag?.id === col.id} locked={locked}
                icon={colIcon(col.type)} onSelect={() => setSel(col.id)} onRename={(v) => rename(col, v)}
                grip={{
                  onPointerDown: (e) => startDrag(e, col.id), onPointerMove: moveDrag, onPointerUp: (e) => endDrag(e, true),
                  onPointerCancel: (e) => endDrag(e, false), onKeyDown: (e) => gripKey(e, col.id),
                }}
                onAddOption={(o) => patchCol(col.id, (c) => ({ options: [...new Set([...(c.options ?? []), o])] }))}
                onDropOption={(o) => patchCol(col.id, (c) => ({ options: (c.options ?? []).filter((x) => x !== o) }))} />
            </Fragment>
          )
        })}
        {line === fields.length && <div className="amx-fe-line" aria-hidden />}
        <button className="amx-fe-add" disabled={locked} onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setSel(null); setAdding({ x: r.left, y: r.bottom + 4, anchorTop: r.top - 4 }) }}>
          <Plus size={14} aria-hidden /> {t('dbfe.add')}
        </button>
        <div className="amx-fe-foot">
          <EditText className="amx-fe-submit" value={cfg.submitText ?? ''} placeholder={t('dbform.submit')} label={t('dbfe.submitText')} disabled={locked} onCommit={(v) => patch(() => ({ submitText: v || undefined }))} />
        </div>
      </div>
      {current && (
        <Panel key={current.id} col={current} q={questionOf(view, current)} view={view} root={root} swap={unused} fixedLabel={ofNotes} onClose={() => setSel(null)}
          onRequired={(on) => patch((f) => ({ required: on ? [...new Set([...(f.required ?? []), current.id])] : (f.required ?? []).filter((x) => x !== current.id) }))}
          onDesc={(v) => patch((f) => ({ desc: put(f.desc, current.id, v || undefined) }))}
          onLayout={(v) => patch((f) => ({ layout: put(f.layout, current.id, v) }))}
          onDefault={(v) => patch((f) => ({ defaults: put(f.defaults, current.id, v) }))}
          onFollow={(on) => patch((f) => ({ labels: put(f.labels, current.id, on ? undefined : current.name) }))}
          onSwap={(id) => {
            // 换一列来装答案:题目文字留着,默认值和选项摆法跟着旧列的类型,不带过去
            const label = formLabel(view, current)
            edit((columns, v) => {
              const f = v.form ?? {}
              const next = withFields(columns, v, (f.fields ?? []).map((x) => (x === current.id ? id : x)))
              const required = (f.required ?? []).filter((x) => x !== current.id && x !== id)
              return { view: { ...next, form: { ...next.form, labels: put(put(f.labels, current.id, undefined), id, label),
                required: f.required?.includes(current.id) ? [...required, id] : required,
                desc: put(put(f.desc, current.id, undefined), id, f.desc?.[current.id] ?? f.desc?.[id]) } } }
            })
            setSel(id)
          }}
          onRemove={() => remove(current.id)} />
      )}
      {adding && (
        <Menu x={adding.x} y={adding.y} anchorTop={adding.anchorTop} onClose={() => setAdding(null)}>
          {unused.length > 0 && <>
            <div className="amx-db-pop-sec">{t('dbfe.addExisting')}</div>
            <div className="amx-db-pop-list">
              {unused.map((c) => <button key={c.id} className="amx-db-opt" data-add={c.id} onClick={() => add(c.id)}>{colIcon(c.type)}<span>{c.name}</span></button>)}
            </div>
          </>}
          {!ofNotes && <><div className="amx-db-pop-sec">{t('dbfe.addNew')}</div>
          <div className="amx-db-pop-list">
            {NEW_TYPES.map((ty) => <button key={ty} className="amx-db-opt" data-new={ty} onClick={() => addNew(ty)}>{colIcon(ty)}<span>{colLabel(ty)}</span></button>)}
          </div></>}
        </Menu>
      )}
    </div>
  )
}

/** 就地改的文字:失焦或回车提交,Esc 退回。看起来就是最后的样子。needed = 不能清空,清空了退回原来的。 */
function EditText({ value, placeholder, label, className, disabled, multiline, needed, onCommit, onFocus }: {
  value: string; placeholder: string; label: string; className: string; disabled?: boolean; multiline?: boolean; needed?: boolean; onCommit: (v: string) => void; onFocus?: () => void
}) {
  const [draft, setDraft] = useState(value)
  const last = useRef(value)
  if (last.current !== value) { last.current = value; setDraft(value) }
  const el = useRef<HTMLTextAreaElement>(null)
  useAutoHeight(el, draft)
  const commit = (): void => { const v = draft.trim(); if (v !== value.trim() && (v || !needed)) onCommit(v); else setDraft(value) }
  // 切页签、关页签时输入框直接没了,收不到失焦:走之前交出去
  const leave = useRef(commit)
  leave.current = commit
  useEffect(() => () => leave.current(), [])
  return (
    <textarea ref={el} className={`amx-fe-text ${className}`} rows={1} onFocus={onFocus} value={draft} placeholder={placeholder} aria-label={label} disabled={disabled}
      onChange={(e) => setDraft(multiline ? e.target.value : e.target.value.replace(/\s*\n\s*/g, ' '))}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return
        if (e.key === 'Enter' && !(multiline && (e.shiftKey || matchMedia('(pointer: coarse)').matches))) { e.preventDefault(); e.currentTarget.blur() }
        if (e.key === 'Escape') { e.preventDefault(); setDraft(value); const el = e.currentTarget; requestAnimationFrame(() => el.blur()) }
      }} />
  )
}

function PublishBar({ publish, locked, onPublish }: { publish: FormPublish; locked: boolean; onPublish?: (e: ReactMouseEvent) => void }) {
  const { t } = useI18n()
  if (publish.kind === 'none' || (publish.kind === 'unknown' && !locked)) return null
  if (publish.kind === 'unknown') return <div className="amx-fe-bar" data-state="unknown"><Lock size={14} aria-hidden /><span className="amx-fe-bar-text">{t('dbfe.pub.shared')}</span></div>
  if (publish.kind === 'loading') return <div className="amx-fe-bar" data-state="loading"><span className="amx-fe-bar-text">{t('dbfe.pub.loading')}</span></div>
  if (publish.kind === 'failed') {
    return <div className="amx-fe-bar" data-state="failed"><span className="amx-fe-bar-text">{t(locked ? 'dbfe.pub.lost' : 'dbfe.pub.failed')}</span><button className="amx-fe-bar-btn" onClick={publish.retry}>{t('dbfe.pub.retry')}</button></div>
  }
  const live = publish.live
  const state = !live ? 'none' : live.blocked ? 'blocked' : live.state !== 'open' ? live.state ?? 'paused' : live.settings?.login ? 'login' : 'open'
  const open = state === 'open' || state === 'login'
  return (
    <div className="amx-fe-bar" data-state={state}>
      {open ? <Globe size={14} aria-hidden /> : <Lock size={14} aria-hidden />}
      <span className="amx-fe-bar-text">
        <b>{t(state !== 'none' || onPublish ? `dbfe.pub.${state}` : publish.here ? 'dbfe.pub.onPage' : 'dbfe.pub.onWeb')}</b>
        {live && <span>{t('dbfe.pub.received', { n: live.received ?? 0 })}</span>}
        {open && live?.settings?.closesAt && <span>{t('dbfe.pub.closes', { at: formatDateTime(live.settings.closesAt) })}</span>}
      </span>
      {onPublish && <button className="amx-fe-bar-btn" data-fe-publish onClick={onPublish}>{t(live ? 'dbfe.pub.change' : 'dbfe.pub.publish')}</button>}
    </div>
  )
}

type Grip = Pick<React.DOMAttributes<HTMLElement>, 'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel' | 'onKeyDown'>

function Question({ col, q, label, desc, on, required, dragging, locked, icon, onSelect, onRename, grip, onAddOption, onDropOption }: {
  col: DbColumn; q: FormQuestion | null; label: string; desc?: string; on: boolean; required: boolean; dragging: boolean; locked: boolean; icon: ReactNode
  onSelect: () => void; onRename: (v: string) => void; grip: Grip; onAddOption: (o: string) => void; onDropOption: (o: string) => void
}) {
  const { t } = useI18n()
  const options = q?.type === 'select' || q?.type === 'multiselect'
  return (
    <div className="amx-fe-q" data-col={col.id} data-on={on || undefined} data-dragging={dragging || undefined} data-fe-keep
      onClick={() => { if (!locked) onSelect() }}>
      <button className="amx-fe-grip" title={t('dbfe.move')} aria-label={t('dbfe.move')} disabled={locked} {...grip} onClick={(e) => e.stopPropagation()}><GripVertical size={14} aria-hidden /></button>
      <div className="amx-fe-head">
        <EditText className="amx-fe-label" value={label} placeholder={t('dbfe.untitled')} label={t('dbfe.untitled')} disabled={locked} needed onFocus={onSelect} onCommit={onRename} />
        {required && <span className="amx-fe-req" aria-label={t('dbfe.required')}>*</span>}
      </div>
      {desc && <div className="amx-fe-desc">{desc}</div>}
      {!q ? <div className="amx-fe-apponly">{icon}{t('dbfe.appOnly')}</div>
        : on && options ? <OptionList options={q.options ?? []} multi={q.type === 'multiselect'} onAdd={onAddOption} onDrop={onDropOption} />
          : <div className="amx-fe-preview" inert><FormControl q={q} value={q.value} disabled /></div>}
    </div>
  )
}

/** 选中的选择题:选项可以加、可以去掉。去掉只影响以后能选什么,已经填过的行不变。 */
function OptionList({ options, multi, onAdd, onDrop }: { options: string[]; multi: boolean; onAdd: (o: string) => void; onDrop: (o: string) => void }) {
  const { t } = useI18n()
  const [draft, setDraft] = useState('')
  const commit = (): void => { const v = draft.trim(); if (v && !options.includes(v)) onAdd(v); setDraft('') }
  return (
    <div className="fq-tiles">
      {options.map((o) => (
        <div key={o} className="fq-tile amx-fe-opt">
          <i className="fq-mark" data-multi={multi || undefined} aria-hidden />
          <span>{o}</span>
          <button title={t('dbfe.dropOption', { name: o })} aria-label={t('dbfe.dropOption', { name: o })} onClick={() => onDrop(o)}><X size={12} aria-hidden /></button>
        </div>
      ))}
      <label className="fq-tile amx-fe-optnew">
        <Plus size={14} aria-hidden />
        <input value={draft} placeholder={t('dbfe.addOption')} aria-label={t('dbfe.optionName')} onChange={(e) => setDraft(e.target.value)} onBlur={commit}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.preventDefault(); commit() } }} />
      </label>
    </div>
  )
}

function Panel({ col, q, view, root, swap, fixedLabel, onClose, onRequired, onDesc, onLayout, onDefault, onFollow, onSwap, onRemove }: {
  col: DbColumn; q: FormQuestion | null; view: DbView; root: React.RefObject<HTMLDivElement | null>; swap: DbColumn[]; fixedLabel: boolean
  onClose: () => void; onRequired: (on: boolean) => void; onDesc: (v: string) => void; onLayout: (v: 'tiles' | 'menu') => void
  onDefault: (v: import('@amadeus-shared/db/schema').CellValue | undefined) => void; onFollow: (on: boolean) => void; onSwap: (id: string) => void; onRemove: () => void
}) {
  const { t } = useI18n()
  const cfg = view.form ?? {}
  const desc = cfg.desc?.[col.id] ?? ''
  const [describing, setDescribing] = useState(!!desc)
  const [top, setTop] = useState(0)
  const ref = useRef<HTMLElement>(null)
  // 和选中的那道题顶边对齐;放不下时往上收,不把页面撑长
  useLayoutEffect(() => {
    const host = root.current, el = host?.querySelector<HTMLElement>(`.amx-fe-q[data-col="${CSS.escape(col.id)}"]`)
    if (!host || !el || !ref.current) return
    setTop(Math.max(0, Math.min(el.offsetTop, host.scrollHeight - ref.current.offsetHeight - 8)))
  }, [root, col.id, describing])
  // 窄的地方设置贴在底部:正好盖住这道题时,把题目滚到上面
  useEffect(() => {
    const el = root.current?.querySelector<HTMLElement>(`.amx-fe-q[data-col="${CSS.escape(col.id)}"]`)
    if (!el || !ref.current || getComputedStyle(ref.current).position !== 'sticky') return
    const q = el.getBoundingClientRect(), p = ref.current.getBoundingClientRect()
    if (q.bottom > p.top && q.top < p.bottom) el.scrollIntoView({ block: 'start', behavior: reducedMotion() ? 'auto' : 'smooth' })
  }, [root, col.id])
  const options = q?.type === 'select' || q?.type === 'multiselect'
  const follow = !Object.hasOwn(cfg.labels ?? {}, col.id)
  return (
    <aside className="amx-fe-panel" ref={ref} style={{ top }} data-fe-keep aria-label={t('dbfe.settings')}>
      <div className="amx-fe-panel-head"><span>{t('dbfe.settings')}</span><button title={t('dbfe.close')} aria-label={t('dbfe.close')} onClick={onClose}><X size={14} aria-hidden /></button></div>
      <Row icon={<Asterisk size={14} aria-hidden />} label={t('dbfe.required')}><SettingsSwitch checked={!!cfg.required?.includes(col.id)} label={t('dbfe.required')} onChange={onRequired} /></Row>
      <Row icon={<TextQuote size={14} aria-hidden />} label={t('dbfe.desc')}><SettingsSwitch checked={describing} label={t('dbfe.desc')} onChange={(on) => { setDescribing(on); if (!on && desc) onDesc('') }} /></Row>
      {describing && <EditText className="amx-fe-panel-input" value={desc} placeholder={t('dbfe.descPlaceholder')} label={t('dbfe.desc')} multiline onCommit={onDesc} />}
      {options && (
        <Row icon={<LayoutList size={14} aria-hidden />} label={t('dbfe.layout')}>
          <select value={q!.layout} aria-label={t('dbfe.layout')} onChange={(e) => onLayout(e.target.value as 'tiles' | 'menu')}>
            <option value="tiles">{t('dbfe.layout.tiles')}</option>
            <option value="menu">{t(q!.type === 'multiselect' ? 'dbfe.layout.list' : 'dbfe.layout.menu')}</option>
          </select>
        </Row>
      )}
      <Row icon={<PencilLine size={14} aria-hidden />} label={t('dbfe.default')} wide><FormDefaultInput col={col} value={cfg.defaults?.[col.id]} onChange={onDefault} /></Row>
      <hr />
      <Row icon={<Columns3 size={14} aria-hidden />} label={t('dbfe.column')}>
        <select value={col.id} aria-label={t('dbfe.column')} onChange={(e) => onSwap(e.target.value)}>
          {[col, ...swap].map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </Row>
      {!fixedLabel && <Row icon={<ArrowRightLeft size={14} aria-hidden />} label={t('dbfe.follow')}><SettingsSwitch checked={follow} label={t('dbfe.follow')} onChange={onFollow} /></Row>}
      <hr />
      <button className="amx-fe-remove" onClick={onRemove}><CircleMinus size={14} aria-hidden /><span>{t('dbfe.remove')}<small>{t('dbfe.removeHint')}</small></span></button>
    </aside>
  )
}
function Row({ icon, label, wide, children }: { icon: ReactNode; label: string; wide?: boolean; children: ReactNode }) {
  return <div className="amx-fe-row" data-wide={wide || undefined}>{icon}<span>{label}</span>{children}</div>
}
