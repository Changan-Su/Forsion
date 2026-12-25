// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { useApp } from './appStore'
import { announcePluginRuntimeChanged } from '../pluginRuntimeCheck'
import type { EnginePluginMode } from '../views/chatModes'

const list = vi.hoisted(() => vi.fn())
vi.mock('../services/backendService', async (original) => ({
  ...await original<typeof import('../services/backendService')>(),
  listPluginModes: list,
}))

it('停用和重新启用都刷新当前会话的模式列表,晚到的停用前结果不能复活入口', async () => {
  let peer!: (action: string, payload: string) => void
  vi.stubGlobal('tangu', { onMainAction: (cb: typeof peer) => { peer = cb; return () => {} } })
  try {
    await import('../tangu/store/standalone')
    const study = { id: 'plugin:study/study' } as EnginePluginMode
    useApp.setState({ pluginModes: [study] })
    let resolve!: (modes: EnginePluginMode[]) => void
    list.mockReturnValueOnce(new Promise<EnginePluginMode[]>(r => { resolve = r }))
    const old = useApp.getState().refreshPluginModes()
    list.mockResolvedValueOnce([])
    announcePluginRuntimeChanged()
    await vi.waitFor(() => expect(useApp.getState().pluginModes).toEqual([]))
    resolve([study])
    await old
    expect(useApp.getState().pluginModes).toEqual([])

    peer('extensions-changed', 'bad json')
    peer('extensions-changed', JSON.stringify({ type: 'theme' }))
    expect(list).toHaveBeenCalledTimes(2)
    list.mockResolvedValueOnce([study])
    peer('extensions-changed', JSON.stringify({ type: 'plugin-runtime', ids: [] }))
    await vi.waitFor(() => expect(useApp.getState().pluginModes).toEqual([study]))
  } finally {
    vi.unstubAllGlobals()
  }
})
