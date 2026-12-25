// @vitest-environment happy-dom
// Muse 面板里的待批卡:和收件箱同一套说明。只展开一件,点另一件才换过去;预览与参数对不上时两份都给;按钮带的是展开那件的 id。
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TanguDesktopConfig } from '../types'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const api = vi.hoisted(() => ({ list: vi.fn(), decide: vi.fn() }))
vi.mock('../services/backendService', async (orig) => ({
  ...await orig<typeof import('../services/backendService')>(),
  getMuseStatus: async () => ({ enabled: true, running: false, lastCycleAt: null, sessionId: null }),
  getMuseTodos: async () => [], getMuseTriggers: async () => [], getAgentSchedules: async () => [], getMuseRounds: async () => [],
  listMuseApprovals: api.list, decideMuseApproval: api.decide,
}))
const { MuseView } = await import('./MuseView')
const { useApp } = await import('../stores/appStore')
useApp.setState({ agentDefs: [] })

const row = (id: string, over: Record<string, unknown> = {}) => ({
  id, session_id: 's', run_id: null, agent_slug: 'muse', tool: 'run_bash', args: '{"command":"rm -rf dist"}', preview: '$ rm -rf dist',
  reason: null, cwd: '/repo', status: 'pending', decided_by: null, note: null, result: null, created_at: '2026-12-22T00:00:00Z', decided_at: null, ...over,
})

let host: HTMLDivElement
let root: Root
const show = async (...rows: unknown[]): Promise<void> => {
  api.list.mockResolvedValue(rows)
  await act(async () => { root.render(<MuseView cfg={{} as TanguDesktopConfig} sessions={[]} onInjected={() => {}} />) })
  await vi.waitFor(() => { if (!at('[data-muse-approval]')) throw new Error('no approval yet') })
}
const at = (selector: string): HTMLElement | null => host.querySelector<HTMLElement>(selector)

beforeEach(() => {
  api.list.mockReset(); api.decide.mockReset()
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove() })

describe('Muse 面板的待批卡', () => {
  it('有说明块:没附用途照实说,认出删除,命令原样,且说明还可能有别的影响', async () => {
    await show(row('a1'))
    expect(at('[data-approval-purpose]')?.dataset.approvalPurpose).toBe('none')
    expect(at('[data-approval-impact]')?.dataset.approvalImpact).toBe('delete')
    expect(at('[data-approval-partial]')).not.toBeNull()
    expect(at('[data-approval-command]')?.textContent).toBe('$ rm -rf dist')
    expect(at('[data-approval-args]')).toBeNull()
  })

  it('预览和将执行的参数对不上时两份都给,风险按两份合起来算', async () => {
    await show(row('a1', { preview: '$ ls', args: '{"command":"rm -rf ~/x"}' }))
    expect(at('[data-approval-command]')?.textContent).toBe('$ ls')
    expect(at('[data-approval-args]')?.textContent).toBe('rm -rf ~/x')
    expect(at('[data-approval-impact]')?.dataset.approvalImpact).toBe('delete')
  })

  it('只展开第一件,点另一件换过去,批准的是展开的那件', async () => {
    await show(row('a1'), row('a2', { args: '{"command":"git push"}', preview: '$ git push' }))
    expect(host.querySelectorAll('[data-approval-impact]').length).toBe(1)
    await act(async () => { host.querySelector<HTMLElement>('button[data-muse-approval="a2"]')!.click() })
    expect(at('[data-approval-impact]')?.dataset.approvalImpact).toBe('network')
    api.decide.mockResolvedValue({ status: 'approved' })
    await act(async () => { at('.approval-actions .btn.primary')!.click() })
    expect(api.decide.mock.calls[0].slice(1)).toEqual(['a2', 'approve'])
    expect(at('[data-muse-approval="a2"]')).toBeNull()
  })
})
