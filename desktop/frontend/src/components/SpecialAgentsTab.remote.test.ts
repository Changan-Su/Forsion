// @vitest-environment happy-dom
/**
 * P1-K10b(INTEGRATION §4 G3):引擎对远程来源的 GET /agent/special/config 只回开关摘要 + remote:true。
 * 设备页的 home 就是那台电脑的引擎,设置页「后台 Agent」拿到的是这份摘要:要显示「只能在那台电脑上设置」+ 两个开关状态,
 * 不能把摘要当整份配置去读 allowedFolders.join(那样会落进「暂时无法读取」的错误态),也不渲染写不进去的编辑器。
 * 本机回包(整份配置)照旧渲染编辑器 —— 正对照。
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MusePreferences } from './SpecialAgentsTab'
import * as api from '../services/backendService'
import type { SpecialAgentsConfig } from '../types'

vi.mock('../i18n', () => ({ registerMessages: () => {}, currentLocale: () => 'zh', useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('../stores/appStore', () => ({ useApp: { getState: () => ({ refreshSpecialEnabled: vi.fn() }) } }))
// ModelSelect 12-18 起带模型锁(useModelTierGate 读额度里的倍率上限 / 限时开放):其余照真的,只把订阅 / 推送换成空的
vi.mock('../services/accountQuota', async (importOriginal) => ({ ...(await importOriginal<typeof import('../services/accountQuota')>()), publishAccountQuota: vi.fn(), subscribeAccountQuota: vi.fn(() => () => {}), accountQuotaEpoch: () => 0, subscribeAccountQuotaScope: vi.fn(() => () => {}) }))
vi.mock('../services/backendService', () => ({
  getMuseStatus: vi.fn(async()=>({})), getSpecialConfig: vi.fn(), saveSpecialConfig: vi.fn(), listModels: vi.fn(async () => ({ models: [] })), listAgents: vi.fn(async () => []),
}))

const FULL: SpecialAgentsConfig = {
  historian: { enabled: true, modelId: '', everyRounds: 3, firstRoundTrigger: true, mode: 'independent', prompt: '', harnessCandidates: true },
  muse: {
    enabled: false, modelId: '', restartWindowHours: 1, maxRestartsPerWindow: 3, maxIterationsPerCycle: 20, maxTodosPerWindow: 5,
    supervisorPollMinutes: 5, activeHours: null, allowedFolders: ['/Users/me/notes'], mode: 'ask', heartbeatMinutes: 120, notify: 'immediate', escalateTo: '',
  },
}
let host: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.clearAllMocks()
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals() })
const render = async () => {
  await act(async () => root.render(React.createElement(MusePreferences, { group:'activity', modelId:'', cfg: { backendUrl: 'http://engine', token: 't' } as any })))
}

describe('SpecialAgentsTab · 远程来源的摘要', () => {
  it('remote:true → 只读说明 + 卜算子的开关状态;没有编辑器、没有保存栏、没有错误态', async () => {
    vi.mocked(api.getSpecialConfig).mockResolvedValue({ config: { historian: { enabled: true, everyRounds: 7 }, muse: { enabled: false, supervisorPollMinutes: 11 } }, remote: true })
    await render()
    expect(host.textContent).toContain('specialUi.remoteOnly')
    expect(host.textContent).not.toContain('specialUi.loadFailed')
    const statuses = [...host.querySelectorAll('.special-agent-status')]
    // 12-05 史官退场:只剩卜算子一张卡
    expect(statuses.map((s) => s.querySelector('strong')?.textContent)).toEqual(['settings.special.muse'])
    expect(statuses.map((s) => s.querySelector('i')?.textContent)).toEqual(['settings.special.off'])
    expect(host.querySelector('.special-editor')).toBeNull()
    expect(host.querySelector('.special-save')).toBeNull()
    expect(host.querySelector('textarea')).toBeNull()
    expect(host.querySelectorAll('button')).toHaveLength(0) // 不可点:远端写不进去,不给任何可操作控件
  })

  it('本机整份配置 → 只有卜算子的编辑器,没有史官卡与两卡切换(正对照)', async () => {
    vi.mocked(api.getSpecialConfig).mockResolvedValue({ config: FULL, defaults: { historianPrompt: 'default prompt' } })
    await render()
    expect(host.textContent).not.toContain('specialUi.remoteOnly')
    expect(host.querySelector('.special-editor')).not.toBeNull()
    expect(host.querySelector('.special-agent-status')).toBeNull()
    expect(host.querySelector('.special-agent-nav')).toBeNull()
    expect(host.textContent).not.toContain('settings.special.historian')
    // 标题下一行「也负责记忆补记」;卜算子关着(FULL.muse.enabled=false)时写明照跑
    const link = host.querySelector('[data-special-fillin]')!
    expect(link.textContent).toContain('specialUi.fillIn')
    expect(link.textContent).toContain('specialUi.fillInMuseOff')
  })

  it('名册关闭心跳时只发模式，保留旧的固定间隔', async () => {
    vi.mocked(api.getSpecialConfig).mockResolvedValue({ config: FULL })
    vi.mocked(api.saveSpecialConfig).mockResolvedValue({ ...FULL, muse: { ...FULL.muse, heartbeatMode:'off',heartbeatMinutes:0,allowedFolders:['/new-folder'] } })
    await act(async()=>root.render(React.createElement(MusePreferences, {group:'heart', modelId:'',cfg:{backendUrl:'http://engine',token:'t'} as any})))
    const off = host.querySelector<HTMLButtonElement>('[data-muse-heartbeat] [data-choice=off]')!
    await act(async()=>off.click())
    expect(vi.mocked(api.saveSpecialConfig).mock.calls.at(-1)?.[1]).toEqual({muse:{heartbeatMode:'off'}})
    expect(off.getAttribute('aria-pressed')).toBe('true')
    expect(host.textContent).toContain('musePref.scheduleKept')
    expect(host.querySelector('.special-save')).toBeNull()
    vi.mocked(api.getSpecialConfig).mockResolvedValue({config:{...FULL,muse:{...FULL.muse,heartbeatMode:'off',heartbeatMinutes:0,allowedFolders:['/new-folder']}}})
    await act(async()=>root.render(React.createElement(MusePreferences,{group:'permissions',modelId:'',cfg:{backendUrl:'http://engine',token:'t'} as any})))
    expect(host.querySelector('textarea')?.value).toBe('/new-folder')
  })

  it.each([
    ['[data-muse-heartbeat] [data-choice=fixed]', {heartbeatMode:'fixed'}],
    ['[data-setting-anchor=muse-cache-keepalive] [data-choice=off]', {cacheMode:'off'}],
  ] as const)('首次查询时重新确认当前值也会阻止自动切换 %s', async (selector, patch) => {
    const muse = {...FULL.muse, enabled:true, heartbeatMode:'fixed' as const, cacheMode:'off' as const}
    vi.mocked(api.getSpecialConfig).mockResolvedValue({config:{...FULL, muse:{...muse,heartbeatFirstRun:true}}})
    vi.mocked(api.saveSpecialConfig).mockResolvedValue({...FULL,muse})
    await act(async()=>root.render(React.createElement(MusePreferences, {group:'heart',modelId:'',cfg:{backendUrl:'http://engine',token:'t'} as any})))
    const button = host.querySelector<HTMLButtonElement>(selector)!
    expect(button.getAttribute('aria-pressed')).toBe('true')
    await act(async()=>button.click())
    expect(vi.mocked(api.saveSpecialConfig).mock.calls.at(-1)?.[1]).toEqual({muse:patch})
    await act(async()=>button.click())
    expect(api.saveSpecialConfig).toHaveBeenCalledTimes(1)
  })

  it('首次登录时引擎已选择跟随，已打开的名册刷新模式', async()=>{
    vi.mocked(api.getSpecialConfig).mockResolvedValueOnce({config:FULL}).mockResolvedValue({
      config:{...FULL,muse:{...FULL.muse,heartbeatMode:'cloud',cacheMode:'cloud'}}
    })
    vi.mocked(api.getMuseStatus).mockResolvedValue({heartbeatAdvice:{active:true,minutes:60,cacheMinutes:20,reason:'learning',checkedAt:1}} as any)
    await act(async()=>root.render(React.createElement(MusePreferences,{group:'heart',modelId:'',cfg:{backendUrl:'http://engine',token:'t'} as any})))
    expect(host.querySelector('[data-muse-heartbeat] [data-choice=cloud]')?.getAttribute('aria-pressed')).toBe('true')
    expect(api.saveSpecialConfig).not.toHaveBeenCalled()
  })

  it('跟随云端时先给出频率和原因，展开后区分实际与预测用量', async () => {
    vi.mocked(api.getSpecialConfig).mockResolvedValue({ config: { ...FULL, muse: { ...FULL.muse, enabled: true, heartbeatMode: 'cloud' } } })
    vi.mocked(api.getMuseStatus).mockResolvedValue({ heartbeatAdvice: {
      active: true, minutes: 60, cacheMinutes: 20, tier: 'pro', reason: 'faster', checkedAt: 1,
      used: 48, limit: 300, reserve: 20, history: [26, 30], forecast: 28, candidatePct: 42.4,
    } } as any)
    await act(async () => root.render(React.createElement(MusePreferences, { group: 'heart', modelId: '', cfg: { backendUrl: 'http://engine', token: 't' } as any })))
    const summary = host.querySelector<HTMLElement>('[data-muse-heartbeat] summary')!
    expect(summary.textContent).toContain('musePref.hourly')
    expect(summary.textContent).toContain('musePref.faster')
    expect(summary.textContent).not.toContain('Pro')
    const details = summary.closest('details')!
    expect(details.open).toBe(false)
    await act(async () => summary.click())
    expect(details.open).toBe(true)
    expect([...host.querySelectorAll('.muse-metrics dt')].map(n => n.textContent)).toEqual([
      'musePref.twoWeeksAgo', 'musePref.lastWeek', 'musePref.projectedWeek', 'musePref.after',
    ])
    expect(host.querySelector<HTMLElement>('.muse-meter span')?.style.width).toBe('16%')
    expect(host.querySelector<HTMLElement>('.muse-meter i')?.style.width).toBe('20%')
    expect([...host.querySelectorAll('.muse-metrics dd')].map(n => n.textContent)).toEqual(['26%', '30%', '28%', '42.4%'])
    expect(api.saveSpecialConfig).not.toHaveBeenCalled()
  })

  it('仅一周样本不猜测日期，未知预测不显示为零', async () => {
    vi.mocked(api.getSpecialConfig).mockResolvedValue({ config: { ...FULL, muse: { ...FULL.muse, enabled: true, heartbeatMode: 'cloud' } } })
    vi.mocked(api.getMuseStatus).mockResolvedValue({ heartbeatAdvice: {
      active: true, minutes: 120, cacheMinutes: 0, reason: 'learning', checkedAt: 1,
      used: 0, limit: 300, history: [53], forecast: null, candidatePct: null,
    } } as any)
    await act(async () => root.render(React.createElement(MusePreferences, { group: 'heart', modelId: '', cfg: { backendUrl: 'http://engine', token: 't' } as any })))
    expect(host.querySelector('.muse-cadence')?.textContent).toContain('musePref.hours')
    expect(host.querySelector<HTMLElement>('.muse-meter span')?.style.width).toBe('0%')
    expect(host.querySelector('.muse-metrics dd')).toBeNull()
    expect(api.saveSpecialConfig).not.toHaveBeenCalled()
  })

  it('云端未返回用量时仍保留检查时间和已知的预留比例', async () => {
    vi.mocked(api.getSpecialConfig).mockResolvedValue({ config: { ...FULL, muse: { ...FULL.muse, enabled: true, heartbeatMode: 'cloud' } } })
    vi.mocked(api.getMuseStatus).mockResolvedValue({ heartbeatAdvice: {
      active: false, minutes: 0, cacheMinutes: 0, reason: 'offline', checkedAt: 1, reserve: 20,
    } } as any)
    await act(async () => root.render(React.createElement(MusePreferences, { group: 'heart', modelId: '', cfg: { backendUrl: 'http://engine', token: 't' } as any })))
    expect(host.querySelector('.muse-cadence')?.textContent).toContain('musePref.offline')
    expect(host.querySelector('.muse-check')?.textContent).toContain('musePref.checked')
    expect(host.querySelector('.muse-week')?.textContent).toContain('musePref.guard')
    expect(host.querySelector('.muse-meter')).toBeNull()
  })

  it('点「去设置」跳到 设置 › 记忆', async () => {
    vi.mocked(api.getSpecialConfig).mockResolvedValue({ config: FULL, defaults: { historianPrompt: 'default prompt' } })
    const onOpenMemory = vi.fn()
    await act(async () => root.render(React.createElement(MusePreferences, { group:'activity', modelId:'', cfg: { backendUrl: 'http://engine', token: 't' } as any, onOpenMemory })))
    const go = host.querySelector<HTMLButtonElement>('[data-special-fillin] button')!
    await act(async () => go.click())
    expect(onOpenMemory).toHaveBeenCalledTimes(1)
  })
})
