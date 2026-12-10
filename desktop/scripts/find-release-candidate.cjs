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
    const required = ['release-candidate', 'forsion-release-metadata', 'forsion-android']
    for (const os of ['macos-latest', 'windows-2022', 'ubuntu-latest']) {
      for (const flavor of ['default', 'no-extend']) required.push('forsion-' + os + '-' + flavor)
    }
    if (required.every(name => names.has(name))) return run.id
  }
  return null
}
if (require.main === module) {
  const {GITHUB_REPOSITORY: repo, SOURCE_BRANCH: branch} = process.env
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], {encoding:'utf8'}).trim()
  const api = url => JSON.parse(execFileSync('gh', ['api', 'repos/' + repo + '/actions/' + url], {encoding:'utf8'}))
  const q = new URLSearchParams({event:'workflow_dispatch', branch, head_sha:commit, status:'success', per_page:'100'})
  const runs = api('workflows/build-desktop.yml/runs?' + q).workflow_runs
  const id = findCandidate(runs, {branch, commit, repo}, id => api('runs/' + id + '/artifacts?per_page=100').artifacts)
  if (!id && process.env.GITHUB_EVENT_NAME === 'workflow_dispatch') throw new Error('No complete successful candidate on the requested commit and branch')
  fs.appendFileSync(process.env.GITHUB_OUTPUT, 'run=' + (id || '') + '\n')
  console.log(id ? 'Using verified candidate run ' + id : 'No matching candidate; building the tag')
}
module.exports = {findCandidate}
