import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('../views/activity/replyCard', () => ({ onScreen: () => false }))
vi.mock('./attentionOpen', () => ({ openSessionFromApproval: async () => true, viewSession: async () => {} }))
vi.mock('./appStore', () => ({ useApp: { getState: () => ({}) } }))
import type { WaitingPrompt } from '../../../shared/waitingPrompt'
import { createWaitingNotify, WAIT_MS } from './waitingNotify'

const p = (id: string, sessionId = 's1', kind: WaitingPrompt['kind'] = 'approval'): WaitingPrompt => ({ id, sessionId, kind, sessionTitle: null })

function setup() {
  const log: string[] = []
  const st = { looking: false, gone: {} as Record<string, () => void>, ready: Promise.resolve() }
  const core = createWaitingNotify({
    ready: () => st.ready,
    looking: async () => st.looking,
    show: (sid, items, gone) => { log.push(`show ${sid} ${items.length}`); st.gone[sid] = gone; return true },
    update: (sid, items) => { log.push(`update ${sid} ${items.length}`) },
    withdraw: (sid) => { log.push(`withdraw ${sid}`); st.gone[sid]?.() },
  })
  const add = (x: WaitingPrompt, known?: boolean) => core.change({ type: 'added', item: x, known })
  const rm = (id: string) => core.change({ type: 'removed', id })
  const shown = () => log.filter((l) => !l.startsWith('withdraw'))
  return { log, st, add, rm, shown }
}
const wait = (ms = WAIT_MS) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('任务在等你:什么时候提醒', () => {
  it('停满 1.5 秒才提醒,只提醒一次;同一编号重复到达不算新的', async () => {
    const h = setup()
    h.add(p('a'))
    await wait(WAIT_MS - 1); expect(h.log).toEqual([])
    await wait(1); expect(h.log).toEqual(['show s1 1'])
    h.add(p('a')); h.st.gone.s1()
    await wait(60_000); expect(h.shown()).toEqual(['show s1 1'])
  })
  it('1.5 秒内就批掉:不提醒', async () => {
    const h = setup()
    h.add(p('a')); await wait(1000); h.rm('a'); await wait(5000)
    expect(h.shown()).toEqual([])
  })
  it('正看着:不提醒,之后走开也不补;启动时早就在等的(known)不提醒,但算进件数', async () => {
    const h = setup()
    h.st.looking = true
    h.add(p('a')); await wait(); h.st.looking = false; await wait(5000)
    expect(h.shown()).toEqual([])
    h.add(p('k', 's2'), true); await wait(5000); expect(h.shown()).toEqual([])
    h.add(p('b', 's2')); await wait(); expect(h.shown()).toEqual(['show s2 2'])
  })
  it('会话不在列表里:等列表刷完再判,期间撤下就不提醒', async () => {
    const h = setup()
    let done!: () => void
    h.st.ready = new Promise<void>((r) => { done = r })
    h.add(p('a')); await wait(); h.rm('a'); done(); await wait(5000)
    expect(h.shown()).toEqual([])
  })
})

describe('同一条会话合并,撤下时收走', () => {
  it('卡还在时又来一项:原地改字;批掉一项再改回来;都没了收走', async () => {
    const h = setup()
    h.add(p('a')); await wait(); h.add(p('b')); await wait()
    h.rm('a'); h.rm('b')
    expect(h.log).toEqual(['show s1 1', 'update s1 2', 'update s1 1', 'withdraw s1'])
  })
  it('卡已经收了又来一项:新的一项照样提醒一次,写总件数;两条会话各一张', async () => {
    const h = setup()
    h.add(p('a')); h.add(p('x', 's2')); await wait(); h.st.gone.s1()
    h.add(p('b')); await wait()
    expect(h.log).toEqual(['show s1 1', 'show s2 1', 'show s1 2'])
  })
  it('卡收了以后才批:系统通知照样收走', async () => {
    const h = setup()
    h.add(p('a')); await wait(); h.st.gone.s1(); h.rm('a')
    expect(h.log).toEqual(['show s1 1', 'withdraw s1'])
  })
  it('提醒过的批了、剩下的还没满 1.5 秒:先收走,到点再说剩下的', async () => {
    const h = setup()
    h.add(p('a')); await wait(); h.add(p('b')); await wait(500); h.rm('a')
    expect(h.log).toEqual(['show s1 1', 'withdraw s1'])
    await wait(1000)
    expect(h.log.at(-1)).toBe('show s1 1')
  })
  it('差一点到的第二项:各按自己的时刻算,没到点的不计数;只剩早就在等的那项时照样收走', async () => {
    const h = setup()
    h.add(p('k'), true); h.add(p('a')); await wait(1400); h.add(p('b')); await wait(100)
    expect(h.log).toEqual(['show s1 2'])
    await wait(1400); expect(h.log.at(-1)).toBe('update s1 3')
    h.rm('a'); h.rm('b')
    expect(h.log.slice(2)).toEqual(['update s1 2', 'withdraw s1'])
  })
})
