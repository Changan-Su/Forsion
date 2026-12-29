// @vitest-environment happy-dom
import { act, createElement, startTransition, useLayoutEffect, useRef } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useApp } from '../../stores/appStore'
import '../../tangu/store/standalone'
import type { TranscriptPage } from '../../tangu/store/tanguSlice'
import type { UiMessage } from '../../types'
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
