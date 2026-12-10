// Verify a private draft against the exact files approved by the candidate or tag.
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

function draftId(repo, tag) {
  const [owner, name] = repo.split('/')
  return execFileSync('gh', ['api', 'graphql', '-f', 'owner=' + owner, '-f', 'repo=' + name, '-f', 'tag=' + tag,
    '-f', 'query=query($owner:String!,$repo:String!,$tag:String!){repository(owner:$owner,name:$repo){release(tagName:$tag){isDraft databaseId}}}',
    '--jq', '.data.repository.release | select(.isDraft) | .databaseId'], {encoding:'utf8'}).trim()
}

function stagedCandidate(repo, tag, commit) {
  const id = draftId(repo, tag)
  if (!id) return null
  const release = JSON.parse(execFileSync('gh', ['api', 'repos/' + repo + '/releases/' + id], {encoding:'utf8'}))
  assert.ok(release.draft && release.tag_name === tag && release.target_commitish === commit, 'Version draft targets another commit')
  const marker = release.assets.find(a => a.name === 'build-materials.json')?.label || ''
  const match = /^Verified candidate ([1-9][0-9]*) ([a-f0-9]{40})$/.exec(marker)
  assert.ok(match && match[2] === commit, 'Version draft is not ready for tag publication')
  return match[1]
}

function check(release, directory, tag, commit, mode) {
  assert.ok(['--resume', '--tag', '--final'].includes(mode))
  assert.equal(release.draft, true)
  assert.equal(release.tag_name, tag)
  assert.equal(release.target_commitish, commit)
  const files = fs.readdirSync(directory)
  const missing = new Set(files), seen = new Set()
  const materials = JSON.parse(fs.readFileSync(path.join(directory, 'release-materials.json'), 'utf8'))
  assert.equal(materials.commit, commit)
  const hashes = new Map(materials.artifacts.map(a => [a.name, a.sha256]))
  for (const asset of release.assets) {
    assert.ok(missing.has(asset.name) && !seen.has(asset.name), 'Unexpected draft asset: ' + asset.name)
    seen.add(asset.name)
    // The tag regenerates release-materials.json with its own run identity.
    if (mode === '--tag' && asset.name === 'release-materials.json') continue
    if (mode === '--resume' && asset.state === 'starter' && asset.size === 0) continue
    assert.equal(asset.state, 'uploaded')
    const file = path.join(directory, asset.name)
    let hash = hashes.get(asset.name)
    if (['release-materials.json', 'release-sbom.json'].includes(asset.name)) {
      hash = createHash('sha256').update(fs.readFileSync(file)).digest('hex')
    }
    assert.ok(hash, 'Missing release digest for ' + asset.name)
    if (mode === '--resume' && asset.name === 'release-materials.json' && asset.digest !== 'sha256:' + hash) continue
    assert.equal(asset.size, fs.statSync(file).size, asset.name)
    assert.equal(asset.digest, 'sha256:' + hash, asset.name)
    missing.delete(asset.name)
  }
  if (mode === '--tag') missing.delete('release-materials.json')
  if (mode !== '--resume') assert.deepEqual([...missing], [], 'Files missing from the staged release')
  return [...missing].map(name => path.join(directory, name))
}

if (require.main === module) {
  const mode = process.argv[2]
  if (mode === '--id') console.log(draftId(process.env.GITHUB_REPOSITORY, process.env.TAG))
  else {
    const missing = check(JSON.parse(fs.readFileSync(0, 'utf8')), 'artifacts', process.env.TAG, process.env.GITHUB_SHA, mode)
    if (mode === '--resume') for (const file of missing) console.log(file)
  }
}
module.exports = { check, stagedCandidate }
