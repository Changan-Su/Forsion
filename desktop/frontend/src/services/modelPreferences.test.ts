// @vitest-environment happy-dom
import { batchAsrChoice } from '../../../shared/voiceInputStream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { modelPreferences, refreshModelPreferences, sharingRequest } from './modelPreferences'
import type { ModelsResponse, StoredDesktopConfig } from '../types'

const models = {
  models: [{ id: 'stream', source: 'forsion' }, { id: 'private', source: 'direct' }],
  asrModelId: 'stream', ttsModelId: 'read', ttsModels: [{ id: 'read' }],
  realtimeModel: { id: 'call' }, forsion: { status: 'ok' },
} as ModelsResponse
const config = {
  token: 'secret', backendUrl: 'private', modelId: 'private', ttsModelUnset: true, realtimeModelUnset: false,
  realtimeModelId: '', translateModelId: 'private', forsionSyncAccountId: 'account',
} as StoredDesktopConfig
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('reports only catalog IDs and distinguishes pins, inherited voices and off', () => {
  const value = modelPreferences(config, models, true)
  expect(value).toMatchObject({
    chat: { mode: 'other' }, translate: { mode: 'plugin' }, call: { mode: 'off' },
    tts: { mode: 'follow', modelId: 'read' }, asr: { mode: 'follow', modelId: 'stream' },
  })
  expect(JSON.stringify(value)).not.toMatch(/private|secret/)
  expect(modelPreferences({ ...config, asrModelId: 'stream' }, models, false).asr).toEqual({ mode: 'fixed', modelId: 'stream' })
  expect(modelPreferences({ ...config, asrBackend: 'local' }, models, false).asr).toEqual({ mode: 'local' })
})

it('never sends choices before account and consent checks, and binds withdrawal to its generation', async () => {
  const generation = 'a'.repeat(36)
  const result = { status: 200, json: { enabled: true, generation }, accountChecked: true }
  const cloudFetch = vi.fn().mockResolvedValue(result)
  const getConfig = vi.fn().mockResolvedValue(config)
  vi.stubGlobal('window', { tangu: { cloudFetch, getConfig } })
  const refresh = () => refreshModelPreferences('account', models, false)
  cloudFetch.mockResolvedValueOnce({ ...result, accountChecked: undefined })
  await expect(refresh()).rejects.toThrow()
  cloudFetch.mockResolvedValueOnce({ ...result, json: { generation, enabled: false } })
  await refresh()
  expect(getConfig).not.toHaveBeenCalled()
  getConfig.mockResolvedValueOnce({ ...config, forsionSyncAccountId: 'other' })
  await refresh()
  expect(cloudFetch.mock.calls.map(([x]) => x.method)).toEqual(['GET', 'GET', 'GET'])
  await refresh()
  expect(cloudFetch).toHaveBeenLastCalledWith(expect.objectContaining({ method: 'PUT', expectAccountId: 'account', body: { generation, choices: modelPreferences(config, models, false) } }))
  await sharingRequest('account', 'DELETE', undefined, generation)
  expect(cloudFetch).toHaveBeenLastCalledWith(expect.objectContaining({ path: '/settings/model-preferences?generation=' + generation, method: 'DELETE' }))
})

it('never applies a hosted microphone pin to an unspecified file upload', () => {
  expect(batchAsrChoice(undefined, 'stream-alias')).toBe('')
  expect(batchAsrChoice('file', 'stream-alias')).toBe('file')
  expect(batchAsrChoice(undefined, 'legacy', true)).toBe('legacy')
})

describe('Web model preferences', () => {
  const origin = 'https://example.test'
  const key = (slot: string) => 'forsion_web_models:account:' + JSON.stringify([origin + '/api', 'a', slot])

  beforeEach(() => {
    const data = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => { data.set(k, v) },
      removeItem: (k: string) => { data.delete(k) },
    })
  })

  async function boot(offline = false) {
    vi.resetModules()
    localStorage.setItem('forsion_token', 'session-a')
    const fetch = vi.fn<typeof globalThis.fetch>(async (_input, init) => {
      const id = new Headers(init?.headers).get('Authorization') === 'Bearer session-b' ? 'b' : 'a'
      return Response.json({ id, username: id })
    })
    if (offline) fetch.mockResolvedValueOnce(new Response(null, { status: 503 }))
    vi.stubGlobal('location', new URL(origin))
    vi.stubGlobal('fetch', fetch)
    vi.stubGlobal('tangu', undefined)
    const { installWebShim, getWebAccount } = await import('../../../../web/src/webShim')
    expect(await installWebShim()).toBe(true)
    return { host: window.tangu!, account: getWebAccount(), fetch }
  }

  async function startApp() {
    const { useApp } = await import('../stores/appStore')
    await import('../tangu/store/standalone')
    useApp.setState({ connect: vi.fn(async () => {}), toast: vi.fn() })
    await useApp.getState().boot()
    return useApp
  }

  it('restores the selected models into a new run and reloads them on account change', async () => {
    await boot()
    const first = await startApp()
    first.getState().patchConfig({ modelId: 'chat', imageModelId: 'draw' })
    first.getState().setDefaultModel('visionModelId', 'see')
    const { account } = await boot()
    const app = await startApp()
    const api = await import('./backendService')
    const runs = await import('./agentRunService')
    vi.spyOn(api, 'createSession').mockResolvedValue({ id: 'new', model_id: 'chat' } as Awaited<ReturnType<typeof api.createSession>>)
    const start = vi.spyOn(runs, 'startRun').mockRejectedValue(new Error('offline'))
    await app.getState().send('Hello', [])
    expect(start.mock.calls[0]?.[1]).toMatchObject({ modelId: 'chat', agentConfig: { imageModelId: 'draw', visionModelId: 'see' } })
    await account.adoptToken('session-b')
    await vi.waitFor(() => expect(app.getState().cfg.modelId).toBe(''))
    expect(app.getState().cfg.visionModelId).toBeUndefined()
    await account.adoptToken('renewed-a')
    await vi.waitFor(() => expect(app.getState().cfg.visionModelId).toBe('see'))
  }, 30000)

  it('keeps quota retry actions unavailable when Web can only save model choices', async () => {
    const { host } = await boot()
    const app = await startApp()
    app.setState({ modelsResp: { ...models, defaultModelId: 'stream' } })
    const { QuotaChips } = await import('../views/chat2/QuotaRelay')
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const node = document.createElement('div')
    const root = createRoot(node)
    try {
      for (const error of ['usage_limit_reached', 'usage_limit_reached [quota_fallback_ask:stream]']) {
        await act(async () => root.render(createElement(QuotaChips, { error, messageId: 'old', sessionId: 'chat', modelId: 'other' })))
        expect(node.querySelector('button')).toBeNull()
      }
      delete host.modelConfigOnly
      await act(async () => root.render(createElement(QuotaChips, { error: 'usage_limit_reached', messageId: 'old', sessionId: 'chat', modelId: 'other' })))
      expect(node.querySelector('button')).not.toBeNull()
    } finally { await act(async () => root.unmount()) }
  })

  it('does not offer desktop recording switches on the Web developer page', async () => {
    const { host } = await boot()
    const app = await startApp()
    localStorage.setItem('forsion_tangu_dev_mode', '1')
    const { SettingsModal } = await import('../components/SettingsModal')
    const { translateFor } = await import('../i18n')
    const translate = (id: string) => translateFor('zh', id)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const node = document.createElement('div')
    const root = createRoot(node)
    const render = () => act(async () => root.render(createElement(SettingsModal, {
      open: true, initialTab: 'developer', cfg: app.getState().cfg,
      themeLang: 'en', themeSkin: 'cream', themeMode: 'light', themeModePref: 'light', themeSeed: '',
      flatOn: false, glassOn: true, onClose: vi.fn(), onConfigChange: vi.fn(), onReconnect: vi.fn(),
      onFlatChange: vi.fn(), onGlassChange: vi.fn(), onThemeChange: vi.fn(), onSeedChange: vi.fn(),
    })))
    try {
      await render()
      expect(node.textContent).toContain(translate('settings.developer.relaunchLabel'))
      expect(node.textContent).not.toContain(translate('settings.developer.activeWindow'))
      expect(node.textContent).not.toContain(translate('settings.developer.activityEnable'))
      delete host.modelConfigOnly
      await render()
      expect(node.textContent).toContain(translate('settings.developer.activeWindow'))
      expect(node.textContent).toContain(translate('settings.developer.activityEnable'))
    } finally { await act(async () => root.unmount()) }
  }, 30000)

  it('retains both image choices when the Web appearance guide finishes', async () => {
    const { host } = await boot()
    await host.setConfig({ imageModelId: 'draw', visionModelId: 'see' })
    const app = await startApp()
    app.getState().setOnboarding(true)
    const { Root } = await import('../Root')
    vi.spyOn(await import('../stores/bootstrap'), 'useBootstrap').mockImplementation(() => {})
    vi.spyOn(await import('@lcl/engine'), 'Shell').mockReturnValue(null)
    const wizard = vi.spyOn(await import('../components/OnboardingWizard'), 'OnboardingWizard').mockReturnValue(null)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const root = createRoot(document.createElement('div'))
    try {
      await act(async () => root.render(createElement(Root)))
      await act(async () => wizard.mock.calls[0][0].onFinish())
      expect(app.getState().onboarding).toBe(false)
      expect(app.getState().cfg).toMatchObject({ imageModelId: 'draw', visionModelId: 'see' })
    } finally { await act(async () => root.unmount()) }
  }, 30000)

  it('fills untouched choices after delayed verification without storing provisional edits', async () => {
    await (await boot()).host.setConfig({ modelId: 'chat', imageModelId: 'draw', visionModelId: 'see' })
    const { host } = await boot(true)
    const app = await startApp()
    expect(app.getState().cfg.modelId).toBe('')
    app.getState().patchConfig({ modelId: '' })
    app.getState().setDefaultModel('visionModelId', 'temporary')
    app.setState(s => ({ desktopConfig: { ...s.desktopConfig!, lastThinkingLevel: 'high' } }))
    await host.authStatus!()
    await vi.waitFor(() => expect(app.getState().cfg.imageModelId).toBe('draw'))
    expect(app.getState().cfg).toMatchObject({ modelId: '', visionModelId: 'temporary' })
    expect(app.getState().desktopConfig?.lastThinkingLevel).toBe('high')
    expect(await (await boot()).host.getConfig()).toMatchObject({ modelId: 'chat', visionModelId: 'see' })
  })

  it('writes only explicit model choices and restores them after a reload', async () => {
    const { host, fetch } = await boot()
    const initial = await host.getConfig()
    expect(initial.modelId).toBe('')
    expect(initial).not.toHaveProperty('imageModelId')
    const write = vi.spyOn(localStorage, 'setItem')
    await host.setConfig({ ...initial, lastThinkingLevel: 'high' })
    expect(write).not.toHaveBeenCalled()
    const updated = await host.setConfig({ ...initial, imageModelId: 'draw', backendUrl: 'https://other.test', token: 'ignored' })
    expect(JSON.parse(JSON.stringify(updated))).toEqual({ ...JSON.parse(JSON.stringify(initial)), imageModelId: 'draw' })
    expect(write).toHaveBeenCalledExactlyOnceWith(key('imageModelId'), JSON.stringify('draw'))
    await host.setConfig({ modelId: 'chat' })
    await host.setConfig({ backgroundModelId: 'helper', visionModelId: 'see' })
    expect(fetch).toHaveBeenCalledOnce()
    const reloaded = (await boot()).host
    expect(await reloaded.getConfig()).toMatchObject({ modelId: 'chat', imageModelId: 'draw', backgroundModelId: 'helper', visionModelId: 'see' })
    await reloaded.setConfig({ modelId: '', imageModelId: '' })
    const { host: following } = await boot()
    expect(await following.getConfig()).toMatchObject({ modelId: '', imageModelId: '', backgroundModelId: 'helper' })
  })

  it('keeps a newer selection when an earlier snapshot contains the implicit default', async () => {
    const { host } = await boot()
    const initial = await host.getConfig()
    await host.setConfig({ modelId: 'picked' })
    await host.setConfig({ ...initial, imageModelId: 'draw' })
    expect(await host.getConfig()).toMatchObject({ modelId: 'picked', imageModelId: 'draw' })
    await host.setConfig({ modelId: '' })
    await host.setConfig({ ...initial, modelId: 'stale' })
    expect(localStorage.getItem(key('modelId'))).toBe(JSON.stringify(''))
    expect(localStorage.getItem(key('imageModelId'))).toBe(JSON.stringify('draw'))
  })

  it('does not acknowledge unsupported fallback and recording settings', async () => {
    const { host } = await boot()
    const write = vi.spyOn(localStorage, 'setItem')
    for (const patch of [{ quotaFallbackModelId: 'other' }, { activityLogEnabled: true }, { activeWindowEnabled: true }]) {
      await expect(host.setConfig(patch)).rejects.toThrow()
    }
    expect(write).not.toHaveBeenCalled()
  })

  it('applies only changes from a snapshot and skips conflicts with newer picks', async () => {
    const { host } = await boot()
    const snapshot = await host.setConfig({ modelId: 'chat', backgroundModelId: 'old', visionModelId: 'see' })
    await host.setConfig({ modelId: '', backgroundModelId: 'new', visionModelId: '' })
    await host.setConfig({ ...snapshot, imageModelId: 'draw', visionModelId: 'stale' })
    expect(await host.getConfig()).toMatchObject({ modelId: '', backgroundModelId: 'new', visionModelId: '', imageModelId: 'draw' })
    await host.setConfig({ modelId: 'picked' })
    await host.setConfig({ mode: 'external', modelId: '' })
    expect((await host.getConfig()).modelId).toBe('')
  })

  it('rejects snapshots from a different account, including copies without provenance', async () => {
    const { host, account } = await boot()
    const first = await host.setConfig({ modelId: 'first', imageModelId: 'draw' })
    await account.adoptToken('session-b')
    await host.setConfig({ modelId: 'second' })
    for (const snapshot of [first, JSON.parse(JSON.stringify(first))]) {
      await host.setConfig({ ...snapshot, visionModelId: 'see' })
      const current = await host.getConfig()
      expect(current.modelId).toBe('second')
      expect(current.imageModelId).toBeUndefined()
      expect(current.visionModelId).toBeUndefined()
    }
  })

  it('keeps independent model writes interleaved by another tab', async () => {
    const first = (await boot()).host
    const second = (await boot()).host
    const write = localStorage.setItem.bind(localStorage)
    let other: Promise<StoredDesktopConfig> | undefined
    vi.spyOn(localStorage, 'setItem').mockImplementationOnce((k, v) => {
      other = second.setConfig({ visionModelId: 'see' })
      write(k, v)
    })
    await first.setConfig({ imageModelId: 'draw' })
    expect(other).toBeDefined()
    await other
    expect(await first.getConfig()).toMatchObject({ imageModelId: 'draw', visionModelId: 'see' })
  })

  it('uses the current verified account and skips storage while its identity is unknown', async () => {
    const { host, account } = await boot()
    await host.setConfig({ modelId: 'first' })
    localStorage.setItem('forsion_token', 'session-b')
    expect((await host.getConfig()).modelId).toBe('')
    await host.setConfig({ modelId: 'unknown' })
    await account.authStatus()
    expect((await host.getConfig()).modelId).toBe('')
    await host.setConfig({ modelId: 'second' })
    expect((await host.getConfig()).modelId).toBe('second')
    await account.adoptToken('renewed-a')
    expect((await host.getConfig()).modelId).toBe('first')
  })

  it('drops edits made before verification if the login changes', async () => {
    const { host } = await boot(true)
    await host.setConfig({ modelId: 'unverified' })
    localStorage.setItem('forsion_token', 'session-b')
    await host.authStatus!()
    expect((await host.getConfig()).modelId).toBe('')
    expect(localStorage.getItem(key('modelId'))).toBeNull()
  })

  it.each(['', '{', 'null', '[]', '{"modelId":12}', '{"backendUrl":"other"}'])('leaves unreadable preferences intact (%s)', async (raw) => {
    const { host } = await boot()
    localStorage.setItem(key('modelId'), raw)
    expect(await host.getConfig()).toMatchObject({ modelId: '', backendUrl: origin + '/api' })
    await host.setConfig({ modelId: 'temporary' })
    expect(localStorage.getItem(key('modelId'))).toBe(raw)
    expect((await host.getConfig()).modelId).toBe('temporary')
  })

  it('does not replace existing choices when reading storage throws', async () => {
    const { host } = await boot()
    await host.setConfig({ modelId: 'saved' })
    const read = localStorage.getItem.bind(localStorage)
    const blocked = vi.spyOn(localStorage, 'getItem').mockImplementation((k) => {
      if (k === key('modelId')) throw new Error('unavailable')
      return read(k)
    })
    await host.setConfig({ modelId: 'temporary' })
    blocked.mockRestore()
    expect(read(key('modelId'))).toBe(JSON.stringify('saved'))
  })

  it('keeps a blocked write on the current page only', async () => {
    const { host } = await boot()
    await host.setConfig({ modelId: 'saved' })
    const write = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('quota') })
    expect((await host.setConfig({ modelId: 'temporary' })).modelId).toBe('temporary')
    expect((await host.getConfig()).modelId).toBe('temporary')
    write.mockRestore()
    await host.setConfig({ imageModelId: 'draw' })
    expect((await host.getConfig()).modelId).toBe('temporary')
    const { host: reloaded } = await boot()
    expect(await reloaded.getConfig()).toMatchObject({ modelId: 'saved', imageModelId: 'draw' })
  })
})
