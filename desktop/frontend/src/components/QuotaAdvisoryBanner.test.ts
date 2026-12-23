// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocaleProvider, setLocaleGlobal } from '../i18n'
import { QuotaAdvisoryBanner } from './QuotaAdvisoryBanner'
import { pointsWritePhase, recoverPointsState, resetAccountQuotaScope, resetPointsAutoDeductBridge, setPointsAutoDeduct } from '../tangu/pointsAutoDeduct'
import { confirmPointsWrite, pointsReadToken, publishAccountQuota, reconcilePointsRead, refreshAccountQuota, subscribeAccountQuota } from '../services/accountQuota'

let host: HTMLDivElement
let root: Root
const onToast = vi.fn()
const tick = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  onToast.mockReset()
  localStorage.removeItem('tangu:points-continuation-notice:test-account')
  setLocaleGlobal('zh')
  resetAccountQuotaScope()
  resetPointsAutoDeductBridge()
  window.tangu = {
    accountQuota: vi.fn().mockResolvedValue({
      status: 200,
      json: { dailyLimit: 100, dailyRemaining: 60, weeklyLimit: 100, weeklyRemaining: 8, resetCards: 2 },
    }),
    accountUseResetCard: vi.fn().mockResolvedValue({
      status: 200,
      json: {
        success: true,
        quota: { dailyLimit: 100, dailyRemaining: 100, weeklyLimit: 100, weeklyRemaining: 100 },
        resetCards: 1,
      },
    }),
    openPayCenter: vi.fn().mockResolvedValue({ ok: true }),
  } as any
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  delete window.tangu
})

async function mount(loggedIn = true, messageAnchor = 'reply-1', account = 'test-account', atTail = true, tailHost?: HTMLDivElement): Promise<void> {
  await act(async () => root.render(React.createElement(LocaleProvider, {
    children: React.createElement(QuotaAdvisoryBanner, { loggedIn, account, messageAnchor, atTail, tailHost, onToast }),
  })))
  await tick()
}

function button(text: string): HTMLButtonElement {
  const found = [...host.querySelectorAll<HTMLButtonElement>('button')].find((el) => el.textContent?.includes(text))
  expect(found, `Missing button: ${text}`).toBeTruthy()
  return found!
}

it('shows the tighter quota period with upgrade and reset actions', async () => {
  await mount()
  expect(host.textContent).toContain('本周 AI 额度即将用尽，仅剩 8%')
  expect(button('升级会员')).toBeTruthy()
  expect(button('使用重置卡（2）')).toBeTruthy()
  await act(async () => button('升级会员').click())
  expect(window.tangu!.openPayCenter).toHaveBeenCalledOnce()
})

it('ctx.app.accountQuotaChanged re-reads the quota, and an older in-flight read cannot overwrite it', async () => {
  await mount()
  expect(button('使用重置卡（2）')).toBeTruthy()
  let resolveOld!: (v: unknown) => void
  const fresh = { dailyLimit: 100, dailyRemaining: 60, weeklyLimit: 100, weeklyRemaining: 8, resetCards: 1 }
  window.tangu!.accountQuota = vi.fn()
    .mockImplementationOnce(() => new Promise((r) => { resolveOld = r })) // 先发出的旧读取(窗口聚焦触发),迟迟不回
    .mockResolvedValue({ status: 200, json: fresh }) as any
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  // 插件(Extend 背包用完卡)调 ctx.app.accountQuotaChanged → 落到 refreshAccountQuota(接缝本身见 lockedBundle.test)
  await act(async () => { await refreshAccountQuota() })
  await tick()
  expect(button('使用重置卡（1）')).toBeTruthy()
  await act(async () => { resolveOld({ status: 200, json: { dailyLimit: 100, dailyRemaining: 60, weeklyLimit: 100, weeklyRemaining: 8, resetCards: 2 } }) })
  await tick()
  expect(button('使用重置卡（1）')).toBeTruthy() // 旧的「2 张」没盖回来
})

it('old servers: same button, no tier row, ceremony after use, and one re-read because the reply lacks tier fields', async () => {
  await mount()
  expect(host.querySelector('[data-testid="reset-card-holdings"]')).toBeNull()
  expect(button('使用重置卡（2）')).toBeTruthy()
  const reads = (window.tangu!.accountQuota as any).mock.calls.length
  ;(window.tangu!.accountQuota as any).mockResolvedValue({ status: 200, json: { dailyLimit: 100, dailyRemaining: 100, weeklyLimit: 100, weeklyRemaining: 100, resetCards: 1 } })
  await act(async () => button('使用重置卡（2）').click())
  await act(async () => button('再次点击确认').click())
  await tick()
  expect(window.tangu!.accountUseResetCard).toHaveBeenCalledTimes(1)
  expect(window.tangu!.accountUseResetCard).toHaveBeenCalledWith('both', 'chat-banner')
  expect((window.tangu!.accountQuota as any).mock.calls.length).toBe(reads + 1)
  const dialog = document.body.querySelector('[role="dialog"]')
  expect(dialog?.textContent).toContain('额度已焕新')
  expect(dialog?.textContent).toContain('FORSION · 重置卡')
  expect(dialog?.textContent).not.toContain('用掉了')
  expect(dialog?.textContent).toContain('重置卡剩余 1 张')
  expect(document.body.querySelector('[data-testid="reset-card-holdings"]')).toBeNull()
  expect(onToast).not.toHaveBeenCalled()
})

it('a reply missing tier fields does not keep the stale holdings: it re-reads and shows the fresh ones', async () => {
  window.tangu!.accountQuota = vi.fn()
    .mockResolvedValueOnce({ status: 200, json: { dailyLimit: 100, dailyRemaining: 60, weeklyLimit: 100, weeklyRemaining: 8, resetCards: 2, resetCardsByType: { reset_card_max: 2 }, resetCardUsableTypes: ['reset_card', 'reset_card_max'] } })
    .mockResolvedValue({ status: 200, json: { dailyLimit: 100, dailyRemaining: 100, weeklyLimit: 100, weeklyRemaining: 100, resetCards: 1, resetCardsByType: { reset_card_max: 1 }, resetCardUsableTypes: ['reset_card', 'reset_card_max'] } }) as any
  window.tangu!.accountUseResetCard = vi.fn().mockResolvedValue({ status: 200, json: { success: true, quota: { dailyLimit: 100, dailyRemaining: 100, weeklyLimit: 100, weeklyRemaining: 100 }, resetCards: 1 } }) as any
  let latest: any = null
  const off = subscribeAccountQuota((q) => { latest = q })
  await mount()
  await act(async () => button('使用重置卡（2）').click())
  await act(async () => button('再次点击确认').click())
  await tick()
  off()
  expect(window.tangu!.accountQuota).toHaveBeenCalledTimes(2)
  expect(latest?.resetCardsByType).toEqual({ reset_card_max: 1 })
})

it('quota null in the reply and a failed re-read: toast success, no restored progress', async () => {
  window.tangu!.accountUseResetCard = vi.fn().mockResolvedValue({ status: 200, json: { success: true, quota: null, resetCards: 1, resetCardsByType: null, resetCardUsableTypes: null, cardType: 'reset_card_max' } }) as any
  await mount()
  ;(window.tangu!.accountQuota as any).mockResolvedValue({ status: 503, json: null })
  await act(async () => button('使用重置卡（2）').click())
  await act(async () => button('再次点击确认').click())
  await tick()
  expect(document.body.querySelector('.reset-ceremony[role="dialog"]')).toBeNull()
  expect(onToast).toHaveBeenCalledWith('已用掉 1 张重置卡 Max', false)
})

it('quota_not_initialized: reads quota once, retries once', async () => {
  window.tangu!.accountUseResetCard = vi.fn()
    .mockResolvedValueOnce({ status: 409, json: { error: 'quota_not_initialized' } })
    .mockResolvedValue({ status: 200, json: { success: true, quota: { dailyLimit: 100, dailyRemaining: 100, weeklyLimit: 100, weeklyRemaining: 100 }, resetCards: 1, resetCardsByType: { reset_card: 1 }, resetCardUsableTypes: ['reset_card'], cardType: 'reset_card' } }) as any
  await mount()
  const reads = (window.tangu!.accountQuota as any).mock.calls.length
  await act(async () => button('使用重置卡（2）').click())
  await act(async () => button('再次点击确认').click())
  await tick()
  expect(window.tangu!.accountUseResetCard).toHaveBeenCalledTimes(2)
  expect((window.tangu!.accountQuota as any).mock.calls.length).toBe(reads + 1)
  expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain('用掉了 1 张超级重置卡')
})

it('an empty usable list greys every held type, super included, with a visible reason', async () => {
  window.tangu!.accountQuota = vi.fn().mockResolvedValue({
    status: 200,
    json: { dailyLimit: 100, dailyRemaining: 60, weeklyLimit: 100, weeklyRemaining: 8, resetCards: 0, resetCardsByType: { reset_card: 1, reset_card_plus: 1 }, resetCardUsableTypes: [] },
  }) as any
  await mount()
  const row = host.querySelector('[data-testid="reset-card-holdings"]')!
  expect([...row.querySelectorAll('[data-card-type]')].map((el) => el.getAttribute('data-usable'))).toEqual(['false', 'false'])
  expect(row.querySelector('.reset-card-holdings-note')?.textContent).toBe('（灰色的当前会员档位用不了）')
})

it('lists held tier cards, greys the ones the tier cannot use, and names the card spent', async () => {
  window.tangu!.accountQuota = vi.fn().mockResolvedValue({
    status: 200,
    json: { dailyLimit: 100, dailyRemaining: 60, weeklyLimit: 100, weeklyRemaining: 8, resetCards: 2, resetCardsByType: { reset_card: 0, reset_card_plus: 1, reset_card_max: 2 } },
  }) as any
  window.tangu!.accountUseResetCard = vi.fn().mockResolvedValue({
    status: 200,
    json: { success: true, quota: { dailyLimit: 100, dailyRemaining: 100, weeklyLimit: 100, weeklyRemaining: 100 }, resetCards: 1, resetCardsByType: { reset_card_plus: 1, reset_card_max: 1 }, cardType: 'reset_card_max' },
  }) as any
  await mount()
  const row = host.querySelector('[data-testid="reset-card-holdings"]')!
  expect(row.textContent).toBe('持有重置卡：Plus ×1 · Max ×2（灰色的当前会员档位用不了）')
  expect(row.textContent).not.toContain('reset_card')
  expect(row.querySelector('[data-card-type="reset_card_plus"]')?.getAttribute('data-usable')).toBe('false')
  expect(row.querySelector('[data-card-type="reset_card_plus"]')?.getAttribute('title')).toContain('当前会员档位用不了')
  expect(row.querySelector('[data-card-type="reset_card_max"]')?.getAttribute('data-usable')).toBeNull()
  await act(async () => button('使用重置卡（2）').click())
  await act(async () => button('再次点击确认').click())
  await tick()
  expect(window.tangu!.accountUseResetCard).toHaveBeenCalledWith('both', 'chat-banner') // 不带 cardType,服务端自动挑
  const dialog = document.body.querySelector('[role="dialog"]')
  expect(dialog?.textContent).toContain('用掉了 1 张重置卡 Max')
  expect(dialog?.textContent).toContain('FORSION · 重置卡 Max')
})

it('explains reset card error codes in plain words', async () => {
  for (const [error, text] of [['reset_card_tier_too_low', '你手里的重置卡档位低于当前会员，用不了'], ['quota_not_initialized', '额度还没准备好，请稍后再试'], ['invalid_card_type', '这种重置卡用不了，请刷新后再试'], ['RESET_CARD_NOT_FOR_SALE', '超级重置卡不出售，只能通过活动或发放获得']]) {
    onToast.mockReset()
    window.tangu!.accountUseResetCard = vi.fn().mockResolvedValue({ status: 409, json: { error, detail: 'raw detail' } }) as any
    await mount()
    await act(async () => button('使用重置卡（2）').click())
    await act(async () => button('再次点击确认').click())
    await tick()
    expect(onToast).toHaveBeenCalledWith(text, true)
    await act(async () => root.unmount())
    root = createRoot(host)
  }
})

it('requires confirmation, then shows the restored quotas after success', async () => {
  await mount()
  // 旧回包没有分档字段 → 用卡后重读一次,重读拿到用卡后的额度
  ;(window.tangu!.accountQuota as any).mockResolvedValue({ status: 200, json: { dailyLimit: 100, dailyRemaining: 100, weeklyLimit: 100, weeklyRemaining: 100, resetCards: 1 } })
  await act(async () => button('使用重置卡（2）').click())
  expect(window.tangu!.accountUseResetCard).not.toHaveBeenCalled()
  expect(host.textContent).toContain('再次点击确认')
  await act(async () => button('再次点击确认').click())
  await tick()
  expect(window.tangu!.accountUseResetCard).toHaveBeenCalledWith('both', 'chat-banner') // 末位 entry(遥测 v3)
  expect(host.querySelector('.t2-quota-advisory')).toBeNull()
  const dialog = document.body.querySelector('[role="dialog"]')
  expect(dialog?.textContent).toContain('额度已焕新')
  expect(dialog?.textContent).toContain('60%')
  expect(dialog?.textContent).toContain('8%')
  expect(dialog?.textContent).toContain('100%')
  expect(dialog?.textContent).toContain('重置卡剩余 1 张')
  expect(onToast).not.toHaveBeenCalled()
  await act(async () => document.body.querySelector<HTMLButtonElement>('.reset-ceremony-continue')?.click())
  expect(document.body.querySelector('[role="dialog"]')).toBeNull()
})

it('keeps the quota notice and skips the ceremony when consumption fails', async () => {
  window.tangu!.accountUseResetCard = vi.fn().mockResolvedValue({ status: 500, json: { detail: '服务暂不可用' } }) as any
  await mount()
  await act(async () => button('使用重置卡（2）').click())
  await act(async () => button('再次点击确认').click())
  await tick()
  expect(host.querySelector('.t2-quota-advisory')).not.toBeNull()
  expect(document.body.querySelector('[role="dialog"]')).toBeNull()
  expect(onToast).toHaveBeenCalledWith('服务暂不可用', true)
})

it('stays hidden for signed-out users', async () => {
  await mount(false)
  expect(window.tangu!.accountQuota).not.toHaveBeenCalled()
  expect(host.querySelector('.t2-quota-advisory')).toBeNull()
})

describe('background quota (Muse / automations)', () => {
  const bgQuota = (over: Record<string, unknown> = {}) => ({
    status: 200,
    json: {
      dailyLimit: 100, dailyRemaining: 80, weeklyLimit: 100, weeklyRemaining: 90, resetCards: 0,
      background: { modelId: 'm-cheap', dailyLimit: 15, dailyUsed: 15, dailyRemaining: 0, weeklyLimit: 15, weeklyUsed: 15, weeklyRemaining: 0, autoMain: false, ...over },
    },
  })

  it('takes the single slot when the background bucket runs out, and offers a confirmed move from the main quota', async () => {
    window.tangu!.accountQuota = vi.fn().mockResolvedValue(bgQuota()) as any
    ;(window.tangu as any).backendStatus = vi.fn()
    ;(window.tangu as any).accountBgConvert = vi.fn().mockResolvedValue({
      status: 200,
      json: { success: true, quota: bgQuota({ dailyLimit: 25, dailyRemaining: 10, weeklyLimit: 25, weeklyRemaining: 10 }).json },
    })
    await mount()
    const banner = host.querySelector('.t2-quota-advisory')
    expect(banner?.getAttribute('data-bucket')).toBe('background')
    expect(host.textContent).toContain('今日后台额度已用尽，使用云端默认后台模型的 Super Agent 和自动化已暂停')
    expect(host.textContent).not.toContain('使用重置卡')
    await act(async () => button('从 AI 额度转入 10%').click())
    expect((window.tangu as any).accountBgConvert).not.toHaveBeenCalled()
    await act(async () => button('再次点击确认').click())
    await tick()
    expect((window.tangu as any).accountBgConvert).toHaveBeenCalledWith(10, 'chat-banner')
    expect(onToast).toHaveBeenCalledWith('已从 AI 额度转入 10%，本周期有效')
    expect(host.querySelector('.t2-quota-advisory')).toBeNull()
  })

  it('says so when the exhausted bucket is continuing on the main quota', async () => {
    window.tangu!.accountQuota = vi.fn().mockResolvedValue(bgQuota({ autoMain: true })) as any
    ;(window.tangu as any).backendStatus = vi.fn()
    await mount()
    expect(host.textContent).toContain('今日后台额度已用尽，正在用 AI 额度继续')
  })

  it('a delayed background conversion preserves a later confirmed points setting', async () => {
    window.tangu!.accountQuota = vi.fn().mockResolvedValue(bgQuota()) as any
    ;(window.tangu as any).backendStatus = vi.fn()
    const response = { status: 200, json: { success: true, quota: { ...bgQuota().json, pointsAutoDeduct: true } } }
    let complete!: (value: typeof response) => void
    ;(window.tangu as any).accountBgConvert = vi.fn(() => new Promise<typeof response>((resolve) => { complete = resolve }))
    const onQuota = vi.fn()
    const off = subscribeAccountQuota(onQuota)
    try {
      await mount()
      await act(async () => button('从 AI 额度转入 10%').click())
      await act(async () => button('再次点击确认').click())
      confirmPointsWrite(false)
      await act(async () => complete(response))
      expect(onQuota).toHaveBeenLastCalledWith(expect.objectContaining({ pointsAutoDeduct: false }))
    } finally { off() }
  })

  it('never shows the background bucket where Muse cannot run (no local engine)', async () => {
    window.tangu!.accountQuota = vi.fn().mockResolvedValue(bgQuota()) as any
    await mount()
    expect(host.querySelector('.t2-quota-advisory')).toBeNull()
  })
})

describe('额度用完:用重置卡 / 用积分继续两条路', () => {
  const exhausted = (over: Record<string, unknown> = {}) => ({
    status: 200,
    json: { dailyLimit: 100, dailyRemaining: 40, weeklyLimit: 100, weeklyRemaining: 0, resetCards: 2, pointsAutoDeduct: false, pointsBalance: 500, modelMultiplierCap: 2.5, ...over },
  })
  const has = (text: string) => [...host.querySelectorAll('button')].some((el) => el.textContent?.includes(text))
  const banner = () => host.querySelector<HTMLElement>('.t2-quota-advisory')

  it('shows recorded overdraft and reopens the reminder at the server limit', async () => {
    const current = exhausted({ weeklyLimit: 2000, weeklyUsed: 2240, runOverdraftPercent: 20 })
    window.tangu!.accountQuota = vi.fn().mockResolvedValue(current) as any
    await mount()
    expect(host.textContent).toContain('已预支 240 / 400 点（上限 20%）')
    await act(async () => publishAccountQuota({ ...current.json, weeklyUsed: 2399, dailyUsed: 105, dailyRemaining: 0 }))
    expect(host.textContent).toContain('已预支 399 / 400 点')
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="关闭额度提示"]')?.click())
    expect(banner()).toBeNull()
    await act(async () => publishAccountQuota({ ...current.json, weeklyUsed: 2400, dailyUsed: 100, dailyRemaining: 0 }))
    expect(host.textContent).toContain('本周 AI 额度已用尽，预支已达上限')
    await act(async () => publishAccountQuota({ ...current.json, weeklyUsed: 2400, pointsAutoDeduct: true }))
    expect(host.textContent).toContain('已开启「用积分继续」')
    expect(host.textContent).not.toContain('已预支 400 / 400 点')
  })

  it('开关没开、有卡有积分:两条路都给;用积分要再点一次确认,成功后变成普通提示带余额', async () => {
    window.tangu!.accountQuota = vi.fn().mockResolvedValue(exhausted()) as any
    const cloudInvoke = vi.fn().mockResolvedValue({ status: 200, json: { success: true, pointsAutoDeduct: true, quota: exhausted({ pointsAutoDeduct: true, resetCards: undefined, pointsBalance: undefined }).json } })
    ;(window.tangu as any).cloudInvoke = cloudInvoke
    await mount()
    expect(host.textContent).toContain('本周 AI 额度已用尽')
    expect(has('使用重置卡（2）')).toBe(true)
    await act(async () => button('用积分继续').click())
    expect(cloudInvoke).not.toHaveBeenCalled()
    expect(has('确认用积分继续')).toBe(true)
    await act(async () => button('确认用积分继续').click())
    await tick()
    expect(cloudInvoke).toHaveBeenCalledWith('account:pointsAutoDeduct', true, 'chat-banner')
    expect(host.textContent).toContain('本周 AI 额度已用完，已开启「用积分继续」')
    expect(host.textContent).toContain('积分余额 500') // 回包不含余额,沿用读到的那份
    expect(banner()?.dataset.level).toBe('info')
    expect(has('用积分继续')).toBe(false)
    expect(has('使用重置卡（2）')).toBe(false) // 积分续用的确认是独立的简短通知
  })

  it('积分续用每段只提醒一次，扣费、切消息和重挂后不重复，积分用尽后可再次提醒', async () => {
    const current = exhausted({ pointsAutoDeduct: true, pointsBalance: 300 })
    window.tangu!.accountQuota = vi.fn().mockResolvedValue(current) as any
    await mount(true, 'reply-1', 'test-account', false)
    expect(banner()).toBeNull()
    await mount()
    expect(host.textContent).toContain('积分余额 300')

    await act(async () => publishAccountQuota({ ...current.json, pointsBalance: 290 }))
    expect(host.textContent).toContain('积分余额 300')
    await mount(true, 'reply-2')
    expect(banner()).toBeNull()
    await act(async () => root.unmount())
    root = createRoot(host)
    await mount(true, 'other-chat-reply')
    expect(banner()).toBeNull()

    await act(async () => publishAccountQuota({ ...current.json, pointsBalance: 0 }))
    expect(host.textContent).toContain('积分也用完了')
    await act(async () => publishAccountQuota(current.json))
    expect(host.textContent).toContain('已开启「用积分继续」')
  })

  it('旧的焦点读取不会在新额度用尽之后重新开启同一段积分提示', async () => {
    let finish!: (response: unknown) => void
    const old = new Promise((resolve) => { finish = resolve })
    const current = exhausted({ pointsAutoDeduct: true })
    window.tangu!.accountQuota = vi.fn().mockReturnValue(old) as any
    await mount()
    await act(async () => publishAccountQuota(current.json))
    expect(banner()?.dataset.points).toBe('on')
    await act(async () => finish(exhausted({ weeklyRemaining: 50 })))
    await mount(true, 'reply-2')
    await act(async () => publishAccountQuota(current.json))
    expect(banner()).toBeNull()
  })

  it('会话切换时仍结算旧消息下发起的重置卡操作', async () => {
    let finish!: (response: unknown) => void
    window.tangu!.accountUseResetCard = vi.fn(() => new Promise((resolve) => { finish = resolve })) as any
    const previous = document.createElement('div')
    const current = document.createElement('div')
    await mount()
    host.append(previous, current)
    await mount(true, 'reply-1', 'test-account', true, previous)
    await act(async () => button('使用重置卡（2）').click())
    await act(async () => button('再次点击确认').click())
    await mount(true, 'reply-2', 'test-account', true, current)
    await act(async () => finish({ status: 200, json: { success: true, quota: exhausted({ weeklyRemaining: 100 }).json, resetCards: 1 } }))
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain('重置卡剩余 1 张')
  })

  it('跨到新的周额度周期时可以再次提示，且换号预备期间的额度不会被发布', async () => {
    const current = exhausted({ pointsAutoDeduct: true, weeklyResetAt: '2026-12-11' })
    window.tangu!.accountQuota = vi.fn().mockResolvedValue(current) as any
    await mount()
    expect(banner()?.dataset.points).toBe('on')
    await mount(true, 'reply-2')
    window.tangu!.accountQuota = vi.fn().mockResolvedValue(null) as any
    await act(async () => resetAccountQuotaScope(true))
    await act(async () => publishAccountQuota(exhausted({ pointsAutoDeduct: true, weeklyResetAt: '2026-12-18' }).json))
    expect(banner()).toBeNull()
    await act(async () => resetAccountQuotaScope())
    await act(async () => publishAccountQuota(current.json))
    expect(banner()).toBeNull()
    await act(async () => publishAccountQuota(exhausted({ pointsAutoDeduct: true, weeklyResetAt: '2026-12-18' }).json))
    expect(banner()?.dataset.points).toBe('on')
  })

  it('开着积分仍遇到额度拦截时保留用卡入口，恢复后再提示积分续用', async () => {
    window.tangu!.accountQuota = vi.fn().mockResolvedValue(exhausted({ pointsAutoDeduct: true })) as any
    await act(async () => root.render(React.createElement(LocaleProvider, {
      children: React.createElement(QuotaAdvisoryBanner, {
        loggedIn: true, account: 'test-account', messageAnchor: 'blocked-reply', blocked: true, onToast,
      }),
    })))
    await tick()
    expect(has('使用重置卡（2）')).toBe(true)
    expect(host.textContent).not.toContain('已开启「用积分继续」')
    await mount()
    expect(host.textContent).toContain('已开启「用积分继续」')
  })

  it('没卡、积分为 0:不挂灰色的重置卡按钮,积分那条换成「充值积分」打开支付中心', async () => {
    window.tangu!.accountQuota = vi.fn().mockResolvedValue(exhausted({ resetCards: 0, pointsBalance: 0 })) as any
    ;(window.tangu as any).cloudInvoke = vi.fn()
    await mount()
    expect(has('重置卡')).toBe(false)
    expect(has('用积分继续')).toBe(false)
    await act(async () => button('充值积分').click())
    expect(window.tangu!.openPayCenter).toHaveBeenCalledOnce()
  })

  it('开关开着但积分也用完了:提示充值积分 / 升级会员', async () => {
    window.tangu!.accountQuota = vi.fn().mockResolvedValue(exhausted({ pointsAutoDeduct: true, pointsBalance: 0, resetCards: 0 })) as any
    await mount()
    expect(host.textContent).toContain('本周 AI 额度已用完，积分也用完了')
    expect(banner()?.dataset.level).toBe('critical')
    expect(has('充值积分')).toBe(true)
    expect(has('升级会员')).toBe(true)
  })

  it('没有扩展通道(网页 / 手机 / 没装扩展):不给「用积分继续」,只留用卡与升级', async () => {
    window.tangu!.accountQuota = vi.fn().mockResolvedValue(exhausted()) as any
    await mount()
    expect(has('用积分继续')).toBe(false)
    expect(has('使用重置卡（2）')).toBe(true)
    expect(has('升级会员')).toBe(true)
  })

  it('旧服务端(额度视图没有 pointsBalance / modelMultiplierCap):不给积分那条路,也不当余额 0 去提示充值', async () => {
    window.tangu!.accountQuota = vi.fn().mockResolvedValue(exhausted({ pointsBalance: undefined, modelMultiplierCap: undefined })) as any
    ;(window.tangu as any).cloudInvoke = vi.fn()
    await mount()
    expect(has('用积分继续')).toBe(false)
    expect(has('充值积分')).toBe(false)
  })

  it('宿主比扩展新(通道不存在 → No handler):按钮消失并说一句', async () => {
    window.tangu!.accountQuota = vi.fn().mockResolvedValue(exhausted()) as any
    ;(window.tangu as any).cloudInvoke = vi.fn().mockRejectedValue(new Error("Error invoking remote method 'account:pointsAutoDeduct': Error: No handler registered for 'account:pointsAutoDeduct'"))
    await mount()
    await act(async () => button('用积分继续').click())
    await act(async () => button('确认用积分继续').click())
    await tick()
    expect(has('用积分继续')).toBe(false)
    expect(onToast).toHaveBeenCalledWith('积分继续暂时开不了，请稍后再试', true)
  })

  it('503 / 老服务端 410:提示稍后再试;status 0 没收到结果:重读额度视图以服务端为准', async () => {
    window.tangu!.accountQuota = vi.fn().mockResolvedValue(exhausted()) as any
    const cloudInvoke = vi.fn().mockResolvedValueOnce({ status: 503, json: { error: 'points_fallback_unavailable' } })
    ;(window.tangu as any).cloudInvoke = cloudInvoke
    await mount()
    await act(async () => button('用积分继续').click())
    await act(async () => button('确认用积分继续').click())
    await tick()
    expect(onToast).toHaveBeenCalledWith('积分继续暂时开不了，请稍后再试', true)
    onToast.mockReset()
    cloudInvoke.mockResolvedValueOnce({ status: 0, error: 'network' })
    window.tangu!.accountQuota = vi.fn().mockResolvedValue(exhausted({ pointsAutoDeduct: true })) as any
    await act(async () => button('用积分继续').click())
    await act(async () => button('确认用积分继续').click())
    await tick()
    expect(onToast).not.toHaveBeenCalled()
    expect(window.tangu!.accountQuota).toHaveBeenCalled()
    expect(host.textContent).toContain('已开启「用积分继续」')
  })

  const deferred = <T,>() => { let resolve!: (v: T) => void; const promise = new Promise<T>((r) => { resolve = r }); return { promise, resolve } }
  const confirmPoints = async () => {
    await act(async () => button('用积分继续').click())
    await act(async () => button('确认用积分继续').click())
  }

  it('不乐观翻转:在途时保持原样、禁用、忙碌;回包说没开就照回包显示没开', async () => {
    window.tangu!.accountQuota = vi.fn().mockResolvedValue(exhausted()) as any
    const d = deferred<any>()
    ;(window.tangu as any).cloudInvoke = vi.fn().mockReturnValue(d.promise)
    await mount()
    await confirmPoints()
    expect(host.textContent).toContain('本周 AI 额度已用尽')
    expect(host.textContent).not.toContain('已开启「用积分继续」')
    const busy = [...host.querySelectorAll<HTMLButtonElement>('button.points')][0]
    expect(busy.disabled).toBe(true)
    expect(busy.querySelector('svg')?.classList.contains('spin')).toBe(true)
    await act(async () => { d.resolve({ status: 200, json: { success: true, pointsAutoDeduct: false, quota: exhausted({ pointsAutoDeduct: false }).json } }) })
    await tick()
    expect(host.textContent).not.toContain('已开启「用积分继续」')
    expect(banner()?.dataset.points).toBe('off')
  })

  it('确定不了(5xx 非明确 503):不当没开,重读以服务端为准;重读也失败 → 状态未知 + 重试,不显示成关', async () => {
    const quotaRead = vi.fn().mockResolvedValueOnce(exhausted()).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(exhausted({ pointsAutoDeduct: true }))
    window.tangu!.accountQuota = quotaRead as any
    ;(window.tangu as any).cloudInvoke = vi.fn().mockResolvedValue({ status: 502, json: null })
    await mount()
    await confirmPoints()
    await tick()
    expect(quotaRead).toHaveBeenCalledTimes(2)
    expect(banner()?.dataset.points).toBe('unknown')
    expect(host.textContent).toContain('暂时确认不了「用积分继续」开没开')
    expect(has('用积分继续')).toBe(false) // 不给一颗「看起来没开」的按钮
    expect(onToast).not.toHaveBeenCalled()
    await act(async () => button('重试').click())
    await tick()
    expect(host.textContent).toContain('已开启「用积分继续」')
  })

  it('503 没带 points_fallback_unavailable 也算确定不了:重读', async () => {
    const quotaRead = vi.fn().mockResolvedValueOnce(exhausted()).mockResolvedValueOnce(exhausted({ pointsAutoDeduct: true }))
    window.tangu!.accountQuota = quotaRead as any
    ;(window.tangu as any).cloudInvoke = vi.fn().mockResolvedValue({ status: 503, json: { error: 'bad_gateway' } })
    await mount()
    await confirmPoints()
    await tick()
    expect(host.textContent).toContain('已开启「用积分继续」')
    expect(onToast).not.toHaveBeenCalled()
  })

  it('开关请求之前发出的读取晚到:丢掉它的开关值,不把已确认的「开」盖回「关」', async () => {
    const stale = deferred<any>()
    const quotaRead = vi.fn().mockResolvedValueOnce(exhausted()).mockReturnValueOnce(stale.promise)
    window.tangu!.accountQuota = quotaRead as any
    ;(window.tangu as any).cloudInvoke = vi.fn().mockResolvedValue({ status: 200, json: { success: true, pointsAutoDeduct: true, quota: exhausted({ pointsAutoDeduct: true }).json } })
    await mount()
    await act(async () => { window.dispatchEvent(new Event('focus')) }) // 一次读取在途(读到的是开关之前的状态)
    await confirmPoints()
    await tick()
    expect(host.textContent).toContain('已开启「用积分继续」')
    await act(async () => { stale.resolve(exhausted({ pointsAutoDeduct: false })) })
    await tick()
    expect(host.textContent).toContain('已开启「用积分继续」')
  })
})

describe('评审第三轮:开关绝不显示「关」而服务端其实开着', () => {
  const view = (over: Record<string, unknown> = {}) => ({ dailyLimit: 100, dailyRemaining: 40, weeklyLimit: 100, weeklyRemaining: 0, resetCards: 2, pointsAutoDeduct: false, pointsBalance: 500, modelMultiplierCap: 2.5, ...over })
  const deferred = <T,>() => { let resolve!: (v: T) => void; const promise = new Promise<T>((r) => { resolve = r }); return { promise, resolve } }
  const has = (text: string) => [...host.querySelectorAll('button')].some((el) => el.textContent?.includes(text))

  it('1 结果不确定 → 恢复读到「开」:写期间发出的旧读取(读到「关」)晚到也被对齐成「开」', async () => {
    const write = deferred<any>()
    ;(window.tangu as any).cloudInvoke = vi.fn().mockReturnValue(write.promise)
    window.tangu!.accountQuota = vi.fn().mockResolvedValue({ status: 200, json: view({ pointsAutoDeduct: true }) }) as any
    const pending = setPointsAutoDeduct(true, null)
    const duringWrite = pointsReadToken() // run 结束后查额度,在写的途中发出
    write.resolve({ status: 0, error: 'network' })
    expect(await pending).toMatchObject({ ok: false, reason: 'unknown' })
    expect(await recoverPointsState()).toMatchObject({ ok: true })
    expect(reconcilePointsRead(view({ pointsAutoDeduct: false }), duringWrite)?.pointsAutoDeduct).toBe(true)
    expect(pointsWritePhase()).toBe('idle')
  })

  it('2 开积分在途时用卡被拦下,积分的结果不会被用卡那一下丢掉', async () => {
    const write = deferred<any>()
    window.tangu!.accountQuota = vi.fn().mockResolvedValue({ status: 200, json: view() }) as any
    ;(window.tangu as any).cloudInvoke = vi.fn().mockReturnValue(write.promise)
    window.tangu!.accountUseResetCard = vi.fn().mockResolvedValue({ status: 500, json: { detail: 'boom' } }) as any
    await mount()
    await act(async () => button('用积分继续').click())
    await act(async () => button('确认用积分继续').click())
    const reset = [...host.querySelectorAll<HTMLButtonElement>('button.reset')][0]
    expect(reset.disabled).toBe(true)
    await act(async () => { reset.click(); reset.click() })
    expect(window.tangu!.accountUseResetCard).not.toHaveBeenCalled()
    await act(async () => { write.resolve({ status: 200, json: { success: true, pointsAutoDeduct: true, quota: view({ pointsAutoDeduct: true }) } }) })
    await tick()
    expect(host.textContent).toContain('已开启「用积分继续」')
  })

  it('3 分栏两条提醒条共享在途 / 不确定:一条在途另一条也禁用;不确定时两条都显示「状态未知」', async () => {
    const write = deferred<any>()
    window.tangu!.accountQuota = vi.fn().mockResolvedValueOnce({ status: 200, json: view() }).mockResolvedValueOnce({ status: 200, json: view() })
      .mockRejectedValue(new Error('offline')) as any
    ;(window.tangu as any).cloudInvoke = vi.fn().mockReturnValue(write.promise)
    await mount()
    const host2 = document.createElement('div'); document.body.append(host2); const root2 = createRoot(host2)
    await act(async () => root2.render(React.createElement(LocaleProvider, { children: React.createElement(QuotaAdvisoryBanner, { loggedIn: true, onToast }) })))
    await tick()
    try {
      await act(async () => button('用积分继续').click())
      await act(async () => button('确认用积分继续').click())
      const other = host2.querySelector<HTMLButtonElement>('button.points')
      expect(other?.disabled).toBe(true)
      await act(async () => { write.resolve({ status: 0, error: 'network' }) })
      await tick()
      for (const el of [host, host2]) {
        expect(el.textContent).toContain('暂时确认不了「用积分继续」开没开')
        expect([...el.querySelectorAll('button')].some((b) => b.textContent?.includes('用积分继续'))).toBe(false)
      }
    } finally {
      await act(async () => root2.unmount()); host2.remove()
    }
  })

  it('4 账号 A 的写在途时换到 B:A 的晚到成功整个丢弃,不把 B 的读取对齐成 A 的「开」', async () => {
    const write = deferred<any>()
    ;(window.tangu as any).cloudInvoke = vi.fn().mockReturnValue(write.promise)
    const pending = setPointsAutoDeduct(true, null)
    resetAccountQuotaScope() // 换号
    expect(pointsWritePhase()).toBe('idle')
    const bRead = pointsReadToken()
    write.resolve({ status: 200, json: { success: true, pointsAutoDeduct: true, quota: view({ pointsAutoDeduct: true }) } })
    expect(await pending).toMatchObject({ ok: false, reason: 'stale' })
    expect(reconcilePointsRead(view({ pointsAutoDeduct: false }), bRead)?.pointsAutoDeduct).toBe(false)
    expect(has('已开启「用积分继续」')).toBe(false)
  })
})

