// @vitest-environment happy-dom
// 「我」画像更新卡:共识那份的「查看说明」就地展开当前说明(只读,不写盘、不跳页);再点收起;
// ⌘ / Ctrl 点和「修改」照旧去 Agents 的「我」页;Agent / 项目那两份照旧开右栏详情。
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const s = vi.hoisted(() => ({
  openHuman: vi.fn(),
  details: vi.fn(),
  writes: vi.fn(),
  content: '# 协作说明\n\n回复先给结论。',
  fail: false,
}))
vi.mock('../views/agentProfileNav', () => ({ openHumanProfile: s.openHuman }))
vi.mock('../stores/detailsSubject', () => ({ showDetails: s.details }))
vi.mock('../stores/appStore', () => {
  const getState = () => ({ agentDefs: [{ slug: 'xyra', name: 'Xyra' }], sessions: [], archivedSessions: [] })
  return { useApp: Object.assign((select: (x: unknown) => unknown) => select(getState()), { getState }) }
})
vi.mock('../services/engine/targets', () => ({ targetForSession: () => ({ key: 'local', base: '' }) }))
vi.mock('./Markdown', () => ({ Markdown: ({ content }: { content: string }) => <div data-md>{content}</div> }))
vi.mock('../services/humanCollaboration', async (orig) => {
  const real = await orig<typeof import('../services/humanCollaboration')>()
  return {
    ...real,
    getHumanDocument: async (_e: unknown, target: { kind: string }) => { if (s.fail) throw new Error('offline'); return {
      scope: target.kind === 'human' ? { kind: 'human', file: 'HUMAN.md' } : { kind: 'agent', slug: 'xyra' },
      path: '/x/HUMAN.md', content: s.content, version: 'v2', exists: true, updatedAt: null, maxLength: 4000,
      history: [{ id: 'c1', canUndo: true }],
    } },
    undoHumanChange: s.writes,
    saveHumanDocument: s.writes,
  }
})
const { HumanUpdateCard } = await import('./HumanUpdateCard')

const change = (scope: unknown) => ({
  id: '11111111-1111-1111-1111-111111111111', scope, summary: '回复先给结论', evidence: '你说过太啰嗦', at: '2026-12-19T00:00:00Z',
  actor: 'agent' as const, beforeVersion: 'a'.repeat(64), afterVersion: 'b'.repeat(64),
}) as never
let root: Root, host: HTMLElement
beforeEach(() => { s.fail = false; host = document.createElement('div'); document.body.append(host); root = createRoot(host); vi.clearAllMocks() })
afterEach(() => { act(() => root.unmount()); host.remove() })
const render = async (scope: unknown) => {
  await act(async () => { root.render(<HumanUpdateCard changes={[change(scope)]} cfg={{ token: 't' } as never} sessionId="s1" agentName="Xyra" />) })
  await act(async () => { await Promise.resolve() })
}
const viewButton = () => host.querySelector<HTMLButtonElement>('[data-human-view]')!
const click = async (el: HTMLElement, init: MouseEventInit = {}) => { await act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true, ...init })) }) }

describe('HumanUpdateCard 就地查看', () => {
  it('共识那份:普通点就地展开当前说明,不跳页、不写盘;再点收起', async () => {
    await render({ kind: 'human', file: 'HUMAN.md' })
    expect(viewButton().getAttribute('aria-expanded')).toBe('false')
    await click(viewButton())
    const peek = host.querySelector('[data-human-peek]')
    expect(peek?.textContent).toContain('回复先给结论。')
    expect(viewButton().getAttribute('aria-expanded')).toBe('true')
    expect(s.openHuman).not.toHaveBeenCalled()
    expect(s.writes).not.toHaveBeenCalled()
    await click(viewButton())
    expect(host.querySelector('[data-human-peek]')).toBeNull()
  })
  it('共识那份:⌘ / Ctrl 点和「修改」照旧去「我」页', async () => {
    await render({ kind: 'human', file: 'HUMAN.md' })
    await click(viewButton(), { metaKey: true })
    await click(viewButton(), { ctrlKey: true })
    expect(s.openHuman).toHaveBeenCalledTimes(2)
    expect(s.openHuman.mock.calls[0][0]).toMatchObject({ edit: false })
    expect(host.querySelector('[data-human-peek]')).toBeNull()
    const revise = [...host.querySelectorAll('button')].find(b => b.textContent === '修改')!
    await click(revise)
    expect(s.openHuman).toHaveBeenLastCalledWith(expect.objectContaining({ edit: true }))
  })
  it('读不到说明:展开处说读不到,不一直转圈;恢复后收起再点一次重读', async () => {
    s.fail = true
    await render({ kind: 'human', file: 'HUMAN.md' })
    await click(viewButton())
    await act(async () => { await Promise.resolve() })
    expect(host.querySelector('[data-human-peek] [role="alert"]')?.textContent).toContain('暂时读不到')
    s.fail = false
    await click(viewButton())
    await click(viewButton())
    await act(async () => { await Promise.resolve() })
    expect(host.querySelector('[data-human-peek]')?.textContent).toContain('回复先给结论。')
  })
  it('Agent 那份照旧开右栏详情,不就地展开', async () => {
    await render({ kind: 'agent', slug: 'xyra' })
    expect(viewButton().hasAttribute('aria-expanded')).toBe(false)
    await click(viewButton())
    expect(s.details).toHaveBeenCalledWith(expect.objectContaining({ kind: 'agent', slug: 'xyra' }))
    expect(host.querySelector('[data-human-peek]')).toBeNull()
  })
})
