// @vitest-environment happy-dom
// 收件箱审批卡渲染:说明块、原文、按钮都在;没用途照实说没有;Agent 自称无害时风险照样在;已处理的卡没有按钮。
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const api = vi.hoisted(() => ({ get: vi.fn(), decide: vi.fn() }))
vi.mock('../../services/backendService', async (orig) => ({
  ...await orig<typeof import('../../services/backendService')>(),
  getMuseApproval: api.get,
  decideMuseApproval: api.decide,
}))
const { ApprovalCard } = await import('./InboxBody')
const { translateFor } = await import('../../i18n')

const row = (over: Record<string, unknown> = {}) => ({
  id: 'a1', session_id: 's', run_id: null, agent_slug: 'muse', tool: 'run_bash', args: '{}', preview: '$ git status && git clean -fd',
  reason: null, cwd: '/repo', status: 'pending', decided_by: null, note: null, result: null, created_at: '2026-12-22T00:00:00Z', decided_at: null, ...over,
})

let host: HTMLDivElement
let root: Root
const show = async (over?: Record<string, unknown>): Promise<void> => {
  api.get.mockResolvedValue(row(over))
  await act(async () => { root.render(<ApprovalCard id="a1" />) })
}
const at = (selector: string): HTMLElement | null => host.querySelector<HTMLElement>(selector)

beforeEach(() => {
  api.get.mockReset(); api.decide.mockReset()
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove() })

describe('ApprovalCard', () => {
  it('没有用途时照实说没有,并列出每一种认出的风险和完整命令', async () => {
    await show()
    expect(at('[data-approval-purpose]')?.dataset.approvalPurpose).toBe('none')
    expect(at('[data-approval-impact]')?.dataset.approvalImpact).toBe('delete write')
    expect(at('[data-approval-command]')?.textContent).toBe('$ git status && git clean -fd')
    expect(host.querySelectorAll('.t2-taskcard-choices button').length).toBe(2)
  })

  it('Agent 自述原样显示并标明来源,认出的风险仍在', async () => {
    await show({ purpose: 'Tidy the repo', impact: 'Read-only' })
    expect(at('[data-approval-purpose]')?.dataset.approvalPurpose).toBe('stated')
    expect(at('[data-approval-purpose]')?.textContent).toMatch(/Agent.*Tidy the repo|agent.*Tidy the repo/)
    expect(at('[data-approval-impact]')?.children.length).toBe(4)
    expect(at('[data-approval-impact]')?.textContent).toContain('Read-only')
    expect(at('[data-approval-partial]')).not.toBeNull()
  })

  it('认不出风险时不说只读或安全', async () => {
    await show({ preview: '$ node deploy.js' })
    expect(at('[data-approval-impact]')?.dataset.approvalImpact).toBe('unknown')
    for (const locale of ['zh', 'en'] as const) {
      const line = translateFor(locale, 'inbox.approval.risk.unknown')
      expect(line).not.toBe('inbox.approval.risk.unknown')
      expect(line).not.toMatch(/只读|安全|不会|read-only|safe|won.t/i)
    }
  })

  it('认不出风险、Agent 却自称只读:两句都在,自述标成未核实', async () => {
    await show({ preview: '$ node deploy.js', impact: 'Read-only' })
    expect(at('[data-approval-impact]')?.dataset.approvalImpact).toBe('unknown')
    expect(at('[data-approval-partial]')).toBeNull()
    const lines = [...at('[data-approval-impact]')!.children].map((el) => el.textContent)
    const expected = (l: 'zh' | 'en'): string[] => [translateFor(l, 'inbox.approval.risk.unknown'), translateFor(l, 'inbox.approval.stated', { text: 'Read-only' })]
    expect([expected('zh'), expected('en')]).toContainEqual(lines)
    expect(translateFor('zh', 'inbox.approval.stated', { text: 'x' })).toContain('未核实')
    expect(translateFor('en', 'inbox.approval.stated', { text: 'x' })).toContain('unverified')
  })

  it('预览和参数里的命令不一致时两份都给,只有参数那份叫「实际命令」', async () => {
    await show({ preview: '$ ls', args: JSON.stringify({ command: 'rm -rf x' }) })
    const command = at('[data-approval-command]')!
    const args = at('[data-approval-args]')!
    expect([command.textContent, args.textContent]).toEqual(['$ ls', 'rm -rf x'])
    const labelled = (el: HTMLElement, key: string): boolean =>
      (['zh', 'en'] as const).some((l) => el.previousElementSibling?.textContent === translateFor(l, key))
    expect(labelled(command, 'inbox.approval.previewLabel')).toBe(true)
    expect(labelled(args, 'inbox.approval.commandLabel')).toBe(true)
    expect(at('[data-approval-impact]')?.dataset.approvalImpact).toBe('delete')
  })

  it('预览和参数一致时只有一份', async () => {
    await show({ args: JSON.stringify({ command: 'git status && git clean -fd' }) })
    expect(at('[data-approval-args]')).toBeNull()
  })

  it('工具名和参数不是字符串时照样能打开', async () => {
    await show({ tool: { a: 1 }, args: { b: 2 }, preview: null })
    expect(at('[data-approval-command]')?.textContent).toBe('{"b":2}')
    expect(at('[data-approval-impact]')?.dataset.approvalImpact).toBe('unknown')
  })

  it('内容长时,「滚动看完」的提示排在原文前面;短内容不提示', async () => {
    const hint = (): Element | undefined => [...host.querySelectorAll('.ibx-approval-meta')].find((el) =>
      (['zh', 'en'] as const).some((l) => el.textContent === translateFor(l, 'approval.previewScrollHint')))
    await show({ preview: Array.from({ length: 40 }, (_, i) => `echo ${i}`).join('\n') })
    const command = at('[data-approval-command]')!
    expect(hint()!.compareDocumentPosition(command) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    await act(async () => root.unmount()); root = createRoot(host)
    // 预览只有一行、实际命令很长:危险部分可能在第二个框的可见范围外,同样要提示
    await show({ preview: '$ git status', args: JSON.stringify({ command: `${'echo ok\n'.repeat(40)}rm -rf ~/x` }) })
    expect(hint()!.compareDocumentPosition(at('[data-approval-args]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    await act(async () => root.unmount()); root = createRoot(host)
    await show()
    expect(hint()).toBeUndefined()
  })

  it('点批准按这一条的 id 交给引擎', async () => {
    api.decide.mockResolvedValue({ status: 'approved', result: 'ok' })
    await show()
    await act(async () => { host.querySelector<HTMLButtonElement>('.t2-taskcard-choices button')!.click() })
    expect(api.decide.mock.calls[0].slice(1)).toEqual(['a1', 'approve'])
    expect(at('[data-approval-status]')?.dataset.approvalStatus).toBe('approved')
  })

  it('处理完的卡仍能看到命令,没有按钮', async () => {
    await show({ status: 'rejected', decided_by: 'user' })
    expect(at('[data-approval-command]')).not.toBeNull()
    expect(at('.t2-taskcard-choices')).toBeNull()
  })
})
