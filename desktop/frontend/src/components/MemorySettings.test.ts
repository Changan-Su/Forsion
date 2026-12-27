// @vitest-environment happy-dom
/**
 * 设置 › 记忆(12-05 史官退场第 2 步):本机画全四块、云端只画云端做得到的几行、设备页只读一句;
 * 改一项只发那一项的 memory 键 —— 本机绝不带 historian 的开关键(引擎会把它镜像成补记 / 摘要 / 标题三样);
 * 还没升级的云端网关(memory 段里没有 remember)才补发它认得的 historian 键。
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemorySettings, type MemorySettingsNav } from './MemorySettings'
import * as api from '../services/backendService'
import type { SpecialAgentsConfig } from '../types'

vi.mock('../i18n', () => ({ registerMessages: () => {}, useI18n: () => ({ t: (key: string, vars?: Record<string, unknown>) => vars ? `${key}${JSON.stringify(vars)}` : key }) }))
vi.mock('../stores/appStore', () => ({ useApp: Object.assign(() => '', { getState: () => ({ refreshSpecialEnabled: vi.fn() }) }) }))
vi.mock('../services/useAccountQuota', () => ({ useAccountQuota: () => ({ background: { modelId: 'm-cheap' } }) }))
vi.mock('../services/engine/targets', () => ({ homeTarget: () => ({ kind: 'home' }) }))
vi.mock('../services/backendService', () => ({
  getSpecialConfig: vi.fn(), saveSpecialConfig: vi.fn(),
  listModels: vi.fn(async () => ({ models: [{ id: 'm-cheap', name: 'Luna Lite', source: 'forsion' }, { id: 'm-pro', name: 'Opus', source: 'forsion' }], backgroundModelId: 'm-cheap' })),
}))
vi.mock('./ModelSelect', () => ({ ModelSelect: () => React.createElement('div', { 'data-model-select': '' }) }))

const MEMORY = { remember: true, pastSessions: true, dailyTidy: true, fillIn: true, everyRounds: 4, summary: true, autoTitle: true, titleFollows: false, autoEmoji: true, harnessCandidates: true, chatModelFallback: true }
const LOCAL: SpecialAgentsConfig = {
  historian: { enabled: true, modelId: '', everyRounds: 4, firstRoundTrigger: true, mode: 'independent', prompt: '', harnessCandidates: true },
  muse: { enabled: false, modelId: '', restartWindowHours: 1, maxRestartsPerWindow: 3, maxIterationsPerCycle: 20, maxTodosPerWindow: 5, supervisorPollMinutes: 5, activeHours: null, allowedFolders: [], mode: 'ask', heartbeatMinutes: 120, notify: 'immediate', escalateTo: '' },
  memory: MEMORY,
}
const nav = (): MemorySettingsNav => ({ openPortrait: vi.fn(), openAgentMemory: vi.fn(), openProjectMemory: vi.fn(), openMuse: vi.fn() })

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.clearAllMocks()
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals() })
const render = async (n: MemorySettingsNav = nav(), activeSession: unknown = null) => {
  await act(async () => root.render(React.createElement(MemorySettings, { cfg: { backendUrl: 'http://engine', token: 't' } as any, nav: n, activeSession: activeSession as any })))
}
const anchors = () => [...host.querySelectorAll('[data-setting-anchor]')].map((el) => el.getAttribute('data-setting-anchor'))
const sw = (anchor: string) => host.querySelector<HTMLButtonElement>(`[data-setting-anchor="${anchor}"] [role="switch"]`)!

describe('MemorySettings', () => {
  it('本机:四块、按方案的行与顺序;卜算子关着写明补记照跑;摘要说明用现在的轮数', async () => {
    vi.mocked(api.getSpecialConfig).mockResolvedValue({ config: LOCAL })
    await render(nav(), { id: 's1', project_path: '/p/demo' })
    expect(anchors()).toEqual([
      'memory-chat', 'memory-remember', 'memory-past-sessions',
      'memory-yours', 'memory-portrait', 'memory-agents', 'memory-projects',
      'memory-fill', 'memory-fillin', 'memory-harness', 'memory-rounds', 'memory-tidy', 'memory-model', 'memory-fallback',
      'memory-titles', 'memory-title', 'memory-emoji', 'memory-summary', 'memory-title-follows',
    ])
    expect(host.querySelector('[data-setting-anchor="memory-fillin"]')!.textContent).toContain('memoryUi.museOff')
    expect(host.querySelector('[data-setting-anchor="memory-summary"]')!.textContent).toContain('{"n":4}')
    // 「用的模型」本机只读:跟随卜算子 → 后台模型 Luna Lite,贴后台额度
    const model = host.querySelector('[data-setting-anchor="memory-model"]')!
    expect(model.textContent).toContain('memoryUi.modelFollow{"model":"Luna Lite"}')
    expect(model.querySelector('[data-bgq-tag]')).not.toBeNull()
    expect(model.querySelector('[data-model-select]')).toBeNull()
  })

  it('本机:改开关只发那一项的 memory 键,不带 historian', async () => {
    vi.mocked(api.getSpecialConfig).mockResolvedValue({ config: LOCAL })
    vi.mocked(api.saveSpecialConfig).mockImplementation(async (_t, patch) => ({ ...LOCAL, memory: { ...MEMORY, ...patch.memory } }))
    await render()
    await act(async () => sw('memory-remember').click())
    expect(vi.mocked(api.saveSpecialConfig).mock.calls.at(-1)?.[1]).toEqual({ memory: { remember: false } })
    // 记住你关了:补记、工作方法、自动整理灰掉(灰不藏),说明写要先打开什么
    expect(sw('memory-fillin').disabled).toBe(true)
    expect(sw('memory-tidy').disabled).toBe(true)
    expect(host.querySelector('[data-setting-anchor="memory-fillin"]')!.textContent).toContain('memoryUi.needRemember')
    // 轮数是补记和摘要共用的:不跟着灰
    expect(host.querySelector('[data-setting-anchor="memory-rounds"] button:not([disabled])')).not.toBeNull()
    await act(async () => sw('memory-summary').click())
    expect(vi.mocked(api.saveSpecialConfig).mock.calls.at(-1)?.[1]).toEqual({ memory: { summary: false } })
    expect(sw('memory-title-follows').disabled).toBe(true)
  })

  it('保存失败:开关弹回,显示一行错误', async () => {
    vi.mocked(api.getSpecialConfig).mockResolvedValue({ config: LOCAL })
    vi.mocked(api.saveSpecialConfig).mockRejectedValue(new Error('boom'))
    await render()
    await act(async () => sw('memory-past-sessions').click())
    await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
    expect(sw('memory-past-sessions').getAttribute('aria-checked')).toBe('true')
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('memoryUi.saveFailed')
  })

  it('三行「管理」走页面给的去处;没有当前项目时项目那行不给按钮', async () => {
    vi.mocked(api.getSpecialConfig).mockResolvedValue({ config: LOCAL })
    const n = nav()
    await render(n, { id: 's1', project_path: '/p/demo' })
    const click = async (anchor: string) => act(async () => host.querySelector<HTMLButtonElement>(`[data-setting-anchor="${anchor}"] button`)!.click())
    await click('memory-portrait'); await click('memory-agents'); await click('memory-projects'); await click('memory-model')
    expect(n.openPortrait).toHaveBeenCalledTimes(1)
    expect(n.openAgentMemory).toHaveBeenCalledTimes(1)
    expect(n.openProjectMemory).toHaveBeenCalledWith('/p/demo')
    expect(n.openMuse).toHaveBeenCalledTimes(1)
    await render(nav(), null)
    expect(host.querySelector('[data-setting-anchor="memory-projects"] button')).toBeNull()
  })

  it('云端(新网关):只画云端做得到的行,模型格可选;改开关只发 memory 键', async () => {
    const cloudMem = { ...MEMORY, summary: false, titleFollows: false, dailyTidy: false, harnessCandidates: false }
    vi.mocked(api.getSpecialConfig).mockResolvedValue({ config: { ...LOCAL, memory: cloudMem }, cloud: true })
    vi.mocked(api.saveSpecialConfig).mockImplementation(async (_t, patch) => ({ ...LOCAL, memory: { ...cloudMem, ...patch.memory } }))
    await render({ openAgentMemory: vi.fn() })
    expect(anchors()).toEqual(['memory-yours', 'memory-agents', 'memory-fill', 'memory-fillin', 'memory-rounds', 'memory-model', 'memory-titles', 'memory-title', 'memory-emoji'])
    expect(host.querySelector('[data-setting-anchor="memory-model"] [data-model-select]')).not.toBeNull()
    await act(async () => sw('memory-fillin').click())
    expect(vi.mocked(api.saveSpecialConfig).mock.calls.at(-1)?.[1]).toEqual({ memory: { fillIn: false } })
  })

  it('云端(还没升级的网关):按旧的史官开关读,补发它认得的 historian 键', async () => {
    const legacyDefaults = { fillIn: false, everyRounds: 3, summary: false, autoTitle: false, titleFollows: false, autoEmoji: true, harnessCandidates: true }
    vi.mocked(api.getSpecialConfig).mockResolvedValue({ config: { ...LOCAL, historian: { ...LOCAL.historian, enabled: true, everyRounds: 6, autoEmoji: false }, memory: legacyDefaults as any }, cloud: true })
    vi.mocked(api.saveSpecialConfig).mockImplementation(async () => ({ ...LOCAL, memory: legacyDefaults as any }))
    await render({ openAgentMemory: vi.fn() })
    expect(sw('memory-fillin').getAttribute('aria-checked')).toBe('true')
    expect(sw('memory-title').getAttribute('aria-checked')).toBe('true')
    expect(sw('memory-emoji').getAttribute('aria-checked')).toBe('false')
    await act(async () => sw('memory-emoji').click())
    expect(vi.mocked(api.saveSpecialConfig).mock.calls.at(-1)?.[1]).toEqual({ memory: { autoEmoji: true }, historian: { autoEmoji: true } })
  })

  it('两次保存叠着发:一个接一个发;先发的失败只撤它自己那一项,后发成功的那一项留着', async () => {
    vi.mocked(api.getSpecialConfig).mockResolvedValue({ config: LOCAL })
    let failFirst!: (e: Error) => void
    let server = { ...MEMORY }
    vi.mocked(api.saveSpecialConfig)
      .mockImplementationOnce(() => new Promise((_r, reject) => { failFirst = reject }))
      .mockImplementationOnce(async (_t, patch) => { server = { ...server, ...patch.memory }; return { ...LOCAL, memory: server } })
    await render()
    await act(async () => { sw('memory-past-sessions').click() })
    await act(async () => { sw('memory-summary').click() })
    // 第二次排在第一次后面,还没发
    expect(vi.mocked(api.saveSpecialConfig)).toHaveBeenCalledTimes(1)
    expect(sw('memory-past-sessions').getAttribute('aria-checked')).toBe('false')
    expect(sw('memory-summary').getAttribute('aria-checked')).toBe('false')
    await act(async () => { failFirst(new Error('boom')); await new Promise((r) => setTimeout(r, 0)) })
    await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
    expect(vi.mocked(api.saveSpecialConfig)).toHaveBeenCalledTimes(2)
    expect(vi.mocked(api.saveSpecialConfig).mock.calls[1]?.[1]).toEqual({ memory: { summary: false } })
    expect(sw('memory-past-sessions').getAttribute('aria-checked')).toBe('true')
    expect(sw('memory-summary').getAttribute('aria-checked')).toBe('false')
  })

  it('旧网关:补记和标题共用一个 enabled —— 关补记照点的值写 enabled:false,两样一起关', async () => {
    const legacyDefaults = { fillIn: false, everyRounds: 3, summary: false, autoTitle: false, titleFollows: false, autoEmoji: true, harnessCandidates: true }
    const legacyCfg = { ...LOCAL, historian: { ...LOCAL.historian, enabled: true }, memory: legacyDefaults as any }
    vi.mocked(api.getSpecialConfig).mockResolvedValue({ config: legacyCfg, cloud: true })
    vi.mocked(api.saveSpecialConfig).mockImplementation(async (_t, patch) => ({ ...legacyCfg, historian: { ...legacyCfg.historian, ...(patch.historian as object) } }))
    await render({ openAgentMemory: vi.fn() })
    await act(async () => sw('memory-fillin').click())
    expect(vi.mocked(api.saveSpecialConfig).mock.calls.at(-1)?.[1]).toEqual({ memory: { fillIn: false, autoTitle: false }, historian: { enabled: false } })
    expect(sw('memory-fillin').getAttribute('aria-checked')).toBe('false')
    expect(sw('memory-title').getAttribute('aria-checked')).toBe('false')
    // 第二次改动仍按旧网关补发(不因乐观值里多了 remember 就当成新网关)
    const plus = [...host.querySelectorAll<HTMLButtonElement>('[data-setting-anchor="memory-rounds"] button')].at(-1)!
    await act(async () => plus.click())
    expect(vi.mocked(api.saveSpecialConfig).mock.calls.at(-1)?.[1]).toEqual({ memory: { everyRounds: 5 }, historian: { everyRounds: 5 } })
  })

  it('额度用完时改用对话的模型:只发这一个键;状态行跟着开关写,平时、补记和摘要都关着时不画', async () => {
    const out = () => host.querySelector('[data-setting-anchor="memory-model"] [data-memory-model-out]')
    const fill = () => host.querySelector('[data-setting-anchor="memory-fill"]')!.textContent
    vi.mocked(api.getSpecialConfig).mockResolvedValue({ config: LOCAL })
    await render()
    expect(out()).toBeNull()
    expect(fill()).toContain('memoryUi.fill.descFallback')
    vi.mocked(api.getSpecialConfig).mockResolvedValue({ config: LOCAL, memoryModelOut: true })
    vi.mocked(api.saveSpecialConfig).mockResolvedValue({ ...LOCAL, memory: { ...MEMORY, chatModelFallback: false } })
    await render()
    expect(out()!.textContent).toBe('memoryUi.modelOut.chat')
    await act(async () => sw('memory-fallback').click())
    expect(vi.mocked(api.saveSpecialConfig).mock.calls.at(-1)?.[1]).toEqual({ memory: { chatModelFallback: false } })
    expect(out()!.textContent).toBe('memoryUi.modelOut.paused')
    vi.mocked(api.getSpecialConfig).mockResolvedValue({ config: { ...LOCAL, memory: { ...MEMORY, fillIn: false, summary: false } }, memoryModelOut: true })
    await render()
    expect(out()).toBeNull()
  })

  it('旧引擎不认这个键:开关不画,说明还是原来那句', async () => {
    const { chatModelFallback: _c, ...old } = MEMORY
    vi.mocked(api.getSpecialConfig).mockResolvedValue({ config: { ...LOCAL, memory: old as any } })
    await render()
    expect(anchors()).not.toContain('memory-fallback')
    expect(host.querySelector('[data-setting-anchor="memory-fill"]')!.textContent).toMatch(/memoryUi\.fill\.desc(?!Fallback)/)
  })

  it('本机老引擎(memory 段没有 remember / pastSessions / dailyTidy):这三项不画', async () => {
    const { remember: _r, pastSessions: _p, dailyTidy: _d, ...stepOne } = MEMORY
    vi.mocked(api.getSpecialConfig).mockResolvedValue({ config: { ...LOCAL, memory: stepOne as any } })
    await render()
    expect(anchors()).not.toContain('memory-chat')
    expect(anchors()).not.toContain('memory-remember')
    expect(anchors()).not.toContain('memory-tidy')
    expect(sw('memory-fillin').disabled).toBe(false)
  })

  it('设备页(远程来源):整页一句只读说明,没有开关', async () => {
    vi.mocked(api.getSpecialConfig).mockResolvedValue({ config: { historian: { enabled: true, everyRounds: 3 }, muse: { enabled: true, supervisorPollMinutes: 5 } }, remote: true })
    await render()
    expect(host.textContent).toContain('memoryUi.remoteOnly')
    expect(host.querySelectorAll('[role="switch"]')).toHaveLength(0)
  })
})
