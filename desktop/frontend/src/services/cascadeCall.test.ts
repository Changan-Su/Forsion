import { describe, expect, it, vi } from 'vitest'
vi.mock('../i18n', () => ({ registerMessages: () => {}, translate: (k: string) => k }))
vi.mock('./agentRunService', () => ({}))
vi.mock('./backendService', () => ({}))
vi.mock('./realtimeCall', () => ({ onCallEvent: () => () => {} }))
vi.mock('./callVoice', () => ({}))
import { createTurnRouter, type TurnPort } from './cascadeCall'

function port(active: string | null, steerOk = true) {
  let n = 0
  const calls: string[] = []
  const p: TurnPort & { calls: string[]; active: string | null } = {
    calls, active,
    activeRun: async () => p.active,
    start: async (text) => { calls.push(`start:${text}`); return `r${++n}` },
    steer: async (id, text) => { calls.push(`steer:${id}:${text}`); return steerOk ? { ok: true, userMessageId: `m${calls.length}` } : { ok: false } },
    expedite: async (id) => { calls.push(`expedite:${id}`) },
    abort: async (id) => { calls.push(`abort:${id}`); return true },
  }
  return p
}

describe('TurnRouter', () => {
  it('没有在跑的 → 起新一轮', async () => {
    const p = port(null)
    expect(await createTurnRouter(p).final('帮我看看日历')).toEqual({ kind: 'started', runId: 'r1' })
    expect(p.calls).toEqual(['start:帮我看看日历'])
  })

  it('在跑 → steer 再 expedite', async () => {
    const p = port('A')
    expect(await createTurnRouter(p).final('改成周四')).toEqual({ kind: 'steered', runId: 'A', messageId: 'm1' })
    expect(p.calls).toEqual(['steer:A:改成周四', 'expedite:A'])
  })

  it('steer 返回 false(在收尾)→ 等它结束再作新一轮发出,中间又说的话一起带上,不丢', async () => {
    const p = port('A', false)
    const r = createTurnRouter(p)
    expect(await r.final('改成周四')).toEqual({ kind: 'deferred', runId: 'A' })
    expect(await r.final('下午三点')).toEqual({ kind: 'deferred', runId: 'A' })
    expect(p.calls).toEqual(['steer:A:改成周四'])
    p.active = null
    expect(await r.runEnded('A')).toEqual({ kind: 'started', runId: 'r1' })
    expect(p.calls.at(-1)).toBe('start:改成周四\n下午三点')
    expect(await r.runEnded('A')).toBeNull()
  })

  it('整句停止词 → abort,不经模型;没在跑就什么都不发', async () => {
    const p = port('A')
    const router = createTurnRouter(p)
    await router.final('change it')
    expect(await router.final('停！')).toEqual({ kind: 'stopped', runId: 'A', confirmed: true })
    expect(p.calls.at(-1)).toBe('abort:A')
    const idle = port(null)
    expect(await createTurnRouter(idle).final('stop')).toEqual({ kind: 'ignored' })
    expect(idle.calls).toEqual([])
  })

  it('喊停作废等着发的话', async () => {
    const p = port('A', false)
    const r = createTurnRouter(p)
    await r.final('改成周四')
    await r.final('算了')
    expect(await r.runEnded('A')).toBeNull()
  })

  it('语气词 / 空定稿不当新消息', async () => {
    const p = port('A')
    const r = createTurnRouter(p)
    expect(await r.final('嗯')).toEqual({ kind: 'ignored' })
    expect(await r.final('  ')).toEqual({ kind: 'ignored' })
    expect(p.calls).toEqual([])
  })

  it('串行:前一段还没路由完,后一段等着(不会并发起两轮)', async () => {
    let release!: () => void
    const p = port(null)
    const slowStart = p.start
    p.start = async (text, requestId) => { await new Promise<void>((r) => { release = r }); const id = await slowStart(text, requestId); p.active = id; return id }
    const r = createTurnRouter(p)
    const a = r.final('第一句')
    const b = r.final('第二句')
    await Promise.resolve(); await Promise.resolve()
    release()
    expect(await a).toEqual({ kind: 'started', runId: 'r1' })
    expect(await b).toEqual({ kind: 'steered', runId: 'r1', messageId: 'm2' })
  })

  it('停止词不排在卡住的请求后面', async () => {
    const p = port('A')
    p.steer = () => new Promise(() => {})
    const r = createTurnRouter(p)
    void r.final('改成周四')
    await Promise.resolve(); await Promise.resolve()
    expect(await r.final('停')).toEqual({ kind: 'stopped', runId: 'A', confirmed: true })
    expect(p.calls).toEqual(['abort:A'])
  })

  it('stops a late start and cancels speech queued before the stop', async () => {
    const p = port(null)
    let release!: (id: string) => void
    p.start = vi.fn(() => new Promise<string>((resolve) => { release = resolve }))
    const r = createTurnRouter(p)
    const first = r.final('start a task')
    const second = r.final('one more')
    await Promise.resolve()
    await Promise.resolve()
    const stopped = r.final('stop')
    release('late')
    expect(await stopped).toMatchObject({ confirmed: true, runId: 'late' })
    expect(await first).toEqual({ kind: 'ignored' })
    expect(await second).toEqual({ kind: 'ignored' })
    expect(p.calls).toEqual(['abort:late'])
    expect(p.start).toHaveBeenCalledOnce()
  })

  it('补发结果未知时报告原话，不重复发送', async () => {
    const p = port('A', false)
    const r = createTurnRouter(p)
    await r.final('改成周四')
    p.active = null
    const start = p.start
    p.start = async () => { throw new Error('offline') }
    await expect(r.runEnded('A')).rejects.toMatchObject({ utterance: '改成周四' })
    p.start = start
    expect(await r.runEnded('A')).toBeNull()
  })

  it('补发时另有一轮在跑 → 插进那一轮', async () => {
    const p = port('A', false)
    const r = createTurnRouter(p)
    await r.final('改成周四')
    p.active = 'B'
    p.steer = async (id, text) => { p.calls.push(`steer:${id}:${text}`); return { ok: true, userMessageId: 'mB' } }
    expect(await r.runEnded('A')).toEqual({ kind: 'steered', runId: 'B', messageId: 'mB' })
  })
})


it('7 never defers to a completed run on a stale status read', async () => {
  const p = port('A', false)
  const router = createTurnRouter(p)
  await router.runEnded('A')
  await router.final('Use Thursday')
  expect(p.calls).toEqual(['start:Use Thursday'])
})

it('13 reports a deferred utterance on lookup failure and never replays it on another end', async () => {
  const p = port('A', false)
  const router = createTurnRouter(p)
  await router.final('Use Thursday')
  p.activeRun = async () => { throw new Error('unknown') }
  await expect(router.runEnded('A')).rejects.toMatchObject({ utterance: 'Use Thursday' })
  expect(await router.runEnded('A')).toBeNull()
})
