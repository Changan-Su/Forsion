/**
 * What a call changed, or is about to change, in the setup of a table, as plain text: one line per change on the change card
 * (TableChangeCards) and on the approval card, there with the content that goes away and who uses it. Names come from the
 * user's table, so nothing here is a link or markup (see TableRowsView).
 */
import { useState, type ReactNode } from 'react'
import { AppWindow, CircleHelp, ClipboardList, Eye, Globe, Minus, Pencil, Plus, Sigma, Table2, Zap, type LucideIcon } from 'lucide-react'
import type { CellValue } from '../../../../../tangu-agent/src/contracts/db/types'
import type { DesignLine, DesignLoss, DesignUse, TableSetupApproval } from '../../../../../tangu-agent/src/contracts/tableChange'
import { registerMessages, useI18n } from '../../i18n'
import { cleanTableText } from '../../approvalReason'
import { chipTone } from './TableRowsView'
import '../../tangu/messages'
import './TableDesignView.css'

registerMessages({
  'tabledesign.type.text': { zh: '文本', en: 'text' },
  'tabledesign.type.number': { zh: '数字', en: 'number' },
  'tabledesign.type.checkbox': { zh: '勾选', en: 'checkbox' },
  'tabledesign.type.date': { zh: '日期', en: 'date' },
  'tabledesign.type.select': { zh: '单选', en: 'select' },
  'tabledesign.type.multiselect': { zh: '多选', en: 'multi-select' },
  'tabledesign.type.url': { zh: '链接', en: 'link' },
  'tabledesign.type.link': { zh: '关联表', en: 'relation' },
  'tabledesign.type.autonumber': { zh: '自动编号', en: 'auto number' },
  'tabledesign.type.created': { zh: '创建时间', en: 'created time' },
  'tabledesign.type.updated': { zh: '修改时间', en: 'modified time' },
  'tabledesign.view.table': { zh: '表格', en: 'table' },
  'tabledesign.view.list': { zh: '列表', en: 'list' },
  'tabledesign.view.board': { zh: '看板', en: 'board' },
  'tabledesign.view.calendar': { zh: '日历', en: 'calendar' },
  'tabledesign.view.gallery': { zh: '画廊', en: 'gallery' },
  'tabledesign.view.gantt': { zh: '甘特', en: 'gantt' },
  'tabledesign.view.chart': { zh: '图表', en: 'chart' },
  'tabledesign.view.form': { zh: '表单', en: 'form' },
  // `.ask` is the same line on an approval card, where it has not happened yet.
  'tabledesign.col+': { zh: '加了一列「{name}」', en: 'Added column “{name}”' },
  'tabledesign.col+.ask': { zh: '加一列「{name}」', en: 'Add column “{name}”' },
  'tabledesign.colname': { zh: '列名', en: 'Column name' },
  'tabledesign.coltype': { zh: '「{name}」从{from}换成{to}', en: 'Changed “{name}” from {from} to {to}' },
  'tabledesign.coltype.ask': { zh: '「{name}」从{from}换成{to}', en: 'Change “{name}” from {from} to {to}' },
  'tabledesign.colformat': { zh: '改了「{name}」的数字格式', en: 'Changed the number format of “{name}”' },
  'tabledesign.colformat.ask': { zh: '改「{name}」的数字格式', en: 'Change the number format of “{name}”' },
  'tabledesign.colmove': { zh: '「{name}」挪到「{by}」后面', en: 'Moved “{name}” behind “{by}”' },
  'tabledesign.colmove.ask': { zh: '「{name}」挪到「{by}」后面', en: 'Move “{name}” behind “{by}”' },
  'tabledesign.col-': { zh: '删了一列「{name}」', en: 'Deleted column “{name}”' },
  'tabledesign.col-.ask': { zh: '删掉一列「{name}」', en: 'Delete column “{name}”' },
  'tabledesign.col-empty': { zh: '删了空列「{name}」', en: 'Deleted empty column “{name}”' },
  'tabledesign.col-empty.ask': { zh: '删掉空列「{name}」', en: 'Delete empty column “{name}”' },
  'tabledesign.opt+': { zh: '「{name}」加了选项', en: 'New options in “{name}”' },
  'tabledesign.opt+.ask': { zh: '「{name}」加选项', en: 'New options in “{name}”' },
  'tabledesign.optname': { zh: '「{name}」的选项', en: 'Option of “{name}”' },
  'tabledesign.optmerge': { zh: '「{name}」合并选项', en: 'Merge in “{name}”' },
  'tabledesign.opt-': { zh: '「{name}」去掉了选项', en: 'Option removed from “{name}”' },
  'tabledesign.opt-.ask': { zh: '「{name}」去掉选项', en: 'Remove from “{name}”' },
  'tabledesign.optorder': { zh: '「{name}」的选项换了顺序', en: 'Reordered the options of “{name}”' },
  'tabledesign.optorder.ask': { zh: '给「{name}」的选项换顺序', en: 'Reorder the options of “{name}”' },
  'tabledesign.view+': { zh: '加了视图「{name}」', en: 'Added view “{name}”' },
  'tabledesign.view+.ask': { zh: '加视图「{name}」', en: 'Add view “{name}”' },
  'tabledesign.viewname': { zh: '视图名', en: 'View name' },
  'tabledesign.view~': { zh: '改了视图「{name}」', en: 'Changed view “{name}”' },
  'tabledesign.view~.ask': { zh: '改视图「{name}」', en: 'Change view “{name}”' },
  'tabledesign.view-': { zh: '删了视图「{name}」', en: 'Deleted view “{name}”' },
  'tabledesign.view-.ask': { zh: '删掉视图「{name}」', en: 'Delete view “{name}”' },
  'tabledesign.form~': { zh: '改了问卷「{name}」', en: 'Changed form “{name}”' },
  'tabledesign.form~.ask': { zh: '改问卷「{name}」', en: 'Change form “{name}”' },
  'tabledesign.q+': { zh: '加了一题「{name}」', en: 'Added question “{name}”' },
  'tabledesign.q+.ask': { zh: '加一题「{name}」', en: 'Add question “{name}”' },
  'tabledesign.q~': { zh: '改了「{name}」这一题', en: 'Changed question “{name}”' },
  'tabledesign.q~.ask': { zh: '改「{name}」这一题', en: 'Change question “{name}”' },
  'tabledesign.qlabel': { zh: '题目', en: 'Question' },
  'tabledesign.qmove': { zh: '「{name}」挪到第 {n} 题', en: 'Moved “{name}” to question {n}' },
  'tabledesign.qmove.ask': { zh: '「{name}」挪到第 {n} 题', en: 'Move “{name}” to question {n}' },
  'tabledesign.q-': { zh: '从问卷里拿掉「{name}」', en: 'Took “{name}” out of the form' },
  'tabledesign.q-.ask': { zh: '从问卷里拿掉「{name}」', en: 'Take “{name}” out of the form' },
  'tabledesign.dot': { zh: ' · ', en: ' · ' },
  'tabledesign.sep': { zh: '、', en: ', ' },
  'tabledesign.quoted': { zh: '「{name}」', en: '“{name}”' },
  'tabledesign.n.formulas': { zh: '{n} 条公式跟着改', en: '{n} formulas follow' },
  'tabledesign.n.formulasOne': { zh: '1 条公式跟着改', en: '1 formula follows' },
  'tabledesign.n.whole': { zh: '{n} 行原样过去', en: '{n} rows carry over' },
  'tabledesign.n.wholeOne': { zh: '1 行原样过去', en: '1 row carries over' },
  'tabledesign.n.content': { zh: '{n} 行有内容', en: '{n} rows with content' },
  'tabledesign.n.contentOne': { zh: '1 行有内容', en: '1 row with content' },
  'tabledesign.n.contentNone': { zh: '没有内容', en: 'no content' },
  'tabledesign.n.options': { zh: '共 {n} 个', en: '{n} in all' },
  'tabledesign.n.optionsOne': { zh: '共 1 个', en: '1 in all' },
  'tabledesign.n.follow': { zh: '{n} 行跟着改', en: '{n} rows follow' },
  'tabledesign.n.followOne': { zh: '1 行跟着改', en: '1 row follows' },
  'tabledesign.n.followNone': { zh: '没有行在用', en: 'no row uses it' },
  'tabledesign.n.keeps': { zh: '{n} 行在用，文字留着', en: '{n} rows use it and keep the text' },
  'tabledesign.n.keepsOne': { zh: '1 行在用，文字留着', en: '1 row uses it and keeps the text' },
  'tabledesign.n.keepsNone': { zh: '没有行在用', en: 'no row uses it' },
  'tabledesign.n.answers': { zh: '列和 {n} 份回答还在', en: 'column and {n} answers stay' },
  'tabledesign.n.answersOne': { zh: '列和 1 份回答还在', en: 'column and 1 answer stay' },
  'tabledesign.n.answersNone': { zh: '列还在', en: 'column stays' },
  'tabledesign.n.questions': { zh: '{n} 道题', en: '{n} questions' },
  'tabledesign.n.questionsOne': { zh: '1 道题', en: '1 question' },
  'tabledesign.n.place': { zh: '第 {n} 题', en: 'question {n}' },
  'tabledesign.where': { zh: '在「{name}」里', en: 'in “{name}”' },
  'tabledesign.by': { zh: '按{name}分', en: 'by {name}' },
  'tabledesign.what.required': { zh: '必填', en: 'required' },
  'tabledesign.what.optional': { zh: '改成选填', en: 'now optional' },
  'tabledesign.what.show_if': { zh: '满足条件才出现', en: 'shown on a condition' },
  'tabledesign.what.always': { zh: '每次都出现', en: 'always shown' },
  'tabledesign.what.ask_more': { zh: '选中后填空', en: 'fill-in for an option' },
  'tabledesign.what.moved': { zh: '换了位置', en: 'moved' },
  'tabledesign.what.title': { zh: '标题', en: 'title' },
  'tabledesign.what.intro': { zh: '说明', en: 'intro' },
  'tabledesign.what.submit_text': { zh: '提交按钮', en: 'submit button' },
  'tabledesign.what.group_by': { zh: '分组', en: 'grouping' },
  'tabledesign.what.date_column': { zh: '日期列', en: 'date column' },
  'tabledesign.what.end_column': { zh: '结束日期列', en: 'end date column' },
  'tabledesign.what.chart': { zh: '图的样子', en: 'chart kind' },
  'tabledesign.what.sum': { zh: '合计', en: 'total' },
  'tabledesign.what.filters': { zh: '筛选', en: 'filters' },
  'tabledesign.what.match': { zh: '筛选方式', en: 'filter mode' },
  'tabledesign.what.sort': { zh: '排序', en: 'sorting' },
  'tabledesign.what.hidden': { zh: '显示的列', en: 'shown columns' },
  'tabledesign.what.no_group_by': { zh: '去掉分组', en: 'grouping removed' },
  'tabledesign.what.no_sum': { zh: '去掉合计', en: 'total removed' },
  'tabledesign.what.no_end_column': { zh: '去掉结束日期列', en: 'end date column removed' },
  'tabledesign.what.no_filters': { zh: '去掉筛选', en: 'filters removed' },
  'tabledesign.what.no_match': { zh: '筛选方式', en: 'filter mode' },
  'tabledesign.what.no_sort': { zh: '去掉排序', en: 'sorting removed' },
  'tabledesign.what.no_hidden': { zh: '显示所有列', en: 'all columns shown' },
  'tabledesign.what.settings': { zh: '视图或问卷里用到它的设置一起去掉', en: 'views or forms that refer to it lose that setting' },
  'tabledesign.open': { zh: '{names} 原来的出现条件没有了，以后每次都问', en: '{names} lost the condition and will always be asked' },
  'tabledesign.more': { zh: '还有 {n} 处', en: '{n} more changes' },
  'tabledesign.moreOne': { zh: '还有 1 处', en: '1 more change' },
  'tabledesign.rows': { zh: '还有 {n} 行', en: '{n} more rows' },
  'tabledesign.rowsOne': { zh: '还有 1 行', en: '1 more row' },
  'tabledesign.rest': { zh: '另外 {n} 行原样过去', en: '{n} other rows carry over as they are' },
  'tabledesign.restOne': { zh: '另外 1 行原样过去', en: '1 other row carries over as it is' },
  'tabledesign.loss.delete': { zh: '会删掉的内容', en: 'What will be deleted' },
  'tabledesign.loss.deleteOf': { zh: '「{name}」里会删掉的内容', en: 'What will be deleted from “{name}”' },
  'tabledesign.loss.convert': { zh: '换过去会怎样', en: 'What it becomes' },
  'tabledesign.loss.convertOf': { zh: '「{name}」换过去会怎样', en: 'What “{name}” becomes' },
  'tabledesign.loss.blank': { zh: '显示为空，原文留着', en: 'shown as empty, the text is kept' },
  'tabledesign.loss.untitled': { zh: '（没有名字）', en: '(no name)' },
  'tabledesign.yes': { zh: '是', en: 'Yes' },
  'tabledesign.no': { zh: '否', en: 'No' },
  'tabledesign.thisCol': { zh: '这一列', en: 'this column' },
  'tabledesign.use.questionN': { zh: '问卷「{name}」的第 {n} 题会一起消失', en: 'Question {n} of form “{name}” goes with it' },
  'tabledesign.use.question': { zh: '问卷「{name}」的设置用到{col}', en: 'Form “{name}” uses {col}' },
  'tabledesign.use.formula': { zh: '公式「{name}」用到{col}，会算不出来', en: 'Formula “{name}” uses {col} and will stop working' },
  'tabledesign.use.lookup': { zh: '引用列「{name}」用到{col}，会变空', en: 'Lookup “{name}” uses {col} and will be empty' },
  'tabledesign.use.view': { zh: '视图「{name}」按{col}筛选、排序或分组', en: 'View “{name}” filters, sorts or groups by {col}' },
  'tabledesign.use.table': { zh: '表「{name}」用到{col}，会读不到', en: 'Table “{name}” uses {col} and will not find it' },
  'tabledesign.use.widget': { zh: '小组件「{name}」用到{col}，会读不到', en: 'Widget “{name}” uses {col} and will not find it' },
  'tabledesign.use.automation': { zh: '自动化「{name}」用到{col}，会停下来', en: 'Automation “{name}” uses {col} and will stop' },
  'tabledesign.unchecked': { zh: '还有别处没查到', en: 'Not every place could be checked' },
  'tabledesign.live.form': { zh: '这份问卷发布着，批准后填写的人马上看到', en: 'This form is published: people see the change as soon as you approve' },
  'tabledesign.live.view': { zh: '{names} 发布着，批准后打开链接的人马上看到', en: 'Published, so visitors see the change as soon as you approve: {names}' },
  'tabledesign.unknown.form': { zh: '没查到这份问卷有没有发布', en: 'Could not find out whether this form is published' },
  'tabledesign.unknown.view': { zh: '没查到 {names} 有没有发布', en: 'Could not find out whether this is published: {names}' },
})

type T = (key: string, vars?: Record<string, string | number>) => string
const name = (s: unknown): string => cleanTableText(String(s ?? ''))
/** `{key}One`, `{key}` or, for nothing, `{key}None` when there is one. */
const counted = (t: T, key: string, n: number | undefined, none = false): string => (!n ? (none ? t(`${key}None`) : '') : n === 1 ? t(`${key}One`) : t(key, { n }))
/** Types and settings a newer engine may add are shown as they come. */
const known = (t: T, key: string, raw: string): string => { const s = t(key); return s === key ? name(raw).replace(/_/g, ' ') : s }
const typeName = (t: T, x: string | undefined): string => known(t, `tabledesign.type.${x}`, x ?? '')

function noteOf(l: DesignLine, t: T): string {
  const note = noteBody(l, t), where = l.k.startsWith('q') && l.by ? l.by : l.k === 'colmove' ? l.to : undefined
  return where ? [note, t('tabledesign.where', { name: name(where) })].filter(Boolean).join(t('tabledesign.dot')) : note
}
function noteBody(l: DesignLine, t: T): string {
  const what = (l.what ?? []).filter((w) => w !== 'label').map((w) => known(t, `tabledesign.what.${w}`, w))
  const dot = (...s: string[]): string => s.filter(Boolean).join(t('tabledesign.dot'))
  switch (l.k) {
    case 'col+': return typeName(t, l.type)
    case 'colname': return counted(t, 'tabledesign.n.formulas', l.n)
    case 'coltype': return counted(t, 'tabledesign.n.whole', l.n)
    case 'col-': return counted(t, 'tabledesign.n.content', l.n, true)
    case 'opt+': return (l.n ?? 0) > (l.values?.length ?? 0) ? counted(t, 'tabledesign.n.options', l.n) : ''
    case 'optname': case 'optmerge': return counted(t, 'tabledesign.n.follow', l.n, true)
    case 'opt-': return dot(counted(t, 'tabledesign.n.keeps', l.n, true), ...what)
    case 'view+': return dot(known(t, `tabledesign.view.${l.type}`, l.type ?? ''), l.type === 'form' ? counted(t, 'tabledesign.n.questions', l.n) : l.by ? t('tabledesign.by', { name: name(l.by) }) : '')
    case 'view-': return known(t, `tabledesign.view.${l.type}`, l.type ?? '')
    case 'view~': case 'form~': case 'q~': return dot(...what)
    case 'q+': return dot(...what, l.n ? t('tabledesign.n.place', { n: l.n }) : '')
    case 'q-': return counted(t, 'tabledesign.n.answers', l.n, true)
    default: return ''
  }
}

const Chip = ({ l, value, old }: { l: DesignLine; value: string; old?: boolean }): ReactNode =>
  <span className={`trv-chip${old ? ' tdl-old' : ''}`} data-tone={chipTone({ id: '', name: '', type: 'select', chips: l.chips }, value)}>{name(value)}</span>
const Arrow = (): ReactNode => <span className="tdl-arrow" aria-hidden="true">→</span>

function Body({ l, ask, t }: { l: DesignLine; ask: boolean; t: T }): ReactNode {
  const kind = l.k === 'col-' && !l.n ? 'col-empty' : l.k
  const say = (key: string): string => {
    const vars = { name: name(l.name), from: typeName(t, l.from), to: typeName(t, l.to), by: name(l.by), n: l.n ?? 0 }
    const asked = `tabledesign.${key}.ask`, s = ask ? t(asked, vars) : asked
    return s === asked ? t(`tabledesign.${key}`, vars) : s
  }
  const renamed = (label: string): ReactNode => <>{t(label)} <s className="tdl-old">{name(l.name)}</s> <Arrow /> {name(l.to)}</>
  switch (l.k) {
    case 'colname': return renamed('tabledesign.colname')
    case 'viewname': return renamed('tabledesign.viewname')
    case 'q~': return l.to !== undefined ? renamed('tabledesign.qlabel') : say(kind)
    // The new name of an option has the colour of the old one.
    case 'optname': return <>{say(kind)} <Chip l={l} value={l.from ?? ''} old /> <Arrow /> <Chip l={{ ...l, chips: { [l.to ?? '']: l.chips?.[l.from ?? ''] ?? -1 } }} value={l.to ?? ''} /></>
    case 'optmerge': return <>{say(kind)} <Chip l={l} value={l.from ?? ''} old /> <Arrow /> <Chip l={l} value={l.to ?? ''} /></>
    case 'opt+': case 'opt-': return <>{say(kind)} {(l.values ?? []).map((v, i) => <Chip key={i} l={l} value={v} old={l.k === 'opt-'} />)}</>
    default: return say(kind)
  }
}

const iconOf = (k: DesignLine['k']): LucideIcon => (k.endsWith('+') ? Plus : k.endsWith('-') ? Minus : Pencil)

/** The lines. The first few, the rest unfold; `foot` sits at the right end below them. */
export function DesignLines({ lines, first = 5, ask = false, foot }: { lines: DesignLine[]; first?: number; ask?: boolean; foot?: ReactNode }) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const shown = open ? lines : lines.slice(0, first), left = lines.length - shown.length
  return (
    <div className="tdl" data-design-lines={shown.length}>
      <ul className="tdl-list">
        {shown.map((l, i) => {
          const Icon = iconOf(l.k), note = noteOf(l, t)
          return (
            <li key={i} className="tdl-line" data-kind={l.k}>
              <Icon size={14} className="tdl-ic" aria-hidden="true" />
              <div className="tdl-body">
                <span className="tdl-text"><Body l={l} ask={ask} t={t} /></span>
                {note && <span className="tdl-note">{note}</span>}
                {!!l.open?.length && <span className="tdl-open">{t('tabledesign.open', { names: l.open.map((n) => t('tabledesign.quoted', { name: name(n) })).join('') })}</span>}
              </div>
            </li>
          )
        })}
      </ul>
      {(left > 0 || foot) && (
        <div className="trv-foot">
          {left > 0 && <button type="button" className="trv-more" onClick={() => setOpen(true)}>{counted(t, 'tabledesign.more', left)}</button>}
          {foot && <span className="trv-foot-end">{foot}</span>}
        </div>
      )}
    </div>
  )
}

function Loss({ loss, named }: { loss: DesignLoss; named: boolean }) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const shown = open ? loss.rows : loss.rows.slice(0, loss.total > 5 ? 3 : 5), left = loss.total - shown.length
  const value = (v: CellValue): string => (typeof v === 'boolean' ? t(v ? 'tabledesign.yes' : 'tabledesign.no') : name(Array.isArray(v) ? v.join(', ') : v))
  const rest = counted(t, 'tabledesign.rows', left)
  return (
    <div className="trv" data-mode="ask" data-table-loss={loss.k}>
      <div className="trv-scroll">
        <table className="trv-table">
          <thead><tr><th scope="col">{name(loss.head)}</th><th scope="col">{t(`tabledesign.loss.${loss.k}${named ? 'Of' : ''}`, { name: name(loss.col) })}</th></tr></thead>
          <tbody>
            {shown.map((r, i) => (
              <tr key={i}>
                <td className="tdl-head">{r.title ? <span className="trv-val">{name(r.title)}</span> : <span className="trv-none">{t('tabledesign.loss.untitled')}</span>}</td>
                <td>{loss.k === 'delete' ? <span className="trv-val">{value(r.before)}</span>
                  : <span className="trv-edit"><span className="trv-old">{value(r.before)}</span><span className="trv-arrow" aria-hidden="true">→</span>{r.after === undefined ? <span className="tdl-muted">{t('tabledesign.loss.blank')}</span> : <span className="trv-new">{value(r.after)}</span>}</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {(left > 0 || !!loss.whole) && (
        <div className="trv-foot">
          {left > 0 && (shown.length < loss.rows.length ? <button type="button" className="trv-more" onClick={() => setOpen(true)}>{rest}</button> : <span>{rest}</span>)}
          {!!loss.whole && <span>{counted(t, 'tabledesign.rest', loss.whole)}</span>}
        </div>
      )}
    </div>
  )
}

const USE_ICON: Record<DesignUse['k'], LucideIcon> = { question: ClipboardList, formula: Sigma, lookup: Sigma, view: Eye, table: Table2, widget: AppWindow, automation: Zap }

/** The question of the card says it all when one column goes or changes its type: then only the content is listed. */
export const designAlone = (a: TableSetupApproval): DesignLoss | undefined => (a.lines.length === 1 && a.loss.length === 1 ? a.loss[0] : undefined)

/** The body of the approval card. */
export function DesignAsk({ table }: { table: TableSetupApproval }) {
  const { t } = useI18n()
  const alone = designAlone(table), columns = table.lines.filter((l) => l.k === 'col-').length
  const quoted = (list: string[]): string => list.map((n) => t('tabledesign.quoted', { name: name(n) })).join(t('tabledesign.sep'))
  const fact = (Icon: LucideIcon, text: string, key: string | number, attrs?: Record<string, string>): ReactNode => <li key={key} {...attrs}><Icon size={14} className="tdl-ic" aria-hidden="true" /><span>{text}</span></li>
  const facts = [
    ...table.uses.map((u, i) => fact(USE_ICON[u.k] ?? CircleHelp, t(`tabledesign.use.${u.k === 'question' && u.n ? 'questionN' : u.k}`, { name: name(u.name), n: u.n ?? 0, col: columns > 1 && u.col ? t('tabledesign.quoted', { name: name(u.col) }) : t('tabledesign.thisCol') }), i)),
    ...(table.unchecked ? [fact(CircleHelp, t('tabledesign.unchecked'), 'unchecked', { 'data-design-unchecked': '' })] : []),
    ...(table.published ? [fact(Globe, t(`tabledesign.${table.published.state}.${table.published.form && table.published.views.length === 1 ? 'form' : 'view'}`, { names: quoted(table.published.views) }), 'published', { 'data-design-published': table.published.state })] : []),
    ...(table.published?.maybe?.length ? [fact(CircleHelp, t('tabledesign.unknown.view', { names: quoted(table.published.maybe) }), 'maybe')] : []),
  ]
  return (
    <div className="tdl-ask">
      {!alone && <DesignLines lines={table.lines} ask />}
      {table.loss.map((l, i) => <Loss key={i} loss={l} named={!alone} />)}
      {facts.length > 0 && <ul className="tdl-facts">{facts}</ul>}
    </div>
  )
}

/** `从「报名问卷」删掉「联系方式」这一列`. */
export function designQuestion(a: TableSetupApproval, t: T): string {
  const cut = (x: string): string => { const s = name(x); return s.length > 120 ? `${s.slice(0, 120)}…` : s }
  const one = designAlone(a), table = cut(a.name)
  if (one?.k === 'delete') return t('approval.table.dropColumn', { name: table, col: cut(one.col) })
  if (one) return t('approval.table.convert', { name: table, col: cut(one.col), from: typeName(t, one.from), to: typeName(t, one.to) })
  return a.lines.length === 1 ? t('approval.table.designOne', { name: table }) : t('approval.table.design', { name: table, n: a.lines.length })
}
