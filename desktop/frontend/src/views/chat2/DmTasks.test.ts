// @vitest-environment happy-dom
/** 联系人条的状态小字:有后台任务才是按钮,点开列出在做的几件,能停能跳;手机走原生半屏的二级菜单。 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../../i18n.generated'
import { setLocaleGlobal } from '../../i18n'
import { installNativeSheetPresenter, type NativeSheetPayload } from '@lcl/engine'

const api = vi.hoisted(() => ({ stop: vi.fn() }))
vi.mock('../../stores/dmTaskStop', () => ({ stopDmTask: (...a: unknown[]) => api.stop(...a) }))
vi.mock('../../services/backendService', async (orig) => ({ ...(await orig<object>()), listDmTopicTags: async () => [] }))
vi.mock('../../services/engine/targets', async (orig) => ({ ...(await orig<object>()), targetForSession: () => ({ kind: 'local' }) }))

import { DmContactBar } from './DmParts'
import { useApp } from '../../stores/appStore'

let host: HTMLDivElement
let root: Root
const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const dm = { id: 'dm', title: '私聊', updated_at: at(0), created_at: at(60), agent_config: { soloAgentSlug: 'xiaoman' } }
const kid = (id: string, title: string, min: number, run: string) => ({ id, title, parent_session_id: 'dm', updated_at: at(min), created_at: at(min), run_status: run, agent_config: {} })
const setSessions = (...rows: unknown[]) => act(async () => { useApp.setState({ sessions: [dm, ...rows] as never }) })

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  setLocaleGlobal('zh')
  api.stop.mockReset().mockResolvedValue(true)
  useApp.setState({ runningBySession: { a: { runId: 'ra' }, b: { runId: 'rb' } }, unread: new Set(), messagesBySession: {}, connState: 'ok', agentAvatars: {},
    agentDefs: [{ slug: 'xiaoman', name: '小满', description: '' }] } as never)
  await setSessions(kid('a', '准备组会材料', 2, 'running'), kid('b', '整理报销', 5, 'running'))
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => { root.render(createElement(DmContactBar, { sessionId: 'dm', slug: 'xiaoman', running: false, onProfile: () => {} })) })
  await tick()
})
afterEach(async () => {
  await act(async () => { root.unmount() })
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

const status = () => host.querySelector<HTMLElement>('.t2-dm-bar-status')!
const rows = () => [...document.querySelectorAll<HTMLElement>('[data-dm-task]')]
const click = async (el: HTMLElement) => { await act(async () => { el.click() }); await tick() }

describe('联系人条的后台任务浮层', () => {
  it('有任务时是按钮,点开列出每件,再点收起', async () => {
    expect(status().tagName).toBe('BUTTON')
    expect(rows()).toHaveLength(0)
    await click(status())
    expect(rows().map((r) => r.dataset.dmTask)).toEqual(['a', 'b'])
    expect(status().getAttribute('aria-expanded')).toBe('true')
    await click(status())
    expect(rows()).toHaveLength(0)
  })
  it('停下:只停那一件,等结果期间按钮点不了,也不跳走', async () => {
    let done = (_: boolean): void => {}
    api.stop.mockReturnValue(new Promise<boolean>((r) => { done = r }))
    await click(status())
    const btn = rows()[1].querySelector<HTMLButtonElement>('.t2-dm-task-stop')!
    expect(btn.getAttribute('aria-label')).toBe('停下 整理报销')
    await click(btn)
    expect(api.stop.mock.calls).toEqual([['b']])
    expect(btn.disabled).toBe(true)
    await act(async () => { done(false) }); await tick()
    expect(btn.disabled).toBe(false)
    expect(rows()).toHaveLength(2)
  })
  it('任务都结束了:变回普通文字、浮层收起,下一件开始时不自己弹出来', async () => {
    await click(status())
    await act(async () => { useApp.setState({ runningBySession: {} } as never) })
    await setSessions(kid('a', '准备组会材料', 2, 'done')); await tick()
    expect(status().tagName).toBe('SPAN')
    expect(rows()).toHaveLength(0)
    await act(async () => { useApp.setState({ runningBySession: { c: { runId: 'rc' } } } as never) })
    await setSessions(kid('c', '订会议室', 0, 'running')); await tick()
    expect(status().tagName).toBe('BUTTON')
    expect(rows()).toHaveLength(0)
  })
})

describe('手机「话题」抽屉里选中在做的任务', () => {
  const nativeAnswers = (answers: unknown[]) => {
    const seen: NativeSheetPayload[] = []
    const off = installNativeSheetPresenter(async (p) => { seen.push(p); return (answers.shift() ?? null) as never })
    return { seen, off }
  }
  const labels = (p: NativeSheetPayload) => (p.kind === 'menu' ? p.sections.flatMap((s) => s.items).map((i) => i.label) : [])
  it('再弹一层:可以停下', async () => {
    const { seen, off } = nativeAnswers([{ id: 'b' }, { id: 'stop' }])
    try {
      await click(host.querySelector<HTMLElement>('.t2-dm-bar-topics')!); await tick(); await tick()
      expect(seen).toHaveLength(2)
      expect(labels(seen[1])).toHaveLength(2)
      expect(api.stop.mock.calls).toEqual([['b']])
    } finally { off() }
  })
  it('第二层关掉 = 什么也不做', async () => {
    const { off } = nativeAnswers([{ id: 'b' }, null])
    try {
      await click(host.querySelector<HTMLElement>('.t2-dm-bar-topics')!); await tick(); await tick()
      expect(api.stop).not.toHaveBeenCalled()
    } finally { off() }
  })
})
