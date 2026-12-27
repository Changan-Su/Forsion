import { describe, expect, it } from 'vitest'
import { StructureEchoLedger, type RootedStructureEvent, type StructureEvent } from './watcher'

const root = 'vault'
const added = (path: string): StructureEvent => ({ path, kind: 'add' })

describe('structure watcher echo ledger', () => {
  it('keeps an application-created page at one full rebuild', () => {
    const ledger = new StructureEchoLedger()
    let rebuilds = 0
    const refreshFromApplication = (): void => {
      rebuilds++
      ledger.remember(root, [added('Notes/New.md')])
    }

    refreshFromApplication()
    const echo: RootedStructureEvent[] = [{ root, event: added('Notes/New.md') }]
    if (!ledger.consumeBatch(echo)) rebuilds++

    expect(rebuilds).toBe(1)
  })

  it('rebuilds for an external add with a different path', () => {
    const ledger = new StructureEchoLedger()
    let rebuilds = 0
    rebuilds++
    ledger.remember(root, [added('Notes/New.md')])
    if (!ledger.consumeBatch([{ root, event: added('Notes/Outside.md') }])) rebuilds++

    expect(rebuilds).toBe(2)
  })

  it('does not swallow an external event mixed into the application echo batch', () => {
    const ledger = new StructureEchoLedger()
    let rebuilds = 0
    rebuilds++
    ledger.remember(root, [added('Notes/New.md')])
    const batch: RootedStructureEvent[] = [
      { root, event: added('Notes/New.md') },
      { root, event: added('Notes/Outside.md') },
    ]
    if (!ledger.consumeBatch(batch)) rebuilds++

    expect(rebuilds).toBe(2)
    expect(ledger.consumeBatch([{ root, event: added('Notes/New.md') }])).toBe(false)
  })

  it('expires an echo that never arrived before a later external event', () => {
    let now = 0
    const ledger = new StructureEchoLedger(100, () => now)
    ledger.remember(root, [added('Notes/New.md')])
    now = 101

    expect(ledger.consumeBatch([{ root, event: added('Notes/New.md') }])).toBe(false)
  })

  it('requires the vault root, path, and event kind to match exactly', () => {
    const otherRoot = new StructureEchoLedger()
    otherRoot.remember(root, [added('Notes/New.md')])
    expect(otherRoot.consumeBatch([{ root: 'other-vault', event: added('Notes/New.md') }])).toBe(false)

    const otherKind = new StructureEchoLedger()
    otherKind.remember(root, [added('Notes/New.md')])
    expect(otherKind.consumeBatch([{ root, event: { path: 'Notes/New.md', kind: 'unlink' } }])).toBe(false)

    const exact = new StructureEchoLedger()
    exact.remember(root, [added('Notes/New.md')])
    expect(exact.consumeBatch([{ root, event: added('Notes/New.md') }])).toBe(true)
  })
})
