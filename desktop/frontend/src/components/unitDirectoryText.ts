/** Wording shared by the desktop Unit section and the web directory section (shared/unitDirectory.ts rows). */
import { registerMessages, translate } from '../i18n'
import type { DirectoryBlocked } from '../../../shared/unitDirectory'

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
})

/** Grey note for a limited row (a `blocked` value or rowHint's answer); null only for not-enabled, which says nothing. */
export function blockedText(b: DirectoryBlocked | 'openOnDesktop' | null | undefined): string | null {
  return b === 'openOnDesktop' ? translate('unit.directory.openOnDesktop') : b === 'frozen' ? translate('unit.directory.frozen') : b === 'expired' ? translate('unit.directory.expired')
    : b === 'readonly' ? translate('unit.directory.readonly') : b === 'blocked' ? translate('unit.directory.restricted') : null
}
