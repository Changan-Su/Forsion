// @vitest-environment happy-dom
import React, { act, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import fc from 'fast-check'
import { expect, it, vi } from 'vitest'
import { useStreamReveal } from './streamReveal'

const motion = vi.hoisted(() => ({ reduced: false }))
vi.mock('@lcl/engine', () => ({ reducedMotion: () => motion.reduced }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ranges = new Map<string, Set<Range>>()

it('reuses text nodes between animation frames and invalidates them after a child replaces its DOM', async () => {
  let frame: FrameRequestCallback | undefined
  vi.stubGlobal('Highlight', class extends Set<Range> {})
  vi.stubGlobal('CSS', { highlights: ranges })
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frame = cb; return 1 })
  const walk = vi.spyOn(document, 'createTreeWalker')
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  function View({ text, streaming = true }: { text: string; streaming?: boolean }) {
    const ref = useRef<HTMLDivElement>(null)
    useStreamReveal(ref, streaming)
    return React.createElement('div', { ref }, React.createElement('div', { className: 't2-content' }, text))
  }
  const tick = (at: number) => { const cb = frame; frame = undefined; cb?.(at) }
  try {
    await act(async () => root.render(React.createElement(View, { text: 'old' })))
    expect(walk).toHaveBeenCalledTimes(1)
    await act(async () => root.render(React.createElement(View, { text: 'old new' })))
    tick(performance.now())
    const afterCommit = walk.mock.calls.length
    tick(performance.now() + 10); tick(performance.now() + 20)
    expect(walk.mock.calls.length).toBe(afterCommit)
    expect([...ranges.values()].flatMap((set) => [...set]).map((r) => r.toString()).join('')).toContain('new')

    // Lazy code highlighting/embeds can replace descendants without rendering View.
    const body = host.querySelector('.t2-content')!
    body.replaceChildren(document.createTextNode('old new'))
    tick(performance.now() + 30) // takeRecords also covers mutations before MO delivery.
    expect(walk.mock.calls.length).toBe(afterCommit + 1)
    for (const range of [...ranges.values()].flatMap((set) => [...set])) expect(body.contains(range.startContainer)).toBe(true)
    await act(async () => root.render(React.createElement(View, { text: 'old new', streaming: false })))
    tick(performance.now() + 40)
    body.replaceChildren(document.createTextNode('old new'))
    tick(performance.now() + 50)
    const closing = [...ranges.values()].flatMap((set) => [...set])
    expect(closing.length).toBeGreaterThan(0)
    for (const range of closing) expect(body.contains(range.startContainer)).toBe(true)
    tick(performance.now() + 1000)
  } finally {
    await act(async () => root.unmount())
    tick(performance.now() + 2000)
    host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals()
  }
})

it('0de8cddeb • bounds work on a stable animation frame by the active tail, regardless of prior text', async () => {
  let frame: FrameRequestCallback | undefined
  vi.stubGlobal('Highlight', class extends Set<Range> {})
  vi.stubGlobal('CSS', { highlights: ranges })
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frame = cb; return 1 })
  vi.spyOn(performance, 'now').mockReturnValue(1000)
  const textLength = vi.spyOn(CharacterData.prototype, 'length', 'get')
  const tick = (at: number) => { const cb = frame; frame = undefined; cb?.(at) }

  function View({ history, tail }: { history: number; tail: string[] }) {
    const ref = useRef<HTMLDivElement>(null)
    useStreamReveal(ref, true)
    return React.createElement('div', { ref },
      React.createElement('div', { className: 't2-content' },
        Array.from({ length: history }, (_, i) => React.createElement('span', { key: i }, 'old')),
        React.createElement('span', { key: 'empty', 'data-empty': '' }),
        tail.map((text, i) => React.createElement('span', { key: `tail-${i}` }, text))),
      React.createElement('aside', null, 'tool output'))
  }

  try {
    await fc.assert(fc.asyncProperty(
      fc.integer({ min: 150, max: 600 }),
      fc.array(fc.constantFrom('中', '🙂', 'abc', ' '.repeat(75)), { minLength: 2, maxLength: 8 }),
      fc.constantFrom('expires', 'reduced motion', 'detached'),
      async (history, delta, ends) => {
        const host = document.body.appendChild(document.createElement('div'))
        const root = createRoot(host)
        try {
          await act(async () => root.render(React.createElement(View, { history, tail: [] })))
          const empty = host.querySelector('[data-empty]')!
          empty.append(document.createTextNode(''))
          await act(async () => root.render(React.createElement(View, { history, tail: delta })))
          expect(frame).toBeDefined()
          // Consume the DOM changes from the commit before counting an unchanged frame.
          tick(1000)
          const painted = [...ranges.values()].flatMap(set => [...set])
          expect(painted).toHaveLength(1)
          expect(painted[0].toString()).toBe(delta.join('').slice(-220))
          textLength.mockClear()
          tick(1020)
          expect(textLength.mock.calls.length).toBeLessThanOrEqual(24)
          if (ends === 'reduced motion') motion.reduced = true
          if (ends === 'detached') host.remove()
          tick(ends === 'expires' ? 1240 : 1040)
          expect(frame).toBeUndefined()
          expect([...ranges.values()].every(set => set.size === 0)).toBe(true)
        } finally {
          await act(async () => root.unmount())
          tick(1250)
          motion.reduced = false
          host.remove()
        }
      },
    ), { seed: 12122026, numRuns: 25 })
  } finally {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})
