import { afterEach, beforeEach, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { markOwnerExited, markOwnerRunning, ownerStopped } from './ownerRun'

let dir = ''
const file = () => join(dir, 'owner-run.json')
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'forsion-owner-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

it('没有记录、写坏了、进程号还活着 = 当在跑', () => {
  expect(ownerStopped(dir)).toBe(false)
  for (const bad of ['', '{', 'null', '[]', '{"exited":true}', '{"pid":"7","exited":true}', '{"pid":-1,"exited":true}', '{"pid":1.5}']) {
    writeFileSync(file(), bad)
    expect(ownerStopped(dir, () => false), bad).toBe(false)
  }
  markOwnerRunning(dir)
  expect(ownerStopped(dir)).toBe(false)
})

it('正常退出、进程没了 = 没开着;重新开起来又算在跑', () => {
  markOwnerRunning(dir, 101)
  expect(ownerStopped(dir, () => false)).toBe(true)
  markOwnerExited(dir, 101)
  expect(ownerStopped(dir, () => true)).toBe(true)
  markOwnerRunning(dir, 102)
  expect(ownerStopped(dir, () => true)).toBe(false)
})

it('退得慢的旧进程不改新进程的记录;从没写过记录的也不补一份', () => {
  markOwnerExited(dir, 101)
  expect(existsSync(file())).toBe(false)
  markOwnerRunning(dir, 102)
  markOwnerExited(dir, 101)
  expect(ownerStopped(dir, () => true)).toBe(false)
})
