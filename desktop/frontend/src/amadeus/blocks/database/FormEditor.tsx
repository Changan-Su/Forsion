/**
 * 问卷编辑页:中间就是填写人看到的那一页,点一道题,设置就在这道题里(FormQuestion.tsx),宽窄一个样。
 *
 * 每次改动都先把题目清单写死(pinFields):表里后来加的列才不会自己跑进问卷。表里没有题目清单、又不知道发布过
 * 没有时不让改(useFormPublish):这时按表推出来的题目可能多出别的列,写回去就成了公开的内容。
 * 怎么改都在 op 里按最新的表算,写盘冲突重放时才不会用旧的盖掉别处刚改的。
 */
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { Globe, Lock, Plus } from 'lucide-react'
import { land, dragGrab, releasePoint, type LandPoint } from '@lcl/engine/dropIndicator'
import { convertColumn } from '@amadeus-shared/db/convert'
import { addOptions, moveOption, removeOption, renameOption } from '@amadeus-shared/db/options'
import { dbId, viewsOf, type DbColumn, type DbFile, type DbRow, type DbView, type DbViewForm } from '@amadeus-shared/db/schema'
import { fillCols, formColumns, formFields, formLabel, isFillable, pinFields, questionOf, whenOf, withFields, withKeep } from '@amadeus-shared/db/formView'
import { formatDateTime } from '../../../format/time'
import { registerMessages, useI18n } from '../../../i18n'
import { notifyApp } from '../../../stores/notificationStore'
import { lastUndo, undoEntry, withoutUndo, type UndoEntry } from '../../store/dbUndo'
import { addFollowUp, closeFill, duplicateQuestion, freeName, lookWhen, nextColumnName, openFill, openOther, otherOption, pickWhen, renameKeepingTitles, requireFill, settleWhen, swapColumn, trimmedWhen, writeTitle, type FillNames } from './formEditorLogic'
import { menuUnder, useMenuEsc, type FormMenu, type MenuAt } from './formMenu'
import { EditText, NEW_TYPES, Question, type QuestionActions } from './FormQuestion'
import type { WhenSource } from './FormWhen'
import { withOptionColor } from './optionColors'
import { resolveBaseType } from './propertyTypes'
import { isUnread, keptOf, type FormPublish } from './useFormPublish'
import './formEditor.css'

registerMessages({
  'dbfe.title': { zh: '问卷标题', en: 'Form title' },
  'dbfe.intro': { zh: '写一句说明（可选）', en: 'Add a short introduction (optional)' },
  'dbfe.submitText': { zh: '提交按钮上的字', en: 'Submit button text' },
  'dbfe.add': { zh: '添加题目', en: 'Add question' },
  'dbfe.addExisting': { zh: '表里还没放进来的列', en: 'Columns not in this form' },
  'dbfe.addNew': { zh: '新题目（会在表的最后加一列）', en: 'New question (adds a column to the database)' },
  'amadeus.default.questionColumn': { zh: '题目 {n}', en: 'Question {n}' },
  'dbfe.did.convert': { zh: '换成了{type}', en: 'Changed to {type}' },
  'dbfe.did.remove': { zh: '移出了问卷，列和回答都还在', en: 'Removed from the form. The column and its answers are still there' },
  'dbfe.did.dropOption': { zh: '删了选项「{name}」', en: 'Removed option “{name}”' },
  'dbfe.did.unlock': { zh: '{names}改成一直显示了', en: 'Now always shown: {names}' },
  'dbfe.did.trim': { zh: '{names}的显示条件去掉了新列里没有的选项', en: 'Options the new column does not have were removed from the condition of {names}' },
  'dbfe.did.sep': { zh: '、', en: ', ' },
  'dbfe.did.both': { zh: '{a}。{b}', en: '{a}. {b}' },
  'amadeus.default.otherOption': { zh: '其他', en: 'Other' },
  'amadeus.default.fillColumn': { zh: '{name}（补充）', en: '{name} (details)' },
  'amadeus.default.fillColumnOf': { zh: '{name}（{option}）', en: '{name} ({option})' },
  'dbfe.undo': { zh: '撤销', en: 'Undo' },
  'dbfe.undoSkipped': { zh: '有 {n} 处已经被改过，没有动', en: '{n} changed since then and stayed as is' },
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
  'dbfe.pub.old': { zh: '这台服务器还不支持追问和填空，公开页上会直接显示全部题目', en: 'This server does not support follow-ups and fill-in options yet. The public page shows every question' },
  'dbfe.pub.retry': { zh: '重试', en: 'Try again' },
})

/** 这次新加的题 → 当时给列起的默认名字。列还叫这个名字、题目也没写过,就当题目还空着;第一次写题目时列名跟着取。 */
const newNames = new Map<string, string>()

export interface FormEditorProps {
  db: DbFile
  view: DbView
  publish: FormPublish
  mutate: (fn: (d: DbFile) => DbFile) => void
  /** 填过的行。行来自笔记的表,它们不在 db.rows 里。 */
  rows: DbRow[]
  /** 视图没存进文件(临时视图):不给要在表里加列的填空和追问。 */
  localView?: boolean
  /** 撤销记录记在哪张表名下(store/dbUndo.ts)。没有 = 改动不落盘,不给「撤销」。 */
  undoKey?: string
  colIcon: (type: string) => ReactNode
  colLabel: (type: string) => string
  /** 数据库的弹层外壳。 */
  Menu: FormMenu
  /** 打开分享卡的「发布」页签。没有 = 这里不给发布入口(嵌在笔记里的表)。 */
  onPublish?: (e: ReactMouseEvent) => void
}

export function FormEditor({ db, view: raw, publish, mutate, rows, localView, undoKey, colIcon, colLabel, Menu, onPublish }: FormEditorProps) {
  const { t } = useI18n()
  const keep = keptOf(publish)
  const view = withKeep(raw, keep)
  const cfg = view.form ?? {}
  const own = formColumns(db), fields = formFields(own, view)
  // 清单不在表里,又不知道发布过没有
  const locked = !raw.form?.fields && ['loading', 'failed', 'unknown'].includes(publish.kind)
  const hold = { fill: isUnread(publish) && !raw.form?.fills, when: isUnread(publish) && !raw.form?.when }
  // 行来自笔记的表,列编号就是笔记的属性名:题目文字只改问卷这边,也不在这里加列
  const ofNotes = !!db.source
  const [sel, setSel] = useState<string | null>(null)
  const [adding, setAdding] = useState<MenuAt | null>(null)
  const root = useRef<HTMLDivElement>(null)
  /** 取消选中。先让题里正在写的那一格失焦,它才会存下来;焦点已经到了别处就不碰。 */
  const deselect = (): void => {
    const at = document.activeElement as HTMLElement | null
    if (at?.closest?.('.amx-fe-q') && root.current?.contains(at)) at.blur()
    setSel(null)
  }
  useMenuEsc(!!adding, () => setAdding(null))

  const pin = (d: DbFile): DbFile => ({ ...d, views: viewsOf(d).map((x) => (x.id === raw.id ? pinFields(d.columns, x, keep) : x)) })
  /** 改整张表。清单先写死,再改。因此不成立的出现条件一并去掉,算在同一步里。没改动就不写。 */
  const editDb = (fn: (d: DbFile) => DbFile): void => {
    if (locked) return
    const edited = (d: DbFile): DbFile => {
      if (!viewsOf(d).some((x) => x.id === raw.id)) return d
      const pinned = pin(d), next = settleWhen(pinned, fn(pinned), raw.id).db
      return next === pinned ? d : next
    }
    // 写死清单、补回丢了的填空和条件不算用户的一步:撤销退掉的只是这次的改动
    if ((!raw.form?.fields || view !== raw) && edited(db) !== db) withoutUndo(() => mutate(pin))
    mutate(edited)
  }
  /** 只改这张视图。 */
  const onView = (fn: (columns: DbColumn[], v: DbView) => DbView) => (d: DbFile): DbFile => ({ ...d, views: viewsOf(d).map((x) => (x.id === raw.id ? fn(d.columns, x) : x)) })
  const edit = (fn: (columns: DbColumn[], v: DbView) => DbView): void => editDb(onView(fn))
  const patch = (p: (f: DbViewForm) => Partial<DbViewForm>): void => edit((_c, v) => ({ ...v, form: { ...v.form, ...p(v.form ?? {}) } }))
  const put = <T,>(map: Record<string, T> | undefined, id: string, value: T | undefined): Record<string, T> | undefined => {
    const next = { ...map }
    if (value === undefined) delete next[id]
    else next[id] = value
    return Object.keys(next).length ? next : undefined
  }
  const undoAndTell = (ref: string, entry: UndoEntry): void => {
    const r = undoEntry(ref, entry)
    if (r?.skipped) notifyApp({ text: t('dbfe.undoSkipped', { n: r.skipped }) })
  }
  /** 做一件事,再弹一条能撤销的提示。这一步没记下来(没改动,或者改动不落盘)就不给按钮。 */
  const withNotice = (text: string, run: () => void): void => {
    const before = undoKey && lastUndo(undoKey)
    run()
    const entry = undoKey ? lastUndo(undoKey) : undefined
    notifyApp({ text, durationMs: 8000, ...(undoKey && entry && entry !== before ? { action: { label: t('dbfe.undo'), run: () => undoAndTell(undoKey, entry) } } : {}) })
  }

  /** 可能让别的题的出现条件不成立的改动:有哪几道因此变成一直显示,和这次改动写在同一条提示里。 */
  const editAndTell = (fn: (d: DbFile) => DbFile, text = '', trims = false): void => {
    if (locked) return
    const now = pin(db), { db: next, lost } = settleWhen(now, fn(now), raw.id)
    const names = (ids: string[]): string => fields.filter((c) => ids.includes(c.id)).map((c) => t('dbfe.when.pick', { name: titleOf(c) || c.name })).join(t('dbfe.did.sep'))
    const unlocked = names(lost), trimmed = trims ? names(trimmedWhen(now, next, raw.id)) : ''
    const say = [text, trimmed && t('dbfe.did.trim', { names: trimmed }), unlocked && t('dbfe.did.unlock', { names: unlocked })].filter(Boolean).reduce((a, b) => (a ? t('dbfe.did.both', { a, b }) : b), '')
    if (say) withNotice(say, () => editDb(fn))
    else editDb(fn)
  }

  const isNew = (col: DbColumn): boolean => newNames.get(col.id) === col.name && !Object.hasOwn(view.form?.labels ?? {}, col.id)
  const titleOf = (col: DbColumn): string => (isNew(col) ? '' : formLabel(view, col))
  const add = (id: string): void => { edit((columns, v) => withFields(columns, v, [...(v.form?.fields ?? []).filter((x) => x !== id), id])); setSel(id); setAdding(null) }
  const addNew = (type: string): void => {
    const id = dbId()
    editDb((d) => {
      if (d.columns.some((c) => c.id === id)) return d
      const name = nextColumnName(d.columns, (n) => t('amadeus.default.questionColumn', { n }))
      newNames.set(id, name)
      const columns = [...d.columns, { id, name, type } as DbColumn]
      return { ...d, columns, views: viewsOf(d).map((v) => (v.id === raw.id ? withFields(columns, v, [...(v.form?.fields ?? []), id]) : v)) }
    })
    setAdding(null); setSel(id); settleNew(id)
  }
  /** 挪到 by 的前面或后面。两道题里有一道已经不在问卷里了,就不动。 */
  const reorder = (id: string, by: string, after: boolean): void => editAndTell(onView((columns, v) => {
    const now = v.form?.fields ?? [], rest = now.filter((x) => x !== id), at = rest.indexOf(by)
    if (!now.includes(id) || at < 0) return v
    rest.splice(at + (after ? 1 : 0), 0, id)
    return withFields(columns, v, rest)
  }))

  // 新加的题直接选中题目文字,打字就改
  const fresh = useRef<string | null>(null)
  /** 刚加上的那道题,和加它的那一步。 */
  const born = useRef<{ id: string; from?: string; entry: UndoEntry | undefined } | null>(null)
  const settleNew = (id: string, from?: string): void => { fresh.current = id; born.current = { id, from, entry: undoKey ? lastUndo(undoKey) : undefined } }
  /** 光标还在新题的题目里、字没改过就按撤销:退掉加题的那一步。这时输入框自己没有可退的,表上的撤销键又不管输入框。 */
  const undoNew = (id: string): boolean => {
    const b = born.current
    if (!undoKey || b?.id !== id || !b.entry || lastUndo(undoKey) !== b.entry) return false
    born.current = null
    undoAndTell(undoKey, b.entry)
    setSel(b.from ?? null)
    // 焦点留在表里,接着按撤销、重做才认得出是这张表
    const back = b.from && root.current?.querySelector<HTMLElement>(`[data-col="${CSS.escape(b.from)}"]`)
    ;(back || root.current)?.focus({ preventScroll: true })
    return true
  }
  useEffect(() => {
    if (!fresh.current) return
    const el = root.current?.querySelector<HTMLTextAreaElement>(`[data-col="${CSS.escape(fresh.current)}"] .amx-fe-label`)
    if (el) { fresh.current = null; el.focus(); el.select(); el.scrollIntoView({ block: 'nearest' }) }
  })

  // 点到别处就取消选中。等到松手(click)再收:按下时就收,题目变矮、下面的东西往上跳,这一下会点空
  useEffect(() => {
    if (!sel) return
    let outside = false
    const down = (e: PointerEvent): void => {
      const at = e.target as Element | null
      outside = !at?.closest?.('.amx-db-popwrap, .ntf-banner-wrap') && !(root.current?.contains(at) && at?.closest?.('[data-fe-keep]'))
    }
    const click = (): void => { if (outside) deselect(); outside = false }
    document.addEventListener('pointerdown', down, true)
    document.addEventListener('click', click, true)
    return () => { document.removeEventListener('pointerdown', down, true); document.removeEventListener('click', click, true) }
  }, [sel]) // eslint-disable-line react-hooks/exhaustive-deps

  const fillNames: FillNames = { first: (name) => t('amadeus.default.fillColumn', { name }), own: (name, option) => t('amadeus.default.fillColumnOf', { name, option }) }
  const actionsOf = (col: DbColumn): QuestionActions => ({
    title: (text) => { if (text !== titleOf(col)) editDb((d) => writeTitle(d, raw.id, col.id, text, ofNotes ? undefined : newNames.get(col.id))) },
    required: (on) => patch((f) => ({ required: on ? [...new Set([...(f.required ?? []), col.id])] : (f.required ?? []).filter((x) => x !== col.id) })),
    desc: (v) => patch((f) => ({ desc: put(f.desc, col.id, v || undefined) })),
    layout: (v) => patch((f) => ({ layout: put(f.layout, col.id, v) })),
    defaultValue: (v) => patch((f) => ({ defaults: put(f.defaults, col.id, v) })),
    convert: (type) => editAndTell((d) => convertColumn(d, col.id, { type, base: resolveBaseType(type) }), t('dbfe.did.convert', { type: colLabel(type) })),
    swap: (id) => { const label = titleOf(col) || undefined; editAndTell((d) => swapColumn(d, raw.id, col.id, id, label), '', true); setSel(id) },
    addOptions: (labels) => editDb((d) => addOptions(d, col.id, labels)),
    renameOption: (from, to) => editDb((d) => renameOption(d, col.id, from, to)),
    moveOption: (label, target, after) => editDb((d) => moveOption(d, col.id, label, target, after)),
    removeOption: (label) => editAndTell((d) => removeOption(d, col.id, label), t('dbfe.did.dropOption', { name: label })),
    optionColor: (label, color) => editDb((d) => ({ ...d, columns: d.columns.map((c) => (c.id === col.id ? { ...c, optionColors: withOptionColor(c.optionColors, label, color) } : c)) })),
    pickWhen: (source, option, on) => { if (!hold.when) editDb((d) => pickWhen(d, raw.id, col.id, source, option, on)) },
    lookWhen: (source) => { if (!hold.when) editDb((d) => lookWhen(d, raw.id, col.id, source)) },
    undoNew: () => undoNew(col.id),
    remove: () => {
      editAndTell(onView((columns, v) => withFields(columns, v, (v.form?.fields ?? []).filter((x) => x !== col.id))), t('dbfe.did.remove'))
      setSel(null)
      root.current?.focus({ preventScroll: true })
    },
    ...(ofNotes ? {} : {
      renameColumn: (name: string) => editDb((d) => renameKeepingTitles(d, col.id, freeName(d.columns, name, col.id))),
      duplicate: () => { const id = dbId(); editDb((d) => duplicateQuestion(d, raw.id, col.id, id, fillNames)); setSel(id); settleNew(id, col.id) },
    }),
    ...(ofNotes || localView ? {} : {
      fill: (on: boolean, option?: string) => {
        const id = dbId()
        if (hold.fill) return
        editDb((d) => {
          if (option !== undefined) return on ? openFill(d, raw.id, col.id, option, id, fillNames) : closeFill(d, raw.id, col.id, option)
          return openOther(d, raw.id, col.id, otherOption(d.columns.find((c) => c.id === col.id)?.options) ?? t('amadeus.default.otherOption'), id, fillNames)
        })
      },
      fillRequired: (option: string, on: boolean) => editDb((d) => requireFill(d, raw.id, col.id, option, on)),
      followUp: (option: string) => {
        const id = dbId()
        if (hold.when) return
        editDb((d) => { const name = nextColumnName(d.columns, (n) => t('amadeus.default.questionColumn', { n })); newNames.set(id, name); return addFollowUp(d, raw.id, col.id, option, { id, name }) })
        setSel(id); settleNew(id, col.id)
      },
    }),
  })

  // ── 拖动排序 ──
  const [drag, setDrag] = useState<{ id: string; to: number } | null>(null)
  // 松手时问卷可能已经被别处改过:记挨着哪道题,不记第几个
  const live = useRef<{ id: string; to: number; from: number; by?: { id: string; after: boolean }; grab: LandPoint } | null>(null)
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
    const rest = items().filter((el) => el.dataset.col !== d.id)
    const to = rest.filter((el) => { const r = el.getBoundingClientRect(); return e.clientY > r.top + r.height / 2 }).length
    d.to = to
    d.by = rest.length ? { id: (rest[to] ?? rest.at(-1)!).dataset.col!, after: !rest[to] } : undefined
    setDrag((x) => (x?.to === to ? x : { id: d.id, to }))
  }
  const endDrag = (e: ReactPointerEvent<HTMLElement>, commit: boolean): void => {
    const d = live.current
    live.current = null
    setDrag(null)
    if (!d?.by || !commit || d.to === d.from) return
    landing.current = { id: d.id, at: releasePoint(e, d.grab) }
    reorder(d.id, d.by.id, d.by.after)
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
    reorder(id, fields[at + by].id, by > 0)
  }
  /** 落点线画在哪道题上面(末尾 = fields.length)。 */
  const line = drag ? (() => { const rest = fields.filter((c) => c.id !== drag.id); const next = rest[drag.to]; return next ? fields.indexOf(next) : fields.length })() : -1

  const filled = fillCols(view) // 填空的列跟着选项走,也不当题目
  const unused = own.filter((c) => isFillable(c.type) && !fields.includes(c) && !filled.has(c.id))
  const questions = fields.map((c) => questionOf(view, c, own))
  const sourcesOf = (i: number): WhenSource[] => fields.slice(0, i).flatMap((c, k) => (questions[k]?.options?.length ? [{ id: c.id, title: titleOf(c) || c.name, options: questions[k]!.options! }] : []))
  const can = publish.kind === 'ok' && publish.live ? publish.live.features ?? [] : null
  const beyond = !!can && questions.some((q) => (q?.fill && !can.includes('fill')) || (q?.when && !can.includes('when')))
  return (
    <div className="amx-fe" ref={root} data-view={view.id} data-locked={locked || undefined} tabIndex={-1}
      onKeyDown={(e) => { if (e.key === 'Escape' && sel && !e.defaultPrevented) { e.preventDefault(); deselect() } }}>
      <div className="amx-fe-page">
        <EditText className="amx-fe-title" value={cfg.title ?? ''} placeholder={view.name || t('dbfe.title')} label={t('dbfe.title')} disabled={locked} onCommit={(v) => patch(() => ({ title: v || undefined }))} />
        <EditText className="amx-fe-intro" value={cfg.intro ?? ''} placeholder={t('dbfe.intro')} label={t('dbfe.intro')} disabled={locked} multiline onCommit={(v) => patch(() => ({ intro: v || undefined }))} />
        <PublishBar publish={publish} locked={locked} beyond={beyond} onPublish={onPublish} />
        {!fields.length && <div className="amx-fe-none">{t('dbfe.empty')}</div>}
        {fields.map((col, i) => {
          return (
            <Fragment key={col.id}>
              {line === i && <div className="amx-fe-line" aria-hidden />}
              <Question col={col} q={questions[i]} when={whenOf(own, view, col.id)} sources={sourcesOf(i)} title={titleOf(col)} on={sel === col.id} required={!!cfg.required?.includes(col.id)} desc={cfg.desc?.[col.id]} dragging={drag?.id === col.id} locked={locked} hold={hold}
                fixedType={ofNotes || col.id === db.columns[0]?.id} rows={rows} unused={unused} defaultValue={cfg.defaults?.[col.id]} Menu={Menu} colIcon={colIcon} colLabel={colLabel}
                onSelect={() => setSel(col.id)} act={actionsOf(col)}
                grip={{
                  onPointerDown: (e) => startDrag(e, col.id), onPointerMove: moveDrag, onPointerUp: (e) => endDrag(e, true),
                  onPointerCancel: (e) => endDrag(e, false), onKeyDown: (e) => gripKey(e, col.id),
                }} />
            </Fragment>
          )
        })}
        {line === fields.length && <div className="amx-fe-line" aria-hidden />}
        <button className="amx-fe-add" data-fe-keep disabled={locked} aria-haspopup="menu" aria-expanded={!!adding} onClick={(e) => setAdding(menuUnder(e.currentTarget))}>
          <Plus size={14} aria-hidden /> {t('dbfe.add')}
        </button>
        <div className="amx-fe-foot">
          <EditText className="amx-fe-submit" value={cfg.submitText ?? ''} placeholder={t('dbform.submit')} label={t('dbfe.submitText')} disabled={locked} onCommit={(v) => patch(() => ({ submitText: v || undefined }))} />
        </div>
      </div>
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

function PublishBar({ publish, locked, beyond, onPublish }: { publish: FormPublish; locked: boolean; /** 问卷用到了服务端还不认得的功能。 */ beyond: boolean; onPublish?: (e: ReactMouseEvent) => void }) {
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
        {beyond && <span data-warn>{t('dbfe.pub.old')}</span>}
      </span>
      {onPublish && <button className="amx-fe-bar-btn" data-fe-publish onClick={onPublish}>{t(live ? 'dbfe.pub.change' : 'dbfe.pub.publish')}</button>}
    </div>
  )
}
