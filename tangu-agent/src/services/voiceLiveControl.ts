/**
 * 语音通话「实时操控」(Live control)的引擎侧接缝:通话里交给 Tangu 的事,由一个能操作这台电脑的插件(电脑操作插件的
 * Freefall 拓展)接手起 run。插件那边有它自己的风险闸、审批档、原生浮条;引擎只做三件事:
 *   1. 登记唯一一个提供者(插件经 ctx.sdk.voice.provideLiveControl 登记,停用即注销);
 *   2. 给每次委派铸一张一次性的「通话任务凭证」:插件拿它调 runs.start({ voiceGrant }),run 落在这通电话的会话里
 *      (审批卡、同意卡出在这次通话的会话里),而不是插件自己的任务会话 —— 凭证只由本模块铸、只在引擎进程内传,
 *      插件伪造不了,也拿不到别的会话;
 *   3. 把 realtimeVoice 的委派 / 停止 / 挂断转给提供者。
 * 只有本机引擎有这条路(realtimeVoice 的 localHost);手机 / 网页经服务端网关的通话没有它,开关在那边被忽略。
 */
import { randomUUID } from 'node:crypto';

/** 此刻能不能接活:ready = 能;companion-off = 插件在、但它的原生部分没开(要用户自己去开);unavailable = 没有提供者 / 插件没启用。 */
export type LiveControlAvailability = 'ready' | 'companion-off' | 'unavailable';

/** 插件往通话回传的两样东西。 */
export interface LiveControlSink {
  /** 一句很短的进度(用户的语言),通话模型可能念出来;太密的会被丢掉。 */
  progress(line: string): void;
  /** 用户在插件的原生界面上点了挂断:整通电话结束。 */
  hangUp(): void;
}

/** 交给提供者的一件事。 */
export interface LiveControlTask {
  userId: string;
  /** 这通电话的 id:stop / callEnded 按它找这通电话的任务。 */
  callId: string;
  /** 通话的会话。 */
  sessionId: string;
  /** 通话模型交来的完整任务(用户的语言)。 */
  task: string;
  /** 一次性凭证:原样传给 runs.start({ voiceGrant }),run 就落在这通电话的会话里。60 秒内、建出 run 前有效。 */
  grant: string;
  locale?: 'zh' | 'en';
}

export interface LiveControlProvider {
  /** 此刻能不能接活。抛错 / 返回别的值 = 不能(不当 ready)。 */
  availability(userId: string): Promise<LiveControlAvailability>;
  /** 起这件事(这通电话已有一件在做时,先确认停掉旧的再起新的)。run 建出来后带 runId 返回。 */
  start(task: LiveControlTask, sink: LiveControlSink): Promise<{ runId: string }>;
  /** 停掉这通电话正在做的事。true = 确认停了(或本来就没有)。 */
  stop(userId: string, callId: string): Promise<boolean>;
  /** 这通电话结束了(挂断、断线、关窗):停掉它的事、收起原生界面。 */
  callEnded(userId: string, callId: string): void;
}

let current: { owner: string; provider: LiveControlProvider; alive: () => boolean } | null = null;

/** 插件登记提供者(bootstrap 按发现目录给 owner,不信插件自报)。已有别人登记 = 抛错;返回注销函数。 */
export function provideLiveControl(owner: string, provider: LiveControlProvider, alive: () => boolean): () => void {
  if (!provider || typeof provider.availability !== 'function' || typeof provider.start !== 'function'
    || typeof provider.stop !== 'function' || typeof provider.callEnded !== 'function') throw new Error('Invalid live control provider');
  if (current && current.owner !== owner && current.alive()) throw new Error(`Live control is already provided by ${current.owner}`);
  const entry = { owner, provider, alive };
  current = entry;
  return () => { if (current === entry) current = null; };
}

const live = () => (current && current.alive() ? current : null);
/** 登记着的提供者属于哪个插件(没有 / 已停用 = null)。 */
export const liveControlOwner = (): string | null => live()?.owner ?? null;

/** 问提供者最多等多久:卡住的提供者不许拖住接通(默认关的通话也要问一次能不能开)。 */
const AVAILABILITY_MS = 2000;
/** 读不到 / 出错 / 超时 / 不认识的值 = unavailable(不当 ready)。owner = 答话的是哪个插件(开关钉住它,换了提供者就当关)。 */
export async function liveControlAvailability(userId: string): Promise<{ availability: LiveControlAvailability; owner: string | null }> {
  const c = live();
  if (!c) return { availability: 'unavailable', owner: null };
  let timer: NodeJS.Timeout | undefined;
  try {
    const a = await Promise.race([c.provider.availability(userId), new Promise<'unavailable'>((r) => { timer = setTimeout(() => r('unavailable'), AVAILABILITY_MS); })]);
    return { availability: a === 'ready' || a === 'companion-off' ? a : 'unavailable', owner: c.owner };
  } catch { return { availability: 'unavailable', owner: c.owner }; } finally { clearTimeout(timer); }
}

// ---- 通话任务凭证 ----
export interface LiveGrant {
  owner: string;
  userId: string;
  sessionId: string;
  /** 这通电话:挂断 / 停 / 关开关时它名下的凭证一并作废。 */
  callId: string;
  appId: string;
  /** 会话此刻的模型(插件没指定模型时用)。 */
  modelId: string;
  /** 本轮用户消息:委派那句话在库里的行(复用,不另写一条)。 */
  message: string;
  userMessageId?: string;
  ephemeralHint?: string;
  /** 这通电话的委派参数(会话的 agent_config + Effort 等),原样进 run 的 input,不写回会话。 */
  agentConfig: Record<string, unknown>;
  expires: number;
}
const GRANT_MS = 60_000;
const grants = new Map<string, LiveGrant>();

function sweep(now: number): void {
  for (const [k, g] of grants) if (g.expires <= now) grants.delete(k);
}

export function mintLiveGrant(g: Omit<LiveGrant, 'expires'>, now = Date.now()): string {
  sweep(now);
  const token = randomUUID();
  grants.set(token, { ...g, expires: now + GRANT_MS });
  return token;
}

/** 查凭证(不消耗):只认铸给这个插件、这个用户、没过期的。 */
export function peekLiveGrant(token: unknown, owner: string, userId: string, now = Date.now()): LiveGrant | null {
  if (typeof token !== 'string') return null;
  const g = grants.get(token);
  if (!g) return null;
  if (g.expires <= now) { grants.delete(token); return null; }
  return g.owner === owner && g.userId === userId ? g : null;
}

/** 取走凭证(原子:查到即删,同一张凭证只能建一个 run;过期 / 不是给这个插件 / 这个用户的 = null)。建 run 前在会话锁里调。 */
export function takeLiveGrant(token: unknown, owner: string, userId: string, now = Date.now()): LiveGrant | null {
  const g = peekLiveGrant(token, owner, userId, now);
  if (g) grants.delete(token as string);
  return g;
}
/** 凭证建出的 run:startLiveControl 据此核对提供者交回的 run id(不认一个不是用这张凭证建的 run)。 */
const usedBy = new Map<string, string>();
export function markLiveGrantUsed(token: string, runId: string): void { usedBy.set(token, runId); }
/** 这通电话名下还没用掉的凭证全部作废(挂断 / 停 / 关开关:在途的 runs.start 建不出 run)。 */
export function revokeLiveGrants(callId: string): void {
  for (const [k, g] of grants) if (g.callId === callId) grants.delete(k);
}

/** realtimeVoice 用:铸凭证并交给提供者(只交给 owner 那个插件:开关打开时是谁就是谁)。返回的 run 必须是用这张凭证建的。 */
export async function startLiveControl(t: Omit<LiveControlTask, 'grant'> & { owner: string; grant: Omit<LiveGrant, 'expires' | 'owner' | 'userId' | 'sessionId' | 'callId'> }, sink: LiveControlSink): Promise<{ runId: string }> {
  const c = live();
  if (!c || c.owner !== t.owner) throw new Error('Live control is not available');
  const token = mintLiveGrant({ ...t.grant, owner: c.owner, userId: t.userId, sessionId: t.sessionId, callId: t.callId });
  try {
    const r = await c.provider.start({ userId: t.userId, callId: t.callId, sessionId: t.sessionId, task: t.task, grant: token, ...(t.locale ? { locale: t.locale } : {}) }, sink);
    if (!r || typeof r.runId !== 'string' || !r.runId || usedBy.get(token) !== r.runId) throw new Error('Live control did not start the task with its grant');
    return { runId: r.runId };
  } finally { grants.delete(token); usedBy.delete(token); }
}

/** 停 owner 那个提供者名下这通电话的事。true = 确认停了。换了提供者(原来那个停用了:引擎已停掉它的通话任务)= true。 */
export async function stopLiveControl(owner: string, userId: string, callId: string): Promise<boolean> {
  revokeLiveGrants(callId);
  const c = live();
  if (!c || c.owner !== owner) return true;
  try { return (await c.provider.stop(userId, callId)) === true; } catch { return false; }
}

export function endLiveControlCall(owner: string, userId: string, callId: string): void {
  revokeLiveGrants(callId);
  const c = live();
  if (!c || c.owner !== owner) return;
  try { c.provider.callEnded(userId, callId); } catch { /* 插件出错不拖累挂断 */ }
}

/** 测试用。 */
export function resetLiveControlForTest(): void { current = null; grants.clear(); usedBy.clear(); }
