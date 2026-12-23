// Finish the writable image produced by the standard DMG target. Preserve its
// filesystem and Finder layout, and replace the artifact only after conversion.
const {execFile} = require('node:child_process')
const fs = require('node:fs/promises')
const path = require('node:path')
const {promisify} = require('node:util')
const detachDmg = require('./detach-dmg.cjs')
const exec = promisify(execFile)

module.exports = async function stapleDmg(file, signedApp, shrink) {
  const work = await fs.mkdtemp(path.join(path.dirname(file), '.dmg-final-'))
  const mount = path.join(work, 'volume')
  const output = path.join(work, 'compressed.dmg')
  await fs.mkdir(mount)
  try {
    await exec('hdiutil', ['attach', file, '-readwrite', '-nobrowse', '-owners', 'off', '-mountpoint', mount])
    let failure
    try {
      const app = path.join(mount, path.basename(signedApp))
      const ticket = path.join('Contents', 'CodeResources')
      await exec('ditto', [path.join(signedApp, ticket), path.join(app, ticket)])
      await exec('xcrun', ['stapler', 'validate', app])
    } catch (error) {
      failure = error
    }
    try {
      await detachDmg(file, mount)
    } catch (error) {
      if (!failure) throw error
      console.warn('[mac-dmg] Could not detach the image:', error.message)
    }
    if (failure) throw failure
    if (shrink) await exec('hdiutil', ['resize', '-quiet', '-sectors', 'min', file])
    const level = process.env.ELECTRON_BUILDER_COMPRESSION_LEVEL || '9'
    const compression = Number(level) ? ['-imagekey', 'lzfse-level=' + level] : []
    await exec('hdiutil', ['convert', file, '-format', 'ULFO', '-o', output, ...compression])
    await fs.rename(output, file)
  } finally {
    // Never recursively remove a path that could still be mounted.
    try {
      await fs.rm(output, {force:true})
      await fs.rmdir(mount)
      await fs.rmdir(work)
    } catch (error) {
      console.warn('[mac-dmg] Could not remove temporary image directory:', error.message)
    }
  }
}
