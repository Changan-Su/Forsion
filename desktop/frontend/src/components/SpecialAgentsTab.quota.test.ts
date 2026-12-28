// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MusePreferences } from './SpecialAgentsTab'
import * as api from '../services/backendService'

vi.mock('../stores/appStore', () => ({ useApp: { getState: () => ({ refreshSpecialEnabled: vi.fn() }) } }))
vi.mock('../services/useAccountQuota', () => ({ useAccountQuota: () => ({ background: { modelId: 'bg' } }) }))
vi.mock('../telemetrySend', () => ({ museSettingTelemetry: vi.fn(), quotaPromptTelemetry: vi.fn() }))
vi.mock('../services/backendService', () => ({
  getMuseStatus: vi.fn(async () => ({})), saveSpecialConfig: vi.fn(),
  getSpecialConfig: vi.fn(async () => ({ config: { muse: { enabled: true, modelId: '', allowedFolders: [], activeHours: null, heartbeatMinutes: 120 } } })),
  listModels: vi.fn(async () => ({ models: [
    { id: 'bg', name: 'Luna Lite', source: 'forsion' }, { id: 'pro', name: 'Opus', source: 'forsion' }, { id: 'own', name: 'My Key', source: 'direct' },
  ] })),
  listAgents: vi.fn(async () => [{ slug: 'muse', name: 'Muse', nameZh: '卜算子' }, { slug: 'aria', name: 'Aria', nameZh: '行香子' }, { slug: 'diary', name: '日记助手' }]),
  getSuperCenter: vi.fn(), onSuperChange: vi.fn(() => () => {}),
}))

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  ;(window as any).tangu = { accountQuota: vi.fn() }
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); delete (window as any).tangu; vi.unstubAllGlobals() })

const warning = async (modelId: string, agents: unknown[] | Error) => {
  vi.mocked(api.getSuperCenter).mockImplementation(async () => { if (agents instanceof Error) throw agents; return { agents } as any })
  await act(async () => root.render(React.createElement(MusePreferences, { group: 'heart', modelId, cfg: { backendUrl: 'http://engine', token: 't' } as any })))
  await act(async () => {})
  return [...host.querySelectorAll('.special-bgquota-warn')].map((p) => p.textContent)
}

it('一个 Super Agent 用了别的云端模型:写出 agent 和模型', async () => {
  expect(await warning('', [{ slug: 'muse', source: 'background', model: 'bg' }, { slug: 'aria', source: 'main', model: 'pro' }]))
    .toEqual(['行香子 当前用的是 Opus，不计入后台额度，会消耗 AI 额度。'])
})

it('多个合成一条;卜算子只算一次', async () => {
  expect(await warning('pro', [{ slug: 'muse', source: 'main', model: 'pro' }, { slug: 'aria', source: 'main', model: 'pro' }, { slug: 'diary', source: 'main', model: 'pro' }]))
    .toEqual(['这些 Super Agent 当前用的模型不计入后台额度，会消耗 AI 额度：卜算子（Opus）、行香子（Opus）、日记助手（Opus）。'])
})

it('自己接的模型、读不到的、没有 model 的老引擎都不提示', async () => {
  expect(await warning('own', [{ slug: 'aria', source: 'direct', model: 'own' }, { slug: 'diary', source: 'unknown', model: 'pro' }, { slug: 'recita', source: 'main' }])).toEqual([])
})

it('总览读取失败时,卜算子自己的提示还在', async () => {
  expect(await warning('pro', new Error('503'))).toEqual(['卜算子 当前用的是 Opus，不计入后台额度，会消耗 AI 额度。'])
})

it('单独暂停的不列', async () => {
  expect(await warning('', [{ slug: 'aria', source: 'main', model: 'pro', paused: true }, { slug: 'diary', source: 'main', model: 'pro', paused: false }]))
    .toEqual(['日记助手 当前用的是 Opus，不计入后台额度，会消耗 AI 额度。'])
})

it('别处给 Super Agent 换模型后,提示跟着刷新', async () => {
  const listeners = new Set<() => void>()
  vi.mocked(api.onSuperChange).mockImplementation((f) => { listeners.add(f); return () => { listeners.delete(f) } })
  expect(await warning('', [{ slug: 'aria', source: 'background', model: 'bg' }])).toEqual([])
  vi.mocked(api.getSuperCenter).mockResolvedValue({ agents: [{ slug: 'aria', source: 'main', model: 'pro' }] } as any)
  await act(async () => listeners.forEach((f) => f()))
  expect(host.querySelector('.special-bgquota-warn')?.textContent).toContain('行香子')
  vi.mocked(api.getSuperCenter).mockResolvedValue({ agents: [] } as any)
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  expect(host.querySelector('.special-bgquota-warn')).toBeNull()
})

it('换模型、只用本机模型、单独暂停都会发出刷新通知;改别的设置不发', async () => {
  const real = await vi.importActual<typeof api>('../services/backendService')
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })))
  const changed = vi.fn()
  const off = real.onSuperChange(changed)
  const target = { key: 'home', base: 'http://engine', headers: async () => ({}) } as any
  await real.superSettings(target, 'aria', { focus: 'x' })
  await real.superSettings(target, 'aria')
  expect(changed).toHaveBeenCalledTimes(0)
  await real.superSettings(target, 'aria', { model: '' })
  await real.superSettings(target, 'aria', { localOnly: true })
  await real.editSuperCenter(target, 's', { key: 'paused', slug: 'aria', value: true } as any)
  expect(changed).toHaveBeenCalledTimes(3)
  off()
})
