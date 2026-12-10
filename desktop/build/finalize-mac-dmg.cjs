// The stock target has populated the image and finished any configured signing.
// Installation acceptance can read the final image while its blockmap is generated.
const fs = require('node:fs/promises')
const path = require('node:path')

exports.default = async function finalizeMacDmg(event) {
  if (event.target?.name !== 'dmg' || !event.file?.endsWith('.dmg')) return
  let finishZip
  if (event.target.options.format === 'UDRW' && process.env.FORSION_EARLY_DMG === '1') {
    const { takePendingImage } = require('./notarize-update-zip.cjs')
    console.log('[mac-dmg] Writable image ready')
    const completed = await takePendingImage(event.packager)()
    finishZip = completed.finishZip
    await require('./staple-dmg.cjs')(event.file, completed.app)
    if (event.target.options.sign === true) await event.target.signDmg(event.file)
    console.log('[mac-dmg] Stapled, compressed image ready')
  }
  if (process.env.FORSION_MAC_CHECKPOINTS) {
    await fs.writeFile(path.join(process.env.FORSION_MAC_CHECKPOINTS, 'image'), '')
  }
  const { createBlockmap } = require('app-builder-lib/out/targets/differentialUpdateInfoBuilder')
  event.updateInfo = await createBlockmap(event.file, event.target, event.packager, event.safeArtifactName)
  await finishZip
  event.isWriteUpdateInfo = true
}
