// @vitest-environment happy-dom
/** 提问回执走回答气泡的画法:没发出去或要核对时,操作按钮必须在,而且只画一次。 */
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import '../../i18n.generated'
import { useApp } from '../../stores/appStore'
import { EditorialMessage } from './EditorialMessage'
import { userWordsOf } from './machineRows'

const answered = '<inquiry_update>\nQuestions you asked with ask_user now have an answer:\n\n[answered] ask_user (call c) — Which?\nUser answered: beta\nThat call\'s result above now holds this.\n</inquiry_update>'

it.each([answered, 'plain words'])('没发出去的那条按钮只画一次、点得到:%#', async (content) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  useApp.setState({ agentDefs: [] })
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host); const click = vi.fn()
  await act(async () => root.render(<EditorialMessage msg={{ id: 'f', role: 'user', content, status: 'done', timestamp: 1 }} footer={<button data-x onClick={click}>retry</button>} />))
  const buttons = host.querySelectorAll<HTMLButtonElement>('[data-x]')
  expect(buttons).toHaveLength(1)
  buttons[0].click(); expect(click).toHaveBeenCalledOnce()
  expect(host.textContent).not.toContain('<inquiry_update>')
  await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals()
})

it('放回输入框的是用户自己的话;没有原话的机器行给空串', () => {
  expect(userWordsOf('plain words')).toBe('plain words')
  expect(userWordsOf(answered)).toBe('Which?\nbeta')
  expect(userWordsOf('<approval_update>\nx\n</approval_update>')).toBe('')
})
