/**
 * 插件拓展提议(第 3 期 C5,2026-12-11):收件箱「提议卡」读的那条线程,和卡上按钮打的服务端接口。
 *
 * 线程从两条路进来,长一个样(服务端 market/services/proposals.ts threadOf 的形状):
 *   · 引擎的收件箱(routes/inbox.ts parseAddonProposalThread):只认服务端广播落下的行,逐项核过、按服务端的形状重建;
 *   · Extend 接管收件箱时的云端那份(/brain/inbox/messages):thread 是服务端原文(JSON 串)。
 * 所以这里用和引擎同一套核法再核一遍(addonProposalOf):哪一项不对 = 不是提议卡,信照普通消息显示(服务端写的标题和正文自己读得通)。
 *
 * 接口(都在服务端「插件拓展」开关后面,关着回 404 market_addon_disabled;服务端再认人:作者 / 提议人 / 后台):
 *   GET  /market/proposals/:id                                   这条提议此刻的状态(卡上的状态以它为准,信里的是发信那一刻的)
 *   POST /market/proposals/:id/respond { action, note? }         作者:recommend / plan / decline(婉拒必须带一句话)
 *   PUT / DELETE /market/mine/:parentId/proposal-blocks/:userId  作者:不再收 / 恢复收这个人给这个插件的提议
 * 卡上从不取包、不装、不跑提议的代码:试用一律去商店的投稿页(那里在沙箱里试)。
 */
import type { InboxMessage } from './backendService'

export const ADDON_PROPOSAL_EVENTS = ['created', 'recommended', 'planned', 'declined', 'absorbed'] as const
export const ADDON_PROPOSAL_STATUSES = ['open', 'recommended', 'planned', 'declined', 'withdrawn', 'absorbed'] as const
export type AddonProposalEvent = typeof ADDON_PROPOSAL_EVENTS[number]
export type AddonProposalStatus = typeof ADDON_PROPOSAL_STATUSES[number]
export type AddonProposalAction = 'recommend' | 'plan' | 'decline'
export type ReportedHook = Record<string, string | number | boolean | null | string[]>

export interface AddonProposalThread {
  kind: 'addon-proposal'
  event: AddonProposalEvent
  proposalId: string
  itemId: string
  parent: { id: string; name: string | null }
  addon: { name: string; packageId: string | null; version: string | null; kind: 'feature' | 'adapter' }
  hooks: {
    declared: { extends: { id: string }[]; overlay: { commands: Record<string, Record<string, never>> } | null } | null
    reported: { selfReported: true; items: ReportedHook[] } | null
  }
  message: string
  proposer: { id: string; name: string }
  reviewed: false
  publish: boolean
  publishedItemId: string | null
  status: AddonProposalStatus
  note: string | null
  version?: string | null
}

/** 上限照服务端(proposals.ts / addons.ts),和引擎 routes/inbox.ts 同一套。 */
export const ADDON_PROPOSAL_MESSAGE_MAX = 4000
export const ADDON_PROPOSAL_NOTE_MAX = 1000
const REPORTED_MAX = 256
const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/
const ITEM_ID = /^[A-Za-z0-9_-]{1,128}$/
const PLUGIN_ID = /^[a-z0-9][a-z0-9-]{0,63}$/
const CMD_ID = /^[A-Za-z0-9][\w.:-]{0,127}$/
const HOOK_KEY = /^[A-Za-z][\w.:-]{0,63}$/
const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)
const text = (x: unknown, max: number, line = false): x is string =>
  typeof x === 'string' && x.length <= max && !x.includes('\u0000') && (!line || !/[\r\n]/.test(x))
const nullable = <T>(x: unknown, ok: (v: unknown) => v is T): x is T | null => x === null || x === undefined || ok(x)

function hooksOf(h: unknown): AddonProposalThread['hooks'] | null {
  if (!isObj(h)) return null
  let declared: AddonProposalThread['hooks']['declared'] = null
  if (h.declared !== null && h.declared !== undefined) {
    const d = h.declared
    if (!isObj(d) || !Array.isArray(d.extends) || d.extends.length > 2) return null
    const ext: { id: string }[] = []
    for (const e of d.extends) {
      if (!isObj(e) || typeof e.id !== 'string' || !PLUGIN_ID.test(e.id)) return null
      ext.push({ id: e.id })
    }
    let overlay: { commands: Record<string, Record<string, never>> } | null = null
    if (d.overlay !== null && d.overlay !== undefined) {
      if (!isObj(d.overlay) || !isObj(d.overlay.commands)) return null
      const cmds = d.overlay.commands
      const ids = Object.keys(cmds)
      if (ids.length > 64 || ids.some((id) => !CMD_ID.test(id) || !isObj(cmds[id]))) return null
      overlay = { commands: Object.fromEntries(ids.map((id) => [id, {}])) }
    }
    declared = { extends: ext, overlay }
  }
  let reported: AddonProposalThread['hooks']['reported'] = null
  if (h.reported !== null && h.reported !== undefined) {
    const r = h.reported
    if (!isObj(r) || r.selfReported !== true || !Array.isArray(r.items) || r.items.length > REPORTED_MAX) return null
    const items: ReportedHook[] = []
    for (const e of r.items) {
      if (!isObj(e)) return null
      const entries = Object.entries(e)
      if (entries.length > 16) return null
      const out: ReportedHook = {}
      for (const [k, v] of entries) {
        if (!HOOK_KEY.test(k)) return null
        if (v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)) || text(v, 500)) out[k] = v as string | number | boolean | null
        else if (Array.isArray(v) && v.length <= 32 && v.every((y) => text(y, 200))) out[k] = [...v as string[]]
        else return null
      }
      items.push(out)
    }
    reported = { selfReported: true, items }
  }
  return { declared, reported }
}

/** 一条提议线程(服务端的形状);哪一项不对 = null。 */
export function parseAddonProposalThread(p: unknown): AddonProposalThread | null {
  if (!isObj(p) || p.kind !== 'addon-proposal') return null
  if (!(ADDON_PROPOSAL_EVENTS as readonly unknown[]).includes(p.event) || !(ADDON_PROPOSAL_STATUSES as readonly unknown[]).includes(p.status)) return null
  if (typeof p.proposalId !== 'string' || !UUID.test(p.proposalId)) return null
  if (typeof p.itemId !== 'string' || !ITEM_ID.test(p.itemId)) return null
  const { parent, addon, proposer } = p
  if (!isObj(parent) || parent.id !== p.itemId || !nullable(parent.name, (x): x is string => text(x, 255))) return null
  if (!isObj(addon) || !text(addon.name, 100, true) || !addon.name.trim()) return null
  if (!nullable(addon.packageId, (x): x is string => typeof x === 'string' && PLUGIN_ID.test(x))) return null
  if (!nullable(addon.version, (x): x is string => text(x, 64, true))) return null
  if (addon.kind !== 'feature' && addon.kind !== 'adapter') return null
  if (!isObj(proposer) || typeof proposer.id !== 'string' || !ITEM_ID.test(proposer.id) || !text(proposer.name, 100, true)) return null
  if (!text(p.message ?? '', ADDON_PROPOSAL_MESSAGE_MAX)) return null
  if (!nullable(p.note, (x): x is string => text(x, ADDON_PROPOSAL_NOTE_MAX))) return null
  if (p.reviewed !== false || typeof p.publish !== 'boolean') return null
  if (!nullable(p.publishedItemId, (x): x is string => typeof x === 'string' && ITEM_ID.test(x))) return null
  if (p.version !== undefined && !nullable(p.version, (x): x is string => text(x, 64, true))) return null
  const hooks = hooksOf(p.hooks)
  if (!hooks) return null
  return {
    kind: 'addon-proposal',
    event: p.event as AddonProposalEvent,
    proposalId: p.proposalId,
    itemId: p.itemId,
    parent: { id: p.itemId, name: (parent.name as string | null | undefined) ?? null },
    addon: { name: addon.name, packageId: (addon.packageId as string | null | undefined) ?? null, version: (addon.version as string | null | undefined) ?? null, kind: addon.kind },
    hooks,
    message: (p.message as string | undefined) ?? '',
    proposer: { id: proposer.id, name: proposer.name },
    reviewed: false,
    publish: p.publish,
    publishedItemId: (p.publishedItemId as string | null | undefined) ?? null,
    status: p.status as AddonProposalStatus,
    note: (p.note as string | null | undefined) ?? null,
    ...(p.event === 'absorbed' ? { version: (p.version as string | null | undefined) ?? null } : {}),
  }
}

/** 一封信是不是提议卡:只认服务端发的(sender_kind = server),thread 可能是对象(引擎)或 JSON 串(云端那份 / 手机)。 */
export function addonProposalOf(msg: Pick<InboxMessage, 'sender_kind' | 'thread'>): AddonProposalThread | null {
  if (msg.sender_kind !== 'server' || !msg.thread) return null
  let t: unknown = msg.thread
  if (typeof t === 'string') { try { t = JSON.parse(t) } catch { return null } }
  return parseAddonProposalThread(t)
}

/** 卡上谁在看:created 发给作者,其余(推荐 / 计划 / 婉拒 / 并入)发给提议人。 */
export const proposalRole = (t: Pick<AddonProposalThread, 'event'>): 'author' | 'proposer' => (t.event === 'created' ? 'author' : 'proposer')

// ── 接口 ──────────────────────────────────────────────────────────────────────

export type ProposalCall<T> =
  | { ok: true; value: T }
  /** off = 服务端「插件拓展」开关关着(404 market_addon_disabled)或这台没有云端接缝:卡降级为普通消息。 */
  | { ok: false; off: boolean; status: number; code: string | null; detail: string; detailEn: string | null }

/** 服务端回的这条提议此刻的样子(只取卡要用的)。 */
export interface ProposalNow { status: AddonProposalStatus; statusNote: string | null }

async function call<T>(path: string, method: string, body: unknown, pick: (json: unknown) => T | null): Promise<ProposalCall<T>> {
  const fetch = typeof window !== 'undefined' ? window.tangu?.cloudFetch : undefined
  if (!fetch) return { ok: false, off: true, status: 0, code: null, detail: '', detailEn: null }
  let r: { status: number; json?: any; error?: string }
  try { r = await fetch({ path, method, ...(body !== undefined ? { body } : {}) }) } catch (e) {
    return { ok: false, off: false, status: 0, code: null, detail: e instanceof Error ? e.message : String(e), detailEn: null }
  }
  const json = isObj(r.json) ? r.json : {}
  const code = typeof json.error === 'string' ? json.error : null
  if (r.status >= 200 && r.status < 300) {
    const value = pick(r.json)
    if (value !== null) return { ok: true, value }
    return { ok: false, off: false, status: r.status, code: null, detail: 'Unexpected response', detailEn: null }
  }
  return {
    ok: false, off: r.status === 404 && code === 'market_addon_disabled', status: r.status, code,
    detail: typeof json.detail === 'string' ? json.detail : r.error || `HTTP ${r.status}`,
    detailEn: typeof json.detailEn === 'string' ? json.detailEn : null,
  }
}

const nowOf = (j: unknown): ProposalNow | null =>
  isObj(j) && (ADDON_PROPOSAL_STATUSES as readonly unknown[]).includes(j.status) && (j.statusNote === null || j.statusNote === undefined || typeof j.statusNote === 'string')
    ? { status: j.status as AddonProposalStatus, statusNote: (j.statusNote as string | null | undefined) ?? null } : null

export function fetchProposal(id: string): Promise<ProposalCall<ProposalNow>> {
  return call(`/market/proposals/${encodeURIComponent(id)}`, 'GET', undefined, nowOf)
}

/** 作者回提议。婉拒必须带一句话(服务端也核);note 只在有字时带。 */
export function respondProposal(id: string, action: AddonProposalAction, note?: string): Promise<ProposalCall<ProposalNow>> {
  const n = note?.trim()
  return call(`/market/proposals/${encodeURIComponent(id)}/respond`, 'POST', { action, ...(n ? { note: n } : {}) }, nowOf)
}

/** 作者:不再收(blocked = true)/ 恢复收这个人给这个插件的提议。 */
export function setProposalBlock(parentId: string, proposerId: string, blocked: boolean): Promise<ProposalCall<{ blocked: boolean }>> {
  return call(`/market/mine/${encodeURIComponent(parentId)}/proposal-blocks/${encodeURIComponent(proposerId)}`, blocked ? 'PUT' : 'DELETE', undefined,
    (j) => (isObj(j) && typeof j.blocked === 'boolean' ? { blocked: j.blocked } : null))
}
