// The stock target has populated the image and finished any configured signing.
// Installation acceptance can read the final image while its blockmap is generated.
const fs = require('node:fs/promises')
const path = require('node:path')

exports.default = async function finalizeMacDmg(event) {
  if (event.target?.name !== 'dmg' || !event.file?.endsWith('.dmg')) return
  let finishZip
  if (process.env.FORSION_EARLY_DMG === '1' && event.target.options?.format === 'UDRW') {
    const { takePendingImage } = require('./notarize-update-zip.cjs')
    console.log('[mac-dmg] Writable image ready')
    const completed = await takePendingImage(event.target)()
    finishZip = completed.finishZip
    await require('./staple-dmg.cjs')(event.file, completed.app, event.target.options.shrink !== false)
    console.log('[mac-dmg] Stapled, compressed image ready')
  }
  if (process.env.FORSION_MAC_CHECKPOINTS) {
    await fs.writeFile(path.join(process.env.FORSION_MAC_CHECKPOINTS, 'image'), '')
  }
  const { createBlockmap } = require('app-builder-lib/out/targets/differentialUpdateInfoBuilder')
  event.updateInfo = await createBlockmap(event.file, event.target, event.packager, event.safeArtifactName)
  if (finishZip) await finishZip.catch(error => { throw error || new Error('Updater ZIP finalization failed') })
  event.isWriteUpdateInfo = true
}
