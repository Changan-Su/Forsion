/**
 * 「读取原插件另存的数据」的用户选择 —— 渲染层这一份缓存(插件拓展 第 3 期 C3,2026-12-11)。
 *
 * 真身在主进程(electron/addonDataAccess.ts,<forsionHome>/addon-data-access.json),按「拓展运行身份 × 原插件包名」存
 * true(给)/ false(不给)/ 没有(没表态)。这里:第一次用时经 `window.tangu.addonDataAccess.get()` 读一次,之后跟主进程的
 * `changed` 广播走(设置窗改了、主窗下一次读就生效,不用重启)。
 *  - 还没读到 / 读不出(主进程回 ok:false)= 不知道:闸当没表态(不给),界面不显示勾选状态、不往回写(写会被主进程拒,
 *    也不拿「不知道」去 PUT 服务端那一格 —— 服务端「带了就整份换掉」,会把另一边抹成没表态)。
 *  - 写只经主进程(它读 → 改 → 原子写;读不出原来那份就拒写)。封存的原插件(SEALED_BASES)不存 true。
 * 测试:dataAccess.test.ts。
 */
import { useSyncExternalStore } from 'react'
import { SEALED_BASES, type AddonDataChoices } from '../../../../../shared/addonDataAccess'
import { addonsEnabled } from './flag'

export type AddonDataChoicesState = { status: 'loading' } | { status: 'unknown' } | { status: 'ok'; choices: AddonDataChoices; holds?: AddonDataChoices; grantRevisions?: Record<string, Record<string, string>> }

let state: AddonDataChoicesState = { status: 'loading' }
let loading: Promise<void> | null = null
let unsubscribe: (() => void) | null = null
const listeners = new Set<() => void>()
const emit = (): void => { for (const l of [...listeners]) l() }

/** 主进程回来的 { ok, choices } → 状态(形状不对 = 不知道;不信里头的 true 给封存的原插件)。 */
export function choicesStateOf(raw: unknown): AddonDataChoicesState {
  const r = raw && typeof raw === 'object' ? raw as { ok?: unknown; choices?: unknown; holds?: AddonDataChoices; grantRevisions?: Record<string, Record<string, string>> } : null
  if (!r || r.ok !== true || !r.choices || typeof r.choices !== 'object' || Array.isArray(r.choices)) return { status: 'unknown' }
  const choices = Object.create(null) as AddonDataChoices
  for (const [addon, row] of Object.entries(r.choices as Record<string, unknown>)) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue
    const out = Object.create(null) as Record<string, boolean>
    for (const [base, v] of Object.entries(row as Record<string, unknown>)) if (typeof v === 'boolean') out[base] = v && !SEALED_BASES.has(base)
    choices[addon] = out
  }
  return { status: 'ok', choices, ...(r.holds && { holds: r.holds }), ...(r.grantRevisions && { grantRevisions: r.grantRevisions }) }
}

function bridge(): NonNullable<NonNullable<typeof window.tangu>['addonDataAccess']> | null {
  try { return (typeof window !== 'undefined' && window.tangu?.addonDataAccess) || null } catch { return null }
}

/** 读一次主进程那份并跟上它的广播(同时来的等同一趟)。没有这座桥(网页 / 手机)= 不知道。
 *  读不出 = 这一次不知道:下一次用到时再读一遍(别让启动那一下的失败管一整次运行)。「插件拓展」关着 = 不读,当不知道。 */
let gen = 0
export function loadAddonDataChoices(): Promise<void> {
  if (loading) return loading
  // 「插件拓展」关着:一次也不读(不发 IPC、不碰那份文件),和没有这项功能时一样
  const b = addonsEnabled() ? bridge() : null
  if (!b) { if (state.status !== 'unknown') { state = { status: 'unknown' }; emit() } return Promise.resolve() }
  unsubscribe ??= b.onChanged((r) => { gen++; state = choicesStateOf(r); emit() })
  const g = gen
  const p: Promise<void> = b.get().then((r) => { if (gen === g) state = choicesStateOf(r) }, () => { if (gen === g) state = { status: 'unknown' } }).finally(() => {
    if (state.status === 'unknown' && loading === p) loading = null
    emit()
  })
  loading = p
  return p
}

/** 此刻缓存里「拓展 × 原插件包名」的选择:true / false / undefined(没表态,或还不知道)。 */
export function addonDataChoice(addonId: string, basePackage: string): boolean | undefined {
  if (state.status !== 'ok') return undefined
  const v = state.choices[addonId]?.[basePackage]
  return typeof v === 'boolean' ? v : undefined
}

/** 一个拓展的整行(原插件包名 → 选择);还不知道 = null。 */
export function addonDataChoicesOf(addonId: string): Record<string, boolean> | null {
  if (state.status !== 'ok') return null
  return { ...(state.choices[addonId] ?? {}) }
}

export const addonDataChoicesState = (): AddonDataChoicesState => state

/** 写(经主进程)。patch:原插件包名 → true / false / null(删,回到没表态);null = 这个拓展的全删。成功后缓存跟主进程回来的那份。 */
export async function setAddonDataChoices(addonId: string, patch: Record<string, boolean | null> | null): Promise<string | undefined> {
  const b = bridge()
  if (!b) throw new Error('Saving this choice is not available here')
  if (patch) for (const [base, v] of Object.entries(patch)) if (v === true && SEALED_BASES.has(base)) throw new Error(`"${base}" keeps credentials in its data; add-ons can't read it`)
  return acceptWrite(await b.set(addonId, patch))
}

function acceptWrite(r: unknown): string | undefined {
  gen++
  state = choicesStateOf(r)
  emit()
  if (state.status !== 'ok') throw new Error('The saved choices could not be read')
  const revision = (r as { revision?: unknown }).revision
  return typeof revision === 'string' ? revision : undefined
}

export function needsGrantReview(slug: string, pkg: string, st = state): boolean {
  if (st.status !== 'ok') return false
  const row = st.holds?.[slug]
  return row && Object.hasOwn(row, pkg) ? row[pkg] === true : st.holds?.['*']?.['*'] === true
}

// Capture before the attempt. A receipt read after a failed save could already belong to someone else.
export function priorReceipts(slug: string): Record<string, string> {
  return state.status === 'ok' ? { ...state.grantRevisions?.[slug] } : {}
}

export async function confirmAddonDataChoices(slug: string, data: Record<string, boolean>, explicit: string[]): Promise<string | undefined> {
  const b = bridge()
  if (!b) throw new Error('Saving this choice is not available here')
  // Defaults go through the ordinary setter. A card with mixed rows may only release the touched ones.
  if (!explicit.length) return setAddonDataChoices(slug, data)
  return acceptWrite(await b.confirm(slug, data, explicit))
}

export async function holdGrant(slug: string, pkg: string, revision?: string): Promise<void> {
  const result = await bridge()?.hold(slug, pkg, revision)
  acceptWrite(result)
}

// Best effort while the original write is failing. Even a second disk failure
// must block installation, but an existing subscription can still receive a no.
export async function protectRefusals(slug: string, data: Record<string, boolean>, prior: Record<string, string> | undefined): Promise<void> {
  for (const [pkg, value] of Object.entries(data)) {
    if (!value && !SEALED_BASES.has(pkg)) await holdGrant(slug, pkg, prior?.[pkg])
  }
}

/** 选择变了(读到 / 读不出 / 主进程广播 / 写成了)就叫一声;不顺带读(control.ts 体检据此接上:R2 P1-5,读到之后样例再发)。返回退订。 */
export function subscribeAddonDataChoices(l: () => void): () => void {
  listeners.add(l)
  return () => { listeners.delete(l) }
}

/** React:选择变了就重渲染(第一次用时顺带读一次)。 */
const subscribe = (l: () => void): (() => void) => { listeners.add(l); void loadAddonDataChoices(); return () => { listeners.delete(l) } }
const snapshot = (): AddonDataChoicesState => state
export function useAddonDataChoices(): AddonDataChoicesState {
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}

/** 只给测试用。 */
export function resetAddonDataChoicesForTest(next?: AddonDataChoicesState): void {
  unsubscribe?.(); unsubscribe = null
  loading = next ? Promise.resolve() : null
  state = next ?? { status: 'loading' }
  emit()
}
