import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  NOTEBOOK_SCROLL_PREF_KEY, effectiveNotebookView, readNotebookScrollPref, setNotebookScrollPref,
  subscribeNotebookScrollPref,
} from './notebookScroll'

const h = vi.hoisted(() => ({ values: new Map<string, string>(), listeners: new Map<string, Set<(event?: Event) => void>>() }))

beforeEach(() => {
  h.values.clear()
  h.listeners.clear()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => h.values.get(key) ?? null,
    setItem: (key: string, value: string) => { h.values.set(key, value) },
    removeItem: (key: string) => { h.values.delete(key) },
  })
  vi.stubGlobal('window', {
    addEventListener: (type: string, listener: (event?: Event) => void) => {
      const set = h.listeners.get(type) ?? new Set<(event?: Event) => void>()
      set.add(listener)
      h.listeners.set(type, set)
    },
    removeEventListener: (type: string, listener: (event?: Event) => void) => { h.listeners.get(type)?.delete(listener) },
    dispatchEvent: (event: Event) => { h.listeners.get(event.type)?.forEach((listener) => listener(event)); return true },
  })
})

describe('local notebook scroll preference', () => {
  it('defaults to follow and never writes while reading bad storage', () => {
    const set = vi.fn(() => { throw new Error('read only') })
    vi.stubGlobal('localStorage', { getItem: () => 'sideways', setItem: set })
    expect(readNotebookScrollPref()).toBe('follow')
    expect(set).not.toHaveBeenCalled()
  })

  it('stores only user changes and notifies this window and storage listeners', () => {
    const sameWindow = vi.fn()
    const otherWindow = vi.fn()
    const stop = subscribeNotebookScrollPref(sameWindow)
    h.listeners.get('storage')?.forEach((listener) => listener({ key: NOTEBOOK_SCROLL_PREF_KEY } as StorageEvent))
    expect(sameWindow).toHaveBeenCalledTimes(1)
    window.dispatchEvent({ type: 'storage', key: 'other.preference' } as unknown as Event)
    expect(sameWindow).toHaveBeenCalledTimes(1)
    window.dispatchEvent({ type: 'storage', key: null } as unknown as Event)
    expect(sameWindow).toHaveBeenCalledTimes(2)
    const stopOther = subscribeNotebookScrollPref(otherWindow)
    setNotebookScrollPref('vertical')
    expect(h.values.get(NOTEBOOK_SCROLL_PREF_KEY)).toBe('vertical')
    expect(readNotebookScrollPref()).toBe('vertical')
    expect(sameWindow).toHaveBeenCalledTimes(3)
    expect(otherWindow).toHaveBeenCalledTimes(1)
    stop()
    stopOther()
    setNotebookScrollPref('flip')
    expect(sameWindow).toHaveBeenCalledTimes(3)
    expect(otherWindow).toHaveBeenCalledTimes(1)
  })

  it('falls back to follow when storage cannot be used', () => {
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('denied') }, setItem: () => { throw new Error('denied') } })
    expect(readNotebookScrollPref()).toBe('follow')
    expect(() => setNotebookScrollPref('vertical')).not.toThrow()
    expect(readNotebookScrollPref()).toBe('follow')
  })
})

describe('effective notebook view', () => {
  it('uses the device choice, notebook choice, and unsupported marker distinctly', () => {
    expect(effectiveNotebookView('flip', 'vertical', true)).toEqual({ view: 'flip', from: 'device' })
    expect(effectiveNotebookView('vertical', 'flip', true)).toEqual({ view: 'vertical', from: 'device' })
    expect(effectiveNotebookView('follow', 'vertical', true)).toEqual({ view: 'vertical', from: 'notebook' })
    expect(effectiveNotebookView('follow', 'flip', true)).toEqual({ view: 'flip', from: 'notebook' })
    expect(effectiveNotebookView('vertical', 'flip', false)).toEqual({ view: 'flip', from: 'unsupported' })
    expect(effectiveNotebookView('flip', 'vertical', false)).toEqual({ view: 'flip', from: 'device' })
    expect(effectiveNotebookView('follow', 'vertical', false)).toEqual({ view: 'flip', from: 'unsupported' })
    expect(effectiveNotebookView('follow', 'flip', false)).toEqual({ view: 'flip', from: 'notebook' })
  })
})
