import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { peekLetter, registerLetterPeek, useInbox } from './inboxStore'

describe('peekLetter: open the activity mini window on one letter', () => {
  let off: (() => void) | null = null
  beforeEach(() => { useInbox.setState({ messages: [{ id: 'm1' }], archived: [{ id: 'old' }] } as never) })
  afterEach(() => { off?.(); off = null })

  it('falls back when no activity bell registered (Mini window, detached window)', () => {
    expect(peekLetter('m1')).toBe(false)
  })

  it('hands the letter to the bell and reports success', () => {
    const seen: Array<{ id: string; title?: string }> = []
    off = registerLetterPeek(l => { seen.push(l); return true })
    expect(peekLetter('m1', 'Hello')).toBe(true)
    expect(peekLetter('old')).toBe(true)
    expect(seen).toEqual([{ id: 'm1', title: 'Hello' }, { id: 'old', title: undefined }])
  })

  it('falls back for a letter the local inbox does not hold', () => {
    const handler = vi.fn(() => true)
    off = registerLetterPeek(handler)
    expect(peekLetter('missing')).toBe(false)
    expect(handler).not.toHaveBeenCalled()
  })

  it('falls back when the bell declines (hidden or closing)', () => {
    off = registerLetterPeek(() => false)
    expect(peekLetter('m1')).toBe(false)
  })

  it('unregistering only removes its own handler', () => {
    const first = registerLetterPeek(() => true)
    off = registerLetterPeek(() => true)
    first()
    expect(peekLetter('m1')).toBe(true)
    off()
    off = null
    expect(peekLetter('m1')).toBe(false)
  })
})
