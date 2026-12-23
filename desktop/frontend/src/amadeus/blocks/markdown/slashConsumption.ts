import { TextSelection } from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'

export interface SlashConsumption {
  empty: boolean
  restore(): boolean
}

export interface SlashRange {
  from: number
  to: number
}

/**
 * Consume a slash query and expose a one-shot restore, allowed only while the document is unchanged.
 * The caret follows the restored text only if it never moved: returning from source mode relocates it, and so can the user.
 */
export function consumeSlash(view: EditorView, range: SlashRange | null): SlashConsumption {
  if (!range) return { empty: view.state.doc.textContent.trim() === '', restore: () => false }
  const slice = view.state.doc.slice(range.from, range.to)
  const tr = view.state.tr.delete(range.from, range.to)
  const afterDoc = tr.doc
  const afterSelection = tr.selection
  view.dispatch(tr)
  let restored = false
  return {
    empty: view.state.doc.textContent.trim() === '',
    restore: () => {
      if (restored || view.isDestroyed) return false
      if (!view.state.doc.eq(afterDoc)) return false
      const stayed = view.state.selection.eq(afterSelection)
      const next = view.state.tr.replace(range.from, range.from, slice)
      if (stayed) next.setSelection(TextSelection.near(next.doc.resolve(range.from + slice.size), -1)).scrollIntoView()
      view.dispatch(next)
      restored = true
      return true
    },
  }
}
