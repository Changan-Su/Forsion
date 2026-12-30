// @vitest-environment happy-dom
import { act, createElement, startTransition, useLayoutEffect, useRef } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useApp } from '../../stores/appStore'
import '../../tangu/store/standalone'
import type { TranscriptPage } from '../../tangu/store/tanguSlice'
import type { UiMessage } from '../../types'
import { trackChatReading } from './chatReadingPosition'
import { useResettableState } from './useResettableState'
import { useTranscriptWindow } from './useTranscriptWindow'

const initial = useApp.getState()
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  root = createRoot(document.createElement('div'))
})
afterEach(async () => {
  await act(async () => root.unmount())
  useApp.setState(initial, true)
  vi.unstubAllGlobals()
})

it('clears a queued edit even when the last committed value is still empty', async () => {
  let edit: (value: string) => void, seen = ''
  function Probe({ id }: { id: string }) {
    const [value, set, reset] = useResettableState('')
    useLayoutEffect(reset, [id, reset])
    useLayoutEffect(() => { edit = set; seen = value })
    return null
  }
  await act(async () => root.render(createElement(Probe, { id: 'a' })))
  await act(async () => {
    startTransition(() => edit('previous'))
    flushSync(() => root.render(createElement(Probe, { id: 'b' })))
  })
  expect(seen).toBe('')
})

it('ignores stale pages and avoids a second render for an empty card response', async () => {
  const row = (id: string, timestamp = 10): UiMessage => ({ id, timestamp, role: 'user', content: id, status: 'done' })
  const pending: Array<(page: TranscriptPage) => void> = []
  const page = (id: string) => ({ ids: [id], versions: {}, older: true, newer: false, missing: false })
  useApp.setState({
    historyTail: page,
    readTranscriptPage: () => new Promise<TranscriptPage>(resolve => pending.push(resolve)),
  })
  let view!: ReturnType<typeof useTranscriptWindow>, renders = 0
  function Probe({ id }: { id: string }) {
    view = useTranscriptWindow(id, [row(id)], undefined, useRef(null), useRef(true))
    renders++
    return null
  }
  const open = (id: string) => act(async () => root.render(createElement(Probe, { id })))
  const deliver = (messages: UiMessage[]) => act(async () => pending.shift()!({ messages, page: page('older') }))
  await open('a')
  await act(async () => view.earlier())
  await open('b')
  const before = renders
  await deliver([row('stale-card')])
  await deliver([row('stale-page')])
  await deliver([])
  expect(renders).toBe(before)
  expect(view.cardRows).toEqual([row('b')])
  expect(view.rows).toEqual([row('b')])
  await open('a')
  await deliver([row('card', 1)])
  expect(view.cardRows.map(m => m.id)).toEqual(['card', 'a'])
  await act(async () => view.earlier())
  await deliver([row('older', 2)])
  expect(view.rows.map(m => m.id)).toEqual(['older', 'a'])
})

it('measures only paged streams and uses the post-layout position for the first upward scroll', async () => {
  const el = document.body.appendChild(document.createElement('div'))
  let y = 100
  const read = vi.fn(() => y)
  Object.defineProperties(el, { scrollTop: { get: read }, clientHeight: { value: 200 } })
  const fetchPage = vi.fn(async () => ({ messages: [] }))
  useApp.setState({
    historyTail: id => ({ ids: [id], versions: {}, older: id === 'paged', newer: false, missing: false }),
    readTranscriptPage: fetchPage,
  })
  const stream = { current: el }, follow = { current: true }
  function Probe({ id }: { id: string }) {
    useTranscriptWindow(id, [], undefined, stream, follow)
    useLayoutEffect(() => {
      const controller = trackChatReading(id, el, follow)
      controller.save()
      read.mockClear()
      y = 150 // Layout moved the bottom after saving 100, before the passive listener attached.
      return () => controller.dispose()
    }, [id])
    return null
  }
  const open = (id: string) => act(async () => root.render(createElement(Probe, { id })))
  try {
    await open('full')
    el.dispatchEvent(new WheelEvent('wheel', { deltaY: -1 }))
    el.dispatchEvent(new Event('scroll'))
    expect(read).not.toHaveBeenCalled()

    y = 100
    await open('paged')
    follow.current = false
    y = 120
    await act(async () => { el.dispatchEvent(new Event('scroll')) })
    expect(fetchPage).toHaveBeenCalledWith('paged', { beforeId: 'paged' })
    fetchPage.mockClear()
    y = 130
    await act(async () => { el.dispatchEvent(new Event('scroll')) })
    expect(fetchPage).not.toHaveBeenCalled()
    await act(async () => { el.dispatchEvent(new WheelEvent('wheel', { deltaY: -1 })) })
    expect(fetchPage).toHaveBeenCalledWith('paged', { beforeId: 'paged' })
  } finally { el.remove() }
})
