import { describe, expect, it } from 'vitest'
import '../i18n.generated'
import { translateFor } from '../i18n'
import type { SyncRunResult } from './backendService'
import { syncRunFeedback } from './syncRunFeedback'

const complete: SyncRunResult = { ok: true, agents: 1, pushed: 3, pulled: 2, memory: 'skipped', logs: [] }
const zh = (key: string, vars?: Record<string, unknown>) => translateFor('zh', key, vars)
const en = (key: string, vars?: Record<string, unknown>) => translateFor('en', key, vars)

describe('sync result presentation', () => {
  it.each([{ unreadable: undefined }, { unreadable: [] as string[] }])('keeps missing/empty unreadable compatible with older engines ($unreadable)', ({ unreadable }) => {
    const feedback = syncRunFeedback({ ...complete, unreadable }, zh)
    expect(feedback.kind).toBe('success')
    expect(feedback.text).toContain('已同步')
    expect(feedback.text).toContain('↑3 ↓2')
    expect(feedback.text).not.toContain('已跳过')
  })

  it('reports records, not a made-up skipped-file count, and leaves the result untouched', () => {
    const r = Object.freeze({ ...complete, unreadable: ['USER.md', 'human/.legacy-mirror.json'] })
    const feedback = syncRunFeedback(r, zh)
    expect(feedback.kind).toBe('partial')
    expect(feedback.text).toContain('部分内容已跳过')
    expect(feedback.detail).toContain('USER.md, human/.legacy-mirror.json')
    expect(feedback.text).not.toContain('2 个文件')
    expect(feedback.text).not.toContain('已同步（')
    expect(r.ok).toBe(true)
  })

  it('keeps real failures ahead of partial status while retaining unreadable detail', () => {
    const feedback = syncRunFeedback({ ...complete, ok: false, error: 'network unavailable', unreadable: ['human/Settings/'] }, zh)
    expect(feedback.kind).toBe('error')
    expect(feedback.text).toContain('同步失败：network unavailable')
    expect(feedback.detail).toContain('human/Settings/')
    expect(feedback.text).not.toContain('本轮同步已结束')
  })

  it('also explains partial sync in English, including unknown future record names', () => {
    const feedback = syncRunFeedback({ ...complete, unreadable: ['future/record'] }, en)
    expect(feedback.kind).toBe('partial')
    expect(feedback.text).toContain('some content skipped')
    expect(feedback.detail).toContain('future/record')
    expect(feedback.detail).toContain('Record locations')
    expect(feedback.text).not.toContain('settings.forsion.')
  })
})
