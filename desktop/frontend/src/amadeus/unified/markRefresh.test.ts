// @vitest-environment happy-dom
/** v4 笔记写成功过,离开时刷新一次 `@` 标记投影;没写过就不刷。 */
import { act, createElement, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const write = vi.fn()
vi.mock('../api', () => ({ amadeus: {
  get writeTextFile() { return write },
  listPages: async () => [],
  readTextFile: async () => 'Draft',
} }))
// 富文本输入换成 textarea;防抖、写盘和卸载冲洗都由 UnifiedPage 自己驱动。
vi.mock('../blocks/markdown/MarkdownBlock', async (original) => ({
  ...await original<typeof import('../blocks/markdown/MarkdownBlock')>(),
  MilkdownInner: ({ initial, onChange }: { initial: string; onChange(text: string): void }) =>
    createElement('textarea', { id: 'body', defaultValue: initial, onInput: (e: FormEvent<HTMLTextAreaElement>) => onChange(e.currentTarget.value) }),
}))
vi.mock('../../amadeusPlugins', () => ({ ensureAmadeusReady: () => {} }))

const { usePageStore } = await import('../store/pageStore')
const { useMdMarkStore } = await import('../store/mdMarkStore')
const { UnifiedPage } = await import('./UnifiedPage')

const load = vi.fn(async () => {})

async function mountPage() {
  const host = document.createElement('div')
  const root = createRoot(host)
  await act(async () => { root.render(createElement(UnifiedPage, { path: 'Work.md', initial: 'Draft', compact: true })) })
  return {
    unmount: () => act(async () => { root.unmount() }),
    edit: (text: string) => act(async () => {
      const input = host.querySelector<HTMLTextAreaElement>('#body')!
      input.value = text
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }),
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  write.mockReset().mockResolvedValue({ ok: true })
  load.mockClear()
  usePageStore.setState({ vaultRoot: 'Notes', activePage: null, activeNotePath: 'Work.md' })
  useMdMarkStore.setState({ load })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

it('写成功后离开刷新一次:自动保存时不刷,离开时等最后一次写盘完成再刷', async () => {
  const page = await mountPage()
  await page.edit('- [ ] A @2026-10-02')
  await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
  expect(write).toHaveBeenCalledTimes(1)
  expect(load).not.toHaveBeenCalled()

  let finish!: () => void
  write.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve }))
  await page.edit('- [ ] B @2026-10-02')
  await page.unmount()
  expect(write).toHaveBeenCalledTimes(2)
  expect(load).not.toHaveBeenCalled()
  await act(async () => { finish() })
  expect(load).toHaveBeenCalledExactlyOnceWith()
})

it('没有写入就离开不刷新', async () => {
  const page = await mountPage()
  await page.unmount()
  expect(write).not.toHaveBeenCalled()
  expect(load).not.toHaveBeenCalled()
})
