// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useApp } from '../stores/appStore'
import { OrgJoinDialog } from './OrgJoinDialog'
import { useLocalUnits } from './localUnits'

const PLAN = { tier: 'basic', name: { zh: '基础版', en: 'Basic' }, currency: 'CNY', seatPriceMonthly: 30, minSeats: 3, trialDays: 14 }
let root: Root, host: HTMLElement
let replies: Record<string, { status: number; json?: unknown }>
const cloudFetch = vi.fn(async ({ path, method }: { path: string; method?: string; body?: unknown }) => replies[`${method ?? 'GET'} ${path}`] ?? { status: 404 })
const switchTo = vi.fn(async () => ({ ok: true }))
const openExternal = vi.fn(async (_url: string) => ({ ok: true }))
const onClose = vi.fn(), toast = vi.fn()
const q = <T extends HTMLElement>(s: string) => host.querySelector<T>(s)
const click = (s: string) => act(async () => { q(s)!.click() })
const type = (s: string, v: string) => act(async () => {
  const el = q<HTMLInputElement>(s)!
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, v)
  el.dispatchEvent(new Event('input', { bubbles: true }))
})
const mount = () => act(async () => { root.render(<OrgJoinDialog onClose={onClose} toast={toast} />) })
const roster = (state: string) => act(async () => {
  useLocalUnits.setState({ snapshot: { self: { kind: 'default' }, registry: 'ok', defaultParent: '', defaultParentDisplay: '', units: [
    { id: 'u1', name: 'Acme', icon: '', path: '', displayPath: '', state: state as 'stopped', current: false, org: { id: 'o1', accountId: 'a' } },
  ] } })
})

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  for (const f of [cloudFetch, switchTo, openExternal, onClose, toast]) f.mockClear()
  replies = { 'GET /org/me': { status: 200, json: { launched: true, canTrial: true, plans: [PLAN], orgs: [] } } }
  window.tangu = { cloudFetch, openExternal, localUnits: { switchTo, list: vi.fn(async () => null), onChanged: () => () => {} } } as never
  useApp.setState({ desktopConfig: { cloudUrl: 'https://cloud.example' } as never })
  useLocalUnits.setState({ snapshot: null })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); delete (window as { tangu?: unknown }).tangu })

describe('join or create an organization', () => {
  it('joins, waits for its own Unit, then offers to switch', async () => {
    replies['POST /org/join'] = { status: 200, json: { org: { id: 'o1', name: 'Acme' } } }
    await mount()
    await type('[data-org="code"]', ' abcd2345 ')
    await click('[data-org="join"]')
    expect(cloudFetch).toHaveBeenCalledWith({ path: '/org/join', method: 'POST', body: { code: 'ABCD2345' } })
    expect(q('[data-org="go"]')).toBeNull()
    await roster('mismatch')
    expect(q('[data-org="go"]')).toBeNull()
    await roster('stopped')
    await click('[data-org="go"]')
    expect(onClose).toHaveBeenCalled()
    expect(switchTo).toHaveBeenCalledWith('u1', expect.anything())
  })
  it('a malformed code never leaves the computer; a refused one says why and can be corrected', async () => {
    replies['POST /org/join'] = { status: 409, json: { error: 'seats_full' } }
    await mount()
    await type('[data-org="code"]', 'no')
    await click('[data-org="join"]')
    expect(q('[role="alert"]')).not.toBeNull()
    expect(cloudFetch).toHaveBeenCalledTimes(1)
    await type('[data-org="code"]', 'ABCD2345')
    expect(q('[role="alert"]')).toBeNull()
    await click('[data-org="join"]')
    expect(q('[role="alert"]')!.textContent).toMatch(/席位|seats/)
  })
  it('creates on trial without a payment page', async () => {
    replies['POST /org'] = { status: 201, json: { org: { id: 'o1', name: 'Acme' } } }
    await mount()
    await click('[data-org-mode="create"]')
    await type('[data-org="name"]', 'Acme')
    await click('[data-org="create"]')
    expect(cloudFetch).toHaveBeenCalledWith(expect.objectContaining({ path: '/org', body: expect.objectContaining({ name: 'Acme', tier: 'basic' }) }))
    expect(openExternal).not.toHaveBeenCalled()
    expect(q('[data-org-dialog="joined"]')).not.toBeNull()
  })
  it('without a trial it opens the existing payment page with a one-time code and creates nothing itself', async () => {
    replies['GET /org/me'].json = { launched: true, canTrial: false, plans: [PLAN], orgs: [] }
    replies['POST /auth/handoff'] = { status: 200, json: { code: 'once' } }
    await mount()
    await click('[data-org-mode="create"]')
    await type('[data-org="name"]', 'A & B')
    await click('[data-org="create"]')
    expect(openExternal).toHaveBeenCalledWith('https://cloud.example/pay?business=create&tier=basic&name=A+%26+B&code=once')
    expect(cloudFetch.mock.calls.some(([r]) => r.path === '/org')).toBe(false)
    expect(q('[data-org-dialog="paying"]')).not.toBeNull()
  })
  it('not open yet, or plans unreadable: no create button, joining still works', async () => {
    for (const reply of [{ status: 200, json: { launched: false, plans: [], orgs: [] } }, { status: 500 }]) {
      replies['GET /org/me'] = reply
      await act(async () => { root.unmount() })
      root = createRoot(host)
      await mount()
      await click('[data-org-mode="create"]')
      expect(q('[data-org="create"]')).toBeNull()
      await click('[data-org-mode="join"]')
      expect(q('[data-org="join"]')).not.toBeNull()
    }
  })
})
