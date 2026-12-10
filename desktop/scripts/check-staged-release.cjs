// A tag may publish a prepared version draft only after verifying its remote bytes
// against the local artifacts that passed the tag's material and attestation gates.
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

function check(release, directory, tag, commit, requireTagMaterials) {
  assert.equal(release.draft, true)
  assert.equal(release.tag_name, tag)
  assert.equal(release.target_commitish, commit)
  const files = fs.readdirSync(directory).sort()
  assert.deepEqual(release.assets.map(a => a.name).sort(), files)
  const materials = JSON.parse(fs.readFileSync(path.join(directory, 'release-materials.json'), 'utf8'))
  assert.equal(materials.commit, commit)
  const hashes = new Map(materials.artifacts.map(a => [a.name, a.sha256]))
  for (const asset of release.assets) {
    assert.equal(asset.state, 'uploaded')
    if (asset.name === 'release-materials.json' && !requireTagMaterials) continue
    const file = path.join(directory, asset.name)
    assert.equal(asset.size, fs.statSync(file).size, asset.name)
    let hash = hashes.get(asset.name)
    if (['release-materials.json', 'release-sbom.json'].includes(asset.name)) {
      hash = createHash('sha256').update(fs.readFileSync(file)).digest('hex')
    }
    assert.ok(hash, 'Missing release digest for ' + asset.name)
    assert.equal(asset.digest, 'sha256:' + hash, asset.name)
  }
}
if (require.main === module) {
  check(JSON.parse(fs.readFileSync(0, 'utf8')), 'artifacts', process.env.TAG, process.env.GITHUB_SHA, process.argv[2] === '--final')
}
module.exports = { check }
