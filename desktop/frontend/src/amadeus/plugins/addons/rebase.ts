/**
 * 「让 Tangu 适配」(插件拓展第 2 期第 6 步)主窗这一半:开会话交给 Tangu、盯着它、出卡、换上 / 换回。
 *
 * 分工:
 * - 主进程 electron/addonRebase.ts —— 作业的事实、副本、核对(摘要、身份、闸、沙箱里的挂接和样例)、换上 / 换回(备份、原子替换)。
 * - 这里(只在主窗)—— 建后台会话(同「文档任务」:建、加进列表、不切过去、再发)、看会话怎么结束、发信、
 *   换上前后的本机记录(熔断 / 样例 / 数据确认,control.ts)、重载、换上后的再体检(没过自动换回)。
 * - rebaseState.ts —— 谁都能读的镜像;设置窗的按钮经它交到这里。
 *
 * 模型够不到「换上」:换上只在卡上的按钮(这里的 swapAddonRebase)→ 主窗专用的 IPC;不是工具、不是命令、不在 ctx 里,
 * 沙箱窗口的请求主进程不收(check:addons 有一条静态核对)。
 */
import { REBASE_RELEASED_KEEP_DAYS } from '../../../../../shared/addonRebaseIpc'
import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { ADDON_REBASE_TIMEOUT_MS, buildAddonRebasePrompt, parseAddonRebaseResult, type AddonRebaseBaseline, type AddonRebaseHook, type AddonRebasePromptBase } from '../../../../../../tangu-agent/src/contracts/addonRebase'
import { stickyDefaults } from '../../../../../../tangu-agent/src/contracts/sessionDefaults'
import { HostLocaleProvider, translate } from '../../../i18n'
import { createSession, getSessionDetail, postInboxMessage } from '../../../services/backendService'
import { bindSession, homeTarget } from '../../../services/engine/targets'
import { activeChatModelId, useApp } from '../../../stores/appStore'
import { windowKind } from '../../../windowKind'
import { setInboxCard } from '../inboxCards'
import { pluginSetupSettled, usePluginStore } from '../pluginStore'
import type { AmadeusPlugin } from '../types'
import { addonPairKey, resolveAddonBases } from './adapter'
import { ADDON_HOLD_PREFIX, ADDON_INBOX_TIMEOUT_MS, addonEnableIntent, addonHookStates, addonStatus, applyAddonRebaseSwap, beginAddonRebaseSwap, endAddonRebaseSwap, reconcileAddonRestore, restoreAddonRebaseRecords, retireAddonCheckup, snapshotAddonRebaseRecords, withAddonRecordWrite } from './control'
import { checkRestoredAbsorbs, pendingRestoreHolds } from './absorbs'
import { addonFailureText } from './failureText'
import { changelogSection } from './preswap'
import { addonPointsEnabled } from './flag'
import { ADDON_CHECKED_PREFIX, ADDON_SURFACE_NAME_CAP, addonLastCheckup, addonSurfaceRecord, compareAddonSurface, getRaw, isAddonDigest, noteAddonCheckup } from './surface'
import type { AddonHookRecord } from './types'
import {
  REBASE_ACTIVE, addonRebaseActive, addonRebaseReason, normalizeRebaseJobs, parseAddonRebaseRequest, rebaseBridge, refreshAddonRebaseSwapped,
  startAddonRebaseSync, useAddonRebase, type AddonRebaseRequest, type RebaseJobView,
} from './rebaseState'
import './rebaseMessages'

/** 收件箱卡的登记名(发件人 `plugin:@addon-rebase`;`@` 不会出现在插件 id 里,冒用不了一个真插件的卡)。 */
export const ADDON_REBASE_CARD = '@addon-rebase'
const SENDER = `plugin:${ADDON_REBASE_CARD}`
/** 后台盯会话的间隔(会话不在这个窗口里订阅时:重启之后、引擎自动接着跑的)。 */
const POLL_MS = 15_000
/** 换上后的再体检最多等多久(样例要重跑时也在里面)。 */
const POST_CHECK_MAX_MS = 120_000

let started = false
const seenRunning = new Set<string>()
const finishing = new Set<string>()
const notifying = new Set<string>()
/** 信没发出去的作业 → 第几次、下次什么时候再试(引擎一时没连上;试满了才算说过,免得云端收件箱一直重试)。 */
const postRetry = new Map<string, { n: number; next: number }>()
const POST_RETRY_MAX = 5
/** 正在换上(含换上后的再体检)的作业 → 那一趟;「退回适配前」等它落定再动,免得两边同时换回。 */
const swapping = new Map<string, Promise<unknown>>()
let pollTimer: ReturnType<typeof setInterval> | null = null

const name = (j: RebaseJobView): string => j.addon.name || j.addon.packageId
const isMainWindow = (): boolean => windowKind() === 'main' && !window.tangu?.sandbox
const toast = (text: string, error = false): void => { try { useApp.getState().toast(text, error) } catch { /* 没有 app store(测试)*/ } }

/** 控制面(control.ts startAddonControl)在每个窗口都调一次:镜像作业;主窗再接上编排。 */
export function startAddonRebase(): void {
  startAddonRebaseSync()
  if (started || !rebaseBridge() || !isMainWindow()) return
  started = true
  setInboxCard(ADDON_REBASE_CARD, { sender: () => translate('addonRebase.sender'), mount: mountCard })
  window.tangu?.onMainAction?.((action, payload) => {
    if (action !== 'addon-rebase') return
    const req = parseAddonRebaseRequest(payload)
    if (req) void handleAddonRebaseRequest(req)
  })
  useAddonRebase.subscribe(() => { void notifyAll() })
  let lastSig = ''
  useApp.subscribe((s) => {
    const sig = useAddonRebase.getState().jobs.filter((j) => j.sessionId && REBASE_ACTIVE.includes(j.phase))
      .map((j) => `${j.id}:${s.runningBySession[j.sessionId!] ?? ''}:${(s.messagesBySession[j.sessionId!] ?? []).length}:${lastAssistant(s.messagesBySession[j.sessionId!])?.status ?? ''}:${pendingTool(s.messagesBySession[j.sessionId!]) ?? ''}`).join('|')
    if (sig !== lastSig) { lastSig = sig; watchLive() }
  })
  pollTimer = setInterval(() => { void pollDetached(); void notifyAll() }, POLL_MS) // 信没发出去的也在这里按时再试
  // 第一轮稍后做:引擎可能还在连
  setTimeout(() => { void pollDetached(); void notifyAll() }, 3000)
}

export async function handleAddonRebaseRequest(req: AddonRebaseRequest): Promise<void> {
  if (req.op === 'start') return startJob(req.addonId)
  const job = useAddonRebase.getState().jobs.find((j) => j.id === req.jobId)
  if (!job) return
  if (req.op === 'open') return openJobSession(job)
  if (req.op === 'cancel') return cancelJob(job)
  if (req.op === 'release') {
    if (job.stuck !== 'digest-unreadable') return
    const result = await rebaseBridge()?.releaseStuck?.(job.id).catch(() => null)
    if (!result?.ok) toast(translate('addonRebase.tryLater'), true)
    else if (result.outcome === 'released') toast(translate('addonRebase.released', { days: REBASE_RELEASED_KEEP_DAYS }))
    else toast(translate('addonRebase.resolved'))
    return
  }
  if (req.op === 'restore') { await restoreAddonRebase(job.id); return }
}

// ── 开始 ────────────────────────────────────────────────────────────────────────

const pkgOf = (a: AmadeusPlugin, runtimeBaseId: string, plugins: readonly AmadeusPlugin[]): string =>
  resolveAddonBases(a, plugins).find((x) => x.base?.id === runtimeBaseId)?.ext.id ?? runtimeBaseId

const hookOf = (a: AmadeusPlugin, h: AddonHookRecord, plugins: readonly AmadeusPlugin[]): AddonRebaseHook => ({
  kind: h.kind, base: pkgOf(a, h.baseId, plugins), target: h.target.name, ...(h.label && { stableId: h.label }), ...(h.target.selector ? { selector: h.target.selector } : {}), optional: !!h.optional,
})

/** 主窗挂接表里这个拓展的挂接(按包名;给主进程当基线的后备)。 */
export function installedHooks(a: AmadeusPlugin): AddonRebaseHook[] | AddonRebaseBaseline | null {
  const plugins = usePluginStore.getState().plugins
  if (a.deep) {
    const base = resolveAddonBases(a, plugins)[0]?.base
    const last = addonLastCheckup(a.id)
    if (!base || last.kind !== 'ok' || last.value.base !== base.id || last.value.addonVersion !== a.version) return null
    const saved = last.value.requiredHooks
    return saved && saved.digest === a.addonDigest ? saved : null
  }
  return addonHookStates(a.id).map((x) => hookOf(a, x.record, plugins))
}

export function rebaseSurface(base: AmadeusPlugin, replace: readonly string[] = []): { oldVersion: string | null; surface: AddonRebasePromptBase['surface'] } {
  const r = addonSurfaceRecord(base.id)
  if (r.kind !== 'ok') return { oldVersion: null, surface: null }
  const prev = [...r.value.versions].filter((v) => v.version !== base.version).sort((x, y) => y.seen - x.seen)[0]
  if (!prev) return { oldVersion: null, surface: null }
  const c = compareAddonSurface(base.id, prev.version, base.version, { dev: !!base.dev })
  if (!c.known) return { oldVersion: prev.version, surface: null }
  return { oldVersion: prev.version, surface: {
    commands: { added: c.commands.added, removed: c.commands.removed },
    views: { added: c.views.added, removed: c.views.removed },
    events: { added: c.events.added, removed: c.events.removed },
    ...(c.points && { points: c.points }),
    ...(replace.length && { replace: {
      added: c.commands.added.filter(id => replace.includes(id)),
      removed: c.commands.removed.filter(id => replace.includes(id)),
    } }),
  } }
}

function sampleLine(s: ReturnType<typeof addonStatus>['sample']): string | null {
  if (!s) return null
  if (s.kind === 'failed') return `failed: case "${s.run.case}" expected ${s.run.expected}, got ${s.run.got}`
  if (s.kind === 'passed') return `passed (${s.cases} cases)`
  if (s.kind === 'unrunnable') return `could not run (${s.reason}${s.detail ? `: ${s.detail}` : ''})`
  return s.kind
}

function randomFence(): string {
  const b = new Uint8Array(8)
  crypto.getRandomValues(b)
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
}

function modelId(): string | null {
  const s = useApp.getState()
  const activeSession = s.sessions.find((x) => x.id === s.activeId) ?? s.archivedSessions.find((x) => x.id === s.activeId) ?? null
  return activeChatModelId({ ...s, activeSession }) || null
}

/** 适配会话的起步配置:本机执行、工作目录 = 副本;审批档沿用用户的缺省,但**最多到「替我批准」**(auto-edit)——
 *  后台没人看着,full-auto / 自定义档会放过副本外的写(改到装着的那份、原插件、开发副本的源码),「换上」之前就动了。只读档更严,照旧。 */
export function addonRebaseSessionConfig(dc: Parameters<typeof stickyDefaults>[0], copyDir: string): ReturnType<typeof stickyDefaults> & { execMode: 'host'; cwd: string } {
  const sticky = stickyDefaults(dc, true)
  return { ...sticky, approvalMode: sticky.approvalMode === 'readonly' ? 'readonly' : 'auto-edit', execMode: 'host', cwd: copyDir }
}

async function startJob(addonId: string): Promise<void> {
  const b = rebaseBridge()
  if (!b) return
  if (addonRebaseActive(addonId)) return
  const plugins = usePluginStore.getState().plugins
  const a = plugins.find((p) => p.id === addonId)
  if (!a?.extends?.length) return
  const status = addonStatus(a)
  const reason = addonRebaseReason(a, status)
  if (!reason) return
  const bases = resolveAddonBases(a, plugins)
  if (bases.some((x) => !x.base)) { toast(translate('addonRebase.startFailed', { error: translate('addonRebase.err.baseMissing') }), true); return }
  const model = modelId()
  if (!model) { toast(translate('addonRebase.startFailed', { error: translate('addonRebase.err.noModel') }), true); return }
  const r = await b.start({
    addonId: a.id, packageId: a.packageId || a.id, name: a.name, version: a.version, source: a.dev ? 'dev' : 'installed', folder: a.dir,
    bases: bases.map((x) => ({ id: x.ext.id, version: x.base!.version })), reason,
  }).catch((e: unknown) => ({ ok: false, error: e instanceof Error ? e.message : String(e) })) as { ok: boolean; job?: unknown; error?: string }
  const job = r.ok ? normalizeRebaseJobs([r.job])[0] : undefined
  if (!job) { toast(translate('addonRebase.startFailed', { error: addonFailureText(r, 'rebase start') }), true); return }
  const all = [...status.mismatched.required, ...status.mismatched.optional]
  const prompt = buildAddonRebasePrompt({
    addon: { id: a.id, packageId: job.addon.packageId, name: a.name, version: a.version },
    copyDir: job.copyDir,
    bases: bases.map((x) => {
      const replaceCommands = x.ext.uses?.replace
      const s = rebaseSurface(x.base!, replaceCommands)
      const jb = job.bases.find((y) => y.id === x.ext.id)
      return { id: x.ext.id, name: x.base!.name, replaceCommands, entryHash: jb?.entryHash, oldVersion: s.oldVersion, newVersion: x.base!.version, dir: jb?.dir ?? '', surface: s.surface, changelog: changelogSection(jb?.changelog, x.base!.version, 4000) ?? null }
    }),
    reason, deep: !!a.deep,
    mismatched: all.map((h) => hookOf(a, h, plugins)),
    ...(status.dataChanges?.length ? { dataChanges: status.dataChanges } : {}),
    ...(a.samples ? { samples: { file: a.samples, lastResult: sampleLine(status.sample) } } : {}),
    fence: randomFence(),
  })
  try {
    const app = useApp.getState()
    const config = addonRebaseSessionConfig(app.desktopConfig, job.copyDir)
    const session = await createSession(homeTarget(), {
      title: translate('addonRebase.sessionTitle', { name: a.name }), model_id: model, projectless: true, agent_config: config,
    })
    bindSession(session.id, { kind: 'home' })
    // 加进会话列表、不切过去(同文档任务):用户手上的会话不动
    useApp.getState().adoptSession(session, { fresh: true })
    await b.report(job.id, { sessionId: session.id })
    seenRunning.add(job.id)
    const sent = await useApp.getState().send(prompt, [], undefined, undefined, undefined, session.id)
    if (!sent) await b.report(job.id, { phase: 'failed', failure: { code: 'send' } })
  } catch (e) {
    await b.report(job.id, { phase: 'failed', failure: { code: 'error', detail: e instanceof Error ? e.message : String(e) } })
  }
}

async function cancelJob(job: RebaseJobView): Promise<void> {
  const b = rebaseBridge()
  if (!b || !REBASE_ACTIVE.includes(job.phase)) return
  if (job.sessionId && useApp.getState().runningBySession[job.sessionId]) await useApp.getState().stop(job.sessionId, 'automatic').catch(() => false)
  try {
    await b.dismiss(job.id)
  } catch (e) {
    console.warn(`[amadeus] add-on rebase cancellation cleanup failed (${job.id}):`, e)
    toast(translate('addonRebase.cancelCleanupFailed', { discard: translate('addonRebase.card.discard') }), true)
  }
}

async function openJobSession(job: RebaseJobView): Promise<void> {
  if (!job.sessionId) return
  const { openSession } = await import('../../../sessionNav')
  openSession(job.sessionId)
}

// ── 盯会话 ──────────────────────────────────────────────────────────────────────

type Msg = { role: string; content: string; status?: string; error?: string; approvals?: { status: string; name: string }[] }
const lastAssistant = (msgs: readonly Msg[] | undefined): Msg | undefined => [...(msgs ?? [])].reverse().find((m) => m.role === 'assistant')
const pendingTool = (msgs: readonly Msg[] | undefined): string | undefined => lastAssistant(msgs)?.approvals?.find((x) => x.status === 'pending')?.name

/** 这个窗口订阅着的会话:状态一变就看一眼。 */
function watchLive(): void {
  const s = useApp.getState()
  for (const j of useAddonRebase.getState().jobs) {
    if (!j.sessionId || !REBASE_ACTIVE.includes(j.phase) || j.phase === 'verifying') continue
    const msgs = s.messagesBySession[j.sessionId] as Msg[] | undefined
    const running = !!s.runningBySession[j.sessionId]
    if (running) seenRunning.add(j.id)
    void step(j, msgs, running)
  }
}

async function step(j: RebaseJobView, msgs: readonly Msg[] | undefined, running: boolean, detached = false): Promise<void> {
  const b = rebaseBridge()
  if (!b) return
  // 重启前已经核过 / 在核:会话早结束了,直接重核(不算超时、不再看会话)
  if (j.reverify) {
    if (finishing.has(j.id)) return
    finishing.add(j.id)
    try { await verifyJob(j) } finally { finishing.delete(j.id) }
    return
  }
  if (Date.now() - j.createdAt > ADDON_REBASE_TIMEOUT_MS) {
    if (finishing.has(j.id)) return
    finishing.add(j.id)
    try {
      if (j.sessionId && useApp.getState().runningBySession[j.sessionId]) await useApp.getState().stop(j.sessionId, 'automatic').catch(() => false)
      await b.report(j.id, { phase: 'failed', failure: { code: 'timeout' } })
    } finally { finishing.delete(j.id) }
    return
  }
  const tool = pendingTool(msgs)
  if (tool && j.phase !== 'waiting-approval') { await b.report(j.id, { phase: 'waiting-approval', failure: { code: 'approval', detail: tool } }); return }
  if (!tool && j.phase === 'waiting-approval' && running) { await b.report(j.id, { phase: 'running' }); return }
  if (running) return
  const last = lastAssistant(msgs)
  if (!last || !last.status || last.status === 'streaming') {
    // 后台看过、引擎不在跑、也没有收尾的回答:被重启打断了
    if (detached && msgs) await b.report(j.id, { phase: 'interrupted' })
    return
  }
  if (finishing.has(j.id)) return
  finishing.add(j.id)
  try {
    if (last.status !== 'done') {
      // 这个窗口亲眼看着它跑的:停下 / 出错照实说;只在重启后看到的:算被打断
      if (!seenRunning.has(j.id) || detached) await b.report(j.id, { phase: 'interrupted' })
      else await b.report(j.id, { phase: 'failed', failure: last.status === 'error' ? { code: 'error', detail: (last.error || '').slice(0, 300) } : { code: 'stopped' } })
      return
    }
    const r = parseAddonRebaseResult(last.content || '')
    if (r?.outcome === 'cannot') { await b.report(j.id, { phase: 'failed', failure: { code: 'cannot', tangu: rebaseNoteText(r.text) } }); return }
    if (r?.text) await b.report(j.id, { failure: { code: 'note', tangu: rebaseNoteText(r.text) } })
    await verifyJob(j)
  } finally { finishing.delete(j.id) }
}

/** 卡上「Tangu：」那句(Result 行的说明):模型照对话的语言写,中文句子里常夹着英文 hook(12-11 走查)。中文的换成界面上的「挂接」,
 *  行内代码里的不动;没有汉字的(英文)原样。 */
export function rebaseNoteText(text: string): string {
  if (!/[\u3400-\u9fff]/.test(text)) return text
  const latin = (c: string | undefined): boolean => !!c && /[A-Za-z0-9]/.test(c)
  // 只换单独的词:`ctx.base.hooks`、`pre-hook` 这类没包反引号的标识符不动
  return text.split(/(`[^`]*`)/).map((seg, i) => (i % 2 ? seg : seg.replace(/(\s*)(?<![\w.\-/])hooks?(?![\w.\-/])(\s*)/gi, (_m, a: string, b: string, at: number, all: string) =>
    `${a && latin(all[at - 1]) ? ' ' : ''}挂接${b && latin(all[at + _m.length]) ? ' ' : ''}`))).join('')
}

async function verifyJob(j: RebaseJobView): Promise<void> {
  const b = rebaseBridge()
  const a = usePluginStore.getState().plugins.find((p) => p.id === j.addon.id)
  await b?.verify(j.id, a ? installedHooks(a) : null)
}

/** 不在这个窗口里订阅的会话(重启之后 / 引擎自动接着跑的):隔一阵问一次引擎。 */
async function pollDetached(): Promise<void> {
  const s = useApp.getState()
  for (const j of useAddonRebase.getState().jobs) {
    if (!REBASE_ACTIVE.includes(j.phase) || j.phase === 'verifying') continue
    if (j.reverify) { await step(j, undefined, false, true); continue }
    if (!j.sessionId) {
      // 建会话之前就断了(主窗关了 / 崩了):过了一分钟还没有会话 = 被打断
      if (Date.now() - j.createdAt > 60_000) await rebaseBridge()?.report(j.id, { phase: 'interrupted' })
      continue
    }
    if (s.runningBySession[j.sessionId]) continue
    try {
      const detail = await getSessionDetail(homeTarget(), j.sessionId)
      if (detail?.busy) { if (Date.now() - j.createdAt > ADDON_REBASE_TIMEOUT_MS) await step(j, undefined, false, true); continue }
      await useApp.getState().loadSessionHistory(j.sessionId)
      const fresh = useAddonRebase.getState().jobs.find((x) => x.id === j.id)
      if (!fresh || !REBASE_ACTIVE.includes(fresh.phase)) continue
      await step(fresh, useApp.getState().messagesBySession[j.sessionId] as Msg[] | undefined, !!useApp.getState().runningBySession[j.sessionId], !seenRunning.has(j.id))
    } catch { /* 引擎没连上:下一轮再问 */ }
  }
}

// ── 信 ──────────────────────────────────────────────────────────────────────────

/** 这个作业此刻该说哪一种结局(说过的不再说)。 */
export function rebaseNoticeKind(j: Pick<RebaseJobView, 'phase' | 'failure'>): string | null {
  switch (j.phase) {
    case 'waiting-approval': return 'approval'
    case 'ready': return 'ready'
    case 'failed': return 'failed'
    case 'interrupted': return 'interrupted'
    case 'void': return 'void'
    case 'restored': return j.failure?.code === 'post-check' ? 'restored' : null
    default: return null
  }
}

export interface RebaseNotice { title: string; body: string }

/** 信的标题和正文(卡另画;卡不在时正文自己也说得清)。 */
export function rebaseNotice(j: RebaseJobView, kind: string): RebaseNotice {
  const n = name(j)
  const c = j.verify?.changes
  if (kind === 'ready') {
    const lost = c?.lost.length ?? 0
    const demoted = c?.demoted.length ?? 0
    const title = lost ? translate('addonRebase.title.readyLost', { name: n, n: lost })
      : demoted ? translate('addonRebase.title.readyDemoted', { name: n, n: demoted })
        : c?.declarations.length ? translate('addonRebase.title.readyDeclared', { name: n, n: c.declarations.length })
          : translate('addonRebase.title.ready', { name: n })
    return { title, body: translate('addonRebase.body.ready') }
  }
  if (kind === 'approval') return { title: translate('addonRebase.title.approval', { name: n }), body: translate('addonRebase.body.approval', { tool: j.failure?.detail || '?' }) }
  if (kind === 'interrupted') return { title: translate('addonRebase.title.interrupted', { name: n }), body: translate('addonRebase.body.interrupted') }
  if (kind === 'void') return { title: translate('addonRebase.title.void', { name: n }), body: translate('addonRebase.body.void') }
  if (kind === 'restored') return { title: translate('addonRebase.title.restored', { name: n }), body: translate('addonRebase.body.restored') }
  return { title: translate('addonRebase.title.failed', { name: n }), body: rebaseFailureText(j) }
}

/** 没适配成的原因(卡面和正文同一句)。 */
export function rebaseFailureText(j: Pick<RebaseJobView, 'failure' | 'verify'>): string {
  const f = j.failure
  switch (f?.code) {
    case 'cannot': return translate('addonRebase.why.cannot')
    case 'checks': return Array.isArray(j.verify?.problems) && j.verify.problems.some(p => p?.key === 'required-baseline')
      ? translate('addonRebase.why.requiredBaseline') : translate('addonRebase.why.checks')
    case 'error': return translate('addonRebase.why.error')
    case 'stopped': return translate('addonRebase.why.stopped')
    case 'timeout': return translate('addonRebase.why.timeout', { min: Math.round(ADDON_REBASE_TIMEOUT_MS / 60_000) })
    case 'send': return translate('addonRebase.why.send')
    default: return translate('addonRebase.why.other')
  }
}

/** 结局信的回包等多久(G-ui 12,同第 1 期那封 / 汇总信的 #1242):过了就不在这一封上干等、接着发后面作业的;这一封不补发(引擎可能
 *  已经写进去了,只是回包晚到),晚到的回包照样记「说过 + 信的 id」,最后失败了才进退避。 */
let inboxTimeoutMs = ADDON_INBOX_TIMEOUT_MS

/** 结局 → 信(主窗):每个作业每种结局发一封;发不出去第一次弹一句,之后按 1 / 2 / 4 / 8 分钟再试,第 5 次还不成记成说过了(不带信的 id)。 */
export async function notifyAll(): Promise<void> {
  const b = rebaseBridge()
  if (!b) return
  for (const { id } of useAddonRebase.getState().jobs) {
    // A second poll may have already delivered this job while the previous letter was in flight.
    const j = useAddonRebase.getState().jobs.find((x) => x.id === id)
    if (!j) continue
    const kind = rebaseNoticeKind(j)
    if (!kind || j.noticed === kind || notifying.has(j.id)) continue
    const retry = postRetry.get(`${j.id}:${kind}`)
    if (retry && Date.now() < retry.next) continue
    notifying.add(j.id)
    if (!retry && (kind === 'failed' || kind === 'restored')) {
      console.warn('[amadeus] add-on rebase failed', j.id, j.failure, j.verify?.problems)
    }
    let msg: { title: string; body: string }
    try { msg = rebaseNotice(j, kind) } catch (e) { notifying.delete(j.id); throw e }
    const settled = async (r: { ok: boolean; id: string }): Promise<void> => {
      if (r.ok && r.id) {
        postRetry.delete(`${j.id}:${kind}`)
        await b.report(j.id, { noticed: kind, inbox: r.id })
        return
      }
      // 发不出去(引擎一时没连上 / 云端收件箱):第一次弹一句,之后按 1 / 2 / 4 / 8 分钟再试;试满了才记成说过了
      const n = (retry?.n ?? 0) + 1
      if (n === 1) {
        // Keep the fallback notice short even when the letter has more context.
        const body = kind === 'failed' && j.failure?.code === 'checks' ? translate('addonRebase.checkFailedToast')
          : kind === 'failed' || kind === 'restored' ? '' : msg.body
        toast(body ? `${msg.title} — ${body}` : msg.title, kind !== 'ready' && kind !== 'approval')
      }
      if (n >= POST_RETRY_MAX) { postRetry.delete(`${j.id}:${kind}`); await b.report(j.id, { noticed: kind }) }
      else postRetry.set(`${j.id}:${kind}`, { n, next: Date.now() + 60_000 * 2 ** (n - 1) })
    }
    // 在路上的这一封(notifying)不会再发;结果出来才放开
    const done = Promise.resolve()
      // job.json 里的作业 id 唯一对应这次拓展及版本，重启后同一结局沿用原键。
      .then(() => postInboxMessage(homeTarget(), { title: msg.title, body: msg.body, sender_id: SENDER, idempotencyKey: `addon.rebase.${j.id}.${kind}` }))
      .then((r) => r as { ok: boolean; id: string }, () => ({ ok: false, id: '' }))
      .then(settled)
      .catch((e) => console.warn('[amadeus] add-on rebase letter: recording the result failed', e))
      .finally(() => notifying.delete(j.id))
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<'late'>((r) => { timer = setTimeout(() => r('late'), inboxTimeoutMs) })
    const first = await Promise.race([done.then(() => 'done' as const), late])
    clearTimeout(timer)
    if (first === 'late') console.warn(`[amadeus] add-on rebase letter got no answer within ${inboxTimeoutMs / 1000} s; still waiting for it (not sent again)`)
  }
}

// ── 卡上的动作 ──────────────────────────────────────────────────────────────────

const pluginOf = (id: string): AmadeusPlugin | undefined => usePluginStore.getState().plugins.find((p) => p.id === id)

/** 重载这一个(主窗强制重读代码),再广播给别的窗口。重载失败 = false(换上后的再体检据此判没过:旧的那份可能还在跑)。 */
async function reloadAddon(id: string, restored = false): Promise<boolean> {
  let ok = true
  // 换之前 / 之后带没带引擎那一半(装载器报的 addonEngineHalf;只在「拓展的工具和技能」开着时有):带过的,换完让引擎重扫再点名
  const engineBefore = !!pluginOf(id)?.addonEngineHalf
  await usePluginStore.getState().reloadOne(id, { force: true, strict: true }).catch((e) => { ok = false; console.warn(`[amadeus] add-on ${id} reload after rebase failed`, e) })
  const addonEngine = engineBefore || !!pluginOf(id)?.addonEngineHalf
  const { announceExtensionsChanged } = await import('../../../amadeusPlugins')
  const holds = restored ? pendingRestoreHolds(id) : []
  if (addonEngine) announceExtensionsChanged('amadeus-plugin', [id], holds.length ? holds : undefined, { addonEngine })
  else if (holds.length) announceExtensionsChanged('amadeus-plugin', [id], holds)
  else announceExtensionsChanged('amadeus-plugin', [id])
  // 第 5 期第 6 步:换上 / 换回之后引擎热扫(热换不了的引擎回报「要重启」,设置页那一行写「重启后生效」)。
  // 这个窗口就是主窗时广播回不到自己,这里直接排;不是主窗时 addonEngineReinstalled 什么都不做,由主窗收到广播后排
  if (addonEngine) void import('./engineHalf').then((m) => m.addonEngineReinstalled())
  return ok
}

/** 换上后的再体检读的几样(单测换成假的)。 */
export interface PostCheckIo {
  plugin: (id: string) => AmadeusPlugin | undefined
  status: (a: AmadeusPlugin) => Pick<ReturnType<typeof addonStatus>, 'state' | 'setupError' | 'mismatched'>
  /** 拓展自己和它叠着的原插件里,开着、这一趟 setup 还没落定的那几个(id)。 */
  unsettled: (a: AmadeusPlugin) => string[]
  /** 这个插件此刻挂着的 setup 报错(lastSetupError;没有 = undefined)。R3 P1-8:这一趟等过的原插件 setup 失败了 → 没过。不给 = 不看。 */
  setupError?: (id: string) => string | undefined
  sleep: (ms: number) => Promise<void>
  now: () => number
}
/** 拓展自己和它叠着的原插件里,开着(activeIds)、这一趟 setup 还没落定的那几个。没开着的不算:原插件关着 / 只开着一边时拓展本来就起不来,
 *  算进来只会干等到超时再被换回。 */
export function addonSetupUnsettled(a: AmadeusPlugin, s: Pick<ReturnType<typeof usePluginStore.getState>, 'plugins' | 'activeIds'> = usePluginStore.getState(), settled: (id: string) => boolean = pluginSetupSettled): string[] {
  // 拓展自己没开(关着 / 只跑原版 / 原插件关着):这一趟它不起,不等原插件(评审 12-11)
  if (!s.activeIds.includes(a.id)) return []
  const ids = [a.id, ...resolveAddonBases(a, s.plugins).flatMap((x) => (x.base ? [x.base.id] : []))]
  return ids.filter((id) => s.activeIds.includes(id) && !settled(id))
}
const postCheckIo: PostCheckIo = {
  plugin: (id) => pluginOf(id),
  status: (a) => addonStatus(a),
  unsettled: (a) => addonSetupUnsettled(a),
  setupError: (id) => usePluginStore.getState().lastSetupError[id] || undefined,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => Date.now(),
}

/** 换上后的再体检:状态落定(不在核对样例、连续两次一样)后,必需的挂接有没对上的、加载失败、熔断、样例没过、被闸挡 → 没过。
 *  「还没出现」「等它登记」不算没过(视图在沙箱里打开核过)。
 *  判「过」还要拓展自己和它叠着的原插件这一趟 setup 都落定了(第 2 期第 7 步,12-11):原插件的 async setup 还在跑时它的命令还没登记,
 *  状态是「等它登记」(waiting),连着两次一样也只是还在等,原来会先判「过」、等命令真登记上来才发现没对上。没过的那几种不等落定,当场判;
 *  原插件 setup 失败会连拓展一起停掉、不再算开着,不会干等到超时。
 *  这一趟等过的原插件(看见过它没落定)setup 失败了 → 没过(R3 P1-8):拓展这时跟着停成 base-off、自己没有报错、也不再算没落定,
 *  原来会一路判过、留下副本。用户自己关掉原插件(没有报错)、之前就挂着报错的原插件(这一趟没等过它)照旧按 base-off 判。 */
export async function postCheckAddon(addonId: string, io: PostCheckIo = postCheckIo): Promise<{ pass: boolean; detail: string }> {
  const until = io.now() + POST_CHECK_MAX_MS
  let prev = ''
  let stable = 0
  let waitingOn: string[] = []
  /** 这一趟看见过没落定的原插件(拓展自己的报错走 status 的 setupError)。 */
  const awaited = new Set<string>()
  const noteAwaited = (): void => {
    const a = io.plugin(addonId)
    if (a) for (const id of io.unsettled(a)) if (id !== addonId) awaited.add(id)
  }
  const baseFailed = (): { pass: false; detail: string } | null => {
    for (const id of awaited) {
      const error = io.setupError?.(id)
      if (error) return { pass: false, detail: translate('addonRebase.post.baseSetup', { name: io.plugin(id)?.name || id, error: error.slice(0, 200) }) }
    }
    return null
  }
  noteAwaited() // 重载完的头一眼(sleep 之前就失败的也算这一趟)
  await io.sleep(1500)
  while (io.now() < until) {
    const a = io.plugin(addonId)
    if (!a) return { pass: false, detail: translate('addonRebase.post.gone') }
    noteAwaited()
    const failed = baseFailed()
    if (failed) return failed
    const s = io.status(a)
    waitingOn = [] // 只记最后一次判到「就差落定」时还在等谁;之后状态又变了,超时原因就不是它们(评审 12-11)
    if (s.state !== 'sample-checking') {
      stable = s.state === prev ? stable + 1 : 0
      prev = s.state
      if (stable >= 2) {
        if (s.setupError) return { pass: false, detail: translate('addonRebase.post.setup', { error: s.setupError.slice(0, 200) }) }
        if (['failed', 'faulted', 'blocked', 'unreadable', 'sample-failed', 'mismatch', 'data-changed'].includes(s.state)) return { pass: false, detail: translate('addonRebase.post.state', { state: s.state }) }
        if (s.mismatched.required.length) return { pass: false, detail: translate('addonRebase.post.required', { n: s.mismatched.required.length }) }
        waitingOn = io.unsettled(a)
        if (!waitingOn.length) return { pass: true, detail: s.state }
      }
    }
    await io.sleep(500)
  }
  if (waitingOn.length) {
    const names = waitingOn.map((id) => { const p = io.plugin(id); return p?.name || id }).join(', ')
    return { pass: false, detail: translate('addonRebase.post.unsettled', { names }) }
  }
  return { pass: false, detail: translate('addonRebase.post.timeout') }
}

// A copy can read a data point in setup. Install its verified declarations before any
// window reloads, while the previous records are still held by the swap transaction.
function adoptVerifiedPoints(a: AmadeusPlugin, job: RebaseJobView, saved?: Record<string, string | null>): boolean {
  if (!addonPointsEnabled()) return true
  const verified = job.verify
  const hooks = verified?.check?.hooks.filter(h => h.kind === 'point' && h.status === 'ok')
  if (!hooks?.length) return true
  if (!saved || job.addon.id !== a.id || !verified?.pass || !isAddonDigest(verified.copyDigest)
    || !isAddonDigest(job.installedDigest) || a.addonDigest !== job.installedDigest) return false
  for (const { ext, base } of resolveAddonBases(a, usePluginStore.getState().plugins)) {
    const names = new Set(hooks.filter(h => h.base === ext.id).map(h => h.target))
    if (!names.size) continue
    if (!base || base.manifestUnreadable || base.extensionPointProblems?.length) return false
    if (base.dev || (a.dev && a.shadowsInstalled)) continue
    const key = addonPairKey(a, base.id)
    const rawKey = ADDON_CHECKED_PREFIX + key
    if (!(rawKey in saved) || getRaw(rawKey) !== saved[rawKey]) return false
    const last = addonLastCheckup(key)
    if (last.kind === 'unknown') return false
    const points = base.extensionPoints?.filter(p => names.has(p.name))
    if ((points?.length ?? 0) > ADDON_SURFACE_NAME_CAP) return false
    const write = noteAddonCheckup(key, {
      base: base.id, baseVersion: base.version, addonVersion: a.version,
      state: last.kind === 'ok' ? last.value.state : 'waiting', points, pointDigest: verified.copyDigest,
    })
    if (write.result !== 'wrote' && write.result !== 'same') return false
  }
  return true
}

/** 「换上」:主进程再核一遍、留底、原子替换;这里改本机记录、重载、再体检,没过自动换回。 */
export async function swapAddonRebase(jobId: string): Promise<{ ok: boolean; code?: string; error?: string; cause?: string }> {
  const b = rebaseBridge()
  const job = useAddonRebase.getState().jobs.find((j) => j.id === jobId)
  if (!b || !job || swapping.has(jobId)) return { ok: false, code: 'busy' }
  const a = pluginOf(job.addon.id)
  if (!a) return { ok: false, code: 'missing', error: translate('addonRebase.err.notInstalled') }
  let done: () => void = () => {}
  swapping.set(jobId, new Promise<void>((r) => { done = r }))
  let swapped = false
  /** 换上后没过、换回去了,本机记录也都写回了:收尾时告诉别的窗口(它们手上换上前那一代放开钉子,G-ui ⑪b)。 */
  let restored = false
  try {
    const snap = snapshotAddonRebaseRecords(a)
    // 各窗口按 setup 认出并暂停旧运行代。副本首次 setup 前先更新稳定位置基线，其他记录等重载成功后再改。
    beginAddonRebaseSwap(a)
    const r = await b.swap(jobId, snap ?? null) as { ok: boolean; code?: string; error?: string; job?: RebaseJobView }
    if (!r.ok) return r
    swapped = true
    if (addonPointsEnabled() || a.deep) retireAddonCheckup(a)
    const installed = r.job ?? job
    const prepared = adoptVerifiedPoints(a, installed, snap)
    const reloaded = prepared && await reloadAddon(a.id) && (!addonPointsEnabled() || !installed.verify?.copyDigest
      || pluginOf(a.id)?.addonDigest === installed.verify.copyDigest)
    if (reloaded) {
      applyAddonRebaseSwap(pluginOf(a.id) ?? a, {
        samples: job.verify?.samples.result === 'passed' ? { result: 'passed', cases: job.verify.samples.cases ?? 0 } : undefined,
        confirmData: job.reason === 'data-changed',
      })
    }
    const check = reloaded ? await postCheckAddon(a.id) : { pass: false, detail: translate('addonRebase.post.reload') }
    if (!check.pass) {
      const back = await b.restore(jobId, 'post-check', check.detail) as { ok: boolean; code?: string; error?: string; records?: Record<string, string | null> | null }
      const now = pluginOf(a.id) ?? a
      if (back.ok) {
        if (addonPointsEnabled() || now.deep) retireAddonCheckup(now)
        restored = restoreAddonRebaseRecords(now, back.records ?? snap ?? {})
        await reloadAddon(a.id)
      } else {
        toast(translate('addonRebase.restoreFailed', { name: name(job), error: addonFailureText(back, 'restore after the post-swap check') }), true)
      }
      await refreshAddonRebaseSwapped()
      // 换回去了:卡自己写「换上后没过」和原因,不再报错;没换回去才报
      // cause = 换回那一步的机器码(卡上按它说人话,G-ui ⑦)
      return back.ok ? { ok: false, code: 'post-check' } : { ok: false, code: 'restore-failed', error: back.error || '?', ...(back.code ? { cause: back.code } : {}) }
    }
    await refreshAddonRebaseSwapped()
    return { ok: true }
  } finally { endAddonRebaseSwap(a.id, !swapped, restored); swapping.delete(jobId); done() }
}

/** 「退回适配前」:当前那份还是换上的副本时换回留的底,记录写回换上前的原文。 */
export async function restoreAddonRebase(jobId: string): Promise<boolean> {
  const b = rebaseBridge()
  const job = useAddonRebase.getState().jobs.find((j) => j.id === jobId)
  if (!b || !job) return false
  const inflight = swapping.get(jobId)
  if (inflight) await inflight.catch(() => {})
  const undoReinstall = job.origin === 'store-reinstall'
  const before = undoReinstall ? pluginOf(job.addon.id) : undefined
  let snapshot: { since: Record<string, string | null>; enableIntent: string | null | undefined } | undefined
  if (before) {
    try {
      snapshot = await withAddonRecordWrite(before.id, () => {
        const since = snapshotAddonRebaseRecords(before)
        if (!since) return undefined
        const enableIntent = addonEnableIntent(before.id)
        if (enableIntent === undefined) delete since[ADDON_HOLD_PREFIX + before.id]
        return { since, enableIntent }
      })
    } catch (error) { console.warn('[amadeus] could not read add-on records before Undo reinstall', error) }
  }
  const r = await b.restore(jobId, 'user') as { ok: boolean; code?: string; error?: string; records?: Record<string, string | null> | null }
  // 等的那一趟已经因为再体检没过换回去了:用户要的结果已经在了,不报错
  if (!r.ok && inflight && r.code === 'not-swapped' && (r as { job?: { phase?: string } }).job?.phase === 'restored') { await refreshAddonRebaseSwapped(); return true }
  if (!r.ok) { toast(translate('addonRebase.restoreFailed', { name: name(job), error: addonFailureText(r, 'restore') }), true); return false }
  const a = pluginOf(job.addon.id)
  // 退回重装前期间别的窗口可能重新启用了拓展。读不到起始记录时，保留当前选择。
  const records = r.records
  if (a && (addonPointsEnabled() || a.deep)) retireAddonCheckup(a)
  if (a && records) {
    if (!undoReinstall) restoreAddonRebaseRecords(a, records)
    else if (snapshot) {
      const observed = { ...snapshot, deferReconcile: true }
      try {
        await withAddonRecordWrite(a.id, () => restoreAddonRebaseRecords(a, records, observed))
        reconcileAddonRestore()
      }
      catch (error) { console.warn('[amadeus] could not restore add-on records', error) }
    }
  }
  if (a) {
    await checkRestoredAbsorbs(a, () => usePluginStore.getState().plugins)
    await reloadAddon(a.id, true)
  }
  await refreshAddonRebaseSwapped()
  return true
}

export async function dismissAddonRebase(jobId: string): Promise<void> {
  await rebaseBridge()?.dismiss(jobId)
}

/** 「重新适配」「重新来」:旧的丢掉(没换上的),再开一个。 */
export async function retryAddonRebase(jobId: string): Promise<void> {
  const job = useAddonRebase.getState().jobs.find((j) => j.id === jobId)
  if (!job) return
  if (job.phase !== 'swapped') await rebaseBridge()?.dismiss(jobId)
  await startJob(job.addon.id)
}

export async function openAddonRebaseSession(jobId: string): Promise<void> {
  const job = useAddonRebase.getState().jobs.find((j) => j.id === jobId)
  if (job) await openJobSession(job)
}

export type RebaseDiffFile = { path: string; status: 'added' | 'removed' | 'changed'; before?: string; after?: string; binary?: boolean }
export async function addonRebaseDiff(jobId: string): Promise<RebaseDiffFile[] | { error: string }> {
  const r = await rebaseBridge()?.diff(jobId).catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }))
  if (!r || typeof r !== 'object') return { error: 'unavailable' }
  if ('error' in (r as object)) return { error: String((r as { error: unknown }).error) }
  const files = (r as { files?: unknown }).files
  return Array.isArray(files) ? files as RebaseDiffFile[] : { error: 'unavailable' }
}

// ── 卡 ──────────────────────────────────────────────────────────────────────────

function mountCard(el: HTMLElement, msg: { id: string }): () => void {
  let root: Root | null = null
  let dead = false
  // 根挂在自己建的一层上:收件箱卸卡时先 el.replaceChildren() 再轮到这里,同步 unmount 又正赶上宿主那棵树在提交 ——
  // React 会把卸载推后,推后时节点已被摘走 → removeChild 抛 NotFoundError。挂自己那层 + 推到下一拍卸,两头都不碰。
  const host = document.createElement('div')
  el.appendChild(host)
  void import('../../../components/AddonRebaseCard').then((m) => {
    if (dead) return
    root = createRoot(host)
    // 单独的 React 根:没有 HostLocaleProvider 就落到中文缺省(英文界面里卡上全是中文)
    root.render(createElement(HostLocaleProvider, null, createElement(m.AddonRebaseCard, { msgId: msg.id })))
  }).catch((e) => console.error('[amadeus] add-on rebase card failed to load', e))
  return () => {
    dead = true
    const r = root
    root = null
    if (r) setTimeout(() => r.unmount(), 0)
  }
}

/** 只给测试用。 */
export function resetAddonRebaseForTest(opts?: { inboxTimeoutMs?: number }): void {
  inboxTimeoutMs = opts?.inboxTimeoutMs ?? ADDON_INBOX_TIMEOUT_MS
  started = false
  seenRunning.clear(); finishing.clear(); notifying.clear(); swapping.clear(); postRetry.clear()
  if (pollTimer) clearInterval(pollTimer)
  pollTimer = null
}
