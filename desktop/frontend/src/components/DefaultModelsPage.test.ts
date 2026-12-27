// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { setLocaleGlobal } from '../i18n'
import { DefaultModelsPage } from './DefaultModelsPage'
import { ShareModelPreferences } from './ShareModelPreferences'

vi.mock('../services/useAccountQuota', () => ({ useAccountQuota: () => null, backgroundQuotaModel: () => null }))

afterEach(() => { document.body.innerHTML = ''; vi.unstubAllGlobals() })

it('offers a distinct follow choice for each cloud slot, preserves off and re-resolves refreshed defaults', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  setLocaleGlobal('zh')
  const el = document.body.appendChild(document.createElement('div'))
  const root = createRoot(el)
  const stored = { ttsModelUnset: false, realtimeModelUnset: false, ttsModelId: '', realtimeModelId: '' }
  const setConfig = vi.fn(async () => stored)
  Object.assign(window, { tangu: { setConfig, asrLocalStatus: async () => ({ ready: false }) } })
  const props = {
    chatModelId: '', imageModelId: '', realtimeSignedIn: true, stored, providers: [], subscriptionIds: [],
    onStored: vi.fn(), onChat: vi.fn(), onImage: vi.fn(), onOpen: vi.fn(), onRefresh: vi.fn(), loading: false,
    models: {
      models: [{ id: 'chat', name: 'Talk', source: 'forsion' }, { id: 'a', name: 'Stream', source: 'forsion', modelType: 'asr' }],
      defaultModelId: 'chat', backgroundModelId: 'chat', visionModelId: 'chat', imageModelId: 'picture',
      asrModelId: 'a', ttsModelId: 'reader', ttsModels: [{ id: 'reader', name: 'Reader' }], realtimeModel: { id: 'call', name: 'Call' },
    },
  } as unknown as ComponentProps<typeof DefaultModelsPage>
  const render = () => act(async () => root.render(createElement(DefaultModelsPage, props)))
  const btn = (title: string) => el.querySelector<HTMLButtonElement>(`button[aria-label="${title}"]`)!
  const open = async (title: string) => {
    await act(async () => btn(title).click())
    return Array.from(document.querySelectorAll<HTMLButtonElement>('.composer-menu .menu-item'))
  }
  try {
    await render()
    Object.assign(stored, { backgroundModelId: 'chat' })
    props.models!.models.push({ ...props.models!.models[0], id: 'fast', name: 'Flash Fast' }, { ...props.models!.models[0], id: 'flash', name: 'Flash' })
    props.models!.backgroundModelId = 'fast'
    await render()
    expect((await open('后台任务'))[0].textContent).toContain('跟随云端默认 · Flash Fast')
    expect(props.onRefresh).toHaveBeenCalledTimes(1)
    props.models!.backgroundModelId = 'flash'
    props.verified = { at: Date.now(), id: 'flash', name: 'Flash', previous: 'Flash Fast' }
    await render()
    const follow = () => document.querySelector<HTMLButtonElement>('.model-select-menu .menu-item')!
    expect(follow().textContent).toBe('跟随云端默认 · Flash')
    expect(btn('后台任务').textContent).toContain('Talk')
    expect(document.body.textContent).toContain('从 Flash Fast 更新为 Flash')
    props.failed = true
    await render()
    expect(follow().getAttribute('aria-disabled')).toBe('true')
    await act(async () => follow().click())
    expect(follow().textContent).toContain('未核实')
    props.verified = undefined
    await render()
    expect(follow().textContent).toContain('云端默认未知')
    expect(setConfig).not.toHaveBeenCalled()
    await act(async () => btn('后台任务').click())
    props.failed = false
    Object.assign(stored, { backgroundModelId: '' })
    await render()
    expect(btn('朗读').textContent).toContain('未开启')
    expect(btn('语音通话').textContent).toContain('未开启')
    for (const label of ['聊天与任务', '后台任务', '图像识别', '图像生成', '语音输入', '朗读', '语音通话']) {
      const items = await open(label)
      expect(items[0].textContent).toContain('跟随云端默认')
      if (['朗读', '语音通话'].includes(label)) expect(items[1].getAttribute('aria-current')).toBe('true')
      await act(async () => items[0].click())
    }
    expect(setConfig).toHaveBeenCalledWith({ asrBackend: 'cloud', asrModelId: '' })
    expect(setConfig).toHaveBeenCalledWith({ ttsModelId: undefined })
    expect(setConfig).toHaveBeenCalledWith(expect.objectContaining({ realtimeModelId: undefined }))
    Object.assign(stored, { realtimeModelUnset: true, realtimeVoice: 'custom-voice' })
    await render()
    const call = await open('语音通话')
    await act(async () => call[0].click())
    expect(setConfig).toHaveBeenLastCalledWith({ realtimeModelId: undefined, realtimeVoice: 'custom-voice' })
    props.models!.asrModelId = 'new-model'
    await render()
    expect(btn('语音输入').textContent).toContain('new-model')
    props.models!.asrModelId = null
    await render()
    expect(btn('语音输入').textContent).toContain('暂无云端默认模型')
    props.realtimeSignedIn = false
    await render()
    expect((await open('朗读'))[0].textContent).toContain('未开启')
  } finally { await act(async () => root.unmount()) }
})

it('requires explicit consent and uses the latest sharing version when disabling', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  const generation = 'b'.repeat(36)
  const cloudFetch = vi.fn(async ({ method }) => ({ status: 200, accountChecked: true, json: { generation, enabled: method === 'PUT' } }))
  Object.assign(window, { tangu: { cloudFetch, getConfig: async () => ({ forsionSyncAccountId: 'account' }) } })
  try {
    await act(async () => root.render(createElement(ShareModelPreferences, {
      account: 'account', plugin: false, models: { models: [], defaultModelId: null, directProviders: [], forsion: { status: 'ok', detail: null } },
    })))
    const toggle = document.querySelector<HTMLButtonElement>('[role=switch]')!
    expect(cloudFetch).toHaveBeenCalledTimes(1)
    await act(async () => toggle.click())
    expect(cloudFetch).toHaveBeenLastCalledWith(expect.objectContaining({ body: expect.objectContaining({ consent: true, generation }) }))
    await act(async () => toggle.click())
    expect(cloudFetch).toHaveBeenLastCalledWith(expect.objectContaining({ method: 'DELETE', path: '/settings/model-preferences?generation=' + generation }))
  } finally { await act(async () => root.unmount()) }
})

// #1432 评审遗留:朗读 / 补全槽不再给目录外的已选值补假候选 —— 补了就永远「找得到」,下架状态出不来,pr- 哈希还会原样当名字
it('a TTS / FIM choice gone from the catalog shows as retired without the route ID, and stays clearable', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  setLocaleGlobal('zh')
  const gone = `pr-${'d'.repeat(32)}`
  const el = document.body.appendChild(document.createElement('div'))
  const root = createRoot(el)
  const stored = { ttsModelUnset: false, realtimeModelUnset: false, ttsModelId: gone, realtimeModelId: '', fimModelId: gone }
  const setConfig = vi.fn(async () => stored)
  Object.assign(window, { tangu: { setConfig, asrLocalStatus: async () => ({ ready: false }) } })
  const props = {
    chatModelId: '', imageModelId: '', realtimeSignedIn: true, stored, providers: [], subscriptionIds: [],
    onStored: vi.fn(), onChat: vi.fn(), onImage: vi.fn(), onOpen: vi.fn(), onRefresh: vi.fn(), loading: false,
    models: {
      models: [{ id: 'chat', name: 'Talk', source: 'forsion' }], defaultModelId: 'chat', directProviders: [],
      ttsModels: [{ id: 'reader', name: 'Reader' }], fimModels: [], forsion: { status: 'ok', detail: null },
    },
  } as unknown as ComponentProps<typeof DefaultModelsPage>
  const btn = (title: string) => el.querySelector<HTMLButtonElement>(`button[aria-label="${title}"]`)!
  try {
    await act(async () => root.render(createElement(DefaultModelsPage, props)))
    for (const label of ['朗读', '补全']) {
      expect(btn(label).textContent).toContain('已下架的模型')
      expect(btn(label).classList.contains('is-retired')).toBe(true)
      expect(btn(label).disabled).toBe(false) // 补全目录是空的,但选过的还在:要能清掉
    }
    expect(el.textContent).not.toMatch(/pr-d{32}/)
    // 云端没拉到时不报下架
    props.models!.forsion = { status: 'error', detail: 'offline' }
    await act(async () => root.render(createElement(DefaultModelsPage, props)))
    expect(btn('朗读').textContent).toContain('未知模型')
    expect(btn('朗读').classList.contains('is-retired')).toBe(false)
  } finally { await act(async () => root.unmount()) }
})
