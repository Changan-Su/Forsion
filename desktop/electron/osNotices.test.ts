import { describe, expect, it } from 'vitest'
import { createOsNotices, MAX_NOTICES } from './osNotices'

function setup() {
  const posted: { title: string; closed: boolean; click?: () => void }[] = []
  const n = createOsNotices((o) => {
    const rec: (typeof posted)[number] = { title: o.title, closed: false, click: o.onClick }
    posted.push(rec)
    return { close: () => { rec.closed = true } }
  })
  return { posted, n }
}

describe('窗口发的系统通知', () => {
  it('点了把编号送回;点过的不再收走', () => {
    const { posted, n } = setup()
    const got: string[] = []
    n.notify({ title: 't', body: 'b', id: 'wait:s1' }, (id) => got.push(id))
    posted[0].click!(); n.close('wait:s1')
    expect(got).toEqual(['wait:s1'])
    expect(posted[0].closed).toBe(false)
  })
  it('同一编号关旧发新;按编号收走;没编号的照旧只发', () => {
    const { posted, n } = setup()
    n.notify({ title: '1', body: '', id: 'a' }); n.notify({ title: '2', body: '', id: 'a' }); n.notify({ title: '3', body: '' })
    expect(posted.map((p) => p.closed)).toEqual([true, false, false])
    const got: string[] = []
    n.notify({ title: '4', body: '', id: 'b' }, (id) => got.push(id)); n.notify({ title: '5', body: '', id: 'b' }, (id) => got.push(id))
    posted[3].click!(); expect(got).toEqual([]) // 旧的一条迟到的点击不算新的
    n.retain((id) => id !== 'b'); expect(posted[4].closed).toBe(true)
    posted.length = 3
    n.close('a'); n.close('nope')
    expect(posted.map((p) => p.closed)).toEqual([true, true, false])
    expect(posted[2].click).toBeUndefined()
  })
  it('句柄有上限;系统不支持(null)不报错', () => {
    const { posted, n } = setup()
    for (let i = 0; i <= MAX_NOTICES; i++) n.notify({ title: '', body: '', id: `n${i}` })
    n.close('n0'); n.close('n1')
    expect([posted[0].closed, posted[1].closed]).toEqual([false, true])
    expect(() => { const x = createOsNotices(() => null); x.notify({ title: '', body: '', id: 'a' }); x.close('a') }).not.toThrow()
  })
})
