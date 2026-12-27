// @vitest-environment happy-dom
/** 停摆信的卡:卜算子停着 → 换后台模型 + 试一次;只有自动化停着 → 没有「试一次」(叫醒的是卜算子),换模型去「默认模型」。 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { QuotaPauseCard } from './QuotaPauseCard'
import type { QuotaPauseView } from '../../components/museQuotaPause'
import * as api from '../../services/backendService'

const nav = vi.hoisted(() => ({ openSettings: vi.fn(), openAgentProfile: vi.fn() }))
vi.mock('../../i18n', () => ({ registerMessages: () => {}, useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('../../stores/appStore', () => ({ useApp: { getState: () => ({ openSettings: nav.openSettings, toast: vi.fn() }) } }))
vi.mock('../agentProfileNav', () => ({ openAgentProfile: nav.openAgentProfile }))
vi.mock('../../sessionNav', () => ({ openSession: vi.fn() }))
vi.mock('../../services/engine/targets', () => ({ homeTarget: () => ({ kind: 'home' }) }))
vi.mock('../../services/backendService', () => ({ getMuseQuotaPause: vi.fn(), wakeMuse: vi.fn() }))

const PAUSE: QuotaPauseView = { id: 'p1', phase: 'stopped', chatgpt: false, modelId: 'cloud-bg', startedAt: 1, resetAt: null, triedAt: null, owed: [], result: null }
let host: HTMLDivElement
let root: Root
const labels = (): string[] => [...host.querySelectorAll('button')].map((b) => b.textContent || '')
const mount = async (p: QuotaPauseView): Promise<void> => {
  vi.mocked(api.getMuseQuotaPause).mockResolvedValue(p)
  await act(async () => root.render(React.createElement(QuotaPauseCard, { id: p.id })))
}
beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  nav.openSettings.mockReset(); nav.openAgentProfile.mockReset()
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove() })

it('卜算子停着:两个按钮,换模型去卜算子资料页', async () => {
  await mount(PAUSE)
  expect(labels().some((l) => l.includes('quotaPause.try'))).toBe(true)
  expect(host.textContent).toContain('quotaPause.resetsUnknown')
  await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent!.includes('quotaPause.change'))!.click())
  expect(nav.openAgentProfile).toHaveBeenCalledWith('muse', 'model')
})
it('只有自动化停着:没有「试一次」,不说每小时试,换模型去「默认模型」', async () => {
  await mount({ ...PAUSE, automationOnly: true })
  expect(labels().some((l) => l.includes('quotaPause.try'))).toBe(false)
  expect(host.textContent).toContain('quotaPause.resetsUnknownAuto')
  await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent!.includes('quotaPause.change'))!.click())
  expect(nav.openSettings).toHaveBeenCalledWith('model/m-models')
  expect(nav.openAgentProfile).not.toHaveBeenCalled()
})
