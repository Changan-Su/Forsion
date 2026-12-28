import { describe, expect, it } from 'vitest'
import { activityBadge } from './badge'

describe('desktop activity', () => {
  it('任务只亮点，待批数字保持不变', () => {
    expect(activityBadge(0, new Map(), new Map(), {}, true)).toEqual({ count: 0, dot: true })
    expect(activityBadge(0, new Map([['approval', { n: 2 }]]), new Map(), {}, true)).toEqual({ count: 2, dot: false })
  })
  it('counts decisions, never surfaces or conversations', () => {
    const waits = new Map([['a',{n:2}],['b',{n:1}]])
    expect(activityBadge(4, waits, new Map([['a','wait']]), {a:{unread:true}})).toEqual({count:3,dot:false})
    expect(activityBadge(4, new Map(), new Map(), {})).toEqual({count:0,dot:true})
  })
  it('does not count ordinary questions or background work as approvals', () => {
    expect(activityBadge(0, new Map(), new Map([['a','wait']]), {})).toEqual({count:0,dot:true})
    expect(activityBadge(0, new Map(), new Map([['a','run']]), {})).toEqual({count:0,dot:false})
    expect(activityBadge(0, new Map(), new Map([['a','run']]), {a:{unread:true}})).toEqual({count:0,dot:true})
  })
})
