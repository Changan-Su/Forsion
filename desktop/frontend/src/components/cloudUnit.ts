/**
 * The account's own cloud Unit: opening it for the first time, pausing and resuming it.
 * Which row to draw and where its page is come from the Unit directory (unitRoster); this store only holds
 * what the directory cannot say (allowed but not opened yet, opening, why it failed) and runs the three actions.
 */
import { create } from 'zustand'
import { registerMessages, translate } from '../i18n'

registerMessages({
  'unit.cloud.name': { zh: '我的岛', en: 'My cloud Unit' },
  'unit.cloud.kind': { zh: '云端', en: 'Cloud' },
  'unit.cloud.open': { zh: '开通', en: 'Set up' },
  'unit.cloud.resume': { zh: '恢复', en: 'Resume' },
  'unit.cloud.pause': { zh: '暂停', en: 'Pause' },
  'unit.cloud.pauseHint': { zh: '暂停后它不再运行，东西都留着', en: 'It stops running. Everything on it is kept' },
  'unit.cloud.opening': { zh: '正在开通…', en: 'Setting up…' },
  'unit.cloud.resuming': { zh: '正在恢复…', en: 'Resuming…' },
  'unit.cloud.pausing': { zh: '正在暂停…', en: 'Pausing…' },
  'unit.cloud.paused': { zh: '已暂停', en: 'Paused' },
  'unit.cloud.closed': { zh: '现在不能用', en: 'Not available now' },
  'unit.cloud.opened': { zh: '「我的岛」开好了，在头像面板里点它进去', en: 'Your cloud Unit is ready. Open it from the account panel' },
  'unit.cloud.resumed': { zh: '「我的岛」已恢复', en: 'Your cloud Unit is running again' },
  'unit.cloud.pausedNow': { zh: '「我的岛」已暂停', en: 'Your cloud Unit is paused' },
  'unit.cloud.left': { zh: '「我的岛」已暂停或不能用了，已回到这台电脑', en: 'Your cloud Unit was paused or is no longer available. Back on this computer' },
  'unit.cloud.fail.full': { zh: '现在没有空位，过一会儿再试', en: 'There is no room right now. Try again later' },
  'unit.cloud.fail.no_manager': { zh: '云端还没准备好，过一会儿再试', en: 'The cloud side is not ready yet. Try again later' },
  'unit.cloud.fail.not_invited': { zh: '这个账号现在不能使用云端的岛', en: 'This account cannot use a cloud Unit right now' },
  'unit.cloud.fail.missing': { zh: '云端找不到你的岛，请联系客服', en: 'Your cloud Unit could not be found. Contact support' },
  'unit.cloud.fail.slow': { zh: '还没好，稍后再打开面板看看', en: 'Still not ready. Check the panel again later' },
  'unit.cloud.fail.other': { zh: '没有成功，稍后再试', en: 'That did not work. Try again later' },
})

const STATES = ['none', 'opening', 'running', 'asleep', 'paused', 'stopped', 'missing', 'unknown'] as const
export type CloudUnitState = typeof STATES[number]
export interface CloudUnitStatus {
  eligible: boolean
  state: CloudUnitState
  error: string | null
}
export type CloudUnitPhase = 'opening' | 'resuming' | 'pausing'
export type CloudUnitResult = { ok: true } | { ok: false; reason: string }

/** { eligible, island: null | { state, error } }; null = not that shape (unknown, never "none"). */
export function parseCloudUnitStatus(json: unknown): CloudUnitStatus | null {
  const j = json && typeof json === 'object' ? json as Record<string, unknown> : null
  if (!j || typeof j.eligible !== 'boolean') return null
  if (j.island === null) return { eligible: j.eligible, state: 'none', error: null }
  const i = j.island && typeof j.island === 'object' ? j.island as Record<string, unknown> : null
  if (!i || !(STATES as readonly unknown[]).includes(i.state)) return null
  return { eligible: j.eligible, state: i.state as CloudUnitState, error: typeof i.error === 'string' ? i.error : null }
}

/** `PERSONAL_ISLAND_FULL` → `full`; anything else = null. */
const reasonOf = (json: unknown): string | null => {
  const code = (json as { code?: unknown } | null)?.code
  return typeof code === 'string' ? /^PERSONAL_ISLAND_([A-Z_]+)$/.exec(code)?.[1].toLowerCase() ?? null : null
}
const FAILS = new Set(['full', 'no_manager', 'not_invited', 'missing', 'slow'])
export const cloudUnitFailText = (reason: string): string => translate(`unit.cloud.fail.${FAILS.has(reason) ? reason : 'other'}`)

export const CLOUD_UNIT_POLL_MS = 2_000
/** Setting one up can take minutes; after this the panel stops waiting (the service goes on). */
export const CLOUD_UNIT_DEADLINE_MS = 180_000

interface CloudUnitStore {
  /** null = not read (or not needed: the directory has the row). */
  status: CloudUnitStatus | null
  phase: CloudUnitPhase | null
  refresh: () => Promise<void>
  /** First set-up and resume are the same call; it only answers once the Unit is up, failed, or the wait ran out. */
  start: (phase: 'opening' | 'resuming') => Promise<CloudUnitResult | null>
  pause: () => Promise<CloudUnitResult | null>
  /** Sign-out / account switch: forget everything, including an answer still on its way. */
  clear: () => void
}

let generation = 0
/** +1 on every action and every status written: a read that started before it is out of date. */
let writes = 0
const REQUEST_MS = 30_000
const call = async (method: string, path = '', timeoutMs = REQUEST_MS): Promise<{ status: number; json?: unknown }> =>
  await window.tangu?.cloudFetch?.({ path: `/islands/personal${path}`, method, timeoutMs }).catch(() => null) ?? { status: 0 }

export const cloudUnitControls = (): boolean => !!window.tangu?.cloudFetch

export const useCloudUnit = create<CloudUnitStore>((set, get) => ({
  status: null,
  phase: null,
  refresh: async () => {
    if (get().phase) return // the action in progress reads it itself
    const at = ++writes
    const r = await call('GET')
    const status = r.status === 200 ? parseCloudUnitStatus(r.json) : null
    if (at === writes && status) set({ status }) // a failed read keeps what was known
  },
  start: async (phase) => {
    if (get().phase) return null
    const g = generation
    writes++
    set({ phase })
    const end = (result: CloudUnitResult): CloudUnitResult | null => {
      if (g !== generation) return null
      set({ phase: null })
      return result
    }
    const until = Date.now() + CLOUD_UNIT_DEADLINE_MS
    let r = await call('POST', '/open')
    for (;;) {
      if (g !== generation) return null
      const reason = r.status >= 400 ? reasonOf(r.json) : null
      // 'unavailable' = the service could not read its own state just now: not an answer
      if (reason && reason !== 'unavailable') return end({ ok: false, reason })
      const status = r.status >= 200 && r.status < 300 ? parseCloudUnitStatus(r.json) : null
      if (status) {
        set({ status })
        if (status.state === 'running' || status.state === 'asleep') return end({ ok: true })
        if (status.error) return end({ ok: false, reason: status.error })
        if (status.state === 'none' || status.state === 'paused' || status.state === 'missing') return end({ ok: false, reason: status.state })
      }
      if (Date.now() >= until) return end({ ok: false, reason: 'slow' })
      await new Promise((done) => setTimeout(done, CLOUD_UNIT_POLL_MS))
      if (g !== generation) return null
      r = await call('GET', '', Math.max(1_000, Math.min(REQUEST_MS, until - Date.now())))
    }
  },
  pause: async () => {
    if (get().phase) return null
    const g = generation
    writes++
    set({ phase: 'pausing' })
    const r = await call('POST', '/pause')
    if (g !== generation) return null
    const status = r.status === 200 ? parseCloudUnitStatus(r.json) : null
    set({ phase: null, ...(status ? { status } : {}) })
    // only its own word that it is paused counts; any other reply leaves the row as it was until the next read
    return status?.state === 'paused' ? { ok: true } : { ok: false, reason: reasonOf(r.json) ?? 'other' }
  },
  clear: () => { generation++; writes++; set({ status: null, phase: null }) },
}))
