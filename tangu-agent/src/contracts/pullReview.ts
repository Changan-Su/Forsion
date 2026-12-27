export interface PullItem {
  title: string
  number: number
  url: string
}
export interface PullCheck {
  name: string
  state: 'failed' | 'running' | 'passed' | 'other'
  summary: string
  mergeSha?: string
  path?: string
  line?: number
  url?: string
}
export interface PullDetail extends PullItem {
  head: string
  base: string
  sha: string
  baseSha: string
  state: string
  checks: PullCheck[]
  checksPartial: boolean
  files: { path: string; patch: string }[] | null
  comments: { author: string; text: string }[] | null
}
export interface PullResult {
  web: string
  branch: string
  items: PullItem[]
  partial: boolean
  detail?: PullDetail
}
