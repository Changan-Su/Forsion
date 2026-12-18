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
import { SpecialAgentsTab } from './SpecialAgentsTab'
import * as api from '../services/backendService'
import type { SpecialAgentsConfig } from '../types'

vi.mock('../i18n', () => ({ registerMessages: () => {}, useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('../stores/appStore', () => ({ useApp: { getState: () => ({ refreshSpecialEnabled: vi.fn() }) } }))
// ModelSelect 12-18 起带模型锁(useModelTierGate 读额度里的倍率上限 / 限时开放):其余照真的,只把订阅 / 推送换成空的
vi.mock('../services/accountQuota', async (importOriginal) => ({ ...(await importOriginal<typeof import('../services/accountQuota')>()), publishAccountQuota: vi.fn(), subscribeAccountQuota: vi.fn(() => () => {}), accountQuotaEpoch: () => 0, subscribeAccountQuotaScope: vi.fn(() => () => {}) }))
vi.mock('../services/backendService', () => ({
  getSpecialConfig: vi.fn(), saveSpecialConfig: vi.fn(), listModels: vi.fn(async () => ({ models: [] })), listAgents: vi.fn(async () => []),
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
  await act(async () => root.render(React.createElement(SpecialAgentsTab, { cfg: { backendUrl: 'http://engine', token: 't' } as any })))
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

  it('保存只发 muse 段(historian 的开关键会被引擎镜像成记忆设置)', async () => {
    vi.mocked(api.getSpecialConfig).mockResolvedValue({ config: FULL, defaults: { historianPrompt: 'default prompt' } })
    vi.mocked(api.saveSpecialConfig).mockResolvedValue({ ...FULL, muse: { ...FULL.muse, enabled: true } })
    await render()
    const toggle = host.querySelector<HTMLButtonElement>('[role="switch"][aria-label="settings.special.muse"]')!
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    await act(async () => toggle.click())
    const save = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('specialUi.save'))!
    await act(async () => save.click())
    expect(vi.mocked(api.saveSpecialConfig).mock.calls.at(-1)?.[1]).toEqual({ muse: { enabled: true } })
    // 卜算子开了:那一行不再写「关着也照跑」
    expect(host.querySelector('[data-special-fillin]')!.textContent).not.toContain('specialUi.fillInMuseOff')
  })

  it('点「去设置」跳到 设置 › 记忆', async () => {
    vi.mocked(api.getSpecialConfig).mockResolvedValue({ config: FULL, defaults: { historianPrompt: 'default prompt' } })
    const onOpenMemory = vi.fn()
    await act(async () => root.render(React.createElement(SpecialAgentsTab, { cfg: { backendUrl: 'http://engine', token: 't' } as any, onOpenMemory })))
    const go = host.querySelector<HTMLButtonElement>('[data-special-fillin] button')!
    await act(async () => go.click())
    expect(onOpenMemory).toHaveBeenCalledTimes(1)
  })
})
