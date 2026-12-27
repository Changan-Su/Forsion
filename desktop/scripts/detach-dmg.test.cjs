const test = require('node:test')
const assert = require('node:assert/strict')
const {execFileSync, spawn} = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {detachImage, imageDevice, isAttached} = require('../build/detach-dmg.cjs')

const image = __filename
const info = (file, device) => 'images : 1\n' + '='.repeat(48) +
  `\nimage-path      : ${file}\nimage-type      : read-only\n${device}\tGUID_partition_scheme\t\n${device}s1\tApple_HFS\t/mnt\n`
const failure = () => Object.assign(new Error('detach failed'), {code: 16, stderr: 'Resource busy'})

function fake(detachResults, attached) {
  const calls = []
  return {calls, run: async args => {
    calls.push(args.join(' '))
    if (args[0] === 'info') {
      if (attached instanceof Error) throw attached
      return {stdout: attached}
    }
    if (!detachResults.shift()) throw failure()
    return {stdout: ''}
  }}
}

test('the image disk is the first device reported by attach', () => {
  assert.equal(imageDevice('/dev/disk31         \tGUID_partition_scheme\n/dev/disk31s1\tApple_HFS\t/mnt\n'), '/dev/disk31')
  assert.throws(() => imageDevice(''), /no device/)
})

test('a disk number reused by another image is not ours', () => {
  assert.equal(isAttached(info(image, '/dev/disk3'), image, '/dev/disk3'), true)
  assert.equal(isAttached(info('/other.dmg', '/dev/disk3'), image, '/dev/disk3'), false)
  assert.equal(isAttached(info(image, '/dev/disk31'), image, '/dev/disk3'), false)
})

test('a busy detach is retried by device with force', async () => {
  const hdi = fake([false, true], info(image, '/dev/disk3'))
  await detachImage(image, '/dev/disk3', {run: hdi.run, delay: 0})
  assert.deepEqual(hdi.calls, ['detach /dev/disk3', 'info', 'detach /dev/disk3 -force'])
})

test('an image that is already gone counts as detached', async () => {
  const hdi = fake([false], info('/other.dmg', '/dev/disk3'))
  await detachImage(image, '/dev/disk3', {run: hdi.run, delay: 0})
  assert.deepEqual(hdi.calls, ['detach /dev/disk3', 'info'])
})

test('a stuck image or unreadable image list fails', async () => {
  const stuck = fake([], info(image, '/dev/disk3'))
  await assert.rejects(detachImage(image, '/dev/disk3', {run: stuck.run, delay: 0, attempts: 3}), /detach failed/)
  assert.equal(stuck.calls.filter(c => c.startsWith('detach')).length, 3)
  const unknown = fake([false], new Error('info unavailable'))
  await assert.rejects(detachImage(image, '/dev/disk3', {run: unknown.run, delay: 0}), /info unavailable/)
})

test('a real image is released while a process holds its volume open',
  {skip: process.platform !== 'darwin' && 'needs hdiutil', timeout: 60000}, async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'detach-dmg-'))
    t.after(() => fs.rmSync(root, {recursive: true, force: true}))
    const source = path.join(root, 'source'), mount = path.join(root, 'mount'), file = path.join(root, 'test.dmg')
    fs.mkdirSync(source); fs.mkdirSync(mount); fs.writeFileSync(path.join(source, 'held'), 'x')
    execFileSync('hdiutil', ['create', '-quiet', '-srcfolder', source, '-fs', 'HFS+', '-format', 'UDRW', file])
    const device = imageDevice(execFileSync('hdiutil', ['attach', file, '-nobrowse', '-mountpoint', mount], {encoding: 'utf8'}))
    const listed = () => execFileSync('hdiutil', ['info'], {encoding: 'utf8'})
    assert.equal(isAttached(listed(), file, device), true)
    // Leave nothing attached on a developer's machine when an assertion fails.
    t.after(() => { try { execFileSync('hdiutil', ['detach', device, '-force'], {stdio: 'ignore'}) } catch {} })
    const holder = spawn('tail', ['-f', path.join(mount, 'held')], {stdio: ['ignore', 'pipe', 'ignore']})
    t.after(() => holder.kill())
    await new Promise(resolve => holder.stdout.once('data', resolve))
    await detachImage(file, device, {delay: 200})
    assert.equal(isAttached(listed(), file, device), false)
  })
