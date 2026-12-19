import { describe, expect, it } from 'vitest'
import { dmBubbles } from './dm'

describe('dmBubbles', () => {
  it('splits plain paragraphs into separate bubbles', () => {
    expect(dmBubbles('好，我来整理。\n\n大概五分钟。')).toEqual(['好，我来整理。', '大概五分钟。'])
  })
  it('keeps a single paragraph as one bubble', () => {
    expect(dmBubbles('一句话。')).toEqual(['一句话。'])
  })
  it('does not split text with code, tables, headings or quotes', () => {
    for (const t of ['a\n\n```js\nx\n```', 'a\n\n| x | y |\n|---|---|', '# t\n\nbody', '> q\n\nbody']) expect(dmBubbles(t)).toEqual([t])
  })
  it('keeps list items with the bubble before them', () => {
    expect(dmBubbles('带这些：\n\n- 电脑\n\n- 充电器\n\n就这些。')).toEqual(['带这些：\n\n- 电脑\n\n- 充电器', '就这些。'])
  })
})
