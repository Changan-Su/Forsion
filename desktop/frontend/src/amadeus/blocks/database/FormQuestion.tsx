/**
 * 问卷编辑页里的一道题。选中以后设置就在题里:右上角题型和必填,题底一行小按钮。
 * 选中前后,题目、说明、选项的位置都不动:右上角的地方平时就留着,多出来的只往题底加。
 */
import { Fragment, useEffect, useRef, useState, type ClipboardEvent as ReactClipboardEvent, type DOMAttributes, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { Check, ChevronDown, ChevronLeft, CircleMinus, Columns3, Copy, Ellipsis, GripVertical, LayoutList, Palette, Pencil, PencilLine, Plus, Split, TextCursorInput, TextQuote, Trash2, TriangleAlert } from 'lucide-react'
import { land, dragGrab, releasePoint, type LandPoint } from '@lcl/engine/dropIndicator'
import { needsLook, previewConvert } from '@amadeus-shared/db/convert'
import { optionUsage } from '@amadeus-shared/db/options'
import type { CellValue, DbColumn, DbRow } from '@amadeus-shared/db/schema'
import type { FormQuestion, FormWhen } from '@amadeus-shared/db/formView'
import { SettingsSwitch } from '../../../components/SettingsPrimitives'
import { registerMessages, useI18n } from '../../../i18n'
import { FormControl, useAutoHeight, useStacked } from './FormControl'
import { FormDefaultInput } from './FormBody'
import { convertNotes, dropSpot, otherOption, pastedLabels } from './formEditorLogic'
import { undoDirection } from './dbUndoKeys'
import { focusMenu, menuKeys, menuUnder, refocus, useMenuEsc, type FormMenu, type MenuAt } from './formMenu'
import { WhenEditor, WhenLine, type WhenSource } from './FormWhen'
import { OPTION_COLOR_NAMES, optionColorClass, optionColorOf, type OptionColorName } from './optionColors'
import { resolveBaseType } from './propertyTypes'

registerMessages({
  'dbfe.untitled': { zh: '这道题问什么', en: 'Ask a question' },
  'dbfe.type': { zh: '题型', en: 'Question type' },
  'dbfe.required': { zh: '必填', en: 'Required' },
  'dbfe.desc': { zh: '说明', en: 'Description' },
  'dbfe.descPlaceholder': { zh: '写给填写人看的提示', en: 'A hint for people filling this in' },
  'dbfe.layout': { zh: '选项摆法', en: 'Options layout' },
  'dbfe.layout.tiles': { zh: '平铺', en: 'Tiles' },
  'dbfe.layout.stacked': { zh: '竖排', en: 'Stacked' },
  'dbfe.layout.menu': { zh: '下拉', en: 'Dropdown' },
  'dbfe.layout.list': { zh: '列表', en: 'List' },
  'dbfe.default': { zh: '默认值', en: 'Default value' },
  'dbfe.savesTo': { zh: '存进：{name}', en: 'Saves to: {name}' },
  'dbfe.columnName': { zh: '列名', en: 'Column name' },
  'dbfe.swapTo': { zh: '改存到别的列', en: 'Save to another column' },
  'dbfe.noSwap': { zh: '没有别的列可以换', en: 'No other column to use' },
  'dbfe.duplicate': { zh: '复制', en: 'Duplicate' },
  'dbfe.remove': { zh: '移出问卷', en: 'Remove from form' },
  'dbfe.removeHint': { zh: '列和已有的数据都留着', en: 'The column and its data stay' },
  'dbfe.addOption': { zh: '添加选项', en: 'Add option' },
  'dbfe.optionName': { zh: '选项名称', en: 'Option name' },
  'dbfe.addOther': { zh: '添加「其他」', en: 'Add “Other”' },
  'dbfe.opt.more': { zh: '「{name}」的更多操作', en: 'More for “{name}”' },
  'dbfe.opt.rename': { zh: '改名', en: 'Rename' },
  'dbfe.opt.color': { zh: '换颜色', en: 'Change color' },
  'dbfe.opt.colorOf': { zh: '「{name}」的颜色', en: 'Color of “{name}”' },
  'dbfe.opt.fill': { zh: '选中后填空', en: 'Ask for details' },
  'dbfe.opt.follow': { zh: '选了它，追问一题', en: 'Add a follow-up question' },
  'dbfe.opt.fillRequired': { zh: '必须填写', en: 'Required' },
  'dbfe.opt.fillRequiredOf': { zh: '选了「{name}」必须填写', en: 'Details for “{name}” are required' },
  'dbfe.opt.back': { zh: '回到「{name}」', en: 'Back to “{name}”' },
  'dbfe.hold': { zh: '读到发布状态以后才能改填空和条件', en: 'You can change fill-ins and conditions once the publish status loads' },
  'dbfe.when': { zh: '显示条件', en: 'Condition' },
  'dbfe.move': { zh: '拖动调整顺序，也可以按上下方向键', en: 'Drag to reorder, or press the up and down arrows' },
  'dbfe.appOnly': { zh: '这种列只能在应用里填，公开的问卷里不会出现', en: 'This type can only be filled in inside the app. It never appears in the public form.' },
  'dbfe.opt.used': { zh: '{n} 份回答选了它，回答会留着。', en: 'Picked in {n} of the answers. Those answers stay.' },
  'dbfe.opt.remove': { zh: '删除选项', en: 'Remove option' },
  'dbfe.opt.keep': { zh: '先不删', en: 'Keep it' },
  'dbfe.opt.clash': { zh: '已经有「{to}」了。要把「{from}」并进去吗？', en: '“{to}” already exists. Merge “{from}” into it?' },
  'dbfe.opt.clashUsed': { zh: '已经有「{to}」了。要把「{from}」并进去吗？选了它的 {n} 份回答会跟着改。', en: '“{to}” already exists. Merge “{from}” into it? The answers that picked it will change too ({n}).' },
  'dbfe.opt.merge': { zh: '合并', en: 'Merge' },
  'dbfe.opt.noMerge': { zh: '先不改', en: 'Leave it' },
  'dbfe.conv.first': { zh: '{filled} 格里有 {n} 格选了多项，换成{type}后只显示第一项，其余的换回来还在。', en: '{n} of {filled} cells have several options picked. As {type}, only the first one shows. Change it back to see the rest.' },
  'dbfe.conv.digits': { zh: '{filled} 格里有 {n} 格还写着别的字，换成{type}后只显示数字，原文换回来还在。', en: '{n} of {filled} cells contain other text too. As {type}, only the number shows. Change it back to see the full text.' },
  'dbfe.conv.none': { zh: '{filled} 格里有 {n} 格换不成{type}，原来的字会留着。', en: '{n} of {filled} cells can’t become {type}. Their original text is kept.' },
  'dbfe.conv.many': { zh: '会多出 {n} 个选项，这些更像是随便写的文字。', en: 'This would add {n} options. They look more like free text.' },
  'dbfe.conv.go': { zh: '换成{type}', en: 'Change to {type}' },
  'dbfe.conv.no': { zh: '先不换', en: 'Not now' },
})

/** 能对外填的题型。换题型和添加新题都从这里挑。 */
export const NEW_TYPES = ['text', 'number', 'select', 'multiselect', 'calendarDate', 'checkbox', 'url'] as const
/** 就地改的文字:失焦或回车提交,Esc 退回。看起来就是最后的样子。needed = 不能清空,清空了退回原来的。
 *  onCommit 返回 false = 没收下,框里也退回原来的。 */
export function EditText({ value, placeholder, label, className, disabled, multiline, needed, autoFocus, onCommit, onFocus, onLeave, onEnter, onPaste, onUndo }: {
  value: string; placeholder: string; label: string; className: string; disabled?: boolean; multiline?: boolean; needed?: boolean; autoFocus?: boolean
  onCommit: (v: string) => void | false; onFocus?: () => void; onLeave?: () => void
  /** 回车提交以后(缺 = 焦点回到这道题上)。 */
  onEnter?: () => void
  onPaste?: (e: ReactClipboardEvent<HTMLTextAreaElement>) => void
  /** 字还没改过就按了撤销。返回 true = 撤掉了别的,输入框自己不用再退。 */
  onUndo?: () => boolean
}) {
  const [draft, setDraft] = useState(value)
  const last = useRef(value)
  const sent = useRef<string | null>(null) // 交出去了、新值还没传回来
  if (last.current !== value) { last.current = value; sent.current = null; setDraft(value) }
  const el = useRef<HTMLTextAreaElement>(null)
  useAutoHeight(el, draft)
  useEffect(() => { if (autoFocus) el.current?.focus() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const commit = (): void => {
    const v = draft.trim()
    if (v === sent.current) return
    if (v === value.trim() || (!v && needed) || onCommit(v) === false) setDraft(value)
    else sent.current = v
  }
  // 切页签、关页签时输入框直接没了,收不到失焦:走之前交出去
  const leave = useRef(commit)
  leave.current = commit
  useEffect(() => () => leave.current(), [])
  /** 退出编辑。焦点留在题上:再按一次 Esc 才轮到「取消选中」,键盘撤销也还认得出是在这张表里。 */
  const done = (at: HTMLElement): void => { at.blur(); at.closest<HTMLElement>('.amx-fe-q, .amx-fe')?.focus({ preventScroll: true }) }
  return (
    <textarea ref={el} className={`amx-fe-text ${className}`} rows={1} onFocus={onFocus} value={draft} placeholder={placeholder} aria-label={label} disabled={disabled} onPaste={onPaste}
      onChange={(e) => { sent.current = null; setDraft(multiline ? e.target.value : e.target.value.replace(/\s*\n\s*/g, ' ')) }}
      onBlur={() => { commit(); onLeave?.() }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return
        const at = e.currentTarget
        if (onUndo && draft === value && undoDirection(e.nativeEvent) === 'undo' && onUndo()) { e.preventDefault(); return }
        if (e.key === 'Enter' && !(multiline && (e.shiftKey || matchMedia('(pointer: coarse)').matches))) { e.preventDefault(); if (onEnter) { at.blur(); onEnter() } else done(at) }
        if (e.key === 'Escape') { e.preventDefault(); setDraft(value); requestAnimationFrame(() => done(at)) }
      }} />
  )
}

export type Grip = Pick<DOMAttributes<HTMLElement>, 'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel' | 'onKeyDown'>

/** 选中的题能做的事。都由 FormEditor 按最新的表去改。 */
export interface QuestionActions {
  title: (text: string) => void
  required: (on: boolean) => void
  desc: (text: string) => void
  layout: (v: 'tiles' | 'menu') => void
  defaultValue: (v: CellValue | undefined) => void
  convert: (type: string) => void
  swap: (colId: string) => void
  addOptions: (labels: string[]) => void
  renameOption: (from: string, to: string) => void
  moveOption: (label: string, target: string, after: boolean) => void
  removeOption: (label: string) => void
  optionColor: (label: string, color?: OptionColorName) => void
  /** 出现条件里加一项或去一项;去掉最后一项 = 一直显示。 */
  pickWhen: (source: string, option: string, on: boolean) => void
  /** 条件换成看另一道题。 */
  lookWhen: (source: string) => void
  /** 题目没改过时按了撤销:这道题是刚加的就退掉它。 */
  undoNew: () => boolean
  remove: () => void
  /** 行来自笔记的表没有这两样。 */
  renameColumn?: (name: string) => void
  duplicate?: () => void
  /** 选中后填空、追问都要在表里加一列:行来自笔记的表和临时视图没有,已经开着的填空只显示。option 缺 = 「其他」,没有就加上。 */
  fill?: (on: boolean, option?: string) => void
  fillRequired?: (option: string, on: boolean) => void
  followUp?: (option: string) => void
}

export function Question({ col, q, when, sources, title, desc, on, required, dragging, locked, hold, fixedType, rows, unused, defaultValue, Menu, colIcon, colLabel, onSelect, grip, act }: {
  col: DbColumn; q: FormQuestion | null; when: FormWhen | undefined
  /** 排在前面、能拿来设条件的题。 */
  sources: WhenSource[]
  title: string; desc?: string; on: boolean; required: boolean; dragging: boolean; locked: boolean
  /** 表里缺着填空或条件、发布状态又没读到:可能是丢了,先不让改这两样,免得盖掉留下的那份。 */
  hold: { fill: boolean; when: boolean }
  /** 题型不能换:表的首列、行来自笔记的表。 */
  fixedType: boolean
  rows: DbRow[]
  /** 还没放进问卷的列,「存进」可以换过去。 */
  unused: DbColumn[]
  defaultValue: CellValue | undefined
  Menu: FormMenu; colIcon: (type: string) => ReactNode; colLabel: (type: string) => string
  onSelect: () => void; grip: Grip; act: QuestionActions
}) {
  const { t } = useI18n()
  const [menu, setMenu] = useState<(MenuAt & { kind: 'type' | 'layout' | 'column' }) | null>(null)
  const [describing, setDescribing] = useState(false)
  const [defaulting, setDefaulting] = useState(false)
  const [conditioning, setConditioning] = useState(false)
  const [pending, setPending] = useState<string | null>(null)
  useMenuEsc(!!menu, () => setMenu(null))
  useEffect(() => { if (!on) { setMenu(null); setDescribing(false); setDefaulting(false); setConditioning(false); setPending(null) } }, [on])
  useEffect(() => setPending(null), [col.type])

  const picks = q?.type === 'select' || q?.type === 'multiselect'
  const answer = useRef<HTMLDivElement>(null)
  const stacked = useStacked(answer, q?.options ?? [], picks && q?.layout !== 'menu')
  const canConvert = !!q && !fixedType
  const target = (type: string) => ({ type, base: resolveBaseType(type) })
  const pickType = (type: string): void => {
    setMenu(null)
    if (type === col.type) { setPending(null); return }
    if (needsLook(previewConvert(rows, col, target(type)))) setPending(type)
    else act.convert(type)
  }
  const notes = on && pending ? convertNotes(previewConvert(rows, col, target(pending))) : []
  const openMenu = (kind: 'type' | 'layout' | 'column') => (e: ReactMouseEvent): void => setMenu({ kind, ...menuUnder(e.currentTarget) })
  const layoutName = q?.layout === 'menu' ? (q.type === 'multiselect' ? 'dbfe.layout.list' : 'dbfe.layout.menu') : stacked ? 'dbfe.layout.stacked' : 'dbfe.layout.tiles'
  const stop = (e: ReactMouseEvent): void => e.stopPropagation()

  return (
    <div className="amx-fe-q" data-col={col.id} data-on={on || undefined} data-dragging={dragging || undefined} data-child={!!when || undefined} data-fe-keep tabIndex={-1}
      onClick={() => { if (!locked) onSelect() }}>
      <button className="amx-fe-grip" title={t('dbfe.move')} aria-label={t('dbfe.move')} disabled={locked} {...grip} onClick={stop}><GripVertical size={14} aria-hidden /></button>
      {when && <WhenLine when={when} sources={sources} />}
      <div className="amx-fe-body">
        <div className="amx-fe-head">
          <EditText className="amx-fe-label" value={title} placeholder={t('dbfe.untitled')} label={t('dbfe.untitled')} disabled={locked} needed onFocus={onSelect} onCommit={act.title} onUndo={act.undoNew} />
          {required && <span className="amx-fe-req" aria-label={t('dbfe.required')}>*</span>}
        </div>
        {on && (desc || describing)
          ? <EditText className="amx-fe-desc" value={desc ?? ''} placeholder={t('dbfe.descPlaceholder')} label={t('dbfe.desc')} multiline autoFocus={describing} onCommit={act.desc} onLeave={() => setDescribing(false)} />
          : desc && <div className="amx-fe-desc">{desc}</div>}
        {notes.length > 0 && (
          <Note go={t('dbfe.conv.go', { type: colLabel(pending!) })} no={t('dbfe.conv.no')} onGo={() => { setPending(null); act.convert(pending!) }} onNo={() => setPending(null)}>
            {notes.map((n) => t(`dbfe.conv.${n.kind}`, { n: n.n, filled: n.filled, type: colLabel(pending!) })).join(' ')}
          </Note>
        )}
        <div className="amx-fe-answer" ref={answer}>
          {!q ? <div className="amx-fe-apponly">{colIcon(col.type)}{t('dbfe.appOnly')}</div>
            : on && picks ? <OptionList col={col} q={q} stacked={stacked} rows={rows} hold={hold} canRename={!!act.renameColumn} Menu={Menu} act={act} />
              : <div className="amx-fe-preview" inert><FormControl q={q} value={q.value} disabled /></div>}
        </div>
        {on && <>
          {defaulting && <div className="amx-fe-default" onClick={stop}><span>{t('dbfe.default')}</span><FormDefaultInput col={col} value={defaultValue} onChange={act.defaultValue} /></div>}
          <div className="amx-fe-tools" onClick={stop}>
            <button className="amx-fe-btn" data-fe-type disabled={!canConvert} title={t('dbfe.type')} aria-haspopup="menu" aria-expanded={menu?.kind === 'type'} onClick={openMenu('type')}>
              {colIcon(col.type)}<span>{colLabel(col.type)}</span>{canConvert && <ChevronDown size={12} aria-hidden />}
            </button>
            <span className="amx-fe-reqset"><span aria-hidden>{t('dbfe.required')}</span><SettingsSwitch checked={required} label={t('dbfe.required')} onChange={act.required} /></span>
          </div>
          {conditioning && !hold.when && <div onClick={stop}><WhenEditor when={when} sources={sources} Menu={Menu} onPick={act.pickWhen} onLook={act.lookWhen} /></div>}
          <div className="amx-fe-acts" onClick={stop}>
            {!desc && !describing && <button className="amx-fe-btn" data-fe-desc onClick={() => setDescribing(true)}><TextQuote size={13} aria-hidden /><span>{t('dbfe.desc')}</span></button>}
            <button className="amx-fe-btn" data-fe-when disabled={hold.when} title={hold.when ? t('dbfe.hold') : undefined} data-off={!sources.length || undefined} aria-expanded={conditioning} onClick={() => setConditioning(!conditioning)}><Split size={13} aria-hidden /><span>{t('dbfe.when')}</span></button>
            {picks && <button className="amx-fe-btn" data-fe-layout title={t('dbfe.layout')} aria-haspopup="menu" aria-expanded={menu?.kind === 'layout'} onClick={openMenu('layout')}><LayoutList size={13} aria-hidden /><span>{t(layoutName)}</span><ChevronDown size={12} aria-hidden /></button>}
            <button className="amx-fe-btn" data-fe-default aria-expanded={defaulting} onClick={() => setDefaulting(!defaulting)}><PencilLine size={13} aria-hidden /><span>{t('dbfe.default')}</span></button>
            <button className="amx-fe-btn" data-fe-column aria-haspopup="menu" aria-expanded={menu?.kind === 'column'} onClick={openMenu('column')}><Columns3 size={13} aria-hidden /><span>{t('dbfe.savesTo', { name: col.name })}</span><ChevronDown size={12} aria-hidden /></button>
            <span className="amx-fe-ends">
              {act.duplicate && <button className="amx-fe-btn" data-fe-duplicate onClick={act.duplicate}><Copy size={13} aria-hidden /><span>{t('dbfe.duplicate')}</span></button>}
              <button className="amx-fe-btn" data-fe-remove title={t('dbfe.removeHint')} onClick={act.remove}><CircleMinus size={13} aria-hidden /><span>{t('dbfe.remove')}</span></button>
            </span>
            {menu && (
              <Menu key={menu.kind} x={menu.x} y={menu.y} anchorTop={menu.anchorTop} onClose={() => setMenu(null)}>
                {menu.kind === 'type' && <div className="amx-db-pop-list">
                  {NEW_TYPES.map((ty) => <button key={ty} className="amx-db-opt" data-type={ty} aria-pressed={ty === col.type} onClick={() => pickType(ty)}>{colIcon(ty)}<span>{colLabel(ty)}</span>{ty === col.type && <Check className="amx-fe-tick" size={14} aria-hidden />}</button>)}
                </div>}
                {menu.kind === 'layout' && <div className="amx-db-pop-list">
                  {(['tiles', 'menu'] as const).map((v) => (
                    <button key={v} className="amx-db-opt" data-layout={v} aria-pressed={q?.layout === v} onClick={() => { setMenu(null); if (q?.layout !== v) act.layout(v) }}>
                      <span>{t(v === 'tiles' ? 'dbfe.layout.tiles' : q?.type === 'multiselect' ? 'dbfe.layout.list' : 'dbfe.layout.menu')}</span>{q?.layout === v && <Check className="amx-fe-tick" size={14} aria-hidden />}
                    </button>
                  ))}
                </div>}
                {menu.kind === 'column' && <>
                  {act.renameColumn && <><div className="amx-db-pop-sec">{t('dbfe.columnName')}</div>
                    <EditText className="amx-fe-colname" value={col.name} placeholder={t('dbfe.columnName')} label={t('dbfe.columnName')} needed onCommit={act.renameColumn} onEnter={() => setMenu(null)} /></>}
                  <div className="amx-db-pop-sec">{t(unused.length ? 'dbfe.swapTo' : 'dbfe.noSwap')}</div>
                  {unused.length > 0 && <div className="amx-db-pop-list">
                    {unused.map((c) => <button key={c.id} className="amx-db-opt" data-swap={c.id} onClick={() => { setMenu(null); act.swap(c.id) }}>{colIcon(c.type)}<span>{c.name}</span></button>)}
                  </div>}
                </>}
              </Menu>
            )}
          </div>
        </>}
      </div>
    </div>
  )
}

/** 题里展开的一条说明,带「照做 / 先不」两个按钮。 */
function Note({ go, no, onGo, onNo, children }: { go: string; no: string; onGo: () => void; onNo: () => void; children: ReactNode }) {
  return (
    <div className="amx-fe-note" role="alert" onClick={(e) => e.stopPropagation()}>
      <TriangleAlert size={14} aria-hidden /><span>{children}</span>
      <button data-go onClick={onGo}>{go}</button><button data-no onClick={onNo}>{no}</button>
    </div>
  )
}

/** 选中的选择题:按填写时的摆法画,文字点开就改,左边的手柄排序。 */
function OptionList({ col, q, stacked, rows, hold, canRename, Menu, act }: {
  col: DbColumn; q: FormQuestion; stacked: boolean; rows: DbRow[]; hold: { fill: boolean; when: boolean }
  /** 行来自笔记的表:答案写在笔记里,改名带不动它们,所以不给改。 */
  canRename: boolean
  Menu: FormMenu
  act: QuestionActions
}) {
  const { t } = useI18n()
  const options = q.options ?? [], multi = q.type === 'multiselect', dropdown = q.layout === 'menu' && !multi
  const usage = optionUsage({ version: 4, name: '', columns: [col], rows }, col.id)
  const picked = new Set(Array.isArray(q.value) ? q.value.map(String) : q.value === undefined ? [] : [String(q.value)])
  const [ask, setAsk] = useState<{ on: string; to?: string } | null>(null) // to = 改成了已有的名字;缺 = 要删
  const box = useRef<HTMLDivElement>(null)
  const adder = useRef<HTMLInputElement>(null)
  const items = (): HTMLElement[] => [...(box.current?.querySelectorAll<HTMLElement>('.amx-fe-opt') ?? [])]

  const rename = (from: string, to: string): void | false => {
    if (options.includes(to) || usage.has(to)) { setAsk({ on: from, to }); return false }
    act.renameOption(from, to)
  }
  const drop = (o: string): void => { if (usage.get(o)) setAsk({ on: o }); else gone(o, () => act.removeOption(o)) }
  const moreOf = (el: HTMLElement | undefined): HTMLElement | null | undefined => el?.querySelector<HTMLElement>('.amx-fe-optmore')
  const optionEl = (o: string): HTMLElement | undefined => items().find((x) => x.dataset.option === o)
  /** 做完以后 o 这一项就没了:焦点交给 to,没说就给补到它位置上的那一项,一项都不剩就给题底的按钮。 */
  const gone = (o: string, run: () => void, to?: string): void => {
    const i = options.indexOf(o), acts = box.current?.closest('.amx-fe-q')
    run()
    refocus(() => { const all = items(); return moreOf((to !== undefined && optionEl(to)) || all[Math.min(i, all.length - 1)]) ?? acts?.querySelector<HTMLElement>('.amx-fe-acts button:not(:disabled)') })
  }

  // ── 每一项的「更多」 ──
  const [menu, setMenu] = useState<(MenuAt & { on: string; coloring?: boolean }) | null>(null)
  useMenuEsc(!!menu, () => setMenu((m) => (m?.coloring ? { ...m, coloring: false } : null)))
  const fillOf = (o: string) => q.fill?.find((f) => f.option === o)
  const openMore = (o: string) => (e: ReactMouseEvent): void => setMenu({ ...menuUnder(e.currentTarget), x: e.currentTarget.getBoundingClientRect().right, on: o })
  /** 先收起菜单再做:菜单收起时会把焦点还给按钮,改名要晚它一步。 */
  const from = (run: (o: string) => void) => (): void => { const o = menu!.on; setMenu(null); run(o) }
  const other = otherOption(options)

  // ── 拖动排序 ──
  const [spot, setSpot] = useState<{ index: number; after: boolean } | null>(null)
  const [held, setHeld] = useState<string | null>(null)
  // 拖着的时候选项可能被别处改了:记名字不记位置
  const live = useRef<{ label: string; grab: LandPoint; over: { label: string; after: boolean } | null } | null>(null)
  const landing = useRef<{ label: string; at?: LandPoint } | null>(null)
  const column = stacked || q.layout === 'menu'
  const start = (e: ReactPointerEvent<HTMLElement>, o: string): void => {
    if (e.button !== 0) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    ;(document.activeElement as HTMLElement | null)?.blur?.() // 先存下正在改的字;按住手柄不会让它失焦
    live.current = { label: o, grab: dragGrab(optionEl(o)!, e), over: null }
    setHeld(o)
  }
  const move = (e: ReactPointerEvent<HTMLElement>): void => {
    const d = live.current
    if (!d) return
    const all = items(), at = dropSpot(all.map((x) => x.getBoundingClientRect()), e.clientX, e.clientY, column)
    d.over = at && { label: all[at.index].dataset.option!, after: at.after }
    setSpot((now) => (now?.index === at?.index && now?.after === at?.after ? now : at))
  }
  const end = (e: ReactPointerEvent<HTMLElement>, commit: boolean): void => {
    const d = live.current
    live.current = null
    setSpot(null); setHeld(null)
    if (!d?.over || !commit || d.over.label === d.label) return
    landing.current = { label: d.label, at: releasePoint(e, d.grab) }
    act.moveOption(d.label, d.over.label, d.over.after) // 其中一项已经不在了,moveOption 不动
  }
  const key = (e: ReactKeyboardEvent, i: number): void => {
    const by = e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : 0
    if (!by || !options[i + by]) return
    e.preventDefault()
    landing.current = { label: options[i] }
    act.moveOption(options[i], options[i + by], by > 0)
  }
  useEffect(() => {
    const l = landing.current
    if (!l) return
    landing.current = null
    const el = items()[options.indexOf(l.label)]
    if (l.at) land(el, l.at)
    else el?.querySelector<HTMLElement>('.amx-fe-optgrip')?.focus()
  }, [options.join('\n')]) // eslint-disable-line react-hooks/exhaustive-deps

  // ── 添加 ──
  const [draft, setDraft] = useState('')
  const add = (): void => { if (draft.trim()) act.addOptions([draft]); setDraft('') }
  const leave = useRef(add)
  leave.current = add
  useEffect(() => () => leave.current(), [])
  const pasteInto = (e: ReactClipboardEvent<HTMLInputElement | HTMLTextAreaElement>, take: (labels: string[], el: HTMLInputElement | HTMLTextAreaElement) => void): void => {
    const text = e.clipboardData.getData('text/plain')
    if (!/[\r\n]/.test(text.trim())) return // 一行就当普通粘贴
    e.preventDefault()
    take(pastedLabels(text), e.currentTarget)
  }

  return <>
    {dropdown && <div inert><FormControl q={q} value={q.value} disabled /></div>}
    <div ref={box} className="fq-tiles amx-fe-opts" data-menu={(q.layout === 'menu') || undefined} data-dropdown={dropdown || undefined} data-stacked={stacked || undefined} data-column={column || undefined}>
      {options.map((o, i) => (
        <Fragment key={i}>
          <div className="fq-tile amx-fe-opt" data-option={o} data-fill={fillOf(o) ? '' : undefined} data-on={(!dropdown && picked.has(o)) || undefined} data-held={held === o || undefined} data-drop={spot?.index === i ? (spot.after ? 'after' : 'before') : undefined}>
            <button className="amx-fe-optgrip" title={t('dbfe.move')} aria-label={t('dbfe.move')} onKeyDown={(e) => key(e, i)}
              onPointerDown={(e) => start(e, o)} onPointerMove={move} onPointerUp={(e) => end(e, true)} onPointerCancel={(e) => end(e, false)}><GripVertical size={12} aria-hidden /></button>
            {!dropdown && <i className="fq-mark" data-multi={multi || undefined} aria-hidden />}
            {canRename
              ? <EditText className="amx-fe-optname" value={o} placeholder={t('dbfe.optionName')} label={t('dbfe.optionName')} needed onCommit={(v) => rename(o, v)} onEnter={() => adder.current?.focus()}
                  onPaste={(e) => pasteInto(e, act.addOptions)} />
              : <span>{o}</span>}
            {fillOf(o) && <>
              <span className="amx-fe-optfill" data-motion="enter">{t('dbq.fill')}</span>
              {act.fillRequired
                ? <span className="amx-fe-optreq"><span aria-hidden>{t('dbfe.opt.fillRequired')}</span><SettingsSwitch checked={fillOf(o)!.required} label={t('dbfe.opt.fillRequiredOf', { name: o })} onChange={(on) => act.fillRequired!(o, on)} /></span>
                : fillOf(o)!.required && <span className="amx-fe-optreq">{t('dbfe.opt.fillRequired')}</span>}
            </>}
            <button className="amx-fe-optmore" title={t('dbfe.opt.more', { name: o })} aria-label={t('dbfe.opt.more', { name: o })} aria-haspopup="menu" aria-expanded={menu?.on === o} onClick={openMore(o)}><Ellipsis size={14} aria-hidden /></button>
          </div>
          {ask?.on === o && (ask.to === undefined
            ? <Note go={t('dbfe.opt.remove')} no={t('dbfe.opt.keep')} onGo={() => { setAsk(null); gone(o, () => act.removeOption(o)) }} onNo={() => { setAsk(null); refocus(() => moreOf(optionEl(o))) }}>{t('dbfe.opt.used', { n: usage.get(o) ?? 0 })}</Note>
            : <Note go={t('dbfe.opt.merge')} no={t('dbfe.opt.noMerge')} onGo={() => { setAsk(null); gone(o, () => act.renameOption(o, ask.to!), ask.to) }} onNo={() => { setAsk(null); refocus(() => moreOf(optionEl(o))) }}>
                {t(usage.get(o) ? 'dbfe.opt.clashUsed' : 'dbfe.opt.clash', { from: o, to: ask.to, n: usage.get(o) ?? 0 })}
              </Note>)}
        </Fragment>
      ))}
    </div>
    <div className="amx-fe-optadds">
      <label className="amx-fe-optnew">
        <Plus size={14} aria-hidden />
        <input ref={adder} value={draft} placeholder={t('dbfe.addOption')} aria-label={t('dbfe.addOption')} onChange={(e) => setDraft(e.target.value)} onBlur={add}
          onPaste={(e) => pasteInto(e, (labels, el) => {
            const at = el.selectionStart ?? draft.length, to = el.selectionEnd ?? at
            act.addOptions([draft.slice(0, at) + labels[0], ...labels.slice(1, -1), labels.at(-1)! + draft.slice(to)])
            setDraft('')
          })}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return
            if (e.key === 'Enter') { e.preventDefault(); add() }
            if (e.key === 'Escape') { e.preventDefault(); setDraft(''); const at = e.currentTarget; requestAnimationFrame(() => at.closest<HTMLElement>('.amx-fe-q')?.focus({ preventScroll: true })) }
          }} />
      </label>
      {act.fill && !(other && fillOf(other)) && <button className="amx-fe-btn" data-fe-other disabled={hold.fill} title={hold.fill ? t('dbfe.hold') : undefined} onClick={() => { act.fill!(true); refocus(() => moreOf(items().at(-1))) }}><Plus size={14} aria-hidden /><span>{t('dbfe.addOther')}</span></button>}
    </div>
    {menu && (
      <Menu key={menu.on} x={menu.x} y={menu.y} anchorTop={menu.anchorTop} alignEnd onClose={() => setMenu(null)}>
        {menu.coloring ? <div key="color" role="menu" aria-label={t('dbfe.opt.colorOf', { name: menu.on })} ref={focusMenu} onKeyDown={menuKeys}>
          <button className="amx-db-opt amx-db-menu-back" role="menuitem" data-do="back" onClick={() => setMenu({ ...menu, coloring: false })}><ChevronLeft size={14} aria-hidden /><span>{t('dbfe.opt.back', { name: menu.on })}</span></button>
          <div className="amx-db-pop-sec" aria-hidden>{t('dbfe.opt.colorOf', { name: menu.on })}</div>
          <div className="amx-db-pop-list">
            {[undefined, ...OPTION_COLOR_NAMES].map((c) => <button key={c ?? 'auto'} className="amx-db-opt" role="menuitemradio" data-color={c ?? 'auto'} aria-checked={optionColorOf(menu.on, col.optionColors) === c} onClick={from((o) => act.optionColor(o, c))}>
              {c && <span className={`amx-db-opt-swatch ${optionColorClass(c)}`} aria-hidden />}<span>{t(c ? `dbembed.optColor.${c}` : 'dbembed.optColorAuto')}</span>
              {optionColorOf(menu.on, col.optionColors) === c && <Check className="amx-fe-tick" size={14} aria-hidden />}
            </button>)}
          </div>
        </div> : <div key="more" className="amx-db-pop-list amx-fe-optmenu" role="menu" aria-label={t('dbfe.opt.more', { name: menu.on })} ref={focusMenu} onKeyDown={menuKeys}>
          {canRename && <button className="amx-db-opt" role="menuitem" data-do="rename" onClick={from((o) => requestAnimationFrame(() => { const at = items()[options.indexOf(o)]?.querySelector('textarea'); at?.focus(); at?.select() }))}><Pencil size={14} aria-hidden /><span>{t('dbfe.opt.rename')}</span></button>}
          <button className="amx-db-opt" role="menuitem" data-do="color" onClick={() => setMenu({ ...menu, coloring: true })}><Palette size={14} aria-hidden /><span>{t('dbfe.opt.color')}</span></button>
          {act.fill && <button className="amx-db-opt" data-do="fill" role="menuitemcheckbox" disabled={hold.fill} title={hold.fill ? t('dbfe.hold') : undefined} aria-checked={!!fillOf(menu.on)} onClick={from((o) => act.fill!(!fillOf(o), o))}><TextCursorInput size={14} aria-hidden /><span>{t('dbfe.opt.fill')}</span><span className={`settings-switch amx-fe-tick${fillOf(menu.on) ? ' active' : ''}`} aria-hidden><span /></span></button>}
          {act.followUp && <button className="amx-db-opt" role="menuitem" data-do="follow" disabled={hold.when} title={hold.when ? t('dbfe.hold') : undefined} onClick={from((o) => act.followUp!(o))}><Split size={14} aria-hidden /><span>{t('dbfe.opt.follow')}</span></button>}
          <button className="amx-db-opt" role="menuitem" data-do="drop" onClick={from(drop)}><Trash2 size={14} aria-hidden /><span>{t('dbfe.opt.remove')}</span></button>
        </div>}
      </Menu>
    )}
  </>
}
