// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../i18n.generated'
import { LocaleProvider, setLocaleGlobal, translate } from '../i18n'
import { useVaultSyncRaw } from '../sync/vaultSyncStore'
import type { VaultSyncGet } from '../sync/v2/types'
import { SyncSettings } from './SyncSettings'

vi.mock('../sync/vaultSyncStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../sync/vaultSyncStore')>()
  return { ...actual, ensureVaultSyncSubscribed: vi.fn(), refreshVaultSync: vi.fn() }
})

const compat = { version: 2, mode: 'compat', compatReason: 'channel-missing' } as unknown as VaultSyncGet
let reply: unknown
let host: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  setLocaleGlobal('zh')
  reply = { ok: true, value: compat }
  useVaultSyncRaw.setState({ v2: null, legacy: {}, legacyStop: null })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  window.tangu = {
    cloudInvoke: vi.fn(async (channel: string) => {
      if (channel === 'vaultsync:get') return reply
      throw new Error('Fixture channel not available')
    }),
  } as unknown as Window['tangu']
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  delete window.tangu
  vi.unstubAllGlobals()
})

const renderSync = () => act(async () => root.render(React.createElement(LocaleProvider, {
  children: React.createElement(SyncSettings, {
    legacy: React.createElement('div', { 'data-legacy': true }, React.createElement('button', { type: 'button' }, 'Pick folder')),
    drive: React.createElement('div', { 'data-drive': true }),
  }),
})))

describe('legacy stop on the sync settings page', () => {
  it('shows the stop notice instead of the legacy controls in compat mode, keeping host drives', async () => {
    useVaultSyncRaw.setState({ legacyStop: { noticeId: 'n1', delivered: true } })
    await renderSync()
    const notice = host.querySelector('[data-ssync-legacy-stop-notice]')
    expect(notice?.textContent).toContain(translate('ssync.legacy.disabled.title'))
    expect(notice?.textContent).toContain(translate('ssync.legacy.disabled.desc'))
    expect(host.querySelector('[data-legacy]')).toBeNull()
    expect([...host.querySelectorAll('button')].some((b) => b.textContent === 'Pick folder')).toBe(false)
    expect(host.querySelector('[data-drive]')).not.toBeNull()
  })

  it('shows the stop notice when Extend is off too', async () => {
    reply = { ok: false, error: 'extend_unavailable' }
    useVaultSyncRaw.setState({ legacyStop: { noticeId: 'n2', delivered: false } })
    await renderSync()
    expect(host.querySelector('[data-ssync-legacy-stop-notice]')).not.toBeNull()
    expect(host.querySelector('[data-legacy]')).toBeNull()
  })

  it('state-unreadable keeps the read-only retry block ahead of the stop notice', async () => {
    reply = { ok: true, value: { ...compat, compatReason: 'state-unreadable' } }
    useVaultSyncRaw.setState({ legacyStop: { noticeId: 'n3', delivered: true } })
    await renderSync()
    expect(host.querySelector('[data-compat-reason="state-unreadable"]')?.textContent).toContain(translate('ssync.unreadable.title'))
    expect([...host.querySelectorAll('button')].some((b) => b.textContent === translate('ssync.retry'))).toBe(true)
    expect(host.querySelector('[data-ssync-legacy-stop-notice]')).toBeNull()
    expect(host.querySelector('[data-legacy]')).toBeNull()
  })

  it('keeps the legacy page when nothing reported a stop', async () => {
    await renderSync()
    expect(host.querySelector('[data-ssync-legacy-stop-notice]')).toBeNull()
    expect(host.querySelector('[data-legacy]')).not.toBeNull()
  })
})
