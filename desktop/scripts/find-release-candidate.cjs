// Reuse only the immutable archives attested by the successful producing run.
const { execFileSync } = require('node:child_process')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { inventory } = require('./release-candidate.cjs')

// A version tag also accepts its own release branch: the tag commit, the producing commit and
// the attested source digest must still be identical, so only the branch name differs.
function candidateBranches(defaultBranch, tag) {
  const version = /^v(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?)$/.exec(tag || '')?.[1]
  return version ? [defaultBranch, 'release/' + version] : [defaultBranch]
}

function findCandidate(runs, {branches, commit, repo, previousTag = 0, currentRun = Infinity}, getArtifacts, verify) {
  for (const run of runs) {
    if (run.event !== 'workflow_dispatch' || run.conclusion !== 'success' ||
        run.head_sha !== commit || !branches.includes(run.head_branch) || run.head_repository?.full_name !== repo ||
        run.run_number <= previousTag || run.run_number >= currentRun) continue
    try {
      const all = getArtifacts(run.id)
      if (all.filter(a => a.name === 'release-candidate' && !a.expired).length !== 1) continue
      const artifacts = inventory(all)
      verify({repo, commit, run: String(run.id), artifacts}, run.head_branch)
      return {run: run.id, ids: artifacts.map(a => a.id).join(',')}
    } catch (error) {
      console.warn('Skipping unusable candidate ' + run.id + ': ' + error.message)
    }
  }
  return null
}

function verifyReceipt(expected, branch) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'genesis-receipt-'))
  try {
    execFileSync('gh', ['run','download',expected.run,'--repo',expected.repo,'--name','release-candidate','--dir',dir])
    const subject = path.join(dir, 'candidate.json')
    execFileSync('gh', ['attestation','verify',subject,'--repo',expected.repo,'--bundle',path.join(dir,'candidate.sigstore.json'),
      '--source-ref','refs/heads/' + branch,'--source-digest',expected.commit,'--signer-workflow',expected.repo + '/.github/workflows/build-desktop.yml'])
    assert.deepEqual(JSON.parse(fs.readFileSync(subject,'utf8')), expected)
  } finally {
    fs.rmSync(dir, {recursive:true, force:true})
  }
}

// Child process errors repeat the whole stderr inside the message; keep the failing
// command line plus the first stderr paragraph so the log says why the lookup failed.
function lookupFailureReason(error) {
  const message = String(error?.message ?? error).trim()
  const stderr = String(error?.stderr ?? '').trim().split(/\r?\n\s*\r?\n/)[0].trim()
  return stderr ? message.split(/\r?\n/)[0] + ': ' + stderr : message
}

if (require.main === module && process.argv[2] === '--verify-receipt') {
  const expected = JSON.parse(fs.readFileSync(0, 'utf8'))
  assert.equal(expected.repo, process.env.GITHUB_REPOSITORY)
  assert.equal(expected.commit, process.env.GITHUB_SHA)
  assert.equal(expected.run, process.env.SOURCE_RUN)
  verifyReceipt(expected, process.env.GITHUB_REF_NAME)
} else if (require.main === module) {
  const {GITHUB_REPOSITORY: repo, SOURCE_BRANCH: sourceBranch} = process.env
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], {encoding:'utf8'}).trim()
  const api = (url, ...args) => JSON.parse(execFileSync('gh', ['api', 'repos/' + repo + '/actions/' + url, ...args], {encoding:'utf8'}))
  const q = new URLSearchParams({event:'workflow_dispatch', head_sha:commit, status:'success', per_page:'100'})
  const tag = process.env.GITHUB_EVENT_NAME === 'push'
  const branches = candidateBranches(sourceBranch, tag ? process.env.GITHUB_REF_NAME : '')
  const pinnedRun = tag ? require('./check-staged-release.cjs').stagedCandidate(repo, process.env.GITHUB_REF_NAME, commit) : null
  let candidate
  try {
    const target = {repo, commit, branches}
    if (tag) {
      // A tag (including its reruns) must never ship an APK with a versionCode above
      // its own run number, or below one already distributed by an intervening tag.
      target.currentRun = Number(process.env.GITHUB_RUN_NUMBER)
      // A full page of runs can exceed the child process output buffer.
      const pushes = api('workflows/build-desktop.yml/runs?event=push&per_page=100',
        '--jq', '[.workflow_runs[] | {id, run_number}]')
      target.previousTag = Math.max(0, ...pushes.filter(r => String(r.id) !== process.env.GITHUB_RUN_ID).map(r => r.run_number))
    }
    const runs = pinnedRun ? [api('runs/' + pinnedRun)] : api('workflows/build-desktop.yml/runs?' + q).workflow_runs
    if (pinnedRun) assert.equal(runs[0].workflow_id, api('workflows/build-desktop.yml').id)
    candidate = findCandidate(runs, target,
      source => api('runs/' + source + '/artifacts?per_page=100').artifacts, verifyReceipt)
  } catch (error) {
    if (!tag || pinnedRun) throw error
    console.warn('Candidate lookup unavailable; using a fresh tag build: ' + lookupFailureReason(error))
  }
  if (!candidate && (!tag || pinnedRun)) throw new Error('No eligible signed candidate for this commit, branch and draft')
  fs.appendFileSync(process.env.GITHUB_OUTPUT, 'run=' + (candidate?.run || '') + '\nids=' + (candidate?.ids || '') + '\n')
  console.log(candidate ? 'Using verified candidate run ' + candidate.run : 'No matching candidate; building the tag')
  if (!candidate) {
    console.log('::warning title=Release candidate not reused::No verified candidate for ' + commit + ' on ' +
      branches.join(' or ') + '; the tag rebuilds every platform.')
  }
}
module.exports = {candidateBranches, findCandidate, lookupFailureReason}
