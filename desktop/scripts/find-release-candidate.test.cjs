const { test } = require('node:test')
const assert = require('node:assert/strict')
const { findCandidate } = require('./find-release-candidate.cjs')

const target = { repo: 'org/repo', commit: 'e3d3', branch: 'main' }
const run = { id: 71, run_number: 101, event: 'workflow_dispatch', conclusion: 'success',
  head_sha: target.commit, head_branch: target.branch, head_repository: { full_name: target.repo } }
const artifacts = [
  'release-candidate', 'forsion-release-metadata', 'forsion-android',
  ...['macos-latest', 'windows-2022', 'ubuntu-latest'].flatMap(os =>
    ['default', 'no-extend'].map(flavor => 'forsion-' + os + '-' + flavor)),
].map((name, i) => ({ name, expired: false, id: i+1, digest:'sha256:'+'a'.repeat(64) }))
const accept = () => {}

test('promotes a complete successful manual build of this branch and commit', () => {
  assert.equal(findCandidate([run], target, () => artifacts, accept).run, run.id)
})

test('other repositories, commits, branches, triggers and failed runs cannot supply a candidate', () => {
  for (const delta of [{head_repository: {full_name: 'fork/repo'}}, {head_sha: 'other'},
    {head_branch: 'release'}, {event: 'push'}, {conclusion: 'failure'}]) {
    assert.equal(findCandidate([{...run, ...delta}], target, () => assert.fail('unexpected read')), null)
  }
})

test('every distribution, the receipt, and build evidence must be downloadable', () => {
  for (const missing of artifacts) {
    const partial = artifacts.filter(a => a !== missing)
    assert.equal(findCandidate([run], target, () => partial, accept), null)
    assert.equal(findCandidate([run], target, () => [...partial, {...missing, expired: true}], accept), null)
  }
  assert.equal(findCandidate([{...run, id: 99}, run], target, id => id === 99 ? [] : artifacts, accept).run, run.id)
})

test('candidate APK versionCode falls strictly between the last tag and this tag even on a rerun', () => {
  for (const bounds of [{previousTag:101, currentRun:103}, {previousTag:97, currentRun:100}]) {
    assert.equal(findCandidate([run], {...target, ...bounds}, () => artifacts, accept), null)
  }
  assert.equal(findCandidate([run], {...target, previousTag:100, currentRun:103}, () => artifacts, accept).run, run.id)
})

test('an unusable receipt or ambiguous archive is rejected before skipping the full build', () => {
  const earlier = {...run, id:70}
  const args = [[run, earlier], target]
  const bad = [artifacts[2], artifacts.find(a => a.name === 'release-candidate')]
  for (const duplicate of bad) {
    assert.equal(findCandidate(...args, id => id === run.id ? [...artifacts, duplicate] : artifacts, accept).run, earlier.id)
  }
  const verify = receipt => { if (receipt.run === String(run.id)) throw Error('invalid attestation') }
  assert.equal(findCandidate(...args, () => artifacts, verify).run, earlier.id)
  assert.equal(findCandidate([run], target, () => artifacts, verify), null)
})

const {collect, expectedFiles, inventory} = require('./release-candidate.cjs')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

test('archive inventory binds unique immutable IDs and digests', () => {
  const items = artifacts.map((a, i) => ({...a, id:i+1, digest:'sha256:' + 'a'.repeat(64)}))
  assert.equal(inventory(items).length, 8)
  assert.throws(() => inventory([...items, items[1]]), /duplicate/)
  assert.throws(() => inventory(items.map(a => ({...a, digest:null}))), /identity/)
})

test('release collects the exact unique installer set and validates its origin', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'release-collect-'))
  t.after(() => fs.rmSync(root, {recursive:true, force:true}))
  const dir = path.join(root, 'downloads')
  const meta = path.join(dir, 'forsion-release-metadata')
  const payload = path.join(dir, 'forsion-android')
  fs.mkdirSync(meta, {recursive:true})
  fs.mkdirSync(payload)
  const apk = 'Forsion-Tangu-1.2.3-android.apk'
  const hands = 'Forsion-Tangu-1.2.3-Hands.zip'
  const manifest = {commit:'abc', sbom:{identical:true}, platforms:{android:{run:'123', commit:'abc', artifacts:[{name:apk},{name:hands}]}}}
  fs.writeFileSync(path.join(meta,'build-materials.json'), JSON.stringify(manifest))
  const fill = () => {
    fs.writeFileSync(path.join(meta,'build-materials.json'), JSON.stringify(manifest))
    for (const name of expectedFiles('1.2.3', apk)) fs.writeFileSync(path.join(payload, name), '')
  }
  let attempt = 0
  const run = (id = '123') => collect(dir, path.join(root, 'out'+(++attempt)), '1.2.3', 'abc', id, true)
  fill()
  assert.throws(() => run('other'), /selected commit and run/)
  fs.unlinkSync(path.join(payload, hands))
  assert.throws(() => run(), /Missing release assets/)
  fill()
  fs.unlinkSync(path.join(payload, apk))
  assert.throws(() => run(), /Missing release assets/)
  fill()
  fs.writeFileSync(path.join(meta, 'extra.txt'), '')
  assert.throws(() => run(), /Unexpected or duplicate/)
  fs.unlinkSync(path.join(meta,'extra.txt'))
  fill()
  run()
})
