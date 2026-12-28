import { describe, expect, it, vi } from 'vitest'
import { getNativeRecord, nativeFeed, type NativeRecord } from '../../amadeus/plugins/nativeRecords'
import { parseDeepLink } from '../../deepLinkPlan'
import { activityLink, parseActivityTarget, type ActivityTarget } from './references'

describe('desktop activity references', () => {
  it('round-trips only the locator through the app resolver', () => {
    const targets: ActivityTarget[] = [
      {letter:'cloud:abc'}, {letter:'f'.repeat(32),mailbox:'a'.repeat(64)},
      {session:'dm-001',message:'msg:1'}, {session:'pending'}, {recipient:'uid',event:'event-1'},
    ]
    for (const target of targets) {
      const plan = parseDeepLink(activityLink(target))
      expect(plan?.kind === 'view' && plan.view === 'activity' && parseActivityTarget(plan.params)).toEqual(target)
    }
    const invalid: Record<string,string>[] = [{message:'alone'},{session:'../s'}, {letter:'x',mailbox:'abc'},
      {session:'s',action:'approve'}, {event:'e',recipient:'u',letter:'l'}, {recipient:'u'}, {session:'..'}]
    for (const bad of invalid) {
      expect(parseActivityTarget(bad)).toBeNull()
    }
  })

  it('shares a live subscription, drops stale publications and never exports actions or receipt state', () => {
    const stop = vi.fn()
    const callbacks: ((rows:NativeRecord[]|null) => void)[] = []
    const feed = nativeFeed('mail',()=> 'Inbox',publish => {callbacks.push(publish);return stop})
    const key = JSON.stringify(['plugin:core-activity:mail','id'])
    const item = {id:'id',title:'Message',category:'chat',from:'a',to:'b',unread:true,link:'link',open:vi.fn()}
    const a = vi.fn(), b = vi.fn()
    const offA = feed.subscribe(a)
    callbacks[0]([item,item])
    const offB = feed.subscribe(b)
    expect(callbacks).toHaveLength(1)
    expect(b).toHaveBeenLastCalledWith([{id:'id',title:'Message',date:undefined}])
    expect(getNativeRecord(feed,key)).toBe(item)
    expect(getNativeRecord({...feed},key)).toBeUndefined()
    expect(item.open).not.toHaveBeenCalled()
    offA()
    expect(stop).not.toHaveBeenCalled()
    callbacks[0](null)
    expect(b).toHaveBeenLastCalledWith(null)
    expect(getNativeRecord(feed,key)).toBeUndefined()
    offB()
    expect(stop).toHaveBeenCalledOnce()
    const off = feed.subscribe(a)
    callbacks[0]([item])
    expect(a).toHaveBeenLastCalledWith(null)
    callbacks[1]([])
    expect(a).toHaveBeenLastCalledWith([])
    off()
  })
})
