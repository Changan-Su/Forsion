/** 私聊里停后台任务:这个窗口没连着它的运行时,得先问引擎再停;停不下来要说出来,不能装成停了。 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ list: vi.fn(), abort: vi.fn() }))
vi.mock('../../services/agentRunService', async (orig) => ({
  ...(await orig<object>()),
  listActiveRuns: (...a: unknown[]) => api.list(...a),
  abortRunAndWait: (...a: unknown[]) => api.abort(...a),
}))
vi.mock('../../services/engine/targets', async (orig) => ({ ...(await orig<object>()), targetForSession: () => ({ ref: { kind: 'home' } }) }))

import '../../i18n.generated'
import '../../tangu/store/tanguSlice'
import { setLocaleGlobal } from '../../i18n'
import { useApp } from '../../stores/appStore'
import { stopDmTask } from './dmTaskStop'

const stop = vi.fn()
const toast = vi.fn()
const refreshSessions = vi.fn()
beforeEach(() => {
  setLocaleGlobal('zh')
  api.list.mockReset().mockResolvedValue([])
  api.abort.mockReset().mockResolvedValue(undefined)
  stop.mockReset().mockResolvedValue(true)
  toast.mockReset()
  refreshSessions.mockReset().mockResolvedValue(undefined)
  useApp.setState({ runningBySession: {}, cfg: { baseUrl: 'x' } as never, stop, toast, refreshSessions } as never)
})

describe('stopDmTask', () => {
  it('这个窗口连着它的运行:走现成的 stop', async () => {
    useApp.setState({ runningBySession: { k: { runId: 'r' } } } as never)
    expect(await stopDmTask('k')).toBe(true)
    expect(stop).toHaveBeenCalledWith('k')
    expect(api.list).not.toHaveBeenCalled()
  })
  it('没连着:问引擎有哪几轮,只停还没结束的,停完刷新列表', async () => {
    api.list.mockResolvedValueOnce([{ id: 'r1', status: 'running' }, { id: 'r0', status: 'done' }, { id: 'r2', status: 'queued' }])
    expect(await stopDmTask('k')).toBe(true)
    expect(api.abort.mock.calls.map((c) => [c[1], c[2]])).toEqual([['r1', 'k'], ['r2', 'k']])
    expect(refreshSessions).toHaveBeenCalled()
  })
  it('停的时候又冒出一轮:一并停掉', async () => {
    api.list.mockResolvedValueOnce([{ id: 'r1', status: 'running' }]).mockResolvedValueOnce([{ id: 'r2', status: 'running' }])
    expect(await stopDmTask('k')).toBe(true)
    expect(api.abort.mock.calls.map((c) => c[1])).toEqual(['r1', 'r2'])
  })
  it('停成了但刷新列表失败:仍算停下', async () => {
    api.list.mockResolvedValueOnce([{ id: 'r1', status: 'running' }])
    refreshSessions.mockRejectedValue(new Error('offline'))
    expect(await stopDmTask('k')).toBe(true)
    expect(toast).not.toHaveBeenCalled()
  })
  it('没能确认停下:返回 false 并提示原因', async () => {
    api.list.mockResolvedValue([{ id: 'r1', status: 'running' }])
    api.abort.mockRejectedValue(new Error('还没确认停下'))
    expect(await stopDmTask('k')).toBe(false)
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('还没确认停下'), true)
  })
  it('引擎问不到(断网):也算没停成', async () => {
    api.list.mockRejectedValue(new Error('offline'))
    expect(await stopDmTask('k')).toBe(false)
    expect(api.abort).not.toHaveBeenCalled()
  })
})
