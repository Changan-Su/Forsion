import { TextSelection } from '@milkdown/kit/prose/state'
import type { Node as ProseNode } from '@milkdown/kit/prose/model'
import type { EditorView } from '@milkdown/kit/prose/view'

export interface SlashConsumption {
  empty: boolean
  restore(): boolean
}

export interface SlashRange {
  from: number
  to: number
}

/** Position of a node by object identity: ProseMirror reuses untouched nodes, so edits elsewhere only shift it. */
function findNode(doc: ProseNode, target: ProseNode): number | null {
  let found: number | null = null
  doc.descendants((node, pos) => {
    if (found == null && node === target) found = pos
    return found == null
  })
  return found
}

/**
 * Consume a slash query and expose a one-shot restore, allowed only while the textblock it came from is untouched
 * (or the whole document reads the same, when the block was rebuilt). Edits in other blocks do not block it.
 * The caret follows the restored text only if it still sits at that spot.
 */
export function consumeSlash(view: EditorView, range: SlashRange | null): SlashConsumption {
  if (!range) return { empty: view.state.doc.textContent.trim() === '', restore: () => false }
  const slice = view.state.doc.slice(range.from, range.to)
  const tr = view.state.tr.delete(range.from, range.to)
  view.dispatch(tr)
  const afterDoc = view.state.doc
  const $at = afterDoc.resolve(range.from)
  const block = $at.parent
  const offset = $at.parentOffset
  let restored = false
  return {
    empty: afterDoc.textContent.trim() === '',
    restore: () => {
      if (restored || view.isDestroyed) return false
      const { doc, selection } = view.state
      const blockPos = findNode(doc, block)
      if (blockPos == null && !doc.eq(afterDoc)) return false
      const at = blockPos == null ? range.from : blockPos + 1 + offset
      const next = view.state.tr.replace(at, at, slice)
      if (selection.empty && selection.head === at) {
        next.setSelection(TextSelection.near(next.doc.resolve(at + slice.size), -1)).scrollIntoView()
      }
      view.dispatch(next)
      restored = true
      return true
    },
  }
}
