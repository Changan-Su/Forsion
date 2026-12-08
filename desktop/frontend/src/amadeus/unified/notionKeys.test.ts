import { describe, expect, it } from 'vitest'
import { notionKeyOf, turnKeyHint } from './notionKeys'

const ev = (init: Partial<KeyboardEvent>): KeyboardEvent =>
  ({ metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false, key: '', code: '', ...init }) as KeyboardEvent

describe('notionKeyOf', () => {
  it('mac: ⌘⌥ digits turn blocks, ⌘⌥T folds all, ⌘⇧U goes to the parent', () => {
    expect(notionKeyOf(ev({ metaKey: true, altKey: true, code: 'Digit9', key: 'ª' }), true)).toEqual({ turn: 'page' })
    expect(notionKeyOf(ev({ metaKey: true, altKey: true, code: 'Numpad0', key: '0' }), true)).toEqual({ turn: 'text' })
    expect(notionKeyOf(ev({ metaKey: true, altKey: true, code: 'KeyT', key: '†' }), true)).toEqual({ foldAll: true })
    expect(notionKeyOf(ev({ metaKey: true, shiftKey: true, code: 'KeyU', key: 'U' }), true)).toEqual({ parent: true })
    // Ctrl+Shift is not a block key on mac
    expect(notionKeyOf(ev({ ctrlKey: true, shiftKey: true, code: 'Digit1', key: '!' }), true)).toBeNull()
  })

  it('windows / linux: Ctrl+Shift digits / T / U', () => {
    expect(notionKeyOf(ev({ ctrlKey: true, shiftKey: true, code: 'Digit4', key: '$' }), false)).toEqual({ turn: 'task' })
    expect(notionKeyOf(ev({ ctrlKey: true, shiftKey: true, code: 'Digit8', key: '*' }), false)).toEqual({ turn: 'code' })
    expect(notionKeyOf(ev({ ctrlKey: true, shiftKey: true, code: 'KeyT', key: 'T' }), false)).toEqual({ foldAll: true })
    expect(notionKeyOf(ev({ ctrlKey: true, shiftKey: true, code: 'KeyU', key: 'U' }), false)).toEqual({ parent: true })
    expect(notionKeyOf(ev({ metaKey: true, altKey: true, code: 'Digit1', key: '1' }), false)).toBeNull()
  })

  it('windows / linux: Ctrl+Alt digits only when a digit comes out (AltGr characters are typing)', () => {
    expect(notionKeyOf(ev({ ctrlKey: true, altKey: true, code: 'Digit2', key: '2' }), false)).toEqual({ turn: 'h2' })
    expect(notionKeyOf(ev({ ctrlKey: true, altKey: true, code: 'Digit7', key: '{' }), false)).toBeNull()
  })

  it('ignores composition and extra modifiers', () => {
    expect(notionKeyOf(ev({ metaKey: true, altKey: true, code: 'Digit1', isComposing: true }), true)).toBeNull()
    expect(notionKeyOf(ev({ metaKey: true, altKey: true, shiftKey: true, code: 'Digit1' }), true)).toBeNull()
    expect(notionKeyOf(ev({ ctrlKey: true, shiftKey: true, altKey: true, code: 'Digit1', key: '1' }), false)).toBeNull()
  })
})

describe('turnKeyHint', () => {
  it('labels the keyed kinds per platform and leaves the rest blank', () => {
    expect(turnKeyHint('page', true)).toBe('⌘⌥9')
    expect(turnKeyHint('bullet', false)).toBe('Ctrl+Shift+5')
    expect(turnKeyHint('quote', true)).toBeNull()
  })
})
