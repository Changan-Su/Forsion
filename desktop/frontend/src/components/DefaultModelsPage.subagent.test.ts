// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { setLocaleGlobal } from '../i18n'
import { DefaultModelsPage } from './DefaultModelsPage'

vi.mock('../services/useAccountQuota', () => ({ useAccountQuota: () => null, backgroundQuotaModel: () => null }))

it('「子代理」一行:缺省跟当前会话,选了只写自己那一项;配置没读到时不画、不写', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  setLocaleGlobal('zh')
  const el = document.body.appendChild(document.createElement('div'))
  const root = createRoot(el)
  const stored = {}
  const setConfig = vi.fn(async () => stored)
  Object.assign(window, { tangu: { setConfig, asrLocalStatus: async () => ({ ready: false }) } })
  const props = {
    chatModelId: '', imageModelId: '', realtimeSignedIn: true, stored, providers: [], subscriptionIds: [],
    onStored: vi.fn(), onChat: vi.fn(), onImage: vi.fn(), onOpen: vi.fn(), onRefresh: vi.fn(), loading: false,
    models: { models: [{ id: 'k3', name: 'Kimi K3', source: 'forsion' }], defaultModelId: 'k3' },
  } as unknown as ComponentProps<typeof DefaultModelsPage>
  const btn = () => el.querySelector<HTMLButtonElement>('button[aria-label="子代理"]')
  await act(async () => root.render(createElement(DefaultModelsPage, props)))
  expect(btn()!.textContent).toContain('跟当前会话')
  await act(async () => btn()!.click())
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>('.composer-menu .menu-item')].find((x) => x.textContent!.includes('Kimi K3'))!.click())
  expect(setConfig.mock.calls).toEqual([[{ subagentModelId: 'k3' }]])
  await act(async () => root.render(createElement(DefaultModelsPage, { ...props, stored: null })))
  expect(btn()).toBeNull()
  expect(setConfig).toHaveBeenCalledTimes(1)
  await act(async () => root.unmount())
})
