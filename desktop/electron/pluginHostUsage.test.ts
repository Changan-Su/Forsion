import { beforeEach, afterEach, it, expect } from 'vitest'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { IPC } from '../shared/amadeus/ipc'
import { grantWrites } from '../shared/pluginHostChannels'
import { createHostUsage } from './pluginHostUsage'

let home: string
let file: string
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'host-usage-'))
  file = join(home, 'plugin-host-usage.v1.json')
})
afterEach(() => rm(home, { recursive: true, force: true }))

it('records only allowlisted fields and values and merges across atomic rewrites', async () => {
  const u = createHostUsage(home)
  u.note(IPC.pluginDataRead, ['reader'], 'reader')
  u.note(IPC.pluginDataWrite, ['reader', 'private'], 'reader')
  u.note(IPC.pluginStorage, [{ id: 'reader', op: 'write' }], 'reader')
  for (const addon of [undefined, null, '']) u.note(IPC.pluginStorage, [{ id: 'target', op: 'list', addon }], 'reader')
  expect(u.snapshot().rows).toEqual([])
  u.note(IPC.pluginDataWrite, ['target', 'private', { backup: true }], 'reader')
  u.note(IPC.pluginDataRead, ['target'], 'reader')
  u.note(IPC.pluginStorage, [{ id: 'target', op: 'write', path: 'a.txt', data: 'private' }], 'reader')
  u.note(IPC.pluginStorage, [{ id: '../private', op: 'private' }], null)
  u.note(IPC.pluginDataPeek, ['target', 'other'], null)
  u.note(grantWrites.set.channel, ['reader', { private: true }, { private: false }], null)
  await u.flush()
  const saved = JSON.parse(await readFile(file, 'utf8'))
  expect(Object.keys(saved).sort()).toEqual(['incomplete', 'rows', 'v'])
  expect(saved.rows).toHaveLength(6)
  expect(saved.rows.map((r: { claimedId: unknown }) => r.claimedId)).toEqual(['target', 'target', 'target', null, 'other', 'reader'])
  for (const [i, r] of saved.rows.entries()) {
    expect(Object.keys(r).sort()).toEqual(['caller', 'channel', 'claimedId', 'count', 'firstAt', 'lastAt', 'operation'])
    expect(r.caller).toEqual(i < 3 ? { kind: 'inferred', id: 'reader' } : { kind: 'unknown' })
    expect(r.firstAt).toEqual(r.lastAt)
    expect(r.count).toBe(1)
  }
  expect(saved.rows[3].operation).toBe('unknown')
  expect(JSON.stringify(saved)).not.toMatch(/private|a\.txt|backup/)
  const next = createHostUsage(home)
  next.note(IPC.pluginDataRead, ['target'], 'reader')
  await next.flush()
  expect(createHostUsage(home).snapshot().rows[1].count).toBe(2)
})

it.each(['', '{', '{"v":2,"rows":[],"incomplete":false}', '{"v":1,"rows":[{}],"incomplete":false}'])('preserves unknown history %s', async raw => {
  await writeFile(file, raw)
  const u = createHostUsage(home)
  u.note(IPC.pluginDataRead, ['target'], null)
  await u.flush()
  expect(u.snapshot().rows).toHaveLength(1)
  expect(await readFile(file, 'utf8')).toBe(raw)
})

it('does not overwrite an unreadable file even if it becomes available later', async () => {
  await mkdir(file)
  const u = createHostUsage(home)
  await rm(file, { recursive: true })
  u.note(IPC.pluginDataPeek, ['target'], null)
  await u.flush()
  await expect(readFile(file, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  expect(u.summary()).toHaveLength(1)
})

it('leaves externally changed history intact', async () => {
  const u = createHostUsage(home)
  await writeFile(file, 'changed')
  u.note(IPC.pluginDataRead, ['target'], null)
  await u.flush()
  expect(await readFile(file, 'utf8')).toBe('changed')
})

it('keeps all 500 existing keys and continues incrementing them at capacity', async () => {
  const u = createHostUsage(home)
  for (let i = 0; i <= 500; i++) u.note(IPC.pluginDataRead, ['p-' + i], null)
  u.note(IPC.pluginDataRead, ['p-0'], null)
  await u.flush()
  const saved = createHostUsage(home).snapshot()
  expect(saved.incomplete).toBe(true)
  expect(saved.rows.length).toBe(500)
  expect(saved.rows[0]).toMatchObject({ claimedId: 'p-0', count: 2 })
  expect(saved.rows[499].claimedId).toBe('p-499')
})
