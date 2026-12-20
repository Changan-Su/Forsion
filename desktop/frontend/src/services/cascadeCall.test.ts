import { describe, expect, it, vi } from 'vitest'
vi.mock('../i18n', () => ({ registerMessages: () => {}, translate: (k: string) => k }))
vi.mock('./agentRunService', () => ({}))
vi.mock('./backendService', () => ({}))
vi.mock('./realtimeCall', () => ({}))
vi.mock('./callVoice', () => ({}))
import { createTurnRouter, type TurnPort } from './cascadeCall'

function port(active: string | null, steerOk = true) {
  let n = 0
  const calls: string[] = []
  const p: TurnPort & { calls: string[]; active: string | null } = {
    calls, active,
    activeRun: async () => p.active,
    start: async (text) => { calls.push(`start:${text}`); return `r${++n}` },
    steer: async (id, text) => { calls.push(`steer:${id}:${text}`); return steerOk },
    expedite: async (id) => { calls.push(`expedite:${id}`) },
    abort: async (id) => { calls.push(`abort:${id}`) },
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
    expect(await createTurnRouter(p).final('改成周四')).toEqual({ kind: 'steered', runId: 'A' })
    expect(p.calls).toEqual(['steer:A:改成周四', 'expedite:A'])
  })

  it('steer 返回 false(在收尾)→ 等它结束再作新一轮发出,中间又说的话一起带上,不丢', async () => {
    const p = port('A', false)
    const r = createTurnRouter(p)
    expect(await r.final('改成周四')).toEqual({ kind: 'deferred', runId: 'A' })
    expect(await r.final('下午三点')).toEqual({ kind: 'deferred', runId: 'A' })
    expect(p.calls).toEqual(['steer:A:改成周四']) // 第二句不再撞 steer
    p.active = null
    expect(await r.runEnded('A')).toBe('r1')
    expect(p.calls.at(-1)).toBe('start:改成周四\n下午三点')
    expect(await r.runEnded('A')).toBeNull() // 只发一次
  })

  it('整句停止词 → abort,不经模型;没在跑就什么都不发', async () => {
    const p = port('A')
    expect(await createTurnRouter(p).final('停！')).toEqual({ kind: 'stopped', runId: 'A' })
    expect(p.calls).toEqual(['abort:A'])
    const idle = port(null)
    expect(await createTurnRouter(idle).final('stop')).toEqual({ kind: 'stopped', runId: null })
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
    p.start = async (text) => { await new Promise<void>((r) => { release = r }); const id = await slowStart(text); p.active = id; return id }
    const r = createTurnRouter(p)
    const a = r.final('第一句')
    const b = r.final('第二句')
    await Promise.resolve(); await Promise.resolve()
    release()
    expect(await a).toEqual({ kind: 'started', runId: 'r1' })
    expect(await b).toEqual({ kind: 'steered', runId: 'r1' })
  })
})
