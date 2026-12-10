// Bind the successful producing run to the exact immutable Actions archives.
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')

const distributions = ['default', 'no-extend']
const archives = ['forsion-release-metadata', 'forsion-android']
for (const os of ['macos-latest', 'windows-2022', 'ubuntu-latest']) {
  for (const distribution of distributions) archives.push(`forsion-${os}-${distribution}`)
}

function inventory(items) {
  return archives.map(name => {
    const matches = items.filter(a => !a.expired && a.name === name)
    if (matches.length !== 1) throw new Error('Missing or duplicate archive: ' + name)
    const {id, digest} = matches[0]
    if (!Number.isSafeInteger(id) || !/^sha256:[a-f0-9]{64}$/.test(digest)) throw new Error('Invalid archive identity: ' + name)
    return {name, id, digest}
  })
}

function expectedFiles(version, android) {
  const files = new Set()
  for (const flavor of ['', '-NoExtend']) {
    const prefix = 'Forsion' + flavor + '-' + version
    for (const suffix of ['-arm64.dmg', '-arm64.zip', '-x64.exe']) {
      files.add(prefix + suffix)
      files.add(prefix + suffix + '.blockmap')
    }
    files.add(prefix + '-x86_64.AppImage')
    const channel = flavor ? 'latest-no-extend' : 'latest'
    for (const platform of ['', '-mac', '-linux']) files.add(channel + platform + '.yml')
  }
  if (android) files.add(android)
  return files
}

function collect(inDir, outDir, version, commit, run, promoted) {
  const path = require('node:path')
  const read = file => JSON.parse(fs.readFileSync(file, 'utf8'))
  const meta = path.join(inDir, 'forsion-release-metadata')
  const manifest = read(path.join(meta, 'build-materials.json'))
  if (manifest.commit !== commit || Object.values(manifest.platforms).some(p => p.commit !== commit || p.run !== run)) {
    throw new Error('Build evidence does not match the selected commit and run')
  }
  const apks = (manifest.platforms.android?.artifacts || []).filter(a => a.name.endsWith('.apk'))
  const apkName = apks[0]?.name
  if (apks.length > 1 || (promoted && !apkName) ||
      (apkName && ![`Forsion-Tangu-${version}-android.apk`, `Forsion-Tangu-${version}-android-debug.apk`].includes(apkName))) {
    throw new Error('Unexpected APK inventory for ' + version)
  }
  const files = expectedFiles(version, apkName)
  files.add('build-materials.json')
  if (!manifest.sbom.identical) for (const s of manifest.sbom.files) files.add(s.name)
  fs.mkdirSync(outDir)
  for (const archive of fs.readdirSync(inDir)) {
    if (!archives.includes(archive)) throw new Error('Unexpected archive: ' + archive)
    const dir = path.join(inDir, archive)
    for (const item of fs.readdirSync(dir, {withFileTypes:true})) {
      if (!item.isFile() || !files.delete(item.name)) throw new Error('Unexpected or duplicate release asset: ' + item.name)
      fs.renameSync(path.join(dir, item.name), path.join(outDir, item.name))
    }
  }
  if (files.size) throw new Error('Missing release assets: ' + [...files].join(', '))
}

if (require.main === module) {
  const {GITHUB_REPOSITORY: repo, SOURCE_RUN: run, GITHUB_OUTPUT: output} = process.env
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], {encoding:'utf8'}).trim()
  const mode = process.argv[2]
  if (mode === 'collect') {
    collect('downloads', 'artifacts', require('../package.json').version, commit, run, process.env.PROMOTED === 'true')
  } else {
    const response = execFileSync('gh', ['api', `repos/${repo}/actions/runs/${run}/artifacts?per_page=100`], {encoding:'utf8'})
    const artifacts = inventory(JSON.parse(response).artifacts)
    const receipt = {repo, commit, run, artifacts}
    if (mode === 'record') fs.writeFileSync('candidate.json', JSON.stringify(receipt) + '\n')
    else if (mode === 'verify') {
      const stored = JSON.parse(fs.readFileSync('receipt/candidate.json', 'utf8'))
      require('node:assert/strict').deepEqual(stored, receipt)
      fs.appendFileSync(output, 'ids=' + artifacts.map(a => a.id).join(',') + '\n')
    } else throw new Error('Unsupported candidate operation: ' + mode)
  }
}
module.exports = {archives, collect, expectedFiles, inventory}
