const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { check } = require('./check-staged-release.cjs')

test('a staged version draft must contain the exact attested files before publication', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'genesis-staged-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const hash = data => createHash('sha256').update(data).digest('hex')
  const commit = 'a'.repeat(40), tag = 'v3.0.0'
  const bytes = {
    'installer.zip': 'installer',
    'release-sbom.json': '{}',
    'release-materials.json': JSON.stringify({ commit, artifacts: [{name:'installer.zip', sha256:hash('installer')}] })
  }
  const assets = Object.entries(bytes).map(([name, data]) => {
    fs.writeFileSync(path.join(dir, name), data)
    return {name, state:'uploaded', size:Buffer.byteLength(data), digest:'sha256:' + hash(data)}
  })
  const release = { draft:true, tag_name:tag, target_commitish:commit, assets }
  const verify = final => check(release, dir, tag, commit, final ? '--final' : '--tag')
  verify(true)
  const material = assets.find(a => a.name === 'release-materials.json')
  material.digest = 'sha256:' + hash('previous-stage')
  verify(false)
  assert.throws(() => verify(true))
  assets.pop()
  verify(false)
  assert.deepEqual(check(release, dir, tag, commit, '--resume'), [path.join(dir, 'release-materials.json')])
  assets[0].digest = 'sha256:' + hash('other-installer')
  assert.throws(() => verify(false))
  assets.pop()
  assert.throws(() => verify(false))
})
