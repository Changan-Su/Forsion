// Detach a disk image and return only once macOS no longer lists it as attached.
const {execFile} = require('node:child_process')
const fs = require('node:fs/promises')
const {promisify} = require('node:util')

const BUSY = 16
const FORCED_ATTEMPTS = 5
const execute = promisify(execFile)
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

/** Whole-disk device of the attached image, or null when hdiutil does not list the file. */
async function attachedDevice(file, exec) {
  const {stdout: plist} = await exec('hdiutil', ['info', '-plist'])
  const parsing = exec('plutil', ['-convert', 'json', '-o', '-', '-'])
  parsing.child?.stdin.end(plist)
  const {images} = JSON.parse((await parsing).stdout)
  // hdiutil lists the path exactly as it was attached, which can contain symbolic links.
  const target = await fs.realpath(file)
  for (const image of images) {
    const listed = image['image-path']
    const resolved = await fs.realpath(listed).catch(() => listed)
    if (resolved === target) return image['system-entities'][0]['dev-entry']
  }
  return null
}

/**
 * A busy detach (exit 16) can still finish on its own moments later. A forced detach then
 * fails with "No such file or directory", so every failure is checked against the attached list.
 */
module.exports = async function detachDmg(file, mount, {exec = execute, find = attachedDevice, pause = wait} = {}) {
  let failure
  try {
    await exec('hdiutil', ['detach', mount])
    return
  } catch (error) {
    failure = error
  }
  for (let attempt = 0; ; attempt++) {
    const device = await find(file, exec)
    if (!device) return
    if (attempt === 0 ? failure.code !== BUSY : attempt === FORCED_ATTEMPTS) throw failure
    if (attempt) await pause(1000)
    try {
      await exec('hdiutil', ['detach', device, '-force'])
      return
    } catch (error) {
      failure = error
    }
  }
}
