// @vitest-environment happy-dom
import { Editor, defaultValueCtx, editorViewCtx, rootCtx } from '@milkdown/kit/core'
import { commonmark } from '@milkdown/kit/preset/commonmark'
import { afterEach, describe, expect, it } from 'vitest'
import { TextSelection } from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'
import { consumeSlash } from './slashConsumption'

let mounted: { editor: Editor; root: HTMLDivElement; view: EditorView } | null = null

const boot = async (initial: string): Promise<EditorView> => {
  const root = document.createElement('div')
  document.body.appendChild(root)
  const editor = await Editor.make()
    .config((ctx) => {
      ctx.set(rootCtx, root)
      ctx.set(defaultValueCtx, initial)
    })
    .use(commonmark)
    .create()
  const view = editor.action((ctx) => ctx.get(editorViewCtx))
  mounted = { editor, root, view }
  return view
}

afterEach(async () => {
  if (!mounted) return
  await mounted.editor.destroy()
  mounted.root.remove()
  mounted = null
})

describe('slash consumption recovery', () => {
  it('restores the exact query once when the async action is cancelled', async () => {
    const view = await boot('/Better Sheets')
    const consumed = consumeSlash(view, { from: 1, to: view.state.doc.content.size - 1 })
    expect(consumed.empty).toBe(true)
    expect(view.state.doc.textContent).toBe('')
    expect(consumed.restore()).toBe(true)
    expect(view.state.doc.textContent).toBe('/Better Sheets')
    expect(consumed.restore()).toBe(false)
  })

  it('does not restore over input made while the async action was pending', async () => {
    const view = await boot('/Better Docs')
    const consumed = consumeSlash(view, { from: 1, to: view.state.doc.content.size - 1 })
    view.dispatch(view.state.tr.insertText('继续输入', view.state.selection.from))
    expect(consumed.restore()).toBe(false)
    expect(view.state.doc.textContent).toBe('继续输入')
  })

  it('restores without moving a caret the user put elsewhere', async () => {
    const view = await boot('/Better Docs\n\nNext')
    const consumed = consumeSlash(view, { from: 1, to: 13 })
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 5)))
    expect(consumed.restore()).toBe(true)
    expect(view.state.doc.firstChild?.textContent).toBe('/Better Docs')
    const { $head } = view.state.selection
    expect([$head.parent.textContent, $head.parentOffset]).toEqual(['Next', 2])
  })

  it('restores after edits in other blocks, at the shifted position', async () => {
    const view = await boot('Before\n\n/Better Docs\n\nNext')
    const consumed = consumeSlash(view, { from: 9, to: 21 })
    view.dispatch(view.state.tr.insertText('Longer ', 1))
    view.dispatch(view.state.tr.insertText('!', view.state.doc.content.size - 1))
    expect(consumed.restore()).toBe(true)
    expect(view.state.doc.children.map((n) => n.textContent)).toEqual(['Longer Before', '/Better Docs', 'Next!'])
  })

  it('restores two pending queries independently', async () => {
    const view = await boot('/one\n\n/two')
    const second = consumeSlash(view, { from: 7, to: 11 })
    const first = consumeSlash(view, { from: 1, to: 5 })
    expect(second.restore()).toBe(true)
    expect(first.restore()).toBe(true)
    expect(view.state.doc.children.map((n) => n.textContent)).toEqual(['/one', '/two'])
  })

  it('does not restore when the block was deleted', async () => {
    const view = await boot('Before\n\n/Better Docs\n\nNext')
    const consumed = consumeSlash(view, { from: 9, to: 21 })
    view.dispatch(view.state.tr.delete(8, 10))
    expect(consumed.restore()).toBe(false)
    expect(view.state.doc.children.map((n) => n.textContent)).toEqual(['Before', 'Next'])
  })

  it('restores inline marks together with the query', async () => {
    const view = await boot('**/Better Docs**')
    const consumed = consumeSlash(view, { from: 1, to: view.state.doc.content.size - 1 })
    expect(consumed.restore()).toBe(true)
    const text = view.state.doc.firstChild?.firstChild
    expect(text?.text).toBe('/Better Docs')
    expect(text?.marks.some((mark) => mark.type.name === 'strong')).toBe(true)
  })
})
