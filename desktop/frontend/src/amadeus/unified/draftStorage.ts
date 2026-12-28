import { textFingerprint } from '@amadeus-shared/writeConflict'
import { detachedId, windowKind } from '../../windowKind'
import { legacyWinRel } from '../lib/vaultFiles'
import { localStorageKeys, rootMigration, type RootMigration } from '../lib/localStorageMigration'

export interface UnsavedDraft {
  text: string
  /** 草稿基于的盘上版本指纹:恢复时盘上已不是它 = 草稿之后别处又写过,覆盖前要先保全盘上那版。 */
  base: string
  at: number
  /** 存在哪个槽位(见 draftKey);null = 不分槽的那一格。读出来时才有,删 / 认领都按它找回原键。 */
  slot?: string | null
  /** A Windows draft can still live at the old path if migration ran out of space. */
  legacyPath?: string
  priorWindow?: boolean
}

/** Leaf IDs are local to a window. Keep the existing main window keys, including the unscoped one. */
export function windowDraftSlot(scope: string | null): string | null {
  const kind = windowKind()
  if (kind !== 'detached' && kind !== 'mini' && kind !== 'floating') return scope
  return kind + '\0' + detachedId() + '\0' + (scope ?? '')
}

export function draftSlotLive(owner: string | null, local: (scope: string | null) => boolean): boolean {
  const current = windowKind()
  if (!owner?.includes('\0')) return current !== 'main' || local(owner)
  const [kind, id, ...parts] = owner.split('\0')
  if (!id || !parts.length || (kind !== 'detached' && kind !== 'mini' && kind !== 'floating')) return true
  if (current !== 'main') return current !== kind || id !== detachedId() || local(parts.join('\0') || null)
  try {
    return window.tangu?.canClaimDraftWindow?.({ kind, id }) !== true
  } catch { return true }
}

/** Before window-scoped keys, the same leaf might have been saved by a different window.
 * Only offer pre-launch records for that exact leaf. Never silently discard a shared legacy copy. */
export function priorWindowDraft(vaultRoot: string | null | undefined, path: string, slot: string | null): UnsavedDraft | null {
  if (!slot?.includes('\0') || windowKind() === 'main') return null
  const leaf = slot.split('\0').slice(2).join('\0') || null
  const own = readDraftAt(vaultRoot, path, leaf, () => true)
  const legacy = !own && legacyWinRel(path, vaultRoot)
  const draft = own ?? (legacy ? readDraftAt(vaultRoot, legacy, leaf, () => true) : null)
  try {
    if (!draft || !window.tangu?.canClaimDraftWindow?.({ kind: 'legacy', at: draft.at })) return null
    return { ...draft, priorWindow: true, ...(legacy ? { legacyPath: legacy } : {}) }
  } catch { return null }
}

// 槽位(评审 G1-02 返修):同一篇开在两个标签里、两边都有没落盘的字时被别处改名,两个实例各自把草稿存到新路径 ——
// 只按路径做键的话后一份把前一份整个盖掉。槽位 = 实例所属的 leaf(改名后同一个 leaf 会在新路径重挂,认得回自己那份);
// 不在面板里的实例(台架主实例 / 单列宿主)用不分槽的旧键,与此前落下的草稿兼容。`\u0000` 分隔:路径里不会有它。
const draftBase = (vaultRoot: string | null | undefined, path: string): string => `amadeus.unsavedDraft:${vaultRoot ?? ''}:${path}`
const draftKey = (vaultRoot: string | null | undefined, path: string, slot?: string | null): string =>
  draftBase(vaultRoot, path) + (slot ? `\u0000${slot}` : '')

/** 只有写入成功才取得这份记录的归属。 */
export function stashDraft(vaultRoot: string | null | undefined, path: string, text: string, baseText: string, slot?: string | null,
  expected?: UnsavedDraft | null, onConflict?: 'keep-both'): UnsavedDraft | null {
  try {
    if (expected !== undefined) {
      const raw = localStorage.getItem(draftKey(vaultRoot, path, slot))
      if (raw !== null && !(expected && matchesDraft(raw, expected))) {
        if (!onConflict || windowKind() !== 'main' || slot?.includes('\0')) return null
        // Browser tabs can share a leaf. On blur the asynchronous file write may never finish.
        // Keep the other editor's bytes in place and claim a fresh slot only for a known collision.
        const other = parseDraft(raw, slot ?? null)
        if (!other || !matchesDraft(raw, other) || other.at <= 0) return null
        const spare = 'recovery-' + crypto.getRandomValues(new Uint32Array(4)).join('-')
        const saved = stashDraft(vaultRoot, path, text, baseText, spare, null)
        return saved ? { ...saved, slot: spare } : null
      }
    }
    const draft = { text, base: textFingerprint(baseText), at: Date.now() }
    localStorage.setItem(draftKey(vaultRoot, path, slot), JSON.stringify(draft))
    return draft
  } catch { return null }
}

function parseDraft(raw: string | null, slot: string | null): UnsavedDraft | null {
  if (!raw) return null
  const d = JSON.parse(raw) as Partial<UnsavedDraft>
  return typeof d.text === 'string' && typeof d.base === 'string' ? { text: d.text, base: d.base, at: Number(d.at) || 0, slot } : null
}

function matchesDraft(raw: string, { text, base, at }: UnsavedDraft): boolean {
  return raw === JSON.stringify({ text, base, at })
}

/** stashDraft 写的那一格此刻存着的正文:空格 = null;读不出、解析不了或与指定记录不符 = undefined(调用方别当空处理)。
 *  只看这一格:stashDraft 从不写老版本 Windows 的 legacy 键,会被它盖掉的只有这一个。 */
export function peekDraftText(vaultRoot: string | null | undefined, path: string, slot?: string | null, expected?: UnsavedDraft | null): string | null | undefined {
  try {
    const raw = localStorage.getItem(draftKey(vaultRoot, path, slot))
    if (raw == null) return null
    if (expected !== undefined) return expected && matchesDraft(raw, expected) ? expected.text : undefined
    return parseDraft(raw, slot ?? null)?.text
  } catch {
    return undefined
  }
}

/** 读这篇的草稿:先认自己槽位的;没有就退到**已失去归属**的槽位里最新的一份(那个标签已经关了 / 重启后换了 leaf ——
 *  草稿不能因为认不出主人就再也不提示)。不分槽的那格(slot = null)对不分槽的实例就是自己那格。
 *  `isLive(slot)`:那个槽位的主人还在不在(leaf 还开着 / 有活实例)。**活槽不给别人**(Codex 复核 P1):
 *  否则没有本槽草稿的 A 会读到仍属于 B 的草稿,点「丢弃」删掉 B 的、点「恢复」把 B 的正文放进 A。
 *  不给 isLive = 一律当活着(只认自己那格)。 */
export function readDraft(vaultRoot: string | null | undefined, path: string, slot?: string | null, isLive: (slot: string | null) => boolean = () => true): UnsavedDraft | null {
  const own = readDraftAt(vaultRoot, path, slot, isLive)
  const legacy = own ? null : legacyWinRel(path, vaultRoot)
  const old = legacy ? readDraftAt(vaultRoot, legacy, slot, isLive) : null
  if (!old || !legacy) return own
  // 老版本 Windows 按 `a\b.md` 存下的草稿:挪到 `/` 的键上(那格已有东西就不动),不然 clearDraft 删不掉,每次打开都再提示一遍。
  try {
    const from = draftKey(vaultRoot, legacy, old.slot)
    const to = draftKey(vaultRoot, path, old.slot)
    const raw = localStorage.getItem(from)
    if (raw == null || !matchesDraft(raw, old)) return null
    if (localStorage.getItem(to) != null) return { ...old, legacyPath: legacy }
    localStorage.setItem(to, raw)
    clearDraft(vaultRoot, legacy, old, old.slot)
    return old
  } catch { return { ...old, legacyPath: legacy } }
}

/** Preserve the original conflict base. Never clear a source until its complete replacement can be read back. */
export function claimDraft(vaultRoot: string | null | undefined, path: string, draft: UnsavedDraft, slot: string | null, from = path): UnsavedDraft | null {
  const source = draft.legacyPath ?? from
  if (peekDraftText(vaultRoot, source, draft.slot, draft) !== draft.text) return null
  if (source === path && (draft.slot ?? null) === slot) return draft
  if (peekDraftText(vaultRoot, path, slot) !== null) return null
  const { text, base, at } = draft
  try {
    localStorage.setItem(draftKey(vaultRoot, path, slot), JSON.stringify({ text, base, at }))
    if (peekDraftText(vaultRoot, path, slot, draft) !== text) return null
    clearDraft(vaultRoot, source, draft, draft.slot)
    return { text, base, at, slot }
  } catch { return null }
}

function readDraftAt(vaultRoot: string | null | undefined, path: string, slot: string | null | undefined, isLive: (slot: string | null) => boolean): UnsavedDraft | null {
  try {
    const plainKey = draftKey(vaultRoot, path)
    if (!slot) {
      const own = parseDraft(localStorage.getItem(plainKey), null)
      if (own) return own
    } else {
      const own = parseDraft(localStorage.getItem(draftKey(vaultRoot, path, slot)), slot)
      if (own) return own
      const plain = isLive(null) ? null : parseDraft(localStorage.getItem(plainKey), null)
      if (plain) return plain
    }
    const prefix = draftBase(vaultRoot, path) + '\u0000'
    let best: UnsavedDraft | null = null
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (!k || !k.startsWith(prefix)) continue
      const owner = k.slice(prefix.length)
      if (owner === slot || isLive(owner)) continue
      const d = parseDraft(localStorage.getItem(k), owner)
      if (d && (!best || d.at > best.at)) best = d
    }
    return best
  } catch {
    return null
  }
}

/** 完整记录只核对本槽。确认已删除或已替换才返回 true，失败时调用方保留原记录供下次核对。 */
export function clearDraft(vaultRoot: string | null | undefined, path: string, onlyIfText?: string | UnsavedDraft, slot?: string | null): boolean {
  try {
    if (typeof onlyIfText === 'object') {
      const key = draftKey(vaultRoot, onlyIfText.legacyPath ?? path, slot)
      const raw = localStorage.getItem(key)
      if (raw == null) return true
      if (!matchesDraft(raw, onlyIfText)) return parseDraft(raw, slot ?? null) != null
      localStorage.removeItem(key)
      return true
    }
    // 老版本 Windows 那种写法的键也删:readDraft 读到时挪不动(配额满)就还在那里。
    for (const p of [path, legacyWinRel(path, vaultRoot)]) {
      if (!p) continue
      const key = draftKey(vaultRoot, p, slot)
      if (onlyIfText != null) {
        const d = parseDraft(localStorage.getItem(key), slot ?? null)
        if (!d || d.text !== onlyIfText) continue
      }
      localStorage.removeItem(key)
    }
    return true
  } catch { return false }
}

/** Copy matching paths and slots, preserving the source as a recovery copy. */
export function migrateDraftRoot(from: string, to: string, pathPrefix = '', migration: RootMigration = rootMigration(to)): void {
  if (from === to) return
  const prefix = draftBase(from, pathPrefix)
  for (const key of localStorageKeys()) {
    if (!key.startsWith(prefix)) continue
    const suffix = key.slice(prefix.length)
    if (!suffix) continue
    migration.copy(key, draftBase(to, suffix), () => {
      const raw = localStorage.getItem(key)
      return raw !== null && parseDraft(raw, null) ? raw : null
    })
  }
}
