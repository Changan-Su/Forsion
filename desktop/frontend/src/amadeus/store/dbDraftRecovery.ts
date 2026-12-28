import { serializeDb, type DbFile } from '@amadeus-shared/db/schema'
import { conflictCopyPath, conflictCopyVariant } from '@amadeus-shared/writeConflict'
import { registerMessages, translate } from '../../i18n'
import { accountStorageId } from '../../services/engine/targets'
import { notifyApp, useNotifications } from '../../stores/notificationStore'
import { sha256Hex } from '../../views/desktopWidgetSnapshot'
import { windowKind } from '../../windowKind'
import { amadeus } from '../api'
import { listDrafts, memory, readDraft, sameScope, type CopyReason, type DbScope, type DraftKey } from './dbDrafts'

registerMessages({
  'dbstore.reopen': {
    zh: '有 {n} 张多维表的改动还没存到在线库，已留在这台设备上。打开原来的在线库后会接着存。',
    en: 'Changes to {n} databases are on this device. Reopen the original online vault to finish saving.',
  },
  'dbstore.reopenOne': {
    zh: '有 1 张多维表的改动还没存到在线库，已留在这台设备上。打开原来的在线库后会接着存。',
    en: 'Changes to one database are on this device. Reopen the original online vault to finish saving.',
  },
  'dbstore.anotherAccount': {
    zh: '另一个账号还有多维表的改动留在这台设备上。切回那个账号，打开原来的在线库后会接着存。',
    en: 'This device has database changes for another account. Switch back and reopen the original online vault to finish saving.',
  },
  'dbstore.signedOut': {
    zh: '有多维表的改动还没存到在线库，已留在这台设备上。重新登录并打开原来的在线库后会接着存。',
    en: 'Unsaved database changes are on this device. Sign in again and reopen the original online vault to finish saving.',
  },
  'dbstore.noBackup': {
    zh: '多维表的改动只在当前窗口里。请先别关，等保存成功。',
    en: 'Your database changes are only in this window. Keep it open until the changes are saved.',
  },
  'dbstore.gone': {
    zh: '「{name}」的原表已删除或被另一张表替换。你在这台设备上编辑的整张表已另存为「{copy}」。',
    en: 'The original database “{name}” was deleted or replaced. Your entire database from this device was saved as “{copy}”.',
  },
  'dbstore.cell': {
    zh: '「{name}」的同一个单元格在两处改过，原表保留了另一处的值。你在这台设备上编辑的整张表已另存为「{copy}」。',
    en: 'The same cell in “{name}” was edited in two places. The original kept the other value. Your entire database from this device was saved as “{copy}”.',
  },
  'dbstore.conflict': {
    zh: '「{name}」的部分改动无法合并。你在这台设备上编辑的整张表已另存为「{copy}」。',
    en: 'Some changes to “{name}” could not be merged. Your entire database from this device was saved as “{copy}”.',
  },
  'dbstore.openCopy': { zh: '打开副本', en: 'Open copy' },
})

type Source = NonNullable<ReturnType<typeof readDraft>>
const lockName = (owner: string) => 'amadeus.dbDraft:' + owner

/** 一次挂载共用来源窗口的锁。锁只决定能否读来源，文件之间不排队。 */
export class DraftRecovery {
  readonly owner = globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2)
  private release!: () => void
  private readonly closed = new Promise<void>(resolve => { this.release = resolve })
  private readonly locks = new Map<string, Promise<boolean>>()
  private readonly notices = new Map<string, string>()
  private readonly running = new Set<string>()
  private readonly pending = new Set<string>()
  private retry?: ReturnType<typeof setTimeout>
  private stopped = false
  private unknown = false

  constructor(readonly scope: DbScope | null, readonly active: () => boolean,
    readonly restore: (source: Source) => Promise<boolean>, readonly saving: (path: string) => boolean, readonly changed: () => void) {
    if (scope) void this.claim(this.owner)
  }

  live = () => !this.stopped && this.active()
  get busy() { return this.pending.size > 0 || this.unknown }

  stop() {
    this.stopped = true
    clearTimeout(this.retry)
    this.release()
    for (const id of this.notices.values()) useNotifications.getState().dismiss(id)
  }

  private claim(owner: string): Promise<boolean> {
    const held = this.locks.get(owner)
    if (held) return held
    const result = new Promise<boolean>((resolve, reject) => {
      if (!globalThis.navigator?.locks) return resolve(true)
      void navigator.locks.request(lockName(owner), { ifAvailable: true }, lock => {
        resolve(!!lock)
        if (lock) return this.closed
      }).catch(reject)
    })
    this.locks.set(owner, result)
    void result.then(ok => { if (!ok) this.locks.delete(owner) }, () => this.locks.delete(owner))
    return result
  }

  private notice(key: string, text?: string, open?: () => void) {
    const id = this.notices.get(key)
    if (id && useNotifications.getState().items.some(n => n.id === id && n.text === text)) return
    if (id) useNotifications.getState().dismiss(id)
    this.notices.delete(key)
    if (!text) return
    const next = notifyApp({ text, level: 'warning', sticky: true, inAppOnly: true, dedupeKey: 'db-draft:' + key, replace: true,
      action: open && { label: translate('dbstore.openCopy'), run: open } })
    if (next) this.notices.set(key, next)
  }

  private later() {
    this.retry ??= setTimeout(() => { this.retry = undefined; this.scan() }, 3000)
  }

  scan() {
    if (this.stopped) return
    const scope = this.live() ? this.scope : null
    let keys: DraftKey[]
    try { keys = listDrafts(); this.unknown = false }
    catch { this.unknown = !!scope; this.changed(); this.later(); return }
    const account = scope?.account || accountStorageId()
    const namespace = !scope && account ? sha256Hex(account) : account
    const closed = new Set<string>(), groups = new Map<string, DraftKey[]>()
    let other = false, unsafe = false
    this.pending.clear()
    for (const k of keys) {
      if (sameScope(k, scope)) {
        if (!k.account || k.owner === this.owner) continue
        this.pending.add(k.key)
        const group = groups.get(k.path) ?? []
        group.push(k)
        groups.set(k.path, group)
      } else if (memory.has(k.key)) unsafe = true
      else if (account && k.account !== account && k.account !== namespace) other = true
      else closed.add(JSON.stringify([k.root, k.path]))
    }
    this.changed()
    if (windowKind() === 'main') {
      this.notice('volatile', unsafe ? translate('dbstore.noBackup') : undefined)
      this.notice('other', other ? translate('dbstore.anotherAccount') : undefined)
      this.notice('closed', closed.size ? translate(!account ? 'dbstore.signedOut' : closed.size === 1 ? 'dbstore.reopenOne' : 'dbstore.reopen', { n: closed.size }) : undefined)
    }
    for (const key of this.notices.keys()) if (key.startsWith('retry:') && !groups.has(key.slice(6))) this.notice(key)
    for (const [path, group] of groups) {
      if (this.running.has(path)) { this.later(); continue }
      this.running.add(path)
      void this.process(path, group).catch(() => {
        if (!this.live()) return
        if (!this.saving(path) && group.some(k => this.pending.has(k.key))) this.notice('retry:' + path, translate('dbstore.unsaved', { name: path }))
        this.later()
      }).finally(() => { this.running.delete(path); this.changed() })
    }
  }

  private async process(path: string, group: DraftKey[]) {
    const records: Source[] = []
    for (const k of group) {
      const available = await this.claim(k.owner)
      if (!this.live() || !this.pending.has(k.key)) continue
      if (!available) this.later()
      const record = available && readDraft(k)
      if (record) records.push(record)
      else this.pending.delete(k.key)
    }
    // 任意一份读失败都无法确定先后。下一轮重读整组，不能先写较晚的一份。
    for (const source of records.sort((a, b) => a.draft.at - b.draft.at)) {
      if (!this.live() || !this.pending.has(source.backup.key)) return
      if (this.saving(path)) { this.later(); break }
      if (!await this.restore(source)) throw new Error('Database restore pending')
      this.pending.delete(source.backup.key)
    }
    this.notice('retry:' + path)
  }

  async copy(path: string, mine: DbFile, at: number, reason: CopyReason) {
    const first = conflictCopyPath(path, new Date(at))
    const content = serializeDb({ ...mine, tableId: undefined })
    for (let n = 1; n <= 50 && this.live(); n++) {
      const copy = conflictCopyVariant(first, n)
      const existing = await amadeus.readTextFile(copy)
      if (!this.live()) return false
      if (existing == null) {
        const r = await amadeus.writeTextFile(copy, content, { create: true, expectedRoot: this.scope!.root })
        if (!this.live() || (r && !r.ok && r.current == null)) return false
        if (r && !r.ok && r.current !== content) continue
      } else if (existing !== content) continue
      const message = { gone: 'dbstore.gone', cell: 'dbstore.cell', conflict: 'dbstore.conflict' }[reason]
      this.notice('copy:' + path, translate(message, { name: mine.name || path, copy }), () => {
        void import('../../amadeusNav').then(nav => { if (this.live()) nav.openDb(copy) })
      })
      return true
    }
    return false
  }
}
