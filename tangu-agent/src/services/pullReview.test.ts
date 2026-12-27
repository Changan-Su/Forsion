import { afterEach, expect, it, vi } from 'vitest'
import { readPullReview, splitPatches } from './pullReview.js'
import { describeRemote } from './gitRemotes.js'
vi.mock('./githubGit.js', () => ({ githubGit: () => null, GITHUB_ORIGIN: 'https://github.com' }))
vi.mock('./forsionGit.js', () => ({
  forsionGit: () => ({
    hosting: async () => ({ webUrl: 'https://git.example.org', origin: 'https://git.example.org' }),
    provider: { credentials: async () => ({ username: 'demo', password: 'fixture' }) },
  }),
}))
const web = 'https://github.com/studio/Atlas'
const git = (url = web) => ({
  available: true,
  repo: true,
  branch: 'fix/search',
  remoteList: [describeRemote('origin', url, url, 'https://git.example.org')],
})
const pr = {
  number: 128,
  title: 'Search',
  head: { sha: 'a'.repeat(40), ref: 'fix/search', repo: { full_name: 'studio/Atlas' } },
  base: { ref: 'main' },
}
const api = (fn: (s: string) => unknown) => {
  const fetch = vi.fn(async (s: string) => new Response(JSON.stringify(fn(s))))
  vi.stubGlobal('fetch', fetch)
  return fetch
}
afterEach(() => vi.unstubAllGlobals())
it('matches the current branch and scopes checks to that revision', async () => {
  const fetch = api((url) =>
    url.includes('pulls?')
      ? [pr]
      : url.endsWith('/128')
        ? pr
        : url.includes('check-runs?')
          ? { total_count: 1, check_runs: [{ id: 12, name: 'unit', conclusion: 'failure', output: { annotations_count: 1 } }] }
          : url.includes('annotations?')
            ? [{ annotation_level: 'failure', path: 'search.ts', start_line: 42 }]
            : url.includes('/status?')
              ? { statuses: [] }
              : [],
  )
  const data = await readPullReview(git(), web)
  expect(data.detail?.checks[0]).toMatchObject({ name: 'unit', state: 'failed', line: 42, path: 'search.ts' })
  expect(fetch.mock.calls.some(([url]) => url.includes('commits/' + pr.head.sha + '/check-runs'))).toBe(true)
  expect(fetch.mock.calls.every(([url]) => url.startsWith('https://api.github.com/repos/studio/Atlas/'))).toBe(true)
})
it('rejects mismatched websites, repository paths and invalid IDs before network access', async () => {
  const fetch = api(() => null)
  for (const url of ['https://example.org/owner/repo', web + '/../a', web + '?token=x'])
    await expect(readPullReview(git(), url, 5)).rejects.toThrow()
  await expect(readPullReview(git(web + '/../a'), web + '/../a', 5)).rejects.toThrow()
  await expect(readPullReview(git(), web, 0)).rejects.toThrow()
  expect(fetch).not.toHaveBeenCalled()
})
it('does not pick a same-named fork branch or silently choose among multiple pulls', async () => {
  const fork = { ...pr, head: { ...pr.head, repo: { full_name: 'other/Atlas' } } }
  api(() => [fork, pr, { ...pr, number: 129 }])
  const data = await readPullReview(git(), web)
  expect(data.items.map((p) => p.number)).toEqual([128, 129])
  expect(data.detail).toBeUndefined()
})
it('rejects a changed revision during file fetch', async () => {
  let n = 0
  api((url) => (url.endsWith('/128') && ++n === 1 ? pr : []))
  await expect(readPullReview(git(), web, 128)).rejects.toThrow('changed')
})
it('reads Forsion Git statuses and keeps unavailable files distinct from an empty diff', async () => {
  const url = 'https://git.example.org/studio/Atlas'
  const fetch = api((s) =>
    s.endsWith('/128') ? pr : s.includes('/status?') ? { statuses: [{ context: 'CI', status: 'pending' }] } : null,
  )
  const data = await readPullReview(git(url), url, 128)
  expect(data.detail?.checks[0].state).toBe('running')
  expect(data.detail?.files).toBeNull()
  expect(data.partial).toBe(true)
  expect(fetch.mock.calls.every(([s]) => s.startsWith('https://git.example.org/api/v1/repos/studio/Atlas/'))).toBe(true)
})

it('reports a failing test merge separately and annotates the second failed head job', async () => {
  const merge = 'f'.repeat(40)
  api((s) =>
    s.endsWith('/128')
      ? { ...pr, state: 'open', merge_commit_sha: merge }
      : s.includes('check-runs?')
        ? s.includes(merge)
          ? { total_count: 1, check_runs: [{ id: 55, name: 'build', conclusion: 'failure' }] }
          : {
              total_count: 2,
              check_runs: [
                { id: 5, name: 'test', conclusion: 'failure' },
                { id: 6, name: 'lint', conclusion: 'failure', output: { annotations_count: 1 } },
              ],
            }
        : s.includes('annotations?')
          ? [{ annotation_level: 'failure', path: 'a.ts', start_line: 7 }]
          : s.includes('status?')
            ? { statuses: [] }
            : [],
  )
  const result = await readPullReview(git(), web, 128)
  expect(result.detail?.checks[1]).toMatchObject({ line: 7, path: 'a.ts' })
  expect(result.detail?.checks[2]).toMatchObject({ state: 'failed', mergeSha: merge })
})
it('associates Gitea hunks with the new path or the deleted path', () => {
  const changes = splitPatches(
    'diff --git a/old b/a b\n--- a/old\n+++ b/a b\n@@ -1 +1 @@\n-a\n+b\ndiff --git a/gone b/gone\n--- a/gone\n+++ /dev/null\n@@ -1 +0,0 @@\n-removed',
  )
  expect(changes.get('a b')).toContain('+b')
  expect(changes.get('gone')).toContain('-removed')
  expect(changes.size).toBe(2)
})
