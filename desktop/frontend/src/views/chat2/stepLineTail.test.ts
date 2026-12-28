// @vitest-environment happy-dom
// 正在写的回答里,哪一组步骤该接着显示在做什么(节奏本身见 components/ToolGroup.calm.test.ts)
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LocaleProvider } from '../../i18n'
import type { ToolEvent, UiMessage } from '../../types'
import { useApp } from '../../stores/appStore'
import { EditorialMessage } from './EditorialMessage'
import '../../tangu/store/standalone'

const read = (id: string, done: boolean): ToolEvent => ({ id, name: 'read_file', arguments: JSON.stringify({ path: `${id}.md` }), done, ...(done ? { result: 'ok' } : {}) })

describe('which row keeps saying what is going on', () => {
  let host: HTMLDivElement
  let root: Root
  beforeEach(() => { ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true; host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
  afterEach(async () => { await act(async () => root.unmount()); host.remove() })
  const show = async (m: Partial<UiMessage>): Promise<void> => {
    const msg = { id: 'a1', role: 'assistant', content: '', status: 'streaming', timestamp: 1, ...m } as UiMessage
    await act(async () => root.render(React.createElement(LocaleProvider, { children: React.createElement(EditorialMessage, { msg, fileCtx: { cfg: useApp.getState().cfg, sessionId: 's', onOpenPreview: () => {} } as never }) })))
    await act(async () => { host.querySelectorAll('.tool-roll-item.is-out').forEach((el) => el.dispatchEvent(new Event('animationend', { bubbles: true }))) })
  }
  const lines = (): string[] => [...host.querySelectorAll('.tool-group-cur-copy')].map((e) => e.textContent || '')

  it('the heading of the first thinking stays over a quick first step; a blank line does not end it; an answer does', async () => {
    const reasoning = '**Comparing totals**\n'
    await show({ reasoning, reasoningSince: 1 })
    expect(lines()).toEqual(['Comparing totals'])
    await show({ reasoning, toolEvents: [read('a', false)], segments: [{ t: 'tools', ids: ['a'] }] })
    expect(lines()).toEqual(['Comparing totals'])
    await show({ reasoning, content: '\n', toolEvents: [read('a', true)], segments: [{ t: 'tools', ids: ['a'] }, { t: 'text', text: '\n' }] })
    expect(lines()).toEqual(['Comparing totals'])
    await show({ reasoning, content: '\nDone.', toolEvents: [read('a', true)], segments: [{ t: 'tools', ids: ['a'] }, { t: 'text', text: '\nDone.' }] })
    expect(lines()).toEqual([])
    // 正文之后新开的一组不把旧标题带回来
    await show({ reasoning, content: '\nDone.', toolEvents: [read('a', true), read('b', false)], segments: [{ t: 'tools', ids: ['a'] }, { t: 'text', text: '\nDone.' }, { t: 'tools', ids: ['b'] }] })
    expect(lines()).toHaveLength(1)
    expect(lines()[0]).toContain('b.md')
  })
})
