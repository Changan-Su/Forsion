// A workflow_dispatch run from this repository's trusted release commit may
// supply installers. The receipt exists only after all seven builds and gates pass.
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')

function findCandidate(runs, {branch, commit, repo}, getArtifacts) {
  for (const run of runs) {
    if (run.event !== 'workflow_dispatch' || run.conclusion !== 'success' ||
        run.head_sha !== commit || run.head_branch !== branch || run.head_repository?.full_name !== repo) continue
    const artifacts = getArtifacts(run.id)
    const names = new Set(artifacts.filter(a => !a.expired).map(a => a.name))
    const required = ['release-candidate', ...require('./release-candidate.cjs').archives]
    if (required.every(name => names.has(name))) return run.id
  }
  return null
}
if (require.main === module) {
  const {GITHUB_REPOSITORY: repo, SOURCE_BRANCH: branch} = process.env
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], {encoding:'utf8'}).trim()
  const api = url => JSON.parse(execFileSync('gh', ['api', 'repos/' + repo + '/actions/' + url], {encoding:'utf8'}))
  const q = new URLSearchParams({event:'workflow_dispatch', branch, head_sha:commit, status:'success', per_page:'100'})
  let id
  try {
    const runs = api('workflows/build-desktop.yml/runs?' + q).workflow_runs
    id = findCandidate(runs, {branch, commit, repo}, source => api('runs/' + source + '/artifacts?per_page=100').artifacts)
    if (id && process.env.GITHUB_EVENT_NAME === 'push') {
      const candidate = runs.find(r => r.id === id)
      // The APK embeds the producer workflow run_number. An intervening tag build
      // may already have distributed a higher versionCode. Use the fresh tag APK.
      const pushes = api('workflows/build-desktop.yml/runs?event=push&per_page=100').workflow_runs
      if (pushes.some(r => String(r.id) !== process.env.GITHUB_RUN_ID && r.run_number > candidate.run_number)) id = null
    }
  } catch (error) {
    if (process.env.GITHUB_EVENT_NAME !== 'push') throw error
    console.warn('Candidate lookup unavailable; using a fresh tag build')
    id = null
  }
  if (!id && process.env.GITHUB_EVENT_NAME === 'workflow_dispatch') throw new Error('No complete successful candidate on the requested commit and branch')
  fs.appendFileSync(process.env.GITHUB_OUTPUT, 'run=' + (id || '') + '\n')
  console.log(id ? 'Using verified candidate run ' + id : 'No matching candidate; building the tag')
}
module.exports = {findCandidate}
