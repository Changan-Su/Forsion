// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HostLocaleProvider, setLocaleGlobal } from '../../i18n'
import { listVideoModels, quoteVideoParams } from '../../services/backendService'
import { useApp } from '../../stores/appStore'
import { kindOf, verbatimOf } from './composerMake'
import { MakeRow, useComposerMake, type ComposerMakeState } from './MakeRow'

vi.mock('../../services/backendService', () => ({ listVideoModels: vi.fn(), quoteVideoParams: vi.fn() }))
vi.mock('../../services/engine/targets', () => ({ targetForSession: () => ({ ref: 'home' }), targetKeyOf: () => 'home' }))
vi.mock('../../stores/appStore', async () => {
  const { create } = await import('zustand')
  return { useApp: create(() => ({ cfg: {}, configBySession: {}, messagesBySession: {}, modelsResp: null })) }
})
vi.mock('./videoTickets', () => ({ useSessionVideos: () => ({}) }))
vi.mock('@lcl/components', () => ({ mountHostReact: vi.fn(), useUserPress: vi.fn() }))
vi.mock('./VideoCards', () => ({ Chip: () => null, clips: String, seconds: String, sharpness: String }))
vi.mock('../../components/AttachmentTile', () => ({ isLeaving: () => false }))

const empty = { models: [], defaultModelId: null }
const available: Awaited<ReturnType<typeof listVideoModels>> = {
  defaultModelId: 'own', models: [{ id: 'own', name: 'Own', provider: 'own', capabilities: {
    duration: { min: 4, max: 10, default: 5 }, ratios: ['16:9'], defaultRatio: '16:9',
    resolutions: ['720p'], defaultResolution: '720p', maxCount: 1, firstFrame: true, lastFrame: false, audio: true,
  } }],
}
const reloadModels = async (picture = false) => {
  await act(async () => useApp.setState({ modelsResp: {
    models: picture ? [{ id: 'img', name: 'Image', provider: 'own', modelType: 'image_gen', source: 'direct' }] : [],
    directProviders: [], defaultModelId: null,
  } }))
}
const list = vi.mocked(listVideoModels)
let host: HTMLElement, root: Root, state: ComposerMakeState
const toggle = () => host.querySelector<HTMLButtonElement>('[data-make-verbatim]')!
const note = () => host.querySelector('[data-make-note]')?.textContent
function Composer({ id, video }: { id: string; video: boolean }) {
  state = useComposerMake(id, video ? ['picture', 'video'] : ['picture'], 'plugin:forsion-media/media', [])!
  return <MakeRow {...state.row} off={false} perched={false} />
}
const show = async (id = 'one', video = true) => {
  await act(async () => root.render(<HostLocaleProvider><Composer id={id} video={video} /></HostLocaleProvider>))
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  useApp.setState({ activeId: null, modelsResp: null })
  list.mockReset()
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  kindOf.clear()
  verbatimOf.clear()
  setLocaleGlobal('zh')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('switches between ordinary sessions without a second pass through the composer', async () => {
  let renders = 0
  function Chat() {
    useComposerMake(useApp(s => s.activeId), undefined, 'task', [])
    renders++
    return null
  }
  useApp.setState({ activeId: 'a' })
  await act(async () => root.render(<Chat />))
  renders = 0
  await act(async () => useApp.setState({ activeId: 'b' }))
  expect(renders).toBe(1)
  expect(list).not.toHaveBeenCalled()
})

it('clears the video catalog across an image-only session before fetching it again', async () => {
  let finish!: (catalog: typeof empty) => void
  list.mockResolvedValueOnce(available).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await show()
  expect(state.row.catalog).toBe(available)
  await show('two', false)
  expect(state.row.catalog).toBeUndefined()
  await show()
  expect(list).toHaveBeenCalledTimes(2)
  expect(state.row.catalog).toBeUndefined()
  await act(async () => finish(empty))
  expect(state.row.catalog).toBe(empty)
})

it('图片页也读取视频目录，空目录下不能直接建单，有绘图模型才提示可以画图', async () => {
  list.mockResolvedValue(empty)
  verbatimOf.set('one', true)
  await show()
  expect(list).toHaveBeenCalledOnce()
  expect(verbatimOf.get('one')).toBeUndefined()
  expect(note()).toBeUndefined()
  act(() => host.querySelector<HTMLButtonElement>('[data-make-kind="video"]')!.click())
  expect(state.verbatim).toBe(false)
  expect(toggle().disabled).toBe(true)
  expect(toggle().getAttribute('aria-checked')).toBe('false')
  expect(note()).toContain('设置 → 模型 → 模型与服务 → 添加服务商')
  expect(note()).not.toContain('图片照常能画')
  await expect(state.createCard('the sea', [])).rejects.toThrow('添加服务商')
  await reloadModels()
  expect(note()).not.toContain('图片照常能画')
  act(() => setLocaleGlobal('en'))
  expect(note()).toContain('Settings → Models → Models & services → Add provider')
  expect(note()).toContain('API key')
  expect(note()).not.toContain('still draw')
  await reloadModels(true)
  expect(note()).toContain('still draw')
  act(() => setLocaleGlobal('zh'))
  expect(note()).toContain('图片照常能画')
  expect(quoteVideoParams).not.toHaveBeenCalled()
})

it('只有图片时不读视频目录，读失败不沿用上次的空目录', async () => {
  await show('one', false)
  expect(list).not.toHaveBeenCalled()
  list.mockResolvedValueOnce(empty).mockRejectedValueOnce(new Error('offline'))
  act(() => kindOf.set('one', 'video'))
  await show()
  expect(toggle().disabled).toBe(true)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  await reloadModels()
  expect(note()).toBeUndefined()
  expect(toggle().disabled).toBe(false)
})

it('添加视频 Key 后，模型目录一刷新就撤掉提示', async () => {
  list.mockResolvedValueOnce(empty).mockResolvedValueOnce(available)
  kindOf.set('one', 'video')
  await show()
  expect(note()).toContain('添加服务商')
  await reloadModels()
  expect(list).toHaveBeenCalledTimes(2)
  expect(note()).toBeUndefined()
  expect(state.make.video?.model).toBe('own')
  expect(toggle().disabled).toBe(false)
})

it('视频目录变空只清掉本对话的「描述照原文」，恢复后不自动打开', async () => {
  list.mockResolvedValueOnce(available).mockResolvedValueOnce(empty).mockResolvedValueOnce(available)
  kindOf.set('one', 'video')
  verbatimOf.set('two', true)
  await show()
  act(() => toggle().click())
  expect(state.verbatim).toBe(true)
  await reloadModels()
  expect(toggle().disabled).toBe(true)
  expect(verbatimOf.get('one')).toBeUndefined()
  expect(verbatimOf.get('two')).toBe(true)
  await reloadModels()
  expect(toggle().disabled).toBe(false)
  expect(toggle().getAttribute('aria-checked')).toBe('false')
  expect(state.verbatim).toBe(false)
})

it('切换会话后迟到的空目录无效', async () => {
  let finish!: (catalog: typeof empty) => void
  list.mockReturnValueOnce(new Promise(resolve => { finish = resolve })).mockResolvedValueOnce(available)
  await show()
  kindOf.set('two', 'video')
  await show('two')
  act(() => toggle().click())
  await act(async () => finish(empty))
  expect(state.make.video?.model).toBe('own')
  expect(toggle().disabled).toBe(false)
  expect(state.verbatim).toBe(true)
})
