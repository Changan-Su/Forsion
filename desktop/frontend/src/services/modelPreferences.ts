import type { ModelsResponse, StoredDesktopConfig } from '../types'

const path = '/settings/model-preferences'

/** Never serialize the source config, direct model IDs, provider names or translation plugin IDs. */
export function modelPreferences(c: StoredDesktopConfig, m: ModelsResponse, plugin: boolean) {
  const hosted = new Set([
    ...m.models.filter(x => x.source === 'forsion'), ...(m.ttsModels ?? []), ...(m.translateModels ?? []),
    ...(m.fimModels ?? []), ...(m.realtimeModel ? [m.realtimeModel] : []),
  ].map(x => x.id))
  const choice = (id?: string, fallback?: string | null, empty = 'automatic') => {
    if (id) return hosted.has(id) ? { mode: 'fixed', modelId: id } : { mode: 'other' }
    return fallback && hosted.has(fallback) ? { mode: 'follow', modelId: fallback } : { mode: empty }
  }
  return {
    chat: choice(c.modelId, m.defaultModelId),
    background: choice(c.backgroundModelId, m.backgroundModelId),
    fallback: choice(c.quotaFallbackModelId, null, 'off'),
    image: choice(c.imageModelId, m.imageModelId),
    vision: choice(c.visionModelId, m.visionModelId),
    asr: c.asrBackend === 'local' ? { mode: 'local' } : choice(c.asrModelId, m.asrModelId),
    tts: choice(c.ttsModelId, c.ttsModelUnset ? m.ttsModelId : null, 'off'),
    call: choice(c.realtimeModelId, c.realtimeModelUnset ? m.realtimeModel?.id : null, c.realtimeModelUnset ? 'automatic' : 'off'),
    translate: plugin ? { mode: 'plugin' } : choice(c.translateModelId),
    fim: choice(c.fimModelId),
  }
}

export type Sharing = { enabled: boolean; generation: string | null }

export async function sharingRequest(account: string, method: 'GET' | 'PUT' | 'DELETE', body?: unknown, version?: string): Promise<Sharing> {
  if (!account) throw new Error('account_required')
  const url = version ? path + '?generation=' + encodeURIComponent(version) : path
  const r = await window.tangu?.cloudFetch?.({ path: url, method, expectAccountId: account, body })
  const generation = r?.json?.generation
  const enabled = r?.json?.enabled
  if (!r?.accountChecked || r.status !== 200 || typeof enabled !== 'boolean' ||
      !((!enabled && generation === null) || (typeof generation === 'string' && generation.length === 36))) throw new Error('sharing_unavailable')
  return { generation, enabled }
}

// Only a successful, account-checked status read can enable automatic updates.
// Every write also checks the sharing generation so withdrawal wins over delayed requests.
export async function refreshModelPreferences(account: string, models: ModelsResponse, plugin: boolean) {
  if (!account || models.forsion?.status !== 'ok') return
  const { generation, enabled } = await sharingRequest(account, 'GET')
  if (!enabled || !generation) return
  const config = await window.tangu?.getConfig()
  if (!config || config.forsionSyncAccountId !== account) return
  await sharingRequest(account, 'PUT', { generation, choices: modelPreferences(config, models, plugin) })
}
