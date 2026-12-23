// Start the candidate build once a new desktop version lands on the default branch.
const { execFileSync } = require('node:child_process')
const path = require('node:path')
const { candidateBranches } = require('./find-release-candidate.cjs')

const WORKFLOW = 'build-desktop.yml'

// Checks run cheapest first; an unreadable input throws instead of counting as "changed" or "absent".
function startCandidate({ repo, commit, before, branch }, io) {
  const version = io.version(commit)
  if (io.version(before) === version) return { started: false, reason: 'desktop version is still ' + version }
  const tag = 'v' + version
  if (io.tagExists(tag)) return { started: false, reason: tag + ' is already tagged' }

  const branches = candidateBranches(branch, tag)
  const existing = io.runs(commit).find(run => run.event === 'workflow_dispatch' && run.head_sha === commit &&
    branches.includes(run.head_branch) && run.head_repository?.full_name === repo &&
    (run.status !== 'completed' || (run.conclusion === 'success' && io.hasReceipt(run.id))))
  if (existing) return { started: false, reason: 'run ' + existing.id + ' already covers this commit' }

  // A version the release gate rejects would fail only after every platform has been built.
  io.gate(tag)

  // Dispatch builds the branch head, and only the exact tagged commit can be reused.
  const head = io.head(branch)
  if (head !== commit) {
    return { started: false, warn: true, reason: branch + ' has moved to ' + head + '; start the candidate by hand for the commit to release' }
  }
  io.dispatch(branch)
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
  console.log((result.warn ? '::warning title=Release candidate not started::' : '') + result.reason)
}
module.exports = { startCandidate }
