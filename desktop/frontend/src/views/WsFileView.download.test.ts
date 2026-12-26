// @vitest-environment happy-dom
/**
 * P1-DL · 预览失败不许把下载位一起藏掉:手机 / 设备页打开 display_file 的卡片是瞬态 target(没有本机 path),
 * 预览经隧道读对方电脑 —— >4MB 回 tooLarge、对方离线 / 超时直接失败。这两种状态下正文区都要给「下载」
 * (下载走 /unit/hostfile/download 流式,不受预览上限)。本机 path 的预览行为不变(打开 / 在文件管理器显示)。
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PreviewTarget } from '../components/WorkspaceFilePreview'

let target: PreviewTarget | undefined
vi.mock('./wsFileNav', () => ({ getTransientTarget: () => target, hostTargetFor: () => target, pendingWrites: new Map() }))
// 与本测无关的重模块(编辑器 / 笔记库 / 插件)换成桩:只测正文区的失败态
vi.mock('../amadeus/blocks/markdown/MarkdownBlock', () => ({
  PlainMarkdownEditor: ({ initial, onChange }: { initial: string; onChange: (text: string) => void }) =>
    React.createElement('textarea', { 'data-editor': true, defaultValue: initial,
      onInput: (event: React.FormEvent<HTMLTextAreaElement>) => onChange(event.currentTarget.value) }),
}))
vi.mock('../stores/appStore', () => ({ useApp: { getState: () => ({ toast: () => {}, tr: (k: string) => k }) } }))
vi.mock('./chat2/FilesPanel', () => ({ bumpDir: () => {} }))
vi.mock('@amadeus/store/pageStore', () => ({ usePageStore: (sel: (s: { vaultRoot: null }) => unknown) => sel({ vaultRoot: null }) }))
let inventory = false, complete = false, settled = false, claimed = false
const listeners = new Set<() => void>()
function subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn) } }
function refresh() { for (const fn of listeners) fn() }
vi.mock('../amadeusPlugins', () => ({ whenAmadeusPluginsReady: async () => {} }))
vi.mock('@amadeus/plugins/pluginStore', () => ({
  usePluginStore: Object.assign((sel: (s: { fileTypes: [] }) => unknown) => {
    React.useSyncExternalStore(subscribe, () => claimed)
    return sel({ fileTypes: [] })
  }, {
    subscribe,
    getState: () => ({ activeIds: ['notes'] }),
  }),
  externalPluginsLoaded: () => inventory, externalInventoryComplete: () => complete,
  pluginSetupSettled: () => settled, onPluginSetupSettled: subscribe,
  findFileType: () => null, claimsFileType: () => claimed,
}))
vi.mock('../components/WorkspaceFilePreview', async original => ({
  ...await original<object>(), cm: () => React.createElement('div', { 'data-source': true }),
}))
vi.mock('../amadeusNav', () => ({ openNote: () => {} }))
vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url', () => ({ default: '' }))

const { WsFileView } = await import('./WsFileView')
const { WorkspaceFilePreview } = await import('../components/WorkspaceFilePreview')

let host: HTMLDivElement
let root: Root
const leaf = (params: Record<string, unknown>): any => ({ params, setTitle: () => {}, setParams: () => {} })
async function render(params: Record<string, unknown>): Promise<void> {
  await act(async () => root.render(React.createElement(WsFileView, { leaf: leaf(params) } as any)))
  await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
}
/** 正文区(不含顶栏图标)里的「下载」按钮。 */
const bodyDownload = (): HTMLButtonElement | null =>
  [...host.querySelectorAll<HTMLButtonElement>('.wsfile-body button')].find((b) => b.textContent?.includes('下载')) ?? null

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); target = undefined; delete (window as any).tangu; vi.unstubAllGlobals(); vi.useRealTimers() })

it.each(['before', 'after'])('keeps the same compound Markdown editor when an unrelated plugin starts %s autosave', async timing => {
  inventory = complete = settled = true
  claimed = false
  const path = '/Notes/Report.v2.md'
  let mtimeMs = 10
  let body = 'Notes'
  const load = vi.fn(async () => ({ bytes: new TextEncoder().encode(body), size: body.length, mimeType: 'text/markdown', mtimeMs }))
  const writeHostFile = vi.fn(async (_path: string, text: string, base: number) => {
    if (base !== mtimeMs) return { conflict: true }
    body = text
    return { mtimeMs: ++mtimeMs }
  })
  vi.stubGlobal('amadeusLocal', {})
  vi.stubGlobal('tangu', { writeHostFile })
  target = { name: 'Report.v2.md', load }
  await render({ path })
  vi.useFakeTimers()
  const editor = host.querySelector<HTMLTextAreaElement>('[data-editor]')!
  const edit = (text: string) => act(async () => {
    editor.value = text
    editor.dispatchEvent(new Event('input', { bubbles: true }))
    editor.setSelectionRange(2, 4)
  })
  const save = () => act(async () => { await vi.runOnlyPendingTimersAsync() })
  await edit('First edit')
  if (timing === 'after') await save()
  for (const ready of [false, true, false, true]) {
    await act(async () => { settled = ready; refresh() })
    expect(host.querySelector('[data-editor]')).toBe(editor)
    expect([editor.value, editor.selectionStart, editor.selectionEnd]).toEqual(['First edit', 2, 4])
  }
  expect(writeHostFile).toHaveBeenCalledTimes(timing === 'after' ? 1 : 0)
  if (timing === 'before') await save()
  await edit('Second edit')
  await save()
  expect(load).toHaveBeenCalledOnce()
  expect(writeHostFile.mock.calls).toEqual([[path, 'First edit', 10], [path, 'Second edit', 11]])
  expect(host.querySelector('.wsmd-banner')).toBeNull()
  await act(async () => { claimed = true; refresh() })
  expect(host.querySelector('[data-editor]')).toBeNull()
  expect(host.querySelector('[data-source]')).toBeTruthy()
  expect(load).toHaveBeenCalledTimes(2)
  await act(async () => { claimed = false; refresh() })
  expect(host.querySelector<HTMLTextAreaElement>('[data-editor]')?.value).toBe('Second edit')
})

it.each([true, false])('keeps compound Markdown read-only through discovery and async setup (claimed %s)', async (claim) => {
  inventory = complete = settled = claimed = false
  const writeHostFile = vi.fn()
  vi.stubGlobal('amadeusLocal', {})
  vi.stubGlobal('tangu', { writeHostFile })
  target = { name: 'Work.map.md', load: async () => ({ bytes: new TextEncoder().encode('Notes'), size: 5, mimeType: 'text/markdown' }) }
  await render({ path: '/Notes/Work.map.md' })
  const readOnly = () => {
    expect(host.querySelector('[data-source]')).toBeTruthy()
    expect(host.querySelector('[data-editor]')).toBeNull()
  }
  readOnly()
  await act(async () => { inventory = true; refresh() })
  readOnly()
  await act(async () => { complete = true; refresh() })
  readOnly()
  await act(async () => { claimed = claim; settled = true; refresh() })
  if (claim) readOnly()
  else expect(host.querySelector('[data-editor]')).toBeTruthy()
  await act(async () => root.render(null))
  expect(writeHostFile).not.toHaveBeenCalled()
})

describe('WsFileView × 瞬态 target 的失败态仍给下载位', () => {
  it('预览超限(tooLarge):正文区有「下载」,点它调 target.download', async () => {
    const download = vi.fn()
    target = { name: 'big.docx', load: async () => ({ tooLarge: true, size: 9 * 1024 * 1024 }), download }
    await render({ tkey: 't1', name: 'big.docx' })
    const btn = bodyDownload()
    expect(btn).not.toBeNull()
    btn!.click()
    expect(download).toHaveBeenCalledTimes(1)
  })

  it('预览读取失败(对方离线 / 超时):正文区同样有「下载」', async () => {
    const download = vi.fn()
    target = { name: 'report.docx', load: async () => { throw new Error('hostfile HTTP 504') }, download }
    await render({ tkey: 't2', name: 'report.docx' })
    const btn = bodyDownload()
    expect(btn).not.toBeNull()
    btn!.click()
    expect(download).toHaveBeenCalledTimes(1)
  })

  it('没有下载能力的 target:失败态不凭空长出按钮', async () => {
    target = { name: 'x.docx', load: async () => { throw new Error('boom') } }
    await render({ tkey: 't3', name: 'x.docx' })
    expect(bodyDownload()).toBeNull()
  })
})

describe('WorkspaceFilePreview(浮层预览)× 失败态仍给下载位', () => {
  const mount = async (t: PreviewTarget): Promise<void> => {
    await act(async () => root.render(React.createElement(WorkspaceFilePreview, { target: t, onClose: () => {} })))
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
  }
  it('tooLarge:正文区有「下载」', async () => {
    const download = vi.fn()
    await mount({ name: 'big.docx', load: async () => ({ tooLarge: true, size: 9 * 1024 * 1024 }), download })
    bodyDownload()!.click()
    expect(download).toHaveBeenCalledTimes(1)
  })

  it('读取失败:正文区同样有「下载」', async () => {
    const download = vi.fn()
    await mount({ name: 'gone.docx', load: async () => { throw new Error('hostfile HTTP 504') }, download })
    expect(host.querySelector('.wsfile-body')?.textContent).toContain('加载失败')
    const btn = bodyDownload()
    expect(btn).not.toBeNull()
    btn!.click()
    expect(download).toHaveBeenCalledTimes(1)
  })
})
