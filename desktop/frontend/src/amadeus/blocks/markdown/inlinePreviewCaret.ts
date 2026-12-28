import type { ResolvedPos } from '@milkdown/kit/prose/model'
import { TextSelection } from '@milkdown/kit/prose/state'
import { Decoration, type EditorView } from '@milkdown/kit/prose/view'

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iP(hone|[oa]d)/.test(navigator.platform)

/** A rendered inline preview replaces display:none source text. Give its right
 * edge a zero-width DOM boundary so native clicks and the smooth
 * caret do not end up in hidden source or inside the non-editable preview. The
 * element is empty and uses generated CSS content, so native drag selection and
 * typing work without inserting a marker character into the document. */
export function inlinePreviewCaret(from: number, to: number, key: string): Decoration {
  return Decoration.widget(to, () => {
    const el = document.createElement('span')
    el.className = 'amx-inline-caret'
    el.contentEditable = 'false'
    el.setAttribute('aria-hidden', 'true')
    el.dataset.sourceSize = String(to - from)
    return el
  }, { side: -1, relaxedSide: true, key: `caret:${key}` })
}

// Capture the endpoint before Chromium moves the selection into hidden
// source. By mouseup that selection can already have removed the widget.
// Let ProseMirror distinguish a single click from dragging or multi-clicking.
type PreviewPress = {
  doc: EditorView['state']['doc']
  pos: number
  controller: AbortController
  dragging: boolean
}
const pressed = new WeakMap<EditorView, PreviewPress>()

export function clearPreviewPress(view: EditorView): void {
  pressed.get(view)?.controller.abort()
}

export function rememberPreviewEdge(view: EditorView, event: MouseEvent): boolean {
  clearPreviewPress(view)
  const pos = previewEdgeAt(view, event)
  const win = view.dom.ownerDocument.defaultView
  if (pos === null || !win || event.shiftKey) return false
  const controller = new AbortController()
  const down = { doc: view.state.doc, pos, controller, dragging: false }
  pressed.set(view, down)
  const options = { capture: true, signal: controller.signal }
  const stop = () => controller.abort()
  controller.signal.addEventListener('abort', () => pressed.delete(view))
  win.addEventListener('mousemove', e => {
    if (!(e.buttons & 1)) return stop()
    // Match ProseMirror's single-click tolerance.
    if (Math.abs(e.clientX - event.clientX) > 4 || Math.abs(e.clientY - event.clientY) > 4) down.dragging = true
  }, options)
  // Clean up even if a popup stops propagation. ProseMirror's document
  // mouseup handler still needs the recorded position for a single click.
  win.addEventListener('mouseup', () => {
    if (down.dragging) stop()
    else win.setTimeout(stop, 0)
  }, options)
  win.addEventListener('blur', stop, { signal: controller.signal })
  win.addEventListener('pointercancel', stop, options)
  return false
}

// Chromium can place the initial caret before the hidden source. Revealing
// it replaces the DOM under the pointer and loses the native drag anchor.
export function dragPreviewEdge(view: EditorView, head: ResolvedPos) {
  const down = pressed.get(view)
  if (!down) return null
  // DOM edits can resolve a selection in a new document before view.state updates.
  if (down.doc !== head.doc || down.doc !== view.state.doc || !view.editable) {
    clearPreviewPress(view)
    return null
  }
  const anchor = down.doc.resolve(down.pos)
  return TextSelection.between(anchor, down.dragging ? head : anchor)
}

function previewEdgeAt(view: EditorView, event: MouseEvent): number | null {
  if (!view.editable || event.button !== 0 || event.detail > 1 || event.metaKey || event.ctrlKey || event.altKey) return null
  const target = event.target instanceof Element ? event.target : null
  if (!target || target.closest('[contenteditable="false"], button, input, textarea')) return null
  for (const edge of target.querySelectorAll<HTMLElement>('.amx-inline-caret')) {
    if (edge.parentElement !== target && !target.contains(edge)) continue
    const r = edge.getBoundingClientRect()
    if (r.height <= 0 || event.clientX < r.right) continue
    if (event.clientY < r.top || event.clientY > r.bottom) {
      // The marker covers the font, not the leading above and below it.
      // Only extend into the last line of this block, never a preceding wrap.
      const block = edge.closest<HTMLElement>('p,h1,h2,h3,h4,h5,h6')
      if (!block || !block.offsetHeight) continue
      const box = block.getBoundingClientRect()
      const style = getComputedStyle(block)
      const scale = box.height / block.offsetHeight
      const leading = (parseFloat(style.lineHeight) * scale - r.height) / 2
      if (!(event.clientY >= Math.max(box.top, Math.floor(r.top - leading)) &&
            event.clientY < Math.min(box.bottom, Math.ceil(r.bottom + leading)))) continue
    }
    return view.posAtDOM(edge, 0)
  }
  return null
}

export function inlinePreviewEdgeClick(view: EditorView, event: MouseEvent): boolean {
  const down = pressed.get(view)
  down?.controller.abort()
  if (!view.editable || event.button !== 0 || event.detail > 1 || event.metaKey || event.ctrlKey || event.altKey) return false
  const pos = down && down.doc === view.state.doc ? down.pos : previewEdgeAt(view, event)
  if (pos === null) return false
  const anchor = event.shiftKey ? view.state.selection.anchor : pos
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, anchor, pos)))
  view.focus()
  event.preventDefault()
  return true
}

/** Keep the boundary decoration transparent to backward editing. Native browser
 * deletion otherwise removes only the ignored widget and appears to do nothing. */
export function inlinePreviewEdgeKeyDown(view: EditorView, event: KeyboardEvent): boolean {
  if (!view.editable || view.composing || event.isComposing || event.metaKey || event.ctrlKey || event.altKey ||
      (event.key !== 'Backspace' && event.key !== 'ArrowLeft') || (event.key === 'Backspace' && event.shiftKey)) return false
  const sel = view.state.selection
  // A boundary widget is emitted only for a preview ending its textblock.
  const { $from } = sel
  if (!sel.empty || !$from.parent.isTextblock || $from.parentOffset !== $from.parent.content.size) return false
  const block = view.nodeDOM($from.before())
  if (!(block instanceof HTMLElement)) return false
  for (const edge of block.querySelectorAll<HTMLElement>('.amx-inline-caret')) {
    if (view.posAtDOM(edge, 0) !== sel.from) continue
    if (event.key === 'ArrowLeft') {
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, event.shiftKey ? sel.anchor : sel.from - 1, sel.from - 1)))
    } else {
      const size = Number(edge.dataset.sourceSize)
      if (!size || size > sel.$from.parentOffset) return false
      view.dispatch(view.state.tr.delete(sel.from - size, sel.from))
    }
    return true
  }
  return false
}

const HIDDEN_SOURCE = '.wikilink-src-hidden, .math-src-hidden, .amx-obs-hidden'

/** 到行首(macOS 的 ⌘← 和 Home,含加 Shift 选中):段落里有藏起来的源码(display:none)时由这里定位。
 * 交给浏览器的话,一段占好几行又以双链收尾时,⌘← 会跳到整段最前面;某一行整行只有双链时,两个键都会落到上一行末尾。
 * 没有藏起源码的段落照旧交给浏览器。 */
export function previewLineStartKeyDown(view: EditorView, event: KeyboardEvent): boolean {
  if (event.ctrlKey || event.altKey || view.composing || event.isComposing || !view.editable) return false
  if (!(event.key === 'Home' && !event.metaKey) && !(event.key === 'ArrowLeft' && event.metaKey && IS_MAC)) return false
  const selection = (view.root as Document).getSelection?.()
  if (!selection || typeof selection.modify !== 'function') return false
  // 读 DOM 不读 state:连按方向键时 PM 的选区晚一步才跟上,拿旧位置会算到别的行。
  const posOf = (node: Node | null, offset: number): number | null => {
    if (!node || !view.dom.contains(node)) return null
    try { return view.posAtDOM(node, offset) } catch { return null }
  }
  const anchor = posOf(selection.anchorNode, selection.anchorOffset)
  const head = posOf(selection.focusNode, selection.focusOffset)
  if (anchor === null || head === null) return false
  const $head = view.state.doc.resolve(head)
  if (!$head.parent.isTextblock || !$head.depth) return false
  // 跨段的选区不加 Shift 时,浏览器会收到靠前的一端,不在这一段里
  if (!event.shiftKey && (anchor < $head.start() || anchor > $head.end())) return false
  const block = view.nodeDOM($head.before())
  if (!(block instanceof HTMLElement) || !block.querySelector(HIDDEN_SOURCE) || getComputedStyle(block).direction === 'rtl') return false
  // 不加 Shift 时从选区的哪一端起算各系统不同(macOS 靠前,Windows 靠后),两端都在这一段里,取靠后的当上限
  const from = event.shiftKey ? head : Math.max(anchor, head)
  selection.modify(event.shiftKey ? 'extend' : 'move', 'backward', 'lineboundary')
  let pos = posOf(selection.focusNode, selection.focusOffset)
  if (pos === null || pos < $head.start() || pos > from) pos = $head.start()
  // 整行只有双链:可见的行首前面没有字,浏览器停在上一行的换行符前,跨过去才是这一行
  if (pos < from && view.state.doc.resolve(pos).nodeAfter?.type.name === 'hardbreak') pos++
  // macOS 上 ⇧⌘← 会换掉起点,把原来选中的字留在选区里:起点也读浏览器改过之后的
  const kept = event.shiftKey ? posOf(selection.anchorNode, selection.anchorOffset) ?? anchor : pos
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, kept, pos)).scrollIntoView())
  return true
}
