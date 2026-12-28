// @vitest-environment happy-dom
// 会话行尾记号(12-18 观感方案 1F + 2C):在跑 = 三点;等你 = 带字的强调色标签(多个带数);旁边已有字的地方不带字;新消息数仍是红胶囊。
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLocaleGlobal as setLocale } from '../../i18n'

const { AttentionDot, StatusMark } = await import('./AttentionDot')

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  setLocale('zh')
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})
const render = (el: React.ReactElement): HTMLElement => {
  act(() => root.render(el))
  return host.firstElementChild as HTMLElement
}

describe('StatusMark', () => {
  it('在跑画三个点,不再是转圈', () => {
    const el = render(React.createElement(StatusMark, { status: 'run' }))
    expect(el.className).toBe('t2s-st run')
    expect(el.querySelectorAll('i')).toHaveLength(3)
  })
  it('等你是带字的标签;inline 时不带字', () => {
    expect(render(React.createElement(StatusMark, { status: 'wait' })).textContent).toBe('等你')
    const bare = render(React.createElement(StatusMark, { status: 'wait', inline: true }))
    expect(bare.className).toBe('t2s-st wait is-inline')
    expect(bare.textContent).toBe('')
  })
  it('做完了没看是空的小点;有条数时是红胶囊', () => {
    expect(render(React.createElement(StatusMark, { status: 'done' })).className).toBe('t2s-st done')
    const count = render(React.createElement(StatusMark, { status: 'done', count: 3 }))
    expect(count.className).toBe('t2s-st t2s-st-count')
    expect(count.textContent).toBe('3')
  })
})

describe('AttentionDot', () => {
  it('一项写「等你」,多项带数;保留 data-attention 与长说明', () => {
    const one = render(React.createElement(AttentionDot, { n: 1 }))
    expect(one.textContent).toBe('等你')
    expect(one.getAttribute('data-attention')).toBe('1')
    const two = render(React.createElement(AttentionDot, { n: 2 }))
    expect(two.classList.contains('wait')).toBe(true)
    expect(two.textContent).toBe('等你 2')
    expect(two.title).toBe('2 项等你处理')
  })
})
