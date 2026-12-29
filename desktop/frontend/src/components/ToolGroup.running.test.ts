// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ToolEvent } from '../types'
import { ToolGroup } from './ToolGroup'

describe('ToolGroup running visuals', () => {
  let host: HTMLDivElement
  let root: Root
  const pendingCommand: ToolEvent = {
    id: 'tool-1',
    name: 'run_bash',
    arguments: JSON.stringify({ command: 'npm test' }),
    done: false,
  }

  beforeEach(() => {
    ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
  })

  async function render(running: boolean): Promise<void> {
    await act(async () => root.render(React.createElement(ToolGroup, { events: [pendingCommand], running })))
    await endRolls()
  }
  // 过程行换态时旧行留着放 100ms 退场(RollLine);happy-dom 不放动画,这里替它把退场放完
  const endRolls = () => act(async () => { host.querySelectorAll('.tool-roll-item.is-out').forEach((el) => el.dispatchEvent(new Event('animationend', { bubbles: true }))) })

  it('reuses the completed command description when checking plugin ownership', async () => {
    const command = { ...pendingCommand, done: true, arguments: JSON.stringify({ command: 'echo ownership-check' }) }
    const parse = vi.spyOn(JSON, 'parse')
    try {
      await act(async () => root.render(React.createElement(ToolGroup, { events: [command], running: false })))
      expect(parse.mock.calls.filter(([text]) => text === command.arguments)).toHaveLength(1)
    } finally { parse.mockRestore() }
  })

  it('removes every running shimmer and busy state when the parent run is stopped', async () => {
    await render(true)
    expect(host.querySelector('.tool-group-head')?.getAttribute('aria-busy')).toBe('true')
    expect(host.querySelectorAll('.chat-run-shimmer-text')).toHaveLength(1)

    await render(false)
    expect(host.querySelector('.tool-group-head')?.getAttribute('aria-busy')).toBe('false')
    expect(host.querySelectorAll('.chat-run-shimmer-text')).toHaveLength(0)

    await act(async () => { (host.querySelector('.tool-group-head') as HTMLButtonElement).click() })
    expect(host.querySelector('.tool-row-head')?.getAttribute('aria-busy')).toBe('false')
    expect(host.querySelector('.tool-row-copy-text')?.classList.contains('chat-run-shimmer-text')).toBe(false)
  })

  it('ask_user waiting in the tray: no shimmer, and "waiting for you" on the collapsed head and on the expanded row', async () => {
    const ask: ToolEvent = { id: 'tool-ask', name: 'ask_user', arguments: JSON.stringify({ question: 'npm or pnpm?' }), done: false }
    await act(async () => root.render(React.createElement(ToolGroup, { events: [ask], running: true, awaitingAnswer: true })))
    expect(host.querySelector('.tool-group [data-waiting-you]')).not.toBeNull()
    expect(host.querySelectorAll('.chat-run-shimmer-text')).toHaveLength(0)
    await act(async () => { (host.querySelector('.tool-group-head') as HTMLButtonElement).click() })
    expect(host.querySelector('.tool-row-head [data-waiting-you]'), 'expanded row lost the waiting mark').not.toBeNull()
    expect(host.querySelector('.tool-row-head')?.getAttribute('aria-busy')).toBe('false')
    // answered / expired → back to the ordinary running look
    await act(async () => root.render(React.createElement(ToolGroup, { events: [ask], running: true, awaitingAnswer: false })))
    await endRolls()
    expect(host.querySelector('[data-waiting-you]')).toBeNull()
    expect(host.querySelectorAll('.chat-run-shimmer-text').length).toBeGreaterThan(0)
  })
})
