// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const made = vi.hoisted(() => vi.fn(async (_path: string, _paper: Record<string, unknown>) => 'ok'))
vi.mock('@amadeus/store/notebookStore', async (orig) => ({ ...(await orig<object>()), createNotebookFiles: made }))
const { askNewBoard, lastBoardKind, NewBoardHost } = await import('./askNewBoard')
const { createBoard } = await import('../../amadeusNav')
const { CMDS } = await import('../../amadeusCommands')
const { usePageStore } = await import('../store/pageStore')
const { setLocaleGlobal } = await import('../../i18n')

const KEY = 'forsion_new_board_kind'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root
const q = <T extends HTMLElement>(s: string): T => document.querySelector<T>(s)!
const click = (el: HTMLElement): void => { act(() => el.click()) }
const pick = (kind: string): void => click(q(`.amx-kindpick-one[data-kind="${kind}"]`))
const chip = (text: string): void => click([...document.querySelectorAll<HTMLElement>('.amx-bs-chip')].find((b) => b.textContent === text)!)
const primary = (): HTMLButtonElement => q('.dialog-btn[data-primary]')
const cancel = (): void => click(q('.dialog-btn:not([data-primary])'))
const chosen = (): string | undefined => q('.amx-kindpick-one[aria-checked="true"]')?.dataset.kind
const input = (): HTMLInputElement => q('.dialog-input')
const type = (v: string): void => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), v)
  input().dispatchEvent(new Event('input', { bubbles: true }))
})
const open = (...a: Parameters<typeof askNewBoard>): ReturnType<typeof askNewBoard> => {
  let p!: ReturnType<typeof askNewBoard>
  act(() => { p = askNewBoard(...a) })
  return p
}

beforeEach(() => {
  setLocaleGlobal('zh')
  localStorage.clear()
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true }
  const el = document.body.appendChild(document.createElement('div'))
  root = createRoot(el)
  act(() => root.render(<NewBoardHost />))
})
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ''; made.mockClear(); vi.restoreAllMocks() })

describe('new whiteboard / notebook dialog', () => {
  it('starts on the canvas when nothing, or nothing usable, is remembered', async () => {
    for (const v of [null, '', 'paper', '{']) {
      if (v === null) localStorage.removeItem(KEY)
      else localStorage.setItem(KEY, v)
      expect(lastBoardKind()).toBe('canvas')
    }
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    expect(lastBoardKind()).toBe('canvas')
    vi.restoreAllMocks()
    const done = open('t')
    expect(chosen()).toBe('canvas')
    expect(document.querySelector('.amx-paperpick, .amx-bs-chip')).toBeNull()
    click(primary())
    expect(await done).toEqual({ kind: 'canvas', name: '未命名白板' })
  })

  it('remembers the kind on create, not on cancel', async () => {
    const first = open('t')
    pick('notebook')
    cancel()
    expect(await first).toBeNull()
    expect(localStorage.getItem(KEY)).toBeNull()
    const second = open('t')
    pick('notebook')
    click(primary())
    await second
    const third = open('t')
    expect(chosen()).toBe('notebook')
    cancel()
    await third
  })

  it('an untouched name follows the kind, a changed one stays; an empty one cannot be created', async () => {
    const done = open('t')
    pick('notebook')
    expect(input().value).toBe('未命名笔记本')
    pick('canvas')
    expect(input().value).toBe('未命名白板')
    type('  ')
    expect(primary().disabled).toBe(true)
    act(() => { input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    expect(chosen()).toBe('canvas') // 还开着
    type('会议')
    pick('notebook')
    expect(input().value).toBe('会议')
    cancel()
    await done
  })

  it('arrow keys move between the two kinds', async () => {
    const done = open('t')
    act(() => { q('.amx-kindpick-one[data-on]').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })) })
    expect(chosen()).toBe('notebook')
    expect((document.activeElement as HTMLElement).dataset.kind).toBe('notebook')
    cancel()
    await done
  })

  it('creates a landscape B4 notebook through createBoard', async () => {
    vi.spyOn(window, 'alert').mockImplementation(() => {})
    usePageStore.setState({ refreshStructure: async () => {} })
    let done!: Promise<string | null>
    act(() => { done = createBoard('课') })
    expect(q('.dialog-title').textContent).toBe('在「课」中新建白板笔记本')
    pick('notebook')
    chip('B4')
    chip('横向')
    type('化学')
    click(primary())
    expect(await done).toBe('课/化学.notebook.md')
    expect(window.alert).not.toHaveBeenCalled()
    expect(made).toHaveBeenCalledWith('课/化学.notebook.md', expect.objectContaining({ paper: 'B4', landscape: true }))
  })

  it('a second request starts over and cancels the first', async () => {
    const first = open('a')
    type('会议')
    const second = open('b', 'notebook')
    expect(await first).toBeNull()
    expect([input().value, chosen()]).toEqual(['未命名笔记本', 'notebook'])
    cancel()
    await second
  })

  it('Enter creates from the name and from a selected option, but not from an unselected one', async () => {
    const enter = (el: HTMLElement, init: KeyboardEventInit = {}): void => act(() => { el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init })) })
    const first = open('t')
    enter(input(), { isComposing: true })
    enter(q('.amx-kindpick-one[data-kind="notebook"]'))
    expect(chosen()).toBe('canvas') // still open
    enter(input())
    expect(await first).toEqual({ kind: 'canvas', name: '未命名白板' })
    const second = open('t')
    pick('notebook')
    enter(q('.amx-kindpick-one[data-on]'))
    expect(await second).toMatchObject({ kind: 'notebook', name: '未命名笔记本' })
    const third = open('t') // and the memory goes back to the canvas
    pick('canvas')
    enter(input())
    await third
    expect(localStorage.getItem(KEY)).toBe('canvas')
  })

  it('a name that is only slashes or the suffix cannot be created; a typed suffix is dropped', async () => {
    const done = open('t')
    for (const [kind, bad] of [['canvas', '/'], ['canvas', '.excalidraw.md'], ['notebook', '.notebook.md']]) {
      pick(kind)
      type(bad)
      expect(primary().disabled).toBe(true)
    }
    type('课/堂.notebook.md')
    click(primary())
    expect(await done).toMatchObject({ name: '课堂' })
  })

  it('the phone back button cancels', async () => {
    const done = open('t')
    act(() => { window.dispatchEvent(new CustomEvent('forsion:mobile-back', { cancelable: true })) })
    expect(await done).toBeNull()
  })

  it('the "New notebook" command preselects the notebook without changing what is remembered', () => {
    localStorage.setItem(KEY, 'canvas')
    usePageStore.setState({ vaultRoot: '/v' })
    act(() => { void CMDS.find((c) => c.id === 'amadeus-new-notebook')!.run() })
    expect(chosen()).toBe('notebook')
    cancel()
    expect(localStorage.getItem(KEY)).toBe('canvas')
  })
})
