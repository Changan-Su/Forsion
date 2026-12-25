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

it.each(['done', 'running', 'unmatched', '404', 'history error', 'incomplete'])('replays a discussion with a pruned token (%s)', async status => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  const frame = (seq: number, type: string, payload = {}) => 'data: ' + JSON.stringify({ seq, type, payload }) + '\n\n'
  const first = frame(1, 'group_speaker', { phase: 'start', name: 'First' })
  const rest = frame(3, 'group_speaker', { phase: 'end' }) + frame(4, 'group_speaker', { phase: 'start', name: 'Second' })
    + frame(5, 'token', { delta: 'Still' }) + frame(5, 'token', { delta: 'Still' })
    + frame(6, 'token', { delta: ' here' }) + frame(7, 'done')
  // Let the first speaker render before the retained suffix arrives. Reconnects may replay the prefix.
  const encoder = new TextEncoder()
  service.fetch.mockImplementation(async () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(first))
      setTimeout(() => { controller.enqueue(encoder.encode(rest)); controller.close() }, 10)
    },
  })))
  service.background.mockResolvedValue([
    { sessionId: 'other', runId: 'other-run', runStatus: 'done' },
    { sessionId: 'child', runId: status === 'unmatched' ? 'different' : 'discussion', runStatus: status === 'running' ? 'running' : 'done' },
  ])
  if (status === '404') service.background.mockRejectedValue(Object.assign(new Error('Not found'), { status: 404 }))
  service.messages.mockResolvedValue({ complete: status !== 'incomplete', messages: [
    { id: 'u', role: 'user', content: 'hidden topic' },
    { id: 'a1', role: 'model', content: '**🗣 First**\n\nFirst answer' },
    { id: 'a2', role: 'model', content: '**🗣 Second**\n\nSecond answer\nDONE' },
  ] })
  if (status === 'history error') service.messages.mockRejectedValue(new Error('Unavailable'))
  const host = document.createElement('div'), root = createRoot(host)
  try {
    act(() => root.render(React.createElement(SubChatsTab, {
      sessionId: 'parent', subChats: [{ id: 'discussion', runId: 'discussion', title: 'Notes', kind: 'discussion', streaming: false, segs: [] }],
    })))
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(host.textContent).toContain('panel.subchats.live')
    await act(async () => { await vi.advanceTimersByTimeAsync(status === 'running' ? 25000 : 1500) })
    if (status === 'running') {
      expect(service.messages).not.toHaveBeenCalled()
      expect(service.fetch).toHaveBeenCalledTimes(7)
      expect(host.textContent).not.toContain('Still')
      return
    }
    expect([...host.querySelectorAll('.msg-role-with-avatar span:last-child')].map(n => n.textContent)).toEqual(['First', 'Second'])
    // main renders the first empty speaker and the later retained tokens exactly once, then stops.
    const text = [...host.querySelectorAll('.msg-content')].map(n => n.textContent)
    expect(text).toEqual(status === 'done' ? ['First answer', 'Second answer'] : ['', 'Still here'])
    expect(host.textContent).not.toContain('panel.subchats.live')
    expect(host.textContent).not.toContain('panel.subchats.connecting')
    if (status === '404' || status === 'unmatched') expect(service.messages).not.toHaveBeenCalled()
    if (status === 'done') {
      expect(service.fetch).toHaveBeenCalledTimes(2)
      expect(service.background.mock.calls[0][1]).toBe('parent')
      expect(service.messages.mock.calls[0][1]).toBe('child')
    }
  } finally { act(() => root.unmount()) }
})
