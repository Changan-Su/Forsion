// Detach a mounted disk image by device. A busy detach can unmount the volume and still
// leave the disk attached; retrying by mount point then fails with "No such file".
const {execFile} = require('node:child_process')
const fs = require('node:fs')
const {promisify} = require('node:util')
const exec = promisify(execFile)

// The first line of `hdiutil attach` is the image's own disk; later lines are its volumes.
function imageDevice(attachOutput) {
  const device = /^\/dev\/disk\d+/m.exec(attachOutput)?.[0]
  if (!device) throw new Error('hdiutil attach reported no device')
  return device
}

const resolved = file => { try { return fs.realpathSync(file) } catch { return file } }

// Match the image path too: macOS reuses disk numbers once an image is gone. hdiutil may
// list the path through a symlink such as /var, so both sides are resolved.
function isAttached(info, image, device) {
  const file = resolved(image)
  return info.split(/^=+$/m).some(block => {
    const lines = block.split('\n')
    return lines.some(line => /^image-path\s*:/.test(line) && resolved(line.slice(line.indexOf(':') + 1).trim()) === file) &&
      lines.some(line => line.split(/\s/)[0] === device)
  })
}

async function detachImage(file, device, {run = args => exec('hdiutil', args, {timeout: 60000}), attempts = 6, delay = 2000} = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      await run(['detach', device, ...(attempt > 1 ? ['-force'] : [])])
      return
    } catch (error) {
      if (!isAttached((await run(['info'])).stdout, file, device)) return
      if (attempt >= attempts) throw error
      console.warn(`[dmg] ${device} is still attached, retrying: ${String(error.stderr || error.message).trim()}`)
    }
    await new Promise(resolve => setTimeout(resolve, delay))
  }
}

module.exports = {detachImage, imageDevice, isAttached}
