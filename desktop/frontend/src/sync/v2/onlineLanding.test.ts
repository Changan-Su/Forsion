import { expect, it, vi } from 'vitest'
import type { OnlineLandingSeal } from '@amadeus-shared/onlineLanding'
import { verifyOnlineLanding } from './download'

const receipt = { path: 'Work/Note.md', fileId: 'file-1', seq: 4, hash: 'a'.repeat(64) }
const seal: OnlineLandingSeal = { id: 'seal', sealedAt: 100, receipts: [receipt], hidden: [], uncertain: [] }
const clean = { startedAt: 101, endedAt: 103, completed: true, failures: 0, skipped: 0, held: 0 }

it.each([
  ['round at or before the seal', { startedAt: 100 }],
  ['incomplete round', { completed: false }],
  ['round with failures', { failures: 1 }],
  ['round with skipped paths', { skipped: 1 }],
  ['unknown held count', { held: -1 }],
])('F5 refuses a %s', async (_name, patch) => {
  const hash = vi.fn(async () => receipt.hash)
  expect(await verifyOnlineLanding({ lastRound: { ...clean, ...patch } }, seal, hash)).toEqual({
    ready: false, unverified: true, mismatches: [], hidden: [],
  })
  expect(hash).not.toHaveBeenCalled()
})

it('F5 names a hash mismatch and accepts the same round once the bytes match', async () => {
  const hash = vi.fn().mockResolvedValueOnce('b'.repeat(64)).mockResolvedValueOnce(receipt.hash)
  expect(await verifyOnlineLanding({ lastRound: clean }, seal, hash)).toEqual({ ready: false, unverified: false, mismatches: [receipt.path], hidden: [] })
  expect(await verifyOnlineLanding({ lastRound: clean }, seal, hash)).toEqual({ ready: true, unverified: false, mismatches: [], hidden: [] })
  expect(hash.mock.calls).toEqual([[receipt.path], [receipt.path]])
})

it('F5 reports dot paths separately and preserves online when a write has no usable proof', async () => {
  const hash = vi.fn(async () => receipt.hash)
  expect(await verifyOnlineLanding({ lastRound: clean }, { ...seal, hidden: ['.cache/state'], uncertain: [] }, hash)).toEqual({
    ready: false, unverified: false, mismatches: [], hidden: ['.cache/state'],
  })
  expect(await verifyOnlineLanding({ lastRound: clean }, { ...seal, uncertain: ['Work'] }, hash)).toEqual({
    ready: false, unverified: true, mismatches: [], hidden: [],
  })
})

it.each([
  ['rejects', vi.fn().mockRejectedValue(new Error('EACCES'))],
  ['throws', () => { throw new Error('EACCES') }],
  ['does not return a digest', async () => null],
  ['returns an empty digest', async () => ''],
] as const)('F5 marks an unreadable path unverified when its hash %s', async (_name, unreadable) => {
  const other = { ...receipt, path: 'Work/Other.md' }
  const result = await verifyOnlineLanding({ lastRound: clean }, { ...seal, receipts: [receipt, other] },
    async (path) => path === receipt.path ? unreadable() : 'b'.repeat(64))
  expect(result).toEqual({ ready: false, unverified: true, mismatches: [other.path], hidden: [] })
})
