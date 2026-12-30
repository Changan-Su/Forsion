import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useSpaceStore } from '@lcl/engine'
import { usePluginStore } from '@amadeus/plugins/pluginStore'
import { applyBusinessPlace, businessNoticeMayShow, pluginSetAside, useBusinessPlace } from './businessPlace'
import { pluginSpaceOwner } from './stores/spaceProgress'

const BIZ = 'market-b2ead7c2-6dbd-4223-9812-e18532407131'
beforeEach(() => {
  usePluginStore.setState({ plugins: [{ id: BIZ, name: '商业版', packageId: 'forsion-business' }, { id: 'other', name: 'Other' }] as never })
  pluginSpaceOwner.set('business', BIZ)
  useSpaceStore.setState({ activeSpaceId: 'tangu' })
  applyBusinessPlace({ state: 'here', unitIds: [] })
})

describe('businessPlace', () => {
  it('归组织那边以后只收商业版', () => {
    expect(pluginSetAside(BIZ)).toBe(false)
    applyBusinessPlace({ state: 'moved', unitIds: ['u1'] })
    expect(pluginSetAside(BIZ)).toBe(true)
    expect(pluginSetAside('other')).toBe(false)
  })
  it('正看着它的 Space:先不收,提醒照弹', () => {
    useSpaceStore.setState({ activeSpaceId: 'business' })
    applyBusinessPlace({ state: 'moved', unitIds: ['u1'] })
    expect(useBusinessPlace.getState().aside).toBe(false)
    expect(businessNoticeMayShow(BIZ, vi.fn())).toBe(true)
    useSpaceStore.setState({ activeSpaceId: 'tangu' })
    applyBusinessPlace(useBusinessPlace.getState())
    expect(useBusinessPlace.getState().aside).toBe(true)
  })
  it('还有没发出去的消息:入口留着,提醒归那边', () => {
    const kept = new Map([['forsion-business.outbox.o1.u:a', '[{}]']])
    vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null })
    applyBusinessPlace({ state: 'moved', unitIds: ['u1'], owner: { accountId: 'https://x::a', orgIds: ['o1'] } })
    expect(pluginSetAside(BIZ)).toBe(false)
    expect(businessNoticeMayShow(BIZ, vi.fn())).toBe(false)
    kept.clear()
    applyBusinessPlace(useBusinessPlace.getState())
    expect(pluginSetAside(BIZ)).toBe(true)
    vi.unstubAllGlobals()
  })
  it('等着的时候提醒压着:没接上补弹,接上了丢掉', () => {
    const a = vi.fn(); const b = vi.fn()
    applyBusinessPlace({ state: 'waiting', unitIds: [] })
    expect(businessNoticeMayShow(BIZ, a)).toBe(false)
    expect(businessNoticeMayShow('other', vi.fn())).toBe(true)
    applyBusinessPlace({ state: 'here', unitIds: [] })
    expect(a).toHaveBeenCalledTimes(1)
    applyBusinessPlace({ state: 'waiting', unitIds: [] })
    businessNoticeMayShow(BIZ, b)
    applyBusinessPlace({ state: 'moved', unitIds: ['u1'] })
    applyBusinessPlace({ state: 'here', unitIds: [] })
    expect(b).not.toHaveBeenCalled()
  })
})
