// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ToolEvent } from '../types'
import { ThinkTail, ToolGroup, describeTool, thinkHeadline } from './ToolGroup'

const ev = (name: string, args: string, done = false): ToolEvent => ({ id: 't1', name, arguments: args, done })

describe('describeTool while the arguments are still streaming', () => {
  it('names the file as soon as its path is complete, never half a path', () => {
    expect(describeTool(ev('write_file', '{"path":"out/核对')).target).toBe('')
    const d = describeTool(ev('write_file', '{"path":"out/核对结果.md","content":"# 一\\n二'))
    expect(d.target).toBe('核对结果.md')
    expect(d.file).toBe('out/核对结果.md')
    expect(describeTool(ev('edit_file', '{"path": "a/b.ts", "old_string": "x')).target).toBe('b.ts')
  })
  it('does not take a path that only appears inside the content', () => {
    expect(describeTool(ev('write_file', '{"content":"{\\"path\\": \\"wrong.md\\"}')).target).toBe('')
  })
  it('apply_patch: waits for the whole file line and reports no line counts yet', () => {
    expect(describeTool(ev('apply_patch', '{"patch":"*** Begin Patch\\n*** Update File: src/ma')).target).toBe('patch')
    const d = describeTool(ev('apply_patch', '{"patch":"*** Begin Patch\\n*** Update File: src/main.ts\\n@@\\n-a\\n+b'))
    expect(d).toMatchObject({ target: 'main.ts', adds: 0, dels: 0 })
  })
  it('a finished call with broken arguments is left alone', () => {
    expect(describeTool(ev('write_file', '{"path":"a.md","content":"x', true)).target).toBe('')
  })
})

describe('command note', () => {
  it('keeps the command as the target and the note apart; blank or missing means none', () => {
    expect(describeTool(ev('run_bash', JSON.stringify({ user_note: ' 逐月汇总明细。\n第二行', command: 'python3 a.py' })))).toMatchObject({ note: '逐月汇总明细', target: 'python3 a.py' })
    expect(describeTool(ev('run_bash', JSON.stringify({ command: 'ls' }))).note).toBeUndefined()
    expect(describeTool(ev('run_bash', JSON.stringify({ user_note: '  ', command: 'ls' }))).note).toBeUndefined()
    expect(describeTool(ev('run_bash', '{"user_note":"逐月汇总","command":"python3 - <<')).note).toBe('逐月汇总')
    expect(describeTool(ev('run_bash', '{"user_note":"逐月')).note).toBeUndefined()
  })
})

describe('thinkHeadline', () => {
  it('takes the latest heading that stands on its own line', () => {
    expect(thinkHeadline('**Reading files**\n\nI need…\n\n**Comparing totals**\n\nNow')).toBe('Comparing totals')
    expect(thinkHeadline('**Reading files**')).toBe('Reading files')
  })
  it('ignores inline bold, half a heading, and overlong lines', () => {
    expect(thinkHeadline('先看 **totals.json** 再说')).toBeUndefined()
    expect(thinkHeadline('**注意**:先读文件')).toBeUndefined()
    expect(thinkHeadline('先读文件。\n**注意**')).toBeUndefined()
    expect(thinkHeadline('**Compar')).toBeUndefined()
    expect(thinkHeadline(`**${'x'.repeat(90)}**\n`)).toBeUndefined()
  })
})

describe('ToolGroup live line', () => {
  let host: HTMLDivElement
  let root: Root
  beforeEach(() => {
    ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })
  afterEach(async () => { await act(async () => root.unmount()); host.remove() })
  const render = async (props: Record<string, unknown>): Promise<void> => {
    await act(async () => root.render(React.createElement(ToolGroup, { events: [], running: true, ...props } as any)))
    await act(async () => { host.querySelectorAll('.tool-roll-item.is-out').forEach((el) => el.dispatchEvent(new Event('animationend', { bubbles: true }))) })
  }
  const line = (): string => host.querySelector('.tool-group-cur-copy')?.textContent || ''

  it('shows the note while running and the real command once expanded', async () => {
    const e = ev('run_bash', JSON.stringify({ user_note: '逐月汇总明细', command: 'rm -rf build && make' }))
    await render({ events: [e] })
    expect(line()).toBe('逐月汇总明细…')
    await act(async () => { (host.querySelector('.tool-group-head') as HTMLButtonElement).click() })
    expect(host.querySelector('.tool-row-target')?.textContent).toBe('rm -rf build && make')
    expect(host.querySelector('.tool-row-head')?.textContent).not.toContain('逐月汇总明细')
  })

  it('the next stretch of thinking does not flash the previous heading', async () => {
    const first = '**Reading files**\n\nbody\n\n'
    await render({ reasoning: '**Reading files**', thinking: true })
    expect(line()).toBe('Reading files')
    await render({ reasoning: first, thinking: false, events: [ev('read_file', '{"path":"a.md"}', true)] })
    await render({ reasoning: first + '**Com', thinking: true, events: [ev('read_file', '{"path":"a.md"}', true)] })
    expect(line()).toMatch(/^(思考中|Thinking)$/)
    await render({ reasoning: first + '**Comparing totals**\n', thinking: true, events: [ev('read_file', '{"path":"a.md"}', true)] })
    expect(line()).toBe('Comparing totals')
  })

  it('a later stretch of thinking shows its own heading at the end of the answer', async () => {
    const tail = async (reasoning: string, thinking: boolean, show = true): Promise<string | undefined> => {
      await act(async () => root.render(React.createElement(ThinkTail, { reasoning, thinking, show })))
      await act(async () => { host.querySelectorAll('.tool-roll-item.is-out').forEach((el) => el.dispatchEvent(new Event('animationend', { bubbles: true }))) })
      return host.querySelector('[data-seg="think-tail"]')?.textContent ?? undefined
    }
    const first = '**Reading files**\n\nbody\n\n'
    expect(await tail(first, false)).toBeUndefined()
    expect(await tail(first + 'Now', true)).toBeUndefined()
    expect(await tail(first + '**Comparing totals**', true)).toBe('Comparing totals')
    expect(await tail(first + '**Comparing totals**\n', true, false)).toBeUndefined()
    expect(await tail(first + '**Comparing totals**\n', false)).toBeUndefined()
  })
})
