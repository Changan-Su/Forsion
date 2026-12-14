import { TextSelection } from '@milkdown/kit/prose/state'
import { Decoration, type EditorView } from '@milkdown/kit/prose/view'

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
const pressed = new WeakMap<EditorView, { doc: EditorView['state']['doc'], pos: number }>()

export function rememberPreviewEdge(view: EditorView, event: MouseEvent): boolean {
  pressed.delete(view)
  const pos = previewEdgeAt(view, event)
  if (pos !== null) pressed.set(view, { doc: view.state.doc, pos })
  return false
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
  pressed.delete(view)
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
