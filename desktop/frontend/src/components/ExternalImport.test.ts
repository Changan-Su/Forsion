// @vitest-environment happy-dom
/** 「从其他 AI 导入」审阅单:焦点(打开就进单里、Tab 在单里转、关掉还给打开它的按钮,引导里背后就是「继续」)和 MCP 没导成时的提示。 */
import React, { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import '../i18n.generated'
import { LocaleProvider, setLocaleGlobal } from '../i18n'

vi.mock('../services/backendService', () => ({
  scanImport: vi.fn(async () => ({ tools: [{ id: 'codex', about: 1, rules: 0, project: 0, notes: 0, skills: 0 }], fresh: 1, freshTools: ['codex'], last: null })),
  getImportPlan: vi.fn(async () => ({ state: 'idle', done: 0, total: 0, plan: null, error: null })),
  startImportPlan: vi.fn(), applyImport: vi.fn(), ignoreImport: vi.fn(), undoImport: vi.fn(),
}))
const backend = vi.mocked(await import('../services/backendService'))
const { ExternalImportSheet } = await import('./ExternalImport')

let host: HTMLDivElement
let root: Root
const flush = () => act(async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0)) })
beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  setLocaleGlobal('zh')
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); delete (window as any).tangu })

function Opener() {
  const [open, setOpen] = useState(false)
  return React.createElement(React.Fragment, null,
    React.createElement('button', { id: 'opener', onClick: () => setOpen(true) }, 'open'),
    React.createElement('button', { id: 'behind' }, 'continue'),
    open && React.createElement(ExternalImportSheet, { engine: { key: 'local', base: 'http://x' } as any, onClose: () => setOpen(false) }))
}

it('focus moves into the sheet, Tab wraps inside it, and closing gives focus back to the opener', async () => {
  await act(async () => root.render(React.createElement(LocaleProvider, { children: React.createElement(Opener) })))
  const opener = document.getElementById('opener') as HTMLButtonElement
  opener.focus()
  await act(async () => opener.click())
  await flush()
  const sheet = document.querySelector<HTMLElement>('.imp-sheet')!
  expect(document.activeElement).toBe(sheet)
  const focusable = [...sheet.querySelectorAll<HTMLElement>('button, input, textarea')].filter((el) => !(el as HTMLButtonElement).disabled)
  expect(focusable.length).toBeGreaterThan(1)
  const last = focusable[focusable.length - 1]
  last.focus()
  await act(async () => { last.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })) })
  expect(document.activeElement).toBe(focusable[0])
  await act(async () => { focusable[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true })) })
  expect(document.activeElement).toBe(last)
  expect(sheet.contains(document.activeElement)).toBe(true)
  await act(async () => { sheet.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
  await flush()
  expect(document.querySelector('.imp-sheet')).toBeNull()
  expect(document.activeElement).toBe(opener)
})

/** 直接到审阅单,单上只有一个 MCP(来自 Kimi Code);勾上、导入,MCP 那一步报 error。written = 同一次导入里引擎写成的画像条数。 */
async function importOneMcp(error: string, written = 0) {
  const ledger = { id: 'l1', at: Date.now(), sources: [], counts: { person: written, agent: 0, project: 0, skill: 0 } }
  backend.getImportPlan.mockResolvedValueOnce({ state: 'done', done: 1, total: 1, error: null, plan: { id: 'p1', createdAt: Date.now(), items: [], skills: [], notices: [] } } as any)
  backend.applyImport.mockResolvedValueOnce({ ledger, skipped: 0 } as any)
  ;(window as any).tangu = {
    discoveryScan: async () => ({ mcpServers: [{ ecosystem: 'kimi-code', name: 'files', config: { command: 'npx' } }] }),
    discoveryImportMcp: async () => { throw new Error(`Error invoking remote method 'discovery:importMcp': Error: ${error}`) },
  }
  await act(async () => root.render(React.createElement(LocaleProvider, { children: React.createElement(ExternalImportSheet, { engine: { key: 'local', base: 'http://x' } as any, onClose: () => {} }) })))
  await flush()
  expect(document.querySelector('.imp-sheet')!.textContent).toContain('Kimi Code')
  await act(async () => document.querySelector<HTMLInputElement>('[data-ai-import-row="mcp:kimi-code:files"] input')!.click())
  await act(async () => document.querySelector<HTMLButtonElement>('.imp-foot .btn.primary')!.click())
  await flush()
  return { alert: document.querySelector('[data-ai-import-mcp-error]')?.textContent, done: document.querySelector('[data-ai-import-result]')?.textContent }
}

it('MCP 没导成:说清哪个文件出了什么问题、原有设置没动;什么都没写就不摆「导入了 0 项」', async () => {
  const r = await importOneMcp('mcp-config-corrupt: /x/mcp.json')
  expect(r.alert).toBe('MCP 服务器没有导入，原有的 MCP 设置没有改动。/x/mcp.json 的内容不完整或格式不对。检查这个文件后重试。')
  expect(r.done).toBeUndefined()
})

it('英文界面、没有原因码的错误也照样显示;别的已经写成的那条完成条还在', async () => {
  setLocaleGlobal('en')
  const r = await importOneMcp('Invalid /x/config.json: expected an object (no usable backup)', 2)
  expect(r.alert).toBe("MCP servers weren't imported, and your existing MCP settings weren't changed. Invalid /x/config.json: expected an object (no usable backup)")
  expect(r.done).toContain('Imported 2 items')
})
