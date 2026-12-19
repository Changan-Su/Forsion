/**
 * The web shim's unit directory bridge (web/src/unitShim.ts):
 *   · a 200 whose body cannot be read (or stalls past the deadline) rejects, so the shared layer counts it as a failed
 *     read and keeps the last directory, instead of seeing "200 but not v1" and falling back to the older roster;
 *   · directory `workspace` paths resolve against the central account origin + /api, never a page's own proxy base.
 * Run: cd desktop && npx vitest run frontend/src/unitShimDirectory.test.ts
 */
import { describe, expect, it } from 'vitest'
import { centralApiBase, directoryReply } from '../../../web/src/unitShim'
import { readUnitDirectory } from '../../shared/unitDirectory'

describe('directoryReply (fix D)', () => {
  it('a 200 with an unreadable body rejects; the shared layer then keeps what it had (no fallback)', async () => {
    const broken = { status: 200, json: () => Promise.reject(new Error('body timeout')) }
    await expect(directoryReply(broken)).rejects.toThrow('body timeout')
    let legacyCalled = false
    const r = await readUnitDirectory({ directory: () => directoryReply(broken), legacyWebEntries: async () => { legacyCalled = true; return { status: 200, json: { entries: [] } } } })
    expect(r).toEqual({ kind: 'unknown' })
    expect(legacyCalled).toBe(false)
  })
  it('non-200 bodies are read leniently (404 still falls back)', async () => {
    expect(await directoryReply({ status: 404, json: () => Promise.reject(new Error('html')) })).toEqual({ status: 404, json: null })
    expect(await directoryReply({ status: 200, json: async () => ({ v: 1, rows: [] }) })).toEqual({ status: 200, json: { v: 1, rows: [] } })
  })
})

describe('centralApiBase (fix K)', () => {
  it('the account origin + /api, https origins only; a relative or proxied base is not one', () => {
    expect(centralApiBase('https://account.example.com')).toBe('https://account.example.com/api')
    expect(centralApiBase('/api')).toBeNull()
    expect(centralApiBase('http://account.example.com')).toBeNull()
    expect(centralApiBase('https://account.example.com/sub')).toBeNull()
    expect(centralApiBase(null)).toBeNull()
  })
})
