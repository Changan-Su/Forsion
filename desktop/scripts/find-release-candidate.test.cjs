const { test } = require('node:test')
const assert = require('node:assert/strict')
const { candidateBranches, findCandidate } = require('./find-release-candidate.cjs')

const target = { repo: 'org/repo', commit: 'e3d3', branches: ['main', 'release/1.2.3'] }
const run = { id: 71, run_number: 101, event: 'workflow_dispatch', conclusion: 'success',
  head_sha: target.commit, head_branch: 'main', head_repository: { full_name: target.repo } }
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
    {head_branch: 'release'}, {head_branch: 'release/1.2.4'}, {event: 'push'}, {conclusion: 'failure'}]) {
    assert.equal(findCandidate([{...run, ...delta}], target, () => assert.fail('unexpected read')), null)
  }
})

test('a tag accepts only the default branch and the release branch of its own version', () => {
  assert.deepEqual(candidateBranches('main', 'v1.2.3'), ['main', 'release/1.2.3'])
  assert.deepEqual(candidateBranches('main', 'v1.2.3-beta.1'), ['main', 'release/1.2.3-beta.1'])
  assert.deepEqual(candidateBranches('main', 'v1.2.3+build.2'), ['main', 'release/1.2.3+build.2'])
  for (const tag of ['', undefined, 'main', 'v1.2', 'v1.2.3/../x', 'luoshu-v1.2.3']) {
    assert.deepEqual(candidateBranches('main', tag), ['main'])
  }
})

test('the receipt is verified against the branch that produced it', () => {
  for (const branch of target.branches) {
    let verified
    const found = findCandidate([{...run, head_branch: branch}], target, () => artifacts, (_, b) => { verified = b })
    assert.equal(found.run, run.id)
    assert.equal(verified, branch)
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
const { lookupFailureReason } = require('./find-release-candidate.cjs')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

test('lookup failure reason keeps the failing command and the first stderr paragraph', () => {
  const child = Object.assign(new Error('Command failed: gh api runs\nHTTP 502: Bad Gateway\n\nretry later'),
    { stderr: 'HTTP 502: Bad Gateway\n\nretry later' })
  assert.equal(lookupFailureReason(child), 'Command failed: gh api runs: HTTP 502: Bad Gateway')
  assert.equal(lookupFailureReason(new Error('Unexpected token < in JSON')), 'Unexpected token < in JSON')
  assert.equal(lookupFailureReason('plain'), 'plain')
})

test('a tag build logs why the candidate lookup failed and still falls back to a fresh build',
  { skip: process.platform === 'win32' && 'fake gh is a shell script' }, t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'candidate-lookup-'))
    t.after(() => fs.rmSync(root, {recursive:true, force:true}))
    const gh = path.join(root, 'gh')
    // No draft release for the tag; every other API call fails like an outage.
    fs.writeFileSync(gh, '#!/bin/sh\ncase "$*" in *graphql*) exit 0;; esac\n' +
      'printf "HTTP 502: Bad Gateway\\n\\nsecond paragraph\\n" >&2\nexit 1\n', {mode: 0o755})
    const output = path.join(root, 'output')
    const result = spawnSync(process.execPath, [path.join(__dirname, 'find-release-candidate.cjs')], {
      cwd: __dirname, encoding: 'utf8',
      env: {...process.env, PATH: root + path.delimiter + process.env.PATH, GITHUB_EVENT_NAME: 'push',
        GITHUB_REPOSITORY: 'org/repo', GITHUB_REF_NAME: 'v0.0.0', GITHUB_RUN_NUMBER: '5', GITHUB_RUN_ID: '9',
        SOURCE_BRANCH: 'main', GITHUB_OUTPUT: output},
    })
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stderr, /Candidate lookup unavailable; using a fresh tag build: Command failed: gh api .*: HTTP 502: Bad Gateway/)
    assert.equal(fs.readFileSync(output, 'utf8'), 'run=\nids=\n')
    assert.match(result.stdout, /No matching candidate; building the tag/)
    assert.match(result.stdout, /::warning title=Release candidate not reused::.* on main or release\/0\.0\.0;/)
  })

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
  const hands = 'Forsion-Hands-1.2.3.apk'
  const manifest = {commit:'abc', sbom:{identical:true}, platforms:{android:{run:'123', commit:'abc', artifacts:[{name:apk},{name:hands}]}}}
  fs.writeFileSync(path.join(meta,'build-materials.json'), JSON.stringify(manifest))
  const fill = () => {
    fs.writeFileSync(path.join(meta,'build-materials.json'), JSON.stringify(manifest))
    for (const name of expectedFiles('1.2.3', [apk, hands])) fs.writeFileSync(path.join(payload, name), '')
  }
  let attempt = 0
  const run = (id = '123') => collect(dir, path.join(root, 'out'+(++attempt)), '1.2.3', 'abc', id, true)
  fill()
  assert.throws(() => run('other'), /selected commit and run/)
  fs.unlinkSync(path.join(payload, apk))
  assert.throws(() => run(), /Missing release assets/)
  fill()
  fs.writeFileSync(path.join(meta, 'extra.txt'), '')
  assert.throws(() => run(), /Unexpected or duplicate/)
  fs.unlinkSync(path.join(meta,'extra.txt'))
  fill()
  run()
})
