// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import { adoptSketchState, widgetSketchKey, readSketchState, saveSketchState, serializeSketchState, sketchStateKey } from './sketchState'

describe('sketch local presentation snapshots', () => {
  beforeEach(() => localStorage.clear())
  it('isolates sessions, calls and regenerated source, including false and zero', () => {
    const key = sketchStateKey('session-a:message', 'call', '<div>old</div>')
    saveSketchState(key, { selected: false, value: 0 })
    expect(readSketchState(key)).toEqual({ selected: false, value: 0 })
    expect(readSketchState(sketchStateKey('session-b:message', 'call', '<div>old</div>'))).toBeNull()
    expect(readSketchState(sketchStateKey('session-a:message', 'other-call', '<div>old</div>'))).toBeNull()
    expect(readSketchState(sketchStateKey('session-a:message', 'call', '<div>new</div>'))).toBeNull()
    saveSketchState(key, null)
    expect(readSketchState(key)).toBeNull()
  })
  it('recovers the chat snapshot across API spellings without replacing newer widget state', () => {
    const html = '<script>forsionSketch.load()</script>'
    const old = sketchStateKey('session:message', 'call', html)
    const key = widgetSketchKey('w_1', html)
    expect(key).toBe(widgetSketchKey('w_1', '  <script>forsionIntelligentUi.load()</script>\n'))
    expect(key).not.toBe(widgetSketchKey('w_2', html))
    expect(key).not.toBe(widgetSketchKey('w_1', '<p>other</p>'))
    saveSketchState(old, { input: 0 })
    expect(readSketchState(key, old)).toEqual({ input: 0 })
    adoptSketchState(key, old)
    expect(readSketchState(key)).toEqual({ input: 0 })
    saveSketchState(key, null)
    adoptSketchState(key, old)
    expect(readSketchState(key, old)).toBeNull()
    expect(readSketchState(old)).toEqual({ input: 0 })
  })
  it('rejects stale shared snapshots and preserves unreadable storage', () => {
    const key = widgetSketchKey('w_1', 'hello')
    expect(saveSketchState(key, 'first', 'null')).toBe(true)
    expect(saveSketchState(key, 'second', 'null')).toBe(false)
    expect(readSketchState(key)).toBe('first')
    expect(saveSketchState(key, 'second', JSON.stringify('first'))).toBe(true)
    localStorage.setItem('forsion_sketch_state_v1', '{')
    expect(saveSketchState(key, 'replacement', 'null')).toBe(false)
    expect(localStorage.getItem('forsion_sketch_state_v1')).toBe('{')
  })
  it('bounds UTF-8 bytes and rejects cycles without erasing the previous snapshot', () => {
    saveSketchState('one', { value: 42 })
    saveSketchState('one', { text: '图'.repeat(6000) })
    expect(readSketchState('one')).toEqual({ value: 42 })
    const cycle: any = {}; cycle.self = cycle
    expect(serializeSketchState(cycle)).toBeUndefined()
    expect(serializeSketchState(undefined)).toBeUndefined()
  })
  it('bounds total storage and retains most recently saved cards', () => {
    for (let i = 0; i < 60; i++) saveSketchState(`key-${i}`, i)
    expect(readSketchState('key-0')).toBeNull()
    expect(readSketchState('key-59')).toBe(59)
    expect(JSON.parse(localStorage.getItem('forsion_sketch_state_v1')!)).toHaveLength(48)
  })
  it('tolerates corrupt local storage', () => {
    localStorage.setItem('forsion_sketch_state_v1', '{bad')
    expect(readSketchState('a')).toBeNull()
  })
})
