import { describe, expect, it } from 'vitest'
import { dmBubbles, dmChatTopicsOf, dmTimeRows } from './dm'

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
  it('does not split reference links, indented code, setext headings, math or bare-pipe tables', () => {
    for (const t of ['see [doc][1]\n\n[1]: https://x.y', 'a\n\n    code', 'Title\n===\n\nbody', 'a\n\n$$x$$', 'a\n\nx | y\n--- | ---']) expect(dmBubbles(t)).toEqual([t])
  })
  it('splits CRLF blank lines and keeps indented continuations together', () => {
    expect(dmBubbles('一。\r\n\r\n二。')).toEqual(['一。', '二。'])
    expect(dmBubbles('- a\n\n  more of a\n\n结尾。')).toEqual(['- a\n\nmore of a', '结尾。'])
  })
  it('keeps list items with the bubble before them', () => {
    expect(dmBubbles('带这些：\n\n- 电脑\n\n- 充电器\n\n就这些。')).toEqual(['带这些：\n\n- 电脑\n\n- 充电器', '就这些。'])
  })
})

describe('dmTimeRows 带话题', () => {
  const M = (id: string, ts: number, role: 'user' | 'assistant' = 'user') => ({ id, role, timestamp: ts })
  const min = 60_000
  it('换话题就出一行并写上话题名;没分的不算换', () => {
    const tags = new Map([['a', '报销'], ['b', '报销'], ['d', '组会']])
    const rows = dmTimeRows([M('a', 1), M('b', 2, 'assistant'), M('c', 3), M('d', 4), M('e', 5, 'assistant')], (id) => tags.get(id))
    expect([...rows.keys()]).toEqual(['a', 'd'])
    expect(rows.get('a')).toMatchObject({ topic: '报销', ids: ['a', 'b', 'c'] })
    expect(rows.get('d')).toMatchObject({ topic: '组会', ids: ['d', 'e'] })
  })
  it('同一话题隔 5 分钟出的行不重复写话题名', () => {
    const rows = dmTimeRows([M('a', 1), M('b', 10 * min)], () => '报销')
    expect(rows.get('a')?.topic).toBe('报销')
    expect(rows.get('b')?.topic).toBeUndefined()
  })
  it('不给话题时和第一步一样', () => {
    expect([...dmTimeRows([M('a', 1), M('b', 2), M('c', 10 * min)]).keys()]).toEqual(['a', 'c'])
  })
  it('交出去的任务写在用户提出它的那条前面,同一条开出两件就写两件', () => {
    const msgs = [M('a', 1), M('b', 2, 'assistant'), M('c', 10), M('d', 20, 'assistant'), M('e', 30)]
    const rows = dmTimeRows(msgs, undefined, [{ id: 't2', title: '订酒店', createdAt: 26 }, { id: 't1', title: '查航班', createdAt: 25 }])
    expect([...rows.keys()]).toEqual(['a', 'c'])
    expect(rows.get('c')).toMatchObject({ tasks: [{ id: 't1', title: '查航班' }, { id: 't2', title: '订酒店' }], ids: ['c', 'd', 'e'] })
    expect(rows.get('a')?.tasks).toBeUndefined()
  })
  it('回答的时间戳记的是收尾时刻时,任务照样落在提问那条', () => {
    const rows = dmTimeRows([M('a', 1), M('b', 50, 'assistant')], undefined, [{ id: 't', title: 'x', createdAt: 25 }])
    expect(rows.get('a')?.tasks).toEqual([{ id: 't', title: 'x' }])
  })
  it('比手上最早的消息还早的任务不出行', () => {
    const rows = dmTimeRows([M('a', 100), M('b', 101, 'assistant')], undefined, [{ id: 't', title: 'x', createdAt: 5 }])
    expect([...rows.values()].some((r) => r.tasks)).toBe(false)
  })
})

describe('dmChatTopicsOf', () => {
  it('按名字聚合,和分出去的大活同名的不重复列', () => {
    const tags = [
      { messageId: 'a', topic: '报销', manual: false, at: 10 },
      { messageId: 'b', topic: '报销', manual: false, at: 30 },
      { messageId: 'c', topic: '组会', manual: false, at: 20 },
    ]
    const out = dmChatTopicsOf(tags, ['组会'], 40)
    expect(out).toEqual([{ id: 'chat:报销', title: '报销', status: '', at: 30, createdAt: 10, older: false }])
  })
})
