// @vitest-environment happy-dom
import { batchAsrChoice } from '../../../shared/voiceInputStream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
afterEach(() => vi.unstubAllGlobals())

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
  const key = 'forsion_web_models:account:' + JSON.stringify([origin + '/api', 'a'])

  beforeEach(() => {
    const data = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => { data.set(k, v) },
      removeItem: (k: string) => { data.delete(k) },
    })
  })

  async function boot() {
    vi.resetModules()
    localStorage.setItem('forsion_token', 'session-a')
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ id: 'a', username: 'a' }))
    vi.stubGlobal('location', new URL(origin))
    vi.stubGlobal('fetch', fetch)
    vi.stubGlobal('window', { fetch, addEventListener: vi.fn() })
    const { installWebShim, getWebAccount } = await import('../../../../web/src/webShim')
    expect(await installWebShim()).toBe(true)
    return { host: window.tangu!, account: getWebAccount(), fetch }
  }

  it('writes only explicit model choices and restores them after a reload', async () => {
    const { host, fetch } = await boot()
    const initial = await host.getConfig()
    expect(initial.modelId).toBe('')
    expect(initial).not.toHaveProperty('imageModelId')
    await host.setConfig({ ...initial, lastThinkingLevel: 'high' })
    expect(localStorage.getItem(key)).toBeNull()
    const updated = await host.setConfig({ ...initial, imageModelId: 'draw', backendUrl: 'https://other.test', token: 'ignored' })
    expect(updated).toEqual({ ...initial, imageModelId: 'draw' })
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ imageModelId: 'draw' })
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
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ modelId: 'picked', imageModelId: 'draw' })
    await host.setConfig({ modelId: '' })
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ modelId: '', imageModelId: 'draw' })
  })

  it('uses the current verified account and skips storage while its identity is unknown', async () => {
    const { host, account, fetch } = await boot()
    await host.setConfig({ modelId: 'first' })
    localStorage.setItem('forsion_token', 'session-b')
    expect((await host.getConfig()).modelId).toBe('')
    await host.setConfig({ modelId: 'unknown' })
    fetch.mockResolvedValueOnce(Response.json({ id: 'b', username: 'b' }))
    await account.authStatus()
    expect((await host.getConfig()).modelId).toBe('')
    await host.setConfig({ modelId: 'second' })
    expect((await host.getConfig()).modelId).toBe('second')
    await account.adoptToken('renewed-a')
    expect((await host.getConfig()).modelId).toBe('first')
  })

  it.each(['', '{', 'null', '[]', '{"modelId":12}', '{"backendUrl":"other"}'])('leaves unreadable preferences intact (%s)', async (raw) => {
    const { host } = await boot()
    localStorage.setItem(key, raw)
    expect(await host.getConfig()).toMatchObject({ modelId: '', backendUrl: origin + '/api' })
    await host.setConfig({ imageModelId: 'draw' })
    expect(localStorage.getItem(key)).toBe(raw)
  })

  it('does not replace existing choices when reading storage throws', async () => {
    const { host } = await boot()
    await host.setConfig({ modelId: 'saved' })
    const read = localStorage.getItem.bind(localStorage)
    const blocked = vi.spyOn(localStorage, 'getItem').mockImplementation((k) => {
      if (k === key) throw new Error('unavailable')
      return read(k)
    })
    await host.setConfig({ imageModelId: 'draw' })
    blocked.mockRestore()
    expect(JSON.parse(read(key)!)).toEqual({ modelId: 'saved' })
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
