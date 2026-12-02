/**
 * 远程来源(设备能力 MCP 方案 P0 ④,契约 C1 / C3):经 unitWeb 隧道 / P2P / 局域网进来的引擎请求。
 *
 * C1:桌面 unitWeb 代理 /engine/* 时先剥掉入站的 `x-forsion-remote*`,再盖 `x-forsion-remote: tunnel|p2p|lan`
 * 与 `x-forsion-remote-mark: <每次启动的密钥>`(主进程生成,经 env TANGU_REMOTE_MARK_SECRET 交给引擎)。
 * 引擎只要看到 `x-forsion-remote` 就按**远程**处理 —— 标记只会收紧、不会放宽;mark 只用于记录
 * `input.remote.marked`(本机其他进程自己加头 = 未盖章的远程,照样被钳),**绝不**据它信任任何调用方身份。
 *
 * 调用方设备(P1 · K1):unitWeb 只在隧道来路、且 hub 盖章 → unitHost 签 → unitWeb 验签都过了,才盖
 * `x-forsion-remote-caller: b64url({u,k,n,p,r})`。引擎是末跳,只防畸形、不报错:**只在 marked && via==='tunnel'** 时读它
 * (未盖章的远程 = 本机进程自己加的头,永远拿不到 callerUnit),读进 input.remote.callerUnit/callerKind/callerName,
 * 随 run 落库、随派生 run 传播(整对象抄 remote)、进 approval_request 事件与审批卡。
 * ⚠️ 调用方身份**不改变任何审批 / 钳制判定**(D1、C3):它只回答「是谁」,给展示、活动登记与 P2 的 dev_origin 用。
 *
 * 引擎只认 `run.input.remote`(本模块经路由解析、派生 run 显式抄写);请求体 / 会话存值里的任何同名字段一律不作数。
 *
 * C3:远程污点 run 的**有效**审批档 = min(档, config.json `remote.maxApprovalMode`),序 readonly < auto-edit < full-auto,
 * 缺省 auto-edit。设置界面在 P1。
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { getRawSection } from '../core/config.js';
import { remoteCwdForbidden } from '../sandbox/hostSandboxProtection.js';

export type RemoteVia = 'tunnel' | 'p2p' | 'lan';
export type RemoteCallerKind = 'phone' | 'desktop';
export interface RemoteInfo {
  /** 来源入口;头值不在契约内(只可能是本机进程自己加的头)→ undefined,但仍按远程处理(fail-closed)。 */
  via?: RemoteVia;
  /** true = 带着本次启动的 unitWeb 密钥盖章;false = 没盖章 / 盖错。只作记录,不放宽任何东西。 */
  marked: boolean;
  /** 已验证的调用方设备 unit id(hub 盖章 → unitHost 签 → unitWeb 验)。只在 marked && via==='tunnel' 时有;缺席 = 账号级未识别调用方。 */
  callerUnit?: string;
  callerKind?: RemoteCallerKind;
  /** 调用方的登记名(不可信串:已去控制符、截 120;只作展示)。 */
  callerName?: string;
}

export type CapMode = 'readonly' | 'auto-edit' | 'full-auto';
const VIAS = new Set<RemoteVia>(['tunnel', 'p2p', 'lan']);
const RANK: Record<CapMode, number> = { readonly: 0, 'auto-edit': 1, 'full-auto': 2 };

type HeaderBag = Record<string, string | string[] | undefined>;
const headerOf = (headers: HeaderBag | undefined, name: string): string | undefined => {
  const v = headers?.[name];
  return Array.isArray(v) ? v[0] : v;
};

/** sha256 两侧再比:timingSafeEqual 对不等长直接抛,且长度本身不该漏。 */
function markMatches(given: string | undefined): boolean {
  const secret = process.env.TANGU_REMOTE_MARK_SECRET;
  if (!secret || !given) return false;
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(secret).digest();
  return timingSafeEqual(a, b);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CALLER_KINDS = new Set<string>(['phone', 'desktop']);
/** 调用方名字里的控制符、零宽与双向覆写(防在审批卡 / 活动面上伪装成别的名字)。 */
const UNSAFE_NAME_CHARS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;

/** 调用方三字段的**唯一**校验口(头解析与持久化重建共用,两边不会漂):unit 过 uuid、kind 过枚举,二者缺一则三者都丢;
 *  name 去控制符截 120,空了就不带。只在 marked && via==='tunnel' 时才可能有(调用方自己先判)。 */
function callerFields(u: unknown, k: unknown, n: unknown): Pick<RemoteInfo, 'callerUnit' | 'callerKind' | 'callerName'> {
  if (typeof u !== 'string' || !UUID_RE.test(u) || typeof k !== 'string' || !CALLER_KINDS.has(k)) return {};
  const name = typeof n === 'string' ? n.replace(UNSAFE_NAME_CHARS, '').trim().slice(0, 120) : '';
  return { callerUnit: u.toLowerCase(), callerKind: k as RemoteCallerKind, ...(name ? { callerName: name } : {}) };
}

/** `x-forsion-remote-caller` 的 b64url JSON {u,k,n,…};任何不合法 → {}(引擎是末跳,unitWeb 已验;这里只防畸形)。 */
function parseCallerHeader(raw: string | undefined): Pick<RemoteInfo, 'callerUnit' | 'callerKind' | 'callerName'> {
  if (!raw || raw.length > 4096 || !/^[A-Za-z0-9_-]+$/.test(raw)) return {};
  try {
    const j = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    if (!j || typeof j !== 'object' || Array.isArray(j)) return {};
    return callerFields(j.u, j.k, j.n);
  } catch { return {}; }
}

/** 从请求头解析远程来源;无 `x-forsion-remote` → undefined(本机请求)。调用方头只在 marked && via==='tunnel' 时读。 */
export function parseRemoteOrigin(headers: HeaderBag | undefined): RemoteInfo | undefined {
  const raw = headerOf(headers, 'x-forsion-remote');
  if (raw === undefined) return undefined;
  const v = String(raw).trim().toLowerCase();
  const info: RemoteInfo = {
    ...(VIAS.has(v as RemoteVia) ? { via: v as RemoteVia } : {}),
    marked: markMatches(headerOf(headers, 'x-forsion-remote-mark')),
  };
  return info.marked && info.via === 'tunnel' ? { ...info, ...parseCallerHeader(headerOf(headers, 'x-forsion-remote-caller')) } : info;
}

/**
 * 委托管理员档(独立 Unit 的本机开关打开时,hub 签发的操作者声明 role=admin、经 unitWeb 验签的隧道请求)。
 * unitWeb 在头表从零重建时盖 `x-forsion-remote-role: delegated-admin`;引擎只在 marked && via==='tunnel' 时认它(同调用方头的口径),
 * 其它一律 undefined。它只用于 Agent 路由的投影(不藏人设),**不放宽任何审批 / 钳制**,也不进 run 记录(remoteOf 不重建它)。
 */
export type RemoteRole = 'delegated-admin';
export function remoteRole(headers: HeaderBag | undefined): RemoteRole | undefined {
  const info = parseRemoteOrigin(headers);
  if (!info?.marked || info.via !== 'tunnel') return undefined;
  return String(headerOf(headers, 'x-forsion-remote-role') ?? '').trim().toLowerCase() === 'delegated-admin' ? 'delegated-admin' : undefined;
}

/** run.input.remote → RemoteInfo(只认对象形状;来自库里,字段按契约重建,不透传多余键)。
 *  调用方三字段按同一规则重建:via!=='tunnel' 或 !marked 时丢;callerUnit / callerKind 不合法则三者都丢。 */
export function remoteOf(input: any): RemoteInfo | undefined {
  const r = input?.remote;
  if (!r || typeof r !== 'object' || Array.isArray(r)) return undefined;
  const info: RemoteInfo = { ...(VIAS.has(r.via) ? { via: r.via as RemoteVia } : {}), marked: r.marked === true };
  return info.marked && info.via === 'tunnel' ? { ...info, ...callerFields(r.callerUnit, r.callerKind, r.callerName) } : info;
}

/** 驱动这次工具调用 / 审批的调用方设备 unit id(P2 的 dev_origin 只认它,方案 §4.6-1)。缺席 = 账号级未识别 / 本机。 */
export function remoteCallerUnit(ctx: { remote?: RemoteInfo; runId?: string } | undefined): string | undefined {
  return effectiveRemote(ctx)?.callerUnit;
}

/** approval_request.remote 的载荷:来路 + 调用方(不带 marked —— 那是引擎内部的记录位,客户端用不上)。 */
export function remoteApprovalPayload(r: RemoteInfo): { via?: RemoteVia; callerUnit?: string; callerKind?: RemoteCallerKind; callerName?: string } {
  return {
    ...(r.via ? { via: r.via } : {}),
    ...(r.callerUnit ? { callerUnit: r.callerUnit } : {}),
    ...(r.callerKind ? { callerKind: r.callerKind } : {}),
    ...(r.callerName ? { callerName: r.callerName } : {}),
  };
}

/**
 * 会话级远程标记 agent_config.remoteOrigin(§6.5 持久化对象继承污点)。谁盖:远端建的(POST /agent/sessions)、远端分支出的、
 * 远端 PATCH 改了项目路径的、远程污点 run 经 start_project_session 派生出的会话;分支照抄 agent_config 即继承。
 * 谁读:急停登记表 / P1 的远程活动面;桌面设备页的主机文件读范围(/unit/host*:带标记的会话的 project_path 不算会话根,P0 第三轮 D1)。
 * ⚠️ 引擎侧**绝不**当授权依据:桌面会把存值当 agent_config 回传,引擎唯一认的污点是 run.input.remote(路由解析 + 派生 run 显式抄写)。
 * 标记由引擎自己盖:远端写配置改不了它(不在 REMOTE_WRITABLE_CONFIG_KEYS 里),本机写配置(PUT 整对象替换)也抹不掉(见 sessions.ts writeSessionConfig)。
 */
export function remoteOriginMarker(remote: RemoteInfo): Record<string, unknown> {
  // 调用方(P1 · K1)只作会话级展示(跨设备会话列表 / 活动登记);标记只在缺席时盖 = 先到先得。
  return {
    ...(remote.via ? { via: remote.via } : {}), marked: remote.marked,
    ...(remote.callerUnit ? { callerUnit: remote.callerUnit } : {}),
    ...(remote.callerKind ? { callerKind: remote.callerKind } : {}),
    ...(remote.callerName ? { callerName: remote.callerName } : {}),
    at: new Date().toISOString(),
  };
}

/** config.json `remote.maxApprovalMode`(每次现读,改完下一次工具调用即生效);非法 / 缺省 → auto-edit。 */
export function remoteApprovalCap(): CapMode {
  const v = (getRawSection('remote') as any)?.maxApprovalMode;
  return v === 'readonly' || v === 'full-auto' || v === 'auto-edit' ? v : 'auto-edit';
}

/** 档位取小。'custom' 原样返回(规则层的钳制在审批闸里做);未设 → cap(未设在闸里等于免审批)。 */
/** 两个上限里较严的那个(都没有 = undefined)。远程污点上限与会话消息上限(跨树互发)叠加时用。 */
export function minCapMode(a: CapMode | undefined, b: CapMode | undefined): CapMode | undefined {
  if (!a) return b;
  if (!b) return a;
  return RANK[a] <= RANK[b] ? a : b;
}

export function clampApprovalMode(mode: string | undefined, cap: CapMode): CapMode | 'custom' {
  if (mode === 'custom') return mode;
  if (mode === 'readonly' || mode === 'auto-edit' || mode === 'full-auto') return RANK[mode] <= RANK[cap] ? mode : cap;
  return cap;
}

/**
 * 远程**起 run**(POST /agent/runs、TODO 注入照抄的会话配置)不许带的 agent_config 键(§4.7 请求字段钳制,契约 C1 + C7):
 *   verifyCommand —— 以 /bin/sh -c 在宿主执行且不过审批闸;
 *   engineId / soloEngineId —— 外部 ACP 引擎的工具与进程不经本引擎审批闸与路径策略;
 *   extraRoots —— 免审批可写根;
 *   clientCapabilities / client_capabilities —— 会给 run 注册手机能力,而回执打的是云端;
 *   devices —— 设备挂载(P1),远端不可改;
 *   remoteOrigin / remoteContent —— 会话的远程标记(路由侧盖),远端既不能伪造也不能抹掉;
 *   muse / activityAccess / automationOrigin / approvalDeferral —— 引擎内部角色键:muse 让 run 看见 add_muse_todo / set_next_wake /
 *     read_activity,TODO 被批准后排出的 Muse run **不带污点**(Muse 自动档是完全通行)= 远端借 Muse 起一条无钳制的后续执行;
 *     其余几个改的是「有没有人在看、审批往哪排」;
 *   delegatedFrom / delegatedBy / subAgentGrants —— 委派身份与授予(子代理管理工具的开口);
 *   systemPrompt / soul —— 人格替换;toolsMode / toolsList —— 工具黑白名单(本机 Agent 定义的东西)。
 * 这是**起 run** 的剥离名单(请求里其余键是这一轮的正常参数:execMode / preset / cwd / planMode …;cwd 另由 C8 校验)。
 * 会话配置的远程**写**走白名单,见 REMOTE_WRITABLE_CONFIG_KEYS。
 */
export const REMOTE_STRIPPED_CONFIG_KEYS = [
  'verifyCommand', 'engineId', 'soloEngineId', 'extraRoots', 'amadeusExtraRoots', 'clientCapabilities', 'client_capabilities', 'devices', 'remoteOrigin', 'remoteContent', 'remoteApprovalMode',
  'muse', 'activityAccess', 'automationOrigin', 'approvalDeferral', 'delegatedFrom', 'delegatedBy', 'subAgentGrants',
  'systemPrompt', 'soul', 'toolsMode', 'toolsList', 'toolsStrict',
] as const;

/**
 * 契约 C7:远程**写会话配置**(PUT|PATCH /agent/sessions/:id/config、远程 POST /agent/sessions 的初始配置)只收这些键;
 * 其余一律保留存值 —— 存值是本机下一次 run 会照抄的东西,远端改不了、也删不掉。白名单而不是黑名单:明天新加的配置键缺省就远端不可写。
 *   agentSlug —— 选 Agent(其定义的审批档经激活时再钳,C3);
 *   modelId / model —— 模型;thinkingLevel / ultra / effort / reasoningEffort —— 思考档一类;fast —— 出字速度档;
 *   title / name —— 标题一类;
 *   approvalMode —— 钳到上限(C3),custom 不收(见 applyRemoteConfigWrite)。
 * ⚠️ 远端新建的会话因此只存这几个键(execMode / preset / cwd 等不落库):远端那一轮不受影响(run 用请求里的 agent_config),
 * 只是本机日后打开这个会话时看到的是缺省值。与桌面 unitWeb 路由表(engineRoutes.generated.ts)那条注释同一口径。
 */
export const REMOTE_WRITABLE_CONFIG_KEYS: ReadonlySet<string> = new Set([
  'agentSlug', 'modelId', 'model', 'thinkingLevel', 'ultra', 'fast', 'effort', 'reasoningEffort', 'title', 'name', 'approvalMode',
]);

/** 远程请求带来的 agent_config(起 run 用):剥掉受保护键、审批档钳到上限。返回新对象,不改入参。cwd 不在这里动 —— 由路由按 C8 校验、拒整条请求。 */
export function sanitizeRemoteAgentConfig(cfg: Record<string, any>, cap: CapMode = remoteApprovalCap()): Record<string, any> {
  const out: Record<string, any> = { ...cfg };
  for (const k of REMOTE_STRIPPED_CONFIG_KEYS) delete out[k];
  if (typeof out.approvalMode === 'string') out.approvalMode = clampApprovalMode(out.approvalMode, cap);
  return out;
}

/** 契约 C8 的错误码:远程请求的 cwd / project_path 落在根 / 家目录 / 受保护目录(或其祖先)。路由回 400 `{ code, detail }`。 */
export const REMOTE_CWD_FORBIDDEN = 'REMOTE_CWD_FORBIDDEN';
/** 远程请求带来的这些路径里有没有 C8 禁用的(空值 / 非字符串不算 —— 没带就是没设)。 */
export function remoteCwdViolation(...paths: unknown[]): string | null {
  for (const p of paths) if (typeof p === 'string' && p.trim() && remoteCwdForbidden(p.trim())) return p.trim();
  return null;
}
export function remoteCwdErrorBody(p: string): { code: string; detail: string } {
  return {
    code: REMOTE_CWD_FORBIDDEN,
    detail: `A remote session cannot use ${p} as its working directory (the filesystem root, the home folder, and folders that contain protected configuration are not allowed). Pick a project folder instead.`,
  };
}

/** 契约 C9:远端(x-forsion-remote)答审批 / 询问 / 异步审批时夹带 argsOverride → 400。改参数 = 远端改写本机随后要执行的东西
 *  (与设备审批 §6.1 同理,那边 body 只许三值)。「总允许」的降级在审批兑现路由里做(approve_always → approve)。 */
export const REMOTE_ARGS_OVERRIDE_FORBIDDEN = 'REMOTE_ARGS_OVERRIDE_FORBIDDEN';
export function remoteArgsOverrideRejected(headers: Record<string, string | string[] | undefined> | undefined, body: any): boolean {
  return !!parseRemoteOrigin(headers) && body?.argsOverride != null;
}
export const remoteArgsOverrideBody = {
  code: REMOTE_ARGS_OVERRIDE_FORBIDDEN,
  detail: 'Editing the arguments of an approval is only available on the host computer. Approve or reject it as is.',
};

/**
 * 远程写会话配置(next = 合并 / 替换之后的整对象;契约 C7):只有白名单键取 next 的值,其余键一律保留存值
 * (远端既设不了、也删不掉 —— PATCH 的 null / PUT 的漏传都算「删」)。
 * 已有会话用独立的远程审批档。本机继续使用 approvalMode；本机设置的 custom 规则对两个入口均有效。
 * 新建会话的初始审批档照旧受上限约束。
 */
export function applyRemoteConfigWrite(stored: unknown, next: Record<string, any>, cap: CapMode = remoteApprovalCap(), opts: { create?: boolean } = {}): Record<string, any> {
  const prev = stored && typeof stored === 'object' && !Array.isArray(stored) ? (stored as Record<string, any>) : {};
  const has = (o: Record<string, any>, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
  const out: Record<string, any> = {};
  for (const k of Object.keys(prev)) if (!REMOTE_WRITABLE_CONFIG_KEYS.has(k)) out[k] = prev[k];
  for (const k of REMOTE_WRITABLE_CONFIG_KEYS) if (k !== 'approvalMode' && has(next, k)) out[k] = next[k];
  if (prev.approvalMode !== undefined) out.approvalMode = prev.approvalMode;
  const want = next.approvalMode;
  if (prev.approvalMode !== 'custom' && (want === 'readonly' || want === 'auto-edit' || want === 'full-auto')) {
    const mode = clampApprovalMode(want, cap);
    if (opts.create) out.approvalMode = mode;
    else if (mode === prev.approvalMode) delete out.remoteApprovalMode;
    else out.remoteApprovalMode = mode;
  }
  return out;
}

/** A target Agent can supply custom rules when the session has no explicit local policy. */
export async function inheritsCustomApproval(cfg: Record<string, any>): Promise<boolean> {
  if (cfg.approvalMode != null || typeof cfg.agentSlug !== 'string') return false;
  const { getAgent } = await import('../agents/agentRegistry.js');
  return (await getAgent(cfg.agentSlug))?.approvalMode === 'custom';
}

export async function remoteSessionConfigView(cfg: Record<string, any> | null, cap?: CapMode) {
  if (cap && cfg && await inheritsCustomApproval(cfg)) return sessionConfigView({ ...cfg, approvalMode: 'custom' }, cap);
  return sessionConfigView(cfg, cap);
}

/** Keep the remote preference out of local config round trips and apply the current device cap on remote reads. */
export function sessionConfigView(cfg: Record<string, any> | null, cap?: CapMode) {
  if (!cfg) return cfg;
  const { remoteApprovalMode, ...view } = cfg;
  if (cap && view.approvalMode !== 'custom') {
    const mode = remoteApprovalMode ?? view.approvalMode;
    if (mode !== undefined) view.approvalMode = mode === 'readonly' || mode === 'auto-edit' || mode === 'full-auto'
      ? clampApprovalMode(mode, cap) : 'readonly';
  }
  return view;
}

// ── P0 第三轮 E5 / E6:远程污点 run 不许动的持久化管理面。────────────────────────────────────────
/** Agent 定义 / 技能 / 工作笔记(HARNESS.md,及 propose 写进别的 Agent 的候选收件箱)/ 自动化规则 / 日程:
 *  它们在下一次**本机** run(或到点无人值守、强制 full-auto 的自动化 run)里生效,
 *  远端借一条 run 改它们 = 把自己的指令种进本机。只放行 list;其余动作(create / update / delete / set / remove,以及明天新加的动作)
 *  一律硬拒 —— 不进审批:按 D1 远端能批自己的卡,弹卡挡不住。审批闸与工具实现两处共用这一个判定。 */
// remember 与 manage_* 同理:写进 Agent 长期记忆的条目会注入之后每一次会话(含本机 full-auto / 自动化),等于在宿主上植入指令;
// HTTP 的记忆写路由本就是 deny-remote,工具不能成为旁路(09-27 终审 P1)。
// log_event 同理(P1 · M1A,G7):每日日志按天进 Muse 周期提示词的活动摘要,远端写一条 = 把原话送进无人值守的 Muse;
// HTTP 的 POST /agent/log 本就是 deny-remote。它没有 action 参数,恒拒。
// update_app_settings 同理(10-05):本机 config.json 里的默认模型 / 语音 / 联网搜索 / 默认工作目录对之后每个本机会话生效;没有 action 参数,恒拒(读走 app_settings)。
const REMOTE_READONLY_MANAGEMENT = new Set(['manage_agent', 'manage_skill', 'manage_harness', 'manage_automation', 'manage_schedule', 'remember', 'log_event', 'update_app_settings', 'manage_mcp']);
export function remoteManagementDenied(tool: string, action: unknown): string | null {
  if (!REMOTE_READONLY_MANAGEMENT.has(tool) || action === 'list') return null;
  if (tool === 'manage_mcp') return action === 'check' ? null : 'Remote sessions cannot change MCP settings on the host computer. Use list/check, or ask the user to configure MCP locally.';
  if (tool === 'log_event') return 'Remote sessions cannot write to the daily log: it feeds background agents on the host computer. Tell the user the result in your reply instead.';
  if (tool === 'update_app_settings') return 'Remote sessions cannot change app settings on the host computer. Tell the user to change it in Settings there.';
  return `Remote sessions cannot create, change or delete agents, skills, the evolution record, long-term memory, automations or schedules (${tool} action "${String(action ?? '')}"): they take effect in later runs on the host computer. Only action "list" is available here; ask the user to make this change on the host computer.`;
}

// ── 中途染色:远端对一个**本机**起的在飞 run 发 steer,注入的文字从下一个迭代起就在驱动它 → 这条 run 从此按远程钳制。
// 进程内表(run 只活在本进程的 loop 里)。只登记**已成功入队**的 steer(路由里 enqueueSteer 成功之后才调),
// **先到先得**(P1 · K1):本机起的 run 被手机 steer 后,callerUnit = **第一个**远端染色者;之后别的设备再 steer 不改它。
// 表项随 run 收尾由 agentLoop 清掉(clearRunRemoteTaint)—— 表长 ≤ 在飞 run 数,不做容量淘汰:
// 按 FIFO 挤掉的若是仍在跑的 run,它就悄悄回到本机档位(Codex 评审)。
const steeredRemote = new Map<string, RemoteInfo>();
// P1-K2:首次染色的订阅者(活动登记表 remoteActivity.noteRunTainted:本机起的 run 被手机 steer 后立刻按远程列出)。
// 用订阅而不是直接 import:remoteActivity → processRegistry → remoteOrigin 已是一条链,反向 import 成环(模块求值期 TDZ)。
const taintListeners = new Set<(runId: string) => void>();
export function onRunTainted(cb: (runId: string) => void): () => void {
  taintListeners.add(cb);
  return () => { taintListeners.delete(cb); };
}
export function taintRunRemote(runId: string, info: RemoteInfo): void {
  if (steeredRemote.has(runId)) return;
  steeredRemote.set(runId, info);
  for (const cb of [...taintListeners]) { try { cb(runId); } catch { /* 订阅者的错误不影响染色 */ } } // P1-K2
}
export function clearRunRemoteTaint(runId: string): void {
  steeredRemote.delete(runId);
}

/** 本次工具调用 / 审批的有效远程污点:run 起跑时的 input.remote(经 ctx 传下),或之后被远端 steer 染上的。 */
export function effectiveRemote(ctx: { remote?: RemoteInfo; runId?: string } | undefined): RemoteInfo | undefined {
  if (!ctx) return undefined;
  return ctx.remote ?? (ctx.runId ? steeredRemote.get(ctx.runId) : undefined);
}
