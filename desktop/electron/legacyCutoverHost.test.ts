import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import os from 'node:os'

const env = vi.hoisted(() => ({ userData: '', account: 'https://cloud.test/api::alice' as string | null }))
vi.mock('electron', () => ({ app: { getPath: () => env.userData } }))
vi.mock('./forsionHome', () => ({ isDevMode: () => false, forsionHomeDir: () => env.userData }))
vi.mock('./forsionAuth', () => ({ loadTanguCreds: () => ({ cloudUrl: 'https://cloud.test/api', token: '' }) }))
vi.mock('../shared/forsionAccount', () => ({ forsionAccountId: () => env.account }))

const A = 'https://cloud.test/api::alice'
const TX = '11111111-2222-4333-8444-555555555555'
const ID = { accountHash: 'a'.repeat(64), deviceId: 'dev-1', accountEpoch: '99999999-2222-4333-8444-555555555555' }

let h: typeof import('./legacyCutoverHost')
let s: typeof import('./amadeus/settings')
let q: typeof import('./legacyCutoverRoots')
let rootA = ''
let rootB = ''

type Call = { method: string; path: string; body?: any }
/** Fake Tangu: handover answers come from `answers` in order (last one repeats); /commit is idempotent per generation. */
function fakeTangu(answers: Array<Partial<{ state: string; drained: boolean; uncertain: string[]; widened: boolean }>>) {
  const calls: Call[] = []
  let i = 0
  let committed: number | null = null
  let failCommitOnce = false
  const call = vi.fn(async (req: Call) => {
    calls.push(req)
    if (req.path === '/agent/sync/human-handover') {
      const a = answers[Math.min(i++, answers.length - 1)]
      return { status: 200, body: { ok: true, txId: req.body.txId, state: 'owner-flipped', drained: false, uncertain: [], widened: false, handover: {}, ...a } }
    }
    if (req.path === '/agent/sync/human-handover/commit') {
      if (failCommitOnce) { failCommitOnce = false; throw new Error('engine down') }
      if (committed !== null && committed !== req.body.generation) return { status: 409, body: { error: 'conflict', detail: 'generation_conflict' } }
      committed = req.body.generation
      return { status: 200, body: { ok: true, txId: req.body.txId, state: 'committed' } }
    }
    return { status: 404, body: {} }
  })
  return { call, calls, failNextCommit: () => { failCommitOnce = true }, committed: () => committed }
}

const input = () => ({ ...ID, origin: { root: rootA }, cutover: { initial: { root: rootB } } })
const cfg = () => fs.readFile(s.amadeusConfigPath(), 'utf8')
const handoverCalls = (c: Call[]) => c.filter((x) => x.path === '/agent/sync/human-handover')
const commitCalls = (c: Call[]) => c.filter((x) => x.path === '/agent/sync/human-handover/commit')

beforeEach(async () => {
  vi.resetModules()
  env.userData = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'legacy-cutover-host-')))
  env.account = A
  rootA = path.join(env.userData, 'vaults', 'A')
  rootB = path.join(env.userData, 'vaults', 'B')
  await fs.mkdir(rootA, { recursive: true })
  await fs.mkdir(rootB, { recursive: true })
  h = await import('./legacyCutoverHost')
  s = await import('./amadeus/settings')
  q = await import('./legacyCutoverRoots')
  await s.writeConfig({ lastPage: 'p.md' }, A)
})
afterEach(async () => { await fs.rm(env.userData, { recursive: true, force: true }) })

async function drained(t = fakeTangu([{}, { state: 'drained', drained: true }])) {
  const host = h.createLegacyCutoverHost({ allowNewTransactions: true, call: t.call, drainWaitMs: 0 })
  await host.begin(TX, A, input())
  await host.drain(TX)
  return { host, t }
}

describe('legacyCutoverHost', () => {
  it('begin reserves origin.root and cutover.initial.root, persists the record, calls the route with txId; idempotent', async () => {
    const t = fakeTangu([{}])
    const host = h.createLegacyCutoverHost({ allowNewTransactions: true, call: t.call })
    const r1 = await host.begin(TX, A, input())
    expect(r1.state).toBe('drain-unconfirmed')
    expect(q.readLegacyCutoverRoots()!.roots.map((r) => r.root).sort()).toEqual([rootA, rootB].sort())
    expect(handoverCalls(t.calls)[0].body).toEqual({ txId: TX, expectedAccount: A, waitMs: 0 })
    const qBytes = await fs.readFile(q.legacyCutoverRootsPath(), 'utf8')

    const r2 = await host.begin(TX, A, input())
    expect(r2.identity).toEqual(r1.identity)
    expect(r2.roots).toEqual(r1.roots)
    expect(await fs.readFile(q.legacyCutoverRootsPath(), 'utf8')).toBe(qBytes)
    expect(q.readLegacyCutoverRoots()!.revision).toBe(1)
    // Same txId with another identity or root set is refused, never overwritten.
    await expect(host.begin(TX, A, { ...input(), deviceId: 'dev-2' })).rejects.toThrow('legacy-cutover-tx-mismatch')
    await expect(host.begin(TX, A, { ...input(), cutover: undefined })).rejects.toThrow('legacy-cutover-tx-mismatch')
  })

  it('drain re-calls until drained; widened keeps uncertain verbatim', async () => {
    const t = fakeTangu([{}, { state: 'drain-unconfirmed', uncertain: ['human/a.md'] }, { state: 'drained', drained: true, widened: true, uncertain: ['human/', 'human/a.md'] }])
    const host = h.createLegacyCutoverHost({ allowNewTransactions: true, call: t.call, drainWaitMs: 5 })
    await host.begin(TX, A, input())
    const rec = await host.drain(TX)
    expect(rec.state).toBe('drained')
    expect(rec.widened).toBe(true)
    expect(rec.uncertain).toEqual(['human/', 'human/a.md'])
    expect(rec.drainAttempts).toBe(2)
    expect(rec.expectedGeneration).toBe(0)
    expect(handoverCalls(t.calls).slice(1).every((c) => c.body.waitMs === 5 && c.body.txId === TX)).toBe(true)
    const { record } = await host.read(TX)
    expect(record).toMatchObject({ state: 'drained', widened: true, uncertain: ['human/', 'human/a.md'] })
  })

  it('drain gives up after the attempt cap as drain-unconfirmed (resumable)', async () => {
    const t = fakeTangu([{ state: 'drain-unconfirmed', uncertain: ['human/x.md'] }])
    const host = h.createLegacyCutoverHost({ allowNewTransactions: true, call: t.call, drainWaitMs: 0, maxDrainAttempts: 3 })
    await host.begin(TX, A, input())
    const rec = await host.drain(TX)
    expect(rec.state).toBe('drain-unconfirmed')
    expect(handoverCalls(t.calls)).toHaveLength(4)
  })

  it('commit refuses when not drained: no config write, no engine /commit', async () => {
    const t = fakeTangu([{ state: 'drain-unconfirmed' }])
    const host = h.createLegacyCutoverHost({ allowNewTransactions: true, call: t.call, drainWaitMs: 0, maxDrainAttempts: 1 })
    await host.begin(TX, A, input())
    await host.drain(TX)
    const before = await cfg()
    await expect(host.commit(TX)).rejects.toThrow('legacy-cutover-not-drained')
    expect(await cfg()).toBe(before)
    expect(commitCalls(t.calls)).toHaveLength(0)
  })

  it('commit writes bump + mirror off + cutoverTxId in one config write; retry returns the same generation', async () => {
    const { host, t } = await drained()
    const g = await host.commit(TX)
    expect(g).toBe(1)
    const disk = await s.readSyncOwnershipDisk(A)
    expect(disk.v2).toMatchObject({ human: 'content', mirror: 'off', humanGeneration: 1, cutoverTxId: TX })
    expect(disk.v2!.entryRoots.sort()).toEqual([rootA, rootB].sort())
    const bytes = await cfg()
    expect(await host.commit(TX)).toBe(1)
    // A fresh host (process restart) answers the same way.
    expect(await h.createLegacyCutoverHost({ call: t.call }).commit(TX)).toBe(1)
    expect(await cfg()).toBe(bytes)
    expect(commitCalls(t.calls).map((c) => c.body.generation)).toEqual([1])
  })

  it('crash between the config write and the record update resumes with the same generation', async () => {
    const { host, t } = await drained()
    t.failNextCommit() // config written, engine /commit and the record update never happen
    await expect(host.commit(TX)).rejects.toThrow('engine down')
    expect((await host.read(TX)).record.state).toBe('drained')
    expect((await s.readSyncOwnershipDisk(A)).v2).toMatchObject({ humanGeneration: 1, cutoverTxId: TX })
    const bytes = await cfg()
    const restarted = h.createLegacyCutoverHost({ call: t.call })
    expect(await restarted.commit(TX)).toBe(1)
    expect(await cfg()).toBe(bytes)
    expect((await restarted.read(TX)).record).toMatchObject({ state: 'committed', committedGeneration: 1 })
    expect(t.committed()).toBe(1)
  })

  it('crash after the config write but before the drained record: commitLegacyCutoverOwnership directly, then host.commit', async () => {
    const { host } = await drained()
    expect(await s.commitLegacyCutoverOwnership(A, TX, { expectedGeneration: 0, entryRoots: [rootA, rootB] })).toBe(1)
    const bytes = await cfg()
    expect(await host.commit(TX)).toBe(1)
    expect(await cfg()).toBe(bytes)
  })

  it('exitProof is built from the raw disk; mirror keep on disk is refused', async () => {
    const { host } = await drained()
    await host.commit(TX)
    const proof = await host.exitProof(TX)
    expect(proof).toMatchObject({ txId: TX, ...ID, writersStopped: true, ownership: {
      drained: true, owner: 'content', disk: { human: 'content', mirror: 'off', humanGeneration: 1 }, committedGeneration: 1, masksPreserved: true,
    } })
    expect(proof.receiptHash).toMatch(/^[0-9a-f]{64}$/)
    expect(Number.isSafeInteger(proof.hostRevision) && proof.hostRevision >= 0).toBe(true)
    expect(proof.current()).toEqual({ txId: TX, ...ID, hostRevision: proof.hostRevision, receiptHash: proof.receiptHash })

    // Raw disk edited to mirror 'keep' (writeSyncOwnershipV2 would keep 'off', so patch the file directly).
    const raw = JSON.parse(await cfg())
    const key = Object.keys(raw.cloudAccounts)[0]
    raw.cloudAccounts[key].syncOwnershipV2.mirror = 'keep'
    await fs.writeFile(s.amadeusConfigPath(), JSON.stringify(raw))
    await expect(host.exitProof(TX)).rejects.toThrow('legacy-cutover-exit-refused:disk')
  })

  it('exitProof refuses before commit and never claims unclaimed once a handover began', async () => {
    const { host } = await drained()
    await expect(host.exitProof(TX)).rejects.toThrow('legacy-cutover-exit-refused:drained')
  })

  it('unclaimed only when the disk shows no claim at all; .owned is a claim', async () => {
    const t = fakeTangu([{}])
    const host = h.createLegacyCutoverHost({ allowNewTransactions: true, call: t.call })
    await host.reserve(TX, A, input())
    expect((await host.exitProof(TX)).ownership).toBe('unclaimed')
    expect(t.calls).toHaveLength(0)
    const { createHash } = await import('node:crypto')
    await fs.mkdir(path.join(env.userData, 'content-sync'), { recursive: true })
    await fs.writeFile(path.join(env.userData, 'content-sync', createHash('sha256').update(A).digest('hex') + '.json'), JSON.stringify({ owned: true }))
    await expect(host.exitProof(TX)).rejects.toThrow('legacy-cutover-exit-refused:reserved')
  })

  it('begin persists intent before the engine call: a failed POST leaves begun, never unclaimed, and drain resumes', async () => {
    const t = fakeTangu([{ state: 'drained', drained: true }])
    const call = vi.fn(async (req: Call) => {
      if (call.mock.calls.length === 1) throw new Error('timeout')
      return t.call(req)
    })
    const host = h.createLegacyCutoverHost({ allowNewTransactions: true, call, drainWaitMs: 0 })
    await expect(host.begin(TX, A, input())).rejects.toThrow('timeout')
    expect((await host.read(TX)).record.state).toBe('begun')
    await expect(host.exitProof(TX)).rejects.toThrow('legacy-cutover-exit-refused:begun')
    expect((await host.drain(TX)).state).toBe('drained')
  })

  it('current() rechecks live: a config publish, this transaction\'s Q rows or a host publish void it; another tx in Q does not', async () => {
    const { host } = await drained()
    await host.commit(TX)
    const p1 = await host.exitProof(TX)
    expect(p1.current()).not.toBeNull()
    await s.writeConfig({ lastPage: 'other.md' }, A) // any config publish
    expect(p1.current()).toBeNull()

    const p2 = await host.exitProof(TX)
    expect(p2.current()).not.toBeNull()
    expect(p2.receiptHash).toBe(p1.receiptHash) // lastPage is not this transaction's evidence
    q.reserveLegacyCutoverRoots('22222222-2222-4333-8444-555555555555', [path.join(env.userData, 'vaults', 'C')])
    expect(p2.current()).toEqual({ ...ID, txId: TX, hostRevision: p2.hostRevision, receiptHash: p2.receiptHash }) // unrelated Q row
    expect((await host.exitProof(TX)).receiptHash).toBe(p2.receiptHash)

    // This transaction's own Q row changed on disk (outside any publish): void.
    const file = q.legacyCutoverRootsPath()
    const good = await fs.readFile(file, 'utf8')
    const stored = JSON.parse(good)
    await fs.writeFile(file, JSON.stringify({ ...stored, roots: stored.roots.map((r: { txId: string }) => (r.txId === TX ? { ...r, note: 'x' } : r)) }))
    expect(p2.current()).toBeNull()
    await fs.writeFile(file, good)
    expect(p2.current()).not.toBeNull()
    // The record changed on disk: void.
    const recFile = path.join(path.dirname(file), 'handover', `${TX}.json`)
    const rec = await fs.readFile(recFile, 'utf8')
    await fs.writeFile(recFile, JSON.stringify({ ...JSON.parse(rec), drainAttempts: 99 }))
    expect(p2.current()).toBeNull()
    await fs.writeFile(recFile, rec)

    const p3 = await host.exitProof(TX)
    expect(p3.current()).not.toBeNull()
    await host.commit(TX) // idempotent retry: no record change, still current
    expect(p3.current()).not.toBeNull()
    await host.begin(TX, A, input()) // host publish (Q reserve no-op still bumps the host revision)
    expect(p3.current()).toBeNull()
  })

  it('fails closed: missing record, unreadable record, unreadable Q', async () => {
    const host = h.createLegacyCutoverHost({ allowNewTransactions: true, call: fakeTangu([{}]).call })
    await expect(host.read(TX)).rejects.toThrow('legacy-cutover-record-missing')
    await expect(host.commit(TX)).rejects.toThrow('legacy-cutover-record-missing')
    await host.reserve(TX, A, input())
    const recFile = path.join(path.dirname(q.legacyCutoverRootsPath()), 'handover', `${TX}.json`)
    const good = await fs.readFile(recFile, 'utf8')
    await fs.writeFile(recFile, '{')
    await expect(host.read(TX)).rejects.toThrow('legacy-cutover-record-unreadable')
    await fs.writeFile(recFile, good)
    await fs.writeFile(q.legacyCutoverRootsPath(), 'nope')
    await expect(host.exitProof(TX)).rejects.toThrow()
    await expect(host.begin(TX, A, input())).rejects.toThrow('legacy-cutover-roots-unreadable')
  })
})

const B = 'https://cloud.test/api::bob'
const TX2 = '22222222-2222-4333-8444-555555555555'
const handoverDir = () => path.join(path.dirname(q.legacyCutoverRootsPath()), 'handover')
const dirIdentity = async (p: string) => {
  const st = await fs.stat(p)
  return { dev: st.dev, ino: st.ino, ...(st.birthtimeMs > 0 ? { birthtimeMs: st.birthtimeMs } : {}) }
}

describe('legacyCutoverHost G2: new-transaction switch', () => {
  it('default off: reserve / begin refuse a fresh txId before any write or engine call', async () => {
    for (const allowNewTransactions of [undefined, false, 1 as never, 'true' as never]) {
      const t = fakeTangu([{}])
      const host = h.createLegacyCutoverHost({ call: t.call, allowNewTransactions })
      await expect(host.reserve(TX, A, input())).rejects.toThrow('legacy-cutover-new-transactions-disabled')
      await expect(host.begin(TX, A, input())).rejects.toThrow('legacy-cutover-new-transactions-disabled')
      expect(t.calls).toHaveLength(0)
      expect(q.readLegacyCutoverRoots()).toBeNull()
      await expect(fs.readdir(handoverDir())).rejects.toMatchObject({ code: 'ENOENT' })
    }
  })

  it('keeps an ownerless Q fenced even when a host record exists', async () => {
    const { call } = fakeTangu([{}])
    const host = h.createLegacyCutoverHost({ allowNewTransactions: true, call })
    await host.reserve(TX, A, input())
    const file = q.legacyCutoverRootsPath()
    const before = { version: 1, revision: 1, roots: [rootA, rootB].map(root => ({ txId: TX, root })) }
    await fs.writeFile(file, JSON.stringify(before))
    const restarted = h.createLegacyCutoverHost({ call })
    await expect(restarted.begin(TX, A, input())).rejects.toThrow('legacy-cutover-tx-mismatch')
    expect(call).not.toHaveBeenCalled()
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual(before)
  })

  it('default off still resumes an existing transaction: from its record, and from a Q row whose record was never written', async () => {
    await h.createLegacyCutoverHost({ allowNewTransactions: true, call: fakeTangu([{}]).call }).reserve(TX, A, input())
    const t = fakeTangu([{}])
    const off = h.createLegacyCutoverHost({ call: t.call })
    expect((await off.begin(TX, A, input())).state).toBe('drain-unconfirmed')
    expect(handoverCalls(t.calls)).toHaveLength(1)

    // Crash window: Q reserved with its owner, no record. The off host writes the record and continues.
    const rootC = path.join(env.userData, 'vaults', 'C')
    q.reserveLegacyCutoverRoots(TX2, [rootC], q.legacyCutoverRootsPath(), { owner: { account: A, ...ID } })
    const rec = await off.reserve(TX2, A, { ...ID, origin: { root: rootC } })
    expect(rec).toMatchObject({ state: 'reserved', account: A, roots: [rootC] })
    // Another txId with a different root set is still a new transaction.
    await expect(off.reserve('33333333-2222-4333-8444-555555555555', A, input())).rejects.toThrow('legacy-cutover-new-transactions-disabled')
  })
})

describe('legacyCutoverHost G2: root identity in Q', () => {
  it('begin stores each root identity and the transaction owner on its Q rows; a changed identity is a mismatch', async () => {
    const idA = await dirIdentity(rootA)
    const idB = await dirIdentity(rootB)
    const withIds = () => ({ ...ID, origin: { root: rootA, rootIdentity: idA }, cutover: { initial: { root: rootB, rootIdentity: idB } } })
    const host = h.createLegacyCutoverHost({ allowNewTransactions: true, call: fakeTangu([{}]).call })
    await host.begin(TX, A, withIds())
    const rows = q.readLegacyCutoverRoots()!.roots
    expect(rows.find((r) => r.root === rootA)).toEqual({ txId: TX, root: rootA, identity: idA, account: A, ...ID })
    expect(rows.find((r) => r.root === rootB)).toEqual({ txId: TX, root: rootB, identity: idB, account: A, ...ID })
    const bytes = await fs.readFile(q.legacyCutoverRootsPath(), 'utf8')
    await host.begin(TX, A, withIds()) // same rows: no rewrite
    expect(await fs.readFile(q.legacyCutoverRootsPath(), 'utf8')).toBe(bytes)

    await expect(host.begin(TX, A, { ...withIds(), origin: { root: rootA, rootIdentity: { ...idA, ino: idA.ino + 1 } } })).rejects.toThrow('legacy-cutover-tx-mismatch')
    await expect(host.begin(TX, A, { ...withIds(), origin: { root: rootA } })).rejects.toThrow('legacy-cutover-tx-mismatch')
    expect(await fs.readFile(q.legacyCutoverRootsPath(), 'utf8')).toBe(bytes)
  })

  it('an invalid or self-contradicting identity is refused before Q is written', async () => {
    const host = h.createLegacyCutoverHost({ allowNewTransactions: true, call: fakeTangu([{}]).call })
    await expect(host.reserve(TX, A, { ...input(), origin: { root: rootA, rootIdentity: { dev: 1, ino: 0 } } })).rejects.toThrow('legacy-cutover-invalid-root-identity')
    await expect(host.reserve(TX, A, { ...ID, origin: { root: rootA, rootIdentity: { dev: 1, ino: 2 } }, cutover: { initial: { root: rootA, rootIdentity: { dev: 1, ino: 3 } } } }))
      .rejects.toThrow('legacy-cutover-invalid-root-identity')
    expect(q.readLegacyCutoverRoots()).toBeNull()
  })
})

describe('legacyCutoverHost G2: pending(account)', () => {
  it('lists uncommitted transactions per account from records and Q-only rows, across a restart; committed drop out', async () => {
    const host = h.createLegacyCutoverHost({ allowNewTransactions: true, call: fakeTangu([{}, { state: 'drained', drained: true }]).call, drainWaitMs: 0 })
    expect(await host.pending(A)).toEqual([])
    // Q-only window for A.
    const rootC = path.join(env.userData, 'vaults', 'C')
    q.reserveLegacyCutoverRoots(TX2, [rootC], q.legacyCutoverRootsPath(), { owner: { account: A, ...ID } })
    expect(await host.pending(A)).toEqual([{ txId: TX2, ...ID }])
    expect(await host.pending(B)).toEqual([])
    // A record for A (reserved) plus a Q-only row for B.
    await host.reserve(TX, A, input())
    const idB = { accountHash: 'b'.repeat(64), deviceId: 'dev-9', accountEpoch: '77777777-2222-4333-8444-555555555555' }
    const txB = '44444444-2222-4333-8444-555555555555'
    q.reserveLegacyCutoverRoots(txB, [path.join(env.userData, 'vaults', 'D')], q.legacyCutoverRootsPath(), { owner: { account: B, ...idB } })
    const restarted = h.createLegacyCutoverHost({ call: fakeTangu([{}]).call })
    expect(await restarted.pending(A)).toEqual([{ txId: TX, ...ID }, { txId: TX2, ...ID }])
    expect(await restarted.pending(B)).toEqual([{ txId: txB, ...idB }])

    await host.begin(TX, A, input())
    await host.drain(TX)
    await host.commit(TX)
    expect(await restarted.pending(A)).toEqual([{ txId: TX2, ...ID }])
  })

  it('fails closed: an ownerless Q-only row, a record disagreeing with its Q row, an unreadable record or Q', async () => {
    const host = h.createLegacyCutoverHost({ allowNewTransactions: true, call: fakeTangu([{}]).call })
    await expect(host.pending('')).rejects.toThrow('invalid-account')
    q.reserveLegacyCutoverRoots(TX2, [path.join(env.userData, 'vaults', 'C')]) // old-format row: no owner, no record
    await expect(host.pending(A)).rejects.toThrow('legacy-cutover-pending-unknown')
    await expect(host.pending(B)).rejects.toThrow('legacy-cutover-pending-unknown')
    await fs.rm(q.legacyCutoverRootsPath())

    await host.reserve(TX, A, input())
    expect(await host.pending(A)).toEqual([{ txId: TX, ...ID }])
    const file = q.legacyCutoverRootsPath()
    const good = await fs.readFile(file, 'utf8')
    const stored = JSON.parse(good)
    await fs.writeFile(file, JSON.stringify({ ...stored, roots: stored.roots.map((r: object) => ({ ...r, account: B })) }))
    await expect(host.pending(A)).rejects.toThrow('legacy-cutover-pending-unknown')
    await fs.writeFile(file, good)

    const recFile = path.join(handoverDir(), `${TX}.json`)
    const rec = await fs.readFile(recFile, 'utf8')
    await fs.writeFile(recFile, '{')
    await expect(host.pending(A)).rejects.toThrow('legacy-cutover-record-unreadable')
    await fs.writeFile(recFile, rec)
    await fs.writeFile(file, 'nope')
    await expect(host.pending(A)).rejects.toThrow('legacy-cutover-roots-unreadable')
  })
})

/** Fake Tangu with a live owner revision and Tangu's own CAS: a new intent compares expectedOwnerRevision first. */
function ownerTangu(start = 3) {
  const t = { revision: start, opened: new Set<string>(), calls: [] as Call[], stateFails: false as false | 'throw' | 404 | 'bad', recordRead: null as null | number }
  const call = vi.fn(async (req: Call) => {
    t.calls.push(req)
    if (req.method === 'GET' && req.path.startsWith('/agent/sync/content-owner/state?')) {
      if (t.stateFails === 'throw') throw new Error('Local engine unavailable')
      if (t.stateFails === 404) return { status: 404, body: { detail: 'Not found' } }
      if (t.stateFails === 'bad') return { status: 200, body: { ok: true, revision: -1 } }
      return { status: 200, body: { ok: true, human: false, agents: false, revision: t.revision } }
    }
    if (req.method === 'GET' && req.path.startsWith('/agent/sync/human-handover/')) {
      const tx = decodeURIComponent(req.path.split('/')[4].split('?')[0])
      if (t.recordRead !== null) return { status: t.recordRead, body: { detail: 'x' } }
      return t.opened.has(tx) ? { status: 200, body: { ok: true, txId: tx, state: 'owner-flipped' } } : { status: 404, body: { detail: 'not_found' } }
    }
    if (req.path === '/agent/sync/human-handover') {
      const tx = req.body.txId
      if (!t.opened.has(tx)) {
        if (req.body.expectedOwnerRevision !== undefined && req.body.expectedOwnerRevision !== t.revision) {
          return { status: 409, body: { detail: 'owner_revision_conflict', ownerRevision: t.revision } }
        }
        t.opened.add(tx)
        t.revision++
      }
      return { status: 200, body: { ok: true, txId: tx, state: 'owner-flipped', drained: false, uncertain: [], widened: false } }
    }
    return { status: 404, body: {} }
  })
  return { t, call }
}

describe('legacyCutoverHost G2: ownerRevision', () => {
  it('read() returns the live owner revision from Tangu; unknown (down, old engine, bad answer) is null', async () => {
    const { t, call } = ownerTangu(3)
    const host = h.createLegacyCutoverHost({ allowNewTransactions: true, call })
    await host.reserve(TX, A, input())
    expect((await host.read(TX)).ownerRevision).toBe(3)
    t.revision = 9 // live, never cached
    expect((await host.read(TX)).ownerRevision).toBe(9)
    expect(t.calls.at(-1)!.path).toBe(`/agent/sync/content-owner/state?expectedAccount=${encodeURIComponent(A)}`)
    for (const fail of ['throw', 404, 'bad'] as const) {
      t.stateFails = fail
      const r = await host.read(TX)
      expect(r.ownerRevision).toBeNull()
      expect(r.record.state).toBe('reserved')
    }
  })

  it('begin forwards expectedOwnerRevision, keeps it in the record and sends it on every later handover call', async () => {
    const { t, call } = ownerTangu(3)
    const host = h.createLegacyCutoverHost({ allowNewTransactions: true, call, drainWaitMs: 0, maxDrainAttempts: 2 })
    const rec = await host.begin(TX, A, { ...input(), expectedOwnerRevision: 3 })
    expect(rec).toMatchObject({ state: 'drain-unconfirmed', expectedOwnerRevision: 3 })
    expect(t.revision).toBe(4)
    await host.drain(TX)
    const posts = t.calls.filter((c) => c.path === '/agent/sync/human-handover')
    expect(posts).toHaveLength(3)
    expect(posts.every((c) => c.body.expectedOwnerRevision === 3)).toBe(true)
    // A retry with the same value is fine; another value is another intent.
    expect((await host.begin(TX, A, { ...input(), expectedOwnerRevision: 3 })).expectedOwnerRevision).toBe(3)
    await expect(host.begin(TX, A, { ...input(), expectedOwnerRevision: 4 })).rejects.toThrow('legacy-cutover-tx-mismatch')
  })

  it('an invalid expectedOwnerRevision is refused before anything is written', async () => {
    const { t, call } = ownerTangu()
    const host = h.createLegacyCutoverHost({ allowNewTransactions: true, call })
    for (const bad of [-1, 1.5, '3', Number.MAX_SAFE_INTEGER + 1]) {
      await expect(host.begin(TX, A, { ...input(), expectedOwnerRevision: bad as never })).rejects.toThrow('legacy-cutover-invalid-owner-revision')
    }
    expect(t.calls).toHaveLength(0)
    expect(q.readLegacyCutoverRoots()).toBeNull()
  })

  it('a stale revision throws owner-revision-mismatch, nothing flips, the record returns to reserved; a fresh read then begins', async () => {
    const { t, call } = ownerTangu(3)
    const host = h.createLegacyCutoverHost({ allowNewTransactions: true, call })
    await host.reserve(TX, A, input())
    const seen = (await host.read(TX)).ownerRevision!
    t.revision = 5 // another writer moved the owner entry after the read
    await expect(host.begin(TX, A, { ...input(), expectedOwnerRevision: seen })).rejects.toThrow('owner-revision-mismatch')
    expect(t.opened.size).toBe(0)
    expect(t.revision).toBe(5)
    const back = (await host.read(TX)).record
    expect(back.state).toBe('reserved')
    expect(back.expectedOwnerRevision).toBeUndefined()
    const fresh = (await host.read(TX)).ownerRevision!
    expect(fresh).toBe(5)
    expect((await host.begin(TX, A, { ...input(), expectedOwnerRevision: fresh })).state).toBe('drain-unconfirmed')
    expect(t.revision).toBe(6)
  })

  it('control: without Tangu confirming it has no record, a mismatch leaves the record begun (never reads as unclaimed)', async () => {
    for (const status of [200, 500]) {
      const { t, call } = ownerTangu(3)
      t.recordRead = status
      const host = h.createLegacyCutoverHost({ allowNewTransactions: true, call })
      const tx = status === 200 ? TX : TX2
      await host.reserve(tx, A, input())
      await expect(host.begin(tx, A, { ...input(), expectedOwnerRevision: 1 })).rejects.toThrow('owner-revision-mismatch')
      expect((await host.read(tx)).record.state).toBe('begun')
      await expect(host.exitProof(tx)).rejects.toThrow('legacy-cutover-exit-refused:begun')
    }
  })
})

describe('legacyCutoverHost G2: engine shape', () => {
  it('external: begin refuses before any write or engine call, drain / commit refuse, ownerRevision is null', async () => {
    const { t, call } = ownerTangu()
    let mode: 'local' | 'external' = 'external'
    const host = h.createLegacyCutoverHost({ allowNewTransactions: true, call, engine: () => mode, drainWaitMs: 0, maxDrainAttempts: 1 })
    await expect(host.begin(TX, A, input())).rejects.toThrow('legacy-cutover-engine-external')
    expect(t.calls).toHaveLength(0)
    expect(q.readLegacyCutoverRoots()).toBeNull()
    await host.reserve(TX, A, input()) // reserve touches no engine: allowed
    expect((await host.read(TX)).ownerRevision).toBeNull()
    expect(t.calls).toHaveLength(0)

    mode = 'local'
    await host.begin(TX, A, input())
    mode = 'external'
    const posts = t.calls.length
    await expect(host.drain(TX)).rejects.toThrow('legacy-cutover-engine-external')
    expect(t.calls).toHaveLength(posts)
  })

  it('commit refuses on an external engine before the config write', async () => {
    let mode: 'local' | 'external' = 'local'
    const host = h.createLegacyCutoverHost({ allowNewTransactions: true, call: fakeTangu([{}, { state: 'drained', drained: true }]).call, engine: () => mode, drainWaitMs: 0 })
    await host.begin(TX, A, input())
    await host.drain(TX)
    const before = await cfg()
    mode = 'external'
    await expect(host.commit(TX)).rejects.toThrow('legacy-cutover-engine-external')
    expect(await cfg()).toBe(before)
    mode = 'local'
    expect(await host.commit(TX)).toBe(1)
  })

  it('engine() follows live mode changes and a failed read is external', () => {
    let mode: 'local' | 'external' = 'local'
    let fail = false
    const host = h.createLegacyCutoverHost({ call: fakeTangu([{}]).call, engine: () => {
      if (fail) throw new Error('config')
      return mode
    } })
    expect(host.engine()).toBe('local')
    mode = 'external'
    expect(host.engine()).toBe('external')
    mode = 'local'
    expect(host.engine()).toBe('local')
    fail = true
    expect(host.engine()).toBe('external')
    expect(h.createLegacyCutoverHost({ call: fakeTangu([{}]).call }).engine()).toBe('local')
  })

  it('refuses release mode without an expected owner revision before opening an intent', async () => {
    const { call } = ownerTangu()
    const host = h.createLegacyCutoverHost({ allowNewTransactions: true, call })
    await expect(host.begin(TX, A, { ...input(), mode: 'release' })).rejects.toThrow('legacy-cutover-invalid-owner-revision')
    expect(call).not.toHaveBeenCalled()
    expect(q.readLegacyCutoverRoots()).toBeNull()
  })
})

describe('legacyCutoverHost G2: receiptHash binds only this transaction', () => {
  it('the same durable evidence gives the same receipt after a restart; host revision is not in it', async () => {
    const { host } = await drained()
    await host.commit(TX)
    await s.writeConfig({ lastPage: 'x.md' }, A) // bumps host-independent counters only
    const before = await host.exitProof(TX)
    expect(before.hostRevision).toBeGreaterThan(0)

    const restarted = h.createLegacyCutoverHost({ call: fakeTangu([{}]).call })
    const after = await restarted.exitProof(TX)
    expect(after.hostRevision).toBe(0)
    expect(after.receiptHash).toBe(before.receiptHash)
    expect(after.current()).toEqual({ ...ID, txId: TX, hostRevision: 0, receiptHash: before.receiptHash })
    // Another transaction reserved in between: same receipt.
    q.reserveLegacyCutoverRoots(TX2, [path.join(env.userData, 'vaults', 'C')])
    expect((await restarted.exitProof(TX)).receiptHash).toBe(before.receiptHash)
  })

  it('negative control: this transaction\'s evidence changing changes the receipt (record, own Q row, ownership digest)', async () => {
    const { host } = await drained()
    await host.commit(TX)
    const base = (await host.exitProof(TX)).receiptHash
    const file = q.legacyCutoverRootsPath()
    const stored = JSON.parse(await fs.readFile(file, 'utf8'))
    await fs.writeFile(file, JSON.stringify({ ...stored, roots: stored.roots.map((r: { txId: string }) => ({ ...r, extra: 1 })) }))
    expect((await host.exitProof(TX)).receiptHash).not.toBe(base)
    await fs.writeFile(file, JSON.stringify(stored))
    expect((await host.exitProof(TX)).receiptHash).toBe(base)
    await s.writeConfig({ entrySync: [{ vaultRoot: path.join(env.userData, 'vaults', 'other'), cloudName: 'V', entries: [] }] }, A) // this account's legacy roots: digest moves
    expect((await host.exitProof(TX)).receiptHash).not.toBe(base)
  })

  it('current() rejects a raw ownership edit made outside the config queue', async () => {
    const { host } = await drained()
    await host.commit(TX)
    const proof = await host.exitProof(TX)
    const file = s.amadeusConfigPath()
    const disk = JSON.parse(await fs.readFile(file, 'utf8'))
    disk.lastPage = 'unrelated.md'
    await fs.writeFile(file, JSON.stringify(disk))
    expect(proof.current()).not.toBeNull()
    disk.cloudAccounts[s.cloudAccountNamespace(A)].syncOwnershipV2.mirror = 'keep'
    await fs.writeFile(file, JSON.stringify(disk))
    expect(proof.current()).toBeNull()
  })

  it('unclaimed: current() goes null live once the account shows a .owned claim', async () => {
    const host = h.createLegacyCutoverHost({ allowNewTransactions: true, call: fakeTangu([{}]).call })
    await host.reserve(TX, A, input())
    const proof = await host.exitProof(TX)
    expect(proof.current()).not.toBeNull()
    const { createHash } = await import('node:crypto')
    await fs.mkdir(path.join(env.userData, 'content-sync'), { recursive: true })
    await fs.writeFile(path.join(env.userData, 'content-sync', createHash('sha256').update(A).digest('hex') + '.json'), JSON.stringify({ owned: true }))
    expect(proof.current()).toBeNull()
  })
})

describe('legacy cutover release', () => {
  const payload = { version: 1, owned: true, paused: true, files: { 'a.md': { hash: 'a' } } }
  const ledger = () => path.join(env.userData, 'content-sync', createHash('sha256').update(A).digest('hex') + '.json')
  const ownerFile = () => path.join(env.userData, 'agents', '.cloudsync-default.json')
  const scope = createHash('sha256').update(JSON.stringify(['https://cloud.test/api', 'alice'])).digest('hex')
  const writeFence = (active: boolean) => fs.writeFile(ownerFile(), JSON.stringify({
    accounts: { [scope]: active ? { owner: 'content', humanCutover: { txId: TX, mode: 'release' } } : {} },
  }))
  let releaseFence: NonNullable<import('./legacyCutoverHost').LegacyCutoverHostOptions['releaseFence']>
  const releasedBytes = JSON.stringify({ ...payload, owned: false })
  const releaseInput = () => ({ ...input(), mode: 'release' as const, expectedOwnerRevision: 7 })

  async function seed() {
    await fs.mkdir(path.dirname(ledger()), { recursive: true })
    await fs.writeFile(ledger(), JSON.stringify(payload))
    await fs.mkdir(path.dirname(ownerFile()), { recursive: true })
    await writeFence(true)
    const { verifyHumanReleaseFence } = await import('./contentSyncHost')
    releaseFence = (account, txId, commit) => verifyHumanReleaseFence(env.userData, account, txId, commit)
  }

  it('preserves Human ownership, generation and masks, and issues a stable release proof after archiving', async () => {
    await seed()
    await s.writeSyncOwnershipV2(A, { entryRoots: [], human: 'engine', mirror: 'keep' })
    await s.writeConfig({ entrySync: [{ vaultRoot: rootA, entries: [], cloudName: 'Entry' }] }, A)
    const call = vi.fn(async (req: Call) => {
      const drained = req.body.waitMs !== 0 || call.mock.calls.length > 1
      return { status: 200, body: { ok: true, txId: TX, drained, state: drained ? 'drained' : 'drain-unconfirmed', uncertain: ['human/'], widened: true } }
    })
    const first = h.createLegacyCutoverHost({ allowNewTransactions: true, call, releaseFence })
    expect(await first.begin(TX, A, releaseInput())).toMatchObject({ state: 'drain-unconfirmed', mode: 'release', expectedOwnerRevision: 7 })
    const resumed = h.createLegacyCutoverHost({ call, releaseFence })
    await expect(resumed.begin(TX, A, input())).rejects.toThrow('legacy-cutover-tx-mismatch')
    await expect(resumed.commit(TX)).rejects.toThrow('legacy-cutover-tx-mismatch')
    await expect(resumed.release(TX)).rejects.toThrow('legacy-cutover-not-release-drained')
    expect(await fs.readFile(ledger(), 'utf8')).toBe(JSON.stringify(payload))
    expect(await resumed.drain(TX)).toMatchObject({ state: 'drained', mode: 'release' })
    expect(await resumed.release(TX)).toMatchObject({ state: 'released', mode: 'release' })
    expect(await fs.readFile(ledger(), 'utf8')).toBe(releasedBytes)
    expect((await s.readSyncOwnershipDisk(A)).v2).toEqual({
      entryRoots: [rootA], human: 'engine', mirror: 'off', cutoverTxId: TX,
    })
    expect(await resumed.pending(A)).toEqual([])
    expect(call).toHaveBeenCalledTimes(3)
    for (const [req] of call.mock.calls) {
      expect(req).toMatchObject({ path: '/agent/sync/human-handover/release-drain', body: { expectedOwnerRevision: 7 } })
    }
    const proof = await resumed.exitProof(TX)
    expect(proof.ownership).toBe('release-settled')
    expect(proof.current()).not.toBeNull()
    await writeFence(false)
    expect(proof.current()).toBeNull()
    await writeFence(true)
    await fs.writeFile(ledger(), JSON.stringify({ ...payload, owned: false, paused: false }))
    expect(proof.current()).toBeNull()
    await fs.writeFile(ledger(), releasedBytes)
    await fs.rename(ledger(), ledger() + '.archived')
    expect(proof.current()).not.toBeNull()
    const restarted = h.createLegacyCutoverHost({ call, releaseFence })
    expect((await restarted.release(TX)).state).toBe('released')
    expect((await restarted.exitProof(TX)).receiptHash).toBe(proof.receiptHash)
  })

  it('resumes with the same marker after a partial release and refuses a changed ledger', async () => {
    await seed()
    const call = vi.fn(async () => ({ status: 200, body: { ok: true, txId: TX, state: 'drained', drained: true, widened: false, uncertain: [] } }))
    const host = h.createLegacyCutoverHost({ allowNewTransactions: true, call, releaseFence })
    await host.begin(TX, A, releaseInput())
    const answer = await call()
    call.mockImplementationOnce(async () => { await writeFence(false); return answer })
    await expect(host.release(TX)).rejects.toThrow('legacy-cutover-release-fence-lost')
    expect(await fs.readFile(ledger(), 'utf8')).toBe(JSON.stringify(payload))
    await writeFence(true)
    call.mockRejectedValueOnce(new Error('engine stopped'))
    await expect(host.release(TX)).rejects.toThrow('engine stopped')
    expect((await s.readSyncOwnershipDisk(A)).cutoverTxId).toBe(TX)
    expect(await fs.readFile(ledger(), 'utf8')).toBe(JSON.stringify(payload))
    const restarted = h.createLegacyCutoverHost({ call, releaseFence })
    await fs.writeFile(ledger(), JSON.stringify({ ...payload, paused: false }))
    await expect(restarted.release(TX)).rejects.toThrow('legacy-cutover-release-stale')
    // Crash after clearing owned but before updating the host record.
    await fs.writeFile(ledger(), releasedBytes)
    expect(await restarted.release(TX)).toMatchObject({ state: 'released' })
    expect((await restarted.exitProof(TX)).ownership).toBe('release-settled')
  })
})

// ---- Extend verifyExit, copied line-for-line (no cross-repo import) ----
// Source: Forsion-Extend src/desktop/sync/cutoverArchive.ts @ 568ed23, verifyExit lines 43–56 and the recover()
// authorize closure lines 198–202; `check` = requireCutover from src/desktop/sync/cutoverStore.ts lines 118–120.
// Only the record fields verifyExit reads are modelled.
type ExtendRecord = { txId: string; accountHash: string; deviceId: string; accountEpoch: string
  outcome: 'binding' | 'history-only' | 'off' | 'undecided'; origin: { owned: boolean } }
function check(ok: unknown): asserts ok {
  if (!ok) throw Error('cutover_state_mismatch')
}
function verifyExit(r: ExtendRecord, proof: Omit<import('./legacyCutoverHost').ExitProof, 'current'>) {
  check(Number.isSafeInteger(proof.hostRevision) && proof.hostRevision >= 0)
  check(proof.txId === r.txId && proof.accountHash === r.accountHash && proof.deviceId === r.deviceId
    && proof.accountEpoch === r.accountEpoch && proof.writersStopped === true && /^[a-f0-9]{64}$/.test(proof.receiptHash))
  const o = proof.ownership
  if (r.outcome === 'off') {
    check(o === (r.origin.owned ? 'release-settled' : 'unclaimed'))
    return
  }
  check(typeof o === 'object' && o.drained === true && o.owner === 'content' && o.masksPreserved === true
    && o.disk.human === 'content' && o.disk.mirror === 'off' && Number.isSafeInteger(o.committedGeneration)
    && o.committedGeneration >= 0 && o.disk.humanGeneration === o.committedGeneration)
}
/** recover(): pin a structuredClone of the issued fields, verifyExit, then authorize against current(). */
function extendAccepts(r: ExtendRecord, exit: import('./legacyCutoverHost').ExitProof) {
  const { current, ...issued } = exit
  const proof = structuredClone(issued)
  const authorize = () => {
    const live = current.call(exit)
    check(live && live.hostRevision === proof.hostRevision && live.receiptHash === proof.receiptHash
      && live.txId === proof.txId && live.deviceId === proof.deviceId && live.accountHash === proof.accountHash
      && live.accountEpoch === proof.accountEpoch)
  }
  verifyExit(r, proof)
  authorize()
}

describe('exitProof against Extend verifyExit (copied)', () => {
  const rec = (outcome: ExtendRecord['outcome'], owned: boolean): ExtendRecord => ({ txId: TX, ...ID, outcome, origin: { owned } })

  it('committed proof passes for binding / history-only; a broken field or a moved host fails', async () => {
    const { host } = await drained()
    await host.commit(TX)
    const proof = await host.exitProof(TX)
    expect(() => extendAccepts(rec('binding', true), proof)).not.toThrow()
    expect(() => extendAccepts(rec('history-only', true), proof)).not.toThrow()

    const o = proof.ownership as Exclude<typeof proof.ownership, string>
    const bad = (patch: Partial<typeof proof>) => ({ ...proof, ...patch })
    expect(() => extendAccepts(rec('binding', true), bad({ ownership: { ...o, disk: { ...o.disk, humanGeneration: o.committedGeneration + 1 } } })))
      .toThrow('cutover_state_mismatch')
    expect(() => extendAccepts(rec('binding', true), bad({ receiptHash: proof.receiptHash.toUpperCase() }))).toThrow('cutover_state_mismatch')
    expect(() => extendAccepts({ ...rec('binding', true), accountEpoch: '88888888-2222-4333-8444-555555555555' }, proof)).toThrow('cutover_state_mismatch')
    // Extend 'off' wants unclaimed / release-settled, never a committed claim.
    expect(() => extendAccepts(rec('off', true), proof)).toThrow('cutover_state_mismatch')
    // authorize() fails once current() goes null (any config publish moves the host).
    await s.writeConfig({ lastPage: 'q.md' }, A)
    expect(() => extendAccepts(rec('binding', true), proof)).toThrow('cutover_state_mismatch')
  })

  it('unclaimed proof passes only for Extend off + origin not owned', async () => {
    const host = h.createLegacyCutoverHost({ allowNewTransactions: true, call: fakeTangu([{}]).call })
    await host.reserve(TX, A, input())
    const proof = await host.exitProof(TX)
    expect(() => extendAccepts(rec('off', false), proof)).not.toThrow()
    expect(() => extendAccepts(rec('off', true), proof)).toThrow('cutover_state_mismatch') // needs release-settled (not produced by G1)
    expect(() => extendAccepts(rec('binding', false), proof)).toThrow('cutover_state_mismatch')
  })
})

describe('commitLegacyCutoverOwnership', () => {
  it('CAS on expectedGeneration and refuses another txId', async () => {
    await expect(s.commitLegacyCutoverOwnership(A, TX, { expectedGeneration: 3, entryRoots: [rootA] })).rejects.toThrow('generation_conflict')
    expect(await s.commitLegacyCutoverOwnership(A, TX, { expectedGeneration: 0, entryRoots: [rootA] })).toBe(1)
    await expect(s.commitLegacyCutoverOwnership(A, '22222222-2222-4333-8444-555555555555', { expectedGeneration: 1, entryRoots: [rootA] })).rejects.toThrow('legacy-cutover-tx-conflict')
    // A later plain ownership write keeps mirror off, the generation and the marker.
    await s.writeSyncOwnershipV2(A, { entryRoots: [rootA], mirror: 'keep', human: 'engine' })
    expect((await s.readSyncOwnershipDisk(A)).v2).toMatchObject({ mirror: 'off', humanGeneration: 1, cutoverTxId: TX })
  })
})
