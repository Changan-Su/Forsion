import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { acquireRunLock, releaseRunLock, processRunLockHost, type RunLockHost } from '../../unit/runLock'

let dir: string, lockPath: string
const children: ChildProcess[] = []
const exists = (path: string) => stat(path).then(() => true, () => false)
const host = (over: Partial<RunLockHost>): RunLockHost => ({ ...processRunLockHost, bootId: async () => undefined, ...over })

beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'unit-run-lock-')); lockPath = join(dir, 'run.lock') })
afterEach(async () => { for (const child of children.splice(0)) child.kill('SIGKILL'); await rm(dir, { recursive: true, force: true }) })

describe('Unit run lock', () => {
  it('reclaims a lock left with its own pid (container pid 1 after an unclean stop)', async () => {
    await writeFile(lockPath, String(process.pid))
    await acquireRunLock(lockPath)
    expect(await readFile(lockPath, 'utf8')).toBe(String(process.pid))
  })

  it('treats a leftover pid 1 as stale when this Unit is pid 1', async () => {
    await writeFile(lockPath, '1')
    await acquireRunLock(lockPath, host({ pid: 1 }))
    expect(await readFile(lockPath, 'utf8')).toBe('1')
  })

  it('refuses while the recorded pid belongs to another live process', async () => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    children.push(child)
    await writeFile(lockPath, String(child.pid))
    await expect(acquireRunLock(lockPath)).rejects.toThrow('This Unit is already running')
    expect(await readFile(lockPath, 'utf8')).toBe(String(child.pid))
  })

  it('reclaims a lock whose pid has exited', async () => {
    const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' })
    const pid = child.pid!
    await new Promise((done) => child.once('exit', done))
    await writeFile(lockPath, String(pid))
    await acquireRunLock(lockPath)
    expect(await readFile(lockPath, 'utf8')).toBe(String(process.pid))
  })

  it('keeps refusing an empty or unparsable lock', async () => {
    await writeFile(lockPath, '')
    await expect(acquireRunLock(lockPath)).rejects.toThrow('Unit startup is locked')
    await writeFile(lockPath, 'abc')
    await expect(acquireRunLock(lockPath)).rejects.toThrow('Unit startup is locked')
  })

  it('reclaims a live pid recorded under a different boot id, but not under the same one', async () => {
    const alive = () => true
    await writeFile(lockPath, '4242'); await writeFile(`${lockPath}.boot`, '4242 boot-a\n')
    await expect(acquireRunLock(lockPath, host({ pid: 7, alive, bootId: async () => 'boot-a' }))).rejects.toThrow('already running')
    await acquireRunLock(lockPath, host({ pid: 7, alive, bootId: async () => 'boot-b' }))
    expect(await readFile(lockPath, 'utf8')).toBe('7')
    expect(await readFile(`${lockPath}.boot`, 'utf8')).toBe('7 boot-b\n')
  })

  it('ignores a boot sidecar that names a different pid', async () => {
    await writeFile(lockPath, '4242'); await writeFile(`${lockPath}.boot`, '999 boot-a\n')
    await expect(acquireRunLock(lockPath, host({ pid: 7, alive: () => true, bootId: async () => 'boot-b' }))).rejects.toThrow('already running')
  })

  it('ignores a boot sidecar older than the lock (left behind by an older Unit or a crash)', async () => {
    await writeFile(`${lockPath}.boot`, '4242 boot-a\n'); await writeFile(lockPath, '4242')
    const old = new Date(Date.now() - 60_000)
    await utimes(`${lockPath}.boot`, old, old)
    await expect(acquireRunLock(lockPath, host({ pid: 7, alive: () => true, bootId: async () => 'boot-b' }))).rejects.toThrow('already running')
  })

  it('keeps the lock a bare pid for older readers and releases both files', async () => {
    await acquireRunLock(lockPath, host({ bootId: async () => 'boot-x' }))
    expect(Number(await readFile(lockPath, 'utf8'))).toBe(process.pid)
    expect(await exists(`${lockPath}.boot`)).toBe(true)
    await releaseRunLock(lockPath)
    expect(await exists(lockPath)).toBe(false)
    expect(await exists(`${lockPath}.boot`)).toBe(false)
  })
})
