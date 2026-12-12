import type { PullCheck, PullDetail } from '../../../../../tangu-agent/src/contracts/pullReview'

export type ReviewTarget = { sessionId: string; repo?: string; web: string; number?: number }
export function parsePullLink(input: string, sites: string[]): { web: string; number: number } | undefined {
  try {
    const u = new URL(input.trim())
    if (u.protocol !== 'https:' || u.username || u.password) return
    const m = /^(.*)\/pulls?\/([1-9]\d*)(?:\/.*)?$/.exec(u.pathname)
    if (!m || !Number.isSafeInteger(+m[2])) return
    const web = sites.find((site) => site.toLowerCase() === (u.origin + m[1]).toLowerCase())
    if (web) return { web, number: +m[2] }
  } catch {
    return
  }
}

export function patchLine(patch: string, wanted: number): number {
  let n: number | undefined
  return patch.split('\n').findIndex((line) => {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(line)
    if (hunk) {
      n = +hunk[1]
      return false
    }
    if (n === undefined || !/^[+ ]/.test(line)) return false
    return n++ === wanted
  })
}

export function reviewReference(pr: PullDetail, check?: PullCheck, file?: string) {
  return [
    pr.url,
    pr.sha,
    pr.baseSha && `base ${pr.baseSha}`,
    check?.mergeSha && `merge ${check.mergeSha}`,
    check?.name,
    check?.path ? check.path + ':' + check.line : file,
    check?.url,
  ]
    .filter(Boolean)
    .join(' · ')
}
