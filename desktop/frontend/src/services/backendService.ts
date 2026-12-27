import { AUTOMATION_COMPOSE_TIMEOUT_MS } from '../../../../tangu-agent/src/contracts/automationMessage'
import type { TableUndoResult } from '../../../../tangu-agent/src/contracts/tableChange'
/**
 * M3 数据 API 薄封装(sessions/models/memory/skills/tools/workspace)。
 * 统一 Bearer + JSON 错误,错误信息抛 Error(detail)。
 */
import type {
  AgentConfig, AgentScheduleEntry, AgentScheduleEntryUpsert, AgentScheduleInfo, AgentsMeta, AutomationActionCatalogItem, AutomationExecutionInfo, AutomationRunInfo, AutomationSessionInfo, ChannelKind, FailedRunRecord, UIStateSeenRecord, MessageMakeRecord, HistorianActivityItem, MessageRecord, ModelsResponse, ProviderQuota, MuseAutomationSuggestion, MuseLibraryEntry, MuseStarter, MuseRoundInfo, MuseRuntimeRound, MuseSpaceView, MusePlacementOp, MuseStatusInfo, MuseTodo, MuseTriggerInfo, MuseTriggerUpsert, PendingApprovalInfo, PluginTemplateDraftResult, MarketAutomationDraftResult, AutomationExportResult, PluginTemplateList, PluginTemplateOpResult, TriggerSourceInfo,
  BuiltinUpdate, GitIdentity, GitSettings, GitSummary, NormalAgentDef, ProjectContext, ProjectRepoInfo, ProjectMemoryView, ProjectMemoryOrganizeOutcome, ProjectSettings, ProjectSkillInfo, SessionRecord, SkillInfo, SkillCatalogEntry, SpecialAgentsConfig, StandInInfo,
  ToolsResponse, WorkspaceFileMeta, TeamDef } from '../types'
import { authFetch } from './http'
import { memberEngineRefuses, memberRefusal } from './engine/memberRoutes'

export { memberEngineRefuses }
import { fetchOpts, type EngineTarget } from './engine/targets'
import { targetCaps, type TargetCaps } from './engine/targetCaps'
import { classify, noteReachable, noteVerdict } from './engine/health'
import './engine/messages'
import { AGENT_APP_ID, unitFailureMessage } from './agentRunService'
import { currentPlatform, usesClientInbox } from './platform'
import { readInboxChannel, type InboxChannel } from './inboxChannel'
import { localInbox, localizeInboxMessage } from './localInbox' // Web/mobile 的云端来信走客户端收件箱
import { registerMessages, translate } from '../i18n'
import { LOCAL_ONLY_CODE, localOnlyMessage, remoteRefusalMessage } from './localOnly'
import { noteApprovalCap } from './delegatedAdmin'
import { saveResponseAs } from './nativeDownload'
import type { CardMarkRecord, MuseCardInfo, RelinkInfo, RelinkResult } from '../../../../tangu-agent/src/contracts/clientTypes'
import type { VideoModel, VideoParams, VideoQuote, VideoTicket, VideoTicketList } from '../../../../tangu-agent/src/contracts/videoTickets'
import type { Storyboard, StoryboardChange } from '../../../../tangu-agent/src/contracts/storyboard'
import type { SessionPictureBatch } from '../../../../tangu-agent/src/contracts/sessionPictures'
import { countTelemetry } from '../telemetrySend'
import { REALTIME_BEARER_PROTOCOL } from '../../../shared/voiceInputStream' // 引擎握手认的子协议名,和听写共用一份

registerMessages({
  'backendsvc.downloadFailed': { zh: '下载失败 ({status})', en: 'Download failed ({status})' },
})

/** P1-K6:基址与鉴权头都归目标(头与改造前的 `headers(cfg.token)` 同形同序)。S3 起所有服务函数只收解析层给的
 *  EngineTarget(homeTarget / targetForSession / focusTarget / connectionTarget),本文件不读 cfg(棘轮 R1 + 品牌类型钉住)。 */
type RequestOptions = { timeoutMs?: number; onUploadProgress?: (sent: number, total: number) => void }

export async function request<T>(t: EngineTarget, path: string, init?: RequestInit, opts?: RequestOptions): Promise<T> {
  return (await requestResponse(t, path, init, opts)).json() as Promise<T>
}

async function requestResponse(t: EngineTarget, path: string, init?: RequestInit, opts?: RequestOptions, etag?: string): Promise<Response> {
  // home 目标的第三参与改造前逐字一致(opts 原样,可能是 undefined);非 home 恒带 target(401 分流,K6 §3.5)。
  // onUploadProgress(上传进度)两边都带上:authFetch 见到它改走 XHR。
  if (memberEngineRefuses(t, path, init)) throw Object.assign(new Error(localOnlyMessage()), { status: 403, code: LOCAL_ONLY_CODE })
  const o = t.key === 'home' ? opts : fetchOpts(t, opts?.timeoutMs)
  const url = `${t.base}${path}`
  const headers = await t.headers(true)
  const r = await authFetch(url, { ...init, headers: etag ? { ...headers, 'If-None-Match': etag } : headers },
    opts?.onUploadProgress && t.key !== 'home' ? { ...o, onUploadProgress: opts.onUploadProgress } : o)
  if (!r.ok && !(etag && r.status === 304)) {
    let detail = `HTTP ${r.status}`
    let code: string | undefined
    let info: string | undefined
    let j: any = null
    try {
      j = await r.json()
      detail = j?.detail || detail
      if (typeof j?.error === 'string') code = j.error // 机器可读错误码(如 claim_requirements_unmet),调用方据此本地化
      // 设备页打到远端不许用的路由(unitWeb 403 LOCAL_ONLY)、或引擎拒了远端请求(400 REMOTE_CWD_FORBIDDEN /
      // REMOTE_ARGS_OVERRIDE_FORBIDDEN)→ 换成本地化提示,而不是把英文 detail 原样上屏(见 services/localOnly.ts)
      const refusal = remoteRefusalMessage(j?.code, j) // P1-KF:REMOTE_CALLER_UNCONFIRMED 按 reason / state 分句
      if (refusal) { detail = refusal; code = j.code }
      if (typeof j?.info === 'string') info = j.info // 与错误码配套的原文(如 git 的 stderr),调用方按需展示
    } catch { /* keep */ }
    // P1-K6 S2:经 hub 打「我的电脑」的失败(离线 / 引擎没起 / 设备被移除 / 调用方身份 / 413)→ 人话 + 记健康表
    if (t.via === 'unit') {
      const hubCode = typeof j?.code === 'string' ? j.code : undefined
      const v = classify(r.status, j)
      // 执行设备的拒绝码(K4 REMOTE_SESSIONS_OFF / REMOTE_CALLER_UNCONFIRMED 只拒 session 层;K2 REMOTE_LOCKED 只拒非 GET)
      // 是**这一条请求**的事,读照常放行(K4 文案本身就说「可以查看、回答审批和停止任务」)—— 与 local-only / 413 同理
      // 不写健康表;写成整台 refused 会让轮询停摆、提示条卡住,那台点了「允许」/ 解锁之后也没人把它清掉。
      if (v !== 'refused') noteVerdict(t.key, v, hubCode ? { code: hubCode } : {})
      const msg = unitFailureMessage(t, v, hubCode, j)
      if (msg && v !== 'fatal' && v !== 'local-only') { detail = msg; if (hubCode) code = hubCode }
    }
    throw Object.assign(new Error(detail), { status: r.status }, code ? { code } : {}, info ? { info } : {}, j?.storyboard ? { storyboard: j.storyboard } : {})
  }
  if (t.via === 'unit') noteReachable(t.key) // 2xx:这台此刻是通的(离线类不必干等探针,见 health.noteReachable)
  return r
}

/** 头像 / 项目图标这类 blob 的 GET。home 与改造前逐字一致(两参);非 home 带目标键,让 401 拦截器知道是哪台拒的
 *  (§3.5 的 401 单一路径 —— 漏了第三参,unit 的 401 会被当成 home 的走本机过期流程)。 */
async function blobFetch(t: EngineTarget, url: string): Promise<Response> {
  if (url.startsWith(t.base) && memberEngineRefuses(t, url.slice(t.base.length))) return memberRefusal()
  const init = { headers: await t.headers(true) }
  const o = fetchOpts(t)
  return o ? authFetch(url, init, o) : authFetch(url, init)
}

// ── P1-K6:会话类(§3.3)由调用方传会话所在的目标(targetForSession(sid),S3 codemod 改好的调用点)──
/** 会话类里远端 deny-remote 的五个(硬删 / 回退 / 检查点恢复 / 整对象 PUT 配置 / 工作区删除):目标没有这项能力 →
 *  **不发请求**,直接给与 unitWeb 403 LOCAL_ONLY 同一句本地化提示(K6 §3.3「服务层预判」)。异步抛:调用方的 .catch 接得住。 */
async function requestCap<T>(t: EngineTarget, cap: keyof TargetCaps, path: string, init?: RequestInit): Promise<T> {
  if (!targetCaps(t)[cap]) throw Object.assign(new Error(localOnlyMessage()), { status: 403, code: LOCAL_ONLY_CODE })
  return request<T>(t, path, init)
}

// ── 记忆同步(本地 ↔ Forsion Brain)──
export interface SyncRunResult {
  ok: boolean
  /** 镜像的 agent 数(cloudSync 开的)+ 文件级推/拉/删/跳过计数(每-agent 云文件镜像)。 */
  agents?: number
  pushed?: number
  pulled?: number
  deleted?: number
  skipped?: number
  /** 这一轮新出的冲突副本数(老引擎不给) */
  conflicts?: number
  /** 旧全局 xyra 记忆/日志(AI Studio 网页共享)。 */
  memory: 'pushed' | 'pulled' | 'in-sync' | 'skipped'
  logs: Array<{ date: string; pushed: number; pulled: number }>
  error?: string
  /** 本机同步记录读不懂、这一轮整个跳过的槽(引擎 #1105):'USER.md' / 'human/' / 'human/Settings/' / 'human/.legacy-mirror.json' / 'agents/<slug>/'。没有就不带。 */
  unreadable?: string[]
}
export interface SyncStatusResult {
  available: boolean
  running: boolean
  lastAt: number | null
  lastResult: SyncRunResult | null
}
/** 触发一次「立即同步」(后端在本地 store ↔ 云端 Brain 间推/拉)。 */
export const syncNow = (t: EngineTarget) =>
  request<SyncRunResult>(t, '/agent/sync', { method: 'POST' })
export const getSyncStatus = (t: EngineTarget) =>
  request<SyncStatusResult>(t, '/agent/sync/status')

// ── 百炼音色管理(声音复刻/声音设计;后端代理免 CORS,key 只在请求中过境)──
export type TtsVoiceKind = 'clone' | 'design' | 'cosy' // clone=qwen复刻 design=qwen设计 cosy=voice-enrollment 复刻(CosyVoice / Qwen-Audio-TTS)
export interface TtsVoiceInfo { voice: string; kind: TtsVoiceKind; targetModel?: string }
export const listTtsVoices = (t: EngineTarget, body: { baseUrl: string; apiKey: string }) =>
  request<{ voices: TtsVoiceInfo[] }>(t, '/agent/tts/voices/list', { method: 'POST', body: JSON.stringify(body) }).then((r) => r.voices)
// 复刻:targetModel 决定走哪个复刻服务(引擎 routes/tts.ts cloneService);audioData=data URI,本地录音各家都收。engine 是旧写法,新代码不用传。
// text / language:样本是照着文案念的时候带上(只对 qwen-voice-enrollment 那一类有用);对不上时百炼退回不用文案的方式,回 fallbackReason。
export const cloneTtsVoice = (t: EngineTarget, body: { baseUrl: string; apiKey: string; name: string; engine?: 'qwen' | 'cosy'; audioData?: string; audioUrl?: string; targetModel?: string; text?: string; language?: string }) =>
  request<{ voice: string; targetModel: string; fallbackReason?: string }>(t, '/agent/tts/voices/clone', { method: 'POST', body: JSON.stringify(body) })
export const designTtsVoice = (t: EngineTarget, body: { baseUrl: string; apiKey: string; name: string; voicePrompt: string; previewText?: string; targetModel?: string }) =>
  request<{ voice: string; targetModel: string; previewAudio?: { data: string; sampleRate: number; format: string } }>(t, '/agent/tts/voices/design', { method: 'POST', body: JSON.stringify(body) })
export const deleteTtsVoice = (t: EngineTarget, body: { baseUrl: string; apiKey: string; voice: string; kind: TtsVoiceKind }) =>
  request<{ ok: boolean }>(t, '/agent/tts/voices/delete', { method: 'POST', body: JSON.stringify(body) })
/** Forsion 账号代管的通话音色(云端复刻):key 住云端,按用户隔离。modelId = 云端通话模型的 id。 */
export interface CloudVoice { id: string; voice: string; name: string; modelId: string; hasSample: boolean }
export const listCloudVoices = (t: EngineTarget) =>
  request<{ voices: CloudVoice[]; limit: number }>(t, '/agent/tts/cloud-voices/list', { method: 'POST', body: '{}' })
export const cloneCloudVoice = (t: EngineTarget, body: { modelId: string; name: string; audioData: string; text?: string; language?: string }) =>
  request<CloudVoice>(t, '/agent/tts/cloud-voices/clone', { method: 'POST', body: JSON.stringify(body) })
export const deleteCloudVoice = (t: EngineTarget, id: string) =>
  request<{ ok: boolean }>(t, '/agent/tts/cloud-voices/delete', { method: 'POST', body: JSON.stringify({ id }) })
export const cloudVoiceSample = (t: EngineTarget, id: string) =>
  request<{ data: string; mime: string }>(t, '/agent/tts/cloud-voices/sample', { method: 'POST', body: JSON.stringify({ id }) })
/**
 * 实时语音通话的 WebSocket(引擎 ws /agent/realtime)。浏览器的 WebSocket 设不了 Authorization 头,令牌有两种带法:
 *   - 本机引擎(桌面):放 query —— 只在回环上走;
 *   - 云网关(手机 / 网页版,连的是 Forsion 服务端的同名端点):放子协议 —— 这是登录令牌,不进 URL、不落进反代的访问日志。
 * 基址可能是相对的(同源部署),按当前页面解析成绝对地址再换协议。
 */
export async function realtimeSocket(t: EngineTarget): Promise<{ url: string; protocols?: string[] }> {
  const token = ((await t.headers()).Authorization || '').replace(/^Bearer\s+/i, '')
  const u = new URL(`${t.base}/agent/realtime`, location.href)
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:'
  if (t.via === 'cloud') return { url: u.href, protocols: [REALTIME_BEARER_PROTOCOL, token] }
  if (token) u.searchParams.set('token', token) // 设备页没有本页令牌时不带(凭据走壳注入 / Cookie)
  return { url: u.href }
}

/** 语音合成(POST /agent/tts → 音频字节;home 类:朗读 / 语音条 / 设置页试听)。以前 ttsService 自拼 URL(K6 §3.3「直连三处」之一),
 *  现在基址与鉴权头归目标。非 2xx 抛引擎的 detail(与改造前同一句)。 */
export async function synthesizeTts(
  t: EngineTarget,
  body: { text: string; model: string; voice?: string; speed?: number },
  signal?: AbortSignal,
): Promise<Blob> {
  const init: RequestInit = { method: 'POST', headers: await t.headers(true), ...(signal ? { signal } : {}), body: JSON.stringify(body) }
  const o = fetchOpts(t)
  const r = await (o ? authFetch(`${t.base}/agent/tts`, init, o) : authFetch(`${t.base}/agent/tts`, init))
  if (!r.ok) {
    let detail = `HTTP ${r.status}`
    try { detail = (await r.json())?.detail || detail } catch { /* keep */ }
    throw new Error(detail)
  }
  return r.blob()
}

// ── 会话 ──
// list/create 与 run 同源显式带 app_id:此前不带,云端落 worker 基线(ai-studio)→ 会话归属
// 与 run/用量(tangu)分叉。存量误标行由引擎 runMigration 按 run 证据归位(db/migrate.ts)。
export const listSessions = (t: EngineTarget, archived = false) =>
  request<{ sessions: SessionRecord[] }>(t, `/agent/sessions?archived=${archived}&app_id=${encodeURIComponent(AGENT_APP_ID)}`).then((r) => r.sessions)

export const resolveLocalUsageChats = (target: EngineTarget, keys: readonly string[]) =>
  request<{ sessions: Array<Pick<SessionRecord, 'id' | 'title' | 'project_path' | 'project_name' | 'projectless'> & { key: string }> }>(
    target, '/agent/sessions/usage-matches', {
      method: 'POST', body: JSON.stringify({ app_id: AGENT_APP_ID, keys }),
    }).then((result) => result.sessions)

export const createSession = (
  t: EngineTarget,
  init?: { title?: string; model_id?: string; emoji?: string; project_path?: string; project_name?: string; projectless?: boolean; agent_config?: AgentConfig },
) =>
  request<{ session: SessionRecord }>(t, '/agent/sessions', {
    method: 'POST',
    body: JSON.stringify({ app_id: AGENT_APP_ID, ...(init || {}) }),
  }).then((r) => r.session)

/** 批量导入外部聊天记录成会话(2026-11-16,引擎 POST /agent/sessions/import):追加不覆盖,同一条再导回 exists。 */
export interface SessionImportBody {
  source: string
  agent_config: AgentConfig
  model_id?: string
  conversations: Array<{
    external_id: string; title?: string; created_at?: number; updated_at?: number
    messages: Array<{ role: 'user' | 'assistant'; content: string; reasoning?: string; timestamp?: number; model_id?: string }>
  }>
}
export type SessionImportRow = { external_id: string; status: 'created' | 'exists' | 'error'; session_id?: string; messages?: number; error?: string }
export const importSessions = (t: EngineTarget, body: SessionImportBody, signal?: AbortSignal) =>
  request<{ results: SessionImportRow[] }>(t, '/agent/sessions/import', {
    method: 'POST',
    body: JSON.stringify({ app_id: AGENT_APP_ID, projectless: true, ...body }),
    ...(signal ? { signal } : {}),
  }, { timeoutMs: 120_000 }).then((r) => r.results)

/** 私聊(Agent 轨道):该 Agent / 外部引擎的活动私聊会话,没有就建(引擎侧单点,多窗口同击只得一条)。host-only:云端 404。 */
export const soloOpen = (t: EngineTarget, kind: 'agent' | 'engine', id: string) =>
  request<{ session: SessionRecord; created: boolean }>(t, `/agent/solo/${kind}/${encodeURIComponent(id)}/open`, { method: 'POST', body: '{}' })

/** 独立团队(host-only,云端 [] / 404)。 */
export const listTeams = (t: EngineTarget) =>
  // 老引擎 / 桩引擎对未知路由可能回 200 空对象:形状不对一律当空表,别让 undefined 流进 store(OrbitsView .map 会炸掉整块侧栏)。
  request<{ teams: TeamDef[] }>(t, '/agent/teams').then((r) => (Array.isArray(r?.teams) ? r.teams : [])).catch(() => [] as TeamDef[])
export const getTeam = (t: EngineTarget, slug: string) =>
  request<{ team: TeamDef }>(t, `/agent/teams/${encodeURIComponent(slug)}`).then((r) => {
    if (!r.team || !Array.isArray(r.team.members)) throw new Error('Team unavailable')
    return r.team
  })
/** name 可省:引擎按成员名生成缺省(有 project 再 `@ 项目`)。 */
export const createTeam = (t: EngineTarget, input: { name?: string; project?: string; members: Array<{ slug: string; role?: string }>; lead?: string; avatar?: string; doc?: string; description?: string }) =>
  request<{ team: TeamDef }>(t, '/agent/teams', { method: 'POST', body: JSON.stringify(input) }).then((r) => r.team)
export const patchTeam = (t: EngineTarget, slug: string, patch: Partial<{ name: string; members: Array<{ slug: string; role?: string }>; lead: string; avatar: string; doc: string; description: string }>) =>
  request<{ team: TeamDef }>(t, `/agent/teams/${encodeURIComponent(slug)}`, { method: 'PATCH', body: JSON.stringify(patch) }).then((r) => r.team)
export const deleteTeam = (t: EngineTarget, slug: string) =>
  request<{ ok: boolean }>(t, `/agent/teams/${encodeURIComponent(slug)}`, { method: 'DELETE' })
export const uploadTeamAvatar = (t: EngineTarget, slug: string, data: string, mimeType: string) =>
  request<{ ok: boolean; avatar: string }>(t, `/agent/teams/${encodeURIComponent(slug)}/avatar`, { method: 'POST', body: JSON.stringify({ data, mimeType }) })
export const deleteTeamAvatar = (t: EngineTarget, slug: string) =>
  request<{ ok: boolean }>(t, `/agent/teams/${encodeURIComponent(slug)}/avatar`, { method: 'DELETE' })
export async function fetchTeamAvatar(t: EngineTarget, slug: string): Promise<string | null> {
  try {
    const response = await blobFetch(t, `${t.base}/agent/teams/${encodeURIComponent(slug)}/avatar`)
    if (!response.ok) return null
    return URL.createObjectURL(await response.blob())
  } catch { return null }
}
/** 该团队的活动会话,没有就建(引擎侧单点)。 */
export const teamSessionOpen = (t: EngineTarget, slug: string) =>
  request<{ session: SessionRecord; created: boolean }>(t, `/agent/teams/${encodeURIComponent(slug)}/session/open`, { method: 'POST', body: '{}' })

/** 私聊「新会话(先总结记忆)」:旧会话有活动 run → 409 run_active;memory:queued=后台采候选中 / skipped=Historian 没起来 / none=引擎或无旧会话。 */
export const soloRotate = (t: EngineTarget, kind: 'agent' | 'engine', id: string) =>
  request<{ session: SessionRecord; memory: 'queued' | 'skipped' | 'none' }>(t, `/agent/solo/${kind}/${encodeURIComponent(id)}/rotate`, { method: 'POST', body: '{}' })

export const updateSession = (
  t: EngineTarget,
  id: string,
  patch: {
    title?: string; title_source?: 'user' | 'auto'; archived?: boolean; model_id?: string; emoji?: string | null
    project_path?: string | null; project_name?: string | null; projectless?: boolean
  },
) =>
  request<{ session: SessionRecord }>(t, `/agent/sessions/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  }).then((r) => r.session)

export const deleteSession = (t: EngineTarget, id: string) =>
  requestCap<{ ok: boolean }>(t, 'hardDeleteSession', `/agent/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' })

/** 从某条消息(含)处分支出新会话:继承到该点为止的历史(区别于空的新会话)。返回新会话。
 *  forkMessageId:分叉点另记在哪条上(缺省 = messageId)。编辑重发留旧版本时复制到最后一条、分叉点在被改那条之前;旧引擎不认这个参数,分叉点落在 messageId 上。 */
export const branchSession = (t: EngineTarget, sessionId: string, messageId: string, title?: string, forkMessageId?: string) =>
  request<{ session: SessionRecord; copied: number }>(
    t, `/agent/sessions/${encodeURIComponent(sessionId)}/branch`,
    { method: 'POST', body: JSON.stringify({ message_id: messageId, ...(title ? { title } : {}), ...(forkMessageId ? { fork_message_id: forkMessageId } : {}) }) },
  ).then((r) => r.session)

/** 存下来的顺便问(挂在某条消息上;引擎 chat_asides)。 */
export interface SavedAside { id: string; message_id: string | null; turns: Array<{ question: string; quote?: string; answer: string; attachments?: Array<{ name: string; mimeType: string; size?: number; thumb?: string }> }>; created_at: string; updated_at: string }

export const listAsides = (t: EngineTarget, sessionId: string) =>
  request<{ asides: SavedAside[] }>(t, `/agent/sessions/${encodeURIComponent(sessionId)}/asides`).then((r) => r.asides || [])

/** Agent 私聊的自动话题(引擎 dm_message_topics):消息 → 话题名;没有行 = 没分。 */
export interface DmTopicTag { messageId: string; topic: string; manual: boolean; at: number }
export const listDmTopicTags = (t: EngineTarget, sessionId: string) =>
  request<{ topics: DmTopicTag[] }>(t, `/agent/sessions/${encodeURIComponent(sessionId)}/dm-topics`).then((r) => {
    // 形状不对 = 不知道(抛,调用方留着上一次的),不当成「没有话题」
    if (!r || !Array.isArray(r.topics)) throw new Error('bad dm-topics response')
    return r.topics.filter((x) => x && typeof x.messageId === 'string' && typeof x.topic === 'string')
  })
export const renameDmTopic = (t: EngineTarget, sessionId: string, from: string, to: string) =>
  request<{ ok: boolean; changed: number }>(t, `/agent/sessions/${encodeURIComponent(sessionId)}/dm-topics/rename`, { method: 'POST', body: JSON.stringify({ from, to }) })
export const moveDmTopic = (t: EngineTarget, sessionId: string, messageIds: string[], to: string) =>
  request<{ ok: boolean; changed: number }>(t, `/agent/sessions/${encodeURIComponent(sessionId)}/dm-topics/move`, { method: 'POST', body: JSON.stringify({ messageIds, to }) })

export const deleteAside = (t: EngineTarget, sessionId: string, asideId: string) =>
  request<{ ok: boolean }>(t, `/agent/sessions/${encodeURIComponent(sessionId)}/asides/${encodeURIComponent(asideId)}`, { method: 'DELETE' })

/** 任务卡 / 作品卡「处理过了」的记录(引擎 chat_sessions.card_marks,同一台引擎的各端共用;键 = doneKey 去掉「会话 id:」)。
 *  老引擎没有这两条路由(404 无 error 码 / unitWeb 403)、会话不在(404 session_not_found)→ 抛,调用方回落本机记录。
 *  响应形状不对也抛:读不出来 ≠ 没有记录,不能当空表。 */
const cardMarksOf = (r: { marks?: unknown } | null | undefined): Record<string, CardMarkRecord> => {
  const m = r?.marks
  if (!m || typeof m !== 'object' || Array.isArray(m)) throw Object.assign(new Error('bad card-marks response'), { status: 0 })
  return m as Record<string, CardMarkRecord>
}
/** 卡住的请求不能一直占着(客户端按会话去重,一条挂死的读会挡住后面所有的读):两条都带超时。 */
const CARD_MARKS_TIMEOUT_MS = 15_000
export const getSessionCardMarks = (t: EngineTarget, sessionId: string) =>
  request<{ marks: Record<string, CardMarkRecord> }>(t, `/agent/sessions/${encodeURIComponent(sessionId)}/card-marks`, undefined, { timeoutMs: CARD_MARKS_TIMEOUT_MS }).then(cardMarksOf)

/** 按键并进(只加不减),回并好的整表。只发这次要记的几条,不发整表。 */
export const postSessionCardMarks = (t: EngineTarget, sessionId: string, marks: Record<string, CardMarkRecord>) =>
  request<{ marks: Record<string, CardMarkRecord> }>(t, `/agent/sessions/${encodeURIComponent(sessionId)}/card-marks`, { method: 'POST', body: JSON.stringify({ marks }) }, { timeoutMs: CARD_MARKS_TIMEOUT_MS }).then(cardMarksOf)

// ── 视频单子(引擎 routes/videoTickets.ts)──
const ticketPath = (id: string, act: string): string => `/agent/video-tickets/${encodeURIComponent(id)}/${act}`
const ticketPost = <T>(t: EngineTarget, id: string, act: string, body: unknown = {}): Promise<T> =>
  request<T>(t, ticketPath(id, act), { method: 'POST', body: JSON.stringify(body) }, { timeoutMs: 60_000 })
/** plugins = 替哪个插件包办事(它的引擎插件 id):引擎只放行它们自己的模式的会话。宿主自己的界面不带。 */
const forPlugins = (plugins?: readonly string[]): string => (plugins ? `?plugins=${encodeURIComponent(plugins.join(','))}` : '')
export interface VideoFrameInput { data: string; name?: string }
export interface VideoTicketPatch { prompt?: string; params?: Partial<VideoParams>; first_frame?: VideoFrameInput | null; last_frame?: VideoFrameInput | null }
export const listVideoTickets = (t: EngineTarget, sessionId: string, plugins?: readonly string[]) =>
  request<VideoTicketList>(t, `/agent/sessions/${encodeURIComponent(sessionId)}/video-tickets${forPlugins(plugins)}`, undefined, { timeoutMs: 20_000 })
export const listVideoModels = (t: EngineTarget) =>
  request<{ models: VideoModel[]; defaultModelId: string | null }>(t, '/agent/video-models', undefined, { timeoutMs: 20_000 })
/** 输入框参数行的价钱:按这几项问一次,什么都不建。帧只说有没有。旧引擎没有这条路,调用方当没有价钱。 */
export const quoteVideoParams = (t: EngineTarget, params: Partial<VideoParams>, frames: { first: boolean; last: boolean }) =>
  request<{ quote: VideoQuote }>(t, '/agent/video-quote', { method: 'POST', body: JSON.stringify({ params, first_frame: frames.first, last_frame: frames.last }) }, { timeoutMs: 30_000 })
/** 插件建单:只出一张没拍的卡。 */
export const createVideoTicket = (t: EngineTarget, sessionId: string, plugins: readonly string[], draft: VideoTicketPatch) =>
  request<{ ticket: VideoTicket }>(t, `/agent/sessions/${encodeURIComponent(sessionId)}/video-tickets`, { method: 'POST', body: JSON.stringify({ ...draft, plugins }) }, { timeoutMs: 60_000 })
/** look = 只问价,单子一个字不动;参数要先挪一档才拍得了时 quote 是 null。 */
export const quoteVideoTicket = (t: EngineTarget, id: string, patch: VideoTicketPatch & { plugins?: readonly string[]; look?: true }) =>
  ticketPost<{ ticket: VideoTicket; quote: VideoQuote | null }>(t, id, 'quote', patch)
export const shootVideoTicket = (t: EngineTarget, id: string, rev: number, quoteId: string | null, permit: string | null) =>
  ticketPost<{ ticket: VideoTicket; quote?: VideoQuote }>(t, id, 'shoot', { rev, quote_id: quoteId, ...(permit ? { permit } : {}) })
export const actOnVideoTicket = (t: EngineTarget, id: string, act: 'cancel' | 'dismiss' | 'reopen', plugins?: readonly string[]) =>
  ticketPost<{ ticket: VideoTicket }>(t, id, act, plugins ? { plugins } : {})
export const deriveVideoTicket = (t: EngineTarget, id: string, kind: 'again' | 'edit' | 'next', lastFrame?: string) =>
  ticketPost<{ ticket: VideoTicket }>(t, id, 'derive', { kind, ...(lastFrame ? { last_frame: lastFrame } : {}) })
const storyboardPost = <T>(t: EngineTarget, sessionId: string, body: unknown): Promise<T> =>
  request<T>(t, `/agent/sessions/${encodeURIComponent(sessionId)}/storyboard`, { method: 'POST', body: JSON.stringify(body) }, { timeoutMs: 60_000 })
/** 改分镜的一步。和别人刚改的对不上时抛 code 'changed',错误上带着最新的一份(storyboard)。 */
export const changeStoryboard = (t: EngineTarget, sessionId: string, plugins: readonly string[], change: StoryboardChange) =>
  storyboardPost<{ storyboard: Storyboard }>(t, sessionId, { plugins, change })
/** 分镜文件不见了:重新来。找到的是旧的一份:就用它。 */
export const settleStoryboard = (t: EngineTarget, sessionId: string, plugins: readonly string[]) => storyboardPost<object>(t, sessionId, { plugins, settle: true })
/** 首尾帧和成片都要带登录头,`<img>` / `<video>` 直接指过去读不到 → 取成 blob。 */
export async function videoTicketFile(t: EngineTarget, id: string, file: `frames/${'first' | 'last'}` | `clips/${number}`, plugins?: readonly string[]): Promise<Blob> {
  const r = await blobFetch(t, `${t.base}${ticketPath(id, file)}${forPlugins(plugins)}`)
  if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { status: r.status })
  return r.blob()
}

/** 插件看自己模式的对话里画过的图(引擎 services/sessionPictures.ts)。 */
export const listSessionPictures = (t: EngineTarget, sessionId: string, plugins: readonly string[]) =>
  request<{ batches: SessionPictureBatch[] }>(t, `/agent/sessions/${encodeURIComponent(sessionId)}/pictures${forPlugins(plugins)}`, undefined, { timeoutMs: 20_000 })
export async function sessionPictureFile(t: EngineTarget, sessionId: string, id: string, plugins: readonly string[]): Promise<Blob> {
  const r = await blobFetch(t, `${t.base}/agent/sessions/${encodeURIComponent(sessionId)}/pictures/${encodeURIComponent(id)}${forPlugins(plugins)}`)
  if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { status: r.status, code: (await r.json().catch(() => null))?.code })
  return r.blob()
}

/** 把一条成片存下来(安卓走原生「存到下载」)。 */
export async function saveVideoClip(t: EngineTarget, id: string, index: number, name: string): Promise<void> {
  await saveResponseAs(name, new Response(await videoTicketFile(t, id, `clips/${index}`)))
}

/** 某会话名下的 Background Session(@讨论 / Historian 辅助讨论等隐藏子会话,含最新 run 供回放)。 */
export interface BackgroundSessionInfo {
  sessionId: string
  kind: string
  title: string | null
  createdAt: string
  runId: string | null
  runStatus: string | null
  /** 团队成员的工作会话(kind=teamwork):归属的成员 slug;老引擎 / 其他 kind 没有。 */
  agentSlug?: string | null
}

export const getSessionDetail = (t: EngineTarget, sessionId: string) =>
  request<{ session: SessionRecord & { delegate_running?: boolean } }>(t, `/agent/sessions/${encodeURIComponent(sessionId)}/detail`).then((r) => r.session)
export const openTeamMemberSession = (t: EngineTarget, parentId: string, slug: string) =>
  request<{ session: SessionRecord }>(t, `/agent/sessions/${encodeURIComponent(parentId)}/team-members/${encodeURIComponent(slug)}`, { method: 'POST' }).then((r) => r.session)
export const getBackgroundSessions = (t: EngineTarget, sessionId: string, kind?: string) =>
  request<{ background: BackgroundSessionInfo[] }>(
    t, `/agent/sessions/${encodeURIComponent(sessionId)}/background${kind ? `?kind=${encodeURIComponent(kind)}` : ''}`,
  ).then((r) => r.background)

/** 任务卡「开个子会话」:在这个会话下开一个可见子会话,任务书当第一条消息(做完送回主会话)。 */
/** model(11-08):子会话用的模型(id 或名字的一部分,引擎按模型目录认);不给 = 跟开它的会话一样。 */
export const startChildSession = (t: EngineTarget, parentId: string, body: { title: string; message: string; agent?: string; model?: string }) =>
  request<{ sessionId: string; runId: string; title: string }>(t, `/agent/sessions/${encodeURIComponent(parentId)}/children`, { method: 'POST', body: JSON.stringify(body) })

/** 子会话失败后父会话里那一行的「重试」:引擎以主会话的名义给它再发一轮(走 fromParent,做完照常回报)。11-23 起;旧引擎 404。 */
export const retryChildSession = (t: EngineTarget, parentId: string, childId: string) =>
  request<{ runId: string; queued: boolean }>(t, `/agent/sessions/${encodeURIComponent(parentId)}/children/${encodeURIComponent(childId)}/retry`, { method: 'POST', body: '{}' })

export const listMessages = (t: EngineTarget, sessionId: string, limit = 200, before?: number) =>
  listHistory(t, sessionId, limit, before).then((r) => r.messages)

export const CHAT_PAGE_SIZE = 24
export interface ChatPageCursor {
  cards?: boolean
  beforeId?: string
  afterId?: string
  aroundId?: string
  known?: Record<string, string>
}
export interface ChatPage {
  removed?: string[]
  ids: string[]
  versions: Record<string, string>
  older: boolean
  newer: boolean
  missing: boolean
}

type HistoryResponse = { messages: MessageRecord[]; failed_runs?: FailedRunRecord[]; ui_state_seen?: UIStateSeenRecord[]; makes?: MessageMakeRecord[]; page?: ChatPage }
// ui_state_seen: absent = an engine without card receipts (#1097), which is not the same as none.
const decodeHistory = (r: HistoryResponse): { messages: MessageRecord[]; failedRuns: FailedRunRecord[]; uiStateSeen?: UIStateSeenRecord[]; makes?: MessageMakeRecord[]; page?: ChatPage } =>
  ({ messages: r.messages, failedRuns: Array.isArray(r.failed_runs) ? r.failed_runs : [], ...(Array.isArray(r.ui_state_seen) ? { uiStateSeen: r.ui_state_seen } : {}), ...(r.makes?.length ? { makes: r.makes } : {}), page: r.page })

function historyPath(sessionId: string, limit: number, before?: number, cursor?: ChatPageCursor) {
  const q = new URLSearchParams({ limit: String(limit) })
  if (before) q.set('before', String(before))
  if (cursor) {
    q.set('view', cursor.cards ? 'cards' : 'page')
    if (cursor.beforeId) q.set('before_id', cursor.beforeId)
    if (cursor.afterId) q.set('after_id', cursor.afterId)
    if (cursor.aroundId) q.set('around_id', cursor.aroundId)
    if (cursor.known) q.set('known', JSON.stringify(cursor.known))
  }
  return `/agent/sessions/${encodeURIComponent(sessionId)}/messages?${q}`
}

/** 失败轮次随历史返回，分页元数据和失败轮次都允许旧引擎省略。 */
export const listHistory = (t: EngineTarget, sessionId: string, limit = 200, before?: number, cursor?: ChatPageCursor, timeoutMs?: number) =>
  request<HistoryResponse>(t, historyPath(sessionId, limit, before, cursor), undefined, timeoutMs ? { timeoutMs } : undefined).then(decodeHistory)

/** Keep the validator in memory. The browser and shared proxies never cache message bodies. */
export async function pollHistory(t: EngineTarget, sessionId: string, etag?: string) {
  const response = await requestResponse(t, historyPath(sessionId, 200), { cache: 'no-store' }, { timeoutMs: 15_000 }, etag)
  return response.status === 304 ? null : { ...decodeHistory(await response.json()), etag: response.headers.get('ETag') }
}

/**
 * 整段对话:接口单页硬限 500 且只回最近一页,必须用 before 游标向前翻页,否则早期内容静默丢失。
 * 第一页失败照抛;后面的页失败 / 超时 / 超出 maxChars 就停,留住已拿到的(complete=false),不整份作废。
 * maxChars 按脱敏前的原文算,只用来挡住超大会话,不是精确截断(精确的那一刀在 feedbackReport)。
 */
export async function listAllMessages(
  t: EngineTarget, sessionId: string,
  { maxChars = Infinity, timeoutMs }: { maxChars?: number; timeoutMs?: number } = {},
): Promise<{ messages: MessageRecord[]; complete: boolean }> {
  const deadline = timeoutMs ? Date.now() + timeoutMs : Infinity
  let messages: MessageRecord[] = []
  let chars = 0
  for (let page = 0; page < 20; page++) { // 防御上限 1 万条
    // 游标是 timestamp < before:+1 把同一毫秒的也带回来再按 id 去重,否则卡在页边界上、时间戳相同的消息会被跳过
    const before = Number(messages[0]?.timestamp) + 1 || 0
    if (page && !before) break
    let timer: ReturnType<typeof setTimeout> | undefined
    let batch: MessageRecord[]
    try {
      const req = listMessages(t, sessionId, 500, before || undefined)
      batch = await (deadline === Infinity ? req : Promise.race([req, new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), Math.max(0, deadline - Date.now()))
      })]))
    } catch (e) {
      if (!page) throw e
      break
    } finally { clearTimeout(timer) }
    const seen = new Set(messages.map((m) => m.id))
    const fresh = batch.filter((m) => !seen.has(m.id))
    messages = [...fresh, ...messages]
    if (batch.length < 500) return { messages, complete: true }
    if (!fresh.length) break // 整页都是同一毫秒的:游标走不动了
    chars += JSON.stringify(fresh).length
    if (chars > maxChars) break
  }
  return { messages, complete: false }
}

/** 按精确 id 列表删除会话内消息(编辑重发 / 重新生成前截断该点及之后的消息)。 */
export const deleteMessages = (t: EngineTarget, sessionId: string, ids: string[]) =>
  requestCap<{ ok: boolean; deleted: number }>(
    t, 'rewind', `/agent/sessions/${encodeURIComponent(sessionId)}/messages/delete`,
    { method: 'POST', body: JSON.stringify({ ids }) },
  )

/** 会话内容级检索的一条命中(P3):与模型侧 search_sessions 共用引擎里的同一条 SQL。 */
export interface SessionSearchHit {
  id: string
  title: string
  summary: string
  archived: boolean
  /** YYYY-MM-DD(引擎已按方言归一)。 */
  updatedAt: string
  /** 正文命中时带:可据 messageId 跳到那条消息。标题/摘要命中的行没有。 */
  hit?: { messageId: string; role: string; timestamp: number; snippet: string }
}
/** q 为空 = 最近会话列表(空壳会话不进榜);`"带空格短语"` 算一个词。
 *  客户端先截 500 字:粘一大段进搜索框会撑爆 URL,Node 在 handler 之前就 431(引擎侧另有词长闸)。
 *  ⚠️ 按**码点**截(`[...q]`):`String.slice` 会把代理对劈开,`encodeURIComponent` 当场抛,
 *  而这一抛发生在去抖定时器里、catch 还没挂上 → 搜索永远停在「正在搜索内容…」。 */
export const searchSessions = (t: EngineTarget, q: string, opts?: { limit?: number; signal?: AbortSignal }) =>
  request<{ hits: SessionSearchHit[] }>(
    t,
    // ⚠️`app_id` 必带(codex 2026-08-17 P2):路由 `resolveProfile(req.query.app_id)` 缺省会回落到
    // **基线 application**。云端/多 profile 后端的默认 profile 不是 `tangu` 时,搜的就成了别的应用的
    // 会话 —— 列表/新建(见上面 listSessions/createSession)一直都在传,只有搜索漏了。
    `/agent/sessions/search?q=${encodeURIComponent([...q].slice(0, 500).join(''))}&limit=${opts?.limit ?? 20}`
      + `&app_id=${encodeURIComponent(AGENT_APP_ID)}`,
    opts?.signal ? { signal: opts.signal } : {},
  ).then((r) => r.hits || [])

/** 代码检查点(写工具落盘前的 pre-image;时间轴按 at 比,files 为绝对路径)。 */
export interface CheckpointInfo {
  runId: string
  at: number
  files: string[]
  /** 快照过大未存字节 → 恢复不了,UI 需如实提示。 */
  skipped: string[]
}
export const listCheckpoints = (t: EngineTarget, sessionId: string) =>
  request<{ checkpoints: CheckpointInfo[] }>(
    t, `/agent/sessions/${encodeURIComponent(sessionId)}/checkpoints`,
  ).then((r) => r.checkpoints || [])

/** 把代码恢复到 `at` 时刻(该时刻之后所有写工具改动按最早 pre-image 回滚)。
 *  paths = 只恢复这几个文件(绝对路径);keepEdited = Agent 写完之后又被改过的文件不覆盖,记进 conflicts。 */
export const restoreCheckpoint = (t: EngineTarget, sessionId: string, at: number, opts?: { paths?: string[]; keepEdited?: boolean }) =>
  requestCap<{ restored: string[]; deleted: string[]; skipped: string[]; conflicts?: string[]; failed: Array<{ path: string; error: string }> }>(
    t, 'checkpointRestore', `/agent/sessions/${encodeURIComponent(sessionId)}/checkpoints/restore`,
    { method: 'POST', body: JSON.stringify({ at, ...(opts?.paths ? { paths: opts.paths } : {}), ...(opts?.keepEdited ? { keepEdited: true } : {}) }) },
  )

/** 按 listCheckpoints 返回的 runId 恢复到该检查点之前;同毫秒或时钟回退时仍精确选中。
 *  消息时间轴回退继续用 restoreCheckpoint(at),不要把检查点身份当时间。 */
export const restoreCheckpointById = (t: EngineTarget, sessionId: string, checkpointId: string, opts?: { paths?: string[]; keepEdited?: boolean }) =>
  requestCap<{ restored: string[]; deleted: string[]; skipped: string[]; conflicts?: string[]; failed: Array<{ path: string; error: string }> }>(
    t, 'checkpointRestore', `/agent/sessions/${encodeURIComponent(sessionId)}/checkpoints/restore`,
    { method: 'POST', body: JSON.stringify({ checkpointId, ...(opts?.paths ? { paths: opts.paths } : {}), ...(opts?.keepEdited ? { keepEdited: true } : {}) }) },
  )

/** 多维表改动卡(contracts/tableChange):这几处改动在这台引擎上有没有撤销记录、撤过没有。 */
export const tableChangesStatus = (t: EngineTarget, sessionId: string, ids: string[]) =>
  request<{ known: boolean; undone?: TableUndoResult }>(
    t, `/agent/sessions/${encodeURIComponent(sessionId)}/table-changes?ids=${ids.map(encodeURIComponent).join(',')}`,
  )

/** 撤销 Agent 对一张多维表的改动:按格还原,之后又改过的格子不动(计入 kept)。 */
export const undoTableChanges = (t: EngineTarget, sessionId: string, ids: string[]) =>
  request<{ ok: true; result: TableUndoResult } | { ok: false; reason: 'not_found' | 'table_gone' | 'table_replaced' | 'unavailable' }>(
    t, `/agent/sessions/${encodeURIComponent(sessionId)}/table-changes/undo`, { method: 'POST', body: JSON.stringify({ ids }) },
  )

/** 某段时间里 Agent 用写文件工具改过的一个文件(引擎 services/checkpoints.ts 的 FileChange 镜像)。
 *  增减按「这段开始前的原样 vs 这段结束时」逐行算;比不了时 adds / dels 为 null,reason 说明为什么。 */
export interface FileChange {
  path: string
  kind: 'created' | 'modified' | 'deleted'
  adds: number | null
  dels: number | null
  reason?: 'binary' | 'toobig' | 'nosnap'
  /** 改过又回到原样(撤销过 / 建了又删)。 */
  reverted?: boolean
  /** 只对还没结束的那段:Agent 写完之后文件又被改过(你手改的、命令改的)。 */
  editedLater?: boolean
  runs: number
  /** 只有 changesDiff 才带:统一 diff 正文(真行号,上下文 2 行,不带 ---/+++ 文件头)。 */
  patch?: string
  truncated?: boolean
}
export interface ChangeWindowInfo { since: number; until: number | null; files: FileChange[] }

/** 按时间段列改动:bounds = 段的分界(毫秒,升序),段 = [b0,b1)、[b1,b2)…[bn,∞);不给 = 整个会话一段。 */
export const listChanges = (t: EngineTarget, sessionId: string, bounds?: number[]) =>
  request<{ windows: ChangeWindowInfo[] }>(
    t, `/agent/sessions/${encodeURIComponent(sessionId)}/changes${bounds?.length ? `?bounds=${bounds.join(',')}` : ''}`,
  ).then((r) => r.windows || [])

/** 会话所在 Git 项目里还没提交的改动(含命令改的、你手改的;只看不撤)。available=false = 不是 Git 仓 / 没装 git / 没有目录。 */
/** repos(11-07 多仓 Git)= 这次列了哪些仓(files 是跨这些仓的绝对路径;dir = 列文件的那个文件夹)。老引擎不带。 */
export interface GitChangesRepo { id: string; name: string; label: string; root: string; group: 'project' | 'inside' | 'extra'; dir: string; reason?: GitChangesInfo['reason']; truncatedFiles?: boolean }
export interface GitChangesInfo { available: boolean; reason?: 'nogit' | 'notrepo' | 'nocwd' | 'untrusted'; root?: string; files: FileChange[]; truncatedFiles?: boolean; repos?: GitChangesRepo[] }
export const gitChanges = (t: EngineTarget, sessionId: string) =>
  request<GitChangesInfo>(t, `/agent/sessions/${encodeURIComponent(sessionId)}/changes/git?diff=1`)

/** 某一段的逐文件 diff(path 给了只取那一个)。 */
export const changesDiff = (t: EngineTarget, sessionId: string, q: { since: number; until: number | null; path?: string }) =>
  request<{ files: FileChange[] }>(
    t, `/agent/sessions/${encodeURIComponent(sessionId)}/changes/diff?since=${q.since}&until=${q.until ?? ''}`
      + (q.path ? `&path=${encodeURIComponent(q.path)}` : ''),
  ).then((r) => r.files || [])

/** run_background 起的后台进程(引擎 routes/processes.ts,2026-10-25):url = 输出里认出的本机地址(只在跑着时给),last = 最后一行。 */
export interface EngineProcess {
  id: string
  sessionId: string
  command: string
  status: 'running' | 'exited' | 'killed' | 'error'
  exitCode: number | null
  startedAt: number
  endedAt: number | null
  origin: 'remote' | 'channel' | 'unattended' | 'local'
  url: string | null
  last: string
}

/** 本人各会话的后台进程。老引擎没有这个路由(404)→ 当作没有。 */
export const listEngineProcesses = (t: EngineTarget) =>
  request<{ processes: EngineProcess[] }>(t, '/agent/processes').then((r) => r.processes || [], (e) => {
    if (e?.status === 404) return [] as EngineProcess[]
    throw e
  })

const processPath = (sessionId: string, pid: string) => `/agent/sessions/${encodeURIComponent(sessionId)}/processes/${encodeURIComponent(pid)}`
export const engineProcessOutput = (t: EngineTarget, sessionId: string, pid: string) =>
  request<EngineProcess & { output: string; truncated: boolean }>(t, `${processPath(sessionId, pid)}/output`)
/** 用户自己点停止:引擎直接停整棵进程树,不走审批。 */
export const stopEngineProcess = (t: EngineTarget, sessionId: string, pid: string) =>
  request<EngineProcess>(t, `${processPath(sessionId, pid)}/kill`, { method: 'POST' })

export const getSessionConfig = (t: EngineTarget, sessionId: string) =>
  request<{ agent_config: AgentConfig }>(
    t, `/agent/sessions/${encodeURIComponent(sessionId)}/config`,
  ).then((r) => r.agent_config || {})

export const putSessionConfig = (t: EngineTarget, sessionId: string, config: AgentConfig) =>
  requestCap<{ agent_config: AgentConfig }>(t, 'putSessionConfig', `/agent/sessions/${encodeURIComponent(sessionId)}/config`, {
    method: 'PUT',
    body: JSON.stringify(config),
  }).then((r) => r.agent_config)

/** 按键合并写会话配置:只带要改的键(undefined 上线为 null = 删这个键),服务端并进存值。整对象 PUT 会把本地缓存里
 *  别的键的旧值一起写回去(另一窗口的陈旧缓存、同窗口先发后到的请求)—— 审批档是引擎审批时现读的存值,被盖回去 = 悄悄放宽。
 *  老引擎没有这个路由(404/405)→ 回落整对象 PUT,full() 给本地最新的整对象(旧行为)。会话不存在时 PUT 照样 404,不碍事。 */
export const patchSessionConfig = (t: EngineTarget, sessionId: string, patch: Partial<AgentConfig>, full: () => AgentConfig) => {
  return request<{ agent_config: AgentConfig }>(t, `/agent/sessions/${encodeURIComponent(sessionId)}/config`, {
    method: 'PATCH',
    body: JSON.stringify(Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, v === undefined ? null : v]))),
  }).then((r) => r.agent_config, (e) => {
    if (e?.status !== 404 && e?.status !== 405) throw e
    // 远端目标没有整对象 PUT(deny-remote):回落不了就把 PATCH 的错原样交出去,别换成一句误导的「只能在本机」
    if (!targetCaps(t).putSessionConfig) throw e
    return putSessionConfig(t, sessionId, full())
  })
}

// ── custom 审批档规则(H2:此前只能手写 ~/.tangu/config.json)。规则是**全局**的(跨会话),
//    档位才是按会话;引擎每次工具调用现读 config.json → 保存后下一次调用即生效。
export interface ApprovalRules {
  base: 'readonly' | 'auto-edit' | 'full-auto'
  allow: string[]
  ask: string[]
  deny: string[]
}
export const getApprovalRules = (t: EngineTarget) =>
  request<ApprovalRules>(t, '/agent/approval-rules')
export const putApprovalRules = (t: EngineTarget, rules: Partial<ApprovalRules>) =>
  request<{ ok: boolean; rules: ApprovalRules }>(t, '/agent/approval-rules', {
    method: 'PUT',
    body: JSON.stringify(rules),
  }).then((r) => r.rules)

/** 本会话累计 token 消耗(跨 run 求和)+ 最近一次的上下文占用(重载会话后恢复上下文圈用)。 */
export const getSessionUsage = (t: EngineTarget, sessionId: string) =>
  request<{ tokensTotal: number; contextTokens?: number }>(t, `/agent/sessions/${encodeURIComponent(sessionId)}/usage`)
    .then((r) => ({ base: Number(r.tokensTotal) || 0, ctx: Number(r.contextTokens) || 0 }))

/** 会话事件时间线骨架(无正文;流式帧折叠成段):导出日志携带,tangu-agent 的 scripts/stall-timeline.mjs 据此归属秒数。 */
export const getSessionTimeline = (t: EngineTarget, sessionId: string) =>
  request<{ runs: any[] }>(t, `/agent/sessions/${encodeURIComponent(sessionId)}/timeline`).then((r) => r.runs || [])

/** 手动压缩上下文(生成并持久化总结检查点;后续 run 起步即精简)。 */
export const compactSession = (t: EngineTarget, sessionId: string, modelId?: string, instructions?: string) =>
  request<{ ok: boolean; reason?: string; summarizedCount?: number; contextTokens?: number }>(
    t, `/agent/sessions/${encodeURIComponent(sessionId)}/compact`,
    { method: 'POST', body: JSON.stringify({ ...(modelId ? { model_id: modelId } : {}), ...(instructions ? { instructions } : {}) }) },
  )

// ── 模型 / 技能 / 工具 ──
// 带 app_id:云端 worker 服务多 app,不带就按 worker 基线(ai-studio)解析「应用模型配置」→
// 列表/默认模型与 run 的记账 app 对不上(见 tangu-agent routes/models.ts)。
export const listModels = (t: EngineTarget, opts?: { timeoutMs?: number }) =>
  request<ModelsResponse>(t, `/agent/models?app_id=${encodeURIComponent(AGENT_APP_ID)}`, undefined, opts)

/** 直连模型所属来源的额度 / 余额(输入框上下文环弹层);来源查不到时 quota 为 null。 */
export const getModelQuota = (t: EngineTarget, modelId: string) =>
  request<{ quota: ProviderQuota | null }>(t, `/agent/models/quota?model=${encodeURIComponent(modelId)}`)

/** 本机 per-model 覆盖:上下文窗口(tokens;null = 清除,交还自动识别)。落引擎 config.json 的 modelOverrides 段,对下一条消息生效。 */
export const setModelContextWindow = (t: EngineTarget, modelId: string, contextWindow: number | null) =>
  request<{ overrides: Record<string, { contextWindow?: number }> }>(t, '/agent/models/overrides', {
    method: 'PUT',
    body: JSON.stringify({ modelId, contextWindow }),
  })

/** 全局压缩旋钮(引擎 config.json 的 compaction 段)。settings 只含已设字段;writable=false(云端 worker)时设置页不露。 */
export const getCompactionSettings = (t: EngineTarget) =>
  request<{ settings: { thresholdPercent?: number; topicMemory?: boolean }; defaults: { thresholdPercent: number; topicMemory?: boolean }; writable: boolean }>(t, '/agent/compaction')
/** thresholdPercent:上下文占到窗口的 X% 就自动压缩(10–95;null = 交还缺省)。topicMemory:Agent 私聊的老消息按话题整理
 *  (缺省开;老引擎没有这个字段)。对下一条消息生效。 */
export const setCompactionSettings = (t: EngineTarget, patch: { thresholdPercent?: number | null; topicMemory?: boolean | null }) =>
  request<{ settings: { thresholdPercent?: number; topicMemory?: boolean } }>(t, '/agent/compaction', { method: 'PUT', body: JSON.stringify(patch) })

/** 本机引擎装着的插件模式(闸关 / 老引擎 / 非本机 → 空)。见 views/chatModes.ts。 */
/** 引擎的插件模式闸开没开(读不到 / 老引擎 = 没开)。 */
export const pluginModesGateOpen = (t: EngineTarget): Promise<boolean> =>
  request<{ enabled?: boolean }>(t, '/agent/plugin-modes').then((r) => r?.enabled === true, () => false)

/** 官方插件升级后,让这条会话改认现在的声明。fingerprint = 用户看到的那份,引擎那边已经不是它就拒。 */
export const continueSessionMode = (t: EngineTarget, sessionId: string, fingerprint: string) =>
  request<{ agent_config: Record<string, unknown> }>(t, `/agent/sessions/${encodeURIComponent(sessionId)}/mode/continue`, { method: 'POST', body: JSON.stringify({ fingerprint }) })

export const listPluginModes = (t: EngineTarget) =>
  request<{ enabled?: boolean; modes?: import('../views/chatModes').EnginePluginMode[] }>(t, '/agent/plugin-modes')
    .then((r) => (r.enabled ? r.modes || [] : []), () => [])

/** host 端外部 agent 引擎清单(含 available 检测 + 每引擎默认模型;云端/非 host → 抛或空 → 调用方回退 [])。 */
export const listEngines = (t: EngineTarget) =>
  request<{ engines: Array<{ id: string; name: string; available?: boolean; status?: 'available' | 'needs-signin' | 'not-installed'; defaultModel?: string; setup?: string }> }>(t, '/agent/engines').then((r) => r.engines || [])

/** 设某引擎默认模型(设置页「Agent CLIs」;空串=清除)。 */
export const setEngineDefaultModel = (t: EngineTarget, engineId: string, defaultModel: string) =>
  request<{ ok: boolean }>(t, `/agent/engines/${encodeURIComponent(engineId)}`, {
    method: 'PUT',
    body: JSON.stringify({ defaultModel }),
  })

export interface EngineAssets {
  skills: Array<{ name: string; description: string; imported: boolean }>
  mcp: Array<{ name: string; command?: string; args?: string[]; url?: string; imported: boolean }>
}

/** 列出某引擎已装的 skills + mcp(设置页「Agent CLIs」二级面板)。云端/失败 → 空。 */
export const listEngineAssets = (t: EngineTarget, engineId: string) =>
  request<EngineAssets>(t, `/agent/engines/${encodeURIComponent(engineId)}/assets`)
    .then((r) => ({ skills: r.skills || [], mcp: r.mcp || [] }))
    .catch(() => ({ skills: [], mcp: [] } as EngineAssets))

/** 导入一个引擎资产到 Tangu(kind: 'skill' | 'mcp')。 */
export const importEngineAsset = (t: EngineTarget, engineId: string, kind: 'skill' | 'mcp', name: string) =>
  request<{ ok: boolean }>(t, `/agent/engines/${encodeURIComponent(engineId)}/import`, {
    method: 'POST',
    body: JSON.stringify({ kind, name }),
  })

/** 懒探测某引擎能力(模型 + slash 命令);首次会 spawn(慢),后端缓存。fresh = 让后端不用缓存、重新探测。失败 → 空。 */
export const getEngineCapabilities = (t: EngineTarget, engineId: string, fresh = false) =>
  request<{
    models?: Array<{ id: string; name: string; description?: string }>
    currentModelId?: string
    commands?: Array<{ name: string; description: string; hint?: string }>
  }>(t, `/agent/engines/${encodeURIComponent(engineId)}/capabilities${fresh ? '?fresh=1' : ''}`, undefined, { timeoutMs: 45000 })
    .then((r) => ({ models: r.models || [], currentModelId: r.currentModelId, commands: r.commands || [] }))
    .catch(() => ({
      models: [] as Array<{ id: string; name: string; description?: string }>,
      currentModelId: undefined as string | undefined,
      commands: [] as Array<{ name: string; description: string; hint?: string }>,
    }))

/** 本地联网搜索(BYO-key)配置:engine /agent/websearch(写 config.json webSearch 段;云端 404)。 */
export type WebSearchProvider = 'bocha' | 'tavily' | 'zhipu' | 'deepseek' | 'duckduckgo'
export interface LocalWebSearchRedacted {
  provider: string
  bochaHasKey: boolean
  tavilyHasKey: boolean
  zhipuHasKey: boolean
  deepseekHasKey: boolean
  zhipuEngine: string
  effectiveProvider: string
  configured: boolean
  /** 「使用中」的顺序(只含已连接的);旧引擎没有这个字段 */
  order?: WebSearchProvider[]
  /** 本次引擎进程里每个源最近一次测试(重启即清) */
  lastTests?: Partial<Record<WebSearchProvider, { ok: boolean; latencyMs: number; resultCount?: number; error?: string; at: number }>>
}
/** PUT 只发要改的字段:Key 缺省 = 不变、'' = 断开;order 缺省 = 不变 */
export type LocalWebSearchSave = Partial<{
  provider: string; bochaApiKey: string; tavilyApiKey: string; zhipuApiKey: string; deepseekApiKey: string; zhipuEngine: string; order: WebSearchProvider[]
}>

export const getLocalWebSearch = (t: EngineTarget) =>
  request<LocalWebSearchRedacted>(t, '/agent/websearch')

export const saveLocalWebSearch = (
  t: EngineTarget,
  body: LocalWebSearchSave,
) =>
  request<{ success: boolean; config: LocalWebSearchRedacted }>(t, '/agent/websearch', {
    method: 'PUT',
    body: JSON.stringify(body),
  })

export const testLocalWebSearch = (
  t: EngineTarget,
  body: { provider: string; apiKey?: string; zhipuEngine?: string },
  signal?: AbortSignal,
) =>
  request<{ ok: boolean; provider: string; latencyMs: number; resultCount?: number; sampleTitle?: string; error?: string }>(
    t, '/agent/websearch/test',
    { method: 'POST', body: JSON.stringify(body), signal },
    { timeoutMs: 30000 },
  )

/** 探测一个 OpenAI 兼容端点(后端代理,避免 CORS):GET /models → 1-token chat。 */
export const testProviderConnection = (
  t: EngineTarget,
  probe: { baseUrl: string; apiKey?: string; modelId?: string; protocol?: string },
  signal?: AbortSignal,
) =>
  request<{ success: boolean; message: string }>(t, '/agent/providers/test', {
    method: 'POST',
    body: JSON.stringify(probe),
    signal,
  }, { timeoutMs: 30000 }).then((r) => {
    // 匿名遥测(契约 §9 app_counts):只数测试成没成;返回的文字、地址、key 一概不报(被拒的类别只在本机按文字判)
    countTelemetry(r.success ? 'connTestOk' : AUTH_REJECTED.test(r.message || '') ? 'connTestAuthRejected' : 'connTestFail')
    return r
  }, (e) => {
    if ((e as { name?: string })?.name !== 'AbortError') countTelemetry('connTestFail') // 用户点了取消不算
    throw e
  })
/** 连接测试被上游拒了(密钥不对 / 没权限)的样子。 */
const AUTH_REJECTED = /\b(401|403)\b|unauthori[sz]ed|forbidden|invalid[ _-]?(api[ _-]?)?key|incorrect api key|authentication/i

/** 后端代拉上游 GET {baseUrl}/models(避 CORS),返回可选模型名列表;软失败回 []。 */
export const fetchProviderModels = (
  t: EngineTarget,
  probe: { baseUrl: string; apiKey?: string; protocol?: string },
  signal?: AbortSignal,
) =>
  request<{ models: Array<{ id: string; name?: string }> }>(t, '/agent/providers/fetch-models', {
    method: 'POST',
    body: JSON.stringify(probe),
    signal,
  }, { timeoutMs: 30000 }).then((r) => r.models)

/** 叠上某个项目的技能(输入框 `/`):已有会话给 sessionId;新对话页还没有会话给 projectPath(引擎只认本人会话行上出现过的项目)。 */
export type SkillListScope = { sessionId?: string; projectPath?: string }

export function skillsListPath(agentSlug?: string, scope?: SkillListScope): string {
  const q = new URLSearchParams()
  if (agentSlug) q.set('agentSlug', agentSlug)
  if (scope?.sessionId) q.set('sessionId', scope.sessionId)
  else if (scope?.projectPath) q.set('projectPath', scope.projectPath)
  const qs = q.toString()
  return `/agent/skills${qs ? `?${qs}` : ''}`
}

export const listSkills = (t: EngineTarget, agentSlug?: string, scope?: SkillListScope) =>
  request<{ skills: SkillInfo[] }>(t, skillsListPath(agentSlug, scope)).then((r) => r.skills)

/** Host skill catalog: every physical user/agent copy, including shadowed versions. */
export const listSkillCatalog = (t: EngineTarget, agentSlug?: string) =>
  request<{ skills: SkillCatalogEntry[] }>(t, `/agent/skills/catalog${agentSlug ? `?agentSlug=${encodeURIComponent(agentSlug)}` : ''}`).then((r) => r.skills)

export const getSkillCatalogEntry = (t: EngineTarget, key: string, agentSlug?: string) =>
  request<{ skill: SkillCatalogEntry }>(t, `/agent/skills/catalog/${encodeURIComponent(key)}${agentSlug ? `?agentSlug=${encodeURIComponent(agentSlug)}` : ''}`).then((r) => r.skill)

export const createSkillCatalogEntry = (t: EngineTarget, body: { scope: 'user' | 'agent'; agentSlug?: string; slug: string; name: string; description?: string; content: string }) =>
  request<{ skill: SkillCatalogEntry }>(t, '/agent/skills/catalog', { method: 'POST', body: JSON.stringify(body) }).then((r) => r.skill)

export const updateSkillCatalogEntry = (t: EngineTarget, key: string, body: { name?: string; description?: string; content?: string; agentSlug?: string }) =>
  request<{ skill: SkillCatalogEntry }>(t, `/agent/skills/catalog/${encodeURIComponent(key)}`, { method: 'PATCH', body: JSON.stringify(body) }).then((r) => r.skill)

export const setSkillCatalogEntryDisabled = (t: EngineTarget, key: string, disabled: boolean, agentSlug?: string) =>
  request<{ ok: boolean }>(t, `/agent/skills/catalog/${encodeURIComponent(key)}/disabled`, { method: 'PUT', body: JSON.stringify({ disabled, ...(agentSlug ? { agentSlug } : {}) }) })

/** 进回收站;选了它的 Agent 清单与停用记录由引擎一起收尾,改过的内置技能 = 还原为内置版本。 */
export const deleteSkillCatalogEntry = (t: EngineTarget, key: string, agentSlug?: string) =>
  request<{ ok: boolean; trashId?: string }>(t, `/agent/skills/catalog/${encodeURIComponent(key)}${agentSlug ? `?agentSlug=${encodeURIComponent(agentSlug)}` : ''}`, { method: 'DELETE' })
export interface SkillUninstallPreview {
  key: string; name: string; slug: string; scope: 'user' | 'agent'; owner: string | null; size: number
  mode: 'delete' | 'restore-builtin' | 'pause' | 'none'; picks: Array<{ slug: string; name: string }>; disabled: boolean
}
export const skillUninstallPreview = (t: EngineTarget, key: string, agentSlug?: string) =>
  request<SkillUninstallPreview>(t, `/agent/skills/catalog/${encodeURIComponent(key)}/uninstall-preview${agentSlug ? `?agentSlug=${encodeURIComponent(agentSlug)}` : ''}`)

export const copySkillCatalogEntry = (t: EngineTarget, key: string, body: { scope: 'user' | 'agent'; agentSlug?: string; slug?: string }, sourceAgentSlug?: string) =>
  request<{ skill: SkillCatalogEntry }>(t, `/agent/skills/catalog/${encodeURIComponent(key)}/copy${sourceAgentSlug ? `?agentSlug=${encodeURIComponent(sourceAgentSlug)}` : ''}`, { method: 'POST', body: JSON.stringify(body) }).then((r) => r.skill)

/** Copy a user-selected folder into the host library. The source path must be local to the host. */
export const importSkillCatalogEntry = (t: EngineTarget, body: { scope: 'user' | 'agent'; agentSlug?: string; sourcePath: string; slug?: string }) =>
  request<{ skill: SkillCatalogEntry }>(t, '/agent/skills/catalog/import', { method: 'POST', body: JSON.stringify(body) }).then((r) => r.skill)

/** 本地技能上云(owner=当前用户,云端 Tangu 会话即可启用)。 */
export const uploadSkillToCloud = (t: EngineTarget, localId: string) =>
  request<{ id: string; name: string }>(t, '/agent/skills/upload', {
    method: 'POST',
    body: JSON.stringify({ localId }),
  })

/** 删除本人上传的云端技能。 */
export const deleteUserCloudSkill = (t: EngineTarget, id: string) =>
  request<{ ok: boolean }>(t, `/agent/skills/user/${encodeURIComponent(id)}`, { method: 'DELETE' })

// 服务端 assets.ts 只认 camelCase appId(与 sessions 的 app_id 不同拼法,历史造成)。
export const listTools = (t: EngineTarget) =>
  request<ToolsResponse>(t, `/agent/tools?appId=${encodeURIComponent(AGENT_APP_ID)}`)
/** 远端 MCP 的 OAuth 登录:返回授权页地址(交给宿主开浏览器);刷新就成了 = 不带 url。之后引擎在后台等回调、重连。 */
export const mcpLogin = (t: EngineTarget, name: string) =>
  request<{ url?: string }>(t, `/agent/mcp/${encodeURIComponent(name)}/login`, { method: 'POST' })
/** 「用户自带 Key」型连接器:Key 只存本机 connector-auth.json;返回重连后的状态。 */
export const mcpSetKey = (t: EngineTarget, name: string, key: string) =>
  request<{ status: string; error?: string }>(t, `/agent/mcp/${encodeURIComponent(name)}/key`, { method: 'POST', body: JSON.stringify({ key }) })
/** 断开:删掉本机令牌。 */
/** 「测试连接」:按还没保存的配置连一次、列工具后断开(只在本机引擎)。 */
export const mcpProbe = (t: EngineTarget, config: unknown) =>
  request<{ ok: true; tools: string[] } | { ok: false; error: string; needsLogin?: boolean }>(t, '/agent/mcp/probe', { method: 'POST', body: JSON.stringify({ config }) }, { timeoutMs: 45000 })
export const mcpLogout = (t: EngineTarget, name: string) =>
  request<Record<string, never>>(t, `/agent/mcp/${encodeURIComponent(name)}/logout`, { method: 'POST' })

// ── WeChat Remote（本地后端）──
export interface WechatStatusResponse {
  enabled: boolean
  runtime: Array<{ accountId: string; running: boolean; peers: number }>
  bindings: Array<{
    id: string
    account_id: string
    peer_id: string | null
    session_id: string
    remote_approval_mode: string
    is_active: boolean
    status: string
    wx_user_id: string | null
    session_title: string | null
  }>
}

export const startWechatLogin = (
  t: EngineTarget,
  input: { session_id?: string; model_id?: string; approval_mode?: string },
) =>
  request<{ loginId: string; qrcode: string; qrcodeImg: string; expiresAt: number }>(t, '/agent/wechat/login/start', {
    method: 'POST',
    body: JSON.stringify(input),
  })

export const pollWechatLogin = (t: EngineTarget, loginId: string) =>
  request<{ status: string; accountId?: string; sessionId?: string; detail?: string }>(
    t,
    `/agent/wechat/login/status?loginId=${encodeURIComponent(loginId)}`,
  )

export const getWechatStatus = (t: EngineTarget) =>
  request<WechatStatusResponse>(t, '/agent/wechat/status')

export const disconnectWechat = (t: EngineTarget, accountId: string) =>
  request<{ ok: boolean }>(t, '/agent/wechat/disconnect', {
    method: 'POST',
    body: JSON.stringify({ account_id: accountId }),
  })

/** 「微信远程」Project 下的会话(connected=正在连接的那个)。 */
export interface WechatProjectSession {
  id: string
  title: string
  updated_at: string | number | null
  connected: boolean
  agentSlug?: string | null
}

/** 列出微信 Project(~/Tangu/webot)下的会话,供主界面选择「正在连接的 session」。 */
export const listWechatSessions = (t: EngineTarget) =>
  request<{ sessions: WechatProjectSession[] }>(t, '/agent/wechat/sessions').then((r) => r.sessions)

/** 切换「正在连接的 session」(微信 bot 收到的消息改走该会话)。 */
export const setWechatConnectedSession = (t: EngineTarget, sessionId: string) =>
  request<{ ok: boolean }>(t, '/agent/wechat/connect', { method: 'POST', body: JSON.stringify({ session_id: sessionId }) })

/** 设置某微信会话使用的 Normal Agent。 */
export const setWechatSessionAgent = (t: EngineTarget, sessionId: string, agentSlug: string) =>
  request<{ ok: boolean }>(t, '/agent/wechat/session-agent', { method: 'POST', body: JSON.stringify({ session_id: sessionId, agent_slug: agentSlug }) })

/** 在微信 Project 下新建会话并(默认)切为正在连接。 */
export const createWechatSession = (t: EngineTarget, title?: string) =>
  request<{ sessionId: string }>(t, '/agent/wechat/sessions/new', { method: 'POST', body: JSON.stringify({ title }) }).then((r) => r.sessionId)

// ── 多通道(Channels:微信/Telegram/QQ + 插件通道;本地后端)──
export type { ChannelKind } from '../types'

export interface ChannelPairing { code: string; expiresAt: number }

export interface ChannelStatus {
  kind: ChannelKind
  enabled: boolean
  sessions: boolean
  agentSlug: string
  modelId: string
  imageModelId: string
  ttsModelId: string
  ttsVoice: string
  approvalMode: string
  inboxForward: { enabled: boolean; senders: 'all' | string[] }
  credentials: { botTokenSet: boolean; appIdSet: boolean; appSecretSet: boolean; appId: string }
  runtime: Array<{ accountId: string; running: boolean; peers?: number; label?: string }>
  connectedSessionId: string | null
  /** 活跃绑定的账号 id(断开连接用;runtime[0] 未必是活跃绑定的账号)。 */
  accountId: string | null
  peerBound: boolean
  paired?: boolean
  pairingSupported?: boolean
  /** When the engine's current pairing code expires (epoch ms); null = no valid code. */
  pairingExpiresAt?: number | null
  groupReleased?: boolean
  workspace: string
  /** 插件通道(引擎插件 ctx.registerChannel)的卡片声明:显示名 / 提示 / 凭据字段。内置通道没有。 */
  plugin?: {
    name: { zh: string; en: string }
    hint: { zh: string; en: string } | null
    fields: Array<{ key: 'appId' | 'appSecret' | 'botToken'; label: { zh: string; en: string }; secret: boolean }>
    /** 每 peer 一条绑定 + 一个会话。旧引擎没有这个字段。 */
    multiPeer?: boolean
    /** 通道归属(引擎按发现目录记,不是插件自报)。旧引擎没有这个字段。 */
    owner?: { engine: string; bundle: string | null } | null
  }
}

export interface ChannelConfigPatch {
  enabled?: boolean
  sessions?: boolean
  agentSlug?: string
  modelId?: string
  imageModelId?: string
  ttsModelId?: string
  ttsVoice?: string
  approvalMode?: string
  inboxForward?: { enabled: boolean; senders: 'all' | string[] }
  botToken?: string
  appId?: string
  appSecret?: string
}

/** Tangu for Chrome 扩展:桥的状态 + 连接码(连接码即配对凭据,只走带鉴权的本机引擎接口)。 */
export interface BrowserExtensionStatus {
  enabled: boolean; port: number; listening: boolean; error: string; connected: boolean
  clients: Array<{ version: string; connectedAt: number }>; extensionId: string; extensionDir: string; code: string
  /** 最近一次连上来的扩展;从没连上过 = null(设置页据此显示「未安装」)。旧引擎没有这个字段。 */
  lastClient?: { version: string; at: number } | null
}
// 都带超时:引擎挂住不回时,轮询不叠请求、换码按钮不会永远置灰
export const getBrowserExtension = (t: EngineTarget) =>
  request<BrowserExtensionStatus>(t, '/agent/browser-extension', undefined, { timeoutMs: 5000 })
export const resetBrowserExtensionCode = (t: EngineTarget) =>
  request<BrowserExtensionStatus>(t, '/agent/browser-extension/reset-code', { method: 'POST', body: '{}' }, { timeoutMs: 10000 })

/** 按网站放行(12-07):Tangu 在这些网站上点击 / 输入 / 按键 / 后退不再问。名单读不了时引擎回 500(unreadable),由调用方照实说。 */
export interface BrowserSiteGrant { origin: string; grantedAt: string }
export const listBrowserSites = (t: EngineTarget) =>
  request<{ sites: BrowserSiteGrant[] }>(t, '/agent/browser-extension/sites', undefined, { timeoutMs: 5000 })
export const revokeBrowserSite = (t: EngineTarget, origin: string) =>
  request<{ removed: boolean; sites: BrowserSiteGrant[] }>(t, `/agent/browser-extension/sites?origin=${encodeURIComponent(origin)}`, { method: 'DELETE' }, { timeoutMs: 5000 })

export const listChannels = (t: EngineTarget) =>
  request<{ available: boolean; channels: ChannelStatus[]; ownerNoticeEnabled?: boolean }>(t, '/agent/channels')

export const saveChannelConfig = (t: EngineTarget, kind: ChannelKind, patch: ChannelConfigPatch) =>
  request<{ ok: boolean }>(t, `/agent/channels/${kind}/config`, { method: 'PUT', body: JSON.stringify(patch) })

export const connectChannel = (t: EngineTarget, kind: ChannelKind) =>
  request<{ ok: boolean; accountId: string; label: string; sessionId: string; pairing?: ChannelPairing }>(t, `/agent/channels/${kind}/connect`,
    { method: 'POST', body: JSON.stringify({ showsPairingCode: true }) })

export const newChannelPairing = (t: EngineTarget, kind: ChannelKind) =>
  request<ChannelPairing>(t, `/agent/channels/${kind}/pairing`, { method: 'POST', body: '{}' }, { timeoutMs: 10000 })

export const disconnectChannel = (t: EngineTarget, kind: ChannelKind, accountId?: string) =>
  request<{ ok: boolean }>(t, `/agent/channels/${kind}/disconnect`, { method: 'POST', body: JSON.stringify({ account_id: accountId }) })

export const newChannelSession = (t: EngineTarget, kind: ChannelKind, title?: string) =>
  request<{ sessionId: string }>(t, `/agent/channels/${kind}/sessions/new`, { method: 'POST', body: JSON.stringify({ title }) }).then((r) => r.sessionId)

/** 把某会话切为该通道「正在连接」的会话。 */
export const setChannelConnectedSession = (t: EngineTarget, kind: ChannelKind, sessionId: string) =>
  request<{ ok: boolean }>(t, `/agent/channels/${kind}/connect-session`, { method: 'POST', body: JSON.stringify({ session_id: sessionId }) })

// ── Normal Agent（本地自定义人格;仅本地后端可用,云端返回 404 → 调用方降级空列表）──
/** 读失败 / 返回形状不对就抛(读失败 ≠ 空名册);要「失败当空」的调用方用 listAgents。 */
export const readAgents = (t: EngineTarget) =>
  request<{ agents: NormalAgentDef[]; approvalCap?: string }>(t, '/agent/agents').then((r) => {
    if (!Array.isArray(r?.agents)) throw new Error('Unexpected agent list response')
    noteApprovalCap(r.approvalCap)
    return r.agents
  })
export const listAgents = (t: EngineTarget) => readAgents(t).catch(() => [] as NormalAgentDef[])

/** 分身清单(本机引擎;旧引擎 / 云端 → 空)。不带 slug = 全部。 */
export const listStandIns = (t: EngineTarget, slug?: string) =>
  request<{ standIns: StandInInfo[] }>(t, slug ? `/agent/agents/${encodeURIComponent(slug)}/stand-ins` : '/agent/stand-ins').then((r) => r.standIns || []).catch(() => [] as StandInInfo[])

/** toolsMode/toolsList 传 null=显式清除(JSON 会剔掉 undefined 键=保留旧值)。 */
export const saveAgentDef = (t: EngineTarget, def: Omit<Partial<NormalAgentDef>, 'toolsMode' | 'toolsList' | 'enabledSkillIds' | 'enabledMcpServers'> & { enabledSkillIds?: string[] | null; enabledMcpServers?: string[] | null; toolsMode?: 'allow' | 'deny' | null; toolsList?: string[] | null }, slug?: string) =>
  request<{ agent: NormalAgentDef }>(
    t,
    slug ? `/agent/agents/${encodeURIComponent(slug)}` : '/agent/agents',
    { method: slug ? 'PATCH' : 'POST', body: JSON.stringify(def) },
  ).then((r) => r.agent)

/** 内置 Agent 的指令有新版本、而用户改过:配置页上方的提示(引擎 agents/builtinBaseline.ts)。没有 / 旧引擎 / 云端 / 远端 → null。 */
export const getBuiltinUpdate = (t: EngineTarget, slug: string) =>
  request<{ update: BuiltinUpdate | null }>(t, `/agent/agents/${encodeURIComponent(slug)}/builtin-update`).then((r) => r.update ?? null).catch(() => null)
/** 保留我的(keep:只记下看过这版)/ 换成新默认(adopt)。token = 上面那份提示带的;现状变了引擎回 409,调用方重读提示。 */
export const resolveBuiltinUpdate = (t: EngineTarget, slug: string, action: 'keep' | 'adopt', token: string) =>
  request<{ agent: NormalAgentDef | null }>(t, `/agent/agents/${encodeURIComponent(slug)}/builtin-update`, { method: 'POST', body: JSON.stringify({ action, token }) }).then((r) => r.agent)

/** 本机引擎:整份进回收站(trashId),私聊缺省归档、deleteChats 连私聊一起删;云端引擎直接删、不回 trashId。 */
export const deleteAgentDef = (t: EngineTarget, slug: string, opts?: { deleteChats?: boolean }) =>
  request<{ ok: boolean; trashId?: string }>(t, `/agent/agents/${encodeURIComponent(slug)}${opts?.deleteChats ? '?deleteChats=1' : ''}`, { method: 'DELETE' })

/** 卸载确认框逐项列的东西(引擎 services/agentUninstall);blocked 有值 = 不给删。 */
export interface AgentUninstallPreview {
  slug: string; name: string; blocked: 'invalid' | 'default' | 'muse' | null; size: number; chats: number; cloud: boolean
  teams: Array<{ slug: string; name: string; dissolve: boolean }>
  automations: Array<{ id: string; desc: string }>
}
export const agentUninstallPreview = (t: EngineTarget, slug: string) =>
  request<AgentUninstallPreview>(t, `/agent/agents/${encodeURIComponent(slug)}/uninstall-preview`)

/** 回收站(引擎 <tanguHome>/trash/,30 天;只在本机)。restorer='desktop' 的(Forsion 插件)走主进程 trashRestore。 */
export interface TrashEntry {
  id: string; kind: 'agent' | 'skill' | 'plugin' | 'file'; ref: string; name: string; deletedAt: number; size: number
  restorer: 'engine' | 'desktop'; items: Array<{ from: string; stored: string; role?: string }>; extra?: Record<string, unknown>
}
export const listTrash = (t: EngineTarget) => request<{ entries: TrashEntry[]; days: number }>(t, '/agent/trash')
/** opts.rescan:false = 引擎插件的条目放回后先不重扫(连着放几条时,全放回再重扫一次)。 */
export const restoreTrashEntry = (t: EngineTarget, id: string, opts?: { rescan?: boolean }) =>
  request<{ ok: boolean; slug?: string; renamed?: boolean; path?: string; id?: string }>(t, `/agent/trash/${encodeURIComponent(id)}/restore${opts?.rescan === false ? '?rescan=0' : ''}`, { method: 'POST' })
export const purgeTrashEntry = (t: EngineTarget, id: string) => request<{ ok: boolean }>(t, `/agent/trash/${encodeURIComponent(id)}`, { method: 'DELETE' })
export const emptyTrash = (t: EngineTarget) => request<{ ok: boolean; removed: number }>(t, '/agent/trash', { method: 'DELETE' })

/** 改 slug(= 文件夹名)。拒绝时 err.code = 引擎 agentRename.ts 的原因(builtin / exists / cloud_synced / plugin_seeded / busy …)。 */
export const renameAgentDef = (t: EngineTarget, slug: string, next: string) =>
  request<{ agent: NormalAgentDef; warnings: string[] }>(t, `/agent/agents/${encodeURIComponent(slug)}/rename`, { method: 'POST', body: JSON.stringify({ slug: next }) })

/** 工具目录:agent 编辑「工具黑白名单」的可勾选项(名单只约束这批无门禁内置工具)。 */
export const fetchToolCatalog = (t: EngineTarget) =>
  request<{ tools: { name: string; description: string }[] }>(t, '/agent/tool-catalog')
    .then((r) => r.tools).catch(() => [] as { name: string; description: string }[])

/** 上传头像(data URL 或纯 base64;≤1MB;后端写进该 agent 的 Library/ 并设 config.avatar)。 */
export const uploadAgentAvatar = (t: EngineTarget, slug: string, data: string, mimeType: string) =>
  request<{ ok: boolean; avatar: string }>(t, `/agent/agents/${encodeURIComponent(slug)}/avatar`,
    { method: 'POST', body: JSON.stringify({ data, mimeType }) })

/** 删除头像(移除文件并清空 config.avatar)。 */
export const deleteAgentAvatar = (t: EngineTarget, slug: string) =>
  request<{ ok: boolean }>(t, `/agent/agents/${encodeURIComponent(slug)}/avatar`, { method: 'DELETE' })

export { canChoosePortrait, displayAvatar, displayAccountOf, portraitKey, portraitPreference } from './musePortrait'

/** 拉头像为 object URL(带鉴权;无/失败返回 null)。调用方负责 URL.revokeObjectURL。 */
export async function fetchAgentAvatar(t: EngineTarget, slug: string): Promise<string | null> {
  try {
    const path = `/agent/agents/${encodeURIComponent(slug)}/avatar`
    // 组织成员页:引擎不对账号开放头像接口,那边的 Agent 也没有自己上传的头像(上传同样不开放)。内置 Agent 用随包的那张,不发请求
    if (memberEngineRefuses(t, path)) {
      const { BUILTIN_AVATARS } = await import('../../../../tangu-agent/src/contracts/builtinAvatarData')
      const data = Object.hasOwn(BUILTIN_AVATARS, slug) ? BUILTIN_AVATARS[slug] : null
      if (!data) return null
      return URL.createObjectURL(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: 'image/webp' }))
    }
    const r = await blobFetch(t, `${t.base}${path}`)
    if (!r.ok) return null
    return URL.createObjectURL(await r.blob())
  } catch { return null }
}

/** 列表顺序 + 默认 agent。 */
export const getAgentsMeta = (t: EngineTarget) =>
  request<AgentsMeta>(t, '/agent/agents-meta').catch(() => ({ order: [], defaultSlug: 'xyra' } as AgentsMeta))
export const putAgentsMeta = (t: EngineTarget, patch: Partial<AgentsMeta>) =>
  request<AgentsMeta>(t, '/agent/agents-meta', { method: 'PUT', body: JSON.stringify(patch) })

// 某 agent 的 MEMORY / LOG(按 slug 读其文件夹)。读取失败必须显式呈现，禁止假空白后覆盖。
export interface AgentMemorySource { kind: string; sessionId?: string; messageId?: string; runId?: string }
export interface AgentMemoryEntry { id: string; content: string; source: AgentMemorySource; evidenceIds: string[]; createdAt: number; updatedAt: number }
export interface AgentMemorySnapshot {
  version: string; content: string; entries: AgentMemoryEntry[]; updatedAt: number
  tombstones: Array<{ id: string; forgottenAt: number }>
  /** 本机:插件模式记下的条目按来源(p.<哈希>)在常驻、详情、归档里各几条。 */
  pluginSources?: Record<string, number>
  /** 云端(网页 / 手机)= 桌面同步上来的那份:能改(按 version 比对交换),没有版本记录与 Dream。 */
  cloud?: boolean
  /** 本机名、系统、账号里别台的名字(按条标适用范围,tangu-agent contracts/deviceTags.ts);老引擎 / 云端没有。 */
  deviceTags?: { self: string | null; os: 'macOS' | 'Windows' | 'Linux' | null; others: string[] }
}
export interface AgentMemoryRevision { version: string; createdAt: number; source: AgentMemorySource; content: string }
export interface AgentMemoryDreamConfig { enabled: boolean; modelId: string; timeoutMs: number; maxOutputTokens: number; intervalHours: number }
export interface AgentMemoryDreamStatus {
  state: 'idle' | 'running' | 'cancelling' | 'completed' | 'skipped' | 'failed' | 'cancelled'
  running: boolean; detail?: string; startedAt?: string; finishedAt?: string; calls?: number
}
export interface AgentMemoryDream { config: AgentMemoryDreamConfig; status: AgentMemoryDreamStatus; candidates: number }
const agentMemoryPath = (slug: string) => `/agent/agents/${encodeURIComponent(slug)}/memory`
export const getAgentMemorySnapshot = (t: EngineTarget, slug: string) => request<AgentMemorySnapshot>(t, agentMemoryPath(slug))
export const getAgentMemory = (t: EngineTarget, slug: string) =>
  getAgentMemorySnapshot(t, slug).then((r) => r.content)
export const putAgentMemory = (t: EngineTarget, slug: string, content: string, expectedVersion: string) =>
  request<AgentMemorySnapshot>(t, agentMemoryPath(slug), { method: 'PUT', body: JSON.stringify({ content, expectedVersion }) })
/** 清掉某个插件在这个 Agent 本机记忆里记下的条目(source = 行尾记号里的 p.<哈希>):常驻、详情、归档,和该插件模式会话的待整理候选。
 *  只清本机这份(Agent 同步封着时别的设备不受影响);共用默认 Agent 记忆的回 409 SHARED_MEMORY。每条单独落盘,可能部分成功:看 failed。 */
export const forgetAgentMemorySource = (t: EngineTarget, slug: string, source: string) =>
  request<AgentMemorySnapshot & { removed: number; failed: number; candidates: number }>(t, `/agent/agents/${encodeURIComponent(slug)}/memory/forget-source`, { method: 'POST', body: JSON.stringify({ source }) })

export const mutateAgentMemoryEntry = (t: EngineTarget, slug: string, body: { action: 'add' | 'update' | 'forget'; id?: string; fact?: string; expectedVersion: string; /** 不给 = 新的一条是所有设备;改一条沿用原标签 */ appliesTo?: 'all' | 'this-computer' | 'this-os'; /** 只跟 forget 走:遗忘理由(帮助改进 P3,枚举) */ reason?: 'wrong' | 'stale' | 'unwanted' | 'duplicate' }) =>
  request<AgentMemorySnapshot>(t, `${agentMemoryPath(slug)}/entries`, { method: 'POST', body: JSON.stringify(body) })
/** 把一条 Agent 记忆交给所有 Agent:原句追加进 human/AGENT.md,写成后才从这位的记忆里拿掉;409 = 读出之后改过(两边都没动)。只在宿主本机。 */
export const promoteAgentMemoryEntry = (t: EngineTarget, slug: string, body: { id: string; expectedVersion: string }) =>
  request<{ agentMd: { version: string }; memoryVersion: string }>(t, `${agentMemoryPath(slug)}/promote`, { method: 'POST', body: JSON.stringify(body) })
// 画像(human/SOUL.md)的条目:列表项一行一条;version 是前 12 位。只在宿主本机(远端 403 HUMAN_REMOTE_DENIED,云端 404 HUMAN_LOCAL_ONLY)。
export interface HumanPortrait { version: string; entries: Array<{ id: string; content: string }>; chars: number; limit: number }
export const getHumanPortrait = (t: EngineTarget) => request<HumanPortrait>(t, '/agent/human/SOUL.md/entries')
export const mutateHumanPortraitEntry = (t: EngineTarget, body: { action: 'add' | 'forget'; id?: string; fact?: string; expectedVersion: string }) =>
  request<{ version: string; entries: HumanPortrait['entries']; entry?: { id: string; content: string } }>(t, '/agent/human/SOUL.md/entries', { method: 'POST', body: JSON.stringify(body) })
// 搬家卡:把各 Agent 记忆里关于这个人的事挪进画像。人点了才扫(scan 立刻返回,进度看 scanning);只在宿主本机。
export interface PortraitMoveItem { id: string; memorySlug: string; agents: string[]; content: string; fact: string; state: 'pending' | 'moving' | 'moved' }
export interface PortraitMoveView { items: PortraitMoveItem[]; scannedAt: number | null; missed: string[]; scanning: { done: number; total: number } | null; scanError: string | null }
export const getPortraitMove = (t: EngineTarget) => request<PortraitMoveView>(t, '/agent/human/SOUL.md/move')
export const scanPortraitMove = (t: EngineTarget) => request<PortraitMoveView>(t, '/agent/human/SOUL.md/move/scan', { method: 'POST' })
export const decidePortraitMove = (t: EngineTarget, id: string, decision: 'move' | 'keep' | 'undo') =>
  request<PortraitMoveView>(t, `/agent/human/SOUL.md/move/items/${encodeURIComponent(id)}`, { method: 'POST', body: JSON.stringify({ decision }) })
// 后台整理(Dream)因为画像满了、记在各 Agent 那里的条目(11-09):画像页提示一句,点开看是哪几条;只在宿主本机。
export interface PortraitOverflowItem { agent: string; fact: string; at: number }
export const getPortraitOverflow = (t: EngineTarget) => request<{ items: PortraitOverflowItem[] }>(t, '/agent/human/SOUL.md/overflow')
export const dismissPortraitOverflow = (t: EngineTarget) => request<{ items: PortraitOverflowItem[] }>(t, '/agent/human/SOUL.md/overflow/dismiss', { method: 'POST' })

// ── 记忆分层(11-09 第二步):常驻 / 详情、后台整理(配了后台模型才有)、整理记录(整次撤销)、图钉。只在宿主本机 ──
export type MemoryOrganizeOutcome =
  | { status: 'organized'; moved: number; archived: number; before: { count: number; chars: number }; after: { count: number; chars: number }; recordId?: string }
  | { status: 'skipped'; reason: 'no_model' | 'under' | 'nothing' | 'busy' | 'cooldown' | 'rejected' | 'conflict' | 'failed'; detail?: string }
export interface MemoryOrganizeRecord { id: string; at: number; moved: number; archived: number; topics: string[]; before?: { count: number; chars: number }; after?: { count: number; chars: number }; undoneAt?: number }
export interface MemoryOrganizeView { available: boolean; running: boolean; last: { at: number; outcome: MemoryOrganizeOutcome } | null; history: MemoryOrganizeRecord[] }
export type MemoryAuthor = 'user' | 'agent' | 'import'
export interface AgentMemoryLayers {
  version: string; residentChars: number; limit: number
  resident: Array<{ id: string; text: string; pinned: boolean; by: MemoryAuthor; shadowed: boolean }>
  topics: Array<{ key: string; title: string; about: string; path: string; entries: Array<{ id: string; text: string; by: MemoryAuthor }> }>
  archive: { key: string; title: string; path: string; entries: Array<{ id: string; text: string; by: MemoryAuthor }> } | null
  organize: MemoryOrganizeView
}
export const getPortraitOrganize = (t: EngineTarget) => request<MemoryOrganizeView>(t, '/agent/human/SOUL.md/organize')
/** 手点整理要等后台模型:时限 = 引擎一次整理调用的截止(memoryOrganize 的 ORGANIZE_CALL_DEADLINE_MS,300 秒)+ 10 秒,两边一起改。 */
const ORGANIZE_TIMEOUT_MS = 310_000;
export const runPortraitOrganize = (t: EngineTarget) => request<MemoryOrganizeOutcome>(t, '/agent/human/SOUL.md/organize', { method: 'POST' }, { timeoutMs: ORGANIZE_TIMEOUT_MS })
export const undoPortraitOrganize = (t: EngineTarget, id: string) => request<{ id: string; undoneAt: number }>(t, `/agent/human/SOUL.md/organize/${encodeURIComponent(id)}/undo`, { method: 'POST' })
/** 按原句钉住 / 取消;详情里的那条钉住 = 挪回常驻。回来的是整份画像。 */
export const pinPortraitEntry = (t: EngineTarget, body: { fact: string; pinned: boolean; expectedVersion: string }) =>
  request<{ content: string; version: string }>(t, '/agent/human/SOUL.md/pin', { method: 'POST', body: JSON.stringify(body) })
export const getAgentMemoryLayers = (t: EngineTarget, slug: string) => request<AgentMemoryLayers>(t, `${agentMemoryPath(slug)}/layers`)
export const runAgentMemoryOrganize = (t: EngineTarget, slug: string) => request<MemoryOrganizeOutcome>(t, `${agentMemoryPath(slug)}/organize`, { method: 'POST' }, { timeoutMs: ORGANIZE_TIMEOUT_MS })
export const undoAgentMemoryOrganize = (t: EngineTarget, slug: string, id: string) =>
  request<{ id: string; undoneAt: number; changed: string[] }>(t, `${agentMemoryPath(slug)}/organize/${encodeURIComponent(id)}/undo`, { method: 'POST' })
export const pinAgentMemoryEntry = (t: EngineTarget, slug: string, body: { id: string; pinned: boolean; expectedVersion?: string }) =>
  request<{ ok: true }>(t, `${agentMemoryPath(slug)}/pin`, { method: 'POST', body: JSON.stringify(body) })

// ── 从其他 AI 导入(11-03,引擎 services/externalImport;只许本机)──
export type ImportTool = 'claude-code' | 'codex' | 'gemini-cli' | 'hermes' | 'cursor' | 'windsurf' | 'pasted'
/** agent / counts.instructions / persona / writes:导入到这个 Agent(12-18 I2)时才有;writes 里 kind = skill 的 name 是实际落地的技能文件夹名。 */
export interface ImportLedger { id: string; at: number; sources: ImportTool[]; counts: Record<'person' | 'agent' | 'project' | 'skill', number> & { instructions?: number; persona?: number }; undoneAt?: number; kept?: string[]; agent?: string; writes?: Array<{ kind: string; name?: string }> }
export interface ImportScan { tools: Array<{ id: ImportTool; about: number; rules: number; project: number; notes: number; skills: number }>; fresh: number; freshTools: ImportTool[]; last: ImportLedger | null }
export interface ImportPlanItem { id: string; text: string; dest: 'person' | 'agent' | 'project' | 'past' | 'blocked' | 'instructions' | 'persona'; project?: string; sources: ImportTool[]; flags: Array<'merged' | 'sensitive' | 'known' | 'conflict' | 'forgotten' | 'noRoom'>; conflictWith?: string; checked: boolean; locked: boolean; cost?: number }
export interface ImportPlanSkill { key: string; tool: ImportTool; name: string; target: string; description: string; scripts: number; files: number; flags: Array<'renamed' | 'mentions-other' | 'too-big'>; checked: boolean; locked: boolean }
export interface ImportNotice { tool: ImportTool; kind: 'too-many' | 'persona' | 'truncated'; path: string; count?: number; project?: string }
/** 画像的账(11-09):现在多少字、上限、还能放多少(引擎已扣掉新开那一节的标题);旧引擎没有这一项。 */
export interface ImportPortraitBudget { chars: number; limit: number; room: number }
export interface ImportPlan { id: string; createdAt: number; target?: 'agent'; items: ImportPlanItem[]; skills: ImportPlanSkill[]; notices: ImportNotice[]; missed: number; portrait?: ImportPortraitBudget }
export interface ImportPlanView { state: 'idle' | 'running' | 'done' | 'error'; done: number; total: number; plan: ImportPlan | null; error: string | null; target?: 'agent' }
export const scanImport = (t: EngineTarget) => request<ImportScan>(t, '/agent/import/scan')
export const getImportPlan = (t: EngineTarget) => request<ImportPlanView>(t, '/agent/import/plan')
export const startImportPlan = (t: EngineTarget, body: { tools: ImportTool[]; pasted?: string; lang: 'zh' | 'en'; target?: 'agent' }) =>
  request<ImportPlanView>(t, '/agent/import/plan', { method: 'POST', body: JSON.stringify(body) })
export const applyImport = (t: EngineTarget, body: { planId: string; items: Array<{ id: string; text?: string }>; skills: string[]; agent?: string; memory?: boolean }) =>
  request<{ ledger: ImportLedger; skipped: number }>(t, '/agent/import/apply', { method: 'POST', body: JSON.stringify(body) })
/** 导入到这个 Agent:「填进这一页」时持有那份单(只在引擎内存里),放弃草稿时释放。 */
export const holdImport = (t: EngineTarget, planId: string) => request<{ ok: true }>(t, '/agent/import/hold', { method: 'POST', body: JSON.stringify({ planId }) })
export const releaseImport = (t: EngineTarget, planId: string) => request<{ ok: true }>(t, '/agent/import/release', { method: 'POST', body: JSON.stringify({ planId }) })
export const undoImport = (t: EngineTarget, id: string) => request<ImportLedger>(t, '/agent/import/undo', { method: 'POST', body: JSON.stringify({ id }) })
export const ignoreImport = (t: EngineTarget) => request<{ ok: true }>(t, '/agent/import/ignore', { method: 'POST' })
export const listAgentMemoryRevisions = (t: EngineTarget, slug: string) =>
  request<{ revisions: AgentMemoryRevision[] }>(t, `${agentMemoryPath(slug)}/revisions`).then((r) => r.revisions)
export const restoreAgentMemory = (t: EngineTarget, slug: string, version: string, expectedVersion: string) =>
  request<AgentMemorySnapshot>(t, `${agentMemoryPath(slug)}/restore`, { method: 'POST', body: JSON.stringify({ version, expectedVersion }) })
export const getAgentMemoryDream = (t: EngineTarget, slug: string) => request<AgentMemoryDream>(t, `${agentMemoryPath(slug)}/dream`)
export const configureAgentMemoryDream = (t: EngineTarget, slug: string, patch: Partial<AgentMemoryDreamConfig>) =>
  request<AgentMemoryDream>(t, `${agentMemoryPath(slug)}/dream`, { method: 'PUT', body: JSON.stringify(patch) })
export const startAgentMemoryDream = (t: EngineTarget, slug: string) =>
  request<{ status: AgentMemoryDreamStatus }>(t, `${agentMemoryPath(slug)}/dream`, { method: 'POST' }).then((r) => r.status)
export const cancelAgentMemoryDream = (t: EngineTarget, slug: string) =>
  request<{ status: AgentMemoryDreamStatus }>(t, `${agentMemoryPath(slug)}/dream`, { method: 'DELETE' }).then((r) => r.status)
export const listAgentLogDates = (t: EngineTarget, slug: string) =>
  request<{ dates: string[] }>(t, `/agent/agents/${encodeURIComponent(slug)}/logs`).then((r) => r.dates)
export const getAgentLogSnapshot = (t: EngineTarget, slug: string, date: string) =>
  request<{ date: string; content: string; version: string; readonly?: boolean }>(t, `/agent/agents/${encodeURIComponent(slug)}/log?date=${encodeURIComponent(date)}`)
export const getAgentLog = (t: EngineTarget, slug: string, date: string) =>
  getAgentLogSnapshot(t, slug, date).then((r) => r.content)
export const putAgentLog = (t: EngineTarget, slug: string, date: string, content: string, expectedVersion: string) =>
  request<{ ok: boolean }>(t, `/agent/agents/${encodeURIComponent(slug)}/log?date=${encodeURIComponent(date)}`, { method: 'PUT', body: JSON.stringify({ content, expectedVersion }) })

// 某 agent 的 Library 文件(列表 / 读 / 写 / 删;用 agent 自身 slug)。
export type AgentLibraryFile = { name: string; size: number; isBinary: boolean; mtimeMs: number }
export const listAgentLibrary = (t: EngineTarget, slug: string) =>
  request<{ files: AgentLibraryFile[] }>(t, `/agent/agents/${encodeURIComponent(slug)}/library`).then((r) => r.files).catch(() => [] as AgentLibraryFile[])
export const getAgentLibraryFile = (t: EngineTarget, slug: string, name: string) =>
  request<{ name: string; isBinary: boolean; content?: string; dataBase64?: string; mimeType?: string }>(
    t, `/agent/agents/${encodeURIComponent(slug)}/library/file?name=${encodeURIComponent(name)}`)
export const putAgentLibraryFile = (t: EngineTarget, slug: string, name: string, body: { content?: string; dataBase64?: string; isBinary?: boolean }) =>
  request<{ ok: boolean; name: string }>(t, `/agent/agents/${encodeURIComponent(slug)}/library/file`, { method: 'POST', body: JSON.stringify({ name, ...body }) })
export const deleteAgentLibraryFile = (t: EngineTarget, slug: string, name: string) =>
  request<{ ok: boolean }>(t, `/agent/agents/${encodeURIComponent(slug)}/library/file?name=${encodeURIComponent(name)}`, { method: 'DELETE' })

// 某 agent 的进化记录(HARNESS.md 条目 + 本机编辑史;journal 不跨设备同步)。
export type HarnessEntry = { id: string; kind: string; title: string; body: string; evidence?: string; createdAt: string; updatedAt: string; version: number; /** kind 'equip':收起的工具 / 技能 */ tools?: string[]; skills?: string[] }
/** by = 不是 agent 自己在对话里写的改动:'historian' 后台复盘的提名直接采纳,'muse' 用量巡检后代为收起,'user' 用户在面板上采纳的候选;缺省 = agent 自己(或面板 / 撤销卡)。 */
export type HarnessJournalLine = { ts: string; rev?: string; action: 'upsert' | 'delete' | 'rollback'; entryId: string; before: HarnessEntry | null; after: HarnessEntry | null; by?: string; /** 写下这一笔的会话(对话里的留痕按它认「这段对话之后后台写的」)。 */ sessionId?: string }
/** 一条候选的去处:needsUser = 带网址、命令或权限字眼,只等用户点头(/refine 不取);adoptable = 面板能不能直接采纳(装备建议不能)。 */
export type HarnessCandidate = { line: string; needsUser: boolean; adoptable: boolean }
/** candidates = 候选收件箱的原始行 `- [YYYY-MM-DD s:xxxx] 正文`(只读);candidateItems = 同一批行逐条带上去处。旧引擎两个键都可能没有。 */
export const getAgentHarness = (t: EngineTarget, slug: string) =>
  request<{ entries: HarnessEntry[]; journal: HarnessJournalLine[]; candidates?: string[]; candidateItems?: HarnessCandidate[]; readonly?: boolean }>(t, `/agent/agents/${encodeURIComponent(slug)}/harness`)
/** 对一条候选点「采纳 / 丢弃」。line = 读到的那一行原文(身份)。失败时 err.code:HARNESS_CANDIDATE_GONE(404,已经不在了)/ _FULL / _TOO_LONG / _EQUIP。 */
export const resolveHarnessCandidate = (t: EngineTarget, slug: string, line: string, action: 'adopt' | 'dismiss') =>
  request<{ ok: boolean; entry: HarnessEntry | null }>(t, `/agent/agents/${encodeURIComponent(slug)}/harness/candidate`, { method: 'POST', body: JSON.stringify({ line, action }) })
/** expectRev = 对话里更新卡带回的那一行编辑史:条目之后又改过 → 引擎回 409,不会撤掉后来的修改。面板里的「撤销最近一次改动」不带。 */
export const rollbackHarnessEntry = (t: EngineTarget, slug: string, id: string, expectRev?: string) =>
  request<{ ok: boolean; entry: HarnessEntry | null }>(t, `/agent/agents/${encodeURIComponent(slug)}/harness/rollback`, { method: 'POST', body: JSON.stringify({ id, ...(expectRev ? { expectRev } : {}) }) })

// 全局用户画像 USER.md。
export const getUserProfile = (t: EngineTarget) =>
  request<{ content: string }>(t, '/agent/user-profile').then((r) => r.content).catch(() => '')
export const putUserProfile = (t: EngineTarget, content: string) =>
  request<{ ok: boolean }>(t, '/agent/user-profile', { method: 'PUT', body: JSON.stringify({ content }) })

// ── 统一插件(设置 → 插件):列表 / 启用 / 设置(全局或按 agent)/ image-list 文件 ──
export type PluginField =
  | { key: string; type: 'toggle'; label: string; labelEn?: string; help?: string; helpEn?: string; default?: boolean }
  | { key: string; type: 'text' | 'textarea'; label: string; labelEn?: string; help?: string; helpEn?: string; default?: string; placeholder?: string; secret?: boolean }
  | { key: string; type: 'number'; label: string; labelEn?: string; help?: string; helpEn?: string; default?: number; min?: number; max?: number }
  | { key: string; type: 'select'; label: string; labelEn?: string; help?: string; helpEn?: string; default?: string; options: Array<{ value: string; label: string; labelEn?: string }> }
  | { key: string; type: 'image-list'; label: string; labelEn?: string; help?: string; helpEn?: string; itemFields: PluginField[] }
  // ── P3 声明式主题面板 DSL:展示/结构件(无设置值)。Tangu 渲染端用统一 token 渲染 → 天然继承
  //    主题/明暗/扁平,零样式泄漏。详见 desktop/PLUGIN_UI_CONTRACT.md。 ──
  | { key: string; type: 'section'; label: string; labelEn?: string; help?: string; helpEn?: string }
  | { key: string; type: 'note'; label: string; labelEn?: string; tone?: 'info' | 'warn' | 'success' }
  | { key: string; type: 'link'; label: string; labelEn?: string; url: string }
export type PluginInfo = {
  id: string; name: string; nameEn?: string; description: string; descriptionEn?: string;
  iconUrl?: string;
  scopes: Array<'global' | 'agent'>; settings: { fields: PluginField[] } | null; source: 'builtin' | 'folder'; enabled: boolean
  /** 磁盘上换了代码却没法热换(包里有 CommonJS / 自带 node_modules,或运行时没有模块钩子而入口有相对引入):
   *  老实例还在跑,重启后端才换上新版。 */
  needsRestart?: boolean
  /** 此刻在不在跑(2026-10-02 起的引擎才给;缺省按 enabled)。开着但前置没齐 → false。 */
  active?: boolean
  version?: string
  requiresPlugins?: Array<{ id: string; minVersion?: string }>
  /** 开着却因前置没齐而休眠时才给:缺哪些、为什么(missing / version / off / waiting / cycle,同桌面 pluginDeps)。 */
  waitingFor?: Array<{ id: string; reason: 'missing' | 'version' | 'off' | 'waiting' | 'cycle'; minVersion?: string; have?: string }>
  /** 上次 activate 抛错的消息(显式拨一次开关即清)。 */
  lastError?: string
  /** 上一次启动 / 停用超时、还在后台收尾:结束后引擎按开关自动收敛,这期间不会再启动它。 */
  settling?: boolean
  /** 此刻名下注册的工具名(10-19 起的引擎才给;和核心工具撞名的已剔掉)。插件结果卡片只认这里列出的。 */
  tools?: string[]
  /** 在跑的实例过了官方签名判定(10-28 起的引擎才给)。toolResultCards 据此放行官方插件给少数核心工具画卡。 */
  official?: boolean
}
/** 重扫 / 安装的结果。reloadedIds 有 = 引擎会热插拔(10-02 起):原地升级即生效,needsRestart 只剩「没法热换」那几种(见 needsRestart);
 *  旧引擎不给 reloadedIds,只激活全新 id,原地更新一律得重启。 */
export type PluginRescanResult = { addedIds: string[]; reloadedIds?: string[]; removedIds?: string[]; needsRestart: boolean; plugins: PluginInfo[] }
export const listPlugins = (t: EngineTarget) =>
  request<{ plugins?: PluginInfo[] }>(t, '/agent/plugins').then((r) => r.plugins ?? []).catch(() => [] as PluginInfo[])
/** 同 listPlugins,但读失败 / 回的不是插件列表 = null(不知道),不当成空列表(插件拓展升级体检用:读失败 ≠ 工具没了)。 */
export const listPluginsOrNull = (t: EngineTarget): Promise<PluginInfo[] | null> =>
  request<{ plugins?: unknown }>(t, '/agent/plugins', undefined, { timeoutMs: 15_000 })
    .then((r) => (Array.isArray(r?.plugins) ? r.plugins as PluginInfo[] : null), () => null)
/** 引擎此刻能用的全部工具名(`GET /agent/tools` 的 builtins:内置 + 插件,含商店别名);读失败 / 形状不对 = null(不知道)。 */
export const listToolNamesOrNull = (t: EngineTarget): Promise<string[] | null> =>
  request<{ builtins?: unknown }>(t, '/agent/tools', undefined, { timeoutMs: 15_000 })
    .then((r) => (Array.isArray(r?.builtins) && r.builtins.every((x) => !!x && typeof (x as { name?: unknown }).name === 'string')
      ? (r.builtins as { name: string }[]).map((x) => x.name) : null), () => null)
/** 运行期重扫:市场装新插件后即生效(无需重启)。addedIds=新激活的;needsRestart=贡献路由的插件需重启。 */
export const rescanPlugins = (t: EngineTarget) =>
  request<{ ok: boolean } & PluginRescanResult>(t, '/agent/plugins/rescan', { method: 'POST' })
// npm 一条命令装引擎插件(仅 npm: 源)。confirm:true 由本函数代表 UI 已弹确认框;装后后端内联 rescan,返回最新列表。
export const installPluginFromNpm = (t: EngineTarget, spec: string, preferMirror?: boolean) =>
  request<{ ok: boolean; id: string; version: string } & PluginRescanResult>(
    t, '/agent/plugins/install', { method: 'POST', body: JSON.stringify({ spec, preferMirror, confirm: true }) })
/** 引擎对一个带引擎那一半的拓展包的回报(GET / PUT /agent/plugin-addons 的 packages 里一项)。 */
export type PluginAddonPackageReport = {
  folder: string
  id?: string
  extends?: string[]
  nominated: boolean
  has?: { tanguPlugins?: boolean; skills?: boolean; agents?: boolean }
  enginePlugins?: Array<{ id: string; state: string; needsRestart?: boolean; heldBy?: string }>
  tools?: string[]
  skills?: string[]
  mcpServers?: string[]
  skipped?: Array<{ kind: string; name: string; conflictsWith?: PluginAddonConflict }>
  needsRestart?: boolean
}
/** 拓展的工具 / 技能 / MCP 服务没装上时撞上了谁(引擎回报 skipped[].conflictsWith,按白名单解;认不出的丢掉 = 不知道)。
 *  core = Tangu 自带的工具;reserved = 留给 Tangu 的名字;plugin = 某个插件(引擎插件 id,可能没有);addon = 另一个拓展(目录名);
 *  skill = 某处已有的技能(source:builtin / bundle / user / agent / project);user = 你自己加的 MCP 服务;
 *  disabled = 这个名字的技能被停用了;unknown = 引擎也拿不准(读不出来)。 */
export type PluginAddonConflict =
  | { kind: 'core' } | { kind: 'reserved' } | { kind: 'user' } | { kind: 'disabled' } | { kind: 'unknown' }
  | { kind: 'plugin'; plugin?: string }
  | { kind: 'addon'; package: string }
  | { kind: 'skill'; source: string }
const SAFE_NAME = /^[^\u0000-\u001f\u007f]{1,200}$/
export function addonConflictOf(v: unknown): PluginAddonConflict | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined
  const c = v as Record<string, unknown>
  switch (c.kind) {
    case 'core': case 'reserved': case 'user': case 'disabled': case 'unknown': return { kind: c.kind }
    // 引擎的 MCP 撞名写 plugin 键,插件撞名(kind:'plugin' 那一类 skipped)写 name 键
    case 'plugin': {
      const id = typeof c.plugin === 'string' ? c.plugin : typeof c.name === 'string' ? c.name : undefined
      return id && SAFE_NAME.test(id) ? { kind: 'plugin', plugin: id } : { kind: 'plugin' }
    }
    case 'addon': return typeof c.package === 'string' && SAFE_NAME.test(c.package) ? { kind: 'addon', package: c.package } : undefined
    case 'skill': return typeof c.source === 'string' && SAFE_NAME.test(c.source) ? { kind: 'skill', source: c.source } : undefined
    default: return undefined
  }
}
export type PluginAddonsReport = {
  nominated: string[]
  packages: PluginAddonPackageReport[]
  ignored: Array<{ entry: string; reason: string }>
}
/** 点名的结果:'ok' 才算引擎收了;404 = 旧引擎;200 + supported:false = 这种运行方式不装;别的非 200 = 当不支持;没有状态码 = 没连上(可重试)。 */
export type PluginAddonsOutcome =
  | { kind: 'ok'; report: PluginAddonsReport }
  | { kind: 'old-engine' }
  | { kind: 'unsupported'; reason: string }
  | { kind: 'refused'; status: number }
  | { kind: 'unreachable'; error: string }
/** 拓展的引擎那一半(插件二次拓展第 5 期):`addons` 不给 = 探测 / 读回报(GET);给 = 整份替换点名(PUT,目录名原样)。
 *  开关和点名是宿主的策略,不是安全边界,和现有的装插件、开关插件接口同级。 */
export async function pluginAddonsCall(t: EngineTarget, addons?: readonly string[]): Promise<PluginAddonsOutcome> {
  let j: any
  try {
    // 超时 = 没连上(按重试节奏补),不挂死点名那条串行链;PUT 要加载引擎插件,给长一点
    j = await request<any>(t, '/agent/plugin-addons', addons ? { method: 'PUT', body: JSON.stringify({ addons: [...addons] }) } : undefined,
      { timeoutMs: addons ? 30_000 : 15_000 })
  } catch (e) {
    const status = (e as { status?: unknown })?.status
    if (status === 404) return { kind: 'old-engine' }
    if (typeof status === 'number') return { kind: 'refused', status }
    return { kind: 'unreachable', error: e instanceof Error ? e.message : String(e) }
  }
  if (j?.supported === false) return { kind: 'unsupported', reason: typeof j.reason === 'string' ? j.reason : 'unknown' }
  // 读不出来的回报 ≠ 「什么都没装」:当不支持,不当成已装上
  if (j?.supported !== true || !Array.isArray(j.packages) || !Array.isArray(j.nominated) || (addons && j.ok === false)) return { kind: 'refused', status: 200 }
  return {
    kind: 'ok',
    report: {
      nominated: j.nominated.filter((x: unknown): x is string => typeof x === 'string'),
      packages: j.packages.map(addonPackageOf).filter((p: PluginAddonPackageReport | null): p is PluginAddonPackageReport => p !== null),
      ignored: Array.isArray(j.ignored) ? j.ignored.filter((x: any) => x && typeof x.entry === 'string' && typeof x.reason === 'string') : [],
    },
  }
}
const strings = (v: unknown): string[] | undefined => Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : undefined
/** 回报里的一项:形状不对的字段丢掉(不对的 nominated 当没点上),不让一个怪字段把整份当成「装上了」。 */
export function addonPackageOf(p: any): PluginAddonPackageReport | null {
  if (!p || typeof p !== 'object' || typeof p.folder !== 'string') return null
  const has = p.has && typeof p.has === 'object'
    ? { tanguPlugins: p.has.tanguPlugins === true, skills: p.has.skills === true, agents: p.has.agents === true } : undefined
  const enginePlugins = Array.isArray(p.enginePlugins)
    ? p.enginePlugins.filter((e: any) => e && typeof e.id === 'string' && typeof e.state === 'string')
      .map((e: any) => ({ id: e.id, state: e.state, ...(e.needsRestart === true ? { needsRestart: true } : {}), ...(typeof e.heldBy === 'string' ? { heldBy: e.heldBy } : {}) }))
    : undefined
  const skipped = Array.isArray(p.skipped)
    ? p.skipped.filter((x: any) => x && typeof x.kind === 'string' && typeof x.name === 'string')
      .map((x: any) => {
        const conflictsWith = addonConflictOf(x.conflictsWith)
        return { kind: x.kind as string, name: x.name as string, ...(conflictsWith ? { conflictsWith } : {}) }
      })
    : undefined
  return {
    folder: p.folder,
    ...(typeof p.id === 'string' ? { id: p.id } : {}),
    ...(strings(p.extends) ? { extends: strings(p.extends) } : {}),
    nominated: p.nominated === true,
    ...(has ? { has } : {}),
    ...(enginePlugins ? { enginePlugins } : {}),
    ...(strings(p.tools) ? { tools: strings(p.tools) } : {}),
    ...(strings(p.skills) ? { skills: strings(p.skills) } : {}),
    ...(strings(p.mcpServers) ? { mcpServers: strings(p.mcpServers) } : {}),
    ...(skipped ? { skipped } : {}),
    ...(p.needsRestart === true ? { needsRestart: true } : {}),
  }
}
export const setPluginEnabled = (t: EngineTarget, id: string, enabled: boolean) =>
  request<{ ok: boolean; enabled: boolean; active?: boolean; plugins?: PluginInfo[] }>(t, `/agent/plugins/${encodeURIComponent(id)}/enabled`, { method: 'PUT', body: JSON.stringify({ enabled }) })
/** 卸载:引擎先停掉在跑的实例(依赖者先休眠)、注销 meta、清设置/blob;文件夹由桌面侧 IPC 删。
 *  restartRequired:false(10-02 起)= 已运行期撤干净,不用重启;旧引擎给 true / 不给。 */
/** opts.trash:插件文件(用户目录里的)也由引擎挪进回收站,回带 dirName 给主进程撤商店记录;keepSettings:设置原地不动;
 *  bundle:只收这个捆绑包(目录名)内嵌的那份的设置,解析到别处的同 id 不动。 */
export const uninstallPlugin = (t: EngineTarget, id: string, opts?: { trash?: boolean; keepSettings?: boolean; bundle?: string }) => {
  const q = new URLSearchParams({ ...(opts?.trash ? { trash: '1' } : {}), ...(opts?.trash && opts.keepSettings ? { keepSettings: '1' } : {}), ...(opts?.bundle ? { bundle: opts.bundle } : {}) }).toString()
  return request<{ ok: boolean; restartRequired: boolean; trashId?: string; dirName?: string }>(t, `/agent/plugins/${encodeURIComponent(id)}${q ? `?${q}` : ''}`, { method: 'DELETE' })
}
export const getPluginSettings = (t: EngineTarget, id: string, scope: string) =>
  request<{ values: Record<string, any> }>(t, `/agent/plugins/${encodeURIComponent(id)}/settings?scope=${encodeURIComponent(scope)}`).then((r) => r.values)
export const putPluginSettings = (t: EngineTarget, id: string, scope: string, patch: Record<string, any>) =>
  request<{ ok: boolean; values: Record<string, any> }>(t, `/agent/plugins/${encodeURIComponent(id)}/settings?scope=${encodeURIComponent(scope)}`, { method: 'PUT', body: JSON.stringify({ patch }) }).then((r) => r.values)
export type PluginFile = { name: string; size: number; mimeType: string; dataBase64?: string }
export const listPluginFiles = (t: EngineTarget, id: string, scope: string) =>
  request<{ files: PluginFile[] }>(t, `/agent/plugins/${encodeURIComponent(id)}/files?scope=${encodeURIComponent(scope)}`).then((r) => r.files).catch(() => [] as PluginFile[])
export const addPluginFile = (t: EngineTarget, id: string, scope: string, name: string, dataBase64: string) =>
  request<{ ok: boolean; name: string }>(t, `/agent/plugins/${encodeURIComponent(id)}/files?scope=${encodeURIComponent(scope)}`, { method: 'POST', body: JSON.stringify({ name, dataBase64 }) })
export const deletePluginFile = (t: EngineTarget, id: string, scope: string, name: string) =>
  request<{ ok: boolean }>(t, `/agent/plugins/${encodeURIComponent(id)}/files?scope=${encodeURIComponent(scope)}&name=${encodeURIComponent(name)}`, { method: 'DELETE' })

// ── Special Agents（Historian / Muse;本地后端）──
export const getSpecialConfig = (t: EngineTarget) =>
  request<import('../types').SpecialConfigResponse>(t, '/agent/special/config') // 远程来源只回摘要 + remote:true(P1-K10b)

const superListeners = new Set<() => void>()
export function onSuperChange(listener: () => void) {
  superListeners.add(listener)
  return () => { superListeners.delete(listener) }
}
const notifySuperChange = () => superListeners.forEach(listener => listener())
export const superFlags = (t: EngineTarget) =>
  request<{ enabled: string[] }>(t, '/agent/special/super?flags=1')

export const saveSpecialConfig = (t: EngineTarget, patch: { historian?: Partial<SpecialAgentsConfig['historian']>; muse?: Partial<SpecialAgentsConfig['muse']>; memory?: Partial<import('../types').MemoryUpkeepConfig> }) =>
  request<{ config: SpecialAgentsConfig }>(t, '/agent/special/config', { method: 'POST', body: JSON.stringify(patch) }).then((r) => {
    if (patch.muse?.enabled !== undefined) notifySuperChange()
    return r.config
  })

/** 首启引导「认识你的 Agents 团队」答的第一次见面(本机专用;写完 introAt,私聊不再发那张卡)。 */
export const saveMuseIntro = (t: EngineTarget, body: { when?: string; proactivity?: string; focus?: string[]; focusText?: string }) =>
  request<{ ok: boolean; config: SpecialAgentsConfig }>(t, '/agent/special/muse/intro', { method: 'POST', body: JSON.stringify(body) }).then((r) => r.config)

export interface SessionHistorianStatus {
  running: boolean
  activity: HistorianActivityItem[]
  records: Array<{ id: string; content: string; timestamp: number }>
}
export const getSessionHistorian = (t: EngineTarget, sessionId: string, detail = false) =>
  request<SessionHistorianStatus>(t, `/agent/special/historian/activity?limit=8&sessionId=${encodeURIComponent(sessionId)}${detail ? '&detail=1' : ''}`)

/** 一个会话的整段活动流(引擎上限 200 条):对话里的留痕用。右栏 Historian 行那份只取最近 8 条。 */
export const getSessionActivity = (t: EngineTarget, sessionId: string) =>
  request<{ activity: HistorianActivityItem[] }>(t, `/agent/special/historian/activity?limit=200&sessionId=${encodeURIComponent(sessionId)}`).then((r) => r.activity || [])

export const getHistorianActivity = (t: EngineTarget, limit = 50) =>
  request<{ activity: HistorianActivityItem[] }>(t, `/agent/special/historian/activity?limit=${limit}`).then((r) => r.activity)


export const getMuseTodos = (t: EngineTarget, status?: string) =>
  request<{ todos: MuseTodo[] }>(t, `/agent/special/muse/todos${status ? `?status=${encodeURIComponent(status)}` : ''}`).then((r) => r.todos)

/** from = CAS:当前状态不是 from → 409(Error.code = 'todo_not_pending');不带 = 无条件(MuseView)。 */
export const patchMuseTodo = (t: EngineTarget, id: string, status: MuseTodo['status'], from?: MuseTodo['status']) =>
  request<{ ok: boolean }>(t, `/agent/special/muse/todos/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(from ? { status, from } : { status }) })

/** 单条 TODO(收件箱任务卡按真状态决定给不给按钮);404 → Error.code = 'todo_not_found'。
 *  12s 超时:authFetch 缺省不超时,挂住的请求会让卡片一直停在「正在确认」—— 超时按读失败处理(给重试)。 */
export const getMuseTodo = (t: EngineTarget, id: string) =>
  request<{ todo: Pick<MuseTodo, 'id' | 'title' | 'status' | 'evidence'> }>(t, `/agent/special/muse/todos/${encodeURIComponent(id)}`, undefined, { timeoutMs: 12_000 }).then((r) => r.todo)

/** 批准 Muse TODO(收件箱任务卡「交给 Muse 执行」):引擎按 id 读库里的任务书、CAS pending→injected、建一次性 Muse 日程。
 *  409 的 error 码:muse_disabled / todo_not_pending(request() 把它挂在 Error.code 上)。 */
export const approveMuseTodo = (t: EngineTarget, id: string) =>
  request<{ ok: boolean }>(t, `/agent/special/muse/todos/${encodeURIComponent(id)}/approve`, { method: 'POST' })

export const injectMuseTodos = (t: EngineTarget, todoIds: string[], sessionId: string) =>
  request<{ ok: boolean; runId: string }>(t, '/agent/special/muse/todos/inject', { method: 'POST', body: JSON.stringify({ todoIds, sessionId }) })

export const getMuseStatus = (t: EngineTarget) =>
  request<{ status: MuseStatusInfo }>(t, '/agent/special/muse/status').then((r) => r.status)
/** 面板「叫醒」(2026-11-08):下一次巡检当作到点,回最新状态。旧引擎 404;Muse 关着 409。 */
export const wakeMuse = (t: EngineTarget): Promise<MuseStatusInfo> =>
  request<{ status: MuseStatusInfo }>(t, '/agent/special/muse/wake', { method: 'POST', body: '{}' }).then((r) => r.status)
export const importHomeWidget = (t: EngineTarget, content: string, token:string) =>
  request<{ id: string }>(t,'/agent/human/home-template-widget',{ method:'POST',body:JSON.stringify({content,token}) })
export const homeHistory = (t: EngineTarget, name: string) =>
  request<{ previous?:boolean; file: HomeFile | null }>(t,'/agent/human/home-dashboards/human?previous=1&name='+encodeURIComponent(name))
export const previousHome = (t: EngineTarget, name: string) =>
  homeHistory(t, name).then(r => r.previous ? r.file : null)
export type HomeOwner = 'human' | 'muse'
export type HomeFile = { text: string; version: string }
export const listHomeDashboards = (t: EngineTarget, owner: HomeOwner) =>
  request<{ names: string[] }>(t, '/agent/human/home-dashboards/' + owner).then(r => r.names)
export const readHomeDashboard = (t: EngineTarget, owner: HomeOwner, name: string) =>
  request<{ file: HomeFile | null }>(t, '/agent/human/home-dashboards/' + owner + '?name=' + encodeURIComponent(name)).then(r => r.file)
/** The template a home was made from, kept beside it by the engine; `undo` lasts until the page changes again. */
export type HomeBase = { template: string; version: number; options: Record<string, boolean>; text: string }
export type HomeUndo = { text: string; after: string }
/** `known` is missing on engines that keep no bases; `page` is the version of the file the base goes with. An unreadable base rejects; it is never reported as absent. */
export const homeBase = (t: EngineTarget, name: string) =>
  request<{ known?: boolean; page?: string | null; base?: (HomeBase & { undo: HomeUndo | null }) | null }>(t, '/agent/human/home-dashboards/human?base=1&name=' + encodeURIComponent(name))
/** `{ from, base }` also records the template; engines that keep no bases reject it without writing. */
export const saveHomeDashboard = (t: EngineTarget, owner: HomeOwner, name: string, text: string, expected: string | null | { untouched: string } | { from: string | null; base: HomeBase }) =>
  request<{ version: string }>(t, '/agent/human/home-dashboards/' + owner, { method: 'PUT', body: JSON.stringify({ name, text, expected }) })

/** Muse Space「今日简报」的布局(2026-11-08,方案 D):合成好的那份。旧引擎 404(主区照画内置卡,只是没有那句话 / 备好的)。 */
export const getMuseSpace = (t: EngineTarget): Promise<MuseSpaceView> =>
  request<{ view: MuseSpaceView }>(t, '/agent/special/muse/space').then((r) => r.view)
/** 你在页上的一下(挪 / 隐藏 / 添加 / 接受或拒绝提议 / 恢复默认)。带 expectedRev:别处刚改过 → 409,调用方重读再说。 */
export const postMuseSpacePlacement = (t: EngineTarget, expectedRev: number, op: MusePlacementOp): Promise<MuseSpaceView> =>
  request<{ view: MuseSpaceView }>(t, '/agent/special/muse/space/placement', { method: 'POST', body: JSON.stringify({ expectedRev, op }) }).then((r) => r.view)
export const getMuseRuntime = (t: EngineTarget): Promise<MuseRuntimeRound[]> =>
  request<{ rounds: MuseRuntimeRound[] }>(t, '/agent/special/muse/runtime').then((r) => r.rounds)

/** 面板「最近几轮」(2026-11-08)。旧引擎 404(调用方当「不支持」,整块不画)。 */
export const getMuseRounds = (t: EngineTarget, limit = 3): Promise<MuseRoundInfo[]> =>
  request<{ rounds: MuseRoundInfo[] }>(t, `/agent/special/muse/rounds?limit=${limit}`).then((r) => r.rounds)

// 异步审批(Muse ask/agent 档的越界动作):列表 / 批准(引擎按原参数代执行,结果随响应回)/ 拒绝。
export const listMuseApprovals = (t: EngineTarget, status?: string) =>
  request<{ approvals: PendingApprovalInfo[] }>(t, `/agent/special/approvals${status ? `?status=${encodeURIComponent(status)}` : ''}`, undefined, { timeoutMs: 30000 }).then((r) => r.approvals)

/** 收件箱里额度停摆那封信的现状。404 = 没有这次停摆(或引擎太旧)→ 抛错,看 status。 */
export const getMuseQuotaPause = (t: EngineTarget, id: string) =>
  request<{ pause: import('../../../../tangu-agent/src/contracts/quotaPause').QuotaPauseView }>(t, `/agent/special/muse/pause/${encodeURIComponent(id)}`).then((r) => r.pause)

/** 按 id 读一行(收件箱审批卡;404 = 找不到 → 抛错,调用方区分「不存在」与「读失败」看 status)。 */
export const getMuseApproval = (t: EngineTarget, id: string) =>
  request<{ approval: PendingApprovalInfo }>(t, `/agent/special/approvals/${encodeURIComponent(id)}`, undefined, { timeoutMs: 30000 }).then((r) => r.approval)

export const decideMuseApproval = (t: EngineTarget, id: string, decision: 'approve' | 'reject', note?: string) =>
  request<{ ok: boolean; status: string; result?: string }>(t, `/agent/special/approvals/${encodeURIComponent(id)}/${decision}`, {
    method: 'POST', body: JSON.stringify({ note }),
  }, { timeoutMs: 120000 }) // approve 会同步执行工具(写文件通常毫秒级;bash 可能要跑一会)

/** 往 Muse 的 LOG 追加一条 [feedback] 行(任务卡落点回执等;下周期 read_log 即见)。 */
export const listMuseCards = (t: EngineTarget, status?: string, opts?: { timeoutMs?: number }) =>
  request<{ cards: MuseCardInfo[] }>(t, `/agent/special/muse/cards${status ? `?status=${encodeURIComponent(status)}` : ''}`, undefined, opts).then((r) => r.cards)

export const getMuseCard = (t: EngineTarget, id: string) =>
  request<{ card: MuseCardInfo }>(t, `/agent/special/muse/cards/${encodeURIComponent(id)}`).then((r) => r.card)

export const decideMuseCard = (t: EngineTarget, id: string, action: string, extra?: Record<string, unknown>) =>
  request<{ ok: boolean; card: MuseCardInfo; trigger?: { id: string } }>(t, `/agent/special/muse/cards/${encodeURIComponent(id)}/decide`, { method: 'POST', body: JSON.stringify({ ...extra, action }) })

export type StoreOfferStatus = 'shown' | 'dismissed' | 'installed'
/** 这些商店插件里,Agent 在对话里主动推荐过的各是什么状态(引擎 services/storeOffers.ts)。 */
export const getStoreOffers = (t: EngineTarget, ids: string[]) =>
  request<{ offers: Record<string, StoreOfferStatus> }>(t, `/agent/store/offers?ids=${encodeURIComponent(ids.join(','))}`).then((r) => r.offers)

export const answerStoreOffer = (t: EngineTarget, id: string, action: 'dismiss' | 'undo' | 'installed') =>
  request<{ status: StoreOfferStatus }>(t, `/agent/store/offers/${encodeURIComponent(id)}`, { method: 'POST', body: JSON.stringify({ action }) })

/** 每周的推荐名单和推荐设置(引擎 services/storePicks.ts)。 */
/** canTurnOn false:从别的设备连过来的,只能关,打开要在那台电脑上点。 */
export interface StorePicksInfo { on: boolean; canTurnOn?: boolean; picks: { id: string; reason: string }[]; madeAt: number; making: boolean; model: string; dismissed: string[] }
export const getStorePicks = (t: EngineTarget, version: string, platform: string) =>
  request<StorePicksInfo>(t, `/agent/store/picks?${new URLSearchParams({ version, platform })}`)
/** 立即重做一份;等到做完才返回,用的是默认模型,可能要一两分钟。 */
export const refreshStorePicks = (t: EngineTarget) =>
  request<{ outcome: 'made' | 'kept' | 'fresh' | 'off' }>(t, '/agent/store/picks/refresh', { method: 'POST' }, { timeoutMs: 200_000 })
export const setStoreSuggestions = (t: EngineTarget, on: boolean) =>
  request<{ on: boolean }>(t, '/agent/store/suggestions', { method: 'PUT', body: JSON.stringify({ on }) })
export const setPluginDismissed = (t: EngineTarget, id: string, dismissed: boolean) =>
  request<{ dismissed: string[] }>(t, `/agent/store/dismissed/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ dismissed }) })

export const editMuseSummary = (t: EngineTarget, id: string, body: { index: number; expected: string; text: string }) =>
  request<{ ok: boolean; card: MuseCardInfo }>(t, `/agent/special/muse/cards/${encodeURIComponent(id)}/summary-edit`, { method: 'POST', body: JSON.stringify(body) })

export const museMessageFeedback = (t: EngineTarget, id: string, verdict: 'up' | 'down') =>
  request<{ ok: boolean }>(t, `/agent/special/muse/messages/${encodeURIComponent(id)}/feedback`, { method: 'POST', body: JSON.stringify({ verdict }) })

export const postMuseFeedback = (t: EngineTarget, text: string) =>
  request<{ ok: boolean }>(t, '/agent/special/muse/feedback', { method: 'POST', body: JSON.stringify({ text }) })

/** 新对话页的 Muse 开场建议(Muse 关着 / 开场建议关着 → 空;云端 404 由调用方当「没有」)。 */
export const getMuseStarters = (t: EngineTarget) =>
  request<{ starters: MuseStarter[] }>(t, '/agent/special/muse/starters', undefined, { timeoutMs: 8000 }).then((r) => r.starters || [])

/** 用户点了 × / 点行发出去了。mute = 右键「别再推这类」。 */
export const patchMuseStarter = (t: EngineTarget, id: string, status: 'dismissed' | 'used', mute?: boolean) =>
  request<{ ok: boolean }>(t, `/agent/special/muse/starters/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(mute ? { status, mute: true } : { status }) })

/** 自动化首页的 Muse 任务建议(Muse 关着 → 空;旧引擎 / 云端 404 由调用方当「没有」)。 */
export const getMuseAutomationSuggestions = (t: EngineTarget) =>
  request<{ suggestions: MuseAutomationSuggestion[] }>(t, '/agent/special/muse/automation-suggestions', undefined, { timeoutMs: 8000 }).then((r) => r.suggestions)

/** 用户点了 × (reason 可选) / 草稿存成了规则。 */
export const patchMuseAutomationSuggestion = (t: EngineTarget, id: string, status: 'dismissed' | 'used', reason?: string) =>
  request<{ ok: boolean }>(t, `/agent/special/muse/automation-suggestions/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(reason ? { status, reason } : { status }) })

/** Muse Library 目录树(Agent Space 左栏;root=绝对路径,files 为相对路径)。 */
export const getMuseLibrary = (t: EngineTarget) =>
  request<{ root: string; files: MuseLibraryEntry[] }>(t, '/agent/special/muse/library', undefined, { timeoutMs: 30000 })

/** 读 Library 里一个文本文件(Muse 自建 Space 的 ctx.agent.library.read;越界 / 隐藏 / 超 1MB 引擎侧拒)。 */
export const getMuseLibraryFile = (t: EngineTarget, path: string) =>
  request<{ path: string; content: string; size: number; mtime: number }>(
    t, `/agent/special/muse/library/file?path=${encodeURIComponent(path)}`, undefined, { timeoutMs: 30000 },
  )


// ⚠️ 这两条是控制面(非流式),必须带超时:插件的「登记规则 / 停用规则」把它们放进了每插件串行链,
// 后端半死时一笔永不 settle 的请求会把整条链焊住 —— 停用永远排不上,等于 codex 抓的那条 bug 换了触发条件。
export const getMuseTriggers = (t: EngineTarget) =>
  request<{ triggers: MuseTriggerInfo[] }>(t, '/agent/special/muse/triggers', undefined, { timeoutMs: 30000 }).then((r) => r.triggers)

/** 触发源目录;老引擎没这条路由 → 空,构建器退回老的五个按钮。 */
export const getTriggerSources = (t: EngineTarget) =>
  request<{ sources: TriggerSourceInfo[] }>(t, '/agent/special/automation/sources', undefined, { timeoutMs: 30000 }).then((r) => r.sources).catch(() => [] as TriggerSourceInfo[])

const pluginTriggerPath = (pluginId: string, key: string): string =>
  `/agent/special/automation/plugin-triggers/${encodeURIComponent(pluginId)}/${encodeURIComponent(key)}`

export const registerAutomationTrigger = (t: EngineTarget, pluginId: string, trigger: unknown) =>
  request<{ ok: boolean }>(t, '/agent/special/automation/plugin-triggers', { method: 'POST', body: JSON.stringify({ pluginId, trigger }) })

export const unregisterAutomationTrigger = (t: EngineTarget, pluginId: string, key: string) =>
  request<{ ok: boolean }>(t, pluginTriggerPath(pluginId, key), { method: 'DELETE' })

export const emitAutomationTrigger = (t: EngineTarget, pluginId: string, key: string, payload?: Record<string, unknown>) =>
  request<{ ok: boolean }>(t, `${pluginTriggerPath(pluginId, key)}/emit`, { method: 'POST', body: JSON.stringify({ payload }) })

export const deleteMuseTrigger = (t: EngineTarget, id: string) =>
  request<{ ok: boolean }>(t, `/agent/special/muse/triggers/${encodeURIComponent(id)}`, { method: 'DELETE' })

// ── 自动化(watch 规则 upsert + agent 自动化会话/运行历史;「自动化」Space 数据面)──
// Retry an ambiguous create/fire on the same execution. Only digests and
// random IDs live in this page, never saved prompts or login credentials.
const pendingAutomation = new Map<string, string>()
async function automationPost<T>(t: EngineTarget, path: string, input: object, timeoutMs: number, retryable: boolean) {
  const post = (body: string) => request<T>(t, path, { method: 'POST', body }, { timeoutMs })
  const json = JSON.stringify(input)
  if (!retryable || !globalThis.window?.tangu?.automationActions?.includes('agent_run')) return post(json)
  const data = new TextEncoder().encode(JSON.stringify([t.key, t.base, path, json]))
  const key = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data))).join(',')
  const requestId = pendingAutomation.get(key) ?? crypto.randomUUID()
  pendingAutomation.set(key, requestId)
  const result = await post(JSON.stringify({ ...input, requestId }))
  if (pendingAutomation.get(key) === requestId) pendingAutomation.delete(key)
  return result
}

export const saveMuseTrigger = (t: EngineTarget, input: MuseTriggerUpsert) =>
  automationPost<{ trigger: MuseTriggerInfo; created: boolean }>(t, '/agent/special/muse/triggers', input, 30000,
    !input.id && !!input.actions?.some(a => a.type === 'agent_run')).then((r) => r.trigger)

// ── 插件随包自动化模板(只认这台电脑上的桌面引擎:云端 404,手机自带引擎 / 远程来源 403)──
// 失败一律抛错,错误上带引擎的结构化代码(err.code:template-changed / rule-changed / rule-gone / key-taken / rule-cap …)。
const TEMPLATE_TIMEOUT_MS = 15_000
const TPL_PATH = '/agent/special/automation/plugin-templates'
const tplPost = <T>(t: EngineTarget, path: string, body: object) =>
  request<T>(t, `${TPL_PATH}${path}`, { method: 'POST', body: JSON.stringify(body) }, { timeoutMs: TEMPLATE_TIMEOUT_MS })
/** 只读列表(`sync=0`:引擎不同步、不写盘)。读失败抛错 —— 调用方别当成「没有模板」。 */
export const getPluginTemplates = (t: EngineTarget, plugin: string) =>
  request<PluginTemplateList>(t, `${TPL_PATH}?plugin=${encodeURIComponent(plugin)}&sync=0`, undefined, { timeoutMs: TEMPLATE_TIMEOUT_MS }).then((r) => {
    if (!Array.isArray(r?.templates) || typeof r.ruleCount !== 'number' || typeof r.maxRules !== 'number') throw new Error('plugin templates: bad response')
    return r
  })
/** 按模板建实例,带界面看到的模板版本 rev(对不上 409 template-changed)。要过目的回 200 + ok:false + error:'needs-review'(没建)。 */
export const enablePluginTemplate = (t: EngineTarget, input: { plugin: string; key: string; params?: Record<string, string | number>; locale: 'zh' | 'en'; rev?: string }) =>
  tplPost<PluginTemplateOpResult>(t, '/enable', input)
/** 只读草稿:什么都不建,交回代入后的规则输入(带库)。主窗打开模板草稿只经它。 */
export const draftPluginTemplate = (t: EngineTarget, input: { plugin: string; key: string; params?: Record<string, string | number>; rev: string; locale: 'zh' | 'en' }) =>
  tplPost<PluginTemplateDraftResult>(t, '/draft', input)
/** 换成新版:按当前模板重建内容、清 edited,启停不动;rev = 看到的模板版本,expectedRev = 看到的规则版本(对不上 409)。
 *  w- 实例的新版要过目 → 200 + needs-review + draft(带 id / expectedRev)。 */
export const resetPluginTemplate = (t: EngineTarget, plugin: string, key: string, seen: { rev?: string; expectedRev?: string } = {}) =>
  tplPost<PluginTemplateOpResult>(t, '/reset', { plugin, key, ...seen })
/** 设置页「自动化」组的开关:只翻一条实例的 enabled(引擎锁内核对来源;规则不在 409 rule-gone)。插件停用中打开 → pausedByPlugin。 */
export const setPluginTemplateEnabled = (t: EngineTarget, input: { id: string; plugin: string; key: string; enabled: boolean }) =>
  tplPost<{ ok: true; trigger: MuseTriggerInfo; pausedByPlugin: boolean }>(t, '/set-enabled', input)
/** 插件停用 / 启用:只翻该插件模板实例的开关。seq = 点下去那一刻的毫秒时间戳;比引擎见过的旧 → 409 stale-seq(没执行)。 */
export const switchPluginTemplates = (t: EngineTarget, plugin: string, on: boolean, seq: number) =>
  tplPost<{ ok: boolean; ids: string[] }>(t, on ? '/resume' : '/pause', { plugin, seq })
/** 商店「自动化」条目的只读草稿(第 3 步):同一套模板校验与代入,什么都不建;source 带条目 id 和版本,保存时 origin.kind = market。 */
export const draftMarketAutomation = (t: EngineTarget, input: { template: Record<string, unknown>; params?: Record<string, string | number>; source: { kind: 'market'; itemId: string; version: string }; locale: 'zh' | 'en' }) =>
  request<MarketAutomationDraftResult>(t, '/agent/special/automation/template-draft', { method: 'POST', body: JSON.stringify(input) }, { timeoutMs: TEMPLATE_TIMEOUT_MS })
/** 「发布到商店」:一条规则导出成模板(只读;去掉运行态和库,本机值换成参数位)。 */
export const exportAutomation = (t: EngineTarget, id: string) =>
  request<AutomationExportResult>(t, '/agent/special/automation/export', { method: 'POST', body: JSON.stringify({ id }) }, { timeoutMs: TEMPLATE_TIMEOUT_MS })

/** 商店查「添加过没有 / 换新版」用的只读严格列表:读不出 = 抛错(调用方显示「暂时查不到」,不当成没添加过)。 */
export interface MarketRuleSummary { id: string; ruleRev: string; itemId: string; version: string; rev: string; enabled: boolean; observe: boolean; vault?: string; params?: Record<string, string | number> }
export const listMarketRules = (t: EngineTarget) =>
  request<{ ok: boolean; rules: MarketRuleSummary[] }>(t, '/agent/special/automation/market-rules', undefined, { timeoutMs: TEMPLATE_TIMEOUT_MS }).then((r) => {
    if (!r?.ok || !Array.isArray(r.rules)) throw new Error('market rules: bad response')
    return r.rules
  })

export const getAutomationSessions = (t: EngineTarget, triggerId?: string) =>
  request<{ sessions: AutomationSessionInfo[] }>(
    t, `/agent/special/automation/sessions${triggerId ? `?triggerId=${encodeURIComponent(triggerId)}` : ''}`,
  ).then((r) => r.sessions)

export const getAutomationRuns = (t: EngineTarget, sessionId: string, limit = 50) =>
  request<{ runs: AutomationRunInfo[] }>(
    t, `/agent/special/automation/runs?sessionId=${encodeURIComponent(sessionId)}&limit=${limit}`,
  ).then((r) => r.runs)

/**
 * 立即跑动作链(不动 lastFiredAt/enabled)。
 *   origin='manual'(默认)= 面板试跑,任意规则、允许已停用;
 *   origin='button'      = Amadeus 按钮块点击,引擎侧只放行 cond=manual 且启用的规则。
 * 并发同一规则 → 引擎单飞锁 409(前端应显示「正在执行」而非失败)。
 */
export const fireAutomationTrigger = (t: EngineTarget, id: string, origin: 'manual' | 'button' = 'manual') =>
  automationPost<{ ok: boolean; execId?: string; status: string; steps?: AutomationExecutionInfo['steps'] }>(
    t, `/agent/special/automation/triggers/${encodeURIComponent(id)}/fire`,
    { origin }, AUTOMATION_COMPOSE_TIMEOUT_MS + 15_000, true,
  )

/** 踢一次巡检:桌面写完一张 .db 后调用,让 db_changed 触发从「最多等一个巡检周期」降到 ~2s。
 *  无 payload —— 引擎唤醒后自己重读磁盘判定,不信客户端报的内容。调用方自己节流(见 dbStore)。 */
export const kickAutomation = (t: EngineTarget) =>
  request<{ ok: boolean }>(t, '/agent/special/automation/kick', { method: 'POST' })

/** tool_call 动作目录(白名单内置 + automationSafe 插件工具,含参数 JSON schema)。 */
export const getAutomationActions = (t: EngineTarget) =>
  request<{ tools: AutomationActionCatalogItem[] }>(t, '/agent/special/automation/actions').then((r) => r.tools)

/** 动作链执行账本。 */
export type AutomationReply = { content: string; needsReview: boolean; truncated: boolean }
export const getAutomationReply = (t: EngineTarget, triggerId: string, executionId: string, runId: string) =>
  request<AutomationReply>(t, `/agent/special/automation/executions/${encodeURIComponent(executionId)}/runs/${encodeURIComponent(runId)}?triggerId=${encodeURIComponent(triggerId)}`, { cache: 'no-store' })

export const getAutomationExecutions = (t: EngineTarget, triggerId?: string, limit = 50) =>
  request<{ executions: AutomationExecutionInfo[] }>(
    t, `/agent/special/automation/executions?limit=${limit}${triggerId ? `&triggerId=${encodeURIComponent(triggerId)}` : ''}`,
  ).then((r) => r.executions)

// ── Agent 日程(agents/<slug>/SCHEDULE.db;Calendar 只读源 + 自动化 Space「Agent 日程」组)──
export const getAgentSchedules = (t: EngineTarget) =>
  request<{ schedules: AgentScheduleInfo[] }>(t, '/agent/special/schedule').then((r) => r.schedules)

export const saveAgentScheduleEntry = (t: EngineTarget, slug: string, input: AgentScheduleEntryUpsert) =>
  request<{ entry: AgentScheduleEntry; created: boolean }>(
    t, `/agent/special/schedule/${encodeURIComponent(slug)}/entries`,
    { method: 'POST', body: JSON.stringify(input) },
  ).then((r) => r.entry)

export const deleteAgentScheduleEntry = (t: EngineTarget, slug: string, id: string) =>
  request<{ ok: boolean }>(
    t, `/agent/special/schedule/${encodeURIComponent(slug)}/entries/${encodeURIComponent(id)}`,
    { method: 'DELETE' },
  )

// ── Lifecycle Hooks（本地后端；host-only shell 回调）──
export type HookDiscovered = {
  key: string; matcher: string; command: string; commandWindows: string; timeout: number;
  statusMessage: string; source: string; trust: 'trusted' | 'needs-review' | 'managed'; enabled: boolean; active: boolean
  /** source === 'plugin':来自哪个引擎插件(只观察,开关跟插件走,面板只读)。 */
  plugin?: { id: string; name: string }
}
export type HooksData = { events: Record<string, any>; discovered: Record<string, HookDiscovered[]>; eventNames: string[] }

export const getHooks = (t: EngineTarget) =>
  request<HooksData>(t, '/agent/hooks')
export const saveHooks = (t: EngineTarget, events: Record<string, any>) =>
  request<Pick<HooksData, 'events' | 'discovered'>>(t, '/agent/hooks', { method: 'PUT', body: JSON.stringify({ events }) })
export const trustHookReq = (t: EngineTarget, key: string) =>
  request<{ discovered: Record<string, HookDiscovered[]> }>(t, '/agent/hooks/trust', { method: 'POST', body: JSON.stringify({ key }) })
export const enableHookReq = (t: EngineTarget, key: string, enabled: boolean) =>
  request<{ discovered: Record<string, HookDiscovered[]> }>(t, '/agent/hooks/enable', { method: 'POST', body: JSON.stringify({ key, enabled }) })

// ── 记忆 / 日志 ──
export const getMemory = (t: EngineTarget) =>
  request<{ content: string; updatedAt: any }>(t, '/agent/memory')

export const appendMemory = (t: EngineTarget, text: string, slug?: string) =>
  request<{ appended: boolean; reason?: string }>(t, '/agent/memory', {
    method: 'POST',
    body: JSON.stringify({ text, slug }),
  })

export const getLog = (t: EngineTarget, date?: string) =>
  request<{ date: string; content: string; updatedAt: any }>(
    t, `/agent/log${date ? `?date=${encodeURIComponent(date)}` : ''}`,
  )

// ── 云端 Project(Penzor Cloud-Workspaces/Projects/ 目录) ──
export const listProjects = (t: EngineTarget) =>
  request<{ projects: Array<{ name: string; isDefault?: boolean }> }>(t, '/agent/projects')
    .then((r) => r.projects.map((p) => p.name))

export const createProject = (t: EngineTarget, name: string) =>
  request<{ name: string }>(t, '/agent/projects', { method: 'POST', body: JSON.stringify({ name }) })

// ── 工作区 ──
// project 有值 = 按云端 Project 树取数(服务端 resolveScope 显式 project 优先,sessionId 仅形式必填,
// 调用方无会话时传 '__project__' 哑值即可)。
// appId 必须显式带上:'__project__' 哑值查不到 session 行时,服务端会落进程基线 appId
// (agent-core 基线=ai-studio)→ 读到另一棵空树,文件面板恒空(2026-08-19 实锤)。
const wsQ = (sessionId: string, project?: string) =>
  `sessionId=${encodeURIComponent(sessionId)}&appId=${encodeURIComponent(AGENT_APP_ID)}${project ? `&project=${encodeURIComponent(project)}` : ''}`

export const listWorkspace = (t: EngineTarget, sessionId: string, project?: string) =>
  request<{ files: WorkspaceFileMeta[] }>(
    t, `/agent/workspace/list?${wsQ(sessionId, project)}`,
  ).then((r) => r.files)

export const readWorkspaceFile = (t: EngineTarget, sessionId: string, path: string, project?: string) =>
  request<{ path: string; mimeType: string; content: string; encoding: 'base64'; size: number }>(
    t, `/agent/workspace/read?${wsQ(sessionId, project)}&path=${encodeURIComponent(path)}`,
  )

const downloadUrlOf = (t: EngineTarget, sessionId: string, path: string, project?: string): string =>
  `${t.base}/agent/workspace/download?${wsQ(sessionId, project)}&path=${encodeURIComponent(path)}`

/** 可以直接当 `<img src>` 的下载直链。目标不能直链(unit:隧道 cookie 对手机源是跨站,`<img>` 不带凭据)→ null,
 *  调用方改走 readWorkspaceFile 读字节做 blob(K6 §3.7;凭据永不进 URL)。 */
export const workspaceDownloadUrl = (t: EngineTarget, sessionId: string, path: string, project?: string): string | null => {
  return targetCaps(t).directAssetUrl ? downloadUrlOf(t, sessionId, path, project) : null
}

/** 下载工作区文件(fetch 带 Bearer → blob → 触发保存)。
 *  安卓 App(P1-DL):WebView 里 `<a download>` 是哑弹 → 有 window.tangu.saveDownload 就交原生存进「下载」并 toast 实际文件名;
 *  那条路上限 50 MB,超了抛本地化错误(见 services/nativeDownload.ts)。 */
export async function downloadWorkspaceFile(t: EngineTarget, sessionId: string, path: string, project?: string): Promise<void> {
  const url = downloadUrlOf(t, sessionId, path, project)
  const init = { headers: await t.headers(true) }
  const o = fetchOpts(t)
  const r = await (o ? authFetch(url, init, o) : authFetch(url, init))
  if (!r.ok) throw new Error(translate('backendsvc.downloadFailed', { status: r.status }))
  await saveResponseAs(path.split('/').filter(Boolean).pop() || 'file', r)
}

type UploadFile = { path: string; content: string; encoding?: 'base64'; mimeType?: string }
type UploadResult = { success: boolean; saved: number; total: number; errors: string[] }

/** 经 hub 中转的单次请求体上限:hub 收 10MB JSON(413 UNIT_BODY_TOO_LARGE),留 1MB 余量。 */
export const UNIT_UPLOAD_BATCH_BYTES = 9 * 1024 * 1024

/** 一个文件在上传 JSON 里大约占多少字节(内容是 base64 / 纯文本,都是 ASCII 或按 UTF-8 计)。 */
const uploadBytes = (f: UploadFile): number => new TextEncoder().encode(JSON.stringify(f)).length + 8

/** progress:已发出的请求体占全部请求体的比例(0..1,分批时按批累计);signal:中止(移除附件 / 取消)。 */
export const uploadWorkspaceFiles = async (t: EngineTarget, sessionId: string, files: UploadFile[], opts?: { onProgress?: (fraction: number) => void; signal?: AbortSignal }): Promise<UploadResult> => {
  const totalBytes = opts?.onProgress ? files.reduce((n, f) => n + uploadBytes(f), 0) || 1 : 1
  let doneBytes = 0
  const post = (batch: UploadFile[]): Promise<UploadResult> => {
    const batchBytes = batch.reduce((n, f) => n + uploadBytes(f), 0)
    const onProgress = opts?.onProgress
    return request<UploadResult>(t, '/agent/workspace/upload', {
      method: 'POST',
      body: JSON.stringify({ sessionId, files: batch }),
      ...(opts?.signal ? { signal: opts.signal } : {}),
    }, onProgress ? { onUploadProgress: (sent, total) => onProgress(Math.min(1, (doneBytes + (total ? (sent / total) * batchBytes : 0)) / totalBytes)) } : undefined)
      .finally(() => { doneBytes += batchBytes })
  }
  if (t.via !== 'unit' && t.via !== 'phone') return post(files)
  // unit 目标(K6 §3.7)与这台手机(同一条原生中继,同一个 10MB 请求体上限):按单次 ≤ 9MB 分批;单个文件本身就超 → 前端直接拒(不白传一趟换个 413)
  const tooLarge = (): Error => Object.assign(new Error(translate('engine.target.tooLarge')), { status: 413, code: 'UNIT_BODY_TOO_LARGE' })
  const overhead = uploadBytes({ path: '', content: '' }) + JSON.stringify({ sessionId, files: [] }).length
  const batches: UploadFile[][] = []
  let cur: UploadFile[] = []
  let size = overhead
  for (const f of files) {
    const n = uploadBytes(f)
    if (n + overhead > UNIT_UPLOAD_BATCH_BYTES) throw tooLarge()
    if (cur.length && size + n > UNIT_UPLOAD_BATCH_BYTES) { batches.push(cur); cur = []; size = overhead }
    cur.push(f)
    size += n
  }
  if (cur.length) batches.push(cur)
  const out: UploadResult = { success: true, saved: 0, total: 0, errors: [] }
  for (const b of batches) {
    const r = await post(b)
    out.success = out.success && r.success
    out.saved += r.saved
    out.total += r.total
    out.errors.push(...(r.errors || []))
  }
  return out
}

export const deleteWorkspaceFile = (t: EngineTarget, sessionId: string, path: string, project?: string) =>
  requestCap<{ ok: boolean }>(t, 'workspaceDelete', '/agent/workspace/delete', {
    method: 'POST',
    body: JSON.stringify({ sessionId, path, appId: AGENT_APP_ID, ...(project ? { project } : {}) }),
  })

// ── Inbox(收件箱)──
// 时间字段为 UTC 'YYYY-MM-DD HH:MM:SS' 无时区后缀,前端解析统一 new Date(s.replace(' ','T')+'Z')。
/** 广播附件物品:label 双语在服务端发送时冻结;kind 未知时前端用兜底图标+label 渲染(类型扩展零改动)。 */
export interface InboxAttachmentItem {
  kind: string
  label?: { zh?: string; en?: string }
  [k: string]: unknown
}
/** 广播附件的领取条件(服务端 claimRequirements.ts 同形);只用来展示 + 本地预判,裁决在服务端。
 *  不认识的键(服务端以后加的条件)按「另有条件」展示。 */
export interface InboxClaimRequirements {
  minVersion?: string
  tiers?: string[]
  [k: string]: unknown
}
/** 引擎只解析 sender_kind='server' 的定向消息。localInbox 直存服务端行,也可能仍是 JSON 串。 */
export type InboxThread =
  | import('../../../../tangu-agent/src/contracts/addonPointSuggestion').AddonPointSuggestion
  | { kind: 'market-comment'; itemId: string; commentId: string; itemName?: string }
  | { kind: 'feedback'; ticketId: string; event?: string }
  /** 引擎写的:后台额度用完那封信(sender_kind = agent)。 */
  | { kind: 'quota-pause'; pauseId: string }
export interface InboxMessage {
  id: string
  title: string
  body: string
  /** 广播英文版(可空)。listInbox 已按界面语言挑进 title/body,视图只读那两个。 */
  title_en?: string | null
  body_en?: string | null
  sender_kind: 'agent' | 'server' | 'system'
  sender_id: string | null
  origin_broadcast_id: string | null
  thread?: InboxThread | string | null
  read_at: string | null
  /** 'muse' = Muse 替用户标的已读(手机本地收件箱没有)。 */
  read_by?: string | null
  archived_at: string | null
  attachments?: { items: InboxAttachmentItem[]; claimed: boolean; requires?: InboxClaimRequirements } | null
  expires_at?: string | null
  created_at: string | null
}
export type InboxFilter = 'all' | 'unread' | 'archived'

// Official cloud mail is provided by Extend; native Agent/system mail stays on its engine.
const legacyClientInbox = () => currentPlatform() === 'mobile'
const cloudId = (id: string) => id.startsWith('cloud:')
const localMessages = (ms: InboxMessage[], cloud: boolean) => cloud ? ms.filter((m) => !m.origin_broadcast_id) : ms
const importedInboxState = new WeakMap<object, Set<string>>()
const cloudInboxSnapshots = new WeakMap<InboxChannel, Map<InboxFilter, InboxMessage[]>>()
const cloudUnreadSnapshots = new WeakMap<InboxChannel, { count: number; latestId: string | null; revision?: string; latestCreatedAt?: string | null }>()
const nativeInboxSnapshots = new WeakMap<InboxChannel, Map<InboxFilter, InboxMessage[]>>()
type InboxLegacyState = {
  id: string
  title: string | null
  sender_kind: InboxMessage['sender_kind']
  sender_id: string | null
  origin_broadcast_id: string
  read_at: string | null
  read_by?: string | null
  archived_at: string | null
  created_at: string | null
}
type InboxUnreadCount = {
  count: number
  latestId: string | null
  latestAt?: string | null
  revision?: string
  supportsExcludeCloudOrigin?: boolean
  legacy?: InboxLegacyState[]
}
const fetchEngineInboxList = async (t: EngineTarget, filter: InboxFilter, include?: string): Promise<InboxMessage[]> => {
  if (usesClientInbox()) return legacyClientInbox() && !readInboxChannel() ? localInbox.list(filter) : []
  const channel = readInboxChannel()
  const messages: InboxMessage[] = []
  let offset = 0
  do {
    const page = await request<{ messages: InboxMessage[] }>(t, `/agent/inbox?filter=${filter}&limit=200${!channel && include ? '&include=' + encodeURIComponent(include) : ''}${offset ? `&offset=${offset}` : ''}`)
    messages.push(...page.messages)
    if (!channel || page.messages.length < 200) break
    offset += page.messages.length
  } while (true)
  if (channel) {
    const snapshots = nativeInboxSnapshots.get(channel) ?? new Map<InboxFilter, InboxMessage[]>()
    snapshots.set(filter, messages)
    nativeInboxSnapshots.set(channel, snapshots)
  }
  return messages
}
const engineInboxList = async (t: EngineTarget, filter: InboxFilter, include?: string): Promise<InboxMessage[]> => {
  const messages = await fetchEngineInboxList(t, filter, include)
  const channel = readInboxChannel()
  if (!usesClientInbox() && channel?.importLegacy) {
    const done = importedInboxState.get(channel) ?? new Set<string>()
    // Read both legacy folders before any cloud row can receive a newer decision.
    // Otherwise an archived legacy letter could reappear unread until that folder opens.
    const archived = !done.has('__archived') && filter !== 'archived' ? await fetchEngineInboxList(t, 'archived') : []
    // read_by='cloud' means the shared engine copy already received a cloud decision and must not be imported into another account.
    const legacy = [...messages, ...archived].filter((m) => m.origin_broadcast_id && (m.read_at || m.archived_at) && m.read_by !== 'cloud' && !done.has(m.id))
    try { if (legacy.length) await channel.importLegacy(legacy) } catch { return messages }
    legacy.forEach((m) => done.add(m.id))
    if (nativeInboxSnapshots.get(channel)?.has('archived')) done.add('__archived')
    importedInboxState.set(channel, done)
  }
  return messages
}
/** 12-06:Extend 接管收件箱后,用户读 / 归档的是云端那份(cloud:<X>),引擎里同一封(origin_broadcast_id = X)被藏起来、永远未读 ——
 *  卜算子读的正是引擎这张表,于是把早读过的信一遍遍当「待你查看」。每次拉列表时对一下:云端已读或已归档、引擎那份还未读的,
 *  让引擎标已读(POST /agent/inbox/mirror,记 read_by='cloud',只进不退,不抄归档)。
 *  已抄过的按「引擎 × 渠道」记,每次最多 500 封、只记真发出去的;某个引擎没有这条路由(404)就本次启动不再问它。 */
const mirroredReads = new WeakMap<InboxChannel, Map<string, Set<string>>>()
const mirrorUnsupported = new Set<string>()
function mirrorCloudFlags(t: EngineTarget, channel: InboxChannel, native: InboxMessage[]): void {
  if (usesClientInbox() || mirrorUnsupported.has(t.key)) return
  const handled = new Set<string>()
  for (const rows of cloudInboxSnapshots.get(channel)?.values() ?? []) {
    for (const m of rows) {
      const bid = m.origin_broadcast_id || (cloudId(m.id) ? m.id.slice(6) : '')
      if (bid && (m.read_at || m.archived_at)) handled.add(bid)
    }
  }
  const byTarget = mirroredReads.get(channel) ?? new Map<string, Set<string>>()
  mirroredReads.set(channel, byTarget)
  const done = byTarget.get(t.key) ?? new Set<string>()
  byTarget.set(t.key, done)
  const ids = [...new Set(native.filter((n) => n.origin_broadcast_id && !n.read_at && handled.has(n.origin_broadcast_id) && !done.has(n.origin_broadcast_id))
    .map((n) => n.origin_broadcast_id as string))].slice(0, 500)
  if (!ids.length) return
  ids.forEach((id) => done.add(id)) // 先占上:并发的两次拉列表别各抄一遍;失败再放开
  void request(t, '/agent/inbox/mirror', { method: 'POST', body: JSON.stringify({ items: ids.map((broadcastId) => ({ broadcastId })) }) }).catch((e: any) => {
    ids.forEach((id) => done.delete(id))
    if (e?.status === 404) mirrorUnsupported.add(t.key)
  })
}
/** 引擎里一封服务端信在界面上的 id:Extend 接管收件箱时是云端那份(cloud:<broadcastId>),否则 null(就用引擎 id)。 */
export const cloudInboxIdFor = (broadcastId?: string | null): string | null => (broadcastId && readInboxChannel() ? `cloud:${broadcastId}` : null)
// Passive database views must not trigger receipt migration, flag mirroring,
// lazy archiving, or fall back to a previous user's cached list.
export async function readInboxHeaders(t: EngineTarget, live: () => boolean) {
  const channel = readInboxChannel()
  const check = () => { if (!live() || readInboxChannel() !== channel) throw Error('Inbox scope changed') }
  const native = new Map<string,InboxMessage>()
  for (let offset = 0; ; offset += 200) {
    check()
    const page = await request<{messages:InboxMessage[]}>(t, '/agent/inbox?projection=headers&filter=all&limit=200&offset=' + offset)
    check()
    const before = native.size
    for (const m of page.messages) native.set(m.id,m)
    if (page.messages.length < 200) break
    if (native.size === before) throw Error('Invalid inbox page')
  }
  const cloud = channel ? await channel.list('all') : []
  check()
  return [...localMessages([...native.values()],!!channel), ...cloud].map(m => localizeInboxMessage(m))
    .sort((a,b) => (b.created_at ?? '').localeCompare(a.created_at ?? ''))
}

export const listInbox = async (t: EngineTarget, filter: InboxFilter = 'all', include?: string, purpose: 'display' | 'poll' = 'display'): Promise<InboxMessage[]> => {
  const channel = readInboxChannel()
  let native: InboxMessage[]
  try { native = await engineInboxList(t, filter, include) }
  catch (error) {
    // An offline snapshot can populate the view, but cannot confirm an import or a new polling revision.
    if (!channel || purpose === 'poll') throw error
    native = nativeInboxSnapshots.get(channel)?.get(filter) ?? []
  }
  let cloud: InboxMessage[] = []
  if (channel) {
    try {
      cloud = await channel.list(filter)
      const snapshots = cloudInboxSnapshots.get(channel) ?? new Map<InboxFilter, InboxMessage[]>()
      snapshots.set(filter, cloud)
      cloudInboxSnapshots.set(channel, snapshots)
    } catch (error) {
      if (usesClientInbox()) throw error
      cloud = cloudInboxSnapshots.get(channel)?.get(filter) ?? []
    }
    mirrorCloudFlags(t, channel, native)
  }
  return [...localMessages(native, !!channel), ...cloud].map((m) => localizeInboxMessage(m))
    .sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? ''))
}
/** latestAt = 最新一封的 created_at:同一封信被改写后重新排到最前时,只有它会变。 */
export const getInboxUnreadCount = async (t: EngineTarget): Promise<InboxUnreadCount> => {
  const channel = readInboxChannel()
  if (!channel) return usesClientInbox()
    ? legacyClientInbox() ? localInbox.unreadCount() : { count: 0, latestId: null }
    : request(t, '/agent/inbox/unread-count')
  // Public Unit account tasks accept list filters but reject the count option.
  const publicTasks = window.tangu?.unitPublicEntry && window.tangu.engineInbox
  let counted = usesClientInbox() || publicTasks ? null : await request<InboxUnreadCount>(t, '/agent/inbox/unread-count?excludeCloudOrigin=1')
  if (!counted?.supportsExcludeCloudOrigin) {
    const local = localMessages(await engineInboxList(t, 'all'), true)
    counted = {
      count: local.filter((m) => !m.read_at && !m.archived_at).length,
      latestId: local[0]?.id ?? null,
      latestAt: local[0]?.created_at,
      revision: local.map((m) => `${m.id}:${m.read_at}:${m.archived_at}:${m.created_at}:${m.title}`).join('|'),
    }
  } else if (channel.importLegacy && counted.legacy) {
    const legacy = counted.legacy.map((m) => ({
      ...m,
      body: '',
      title_en: null,
      body_en: null,
      thread: null,
      attachments: null,
      expires_at: null,
    })) as InboxMessage[]
    const done = importedInboxState.get(channel) ?? new Set<string>()
    const pending = legacy.filter((m) => m.origin_broadcast_id && (m.read_at || m.archived_at) && m.read_by !== 'cloud' && !done.has(m.id))
    let imported = true
    try { if (pending.length) await channel.importLegacy(pending) } catch { imported = false }
    if (imported) {
      pending.forEach((m) => done.add(m.id))
      done.add('__archived')
      importedInboxState.set(channel, done)
    }
  }
  let cloud
  try { cloud = await channel.unreadCount(); cloudUnreadSnapshots.set(channel, cloud) }
  catch (error) { if (usesClientInbox()) throw error; cloud = cloudUnreadSnapshots.get(channel) ?? { count: 0, latestId: null } }
  const localFirst = !!counted.latestId && (!cloud.latestId || (counted.latestAt ?? '') > (cloud.latestCreatedAt ?? ''))
  return { count: cloud.count + counted.count,
    latestId: localFirst ? counted.latestId : cloud.latestId,
    latestAt: localFirst ? counted.latestAt : cloud.latestCreatedAt,
    revision: `${cloud.revision ?? ''}:${counted.revision ?? ''}` }
}
export const patchInboxMessage = async (t: EngineTarget, id: string, patch: { read?: boolean; archived?: boolean }) =>
  cloudId(id) ? requiredInboxChannel().patch(id, patch)
    : usesClientInbox() ? localInbox.patch(id, patch)
    : request<{ ok: boolean }>(t, `/agent/inbox/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) })
export const readAllInbox = async (t: EngineTarget) => {
  const tasks: Promise<unknown>[] = []
  const channel = readInboxChannel()
  if (channel) tasks.push(channel.readAll())
  if (!usesClientInbox()) tasks.push(request(t, '/agent/inbox/read-all', { method: 'POST' }))
  else if (!channel && legacyClientInbox()) tasks.push(localInbox.readAll())
  const results = await Promise.allSettled(tasks)
  const failure = results.find((r) => r.status === 'rejected')
  if (failure?.status === 'rejected') throw failure.reason
  return { ok: true }
}
export const deleteInboxMessage = async (t: EngineTarget, id: string) =>
  cloudId(id) ? requiredInboxChannel().remove(id)
    : usesClientInbox() ? localInbox.remove(id)
    : request<{ ok: boolean }>(t, `/agent/inbox/${encodeURIComponent(id)}`, { method: 'DELETE' })
export const pullInbox = async (t: EngineTarget): Promise<{ pulled: boolean; added: number; detail?: string }> => {
  if (readInboxChannel()) { await readInboxChannel()!.unreadCount(); return { pulled: true, added: 0 } }
  if (usesClientInbox()) return legacyClientInbox() ? localInbox.pull(t) : { pulled: false, added: 0 }
  return request(t, '/agent/inbox/pull', { method: 'POST' })
}
const requiredInboxChannel = () => {
  const channel = readInboxChannel()
  if (!channel) throw new Error('Cloud inbox unavailable')
  return channel
}
/** Muse letters belong to the selected engine. */
export const claimOnEngine = (t: EngineTarget, id: string, client?: string) =>
  request<{ ok: boolean; alreadyClaimed: boolean }>(t, `/agent/inbox/${encodeURIComponent(id)}/claim`, { method: 'POST', body: JSON.stringify({ client }) })
export const claimInboxAttachment = async (t: EngineTarget, id: string, client?: string) =>
  cloudId(id) ? requiredInboxChannel().claim(id, client)
    : usesClientInbox() ? Promise.reject(new Error('Cloud inbox unavailable')) : claimOnEngine(t, id, client)
export const postInboxMessage = (t: EngineTarget, msg: { title: string; body?: string; sender_id?: string; idempotencyKey?: string }) =>
  usesClientInbox() ? Promise.resolve({ ok: false, id: '' })
    : request<{ ok: boolean; id: string }>(t, '/agent/inbox', { method: 'POST', body: JSON.stringify(msg) })

// ── Slash 命令目录（内置来自引擎的 commandCatalog；custom 来自 ~/.tangu/commands/*.md）──
export interface CustomCommandInfo { name: string; description: string; argHint?: string }
export interface CommandsCatalogResponse {
  builtin: Array<{ name: string; key: string; zh: string; en: string; arg?: string; surfaces: string[]; aliases?: string[] }>
  custom: CustomCommandInfo[]
  dir: string | null
}

/** 用户自定义命令列表。引擎不可达/云端 profile 无此能力 → 空表（输入框照常可用）。 */
export const getCustomCommands = (t: EngineTarget) =>
  request<CommandsCatalogResponse>(t, '/agent/commands')
    .then((r) => r.custom || [])
    .catch(() => [] as CustomCommandInfo[])

/** 展开自定义命令（$ARGUMENTS/$1..$9 的替换在服务端做，两端不各写一份正则）。 */
export const expandCustomCommand = (t: EngineTarget, name: string, args: string) =>
  request<{ text: string }>(t, `/agent/commands/${encodeURIComponent(name)}/expand`, {
    method: 'POST',
    body: JSON.stringify({ args }),
  }).then((r) => r.text)

// ── 项目上下文(桌面「PROJECT 详情」;只有本地引擎有,按 sessionId 绑定项目 —— cwd 不从客户端传)──
/** 形状不对(老引擎 / 桩引擎对未知路由回 200 空对象)按 404 抛:面板显示「只在本地引擎上可用」,而不是拿 undefined.doc 崩掉整个右栏。 */
const projectContextShape = (r: ProjectContext): ProjectContext => {
  if (!r || typeof r !== 'object' || !r.doc || !r.git || !Array.isArray(r.skills)) throw Object.assign(new Error('Project context unavailable'), { status: 404 })
  // repos(多仓 Git):只认形状对的;不是数组(老引擎 / 桩)= 不带,Git 页照旧只有 git 那一个
  if (r.repos !== undefined && !Array.isArray(r.repos)) return { ...r, repos: undefined, reposMore: undefined }
  if (r.repos) return { ...r, repos: r.repos.filter((x) => x && typeof x.id === 'string' && typeof x.name === 'string' && typeof x.root === 'string') }
  return r
}
export const getProjectContext = (t: EngineTarget, sessionId: string) =>
  request<ProjectContext>(t, `/agent/project-context?sessionId=${encodeURIComponent(sessionId)}`).then(projectContextShape)
/** 有会话就按 sessionId 绑定;没有会话可借的项目(全删光又加回来)按路径读用户侧记录 —— 只有这个只读端点收 cwd。 */
export const getProjectSettings = (t: EngineTarget, ref: { sessionId: string } | { cwd: string }, opts?: { timeoutMs?: number }) =>
  request<{ settings: ProjectSettings | null }>(t, `/agent/project-context/settings?${'sessionId' in ref ? `sessionId=${encodeURIComponent(ref.sessionId)}` : `cwd=${encodeURIComponent(ref.cwd)}`}`, undefined, opts).then((r) => r.settings ?? null)
// ── 项目的 git 动作(PROJECT 详情「Git」页;用户点了才做)。失败带机器码 code(not_repo / nothing_to_commit / embedded_repo /
//    too_many_files / large_files / no_identity / invalid_branch / no_remote / no_upstream / diverged / dirty_worktree /
//    forsion_git_needs_setup / git_failed …)+ info(git 原文 / 点名的文件 / 要去的网址)。
//    成功一律带回新的项目上下文,面板一次刷新。
//    context 为 null = 动作做完了、只是随后读上下文失败:调用方照「成功」处理并自己重读,别报成失败(用户会重试 → 重复提交)。
//    trust=true = 用户刚点了「信任并继续」(仓库自带会执行程序的配置)。
//    多仓 Git(11-07):ref = 会话 id(老写法,= 项目自己那个仓)或 { sessionId, repo }(repo = ProjectRepoInfo.id,引擎在它算的清单里认)。
//    写动作另回 repoGit = 那个仓的新摘要;null = 动作做完、只是重读失败(调用方自己重读,别报失败)。
export type GitRef = string | { sessionId: string; repo?: string }
/** 请求体里的会话 + 仓:没点名仓就不带 repo 键(老引擎照旧)。 */
const gitRefBody = (ref: GitRef): { sessionId: string; repo?: string } =>
  typeof ref === 'string' ? { sessionId: ref } : ref.repo ? { sessionId: ref.sessionId, repo: ref.repo } : { sessionId: ref.sessionId }
const gitRefQuery = (ref: GitRef): string => {
  const b = gitRefBody(ref)
  return `sessionId=${encodeURIComponent(b.sessionId)}${b.repo ? `&repo=${encodeURIComponent(b.repo)}` : ''}`
}
type WithRepoGit = { repoGit?: GitSummary | null }
const withContext = <T extends { context: ProjectContext | null }>(r: T): T => ({ ...r, context: r.context ? projectContextShape(r.context) : null })
const gitPost = <T,>(t: EngineTarget, action: string, body: object, timeoutMs = 60_000) =>
  request<T>(t, `/agent/project-context/git/${action}`, { method: 'POST', body: JSON.stringify(body) }, { timeoutMs })
export const gitInitProject = (t: EngineTarget, sessionId: string) =>
  gitPost<{ createdGitignore: boolean; context: ProjectContext | null }>(t, 'init', { sessionId }).then(withContext)
/** 一个仓的现场(Git 页点进不是项目自己的那个仓时)。不认得的 id → 400 unknown_repo;老引擎 → 404。 */
export const getGitRepo = (t: EngineTarget, sessionId: string, repo: string) =>
  request<{ repo: ProjectRepoInfo; git: GitSummary }>(t, `/agent/project-context/git/repo?${gitRefQuery({ sessionId, repo })}`).then((r) => {
    if (!r || typeof r !== 'object' || !r.git || typeof r.git !== 'object') throw Object.assign(new Error('Repository unavailable'), { status: 404 })
    return r
  })
/** 仓里没登记的内嵌仓三选一:exclude = 只在这台电脑上不收它(列成独立的仓);ignore = 写进 .gitignore;submodule = 登记成子模块(它得有远端)。
 *  err.code:not_embedded / no_remote(子模块要内嵌仓有远端)/ 通常的 git 机器码。 */
export const gitEmbeddedProject = (t: EngineTarget, ref: GitRef, path: string, how: 'exclude' | 'ignore' | 'submodule', trust = false) =>
  gitPost<{ embedded: { path: string; how: 'exclude' | 'ignore' | 'submodule' }; context: ProjectContext | null } & WithRepoGit>(t, 'embedded', { ...gitRefBody(ref), path, how, trust }).then(withContext)
export const gitTrustProject = (t: EngineTarget, ref: GitRef) =>
  gitPost<{ trusted: boolean; context: ProjectContext | null } & WithRepoGit>(t, 'trust', gitRefBody(ref)).then(withContext)
/** 这次会提交的文件(有已暂存的只列已暂存的,stagedOnly=true)。 */
export const gitPendingProject = (t: EngineTarget, ref: GitRef, trust = false) =>
  gitPost<{ files: Array<{ code: string; path: string; from?: string }>; total: number; stagedOnly: boolean; token: string; tooMany?: boolean; /** 这次提交会署的名字和邮箱;凑不齐 = null(老引擎不回这一项)。 */ identity?: GitIdentity | null }>(t, 'pending', { ...gitRefBody(ref), trust })
/** 用会话自己的模型写一条提交信息(计入额度)。 */
export const generateGitCommitMessage = (t: EngineTarget, ref: GitRef, trust = false) =>
  gitPost<{ message: string }>(t, 'message', { ...gitRefBody(ref), trust }, 120_000).then((r) => r.message)
/** expect = 提交框里那份清单的指纹:用户看完之后改动又变了,引擎回 changes_changed,不会悄悄多提交。 */
export const gitCommitProject = (t: EngineTarget, ref: GitRef, message: string, expect: string | undefined, trust = false) =>
  gitPost<{ commit: { sha: string; subject: string; stagedOnly: boolean }; context: ProjectContext | null } & WithRepoGit>(t, 'commit', { ...gitRefBody(ref), message, trust, ...(expect ? { expect } : {}) }, 120_000).then(withContext)
export const gitCreateProjectBranch = (t: EngineTarget, ref: GitRef, name: string, trust = false) =>
  gitPost<{ branch: string; context: ProjectContext | null } & WithRepoGit>(t, 'branch', { ...gitRefBody(ref), name, trust }).then(withContext)
/** remote = 「只推送这一次」:推到这个远端的同名分支,不改推送去向。ownCredentials = 带去的账号被拒、这次照这台电脑自己的 git 凭据推上去的。
 *  带去的账号和电脑自己的都被拒 → err.code 'credential_denied'。 */
export const gitPushProject = (t: EngineTarget, ref: GitRef, trust = false, remote?: string) =>
  gitPost<{ remote: string; branch: string; target: string; output: string; ownCredentials?: boolean; context: ProjectContext | null } & WithRepoGit>(t, 'push', { ...gitRefBody(ref), trust, ...(remote ? { remote } : {}) }, 180_000).then(withContext)
/** 「以后推送到这里」:当前分支的上游改成这个远端的同名分支(只写配置,不推)。err.code:no_remote / detached。 */
export const gitSetPushTargetProject = (t: EngineTarget, ref: GitRef, remote: string) =>
  gitPost<{ pushTarget: { remote: string; branch: string }; context: ProjectContext | null } & WithRepoGit>(t, 'push-target', { ...gitRefBody(ref), remote }).then(withContext)
/** 拉取:fetch 当前分支上游所在的远端,然后只做快进。updated=false = 没有要拉的(已经一致,或只是本地领先 ahead 个)。
 *  两边各有新提交 → err.code 'diverged'(只报告,不合并、不变基);没有上游 → 'no_upstream';没提交的改动挡住 → 'dirty_worktree'。
 *  远端是 Forsion Git 且登录了 Forsion 时,引擎自己带凭据(推送同理),这里不用管。 */
export const gitPullProject = (t: EngineTarget, ref: GitRef, trust = false) =>
  gitPost<{ pull: { remote: string; branch: string; upstream: string; updated: boolean; commits: number; ahead: number; ownCredentials?: boolean }; context: ProjectContext | null } & WithRepoGit>(t, 'pull', { ...gitRefBody(ref), trust }, 450_000).then(withContext)
/** 项目的 Git 托管状态。
 *  forsionGit = 这里能不能「发布到 Forsion Git」:登录了 Forsion、云端有 Forsion Git 且给人发推拉凭据 → 站点地址 + 由文件夹名整理出来的仓库名
 *  (整理不出来是空串,让用户自己填)。
 *  github = 云端开了 GitHub 绑定时:当前 Forsion 账号绑没绑(login = GitHub 登录名);remote = 这个项目的 origin 是引擎会用绑定账号
 *  推拉的那种远端(https://github.com/…,地址里没有自带凭据)。绑定 / 解绑只在账户中心做。
 *  老引擎(404)/ 读不到 → null = 两样都不出现,不报错。 */
export interface GitHosting {
  forsionGit: { webUrl: string; name: string } | null
  /** name = 「发布到 GitHub」预填的仓库名(整理不出来是空串)。 */
  github: { linked: boolean; login?: string; remote: boolean; name: string } | null
  /** 引擎有「连接已有远端」。 */
  connect: boolean
}
/** Chat 链接悬停卡的富卡数据(GitHub / Forsion Git 的 PR、issue;引擎用这台机器上绑定的凭据去问,渲染层不直连外站)。
 *  认不得 / 问不到 / 老引擎(404)/ 远端设备不放行 → null:卡片照出素卡,不报错。 */
export interface LinkPreview {
  source: 'github' | 'forsion-git'
  kind: 'pr' | 'issue'
  repo: string
  number: number
  title: string
  state: 'open' | 'draft' | 'merged' | 'closed'
  author?: string
  /** 合并 / 关闭 / 创建时刻(ISO)。 */
  at?: string
  additions?: number
  deletions?: number
  changedFiles?: number
  comments?: number
}
const LINK_STATES = new Set(['open', 'draft', 'merged', 'closed'])
export const getLinkPreview = (t: EngineTarget, url: string): Promise<LinkPreview | null> =>
  request<{ preview?: LinkPreview | null }>(t, `/agent/link-preview?url=${encodeURIComponent(url)}`, undefined, { timeoutMs: 8000 })
    .then((r) => (r.preview && typeof r.preview.title === 'string' && typeof r.preview.repo === 'string' && LINK_STATES.has(r.preview.state) ? r.preview : null))
    .catch(() => null)
export const getGitHosting = (t: EngineTarget, ref: GitRef): Promise<GitHosting | null> =>
  request<Partial<GitHosting>>(t, `/agent/project-context/git/hosting?${gitRefQuery(ref)}`, undefined, { timeoutMs: 8000 })
    .then((r): GitHosting => ({
      forsionGit: r.forsionGit && typeof r.forsionGit.webUrl === 'string' ? r.forsionGit : null,
      github: r.github && typeof r.github.linked === 'boolean' ? { linked: r.github.linked, login: typeof r.github.login === 'string' ? r.github.login : undefined, remote: r.github.remote === true, name: typeof r.github.name === 'string' ? r.github.name : '' } : null,
      connect: r.connect === true,
    })).catch(() => null)
/** Forsion Git 上等这个人审的合并请求(Git 卡的一行;引擎用 Forsion 发的推拉凭据去问站上)。读不到 / 老引擎没有这条 → null。 */
export interface GitReviews { items: Array<{ repo: string; number: number; title: string; url: string }>; total: number; web: string }
export const getGitReviews = (t: EngineTarget, sessionId: string): Promise<GitReviews | null> =>
  request<{ reviews?: GitReviews | null }>(t, `/agent/project-context/git/reviews?sessionId=${encodeURIComponent(sessionId)}`, undefined, { timeoutMs: 8000 })
    .then((r) => (r.reviews && Array.isArray(r.reviews.items) && typeof r.reviews.web === 'string' ? r.reviews : null))
    .catch(() => null)
/** 发布到 GitHub:Forsion 账号绑了 GitHub 时,在那个 GitHub 账号下建一个私有仓库,加成远端并推送当前分支。
 *  没有远端时它叫 origin;已经有了叫 github(不碰原来的)。target = 以后推送到这里(缺省 true);false = 只推这一次。
 *  err.code:invalid_repo_name / no_commits / github_not_linked / github_relink_required / github_repo_exists(同名的非私有仓库已在,没往里推)
 *  / github_api_failed / github_unreachable。 */
export const gitPublishGithubProject = (t: EngineTarget, ref: GitRef, name: string, trust = false, target = true) =>
  gitPost<{ publish: { url: string; name: string; remote: string; branch: string; target: string }; context: ProjectContext | null } & WithRepoGit>(t, 'publish-github', { ...gitRefBody(ref), name, trust, target }, 180_000).then(withContext)
/** 连接已有远端:把 url 加成远端并当场连一次(只列分支)。没有远端时它叫 origin;已经有了按主机名起名。
 *  target = 以后推送到这里(缺省 true:当前分支的上游改成它);upstream = 远端上真有这条分支时的「x/main」。
 *  连不上引擎会把刚加的远端撤掉。err.code:invalid_remote_url / remote_unreachable / github_not_linked …。 */
export const gitConnectRemoteProject = (t: EngineTarget, ref: GitRef, url: string, trust = false, target = true) =>
  gitPost<{ remote: { remote: string; upstream: string | null; target?: boolean }; context: ProjectContext | null } & WithRepoGit>(t, 'remote', { ...gitRefBody(ref), url, trust, target }, 90_000).then(withContext)
/** 发布到 Forsion Git:把一个远端设到 `<站点>/<自己的用户名>/<name>.git` 并推送当前分支(站上自动建成私有仓库)。
 *  远端名与 target 同 gitPublishGithubProject(已经有远端时叫 forsion)。没推上去引擎会把刚加的远端撤掉(可以换个名字再来);
 *  err.code:invalid_repo_name / no_commits / forsion_git_*。 */
export const gitPublishProject = (t: EngineTarget, ref: GitRef, name: string, trust = false, target = true) =>
  gitPost<{ publish: { url: string; name: string; remote: string; branch: string; target: string }; context: ProjectContext | null } & WithRepoGit>(t, 'publish', { ...gitRefBody(ref), name, trust, target }, 180_000).then(withContext)
/** 克隆对话框里的「我的仓库」:host = forsion(Forsion Git)| github(绑定的 GitHub 账号),最近更新的在前、最多 50 个。
 *  这里没有那个站(没登录 / 云端没开)→ null;err.code:github_not_linked / github_relink_required / github_unreachable / forsion_git_*。 */
export interface GitRemoteRepo { fullName: string; private: boolean; cloneUrl: string; updatedAt: string | null }
export const listGitRepos = (t: EngineTarget, host: 'forsion' | 'github'): Promise<GitRemoteRepo[] | null> =>
  request<{ repos: GitRemoteRepo[] | null }>(t, `/agent/git/repos?host=${host}`, undefined, { timeoutMs: 30_000 }).then((r) => (Array.isArray(r.repos) ? r.repos : null))
/** 从 Git 克隆:把 url 克隆到 `<parent>/<name>`(目标已经在了引擎会拒),回那个文件夹;调用方随后把它加成项目。
 *  远端在 Forsion Git / GitHub 时引擎自己带凭据。超时放到引擎那边的 15 分钟之外一点,别让这边先断。
 *  err.code:invalid_remote_url / invalid_folder_name / invalid_folder / target_exists / remote_unreachable / git_timeout / github_not_linked …。 */
export const gitCloneRepo = (t: EngineTarget, url: string, parent: string, name: string) =>
  request<{ path: string; name: string }>(t, '/agent/git/clone', { method: 'POST', body: JSON.stringify({ url, parent, name }) }, { timeoutMs: 16 * 60_000 })
/** 「设置 → Git」的「账号」:Forsion Git 的站点(账号跟着 Forsion 账号走)、GitHub 绑没绑、不看具体仓库时提交会署的名字和邮箱。
 *  只读状态;老引擎(404)/ 读不到 → null = 整块不出现。 */
/** forsionGit.username = 站上的用户名(只在这台电脑推拉过 Forsion Git、手里有那枚凭据时才知道;不为显示去取)。 */
export interface GitAccounts { forsionGit: { webUrl: string; username?: string } | null; github: { linked: boolean; login?: string } | null; identity: GitIdentity | null }
export const getGitAccounts = (t: EngineTarget): Promise<GitAccounts | null> =>
  request<Partial<GitAccounts>>(t, '/agent/git-accounts', undefined, { timeoutMs: 10_000 })
    .then((r): GitAccounts => ({
      forsionGit: r.forsionGit && typeof r.forsionGit.webUrl === 'string' ? { webUrl: r.forsionGit.webUrl, ...(typeof r.forsionGit.username === 'string' ? { username: r.forsionGit.username } : {}) } : null,
      github: r.github && typeof r.github.linked === 'boolean' ? { linked: r.github.linked, login: typeof r.github.login === 'string' ? r.github.login : undefined } : null,
      identity: r.identity && typeof r.identity.name === 'string' && typeof r.identity.email === 'string' ? r.identity : null,
    })).catch(() => null)
/** 「设置 → Git」。writable=false(云端 worker 的 config.json 是所有用户共用的)时设置页只读说明、不给改。 */
export const getGitSettings = (t: EngineTarget) =>
  request<{ settings: GitSettings; defaults: GitSettings; writable: boolean }>(t, '/agent/git-settings')
/** 逐键改;某键给 null = 恢复缺省。 */
export const setGitSettings = (t: EngineTarget, patch: { [K in keyof GitSettings]?: GitSettings[K] | null }) =>
  request<{ settings: GitSettings }>(t, '/agent/git-settings', { method: 'PUT', body: JSON.stringify(patch) }).then((r) => r.settings)
/** 「设置 → 模型 → 提供方 → 发给模型之前」(引擎 routes/masking.ts)。writable=false = 引擎不在这台电脑上,不显示这一节。 */
export interface MaskingSettings { secrets: boolean; personal: boolean; action: 'mask' | 'warn' | 'block' }
export interface MaskAllowEntry { hash: string; kind: string; len: number; at: number }
export interface MaskingState { writable: boolean; settings?: MaskingSettings; allow?: MaskAllowEntry[]; recent?: { values: number; sessions: number } }
export interface MaskLogLine { t: number; sid: string; action: MaskingSettings['action']; hits: Array<{ kind: string; ph: string; head: string; len: number }> }
export const getMasking = (t: EngineTarget) => request<MaskingState>(t, '/agent/masking')
export const setMasking = (t: EngineTarget, patch: Partial<MaskingSettings>) =>
  request<{ settings: MaskingSettings }>(t, '/agent/masking', { method: 'PUT', body: JSON.stringify(patch) }).then((r) => r.settings)
/** 加进「从不遮住」:引擎只存这个值的 HMAC。 */
export const addMaskAllow = (t: EngineTarget, value: string, kind: string) =>
  request<{ entry: MaskAllowEntry }>(t, '/agent/masking/allow', { method: 'POST', body: JSON.stringify({ value, kind }) }).then((r) => r.entry)
export const removeMaskAllow = (t: EngineTarget, hash: string) =>
  request<{ allow: MaskAllowEntry[] }>(t, `/agent/masking/allow/${encodeURIComponent(hash)}`, { method: 'DELETE' }).then((r) => r.allow)
export const getMaskLog = (t: EngineTarget) => request<{ lines: MaskLogLine[] }>(t, '/agent/masking/log').then((r) => r.lines)
/** 改一条项目记忆(一句话,≤300 字)。409 = 读出之后被别处改过(没有改);放不下 → err.code 'MEMORY_FULL'。 */
export const editProjectMemory = (t: EngineTarget, sessionId: string, id: string, fact: string, expectedVersion: string) =>
  request<{ memory: ProjectMemoryView }>(t, '/agent/project-context/memory', { method: 'PATCH', body: JSON.stringify({ sessionId, id, fact, expectedVersion }) }).then((r) => r.memory)
/** 删一条项目记忆。409 = 记忆在读出之后被别处改过(没有删除);调用方重载后再删。 */
export const forgetProjectMemory = (t: EngineTarget, sessionId: string, id: string, expectedVersion: string) =>
  request<{ memory: ProjectMemoryView }>(t, '/agent/project-context/memory', { method: 'DELETE', body: JSON.stringify({ sessionId, id, expectedVersion }) }).then((r) => r.memory)
/** 对一条待确认的项目记忆候选点「采纳 / 丢弃」。404 = 那条已经不在了;采纳时放不下 → err.code 'MEMORY_FULL'。 */
export const resolveProjectCandidate = (t: EngineTarget, sessionId: string, id: string, action: 'adopt' | 'dismiss') =>
  request<{ memory: ProjectMemoryView }>(t, '/agent/project-context/memory/candidate', { method: 'POST', body: JSON.stringify({ sessionId, id, action }) }).then((r) => r.memory)
/** 把写满压缩时合并 / 去掉的一句原样记回项目记忆。404 = 那一句已经不在记录里;放不下 → err.code 'MEMORY_FULL'。 */
export const restoreProjectMemoryFact = (t: EngineTarget, sessionId: string, id: string) =>
  request<{ memory: ProjectMemoryView }>(t, '/agent/project-context/memory/restore', { method: 'POST', body: JSON.stringify({ sessionId, id }) }).then((r) => r.memory)
/** 项目记忆分层(11-09 2b):手点「整理」(先挪进详情,再丢过时的;要等后台模型,给长一点的时限)、整次撤销、钉住。只在宿主本机。
 *  时限 = 引擎整理一整次的截止(projectMemoryCompact 的 ORGANIZE_DEADLINE_MS,610 秒)+ 10 秒,两边一起改。 */
export const organizeProjectMemory = (t: EngineTarget, sessionId: string) =>
  request<ProjectMemoryOrganizeOutcome>(t, '/agent/project-context/memory/organize', { method: 'POST', body: JSON.stringify({ sessionId }) }, { timeoutMs: 620_000 })
export const undoProjectMemoryOrganize = (t: EngineTarget, sessionId: string, id: string) =>
  request<{ memory: ProjectMemoryView; changed: string[] }>(t, '/agent/project-context/memory/organize/undo', { method: 'POST', body: JSON.stringify({ sessionId, id }) })
export const pinProjectMemoryEntry = (t: EngineTarget, sessionId: string, body: { id: string; pinned: boolean; expectedVersion?: string }) =>
  request<{ memory: ProjectMemoryView }>(t, '/agent/project-context/memory/pin', { method: 'POST', body: JSON.stringify({ sessionId, ...body }) }).then((r) => r.memory)
// ── 项目文件夹搬走后重新指向(引擎 services/projectRelink.ts;只在本机引擎上,手机 / 网页拿到的是空表)──
/** 本人会话里出现过、现在不在原处的本地项目路径(外接盘没挂上也算 —— 只拿来打标记)。 */
export const getMissingProjects = (t: EngineTarget) =>
  request<{ missing: string[] }>(t, '/agent/project-context/missing').then((r) => (Array.isArray(r?.missing) ? r.missing : []))
/** 旧路径只从会话行取(sessionId = 这个项目里的任一会话)。 */
export const getRelinkInfo = (t: EngineTarget, sessionId: string) =>
  request<RelinkInfo>(t, `/agent/project-context/relink?sessionId=${encodeURIComponent(sessionId)}`)
export const relinkProject = (t: EngineTarget, sessionId: string, path: string, merge = false) =>
  request<RelinkResult>(t, '/agent/project-context/relink', { method: 'POST', body: JSON.stringify({ sessionId, path, merge }) })
export const initProjectContext = (t: EngineTarget, sessionId: string) =>
  request<{ createdDir: boolean; createdDoc: boolean; context: ProjectContext }>(t, '/agent/project-context/init', { method: 'POST', body: JSON.stringify({ sessionId }) }).then((r) => ({ ...r, context: projectContextShape(r.context) }))
/** 409 = 文件在读出之后被别处改过(没有写入);调用方提示用户重载。 */
export const putProjectDoc = (t: EngineTarget, sessionId: string, content: string, expectedMtimeMs?: number | null) =>
  request<{ path: string; mtimeMs: number }>(t, '/agent/project-context/doc', { method: 'PUT', body: JSON.stringify({ sessionId, content, ...(expectedMtimeMs != null ? { expectedMtimeMs } : {}) }) })
export const putProjectSettings = (t: EngineTarget, sessionId: string, settings: ProjectSettings | null) =>
  request<{ settings: ProjectSettings | null }>(t, '/agent/project-context/settings', { method: 'PUT', body: JSON.stringify({ sessionId, settings }) }).then((r) => r.settings ?? null)
export const createProjectSkill = (t: EngineTarget, sessionId: string, input: { slug: string; name: string; description: string; content: string }) =>
  request<{ skill: ProjectSkillInfo }>(t, '/agent/project-context/skills', { method: 'POST', body: JSON.stringify({ sessionId, ...input }) }).then((r) => r.skill)
/** 项目技能整夹进回收站(路径取自 GET 返回的那一行,引擎只认清单里有的)。 */
export const deleteProjectSkill = (t: EngineTarget, sessionId: string, path: string) =>
  request<{ trashId: string }>(t, '/agent/project-context/skills', { method: 'DELETE', body: JSON.stringify({ sessionId, path }) })
/** 图标只经这组端点改(PUT settings 保留 icon 现值)。导入图片:引擎按文件头认类型,写进项目的 `.tangu/icon.<ext>`;返回落盘后的默认项。 */
export const uploadProjectIcon = (t: EngineTarget, sessionId: string, data: string) =>
  request<{ settings: ProjectSettings | null }>(t, '/agent/project-context/icon', { method: 'POST', body: JSON.stringify({ sessionId, data }) }).then((r) => r.settings ?? null)
/** 设 emoji 图标(原来指向的图片由引擎删掉)。 */
export const setProjectIconEmoji = (t: EngineTarget, sessionId: string, emoji: string) =>
  request<{ settings: ProjectSettings | null }>(t, '/agent/project-context/icon', { method: 'POST', body: JSON.stringify({ sessionId, emoji }) }).then((r) => r.settings ?? null)
/** 移除图标(emoji 或图片都清)。 */
export const deleteProjectIcon = (t: EngineTarget, sessionId: string) =>
  request<{ settings: ProjectSettings | null }>(t, `/agent/project-context/icon?sessionId=${encodeURIComponent(sessionId)}`, { method: 'DELETE' }).then((r) => r.settings ?? null)
/** 图标图片 → objectURL;没有图片 / 云端引擎 / 网络错 → null。 */
export async function fetchProjectIcon(t: EngineTarget, ref: { sessionId: string } | { cwd: string }): Promise<string | null> {
  try {
    const q = 'sessionId' in ref ? `sessionId=${encodeURIComponent(ref.sessionId)}` : `cwd=${encodeURIComponent(ref.cwd)}`
    const response = await blobFetch(t, `${t.base}/agent/project-context/icon?${q}`)
    if (!response.ok) return null
    return URL.createObjectURL(await response.blob())
  } catch { return null }
}

export interface SuperSettings {
  /** 选「跟随默认」时实际会用的模型;旧引擎或读不出时没有 */
  followModel?:string
  /** 卜算子正连着失败(只有 slug = muse 会带) */
  failure?:{kind:'quota'|'other';chatgpt:boolean;count:number;capped:boolean;resetAt?:number;error:string}
  /** 卜算子因为后台额度用完停着(只有 slug = muse、停着时才带) */
  quotaPause?:import('../../../../tangu-agent/src/contracts/quotaPause').QuotaPauseView
  refreshAt?:number
  overview?:{remaining:number|null;legacy:number;agents:Array<{slug:string;used:number;pending:number;unconfirmed?:number;cached:number;gross:number;left:number|null;projected:number;status:string;lane?:string;wake?:number;due?:number}>}
  portable?:{version:number;enabled:false;pace:number;autonomy:string;cap:number;freezeGrowth:boolean}
  milestones?:Array<{id:string;at:number;text:string;kind:string;source?:string}>
  connections?:Array<{peer:string;since:number;last?:number;messages:number;projects:string[]}>
  repeatHours?:number; localOnly?:boolean
  rooms?:Array<{id:string;title:string;members:string[];owner:string;invited:string[];former:string[];muted:string[];following?:string[];status:string;kind:string;result?:string;receipts?:Array<{slug:string;action:string;charge:string;tokens:number}>}>
  project:string;criterion:string;reviewSkill:string;feedRead:boolean; discover:boolean; exchange:boolean; visibleBrowser:boolean; reading:string; shareFindings:boolean; freezeGrowth:boolean; more?:boolean
  goal?:{id:string;question?:string;acceptedCriterion?:string;skill?:string;phase:string;reason?:string;cursor:number;sources:string[];notes:Array<{note:string;quote:string;observation:{title:string;url:string;partial:boolean;at:number}}>}
  growth?:Array<{before:string;after:string;at:number;evidence:string[];reverted?:boolean}>
  skip?:string
  ledger?:Array<{id:string;at:number;lane:string;tokens:number;gross:number;cached?:number;output?:number;model?:string;pending?:boolean;reservation?:"active"|"unknown"|"failed";expiresAt?:number;failure?:'quota'|'auth'|'rate'}>
  enabled:boolean; model:string; focus:string; autonomy:string; pace:number; social:boolean; share:boolean; autoShare:boolean
  total:number; hours:number; cap:number; life:number; socialShare:number; spent:number
  interest:string; plan:string; next:number; impressions:Record<string,string>
  entries:Array<{id:string; source?:string; postId?:string; notify?:string; roomId?:string; from:string; to:string[]; text:string; at:number; kind:string}>
}
export const superSettings = (t: EngineTarget, slug:string, patch?:Partial<SuperSettings>,approve?:string,command?:string,before?:string) =>
  request<SuperSettings>(t, '/agent/special/super' + (patch||approve||command?'':'?slug='+encodeURIComponent(slug)+(before?'&before='+encodeURIComponent(before):'')),
    patch||approve||command ? {method:'POST',body:JSON.stringify({slug,patch,approve,command})} : {}).then(result => {
      if (patch && ['enabled', 'model', 'localOnly'].some((key) => key in patch)) notifySuperChange()
      return result
    })

export const homeMaintenance = <T,>(t: EngineTarget, args: Record<string,unknown>) =>
  request<T>(t,'/agent/human/home-maintenance',{method:'POST',body:JSON.stringify(args)})

import type { PersonaPlan, PersonalChoice } from '../../../../tangu-agent/src/contracts/personaMigration'
export const readPersonaPlan = (t: EngineTarget) =>
  request<{ plan: PersonaPlan | null }>(t, '/agent/persona-migration').then(r => r.plan)
export const confirmPersonaPlan = (t: EngineTarget, token: string, choices: PersonalChoice[]) =>
  request<{ ok: true; moved: Record<string,string[]> }>(t, '/agent/persona-migration', { method: 'POST', body: JSON.stringify({ token, choices }) })

export const getSuperCenter = (t: EngineTarget) =>
  request<import('../../../../tangu-agent/src/contracts/clientTypes').SuperCenter>(t, '/agent/special/super?center=1')

export const editSuperCenter = (t: EngineTarget, scope: string, center: import('../../../../tangu-agent/src/contracts/clientTypes').SuperCenterEdit) =>
  request<{ok: true}>(t, '/agent/special/super', { method: 'POST', body: JSON.stringify({ scope, center }) }).then((r) => {
    if (center.key === 'paused') notifySuperChange()
    return r
  })
