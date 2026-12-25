/**
 * 把一个外部 agent 当作 ACP（Agent Client Protocol）子进程驱动一整个 turn，并把它的事件翻译成 Tangu 的
 * AgentEvent（token/reasoning/tool_call/tool_result/usage）回灌 eventBus。Tangu 这里是 ACP **客户端**，
 * 不实现任何 loop/工具——loop/工具/上下文全在外部 agent 自己那边。
 *
 * 流程（见 SDK examples/client.js）：spawn → Writable/Readable.toWeb → ndJsonStream → ClientSideConnection
 *   → initialize → newSession（或续接上一轮的会话）→ prompt（阻塞到 turn 结束，期间经 sessionUpdate 回调流式吐内容）。
 * 续接:一 run 一进程,所以「第二句记得第一句」靠引擎自己存的会话 —— 引擎报 `loadSession` 就走 session/load(回放的旧
 *   消息、以及回包之后到发 prompt 之前补发的通知,都丢掉不上屏),只报 `sessionCapabilities.resume` 的(DSH)走
 *   session/resume(不回放)。
 * 模型:引擎给 `models` 的走 session/set_model;把模型和思考档放在 `configOptions` 里的(DSH)走 session/set_config_option。
 * 审批：ACP 的 session/request_permission（Client 回调）→ 复用 Tangu requestApproval（同审批弹窗/HTTP 端点）。
 *
 * 纯翻译逻辑抽成 createAcpClient(无进程)，单测直接喂伪造通知即可，见 acpEngine.test.ts。
 */
import { assertHostSpawnAllowed } from '../core/hostSpawn.js';
import { spawn, type ChildProcess } from 'node:child_process';
import { Writable, Readable } from 'node:stream';
import {
  ClientSideConnection,
  ndJsonStream,
  PROTOCOL_VERSION,
  type Client,
  type SessionNotification,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type PermissionOption,
  type PermissionOptionKind,
} from '@agentclientprotocol/sdk';
import type { ToolCall } from '../core/types.js';
import type { ApprovalDecision } from '../services/approvals.js';
import type { EngineDef } from './config.js';
import type { EngineRunCtx, EngineResult, EngineCapabilities } from './manager.js';
import { engineSubprocessEnv } from './engineEnv.js';
import { killProcessTree } from '../utils/boundedProcess.js';
import { formatEngineModelNoApiKey } from '../contracts/engineModelError.js';

/** createAcpClient 需要的最小上下文（EngineRunCtx 结构上即满足）。 */
export interface AcpClientCtx {
  replaying?: () => boolean;
  signal: AbortSignal;
  publish: (type: string, payload: any) => void;
  requestApproval: (preview: string, toolCall: ToolCall) => Promise<ApprovalDecision>;
  /** 宿主工具桥的工具名前缀(`mcp__<服务名>__`,见 engines/toolServer.ts)。这些调用由桥按 Forsion 的原名自己画卡、自己落库,
   *  引擎这边的 tool_call / tool_call_update 不再上屏、不进结果 —— 否则同一次调用两张卡。 */
  hideToolPrefix?: string;
  /** 有引擎活动但没上屏时续命(空闲看门狗只在上屏时重新起表;藏起来的桥调用在等审批时一来一回全是这种)。 */
  touch?: () => void;
  /** 引擎说「在别处等你批准」(`_forsion/notice`)还没撤掉期间为 true:这一轮在等用户去别处批,空闲看门狗停表(否则等满五分钟就把它取消掉)。 */
  waitingElsewhere?: (waiting: boolean) => void;
  /** 引擎在一轮中途报了新的模型选项(`config_option_update`):把这时的当前模型告诉宿主;报了模型这一项却没写当前值 → undefined(当作不知道)。 */
  onModel?: (modelId: string | undefined) => void;
}

/** 引擎握手上限:spawn + initialize + newSession 若在此窗口内没完成(子进程卡死/Windows 上 .cmd shim spawn
 *  失败永不吐 stdout)就放弃,避免切换引擎时 UI 无限转圈。冷启 `npx -y` 首次下载较慢 → 给足 30s,可经 env 调。 */
export const HANDSHAKE_TIMEOUT_MS = Number(process.env.TANGU_ENGINE_HANDSHAKE_TIMEOUT_MS) || 30_000;

/** 跨平台起引擎子进程。Windows 上 npx/claude/codex 等是 .cmd 批处理 shim,spawn 不带 shell 无法执行
 *  (Node CVE-2024-27980 后更是硬拒 .cmd)→ win32 必须 shell:true 交 cmd.exe 解析,这正是「切换外部 CLI 在
 *  Windows 卡死」的根因。args:内置引擎为常量;自定义引擎取自用户本机 engines.json(host-only,等价用户自己
 *  在终端敲命令),非远程注入面。windowsHide 避免弹控制台窗口。POSIX 上 shell=false、detached 组杀行为照旧。
 *  env:走白名单(engineSubprocessEnv,见 engineEnv.ts);PATH 先补全(envWithFullPath)——GUI 启动的 Electron 只有
 *  launchd 精简 PATH,`openclaw`/`pi` 这类全局 bin 在终端跑得起、装成 App 就 ENOENT;检测端 binOnPath 早就扫这些目录了,
 *  spawn 端不补就是「检测说有、跑起来没有」。 */
export function spawnEngine(def: EngineDef, opts?: { cwd?: string; detached?: boolean; env?: Record<string, string> }) {
  assertHostSpawnAllowed('external engine');
  return spawn(def.command, def.args ?? [], {
    cwd: opts?.cwd,
    stdio: ['pipe', 'pipe', 'pipe'] as ['pipe', 'pipe', 'pipe'], // 元组字面量 → 非空 stdin/stdout 流类型
    // 环境走白名单(engineEnv.ts):外部 CLI 跑模型驱动的命令,本进程环境里只给系统运转要的和这个引擎自己的变量,
    // FORSION_* / TANGU_* 和别家的 key 一律不给。def.env、opts.env(这一轮专用的,如交接的指令目录)叠在过滤之后;
    // 合成之后再剥 C2 凭据 —— 清单也不许把 forsion_token / 本机令牌加回来。
    env: engineSubprocessEnv(def, opts?.env ?? {}),
    shell: process.platform === 'win32',
    windowsHide: true,
    // DETACHED_PROCESS cancels windowsHide and loses grandchild stdout on Windows.
    detached: process.platform !== 'win32' && (opts?.detached ?? false),
  });
}

/** 起不来的子进程要立刻让握手失败,别让用户干等 30s。两种形态都得盯:
 *  ① spawn 报错(命令不存在 / Windows 无 shell);
 *  ② **进程起来了,但握手前自己退了** —— 2026-09-19 线上实报:Windows 安装包里的内置 Node 缺 npm
 *     (electron-builder 的 extraResources 过滤器无条件丢掉 `from` 根下那层 `node_modules`),
 *     `npx.cmd` 找不到 npm-prefix.js 直接 MODULE_NOT_FOUND 退出 → 没有 'error' 事件 → 只能等超时,
 *     日志里三坨栈 + 一句 `timed out after 30000ms`,读不出病因。
 *  顺手留 stderr 末尾几行进错误信息,让「起不来」自带现场。
 *  ⚠️报错要等 stderr 排空:'exit' 只保证进程没了,**不保证 stdio 读完**('close' 才保证)——
 *  在 'exit' 上直接 reject 会拿到空 tail(最后一段 MODULE_NOT_FOUND 还在管道里)。但 detached 的
 *  npx 会把 stderr 传给孙进程,'close' 可能迟迟不来,所以两边都听:'close' 先到就立刻报,
 *  否则 'exit' 后给 EXIT_FLUSH_MS 的排空宽限再报。
 *  disarm():子进程的死活不再关我们事时撤表(run 收尾主动 kill、探测完 kill)—— 那不是失败。 */
const STDERR_TAIL = 4;
const EXIT_FLUSH_MS = 200;
export function watchEngineStartup(child: ChildProcess, engineId: string, tag = ''): { failed: Promise<never>; disarm: () => void } {
  const tail: string[] = [];
  child.stderr?.on('data', (d: Buffer) => {
    const s = d.toString().trim();
    if (!s) return;
    console.warn(`[engine:${engineId}]${tag} ${s}`);
    tail.push(s);
    if (tail.length > STDERR_TAIL) tail.shift();
  });
  let armed = true;
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  const failed = new Promise<never>((_, reject) => {
    const die = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
      if (!armed) return;
      armed = false;
      const why = tail.length ? `:${tail.join(' / ')}` : '';
      reject(new Error(`engine ${engineId} 握手前就退出了(code=${code ?? signal})${why}`));
    };
    child.on('error', (e) => {
      if (!armed) return;
      armed = false;
      reject(new Error(`engine spawn failed: ${e.message}(请确认已安装 Node/npx)`));
    });
    child.on('exit', (code, signal) => {
      if (!armed || flushTimer) return;
      flushTimer = setTimeout(() => die(code, signal), EXIT_FLUSH_MS);
      flushTimer.unref?.(); // 宽限期不该吊住进程退出
    });
    child.on('close', (code, signal) => die(code, signal));
  });
  return {
    failed,
    disarm: () => { armed = false; if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; } },
  };
}

/** 给 promise 加超时闸(到点 reject);用于外部引擎握手兜底,防子进程不回包时无限 await。 */
export function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`engine ${label} timed out after ${ms}ms`)), ms);
    p.then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
  });
}

/** 从 ACP tool_call_update 的 content[] 抽人类可读文本（用于 tool_result）。 */
function toolUpdateText(content: unknown): string {
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const c of content as any[]) {
    if (c?.type === 'content' && c.content?.type === 'text') parts.push(c.content.text);
    else if (c?.type === 'diff') parts.push(`(diff ${c.path ?? ''})`);
  }
  return parts.join('\n');
}

/** ACP newSession.models（SessionModelState）→ Tangu 形状（modelId→id）。纯函数，供探测 + 单测。 */
export function mapAcpModels(ms: any): { models: EngineCapabilities['models']; currentModelId?: string } {
  const models = (ms?.availableModels || []).map((m: any) => ({
    id: m.modelId,
    name: m.name || m.modelId,
    description: m.description ?? undefined,
  }));
  return { models, currentModelId: ms?.currentModelId };
}

/** configOptions 里读出来的模型与思考档。`*ConfigId` 是改它时要回传的 configId(DSH 是 'model' / 'reasoning_effort')。 */
export interface AcpConfigSelection {
  modelConfigId?: string;
  models: EngineCapabilities['models'];
  /** 模型 id → 它所在分组的 id(引擎按组给选项时才有;DSH 的组就是供应商那条线,如 deepseek-official)。 */
  modelGroups: Record<string, string>;
  currentModelId?: string;
  thoughtConfigId?: string;
  thoughtLevels: NonNullable<EngineCapabilities['thoughtLevels']>;
  currentThoughtLevel?: string;
}

/**
 * ACP `configOptions`(session/new、session/resume、session/set_config_option 的回包里都有)→ 模型清单 + 思考档。
 * 按 category 认('model' / 'thought_level'),没写 category 的老实现按 id 兜底。选项可以是平的,也可以按组嵌一层
 * (DSH 按供应商分组);value 是不透明的串(DSH 的模型值是一段 JSON 文本),原样当 id,绝不解析。纯函数,供探测 + 单测。
 */
export function mapAcpConfigOptions(configOptions: unknown): AcpConfigSelection {
  const out: AcpConfigSelection = { models: [], modelGroups: {}, thoughtLevels: [] };
  if (!Array.isArray(configOptions)) return out;
  type Item = { id: string; name: string; description?: string; group?: string };
  const flat = (options: unknown, group?: string): Item[] => {
    const items: Item[] = [];
    for (const o of Array.isArray(options) ? (options as any[]) : []) {
      if (Array.isArray(o?.options)) {
        // 一组:组名补进没有自带说明的选项,下拉里看得出是哪家的;组的 id 另记(见 modelGroups)
        const inGroup = typeof o.group === 'string' && o.group ? o.group : group;
        for (const item of flat(o.options, inGroup)) items.push({ ...item, description: item.description ?? (typeof o.name === 'string' && o.name ? o.name : undefined) });
      } else if (typeof o?.value === 'string' && o.value) {
        items.push({ id: o.value, name: typeof o.name === 'string' && o.name ? o.name : o.value, description: typeof o.description === 'string' && o.description ? o.description : undefined, ...(group ? { group } : {}) });
      }
    }
    return items;
  };
  const plain = (items: Item[]): Array<{ id: string; name: string; description?: string }> => items.map(({ id, name, description }) => ({ id, name, description }));
  const pick = (category: string, fallbackId: string): any =>
    (configOptions as any[]).find((o) => o?.type === 'select' && o?.category === category)
    ?? (configOptions as any[]).find((o) => o?.type === 'select' && o?.category == null && o?.id === fallbackId);
  const model = pick('model', 'model');
  if (model && typeof model.id === 'string') {
    out.modelConfigId = model.id;
    const items = flat(model.options);
    out.models = plain(items);
    for (const item of items) if (item.group) out.modelGroups[item.id] = item.group;
    if (typeof model.currentValue === 'string') out.currentModelId = model.currentValue;
  }
  const thought = pick('thought_level', 'reasoning_effort');
  if (thought && typeof thought.id === 'string') {
    out.thoughtConfigId = thought.id;
    out.thoughtLevels = plain(flat(thought.options));
    if (typeof thought.currentValue === 'string') out.currentThoughtLevel = thought.currentValue;
  }
  return out;
}

/** JSON-RPC 错误(SDK 原样抛出 { code, message, data })或普通 Error → 一行可读的话。DSH 把真话放在 data.details 里,
 *  message 只有「Internal error」。 */
export function acpErrorText(e: any): string {
  const message = typeof e?.message === 'string' && e.message ? e.message : String(e);
  const details = typeof e?.data?.details === 'string' ? e.data.details : typeof e?.data === 'string' ? e.data : '';
  return details && !message.includes(details) ? `${message}: ${details}` : message;
}

/**
 * 续接失败是哪一种(只在 session/load、session/resume 被引擎拒绝时问):
 *   - 'gone'  那个会话在引擎那边没有了(删了、换了目录、重装)。措辞取自实测:DSH 回 -32602「session is not resumable」;
 *             ACP 规范的「资源不存在」是 -32002,只在报错说的是会话(不是文件 / 目录)时才算。
 *   - 'busy'  会话还在,但被另一个进程占着(用户自己开着 DSH 界面并点开了这一场)。实测 DSH 回 -32603,
 *             data.details「… is already owned by an active write handle」。
 *   - 'other' 其余(超时、进程死了、参数不对……)。
 * 认不出的一律 'other':宁可照实失败,也不把「不知道」当成「没有了」而悄悄丢掉上文。
 */
export function classifyResumeFailure(e: any): 'gone' | 'busy' | 'other' {
  const text = acpErrorText(e);
  if (/already owned|active write handle|already active|in use by another/i.test(text)) return 'busy';
  // 「没有了」只认说的是**会话**的:-32002 在规范里是泛指的「资源不存在」,工作目录 / 文件不在也可能回它(报错文字
  // 或 data.uri 指着一个路径),那种情况会话本身还好好的 —— 判成 gone 会在 run 上留下「别再找它」的记号,把一场完好的会话丢掉。
  if (/not resumable|session not found|no such session|unknown session/i.test(text)) return 'gone';
  const uri = typeof e?.data?.uri === 'string' ? e.data.uri : '';
  const aboutFiles = /\b(file|director(y|ies)|folder|path|workspace|cwd)\b/i.test(text) || /^(file:|\/|[A-Za-z]:[\\/])/.test(uri);
  if (aboutFiles) return 'other';
  if (e?.code === -32002) return 'gone'; // 续接请求里能「不存在」的资源,除了文件 / 目录就是那个会话
  if (/session/i.test(text) && /does not exist|no longer exists|was deleted/i.test(text)) return 'gone';
  return 'other';
}

/**
 * 这一轮失败是不是「当前模型那条线要 API key,而这台电脑上没有配」。是 → 那条线的名字;不是 → null。
 * 句式钉死在实测到的那一句(DSH 0.2.2-rc.3,只有 message、没有 data、没有机器码):
 *   -32603 `Internal error: turn failed: llm-deepseek: no API key for provider route "deepseek-official"; store DEEPSEEK_API_KEY …`
 * 别放宽成泛泛的 /api key/:别的引擎报「key 不对」「key 过期」是另一回事,换模型解决不了。
 */
export function missingApiKeyRoute(e: any): string | null {
  return /no API key for provider route "([^"]+)"/.exec(acpErrorText(e))?.[1] ?? null;
}

/**
 * 把上面那种失败换成一句照着做得了的话:当前是哪个模型、清单里还有哪些可以换。
 *
 * 只说「引擎还列着这些模型」,不说它们一定能用,也不替用户换:公开协议里没有「哪条线有凭据」这一项。DSH 的清单
 * 确实只列凭据探得到的那几条线的模型(当前模型不在清单里时被单独塞进它那一组),但那是它的实现,不是协议的承诺 ——
 * 某条线的目录一时取不到,和「没有凭据」在清单里长得一样。自动换还会悄悄改掉用户走哪一种计费。
 *
 * 可以换的 = 不在失败那一组里的模型(同一组的走同一条线,换过去还是这个错)。失败的是哪一组:先看当前模型在哪一组,
 * 没有就拿报错里那条线的名字去对组 id;引擎不分组、对不上时,除当前模型外都算。
 */
export function modelNoApiKeyError(engineName: string, sel: AcpConfigSelection, route: string, raw: string): Error {
  const current = sel.models.find((m) => m.id === sel.currentModelId);
  const failing = (sel.currentModelId && sel.modelGroups[sel.currentModelId]) || (Object.values(sel.modelGroups).includes(route) ? route : undefined);
  const others = sel.models.filter((m) => m.id !== sel.currentModelId && (failing === undefined || sel.modelGroups[m.id] !== failing));
  const message = formatEngineModelNoApiKey({ engine: engineName, model: current?.name, others: others.map((m) => m.name), raw });
  return Object.assign(new Error(message), { engineModelNoApiKey: true });
}

/**
 * 走 session/load 的适配器(续接时把历史重放一遍)里,普通对话的续接用真引擎核过的那几家。按握手里报的适配器名认
 * (和只读模式的核对同一个写法),不按引擎清单里的 id:那个 id 用户可以在 engines.json 里改指到别的命令。
 * 核的是:重放的旧消息都在 session/load 回包之前到(之后才到的会被当成这一轮的输出发给界面)、一轮中途被杀之后
 * 那个会话还 load 得回来、历史很长时重放要多久。实测脚本 scripts/engine-resume.check.mjs(真引擎、真模型,本机跑)。
 * 没核过的(Claude Code)在普通对话里照旧每轮新开一个会话 —— 没核过就打开,坏了是「每场对话的第二句都失败」。
 */
const LOAD_RESUME_VERIFIED = new Set(['@agentclientprotocol/codex-acp']);

/** 普通对话里这个引擎会话下一轮能不能接着用:走 session/resume 的(不重放)都算,走 session/load 的只算上面那份名单里的。 */
export function chatResumeVerified(via: 'load' | 'resume' | undefined, agentName: unknown): boolean {
  return via === 'resume' || (via === 'load' && typeof agentName === 'string' && LOAD_RESUME_VERIFIED.has(agentName));
}

/** ACP available_commands_update.availableCommands → Tangu 形状（取 input.hint）。纯函数，供探测 + 单测。 */
export function mapAcpCommands(availableCommands: any): EngineCapabilities['commands'] {
  return (availableCommands || []).map((c: any) => ({
    name: c.name,
    description: c.description || '',
    hint: c.input?.hint,
  }));
}

/** Tangu 审批决定 → 选哪个 ACP 权限选项（按 kind 精确匹配，缺则回退同类首个）。 */
export function pickPermissionOption(options: PermissionOption[], action: ApprovalDecision['action']): string | null {
  if (!options.length) return null;
  const want: PermissionOptionKind =
    action === 'approve' || action === 'approve_site' ? 'allow_once' : action === 'approve_always' ? 'allow_always' : 'reject_once';
  const exact = options.find((o) => o.kind === want);
  if (exact) return exact.optionId;
  const prefix = action === 'reject' ? 'reject' : 'allow';
  const same = options.find((o) => o.kind.startsWith(prefix));
  return (same ?? options[0]).optionId;
}

/**
 * 常驻引擎给正在跑的这一轮的提示(ACP 扩展通知,融合插件第 1 档 · 审批 B 的退回 A):
 * `{ sessionId, id, text: { zh, en }, action?: { id, label: { zh, en } } }` 显示,`{ sessionId, id, clear: true }` 撤掉。
 * DSH 的审批进了工作台(自检没过、或这一问是子代理 / 工作台那一轮的)时,DSH2Forsion 的桥发「DSH 在工作台里等你批准」+「打开工作台」;
 * action.id 只能指插件给这个引擎登记的对话菜单项(ctx.registerEngineHarness 的 sessionActions),别的一律不认。
 */
export const ENGINE_NOTICE_METHOD = '_forsion/notice';
export interface EngineNotice { id: string; clear?: true; text?: { zh?: string; en?: string }; action?: { id: string; label: { zh?: string; en?: string } } }
const noticeText = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
/** 清洗(事件会持久化回放,同 approval_request 的纪律):形状不对的整条丢掉。 */
export function sanitizeEngineNotice(p: any): EngineNotice | null {
  if (!p || typeof p !== 'object' || typeof p.id !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(p.id)) return null;
  if (p.clear === true) return { id: p.id, clear: true };
  const text = { zh: noticeText(p.text?.zh, 160), en: noticeText(p.text?.en, 160) };
  if (!text.zh && !text.en) return null;
  const a = p.action;
  const action = a && typeof a === 'object' && typeof a.id === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(a.id)
    ? { id: a.id, label: { zh: noticeText(a.label?.zh, 40), en: noticeText(a.label?.en, 40) } } : undefined;
  return { id: p.id, text, ...(action ? { action } : {}) };
}

/** 纯翻译器：返回实现了 ACP Client 的对象 + 取累积结果。无进程、无 SDK 连接，可单测。 */
export function createAcpClient(
  engineName: string,
  ctx: AcpClientCtx,
): { client: Client; result(): EngineResult; contentLength(): number } {
  let content = '';
  let reasoning = '';
  let tokensTotal: number | undefined;
  const toolCalls: ToolCall[] = [];
  const toolResults: any[] = [];
  const toolNames = new Map<string, string>(); // toolCallId -> name（给 tool_result 补名）
  const hidden = new Set<string>(); // 桥里的调用(hideToolPrefix):卡片和结果归桥
  const waitingElsewhere = new Set<string>(); // 还没撤掉的「在别处等你批准」提示 id(_forsion/notice)
  // toolCallId -> 最新的 rawInput / 标题(审批请求只带 id 时拿来补,见 requestPermission)。**必须跟着 tool_call_update 更新**:
  // 引擎可以先发一条参数不全(或还是别的参数)的 tool_call,再用 update 改成真正要跑的;卡上要是还显示头一条,
  // 用户看到的是一条命令、批准的是另一条。
  const toolInputs = new Map<string, unknown>();
  const toolTitles = new Map<string, string>();

  const client: Client = {
    async sessionUpdate(params: SessionNotification): Promise<void> {
      if (ctx.replaying?.()) return;
      const u: any = params.update;
      switch (u.sessionUpdate) {
        case 'agent_message_chunk': {
          const t = u.content?.type === 'text' ? u.content.text : '';
          if (t) {
            content += t;
            ctx.publish('token', { delta: t });
          }
          break;
        }
        case 'agent_thought_chunk': {
          const t = u.content?.type === 'text' ? u.content.text : '';
          if (t) {
            reasoning += t;
            ctx.publish('reasoning', { delta: t });
          }
          break;
        }
        case 'tool_call': {
          if (ctx.hideToolPrefix && typeof u.title === 'string' && u.title.startsWith(ctx.hideToolPrefix)) {
            hidden.add(u.toolCallId);
            ctx.touch?.();
            break;
          }
          const name = u.title || u.kind || 'tool';
          toolNames.set(u.toolCallId, name);
          if (u.rawInput != null) toolInputs.set(u.toolCallId, u.rawInput);
          if (typeof u.title === 'string' && u.title) toolTitles.set(u.toolCallId, u.title);
          const args = u.rawInput ? JSON.stringify(u.rawInput) : '{}';
          // ui_content_offset:卡片在回答正文里的位置(同 runLoop),重开对话时据此把卡片排回原处。
          toolCalls.push({ id: u.toolCallId, type: 'function', function: { name, arguments: args }, ui_content_offset: content.length } as ToolCall);
          // source(遥测契约 §7):外部引擎自己的工具名不归 Tangu,按 plugin 记 —— Extend 不外发 plugin 的工具名
          ctx.publish('tool_call', { id: u.toolCallId, name, arguments: args, startedAt: Date.now(), source: 'plugin' });
          break;
        }
        case 'tool_call_update': {
          if (hidden.has(u.toolCallId)) { ctx.touch?.(); break; }
          // 规范:update 里出现的字段整个替换原值。只更新审批用的这两份;已经发给界面的 tool_call 事件和结果里的工具名不动。
          if (u.rawInput != null) toolInputs.set(u.toolCallId, u.rawInput);
          if (typeof u.title === 'string' && u.title) toolTitles.set(u.toolCallId, u.title);
          if (u.status === 'completed' || u.status === 'failed') {
            const name = toolNames.get(u.toolCallId) || '';
            const result = toolUpdateText(u.content);
            const isError = u.status === 'failed';
            // 落库形状同 runLoop(tool_call_id / content):重开对话时前端按 tool_call_id 配对,换回 Tangu 时回放也认这个形状。
            toolResults.push({ tool_call_id: u.toolCallId, name, content: result, isError });
            ctx.publish('tool_result', { id: u.toolCallId, name, result, isError, source: 'plugin' });
          }
          break;
        }
        case 'usage_update': {
          // 附带计：外部 run 跑用户自己的账号，仅展示，不进 Tangu 计费。
          const us = u.usage ?? u;
          if (Number.isFinite(us.totalTokens)) tokensTotal = us.totalTokens;
          else if (Number.isFinite(us.inputTokens) && Number.isFinite(us.outputTokens)) tokensTotal = us.inputTokens + us.outputTokens;
          ctx.publish('usage', {
            prompt: us.inputTokens ?? us.promptTokens ?? 0,
            completion: us.outputTokens ?? us.completionTokens ?? 0,
            total: us.totalTokens ?? 0,
          });
          break;
        }
        case 'config_option_update': {
          // 一轮中途换了模型(引擎自己换,或别处改了这个会话的设置):宿主按新的当前模型判断能不能看图等
          const sel = mapAcpConfigOptions(u.configOptions);
          if (sel.modelConfigId) { try { ctx.onModel?.(sel.currentModelId); } catch { /* 只是告知 */ } }
          break;
        }
        default:
          break; // plan / available_commands_update / mode 等：spike 忽略
      }
    },
    async extNotification(method: string, params: Record<string, unknown>): Promise<void> {
      if (method !== ENGINE_NOTICE_METHOD || ctx.replaying?.()) return;
      const notice = sanitizeEngineNotice(params);
      if (!notice) return;
      // 先改看门狗再发(发会续表):有没撤掉的提示时停表,最后一件撤掉时重新起表
      const before = waitingElsewhere.size > 0;
      if (notice.clear) waitingElsewhere.delete(notice.id); else waitingElsewhere.add(notice.id);
      if (before !== waitingElsewhere.size > 0) ctx.waitingElsewhere?.(waitingElsewhere.size > 0);
      ctx.publish('status', { phase: 'engine_notice', notice });
    },
    async requestPermission(params: RequestPermissionRequest): Promise<RequestPermissionResponse> {
      if (ctx.signal.aborted) return { outcome: { outcome: 'cancelled' } };
      const tc: any = params.toolCall;
      // 规范里这里的 toolCall 是一条「更新」,可以只带 toolCallId(DSH 就是):标题和参数在它前面那条 tool_call 里。
      // 不补的话审批卡上只有一个「tool」和空参数,用户不知道自己在批什么。
      const seenName = tc?.toolCallId ? (toolTitles.get(tc.toolCallId) || toolNames.get(tc.toolCallId)) : undefined;
      const title = tc?.title || seenName || tc?.kind || 'tool';
      const raw = tc?.rawInput ?? (tc?.toolCallId ? toolInputs.get(tc.toolCallId) : undefined);
      const preview = `[${engineName}] ${title}${raw ? ' · ' + JSON.stringify(raw).slice(0, 160) : ''}`;
      const synth: ToolCall = {
        id: tc?.toolCallId || 'acp',
        type: 'function',
        function: { name: title, arguments: raw ? JSON.stringify(raw) : '{}' },
      };
      const decision = await ctx.requestApproval(preview, synth);
      if (decision.action === 'reject') {
        const rej = pickPermissionOption(params.options, 'reject');
        return rej ? { outcome: { outcome: 'selected', optionId: rej } } : { outcome: { outcome: 'cancelled' } };
      }
      const optionId = pickPermissionOption(params.options, decision.action);
      return optionId
        ? { outcome: { outcome: 'selected', optionId } }
        : { outcome: { outcome: 'cancelled' } };
    },
  };

  return {
    client,
    result: () => ({ content, reasoning, toolCalls, toolResults, tokensTotal }),
    contentLength: () => content.length,
  };
}

/**
 * 把用户为这个引擎选的模型应用到这场会话上(与当前不同才换);失败不阻断,用引擎当前的继续。返回这场会话此刻的模型清单和当前模型
 * (这一轮因为缺 API key 失败时,拿它告诉用户能换成什么)。
 * 引擎给 `models` 的走 session/set_model;没有 `models`、模型在 configOptions 里的(DSH)走 session/set_config_option。
 * 续接的会话记着上次选的模型,所以每轮都对一下「当前值」而不是只在新建时设。(DSH 实测:换模型会把思考档重置成那个模型的缺省值。这里不碰思考档。)
 * s = 这一轮 session/new / resume / load 的回包;常驻进程上会话本来就开着、这一轮没有回包时传 null,并给 known(上次记下的那份)。
 */
export async function applyEngineModel(
  conn: Pick<ClientSideConnection, 'setSessionConfigOption' | 'unstable_setSessionModel'>,
  sessionId: string, s: any, engineModelId: string | undefined, engineId: string,
  guard: <T>(p: Promise<T>, label: string) => Promise<T>, known?: AcpConfigSelection,
): Promise<AcpConfigSelection> {
  let sel = s ? mapAcpConfigOptions(s?.configOptions) : (known ?? mapAcpConfigOptions(undefined));
  if (s && !sel.modelConfigId && s?.models) sel = { ...sel, ...mapAcpModels(s.models) }; // 模型走 `models` 的引擎:清单和当前模型在那边
  if (!engineModelId) return sel;
  try {
    if (!s?.models && sel.modelConfigId) {
      if (engineModelId !== sel.currentModelId) {
        // 存着的选择不在这次的清单里(引擎那边换了目录 / 下架)→ 不发,照引擎当前的跑
        if (!sel.models.some((m) => m.id === engineModelId)) console.warn(`[engine] model ${engineModelId} is not offered by ${engineId} any more; keeping ${sel.currentModelId ?? 'the engine default'}`);
        else {
          const changed: any = await guard(conn.setSessionConfigOption({ sessionId, configId: sel.modelConfigId, value: engineModelId }), 'setSessionConfigOption');
          // 回包里是换完之后的整份选项;没带(老实现)就只把当前模型记成刚选的那个
          const after = mapAcpConfigOptions(changed?.configOptions);
          sel = after.modelConfigId ? after : { ...sel, currentModelId: engineModelId };
        }
      }
    } else if (s && engineModelId !== s?.models?.currentModelId) { // 同改动前:有回包、模型不在 configOptions 里就走 set_model
      await conn.unstable_setSessionModel({ sessionId, modelId: engineModelId });
      sel = { ...sel, currentModelId: engineModelId };
    }
  } catch (e: any) {
    console.warn(`[engine] set model(${engineModelId}) failed: ${acpErrorText(e)}`);
  }
  return sel;
}

/** 引擎会话 id → 上一轮那个进程「真的退了」的 promise。一 run 一进程:下一轮要在新进程里续接同一个会话,而上一轮的进程
 *  被杀之后要过一会儿才放开会话(DSH 的会话写入权按进程持有;SIGTERM 后它先收尾)。紧跟着发的下一句(排队的消息)
 *  赶在它退之前去续接,会被当成「另一个进程占着」拒掉 —— 所以续接前先等它。 */
const exitingSessions = new Map<string, Promise<void>>();
const EXIT_WAIT_MS = 3000; // 收尾是 SIGTERM → 2s → SIGKILL,给够这一段

function trackExit(sessionId: string, child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const gone = new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, EXIT_WAIT_MS);
    timer.unref?.();
    child.once('exit', () => { clearTimeout(timer); resolve(); });
  }).finally(() => { if (exitingSessions.get(sessionId) === gone) exitingSessions.delete(sessionId); });
  exitingSessions.set(sessionId, gone);
}

/** session/load 回包之后,等引擎补发的通知静下来再发 prompt:LOAD_SETTLE_QUIET_MS 内没有新通知就算静了,最多等
 *  LOAD_SETTLE_MAX_MS(一直有通知也不无限等)。lastAt() = 最近一条被丢掉的通知的时刻(刚回包时 = 回包的时刻)。
 *  必须真的让出事件循环:回包和它后面那几条通知常常在同一批管道数据里,而回包之后到发 prompt 之间可以一个真等待都没有
 *  (记指针是同步写库)—— 不等的话 prompt 先发出去,那几条通知就落在这一轮里了。 */
const LOAD_SETTLE_QUIET_MS = 120;
const LOAD_SETTLE_MAX_MS = 1500;
async function settleAfterLoad(lastAt: () => number, signal: AbortSignal): Promise<void> {
  const deadline = Date.now() + LOAD_SETTLE_MAX_MS;
  for (;;) {
    if (signal.aborted) return;
    const now = Date.now();
    const wait = Math.min(lastAt() + LOAD_SETTLE_QUIET_MS - now, deadline - now);
    if (wait <= 0) return;
    await new Promise<void>((r) => setTimeout(r, wait));
  }
}

export async function runAcpEngine(def: EngineDef, ctx: EngineRunCtx): Promise<EngineResult> {
  const cwd = ctx.cwd || process.cwd();
  // host 能力下运行:环境走白名单(系统变量 + 这个引擎自己的,见 engineEnv.ts),叠加 def.env。适配器据此读 ANTHROPIC_API_KEY/~/.claude。
  // detached:true → 子进程自成进程组(pgid=child.pid);kill 时杀「整组」，连带 npx 衍生的真子进程(claude-code-acp)，
  // 否则只杀外层 npx、孙进程残留成孤儿。范本 ../tools/hostExec.ts。
  const runEnv = { ...(ctx.env ?? {}), ...(def.agentsHomeEnv && ctx.agentsHome ? { [def.agentsHomeEnv]: ctx.agentsHome } : {}) };
  const child = spawnEngine(def, { cwd, detached: true, env: runEnv });
  // 起不来必须让握手立刻失败(spawn 报错 / 握手前自退),否则 initialize 会一路 await 到 30s 超时。
  // 适配器的 stderr 只做诊断,不进协议流;watchEngineStartup 顺带留末尾几行进错误信息。
  const startup = watchEngineStartup(child, def.id);
  const spawnFailed = startup.failed;
  child.on('error', (e) => ctx.publish('status', { detail: `engine spawn error: ${e.message}` }));

  // 进程组 kill + SIGTERM→2s→SIGKILL 升级:先给 ACP 子进程优雅退出(flush)的机会，仍不退就强杀整组。
  // POSIX 负 pid 杀整组;Windows 用 taskkill /T /F,停止 npx 启动的实际引擎。
  let killTimer: ReturnType<typeof setTimeout> | null = null;
  const killTree = (sig: NodeJS.Signals): void => {
    void killProcessTree(child, 5000, sig);
  };
  const killNow = (): void => {
    killTree('SIGTERM');
    if (process.platform !== 'win32' && !killTimer) killTimer = setTimeout(() => killTree('SIGKILL'), 2000);
  };
  child.once('exit', () => { if (killTimer) { clearTimeout(killTimer); killTimer = null; } });

  let sessionId = '';
  let resumable = false;
  const onAbort = (): void => {
    try {
      if (sessionId) void conn.cancel({ sessionId });
    } catch {
      /* ignore */
    }
    killNow();
  };

  // 不活动看门狗:外部引擎 turn 若 ENGINE_IDLE_MS 内无任何事件回灌(子进程卡死/不回包)则中止整个 turn。
  // 阈值比直连流(120s)宽:外部 agent(Claude Code/Codex)可能长时间静默思考。审批期间停表(等用户不能误杀)。
  const ENGINE_IDLE_MS = Number(process.env.TANGU_ENGINE_IDLE_TIMEOUT_MS) || 300_000;
  let engineIdle: ReturnType<typeof setTimeout> | null = null;
  let idlePaused = false; // 引擎说在别处等用户批准(engine notice)期间停表
  const armEngineIdle = (): void => {
    if (ctx.signal.aborted || idlePaused) return;
    if (engineIdle) clearTimeout(engineIdle);
    engineIdle = setTimeout(() => { try { onAbort(); } catch { /* ignore */ } }, ENGINE_IDLE_MS);
  };
  // 包一层 ctx:每次事件回灌续命；审批期间停表(审批不经 publish，等用户点批准不能被 idle 误杀)。
  // 续接走 session/load 时,从发出 load 到发出这一句(prompt)之前,引擎说的都不算这一轮的输出,一律丢掉:
  //  - 回包之前到的,是它重放的历史;
  //  - 回包之后紧跟着到的,是它补发的会话状态。实测 Codex 的适配器(2.6.0)每次 load 回包后 1~2 毫秒会补一条
  //    agent_message_chunk(把 Codex 自己的配置警告当正文发,例如「Warning: clamping SessionEnd hook timeout …」)和一条
  //    usage_update(上一轮的用量)。回包一到就放开的话,它们成了这一轮回答的开头。
  // 所以回包之后先等通知静下来(settleAfterLoad),到发 prompt 那一刻才放开。条数只进日志:看得出续接有没有真的走到重放这一步。
  let replaying = false;
  let loadAnswered = false;
  let loadMs = 0;
  const dropped = { replayed: 0, trailing: 0, lastAt: 0 };
  const wrappedCtx: AcpClientCtx = {
    replaying: () => {
      if (replaying) { if (loadAnswered) dropped.trailing += 1; else dropped.replayed += 1; dropped.lastAt = Date.now(); }
      return replaying;
    },
    signal: ctx.signal,
    publish: (type, payload) => { armEngineIdle(); ctx.publish(type, payload); },
    onModel: ctx.onModel,
    hideToolPrefix: ctx.hideToolPrefix,
    touch: armEngineIdle,
    waitingElsewhere: (waiting) => {
      idlePaused = waiting;
      if (waiting) { if (engineIdle) { clearTimeout(engineIdle); engineIdle = null; } } else armEngineIdle();
    },
    requestApproval: async (preview, toolCall) => {
      // Read-only ACP modes remain host-enforced at permission boundaries.
      // The scoped MCP bridge gates its own tools independently.
      if (ctx.readOnly) {
        // The host MCP server enforces its exact tool list and native approval separately.
        return {action:toolCall.function.name.startsWith('mcp__forsion_task__')?'approve':'reject'};
      }
      if (engineIdle) { clearTimeout(engineIdle); engineIdle = null; }
      try { return await ctx.requestApproval(preview, toolCall); }
      finally { armEngineIdle(); }
    },
  };

  const { client, result } = createAcpClient(def.name, wrappedCtx);

  // Node web streams 与 SDK 期望的 DOM lib WritableStream/ReadableStream 类型不互认 → 转 unknown 过桥。
  const stream = ndJsonStream(
    Writable.toWeb(child.stdin) as unknown as WritableStream<Uint8Array>,
    Readable.toWeb(child.stdout!) as unknown as ReadableStream<Uint8Array>,
  );
  const conn = new ClientSideConnection(() => client, stream);

  ctx.signal.addEventListener('abort', onAbort, { once: true });

  // 握手闸:任一步超时 或 spawn 失败即 reject,绝不在死子进程上无限等 initialize(idle 看门狗要到 prompt 前才起表)。
  const guard = <T>(p: Promise<T>, label: string): Promise<T> =>
    Promise.race([withTimeout(p, HANDSHAKE_TIMEOUT_MS, label), spawnFailed]) as Promise<T>;
  try {
    const initialized = await guard(conn.initialize({
      protocolVersion: PROTOCOL_VERSION,
      // fs/terminal 不声明 → 外部 agent 用自带工具直接在 cwd 上做文件/命令操作（host 模式与 Tangu 一致）。
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false } },
    }), 'initialize');
    const mcpServers = ctx.mcpServers || [];
    if (mcpServers.some(s => 'type' in s && s.type === 'http') && !initialized.agentCapabilities?.mcpCapabilities?.http) throw new Error('This external engine does not support HTTP MCP tool bridges');
    const claudeReadOnly=ctx.readOnly && initialized.agentInfo?.name==='@zed-industries/claude-code-acp';
    const codexReadOnly=ctx.readOnly && initialized.agentInfo?.name==='@agentclientprotocol/codex-acp';
    if(ctx.readOnly&&!claudeReadOnly&&!codexReadOnly)throw new Error('Read-only execution is not verified for this ACP adapter');
    const meta=claudeReadOnly?{disableBuiltInTools:true,claudeCode:{options:{strictMcpConfig:true,settingSources:[]}}}:undefined;
    // 续接:报 loadSession 的引擎(Claude Code / Codex)照旧走 session/load,回放的旧消息丢掉;只报 resume 的(DSH)走
    // session/resume,它不回放。两样都不报 = 这个引擎每轮都是新会话。
    const canLoad = !!initialized.agentCapabilities?.loadSession;
    const canResume = !!(initialized.agentCapabilities as any)?.sessionCapabilities?.resume;
    const via = canLoad ? 'load' as const : canResume ? 'resume' as const : undefined;
    const agentName = typeof initialized.agentInfo?.name === 'string' ? initialized.agentInfo.name : undefined;
    const verifiedForChat = chatResumeVerified(via, agentName);
    // 普通对话的续接指针是和记它的那家适配器绑在一起的(ctx.resumeFromAgent)。握手报的不是那一家(同一个引擎 id 被改指到了
    // 别的命令),或者这一家的普通对话续接没核过 → 那个会话 id 对它没有意义:不拿去问,新开一个,和「换了引擎」同样处理。
    // 拿去问的话,它多半回一个认不出是「没有了」的错,而失败的那一轮不留记号,这场对话从此每一句都失败。
    let resumeSessionId = ctx.resumeSessionId;
    if (resumeSessionId && ctx.resumeFromAgent !== undefined && !(verifiedForChat && (ctx.resumeFromAgent === null || ctx.resumeFromAgent === agentName))) {
      const why = verifiedForChat ? `it was recorded by ${ctx.resumeFromAgent}, this is ${agentName}` : `continuing an ordinary chat is not verified for ${agentName ?? 'this agent'}`;
      console.log(`[engine:${def.id}] not continuing session ${resumeSessionId}: ${why}; starting a new session`);
      resumeSessionId = undefined;
    }
    let s: any;
    if (resumeSessionId) {
      await exitingSessions.get(resumeSessionId); // 上一轮的进程还在收尾 → 等它退了再续接(见 exitingSessions)
      ctx.signal.throwIfAborted();
      try {
        if (canLoad) {
          replaying = true; // 到发 prompt 之前才放开,见上面 replaying 的说明
          const loadStarted = Date.now();
          try { s = await guard(conn.loadSession({ cwd, mcpServers, _meta:meta, sessionId: resumeSessionId }), 'loadSession'); }
          catch (e) {
            console.log(`[engine:${def.id}] session/load ${resumeSessionId} failed after ${Date.now() - loadStarted}ms, dropped ${dropped.replayed} replayed updates`);
            throw e;
          }
          loadAnswered = true;
          loadMs = Date.now() - loadStarted;
          dropped.lastAt = Date.now();
        } else if (canResume) {
          s = await guard(conn.unstable_resumeSession({ cwd, mcpServers, _meta:meta, sessionId: resumeSessionId }), 'resumeSession');
        } else {
          throw Object.assign(new Error('This external engine cannot resume an existing session'), { resumeUnsupported: true });
        }
        sessionId = resumeSessionId;
      } catch (e: any) {
        if (ctx.signal.aborted) throw e;
        // 续接失败一律照实失败:不悄悄换一个新会话丢掉上文,也不回落到别的引擎。「没有了」单独标出来(externalSessionGone),
        // 调用方据此决定下一次要不要新开(见 agentLoop.externalEngineLoop)。
        const kind = e?.resumeUnsupported ? 'gone' : classifyResumeFailure(e);
        if (kind === 'gone') throw Object.assign(new Error(`${def.name} no longer has the earlier session of this conversation (${acpErrorText(e)}).`), { externalSessionGone: true });
        if (kind === 'busy') throw new Error(`${def.name} has this conversation open in another window or process, so it cannot be continued here. Close it there, then send again. (${acpErrorText(e)})`);
        if (e instanceof Error) throw e;
        throw new Error(`${def.name} could not continue the earlier session: ${acpErrorText(e)}`);
      }
    } else {
      s = await guard(conn.newSession({ cwd, mcpServers, _meta:meta }), 'newSession'); sessionId = s.sessionId;
    }
    resumable = canLoad || canResume;
    // 会话一建立就告诉调用方(在 prompt 之前):这一轮中途被停掉 / 崩了,下一轮也接得上。记不下来不拦这一轮。
    try { await ctx.onSession?.({ id: sessionId, resumable, resumed: !!resumeSessionId, via, verifiedForChat, ...(agentName ? { agent: agentName } : {}) }); }
    catch (e: any) { console.warn(`[engine] onSession failed: ${e?.message || e}`); }
    if (ctx.readOnly) {
      const mode = s.modes?.availableModes?.find((m: any) => (claudeReadOnly ? m.id==='plan' : m.id==='read-only'));
      if (!mode) throw new Error('This external engine does not advertise a read-only or plan mode');
      await guard(conn.setSessionMode({ sessionId, modeId: mode.id }), 'setSessionMode');
    }
    // 应用用户为该引擎选的模型(若与当前不同);失败不阻断,用引擎当前的继续。
    // 引擎给 `models` 的走 session/set_model;没有 `models`、模型在 configOptions 里的(DSH)走 session/set_config_option。
    // 续接的会话记着上次选的模型,所以每轮都对一下「当前值」而不是只在新建时设。
    // (DSH 实测:换模型会把思考档重置成那个模型的缺省值。这里不碰思考档。)
    // sel = 这场会话此刻的模型清单和当前模型(下面换了模型就跟着换):这一轮因为缺 API key 失败时,拿它告诉用户能换成什么。
    const sel = await applyEngineModel(conn, sessionId, s, ctx.engineModelId, def.id, guard);
    try { ctx.onModel?.(sel.currentModelId); } catch { /* 只是告知 */ }
    if (replaying) {
      await settleAfterLoad(() => dropped.lastAt, ctx.signal);
      ctx.signal.throwIfAborted();
      replaying = false;
      // 续接的每一轮都要付这段重放的时间。重放条数为 0 = 引擎没重放;这一行根本没出现 = 这一轮没走到续接。
      console.log(`[engine:${def.id}] session/load ${sessionId} took ${loadMs}ms, dropped ${dropped.replayed} replayed updates and ${dropped.trailing} sent after the response`);
    }
    armEngineIdle(); // turn 开始起表
    // prompt 不设握手超时(一轮可以跑很久),但**子进程半路死掉要立刻知道** —— 否则只能等 5 分钟的
    // idle 看门狗,而 ACP 连接未必会因 stdio EOF 自己 reject(这正是本轮那个 bug 的形态)。
    let res: Awaited<ReturnType<typeof conn.prompt>>;
    try {
      res = await Promise.race([
        conn.prompt({ sessionId, prompt: [{ type: 'text', text: ctx.message }] }),
        spawnFailed,
      ]);
    } catch (e: any) {
      // 当前模型那条线要 API key 而没有配(DSH 只用账号登录时,新会话的缺省模型就是这样):引擎的原话只说缺 key,
      // 不说能怎么办,而且这场对话之后每一句都是同一个错 —— 换成一句点名「当前是哪个模型、还能换成哪些」的话。
      // 被停掉的、别的原因失败的,原样抛。
      const route = ctx.signal.aborted ? null : missingApiKeyRoute(e);
      if (route === null) throw e;
      throw modelNoApiKeyError(def.name, sel, route, acpErrorText(e));
    }
    return { ...result(), stopReason: res.stopReason, externalSessionId: resumable ? sessionId : undefined };
  } finally {
    startup.disarm(); // 到此子进程的死活不再是「起不来」:下面 killNow() 是我们自己杀的
    if (engineIdle) clearTimeout(engineIdle);
    ctx.signal.removeEventListener('abort', onAbort);
    killNow();
    if (resumable && sessionId) trackExit(sessionId, child); // 不在这里等(不拖慢这一轮收尾),下一轮续接前等
  }
}

/**
 * 懒探测引擎能力:spawn → initialize → newSession(取 models / configOptions) → 短窗口收一次 available_commands_update → dispose。
 * 不累积正文/不接审批(与 createAcpClient 区分);仅用于 UI 填模型/命令选择器。
 * opts.reuseSessionId / reuseCwd:只对「会 resume、不会 load」的引擎生效,见函数内注释;回包里的 probeSessionId 由调用方存起来下次传回。
 */
export async function probeAcpEngine(def: EngineDef, opts?: { reuseSessionId?: string; reuseCwd?: string }): Promise<EngineCapabilities & { probeSessionId?: string }> {
  const child = spawnEngine(def);
  // 原本空 error 处理器吞掉了 Windows 上的 spawn 失败 → initialize 永久 await → /capabilities 永不返回 → UI 卡死。
  const startup = watchEngineStartup(child, def.id, ' (probe)');
  const spawnFailed = startup.failed;

  let commands: EngineCapabilities['commands'] = [];
  let resolveCommands: () => void = () => {};
  const commandsReceived = new Promise<void>((r) => {
    resolveCommands = r;
  });

  const client: Client = {
    async sessionUpdate(params: SessionNotification): Promise<void> {
      const u: any = params.update;
      if (u.sessionUpdate === 'available_commands_update') {
        commands = mapAcpCommands(u.availableCommands);
        resolveCommands();
      }
    },
    async requestPermission(): Promise<RequestPermissionResponse> {
      return { outcome: { outcome: 'cancelled' } }; // 探测不执行任何操作
    },
  };

  const stream = ndJsonStream(
    Writable.toWeb(child.stdin) as unknown as WritableStream<Uint8Array>,
    Readable.toWeb(child.stdout!) as unknown as ReadableStream<Uint8Array>,
  );
  const conn = new ClientSideConnection(() => client, stream);

  const guard = <T>(p: Promise<T>, label: string): Promise<T> =>
    Promise.race([withTimeout(p, HANDSHAKE_TIMEOUT_MS, label), spawnFailed]) as Promise<T>;
  try {
    const initialized = await guard(conn.initialize({
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false } },
    }), 'initialize');
    const canLoad = !!initialized.agentCapabilities?.loadSession;
    const sessionCaps = (initialized.agentCapabilities as any)?.sessionCapabilities;
    const canResume = !!sessionCaps?.resume;
    // 探测要建一个会话才拿得到模型清单。只会 resume 的引擎(DSH)连没发过话的空会话也存下来(实测:关掉、杀进程后仍在
    // session/list 里),每探一次留一个,用户自己的 DSH 历史里就会攒一堆空会话 → 这类引擎复用同一个探测会话,
    // 工作目录也固定(续接要核对工作目录)。上次那个没了 / 被占着就新建一个,由调用方记下新的。
    const reuse = canResume && !canLoad;
    const cwd = reuse && opts?.reuseCwd ? opts.reuseCwd : process.cwd();
    let s: any;
    let probeSessionId: string | undefined;
    if (reuse && opts?.reuseSessionId) {
      try {
        s = await guard(conn.unstable_resumeSession({ cwd, mcpServers: [], sessionId: opts.reuseSessionId }), 'resumeSession');
        probeSessionId = opts.reuseSessionId;
      } catch { s = undefined; }
    }
    if (!s) {
      s = await guard(conn.newSession({ cwd, mcpServers: [] }), 'newSession');
      if (reuse) probeSessionId = s.sessionId;
    }
    const viaModels = mapAcpModels((s as any).models);
    const sel = mapAcpConfigOptions((s as any).configOptions);
    // 模型清单:引擎给 `models` 就用它;没有、而 configOptions 里有模型选项(DSH)就用后者。
    const fromConfig = !viaModels.models.length && sel.models.length > 0;
    // 命令在 newSession 后异步到达;收到即返回,否则 1.5s 超时。
    await Promise.race([commandsReceived, new Promise<void>((r) => setTimeout(r, 1500))]);
    // 关掉探测会话再杀进程:让引擎把它落稳,下次才续得上同一个(SDK 0.14 没有 close 的封装,走扩展方法发原名)。
    if (reuse && sessionCaps?.close && probeSessionId) {
      await withTimeout(conn.extMethod('session/close', { sessionId: probeSessionId }), 3000, 'closeSession').catch(() => {});
    }
    return {
      models: fromConfig ? sel.models : viaModels.models,
      currentModelId: fromConfig ? sel.currentModelId : viaModels.currentModelId,
      commands, loadSession: canLoad, resume: canResume, modes:(s as any).modes?.availableModes,
      ...(sel.thoughtLevels.length ? { thoughtLevels: sel.thoughtLevels, currentThoughtLevel: sel.currentThoughtLevel } : {}),
      ...(probeSessionId ? { probeSessionId } : {}),
    };
  } finally {
    startup.disarm(); // 下面这刀是我们自己捅的,不算「起不来」
    if (process.platform === 'win32') await killProcessTree(child);
    else child.kill();
  }
}
