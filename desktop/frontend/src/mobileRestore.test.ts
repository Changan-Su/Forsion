// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const env = vi.hoisted(() => ({
  space: 'tangu', windowId: '', restored: true, fill: vi.fn(), toggle: vi.fn(),
  save: () => {}, late: () => {}, select: vi.fn(), ready: true, draft: 'new text',
}))
vi.mock('@lcl/engine', () => ({
  WINDOW_SPACE_ID: env.windowId, listFirstNow: () => true,
  useSpaceStore: { getState: () => ({ activeSpaceId: env.space }) },
  useWorkspace: { getState: () => ({ leftVisible: true, toggleSidebar: env.toggle }), subscribe: vi.fn() },
}))
vi.mock('@/spaces', () => ({ launchRestored: () => env.restored }))
vi.mock('@/stores/appStore', () => ({ useApp: {
  getState: () => ({ activeId: 'other', sessions: env.ready ? [{ id: 'chat' }] : [], setActiveId: env.select }),
  subscribe: (fn: () => void) => { env.late = fn; return () => {} },
} }))
vi.mock('@/amadeus/plugins/tanguSeam', () => ({
  readTanguDrafts: () => ({ fill: env.fill, read: () => ({ chat: { text: env.draft, pastes: ['paste'] } }),
    subscribe: (save: () => void) => { env.save = save } }),
}))

const base = 'forsion_restore_v1'
const key = base + ':account:A'
const raw = JSON.stringify({ activeId: 'chat', drafts: { chat: 'private' }, onMain: true })
async function boot(account = 'A') {
  vi.resetModules()
  const scope = await import('@lcl/engine/contentStorageScope')
  scope.setContentStorageScope(account)
  const snapshot = await import('../../../mobile/src/restoreSnapshot')
  snapshot.installRestoreSnapshot()
  return snapshot.finishRestoreLanding
}
beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  Object.assign(window, { tangu: { mobile: true } })
  env.save = () => {}
  env.ready = true
  env.restored = true
  env.space = 'tangu'
  localStorage.clear()
  localStorage.setItem(key, raw)
})
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks() })

it('never adopts unowned or other-account drafts and keeps pending writes in the original scope', async () => {
  localStorage.setItem(base, raw)
  await boot('B')
  expect(env.fill).not.toHaveBeenCalled()
  env.save()
  const finish = await boot()
  vi.advanceTimersByTime(1100)
  expect(localStorage.getItem(key)).toBe(raw)
  expect(localStorage.getItem(base)).toBe(raw)
  expect(JSON.parse(localStorage.getItem(base + ':account:B')!).pastes.chat).toEqual(['paste'])
  expect(env.fill).toHaveBeenCalledWith('chat', { text: 'private', pastes: [] })
  finish()
  finish()
  expect(env.toggle).toHaveBeenCalledTimes(1)
})
it.each(['none', 'dock', 'space'])('late session response after %s', async action => {
  env.ready = false
  await boot()
  if (action === 'dock') window.dispatchEvent(new Event('forsion:chrome-interaction'))
  if (action === 'space') env.space = 'other'
  env.ready = true
  env.late()
  expect(env.select).toHaveBeenCalledTimes(action === 'none' ? 1 : 0)
})
it.each(['pointerdown', 'keydown', 'space', 'cold'])('honors takeover or a new launch: %s', async mode => {
  env.restored = mode !== 'cold'
  const finish = await boot()
  if (mode === 'space') env.space = 'other'
  else window.dispatchEvent(new Event(mode))
  finish()
  expect(env.toggle).not.toHaveBeenCalled()
  if (mode === 'cold') expect(env.fill).not.toHaveBeenCalled()
})
it.each(['{', '{"activeId":null,"drafts":{"x":4}}'])('preserves unreadable data: %s', async value => {
  localStorage.setItem(key, value)
  await boot()
  env.save()
  vi.advanceTimersByTime(1100)
  expect(localStorage.getItem(key)).toBe(value)
  expect(env.fill).not.toHaveBeenCalled()
})
