import { describe, expect, it, vi } from 'vitest'
import { StructureEchoLedger, type StructureEvent } from './watcher'

const root = 'Notes'
const removed: StructureEvent = { path: 'A.md', kind: 'unlink' }

describe('structure watcher echo ledger', () => {
  it('accepts each exact key once and only for its own operation', async () => {
    const ledger = new StructureEchoLedger()
    let matched: Promise<boolean> | undefined
    await ledger.run(root, [removed], async () => {
      expect(ledger.match('Work', 'A.md', 'unlink')).toBeUndefined()
      expect(ledger.match(root, 'B.md', 'unlink')).toBeUndefined()
      expect(ledger.match(root, 'A.md', 'unlinkDir')).toBeUndefined()
      matched = ledger.match(root, 'A.md', 'unlink')
      expect(ledger.match(root, 'A.md', 'unlink')).toBeUndefined()
    }, async () => true)
    expect(await matched).toBe(true)
    await ledger.run(root, [removed], async () => {}, async () => true)
    expect(ledger.match(root, 'A.md', 'unlink')).toBeUndefined()
  })

  it('abandons a missed echo and cannot reuse it on failure of a later operation', async () => {
    let now = 0
    const ledger = new StructureEchoLedger(100, () => now)
    await ledger.run(root, [removed], async () => {
      now = 101
      expect(ledger.match(root, 'A.md', 'unlink')).toBeUndefined()
    }, async () => true)
    let matched: Promise<boolean> | undefined
    await expect(ledger.run(root, [removed], async () => {
      matched = ledger.match(root, 'A.md', 'unlink')
    }, async () => { throw Error('unreadable') })).rejects.toThrow('unreadable')
    expect(await matched).toBe(false)
    expect(ledger.match(root, 'A.md', 'unlink')).toBeUndefined()
  })

  it('does not claim an addition that might replace an already scanned file', async () => {
    const ledger = new StructureEchoLedger()
    await ledger.run(root, [{ path: 'A.md', kind: 'add' }], async () => {}, async () => {
      expect(ledger.match(root, 'A.md', 'add')).toBeUndefined()
      return true
    })
  })

  it.runIf(process.platform !== 'win32')('keeps a literal backslash distinct from a directory separator', async () => {
    const ledger = new StructureEchoLedger()
    await ledger.run(root, [{ path: 'A\\B.md', kind: 'unlink' }], async () => {
      expect(ledger.match(root, 'A/B.md', 'unlink')).toBeUndefined()
      expect(ledger.match(root, 'A\\B.md', 'unlink')).toBeDefined()
    }, async () => true)
  })

  it('checks each of the two events per moved page once', async () => {
    const ledger = new StructureEchoLedger(2_000, () => 1)
    const events: StructureEvent[] = []
    for (let i = 0; i < 10_000; i++) {
      events.push({ path: 'Notes/' + i + '.md', kind: 'unlink' }, { path: 'Work/' + i + '.md', kind: 'add' })
    }
    await ledger.run(root, events, async () => {
      const keys = ledger['active']!.remaining
      const take = vi.spyOn(keys, 'delete')
      const matches = new Set(events.map(e => ledger.match(root, e.path, e.kind)))
      expect(matches.size).toBe(1)
      expect(matches.has(undefined)).toBe(false)
      expect(take).toHaveBeenCalledTimes(20_000)
      expect(keys.size).toBe(0)
    }, async () => true)
  })
})
