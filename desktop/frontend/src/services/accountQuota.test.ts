import { describe, expect, it } from 'vitest'
import { backgroundAdvisoryFor, isStaleQuotaRead, latestAccountQuota, pickQuotaAdvisory, pointsReadToken, publishAccountQuota, quotaAdvisoryFor, quotaPace, resetCardHoldings, tightestPace } from './accountQuota'

describe('quotaAdvisoryFor', () => {
  it('uses the tighter finite period and exact remaining values', () => {
    expect(quotaAdvisoryFor({
      dailyLimit: 100,
      dailyRemaining: 14.9,
      dailyPercent: 85,
      weeklyLimit: 1_000,
      weeklyRemaining: 104,
      weeklyPercent: 90,
    })).toMatchObject({ period: 'weekly', threshold: 15, remainingPercent: 10.4 })
  })

  it.each([
    [15, 15],
    [10, 10],
    [5, 5],
    [0, 0],
  ] as const)('maps %s%% remaining to the %s advisory level', (remaining, threshold) => {
    expect(quotaAdvisoryFor({ dailyLimit: 100, dailyRemaining: remaining, weeklyLimit: -1 }))
      .toMatchObject({ threshold, exhausted: threshold === 0, critical: threshold <= 5 })
  })

  it('does not warn above 15% or for unlimited periods', () => {
    expect(quotaAdvisoryFor({ dailyLimit: 100, dailyRemaining: 15.1, weeklyLimit: -1 })).toBeNull()
    expect(quotaAdvisoryFor({ dailyLimit: -1, weeklyLimit: -1 })).toBeNull()
  })

  it('falls back to the legacy used-percent fields', () => {
    expect(quotaAdvisoryFor({ dailyLimit: 100, dailyPercent: 96, weeklyLimit: -1 }))
      .toMatchObject({ period: 'daily', threshold: 5, remainingPercent: 4 })
  })
})

describe('background quota advisory (Muse / automations)', () => {
  const bg = (over: Record<string, unknown> = {}) => ({
    dailyLimit: 100, dailyRemaining: 60, weeklyLimit: 100, weeklyRemaining: 100,
    background: { modelId: 'm-cheap', dailyLimit: 15, dailyUsed: 14, dailyRemaining: 1, weeklyLimit: 30, weeklyUsed: 14, weeklyRemaining: 16, ...over },
  })

  it('warns once the bucket is in use and running low', () => {
    expect(backgroundAdvisoryFor(bg())).toMatchObject({ period: 'daily', threshold: 10 })
  })

  it('stays quiet when the server has no counted model or the bucket was never used this period', () => {
    expect(backgroundAdvisoryFor(bg({ modelId: null }))).toBeNull()
    expect(backgroundAdvisoryFor(bg({ dailyUsed: 0, weeklyUsed: 0, dailyRemaining: 0, dailyLimit: 0 }))).toBeNull()
    expect(backgroundAdvisoryFor({ dailyLimit: 100, weeklyLimit: -1 })).toBeNull()
  })

  it('shares the single chat-box slot: the tighter bucket wins, ties go to the main quota', () => {
    const main = quotaAdvisoryFor({ dailyLimit: 100, dailyRemaining: 12, weeklyLimit: -1 })
    const back = backgroundAdvisoryFor(bg())
    expect(pickQuotaAdvisory(main, back)?.bucket).toBe('background')
    expect(pickQuotaAdvisory(quotaAdvisoryFor({ dailyLimit: 100, dailyRemaining: 3, weeklyLimit: -1 }), back)?.bucket).toBe('main')
    expect(pickQuotaAdvisory(back, back)?.bucket).toBe('main')
    expect(pickQuotaAdvisory(null, back)?.bucket).toBe('background')
    expect(pickQuotaAdvisory(null, null)).toBeNull()
  })
})

describe('quotaPace (usage pace tick, 2026-12-13)', () => {
  const DAY = 86400e3
  const end = Date.UTC(2026, 11, 15, 16)
  const week = 7 * DAY

  it('places the even-pace point at the elapsed share of the window', () => {
    const pace = quotaPace(50, end, week, end - 2 * DAY)!
    expect(pace.elapsed).toBeCloseTo(5 / 7)
    expect(pace.used).toBe(0.5)
    expect(pace.runOutAt).toBeNull()
  })

  it('projects when a fast week runs out before the reset', () => {
    const now = end - 2 * DAY
    const pace = quotaPace(82, end, week, now)!
    // 82% in 5 days → 16.4% a day → the last 18% lasts ~1.1 days, ~0.9 days before the reset
    expect(pace.runOutAt).not.toBeNull()
    expect((pace.runOutAt! - now) / DAY).toBeCloseTo(18 / 16.4, 3)
    expect(pace.runOutAt!).toBeLessThan(end)
  })

  it('does not warn for small drift, the very start of a window, or a spent quota', () => {
    expect(quotaPace(73, end, week, end - 2 * DAY)!.runOutAt).toBeNull() // 2 points over pace
    expect(quotaPace(30, end, DAY, end - DAY + 0.03 * DAY)!.runOutAt).toBeNull() // 3% into the day
    expect(quotaPace(33, 1, 1, 0.3)!.runOutAt).toBeNull() // exactly 3 points ahead is not "fast" (no float drift)
    expect(quotaPace(100, end, week, end - 2 * DAY)!.runOutAt).toBeNull()
  })

  it('clamps outside the window and rejects unknown inputs', () => {
    expect(quotaPace(10, end, DAY, end + DAY)!.elapsed).toBe(1)
    expect(quotaPace(10, end, DAY, end - 3 * DAY)!.elapsed).toBe(0)
    expect(quotaPace(null, end, DAY)).toBeNull()
    expect(quotaPace(10, null, DAY)).toBeNull()
    expect(quotaPace(10, end, 0)).toBeNull()
  })

  it('tightestPace picks the earliest run-out', () => {
    const now = end - 2 * DAY
    const weekly = { label: 'w', pace: quotaPace(82, end, week, now) }
    const daily = { label: 'd', pace: quotaPace(90, now + 4 * 3600e3, DAY, now) }
    const calm = { label: 'c', pace: quotaPace(10, end, week, now) }
    expect(tightestPace([weekly, calm, daily])?.label).toBe('d')
    expect(tightestPace([calm])).toBeNull()
  })
})


describe('resetCardHoldings', () => {
  const brief = (q: Parameters<typeof resetCardHoldings>[0]) => resetCardHoldings(q)?.map((r) => `${r.type}:${r.count}:${r.usable}`)
  it('returns null for old servers so nothing tier-related is drawn', () => {
    expect(resetCardHoldings({ resetCards: 3 })).toBeNull()
    expect(resetCardHoldings({ resetCards: 3, resetCardsByType: null })).toBeNull()
  })
  it('lists only held types, super first, all usable when counts match', () => {
    expect(brief({ resetCards: 3, resetCardsByType: { reset_card_max: 2, reset_card: 1, reset_card_plus: 0 } }))
      .toEqual(['reset_card:1:true', 'reset_card_max:2:true'])
  })
  it('greys the lowest tier cards that make up held minus usable', () => {
    expect(brief({ resetCards: 2, resetCardsByType: { reset_card_plus: 1, reset_card_max: 2 } }))
      .toEqual(['reset_card_plus:1:false', 'reset_card_max:2:true'])
    expect(brief({ resetCards: 1, resetCardsByType: { reset_card: 1, reset_card_plus: 2, reset_card_pro: 1 } }))
      .toEqual(['reset_card:1:true', 'reset_card_plus:2:false', 'reset_card_pro:1:false'])
  })
  it('trusts resetCardUsableTypes from the server over the count inference', () => {
    expect(brief({ resetCards: 3, resetCardsByType: { reset_card_plus: 2, reset_card_max: 2 }, resetCardUsableTypes: ['reset_card', 'reset_card_max', 'reset_card_ultra'] }))
      .toEqual(['reset_card_plus:2:false', 'reset_card_max:2:true'])
    expect(brief({ resetCards: 2, resetCardsByType: { reset_card_plus: 1, reset_card_max: 2 }, resetCardUsableTypes: null }))
      .toEqual(['reset_card_plus:1:false', 'reset_card_max:2:true'])
  })
  it('an empty usable list greys everything, super included', () => {
    expect(brief({ resetCards: 0, resetCardsByType: { reset_card: 1, reset_card_max: 1 }, resetCardUsableTypes: [] }))
      .toEqual(['reset_card:1:false', 'reset_card_max:1:false'])
  })
  it('does not guess when the counts cannot be split by tier', () => {
    expect(brief({ resetCards: 3, resetCardsByType: { reset_card_plus: 2, reset_card_max: 2 } }))
      .toEqual(['reset_card_plus:2:true', 'reset_card_max:2:true'].map((s) => s.replace(':true', ':null')))
    expect(brief({ resetCardsByType: { reset_card_plus: 1 } })).toEqual(['reset_card_plus:1:null'])
  })
})

describe('isStaleQuotaRead', () => {
  it('a GET issued before a newer publish (e.g. a card use) is stale and yields to the latest view', () => {
    const issued = pointsReadToken()
    const afterUse = { dailyLimit: 100, dailyRemaining: 100, weeklyLimit: 100, weeklyRemaining: 100, resetCards: 1 }
    publishAccountQuota(afterUse)
    expect(isStaleQuotaRead(issued)).toBe(true)
    expect(latestAccountQuota()).toEqual(afterUse)
    expect(isStaleQuotaRead(pointsReadToken())).toBe(false)
  })
})
