import { expect, it, vi } from 'vitest'
import type { OnlineVaultRef } from '@amadeus-shared/ipc'
import { createOnlineLandingEngine } from './onlineLandingEngine'

const ref: OnlineVaultRef = { kind: 'online', account: 'a'.repeat(64), name: 'Notes', vaultId: 'notes', libraryId: 'notes', prefix: 'Amadeus/' }
const local = { url: 'http://127.0.0.1:12345', token: 'fixture', pid: 123 }
const receipt = { path: 'File.md', fileId: 'file', seq: 2, hash: 'b'.repeat(64) }

it('uses the current local bearer channel for seal, renewal and release', async () => {
  let connection = local
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ state: 'sealed', receipts: [receipt], uncertain: [] }))
    .mockResolvedValueOnce(Response.json({ ok: true })).mockResolvedValueOnce(Response.json({ ok: true }))
  const lease = createOnlineLandingEngine(() => connection, fetcher)(ref, 'seal-id')!
  await expect(lease.result).resolves.toEqual({ state: 'sealed', receipts: [receipt], uncertain: [] })
  expect(lease.valid()).toBe(true)
  await expect(lease.renew()).resolves.toBe(true)
  connection = { ...local, pid: local.pid + 1 }
  expect(lease.valid()).toBe(false)
  await lease.release()
  expect(fetcher.mock.calls.map(([url]) => String(url).split('/').at(-1))).toEqual(['seal', 'renew', 'unseal'])
  for (const [, init] of fetcher.mock.calls) {
    expect(new Headers(init?.headers).has('Authorization')).toBe(true)
    expect(init?.redirect).toBe('error')
    expect(JSON.parse(String(init?.body))).toMatchObject({ ref, id: 'seal-id' })
  }
})

it('keeps cutover unavailable for an old engine or a non-local address', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 404 }))
  const external = createOnlineLandingEngine(() => ({ ...local, url: 'https://engine.invalid' }), fetcher)
  expect(external(ref, 'seal-id')).toBeNull()
  expect(fetcher).not.toHaveBeenCalled()
  const legacy = createOnlineLandingEngine(() => local, fetcher)(ref, 'seal-id')!
  await expect(legacy.result).resolves.toEqual({ state: 'unsupported' })
  await legacy.release()
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it.each(['../File.md', ' File.md'])('rejects an invalid engine receipt path %s and releases the possible lease', async (path) => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ state: 'sealed', receipts: [{ ...receipt, path }], uncertain: [] }))
    .mockResolvedValueOnce(Response.json({ ok: true }))
  const lease = createOnlineLandingEngine(() => local, fetcher)(ref, 'seal-id')!
  await expect(lease.result).resolves.toBeNull()
  await lease.release()
  expect(fetcher.mock.calls.map(([url]) => String(url).split('/').at(-1))).toEqual(['seal', 'unseal'])
})

it('releases a seal that is accepted after the first unseal request', async () => {
  let confirm!: (response: Response) => void
  const fetcher = vi.fn<typeof fetch>().mockImplementationOnce(() => new Promise(resolve => { confirm = resolve }))
    .mockResolvedValueOnce(Response.json({ ok: false }))
    .mockResolvedValueOnce(Response.json({ ok: true }))
  const lease = createOnlineLandingEngine(() => local, fetcher)(ref, 'seal-id')!
  const releasing = lease.release()
  confirm(Response.json({ state: 'sealed', receipts: [], uncertain: [] }))
  await releasing
  expect(fetcher.mock.calls.map(([url]) => String(url).split('/').at(-1))).toEqual(['seal', 'unseal', 'unseal'])
})

it('includes the committed outcome on the authenticated unseal request', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ state: 'sealed', receipts: [], uncertain: [] }))
    .mockResolvedValueOnce(Response.json({ ok: true }))
  const lease = createOnlineLandingEngine(() => local, fetcher)(ref, 'seal-id')!
  await lease.result
  await lease.release('committed')
  expect(JSON.parse(String(fetcher.mock.calls[1][1]?.body))).toMatchObject({ id: 'seal-id', outcome: 'committed' })
})
