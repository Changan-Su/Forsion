// @vitest-environment happy-dom
/**
 * 私聊时间行上的话题名(私聊聊天化第二步剩余):手机有原生半屏宿主时,改名 / 挪段走原生菜单 + 原生输入框,
 * 和桌面浮层发同样的请求;宿主没接住才画网页浮层。
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../../i18n.generated'
import { setLocaleGlobal } from '../../i18n'
import { installNativeSheetPresenter, type NativeSheetPayload } from '@lcl/engine'

const api = vi.hoisted(() => ({ rename: vi.fn(), move: vi.fn(), list: vi.fn() }))
vi.mock('../../services/backendService', async (orig) => ({
  ...(await orig<object>()),
  renameDmTopic: (...a: unknown[]) => api.rename(...a),
  moveDmTopic: (...a: unknown[]) => api.move(...a),
  listDmTopicTags: (...a: unknown[]) => api.list(...a),
}))
vi.mock('../../services/engine/targets', async (orig) => ({ ...(await orig<object>()), targetForSession: () => ({ kind: 'local' }) }))

import { DmTimeRow } from './DmParts'
import { useApp } from '../../stores/appStore'
import { refreshDmTags } from './dm'

let host: HTMLDivElement
let root: Root
const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const TAGS = [
  { messageId: 'u1', topic: '报销', manual: false, at: 1 },
  { messageId: 'u2', topic: '组会', manual: false, at: 2 },
]

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  setLocaleGlobal('zh')
  api.rename.mockReset().mockResolvedValue({ ok: true, changed: 2 })
  api.move.mockReset().mockResolvedValue({ ok: true, changed: 1 })
  api.list.mockReset().mockResolvedValue(TAGS)
  await refreshDmTags('s')
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => { root.render(createElement(DmTimeRow, { at: Date.now(), withDay: false, topic: '组会', segment: ['u2', 'a2'], sessionId: 's' })) })
})
afterEach(async () => {
  await act(async () => { root.unmount() })
  host.remove()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

const tap = async () => { await act(async () => { host.querySelector<HTMLButtonElement>('button.t2-dm-time-topic')!.click() }); await tick(); await tick() }
/** 假原生宿主:按顺序回答每一张半屏。 */
const nativeAnswers = (answers: unknown[]) => {
  const seen: NativeSheetPayload[] = []
  const off = installNativeSheetPresenter(async (p) => { seen.push(p); return answers.shift() ?? null })
  return { seen, off }
}

describe('DmTimeRow 在手机上(原生半屏)', () => {
  it('改名:原生菜单 → 原生输入框(带原名)→ 发 rename,不画网页浮层', async () => {
    const { seen, off } = nativeAnswers([{ id: 'rename' }, { text: '组会准备' }])
    try {
      await tap()
      expect(seen.map((p) => p.kind)).toEqual(['menu', 'prompt'])
      const menu = seen[0].kind === 'menu' ? seen[0] : null
      expect(menu!.sections.flatMap((s) => s.items).map((i) => i.label)).toEqual(['改名', '报销', '新话题'])
      expect(seen[1].kind === 'prompt' && seen[1].initial).toBe('组会')
      expect(api.rename).toHaveBeenCalledWith({ kind: 'local' }, 's', '组会', '组会准备')
      expect(document.querySelector('.t2-dm-topic-edit')).toBeNull()
    } finally { off() }
  })
  it('挪段到已有话题:只发 move,带这一段的消息', async () => {
    const { off } = nativeAnswers([{ id: 'move:报销' }])
    try {
      await tap()
      expect(api.move).toHaveBeenCalledWith({ kind: 'local' }, 's', ['u2', 'a2'], '报销')
      expect(api.rename).not.toHaveBeenCalled()
    } finally { off() }
  })
  it('挪到新话题:原生输入框里起名', async () => {
    const { seen, off } = nativeAnswers([{ id: 'new' }, { text: ' 周末安排 ' }])
    try {
      await tap()
      expect(seen[1].kind).toBe('prompt')
      expect(api.move).toHaveBeenCalledWith({ kind: 'local' }, 's', ['u2', 'a2'], '周末安排')
    } finally { off() }
  })
  it('关掉半屏 / 取消输入 = 什么也不发', async () => {
    const { off } = nativeAnswers([{ id: 'rename' }, null])
    try {
      await tap()
      expect(api.rename).not.toHaveBeenCalled()
      expect(api.move).not.toHaveBeenCalled()
    } finally { off() }
  })
  it('原生输入框没接住(桥报错):退回网页浮层,不当成取消', async () => {
    const seen: string[] = []
    const off = installNativeSheetPresenter(async (p) => { seen.push(p.kind); if (p.kind === 'prompt') throw new Error('bridge'); return { id: 'rename' } })
    try {
      await tap()
      expect(seen).toEqual(['menu', 'prompt'])
      expect(api.rename).not.toHaveBeenCalled()
      expect(document.querySelector('.t2-dm-topic-edit')).not.toBeNull()
    } finally { off() }
  })
  it('写失败:提示一句并重拉话题', async () => {
    api.rename.mockRejectedValueOnce(new Error('409'))
    const toast = vi.spyOn(useApp.getState(), 'toast')
    const before = api.list.mock.calls.length
    const { off } = nativeAnswers([{ id: 'rename' }, { text: '组会准备' }])
    try {
      await tap()
      expect(toast).toHaveBeenCalled()
      expect(api.list.mock.calls.length).toBeGreaterThan(before)
    } finally { off(); toast.mockRestore() }
  })
  it('连点两下只起一张半屏', async () => {
    let release: (v: unknown) => void = () => {}
    const seen: string[] = []
    const off = installNativeSheetPresenter((p) => { seen.push(p.kind); return new Promise((r) => { release = r }) })
    try {
      const btn = host.querySelector<HTMLButtonElement>('button.t2-dm-time-topic')!
      await act(async () => { btn.click(); btn.click() })
      await tick()
      expect(seen).toEqual(['menu'])
      await act(async () => { release(null) })
      await tick()
    } finally { off() }
  })
  it('没有原生宿主(桌面):画网页浮层', async () => {
    await tap()
    expect(document.querySelector('.t2-dm-topic-edit')).not.toBeNull()
  })
})
