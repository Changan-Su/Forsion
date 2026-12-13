// @vitest-environment happy-dom
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { afterEach, expect, it, vi } from 'vitest'
import type { HostFactory, HostUsageSummary } from '../../../shared/pluginHostChannels'
import type { AmadeusPlugin } from '../amadeus/plugins/types'
import { createEffectScope } from '../amadeus/plugins/effectScope'
import { clearDevRecords, getDevRecord } from '../amadeus/plugins/devRecords'

let receive: (rows: HostUsageSummary, initial: boolean) => void
const grant = vi.fn()
const take = vi.fn(() => ({
  watch(listener: Parameters<HostFactory['watch']>[0]) { receive = listener },
  open: () => null, grant,
} as unknown as HostFactory))
Object.assign(window, { takePluginHost: take })
const { HostAccess } = await import('./AmadeusPluginsTab')
const { openHost, closeHost, hostGrant } = await import('../amadeus/plugins/hostRuntime')
const render = (dev: boolean, id = 'reader') => {
  const node = document.createElement('div')
  const root = createRoot(node)
  flushSync(() => root.render(createElement(HostAccess, { p: { id, dev } as AmadeusPlugin })))
  const html = node.innerHTML
  root.unmount()
  return html
}
const update = (count: number) => receive([
  { caller: { kind: 'inferred', id: 'reader' }, operation: 'peekPluginData', count },
  { caller: { kind: 'inferred', id: 'reader' }, operation: 'set', count: 2 },
  { caller: { kind: 'unknown' }, operation: 'readPluginData', count: 9 },
], false)
afterEach(() => {
  localStorage.clear()
  receive([], true)
  clearDevRecords('reader')
})

it('shows counts by operation only in developer mode or for a dev copy', () => {
  update(3)
  expect(render(false)).toBe('')
  expect(render(true)).toContain('data-plugin-host-legacy')
  localStorage.setItem('forsion_tangu_dev_mode', '1')
  const text = render(false)
  expect(text).toContain('peekPluginData，3 次')
  expect(text).toContain('set，2 次')
  expect(text).not.toContain('readPluginData')
  expect(render(true, 'target')).toBe('')
})

it('warns once per operation for the active dev copy and keeps updating counts', () => {
  const scope = createEffectScope('reader', () => {})
  openHost(scope, '1', true)
  update(1)
  update(2)
  expect(getDevRecord('reader').logs.filter(log => log.level === 'warn')).toHaveLength(2)
  expect(render(true)).toContain('peekPluginData，2 次')
  closeHost(scope)
})

it('claims once and uses the host grant for the settings and subscription overloads', async () => {
  expect(take).toHaveBeenCalledOnce()
  const old = vi.fn()
  const set = hostGrant({ set: old } as never)
  await set('reader', null)
  await set('reader', { notes: false }, { notes: true })
  expect(old).not.toHaveBeenCalled()
  expect(grant.mock.calls).toEqual([['set', 'reader', null], ['set', 'reader', { notes: false }, { notes: true }]])
})
