import type { GitSummary } from './projectContext.js'
import type { PullCheck, PullItem, PullResult } from '../contracts/pullReview.js'
import { githubGit } from './githubGit.js'
import { forsionGit } from './forsionGit.js'

const text = (v: unknown, max = 250) => (typeof v === 'string' ? v.slice(0, max) : '')
const array = (v: unknown): any[] | null => (Array.isArray(v) && v.every((i) => i && typeof i === 'object') ? v : null)
const state = (s: string): PullCheck['state'] =>
  ['failure', 'error', 'timed_out', 'action_required', 'startup_failure'].includes(s)
    ? 'failed'
    : ['queued', 'in_progress', 'pending', 'waiting', 'requested'].includes(s)
      ? 'running'
      : s === 'success'
        ? 'passed'
        : 'other'

// Only repositories resolved by the engine can be queried. Never follow a provider response URL.
export async function readPullReview(git: GitSummary, web: string, number?: number): Promise<PullResult> {
  const remote = git.remoteList?.find((r) => r.web === web && r.host !== 'other')
  const repo = remote?.path
  if (!remote || !repo || !/^[\w.-]+\/[\w.-]+$/.test(repo) || repo.split('/').some((s) => s === '.' || s === '..'))
    throw Error('remote')
  if (number !== undefined && (!Number.isSafeInteger(number) || number <= 0)) throw Error('number')
  const github = remote.host === 'github'
  const fg = github ? null : forsionGit()
  const site = await fg?.hosting()
  const origin = github ? 'https://github.com' : site?.webUrl
  if (!origin || web !== origin + '/' + repo) throw Error('site')
  const auth = github
    ? await githubGit()
        ?.credential()
        .catch(() => null)
    : await fg?.provider.credentials(site!.origin)
  if (!github && !auth) throw Error('account')
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (auth)
    headers.Authorization = github
      ? 'Bearer ' + auth.password
      : 'Basic ' + Buffer.from(auth.username + ':' + auth.password).toString('base64')
  const api = (github ? 'https://api.github.com' : origin + '/api/v1') + '/repos/' + repo
  const signal = AbortSignal.timeout(12000)
  async function get(path: string): Promise<any> {
    const r = await fetch(api + path, { headers, signal, redirect: 'error' })
    if (!r.ok || !r.body) throw Error('unavailable')
    const reader = r.body.getReader()
    const parts: Uint8Array[] = []
    let size = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if ((size += value.byteLength) > 4_000_000) {
        await reader.cancel()
        throw Error('large')
      }
      parts.push(value)
    }
    return JSON.parse(Buffer.concat(parts).toString())
  }
  const page = github ? 'per_page=100' : 'limit=50'
  const limit = github ? 100 : 50
  const item = (p: any): PullItem => {
    if (!Number.isSafeInteger(p.number) || p.number < 1) throw Error('pull')
    return { title: text(p.title), number: p.number, url: web + (github ? '/pull/' : '/pulls/') + p.number }
  }
  const branch = git.detached ? '' : git.branch || ''
  const result: PullResult = { web, branch, items: [], partial: false }
  if (!number) {
    if (!branch) return result
    const filter = github ? '&head=' + encodeURIComponent(repo.split('/')[0] + ':' + branch) : ''
    const pulls = array(await get('/pulls?state=open&' + page + filter))
    if (!pulls) throw Error('list')
    result.partial = pulls.length >= limit
    result.items = pulls
      .filter((p) => p.head?.ref === branch && p.head.repo?.full_name?.toLowerCase() === repo.toLowerCase())
      .map(item)
    if (result.items.length !== 1 || result.partial) return result
    number = result.items[0].number
  }
  const path = '/pulls/' + number
  const pull = await get(path)
  const sha = pull.head?.sha
  if (pull.number !== number || typeof sha !== 'string' || !/^[a-f0-9]{40,64}$/i.test(sha)) throw Error('revision')
  const commit = '/commits/' + sha
  const optional = (suffix: string) => get(suffix).catch(() => null)
  const [runs, status, files, comments] = await Promise.all([
    github ? optional(commit + '/check-runs?' + page) : null,
    optional(commit + '/status?' + page),
    optional(path + '/files?' + page),
    optional('/issues/' + number + '/comments?' + page),
  ])
  const jobs = array(runs?.check_runs)
  const statuses = array(status?.statuses)
  const checks: PullCheck[] = (jobs ?? []).map((j) => ({
    name: text(j.name),
    state: state(j.conclusion || j.status),
    summary: text(j.output?.summary || j.output?.title, 1500),
    url: Number.isSafeInteger(j.id) ? web + '/runs/' + j.id : undefined,
  }))
  for (const s of statuses ?? [])
    checks.push({ name: text(s.context), state: state(s.state || s.status), summary: text(s.description, 1500) })
  const first = checks.findIndex((c) => c.state === 'failed')
  const job = jobs?.[first]
  if (job?.output?.annotations_count && Number.isSafeInteger(job.id)) {
    const annotations = array(await optional('/check-runs/' + job.id + '/annotations?per_page=50'))
    const a = annotations?.find((a) => a.annotation_level === 'failure' && a.path && Number.isSafeInteger(a.start_line))
    if (a)
      Object.assign(checks[first], {
        path: text(a.path, 500),
        line: a.start_line,
        summary: text(a.message, 1500) || checks[first].summary,
      })
  }
  // Files are addressed by PR number, so recheck the revision before returning a mixed snapshot.
  const current = await get(path)
  if (current.head?.sha !== sha || current.base?.sha !== pull.base?.sha) throw Error('changed')
  const changed = array(files),
    discussion = array(comments)
  result.partial ||=
    !changed ||
    !discussion ||
    changed.length >= limit ||
    discussion.length >= limit ||
    discussion.some(c => c.body?.length > 3000) ||
    changed.some((f) => !f.patch || f.patch.length > 24000)
  result.detail = {
    ...item(pull),
    head: text(pull.head.ref),
    base: text(pull.base?.ref),
    sha,
    baseSha: text(pull.base?.sha,64),
    state: current.merged ? 'merged' : current.state === 'closed' ? 'closed' : current.draft ? 'draft' : 'open',
    checks,
    checksPartial: !statuses || statuses.length >= limit || (github && (!jobs || runs.total_count > jobs.length)),
    files: changed?.map((f) => ({ path: text(f.filename, 500), patch: text(f.patch, 24000) })) ?? null,
    comments: discussion?.map((c) => ({ author: text(c.user?.login), text: text(c.body, 3000) })) ?? null,
  }
  return result
}
