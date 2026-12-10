// Submit the signed app once, then add Apple's ticket to that same ZIP. Only the
// stapled archive is registered with electron-builder's updater metadata writer.
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const fs = require('node:fs/promises')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const exec = promisify(execFile)

async function checkpoint(name) {
  if (process.env.FORSION_MAC_CHECKPOINTS) await fs.writeFile(path.join(process.env.FORSION_MAC_CHECKPOINTS, name), '')
}

async function accepted(zip, auth, onSubmitted) {
  const submit = await exec('xcrun', ['notarytool', 'submit', zip, ...auth, '--output-format', 'json'])
  const { id } = JSON.parse(submit.stdout)
  if (!/^[a-f0-9-]{36}$/i.test(id)) throw new Error('Missing Apple notarization submission ID')
  console.log('[mac-notary] Submitted ' + id)
  await checkpoint('submitted')
  onSubmitted()
  // Polling is bounded by the packaging step's 50-minute timeout.
  let failures = 0
  for (;;) {
    let info
    try {
      const response = await exec('xcrun', ['notarytool', 'info', id, ...auth, '--output-format', 'json'])
      info = JSON.parse(response.stdout)
      failures = 0
    } catch (error) {
      if (++failures >= 3) throw error
      await delay(10000)
      continue
    }
    if (info.status === 'Accepted') return
    if (info.status !== 'In Progress') throw new Error('Apple notarization ' + id + ': ' + info.status)
    await delay(12000)
  }
}

exports.default = async function notarizeUpdateZip(context) {
  const {packager, appOutDir, outDir, arch} = context
  const { ArchiveTarget } = require('app-builder-lib/out/targets/ArchiveTarget')
  const { createBlockmap } = require('app-builder-lib/out/targets/differentialUpdateInfoBuilder')
  const appName = packager.appInfo.productFilename + '.app'
  const app = path.join(appOutDir, appName)
  const target = new ArchiveTarget('zip', outDir, packager, true)
  const name = packager.expandArtifactNamePattern(target.options, 'zip', arch)
  const zip = path.join(outDir, name)
  const auth = ['--key', process.env.APPLE_API_KEY, '--key-id', process.env.APPLE_API_KEY_ID, '--issuer', process.env.APPLE_API_ISSUER]
  await exec('codesign', ['--verify', '--deep', '--strict', app])
  // The updater ZIP carries the bundle, including symbolic links and resource forks.
  await exec('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', '--zlibCompressionLevel', '4', app, zip])
  await accepted(zip, auth, () => {
    require('./afterPack.cjs').verifyPackagedOffice(context, path.join(app, 'Contents', 'Resources'))
  })
  console.log('[mac-notary] Apple accepted ' + name)
  for (let attempt = 1; ; attempt++) {
    try { await exec('xcrun', ['stapler', 'staple', app]); break }
    catch (error) {
      if (attempt === 4) throw error
      await delay(3000 * attempt)
    }
  }
  await exec('xcrun', ['stapler', 'validate', app])
  const ticket = appName + '/Contents/CodeResources'
  // ZIP's timestamp granularity can otherwise leave an existing ticket untouched.
  await exec('/usr/bin/zip', ['-q', '-d', zip, ticket], {cwd:appOutDir}).catch(error => {
    if (error.code !== 12) throw error // no matching entry in the pre-staple archive
  })
  await exec('/usr/bin/zip', ['-q', zip, ticket], {cwd:appOutDir})
  const delivered = await exec('unzip', ['-p', zip, ticket], {encoding:'buffer'})
  if (!delivered.stdout.equals(await fs.readFile(path.join(appOutDir, ticket)))) throw new Error('Updater ZIP ticket mismatch')
  await checkpoint('updater')
  const safeArtifactName = packager.computeSafeArtifactName(name, 'zip', arch)
  // The DMG target can read the stapled app while the updater blockmap is computed.
  // Hold the builder's DMG completion event until the updater is registered, including failures.
  const finishZip = (async () => {
    const updateInfo = await createBlockmap(zip, target, packager, safeArtifactName || name)
    await packager.info.emitArtifactBuildCompleted({file:zip, safeArtifactName, target, arch, packager, updateInfo, isWriteUpdateInfo:true})
  })()
  if (!context.targets.some(target => target.name === 'dmg')) return finishZip
  // Observe an early rejection until the DMG is ready to join both targets.
  finishZip.catch(() => {})
  packager.info.onArtifactCreated(async event => {
    if (event.target?.name !== 'dmg' || !event.file?.endsWith('.dmg')) return
    await finishZip.catch(error => { throw error || new Error('Updater ZIP finalization failed') })
  })
}
