import { describe, expect, it, vi } from 'vitest'

vi.mock('../stores/appStore', () => ({ useApp: () => undefined }))

import { homeIdentityPending } from './homeAccount'

const base = { authInfo: null, authAsked: false, cfgLoaded: true, desktopMode: 'managed' }

describe('homeIdentityPending', () => {
  it('waits while a managed engine has not answered yet', () => {
    expect(homeIdentityPending(base)).toBe(true)
    expect(homeIdentityPending({ ...base, cfgLoaded: false, desktopMode: 'external' })).toBe(true)
  })
  it('stops waiting once the answer arrived, or the question was asked and got nothing', () => {
    expect(homeIdentityPending({ ...base, authInfo: { accountId: null } })).toBe(false)
    expect(homeIdentityPending({ ...base, authAsked: true })).toBe(false)
  })
  it('never waits with an external engine: the question may never be asked there', () => {
    expect(homeIdentityPending({ ...base, desktopMode: 'external' })).toBe(false)
  })
})
