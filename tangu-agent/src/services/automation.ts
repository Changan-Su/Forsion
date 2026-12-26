import { isMultiAccount, requireAccountId } from '../core/accountScope.js';
/**
 * Agent 自动化 launcher —— 两类到期任务共用一条无人值守管道:
 *   ① manage_automation 规则(动作链 runActions,或旧式 agentSlug 单 run;triggerKey=规则 id);
 *   ② agents/<slug>/CALENDAR.db 的 auto 日程条目(triggerKey=`sched:<slug>:<rowId>`)。
 * 每个 triggerKey 一条**常驻 kind='automation' 会话**(首次命中创建),到期 enqueue 一个 run。
 *
 * 每 key 一条常驻会话(而非每次命中新建):防重入=isRunning 一条 SQL;运行历史=该会话的
 * agent_runs(与 Muse 单会话多 run 完全同构,桌面「自动化」Space 右栏统一列 runs);
 * 避开 SQLite/PG 双方言按 agent_config JSON 过滤会话的坑(会话归属在 JS 里比对)。
 *
 * 无人值守护栏(评审定论):
 *   - approvalMode **强制 'full-auto'**——approvals.requestApproval 无超时,后台 run 没有 SSE
 *     订阅者,非 full-auto 必然永久卡 'running' 直到进程重启;不用 planMode(只读白名单废掉意义)。
 *   - maxIterations = min(agentCapOf(def) ?? 20, 50)(定义值低于 AGENT_MAX_ITERATIONS_MIN 按未设);单趟成本闸 TANGU_MAX_RUN_COST 自动生效。
 *   - 在跑/无模型/agent 不存在 → 本轮跳过且**不算起跑**(调用方不 mark,下轮重试)。
 *   - 自激回路:含 LLM 的 watch 规则由 cooldown ≥1h 下限兜底(且评估侧每 tick 只取一行);日程由 repeat ≥1h 下限+每 tick 起跑帽兜底;
 *     db_changed 纯动作链靠三件:① 自写不可见(advanceSelfCursors 按**精确因果合并**推本规则自己的游标,规则永远不被
 *     **自己**的写入触发,别的规则/用户并发写的行照常可见)② drain 封顶 20 轮,到顶**停用最后一轮的规则**(disabledReason)
 *     ③ 整批让位即退出 —— 见 automationDrain.ts。
 *   - 未起跑不 ack:旧式 agentSlug 规则任一 hit 没起跑(在跑/无模型/agent 缺失)→ 该规则整条不进 launched/touched,
 *     游标不推、下轮重来(与动作链 busy 同款);动作链本身仍是「开跑即 mark」(notify 副作用不可重放)。
 * 由 muse.ts supervisor tick 经 automationDrain 调用(评估在 muse.enabled 闸之前——关 Muse 不灭 agent 自动化)。
 */
import { isDeepStrictEqual } from 'node:util';
import { v4 as uuidv4, v5 as uuidv5 } from 'uuid';
import { query } from '../core/db.js';
import { deps } from '../seams/runtime.js';
import { createRun, getRunForUser } from './runStore.js';
import { accountChanged, currentCloudAccount } from './cloudAccount.js';
import { enqueueRun } from './agentLoop.js';
import { agentCapOf, getAgent, listAgents, MUSE_AGENT_SLUG } from '../agents/agentRegistry.js';
import { isWithinActiveHours, loadSpecialAgentsConfig, resolveBackgroundModelId } from './specialAgentsConfig.js';
import { condSummary, cursorMismatch, disableTriggersWithReasons, loadTriggers, loadTriggersStrict, peekTriggers, withTriggersLock, nextRunAt, triggerEpoch, triggerRev, normalizeVaultRel, replaceKeyPart, sameVault, watchedCols, type MuseTrigger, type ActionSpec, type TriggerContext } from './museTriggers.js';
import { mutateDb, readDbOrNull } from './amadeusDb.js';
import { amadeusVaultPath } from '../tools/builtin/amadeus.js';
import { loadCursors, setCursors, type DbCursor } from './dbCursors.js';
import { expandTemplate } from './automationTemplate.js';
import { applyDbAction, emptyTouch, mergeTouch, type DbTouch } from './automationDbAction.js';
import { loadSchedule, entriesOf, dueHere, markEntryFired, nextScheduleOccurrence, scheduleTime, type ScheduleEntry } from './agentSchedule.js';
import { executionRevision as revisionOf, failQueuedSchedule, occurrenceKey, scheduleKey, type ScheduleOccurrence } from './agentScheduleExecution.js';
import { captureToolStep, executeTool, toolStepBlock } from '../tools/registry.js';
import { canonicalToolName, declaredApproval, declaredAutomationSafe, declaredPersistPlaceholder, resolveTools, type ToolProvider } from '../tools/toolRegistry.js';
import { runHooks, type HookInput, type HookRunContext } from '../hooks/index.js';
import { sendInboxMessage } from '../tools/builtin/inboxSend.js';
import { postMuseDm } from './museDm.js';
import { AUTOMATION_COMPOSE_TIMEOUT_MS } from '../contracts/automationMessage.js';
import { deliverAutomationMessage } from './automationMessage.js';
import { hasScheduleGrant } from '../standalone/modelTickets.js';
import { backgroundClientTag } from '../core/version.js';
import type { ToolContext } from '../tools/toolTypes.js';
import { ledger } from './telemetryLedger.js';

function log(msg: string): void {
  try { deps().host.log(`[automation] ${msg}`); } catch { console.log(`[automation] ${msg}`); }
}
function automationUserId(): string {
  if (isMultiAccount()) return requireAccountId('automation');
  return process.env.TANGU_USER_ID || 'local';
}

/** 双方言容错:pg 的 JSONB 返回对象,SQLite 存 TEXT 返回字符串。 */
function parseAgentConfig(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object') return raw as Record<string, unknown>;
  try { return JSON.parse(String(raw || '{}')); } catch { return {}; }
}

export interface AutomationSessionRow {
  id: string;
  title: string;
  triggerId: string | null;
  agentSlug: string | null;
  created_at: string;
  updated_at: string;
}

/** 全部自动化会话(≤MAX_TRIGGERS 条,量小;triggerId 过滤在 JS 里做——见头注释双方言说明)。 */
export const listAutomationSessions = (triggerId?: string): Promise<AutomationSessionRow[]> =>
  listSessions('automation', triggerId);

async function listSessions(kind: 'automation' | 'automation_draft', triggerId?: string): Promise<AutomationSessionRow[]> {
  const rows = await query<any[]>(
    `SELECT id, title, agent_config, created_at, updated_at FROM chat_sessions
     WHERE user_id = ? AND kind = ? ORDER BY updated_at DESC`,
    [automationUserId(), kind],
  );
  const out: AutomationSessionRow[] = [];
  for (const r of rows || []) {
    const cfg = parseAgentConfig(r.agent_config);
    const tid = typeof cfg.automationTriggerId === 'string' ? cfg.automationTriggerId : null;
    if (triggerId && tid !== triggerId) continue;
    out.push({
      id: r.id,
      title: String(r.title || ''),
      triggerId: tid,
      agentSlug: typeof cfg.agentSlug === 'string' ? cfg.agentSlug : null,
      created_at: r.created_at,
      updated_at: r.updated_at,
    });
  }
  return out;
}

async function ensureAutomationSession(triggerKey: string, agentSlug: string, title: string, modelId: string, kind: 'automation' | 'automation_draft' = 'automation'): Promise<string> {
  const existing = await listSessions(kind, triggerKey);
  if (existing.length) return existing[0].id;
  const id = uuidv4();
  const agentConfig = JSON.stringify({ agentSlug, automationTriggerId: triggerKey });
  await query(
    `INSERT INTO chat_sessions (id, user_id, app_id, title, model_id, kind, agent_config)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [id, automationUserId(), deps().profile.appId, title.slice(0, 80), modelId, kind, agentConfig],
  );
  return id;
}

// 与 muse.ts 的同名私有函数同款 SQL(不从 muse.ts 导出——muse.ts import 本模块,反向即循环依赖)。
async function isRunning(sessionId: string): Promise<boolean> {
  const rows = await query<any[]>(
    `SELECT 1 FROM agent_runs WHERE session_id = ? AND status IN ('queued', 'running') LIMIT 1`,
    [sessionId],
  );
  return !!rows.length;
}
async function anyUserRunActive(): Promise<boolean> {
  const rows = await query<any[]>(
    `SELECT 1 FROM agent_runs r JOIN chat_sessions s ON s.id = r.session_id
     WHERE r.status IN ('queued', 'running') AND s.kind = 'user' LIMIT 1`,
  );
  return !!rows.length;
}

export function automationMessage(t: MuseTrigger, prompt?: string): string {
  return (
    `[Automation] Watch rule "${t.desc}" fired (${condSummary(t.cond)}). ` +
    'You are running unattended — do not ask the user questions; finish the task, verify the outcome before reporting it done, and summarize what you did.\n\n' +
    `Task: ${prompt || t.prompt || t.desc}`
  );
}

export interface UnattendedSpec {
  timeZone?: string;
  occurrence?: ScheduleOccurrence;
  expectedEntry?: ScheduleEntry;
  onQueued?: (runId: string) => void;
  clockId?: string;
  agentSlug: string;
  /** 常驻会话的归属键(agent_config.automationTriggerId):watch=规则 id;日程=`sched:<slug>:<rowId>`。 */
  triggerKey: string;
  /** 首次建会话时的标题。 */
  title: string;
  /** 交给 agent 的完整用户消息(含 unattended 指令)。 */
  message: string;
}

/** 启动单个无人值守 run;true=已受理（含同一日程实例重放）(agent 缺失/无模型/在跑 → false,调用方不 mark)。让位闸由批量入口把守。 */
export async function launchUnattendedRun(spec: UnattendedSpec): Promise<boolean> {
  const def = await getAgent(spec.agentSlug);
  if (isMultiAccount() && def?.engine?.trim()) return false;
  if (!def) { log(`${spec.triggerKey} 的 agent "${spec.agentSlug}" 不存在,跳过`); return false; }
  const modelId = def.model || (await resolveBackgroundModelId(''));
  if (!modelId) { log(`${spec.triggerKey} 无可用模型,跳过`); return false; }
  const sessionId = await ensureAutomationSession(spec.triggerKey, spec.agentSlug, spec.title, modelId);
  const occurrence = spec.occurrence;
  const userId = automationUserId();
  const appId = deps().profile.appId;
  // A tick can die after the run insert but before marking the calendar. Keep
  // the same primary key through recovery, even if another tick made a session.
  // Never deduplicate ordinary runs by prompt, title or model.
  const occurrenceId = occurrence && occurrenceKey(userId, appId, occurrence);
  const runId = occurrenceId ? uuidv5('run', occurrenceId) : spec.clockId ? uuidv5('run', spec.clockId) : uuidv4();
  if (spec.clockId) {
    if (currentCloudAccount() === null) return false;
    const prior = await getRunForUser(runId, userId);
    if (prior) {
      const saved = parseAgentConfig(prior.input);
      if (accountChanged(saved) || saved.automationClockId !== spec.clockId) return false;
      spec.onQueued?.(runId);
      return true;
    }
  }
  // The origin is the editing run, not the identity of the accepted work.
  // A rename must not strand a receipt, but a change to the schedule or task
  // must not inherit that receipt even if the new anchor lands on the same slot.
  const entry = spec.expectedEntry;
  const executionRevision = entry && revisionOf(entry);
  if (occurrence) {
    if (currentCloudAccount() === null) return false;
    const prior = await getRunForUser(runId, userId);
    if (prior) {
      const input = parseAgentConfig(prior.input);
      const saved = parseAgentConfig(input.scheduleOccurrence);
      const sameTask = saved.executionRevision === undefined
        ? saved.originRunId === occurrence.originRunId
        : saved.executionRevision === executionRevision;
      if (accountChanged(input) || !sameTask || saved.executionRunId !== runId || saved.occurrenceId !== occurrenceId ||
          saved.entryId !== occurrence.entryId || saved.dueAt !== occurrence.dueAt || saved.owner !== spec.agentSlug) return false;
      // Receipt of acceptance only. A failed or interrupted run must not be
      // replayed by a later tick. It may already have made external changes.
      return true;
    }
  }
  if (await isRunning(sessionId)) { log(`${spec.triggerKey} 上次运行未结束,本轮跳过`); return false; }
  if (entry) {
    const current = await loadSchedule(spec.agentSlug);
    if (!current || JSON.stringify(entriesOf(current).find(e => e.id === entry.id)) !== JSON.stringify(entry)) return false;
  }
  await createRun({
    id: runId,
    sessionId,
    userId,
    appId,
    modelId,
    assistantMessageId: uuidv4(),
    input: {
      message: spec.message,
      ...(spec.clockId && { automationClockId: spec.clockId }),
      ...(spec.timeZone && { timeZone: spec.timeZone }),
      ...(occurrence && { scheduleOccurrence: { ...occurrence, occurrenceId, executionRevision, executionRunId: runId } }),
      userMessageId: uuidv4(),
      attachments: [],
      client: backgroundClientTag('automation'), // 后台用量归因(api_usage_logs.client),与用户 run 可分
      agentConfig: {
        agentSlug: spec.agentSlug,
        execMode: 'host',
        approvalMode: 'full-auto',
        maxIterations: Math.min(agentCapOf(def) ?? 20, 50), // 低于下限的定义值按未设
        maxIterationsSource: 'automation', // 收尾提示 / context_info 点名来源:这不是会话 /loop(Codex 09-13 #3)
        automationOrigin: spec.triggerKey, // 活动行 o= 标记 → event_seen 防自激
      },
    },
  });
  try { enqueueRun(sessionId, runId); }
  catch (err) {
    await failQueuedSchedule(userId, runId);
    throw err;
  }
  spec.onQueued?.(runId);
  log(`${spec.triggerKey} → agent "${spec.agentSlug}" 无人值守运行已入队(模型 ${modelId})`);
  return true;
}

// ── 动作链执行器(tool_call 白名单=内置 curated 集 + 插件 capabilities.automationSafe 正向声明)──

const AUTOMATION_TOOL_ALLOWLIST = new Set(['run_bash', 'write_file', 'web_fetch', 'web_search']);
// 同一轮巡检串行处理到期规则。只累计这条链等待 hook 的时间，工具本身有各自的超时。
const AUTOMATION_HOOK_BUDGET_MS = 10_000;

/** 工具是否可作 tool_call 动作(动作目录端点与执行前校验共用)。 */
export function isAutomationTool(name: string): boolean {
  // 「每次都问用户本人」的工具进不了动作链:动作到点直接执行、不过审批闸,同时声明 automationSafe 也不作数(Codex 10-10 #3)。
  if (declaredApproval(name) === 'always') return false;
  return AUTOMATION_TOOL_ALLOWLIST.has(name) || declaredAutomationSafe(name);
}

export interface ExecStepRecord { executionRunId?: string; executionStatus?: string; type: string; tool?: string; ok: boolean; summary: string; /** 观察:这一步没有执行,summary 是本应做的内容。 */ observed?: boolean; /** 观察:agent slug 或表路径。 */ target?: string; /** 观察:命中的是哪一行。 */ row?: string; /** skipIfEmpty 命中,本步未写。 */ skipped?: boolean }

/**
 * 动作链来源。账本里据此区分谁点的:
 *   auto   —— 巡检命中(定时/事件/文件);
 *   manual —— 面板试跑(允许对已停用规则跑,用来调试);
 *   button —— Amadeus 按钮块点击(明确的用户操作;要求规则存在且启用)。
 */
export type ActionOrigin = 'auto' | 'manual' | 'button';

/**
 * 单飞:同一规则的动作链同一时刻只跑一条。
 * 没有它,双击按钮 / 两个窗口同时点 / HTTP 超时后重试都会重复执行 notify 等**不可回滚的副作用**;
 * 巡检侧的 `isRunning` 只保护 agent_run 那条会话路径,notify/tool_call 链完全没有保护。
 */
const inFlight = new Set<string>();

export interface ExecutionRow {
  id: string;
  trigger_id: string;
  origin: string;
  status: string;
  steps: ExecStepRecord[];
  error: string | null;
  created_at: string;
}

/** Read one completed step. Never infer a reply from the tail of a session reused by multiple runs. */
export async function executionReply(triggerId: unknown, executionId: unknown, runId: unknown) {
  if (![triggerId, executionId, runId].every(id => typeof id === 'string' && /^[\w-]{1,100}$/.test(id))) return null;
  const rows = await query<Array<{
    steps: unknown; agent_config: unknown; result: unknown; session_id: string; assistant_message_id: string | null;
  }>>(
    `SELECT e.steps, s.agent_config, r.result, r.session_id, r.assistant_message_id
     FROM automation_executions e JOIN agent_runs r ON r.user_id = e.user_id
     JOIN chat_sessions s ON s.id = r.session_id AND s.user_id = r.user_id
     WHERE e.user_id = ? AND e.trigger_id = ? AND e.id = ? AND r.id = ?
       AND r.status = 'done' AND s.kind = 'automation'`,
    [automationUserId(), triggerId, executionId, runId]);
  const row = rows[0];
  if (!row || parseAgentConfig(row.agent_config)?.automationTriggerId !== triggerId) return null;
  const steps = parseAgentConfig(row.steps);
  if (!Array.isArray(steps) || !steps.some(s => s?.type === 'agent_run' && s.ok === true &&
      !s.observed && s.executionRunId === runId)) return null;
  const result = parseAgentConfig(row.result);
  const text = typeof result?.content === 'string' ? result.content : '';
  const delivery = parseAgentConfig(result?.delivery);
  const needsReview = !!result?.delivery && (delivery?.stopReason !== 'normal' ||
    !!(Array.isArray(delivery?.items) && delivery.items.length) ||
    !!(Array.isArray(delivery?.remainingIds) && delivery.remainingIds.length));
  // An individual message can be deleted while its run receipt survives. Do not
  // resurrect that content or substitute a different segment from the same session.
  if (text) {
    const visible = async (id: unknown) => typeof id === 'string' && (await query<unknown[]>(
      `SELECT 1 FROM chat_messages WHERE id = ? AND session_id = ? AND role IN ('model', 'assistant') AND content = ?`,
      [id, row.session_id, text])).length > 0;
    if (!await visible(delivery?.finalMessageId ?? row.assistant_message_id)) {
      // Without a delivery report a split run points at its first segment.
      // The last persisted boundary names its final segment, even after token pruning.
      const boundary = delivery?.finalMessageId ? undefined : (await query<Array<{ payload: unknown }>>(
        `SELECT payload FROM agent_run_events WHERE run_id = ? AND type = 'turn_boundary' ORDER BY seq DESC LIMIT 1`,
        [runId]))[0];
      if (!boundary || !await visible(parseAgentConfig(boundary.payload)?.newAssistantId))
        return { content: '', needsReview, truncated: false };
    }
  }
  // Keep the detail response bounded and avoid splitting a UTF-16 surrogate pair.
  const content = text.slice(0, 65536).replace(/[\uD800-\uDBFF]$/, '');
  return { content, needsReview, truncated: text.length > content.length };
}

/** 执行账本(桌面「触发记录」栏与试跑结果都读它)。 */
export async function listExecutions(triggerId?: string, limit = 50): Promise<ExecutionRow[]> {
  const lim = Math.min(200, Math.max(1, limit));
  const rows = triggerId
    ? await query<any[]>(
        `SELECT id, trigger_id, origin, status, steps, error, created_at FROM automation_executions
         WHERE user_id = ? AND trigger_id = ? ORDER BY created_at DESC LIMIT ${lim}`,
        [automationUserId(), triggerId],
      )
    : await query<any[]>(
        `SELECT id, trigger_id, origin, status, steps, error, created_at FROM automation_executions
         WHERE user_id = ? ORDER BY created_at DESC LIMIT ${lim}`,
        [automationUserId()],
      );
  const entries: ExecutionRow[] = (rows || []).map((r) => {
    let steps: ExecStepRecord[] = [];
    try {
      const parsed = typeof r.steps === 'string' ? JSON.parse(r.steps) : r.steps;
      if (Array.isArray(parsed)) steps = parsed;
    } catch { /* Leave unreadable history untouched. */ }
    return { id: r.id, trigger_id: r.trigger_id, origin: r.origin, status: r.status, steps, error: r.error ?? null, created_at: r.created_at };
  });
  const linked = entries.flatMap(row => row.steps).filter(s => s?.type === 'agent_run' && s.executionRunId);
  if (linked.length) {
    const statuses = new Map<string, string>();
    const ids = [...new Set(linked.map(s => s.executionRunId!))];
    for (let i = 0; i < ids.length; i += 400) {
      const batch = ids.slice(i, i + 400);
      const runs = await query<Array<{ id: string; status: string }>>(
        `SELECT id, status FROM agent_runs WHERE user_id = ? AND id IN (${batch.map(() => '?').join(',')})`,
        [automationUserId(), ...batch]);
      for (const r of runs) statuses.set(r.id, r.status);
    }
    for (const step of linked) step.executionStatus = statuses.get(step.executionRunId!) ?? 'unknown';
  }
  return entries;
}

/**
 * 顺序执行规则的动作链,失败即停。**开跑即视为已触发**(调用方 mark):notify 等副作用不可重放,
 * 步骤失败后整链重试会重复打扰用户;失败细节进账本,tool_call 目标不可用则停用规则+通知。
 * origin='manual'(试跑)/'button'(按钮点击)走同一条路,只是账本标记不同、调用方不 mark。
 *
 * ⚠️ `agent_run` 步骤只等到「排队成功」,不等 agent 跑完 —— 后续步骤**不能**依赖它的结果,
 * 调用方展示时也别说成「已完成」。
 */
/** 规则一次执行对各表的精确因果:归一后的 vault 相对路径 → 新增行 id + 改过的格(写后 key)。 */
export type TouchedDbs = Record<string, DbTouch>;

export interface RunActionsResult {
  execId: string;
  status: 'done' | 'failed' | 'busy';
  steps: ExecStepRecord[];
  /** 本次真正写过的表及精确因果(skipped / match 0 行不计);调用方据此**合并**推本规则自己的游标(advanceSelfCursors)。 */
  touched: TouchedDbs;
  /** 版本冲突只跳过这一条。名单读失败时整轮都不能再据此写回。 */
  ruleState?: 'changed' | 'unknown';
}

export async function runActions(t: MuseTrigger, origin: ActionOrigin, ctx?: TriggerContext, vaultRoot = amadeusVaultPath(), accountRequest?: string, onReplay?: () => void): Promise<RunActionsResult> {
  const key = isMultiAccount() ? JSON.stringify([automationUserId(), t.id]) : t.id;
  if (isMultiAccount() && (!t.actions?.length || t.actions.some((a, i) =>
    a.type !== 'notify' && !(a.type === 'agent_run' && i === t.actions!.length - 1 && hasScheduleGrant(t.scheduleStamp))))) {
    throw Error('Unsupported account action');
  }
  if (inFlight.has(key)) {
    log(`规则 ${t.id} 上一次动作链仍在执行,本次忽略(单飞)`);
    return { execId: '', status: 'busy', steps: [], touched: {} };
  }
  inFlight.add(key);
  try {
    return await runActionsInner(t, origin, vaultRoot, ctx, accountRequest, onReplay);
  } finally {
    inFlight.delete(key);
  }
}

// Only built-in clock hits have a stable slot. A manual test, a button press
// and two different rows in the same tick must remain independent.
function clockExecutionId(t: MuseTrigger) {
  if (!['at', 'daily_at', 'every'].includes(t.cond.type)) return;
  const due = nextRunAt(t);
  if (!due || Date.parse(due) > Date.now()) return;
  return uuidv5(JSON.stringify(['tangu:automation', deps().profile.appId, automationUserId(), t.id, triggerEpoch(t), due]), uuidv5.URL);
}

async function runActionsInner(t: MuseTrigger, origin: ActionOrigin, vaultRoot: string | null, tctx?: TriggerContext, accountRequest?: string, onReplay?: () => void): Promise<RunActionsResult> {
  const userId = automationUserId();
  const actions: ActionSpec[] = t.actions || [];
  const firstAgent = actions.find((a): a is Extract<ActionSpec, { type: 'agent_run' }> => a.type === 'agent_run');
  const sessionId = isMultiAccount() ? '' : await ensureAutomationSession(t.id, firstAgent?.agentSlug || '', String(t.desc), '');
  const steps: ExecStepRecord[] = [];
  const touched: TouchedDbs = {};
  const clockId = origin === 'auto' ? clockExecutionId(t)
    : isMultiAccount() && accountRequest && firstAgent
      ? uuidv5(JSON.stringify(['manual-account-action', userId, t.id, origin, accountRequest]), uuidv5.URL) : undefined;
  // A paid action must have a stable receipt before it can enqueue a run.
  if (isMultiAccount() && firstAgent && !clockId) throw Error('Missing account execution identity');
  const execId = clockId ?? uuidv4();
  if (clockId) {
    // Claim before the first side effect. A lost lastFiredAt must not resend
    // a reminder. An unresolved claim stays busy rather than replaying it.
    const claim = await query<any[]>(`INSERT INTO automation_executions (id, user_id, trigger_id, origin, status, steps)
      VALUES (?, ?, ?, ?, 'running', '[]') ON CONFLICT (id) DO NOTHING RETURNING id`, [execId, userId, t.id, origin]);
    if (!claim.length) {
      const [prior] = await query<any[]>('SELECT status, steps FROM automation_executions WHERE id=? AND user_id=? AND trigger_id=?', [execId, userId, t.id]);
      // Account clock actions have stable per-step inbox IDs. A failed or interrupted delivery
      // can repeat the insert safely, unlike a general tool or model action.
      if (!isMultiAccount() || !prior || prior.status === 'done') {
        if (prior?.status !== 'done' && prior?.status !== 'failed') return { execId, status: 'busy', steps, touched };
        onReplay?.();
        return { execId, status: prior.status, steps: JSON.parse(prior.steps), touched };
      }
    }
  }
  let error: string | undefined;
  let ruleState: RunActionsResult['ruleState'];
  let releaseSlot = false;
  let composeDeadline: number | undefined;
  let hookRemaining = AUTOMATION_HOOK_BUDGET_MS;
  const toolHook = async (event: 'PreToolUse' | 'PostToolUse', input: HookInput) => {
    // 动作链没有独立的 Agent 运行，不能把 execId 作为 runId 发事件。
    const ctx: HookRunContext = { profile: deps().profile, execMode: 'host', sessionId };
    if (origin !== 'auto') return runHooks(event, input, ctx);
    if (hookRemaining <= 0) return;
    const started = Date.now();
    const limit = new AbortController();
    const timer = setTimeout(() => limit.abort(), hookRemaining);
    try {
      const timeout = new Promise<undefined>(resolve => limit.signal.addEventListener('abort', () => resolve(undefined), { once: true }));
      return await Promise.race([runHooks(event, input, { ...ctx, signal: limit.signal }), timeout]);
    } finally {
      clearTimeout(timer);
      hookRemaining = limit.signal.aborted ? 0 : hookRemaining - Math.max(0, Date.now() - started);
    }
  };
  for (const a of actions) {
    try {
      // An asynchronous run can still fail. An old rule must not publish its
      // downstream message as if the result were already known.
      if ((a.type === 'notify' || a.type === 'remind' || a.type === 'send_message') && steps.some(s => s.executionRunId)) {
        error = 'Delivery skipped: agent execution has not been verified. Put delivery in the agent task after verification.';
        steps.push({ type: a.type, ok: false, skipped: true, summary: error });
        break;
      }
      if (a.type === 'notify') {
        // 模板白名单之一:通知文本。展开在 automationTemplate 里做了消毒(块标记打断、单值截断)。
        const title = expandTemplate(a.title, tctx);
        const body = a.body ? expandTemplate(a.body, tctx) : undefined;
        const r = await sendInboxMessage(userId, { title, body, senderId: `automation:${t.id}`, ...(isMultiAccount() && { forward: false }) },
          isMultiAccount() && clockId ? uuidv5('notice:' + steps.length, clockId) : undefined);
        steps.push({ type: 'notify', ok: r.ok, summary: r.ok ? `notified: ${title}` : String(r.error || 'failed').slice(0, 300) });
        if (!r.ok) { error = r.error || 'notify failed'; break; }
      } else if (a.type === 'remind') {
        // 运行时段外不提醒,也不攒着补发:过时就算了(方案细节 2)。试跑例外,点了就要看到。
        if (origin === 'auto' && !isWithinActiveHours(loadSpecialAgentsConfig().muse, new Date().getHours())) {
          steps.push({ type: 'remind', ok: true, skipped: true, summary: 'outside active hours' });
          continue;
        }
        const title = expandTemplate(a.title, tctx);
        const body = a.body ? expandTemplate(a.body, tctx) : undefined;
        // 系统通知借收件箱这条路(桌面对 automation: 发件人才弹,窗口在后台也弹);forward:false = 不转发到通道,提醒不离开这台电脑。
        const r = await sendInboxMessage(userId, { title, body, senderId: `automation:${t.id}`, forward: false });
        const dm = await postMuseDm(userId, body ? `${title}\n${body}` : title, 'proactive:remind');
        steps.push({ type: 'remind', ok: r.ok, summary: r.ok ? `reminded: ${title}` : String(r.error || 'failed').slice(0, 300) });
        if (!r.ok) { error = r.error || 'remind failed'; break; }
        if (!dm.ok) log(`规则 ${t.id} 提醒写进私聊失败:${dm.error}`);
      } else if (a.type === 'send_message') {
        let draft: { sessionId: string; deadline: number } | undefined;
        if (a.source === 'agent') {
          composeDeadline ??= Date.now() + AUTOMATION_COMPOSE_TIMEOUT_MS;
          const draftSessionId = await ensureAutomationSession(`draft:${t.id}:${a.agentSlug}`, a.agentSlug, t.desc, '', 'automation_draft');
          draft = { sessionId: draftSessionId, deadline: composeDeadline };
        }
        const summary = await deliverAutomationMessage(a, t, userId, draft, tctx);
        steps.push({ type: a.type, ok: true, summary });
      } else if (a.type === 'agent_run') {
        let executionRunId: string | undefined;
        const ok = await launchUnattendedRun({ onQueued: id => { executionRunId = id; },
          ...(isMultiAccount() && clockId && { clockId }),
          timeZone: 'timeZone' in t.cond ? t.cond.timeZone : undefined, agentSlug: a.agentSlug, triggerKey: t.id, title: String(t.desc), message: automationMessage(t, a.prompt) });
        steps.push({ type: 'agent_run', ok, ...(executionRunId && { executionRunId }), summary: ok ? `queued (${a.agentSlug})` : `agent "${a.agentSlug}" busy/unavailable` });
        if (!ok) { error = 'agent_run not started'; break; }
      } else if (a.type === 'tool_call') {
        // 插件的规则(plugin: id / 模板来源):执行时按这次实际解析到的实现核归属,不是本插件的就当「目标不可用」停用
        const { ruleOwnerPlugin, ruleOwnsProvider } = await import('../plugins/automationTemplates.js');
        const ownerPlugin = ruleOwnerPlugin(t);
        const rev = triggerRev(t);
        const epoch = triggerEpoch(t);
        const noEffects = !Object.keys(touched).length && steps.every(s => s.skipped || s.type === 'db_row_add' || s.type === 'db_row_edit');
        const currentRule = async () => {
          const list = await peekTriggers();
          const current = list?.find(rule => rule.id === t.id);
          if (current && triggerEpoch(current) === epoch && triggerRev(current) === rev && (origin === 'manual' || current.enabled)) return true;
          ruleState = list ? 'changed' : 'unknown';
          return false;
        };
        const disable = async (reason: string) => {
          const disabled = await disableTriggersWithReasons({ [t.id]: reason }, new Map([[t.id, rev]]), new Map([[t.id, epoch]])).catch(() => undefined);
          if (disabled?.includes(t.id)) return true;
          ruleState = disabled ? 'changed' : 'unknown';
          releaseSlot = noEffects;
          return false;
        };
        const notOwned = async (): Promise<void> => {
          steps.push({ type: 'tool_call', tool: a.tool, ok: false, summary: `tool "${a.tool}" is not provided by plugin ${ownerPlugin}` });
          error = `tool ${a.tool} unavailable`;
          if (!await disable(`步骤工具 ${a.tool} 不是插件 ${ownerPlugin} 自己的(可能被别的插件同名覆盖或已卸载)`)) return;
          await sendInboxMessage(userId, {
            title: `自动化「${t.desc}」已停用`,
            body: `步骤工具 ${a.tool} 不是插件 ${ownerPlugin} 自己提供的。请在自动化面板检查后重新启用。`,
            senderId: `automation:${t.id}`,
          });
        };
        const call = { id: uuidv4(), type: 'function' as const, function: { name: a.tool, arguments: JSON.stringify(a.args || {}) } };
        const input = { session_id: sessionId, tool_name: call.function.name, tool_input: JSON.parse(call.function.arguments) };
        const ctx: ToolContext = {
          userId, sessionId, appId: deps().profile.appId,
          execMode: 'host', approvalMode: 'full-auto', automationOrigin: t.id,
          ...(ownerPlugin ? { automationToolOwner: (providerId: string | undefined) => ruleOwnsProvider(t, providerId) } : {}),
        };
        const name = canonicalToolName(a.tool);
        const step = isAutomationTool(a.tool) ? captureToolStep(ctx) : undefined;
        const bound = step?.bindings.get(name)?.automation;
        const builtin = bound && bound.provider.origin !== 'plugin' && !deps().profile.toolLoadout.providers?.includes(bound.provider);
        const eligible = bound && bound.capabilities?.approval !== 'always'
          && ((builtin && AUTOMATION_TOOL_ALLOWLIST.has(name)) || bound.capabilities?.automationSafe === true);
        const pre = eligible ? await toolHook('PreToolUse', input) : null;
        if (!await currentRule()) {
          releaseSlot = noEffects;
          error = '无法确认规则仍有效，此步骤未执行。Could not verify the current rule. This step did not run.';
          steps.push({ type: 'tool_call', tool: a.tool, ok: false, summary: error });
          break;
        }
        if (!step || !bound || pre === null || !isAutomationTool(input.tool_name)) {
          // 不可恢复(工具被卸载/未声明 automationSafe):停用规则防每轮空转,通知用户人工处理。
          steps.push({ type: 'tool_call', tool: a.tool, ok: false, summary: `tool "${a.tool}" not available for automation` });
          error = `tool ${a.tool} unavailable`;
          if (!await disable(`步骤工具 ${a.tool} 不可用(未安装或未声明 automationSafe)`)) break;
          await sendInboxMessage(userId, {
            title: `自动化「${t.desc}」已停用`,
            body: `步骤工具 ${a.tool} 不可用(未安装或未声明 automationSafe)。请在自动化面板检查后重新启用。`,
            senderId: `automation:${t.id}`,
          });
          break;
        }
        if (ctx.automationToolOwner) {
          const sources = new Map<string, ToolProvider>();
          resolveTools(deps().profile, ctx, undefined, undefined, sources);
          if (!ctx.automationToolOwner(sources.get(name)?.id)) { await notOwned(); break; }
        }
        if (toolStepBlock(step, name, ctx)) {
          error = '工具已更改，此步骤未执行。The tool changed. This step did not run.';
          steps.push({ type: 'tool_call', tool: a.tool, ok: false, summary: error });
          break;
        }
        // 保存规则时只预批了固定参数。无人值守时无法再确认另一组参数。
        if (!pre || pre.block || (pre.updatedInput && !isDeepStrictEqual(pre.updatedInput, input.tool_input))) {
          error = !pre ? '等待工具钩子超时，此步骤未执行。Timed out waiting for tool hooks. This step did not run.'
            : pre.block ? `PreToolUse 拦截了此步骤。PreToolUse blocked this step. ${pre.blockReason || ''}`.trim().slice(0, 300)
            : 'PreToolUse 改写了预批参数，此步骤未执行。PreToolUse changed the approved arguments. This step did not run.';
          steps.push({ type: 'tool_call', tool: a.tool, ok: false, summary: error });
          break;
        }
        // 执行期间插件可能卸载。后置命令和执行记录都只能看执行前确定的占位文字。
        const placeholder = bound.capabilities?.persistPlaceholder ?? declaredPersistPlaceholder(name);
        const res = await executeTool(call, ctx, step);
        if (res.metadata?.automationToolNotOwned) { await notOwned(); break; }
        const failed = res.isError || String(res.result).startsWith('Error');
        const summary = String(res.isError ? res.result : placeholder ?? res.result).slice(0, 300);
        if (!res.metadata?.notStarted) {
          try {
            await toolHook('PostToolUse', { ...input, tool_name: res.name, tool_response: summary, is_error: failed });
          } catch { /* 工具已返回，后置 hook 失败不改变步骤结果。 */ }
        }
        steps.push({ type: 'tool_call', tool: a.tool, ok: !failed, summary });
        if (failed) { error = summary; break; }
        if (steps.length < actions.length && !await currentRule()) {
          error = '无法确认规则仍有效，已停止后续步骤。Could not verify the current rule. Remaining steps were skipped.';
          break;
        }
      } else if (a.type === 'db_row_add' || a.type === 'db_row_edit') {
        const r = await applyDbAction(a, tctx, {
          readDb: (rel) => readDbOrNull(rel, vaultRoot),
          mutateDb: (rel, apply) => mutateDb(rel, apply, vaultRoot),
        });
        steps.push({ type: a.type, ok: true, summary: `${r.summary}${origin === 'auto' ? '' : ` [${origin}]`}`, ...(r.skipped ? { skipped: true } : {}) });
        if (r.touch.addedIds.length || r.touch.edited.length) {
          const key = normalizeVaultRel(a.path);
          touched[key] = mergeTouch(touched[key] ?? emptyTouch(), r.touch);
        }
        // 投影列翻译落到对侧表的因果也归本规则:少了这一并,盯对侧 backCol 的规则会被自己的投影写再触发一次(回环)
        for (const m of r.mirrors ?? []) touched[m.path] = mergeTouch(touched[m.path] ?? emptyTouch(), m.touch);
      }
    } catch (e: any) {
      steps.push({ type: a.type, ok: false, summary: String(e?.message || e).slice(0, 300) });
      error = String(e?.message || e).slice(0, 300);
      break;
    }
  }
  // 游标不在这里推:写完就推会被 muse 侧稍后的 ack(setCursors 整条替换)盖回评估时快照,自引用规则下一 tick
  // 必再触发(A 报告第 2 条)。改为把 touchedDbs 交给调用方,由 drain 在 ack **之后**推本规则自己的游标。
  const status: 'done' | 'failed' = error ? 'failed' : 'done';
  // 未派发且没有先前副作用时，失败记录用独立编号保留，让新版仍能认领同一时点。
  const recordId = clockId && releaseSlot ? uuidv4() : execId;
  const persist = clockId && releaseSlot
    ? query("UPDATE automation_executions SET id=?, status=?, steps=?, error=? WHERE id=? AND user_id=? AND trigger_id=? AND status='running'",
        [recordId, status, JSON.stringify(steps), error || null, execId, userId, t.id])
    : clockId
    ? query('UPDATE automation_executions SET status=?, steps=?, error=? WHERE id=? AND user_id=?',
        [status, JSON.stringify(steps), error || null, execId, userId])
    : query(`INSERT INTO automation_executions (id, user_id, trigger_id, origin, status, steps, error)
        VALUES (?, ?, ?, ?, ?, ?, ?)`, [execId, userId, t.id, origin, status, JSON.stringify(steps), error || null]);
  if (isMultiAccount()) { await persist; return { execId, status, steps, touched }; }
  await persist.catch((e: any) => log(`执行账本写入失败:${e?.message || e}`));
  // 人读投影:常驻会话里插一条 model 消息(桌面 Detail 的 transcript 白得展示;账本才是真源)。
  const lines = steps.map((s, i) => `${s.executionRunId ? '…' : s.ok ? '✓' : '✗'} ${i + 1}. ${s.type}${s.tool ? `(${s.tool})` : ''} — ${s.summary}`);
  await query(
    `INSERT INTO chat_messages (id, session_id, role, content, timestamp, model_id, is_error)
     VALUES (?, ?, 'model', ?, ?, NULL, ?)`,
    [uuidv4(), sessionId, `[Automation${origin === 'manual' ? ' · test-run' : origin === 'button' ? ' · button' : ''}] ${t.desc} (${condSummary(t.cond)})\n${lines.join('\n') || '(no steps)'}`, Date.now(), status === 'failed'],
  ).catch((e: any) => log(`transcript 投影写入失败:${e?.message || e}`));
  await query(`UPDATE chat_sessions SET updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [sessionId]).catch(() => {});
  log(`规则 ${t.id} 动作链执行完毕(${origin}):${status}${error ? ` — ${error}` : ''}`);
  return { execId: recordId, status, steps, touched, ...(ruleState && { ruleState }) };
}


// ── DB 动作(对标 Notion 的 Add page to… / Edit property…)────────────────────────

/** advanceSelfCursors 的 io(测试注入;缺省真读盘)。 */
export interface SelfCursorIo {
  loadTriggers: () => Promise<MuseTrigger[]>;
  loadCursors: () => Promise<Record<string, DbCursor>>;
  setCursors: (patch: Record<string, DbCursor>) => Promise<void>;
  currentVault?: string | null;
}

/**
 * 自写不可见:把**本规则自己**盯的表(且本次真写过的)的 db_changed 游标按**精确因果合并**推进 ——
 * 规则永远不被自己的写入触发;**别的**规则照常看见这次写入(跨规则级联是 ERP 链路的正解,
 * 从前「推所有盯该表规则」的写法让 A 写表 → B 盯同表永远触发不了,§6.1 裁决改掉)。
 * 合并而非整表重读:row_added 游标只 append 本规则新增的行 id;cell_changed 游标只对本规则改过**监听列**的行
 * 更新 cells[rowId]=写后 key。整表重读会把同批别的规则 / 用户并发写进的行也吞进本规则游标(对它隐形丢事件)。
 * 游标不存在(从未播种)→ 跳过,下个 tick 评估会播种(播种本来就消费全表)。
 * 环防线由 drain 的封顶 20 轮(到顶停用)+ 整批让位即退出补齐(automationDrain.ts)。
 *
 * ⚠️ 只覆盖**官方 DB 动作**。full-auto 的 agent_run 若用 run_bash 直接改被盯的 .db,这里看不见,
 * 那条环只能靠 cooldown 与起跑帽减灾 —— 那是减灾,不是正确语义。
 * 必须在 drain 的 ack(setCursors(pending))**之后**调:这里读的是 ack 后的游标再合并,顺序反了合并基底就是旧快照。
 */
export async function advanceSelfCursors(
  touched: Record<string, TouchedDbs>,
  io: SelfCursorIo = { loadTriggers, loadCursors, setCursors, currentVault: amadeusVaultPath() },
): Promise<void> {
  if (io.currentVault === null) return;
  const ids = Object.keys(touched).filter((id) => Object.keys(touched[id] ?? {}).length);
  if (!ids.length) return;
  const list = await io.loadTriggers();
  const cursors = await io.loadCursors();
  const patch: Record<string, DbCursor> = {};
  for (const id of ids) {
    const t = list.find((x) => x.id === id);
    const c = t?.cond;
    if (!c || c.type !== 'db_changed') continue;
    if (io.currentVault && c.vault && !sameVault(c.vault, io.currentVault)) continue; // 归一同 evaluate(H3)
    const own = normalizeVaultRel(c.path);
    const touch = Object.entries(touched[id]).find(([p]) => normalizeVaultRel(p) === own)?.[1];
    if (!touch) continue; // 写的不是自己盯的表 → 无事
    const cur = cursors[id];
    // 游标身份/形状与规则当前 cond 不符(换表、换列、旧版本…)→ 不合并,留给评估侧重新播种;
    // 硬合并会把别的表/别的列的快照当成自己的,下轮整表当成「变了」自触发。
    if (!cur || cursorMismatch(cur, c)) continue;
    // ⚠️ 合并出来的新游标必须原样带上身份三件套(展开 cur):丢一个字段 = 下轮 cursorMismatch 判不符 → 白重播种。
    if (c.event === 'row_added') {
      if (!cur.rowIds) continue;
      const add = touch.addedIds.filter((rid) => !cur.rowIds!.includes(rid));
      if (add.length) patch[id] = { ...cur, rowIds: [...cur.rowIds, ...add] };
    } else {
      if (!cur.cells) continue;
      const cols = watchedCols(c);
      const cells = { ...cur.cells };
      let hit = false;
      for (const e of touch.edited) {
        const slot = cols.indexOf(e.colId);
        if (slot < 0 || !Object.hasOwn(cells, e.rowId)) continue; // 新行归 row_added 管;别的列与游标无关
        cells[e.rowId] = replaceKeyPart(cells[e.rowId], cols.length, slot, e.key); // 多列只换本列那一格,其余列的 key 原样
        hit = true;
      }
      if (hit) patch[id] = { ...cur, cells };
    }
  }
  if (Object.keys(patch).length) await io.setCursors(patch);
}

/**
 * 手动起跑一条规则的动作链(面板试跑 / Amadeus 按钮块)——**必须走这里,不许直接 runActions**。
 *
 * M5(2026-09-02):fire 路由从前拿到 `runActions` 的返回就丢掉了 `touched`,不调 advanceSelfCursors。
 * 于是对一条「写自己盯的那张表」的 db_changed 规则点一次试跑,自写不可见**不成立**:试跑写进去的行
 * 在下一 tick 被评估成真事件,整条动作链**再跑一遍**(含 notify / 写别的表)。「试跑」= 真跑两次。
 * 巡检那条路(drain)一直是对的(ack 之后 advanceSelfCursors),这里补齐同一条语义。
 * busy 不推:什么都没写。
 */
export async function fireTrigger(t: MuseTrigger, origin: ActionOrigin, ctx?: TriggerContext): Promise<RunActionsResult> {
  const vaultRoot = amadeusVaultPath();
  const r = await runActions(t, origin, ctx, vaultRoot);
  if (r.status !== 'busy' && !r.ruleState && Object.keys(r.touched).length) {
    const advance = (read: SelfCursorIo['loadTriggers']) =>
      advanceSelfCursors({ [t.id]: r.touched }, { loadTriggers: read, loadCursors, setCursors, currentVault: vaultRoot });
    const pending = t.actions?.some(a => a.type === 'tool_call')
      ? withTriggersLock(() => advance(async () => (await loadTriggersStrict()).filter(x =>
        x.id === t.id && triggerEpoch(x) === triggerEpoch(t) && triggerRev(x) === triggerRev(t))))
      : advance(loadTriggers);
    await pending.catch((e: any) => log(`试跑后推自游标失败(${t.id}):${e?.message || e}`));
  }
  return r;
}

/** 一次命中(同一规则多行命中 = 多条 hit,ctx 各自不同;非 db 规则 ctx 为空)。 */
export interface TriggerHit { t: MuseTrigger; ctx?: TriggerContext }

export interface LaunchResult {
  /** 应烧 cooldown / 应 ack 游标的规则 id(去重)。 */
  launched: string[];
  /** 规则 id → 本轮其动作链真写过的表及精确因果(给 advanceSelfCursors 合并);busy / 未起跑的规则不在其中。 */
  touched: Record<string, TouchedDbs>;
  rulesUnreadable?: boolean;
}

/**
 * 启动一批命中,返回**应烧 cooldown** 的规则 id 与各自写过的表:
 *   动作链规则 → runActions 开跑即算(部分失败也 mark,防副作用重放);
 *   旧式 agentSlug 规则 → 实际起跑才算(让位/在跑/无模型不烧 cooldown,下轮重试)。
 * 同一规则的 n 个 hit **串行** await(inFlight 单飞锁按规则 id;并行会让第 2 个起全部 busy)。
 * 任一 hit 没跑成 —— 动作链返回 busy(被 fire 端点的用户点击占住)/ agentSlug 规则 launchUnattendedRun 返回 false
 * (常驻会话在跑、无模型、agent 缺失)→ 该规则本轮**整条不 ack、不推自游标**、下轮重来,并 log:
 * 接受已跑 hit 的副作用重复;S0 禁止的是丢行(推了自游标 = 没跑的行被当成已消费)。
 * (评估侧对含 LLM 的规则每 tick 只给一行,这里是第二道兜底。)
 */
/** 窄注入口(缺省 = 真 runActions)。`busy` 只在「fire 路由的用户点击正占着单飞锁」时发生 ——
 *  单测里造不出确定性的并发,而 M6 要守的恰恰是那条路径;测 mimic 等于不测(本仓假绿母题)。 */
export interface LaunchIo { runActions: typeof runActions }

const clip = (text: string, max = 300): string => text.replace(/\s+/g, ' ').trim().slice(0, max);

/** 观察:把这次命中本应执行的动作写成账本步骤,什么都不做。文本按这次命中展开,看到的就是真跑时的内容。 */
export function observedSteps(t: MuseTrigger, ctx?: TriggerContext): ExecStepRecord[] {
  const row = ctx?.row ? clip(Object.values(ctx.row.cells).map(String).find((v) => v.trim()) || ctx.row.id, 80) : '';
  const fill = (text: string): string => { try { return expandTemplate(text, ctx); } catch { return text; } };
  const step = (type: string, summary: string, extra: Partial<ExecStepRecord> = {}): ExecStepRecord =>
    ({ type, ok: true, observed: true, summary: clip(summary), ...extra, ...(row ? { row } : {}) });
  if (!t.actions?.length) {
    return [t.agentSlug && t.agentSlug !== MUSE_AGENT_SLUG ? step('agent_run', t.prompt || t.desc, { target: t.agentSlug }) : step('wake', t.prompt || '')];
  }
  return t.actions.map((a) => {
    if (a.type === 'notify' || a.type === 'remind') return step(a.type, [fill(a.title), a.body ? fill(a.body) : ''].filter(Boolean).join(' · '));
    if (a.type === 'send_message') return step(a.type, a.source === 'fixed' ? fill(a.body) : a.prompt, { target: `${a.agentSlug} → ${a.delivery}` });
    if (a.type === 'agent_run') return step(a.type, a.prompt, { target: a.agentSlug });
    if (a.type === 'tool_call') return step(a.type, JSON.stringify(a.args || {}), { tool: a.tool });
    return step(a.type, Object.entries(a.cells || {}).map(([k, v]) => `${k}: ${fill(String(v))}`).join(' · '), { target: a.path });
  });
}

/** 观察的一次命中:只写账本,不建会话、不进收件箱、不碰模型。写失败只记日志,这次命中照常算消费。 */
async function recordObserved(t: MuseTrigger, ctx?: TriggerContext): Promise<void> {
  await query(
    `INSERT INTO automation_executions (id, user_id, trigger_id, origin, status, steps, error) VALUES (?, ?, ?, 'auto', 'observed', ?, NULL)`,
    [uuidv4(), automationUserId(), t.id, JSON.stringify(observedSteps(t, ctx))],
  ).then(() => ledger.inc('daily_muse', 'ruleObservedHits'), (e: any) => log(`观察记录写入失败(${t.id}):${e?.message || e}`));
}

export async function launchAutomationTriggers(hits: TriggerHit[], io: LaunchIo = { runActions }, vaultRoot = amadeusVaultPath()): Promise<LaunchResult> {
  const launched: string[] = [];
  const touched: Record<string, TouchedDbs> = {};
  if (!hits.length) return { launched, touched };
  const busy = new Set<string>();
  const ran = new Set<string>();
  // 观察不叫模型,不用让位。走到 ran 里 = 和启用时一样烧冷却、推游标,看到的才是真实频率,转成启用后也不补做。
  for (const { t, ctx } of hits) {
    if (!t.observe) continue;
    await recordObserved(t, ctx);
    ran.add(t.id);
  }
  let runnable = hits.filter((h) => !h.t.observe);
  try {
    if (runnable.length && await anyUserRunActive()) {
      // 让位是为了不抢模型账号;直接提醒不叫模型,该响就响。
      runnable = runnable.filter((h) => h.t.actions?.length && h.t.actions.every((a) => a.type === 'remind' || a.type === 'send_message' && a.source === 'fixed'));
      if (!runnable.length) log('用户有进行中的 run,本轮让位');
    }
  } catch { runnable = []; }
  for (const { t, ctx } of runnable) {
    if (busy.has(t.id)) continue; // 同规则前一个 hit 已 busy:余下不跑,整条留到下轮
    try {
      if (t.actions?.length) {
        let replay = false;
        const r = await io.runActions(t, 'auto', ctx, vaultRoot, undefined, () => { replay = true; });
        if (r.ruleState === 'unknown') return { launched: [], touched: {}, rulesUnreadable: true };
        // 旧账本能阻止重放，但不含工具规则的内容版本，不能凭它给当前版本记一次触发。
        if (r.ruleState === 'changed' || (replay && r.steps.some(s => s.type === 'tool_call'))) {
          busy.add(t.id);
          delete touched[t.id];
          continue;
        }
        if (r.status === 'busy') {
          busy.add(t.id);
          log(`规则 ${t.id} 本轮有命中被单飞挡下,整条不 ack,下轮重来`);
          continue;
        }
        ran.add(t.id);
        for (const [p, touch] of Object.entries(r.touched)) {
          const acc = (touched[t.id] ??= {});
          acc[p] = mergeTouch(acc[p] ?? emptyTouch(), touch);
        }
      } else {
        const ok = await launchUnattendedRun({
          agentSlug: String(t.agentSlug || ''),
          clockId: clockExecutionId(t),
          triggerKey: t.id,
          title: String(t.desc),
          message: automationMessage(t),
          timeZone: 'timeZone' in t.cond ? t.cond.timeZone : undefined,
        });
        if (ok) ran.add(t.id);
        else {
          // 没起跑的 hit(在跑/无模型/agent 缺失)= 这行没被处理:整条不 ack,否则游标把它当成已消费(N-1 行被吞)。
          busy.add(t.id);
          log(`规则 ${t.id} 本轮有命中未起跑,整条不 ack,下轮重来`);
        }
      }
    } catch (e: any) {
      log(`规则 ${t.id} 启动失败:${e?.message || e}`);
    }
  }
  for (const id of ran) {
    // busy = 这条规则本轮有 hit 没跑成 → **不 ack 待处理游标**(整条留到下轮重来)。
    // ⚠️ M6(2026-09-02):从前这里连 `touched[id]` 一起删。那是两件事被连坐 —— 已跑成的那几个 hit
    // **真的写了表**,自写因果丢掉 = advanceSelfCursors 不推本规则自己的游标 = 下一 tick 把自己刚写的行
    // 当成外部事件再触发一次(纯动作链无冷却时就是自激)。「不 ack」与「合并自写因果」互不相干:
    // 前者管「没处理的行别当已消费」,后者管「处理过的写入别当别人的改动」,两者都要。
    if (busy.has(id)) continue;
    launched.push(id);
  }
  return { launched, touched };
}

function scheduleMessage(e: ScheduleEntry, due: Date): string {
  const when = scheduleTime(due, e.timeZone) + (e.repeat ? `, repeating every ${e.repeat}` : '');
  return (
    `[Automation] Scheduled task "${e.name}" is due (${when}). ` +
    'You are running unattended — do not ask the user questions; finish the task, verify the outcome before reporting it done, and summarize what you did.\n\n' +
    `Task: ${e.prompt || e.name}` +
    (e.description ? `\n\nContext: ${e.description}` : '')
  );
}

/** 每 tick 全局起跑帽:防「一次写入 N 条过期 auto 条目」的补发风暴;未起跑的不 mark,下轮续排。 */
const MAX_SCHEDULE_LAUNCHES_PER_TICK = 3;

/**
 * 评估全部 agent 的到期日程并启动(muse.ts tick 调用,与盯任务评估并列、同在 muse.enabled 闸之前)。
 * markEntryFired 只对**实际起跑**的条目(与 markTriggersFired 同语义)。
 */
export async function launchDueSchedules(now: Date = new Date()): Promise<void> {
  try {
    if (await anyUserRunActive()) { log('用户有进行中的 run,日程本轮让位'); return; }
  } catch { return; }
  let agents;
  try { agents = await listAgents(); } catch { return; }
  let budget = MAX_SCHEDULE_LAUNCHES_PER_TICK;
  for (const a of agents) {
    if (budget <= 0) { log(`本 tick 日程起跑帽(${MAX_SCHEDULE_LAUNCHES_PER_TICK})已满,余下顺延`); break; }
    // Muse 的到期条目**不走**这条管道:回灌进 Muse 自己的周期(muse.ts museDueSchedules → startCycle),
    // 一个会话、一份预算、同一套 kickoff 上下文;否则 `sched:muse:<row>` 自动化会话会绕开 Muse 的七道闸。
    if (a.slug === MUSE_AGENT_SLUG) continue;

    let due: ScheduleEntry[];
    try {
      const db = await loadSchedule(a.slug);
      if (!db) continue;
      due = dueHere(entriesOf(db), now); // 别的设备排的条目在那台跑(日历上云后两台都看得见)
    } catch { continue; }
    for (const e of due) {
      if (budget <= 0) break;
      try {
        const occurrence = nextScheduleOccurrence(e, now);
        if (!occurrence || occurrence > now) continue;
        const ok = await launchUnattendedRun({
          agentSlug: a.slug,
          expectedEntry: e,
          triggerKey: scheduleKey(a.slug, e.id),
          title: e.name,
          message: scheduleMessage(e, occurrence),
          timeZone: e.timeZone,
          occurrence: { entryId: e.id, originRunId: e.originRunId, owner: a.slug, dueAt: occurrence.toISOString() },
        });
        if (ok) {
          budget -= 1;
          await markEntryFired(a.slug, e.id, now, e);
        }
      } catch (err: any) {
        log(`日程 ${a.slug}:${e.id} 启动失败:${err?.message || err}`);
      }
    }
  }
}
