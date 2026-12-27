import { beforeEach, expect, it, vi } from 'vitest'
import { editChatImages } from './fromChat'

const state = vi.hoisted(() => ({
  ready: true,
  enabled: true,
  boards: {} as Record<string, { id: string; collected: string[] }>,
  refresh: vi.fn(),
  open: vi.fn(),
  create: vi.fn(() => 'board'),
  update: vi.fn(),
  toast: vi.fn(),
  navigate: vi.fn(),
}))
vi.mock('@lcl/engine', () => ({ WINDOW_SPACE_ID: null, getView: () => true, useSpaceStore: { getState: () => ({ activeSpaceId: 'tangu' }) } }))
vi.mock('../../spaceLanding', () => ({ imageInTangu: () => state.enabled }))
vi.mock('../../stores/appStore', () => ({ useApp: { getState: () => state } }))
vi.mock('../../stores/imageStudioStore', () => ({ useImageStudio: { getState: () => state } }))
vi.mock('../../i18n', () => ({ translate: (key: string) => key }))
vi.mock('./model', () => ({ imageBox: () => ({}) }))
vi.mock('./files', () => ({ makeImage: async (_: Blob, name: string) => ({ id: name }) }))
vi.mock('../tanguPageNav', () => ({ openTanguPage: state.navigate }))

const inputs = ['a', 'b'].map((name) => ({ name, src: 'data:image/png,' + name }))
beforeEach(() => {
  vi.clearAllMocks()
  state.boards = {}
  state.enabled = state.ready = true
  state.refresh.mockImplementation(async () => state.ready)
  state.update.mockImplementation((id, edit) => {
    state.boards[id] = edit({ id })
  })
})

it('opens one editable board for a whole group and reuses it on the next click', async () => {
  expect(await editChatImages('one', inputs)).toBe(true)
  expect(state.boards.board).toMatchObject({ order: ['a', 'b'] })
  expect(await editChatImages('one', inputs)).toBe(true)
  expect(state.create).toHaveBeenCalledTimes(1)
  expect(state.navigate).toHaveBeenCalledTimes(2)
  await editChatImages('two', inputs)
  expect(state.create).toHaveBeenCalledTimes(2)
})
it('does not write on disabled plugins, unavailable storage or nonlocal URLs', async () => {
  state.enabled = false
  expect(await editChatImages('one', inputs)).toBe(false)
  expect(state.refresh).not.toHaveBeenCalled()
  state.enabled = true
  state.ready = false
  expect(await editChatImages('one', inputs)).toBe(false)
  state.ready = true
  expect(await editChatImages('one', [...inputs, { name: 'bad', src: 'https://example.com' }])).toBe(false)
  expect(state.create).not.toHaveBeenCalled()
  expect(state.navigate).not.toHaveBeenCalled()
})

it('only collects after an explicit action on an active canvas and preserves its layout', async () => {
  const { saveChatCanvas } = await import('./fromChat')
  const layer = { id: 'first', name: 'photo', blob: new Blob(['photo']), width: 40, height: 40, x: 20, y: 16, w: 120, h: 120, rotation: 90, brightness: 80 } as import('./model').StudioImage
  expect(await saveChatCanvas('A', [layer], () => false)).toBe(false)
  expect(state.create).not.toHaveBeenCalled()
  expect(await saveChatCanvas('A', [layer], () => true)).toBe(true)
  expect(state.boards.board).toMatchObject({ images: [layer] })
  await saveChatCanvas('A', [layer], () => true)
  expect(state.create).toHaveBeenCalledTimes(1)
  await saveChatCanvas('A', [{ ...layer, brightness: 90 }], () => true)
  expect(state.create).toHaveBeenCalledTimes(2)
})
