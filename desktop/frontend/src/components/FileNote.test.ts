// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it } from 'vitest'
import { FileNote } from './InlineFiles'

it('文件卡下面的「没检查」:几张卡只画一次、按纯文本画、没有就不画', async () => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  const host = document.createElement('div')
  const root = createRoot(host)
  const show = (files: any[]) => act(async () => root.render(React.createElement(FileNote, { files })))
  const note = '**没打开** <img src=x> [a](b) $&'
  await show([{ name: 'a.html', path: '/a.html', note }, { name: 'b.md', path: '/b.md', note }])
  expect(host.querySelectorAll('[data-file-note]')).toHaveLength(1)
  expect(host.textContent).toMatch(/^(没检查：|Not checked: )/)
  expect(host.textContent!.endsWith(note)).toBe(true)
  expect(host.querySelector('img, a, strong, button')).toBeNull()
  await show([{ name: 'a.html', path: '/a.html' }])
  expect(host.innerHTML).toBe('')
  await act(async () => root.unmount())
})
