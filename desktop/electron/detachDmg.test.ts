import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const detachDmg = createRequire(import.meta.url)('../build/detach-dmg.cjs')
const failed = (code: number, message: string) => Object.assign(new Error(message), { code })
const busy = failed(16, 'Resource busy')
const missing = failed(1, 'No such file or directory')

let dir: string
let image: string
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'detach-dmg-')))
  image = path.join(dir, 'test.dmg')
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

/** Each detach consumes one result (null = success); each lookup consumes one device (null = gone). */
function hdiutil(results: Array<Error | null>, devices: Array<string | null>) {
  fs.writeFileSync(image, '')
  const calls: string[] = []
  const exec = async (_: string, args: string[]) => {
    calls.push(args.slice(1).join(' '))
    const result = results.shift()
    if (result === undefined) throw new Error('Unexpected detach')
    if (result) throw result
  }
  return { calls, options: { exec, find: async () => devices.shift(), pause: async () => {} } }
}

describe('detachDmg', () => {
  it('stops after a normal detach', async () => {
    const { calls, options } = hdiutil([null], [])
    await detachDmg(image, '/mount', options)
    expect(calls).toEqual(['/mount'])
  })
  it('accepts an image that detaches itself after reporting busy', async () => {
    const { calls, options } = hdiutil([busy], [null])
    await detachDmg(image, '/mount', options)
    expect(calls).toEqual(['/mount'])
  })
  it('accepts an image that disappears just before the forced detach', async () => {
    const { calls, options } = hdiutil([busy, missing], ['/dev/disk8', null])
    await detachDmg(image, '/mount', options)
    expect(calls).toEqual(['/mount', '/dev/disk8 -force'])
  })
  it('forces a busy image and reports one that stays attached', async () => {
    const forced = hdiutil([busy, busy, null], ['/dev/disk8', '/dev/disk8'])
    await detachDmg(image, '/mount', forced.options)
    expect(forced.calls).toHaveLength(3)

    const stuck = hdiutil(Array(6).fill(busy), Array(6).fill('/dev/disk8'))
    await expect(detachDmg(image, '/mount', stuck.options)).rejects.toBe(busy)
    expect(stuck.calls).toHaveLength(6)
  })
  it('does not force after any other failure while the image is attached', async () => {
    const { calls, options } = hdiutil([missing], ['/dev/disk8'])
    await expect(detachDmg(image, '/mount', options)).rejects.toBe(missing)
    expect(calls).toHaveLength(1)
  })
  it('does not treat a failed lookup as detached', async () => {
    const { options } = hdiutil([busy], [])
    const find = async () => { throw new Error('info failed') }
    await expect(detachDmg(image, '/mount', { ...options, find })).rejects.toThrow('info failed')
  })

  it.runIf(process.platform === 'darwin')('detaches real images that are busy or already gone', async () => {
    const mount = path.join(dir, 'volume')
    const run = (...args: string[]) => execFileSync('hdiutil', args, { encoding: 'utf8', stdio: 'pipe' })
    const attached = () => run('info').includes(path.basename(dir))
    const linked = path.join(dir, 'link')
    fs.symlinkSync(dir, linked)
    fs.mkdirSync(mount)
    run('create', '-size', '5m', '-fs', 'HFS+', '-volname', 'DetachTest', image)
    const attach = (file = image) => run('attach', file, '-readwrite', '-nobrowse', '-owners', 'off', '-mountpoint', mount)

    for (const file of [image, path.join(linked, 'test.dmg')]) {
      attach(file)
      const open = fs.openSync(path.join(mount, 'open'), 'w')
      try { await detachDmg(file, mount) } finally { fs.closeSync(open) }
      expect(attached()).toBe(false)
    }

    attach()
    run('detach', mount)
    await detachDmg(image, mount)
    expect(attached()).toBe(false)
  }, 60_000)
})
