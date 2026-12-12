/** 没同步上的那句话:认得出来的码给人话、认不出来的不把原码塞进句子、和通知标题拼起来只说一遍、不分方向。 */
import { describe, expect, it } from 'vitest'
import type { SyncFailure } from '../../../shared/vaultSync'
import { translate, translateFor } from '../i18n'
import { failureCodeKey, failureDetail, failureText } from './vaultSyncText'

const zh = (k: string, v?: Record<string, string | number>): string => translateFor('zh', k, v)
const en = (k: string, v?: Record<string, string | number>): string => translateFor('en', k, v)
const failed = (code?: string): SyncFailure => ({ path: 'Notes/board.excalidraw.md', reason: 'failed', ...(code ? { code } : {}), retryAt: 1 })
/** 通知里那一句(和 notificationWiring 同一个拼法)。 */
const notice = (f: SyncFailure, t = zh): string => t('vsync.ntf.failed', { path: f.path, reason: failureText(f, 'penzor', t) })

describe('failure wording', () => {
  it('the new stable codes and the two messages old Extend sent for the same thing read as one human sentence', () => {
    for (const code of ['CLOUD_CHANGED', 'Cloud file changed during download', 'CONFLICT', 'VERSION_CHANGED']) expect(failureCodeKey(code)).toBe('vsync.code.cloudChanged')
    for (const code of ['LOCAL_CHANGED', 'Local file changed during download']) expect(failureCodeKey(code)).toBe('vsync.code.localChanged')
    expect(failureCodeKey('content_http_503')).toBe('vsync.code.server')
    expect(failureCodeKey('http 502')).toBe('vsync.code.server')
    expect(failureCodeKey('STORAGE_QUOTA_EXCEEDED')).toBe('vsync.code.quota')
    expect(failureText(failed('CLOUD_CHANGED'), 'penzor', zh)).toBe('云端那份刚被改过，会自己再试')
    expect(failureText(failed('CLOUD_CHANGED'), 'penzor', en)).toBe('The cloud copy was just changed; will retry')
  })
  it.each([
    ['ADDRESS_MOVED', 'vsync.code.moved'],
    ['PATH_MOVED', 'vsync.code.moved'],
    ['BACKING_MISMATCH', 'vsync.code.backingMismatch'],
    ['BACKING_UNSUPPORTED', 'vsync.code.backingUnsupported'],
  ])('%s maps to %s in both languages', (code, key) => {
    expect(failureCodeKey(code)).toBe(key)
    for (const t of [zh, en]) {
      expect(t(key)).not.toBe(key)
      expect(failureText(failed(code), 'penzor', t)).toBe(t(key))
    }
  })
  it.each([
    ['notes_device_rule', '只在这台设备上同步', 'only on this device'],
    ['notes_cross_partition', '把笔记和其他数据分开', 'separate notes from other data'],
    ['notes_unexpressible', '无法完全保留', 'can’t match your rules for notes exactly'],
    ['notes_vault_name', 'My Vault', 'isn’t named “My Vault”'],
    ['notes_overlap', '其他同步文件夹或智库重叠', 'overlaps another synced folder or vault'],
    ['notes_default_taken', '已关联其他文件夹', 'already linked to another folder'],
    ['notes_cloud_default_unknown', '下次启动时会自动重试', 'retry next time you open Forsion'],
  ])('explains %s in the sync notice in both languages', (code, zhText, enText) => {
    expect(failureCodeKey(code)).toBe(`ssync.reason.${code}`)
    for (const [t, reason] of [[zh, zhText], [en, enText]] as const) {
      const text = notice(failed(code), t)
      expect(text).toContain(reason)
      expect(text).not.toContain(code)
    }
  })
  it('an unknown code never goes into the sentence; it stays in the detail line', () => {
    for (const code of ['Content sync unavailable', 'SOMETHING_ODD', undefined]) {
      expect(failureCodeKey(code)).toBeNull()
      const text = failureText(failed(code), 'penzor', zh)
      expect(text).toBe('出了点问题，会自己再试')
      expect(text).not.toMatch(/[A-Za-z（(]/)
    }
    expect(failureText({ path: 'a.md', reason: 'unreadable', code: 'EACCES' }, 'penzor', zh)).toBe('这台读不了这个文件')
    expect(failureText({ path: 'a.md', reason: 'rejected', code: 'http 403' }, 'penzor', zh)).toBe('蓬洲云没收下')
    expect(failureDetail(failed('SOMETHING_ODD'))).toBe('Notes/board.excalidraw.md · SOMETHING_ODD')
    expect(failureDetail({ path: 'a.md', reason: 'failed' })).toBe('a.md')
  })
  it('the notification says it once, in the screen language, and does not call a download failure an upload', () => {
    // 用户截图那一条:原来是「…没传上：没传上（Cloud file changed during download），会自己再试」
    for (const f of [failed('CLOUD_CHANGED'), failed('Cloud file changed during download'), failed('SOMETHING_ODD'), failed()]) {
      const text = notice(f)
      expect(text.match(/没同步上/g)).toHaveLength(1)
      expect(text).not.toContain('没传上')
      expect(text.slice(f.path.length)).not.toMatch(/[A-Za-z]/)
    }
    expect(notice(failed('Cloud file changed during download'))).toBe('Notes/board.excalidraw.md 没同步上：云端那份刚被改过，会自己再试')
    expect(notice(failed('CLOUD_CHANGED'), en)).toBe('Notes/board.excalidraw.md didn’t sync: The cloud copy was just changed; will retry')
    expect(translate('vsync.ntf.failedMore', { path: 'a.md', more: 2, reason: failureText(failed('LOCAL_CHANGED'), 'penzor') }))
      .toBe('a.md 等 2 个文件没同步上：这台的文件刚被改过，会自己再试')
  })
})

it('maps profile sync and recovery failures to localized explanations', () => {
  for (const code of [
    'host_unsupported', 'ledger_lost', 'ledger-lost', 'root_changed', 'root-changed', 'owner_mismatch', 'owner-mismatch',
    'legacy-paused', 'legacy-review', 'history_changed', 'history-diverged',
    'server_unsupported', 'root_overlap', 'base-missing', 'base-dropped', 'unmergeable', 'ticket-pending',
    'settings-ambiguous', 'settings-changed', 'settings_changed', 'settings_unavailable', 'widget_intents_unreadable',
    'settings_recovery_unsupported', 'recovery_roots_unsupported', 'recovery_roots_changed', 'legacy_held_reserved',
    'recovery_read_only', 'recovery_in_sync_root', 'invalid_destination', 'destination_exists', 'account_changed',
    'state_unreadable', 'recovery_ledger_corrupt', 'recover_unreadable', 'recovery_bytes_changed', 'generation_changed',
  ]) {
    const key = failureCodeKey(code)!
    expect(key).toBeTruthy()
    expect(zh(key)).toMatch(/[\u4e00-\u9fff]/)
    expect(en(key)).not.toBe(key)
    expect(en(key)).not.toMatch(/[\u4e00-\u9fff]/)
  }
})
