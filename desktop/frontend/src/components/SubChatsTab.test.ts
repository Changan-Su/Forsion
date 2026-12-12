// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { SubChatsTab } from './SubChatsTab'

const service = vi.hoisted(() => ({ fetch: vi.fn(), background: vi.fn(), messages: vi.fn() }))
vi.mock('../services/http', () => ({ authFetch: service.fetch }))
vi.mock('../services/backendService', async original => ({
  ...await original<typeof import('../services/backendService')>(),
  getBackgroundSessions: service.background, listAllMessages: service.messages,
}))
vi.mock('../services/engine/targets', async original => {
  const targets = await original<typeof import('../services/engine/targets')>()
  return { ...targets, targetForSession: () => targets.connectionTarget({ backendUrl: 'https://example.test', token: '', modelId: '' }) }
})
vi.mock('./Markdown', () => ({ Markdown: ({ content }: { content: string }) => content }))
const t = (key: string) => key
vi.mock('../i18n', async original => ({ ...await original<typeof import('../i18n')>(), useI18n: () => ({ t }) }))

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.resetAllMocks() })

it.each(['done', 'running', 'unmatched'])('handles a pruned discussion token with a %s child run', async status => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  const frame = (seq: number, type: string, payload = {}) => 'data: ' + JSON.stringify({ seq, type, payload }) + '\n\n'
  const body = frame(1, 'group_speaker', { phase: 'start', name: 'First' })
    + frame(3, 'group_speaker', { phase: 'end' }) + frame(4, 'group_speaker', { phase: 'start', name: 'Second' })
    + frame(5, 'token', { delta: 'partial' }) + frame(6, 'done')
  service.fetch.mockImplementation(async () => new Response(body))
  service.background.mockResolvedValue([
    { sessionId: 'other', runId: 'other-run', runStatus: 'done' },
    { sessionId: 'child', runId: status === 'unmatched' ? 'different' : 'discussion', runStatus: status },
  ])
  service.messages.mockResolvedValue({ complete: true, messages: [
    { id: 'u', role: 'user', content: 'hidden topic' },
    { id: 'a1', role: 'model', content: '**🗣 First**\n\nFirst answer' },
    { id: 'a2', role: 'model', content: '**🗣 Second**\n\nSecond answer\nDONE' },
  ] })
  const host = document.createElement('div'), root = createRoot(host)
  try {
    act(() => root.render(React.createElement(SubChatsTab, {
      sessionId: 'parent', subChats: [{ id: 'discussion', runId: 'discussion', title: 'Notes', kind: 'discussion', streaming: false, segs: [] }],
    })))
    await act(async () => { await vi.advanceTimersByTimeAsync(25000) })
    if (status !== 'done') {
      expect(service.messages).not.toHaveBeenCalled()
      expect(service.fetch).toHaveBeenCalledTimes(7)
      expect(host.textContent).not.toContain('partial')
      return
    }
    expect([...host.querySelectorAll('.msg-role-with-avatar span:last-child')].map(n => n.textContent)).toEqual(['First', 'Second'])
    expect([...host.querySelectorAll('.msg-content')].map(n => n.textContent)).toEqual(['First answer', 'Second answer'])
    expect(service.fetch).toHaveBeenCalledTimes(2)
    expect(service.background.mock.calls[0][1]).toBe('parent')
    expect(service.messages.mock.calls[0][1]).toBe('child')
    expect(host.textContent).not.toContain('panel.subchats.live')
  } finally { act(() => root.unmount()) }
})
