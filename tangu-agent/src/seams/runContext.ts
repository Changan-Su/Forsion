/**
 * 每个 run 的执行上下文(当前用户 + runId)—— 多租户 / thin-worker 的接缝。
 *
 * 背景:run loop 与 HTTP 连接解耦、后台异步跑,只从 DB/状态拿到 run.user_id;而 LLM 接缝
 * (resolveModelAndKey/buildProviderPayload/streamProviderCompletion)签名里没有 userId。
 * 分离式云 worker 一个进程服务多用户,brain-api 调用必须按**当前 run 的用户**鉴权/计费;
 * thin worker 还要按 **当前 runId** 取该 run 的 per-dispatch token(见 HttpStateStore / httpBrain)。
 *
 * 用 AsyncLocalStorage 在 runLoop 顶部把 {userId, runId, clientTag} 注入本 run 的整个异步子树。
 * 对 microserver/standalone **无害**:它们的 brain/state 不读此上下文(固定身份、本地库)。
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { RunAmadeusVault } from '../core/amadeusVault.js';
import type { CloudAccountBrain } from './cloudBrain.js';

type RunBinding = ReturnType<NonNullable<CloudAccountBrain['runBinding']>>;

interface RunCtx {
  userId: string;
  cloudBinding?: RunBinding;
  runId?: string;
  /** 发起本 run 的客户端面标识(desktop/web/mobile + 版本),供所有派生 LLM 调用统一记账。 */
  clientTag?: string;
  /** 本 run 激活的 Normal Agent slug —— 记忆/日志据此落到 ~/.tangu/agents/<slug>/(缺省 = 默认 agent)。
   *  注意这是「记忆作用域」slug:shareDefaultMemory 的 agent 会是 DEFAULT,不能直接拿来当展示身份。 */
  agentSlug?: string;
  /** 本 run 实际激活的 agent slug(展示身份用,不受 shareDefaultMemory 折叠成 DEFAULT 影响)。 */
  displayAgentSlug?: string;
  /** 本 run 的工作目录(host 模式;项目级技能 <cwd>/.forsion/skills 据此扫描)。 */
  cwd?: string;
  /** Bound by runLoop from the already loaded run row, never from a provider payload. */
  sessionId?: string;
  remote?: boolean;
  /** 本 run 是分身(11-09,services/accessDomain.ts):agentLoop 在读任何上下文之前解析好放进来;子代理(in-process)沿用。 */
  standIn?: StandInDomain;
  amadeusVault?: RunAmadeusVault;
}

/**
 * 分身的权限域(agents/standIn.ts 解析,services/accessDomain.ts 判):放在这里是为了让工具层同步读得到、又不让 seam 依赖业务模块。
 * library / roots 都是绝对路径;只读的那几份本体 Library 文件按文件给,不给目录。
 */
export interface StandInDomain {
  slug: string;
  bodySlug: string;
  /** 通道 kind(通道 run 才有);channelOwner = 注册这个通道的插件 id(内置通道 null)—— 分身只给它的插件工具。 */
  channel?: string;
  channelOwner?: string | null;
  /** human/AGENT.md 给不给(本体那边的开关,缺省不给)。 */
  agentMd: boolean;
  /** 本体勾给分身看的 Library 文件(绝对路径)。 */
  library: string[];
  /** 读写根:分身自己的文件夹 + 这次会话的工作目录(通道配置的工作区)。 */
  roots: string[];
  /** Only on a run of a workspace task, or on the chat turn that may start one (workspace/runs.ts). */
  workspace?: import('../workspace/runs.js').WorkspaceDomain;
}

const als = new AsyncLocalStorage<RunCtx>();
const requestOrigin = new AsyncLocalStorage<boolean>();
// ⚠️ 模块加载时就启用(Node < 24 的 ALS 基于 async_hooks,首次 run/enterWith 才装钩子):懒启用时,钩子装上之前
// 建好的 promise 不受追踪,续延跑在进程级兜底资源(eid 0)上 —— 第一个 run 的 enterRunContext 就把它的
// {userId, runId, clientTag} 写进了兜底资源,之后顶层代码与开机就起的长跑循环(渠道轮询、TUI)都会读到它,
// createRun 再把 clientTag 盖进它们起的 run。必须传非 undefined 的 store:run(undefined) 与当前 store 相同会直接
// 返回、不装钩子。Node 24+(AsyncContextFrame)不走这条路,这一行无害。复现:test/runContextClientTagLeak.test.ts。
als.run({ userId: '' }, () => {});

/**
 * 在当前 run 的异步子树建立上下文(runLoop 顶部调用一次;slug 解析出来后可再调一次覆盖)。
 * 用 enterWith 而非 run:改写当前同步帧之后整个异步子树的 store,故 system prompt 的 getMemory
 * 与每个 executeTool 都能读到 agentSlug。
 */
export function enterRunContext(
  userId: string,
  runId?: string,
  agentSlug?: string,
  displayAgentSlug?: string,
  clientTag?: string,
): void {
  const prev = als.getStore();
  const sameRun = !!runId && runId === prev?.runId && userId === prev?.userId;
  als.enterWith({
    userId,
    runId,
    agentSlug,
    displayAgentSlug: displayAgentSlug ?? agentSlug,
    ...(sameRun ? { cloudBinding: prev?.cloudBinding, sessionId: prev?.sessionId, remote: prev?.remote, standIn: prev?.standIn, amadeusVault: prev?.amadeusVault } : {}),
    // 同一 run 解析 agentSlug 时会再次 enter；未显式覆盖就保留已解析出的客户端标签。
    // 只在同一个 run 内沿用(runId 相同,或不指定 runId 的作用域细化如 Historian):排队接力的下一个 run 是在
    // 上一个 run 的收尾上下文里起的,不能继承它的标签(外部引擎 loop 之后不再设 client,会一直带着)。
    clientTag: clientTag ?? (runId === undefined || runId === prev?.runId ? prev?.clientTag : undefined),
  });
}

export function setRunAmadeusVault(amadeusVault: RunAmadeusVault): void {
  const run = als.getStore();
  if (run?.runId === amadeusVault.generation) als.enterWith({ ...run, amadeusVault });
}

export function withoutRunContext<T>(fn: () => T): T {
  return als.exit(fn);
}

export function currentRunAmadeusVault(): RunAmadeusVault | undefined {
  return als.getStore()?.amadeusVault;
}

export function bindRunCloudAccount(binding: string | RunBinding | undefined): void {
  const run = als.getStore();
  if (run && run.cloudBinding === undefined) run.cloudBinding = typeof binding === 'string' ? { credential: binding } : binding;
}

export function runCloudAccount(): string | undefined { return als.getStore()?.cloudBinding?.credential; }
export function runCloudOwner(): string | undefined { return als.getStore()?.cloudBinding?.account ?? runCloudAccount(); }

export function matchesRunModelAccount(now: RunBinding): boolean {
  const bound = als.getStore()?.cloudBinding;
  return !bound || bound.credential === now.credential ||
    (bound.modelScope !== undefined && bound.modelScope === now.modelScope && bound.account === now.account);
}

/** 当前 run 的 userId(不在 run 上下文内时 undefined)。 */
export function currentRunUserId(): string | undefined {
  return als.getStore()?.userId;
}

/** 当前 run 的 runId(thin worker 据此取该 run 的 per-dispatch token)。 */
export function currentRunId(): string | undefined {
  return als.getStore()?.runId;
}

/** 把 run.input.client 并入当前异步上下文；传 undefined 会清掉父上下文，防派生 run 串标。 */
export function setRunClientTag(clientTag?: string): void {
  const s = als.getStore();
  if (s) als.enterWith({ ...s, clientTag });
}

/**
 * 在一个**有界**作用域里换客户端标签(als.run,不用 enterWith —— 不会漏回调用方剩下的同步代码)。
 * 给「挂在用户 run 收尾上的后台活」用:记忆补记 / 会话摘要在对话 run 的上下文里被拉起,不换标签就会继承 `desktop/…`
 * 进 AI 额度(12-04 方案:它们走 `muse/` 进后台额度)。作用域里的 buildProviderPayload / logApiUsage 都经接缝咽喉继承这个标签。
 */
export function runWithClientTag<T>(clientTag: string, fn: () => T): T {
  const s = als.getStore();
  return als.run({ ...(s ?? { userId: '' }), clientTag }, fn);
}

/** 当前 run 的客户端面标识；后台定时任务等无设备来源时为 undefined。 */
export function currentRunClientTag(): string | undefined {
  return als.getStore()?.clientTag;
}

/** 把本 run 的 cwd 并入上下文(agentLoop 解析出 cwd 后调;merge 不覆盖已有 userId/agentSlug 等)。 */
export function setRunCwd(cwd?: string): void {
  const s = als.getStore();
  if (s) als.enterWith({ ...s, cwd });
}

/** 在 fn 里临时带上一个 cwd(run 外的只读目录,如 GET /agent/skills?sessionId= 要列那个项目的技能)。
 *  用 als.run 不用 enterWith:请求里没有 store 时 enterWith 静默不生效,而且结束后自动恢复、不留在请求的上下文里。 */
export function runWithRunCwd<T>(cwd: string, fn: () => Promise<T>): Promise<T> {
  const cur = als.getStore();
  return als.run({ ...(cur ?? { userId: '' }), cwd }, fn);
}

/** 当前 run 的 cwd(项目级技能扫描用;非 host / 不在 run 内 → undefined)。 */
export function currentRunCwd(): string | undefined {
  return als.getStore()?.cwd;
}

/** Trusted runLoop only: attach identity from its loaded row and normalized origin. */
export function setRunSessionContext(sessionId: string, remote: boolean): void {
  const s = als.getStore();
  if (s?.runId && s.userId) als.enterWith({ ...s, sessionId, remote });
}

export function currentRunSessionId(): string | undefined {
  return als.getStore()?.sessionId;
}

export function currentRunIsRemote(): boolean {
  return als.getStore()?.remote === true;
}

/** HTTP-only origin, separate from run identity so inline/background calls carry no fake session. */
export function runWithRemoteRequest<T>(remote: boolean, fn: () => T): T {
  return requestOrigin.run(remote, fn);
}

export function currentRequestIsRemote(): boolean {
  return requestOrigin.getStore() === true;
}

/** agentLoop 解析出分身之后调一次(读任何上下文之前);同一 run 再 enterRunContext 也留着(见上 sameRun)。 */
export function setRunStandIn(standIn: StandInDomain | undefined): void {
  const s = als.getStore();
  if (s) als.enterWith({ ...s, standIn });
}

/** 当前 run 的分身权限域(不是分身 / 不在 run 内 → undefined)。工具优先读 ctx.standIn(排队重放的调用不一定在 run 的异步子树里)。 */
export function currentStandIn(): StandInDomain | undefined {
  return als.getStore()?.standIn;
}

/** 当前 run 激活的 agent slug(本地记忆层据此选 agent 文件夹;不在 run 上下文内时 undefined)。 */
export function currentAgentSlug(): string | undefined {
  return als.getStore()?.agentSlug;
}

/** 当前 run 的展示身份 slug(写进消息 agent_slug,供客户端还原头像/昵称;缺省回退记忆作用域 slug)。 */
export function currentDisplayAgentSlug(): string | undefined {
  const s = als.getStore();
  return s?.displayAgentSlug ?? s?.agentSlug;
}

/**
 * 在子作用域内临时把 agentSlug 改成另一个(子代理:让被委派的具名 agent 的 remember/log_event
 * 落到它自己的文件夹),fn 结束后**自动恢复**父作用域。用 als.run(非 enterWith)故不污染父 run。
 *
 * displayAgentSlug 可单独给:记忆作用域与身份作用域不是一回事——shareDefaultMemory 的 agent
 * memSlug=DEFAULT,但技能/展示身份(listLocalSkills 按 displayAgentSlug 叠 agents/<slug>/skills)
 * 仍应是它自己。缺省 = 与 agentSlug 相同(既有调用方语义不变)。
 */
export function runWithAgentSlug<T>(agentSlug: string, fn: () => Promise<T>, displayAgentSlug?: string): Promise<T> {
  const cur = als.getStore();
  return als.run({
    ...(cur ?? { userId: '' }),
    agentSlug,
    displayAgentSlug: displayAgentSlug ?? agentSlug,
  }, fn);
}

/** Trusted background/HTTP entry: bind a fresh owner and Agent, never inherit another run's token. */
export function runWithUserAgentScope<T>(userId: string, agentSlug: string, fn: () => Promise<T>): Promise<T> {
  return als.run({ userId, agentSlug, displayAgentSlug: agentSlug }, fn);
}
