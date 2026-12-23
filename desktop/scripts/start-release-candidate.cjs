// Start the candidate build once a new desktop version lands on the default branch.
const { execFileSync } = require('node:child_process')
const path = require('node:path')
const { candidateBranches } = require('./find-release-candidate.cjs')

const WORKFLOW = 'build-desktop.yml'

// Throws when a needed build was not started, so the workflow run fails visibly. Unreadable input
// also throws; it never counts as "changed" or "absent".
function startCandidate({ repo, commit, before, branch }, io) {
  const version = io.version(commit)
  if (io.version(before) === version) return { started: false, reason: 'desktop version is still ' + version }
  const tag = 'v' + version
  if (io.tagExists(tag)) return { started: false, reason: tag + ' is already tagged' }

  const branches = candidateBranches(branch, tag)
  const existing = io.runs(commit).find(run => run.event === 'workflow_dispatch' && run.head_sha === commit &&
    branches.includes(run.head_branch) && run.head_repository?.full_name === repo &&
    (run.status !== 'completed' || (run.conclusion === 'success' && io.hasReceipt(run.id))))
  if (existing?.status === 'completed') return { started: false, reason: 'run ' + existing.id + ' is a candidate for this commit' }
  // The API does not expose build_target, so an unfinished run may cover only some platforms.
  if (existing) return { started: false, warn: true, reason: 'run ' + existing.id + ' is already building this commit; check that it uses build_target=all' }

  // The candidate's own gate runs beside the platform builds and does not stop them.
  io.gate(tag)

  // Dispatch builds the branch head, and a tag can reuse only a build of its exact commit.
  const requireHead = state => {
    const head = io.head(branch)
    if (head !== commit) {
      throw new Error(state + ': ' + branch + ' moved from ' + commit + ' to ' + head + '. To release the newer commit, check its ' +
        'candidate run or start one: gh workflow run ' + WORKFLOW + ' --repo ' + repo + ' --ref ' + branch + ' -f build_target=all')
    }
  }
  requireHead('Candidate not started')
  io.dispatch(branch)
  requireHead('Candidate may have built another commit')
  return { started: true, reason: 'candidate build started for ' + tag + ' at ' + commit }
}

if (require.main === module) {
  const { GITHUB_REPOSITORY: repo, GITHUB_SHA: commit, BEFORE: before, BRANCH: branch } = process.env
  const root = path.resolve(__dirname, '../..')
  const run = (cmd, args) => execFileSync(cmd, args, { cwd: root, encoding: 'utf8' })
  const api = url => JSON.parse(run('gh', ['api', 'repos/' + repo + '/' + url]))
  const result = startCandidate({ repo, commit, before, branch }, {
    version: ref => {
      const version = JSON.parse(run('git', ['show', ref + ':desktop/package.json'])).version
      if (!version) throw new Error('No desktop version at ' + ref)
      return version
    },
    tagExists: tag => run('git', ['tag', '--list', tag]).trim() !== '',
    runs: sha => api('actions/workflows/' + WORKFLOW + '/runs?event=workflow_dispatch&per_page=100&head_sha=' + sha).workflow_runs,
    hasReceipt: id => api('actions/runs/' + id + '/artifacts?per_page=100').artifacts
      .some(a => a.name === 'release-candidate' && !a.expired),
    gate: tag => execFileSync('node', ['scripts/engine-release-gate.mjs', '--desktop-release', tag],
      { cwd: path.join(root, 'tangu-agent'), stdio: 'inherit' }),
    head: name => api('git/ref/heads/' + name).object.sha,
    dispatch: name => run('gh', ['workflow', 'run', WORKFLOW, '--repo', repo, '--ref', name, '-f', 'build_target=all']),
  })
  console.log((result.warn ? '::warning title=Release candidate needs a check::' : '') + result.reason)
}
module.exports = { startCandidate }
