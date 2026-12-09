import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, symlinkSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLegacyHumanGate, gateLegacyContentSync, LEGACY_HUMAN_RECORD } from './legacyHumanGate'

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'legacy-human-gate-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })
const record = () => JSON.parse(readFileSync(join(dir, LEGACY_HUMAN_RECORD), 'utf8'))
const legacy = () => {
  const roots = vi.fn(async () => [{ prefix: '', root: '/work' }, { prefix: 'human', root: '/data/human' }])
  const claim = vi.fn(async (_a: string, _on: boolean) => {})
  const changed = vi.fn(async (_a: string) => {})
  return { roots, claim, changed }
}

describe('card 3 §7 (D7): minimum Extend gate for the old account content sync (12-09)', () => {
  it('no record: nothing is gated, arguments pass through', async () => {
    const gate = createLegacyHumanGate(() => dir)
    const l = legacy(), seam = gateLegacyContentSync(gate, l.roots, { claim: l.claim, changed: l.changed })
    expect(gate.blocked()).toBe(false)
    expect(await seam.roots()).toHaveLength(2)
    await seam.claim('acct', true); await seam.changed('acct')
    expect(l.claim).toHaveBeenCalledWith('acct', true); expect(l.changed).toHaveBeenCalledWith('acct')
  })
  it('after retire, an older loaded Extend gets no roots at all (not just no human root) and claim / changed are refused', async () => {
    const gate = createLegacyHumanGate(() => dir, () => 42)
    gate.setLoadedExtend('0.11.0')
    await gate.retire({ minExtend: '0.11.0' })
    expect(record()).toEqual({ version: 1, minExtend: '0.11.0', at: 42 })
    expect(gate.blocked()).toBe(false) // the Extend that wrote it is not gated
    gate.setLoadedExtend('0.10.19') // downgraded
    const l = legacy(), seam = gateLegacyContentSync(gate, l.roots, { claim: l.claim, changed: l.changed })
    expect(gate.blocked()).toBe(true)
    expect(await seam.roots()).toEqual([]) // without any root the old sync cannot fall back to the workspace root and write human/…
    expect(l.roots).not.toHaveBeenCalled()
    await expect(seam.claim('acct', false)).rejects.toThrow('extend_too_old')
    await expect(seam.changed('acct')).rejects.toThrow('extend_too_old')
    expect(l.claim).not.toHaveBeenCalled(); expect(l.changed).not.toHaveBeenCalled()
    gate.setLoadedExtend('0.11.1') // upgraded again
    expect(gate.blocked()).toBe(false)
  })
  it('with a record, no loaded Extend or an unreadable record counts as gated', async () => {
    const gate = createLegacyHumanGate(() => dir)
    gate.setLoadedExtend('1.0.0'); await gate.retire({ minExtend: '1.0.0' })
    gate.setLoadedExtend(null)
    expect(gate.blocked()).toBe(true)
    gate.setLoadedExtend('9.0.0')
    for (const bad of ['', '{', JSON.stringify({ version: 1, minExtend: 'latest', at: 1 }), JSON.stringify({ version: 2, minExtend: '1.0.0', at: 1 })]) {
      writeFileSync(join(dir, LEGACY_HUMAN_RECORD), bad)
      expect(gate.blocked(), bad).toBe(true)
      await expect(gate.retire({ minExtend: '1.0.0' })).rejects.toThrow('legacy_human_record_unreadable')
    }
  })
  it('a dangling link where the record should be counts as unreadable, not as "never retired" (Codex review)', async () => {
    const gate = createLegacyHumanGate(() => dir)
    gate.setLoadedExtend('1.0.0')
    symlinkSync(join(dir, 'gone.json'), join(dir, LEGACY_HUMAN_RECORD))
    expect(gate.blocked()).toBe(true)
    await expect(gate.retire({ minExtend: '1.0.0' })).rejects.toThrow('legacy_human_record_unreadable')
    unlinkSync(join(dir, LEGACY_HUMAN_RECORD))
    expect(gate.blocked()).toBe(false)
  })
  it('the minimum only goes up; a minimum above the loaded Extend or a malformed version is refused and writes nothing', async () => {
    const gate = createLegacyHumanGate(() => dir)
    gate.setLoadedExtend('2.0.0')
    await gate.retire({ minExtend: '1.5.0' })
    await gate.retire({ minExtend: '1.2.0' })
    expect(record().minExtend).toBe('1.5.0')
    await gate.retire({ minExtend: '2.0.0' })
    expect(record().minExtend).toBe('2.0.0')
    await expect(gate.retire({ minExtend: '2.0.1' })).rejects.toThrow('min_extend_above_loaded')
    await expect(gate.retire({ minExtend: 'v2' })).rejects.toThrow('invalid_min_extend')
    expect(record().minExtend).toBe('2.0.0')
    const fresh = createLegacyHumanGate(() => join(dir, 'other'))
    await expect(fresh.retire({ minExtend: '1.0.0' })).rejects.toThrow('min_extend_above_loaded') // nothing loaded
    expect(existsSync(join(dir, 'other', LEGACY_HUMAN_RECORD))).toBe(false)
  })
  it('a prerelease of the minimum is below it', async () => {
    const gate = createLegacyHumanGate(() => dir)
    gate.setLoadedExtend('1.2.0'); await gate.retire({ minExtend: '1.2.0' })
    gate.setLoadedExtend('1.2.0-beta.3')
    expect(gate.blocked()).toBe(true)
  })
})
