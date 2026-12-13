import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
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

  it('current() returns null after a revision change (record, Q or config)', async () => {
    const { host } = await drained()
    await host.commit(TX)
    const p1 = await host.exitProof(TX)
    expect(p1.current()).not.toBeNull()
    await s.writeConfig({ lastPage: 'other.md' }, A) // any config publish
    expect(p1.current()).toBeNull()

    const p2 = await host.exitProof(TX)
    expect(p2.current()).not.toBeNull()
    q.reserveLegacyCutoverRoots('22222222-2222-4333-8444-555555555555', [path.join(env.userData, 'vaults', 'C')])
    expect(p2.current()).toBeNull()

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
