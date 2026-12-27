// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// 宿主形态的三个旋钮(用例里改,beforeEach 复位)。缺省 = 桌面壳:无原生半屏宿主,账号菜单画 Web 浮层;
// 12-18 起设置住进头像菜单最底下一段(Ribbon 齿轮撤了,方案页 docs/ToBeImproved/头像并入设置方案_2026-12-18/order.html ②)。
// 「设置 / Forsion Unit 切换」两行宿主行(lcl 的 accountMenuRows)只有 Android 原生外壳有,有它时代替桌面那一行设置,不会两行设置。
const engine = vi.hoisted(() => ({
  rows: [] as Array<{ id: string; label: string; run: () => void }>,
  presenter: undefined as (() => unknown) | undefined,
  presented: [] as any[],
}))
// 其余照真的(账号面板的 Unit 段要 Space store、switchSpace 这些;只换掉和宿主形态有关的几个)
vi.mock('@lcl/engine', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@lcl/engine')>()),
  UI_MODE: 'desktop',
  OverlayAt: ({ children, className }: any) => React.createElement('div', { className }, children),
  nativeSheetPresenter: () => engine.presenter,
  runNativeSheetMenu: async (menu: any) => { if (!engine.presenter) return false; engine.presented.push(menu); return true },
  accountMenuRows: () => engine.rows,
}))
// 只换掉 track;其余照真的(hostTips → guideTips 在模块顶层订 useAchievements)
vi.mock('../achievements/store', async (importOriginal) => ({ ...(await importOriginal<typeof import('../achievements/store')>()), track: vi.fn() }))
const { AccountCard } = await import('./AccountCard')
const { LocaleProvider } = await import('../i18n')
const { usePluginStore } = await import('../amadeus/plugins/pluginStore')
const originalPlugins = usePluginStore.getState()

let host: HTMLDivElement
let root: Root
const alice = { loggedIn: true, tokenValid: true, username: 'Alice' }
const signedOut = { loggedIn: false }
const onToast = vi.fn()
const tick = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
function click(text: string): Promise<void> {
  const button = [...document.querySelectorAll<HTMLElement>('button, [role="button"]')]
    .find((el) => el.textContent?.includes(text))
  expect(button, `Missing action: ${text}`).toBeTruthy()
  return act(async () => { button!.click() })
}

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  onToast.mockReset()
  engine.rows = []; engine.presenter = undefined; engine.presented = []
  usePluginStore.setState({ activeIds: ['forsion-extend'], settingsViews: [{ pluginId: 'forsion-extend', item: { id: 'backpack', category: 'forsion', mount() {} } }] })
  window.tangu = {
    authStatus: vi.fn().mockResolvedValue(alice),
    authAccounts: vi.fn().mockResolvedValue([
      { id: 'a', username: 'Alice', cloudUrl: 'https://example.test', active: true },
      { id: 'b', username: 'Bob', cloudUrl: 'https://example.test', active: false },
    ]),
    forsionSwitchAccount: vi.fn().mockResolvedValue({ ok: true, cloudUrl: 'https://example.test' }),
    forsionLogin: vi.fn().mockResolvedValue({ ok: true, cloudUrl: 'https://example.test' }),
    forsionLogout: vi.fn().mockResolvedValue({ ok: true }),
    accountQuota: vi.fn().mockResolvedValue({ status: 200, json: {} }),
  } as any
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  delete window.tangu
  usePluginStore.setState({ activeIds: originalPlugins.activeIds, settingsViews: originalPlugins.settingsViews })
})
/** 浮层从上到下:Unit 段记作 units、身份行记作 head:<名字>,其余每行取首个文字。Unit 段里的行不展开。 */
function menuOrder(): string[] {
  const pop = document.querySelector('.account-pop')!
  const out: string[] = []
  for (const el of pop.querySelectorAll<HTMLElement>('[data-testid="account-units"], .ap-head, .ap-item')) {
    if (el.matches('[data-testid="account-units"]')) out.push('units')
    else if (el.closest('[data-testid="account-units"]') || el.closest('.ap-usage')) continue
    else if (el.matches('.ap-head')) out.push('head:' + el.querySelector('.ap-name')!.textContent)
    else out.push(el.querySelector('span')!.textContent!)
  }
  return out
}
async function mount() {
  await act(async () => root.render(React.createElement(LocaleProvider, { children: React.createElement(AccountCard, { onToast }) })))
  await tick()
}

function rewardsBridge(balance: unknown = 1280, inviteStatus = 200) {
  usePluginStore.setState({ settingsViews: ['backpack', 'points'].map((id) => ({ pluginId: 'forsion-extend', item: { id, category: 'forsion', mount() {} } })) })
  window.tangu!.cloudInvoke = vi.fn() as any
  window.tangu!.cloudFetch = vi.fn(async ({ path }: { path: string }) => ({ status: path === '/invite/my-code' ? inviteStatus : 200, json: path === '/credits/balance' ? { balance } : {} })) as any
}

it('shows zero points and opens the invitation section directly below the backpack', async () => {
  rewardsBridge(0)
  const { useApp } = await import('../stores/appStore')
  const openSettings = vi.fn()
  useApp.setState({ openSettings } as any)
  await mount()
  await click('Alice')
  await tick()
  expect(document.querySelector('[data-testid="account-points"]')?.textContent).toBe('0 积分')
  const rows = [...document.querySelectorAll('.ap-item')].map((el) => el.textContent)
  const backpack = rows.findIndex((text) => text?.includes('背包'))
  expect(rows[backpack + 1]).toContain('邀请奖励')
  await click('邀请奖励')
  expect(openSettings).toHaveBeenCalledWith('forsion/fx:forsion-extend:points#invite')
})

it('hides invitations only when disabled, and never turns a failed balance into zero', async () => {
  rewardsBridge(null, 404)
  await mount()
  await click('Alice')
  await tick()
  expect(document.querySelector('[data-testid="account-points"]')?.textContent).toBe('—')
  expect(document.body.textContent).not.toContain('邀请奖励')
  await act(async () => { window.tangu!.cloudFetch = vi.fn().mockRejectedValue(new Error('offline')); window.dispatchEvent(new Event('focus')) })
  await tick()
  expect(document.querySelector('[data-testid="account-points"]')?.textContent).toBe('—')
  expect(document.body.textContent).toContain('邀请奖励')
})

it('offers registered rewards pages without public cloudInvoke, including native menus', async () => {
  rewardsBridge(1280)
  delete window.tangu!.cloudInvoke // Android and Unit Web keep this inside Extend's private bridge.
  await mount()
  await click('Alice')
  await tick()
  expect(document.body.textContent).toContain('邀请奖励')
  expect(document.querySelector('[data-testid="account-points"]')?.textContent).toBe('1,280 积分')
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
  engine.presenter = () => true
  await click('Alice')
  await tick()
  const items = engine.presented.at(-1).sections.flatMap((s: any) => s.items)
  expect(items.find((i: any) => i.id === 'backpack').detail).toBe('1,280 积分')
  expect(items.find((i: any) => i.id === 'invite')).toBeTruthy()
})

it('discards delayed points from the previous account', async () => {
  rewardsBridge(90)
  let finishOld!: (value: any) => void
  const currentFetch = window.tangu!.cloudFetch!
  window.tangu!.cloudFetch = vi.fn(({ path }: any) => path === '/credits/balance' ? new Promise((resolve) => { finishOld = resolve }) : currentFetch({ path })) as any
  await mount()
  await click('Alice')
  await tick()
  await click('Bob')
  await tick()
  window.tangu!.cloudFetch = currentFetch
  await click('Alice')
  await tick()
  expect(document.querySelector('[data-testid="account-points"]')?.textContent).toBe('90 积分')
  await act(async () => { finishOld({ status: 200, json: { balance: 9999 } }) })
  expect(document.querySelector('[data-testid="account-points"]')?.textContent).toBe('90 积分')
})

it('offers saved accounts and an explicit login for another account', async () => {
  await mount()
  await click('Alice')
  await tick()
  await click('Bob')
  expect(window.tangu!.forsionSwitchAccount).toHaveBeenCalledWith('b')
  expect(window.tangu!.forsionLogin).not.toHaveBeenCalled()
})

it('does not let a delayed auth refresh restore the signed-out account card', async () => {
  await mount()
  let resolveOld!: (value: any) => void
  vi.mocked(window.tangu!.authStatus!).mockImplementationOnce(() => new Promise((r) => { resolveOld = r }))
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  vi.mocked(window.tangu!.authStatus!).mockResolvedValue(signedOut as any)
  const logout = host.querySelector<HTMLButtonElement>('.account-logout')!
  await act(async () => { logout.click() })
  await tick()
  await act(async () => { resolveOld(alice) })
  expect(host.textContent).not.toContain('Alice')
})

it('reports a failed sign out instead of silently claiming success', async () => {
  await mount()
  vi.mocked(window.tangu!.forsionLogout!).mockRejectedValue(new Error('Cannot clear credentials'))
  await act(async () => { host.querySelector<HTMLButtonElement>('.account-logout')!.click() })
  await tick()
  expect(onToast).toHaveBeenCalledWith(expect.stringContaining('Cannot clear credentials'), true)
})

it('shows working sign-in and sign-out actions for a minimal Unit without unavailable account services', async () => {
  delete window.tangu!.accountQuota
  delete window.tangu!.authAccounts
  delete window.tangu!.forsionSwitchAccount
  await mount()
  await click('Alice')
  await tick()
  expect(document.body.textContent).not.toContain('额度剩余')
  expect(document.body.textContent).not.toContain('邀请好友')
  expect(document.body.textContent).not.toContain('用户中心')
  expect(document.body.textContent).toContain('登录其他账号')
  expect(document.querySelector<HTMLButtonElement>('.ap-danger')).not.toBeNull()
  await click('登录其他账号')
  expect(window.tangu!.forsionLogin).toHaveBeenCalledOnce()
  await click('Alice')
  await act(async () => { document.querySelector<HTMLButtonElement>('.ap-danger')!.click() })
  expect(window.tangu!.forsionLogout).toHaveBeenCalledOnce()
})

it('treats a closed sign-in dialog as no change: no telemetry, no reconnect, the account comes back', async () => {
  const { track } = await import('../achievements/store')
  vi.mocked(track).mockClear()
  window.tangu!.forsionLogin = vi.fn().mockResolvedValue({ ok: false, cancelled: true, cloudUrl: 'https://example.test' })
  await mount()
  await click('Alice')
  await tick()
  await click('登录其他账号')
  await tick()
  expect(window.tangu!.forsionLogin).toHaveBeenCalledOnce()
  expect(track).not.toHaveBeenCalledWith('account.login')
  expect(onToast).not.toHaveBeenCalled()
  expect(document.body.textContent).toContain('Alice')
})

const QUOTA = { dailyLimit: 1000, dailyRemaining: 4, dailyPercent: 99.6, weeklyLimit: 1000, weeklyRemaining: 725, weeklyPercent: 27.5, weeklyResetAt: '2026-10-05', resetCards: 2 }

// 09-29:额度详情与用卡回到菜单(09-28 曾收进设置页,用户要回)。收起一行摘要,点开看各项、用卡、升级、去「额度与积分」。
it('expands the AI quota row into today, this week, a reset card, upgrade and the quota page', async () => {
  const { useApp } = await import('../stores/appStore')
  const openSettings = vi.fn()
  useApp.setState({ openSettings } as any)
  ;(window.tangu as any).cloudInvoke = vi.fn()
  window.tangu!.openPayCenter = vi.fn() as any
  window.tangu!.accountUseResetCard = vi.fn() as any
  window.tangu!.accountQuota = vi.fn().mockResolvedValue({ status: 200, json: QUOTA }) as any
  await mount()
  await click('Alice')
  await tick()
  expect(document.body.textContent).toContain('今日 <1% · 本周 72%') // 统一口径:剩 0.4% 写 <1%
  expect(document.querySelector('[data-testid="account-quota-detail"]')).toBeNull()
  await click('AI 额度')
  const detail = document.querySelector('[data-testid="account-quota-detail"]')!
  expect(detail.textContent).toContain('<1%')
  expect(detail.textContent).toContain('72%')
  expect(detail.textContent).toContain('10/5 重置')
  expect(detail.textContent).toContain('使用重置卡（2 张）')
  expect(detail.textContent).toContain('升级会员')
  expect(document.body.textContent).not.toContain('今日 <1% · 本周 72%') // 展开后摘要收起,每个数字只出现一次
  await click('升级会员')
  expect(window.tangu!.openPayCenter).toHaveBeenCalledOnce()
  await click('Alice')
  await tick()
  await click('AI 额度')
  await click('会员与用量')
  expect(openSettings).toHaveBeenLastCalledWith('forsion/fx:forsion-extend:quota')
  await click('Alice')
  await tick()
  await click('背包')
  expect(openSettings).toHaveBeenLastCalledWith('forsion/fx:forsion-extend:backpack')
  await click('Alice')
  await tick()
  await act(async () => { document.querySelector<HTMLElement>('.ap-head--link')!.click() })
  expect(openSettings).toHaveBeenLastCalledWith('forsion/fx:forsion-extend:account')
})

// 11-20 用户定:不限的那档不写「不限」,积分跟在额度里
it('leaves out unlimited periods and shows the points balance in the quota rows', async () => {
  window.tangu!.accountQuota = vi.fn().mockResolvedValue({ status: 200, json: { ...QUOTA, dailyLimit: -1, dailyRemaining: -1, pointsBalance: 1280 } }) as any
  await mount()
  await click('Alice')
  await tick()
  expect(document.body.textContent).toContain('本周 72%')
  expect(document.body.textContent).not.toContain('今日')
  expect(document.body.textContent).not.toContain('不限')
  await click('AI 额度')
  const detail = document.querySelector('[data-testid="account-quota-detail"]')!
  expect(detail.querySelector('[data-row="daily"]')).toBeNull()
  expect(detail.querySelector('[data-row="weekly"]')!.textContent).toContain('72%')
  expect(detail.querySelector('[data-row="points"]')!.textContent).toContain('1,280') // 没有背包页:积分补在额度里
})

it('does not repeat the points in the quota rows when the backpack row already shows them, and keeps a negative balance', async () => {
  rewardsBridge(-23)
  window.tangu!.accountQuota = vi.fn().mockResolvedValue({ status: 200, json: { ...QUOTA, dailyLimit: -1, weeklyLimit: -1, pointsBalance: 0 } }) as any
  await mount()
  await click('Alice')
  await tick()
  const row = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('AI 额度'))!
  expect(row.textContent).toContain('-23 积分') // 背包读到的优先,和背包那行同一个数
  await click('AI 额度')
  expect(document.querySelector('[data-testid="account-quota-detail"] [data-row="points"]')).toBeNull()
  expect(document.querySelector('[data-testid="account-points"]')!.textContent).toContain('-23')
})

it('falls back to the points balance when every period is unlimited', async () => {
  window.tangu!.accountQuota = vi.fn().mockResolvedValue({ status: 200, json: { ...QUOTA, dailyLimit: -1, weeklyLimit: -1, pointsBalance: 1280 } }) as any
  await mount()
  await click('Alice')
  await tick()
  const row = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('AI 额度'))!
  expect(row.textContent).toContain('1,280 积分')
  expect(row.textContent).not.toContain('不限')
})

it('uses a reset card only on the second click and plays the ceremony', async () => {
  // 旧服务端回包没有分档字段 → 用卡后重读一次;重读拿到的是用卡后的额度
  window.tangu!.accountQuota = vi.fn().mockResolvedValueOnce({ status: 200, json: QUOTA })
    .mockResolvedValue({ status: 200, json: { ...QUOTA, dailyRemaining: 1000, weeklyRemaining: 1000, resetCards: 1 } }) as any
  window.tangu!.accountUseResetCard = vi.fn().mockResolvedValue({
    status: 200, json: { success: true, resetCards: 1, quota: { dailyLimit: 1000, dailyRemaining: 1000, weeklyLimit: 1000, weeklyRemaining: 1000 } },
  }) as any
  const published: unknown[] = []
  const onQuota = (e: Event) => published.push((e as CustomEvent).detail)
  window.addEventListener('tangu:account-quota', onQuota)
  await mount()
  await click('Alice')
  await tick()
  await click('AI 额度')
  await click('使用重置卡')
  expect(window.tangu!.accountUseResetCard).not.toHaveBeenCalled()
  await click('再点一次确认使用')
  await tick()
  expect(window.tangu!.accountUseResetCard).toHaveBeenCalledWith('both', 'avatar-menu') // 末位 entry(遥测 v3)
  expect(document.querySelector('.account-pop')).toBeNull() // 用完关菜单
  const dialog = document.querySelector('.reset-ceremony[role="dialog"]')!
  expect(dialog.textContent).toContain('额度已焕新')
  expect(dialog.textContent).toContain('<1%')
  expect(dialog.textContent).toContain('100%')
  expect(dialog.textContent).toContain('重置卡剩余 1 张')
  expect(published.at(-1)).toMatchObject({ dailyRemaining: 1000, resetCards: 1 })
  window.removeEventListener('tangu:account-quota', onQuota)
  await click('继续使用')
  await tick()
  expect(document.querySelector('.reset-ceremony')).toBeNull()
})

// Codex 评审 P1:用卡在途时关掉再开菜单(开菜单会作废在途请求代次),原来回包被丢 → 不弹动画、菜单还是旧张数,
// 用户照旧张数再点就多耗一张。现在只在换了账号时丢。负对照:结果守卫改回 quotaRequest → 红
it('keeps the reset card result when the menu is closed and reopened while it is in flight', async () => {
  let settle!: (v: any) => void
  window.tangu!.accountQuota = vi.fn().mockResolvedValue({ status: 200, json: QUOTA }) as any
  window.tangu!.accountUseResetCard = vi.fn(() => new Promise((r) => { settle = r })) as any
  await mount()
  await click('Alice')
  await tick()
  await click('AI 额度')
  await click('使用重置卡')
  await click('再点一次确认使用')
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
  expect(document.querySelector('.account-pop')).toBeNull()
  await click('Alice') // 重开:额度 GET 又发一次,还按旧张数
  await tick()
  await click('AI 额度')
  const pending = [...document.querySelectorAll<HTMLButtonElement>('.ap-sub-item')].find((b) => b.textContent?.includes('使用重置卡'))
  expect(pending?.disabled).toBe(true) // 在途期间锁着,不能再点一次
  await act(async () => { settle({ status: 200, json: { success: true, resetCards: 1, quota: { dailyLimit: 1000, dailyRemaining: 1000, weeklyLimit: 1000, weeklyRemaining: 1000 } } }) })
  await tick()
  expect(document.querySelector('.reset-ceremony[role="dialog"]')?.textContent).toContain('重置卡剩余 1 张')
  expect(window.tangu!.accountUseResetCard).toHaveBeenCalledOnce()
  await click('继续使用')
  await tick()
})

it('says so when the reset card could not be used, without a ceremony', async () => {
  window.tangu!.accountQuota = vi.fn().mockResolvedValue({ status: 200, json: QUOTA }) as any
  window.tangu!.accountUseResetCard = vi.fn().mockResolvedValue({ status: 400, json: { error: 'no_reset_card' } }) as any
  await mount()
  await click('Alice')
  await tick()
  await click('AI 额度')
  await click('使用重置卡')
  await click('再点一次确认使用')
  await tick()
  expect(onToast).toHaveBeenCalledWith('没有可用的重置卡', true)
  expect(document.querySelector('.reset-ceremony')).toBeNull()
})

it('does not offer the Forsion Cloud pages where Extend is not loaded (device page, old host)', async () => {
  window.tangu!.accountQuota = vi.fn().mockResolvedValue({ status: 200, json: { dailyLimit: 100, dailyRemaining: 50, weeklyLimit: 100, weeklyRemaining: 50 } }) as any
  await mount() // 没有 cloudInvoke
  await click('Alice')
  await tick()
  expect(document.querySelector('.ap-head--link')).toBeNull()
  expect(document.body.textContent).not.toContain('背包')
  expect(document.body.textContent).toContain('今日 50% · 本周 50%')
  await click('AI 额度')
  expect(document.querySelector('[data-testid="account-quota-detail"]')).not.toBeNull()
  expect(document.body.textContent).not.toContain('额度与积分')
  expect(document.body.textContent).not.toContain('使用重置卡') // 没有 accountUseResetCard 桥
})

it('waits for the backpack page contribution when an older Extend is loaded', async () => {
  ;(window.tangu as any).cloudInvoke = vi.fn()
  usePluginStore.setState({ settingsViews: [] })
  await mount()
  await click('Alice')
  await tick()
  expect(document.body.textContent).not.toContain('背包')
  await act(async () => usePluginStore.setState({ settingsViews: [{ pluginId: 'forsion-extend', item: { id: 'backpack', category: 'forsion', mount() {} } }] }))
  expect(document.body.textContent).toContain('背包')
  await act(async () => usePluginStore.setState({ activeIds: [] }))
  expect(document.body.textContent).not.toContain('背包')
})

it('opens the contributed backpack page from the account menu', async () => {
  const { useApp } = await import('../stores/appStore')
  const openSettings = vi.fn()
  useApp.setState({ openSettings } as any)
  ;(window.tangu as any).cloudInvoke = vi.fn()
  await mount()
  await click('Alice')
  await click('背包')
  expect(openSettings).toHaveBeenCalledWith('forsion/fx:forsion-extend:backpack')
})

// Android 原生外壳(2026-10-05,用户拍板):左栏没有底部那一排,「设置」「Forsion Unit 切换」两行住进头像菜单。
// 未登录 / 登录过期时点头像也得开菜单 —— 照旧直接去登录的话,设置就哪儿都进不去了(那台宿主没有 authAccounts 桥)。
const hostRows = (run = vi.fn()) => [{ id: 'rb-settings', label: '设置', run }, { id: 'rb-units-mobile', label: 'Forsion Unit 切换', run: vi.fn() }]

it('opens the menu instead of signing in when it carries the host rows, so settings stay reachable signed out', async () => {
  delete window.tangu!.authAccounts // 同 mobile/src/mobileShim.ts:没有这座桥
  vi.mocked(window.tangu!.authStatus!).mockResolvedValue(signedOut as any)
  const openSettings = vi.fn()
  engine.rows = hostRows(openSettings)
  await mount()
  await act(async () => { host.querySelector<HTMLElement>('.account-card')!.click() })
  await tick()
  expect(window.tangu!.forsionLogin).not.toHaveBeenCalled()
  const pop = document.querySelector('.account-pop')!
  expect(pop.textContent).toContain('Forsion Unit 切换')
  expect(menuOrder()).toEqual(['head:未登录', '登录 Forsion', '设置', 'Forsion Unit 切换']) // 宿主行代替桌面那行设置,只有一行设置
  expect(pop.querySelector('.ap-foot')!.textContent).toContain('Forsion Unit 切换')
  await click('设置')
  expect(openSettings).toHaveBeenCalledOnce()
  expect(document.querySelector('.account-pop')).toBeNull() // 选了就关
})

// 12-18 起任何状态点头像都开菜单(原来没宿主行时未登录直接去登录、过期直接重新登录、引擎停了直接重启)。
// 负对照:activateOn 改回「未登录 → login()」→ 这条红。
it('signed out on desktop: the avatar opens the menu with sign-in as a row and settings at the bottom', async () => {
  vi.mocked(window.tangu!.authAccounts!).mockResolvedValue([]) // 真桌面:列得出,一个已存账号都没有
  vi.mocked(window.tangu!.authStatus!).mockResolvedValue(signedOut as any)
  await mount()
  await act(async () => { host.querySelector<HTMLElement>('.account-card')!.click() })
  await tick()
  expect(window.tangu!.forsionLogin).not.toHaveBeenCalled()
  expect(menuOrder()).toEqual(['head:未登录', '登录 Forsion', '设置'])
  // 卡片本身也写着「登录 Forsion」:点浮层里那一行
  await act(async () => { [...document.querySelectorAll<HTMLElement>('.account-pop .ap-item')].find((el) => el.textContent === '登录 Forsion')!.click() })
  expect(window.tangu!.forsionLogin).toHaveBeenCalledOnce()
})

it('expired session and stopped engine: the avatar still opens the menu; sign in again / restart are rows, no account data rows', async () => {
  vi.mocked(window.tangu!.authAccounts!).mockResolvedValue([])
  window.tangu!.backendRestart = vi.fn().mockResolvedValue(undefined) as any
  vi.mocked(window.tangu!.authStatus!).mockResolvedValue({ ...alice, tokenValid: false } as any)
  await mount()
  await act(async () => { host.querySelector<HTMLElement>('.account-card')!.click() })
  await tick()
  expect(window.tangu!.forsionLogin).not.toHaveBeenCalled()
  expect(window.tangu!.accountQuota).not.toHaveBeenCalled() // 过期了不去读额度(只会读失败)
  expect(menuOrder()).toEqual(['head:Alice', '重新登录', '退出登录', '设置'])
  await click('重新登录')
  expect(window.tangu!.forsionLogin).toHaveBeenCalledOnce()

  await act(async () => root.unmount())
  root = createRoot(host)
  vi.mocked(window.tangu!.authStatus!).mockResolvedValue({ loggedIn: false, backendState: 'stopped' } as any)
  await mount()
  await act(async () => { host.querySelector<HTMLElement>('.account-card')!.click() })
  await tick()
  expect(window.tangu!.backendRestart).not.toHaveBeenCalled()
  expect(menuOrder()).toEqual(['head:未登录', '引擎未运行 · 点击重启', '设置'])
})

// 本机多 Unit:新建的文件夹 Unit 没登录、可能也没有 Extend —— 点头像照样开面板(Unit 段在上、登录是一行),才回得到这台电脑。
// 负对照:activateOn 去掉 `|| unitPanelForcesMenu()` → 这条红(直接去登录)。
it('local Units: signed out without Extend, the avatar opens the panel with the Unit section instead of signing in', async () => {
  const { resetLocalUnitsForTest } = await import('./localUnits')
  resetLocalUnitsForTest()
  delete window.tangu!.authAccounts
  vi.mocked(window.tangu!.authStatus!).mockResolvedValue(signedOut as any)
  window.tangu!.localUnits = {
    list: vi.fn().mockResolvedValue({ self: { kind: 'default' }, units: [], registry: 'ok', defaultParent: '/u/Forsion Units', defaultParentDisplay: '~/Forsion Units' }),
    onChanged: vi.fn(() => () => {}),
  } as any
  await mount()
  await act(async () => { host.querySelector<HTMLElement>('.account-card')!.click() })
  await tick()
  expect(window.tangu!.forsionLogin).not.toHaveBeenCalled()
  expect(document.querySelector('[data-testid="account-units"]')).toBeTruthy()
  expect(document.querySelector('[data-local-add]')).toBeTruthy()
  expect(document.querySelector('.account-pop')!.textContent).toContain('登录') // 登录还是面板里的一行
  expect(document.querySelector('[data-local-badge]')).toBeNull() // 默认那台:头像不带角标
})

const NO_EXTEND = ['authStatus', 'authAccounts', 'forsionLogin', 'forsionLogout', 'forsionSwitchAccount', 'accountQuota'] as const
const localOnly = () => ({
  list: vi.fn().mockResolvedValue({ self: { kind: 'folder', id: 'lab', name: 'Lab', icon: '', path: '/u/Lab', displayPath: '~/Lab' }, units: [], registry: 'ok', defaultParent: '/u/Forsion Units', defaultParentDisplay: '~/Forsion Units' }),
  onChanged: vi.fn(() => () => {}),
})

it('local Units: the avatar card is registered without Extend when this computer has local Units (main window only, never for a delegated admin)', async () => {
  const { accountCardWanted } = await import('./AccountCard')
  for (const k of NO_EXTEND) delete (window.tangu as any)[k]
  expect(accountCardWanted(false)).toBe(false) // 没 Extend、也没本机多 Unit:没什么可放
  window.tangu!.localUnits = localOnly() as any
  expect(accountCardWanted(false)).toBe(true)
  expect(accountCardWanted(true)).toBe(false)
  history.replaceState(null, '', '?window=floating')
  try { expect(accountCardWanted(false)).toBe(false) } finally { history.replaceState(null, '', location.pathname) }
})

it('local Units: with no Extend at all the card says "Not signed in" and has no sign-in row that cannot work', async () => {
  const { resetLocalUnitsForTest } = await import('./localUnits')
  resetLocalUnitsForTest()
  for (const k of NO_EXTEND) delete (window.tangu as any)[k]
  window.tangu!.localUnits = localOnly() as any
  await mount()
  const card = host.querySelector<HTMLElement>('.account-card')!
  expect(card.querySelector('.account-name')!.textContent).toBe('未登录')
  expect(card.getAttribute('title')).toBe('账号与设置') // 点它是开「账号与设置」菜单,不是去登录
  expect(card.textContent).not.toContain('点击登录')
  await act(async () => { card.click() })
  await tick()
  const pop = document.querySelector('.account-pop')!
  expect(pop.querySelector('.ap-name')!.textContent).toBe('未登录')
  expect(pop.textContent).not.toContain('登录 Forsion')
  expect(pop.querySelector('[data-local-add]')).toBeTruthy()
  expect(pop.querySelector('[data-testid="account-units"]')).toBeTruthy()
})

it('local Units: inside a folder Unit the avatar carries that Unit\'s icon in its corner', async () => {
  const { resetLocalUnitsForTest } = await import('./localUnits')
  resetLocalUnitsForTest()
  window.tangu!.localUnits = {
    list: vi.fn().mockResolvedValue({ self: { kind: 'folder', id: 'lab', name: 'Lab', icon: '🧪', path: '/u/Lab', displayPath: '~/Lab' }, units: [], registry: 'ok', defaultParent: '/u/Forsion Units', defaultParentDisplay: '~/Forsion Units' }),
    onChanged: vi.fn(() => () => {}),
  } as any
  await mount()
  await tick()
  const badge = host.querySelector('.account-card [data-local-badge] .unitfr-badge')
  expect(badge?.textContent).toBe('🧪')
})

it('local Units: the avatar carries a dot while an organization has something unread, and drops it once read', async () => {
  const { resetLocalUnitsForTest, useLocalUnits } = await import('./localUnits')
  resetLocalUnitsForTest()
  const acme = { id: 'acme', name: 'Acme', icon: '', path: '/u/Acme', displayPath: '~/Acme', state: 'running', current: false, org: { id: 'o', accountId: 'a' } }
  let units: unknown[] = [{ ...acme, unread: 2 }]
  window.tangu!.localUnits = {
    list: vi.fn(async () => ({ self: { kind: 'default' }, units, registry: 'ok', defaultParent: '/u', defaultParentDisplay: '~' })),
    onChanged: vi.fn(() => () => {}),
  } as any
  await mount()
  await tick()
  const card = host.querySelector<HTMLElement>('.account-card')!
  expect(card.querySelector('[data-org-unread]')).toBeTruthy()
  expect(card.getAttribute('aria-label')).toContain('组织里有未读')
  units = [acme]
  await act(async () => { await useLocalUnits.getState().refresh() })
  expect(card.querySelector('[data-org-unread]')).toBeNull()
  expect(card.getAttribute('aria-label') ?? '').not.toContain('组织里有未读')
})

it('native sheet: the host rows are the last section, sign out closes the account section right above them (order ②)', async () => {
  engine.presenter = () => undefined
  engine.rows = hostRows()
  await mount()
  await click('Alice')
  await tick()
  await tick()
  expect(engine.presented).toHaveLength(1)
  const sections: string[][] = engine.presented[0].sections.map((sec: any) => sec.items.map((i: any) => i.id)).filter((ids: string[]) => ids.length)
  expect(sections.at(-1)).toEqual(['rb-settings', 'rb-units-mobile'])
  expect(sections.at(-2)).toEqual(['logout'])
  expect(sections.flat().filter((id) => id === 'rb-settings' || id === 'settings')).toHaveLength(1)
  expect(document.querySelector('.account-pop')).toBeNull() // 原生呈现成功就不画 Web 浮层
})

it('desktop / web: no host rows, the popover ends with one settings row that opens settings and shows the shortcut', async () => {
  const { addCommand, removeCommand } = await import('@lcl/engine')
  addCommand({ id: 'open-settings', title: '设置', hotkey: 'mod+,', run: () => {} })
  const { useApp } = await import('../stores/appStore')
  const openSettings = vi.spyOn(useApp.getState(), 'openSettings').mockImplementation(() => {})
  try {
    await mount()
    await click('Alice')
    await tick()
    const pop = document.querySelector('.account-pop')!
    expect(pop.textContent).not.toContain('Forsion Unit 切换')
    const rows = [...pop.querySelectorAll<HTMLElement>('.ap-item')]
    expect(rows.filter((el) => el.querySelector('span')?.textContent === '设置')).toHaveLength(1)
    const settings = rows.at(-1)!
    expect(settings.querySelector('span')!.textContent).toBe('设置')
    expect(settings.closest('.ap-foot')).toBeTruthy()
    expect(settings.querySelector('.ap-dim')!.textContent).toMatch(/,$/) // ⌘, / Ctrl+,
    await act(async () => { settings.click() })
    expect(openSettings).toHaveBeenCalledOnce()
    expect(document.querySelector('.account-pop')).toBeNull()
  } finally { openSettings.mockRestore(); removeCommand('open-settings') }
})

// 设备页被整窗远程 Unit 的外框套住时,自己的头像被藏起来(REMOTE_ACCOUNT_SELECTORS),外框头像开的是本机菜单 →
// 成员看的设备页留齿轮、菜单里不画设置行;公开网页入口照新口径(齿轮撤下、设置在菜单里)。
it('settings host: the avatar takes settings on desktop shells, member device pages keep the gear', async () => {
  const { settingsInAvatarMenu } = await import('./AccountCard')
  expect(settingsInAvatarMenu(false)).toBe(true)
  expect(settingsInAvatarMenu(true)).toBe(false) // 委托管理员:没头像卡,齿轮留着
  window.tangu!.unitPage = true as any
  expect(settingsInAvatarMenu(false)).toBe(false)
  await mount()
  await click('Alice')
  await tick()
  expect(menuOrder()).not.toContain('设置')
  window.tangu!.unitPublicEntry = true as any
  expect(settingsInAvatarMenu(false)).toBe(true)
})

it('signed out with saved accounts: the switcher keeps them but drops its own sign-in row (one sign-in action)', async () => {
  vi.mocked(window.tangu!.authStatus!).mockResolvedValue(signedOut as any)
  vi.mocked(window.tangu!.authAccounts!).mockResolvedValue([{ id: 'b', username: 'Bob', cloudUrl: 'https://example.test', active: false }] as any)
  await mount()
  await act(async () => { host.querySelector<HTMLElement>('.account-card')!.click() })
  await tick()
  expect(menuOrder()).toEqual(['head:未登录', '登录 Forsion', 'Bob', '设置'])
})

// 12-18 方案 ② 三种人的菜单顺序:Unit 段(有才画)‖ 账号段(身份 → 登录 / 额度、背包、邀请 → 退出登录)‖ 设置。最底下一行永远是设置。
it('order ②, signed in: identity, quota, backpack, invite, sign out, then settings last', async () => {
  vi.mocked(window.tangu!.authAccounts!).mockResolvedValue([])
  rewardsBridge()
  await mount()
  await click('Alice')
  await tick()
  await tick()
  expect(menuOrder()).toEqual(['head:Alice', 'AI 额度', '背包', '邀请奖励', '退出登录', '设置'])
  expect(document.querySelector('.ap-danger')!.closest('.ap-foot')).toBeNull() // 退出登录在账号段末尾,设置单独一段
})

it('order ②, signed out with Extend: not signed in, sign in, then settings', async () => {
  vi.mocked(window.tangu!.authAccounts!).mockResolvedValue([])
  vi.mocked(window.tangu!.authStatus!).mockResolvedValue(signedOut as any)
  await mount()
  await act(async () => { host.querySelector<HTMLElement>('.account-card')!.click() })
  await tick()
  expect(menuOrder()).toEqual(['head:未登录', '登录 Forsion', '设置'])
})

it('order ②, no Extend: the Unit section on top, then only "Not signed in", then settings', async () => {
  const { resetLocalUnitsForTest } = await import('./localUnits')
  resetLocalUnitsForTest()
  for (const k of NO_EXTEND) delete (window.tangu as any)[k]
  window.tangu!.localUnits = localOnly() as any
  await mount()
  await act(async () => { host.querySelector<HTMLElement>('.account-card')!.click() })
  await tick()
  expect(menuOrder()).toEqual(['units', 'head:未登录', '设置'])
})

it('web entry: the account menu has no Unit section (only real desktop main windows get it)', async () => {
  window.tangu!.unitPublicEntry = true // 网页主入口:没有 unitsList / unitHostStatus
  await mount()
  await click('Alice')
  await tick()
  expect(document.querySelector('.account-pop')).toBeTruthy()
  expect(document.querySelector('[data-testid="account-units"]')).toBeNull()
  expect(document.querySelector('.account-pop--units')).toBeNull()
  expect(document.body.textContent).not.toContain('管理 Unit')
})

// 设备页的框(UnitSwitcher 整窗形态)往对面页面注样式,靠这两个类把远端自己的账号卡藏起来(REMOTE_ACCOUNT_SELECTORS)。
// AccountCard 改类名要同步那边,否则切到另一台时左下角会叠出两个头像。
it('renders the two account-card classes the device frame hides on the remote page', async () => {
  const { REMOTE_ACCOUNT_SELECTORS } = await import('./UnitSwitcher')
  const classes = REMOTE_ACCOUNT_SELECTORS.map((sel) => sel.replace(/^\.rb\s+\./, ''))
  expect(classes).toEqual(['ribbon-account', 'account-card'])
  await act(async () => root.render(React.createElement(LocaleProvider, { children: React.createElement(AccountCard, { onToast, compact: true }) })))
  await tick()
  expect(host.querySelector('.ribbon-account')).toBeTruthy()
  await act(async () => root.render(React.createElement(LocaleProvider, { children: React.createElement(AccountCard, { onToast }) })))
  await tick()
  expect(host.querySelector('.account-card')).toBeTruthy()
})

async function mountRing(compact = true) {
  await act(async () => root.render(React.createElement(LocaleProvider, {
    children: React.createElement(AccountCard, { onToast, compact, weeklyRing: true }),
  })))
}

it('shows only the main weekly remaining share on the ribbon and follows quota broadcasts', async () => {
  const { publishAccountQuota } = await import('../services/accountQuota')
  const quota = { dailyLimit: 100, dailyRemaining: 3, weeklyLimit: 500, weeklyRemaining: 340 }
  window.tangu!.accountQuota = vi.fn().mockResolvedValue({ status: 200, json: quota })
  await mountRing()
  const arc = () => host.querySelector('.account-week-ring circle:last-child')
  expect(arc()?.getAttribute('stroke-dasharray')).toBe('68 100')
  expect(host.querySelector('.ribbon-account')?.getAttribute('aria-label')).toContain('68%')
  await mountRing(false)
  expect(host.querySelector('.account-card .account-week-ring')).toBeTruthy()
  for (const [left, color] of [[100, 'signal-mark'], [15, 'warning'], [5, 'danger'], [0, 'danger']] as const) {
    await act(async () => publishAccountQuota({ ...quota, weeklyRemaining: left * 5 }))
    expect(arc()?.getAttribute('stroke')).toBe('var(--' + color + ')')
    expect(arc()?.getAttribute('stroke-dasharray')).toBe(left + ' 100')
  }
  await act(async () => publishAccountQuota({ ...quota, weeklyLimit: -1 }))
  expect(arc()).toBeNull()
  await act(async () => publishAccountQuota({ ...quota, weeklyRemaining: undefined, weeklyPercent: 30 }))
  expect(arc()?.getAttribute('stroke-dasharray')).toBe('70 100')
  await act(async () => publishAccountQuota(null))
  expect(arc()).toBeNull()
})

it('does not read quota for signed out or expired accounts', async () => {
  for (const status of [signedOut, { ...alice, tokenValid: false }]) {
    window.tangu!.authStatus = vi.fn().mockResolvedValue(status)
    await mountRing()
    expect(host.querySelector('.account-week-ring')).toBeNull()
    await act(async () => root.render(null))
  }
  expect(window.tangu!.accountQuota).not.toHaveBeenCalled()
})

it('re-reads once at Beijing midnight and hides stale weekly data', async () => {
  vi.useFakeTimers()
  try {
    vi.setSystemTime(new Date('2026-12-15T15:59:59Z'))
    const json = { weeklyLimit: 100, weeklyRemaining: 10, weeklyResetAt: '2026-12-16' }
    window.tangu!.accountQuota = vi.fn().mockResolvedValue({ status: 200, json })
    await mountRing()
    expect(host.querySelector('.account-week-ring')).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
    expect(host.querySelector('.account-week-ring')).toBeNull()
    expect(window.tangu!.accountQuota).toHaveBeenCalledTimes(2)
  } finally { vi.useRealTimers() }
})

it('recovers on reconnect and ignores a late previous-week broadcast during a new read', async () => {
  const { publishAccountQuota } = await import('../services/accountQuota')
  const previous = { dailyLimit: 10, weeklyLimit: 100, weeklyRemaining: 10, weeklyResetAt: '2026-12-16' }
  vi.useFakeTimers()
  try {
    vi.setSystemTime(new Date('2026-12-15T15:59:59Z'))
    let finish!: (v: unknown) => void
    window.tangu!.accountQuota = vi.fn()
      .mockResolvedValueOnce({ status: 200, json: previous })
      .mockResolvedValueOnce({ status: 503 })
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    await mountRing()
    await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
    expect(host.querySelector('.account-week-ring')).toBeNull()
    await act(async () => {
      window.dispatchEvent(new Event('online'))
      publishAccountQuota(previous)
      finish({ status: 200, json: { ...previous, weeklyRemaining: 99, weeklyResetAt: '2026-12-23' } })
    })
    expect(host.querySelector('.ribbon-account')?.getAttribute('aria-label')).toContain('99%')
  } finally { vi.useRealTimers() }
})

it('rechecks quota on focus and after closing inline settings', async () => {
  const { useApp } = await import('../stores/appStore')
  const snapshot = (weeklyRemaining: number) => ({ status: 200, json: { weeklyLimit: 100, weeklyRemaining } })
  window.tangu!.accountQuota = vi.fn().mockResolvedValueOnce(snapshot(10)).mockResolvedValueOnce(snapshot(77)).mockResolvedValue(snapshot(100))
  await mountRing()
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  expect(host.querySelector('.ribbon-account')?.getAttribute('aria-label')).toContain('77%')
  await act(async () => { useApp.setState({ settingsOpen: true }) })
  await act(async () => { useApp.setState({ settingsOpen: false }) })
  expect(host.querySelector('.ribbon-account')?.getAttribute('aria-label')).toContain('100%')
})

it('dismisses the open tooltip when the weekly limit disappears', async () => {
  const { publishAccountQuota } = await import('../services/accountQuota')
  window.tangu!.accountQuota = vi.fn().mockResolvedValue({ status: 200, json: { weeklyLimit: 100, weeklyRemaining: 68 } })
  await mountRing()
  host.querySelector('.ribbon-account')!.dispatchEvent(new MouseEvent('mouseenter'))
  await vi.waitFor(() => expect(document.querySelector('.lcl-tip-head')?.textContent).toContain('68%'))
  await act(async () => publishAccountQuota(null))
  await vi.waitFor(() => expect(document.querySelector('.lcl-tip-head')).toBeNull())
})
