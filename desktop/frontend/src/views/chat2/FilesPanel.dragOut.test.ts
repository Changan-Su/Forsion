// @vitest-environment happy-dom
// Which modifier drags a row out as a real file. Windows drops nothing when Alt is still held over Explorer; Ctrl is copy there.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LocaleProvider } from '../../i18n'
import { FilesPanel } from './FilesPanel'
import '../../tangu/store/standalone'

let host: HTMLDivElement
let root: Root
const startHostDrag = vi.fn()
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  startHostDrag.mockReset()
  ;(window as any).tangu = { startHostDrag, listDir: async () => [{ name: 'a.txt', path: '/w/a.txt', isDir: false, size: 1 }] }
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root.render(React.createElement(LocaleProvider, {
    children: React.createElement(FilesPanel, { workspaces: [{ key: 'w', name: 'W', path: '/w', kind: 'local' }] as any, onOpenPreview: () => {} }),
  })))
  if (!host.querySelector('.t2sf-file')) await act(async () => { host.querySelector<HTMLElement>('.t2s-group-toggle')!.click() })
  await vi.waitFor(async () => { await act(async () => {}); expect(host.querySelector('.t2sf-file')).toBeTruthy() })
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); delete (window as any).tangu; delete document.documentElement.dataset.platform; vi.unstubAllGlobals() })

const drag = async (keys: { altKey?: boolean; ctrlKey?: boolean }) => {
  const e = Object.assign(new Event('dragstart', { bubbles: true, cancelable: true }), { altKey: false, ctrlKey: false, ...keys, dataTransfer: { setData: vi.fn(), setDragImage: vi.fn(), effectAllowed: '', types: [], items: { add: vi.fn() } } })
  await act(async () => { host.querySelector('.t2sf-file')!.dispatchEvent(e) })
  return startHostDrag.mock.calls.map((c) => c[0])
}

it.each([
  ['win', { ctrlKey: true }, ['/w/a.txt']],
  ['win', { altKey: true }, ['/w/a.txt']],
  ['win', {}, []],
  ['mac', { altKey: true }, ['/w/a.txt']],
  ['mac', { ctrlKey: true }, []],
])('%s %o drags out %o', async (platform, keys, expected) => {
  document.documentElement.dataset.platform = platform
  expect(await drag(keys)).toEqual(expected)
})
