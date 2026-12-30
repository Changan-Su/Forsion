/**
 * agent_runs / agent_steps / agent_run_events 的存取层。
 *
 * 自 thin-worker 改造起,这些函数是 **`deps().state` 的薄封装**(SQL 收敛进 SqlStateStore):
 * 持库进程 = SqlStateStore(直连),thin worker = HttpStateStore(走 server)。调用点 import 路径不变。
 */
import { deps } from '../seams/runtime.js';
import { currentRunClientTag } from '../seams/runContext.js';
import type { AgentEvent } from './eventBus.js';
import type { ActiveRunRow, FinalizeMessageInput, PendingRunRow, StepInput, StepRow } from '../seams/stateStore.js';
import { isRecoveryHost } from './runProgress.js';
import { currentCloudAccount } from './cloudAccount.js';

export interface AgentRun {
  id: string;
  session_id: string;
  user_id: string;
  app_id: string;
  status: string;
  current_step: number;
  model_id: string | null;
  sandbox_id: string | null;
  assistant_message_id: string | null;
  input: any;
  result: any;
  error: string | null;
  tokens_total: number;
}

export const createRun = (run: {
  id: string;
  sessionId: string;
  userId: string;
  appId: string;
  modelId: string;
  assistantMessageId: string;
  input: any;
}): Promise<void> => {
  const clientTag = currentRunClientTag();
  const plain = !!run.input && typeof run.input === 'object' && !Array.isArray(run.input);
  let input = clientTag && plain && run.input.client == null
    ? { ...run.input, client: clientTag }
    : run.input;
  // 会做启动恢复的本机引擎建的 run 盖戳(中断任务续跑方案 B,门控第 8 条):被停下后只有带戳的才会被自动续。
  // TUI(与桌面共用 state.db、不做恢复)建的 run 不带。所有引擎内的建 run 都经这里;POST 请求体伸不进 input。
  if (plain && isRecoveryHost() && input.hostRecovery == null) input = { ...input, hostRecovery: true };
  // 当时登录的云端账号(评审 #3 / D2):换了账号之后,旧账号被停下的不续、排队中的不跑。认不出是谁(null)就不记;续跑 run 照抄旧 run 的。
  const account = currentCloudAccount();
  if (plain && typeof account === 'string' && input.cloudAccount === undefined) input = { ...input, cloudAccount: account };
  return deps().state.createRun(input === run.input ? run : { ...run, input });
};

export const getRun = (id: string): Promise<AgentRun | null> => deps().state.getRun(id);

/** ownership 校验版：只返回属于该用户的 run。 */
export const getRunForUser = (id: string, userId: string): Promise<AgentRun | null> =>
  deps().state.getRunForUser(id, userId);

// ── run 终态收敛点:全部引擎调用方(agentLoop/groupChat)都经此写终态,单点发 run.done 活动行。
// 供 event_seen 盯「某 agent 的 run 结束」;automation run 带 o=triggerKey(评估侧防自激)。
// muse 周期跳过(高频噪音);仅本地形态(活动日志=hostExec 专属)。监听器由 muse.ts 注册(kickMuse,避免 import 环)。
// interrupted(中断任务续跑方案 B)= 引擎被停下的那一刻收的尾,也是终态(之后可能另起一个续跑 run)。
const TERMINAL_STATUSES = new Set(['done', 'failed', 'aborted', 'interrupted']);
export const isTerminalStatus = (s: unknown): boolean => TERMINAL_STATUSES.has(String(s));
let runTerminalListener: (() => void) | null = null;
export function setRunTerminalListener(cb: (() => void) | null): void {
  runTerminalListener = cb;
}

async function emitRunTerminal(id: string, status: string): Promise<void> {
  if (!deps().profile.capabilities.hostExec) return;
  const run = await deps().state.getRun(id);
  if (!run) return;
  let input: any = run.input;
  if (typeof input === 'string') { try { input = JSON.parse(input); } catch { input = {}; } }
  const cfg = (input && typeof input === 'object' ? input.agentConfig : null) || {};
  // Muse 自己的周期不写 run.done 活动行(否则它盯 run.done 的规则会被自己唤醒),但**要**叫醒 supervisor:
  // 周期末的 Journal 行与待批执行后的续跑都靠这一下(2026-09-10 前这里直接 return,Muse 收尾无人知晓)。
  if (cfg.muse) { runTerminalListener?.(); return; }
  const { appendActivityLine } = await import('./userActivity.js');

  // 远程污点 run(远端起的 input.remote,或中途被染、已由 remoteTaint 落进 input.remoteTainted)的行带 remote=1:
  // agent 名是远端请求里给的串,Muse 活动尾部 / read_activity 缺省不给(P1 · M1A)。盯任务规则照旧看得到(只影响触发时刻)。
  const remote = !!(input && typeof input === 'object' && (input.remote || input.remoteTainted));
  await appendActivityLine('run.done', {
    agent: typeof cfg.agentSlug === 'string' ? cfg.agentSlug : undefined,
    s: String(run.session_id || '').slice(0, 6),
    status,
    o: typeof cfg.automationOrigin === 'string' ? cfg.automationOrigin : undefined,
    remote: remote ? 1 : undefined,
  });
  runTerminalListener?.();
}

export const updateRunStatus = async (
  id: string,
  status: string,
  extra?: { result?: any; error?: string; currentStep?: number; tokensTotal?: number },
): Promise<void> => {
  await deps().state.updateRunStatus(id, status, extra);
  if (TERMINAL_STATUSES.has(status)) {
    emitRunTerminal(id, status).catch(() => {}); // 尽力而为,绝不影响 run 收尾
  }
};

/** 终稿助手行 + run 记 done 同一事务(评审 #5)。存储没有 completeRun → 逐条写(先行后状态)。 */
export const completeRunWithMessage = async (m: FinalizeMessageInput, done: { runId: string; result: any; tokensTotal?: number }): Promise<void> => {
  const st = deps().state;
  if (typeof st.completeRun === 'function') {
    await st.completeRun(m, done);
    emitRunTerminal(done.runId, 'done').catch(() => {});
    return;
  }
  await st.finalizeAssistantMessage(m);
  await updateRunStatus(done.runId, 'done', { result: done.result, tokensTotal: done.tokensTotal });
};

export const appendStep = (step: StepInput): Promise<void> => deps().state.appendStep(step);

export const listEventsFrom = (runId: string, fromSeq: number): Promise<AgentEvent[]> =>
  deps().state.listEventsFrom(runId, fromSeq);

/** 列出某 run 的所有步骤（含 llm 输出/工具调用/结果），供 admin 查看会话输出内容。 */
export const listSteps = (runId: string): Promise<StepRow[]> => deps().state.listSteps(runId);

export const listActiveRunsBySession = (
  sessionId: string,
  userId: string,
  runningFirst = false,
): Promise<ActiveRunRow[]> => deps().state.listActiveRunsBySession(sessionId, userId, runningFirst);

/** 进程重启自愈用：列出仍在飞的 run（须在 failStaleRuns() 之后调用）。 */
export const listPendingRunsForRecovery = (): Promise<PendingRunRow[]> =>
  deps().state.listPendingRunsForRecovery();

/** 启动时把超时仍 running 的 run 标 failed（进程重启自愈）。 */
export const failStaleRuns = (olderThanMinutes = 30, keepOwners: string[] = []): Promise<number> =>
  deps().state.failStaleRuns(olderThanMinutes, keepOwners);
