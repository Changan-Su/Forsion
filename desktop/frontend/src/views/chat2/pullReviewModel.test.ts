import { expect, it } from 'vitest'
import { parsePullLink, patchLine, reviewReference } from './pullReviewModel'
import type { PullDetail } from '../../../../../tangu-agent/src/contracts/pullReview'

it('matches only a repository already in the project', () => {
  const web = 'https://github.com/studio/Atlas'
  expect(parsePullLink(web + '/pull/23/files#diff', [web])).toEqual({ web, number: 23 })
  expect(parsePullLink(web + '/pulls/23', [web])?.number).toBe(23)
  for (const input of [
    web + '/pull/0',
    web + '/pull/3x',
    'https://bad.example/studio/Atlas/pull/3',
    'https://github.com/another/Atlas/pull/3',
  ])
    expect(parsePullLink(input, [web])).toBeUndefined()
})
it('locates new-side line numbers across removed lines and hunks', () => {
  const patch = '@@ -1,2 +1,2 @@\n-a\n+b\n c\n@@ -38,2 +41,2 @@\n d\n+e'
  expect(patchLine(patch, 1)).toBe(2)
  expect(patchLine(patch, 42)).toBe(6)
  expect(patchLine(patch, 40)).toBe(-1)
})
it('references the original revision without copying raw provider logs', () => {
  const ref = reviewReference({ url: 'https://github.com/studio/Atlas/pull/3', sha: 'abc1234' } as PullDetail, {
    state: 'failed',
    name: 'build',
    path: 'src/a',
    line: 42,
    summary: 'secret output',
  })
  expect(ref).toBe('https://github.com/studio/Atlas/pull/3 · abc1234 · build · src/a:42')
})
