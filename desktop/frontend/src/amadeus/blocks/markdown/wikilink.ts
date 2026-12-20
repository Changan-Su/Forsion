// [[Page Name]] 实况双链(与公式实况预览 mathLivePreview.ts 同款的逐行显隐):
//  · 光标**不在**该行 → 隐藏 [[ ]] 源码,就地渲染成异色双链;点渲染出的链接 → 跳转目标笔记。
//  · 光标**回到**该行 → 整行露出字面 [[note]] 源码可编辑;此时点它**不跳转**(普通文本 / 只定位光标)。
// 链接始终是 .md 里的字面文本(零 schema、零序列化改动,round-trip、Obsidian 可读)。
// 图片嵌入 `![[pic.png|200]]` 是“难源码编辑块”:点一下选中整体并保留渲染(独占段落提升为
// paragraph NodeSelection,行内图片选精确文本范围),加选中环与右缘缩放把手;光标经过不露源码,
// 只有悬停右上角 `</>` 显式打开。复制事件另补桌面原生附件 flavor,外部 App 能直接粘文件。
// 应用 / 窗口引用 `[[app://…|名字]]` / `[[window://…|标题]]`(契约 shared/appRefs.ts)借同一套逐行显隐,但不是笔记链接:
// 渲染成聊天同款的芯片(应用图标 + 名字,窗口关了 / 这台设备上没有就变灰),点它切到那个应用 / 窗口 —— 见 appRefWidget。
import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { $prose } from '@milkdown/kit/utils'
import { NodeSelection, Plugin, PluginKey, TextSelection, type EditorState } from '@milkdown/kit/prose/state'
import type { Node as ProseNode } from '@milkdown/kit/prose/model'
import { Decoration, DecorationSet, type EditorView } from '@milkdown/kit/prose/view'
import { WIKILINK_RE, linkTarget } from '@amadeus-shared/links'
import { isPdfLinkInner, parseBlockSubpath, parseMediaLinkInner, splitLinkInner } from '@amadeus-shared/pdfLink'
import { toAssetUrl } from '@amadeus-shared/assets'
import { buildBlockString } from './mathLivePreview'
import { inlinePreviewMarks, marksKey } from './inlinePreviewMarks'
import { scanObsidian } from './inlineTextSpans'
import { embedSourceKey } from './embedSource'
import { editorFocused } from './editorFocus'
import { attachSourceButton, revealSource } from './sourceToggle'
import { attachResizeHandle } from '../../lib/imageResize'
import { normalizeTextAlignment } from './paragraphIndent'
import { armWikiImageToolbar, refreshShownToolbar, syncWikiImageSheet, type WikiImageOpts } from './wikiImageToolbar'
import { armImageDrag } from './imageDrag'
import { watchBrokenImage } from './brokenMedia'
import { FILE_ICON, IMG_EXT_RE, fileIconKind } from './fileIcon'
import { parseAppRefInner, type AppRef } from '../../../../../shared/appRefs'
import { AppRefChip } from '../../../components/appRefs'
import { HostLocaleProvider } from '../../../i18n'
import { inlinePreviewCaret } from './inlinePreviewCaret'

function fileIconEl(kind: keyof typeof FILE_ICON): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('class', 'wikilink-ic')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  svg.innerHTML = FILE_ICON[kind] // 常量,不含用户内容
  return svg
}
/** 与 prosemirror-keymap / unified/keyboard 判「Mod 是 Cmd 还是 Ctrl」同一口径;mac 上 Ctrl+点击是右键手势。 */
export const IS_MAC_PLATFORM = typeof navigator !== 'undefined' && /Mac|iP(hone|[oa]d)/.test(navigator.platform)

/** 小图门槛(显示宽度,px):夹在字里的图标 / 缩略图只留一颗缩小版 `</>`,两颗键比图还宽时会压到左边的字(11-07 用户选 5A)。 */
const TINY_IMG_PX = 80
/** 按图片**实际显示宽度**打 `amx-img-tiny`(改 `|宽度`、拖把手、换图都会变,所以盯尺寸而不是只看 load)。加载失败的不算。 */
function watchTinyImage(wrap: HTMLElement, img: HTMLImageElement): void {
  const mark = (): void => {
    const w = img.getBoundingClientRect().width
    wrap.classList.toggle('amx-img-tiny', img.naturalWidth > 0 && w > 0 && w < TINY_IMG_PX)
  }
  img.addEventListener('load', mark)
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(mark) : null
  ro?.observe(img)
  // widget 销毁时由装饰的 destroy 调(见图片 widget 的 spec)
  ;(wrap as HTMLElement & { __tinyStop?: () => void }).__tinyStop = () => { ro?.disconnect(); img.removeEventListener('load', mark) }
}

/** 打开双链的回调:newTab = ⌘/Ctrl+点击、中键(L-11),或「在新标签页打开光标处链接」命令。 */
export type WikiOpen = (name: string, opts?: { newTab?: boolean }) => void

/** `![[pic.png|200]]` 的图片形态(前面必须紧挨着 `!`);不是图片嵌入 → null。 */
function imageEmbed(inner: string, bang: boolean): { url: string; width?: number; name: string } | null {
  if (!bang) return null
  const [rawPath, size] = inner.split('|')
  const p = rawPath.trim()
  if (!IMG_EXT_RE.test(p)) return null
  const w = size?.trim()
  return { url: toAssetUrl(p), width: w && /^\d+$/.test(w) ? Number(w) : undefined, name: p }
}

/** 点击 / 「打开光标处链接」交给 openWikiLink 的那一串(两处同源,L-20)。要保留的 subpath:PDF 页码 `#page=` /
 *  媒体时刻 `#t=` 原样交(据此跳页 / 起播);笔记锚点交「笔记#锚点」(别名剥掉),openWikiLink 拆开后打开并定位。
 *  linkTarget 会把 `#…` 砍掉 —— 不走这里就是锚点静默蒸发(打开的永远是文首 / 0 秒)。 */
export function wikiOpenArg(inner: string): string {
  if (isPdfLinkInner(inner) || parseMediaLinkInner(inner)) return inner
  const split = splitLinkInner(inner)
  return split?.subpath ? `${split.target}#${split.subpath}` : linkTarget(inner)
}

/** 文本块里块内偏移 offset 处的 `[[…]]`(光标在里面或贴着两端)→ 它的内文;图片嵌入不算链接。
 *  代码块 / 行内代码里的不算(buildBlockString 把行内代码抹成空格,代码块由调用方挡)。
 *  调用方(linkFollow)先认应用 / 窗口引用,再把其余的经 wikiOpenArg 交给 openWikiLink。 */
export function wikiInnerAt(block: ProseNode, offset: number): string | null {
  const s = buildBlockString(block)
  if (s.indexOf('[[') === -1) return null
  let edge: string | null = null
  WIKILINK_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = WIKILINK_RE.exec(s))) {
    const from = m.index
    const to = m.index + m[0].length
    if (offset < from || offset > to) continue
    if (imageEmbed(m[1], from > 0 && s[from - 1] === '!')) continue
    if (offset > from && offset < to) return m[1]
    edge ??= m[1]
  }
  return edge
}

interface WikiState { sourceFrom: number | null }
const wikiKey = new PluginKey<WikiState>('amadeus-wikilink-live')

/** [[Name|alias]] → 显示 alias;[[Name]] → 原样内文(仅去两端 [[ ]])。
 *  笔记内锚点(评审 L-05,口径同聊天引用条 ChatWikiLink):[[笔记#标题]] → 「笔记 › 标题」,
 *  [[笔记#^块]] → 「笔记 › ^块」,嵌套链 [[笔记#H1#H2]] 逐段用 › 连;本页锚点 [[#标题]] 只显示锚点本身。
 *  anchor = 调用方已判定这是笔记锚点(PDF 页码 / 媒体时刻等别的 `#` 形态不走这条,维持原样)。 */
function displayLabel(inner: string, anchor: { target: string; subpath: string } | null): string {
  const bar = inner.indexOf('|')
  if (bar !== -1) {
    const alias = inner.slice(bar + 1).trim()
    if (alias) return alias
  }
  if (anchor) {
    const tail = parseBlockSubpath(anchor.subpath) ? anchor.subpath : anchor.subpath.split('#').map((x) => x.trim()).filter(Boolean).join(' › ')
    return anchor.target ? `${anchor.target} › ${tail}` : tail
  }
  const l = (bar === -1 ? inner : inner.slice(bar + 1)).trim()
  return l || inner.trim()
}

/** 应用 / 窗口引用的芯片部件。不查笔记库、不带 data-wiki:「未解析」样式、点击建笔记、悬停页面预览都轮不到它。
 *  芯片本体就是聊天里那枚 AppRefChip(图标 / 状态走同一份缓存,悬停卡、点击切过去、切语言都在它里面)——
 *  它是 React 组件,所以每枚部件自己挂一棵独立的根(同 unified/embedLayer 的做法),部件销毁时卸掉。
 *  外壳仍带 .wikilink:跨块选区的反馈(syncPicked)、画布卡片里的点击放行、框选命中都按这个类认行内链接部件。 */
const appRefRoots = new WeakMap<Node, Root>()
function appRefWidget(view: EditorView, ref: AppRef, getPos: () => number | undefined, len: number): HTMLElement {
  const el = document.createElement('span')
  el.className = 'wikilink amx-app-ref'
  registerSpan(view, el, getPos, len)
  // React 的首次提交晚一拍:先放一枚同尺寸的静态芯片(提交时被整个换掉),光标离行那一帧不跳版。
  const hold = document.createElement('span')
  hold.className = 'app-ref'
  const ico = document.createElement('span')
  ico.className = 'app-ref-ico'
  hold.append(ico, ref.name)
  el.appendChild(hold)
  // 按键分流与双链同一套(L-11):按下不落光标(否则这一行当场露出 `[[源码]]`,等不到 click);
  // Shift / Alt+左键放行给编辑器(扩选 / 落光标),这两种和 mac 的 Ctrl+点击(右键手势)的 click 都不算「打开」。
  el.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || !(e.shiftKey || e.altKey) || (IS_MAC_PLATFORM && e.ctrlKey)) e.preventDefault()
  })
  el.addEventListener('click', (e) => {
    if (e.shiftKey || e.altKey || (IS_MAC_PLATFORM && e.ctrlKey)) e.stopPropagation()
  }, true)
  el.addEventListener('contextmenu', (e) => e.stopPropagation()) // 同双链:块层别把它当「非文字块件」弹块菜单
  const root = createRoot(el)
  // 独立根跨不过宿主的 LocaleProvider:不包这层,悬停卡的文案恒回落中文(同 embedLayer,评审 R-15)。
  root.render(createElement(HostLocaleProvider, null, createElement(AppRefChip, { appRef: ref })))
  appRefRoots.set(el, root)
  return el
}
/** 部件销毁 → 卸根。PM 的渲染周期里不许同步 unmount(可能正处在 React 的提交里),推到微任务。 */
function dropAppRefWidget(node: Node): void {
  const root = appRefRoots.get(node)
  if (!root) return
  appRefRoots.delete(node)
  queueMicrotask(() => root.unmount())
}

/** 这一段在不在表格格子里(格子里的单条双链不画成页面行)。 */
function inTableCell(state: EditorState, pos: number): boolean {
  const $p = state.doc.resolve(pos)
  for (let d = $p.depth; d > 0; d--) if (/^table/.test($p.node(d).type.name)) return true
  return false
}

function buildDecorations(
  state: EditorState,
  onOpen: WikiOpen,
  isResolved: (name: string) => boolean,
  iconOf?: (name: string) => string | undefined,
  canOpen: () => boolean = () => true,
  imageOpts: WikiImageOpts = {},
): DecorationSet {
  const focus = editorFocused(state)
  const sourceFrom = wikiKey.getState(state)?.sourceFrom ?? null
  const decos: Decoration[] = []
  const starts: number[] = []
  const selFrom = state.selection.from
  const selTo = state.selection.to
  state.doc.descendants((node, pos) => {
    if (!node.isTextblock) return true
    if (node.type.spec.code) return false // 代码块内不渲染双链
    const cs = pos + 1
    const s = buildBlockString(node) // offset i ↔ 文档位 cs+i;内联 code 抹成空格、硬换行→'\n'(与公式共用)
    if (s.indexOf('[[') === -1) return false
    // ==…== 是纯文本装饰，和 schema 标记分开处理。每段只扫一次。
    const highlights = s.includes('==') ? scanObsidian(s).filter(span => span.kind === 'hl') : []
    // 只有选区两端都在本块时才按所在行露源码。跨块拖字经过双链时要保留渲染体,
    // 否则被选中的链接突然变回 [[源码]],与其它已渲染内容的选区反馈不一致。
    let lineFrom = -1
    let lineTo = -1
    if (focus && selFrom >= cs && selTo <= cs + node.content.size) {
      const a = Math.max(0, Math.min(s.length, selFrom - cs))
      const b = Math.max(0, Math.min(s.length, selTo - cs))
      lineFrom = s.lastIndexOf('\n', a - 1) + 1
      const nl = s.indexOf('\n', b)
      lineTo = nl === -1 ? s.length : nl
    }
    WIKILINK_RE.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = WIKILINK_RE.exec(s))) {
      // `![[pic.png]]`(行内图片嵌入):把 `!` 一起圈进来。整块只有它一条时走块级 embed 渲染
      // (BlockHost),这里管的是**混在文字里**那种 —— 此前只当普通双链渲染,图片压根不显示,
      // 用户只好把每张图单独放一个块(实报)。
      const bang = m.index > 0 && s[m.index - 1] === '!'
      const img = imageEmbed(m[1], bang)
      const embedFrom = cs + m.index - 1
      const embedTo = cs + m.index + m[0].length
      // 块级嵌入那一段的源码归嵌入层管:藏着时这里不画部件。光标走进那一行、源码露出来(revealed)时照普通双链在编辑时的样子
      // 着色、右键出这份文件的菜单(11-15 用户实报:不带 `!` 的已经这样了,`![[…]]` 露出来却是白色裸文本)。
      // 只着色不画部件:那一行露源码本身就是嵌入层的编辑态,光标停在 `]]` 后面也不收成链接。
      if (bang && !img) {
        const owned = embedSourceKey.getState(state)?.decos.find(embedFrom, embedTo, (spec) => spec.embedSource === true)
          .find((d) => d.from <= embedFrom && d.to >= embedTo)
        if (owned) {
          const spec = owned.spec as { revealed?: boolean; attachment?: boolean }
          if (spec.revealed && !parseAppRefInner(m[1])) {
            const fileLink = isPdfLinkInner(m[1]) || !!parseMediaLinkInner(m[1])
            const sp = fileLink ? null : splitLinkInner(m[1])
            const ok = sp?.subpath && !sp.target ? true : isResolved(linkTarget(m[1]))
            // 右键菜单同嵌入体那份(embed / attachment):附件丢了不给「创建笔记」(否则 `![[data.zip]]` 会生出 data.zip.md)
            decos.push(Decoration.inline(embedFrom, embedTo, {
              class: ok ? 'wikilink-src' : 'wikilink-src wikilink-unresolved', 'data-wiki-open': wikiOpenArg(m[1]), spellcheck: 'false',
              'data-wiki-embed': spec.attachment ? 'attachment' : 'note',
            }))
          }
          continue
        }
      }
      const spFrom = img ? m.index - 1 : m.index
      const spTo = m.index + m[0].length
      const from = cs + spFrom
      const to = cs + spTo
      // 图片「被整段选中」(点一下图片就是这个选区)→ 保持渲染并进选中态,不让位给源码。
      const standalone = !!img && spFrom === 0 && spTo === s.length
      const picked = !!img && focus && (
        (selFrom === from && selTo === to) ||
        (standalone && state.selection instanceof NodeSelection && selFrom === pos && selTo === pos + node.nodeSize)
      )
      const onActiveLine = lineFrom !== -1 && spFrom < lineTo && spTo > lineFrom
      // 普通双链:光标**进到这条链接里**才露源码(11-03 用户:输入过程中就该渲染 —— 刚打完 `]]`、同一行接着打字,
      // 它已经是带右键菜单的链接;此前按「光标所在行」露源码,整行打完、光标离开才渲染)。两端算外面:光标停在 `]]` 后面
      // 也渲染;←/→ 走进去、右键「编辑」都会落进链接内,照旧露源码。图片是难源码编辑块,只有 `</>` 显式开门。
      // 露出的源码照样着色(目标不存在 → 黯淡),右键照样是文件菜单(props.handleDOMEvents.contextmenu)。
      // 选区任一端落在链接里面 = 在编辑它(Shift 扩选从里面拉出来也不收);整条被圈在选区里 = 选中了它,保持渲染。
      // 空光标停在左缘(`|[[`)也算里面:渲染态下那个位置的 DOM 光标在隐藏源码里,浏览器会把字插到链接**后面**
      // (实测删掉嵌入的 `!` 再补回,落盘成 `[[x]]!`)。右缘(`]]|`)算外面,刚打完 `]]` 照样当场渲染。
      const within = (x: number): boolean => x > from && x < to
      const caretInside = onActiveLine && (selFrom === selTo ? selFrom >= from && selFrom < to : within(selFrom) || within(selTo))
      if (!img && caretInside) {
        if (!parseAppRefInner(m[1])) {
          const fileLink = isPdfLinkInner(m[1]) || !!parseMediaLinkInner(m[1])
          const sp = fileLink ? null : splitLinkInner(m[1])
          const ok = sp?.subpath && !sp.target ? true : isResolved(linkTarget(m[1]))
          decos.push(Decoration.inline(from, to, { class: ok ? 'wikilink-src' : 'wikilink-src wikilink-unresolved', 'data-wiki-open': wikiOpenArg(m[1]), spellcheck: 'false' }))
        }
        continue
      }
      if (img && onActiveLine && sourceFrom === from) continue
      if (img) {
        starts.push(from)
        const len = spTo - spFrom
        decos.push(Decoration.inline(from, to, { class: 'wikilink-src-hidden' }))
        decos.push(
          Decoration.widget(
            from,
            (view, getPos) => {
              // 包一层 span:`<img>` 是空元素,挂不了「查看源码」按钮(按钮须是子节点才好定位)。
              const wrap = document.createElement('span')
              wrap.className = 'wiki-inline-img-wrap'
              wrap.contentEditable = 'false'
              // ⚠️ 位置戳在 DOM 上:选中态由插件的 view.update 就地同步(见 syncPicked),
              // **绝不能**把 picked 写进装饰 key —— 那样一点击就换一份 DOM,后果见下面 key 处的注释。
              // key 也不带位置(P-04):同一份 DOM 会跨位置复用,戳记由 syncPicked 按 getPos 每次事务刷新。
              registerSpan(view, wrap, getPos, len)
              /** 本 widget 此刻的源码区间(复用后 from/to 已过期,一律现算)。 */
              const span = (): { from: number; to: number } | null => {
                const at = getPos()
                return at == null ? null : { from: at, to: at + len }
              }
              const el = document.createElement('img')
              el.className = 'wiki-inline-img'
              el.src = img.url
              el.alt = img.name
              if (img.width) el.style.width = `${img.width}px`
              wrap.appendChild(el)
              watchBrokenImage(wrap, el, () => img.name) // 加载失败 → 占位说明(R-21)
              // 单击 = 选中这段源码。双击**不**在这里拦 —— 用户 2026-08-28 拍板「双击 = 看大图」,
              // 交给 UnifiedPage 的灯箱;源码入口只有悬停的 `</>` 一个。
              // preventDefault + stopPropagation 缺一不可:前者拦浏览器落焦点,后者拦 PM 自己的
              // 按坐标定位 / 双击选词 —— 任何一条漏了,图片都会当场让位给源码。
              // 例外:独占一段的图片在统一编辑器里可以按住直接拖走整块,那次按下不能 preventDefault
              // (否则原生拖拽起不来),选中也挪到 click(见 imageDrag.ts)。
              const select = (): void => {
                const at = span()
                if (!at) return
                const tr = standalone
                  ? view.state.tr.setSelection(NodeSelection.create(view.state.doc, at.from - 1)) // 独占一段:widget 在段首,段落 = at-1
                  : view.state.tr.setSelection(TextSelection.create(view.state.doc, at.from, at.to))
                view.dispatch(tr)
                view.focus()
              }
              wrap.addEventListener('mousedown', (e) => {
                if (e.button !== 0 || (e.target as HTMLElement).closest('.amx-img-resize, .amx-src-btn, .amx-img-tb, .amx-img-more')) return
                e.stopPropagation()
                if (armImageDrag(view, wrap, e, select)) return
                e.preventDefault()
                select()
              })
              const reveal = (): void => {
                const at = span()
                if (!at) return
                const tr = view.state.tr.setSelection(TextSelection.create(view.state.doc, Math.min(at.from + 1, view.state.doc.content.size)))
                tr.setMeta(wikiKey, { sourceFrom: at.from })
                view.dispatch(tr)
                view.focus()
              }
              // 悬停工具条(2026-11-18 定:与 `![](…)` 同一排 —— 对齐 / 替换 / 全屏 / 下载 / `</>` / ⋯ 里的打开·复制·删除;
              // 没有「说明」,这一形态没有放说明的地方)。`</>` 与「打开」从此收进工具条,不再单挂。
              // 小图(< 80px)例外:11-07 定只留一颗缩小版 `</>`,所以这颗仍挂着,常规尺寸由 CSS 藏起(.amx-img-wiki)。
              attachSourceButton(wrap, view, reveal)
              const name = img.name
              const disarm = armWikiImageToolbar({
                view, wrap, img: el, span, standalone, name, select, source: reveal, opts: imageOpts,
                open: canOpen() ? (newTab) => onOpen(name, newTab ? { newTab: true } : undefined) : undefined,
              })
              ;(wrap as HTMLElement & { __tbStop?: () => void }).__tbStop = disarm
              watchTinyImage(wrap, el)
              return wrap
            },
            // ⚠️ key **不带**选中位:同 key 的 widget DOM 会被 PM 复用,带上 picked 就等于
            // 「点一下换一份 DOM」,而 Chromium 的第二次 mousedown 会因此把 target 派给幸存的
            // 公共祖先 `<p>`(实测 elementFromPoint 同样返回 P)—— 于是 wrap 上的 preventDefault
            // 轮不到执行,原生「选词」把选区撑过块边界、图片当场让位给源码,双击看大图一起落空。
            // 选中态改由 syncPicked 在 view.update 里就地打/摘属性,DOM 全程同一个节点。
            // key 也不带位置(P-04):带 from 的话上方打一个字,下游每张图都换 DOM、重新加载;standalone 进 key ——
            // 它决定点击选段落还是选源码,闭包里捕获的是构建那一刻的值。
            {
              side: -1, ignoreSelection: true, key: `i:${standalone ? 1 : 0}:${m![0]}`,
              // 工具条 / ⋯ 菜单是按钮:它们的事件(尤其 keydown)不交给 PM,否则 Tab 到按钮按回车被编辑器拿去插段。
              stopEvent: (e) => !!(e.target as Element | null)?.closest?.('.amx-img-tb, .amx-img-more'),
              destroy: (node) => {
                const n = node as HTMLElement & { __tinyStop?: () => void; __tbStop?: () => void }
                n.__tinyStop?.()
                n.__tbStop?.()
              },
            },
          ),
        )
        continue
      }
      // 应用 / 窗口引用:先认这个前缀,再去查笔记(shared/appRefs.ts 的口径)。
      const appRef = parseAppRefInner(m[1])
      if (appRef) {
        starts.push(from)
        const len = spTo - spFrom
        decos.push(Decoration.inline(from, to, { class: 'wikilink-src-hidden' }))
        decos.push(
          Decoration.widget(from, (view, getPos) => appRefWidget(view, appRef, getPos, len), {
            side: -1,
            ignoreSelection: true,
            // key 同双链:只带源码原文,不带位置(P-04);状态(开着 / 关了)由芯片自己订阅,不靠换 key 重建。
            key: `a:${m[0]}`,
            // 焦点落在芯片上时(Shift+Tab 能走到)按键归它(Enter = 切过去),别让外层编辑器拿自己的选区去执行退格 / 回车。
            stopEvent: (e) => e.type.startsWith('key'),
            destroy: dropAppRefWidget,
          }),
        )
        continue
      }
      starts.push(from)
      const target = linkTarget(m[1])
      const fileAnchor = isPdfLinkInner(m[1]) || !!parseMediaLinkInner(m[1])
      // 笔记内锚点(评审 L-05):`[[笔记#标题]]` / `[[笔记#^块]]` / `[[#标题]]`。空笔记名 = 本页,恒算已解析
      // (此前 linkTarget 给空串 → isResolved('') 为假 → 本页锚点一律画成虚线坏链,点了也没反应)。
      const split = fileAnchor ? null : splitLinkInner(m[1])
      const anchor = split?.subpath ? { target: split.target, subpath: split.subpath } : null
      const label = displayLabel(m[1], anchor)
      const ok = anchor && !anchor.target ? true : isResolved(target)
      const emoji = ok && target ? iconOf?.(target) : undefined // 目标笔记的 emoji 图标,渲染在链接文字前
      const kind = ok ? fileIconKind(m[1], target) : null // 文件类双链的类型图标(没解析到的不画)
      // 点击要交给 openWikiLink 的串(m 是循环变量,须逐条捕获,勿在闭包里读 m;口径见 wikiOpenArg,与键盘跟随同源)。
      const sourceText = m[0]
      const openArg = wikiOpenArg(m[1])
      // 页面行(块转页面 / 斜杠「页面」/ 左栏新建子页面留下的那一段):一段里只有这一条、指向一篇已有笔记、不带锚 →
      // 整段画成页面入口(图标 + 页名,方案 docs/ToBeImproved/块转页面与Notion借鉴方案_2026-12-04)。只换画法,落盘还是那行双链;
      // 没解析到的照旧是灰字,表格格子里的不画(那是格子内容,不是一页的入口)。
      const pageRow = !bang && ok && !!target && !anchor && !kind && node.type.name === 'paragraph'
        && !s.slice(0, spFrom).trim() && !s.slice(spTo).trim() && !inTableCell(state, pos)
      if (pageRow) decos.push(Decoration.node(pos, pos + node.nodeSize, { class: 'amx-pagerow' }))
      const marks = inlinePreviewMarks(node, spFrom, spTo)
      const highlighted = highlights.some(span => span.from + 2 <= spFrom && spTo <= span.to - 2)
      decos.push(Decoration.inline(from, to, { class: 'wikilink-src-hidden' }))
      decos.push(
        Decoration.widget(
          from,
          (view, getPos) => {
            const el = document.createElement('span')
            el.className = ok ? (pageRow ? 'wikilink wikilink-page' : 'wikilink') : 'wikilink wikilink-unresolved' // 未解析 → 黯淡,点击询问创建
            if (highlighted) el.classList.add('amx-obs-hl')
            el.setAttribute('role', 'link') // 读屏认得是链接(L-20;键盘跟随走 Alt+Enter,不给 tabindex —— 焦点留在正文里)
            el.setAttribute('data-wiki', target)
            registerSpan(view, el, getPos, spTo - spFrom)
            if (emoji) {
              const ic = document.createElement('span')
              ic.className = 'wikilink-emoji' // inline-block 逃逸下划线传播(text-decoration 子元素关不掉)
              ic.textContent = emoji
              el.append(ic, label)
            } else if (kind) el.append(fileIconEl(kind), label)
            else if (pageRow) el.append(fileIconEl('file'), label) // 页面行没有 emoji 时用页面图标
            else el.textContent = label
            // 按键分流(L-11):只有无修饰键的左键原地跳转;⌘/Ctrl+左键、中键 → 新标签页;
            // 右键(含 mac 的 Ctrl+点击)不跳转 —— 同样 preventDefault(不落光标,免得这一行当场露出 `[[源码]]`),
            // contextmenu 照常冒出系统菜单(下面拦住块层,见 contextmenu 那条)。Shift / Alt+左键放行给编辑器(扩选 / 落光标)。
            el.addEventListener('mousedown', (e) => {
              const ctxGesture = e.button === 2 || (IS_MAC_PLATFORM && e.button === 0 && e.ctrlKey)
              if (ctxGesture) { e.preventDefault(); return }
              if (e.button === 1) { e.preventDefault(); onOpen(openArg, { newTab: true }); return }
              if (e.button !== 0 || e.shiftKey || e.altKey) return
              e.preventDefault() // 不落光标、不进编辑态 → 直接跳转
              onOpen(openArg, (IS_MAC_PLATFORM ? e.metaKey : e.ctrlKey) ? { newTab: true } : undefined)
            })
            // 右键 = 这份文件的菜单(2026-10-13 用户定:双链是一个文件,不是一段要编辑的文字)。向上派一枚可取消的
            // amadeus:wikilink-menu,宿主(amadeusLinkMenu)接了就不出系统菜单;没人接(外链、没挂宿主的页面)照旧出系统菜单。
            // 部件 DOM 带 contenteditable=false(PM 给 widget 加的),块层的右键分类会把它当「非文字块件」弹块菜单 —— 所以止住冒泡。
            el.addEventListener('contextmenu', (e) => {
              e.stopPropagation()
              const edit = view.editable ? (): void => { const at = getPos(); if (at != null) revealSource(view, at + 1) } : undefined
              const unlink = view.editable && !bang ? (): void => {
                const at = getPos()
                if (view.isDestroyed || !view.editable || at == null || !el.isConnected) return
                if (view.state.doc.textBetween(at, at + sourceText.length) !== sourceText) return
                view.dispatch(view.state.tr.insertText(label, at, at + sourceText.length))
                view.focus()
              } : undefined
              const taken = !el.dispatchEvent(new CustomEvent('amadeus:wikilink-menu', { bubbles: true, cancelable: true, detail: { inner: openArg, x: e.clientX, y: e.clientY, edit, unlink } }))
              if (taken) e.preventDefault()
            })
            return el
          },
          // key 带解析态与 emoji:同 key 的 widget DOM 会被 ProseMirror 复用,状态翻转必须换 key 才会重建。
          // ⚠️ key **不带位置**(评审 P-04):带 from 的话在上方打一个字,下游 240 条双链每键整批重建。
          //    闭包里只留与位置无关的东西(openArg / label);位置戳由 syncPicked 刷新。
          {
            side: -1, ignoreSelection: true, marks,
            key: `w:${m[0]}:${ok ? 1 : 0}:${emoji ?? ''}:${pageRow ? 1 : 0}:${highlighted ? 1 : 0}:${marksKey(marks)}`,
          },
        ),
      )
      if (!img && to === cs + node.content.size) decos.push(inlinePreviewCaret(from, to, `wiki:${m[0]}`))
    }
    return false // 不深入内联
  })
  widgetStarts.set(state, starts)
  return decos.length ? DecorationSet.create(state.doc, decos) : DecorationSet.empty
}

/** 把「哪张图正被整段选中」同步到已有的 widget DOM 上(打 data-selected + 挂缩放把手)。
 *  刻意不走「换 key 重建」那条:重建会让浏览器把紧随的第二次 mousedown 派给 `<p>`,
 *  双击就此失灵(长注释见 buildDecorations 里 key 那一处)。 */
const handles = new WeakMap<HTMLElement, () => void>()
const marked = new WeakMap<EditorView, HTMLElement>()
// The decoration builder already knows each widget's position in document
// order. Calling every widget's getPos() again walks preceding siblings for
// each one. Keep getPos for views whose custom node views hide some widgets.
const widgetStarts = new WeakMap<EditorState, number[]>()
const srcOf = new WeakMap<HTMLElement, { view: EditorView; getPos: () => number | undefined; len: number }>()

function setSpan(el: HTMLElement, start: number, len: number): void {
  if (el.dataset.srcFrom !== String(start)) el.dataset.srcFrom = String(start)
  if (el.dataset.srcTo !== String(start + len)) el.dataset.srcTo = String(start + len)
}
function registerSpan(view: EditorView, el: HTMLElement, getPos: () => number | undefined, len: number): void {
  el.classList.add('amx-wiki-widget')
  srcOf.set(el, { view, getPos, len })
  const at = getPos()
  if (at != null) setSpan(el, at, len)
}
function syncPicked(view: EditorView): void {
  const { from, to } = view.state.selection
  const focus = editorFocused(view.state)
  const widgets = Array.from(view.dom.getElementsByClassName('amx-wiki-widget'))
    .filter((el): el is HTMLElement => el instanceof HTMLElement && srcOf.get(el)?.view === view)
  const starts = widgetStarts.get(view.state)
  for (let i = 0; i < widgets.length; i++) {
    const el = widgets[i]
    const source = srcOf.get(el)!
    const start = starts?.length === widgets.length ? starts[i] : source.getPos()
    if (start == null) continue
    setSpan(el, start, source.len)
    const selected = from !== to && from < start + source.len && to > start
    if (selected !== el.hasAttribute('data-range-selected')) el.toggleAttribute('data-range-selected', selected)
  }
  const prev = marked.get(view) ?? null
  // 独占段图片选中外层 textblock(含标题):点击与选中态同步须用同一个范围;
  // 行内图片仍精确选源码区间。两档最后都映射回同一枚 widget。
  let pickFrom = from
  let pickTo = to
  if (view.state.selection instanceof NodeSelection && view.state.selection.node.isTextblock) {
    pickFrom = from + 1
    pickTo = to - 1
  }
  const want = focus && pickFrom !== pickTo
    ? view.dom.querySelector<HTMLElement>(`.wiki-inline-img-wrap[data-src-from="${pickFrom}"][data-src-to="${pickTo}"]`)
    : null
  syncWikiImageSheet(view, want) // 粗指针:选中的图贴底出工具条(寿命跟选区走,widget 重建就按新那颗重开)
  refreshShownToolbar(view) // 桌面:露着的悬停工具条跟上当前档(快捷键 / 撤销改了对齐)
  if (prev === want) return
  if (prev) {
    delete prev.dataset.selected
    handles.get(prev)?.()
    handles.delete(prev)
  }
  if (want) {
    want.dataset.selected = ''
    const img = want.querySelector('img')
    if (img && view.editable) {
      const commit = (w: number): void => {
        const name = (view.state.doc.textBetween(pickFrom, pickTo).match(/^!\[\[([^\]\n|]+)/) ?? [])[1]
        if (!name) return
        const next = `![[${name}|${w}]]`
        const tr = view.state.tr.insertText(next, pickFrom, pickTo)
        if (view.state.selection instanceof NodeSelection) tr.setSelection(NodeSelection.create(tr.doc, from))
        else tr.setSelection(TextSelection.create(tr.doc, pickFrom, pickFrom + next.length))
        view.dispatch(tr)
      }
      // 两侧把手(与 `![](…)` 同手感;右在前:台架 / 旧仪器 querySelector('.amx-img-resize') 取第一颗当右缘)。
      // 居中的图两边同时外扩,指针走 1px 宽度走 2px。
      const factor = (): number => {
        try {
          return normalizeTextAlignment(view.state.doc.resolve(pickFrom).parent.attrs.align) === 'center' ? 2 : 1
        } catch {
          return 1
        }
      }
      const right = attachResizeHandle(want, img, commit, { factor })
      const left = attachResizeHandle(want, img, commit, { side: 'left', factor })
      handles.set(want, () => { right(); left() })
    }
  }
  if (want) marked.set(view, want)
  else marked.delete(view)
}

/** ↑↓ 进入一条独占段双链时,浏览器会因为源码被 display:none 而把整段跳过去。
 *  在相邻文本块边界精确接住这一种形状,把光标送到这一行的**行尾**(`]]` 后面),链接保持渲染;图片不在此列。
 *  ⚠️ 别改回送进 `[[` 后面:那是 09-19 「整行露源码」时代的落点。11-03 起双链只在光标进到它里面时才露源码,
 *  落在 `[[|名字]]` 就成了「光标跑到最前面、源码突然露出来」(12-04 用户实报;要改链接用 ← 走进去或右键「编辑链接」)。 */
function adjacentPlainWiki(view: EditorView, dir: 'up' | 'down'): number | null {
  const sel = view.state.selection
  if (!(sel instanceof TextSelection) || !sel.empty || !sel.$head.parent.isTextblock) return null
  const backwards = dir === 'up'
  const doc = view.state.doc
  let at = backwards ? sel.$head.before() : sel.$head.after()
  while (at >= 0 && at <= doc.content.size) {
    const boundary = doc.resolve(at)
    const neighbor = backwards ? boundary.nodeBefore : boundary.nodeAfter
    if (neighbor?.isTextblock) {
      const text = buildBlockString(neighbor)
      if (!text.startsWith('[[')) return null
      WIKILINK_RE.lastIndex = 0
      const link = WIKILINK_RE.exec(text)
      if (!link || link[0].length !== text.length) return null
      // Only a standalone link can intercept the native arrow. Avoid forcing
      // layout on every key in ordinary prose.
      try {
        const caret = view.coordsAtPos(sel.head)
        const edge = view.coordsAtPos(backwards ? sel.$head.start() : sel.$head.end())
        if (Math.abs(caret.top - edge.top) > Math.max(2, caret.bottom - caret.top)) return null
      } catch {
        if (sel.$head.parentOffset !== (backwards ? 0 : sel.$head.parent.content.size)) return null
      }
      return (backwards ? at : at + neighbor.nodeSize) - 1
    }
    if (!neighbor && !boundary.depth) break
    // Enter the adjacent container, step over an empty/leaf block, or leave
    // the current container. This also visits nested list and table cells.
    const step = neighbor && !neighbor.childCount ? neighbor.nodeSize : 1
    at += backwards ? -step : step
  }
  return null
}

/** ←/→ 贴着一条普通双链:自己走进它的源码一格(`]|]` / `[|[`),不交给浏览器。双链只在光标进到里面时才露源码(11-03),
 *  渲染态是藏起来的源码 + 部件,原生方向键会把整条当一个字跨过去 —— 不接这一下,键盘就改不了链接。左缘虽然已露源码,
 *  连按时装饰还没换过来、下一下原生 → 照样跨过,所以两边都接。图片嵌入不管(它只认 `</>` 开门)。
 *  ⚠️ 光标位置读 DOM 不读 state:连按方向键时 PM 的选区要等异步 selectionchange 才追上(keydown 前的 forceFlush 带不上它),
 *  读 state 会拿上一格的旧值判边缘,于是整条被跳过(wiki-suggest L-02 连按 6 次实测)。 */
function stepIntoWiki(view: EditorView, dir: 'left' | 'right'): number | null {
  const sel = view.state.selection
  if (!(sel instanceof TextSelection) || !sel.empty) return null
  let head = sel.head
  try {
    const dom = (view.root as Document).getSelection?.()
    if (dom?.isCollapsed && dom.focusNode && view.dom.contains(dom.focusNode)) head = view.posAtDOM(dom.focusNode, dom.focusOffset)
  } catch { /* DOM 选区不在编辑器里:按 state */ }
  const $h = view.state.doc.resolve(head)
  if (!$h.parent.isTextblock || $h.parent.type.spec.code) return null
  const s = buildBlockString($h.parent)
  const off = $h.parentOffset
  WIKILINK_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = WIKILINK_RE.exec(s))) {
    if (imageEmbed(m[1], m.index > 0 && s[m.index - 1] === '!')) continue
    // 只走进一格:之后每按一下仍是逐字,与源码态下的光标序列一致
    if (dir === 'left' && m.index + m[0].length === off) return head - 1
    if (dir === 'right' && m.index === off) return head + 1
  }
  return null
}

export function wikilinkPlugin(
  onOpen: WikiOpen,
  isResolved: (name: string) => boolean = () => true,
  iconOf?: (name: string) => string | undefined,
  /** onOpen 真能打开东西吗;false = 图片工具条的 ⋯ 里不给「打开」(无 vault 的记录正文传的是 noop)。 */
  canOpen: () => boolean = () => true,
  /** 图片工具条的替换 / 复制图片(MarkdownBlock 读 ref 现取;整篇宿主存不了图,不给)。 */
  imageOpts: WikiImageOpts = {},
) {
  return $prose(
    () =>
      new Plugin<WikiState>({
        key: wikiKey,
        // 选中态就地同步:widget 的 DOM 全程不换(见 key 处的注释),所以「选中环 + 缩放把手」
        // 只能在这里按当前选区打/摘。位置从 dataset 读 —— key 不带位置,DOM 跨位置复用,dataset 由 syncPicked 先刷新。
        view: (v) => ({ update: syncPicked, destroy: () => syncWikiImageSheet(v, null) }),
        state: {
          init: () => ({ sourceFrom: null }),
          apply: (tr, value) => {
            const m = tr.getMeta(wikiKey) as { sourceFrom?: number } | undefined
            let sourceFrom = value.sourceFrom
            if (sourceFrom != null && tr.docChanged) sourceFrom = tr.mapping.map(sourceFrom)
            if (m && typeof m.sourceFrom === 'number') sourceFrom = m.sourceFrom
            else if (sourceFrom != null && tr.selectionSet) {
              const node = tr.doc.nodeAt(Math.max(0, sourceFrom - 1))
              const nodeFrom = Math.max(0, sourceFrom - 1)
              if (!node || tr.selection.to <= nodeFrom || tr.selection.from >= nodeFrom + node.nodeSize) sourceFrom = null
            }
            return sourceFrom === value.sourceFrom ? value : { sourceFrom }
          },
        },
        props: {
          // 失焦 → 全部渲染成链接;聚焦 → 光标进到链接里才露源码(每个 Amadeus 块是独立编辑器)。焦点态读 editorFocus。
          handleKeyDown: (view, event) => {
            if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return false
            if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
              const at = stepIntoWiki(view, event.key === 'ArrowLeft' ? 'left' : 'right')
              if (at == null) return false
              view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at)).scrollIntoView())
              return true
            }
            if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return false
            const pos = adjacentPlainWiki(view, event.key === 'ArrowUp' ? 'up' : 'down')
            if (pos == null) return false
            view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos)).scrollIntoView())
            return true
          },
          decorations: (state) => buildDecorations(state, onOpen, isResolved, iconOf, canOpen, imageOpts),
          // 编辑中的双链源码右键 = 同一份文件菜单(渲染态部件自己派,见 widget 里的 contextmenu);已在源码态,不给「编辑」。
          handleDOMEvents: {
            contextmenu: (_view, e) => {
              const src = (e.target as HTMLElement | null)?.closest?.<HTMLElement>('.wikilink-src[data-wiki-open]')
              if (!src) return false
              e.stopPropagation()
              const taken = !src.dispatchEvent(new CustomEvent('amadeus:wikilink-menu', { bubbles: true, cancelable: true, detail: {
                inner: src.dataset.wikiOpen, x: e.clientX, y: e.clientY,
                ...(src.dataset.wikiEmbed ? { embed: true, attachment: src.dataset.wikiEmbed === 'attachment' } : {}),
              } }))
              if (taken) e.preventDefault()
              return taken
            },
          },
        },
      }),
  )
}
