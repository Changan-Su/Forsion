/**
 * 同步总开关(2026-10-20 云同步开启方案 A + B 的卡片,docs/ToBeImproved/云同步开启方案_2026-10-20):
 * 三样东西各有各的引擎,这里把开关和状态收成一份,给首登卡片(SyncSetupCard)、引导「连接」那步,
 * 以及经 ctx.app.sync 给 Forsion Extend 的蓬洲云「同步」页用。
 *  - 笔记库 = 本地库远程同步(window.remoteSync)。开 = penzor 后端、库名 default、每 5 分钟 + 开机一次、双向;
 *    云端已经有这个库、这台又有和云端不一样的文件 → 先不开,挂「等你决定」(合并两边 / 用云端那份 / 这台先不同步)。
 *  - Agents 与记忆 = 引擎的账号级总闸(PUT /agent/sync/default),顺手写旧的 forsionSyncEnabled,设置页那条老路径一致。
 *  - 插件数据 = 本机所有插件一起关的 localStorage 键(PLUGIN_SYNC_ALL_OFF_KEY)。
 * 「点过了」按账号记在本机(decided):登录了但没点过的,主窗弹一次卡片;点「稍后」也算点过,左栏挂点不再弹。
 *
 * 2026-11-27 智库同步统一方案第 0 步:Agents 与插件数据先封住(sealed)。读数照实(agents.on / plugins.on 是存着的值),
 * 开关的动作不做:setSync 对封着的那类不写任何东西、回 ok;卡片 / 引导跳过它们,新同步的建议配置恒不带插件和 Agent。
 * 引擎那边的 /agent/sync(POST)照常发 —— 它带着「我的资料」与默认日历(human/)上云。
 */
import { isFullSync, isLegacySync, refreshSyncMode, syncModeNow } from '../sync/v2/mode'
import { request, type SyncStatusResult } from './backendService'
import { homeTarget } from './engine/targets'
import { PLUGIN_SYNC_ALL_OFF_KEY, pluginSyncSummary } from '../amadeus/plugins/pluginDataSync'
import { AGENT_SYNC_SEALED, PLUGIN_DATA_SYNC_SEALED } from './syncSeal'
import { usePluginStore, pluginWanted } from '../amadeus/plugins/pluginStore'
import type { AuthStatusInfo, RemoteSyncConfig, RemoteSyncReport } from '../types'
import { registerMessages } from '../i18n'
import { windowKind } from '../windowKind'

registerMessages({
  // 第二台电脑「用云端那份」时,这台不一样的文件挪去的库外文件夹:「<库名> 同步前备份 <日期>」
  'sync.backupFolder': { zh: '同步前备份', en: 'backup before sync' },
})

export type SyncKind = 'notes' | 'agents' | 'plugins'
export type NotesChoice = 'merge' | 'cloud' | 'skip'
export interface NotesPending { cloudFiles: number; cloudBytes: number; cloudDevice: string | null; localOnly: number; conflicts: number }
export interface SyncSnapshot {
  /** Informational unified quota; never gates sync choices. */
  storage?: { usedBytes: number | null; limitBytes: number; complete: boolean; asOf: string; enforcement?: boolean } | null
  contentRules?: boolean
  /** 引导收尾正在后台开新同步(几秒):首登卡片先别弹,也别据此记「点过了」。 */
  applying?: boolean
  signedIn: boolean
  decided: boolean
  notes: {
    on: boolean
    backend: RemoteSyncConfig['backend']
    vault: string | null
    rootName: string | null
    pending: NotesPending | null
    running: boolean
    progress: { done: number; total: number } | null
    last: { at: number; ok: boolean; pushed: number; pulled: number; conflicts: number; skippedLarge: number; errors: string[] } | null
    intervalMin: number
    syncOnStart: boolean
    direction: 'both' | 'push' | 'pull'
    localBytes: number | null
    /** 既有设备同步限制，T2 保留；统一额度在 storage，拿不到 = null。 */
    maxBytes: number | null
    /** 这台装了带 penzor 后端的 Forsion Extend(没有就开不了笔记库同步)。 */
    available: boolean
  }
  /** last = 引擎上一轮 Agent / human/ 文件同步的结果(引擎重启后第一轮跑完前为 null);conflicts = 那一轮新出的冲突副本数 */
  agents: { on: boolean; count: number; running: boolean; last: { at: number; ok: boolean; pushed: number; pulled: number; conflicts: number; error?: string; unreadable?: string[] } | null }
  /** pending = 改了还没传上去的插件数;lastAt = 上次和云端对上的时刻 */
  plugins: { on: boolean; count: number; pending: number; lastAt: number | null }
  /** 先封住、暂不同步的那几类(2026-11-27 起两项都是 true)。on 仍是存着的值,界面据这里锁住开关、写「暂不同步」;
   *  封着时 set(kind) 什么都不写、回 ok。旧宿主没有这个字段 = 没封。 */
  sealed?: { agents: boolean; plugins: boolean }
}
export interface SyncResult { ok: boolean; error?: string }

/** 笔记库「开」的样子(方案页第六节:每 5 分钟 + 开机一次,双向,库名 default 不出现在界面上)。 */
/** 蓬洲云 Space(Forsion Extend)与宿主的约定:Extend 在主窗口注册好 Space 后写 READY;宿主写 FOCUS(要看哪个库 / 哪一页),
 *  主窗口的 Extend 收 storage 事件切过去。两个键与 Extend src/renderer/penzor/state.ts 同步改。 */
export const PENZOR_SPACE_ID = 'forsion-penzor'
export const PENZOR_FOCUS = 'forsion-extend.penzor.focus'
export const penzorSyncReady = (): boolean => ls.get('forsion-extend.penzor.ready') === '1'
/** 打开蓬洲云「同步」页。storage 事件只发给别的窗口:主窗自己调(提醒里的「查看」、底部进度)时就地派一个,
 *  Extend 用同一个监听接住;设置窗调时走主窗动作把主窗切过去。 */
export function openPenzorSync(): void {
  const v = JSON.stringify({ page: 'sync', at: Date.now() })
  ls.set(PENZOR_FOCUS, v)
  if (windowKind() === 'main') window.dispatchEvent(new StorageEvent('storage', { key: PENZOR_FOCUS, newValue: v }))
  else window.tangu?.requestMainAction?.('open-space', PENZOR_SPACE_ID)
}

export const NOTES_ON: Partial<RemoteSyncConfig> = { backend: 'penzor', intervalMin: 5, syncOnStart: true, direction: 'both' }
const DEFAULT_VAULT = 'default'
const decidedKey = (acct: string) => `forsion.sync.decided.${acct}`
const pendingKey = (acct: string) => `forsion.sync.pending.${acct}`

let snap: SyncSnapshot | null = null
let account: string | null = null
let started = false
let loading: Promise<void> | null = null
let onboardingApplying = false
let storageCache: { account: string; at: number; value: SyncSnapshot['storage'] } | null = null
async function readStorage(acct: string | null): Promise<SyncSnapshot['storage']> {
  if (!acct) { storageCache = null; return null }
  if (storageCache?.account === acct && Date.now() - storageCache.at < 60_000) return storageCache.value
  const r = await window.tangu?.cloudFetch?.({ path: '/storage/ledger' }).catch(() => null)
  const l = r?.status === 200 && r.json?.schemaVersion === 1 ? r.json : null
  const value = l ? { usedBytes: l.complete ? l.usage.usedBytes : null, limitBytes: l.quota.limitBytes, complete: l.complete, asOf: l.asOf, enforcement: l.enforcement === true } : null
  storageCache = { account: acct, at: Date.now(), value }
  return value
}
const listeners = new Set<() => void>()
const emit = (): void => { for (const cb of listeners) { try { cb() } catch { /* 一个订阅方坏了不拖别人 */ } } }

const ls = {
  get: (k: string): string | null => { try { return localStorage.getItem(k) } catch { return null } },
  set: (k: string, v: string | null): void => { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v) } catch { /* 隐私模式:这次会话里记不住,最坏再弹一次卡片 */ } },
}

const toLast = (r: RemoteSyncReport | null): SyncSnapshot['notes']['last'] => r
  ? { at: r.finishedAt, ok: r.ok, pushed: r.pushed, pulled: r.pulled, conflicts: r.conflicts, skippedLarge: r.skippedLarge?.length ?? 0, errors: r.errors ?? [] }
  : null

const AGENTS_OFF: SyncSnapshot['agents'] = { on: false, count: 0, running: false, last: null }
/** 引擎说 Agents 同步封着(GET /agent/sync/default 的 sealed):界面常量没封、引擎封了时也按封着画,别让开关点了回 409。 */
let engineSealed = false
const sealedNow = (): NonNullable<SyncSnapshot['sealed']> => snap?.sealed ?? { agents: AGENT_SYNC_SEALED || engineSealed, plugins: PLUGIN_DATA_SYNC_SEALED }
/** 这一类同步现在是不是封着(暂不同步):封着的开关不写任何东西。 */
export const syncKindSealed = (kind: SyncKind): boolean => kind !== 'notes' && sealedNow()[kind]
async function readAgents(): Promise<SyncSnapshot['agents']> {
  try {
    const [r, st] = await Promise.all([
      request<{ enabled: boolean | null; agents: number; sealed?: boolean }>(homeTarget(), '/agent/sync/default'),
      request<SyncStatusResult>(homeTarget(), '/agent/sync/status').catch(() => null),
    ])
    const l = st?.lastResult
    engineSealed = r.sealed === true
    return {
      on: r.enabled === true, count: r.agents ?? 0, running: !!st?.running,
      last: st?.lastAt && l ? { at: st.lastAt, ok: l.ok, pushed: l.pushed ?? 0, pulled: l.pulled ?? 0, conflicts: l.conflicts ?? 0, ...(l.ok ? {} : { error: l.error }), ...(l.unreadable?.length ? { unreadable: [...l.unreadable] } : {}) } : null,
    }
  } catch { return AGENTS_OFF } // 老引擎没有这条路由 / 引擎没起:当关着
}

function readPlugins(): SyncSnapshot['plugins'] {
  const st = usePluginStore.getState()
  const ids = st.plugins.filter((p) => p.syncData && pluginWanted(p, st.disabledIds)).map((p) => p.id)
  return { on: ls.get(PLUGIN_SYNC_ALL_OFF_KEY) !== '1', count: ids.length, ...pluginSyncSummary(ids) }
}

async function load(): Promise<void> {
  const rs = window.remoteSync
  const auth: AuthStatusInfo | null = await window.tangu?.authStatus?.().catch(() => null) ?? null
  const signedIn = !!auth?.loggedIn
  account = signedIn ? (auth?.accountId ?? auth?.username ?? 'default') : null
  const [state, stats, agents, quota, storage, content] = await Promise.all([
    rs?.get().catch(() => null) ?? null,
    rs?.rootStats?.().catch(() => null) ?? null,
    signedIn ? readAgents() : Promise.resolve(AGENTS_OFF),
    signedIn ? window.tangu?.cloudFetch?.({ path: '/remotesync/vaults' }).catch(() => null) ?? null : null,
    readStorage(account),
    signedIn ? window.tangu?.cloudInvoke?.('penzor:sync:get').catch(()=>null) as Promise<any> : null,
  ])
  const cfg = state?.config
  let pending: NotesPending | null = null
  try { pending = account ? JSON.parse(ls.get(pendingKey(account)) || 'null') : null } catch { pending = null }
  snap = {
    storage,
    contentRules:!!content&&typeof content.ok==='boolean',
    applying: onboardingApplying,
    signedIn,
    decided: !!account && ls.get(decidedKey(account)) === '1',
    notes: {
      on: !!cfg && cfg.backend !== 'off',
      backend: cfg?.backend ?? 'off',
      // 关着 / 等你决定时也给「会用的那个」:同步页据此列出已经在往这个库同步的设备
      vault: cfg && (cfg.backend === 'penzor' || cfg.backend === 'off') ? (cfg.penzor?.vault || DEFAULT_VAULT) : null,
      rootName: stats && 'name' in stats ? stats.name : null,
      pending,
      running: !!state?.running,
      progress: state?.progress ? { done: state.progress.done, total: state.progress.total } : null,
      last: toLast(state?.lastReport ?? null),
      intervalMin: cfg?.intervalMin ?? 0,
      syncOnStart: !!cfg?.syncOnStart,
      direction: cfg?.direction ?? 'both',
      localBytes: stats && 'bytes' in stats ? stats.bytes : null,
      maxBytes: typeof quota?.json?.maxBytes === 'number' ? quota.json.maxBytes : null,
      available: !!state?.backends?.includes('penzor'),
    },
    agents,
    plugins: readPlugins(),
    sealed: { agents: AGENT_SYNC_SEALED || engineSealed, plugins: PLUGIN_DATA_SYNC_SEALED },
  }
  emit()
}

/** 重新读一遍;并发的调用合成一次。 */
export function refreshSync(): Promise<void> {
  loading ??= load().finally(() => { loading = null })
  return loading
}

/** 主窗口启动时调一次:订阅同步进度 / 登录变化;登录着且 Agents 开着就先同步一次记忆(旧提示说「打开应用时自动同步」,一直没接上)。 */
export function startSyncSetup(): void {
  if (started) return
  started = true
  window.remoteSync?.onStatus((st) => {
    if (!snap) return
    snap = { ...snap, notes: { ...snap.notes, running: st.running, progress: st.progress ? { done: st.progress.done, total: st.progress.total } : null, last: toLast(st.lastReport) ?? snap.notes.last } }
    emit()
  })
  window.tangu?.onAuthChanged?.(() => { void refreshSync() })
  usePluginStore.subscribe((s, prev) => { if (snap && (s.plugins !== prev.plugins || s.disabledIds !== prev.disabledIds)) { snap = { ...snap, plugins: readPlugins() }; emit() } })
  // 分离窗 / 浮窗里也有插件实例会来拿状态,只有主窗口(没有 ?window=)替用户发这一次同步
  const isMain = (() => { try { return !new URLSearchParams(location.search).get('window') } catch { return false } })()
  void refreshSync().then(() => {
    // 跑完再读一遍:同步页上的「上次同步 / 冲突」跟着这一轮走
    if (isMain && snap?.signedIn && snap.agents.on) void request(homeTarget(), '/agent/sync', { method: 'POST' }).catch(() => {}).then(() => refreshSync())
  })
}

export const getSync = (): SyncSnapshot | null => snap
export function subscribeSync(cb: () => void): () => void { listeners.add(cb); return () => { listeners.delete(cb) } }

function setPending(p: NotesPending | null): void {
  if (account) ls.set(pendingKey(account), p ? JSON.stringify(p) : null)
}

/** 云端设备同步里这个库的情况(Extend 主进程盖令牌;没有 cloudFetch = 没装 Extend,当云端没有)。 */
/** 云端这个库的概况;没有 / 空库 → null;查不到(断网、5xx)→ 抛错:不知道云端有没有,就不能当第一台电脑直接开。 */
async function cloudVault(vault: string): Promise<{ files: number; bytes: number; device: string | null } | null> {
  const r = await window.tangu?.cloudFetch?.({ path: '/remotesync/vaults' }).catch(() => null)
  if (!r || r.status !== 200) throw new Error('cloud-unreachable')
  const v = (r?.json?.vaults as Array<{ vault: string; files?: number; bytes?: number; device?: string | null }> | undefined)?.find((x) => x.vault === vault)
  return v && (v.files ?? 0) > 0 ? { files: v.files ?? 0, bytes: v.bytes ?? 0, device: v.device ?? null } : null
}

/** 这一串操作开始时的账号还是不是当前账号(who 不传 = 不查;引导 / 卡片那一串才传)。 */
async function sameAccount(who: string | null | undefined): Promise<boolean> {
  if (who === undefined) return true
  const a = await window.tangu?.authStatus?.().catch(() => null)
  return (a?.loggedIn ? (a.accountId ?? a.username ?? 'default') : null) === who
}

async function notesOn(who?: string | null): Promise<SyncResult> {
  const rs = window.remoteSync
  if (!rs) return { ok: false, error: 'unavailable' }
  const st = await rs.get()
  const cur = st.config
  if (cur.backend !== 'off') return { ok: true }
  if (!st.backends?.includes('penzor')) return { ok: false, error: 'penzor-unavailable' } // 没装 Forsion Extend
  const vault = cur.penzor?.vault || DEFAULT_VAULT
  // 先只配后端不排定时(intervalMin 0、不开机同步),演算一遍:云端有这个库、这台又有和它不一样的文件 → 先关回去、等用户定
  await rs.set({ backend: 'penzor', penzor: { vault }, intervalMin: 0, syncOnStart: false, direction: 'both' })
  try {
    const cloud = await cloudVault(vault)
    if (cloud) {
      const dry = await rs.run({ dryRun: true })
      const localOnly = dry.plan?.filter((i) => i.kind === 'push').length ?? 0
      // 两边都有:conflict,或新电脑上的 join(内容一样的 same 不算;后端没给 hash 判不出 → 当不一样,宁可多问一次)
      const conflicts = dry.plan?.filter((i) => i.kind === 'conflict' || (i.kind === 'join' && !i.same)).length ?? 0
      if (!dry.ok) { await rs.set({ backend: 'off' }); return { ok: false, error: dry.errors[0] } }
      if (!(await sameAccount(who))) { await rs.set({ backend: 'off' }); return { ok: false, error: 'account-changed' } }
      if (localOnly + conflicts > 0) {
        await rs.set({ backend: 'off' })
        setPending({ cloudFiles: cloud.files, cloudBytes: cloud.bytes, cloudDevice: cloud.device, localOnly, conflicts })
        return { ok: true }
      }
    }
  } catch (e) {
    await rs.set({ backend: 'off' })
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
  // 等云端列表 / 演算时换了号:别用新账号的凭据把这台的智库传上去
  if (!(await sameAccount(who))) { await rs.set({ backend: 'off' }); return { ok: false, error: 'account-changed' } }
  await rs.set(NOTES_ON)
  void rs.run().catch(() => {})
  return { ok: true }
}

/** 第二台电脑那张卡上的三个按钮。backupLabel = 「同步前备份」按界面语言(落盘的文件夹名跟语言走)。 */
export async function resolveNotes(choice: NotesChoice, backupLabel: string): Promise<SyncResult> {
  const rs = window.remoteSync
  if (!rs) return { ok: false, error: 'unavailable' }
  try {
    if (choice === 'skip') { setPending(null); return { ok: true } }
    const vault = (await rs.get()).config.penzor?.vault || DEFAULT_VAULT
    await rs.set({ backend: 'penzor', penzor: { vault }, intervalMin: 0, syncOnStart: false, direction: 'both' })
    if (choice === 'cloud') {
      if (!rs.adoptRemote) { await rs.set({ backend: 'off' }); return { ok: false, error: 'unavailable' } }
      const r = await rs.adoptRemote(backupLabel)
      if (!r.ok) { await rs.set({ backend: 'off' }); return { ok: false, error: r.error } }
    }
    setPending(null)
    await rs.set(NOTES_ON)
    void rs.run().catch(() => {})
    return { ok: true }
  } catch (e) { return { ok: false, error: String((e as Error)?.message || e) } }
  finally { await refreshSync() }
}

export async function setSync(kind: SyncKind, on: boolean, who?: string | null): Promise<SyncResult> {
  // 封着的那类(暂不同步):不改插件总开关键、不 PUT 总闸、不写 forsionSyncEnabled、也不跳去蓬洲云 —— 存着的选择原样留到放开
  if (syncKindSealed(kind)) return { ok: true }
  try {
    if (kind === 'plugins') { ls.set(PLUGIN_SYNC_ALL_OFF_KEY, on ? null : '1'); return { ok: true } }
    if (snap?.contentRules) {openPenzorSync();return {ok:true}}
    if (kind === 'agents') {
      await request(homeTarget(), '/agent/sync/default', { method: 'PUT', body: JSON.stringify({ enabled: on }) })
      const stored = await window.tangu?.getConfig?.().catch(() => null)
      await window.tangu?.setConfig?.({ forsionSyncEnabled: on, ...(stored?.forsionSyncAccountId ? { forsionSyncAccountId: stored.forsionSyncAccountId } : {}) }).catch(() => {})
      return { ok: true }
    }
    if (on) return await notesOn(who)
    setPending(null)
    await window.remoteSync?.set({ backend: 'off' })
    return { ok: true }
  } catch (e) { return { ok: false, error: String((e as Error)?.message || e) } }
  finally { await refreshSync() }
}

/** 首登卡片 / 引导那一步:勾着的开、没勾的关(智库只关蓬洲云这一种,自己配的 WebDAV 等不动);不管成没成都记「点过了」。
 *  中途换了账号就停:剩下的步骤会落到另一个账号上。
 *  kinds = 只动这几项。首登卡片缺省三项都按勾的来;引导只传和读到的现状不一样的那几项(11-08:缺省关之后,
 *  没读到的那项照勾的写会把用户开着的同步关掉 —— 读失败 ≠ 关着)。 */
export async function applySyncChoices(choices: Record<SyncKind, boolean>, kinds: readonly SyncKind[] = ['agents', 'plugins', 'notes']): Promise<SyncResult[]> {
  if (!snap) await refreshSync() // 引导收尾时可能还没读过:不读就不知道是哪个账号,「点过了」记不上
  const who = account
  const out: SyncResult[] = []
  if(snap?.contentRules){
    if(!(await sameAccount(who)))return [{ok:false,error:'account-changed'}]
    if(kinds.includes('plugins')&&!syncKindSealed('plugins'))out.push(await setSync('plugins',choices.plugins,who));markSyncDecided();openPenzorSync();return out
  }
  for (const kind of ['agents', 'plugins', 'notes'] as const) {
    if (!kinds.includes(kind) || syncKindSealed(kind)) continue
    if (account !== who) { out.push({ ok: false, error: 'account-changed' }); return out }
    if (kind === 'notes' && !choices.notes && snap?.notes.backend !== 'penzor') continue
    out.push(await setSync(kind, choices[kind], who))
  }
  if (account === who) markSyncDecided()
  return out
}

/** Extend 的内容同步通道;回 ok:false 抛错(错误串原样)。 */
async function invokeContent<T>(channel: string, ...args: unknown[]): Promise<T> {
  const r = await window.tangu?.cloudInvoke?.(channel, ...args) as { ok?: boolean; value?: T; error?: string } | undefined
  if (!r?.ok) throw new Error(r?.error ?? 'content_sync_unavailable')
  return r.value as T
}
interface SetupPreviewLite { token: string; download: number; conflicts?: number; agentAsks?: unknown[] }
function holdCard(on: boolean): void {
  onboardingApplying = on
  if (snap) { snap = { ...snap, applying: on }; emit() }
}

/** 引导收尾(11-08):不再跳到蓬洲云「同步」页 —— 引导上写的是「以后」再逐个选,刚走完就被切走还不说为什么。
 *  旧同步照 applySyncChoices。新同步(按条规则):
 *   - 插件那项照勾的写;
 *   - 智库勾上了才开:Extend 按勾算建议配置给预览(只开智库;「关于你」、Agent 都不替用户开)。这台已经开过 = 不动;
 *     云端已有东西要下载、有冲突或有 Agent 要问 → 不记「点过了」,回主页由首登卡片带着数字让用户确认;
 *     什么都不用定(第一台电脑)→ 直接确认开起来;
 *   - 智库没勾 / 没露出来 → 记「点过了」,不弹卡片也不跳页(Beta 缺省关,想开在 蓬洲云 › 同步)。
 *  预览或确认失败不记「点过了」:首登卡片会再问一次。 */
export async function applyOnboardingSync(choices: Record<SyncKind, boolean>, kinds: readonly SyncKind[] = ['agents', 'plugins', 'notes']): Promise<SyncResult[]> {
  if (!snap) await refreshSync()
  // 智库同步第 2 步完整模式:引导里勾了智库不在这里悄悄开(新同步要先比一下、出汇总卡再确认)。
  // 不记「点过」→ 引导收尾后首登卡片(只有智库一行)接着问,开始同步 = 设置 › 同步那一行;没勾 = 点过了
  if (syncModeNow() === 'unknown') await refreshSyncMode().catch(() => null)
  if (isFullSync()) {
    if (!(kinds.includes('notes') && choices.notes)) markSyncDecided()
    return [{ ok: true }]
  }
  // 问不出是哪套(读失败 / 读不出 / Extend 停用):不走旧的开启流程,也不记「点过了」—— 首登卡片下次再问(Codex P1-7)
  if (!isLegacySync()) return [{ ok: false, error: `sync-mode-${syncModeNow()}` }]
  if (!snap?.contentRules) return applySyncChoices(choices, kinds)
  const who = account
  if (!(await sameAccount(who))) return [{ ok: false, error: 'account-changed' }]
  const out: SyncResult[] = []
  const pluginsSealed = syncKindSealed('plugins')
  if (kinds.includes('plugins') && !pluginsSealed) out.push(await setSync('plugins', choices.plugins, who))
  if (!kinds.includes('notes') || !choices.notes) {
    if (account === who) markSyncDecided()
    return out
  }
  holdCard(true)
  try {
    const preview = await invokeContent<SetupPreviewLite | null>('penzor:sync:setup', { notes: true, profile: false, plugins: pluginsSealed ? false : choices.plugins, agents: false, agentSlugs: [] })
    if (account !== who) { out.push({ ok: false, error: 'account-changed' }); return out }
    if (preview && (preview.download > 0 || (preview.conflicts ?? 0) > 0 || !!preview.agentAsks?.length)) return out
    if (preview) await invokeContent('penzor:sync:apply', preview.token)
    if (account === who) markSyncDecided()
    out.push({ ok: true })
  } catch (e) { out.push({ ok: false, error: String((e as Error)?.message ?? e) }) }
  finally { holdCard(false) }
  return out
}

/** 首登卡片要不要弹:登录着、没点过、这台能开智库同步、引导走完了;能开的几样本来就都开着的不弹(调用方直接记成点过)。
 *  封着的那类(暂不同步)卡片上开不了,不算数:现在只看智库那项。 */
export function wantsSyncCard(s: SyncSnapshot | null, onboardingDone: boolean): boolean {
  if (!s || !s.signedIn || s.decided || s.applying || !s.notes.available || !onboardingDone) return false
  return !(s.notes.on && (s.sealed?.agents || s.agents.on) && (s.sealed?.plugins || s.plugins.on))
}

export function markSyncDecided(): void {
  if (account) ls.set(decidedKey(account), '1')
  if (snap) { snap = { ...snap, decided: true }; emit() }
}

export async function runSyncNow(): Promise<void> {
  if(snap?.contentRules){await window.tangu?.cloudInvoke?.('penzor:sync:run');await refreshSync();return}
  if (snap?.notes.on) await window.remoteSync?.run().catch(() => null)
  if (snap?.agents.on) await request(homeTarget(), '/agent/sync', { method: 'POST' }).catch(() => null)
  await refreshSync()
}
