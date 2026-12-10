// The stock DMG target has finished compression and signing at this event.
// Installation acceptance can read the final image while its blockmap is generated.
const fs = require('node:fs/promises')
const path = require('node:path')

exports.default = async function finalizeMacDmg(event) {
  if (event.target?.name !== 'dmg' || !event.file?.endsWith('.dmg')) return
  if (process.env.FORSION_MAC_CHECKPOINTS) {
    await fs.writeFile(path.join(process.env.FORSION_MAC_CHECKPOINTS, 'image'), '')
  }
  const { createBlockmap } = require('app-builder-lib/out/targets/differentialUpdateInfoBuilder')
  event.updateInfo = await createBlockmap(event.file, event.target, event.packager, event.safeArtifactName)
  event.isWriteUpdateInfo = true
}
