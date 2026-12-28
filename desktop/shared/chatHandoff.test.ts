import { describe, expect, it } from 'vitest'
import { normalizeChatHandoff, normalizeChatImages } from './chatHandoff'

const png = new Uint8Array([1])
describe('chat draft handed to the main window', () => {
  it('keeps known fields and names pictures', () => {
    expect(normalizeChatHandoff({ prompt: 'hi', agent: 'a', junk: 1, files: [{ bytes: png }, { bytes: png, mime: 'image/jpeg', name: 'a/b.jpg' }] }))
      .toEqual({ prompt: 'hi', agent: 'a', files: [{ name: 'image.png', mime: 'image/png', bytes: png }, { name: 'a b.jpg', mime: 'image/jpeg', bytes: png }] })
    expect(normalizeChatHandoff({ prompt: '', files: [{ bytes: png }] })).not.toBeNull()
  })
  it('refuses instead of dropping a picture silently', () => {
    expect(normalizeChatImages([{ bytes: png, mime: 'image/svg+xml' }])).toBeNull()
    expect(normalizeChatImages(Array(9).fill({ bytes: png }))).toBeNull()
    expect(normalizeChatImages([{ bytes: 'x' }])).toBeNull()
    expect(normalizeChatHandoff({ prompt: '  ' })).toBeNull()
  })
})
