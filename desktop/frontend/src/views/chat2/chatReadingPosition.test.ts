// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { captureChatPosition, chatReadingKey, readChatPosition, rememberChatPosition, restoreChatPosition, trackChatReading } from './chatReadingPosition'
function stream(prefixHeight = 0) {
  const root = document.body.appendChild(document.createElement('div'))
  Object.defineProperty(root, 'clientHeight', { value: 400 })
  Object.defineProperty(root, 'scrollHeight', { value: 1800 + prefixHeight })
  root.getBoundingClientRect = () => ({ top: 0, bottom: 400, height: 400 } as DOMRect)
  for (let i = 0; i < 4; i++) {
    const message = root.appendChild(document.createElement('div'))
    message.id = `tocmsg-m${i}`
    message.getBoundingClientRect = () => ({ top: prefixHeight + i * 400 - root.scrollTop, bottom: prefixHeight + (i + 1) * 400 - root.scrollTop, height: 400 } as DOMRect)
  }
  return root
}
afterEach(() => { document.body.replaceChildren(); delete document.documentElement.dataset.theme; vi.unstubAllGlobals() })
describe('conversation reading position', () => {
  it('finds the first visible row in a long chat without measuring the preceding transcript', () => {
    document.documentElement.dataset.theme = 'genesis-2'
    const root = stream()
    const column = document.createElement('div')
    column.className = 't2-stream-inner'
    root.replaceChildren(column)
    const heights = Array.from({ length: 1024 }, (_, i) => 40 + i % 73)
    let reads = 0, y = 0
    const starts = heights.map((height, i) => {
      const top = y
      y += height + 26
      const el = column.appendChild(document.createElement('div'))
      el.id = 'tocmsg-' + i
      el.getBoundingClientRect = () => {
        reads++
        return { top: top - root.scrollTop, bottom: top + height - root.scrollTop, height } as DOMRect
      }
      return top
    })
    column.appendChild(document.createElement('div')).className = 't2-thread-quota-slot'
    for (const i of [0, 715, 1023, 42, 1]) {
      for (const delta of [-27, -4, 0, 14]) {
        if (i === 0 && delta < 0) continue
        root.scrollTop = starts[i] + delta
        reads = 0
        const saved = captureChatPosition(root, false)
        expect(saved.messageId).toBe('tocmsg-' + i)
        expect(saved.offset).toBe(-delta || 0)
        expect(reads).toBeLessThanOrEqual(11)
      }
    }
    root.scrollTop = y
    expect(captureChatPosition(root, false).messageId).toBeUndefined()
    reads = 0
    captureChatPosition(root, true)
    expect(reads).toBe(0)
  })
  it('keeps DOM scan semantics when a disk theme reorders messages visually', () => {
    document.documentElement.dataset.theme = 'disk-theme'
    const root = stream(), column = document.createElement('div')
    column.className = 't2-stream-inner'
    column.append(...Array.from(root.children).reverse())
    root.append(column)
    root.scrollTop = 800
    expect(captureChatPosition(root, false)).toMatchObject({ messageId: 'tocmsg-m2', offset: 0 })
  })
  it('retains the visible message around history controls and replacement rows', () => {
    document.documentElement.dataset.theme = 'genesis-2'
    const root = stream(), column = document.createElement('div')
    column.className = 't2-stream-inner'
    column.append(...Array.from(root.children))
    root.append(column)
    const edit = document.createElement('div')
    column.insertBefore(edit, column.children[2])
    root.scrollTop = 805
    expect(captureChatPosition(root, false)).toMatchObject({ messageId: 'tocmsg-m2', offset: -5 })
    edit.remove()
    column.prepend(document.createElement('button'))
    root.scrollTop = 12
    expect(captureChatPosition(root, false)).toMatchObject({ messageId: 'tocmsg-m0', offset: -12 })
  })
  it('a remounted Space returns to the same message and offset after content above changes', () => {
    const key = chatReadingKey('reading', 'chat#1', 'session-1'), original = stream()
    original.scrollTop = 450
    const saved = captureChatPosition(original, false)
    expect(saved).toMatchObject({ messageId: 'tocmsg-m1', offset: -50 })
    rememberChatPosition(key, saved); original.remove()
    const returned = stream(200), follow = { current: true }, controller = trackChatReading(key, returned, follow)
    controller.restore(false)
    expect(follow.current).toBe(false)
    expect(returned.scrollTop).toBe(650)
    expect(captureChatPosition(returned, false).offset).toBe(-50)
    controller.dispose()
  })
  it('same conversation in two split Views keeps independent anchors', () => {
    const left = chatReadingKey('split', 'left', 'same'), right = chatReadingKey('split', 'right', 'same')
    const a = stream(), b = stream(); a.scrollTop = 100; b.scrollTop = 900
    rememberChatPosition(left, captureChatPosition(a, false)); rememberChatPosition(right, captureChatPosition(b, false))
    a.scrollTop = b.scrollTop = 0
    restoreChatPosition(a, readChatPosition(left)!); restoreChatPosition(b, readChatPosition(right)!)
    expect([a.scrollTop, b.scrollTop]).toEqual([100, 900])
  })
  it('a follower returns to the new bottom while an explicit search owns its destination', () => {
    const key = chatReadingKey('follow', 'chat', 'session')
    rememberChatPosition(key, { follow: true, top: 800, offset: 0 })
    const root = stream(300); restoreChatPosition(root, readChatPosition(key)!)
    expect(root.scrollTop).toBe(2100)
    const follows = { current: true }, controller = trackChatReading(key, root, follows, true)
    root.scrollTop = 100; controller.restore(false)
    expect(follows.current).toBe(false); expect(root.scrollTop).toBe(100); controller.dispose()
  })
  it('reuses a saved follow state without measuring the outgoing transcript', () => {
    const key = chatReadingKey('switch', 'chat', 'session')
    const root = document.body.appendChild(document.createElement('div'))
    const height = vi.fn(() => 400), top = vi.fn(() => 700)
    Object.defineProperties(root, { clientHeight: { get: height }, scrollTop: { get: top } })
    const observe = vi.fn()
    vi.stubGlobal('ResizeObserver', class { observe = observe; disconnect() {} })
    const controller = trackChatReading(key, root, { current: true })
    controller.save()
    expect(readChatPosition(key)?.follow).toBe(true)
    height.mockClear(); top.mockClear()
    controller.dispose()
    expect(height).not.toHaveBeenCalled()
    expect(top).not.toHaveBeenCalled()
    expect(observe).not.toHaveBeenCalled()
  })
  it('replaces a follow state with the latest reading anchor and can resume following', () => {
    const key = chatReadingKey('resume', 'chat', 'session'), root = stream(), follows = { current: true }
    const first = trackChatReading(key, root, follows)
    first.save()
    follows.current = false
    root.scrollTop = 450
    first.dispose()
    expect(readChatPosition(key)).toMatchObject({ follow: false, messageId: 'tocmsg-m1', offset: -50 })
    const second = trackChatReading(key, root, follows)
    second.cancel()
    follows.current = true
    second.dispose()
    expect(readChatPosition(key)?.follow).toBe(true)
  })
  it('manual scroll and search cancel correction, including delayed history', () => {
    for (const event of ['wheel', 'lcl:scroll-to-element']) {
      const key = chatReadingKey(event, 'chat', 'session')
      rememberChatPosition(key, { follow: false, messageId: 'tocmsg-m1', top: 420, offset: -20 })
      const root = stream(), controller = trackChatReading(key, root, { current: true })
      controller.restore(true); root.dispatchEvent(new Event(event)); root.scrollTop = 73; controller.restore(false)
      expect(root.scrollTop).toBe(73); expect(controller.restoring).toBe(false); controller.dispose()
    }
  })
  it('does not replace an anchor with zero geometry during unmount', () => {
    const key = chatReadingKey('unmount', 'chat', 'session'), root = stream(); root.scrollTop = 450
    rememberChatPosition(key, captureChatPosition(root, false))
    const controller = trackChatReading(key, root, { current: false })
    root.remove(); root.scrollTop = 0; controller.dispose()
    expect(readChatPosition(key)?.top).toBe(450)
  })
  it('resumes a restored background tab when its detached DOM becomes visible', () => {
    let resized: (() => void) | undefined
    const disconnect = vi.fn()
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { resized = callback }
      observe() {} disconnect = disconnect
    })
    const key = chatReadingKey('background', 'chat', 'session'), root = stream()
    rememberChatPosition(key, { follow: false, messageId: 'tocmsg-m1', top: 450, offset: -50 })
    root.remove()
    const controller = trackChatReading(key, root, { current: false })
    controller.restore(false)
    expect(root.scrollTop).toBe(0)
    document.body.appendChild(root); resized?.()
    expect(root.scrollTop).toBe(450)
    controller.cancel()
    expect(disconnect).toHaveBeenCalledOnce()
    controller.dispose()
  })
})
