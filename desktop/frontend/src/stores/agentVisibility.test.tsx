// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { NormalAgentDef } from '../types'
import { canChoosePortrait, displayAvatar, displayAccountOf, portraitKey } from '../services/musePortrait'
import { setHidden, useAgentVisibility, visibilityKey } from '../tangu/agentVisibility'

const focus = vi.hoisted(() => ({accountId: 'one', target: 'home'}))
vi.mock('../services/backendService', () => import('../services/musePortrait'))
vi.mock('../i18n', () => ({registerMessages: vi.fn()}))
vi.mock('./appStore', () => ({useApp: (select: (state: unknown) => unknown) => select({authInfo: focus})}))
vi.mock('../services/engine/targets', () => ({targetKeyOf: () => focus.target, useComposerRef: () => ({})}))
Object.assign(globalThis, {IS_REACT_ACT_ENVIRONMENT: true})

it('hides the default and Muse only on this account and target, leaving the catalog intact', async () => {
  const defs = Object.freeze([{slug: 'muse'}, {slug: 'xyra'}])
  function Probe() {
    const { hidden, toggle } = useAgentVisibility(defs)
    return <button onClick={() => toggle('muse')}>{[...hidden].join(',')}</button>
  }
  const el = document.createElement('div')
  const root = createRoot(el)
  const render = () => act(async () => root.render(<Probe/>))
  try {
    await render()
    await act(async () => el.querySelector('button')!.click())
    await act(async () => { setHidden(visibilityKey('one','home','xyra'),true) })
    expect(el.textContent).toBe('muse,xyra')
    focus.accountId = 'two'
    await render()
    expect(el.textContent).toBe('')
    focus.accountId = 'one'
    focus.target = 'unit'
    await render()
    expect(el.textContent).toBe('')
    focus.target = 'home'
    await render()
    await act(async () => el.querySelector('button')!.click())
    expect(el.textContent).toBe('xyra')
    expect(defs).toEqual([{slug:'muse'}, {slug:'xyra'}])
    localStorage.setItem('future','2')
    expect(setHidden('future', false)).toBe(false)
    expect(localStorage.getItem('future')).toBe('2')
  } finally { await act(async () => root.unmount()); localStorage.clear() }
})

it('requires explicit opt-in and a trusted blank system portrait, and prefers an existing image', async () => {
  const muse = {slug: 'muse', createdBy: 'system', legacyMusePortrait: true} as NormalAgentDef
  expect(displayAccountOf(null)).toBeUndefined()
  expect(displayAccountOf({loggedIn: false, accountId: null})).toBe('')
  expect(displayAccountOf({loggedIn: true, accountId: null})).toBeUndefined()
  const custom = vi.fn(async () => 'custom')
  expect(await displayAvatar(muse,'one',custom)).toBeNull()
  localStorage.setItem(portraitKey('one'), 'builtin')
  const url = await displayAvatar(muse,'one',custom)
  expect(url).toMatch(/^blob:/)
  URL.revokeObjectURL(url!)
  expect(await displayAvatar(muse,'two',custom)).toBeNull()
  expect(canChoosePortrait({...muse, legacyMusePortrait: undefined})).toBe(false)
  expect(canChoosePortrait({...muse, createdBy: 'user'})).toBe(false)
  expect(await displayAvatar({...muse,avatar:'avatar.png'},'one',custom)).toBe('custom')
  expect(custom).toHaveBeenCalledTimes(1)
  localStorage.clear()
})

it('uses the local profile only when a desktop has no account bridge', () => {
  const previous = window.tangu
  try {
    Object.defineProperty(window, 'tangu', {configurable: true, value: {platform: 'darwin'}})
    expect(displayAccountOf(null)).toBe('')
    Object.defineProperty(window, 'tangu', {configurable: true, value: {platform: 'darwin', authStatus: vi.fn()}})
    expect(displayAccountOf(null)).toBeUndefined()
  } finally { Object.defineProperty(window, 'tangu', {configurable: true, value: previous}) }
})
