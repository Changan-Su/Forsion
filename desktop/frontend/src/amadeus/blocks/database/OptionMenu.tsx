/** 单选 / 多选格子点开的选项菜单:选一项、搜索或新建;每项的「更多」里改名、换颜色、合并、删除,左边的柄拖动排序。 */
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { Plus } from 'lucide-react'
import { addOptions, mergeOption, moveOption, removeOption, renameOption } from '@amadeus-shared/db/options'
import type { CellValue, DbColumn, DbFile } from '@amadeus-shared/db/schema'
import { registerMessages, useI18n } from '../../../i18n'
import { dbIcon } from './databaseIcons'
import { OPTION_COLOR_NAMES, optionColorClass, optionColorOf, type OptionColorName } from './optionColors'
import './optionMenu.css'

registerMessages({
  'dbopt.more': { zh: '更多：{name}', en: 'More for “{name}”' },
  'dbopt.drag': { zh: '拖动或用上下键排序：{name}', en: 'Drag, or use the arrow keys, to reorder “{name}”' },
  'dbopt.unlisted': { zh: '不在选项里', en: 'Not in the list' },
  'dbopt.add': { zh: '加进选项', en: 'Add to the list' },
  'dbopt.name': { zh: '选项名称', en: 'Option name' },
  'dbopt.clash': { zh: '已经有「{name}」了。要并成一项，用下面的「合并到」。', en: '“{name}” already exists. Use “Merge into” to combine them.' },
  'dbopt.color': { zh: '颜色', en: 'Color' },
  'dbopt.auto': { zh: '自动', en: 'Automatic' },
  'dbopt.merge': { zh: '合并到', en: 'Merge into' },
  'dbopt.backTo': { zh: '返回「{name}」', en: 'Back to “{name}”' },
  'dbopt.mergeNote': { zh: '{n} 格会改成你选的这一项，「{name}」从列表里去掉。', en: '{n} cells change to the option you pick, and “{name}” leaves the list.' },
  'dbopt.delete': { zh: '删除选项', en: 'Delete option' },
  'dbopt.used': { zh: '{n} 格在用', en: 'Used in {n}' },
  'dbopt.keepText': { zh: '删掉后，格子里的字还留着。', en: 'Cells keep their text after you delete it.' },
})

export interface OptionTools {
  /** 每个选项几格在用;格子里有、列表里没有的也在内。 */
  usage: (colId: string) => Map<string, number>
  /** 改这一列的选项。给了提示文字就弹「… · 撤销」。 */
  edit: (fn: (d: DbFile) => DbFile, toast?: { key: string; vars: Record<string, string> }) => void
  /** 几处改动合成一步撤销(新建选项并选上它)。 */
  group: (act: () => void) => void
  /** 改名和合并要连格子一起改。笔记视图的格子在各篇笔记里,不给这两项。 */
  canRename: boolean
  /** 只能在现有选项里选:不给新建、排序和「更多」。 */
  fixed?: boolean
}

/** 单选点一下就关弹层:双击的第二下会落到弹层后面的格子上,把它又点开。在原地挡住紧跟着的那一下。 */
function eatSecondClick(at: { clientX: number; clientY: number }): void {
  const types = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'dblclick'] as const
  const stop = (e: Event): void => {
    const p = e as MouseEvent
    if (Math.abs(p.clientX - at.clientX) > 6 || Math.abs(p.clientY - at.clientY) > 6) return
    e.preventDefault(); e.stopImmediatePropagation()
  }
  for (const type of types) window.addEventListener(type, stop, true)
  setTimeout(() => { for (const type of types) window.removeEventListener(type, stop, true) }, 500)
}

type Page = { at: 'list' } | { at: 'more' | 'color' | 'merge'; name: string }

export function OptionMenu({ col, value, multi, tools, chip, onPick, onToggle, onCreate, onColor }: {
  col: DbColumn
  value: CellValue
  multi: boolean
  tools: OptionTools
  chip: (label: string, options?: string[], colors?: Record<string, string>) => string
  onPick: (label: string) => void
  onToggle: (label: string) => void
  onCreate: (label: string) => void
  onColor: (label: string, color?: OptionColorName) => void
}) {
  const { t } = useI18n()
  const [draft, setDraft] = useState('')
  const [page, setPage] = useState<Page>({ at: 'list' })
  const [active, setActive] = useState(0)
  const [drag, setDrag] = useState<{ name: string; over: string; after: boolean } | null>(null)
  const list = useRef<HTMLDivElement>(null)
  const listed = col.options ?? []
  const usage = tools.usage(col.id)
  const selected = multi ? (value as string[]) : typeof value === 'string' && value ? [value] : []
  const opts = [...new Set([...listed, ...selected, ...usage.keys()])]
  const needle = draft.trim()
  const filtered = opts.filter((option) => option.toLocaleLowerCase().includes(needle.toLocaleLowerCase()))
  const canCreate = !tools.fixed && !!needle && !opts.some((option) => option.toLocaleLowerCase() === needle.toLocaleLowerCase())
  const choices = filtered.length + (canCreate ? 1 : 0)
  const chipOf = (option: string) => <span className={`amx-db-chip ${chip(option, listed, col.optionColors)}`}>{option}</span>
  const choose = (index: number, at?: { clientX: number; clientY: number; detail: number }): void => {
    if (!multi && at?.detail) eatSecondClick(at)
    if (index === filtered.length && canCreate) { tools.group(() => onCreate(needle)); setDraft(''); setActive(0); return }
    const option = filtered[index]
    if (option !== undefined) { if (multi) onToggle(option); else onPick(option) }
  }
  useEffect(() => { list.current?.querySelector('[data-active]')?.scrollIntoView({ block: 'nearest' }) }, [active])

  const back = (to: Page): { onKeyDown: (e: ReactKeyboardEvent) => void } => ({ onKeyDown: (e) => {
    if (e.key === 'Escape' && !e.nativeEvent.isComposing) { e.preventDefault(); e.stopPropagation(); setPage(to) }
  } })
  if (page.at === 'color') {
    const picked = optionColorOf(page.name, col.optionColors)
    const pick = (color?: OptionColorName): void => { onColor(page.name, color); setPage({ at: 'more', name: page.name }) }
    return <div className="amx-db-type-menu" {...back({ at: 'more', name: page.name })}>
      <button type="button" autoFocus className="amx-db-opt amx-db-menu-back" onClick={() => setPage({ at: 'more', name: page.name })}>{dbIcon('moveLeft')}{t('dbopt.backTo', { name: page.name })}</button>
      <div className="amx-db-pop-sec">{t('dbopt.color')}</div>
      <div className="amx-db-pop-list">
        {[undefined, ...OPTION_COLOR_NAMES].map((color) => <button type="button" key={color ?? 'auto'} className="amx-db-opt" aria-pressed={picked === color} data-color={color ?? 'auto'} onClick={() => pick(color)}>
          <span className={`amx-db-opt-swatch ${color ? optionColorClass(color) : chip(page.name, listed)}`} aria-hidden />
          {color ? t(`dbembed.optColor.${color}`) : t('dbembed.optColorAuto')}
          {picked === color && <span className="amx-db-opt-check">{dbIcon('check')}</span>}
        </button>)}
      </div>
    </div>
  }
  if (page.at === 'merge') {
    const from = page.name
    return <div className="amx-db-type-menu" {...back({ at: 'more', name: from })}>
      <button type="button" autoFocus className="amx-db-opt amx-db-menu-back" onClick={() => setPage({ at: 'more', name: from })}>{dbIcon('moveLeft')}{t('dbopt.backTo', { name: from })}</button>
      <div className="amx-db-pop-sec">{t('dbopt.merge')}</div>
      <div className="amx-db-pop-list">
        {listed.filter((o) => o !== from).map((into) => <button type="button" key={into} className="amx-db-opt" data-merge={into} onClick={() => {
          tools.edit((d) => mergeOption(d, col.id, from, into), { key: 'dbundo.optMerged', vars: { from, to: into } })
          setPage({ at: 'list' })
        }}>{chipOf(into)}</button>)}
      </div>
      <p className="amx-db-opt-note">{t('dbopt.mergeNote', { n: usage.get(from) ?? 0, name: from })}</p>
    </div>
  }
  if (page.at === 'more') {
    const name = page.name, inList = listed.includes(name), used = usage.get(name) ?? 0, color = optionColorOf(name, col.optionColors)
    return <div className="amx-db-type-menu" {...back({ at: 'list' })}>
      <button type="button" autoFocus={!tools.canRename} className="amx-db-opt amx-db-menu-back" onClick={() => setPage({ at: 'list' })}>{dbIcon('moveLeft')}{t('dbembed.backToOptions')}</button>
      {tools.canRename && <NameField key={name} name={name} taken={(next) => next !== name && opts.includes(next)}
        onRename={(next) => { tools.edit((d) => renameOption(d, col.id, name, next)); setPage((cur) => (cur.at === 'more' && cur.name === name ? { at: 'more', name: next } : cur)) }} />}
      <div className="amx-db-pop-list">
        {!inList && <button type="button" className="amx-db-opt" data-act="add" onClick={() => tools.edit((d) => addOptions(d, col.id, [name]))}>{dbIcon('add')}{t('dbopt.add')}</button>}
        {inList && <button type="button" className="amx-db-opt" data-act="color" onClick={() => setPage({ at: 'color', name })}>
          {dbIcon('color')}{t('dbopt.color')}<span className="amx-db-opt-meta">{color ? t(`dbembed.optColor.${color}`) : t('dbopt.auto')}{dbIcon('submenu')}</span>
        </button>}
        {tools.canRename && listed.some((o) => o !== name) && <button type="button" className="amx-db-opt" data-act="merge" onClick={() => setPage({ at: 'merge', name })}>
          {dbIcon('merge')}{t('dbopt.merge')}<span className="amx-db-opt-meta">{dbIcon('submenu')}</span>
        </button>}
      </div>
      {inList && <>
        <hr className="amx-db-opt-sep" />
        <button type="button" className="amx-db-opt amx-db-opt-danger" data-act="delete" title={t('dbopt.keepText')} onClick={() => {
          tools.edit((d) => removeOption(d, col.id, name), { key: 'dbundo.optDeleted', vars: { name } })
          setPage({ at: 'list' })
        }}>{dbIcon('delete')}{t('dbopt.delete')}<span className="amx-db-opt-meta">{t('dbopt.used', { n: used })}</span></button>
        {used > 0 && <p className="amx-db-opt-note">{t('dbopt.keepText')}</p>}
      </>}
    </div>
  }

  const canDrag = !needle && !tools.fixed
  const grip = (option: string) => ({
    onPointerDown: (e: ReactPointerEvent<HTMLButtonElement>): void => {
      if (e.button !== 0) return
      e.preventDefault()
      e.currentTarget.setPointerCapture(e.pointerId)
      setDrag({ name: option, over: option, after: false })
    },
    onPointerMove: (e: ReactPointerEvent<HTMLButtonElement>): void => {
      if (!drag) return
      for (const row of list.current?.querySelectorAll<HTMLElement>('[data-option]') ?? []) {
        const r = row.getBoundingClientRect()
        if (e.clientY < r.top || e.clientY > r.bottom || !listed.includes(row.dataset.option!)) continue
        const over = row.dataset.option!, after = e.clientY > r.top + r.height / 2
        if (over !== drag.over || after !== drag.after) setDrag({ ...drag, over, after })
        break
      }
    },
    onPointerUp: (): void => {
      if (drag && drag.over !== drag.name) { const { name, over, after } = drag; tools.edit((d) => moveOption(d, col.id, name, over, after)) }
      setDrag(null)
    },
    onPointerCancel: (): void => setDrag(null),
    onKeyDown: (e: ReactKeyboardEvent): void => {
      const step = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0
      if (!step) return
      e.preventDefault()
      const target = listed[listed.indexOf(option) + step]
      if (target) tools.edit((d) => moveOption(d, col.id, option, target, step > 0))
    },
  })
  return (
    <>
      <input
        className="amx-db-pop-input amx-db-option-search" autoFocus
        aria-label={t('dbembed.searchOptions')} placeholder={t('dbembed.searchOptions')}
        value={draft} onChange={(event) => { setDraft(event.target.value); setActive(0) }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            setActive((current) => choices ? (current + (event.key === 'ArrowDown' ? 1 : choices - 1)) % choices : 0)
          } else if (event.key === 'Enter') { event.preventDefault(); choose(active) }
        }} />
      <div className="amx-db-pop-sec">{multi ? t('dbembed.optMulti') : t('dbembed.optSingle')}</div>
      <div className="amx-db-pop-list" ref={list} role="listbox" aria-multiselectable={multi} data-dragging={drag ? '' : undefined}>
        {filtered.map((option, index) => {
          const inList = listed.includes(option)
          return <div key={option} className="amx-db-opt-row" role="presentation" data-option={option} data-dragged={drag?.name === option || undefined}
            data-drop={drag && drag.over === option && drag.name !== option ? (drag.after ? 'after' : 'before') : undefined}>
            {canDrag && inList && <button type="button" className="amx-db-opt-grip" tabIndex={active === index ? 0 : -1} title={t('dbopt.drag', { name: option })} aria-label={t('dbopt.drag', { name: option })} {...grip(option)}>{dbIcon('grip')}</button>}
            <button type="button" className="amx-db-opt" role="option"
              aria-selected={selected.includes(option)} data-active={active === index || undefined}
              onMouseEnter={() => setActive(index)} onMouseDown={(event) => event.preventDefault()} onClick={(event) => choose(index, event)}>
              {multi && <span className="amx-db-opt-check" aria-hidden>{dbIcon(selected.includes(option) ? 'checked' : 'unchecked')}</span>}
              {chipOf(option)}
              {!inList && <span className="amx-db-opt-meta">{t('dbopt.unlisted')}</span>}
              {!multi && selected.includes(option) && <span className="amx-db-opt-check">{dbIcon('check')}</span>}
            </button>
            {!tools.fixed && <button type="button" className="amx-db-opt-more" title={t('dbopt.more', { name: option })} aria-label={t('dbopt.more', { name: option })}
              onMouseEnter={() => setActive(index)} onMouseDown={(event) => event.preventDefault()} onClick={() => setPage({ at: 'more', name: option })}>{dbIcon('more')}</button>}
          </div>
        })}
        {canCreate && <button className="amx-db-opt" data-active={active === filtered.length || undefined}
          onMouseEnter={() => setActive(filtered.length)} onMouseDown={(event) => event.preventDefault()} onClick={(event) => choose(filtered.length, event)}>
          <Plus size={14} />{t('dbembed.createOption', { name: needle })}
        </button>}
        {opts.length === 0 && !needle && <div className="amx-db-blank">{t('dbembed.optEmpty')}</div>}
      </div>
      {!multi && selected.length > 0 && <button className="amx-db-opt amx-db-opt-clear" onClick={(event) => { if (event.detail) eatSecondClick(event); onPick('') }}>{t('dbembed.clear')}</button>}
    </>
  )
}

function NameField({ name, taken, onRename }: { name: string; taken: (next: string) => boolean; onRename: (next: string) => void }) {
  const { t } = useI18n()
  const [draft, setDraft] = useState(name)
  const next = draft.trim(), clash = taken(next)
  const commit = (): void => { if (next && next !== name && !clash) onRename(next) }
  return <>
    <input className="amx-db-pop-input" autoFocus aria-label={t('dbopt.name')} aria-invalid={clash || undefined} value={draft}
      onChange={(e) => setDraft(e.target.value)} onBlur={commit}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return
        if (e.key === 'Enter') { e.preventDefault(); commit() }
        if (e.key === 'Escape') setDraft(name)
      }} />
    {clash && <p className="amx-db-opt-note" role="status">{t('dbopt.clash', { name: next })}</p>}
  </>
}
