// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'
import { createFilesApi } from './filesCtx'

const bridge = { stat: vi.fn(), thumbnail: vi.fn(), startDrag: vi.fn(async () => ({ started: 1, missing: [] as string[] })) }
beforeEach(() => {
  ;(window as unknown as { tangu: unknown }).tangu = { getPathForFile: () => '/x', pluginFiles: bridge }
  vi.clearAllMocks()
})

it('hands over the paths of a drag and nothing else the plugin put in', async () => {
  expect(await createFilesApi(() => true)!.startDrag({ paths: ['/a'], icon: 'type' } as never)).toEqual({ started: 1, missing: [] })
  expect(bridge.startDrag).toHaveBeenCalledWith({ paths: ['/a'] })
})
it('a disabled plugin drags nothing', async () => {
  await expect(createFilesApi(() => false)!.startDrag({ paths: ['/a'] })).rejects.toThrow('plugin disabled')
  expect(bridge.startDrag).not.toHaveBeenCalled()
})
