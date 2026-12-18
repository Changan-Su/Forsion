// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useRibbonStore, useSpaceStore, type SpaceDefinition } from '@lcl/engine'

const launched = vi.hoisted(() => [] as string[])
vi.mock('../objects/space', () => ({ launchSpace: (id: string) => launched.push(id), spaceRef: (id: string) => ({ type: 'space', id }) }))
vi.mock('@amadeus/components/askString', () => ({ askString: vi.fn() }))

import { HomeSpaces } from './HomeSpaces'
import { homeSpacesKey, writeHomeSpacesPref } from './homeSpacesPref'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const sp = (id: string): SpaceDefinition => ({ id, name: id, build() {} } as unknown as SpaceDefinition)
const ACCOUNT = 'person'
let root: Root | null = null
let host: HTMLDivElement
let width = 0

function setSpaces(ids: string[]): void {
  useSpaceStore.setState({ spaces: ['home', ...ids].map(sp) })
  useRibbonStore.setState({ items: [], order: ['space:home', ...ids.map((id) => `space:${id}`)], bottomOrder: [], folders: [], commandItems: [], commandIcons: {} })
}

function render(account = ACCOUNT): void {
  act(() => {
    root = createRoot(host)
    root.render(<HomeSpaces account={account} />)
  })
}
const tiles = (): string[] => [...host.querySelectorAll('.home-spaces-grid .hp-tile')].map((e) => e.getAttribute('data-id') ?? '')

beforeEach(() => {
  localStorage.clear()
  launched.length = 0
  width = 0
  host = document.createElement('div')
  document.body.appendChild(host)
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get() { return (this as HTMLElement).classList.contains('home-spaces-grid') ? width : 0 } })
})
afterEach(() => {
  act(() => root?.unmount())
  root = null
  host.remove()
})

describe('主页「Space」一节', () => {
  it('有 Space:标题带个数,格子 = homeShelf 顶层(排掉主页自己)', () => {
    setSpaces(['tangu', 'amadeus', 'calendar'])
    render()
    expect(host.querySelector('.home-spaces-head h2')?.textContent).toContain('3')
    expect(tiles()).toEqual(['space:tangu', 'space:amadeus', 'space:calendar'])
  })

  it('没有 Space(只剩主页自己):整节不出现', () => {
    setSpaces([])
    render()
    expect(host.querySelector('.home-spaces')).toBeNull()
  })

  it('开关关掉不渲染;按账号分键,别的账号不受影响', () => {
    setSpaces(['tangu'])
    writeHomeSpacesPref(ACCOUNT, { show: false })
    render()
    expect(host.querySelector('.home-spaces')).toBeNull()
    act(() => writeHomeSpacesPref(ACCOUNT, { show: true }))
    expect(host.querySelector('.home-spaces')).not.toBeNull()
    expect(localStorage.getItem(homeSpacesKey('other'))).toBeNull()
  })

  it('偏好读不了(坏 JSON)按缺省显示,不写回', () => {
    setSpaces(['tangu'])
    localStorage.setItem(homeSpacesKey(ACCOUNT), '{broken')
    render()
    expect(host.querySelector('.home-spaces')).not.toBeNull()
    expect(localStorage.getItem(homeSpacesKey(ACCOUNT))).toBe('{broken')
  })

  it('搜索只筛这一节,收纳夹里的成员也搜得到;回车打开第一个', () => {
    setSpaces(['tangu', 'amadeus', 'calendar'])
    useRibbonStore.getState().addFolder('top', 'Work')
    const folder = useRibbonStore.getState().folders[0]!.id
    useRibbonStore.getState().moveIntoFolder(folder, 'space:calendar')
    render()
    expect(tiles()).toContain(folder)
    const input = host.querySelector<HTMLInputElement>('.home-spaces-search input')!
    act(() => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      set.call(input, 'cal')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(tiles()).toEqual(['space:calendar'])
    act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    expect(launched).toEqual(['calendar'])
  })

  it('超过两行折叠,给「展开全部」;展开状态记进本机偏好', () => {
    width = 82 * 3 + 6 * 2 // 一行 3 格 → 两行 6 格
    setSpaces(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'])
    render()
    expect(tiles()).toHaveLength(6)
    const more = host.querySelector<HTMLButtonElement>('.home-spaces-more')!
    expect(more.textContent).toContain('8')
    act(() => more.click())
    expect(tiles()).toHaveLength(8)
    expect(JSON.parse(localStorage.getItem(homeSpacesKey(ACCOUNT))!)).toEqual({ show: true, expanded: true })
  })

  it('不超过两行时不给「展开全部」', () => {
    width = 82 * 3 + 6 * 2
    setSpaces(['a', 'b', 'c', 'd'])
    render()
    expect(tiles()).toHaveLength(4)
    expect(host.querySelector('.home-spaces-more')).toBeNull()
  })

  it('点收纳夹就地弹层,点成员进 Space', () => {
    setSpaces(['tangu', 'calendar'])
    useRibbonStore.getState().addFolder('top', 'Work')
    const folder = useRibbonStore.getState().folders[0]!.id
    useRibbonStore.getState().moveIntoFolder(folder, 'space:calendar')
    render()
    act(() => host.querySelector<HTMLButtonElement>(`[data-id="${folder}"]`)!.click())
    const pop = host.querySelector('.home-spaces-pop')!
    expect(pop.textContent).toContain('Work')
    act(() => pop.querySelector<HTMLButtonElement>('[data-id="space:calendar"]')!.click())
    expect(launched).toEqual(['calendar'])
    expect(host.querySelector('.home-spaces-pop')).toBeNull()
  })
})
