// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { bootEditor } from './parseFidelity.testkit'
import { bgSchema, colorSchema, inlineHtmlMarksRemark, underlineSchema } from './marks'
import { wikilinkPlugin } from './wikilink'

describe('双链渲染保留行内格式', () => {
  it('整条双链按自身标记渲染，前文和局部标记不外溢，别名仍打开原锚点', async () => {
    const open = vi.fn()
    const b = await bootEditor(
      '<mark style="background:#fef3a1">[[Note#Part|Label]] 后文</mark>[[Next]] 和 <mark>[[Half</mark>]]\n\n' +
      '<span style="color:#2159d3"><u>[[Missing]]</u></span> **[[Bold]]**\n\n<mark>[[Page]]</mark>\n',
      { extra: [inlineHtmlMarksRemark, underlineSchema, colorSchema, bgSchema, wikilinkPlugin(open, t => t !== 'Missing')].flat() },
    )
    try {
      const links = [...b.view.dom.querySelectorAll<HTMLElement>('.wikilink[data-wiki]')]
      const [alias, next, half, missing, bold, page] = links
      expect(alias.textContent).toBe('Label')
      expect(alias.closest('mark[data-hl="yellow"]')?.textContent).toEqual(expect.stringContaining('后文'))
      expect(next.closest('mark')).toBeNull()
      expect(half.closest('mark')).toBeNull()
      expect(missing.matches('.wikilink-unresolved')).toBe(true)
      expect(missing.closest('u')).toBeTruthy()
      expect(missing.closest('[data-amx-fg]')).toBeTruthy()
      expect(bold.closest('strong')).toBeTruthy()
      expect(page.matches('.wikilink-page')).toBe(true)
      expect(page.closest('mark')).toBeTruthy()
      alias.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }))
      expect(open.mock.calls[0][0]).toBe('Note#Part')
    } finally {
      await b.destroy()
    }
  })

  it('改色、清除和切换 == 高亮后刷新同一个目标的可见格式', async () => {
    const src = '[[Note]]'
    const b = await bootEditor(src + '\n', {
      extra: [inlineHtmlMarksRemark, bgSchema, wikilinkPlugin(vi.fn(), () => true)].flat(),
    })
    try {
      const v = b.view
      const link = () => v.dom.querySelector<HTMLElement>('.wikilink[data-wiki="Note"]')!
      const end = 1 + src.length
      const bg = v.state.schema.marks.amadeusBg
      for (const color of ['#fef3a1', '#cce2fe']) {
        v.dispatch(v.state.tr.addMark(1, end, bg.create({ bg: color })))
        expect(link().closest('mark')?.getAttribute('data-amx-bg')).toBe(color)
      }
      v.dispatch(v.state.tr.removeMark(1, end, bg))
      expect(link().closest('mark')).toBeNull()
      v.dispatch(v.state.tr.insertText('==', end).insertText('==', 1))
      expect(link().classList.contains('amx-obs-hl')).toBe(true)
      v.dispatch(v.state.tr.delete(end + 2, end + 4).delete(1, 3))
      expect(link().classList.contains('amx-obs-hl')).toBe(false)
    } finally {
      await b.destroy()
    }
  })
})
