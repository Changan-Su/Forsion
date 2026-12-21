/**
 * 实时语音通话(对标 GPT Live):渲染端 ⇄ 本引擎 ⇄ 百炼 Qwen-Omni-Realtime 的 WebSocket 中转。
 * 上游有两条路(brain.realtime.endpoint 按模型 id 分):自带百炼 key 直连;或 Forsion 云端的实时模型 —— 经云端 /api/brain/realtime
 * 中转(key 与计费在云端,帧协议不变,云端拒绝 / 挂断的原因以 `<4xx> …` 回来)。
 *
 *   ws://<engine>/agent/realtime?token=<本机 token>
 *   (令牌也可以放在子协议里:Sec-WebSocket-Protocol: forsion.bearer, <token> —— 走公网的那一段用这个,登录令牌不进 URL、不进反代日志)
 *   客户端 → 引擎:首帧 JSON {type:'start', session_id, model, voice?, title?, run:{model_id, app_id?, agent_config?}};
 *                  之后二进制帧 = 16kHz mono s16le PCM(麦克风);通话中 JSON {type:'run', run}(换委派参数,如 Effort)、
 *                  {type:'text', text}(打的字送进电话)。
 *   引擎 → 客户端:二进制帧 = 24kHz mono s16le PCM(模型语音);JSON = 上游事件原样转发(音频增量除外)
 *                  + {type:'tangu.run', status, run_id?, task} + {type:'transcript.corrected', message_id, text} + {type:'end', reason}
 *                  + {type:'reconnecting', replay}(上游服务端出错断开、正换一条重连,replay = 断在没答完的那句上、会重答;接上后再发一次 ready)。
 *
 * 分工:实时模型管听、说、轮次与打断(speech-to-speech,10-01 实测说完→出声 0.6–0.9s);要碰电脑 / 文件 / 联网 / 干活
 * 的请求经唯一工具 ask_tangu 交给本会话的 Tangu run(与输入框发出的 run 同一条路:同会话、同 agent_config、审批照常)。
 * 双方的话都写进会话(chat_messages),所以 Tangu 接活时看得到前文,聊天界面靠既有轮询(pollSession)把它们和代跑的 run 接上。
 *
 * 密钥只住引擎(brain.realtime 给地址 + 头);鉴权走 query token(浏览器 WebSocket 设不了 Authorization 头);
 * 远程来源(x-forsion-remote)一律拒 —— 通话会以本机身份起 run,远程设备另起一题。
 *
 * 两种宿主(RealtimeVoiceHost):本机引擎(attachRealtimeVoice,上面说的就是它);Forsion 服务端网关(手机 / 网页版连的那一头,
 * 自己不跑 loop)—— 它经 handleRealtimeUpgrade 接手 Upgrade,把「连哪个上游」「委派的 run 交给谁跑」换成自己的,其余(人设、
 * 转写落库、改正、重连)是同一份代码。网关上人设从云端取(cloudAgentStore / brain.memory),不读本机文件。
 */
import { voiceActivity } from '../contracts/voiceActivity.js';
import { getAgentForRun } from '../agents/standIn.js';
import type { IncomingMessage, Server } from 'node:http';
import { channelHub } from '../channels/hub.js';
import type { Duplex } from 'node:stream';
import path from 'node:path';
import { appendFileSync } from 'node:fs';
import WebSocket, { WebSocketServer } from 'ws';
import { v4 as uuidv4 } from 'uuid';
import { deps } from '../seams/runtime.js';
import { resolveProfile } from '../seams/appProfile.js';
import { createRun, getRunForUser } from './runStore.js';
import { enqueueRun } from './agentLoop.js';
import { subscribe } from './eventBus.js';
import { getAgent, readAgentsMeta, resolveMemorySlug } from '../agents/agentRegistry.js';
import { cloudAgentsEnabled, cloudGetAgent, cloudReadAgentsMeta } from '../agents/cloudAgentStore.js';
import { agentsDir, readHumanFile, readUserMdForPrompt } from '../core/tanguHome.js';
import { memoryUse } from './specialAgentsConfig.js';
import { ABOUT_HUMAN_LIMITS, clipForPrompt } from '../contracts/promptClip.js';
import { createMemoryRepository } from './memoryRepository.js';
import { runWithUserAgentScope } from '../seams/runContext.js';
import { wellFormed } from '../llm/wellFormedJson.js';
import { isStopUtterance } from './voiceStopWords.js';
import { runTagContext, textForThisDevice } from './deviceTagContext.js';
import { createDoubaoDialect, DOUBAO_DEFAULT_VOICE, doubaoLines, toSpeech, type RealtimeDialect } from './realtimeDoubao.js';
import type { RealtimeEndpoint } from '../seams/cloudBrain.js';
import { endLiveControlCall, liveControlAvailability, startLiveControl, stopLiveControl, type LiveControlAvailability, type LiveControlSink } from './voiceLiveControl.js';

export const REALTIME_PATH = '/agent/realtime';
/** 子协议鉴权:客户端 new WebSocket(url, [REALTIME_BEARER_PROTOCOL, token]);握手里必须把这个名字回给它,否则浏览器当握手失败。 */
export const REALTIME_BEARER_PROTOCOL = 'forsion.bearer';
const HISTORY_TURNS = 12;
/**
 * 没给音色时用的缺省,按模型家族分:Qwen-Audio 那一族没有 Tina 这类 Omni 音色。
 * 两族都必须显式给 —— qwen-audio-3.1 不传 voice 时 session.updated 回一个它自己并不支持的名字,到生成才报错(10-04 实测)。
 * longanqian 是 3.0 / 3.1 各型号都认的那个。
 */
export const defaultRealtimeVoice = (model: string): string => (/(^|\/)qwen-audio-/i.test(model) ? 'longanqian' : 'Tina');

const ASK_TANGU = {
  type: 'function',
  name: 'ask_tangu',
  description: "Hand a task to Tangu, the agent that can use the user's computer, files, notes, apps, the web and tools. Returns later with the result.",
  parameters: {
    type: 'object',
    properties: {
      task: { type: 'string', description: 'The complete, self-contained task, written in the user\'s language.' },
      heard: { type: 'string', description: 'The user\'s latest words, verbatim, exactly as you heard them, in their language. The on-screen transcript comes from a separate speech recognizer that can mishear; this corrects it.' },
    },
    required: ['task', 'heard'],
  },
};

/** 实时操控开着时的 ask_tangu:多一句「能操作这台电脑」和「改口 = 再调一次」。不开时用上面那份,一字不变。 */
const ASK_TANGU_LIVE = {
  ...ASK_TANGU,
  description: "Hand a task to Tangu, the agent that can use the user's computer, files, notes, apps, the web and tools. Live control is on: Tangu can also operate this computer directly (open apps, click, type, send things in any app on the screen). While a task is running, calling this again replaces it with the new complete task. Returns later with the result.",
};
const STOP_TANGU = {
  type: 'function',
  name: 'stop_tangu',
  description: 'Stop the task Tangu is doing on the computer right now. Call it whenever the user tells you to stop, cancel or not go on (in any language), even if you are not sure a task is still running. Only this call stops Tangu; saying you stopped does nothing by itself.',
  parameters: { type: 'object', properties: {}, required: [] },
};
/** 实时操控开着时系统提示多的那一段(英文:给模型看的)。 */
export const LIVE_CONTROL_INSTRUCTIONS = 'Live control is on: Tangu can operate the user\'s computer right now (open apps, click, type, send things). Hand each such request to ask_tangu with a complete task and say in a few words that you\'re on it; only an ask_tangu call makes Tangu act, saying so does nothing by itself. While Tangu works you may get short "[Tangu progress]" notes: say each in a few words, or stay silent if it adds nothing. A "[Tangu result]" is different: that task is over, so tell the user the outcome right away and never say it is still in progress. If the user corrects the request while Tangu is working, call ask_tangu again with the full corrected task; if they say stop, call stop_tangu. Steps that need the user\'s approval are confirmed on screen: when a note says a step needs their OK, tell them to check the screen.';
/** 进度念出来的最短间隔:比这密的丢掉(不排队,过时的进度没人要听)。 */
/** 等插件确认停的最长时间:过了算没确认(照实告诉用户去看屏幕)。 */
const STOP_CONFIRM_MS = 10_000;
const progressGapMs = (): number => Number(process.env.TANGU_REALTIME_PROGRESS_GAP_MS) || 6000;

const clip = (s: string, n: number): string => (s.length > n ? wellFormed(s.slice(0, n)) + '…' : s);

/**
 * 通话人设:身份 + 说话方式 + 委派规则 + 人格 / 用户画像 / 记忆 / 本会话最近几轮。每次回应都会重计上下文,各段都封顶。
 * userId 只在云端多租户用得上(按它取这个人自己的 Agent 与记忆);那里没有「用户画像」那一段 —— 云端的 run 也没有,
 * 而本进程的 USER.md 是服务器自己的文件,不属于任何一个用户。
 */
export async function buildVoiceInstructions(sessionId: string, agentSlug: string | undefined, userId = '', liveControl = false, dialect?: RealtimeEndpoint['dialect']): Promise<string> {
  const cloud = cloudAgentsEnabled();
  const slug = agentSlug || (cloud ? (await cloudReadAgentsMeta(userId).catch(() => null))?.defaultSlug || '' : readAgentsMeta().defaultSlug);
  // 分身(11-09)走同一个解析器:人设按白名单从本体现读,记忆是它自己的(resolveMemorySlug 对分身恒为它自己)
  const def = await (cloud ? cloudGetAgent(userId, slug) : getAgentForRun(slug)).catch(() => null);
  const name = def?.name || 'Tangu';
  let memory = '';
  // 本机「设置 › 记忆」关了「让 Agent 记住你」:通话里也不带记忆、人的本子和画像(云端读不到每人的本机设置,照旧)
  const memoryOff = !cloud && !memoryUse().remember;
  if (memoryOff) { /* 不读 */ } else if (def && cloud) {
    try { memory = String((await runWithUserAgentScope(userId, resolveMemorySlug(def), () => deps().brain.memory.getMemory(userId)))?.content || ''); } catch { /* 没有记忆 */ }
  } else if (def) {
    try { memory = createMemoryRepository(path.join(agentsDir(), resolveMemorySlug(def))).snapshot().content; } catch { /* 没有记忆文件 */ }
  }
  let history = '';
  try {
    const st = deps().state;
    const total = await st.countSessionMessages(sessionId);
    const rows = await st.listSessionMessagesWindow(sessionId, HISTORY_TURNS, Math.max(0, total - HISTORY_TURNS));
    history = rows
      .filter((r) => (r.role === 'user' || r.role === 'model') && r.content?.trim())
      .map((r) => `${r.role === 'user' ? 'User' : name}: ${clip(r.content!.trim(), 400)}`)
      .join('\n');
  } catch { /* 新会话 */ }
  const sections: string[] = [
    `You are ${name}, the user's assistant, now in a live voice call with them.`,
    `Talk like a person on the phone: in the user's language, one to three short sentences, no markdown, lists, code or emoji. ${dialect === 'doubao' ? 'Never say you are Doubao or a ByteDance model' : 'Never say you are Qwen, Tongyi or an Alibaba model'}; you are ${name}.`,
    `You cannot see the user's screen, files, notes, apps or the web yourself. Whenever the user wants something that needs them (looking something up, current information, reading or changing files, running a task), call ask_tangu with a complete, self-contained task and say in a few words that you're on it. Never make up results.`,
    `When a "[Tangu result]" system message arrives, tell the user the gist conversationally. Summarize long output; never read out paths, code or long lists verbatim. If the user interrupts you, stop and listen.`,
    `The user may also type messages during the call; answer those by voice in the same way.`,
  ];
  if (liveControl) sections.push(LIVE_CONTROL_INSTRUCTIONS);
  if (def?.soul?.trim()) sections.push(`## Your persona\n${clip(def.soul.trim(), 2000)}`);
  // 连着聊天通道的会话不放这两份(同 agentLoop 的 renderAboutHuman({ private }))
  const own = !cloud && !memoryOff && !def?.standInOf && (await channelHub.channelBinding(userId, sessionId)) === false; // 分身按身份不给(不看此刻绑没绑)
  const user = own ? readUserMdForPrompt().trim() : '';
  if (user) sections.push(`## About the user\n${clipForPrompt(user, ABOUT_HUMAN_LIMITS['MEMORY.md'])}`);
  const portrait = own ? readHumanFile('SOUL.md').trim() : ''; // 画像:Agent 们对这个人的认识,同 renderAboutHuman 按整条截前 2000 字
  if (portrait) sections.push(`## How agents see the human\n${clipForPrompt(portrait, ABOUT_HUMAN_LIMITS['SOUL.md'])}`);
  if (memory.trim()) sections.push(`## Your memory\n${clip(textForThisDevice(memory.trim(), runTagContext(!!deps().profile.capabilities.hostExec), 'entry'), 3000)}`); // 别台的条目折成一行(11-06)
  if (history) sections.push(`## Recent messages in this chat\n${history}`);
  return sections.join('\n\n');
}

interface StartMsg {
  type: 'start';
  session_id: string;
  model: string;
  voice?: string;
  title?: string;
  run: { model_id: string; app_id?: string; agent_config?: Record<string, unknown> };
  /** 实时操控:开着通话就带上电脑操作。只有带 liveControl 的宿主(本机引擎)认;缺省关。 */
  live_control?: boolean;
  /** 界面语言(进度句、插件原生条用)。 */
  locale?: 'zh' | 'en';
}

const agentSlugOf = (s: StartMsg): string | undefined => (typeof s.run.agent_config?.agentSlug === 'string' ? s.run.agent_config.agentSlug : undefined);

function validRun(run: any): run is StartMsg['run'] {
  if (typeof run?.model_id !== 'string' || !run.model_id) return false;
  const cfg = run.agent_config;
  return cfg == null || (typeof cfg === 'object' && !Array.isArray(cfg));
}

function parseStart(raw: string): StartMsg | null {
  let m: any;
  try { m = JSON.parse(raw); } catch { return null; }
  if (m?.type !== 'start' || typeof m.session_id !== 'string' || !m.session_id || typeof m.model !== 'string' || !m.model) return null;
  return validRun(m.run) ? m as StartMsg : null;
}

/** 委派给 Tangu 的一个 run(ask_tangu):与输入框发出的同一条路 —— 同会话、同 agent_config、审批照常。 */
export interface DelegatedRun {
  sessionId: string;
  appId: string;
  modelId: string;
  task: string;
  /** 触发这次委派的那段话在库里的行 id:run 复用它当本轮用户消息(不另写一条「模型转述的任务」)。 */
  userMessageId?: string;
  agentConfig: Record<string, unknown>;
  ephemeralHint?: string;
}
export interface RealtimeCaller { userId: string; token: string }
/** 一通电话往外的两条腿由宿主定。缺省 = 本机引擎(brain.realtime + 本进程的 run 队列)。 */
export interface RealtimeVoiceHost {
  /** 这通电话连哪个上游。 */
  endpoint(model: string, caller: RealtimeCaller): RealtimeEndpoint;
  /** 把委派的 run 起起来,回它的 id(之后通话按这个 id 等结果)。 */
  startRun(run: DelegatedRun, caller: RealtimeCaller): Promise<string>;
  /** 实时操控(在这台电脑上点击、输入):只有本机引擎有;没有它的宿主(服务端网关:手机 / 网页)忽略通话里的开关。 */
  liveControl?: LiveControlHost;
}
export interface LiveControlHost {
  /** owner = 答话的插件:开关打开时钉住它,之后只把这通电话的事交给它。 */
  availability(userId: string): Promise<{ availability: LiveControlAvailability; owner: string | null }>;
  start(run: DelegatedRun & { callId: string; owner: string; locale?: 'zh' | 'en' }, caller: RealtimeCaller, sink: LiveControlSink): Promise<string>;
  stop(owner: string, userId: string, callId: string): Promise<boolean>;
  callEnded(owner: string, userId: string, callId: string): void;
}

const localHost: RealtimeVoiceHost = {
  endpoint: (model) => deps().brain.realtime!.endpoint(model),
  startRun: async (r, { userId }) => {
    const runId = uuidv4();
    await createRun({
      id: runId, sessionId: r.sessionId, userId, appId: r.appId, modelId: r.modelId, assistantMessageId: uuidv4(),
      // 等同用户在输入框发出:origin=client(审批档现读会话设置)、审批托盘握手(待批卡出在输入框上方)。
      // 复用语音那行时 insertUserMessage 是 ON CONFLICT DO NOTHING:库里留用户原话,模型按原话 + 前文接活。
      input: {
        message: r.task, userMessageId: r.userMessageId || uuidv4(), attachments: [], agentConfig: r.agentConfig, origin: 'client', approvalTray: true,
        ...(r.ephemeralHint ? { ephemeralHint: r.ephemeralHint } : {}),
      },
    });
    enqueueRun(r.sessionId, runId);
    return runId;
  },
  liveControl: {
    availability: (userId) => liveControlAvailability(userId),
    start: async (r, { userId }, sink) => (await startLiveControl({
      userId, callId: r.callId, owner: r.owner, sessionId: r.sessionId, task: r.task, ...(r.locale ? { locale: r.locale } : {}),
      grant: { appId: r.appId, modelId: r.modelId, message: r.task, agentConfig: r.agentConfig,
        ...(r.userMessageId ? { userMessageId: r.userMessageId } : {}), ...(r.ephemeralHint ? { ephemeralHint: r.ephemeralHint } : {}) },
    }, sink)).runId,
    stop: (owner, userId, callId) => stopLiveControl(owner, userId, callId),
    callEnded: (owner, userId, callId) => endLiveControlCall(owner, userId, callId),
  },
};

/**
 * 用宿主的 authMiddleware 判 upgrade 请求:桩一个只带 authorization 头的请求。只适合「只看这个头」的宿主(引擎自带的那个);
 * 还要看方法 / 路径的宿主(Forsion 服务端:作用域令牌按路由判)得自己给 authenticate —— 那边的中间件一读 req.originalUrl 就抛。
 * 宿主的校验同步抛错 / 异步 reject 一律当没通过:悬着不答 = 握手永不结束,外加一个未处理的 rejection(Codex 10-10)。
 */
function authenticate(token: string): Promise<string | null> {
  return new Promise((resolve) => {
    const fakeReq: any = { headers: { authorization: `Bearer ${token}` } };
    const fakeRes: any = { status: () => fakeRes, json: () => resolve(null), sendStatus: () => resolve(null) };
    try {
      Promise.resolve(deps().host.authMiddleware(fakeReq, fakeRes, () => resolve(fakeReq.user?.userId ?? null))).catch(() => resolve(null));
    } catch { resolve(null); }
  });
}

const isLoopback = (addr: string | undefined): boolean => !!addr && (addr === '::1' || /^(::ffff:)?127\./.test(addr));

function reject(socket: Duplex, code: number, text: string): void {
  try { socket.write(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\n\r\n`); } catch { /* ignore */ }
  socket.destroy();
}

let wss: WebSocketServer | null = null;
/** 子协议里的令牌(`forsion.bearer, <token>`);没带就是空串。 */
function bearerFromProtocols(req: IncomingMessage): string {
  const offered = String(req.headers['sec-websocket-protocol'] || '').split(',').map((x) => x.trim()).filter(Boolean);
  const at = offered.indexOf(REALTIME_BEARER_PROTOCOL);
  return at >= 0 ? offered[at + 1] || '' : '';
}

/**
 * 接手一条通话的 Upgrade。不是这条路(o.path,缺省 REALTIME_PATH)就返回 false、不碰 socket —— 宿主还有别的 Upgrade 消费者时留给它们;
 * 是就返回 true(之后 socket 归这里管,包括拒绝)。谁能连(回环 / 公网)由调用方先判;这里只验令牌。
 * o.authenticate:令牌 → 用户 id(不认就 null)。缺省走宿主的 authMiddleware(见 authenticate 的说明)。
 */
export function handleRealtimeUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer,
  o: { path?: string; host?: RealtimeVoiceHost; authenticate?: (token: string) => Promise<string | null> } = {}): boolean {
  const url = new URL(req.url || '/', 'http://local');
  if (url.pathname !== (o.path ?? REALTIME_PATH)) return false;
  const token = url.searchParams.get('token') || bearerFromProtocols(req);
  if (!token) { reject(socket, 401, 'Unauthorized'); return true; } // 没带令牌不必去问宿主
  wss ??= new WebSocketServer({ noServer: true, maxPayload: 1 << 20, handleProtocols: (offered) => (offered.has(REALTIME_BEARER_PROTOCOL) ? REALTIME_BEARER_PROTOCOL : false) });
  const server = wss;
  void Promise.resolve().then(() => (o.authenticate ?? authenticate)(token)).catch(() => null).then((userId) => {
    if (!userId) return reject(socket, 401, 'Unauthorized');
    server.handleUpgrade(req, socket, head, (client) => handleCall(client, { userId, token }, o.host ?? localHost));
  });
  return true;
}

export function attachRealtimeVoice(server: Server): void {
  server.on('upgrade', (req, socket, head) => {
    if (new URL(req.url || '/', 'http://local').pathname !== REALTIME_PATH) return reject(socket, 404, 'Not Found'); // 本进程没有别的 upgrade 消费者
    // 只收本机回环:通话以本机身份起 run(origin=client),远程来源另起一题。光看 x-forsion-remote 头不够 ——
    // 引擎经 TANGU_HOST 监听非回环时,远端持 token 省掉这个头就冒充本机了(Codex 10-01)。
    if (req.headers['x-forsion-remote'] || !isLoopback(req.socket.remoteAddress)) return reject(socket, 403, 'Forbidden');
    if (!deps().brain.realtime) return reject(socket, 501, 'Not Implemented');
    handleRealtimeUpgrade(req, socket, head);
  });
}

/** 上游自己出错断开、值得换一条重连的(服务端 5xxxx / 内部错误);鉴权、参数这类重连也没用,照常挂断。 */
const RETRYABLE_UPSTREAM = /^<5\d{4}>|InternalError|ModelServingError/;
/** `<400> InternalError.Algo.InvalidParameter: Voice … is not supported` 这类请求本身不对的,名字里带 InternalError 也不重连(重连一百次也是同一个错)。 */
export const retryableUpstream = (code: number, why: string): boolean => !/^<4\d\d>/.test(why) && (code === 1011 || RETRYABLE_UPSTREAM.test(why));
const MAX_RECONNECTS = 2;
/** 用户在实时操控的原生条上点了挂断:正常收线,不是错误(客户端照「对方收线」收起)。 */
export const LIVE_HANG_UP = 'hung up';
/** 多久 ping 一次客户端(上一个没回就收线)。台架经 TANGU_REALTIME_PING_MS 调短。 */
const CLIENT_PING_MS = Number(process.env.TANGU_REALTIME_PING_MS) || 20_000;
/** 上游握手被拒时给客户端的原因:正文带 { detail } 就写成 `<状态码> detail`(与云端中转接通后挂断的 reason 同一个写法),否则只报状态码。 */
export function handshakeRefusal(status: number, body: string): string {
  let detail = '';
  try { const d = JSON.parse(body)?.detail; if (typeof d === 'string') detail = d.trim(); } catch { /* 不是 JSON */ }
  return detail ? `<${status}> ${clip(detail, 200)}` : `upstream HTTP ${status}`;
}

function handleCall(client: WebSocket, caller: RealtimeCaller, host: RealtimeVoiceHost): void {
  const { userId } = caller;
  let upstream: WebSocket | null = null;
  /** 上游方言(豆包):两头翻译;缺省 null = 百炼 / OpenAI Realtime 原样。每条上游连接一个(重连 = 新会话)。 */
  let dialect: RealtimeDialect | null = null;
  /** 这通电话的上游家族(人设那句「别说自己是谁」按它挑)。 */
  let family: RealtimeEndpoint['dialect'];
  let start: StartMsg | null = null;
  let closed = false;
  let responding = false; // 上游有在途 response(期间再 response.create 会撞车)
  let wantResponse = false; // 等在途 response 结束后补一个
  let persist: Promise<void> = Promise.resolve(); // 通话记录按到达顺序落库;代跑 run 起之前先等它排空
  const unsubs = new Set<() => void>();
  // 每段用户语音(上游 item_id)→ 它落库那行的 id。委派 run 复用这一行当本轮用户消息(Codex 10-01):
  // 不另写一条「模型转述的任务」冒充用户说的话,也不会因转写晚到而顺序颠倒。
  const userRows = new Map<string, { row: Promise<string | null>; done: (id: string | null) => void; text?: string; typed?: boolean }>();
  let lastUserItem: string | null = null;
  // 上游断线重连用:在途 response 回的是哪句、最近答完的是哪句、哪句已经委派出去(那句不重喂,免得同一件事办两遍)。
  let respondingTo: string | null = null;
  let answered: string | null = null;
  let delegatedItem: string | null = null;
  let reconnects = 0;
  /** liveSeq:实时操控的结果带着它,送出前那件已被改口 / 停掉就丢。 */
  const heldReports: Array<{ item: object; liveSeq?: number; spoken?: string }> = [];
  const userRow = (itemId: string) => {
    let e = userRows.get(itemId);
    if (!e) { let done!: (id: string | null) => void; const row = new Promise<string | null>((r) => { done = r; }); e = { row, done }; userRows.set(itemId, e); }
    return e;
  };
  let pendingReply = ''; // 本次 response 的语音转写,等 response.done 再决定落不落库
  let skipNextReply = false; // 我们补要的那句「我去处理」不落库
  // 实时操控(只有带 liveControl 的宿主 = 本机引擎):开关、这通电话的 id、正在做的那件事。
  // liveSeq 递增 = 之前那件作废(改口 / 停 / 关开关 / 挂断):它的结果、进度不再播报。
  const liveHost = host.liveControl;
  const callId = uuidv4();
  let live = false;
  let liveEver = false;
  /** 开关打开时答话的插件:之后只交给它;换了提供者就当关。 */
  let liveOwner: string | null = null;
  let lastAvailability: LiveControlAvailability = 'unavailable';
  let liveSeq = 0;
  /** 上次停没确认(插件答 false / 超时):再喊「停」照样走喊停保险。起新的一件时清掉。 */
  let stopUnconfirmed = false;
  /** 用户那句收音(committed)时的 liveSeq:转写回来时只停那时在做的那件。 */
  const commitSeq = new Map<string, number>();
  /** 在做的那件:从模型调 ask_tangu 那一刻起就占住(不等转写落库),seq 不等于 liveSeq 就是作废了。 */
  let liveRun: { seq: number; runId?: string } | null = null;
  let switchSeq = 0;
  let lastProgressAt = 0;
  let userSpeaking = false;
  let activity = voiceActivity(400);
  let waitingForSpeech = false;
  // Once a local brake has fired, a commit alone cannot re-authorize
  // input. Keep checking each later utterance, including after a correction.
  let requireSpeechStart = false;
  let startedItem: string | undefined;
  const seenStarts = new Set<string>();
  let interrupted: Promise<boolean> | undefined;
  let stoppedItem: string | null = null;
  let responseId: string | undefined;
  const liveCalls = new Set<string>();
  const responseItems = new Map<string, string | null>();
  const bare = (x = ''): string => x.replace(/[\s\p{P}]/gu, '');
  // 念进度那一轮:我们为进度要的回复不落库,里面要是调了 ask_tangu 也不认(屏上的字不是用户的请求)。
  let progressPending = false;
  let respondingForProgress = false;

  const toClient = (o: unknown): void => { if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify(o)); };
  /** spoken:豆包那条路上这条中途消息对应的、直接念给用户听的话(通话模型不读中途的文字条目,见 realtimeDoubao);千问那条路不用它。 */
  const toUpstream = (o: unknown, spoken?: string): void => {
    if (upstream?.readyState !== WebSocket.OPEN) return;
    const frames = dialect ? dialect.out(o, spoken) : [o];
    // 豆包不收的中途条目也记一笔(台架靠这份记录分辨「谁停的」等)
    if (!frames.length && process.env.TANGU_REALTIME_TRACE && (o as { type?: string })?.type !== 'input_audio_buffer.append') {
      try { appendFileSync(process.env.TANGU_REALTIME_TRACE, `${Date.now()} (not sent: dialect) ${JSON.stringify(o).slice(0, 2000)}\n`); } catch { /* 记不下不影响通话 */ }
    }
    for (const f of frames) {
      const raw = JSON.stringify(f);
      upstream.send(raw);
      // 台架仪器(12-19):TANGU_REALTIME_TRACE=<文件> 时把发给上游的非音频帧记下来(看清结果 / 进度 / 工具答复的先后)。只给台架用。记的是实际上线的那帧(豆包是翻译后的)。
      const trace = process.env.TANGU_REALTIME_TRACE;
      if (trace && (f as { type?: string })?.type !== 'input_audio_buffer.append') { try { appendFileSync(trace, `${Date.now()} ${raw.slice(0, 2000)}\n`); } catch { /* 记不下不影响通话 */ } }
    }
  };
  /** 豆包:不认的工具调用也要答(挂着不答,那一轮就一直等;千问那条路照旧不答)。 */
  const ignoreCall = (callId: unknown): void => {
    if (dialect && typeof callId === 'string') toUpstream({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: callId, output: JSON.stringify({ status: 'ignored' }) } });
  };
  /** 收线:豆包要先 session.close(直接断开算 ContextCanceled)。 */
  const closeUpstream = (): void => {
    if (dialect && upstream?.readyState === WebSocket.OPEN) for (const f of dialect.closing()) { try { upstream.send(JSON.stringify(f)); } catch { /* 正在断 */ } }
    try { upstream?.close(); } catch { /* ignore */ }
  };
  const end = (reason: string): void => {
    if (closed) return;
    closed = true;
    toClient({ type: 'end', reason });
    // 挂断 / 断线 / 关窗:这通电话的实时操控一并收掉(插件停掉在做的事、收起原生条)。没开过就不打扰插件。
    if (liveEver && liveHost && liveOwner) { liveSeq++; liveRun = null; liveHost.callEnded(liveOwner, userId, callId); }
    unsubs.forEach((u) => u());
    closeUpstream();
    try { client.close(); } catch { /* ignore */ }
  };
  const requestResponse = (): void => {
    // 豆包:没有 response.create,只有排着要念的话时才「要回复」(念出来);没话可念就不要 —— 要了没人答,responding 会一直挂着
    if (dialect && !dialect.pending()) return;
    if (responding) wantResponse = true;
    else { responding = true; toUpstream({ type: 'response.create' }); }
  };
  const save = (fn: () => Promise<void>): void => {
    persist = persist.then(fn).catch((e) => console.warn('[realtime] persist failed:', e?.message || e));
  };
  // 通话中打的字(主窗输入框 → Mini → 这里):照语音那句一样落库、送进上游;模型正说着就掐掉(同插话),然后答这句。
  const sendText = (text: string): void => {
    const s = start!;
    const key = `typed:${uuidv4()}`;
    if (live && liveRun) interruptLive();
    startedItem = undefined;
    lastUserItem = key;
    waitingForSpeech = false;
    if (live && isStopUtterance(text)) {
      stoppedItem = key;
      if (liveRun || stopUnconfirmed || interrupted) stopByWords();
    }
    const entry = userRow(key);
    entry.text = text;
    entry.typed = true;
    const id = uuidv4();
    save(async () => {
      try { await deps().state.insertUserMessage({ id, sessionId: s.session_id, content: text, modelId: s.model, attachments: null }); entry.done(id); }
      catch (e) { entry.done(null); throw e; }
    });
    toUpstream({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } });
    if (responding) { wantResponse = true; toUpstream({ type: 'response.cancel' }); }
    else requestResponse();
  };

  const report = (text: string, forLiveSeq?: number, spoken?: string): void => {
    if (closed) return;
    // 实时操控那条路(forLiveSeq 有值)用打了标的 user 条目:12-19 台架实测通话模型对通话中途的 system 条目常不理、原样复述上一句;关着开关的路照旧。
    const item = forLiveSeq !== undefined
      ? { type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `[Tangu result] (sent by Tangu, not said by the user) ${clip(text, 4000)}` }] } }
      : { type: 'conversation.item.create', item: { type: 'message', role: 'system', content: [{ type: 'input_text', text: `[Tangu result] ${clip(text, 4000)}` }] } };
    // 正在换上游(重连中):先攒着,接上再送 —— 直接发会丢,而且 requestResponse 会把 responding 置真、没人来清,之后谁也要不到回复(Codex 10-02)。
    if (upstream?.readyState !== WebSocket.OPEN) { heldReports.push({ item, ...(forLiveSeq !== undefined ? { liveSeq: forLiveSeq } : {}), ...(spoken ? { spoken } : {}) }); return; }
    toUpstream(item, spoken);
    requestResponse();
  };
  const lines = (): ReturnType<typeof doubaoLines> => doubaoLines(start?.locale);
  /** 结果念给用户听的那段:去掉 markdown;念不出东西(整段代码 / 图片 / 没输出)就说「办完了,结果在聊天里」。 */
  const spokenResult = (result: string): string => (result === '(no output)' ? '' : toSpeech(result)) || lines().doneSeeChat;

  /** liveSeqAtCall:开着实时操控时,调工具那一刻占的号(转写等待期间被改口 / 停 / 关开关就作废,不再起)。 */
  const delegate = async (task: string, heard: string, liveSeqAtCall?: number): Promise<void> => {
    const s = start!;
    const item = lastUserItem;
    const entry = item ? userRow(item) : null;
    // 普通委派拿不到转写可用任务原文。实时操控要等这一句落库，超时就不动。
    const reuse = entry ? await Promise.race([entry.row, new Promise<null>((r) => setTimeout(() => r(null), 3000))]) : null;
    await persist;
    if (closed) return;
    if (liveSeqAtCall !== undefined) {
      const ok = !interrupted || await interrupted;
      if (closed || !live || liveSeq !== liveSeqAtCall) return;
      if (!ok || !reuse || item !== lastUserItem || waitingForSpeech || (item && item === stoppedItem)) {
        // A prior provider job can outlive a failed correction. Never drop
        // the stop handle merely because the new transcript was lost.
        interrupted = stopLive();
        const stopped = await interrupted;
        if (closed || !live || liveSeq !== liveSeqAtCall + 1) return;
        stopUnconfirmed = !stopped;
        report(stopped ? 'The latest request was not confirmed. Ask the user to repeat it.' : 'The previous task may still be running. Ask the user to check the screen.', liveSeq, stopped ? undefined : lines().unconfirmed);
        return;
      }
      interrupted = undefined;
    }
    // 屏上那行来自旁路语音识别(qwen3-asr),会听错(10-02 实报:「贪吃蛇」落成「看知识」),而实时模型自己听对了。
    // 用它交来的原话改正那一行 —— 委派 run 的输入按这行从库里拼,不改正 Tangu 就照错字办事。打字那行本来就准,不动。
    const voiced = !!entry && !entry.typed;
    // 只差标点 / 空白不算听错(实测实时模型常把句末句号省掉),不改,省得把原话的标点抹掉。
    if (reuse && voiced && bare(heard) && bare(heard) !== bare(entry!.text) && deps().state.correctUserMessage) {
      try {
        if (await deps().state.correctUserMessage!({ id: reuse, sessionId: s.session_id, content: heard })) {
          entry!.text = heard;
          toClient({ type: 'transcript.corrected', message_id: reuse, text: heard });
        }
      } catch (e: any) { console.warn('[realtime] correct transcript failed:', e?.message || e); }
    }
    const profile = resolveProfile(s.run.app_id);
    if (!profile) throw new Error(`unknown app_id: ${s.run.app_id}`);
    const run: DelegatedRun = {
      sessionId: s.session_id, appId: profile.appId, modelId: s.run.model_id, task, userMessageId: reuse || undefined, agentConfig: s.run.agent_config || {},
      // 只进本 run 的模型上下文、不进聊天记录(agent_runs.input 里随 run 留一份):改正没成(没交原话 / 存储不支持)时,Tangu 也拿得到实时模型的理解。
      ...(voiced ? { ephemeralHint: `This request came from a voice call. The user's message above is a speech-recognition transcript and may contain mishearings. The voice assistant understood the request as: "${clip(task, 1000)}". If they differ, follow the voice assistant's understanding.` } : {}),
    };
    if (liveSeqAtCall !== undefined) return liveSeqAtCall === liveSeq && live ? delegateLive(run, liveSeqAtCall) : undefined;
    const runId = await host.startRun(run, caller);
    if (closed) return;
    const done = waitRun(runId);
    toClient({ type: 'tangu.run', status: 'started', run_id: runId, task });
    try {
      const result = (await done).trim() || '(no output)';
      toClient({ type: 'tangu.run', status: 'done', run_id: runId, task });
      // 结果常以 run 动手前那句「我先看看」开头(低思考档尤甚);不点明「已经办完」,实时模型会照着那句再说一遍「正在查看」(10-02 live 实测)。
      report(`Task complete. Tangu's final answer follows; tell the user now (any opening "let me check" line was said before the work, ignore it):\n${result}`, undefined, spokenResult(result));
    } catch (e: any) {
      toClient({ type: 'tangu.run', status: 'error', run_id: runId, task });
      report(`The task failed: ${e?.message || e}`, undefined, lines().failed(String(e?.message || e)));
    }
  };

  const waitRun = (runId: string): Promise<string> => {
    // 等它的结果:听事件,同时看库里的终态 —— run 可能在我们订阅之前就结束了(网关上 run 由 worker 建,id 回来才订阅得上;
    // 网关多实例时事件还可能落在别的实例),只听事件会一直等下去。
    // ponytail: 5 秒查一次库;要更快就给 stateStore 加终态通知。
    return new Promise<string>((resolve, rejectRun) => {
      let settled = false;
      const stop = (): void => { settled = true; off(); clearInterval(poll); unsubs.delete(stop); };
      const off = subscribe(runId, (ev) => {
        if (ev.type === 'done') { stop(); resolve(String(ev.payload?.content ?? '')); }
        else if (ev.type === 'error') { stop(); rejectRun(new Error(String(ev.payload?.message || ev.payload?.error || 'run failed'))); }
      });
      const look = async (): Promise<void> => {
        const run = await getRunForUser(runId, userId).catch(() => null);
        if (settled || !run) return;
        if (run.status === 'done') {
          let result = run.result;
          if (typeof result === 'string') try { result = JSON.parse(result); } catch { result = null; }
          stop(); resolve(String(result?.content ?? ''));
        } else if (run.status === 'failed' || run.status === 'aborted' || run.status === 'interrupted') { stop(); rejectRun(new Error(String(run.error || run.status))); }
      };
      const poll = setInterval(() => void look(), 5000);
      unsubs.add(stop);
      void look();
    });
  };

  // ---- 实时操控 ----
  /** 插件回传的一句进度:先给客户端;通话模型此刻没在说、用户没在说、离上一句够久,才让它念(不排队,过时的丢掉)。念的那句不落库。 */
  const progress = (seq: number, line: unknown): void => {
    // 做完 / 作废了的那件迟到的进度不要(liveRun 已清或换了号)
    if (closed || liveRun?.seq !== seq || seq !== liveSeq || typeof line !== 'string' || !line.trim()) return;
    const text = clip(line.trim(), 120);
    toClient({ type: 'tangu.live', state: 'progress', line: text });
    const now = Date.now();
    if (responding || userSpeaking || upstream?.readyState !== WebSocket.OPEN || now - lastProgressAt < progressGapMs()) return;
    lastProgressAt = now;
    toUpstream({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `[Tangu progress] (a status note from Tangu, not a request from the user) ${text}` }] } }, text);
    progressPending = true;
    requestResponse();
  };

  /** 停掉这通电话正在做的事(stop_tangu / 关开关)。之前那件的结果不再播报。 */
  const stopLive = async (): Promise<boolean> => {
    const cur = liveRun;
    const mine = ++liveSeq;
    liveRun = null;
    // 插件迟迟不答 = 没确认停(12-19 评审:没有期限会让停的结果和工具答复一直悬着)
    const ok = liveHost && liveOwner
      ? await Promise.race([liveHost.stop(liveOwner, userId, callId).catch(() => false), new Promise<boolean>((r) => setTimeout(() => r(false), STOP_CONFIRM_MS).unref?.())])
      : true;
    // 等的时候又起了新的一件:这次停的结果不再动界面(别把新那件的「在做」清掉)
    if (closed || liveSeq !== mine) return ok;
    stopUnconfirmed = !ok; // 没确认停:再喊一次「停」照样能停(喊停保险不只看 liveRun)
    // 确认停了才说停了;没确认的照实说(界面别写「已停止」)。
    if (ok && cur?.runId) toClient({ type: 'tangu.run', status: 'stopped', run_id: cur.runId });
    toClient({ type: 'tangu.live', state: ok ? 'stopped' : 'unconfirmed' });
    return ok;
  };

  /** 喊停保险(12-19 用户定,不靠模型):开着实时操控、有在做的事时,这一轮转写整句是停止词 → 直接停,停没停照实告诉模型。 */
  let wordStop: { at: number; done: Promise<boolean> } | null = null;
  // Revoke the old provider task before ASR or a second model call. Silence,
  // timeouts and failed transcription never resume that task.
  const interruptLive = (): void => {
    if (!live || !liveHost) return;
    waitingForSpeech = true;
    if (liveRun) interrupted = stopLive();
  };
  const interruptFromMic = (): void => {
    if (!live || !liveHost) return;
    requireSpeechStart = true;
    startedItem = undefined;
    interruptLive();
  };
  const stopByWords = (): void => {
    const done = interrupted && !liveRun && !stopUnconfirmed ? interrupted : stopLive();
    interrupted = done;
    const mine = liveSeq; // stopLive 同步就占了号
    wordStop = { at: Date.now(), done };
    void done.then((ok) => {
      if (closed || !live || liveSeq !== mine) return; // 等的时候关了开关 / 起了新的一件:这条不再说
      const note = ok
        ? 'The user said stop, so Tangu stopped the task on the computer. If you answer, say it has stopped.'
        : 'The user said stop, but Tangu could not confirm the task stopped. Tell the user to check the screen.';
      toUpstream({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `[Tangu status] (sent by Tangu, not said by the user) ${note}` }] } }, ok ? undefined : lines().unconfirmed);
      // 停了:模型对「停下」那句本来就会答,不另要一轮(免得说两遍);没确认停:一定要它说出来
      if (!ok) requestResponse();
    });
  };

  /** 开着实时操控时的委派:交给插件(它先确认停掉这通电话在做的旧事,再起新的)。run 落在这通电话的会话里。 */
  const delegateLive = async (run: DelegatedRun, seq: number): Promise<void> => {
    lastProgressAt = Date.now(); // 「我来」刚说过
    const sink: LiveControlSink = { progress: (line) => progress(seq, line), hangUp: () => end(LIVE_HANG_UP) };
    let runId: string;
    try {
      if (!liveOwner) throw new Error('Live control is not available');
      runId = await liveHost!.start({ ...run, callId, owner: liveOwner, ...(start?.locale === 'zh' || start?.locale === 'en' ? { locale: start.locale } : {}) }, caller, sink);
    } catch (e: any) {
      if (closed || seq !== liveSeq) return;
      liveRun = null;
      toClient({ type: 'tangu.run', status: 'error', task: run.task, error: e?.message || String(e) });
      toClient({ type: 'tangu.live', state: 'failed' });
      report(`The task could not be started: ${e?.message || e}`, seq, lines().notStarted(String(e?.message || e)));
      return;
    }
    if (closed || seq !== liveSeq) return; // 起的时候被改口 / 停掉了:插件已经处理,不再播报
    liveRun = { seq, runId };
    const done = waitRun(runId);
    toClient({ type: 'tangu.run', status: 'started', run_id: runId, task: run.task });
    toClient({ type: 'tangu.live', state: 'acting', run_id: runId });
    let result: string;
    try { result = (await done).trim() || '(no output)'; } catch (e: any) {
      if (closed || seq !== liveSeq) return;
      liveRun = null;
      toClient({ type: 'tangu.run', status: 'error', run_id: runId, task: run.task });
      toClient({ type: 'tangu.live', state: 'failed', run_id: runId });
      report(`The task failed: ${e?.message || e}`, seq, lines().failed(String(e?.message || e)));
      return;
    }
    if (closed || seq !== liveSeq) return;
    liveRun = null;
    toClient({ type: 'tangu.run', status: 'done', run_id: runId, task: run.task });
    toClient({ type: 'tangu.live', state: 'done', run_id: runId });
    report(`Task complete. Tangu's final answer follows; tell the user now (any opening "let me check" line was said before the work, ignore it):\n${result}`, seq, spokenResult(result));
  };

  /** 当前能不能开、谁答的:读不到 = unavailable。 */
  const availability = async (): Promise<{ availability: LiveControlAvailability; owner: string | null }> => {
    const r = liveHost ? await liveHost.availability(userId).catch(() => ({ availability: 'unavailable' as const, owner: null })) : { availability: 'unavailable' as const, owner: null };
    lastAvailability = r.availability;
    return r;
  };
  /** 按开关现在的样子给上游换一份系统提示和工具;建指令期间开关又变了就不发(之后那次会发自己的)。 */
  const pushLiveSession = async (want: boolean): Promise<void> => {
    if (!start || upstream?.readyState !== WebSocket.OPEN) return;
    const instructions = await buildVoiceInstructions(start.session_id, agentSlugOf(start), userId, want, family);
    if (closed || live !== want || upstream?.readyState !== WebSocket.OPEN) return;
    toUpstream({ type: 'session.update', session: { instructions, tools: want ? [ASK_TANGU_LIVE, STOP_TANGU] : [ASK_TANGU] } });
  };
  /** 关掉实时操控:立刻生效(不等问提供者),停掉在做的事(没确认停住就告诉模型)。 */
  const liveOff = (): void => {
    if (!live) return;
    live = false;
    waitingForSpeech = true;
    interrupted = stopLive();
    void interrupted.then((ok) => { if (!ok) report('Tangu could not confirm the task on the computer stopped. Tell the user to check the screen.', undefined, lines().unconfirmed); });
    void pushLiveSession(false).catch((e) => console.warn('[realtime] live control update failed:', e?.message || e));
  };

  /** 通话中开 / 关实时操控(Mini 里的开关)。开要此刻能接活;最后一次拨动为准。 */
  const setLive = async (on: boolean): Promise<void> => {
    const mine = ++switchSeq;
    if (!on) { liveOff(); toClient({ type: 'live.state', on: false, availability: lastAvailability }); return; }
    const { availability: a, owner } = await availability();
    if (closed || mine !== switchSeq) return;
    if (a !== 'ready' || !liveHost || !owner) { toClient({ type: 'live.state', on: live, availability: a }); return; }
    const changed = !live || liveOwner !== owner;
    live = true;
    liveEver = true;
    liveOwner = owner;
    toClient({ type: 'live.state', on: true, availability: a });
    if (changed) await pushLiveSession(true);
  };

  const onUpstream = (raw: WebSocket.RawData): void => {
    let m: any;
    try { m = JSON.parse(raw.toString()); } catch { return; }
    if (dialect) dialect.in(m).forEach(onUpstreamEvent);
    else onUpstreamEvent(m);
  };
  const onUpstreamEvent = (m: any): void => {
    const s = start!;
    switch (m.type) {
      case 'response.audio.delta':
        if (client.readyState === WebSocket.OPEN && typeof m.delta === 'string') client.send(Buffer.from(m.delta, 'base64'));
        return;
      case 'input_audio_buffer.speech_started':
        // 用户开口:模型还在生成就掐掉(客户端那边同时清空播放队列)。
        userSpeaking = true;
        startedItem = typeof m.item_id === 'string' && m.item_id && !seenStarts.has(m.item_id) && !userRows.has(m.item_id)
          ? m.item_id : undefined;
        if (startedItem) seenStarts.add(startedItem);
        interruptLive();
        if (responding) toUpstream({ type: 'response.cancel' });
        break;
      case 'input_audio_buffer.speech_stopped':
        userSpeaking = false;
        break;
      case 'response.created':
        responding = true;
        respondingForProgress = progressPending;
        progressPending = false;
        respondingTo = lastUserItem;
        responseId = m.response?.id;
        if (responseId && !responseItems.has(responseId)) responseItems.set(responseId, respondingTo);
        pendingReply = '';
        break;
      case 'response.done': {
        responding = false;
        if (m.response?.status === 'completed') answered = respondingTo;
        const out: any[] = m.response?.output || [];
        const calledTool = out.some((o) => o?.type === 'function_call');
        // 带工具调用的那轮只是「我去看看」:不落库 —— 落了就夹在本轮用户消息与代跑 run 之间,run 的输入会以 assistant 收尾。
        const text = pendingReply.trim();
        pendingReply = '';
        if (text && !calledTool && !skipNextReply && !respondingForProgress) {
          const agentSlug = typeof s.run.agent_config?.agentSlug === 'string' ? s.run.agent_config.agentSlug : undefined;
          save(() => deps().state.finalizeAssistantMessage({ messageId: uuidv4(), sessionId: s.session_id, modelId: s.model, content: text, reasoning: '', toolCalls: [], toolResults: [], agentSlug }));
          // 豆包:这轮是中继念的结果(模型没参与)→ 落库后重发整份 session,指令里的最近对话带上它,模型之后被问起才答得上
          // 不排进 persist:那条队列 delegate 也在等,重建指令慢了会拖住下一件事落库和起跑
          if (dialect && m.response?.spoken) void persist.then(() => pushLiveSession(live)).catch((e) => console.warn('[realtime] session refresh failed:', e?.message || e));
        }
        skipNextReply = false;
        respondingForProgress = false;
        // 模型只发了工具调用、没开口 → 补一轮让它说「我去处理」(那句同样不落库);以及排队等着的结果播报。
        // 豆包不用补:答了工具调用它自己接着说(同一轮);补了也要不到,只会让 skipNextReply 落到下一轮(可能是结果播报)上
        if (calledTool && !out.some((o) => o?.type === 'message') && !dialect) { wantResponse = true; skipNextReply = true; }
        if (wantResponse) { wantResponse = false; requestResponse(); }
        break;
      }
      case 'input_audio_buffer.committed':
        userSpeaking = false;
        if (typeof m.item_id === 'string' && !userRows.has(m.item_id)) {
          if (requireSpeechStart && startedItem !== m.item_id) {
            userRow(m.item_id);
            break;
          }
          startedItem = undefined;
          activity = voiceActivity(400);
          lastUserItem = m.item_id;
          userRow(m.item_id);
          commitSeq.set(m.item_id, liveSeq);
          waitingForSpeech = false;
        }
        break;
      case 'conversation.item.input_audio_transcription.completed': {
        const text = String(m.transcript || '').trim();
        const entry = typeof m.item_id === 'string' ? userRow(m.item_id) : null;
        if (!text) { entry?.done(null); break; }
        // 喊停保险:只在开着实时操控、这通电话有在做的事(或上次停没确认)时;整句才算(见 voiceStopWords)。关着开关时什么也不做。
        // 只认说这句时在做的那件:这句收音之后又起了新的 / 已经停过,就不算(迟到的转写、重复的最终稿都不会停到后来那件)。
        // 豆包:用户这句说完了,之后模型的工具调用是回应用户的(念进度那轮被插话打断时,别让「念进度」的标记挡住这句的 ask_tangu)
        if (dialect) respondingForProgress = false;
        const atCommit = typeof m.item_id === 'string' ? commitSeq.get(m.item_id) : undefined;
        if (typeof m.item_id === 'string') commitSeq.delete(m.item_id);
        if (live && liveHost && m.item_id === lastUserItem && atCommit !== undefined && isStopUtterance(text)) {
          stoppedItem = m.item_id;
          if (liveRun || stopUnconfirmed || interrupted) stopByWords();
        }
        const id = uuidv4();
        if (entry) entry.text = text;
        save(async () => {
          try { await deps().state.insertUserMessage({ id, sessionId: s.session_id, content: text, modelId: s.model, attachments: null }); entry?.done(id); }
          catch (e) { entry?.done(null); throw e; }
        });
        break;
      }
      case 'conversation.item.input_audio_transcription.failed':
        if (typeof m.item_id === 'string') { commitSeq.delete(m.item_id); userRow(m.item_id).done(null); }
        break;
      case 'response.audio_transcript.done':
        pendingReply += String(m.transcript || '');
        break;
      case 'response.function_call_arguments.done': {
        // Responses can finish after a stop, a correction, or switching live
        // control off. Never let an old call fall back to ordinary delegation.
        if (liveEver && (m.name === 'ask_tangu' || m.name === 'stop_tangu')) {
          const stale = (responseId && m.response_id && responseId !== m.response_id)
            || (m.response_id && responseItems.has(m.response_id) && responseItems.get(m.response_id) !== lastUserItem)
            || (responding && respondingTo && respondingTo !== lastUserItem)
            || (m.call_id && liveCalls.has(m.call_id));
          // Some duplex events have no response id. For an unbound action
          // require the provider's verbatim heard field to match this final.
          let unbound = false;
          if (dialect && lastUserItem && !m.response_id) {
            const text = userRows.get(lastUserItem)?.text;
            if (m.name === 'ask_tangu') {
              let heard = '';
              try { heard = String(JSON.parse(m.arguments || '{}').heard || ''); } catch { /* reject */ }
              unbound = !bare(text) || bare(heard) !== bare(text);
            } else unbound = !text || !isStopUtterance(text);
          }
          if (stale || unbound || waitingForSpeech || (m.name === 'ask_tangu' && !lastUserItem) || (m.name === 'ask_tangu' && lastUserItem && stoppedItem === lastUserItem)) {
            ignoreCall(m.call_id);
            break;
          }
          if (m.call_id) liveCalls.add(m.call_id);
        }
        // 只有开着实时操控时才给了这个工具;关着时模型凭空调来的照「没在做」答,什么也不停。
        // 关着时照旧不理(和以前一样);开着时交给提供者停(它知道这通电话在做什么,哪怕这边已当它结束)。
        if (m.name === 'stop_tangu' && live && liveHost) {
          // 喊停保险刚停过(这期间没起新的):照实答停没停,不再叫插件停第二次
          const ws = wordStop;
          const stoppingSeq = liveSeq;
          if (ws && !liveRun && !stopUnconfirmed && Date.now() - ws.at < 15_000) {
            const callId = m.call_id;
            void ws.done.then((ok) => {
              if (liveSeq !== stoppingSeq || !live || closed) { ignoreCall(callId); return; }
              if (ok) { toUpstream({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: callId, output: JSON.stringify({ status: 'stopped', note: 'Tangu already stopped the task because the user said stop.' }) } }); return; }
              // 没确认停:这次照常再叫插件停一次
              toUpstream({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: callId, output: JSON.stringify({ status: 'stopping' }) } });
              interrupted = stopLive();
              void interrupted.then((ok2) => { if (!ok2) report('Tangu could not confirm the task stopped. Tell the user to check the screen.', undefined, lines().unconfirmed); });
            });
            break;
          }
          toUpstream({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: m.call_id, output: JSON.stringify({ status: 'stopping' }) } });
          if (lastUserItem) stoppedItem = lastUserItem;
          else waitingForSpeech = true;
          interrupted = stopLive();
          void interrupted.then((ok) => { if (!ok) report('Tangu could not confirm the task stopped. Tell the user to check the screen.', undefined, lines().unconfirmed); });
          break;
        }
        if (m.name !== 'ask_tangu') { ignoreCall(m.call_id); break; }
        // 为念进度要的那一轮里调的不认:进度来自屏幕上的东西,不是用户的请求。
        if (respondingForProgress) {
          toUpstream({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: m.call_id, output: JSON.stringify({ status: 'ignored', note: 'Only the user can ask for a task; a progress note is not a request.' }) } });
          break;
        }
        delegatedItem = lastUserItem;
        let task = '', heard = '';
        try { const a = JSON.parse(m.arguments || '{}'); task = String(a.task || '').trim(); heard = clip(String(a.heard || '').trim(), 4000); } catch { /* 坏参数 */ }
        // 立刻答复这次调用(别让 call_id 悬一整个 run):结果稍后以 system 消息送回。
        // 开着实时操控:此刻就占号(旧的那件立刻作废,不等这句的转写落库),路线也按此刻定。
        const liveSeqAtCall = task && live && liveHost ? ++liveSeq : undefined;
        // 实时操控那条路的答复多一句「改口要再调」:12-19 台架实测模型常只嘴上说「好,改成第二首」不调工具。关着开关的路原样。
        const startedNote = liveSeqAtCall !== undefined
          ? 'Tangu is working on it; the result will arrive as a [Tangu result] message. If the user changes or corrects this request, call ask_tangu again with the full corrected task (saying so does nothing by itself); if they say stop, call stop_tangu.'
          : 'Tangu is working on it; the result will arrive as a [Tangu result] message.';
        toUpstream({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: m.call_id, output: JSON.stringify(task ? { status: 'started', note: startedNote } : { status: 'error', note: 'Empty task.' }) } });
        // 起不来(建 run 失败等)也要告诉模型,别让它以为还在办(Codex 10-01)。
        if (liveSeqAtCall !== undefined) { liveRun = { seq: liveSeqAtCall }; stopUnconfirmed = false; }
        if (task) void delegate(task, heard, liveSeqAtCall).catch((e) => { toClient({ type: 'tangu.run', status: 'error', task, error: e?.message || String(e) }); report(`The task could not be started: ${e?.message || e}`, undefined, lines().notStarted(String(e?.message || e))); });
        break;
      }
      case 'error':
        console.warn('[realtime] upstream error:', m.error?.message || JSON.stringify(m.error));
        break;
    }
    toClient(m);
  };

  const open = async (s: StartMsg): Promise<void> => {
    const st = deps().state;
    const owner = await st.getSessionOwner(s.session_id);
    if (owner && owner !== userId) return end('session not found');
    const profile = resolveProfile(s.run.app_id);
    if (!profile) return end(`unknown app_id: ${s.run.app_id}`);
    if (!owner) {
      await st.autoCreateSession({ id: s.session_id, userId, appId: profile.appId, title: s.title || 'Voice call', modelId: s.run.model_id });
      // 建会话是「已存在就不动」:两个账号同时拿同一个还不存在的 id 来拨,输的那个不复核就进了赢家的会话(读历史、写转写都只按会话 id)。Codex 10-10
      if ((await st.getSessionOwner(s.session_id)) !== userId) return end('session not found');
    }
    let ep: RealtimeEndpoint;
    try { ep = host.endpoint(s.model, caller); } catch (e: any) { return end(e?.message || String(e)); }
    // 实时操控:只有本机引擎认;带着开关拨进来的,此刻能接活才开。告诉客户端能不能开(没有这条消息 = 宿主不支持)。
    if (liveHost) {
      const { availability: a, owner } = await availability();
      if (closed) return;
      live = s.live_control === true && a === 'ready' && !!owner;
      liveOwner = live ? owner : null;
      liveEver = live;
      toClient({ type: 'live.state', on: live, availability: a });
    }
    await connect(s, ep);
  };

  // 百炼偶发服务端错误(10-02 实报 `<50002> InternalError.Algo.ModelServingError`)会直接关掉上游:通话不挂,换一条上游接着打。
  // 新上游的指令按库里最近的对话现拼,上下文接得上;断在一句还没答完(也没委派出去)的话上,把那句重新喂进去。
  // ponytail: 断在结果播报中途的那条 [Tangu result] 不重放;真有人报「办完了没念」再补。
  const connect = async (s: StartMsg, ep: RealtimeEndpoint, replay?: string): Promise<void> => {
    family = ep.dialect;
    const instructions = await buildVoiceInstructions(s.session_id, agentSlugOf(s), userId, live, family);
    if (closed) return;
    const up = new WebSocket(ep.url, { headers: ep.headers });
    upstream = up;
    // loopback:豆包没有 response.create,没话可念时由转换层直接答中继「这轮完了」(异步,像上游回的一样;换了上游的不算)
    dialect = ep.dialect === 'doubao'
      ? createDoubaoDialect({ model: ep.apiModel || '1.2.6.1', loopback: (frames) => { if (!closed && upstream === up) frames.forEach(onUpstreamEvent); } }) // 同步交:异步的话真上游的帧可能插到中间
      : null;
    up.on('open', () => {
      toUpstream({
        type: 'session.update',
        session: {
          modalities: ['text', 'audio'],
          voice: s.voice || (ep.dialect === 'doubao' ? DOUBAO_DEFAULT_VOICE : defaultRealtimeVoice(s.model)),
          instructions,
          input_audio_format: 'pcm',
          output_audio_format: 'pcm',
          input_audio_transcription: { model: 'qwen3-asr-flash-realtime' },
          turn_detection: { type: 'server_vad', threshold: 0.5, silence_duration_ms: 600 },
          tools: live ? [ASK_TANGU_LIVE, STOP_TANGU] : [ASK_TANGU],
        },
      });
      toClient({ type: 'ready' });
      // 实时操控的结果:攒着期间那件被改口 / 停掉了就不送
      const held = heldReports.splice(0).filter((h) => h.liveSeq === undefined || h.liveSeq === liveSeq);
      held.forEach((h) => toUpstream(h.item, h.spoken));
      if (replay) toUpstream({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: replay }] } });
      if (replay || held.length) requestResponse();
    });
    // 新上游在旧的 close 之后才建,旧的不会再来事件,不用区分新旧。
    up.on('message', onUpstream);
    // 握手被拒:Forsion 云端中转会在正文里给 { detail }(额度用尽 / 没登录 / 模型没开),带上它界面才说得清为什么打不通。
    up.on('unexpected-response', (q, r) => {
      let body = '';
      // 正文只等 3 秒:挂了这个监听,ws 就不再替我们中止握手,对端给了状态行却不收尾的话通话会一直停在「接通中」。
      const done = (): void => { clearTimeout(wait); q.destroy(); end(handshakeRefusal(r.statusCode || 0, body)); };
      const wait = setTimeout(done, 3000);
      r.on('data', (d) => { if (body.length < 4096) body += d; });
      r.on('end', done);
      r.on('error', done);
    });
    up.on('error', (e) => end(e.message));
    up.on('close', (code, reason) => {
      const why = reason.toString() || `upstream closed (${code})`;
      if (closed || reconnects >= MAX_RECONNECTS || !retryableUpstream(code, why)) return end(why);
      interruptLive();
      reconnects++;
      console.warn(`[realtime] upstream dropped (${why}); reconnecting ${reconnects}/${MAX_RECONNECTS}`);
      // 豆包:文字条目模型不读,重答不了(别让客户端掐掉半句等一个不会来的重答);还没念的话带到新连接上念
      const unanswered = !dialect && lastUserItem && lastUserItem !== answered && lastUserItem !== delegatedItem ? userRows.get(lastUserItem)?.text : undefined;
      for (const sp of dialect?.drain() ?? []) heldReports.push({ item: { type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: sp }] } }, spoken: sp });
      responding = false; wantResponse = false; pendingReply = ''; skipNextReply = false; respondingTo = null;
      toClient({ type: 'reconnecting', replay: !!unanswered }); // replay = 那句会重答,客户端把半句音频掐掉;否则让已生成完的回答放完
      void connect(s, ep, unanswered).catch((e) => end(e?.message || String(e)));
    });
  };

  // 客户端这一段可能走公网、过反代(手机 → 网关):只听不说的那一阵两头都没有帧,反代的读超时(约 60s)会把通话掐掉;
  // 对端断网、连关闭帧都发不出来时,这边也得自己发现 —— 上游按通话时长计费,没人听的电话不能一直挂着。
  let alive = true;
  const ping = setInterval(() => {
    if (!alive) return end('client timed out');
    alive = false;
    try { client.ping(); } catch { /* 正在关 */ }
  }, CLIENT_PING_MS);
  unsubs.add(() => clearInterval(ping));
  client.on('pong', () => { alive = true; });

  client.on('message', (data, isBinary) => {
    if (isBinary) {
      const buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as Buffer);
      if (live && liveHost && buf.length >= 2) {
        const pcm = buf.byteOffset % 2 ? Uint8Array.from(buf) : buf;
        if (activity(new Int16Array(pcm.buffer, pcm.byteOffset, pcm.byteLength >> 1))) interruptFromMic();
      }
      if (upstream?.readyState === WebSocket.OPEN) {
        toUpstream({ type: 'input_audio_buffer.append', audio: buf.toString('base64') });
      }
      return;
    }
    if (start) {
      // 通话中换档(Mini 里选 Effort):之后委派的 run 按新参数跑;app_id 随通话定死,不换 profile。
      let m: any;
      try { m = JSON.parse(data.toString()); } catch { return; }
      if (m?.type === 'run' && validRun(m.run)) start.run = { ...m.run, app_id: start.run.app_id };
      else if (m?.type === 'live' && typeof m.on === 'boolean') void setLive(m.on).catch((e) => console.warn('[realtime] live control switch failed:', e?.message || e));
      else if (m?.type === 'live.interrupt') interruptFromMic();
      else if (m?.type === 'live.check' && liveHost) {
        const mine = switchSeq;
        void availability().then(({ availability: a, owner }) => {
          if (closed || mine !== switchSeq) return;
          // 开着却接不了活了(桌面助手关了 / 插件停了 / 换了提供者):没有在做的事就当关,告诉界面
          if (live && !liveRun && (a !== 'ready' || owner !== liveOwner)) { live = false; void pushLiveSession(false).catch(() => {}); }
          toClient({ type: 'live.state', on: live, availability: a });
        });
      }
      else if (m?.type === 'text' && typeof m.text === 'string' && m.text.trim() && upstream?.readyState === WebSocket.OPEN) sendText(clip(m.text.trim(), 4000));
      return;
    }
    start = parseStart(data.toString());
    if (!start) return end('bad start message');
    void open(start).catch((e) => end(e?.message || String(e)));
  });
  client.on('close', () => end('client closed'));
  client.on('error', () => end('client error'));
}
