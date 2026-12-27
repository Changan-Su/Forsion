/** 一道题的出现条件(问卷编辑页):题上方的一行小字,和题底点开的那句话。规则在 @amadeus-shared/db/formView 的 whenOf。 */
import { Fragment, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { Check, ChevronDown, CornerDownRight, Plus, Split, X } from 'lucide-react'
import type { FormWhen } from '@amadeus-shared/db/formView'
import { registerMessages, translate, useI18n } from '../../../i18n'
import { focusMenu, menuKeys, menuUnder, refocus, useMenuEsc, type FormMenu, type MenuAt } from './formMenu'

registerMessages({
  'dbfe.when.line': { zh: '「{q}」选了{picks}时显示', en: 'Shows when “{q}” is {picks}' },
  'dbfe.when.pick': { zh: '「{name}」', en: '“{name}”' },
  'dbfe.when.or': { zh: '或', en: ' or ' },
  'dbfe.when.only': { zh: '只在', en: 'Show only when' },
  'dbfe.when.is': { zh: '选了', en: 'is' },
  'dbfe.when.tail': { zh: '时显示', en: '' },
  'dbfe.when.question': { zh: '看哪道题', en: 'Question to check' },
  'dbfe.when.first': { zh: '选一项', en: 'Pick an option' },
  'dbfe.when.more': { zh: '再选一项', en: 'Add another' },
  'dbfe.when.drop': { zh: '去掉「{name}」', en: 'Remove “{name}”' },
  'dbfe.when.none': { zh: '前面没有带选项的选择题。加一道在它前面，才能设条件。', en: 'There is no select question with options above this one. Add one above it to set a condition.' },
})

/** 能当条件的题:排在前面的单选、多选。 */
export interface WhenSource { id: string; title: string; options: string[] }

export function WhenLine({ when, sources }: { when: FormWhen; sources: WhenSource[] }) {
  const { t } = useI18n()
  const picks = when.in.map((name) => t('dbfe.when.pick', { name })).join(translate('dbfe.when.or'))
  const text = t('dbfe.when.line', { q: sources.find((s) => s.id === when.id)?.title ?? '', picks })
  return <div className="amx-fe-why" title={text}><CornerDownRight size={13} aria-hidden /><span>{text}</span></div>
}

export function WhenEditor({ when, sources, Menu, onPick, onLook }: {
  when: FormWhen | undefined; sources: WhenSource[]; Menu: FormMenu
  /** 加一项或去一项。只交这一下,别处刚改的几项才不会被盖掉。 */
  onPick: (source: string, option: string, on: boolean) => void
  /** 换成看另一道题。 */
  onLook: (source: string) => void
}) {
  const { t } = useI18n()
  const [menu, setMenu] = useState<(MenuAt & { kind: 'question' | 'options' }) | null>(null)
  /** 还没选选项时先记着看哪道题。选了才写进问卷。 */
  const [looking, setLooking] = useState<string | null>(null)
  const root = useRef<HTMLDivElement>(null)
  /** 点开菜单的那个按钮可能已经没了(选满了、去掉了):焦点交给剩下的最后一个。 */
  const near = (i = Infinity) => (): HTMLElement | undefined => {
    const all = [...(root.current?.querySelectorAll<HTMLElement>('[data-when-pick] [data-when-drop], [data-when-add]') ?? [])]
    return all[Math.min(i, all.length - 1)]
  }
  const close = (): void => { setMenu(null); refocus(near()) }
  useMenuEsc(!!menu, close)
  const source = sources.find((s) => s.id === (when?.id ?? looking)) ?? sources.at(-1)
  if (!source) return <div className="amx-fe-cond" data-motion="enter">{t('dbfe.when.none')}</div>
  const picks = when?.in ?? []
  const toggle = (o: string, on: boolean): void => { setLooking(source.id); onPick(source.id, o, on) }
  const look = (s: WhenSource): void => {
    setMenu(null)
    if (s.id === source.id) return
    setLooking(s.id)
    if (when) onLook(s.id)
  }
  const openMenu = (kind: 'question' | 'options') => (e: ReactMouseEvent): void => setMenu({ kind, ...menuUnder(e.currentTarget) })
  return (
    <div className="amx-fe-cond" data-motion="enter" ref={root}>
      <Split size={13} aria-hidden />
      <span>{t('dbfe.when.only')}</span>
      <button className="amx-fe-chip" data-when-question title={t('dbfe.when.question')} aria-haspopup="menu" aria-expanded={menu?.kind === 'question'} onClick={openMenu('question')}><b>{source.title}</b><ChevronDown size={12} aria-hidden /></button>
      <span>{t('dbfe.when.is')}</span>
      {picks.map((o, i) => (
        <Fragment key={o}>
          {i > 0 && <span>{t('dbfe.when.or').trim()}</span>}
          <span className="amx-fe-chip" data-when-pick={o}>
            <button aria-haspopup="menu" aria-expanded={menu?.kind === 'options'} onClick={openMenu('options')}><b>{o}</b></button>
            <button data-when-drop title={t('dbfe.when.drop', { name: o })} aria-label={t('dbfe.when.drop', { name: o })} onClick={() => { toggle(o, false); refocus(near(i)) }}><X size={12} aria-hidden /></button>
          </span>
        </Fragment>
      ))}
      {picks.length < source.options.length && <button className="amx-fe-chip" data-when-add aria-haspopup="menu" aria-expanded={menu?.kind === 'options'} onClick={openMenu('options')}><Plus size={12} aria-hidden />{t(picks.length ? 'dbfe.when.more' : 'dbfe.when.first')}</button>}
      {t('dbfe.when.tail') && <span>{t('dbfe.when.tail')}</span>}
      {menu && (
        <Menu key={menu.kind} x={menu.x} y={menu.y} anchorTop={menu.anchorTop} onClose={close}>
          <div className="amx-db-pop-list" role="menu" aria-label={t(menu.kind === 'question' ? 'dbfe.when.question' : 'dbfe.when.first')} ref={focusMenu} onKeyDown={menuKeys}>
            {menu.kind === 'question'
              ? sources.map((s) => <button key={s.id} className="amx-db-opt" role="menuitemradio" data-look={s.id} aria-checked={s.id === source.id} onClick={() => look(s)}><span>{s.title}</span>{s.id === source.id && <Check className="amx-fe-tick" size={14} aria-hidden />}</button>)
              : source.options.map((o) => <button key={o} className="amx-db-opt" role="menuitemcheckbox" data-pick={o} aria-checked={picks.includes(o)} onClick={() => toggle(o, !picks.includes(o))}><span>{o}</span>{picks.includes(o) && <Check className="amx-fe-tick" size={14} aria-hidden />}</button>)}
          </div>
        </Menu>
      )}
    </div>
  )
}
