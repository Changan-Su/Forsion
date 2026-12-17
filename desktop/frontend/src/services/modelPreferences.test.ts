// @vitest-environment happy-dom
import { batchAsrChoice } from '../../../shared/voiceInputStream'
import { afterEach, expect, it, vi } from 'vitest'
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
