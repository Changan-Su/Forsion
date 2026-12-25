/** Wording shared by the desktop Unit section and the web directory section (shared/unitDirectory.ts rows). */
import { registerMessages, translate } from '../i18n'
import type { DirectoryBlocked, DirectoryStatus } from '../../../shared/unitDirectory'

registerMessages({
  'unit.entries.title': { zh: '公共岛', en: 'Public Units' },
  'unit.directory.home': { zh: '我的 Forsion', en: 'My Forsion' },
  'unit.directory.personal': { zh: '个人环境', en: 'Personal' },
  'unit.directory.stale': { zh: '可能不是最新', en: 'May be out of date' },
  'unit.directory.frozen': { zh: '已冻结', en: 'Frozen' },
  'unit.directory.expired': { zh: '已过期', en: 'Expired' },
  'unit.directory.readonly': { zh: '只读', en: 'Read-only' },
  'unit.directory.openOnDesktop': { zh: '在桌面打开', en: 'Open on desktop' },
  'unit.directory.restricted': { zh: '已限制进入', en: 'Access restricted' },
  'unit.entries.onlineBare': { zh: '在线', en: 'Online' },
  'unit.entries.asleep': { zh: '休眠中', en: 'Asleep' },
  'unit.entries.offline': { zh: '连不上', en: 'Unreachable' },
})

/** Grey note for a limited row (a `blocked` value or rowHint's answer); null only for not-enabled, which says nothing. */
export function blockedText(b: DirectoryBlocked | 'openOnDesktop' | null | undefined): string | null {
  return b === 'openOnDesktop' ? translate('unit.directory.openOnDesktop') : b === 'frozen' ? translate('unit.directory.frozen') : b === 'expired' ? translate('unit.directory.expired')
    : b === 'readonly' ? translate('unit.directory.readonly') : b === 'blocked' ? translate('unit.directory.restricted') : null
}

/**
 * The grey line of a public or organization row (web section, mobile sheet): public = 「status · place · reason」,
 * organization = 「role · reason · status」 (no 'online' there). `unknown` status says nothing; empty parts drop out.
 */
export function directoryRowState(r: { public: boolean; status: DirectoryStatus | null | undefined; label: string | null | undefined; hint: DirectoryBlocked | 'openOnDesktop' | null | undefined }): string | null {
  const why = blockedText(r.hint)
  const status = r.status === 'asleep' ? translate('unit.entries.asleep')
    : r.status === 'offline' ? translate('unit.entries.offline')
    : r.status === 'online' && r.public ? translate('unit.entries.onlineBare')
    : null
  return (r.public ? [status, r.label, why] : [r.label, why, status]).filter(Boolean).join(' · ') || null
}
