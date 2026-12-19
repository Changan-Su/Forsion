import { describe, expect, it } from 'vitest'
import { recipientOptions } from './recipients'

const names: Record<string, string> = { u1: '卜算子', u2: '卜算子', u3: 'Muse' }
const base = {
  agents: [{ key: 'agent:bu-a', uid: 'u1', unread: 2 }, { key: 'agent:bu-b', uid: 'u2', unread: 0 }, { key: 'agent:muse', uid: 'u3', unread: 0 }],
  name: (id: string) => names[id] ?? id, me: '我', error: '不可用',
}

describe('recipientOptions', () => {
  it('看自己:我是当前项,重名带 slug,未读照传', () => {
    const out = recipientOptions({ ...base, uid: null, personUid: 'h' })
    expect(out.map(o => [o.label, o.count, o.current])).toEqual([
      ['我', 0, true], ['卜算子 · bu-a', 2, false], ['卜算子 · bu-b', 0, false], ['Muse', 0, false],
    ])
  })
  it('看 Agent:按 person.uid 打勾(信箱别名落到同一人)', () => {
    const out = recipientOptions({ ...base, uid: 'box:k', personUid: 'u3' })
    expect(out.filter(o => o.current).map(o => o.label)).toEqual(['Muse'])
  })
  it('uid 找不到人:补一行当前的错误项', () => {
    const out = recipientOptions({ ...base, uid: 'gone', personUid: undefined })
    expect(out[1]).toMatchObject({ kind: 'error', value: 'gone', current: true })
    expect(out.filter(o => o.current)).toHaveLength(1)
  })
})
