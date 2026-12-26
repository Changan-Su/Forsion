import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BackendManager, HEALTH_TIMEOUT_MS } from './backendManager'

const children: EventEmitter[] = []
const probe = vi.fn()
vi.mock('electron', () => ({ app: { isPackaged: false, getVersion: () => '1', getPath: () => 'Work' } }))
vi.mock('./forsionHome', () => ({
  forsionHomeDir: () => 'Work', tanguDataDir: () => 'Work', defaultWorkspaceDir: () => 'Notes', isDevMode: () => false,
}))
vi.mock('./forsionAuth', () => ({ loadTanguCreds: () => ({}) }))
vi.mock('./clipExtension', () => ({ clipSourceDir: () => 'Work' }))
vi.mock('./amadeus/settings', () => ({ amadeusConfigPath: () => 'Work' }))
vi.mock('./localUnits', () => ({ FOLDER_UNIT_PATH_ENV: 'FOLDER_UNIT_PATH' }))
vi.mock('./hostRole', () => ({ accountSyncAllowed: () => false, isFolderUnit: () => false }))
vi.mock('node:net', () => ({ createServer: () => ({
  listen: (_port: number, _host: string, ready: () => void) => ready(),
  address: () => ({ port: 8000 }), on() {}, close: (done: () => void) => done(),
}) }))
vi.mock('node:child_process', () => ({ spawn: () => {
  const child = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null })
  children.push(child)
  return child
} }))

beforeEach(() => {
  children.length = 0
  vi.useFakeTimers()
  vi.spyOn(BackendManager, 'resolveEntry').mockReturnValue('engine')
  vi.spyOn(BackendManager, 'resolveLaunch').mockReturnValue(['engine'])
  vi.stubGlobal('fetch', probe.mockReset().mockImplementation(async () => new Response('{}')))
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('健康检查之后连续退出只重启三次，收到就绪也保留失败次数', async () => {
  const manager = new BackendManager()
  await manager.start({ sandbox: 'none', cloudUrl: '' })
  for (let i = 0; i < 4; i++) {
    expect(manager.getStatus().state).toBe('ready')
    children[i].emit('exit', 0, null)
    await vi.advanceTimersByTimeAsync(5000)
  }
  expect(manager.getStatus().state).toBe('crashed')
  expect(children).toHaveLength(4)
  expect(probe).toHaveBeenCalledTimes(4)
})

it('进程已启动但始终无法回答健康检查时仍按原期限尝试三次', async () => {
  const manager = new BackendManager()
  probe.mockImplementation(async () => {
    vi.setSystemTime(Date.now() + HEALTH_TIMEOUT_MS)
    throw new Error('No response')
  })
  const starting = manager.start({ sandbox: 'none', cloudUrl: '' })
  await vi.advanceTimersByTimeAsync(1500)
  await starting
  expect(manager.getStatus().state).toBe('crashed')
  expect(children).toHaveLength(3)
  expect(probe).toHaveBeenCalledTimes(3)
})

it('稳定运行后再意外退出有新的重启额度，停止会作废已排的重启', async () => {
  const manager = new BackendManager()
  await manager.start({ sandbox: 'none', cloudUrl: '' })
  for (let i = 0; i < 3; i++) {
    children[i].emit('exit', 1, null)
    await vi.advanceTimersByTimeAsync(5000)
  }
  await vi.advanceTimersByTimeAsync(HEALTH_TIMEOUT_MS)
  children[3].emit('exit', 1, null)
  await vi.advanceTimersByTimeAsync(1000)
  expect(children).toHaveLength(5)
  children[4].emit('exit', 1, null)
  await manager.stop()
  await vi.advanceTimersByTimeAsync(5000)
  expect(children).toHaveLength(5)
  expect(manager.getStatus().state).toBe('stopped')
})
