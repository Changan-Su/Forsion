// 选中文字上浮的行内格式工具栏(“快捷编辑”,参考 AFFiNE / Notion)。纯展示组件:
// 所有动作经 props 回调交给 MarkdownBlock 调 Milkdown 命令。按钮一律 onMouseDown+preventDefault,
// 按下不夺走编辑器选区/焦点(同 SlashMenu 项)。位置由 selectionToolbarPlugin 报的选区坐标 fixed 定位。
// 这是笔记里的「划线条」:一行 = 本视图的工具(AI ▾、转换为、格式、颜色、对齐)+ 每个视图都有的动作区
// (问 Tangu、翻译、⋯ 里的插件动作)。动作区的按钮是 @lcl/components 的 SelectionBarActions,和聊天、插件视图里那一条
// 同一份;谁在前由设置 → 外观的「划线菜单」定(缺省工具在前)。
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import { AlignCenter, AlignLeft, AlignRight, Languages, MessageCircle } from 'lucide-react'
import { SelectionBarActions, SelectionBarMoreList, type SelectionBarAction, type SelectionBarMoreNotice } from '@lcl/components'
import { useSelectionBarLive } from '../../../components/selectionBar/barModel'
import { ColorPalettePopover } from './ColorPalette'
import { highlightAppearance, textColorName } from './marks'
import { rectAnchor } from '@lcl/engine'
import { OverlayAt } from '../../lib/clampMenu'
import { registerMessages, useI18n } from '../../../i18n'
import { selectionBarOrder } from '../../../selectionActions'
import type { ToolbarShape } from './menuContext'
import type { SelFollow } from './wikiAutocomplete'

// ⚠️ 文案一律经组件内的 `t()` 求值(useI18n),**不要**换成模块级 `translate()`:
// 表格是模块作用域,模块级求值会把文案冻在加载时的语言上,切语言不再更新。
registerMessages({
  'itb.turnInto': { zh: '转换为…', en: 'Turn into…' },
  'itb.bold': { zh: '加粗', en: 'Bold' },
  'itb.italic': { zh: '斜体', en: 'Italic' },
  'itb.underline': { zh: '下划线', en: 'Underline' },
  'itb.strike': { zh: '删除线', en: 'Strikethrough' },
  'itb.code': { zh: '行内代码 (⌘E)', en: 'Inline code (⌘E)' },
  'itb.link': { zh: '链接', en: 'Link' },
  'itb.colorMenu': { zh: '文字 / 背景颜色', en: 'Text / background color' },
  'itb.clear': { zh: '清除格式', en: 'Clear formatting' },
  'itb.alignLeftTitle': { zh: '左对齐 (⌘⇧L)', en: 'Align left (⌘⇧L)' },
  'itb.alignLeft': { zh: '左对齐', en: 'Align left' },
  'itb.alignCenterTitle': { zh: '居中 (⌘⇧E)', en: 'Align center (⌘⇧E)' },
  'itb.alignCenter': { zh: '居中', en: 'Align center' },
  'itb.alignRightTitle': { zh: '右对齐 (⌘⇧R)', en: 'Align right (⌘⇧R)' },
  'itb.alignRight': { zh: '右对齐', en: 'Align right' },
  'itb.textColor': { zh: '文字颜色', en: 'Text color' },
  'itb.bgColor': { zh: '背景颜色', en: 'Background color' },
  'itb.color.default': { zh: '默认', en: 'Default' },
  'itb.color.red': { zh: '红', en: 'Red' },
  'itb.color.orange': { zh: '橙', en: 'Orange' },
  'itb.color.yellow': { zh: '黄', en: 'Yellow' },
  'itb.color.green': { zh: '绿', en: 'Green' },
  'itb.color.teal': { zh: '青', en: 'Teal' },
  'itb.color.blue': { zh: '蓝', en: 'Blue' },
  'itb.color.purple': { zh: '紫', en: 'Purple' },
  'itb.color.magenta': { zh: '品红', en: 'Magenta' },
  'itb.color.pink': { zh: '粉', en: 'Pink' },
  'itb.color.grey': { zh: '灰', en: 'Gray' },
  'itb.turn.text': { zh: '正文', en: 'Text' },
  'itb.turn.h1': { zh: '标题 1', en: 'Heading 1' },
  'itb.turn.h2': { zh: '标题 2', en: 'Heading 2' },
  'itb.turn.h3': { zh: '标题 3', en: 'Heading 3' },
  'itb.turn.h4': { zh: '标题 4', en: 'Heading 4' },
  'itb.turn.h5': { zh: '标题 5', en: 'Heading 5' },
  'itb.turn.h6': { zh: '标题 6', en: 'Heading 6' },
  'itb.turn.bullet': { zh: '无序列表', en: 'Bulleted list' },
  'itb.turn.ordered': { zh: '有序列表', en: 'Numbered list' },
  'itb.turn.todo': { zh: '待办', en: 'To-do' },
  'itb.turn.quote': { zh: '引用', en: 'Quote' },
  'itb.turn.fold': { zh: '折叠', en: 'Toggle' },
  'itb.turn.codeblock': { zh: '代码块', en: 'Code block' },
  'itb.turn.math': { zh: '公式', en: 'Equation' },
  'itb.askTangu': { zh: '问 Tangu', en: 'Ask Tangu' },
  'itb.askTanguTitle': { zh: '把选中的文字带到侧栏对话里问', en: 'Ask about the selection in the side chat' },
  'itb.ai': { zh: 'AI', en: 'AI' },
  'itb.aiTitle': { zh: '用 AI 改写选中的文字（先预览，确认后才写入）', en: 'Rewrite the selection with AI (preview first, nothing is written until you confirm)' },
  'itb.aiPlugins': { zh: '插件', en: 'Plugins' },
  'itb.translate': { zh: '翻译', en: 'Translate' },
  'itb.translateTitle': { zh: '翻译选中的文字（先预览，确认后才写入）', en: 'Translate the selection (preview first, nothing is written until you confirm)' },
  'itb.more': { zh: '更多', en: 'More' },
  'itb.aria': { zh: '文字格式', en: 'Text formatting' },
})

/** 「AI ▾」/「⋯」菜单的一项(评审 G3-07):宿主给好当前语言的文案。⋯ 里的是插件经 registerSelectionAction 注册的,可以带图标。 */
export interface ToolbarAiItem { id: string; label: string; icon?: ReactNode }

/** 动作区整份(2026-11-21 划线插件常驻):宿主那组 | 条上的插件 | ⋯(带钉、「还有 N 个放不下」)。和聊天那一条同一份排法
 *  (components/selectionBar/barModel.buildSelectionBarModel);每次画都现取,朗读三态 / 偏好变了跟着重画。 */
export interface ToolbarBarModel {
  actions: SelectionBarAction[]
  plugins: SelectionBarAction[]
  moreHost: SelectionBarAction[]
  more: SelectionBarAction[]
  notice?: SelectionBarMoreNotice
}

export type ToolbarAction =
  | 'bold'
  | 'italic'
  | 'underline'
  | 'strike'
  | 'code'
  | 'link'
  | 'clear'
  | 'text'
  | 'h1'
  | 'h2'
  | 'h3'
  | 'h4'
  | 'h5'
  | 'h6'
  | 'bullet'
  | 'ordered'
  | 'todo'
  | 'quote'
  | 'fold'
  | 'codeblock'
  | 'math'
  | 'alignLeft'
  | 'alignCenter'
  | 'alignRight'

/** 缺省 = 全部露出(老调用方不传 shape 时的形态)。 */
const FULL_SHAPE: ToolbarShape = { turnInto: true, format: true, link: true, color: true, align: true }

const TURN_INTO: Array<{ k: ToolbarAction; labelKey: string }> = [
  { k: 'text', labelKey: 'itb.turn.text' },
  { k: 'h1', labelKey: 'itb.turn.h1' },
  { k: 'h2', labelKey: 'itb.turn.h2' },
  { k: 'h3', labelKey: 'itb.turn.h3' },
  { k: 'h4', labelKey: 'itb.turn.h4' },
  { k: 'h5', labelKey: 'itb.turn.h5' },
  { k: 'h6', labelKey: 'itb.turn.h6' },
  { k: 'bullet', labelKey: 'itb.turn.bullet' },
  { k: 'ordered', labelKey: 'itb.turn.ordered' },
  { k: 'todo', labelKey: 'itb.turn.todo' },
  { k: 'quote', labelKey: 'itb.turn.quote' },
  { k: 'fold', labelKey: 'itb.turn.fold' },
  // AFFiNE 的 Turn into 矩阵里有代码块与公式(分割线被它显式过滤掉,只留在 slash 菜单)。
  { k: 'codeblock', labelKey: 'itb.turn.codeblock' },
  { k: 'math', labelKey: 'itb.turn.math' },
]
/** 「转换为」各项的文案键(宿主转换失败的提示里要说「转换为 X」)。 */
export const TURN_LABEL_KEYS: Partial<Record<ToolbarAction, string>> = Object.fromEntries(TURN_INTO.map((it) => [it.k, it.labelKey]))

/** Reuse the editor's palette rules instead of previewing the literal light-mode Markdown colors. */
function ColorPreview({ fg, bg, link }: { fg?: string; bg?: string; link?: boolean }) {
  const { name, ink } = bg ? highlightAppearance(bg) : {}
  const color = fg || (link ? 'var(--signal)' : bg ? 'var(--text)' : undefined)
  return <span data-amx-fg={fg || undefined} data-hlc={fg ? textColorName(fg) : undefined} style={{ color }}>
    {bg ? <mark className="itb-color-cur" data-hl={name} style={{ background: bg, '--amx-mark-ink': ink } as React.CSSProperties}>A</mark>
      : <span className="itb-color-cur">A</span>}
  </span>
}

export function InlineToolbar({
  left,
  top,
  bottom,
  paneLeft,
  paneRight,
  kind,
  active,
  align,
  shape = FULL_SHAPE,
  fg,
  bg,
  dir,
  onAct,
  onColor,
  onBg,
  onClose,
  onReturnFocus,
  onAsk,
  ai,
  bar,
  follow,
}: {
  left: number
  /** 选区行上沿(视口 px) */
  top: number
  /** 选区行下沿(视口 px):上方没空间时翻到它之下 */
  bottom: number
  /** 编辑器面板左右边(视口 px):横向夹在面板里、各留 8px(走查续六 6.8);缺省按视口。 */
  paneLeft?: number
  paneRight?: number
  /** 选区所在块的当前类型名(selectionToolbarPlugin 实时算);此前这里写死「正文」。 */
  kind: string
  /** 选区**全覆盖**的格式名(schema mark name);半覆盖不算,按钮显示未激活。 */
  active?: string[]
  /** 当前块对齐；跨块且不一致时缺省，不误点亮任何一个。 */
  align?: 'left' | 'center' | 'right'
  /** 这个上下文露哪几区(I-19,menuContext.toolbarShape 单源):代码块 / 单元格里不列点了无效或会劈表的按钮。 */
  shape?: ToolbarShape
  /** 选区处处相同的文字色 / 背景色:A▾ 上显示当前颜色。 */
  fg?: string
  bg?: string
  /** 拖选方向(selectionToolbarPlugin 报):有就顺着方向滑进,没有(双击 / 键盘)走菜单进场。只认挂上那一刻的,之后改格式重报不跟着变。 */
  dir?: 'forward' | 'backward'
  onAct: (a: ToolbarAction) => void
  onColor: (v: string) => void // '' = 清除文字色
  onBg: (v: string) => void // '' = 清除背景色
  onClose: () => void
  /** 焦点在工具栏里时按 Esc:关工具栏后把焦点还给编辑器(I-20)。 */
  onReturnFocus?: () => void
  /** 「问 Tangu」(评审 G3-04):宿主有侧栏对话时才传;不传 = 不出这个按钮(v3 块 / 整篇宿主 / 无对话的产品)。 */
  onAsk?: () => void
  /** 正文 AI(评审 G3-07):宿主能做时才传;选中一项(id)交给宿主开预览面板。不传 = 这几样都不出。
   *  items = 「AI ▾」里的改写动作(本视图的工具);translate = 动作区出「翻译」(id 'translate');more = ⋯ 里的插件动作。 */
  ai?: { items: ToolbarAiItem[]; translate?: boolean; more?: ToolbarAiItem[]; onPick: (id: string) => void }
  /** 动作区整份(给了就用它画动作区与 ⋯,不再看 onAsk / ai.translate / ai.more)。 */
  bar?: () => ToolbarBarModel
  /** 跟着那段字走(划线菜单方案 B):有它就每帧按选区现量摆位(left / top / bottom / pane* 只当初值),滚出可见区只藏不收;
   *  展开的面板往远离选区的一侧长,那一行不动。 */
  follow?: SelFollow
}) {
  const { t } = useI18n()
  useSelectionBarLive() // 朗读三态 / 偏好变了重画(bar() 每次现取)
  const anchor = useMemo(() => (follow ? rectAnchor(follow.owner, follow.rect) : null), [follow])
  useEffect(() => () => anchor?.dispose(), [anchor])
  const [enterDir] = useState(dir)
  const [panel, setPanel] = useState<'color' | 'turn' | 'ai' | 'more' | null>(null)
  const rootRef = useRef<HTMLDivElement | null>(null)
  /** 子面板是键盘打开的 → 打开后把焦点送进第一项(鼠标打开的不动焦点,编辑器选区照旧)。 */
  const panelByKey = useRef(false)

  // 键盘可达(I-20):编辑器里 Alt+F10 把焦点送进工具栏(宿主 keymap),工具栏内 ←→ / Home / End 移动,
  // Enter / 空格触发(原生 click,detail = 0),子面板里 ↑↓ 移动;Esc 先关子面板,再关工具栏并把焦点还给编辑器。
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && panel !== 'color') {
        if (document.querySelector('.plugin-popover[data-selection]:not([data-lcl-exit])')) return
        e.preventDefault()
        e.stopPropagation()
        const root = rootRef.current
        const inside = !!root && root.contains(document.activeElement)
        if (panel && inside) {
          const trigger = root!.querySelector<HTMLElement>(`[data-panel="${panel}"]`)
          setPanel(null)
          trigger?.focus()
          return
        }
        onClose()
        if (inside) onReturnFocus?.()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose, onReturnFocus, panel])

  useEffect(() => {
    if (!panel || panel === 'color' || !panelByKey.current) return
    panelByKey.current = false
    rootRef.current?.querySelector<HTMLElement>('.itb-panel button')?.focus()
  }, [panel])

  /** 全覆盖才点亮(半覆盖显示未激活 —— 与「再按一次是整段加粗」的语义一致)。 */
  const on = (mark: string): string => (active?.includes(mark) ? ' on' : '')

  // onMouseDown+preventDefault:保住选区/焦点(否则命令执行前编辑器已 blur、选区已丢)。
  const down = (fn: () => void) => (e: ReactMouseEvent): void => {
    e.preventDefault()
    fn()
  }
  /** 鼠标走 mousedown(保选区,既有仪器也按 mousedown 派发);键盘的 Enter / 空格是 detail = 0 的原生 click。
   *  两条入口互斥:鼠标点一下的 click 带 detail ≥ 1,不会再执行一遍。 */
  const act = (fn: () => void) => ({
    onMouseDown: down(fn),
    onClick: (e: ReactMouseEvent) => { if (e.detail === 0) fn() },
  })
  /** 开 / 关子面板;键盘打开的把焦点送进去。 */
  const toggle = (p: 'color' | 'turn' | 'ai') => ({
    onMouseDown: down(() => setPanel(panel === p ? null : p)),
    onClick: (e: ReactMouseEvent) => {
      if (e.detail !== 0) return
      panelByKey.current = panel !== p
      setPanel(panel === p ? null : p)
    },
    'aria-haspopup': 'menu' as const,
    'aria-expanded': panel === p,
    'data-panel': p,
  })
  /** 行内 ←→ / Home / End、子面板里 ↑↓ 在按钮间移动焦点(roving:只有首钮进 Tab 序,入口是 Alt+F10)。 */
  const onNav = (e: ReactKeyboardEvent<HTMLDivElement>): void => {
    const box = (e.target as HTMLElement).closest('.itb-row, .itb-panel')
    if (!box) return
    const inPanel = box.classList.contains('itb-panel')
    const keys = inPanel ? ['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft', 'Home', 'End'] : ['ArrowRight', 'ArrowLeft', 'Home', 'End']
    if (!keys.includes(e.key)) return
    // ⋯ 面板里每行右边的钉不进方向键序(鼠标点;键盘用户去设置里的管理表)
    const btns = [...box.querySelectorAll<HTMLElement>(inPanel ? ':scope > button, :scope > * > [role="menuitem"], :scope > .selbar-notice > button' : ':scope > button, :scope > * > button')]
    const i = btns.indexOf(document.activeElement as HTMLElement)
    const fwd = e.key === 'ArrowRight' || e.key === 'ArrowDown'
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? btns.length - 1 : i < 0 ? 0 : (i + (fwd ? 1 : -1) + btns.length) % btns.length
    e.preventDefault()
    e.stopPropagation()
    btns[next]?.focus()
  }

  // 动作区(每个视图都一样的那几枚):问 Tangu 把选区交给侧栏对话、翻译进预览卡,笔记一个字不动;⋯ 是插件动作。
  const model = bar?.()
  const shared: SelectionBarAction[] = model ? model.actions : [
    ...(onAsk ? [{ id: 'ask', label: t('itb.askTangu'), title: t('itb.askTanguTitle'), icon: <MessageCircle size={14} />, lead: true, onRun: onAsk }] : []),
    ...(ai?.translate ? [{ id: 'translate', label: t('itb.translate'), title: t('itb.translateTitle'), icon: <Languages size={14} />, onRun: () => ai.onPick('translate') }] : []),
  ]
  const more = model ? (model.more.length || model.moreHost.length ? model.more : null) : ai?.more?.length ? ai.more : null
  const actionZone = shared.length || more || model?.plugins.length ? (
    <SelectionBarActions
      actions={shared}
      plugins={model?.plugins}
      more={more ? {
        label: t('itb.more'),
        open: panel === 'more',
        onToggle: (byKey) => { panelByKey.current = byKey && panel !== 'more'; setPanel(panel === 'more' ? null : 'more') },
      } : undefined}
    />
  ) : null
  const actionsFirst = selectionBarOrder() === 'actions'

  return (
    // 摆位一律交给 OverlayAt:默认浮在选区上方,上面没地方才翻到下方(同 slash)。
    // ⚠️别改回「CSS transform: translate(-50%,-100%)」那套 —— pop-in 动画也动 transform,
    // 会把摆位覆盖掉 120ms:工具栏先出现在选区右下、动画结束才跳到文字上方(用户实报)。
    // 跟随(follow):锚点每帧现量;⋯ / AI ▾ / 转换为 / 颜色面板展开时 .itb-row 钉住不动,面板往远离选区的一侧长(data-grow)。
    <><OverlayAt className="inline-toolbar" x={left} y={bottom + 8} anchorTop={top - 8} prefer="above" center boundLeft={paneLeft} boundRight={paneRight} anchor={anchor} bounds={follow?.pane} keep=".itb-row" role="toolbar" aria-label={t('itb.aria')} data-testid="inline-toolbar" data-dir={enterDir} data-order={actionsFirst ? 'actions' : 'tools'} innerRef={(el) => { rootRef.current = el }} onKeyDown={onNav}>
      <div className="itb-row">
        {actionsFirst && actionZone && <>{actionZone}<span className="itb-sep" /></>}
        {ai && ai.items.length > 0 && (
          <>
            <button className="itb-btn itb-ask" title={t('itb.aiTitle')} data-act="ai" {...toggle('ai')}>{t('itb.ai')} ▾</button>
            <span className="itb-sep" />
          </>
        )}
        {shape.turnInto && (
          <>
            <button className="itb-btn itb-turn" title={t('itb.turnInto')} aria-label={`${t('itb.turnInto')} ${kind}`} {...toggle('turn')}>
              {kind} ▾
            </button>
            <span className="itb-sep" />
          </>
        )}
        {shape.format && (
          <>
            <button className={`itb-btn${on('strong')}`} style={{ fontWeight: 700 }} title={t('itb.bold')} data-act="bold" aria-label={t('itb.bold')} aria-pressed={!!active?.includes('strong')} {...act(() => onAct('bold'))}>B</button>
            <button className={`itb-btn${on('emphasis')}`} style={{ fontStyle: 'italic' }} title={t('itb.italic')} data-act="italic" aria-label={t('itb.italic')} aria-pressed={!!active?.includes('emphasis')} {...act(() => onAct('italic'))}>I</button>
            <button className={`itb-btn${on('amadeusUnderline')}`} style={{ textDecoration: 'underline' }} title={t('itb.underline')} data-act="underline" aria-label={t('itb.underline')} aria-pressed={!!active?.includes('amadeusUnderline')} {...act(() => onAct('underline'))}>U</button>
            <button className={`itb-btn${on('strike_through')}`} style={{ textDecoration: 'line-through' }} title={t('itb.strike')} data-act="strike" aria-label={t('itb.strike')} aria-pressed={!!active?.includes('strike_through')} {...act(() => onAct('strike'))}>S</button>
            <button className={`itb-btn${on('inlineCode')}`} title={t('itb.code')} data-act="code" aria-label={t('itb.code')} aria-pressed={!!active?.includes('inlineCode')} {...act(() => onAct('code'))}>&lt;/&gt;</button>
          </>
        )}
        {shape.link && <button className={`itb-btn${on('link')}`} title={t('itb.link')} aria-label={t('itb.link')} aria-pressed={!!active?.includes('link')} data-act="link" {...act(() => onAct('link'))}>🔗</button>}
        {(shape.format || shape.link) && <span className="itb-sep" />}
        {shape.color && (
          // A 字本身染上选区的当前文字色 / 背景色(处处相同时;I-19:此前看不出选中的字是什么颜色)。
          <button className="itb-btn itb-color" title={t('itb.colorMenu')} aria-label={t('itb.colorMenu')} data-fg={fg || undefined} data-bg={bg || undefined} {...toggle('color')}>
            <ColorPreview fg={fg} bg={bg} link={active?.includes('link')} /> ▾
          </button>
        )}
        <button className="itb-btn" title={t('itb.clear')} aria-label={t('itb.clear')} data-act="clear" {...act(() => onAct('clear'))}>T×</button>
        {shape.align && (
          <>
            <span className="itb-sep" />
            <button className={`itb-btn${align === 'left' ? ' on' : ''}`} title={t('itb.alignLeftTitle')} aria-label={t('itb.alignLeft')} aria-pressed={align === 'left'} data-act="alignLeft" {...act(() => onAct('alignLeft'))}><AlignLeft size={14} /></button>
            <button className={`itb-btn${align === 'center' ? ' on' : ''}`} title={t('itb.alignCenterTitle')} aria-label={t('itb.alignCenter')} aria-pressed={align === 'center'} data-act="alignCenter" {...act(() => onAct('alignCenter'))}><AlignCenter size={14} /></button>
            <button className={`itb-btn${align === 'right' ? ' on' : ''}`} title={t('itb.alignRightTitle')} aria-label={t('itb.alignRight')} aria-pressed={align === 'right'} data-act="alignRight" {...act(() => onAct('alignRight'))}><AlignRight size={14} /></button>
          </>
        )}
        {!actionsFirst && actionZone && <><span className="itb-sep" />{actionZone}</>}
      </div>

      {panel === 'turn' && (
        <div className="itb-panel" role="menu" aria-label={t('itb.turnInto')}>
          {TURN_INTO.map((item) => (
            <button
              key={item.k}
              className="itb-menu-item"
              role="menuitem"
              tabIndex={-1}
              {...act(() => {
                setPanel(null)
                onAct(item.k)
              })}
            >
              {t(item.labelKey)}
            </button>
          ))}
        </div>
      )}

      {panel === 'ai' && ai && (
        <div className="itb-panel itb-ai-menu" role="menu" data-testid="itb-ai-menu">
          {ai.items.map((it) => (
            <button key={it.id} className="itb-menu-item" role="menuitem" tabIndex={-1} data-ai={it.id} {...act(() => { setPanel(null); ai.onPick(it.id) })}>{it.label}</button>
          ))}
        </div>
      )}

      {/* ⋯:插件动作(2026-10-13 起从「AI ▾ → 插件」挪到这里;聊天、插件视图里的那一条也在同一个位置列它们)。 */}
      {panel === 'more' && model && more && (
        <div className="itb-panel itb-ai-menu" role="menu" aria-label={t('itb.more')} data-testid="selbar-more">
          <SelectionBarMoreList host={model.moreHost} plugins={model.more} heading={t('itb.aiPlugins')} notice={model.notice} onPicked={() => setPanel(null)} itemClass="itb-menu-item itb-more-item" />
        </div>
      )}
      {panel === 'more' && !model && ai && more && (
        <div className="itb-panel itb-ai-menu" role="menu" aria-label={t('itb.more')} data-testid="selbar-more">
          <div className="itb-color-head">{t('itb.aiPlugins')}</div>
          {more.map((it) => (
            <button key={it.id} className="itb-menu-item itb-more-item" role="menuitem" tabIndex={-1} data-ai={it.id} {...act(() => { setPanel(null); ai.onPick(it.id) })}>{it.icon}<span>{it.label}</span></button>
          ))}
        </div>
      )}

    </OverlayAt>
      {panel === 'color' && <ColorPalettePopover
        anchor={rootRef.current?.querySelector<HTMLElement>('[data-panel="color"]') ?? null}
        fallback={{ x: left, y: bottom + 8 }} initial="text" text={fg} fill={bg}
        onText={(value) => { setPanel(null); onColor(value) }}
        onFill={(value) => { setPanel(null); onBg(value) }}
        onClose={() => { setPanel(null); onReturnFocus?.() }}
      />}
    </>
  )
}
