import { claimHeartbeat, effectiveHeartbeat, heartbeatStatus, readHeartbeat, type Advice } from './museHeartbeat.js';
import { queueHeartbeat, type HeartbeatLease } from '../core/heartbeatContext.js';
/**
 * Muse（后台常驻 Special Agent）—— 一直自动思考「现在能为用户做点什么」。
 *
 * 身份 = 文件夹系统 agent `~/.tangu/agents/muse/`（config.toml developer_instructions + SOUL.md 人格 +
 * 自己的 MEMORY.md/LOG，经 agentConfig.agentSlug 激活）：跨周期持久记忆，用户可像普通 agent 一样编辑其
 * 人格与指令。每周期的**动态**上下文（用户记忆快照、跨 agent 活动摘要、活动尾、近期会话标题、授权
 * 文件夹、TODO 去重提示、本次触发原因）经 `input.ephemeralHint` 走尾部 user 通道注入：**不落库、不回放**
 * （2026-09-14：它是 5k 字符的时点摘要，落库后每个后续周期都要重发 N 份陈旧副本，缓存与窗口双输）。
 * 落库的 kickoff 只剩一段同配置下逐字不变的短指令 —— 会话内回放于是是稳定前缀。
 * **每个周期一个新会话**（见 MUSE_SESSION_MAX_MESSAGES），运行态（lastCycleAt）落 ~/.tangu/muse-state.json（引擎自有状态域，**不在** Muse 可写的 agent 目录里）。
 *
 * 运行形态（2026-09-10 权限档改版）：每个周期 = 在隔离的 kind='muse' 会话里起一个 run（经 agentLoop）。
 * Muse 不再跑只读 planMode,而是像普通 agent 一样按**权限档**工作(cfg.mode,与普通 agent 的审批档对齐):
 *   ask   → approvalMode 'auto-edit' + approvalDeferral 'queue':Library/自己目录内自由;越界写/跑命令排进
 *           pending_approvals,用户批准后由引擎按原参数代执行(services/pendingApprovals.ts);
 *   agent → 同上,但先由默认 agent 代用户裁决一次(否决才排队);
 *   auto  → 'full-auto',allowedFolders 并入可写根。
 *   三档都把自己的 Space 目录(agents/muse/Space)并入可写根:Space 由 Muse 自己迭代,不该逐次审批。
 *   Space 自 11-08 起是宿主画的「今日简报」布局(space.json,经 muse_space 工具写;契约 contracts/museSpace.ts),
 *   从前那份自建插件 main.js 留在盘上、不再加载。
 * 工作区 = 自己的 Library(~/.tangu/agents/muse/Library;桌面 Agent Space 直接浏览),每日工作日志由本文件在
 * 周期结束时**机械**追加到 Library/Journal/<date>.md(不靠模型自觉)。对用户的出口 = add_muse_todo(顺手进收件箱)
 * + 收件箱回执;用户对 TODO / 待批的处理以 [feedback] / [approval] 行进它的 LOG(下周期 read_log 即见)。
 *
 * 触发(全内置):心跳 heartbeatMinutes(缺省 120 分钟,到点必起、安静也记一笔;比巡检细时巡检跟着缩)+ 自己 CALENDAR.db 的到期 auto 条目
 * (自触发 / Track,回灌本周期而非 automation 会话)+ 盯任务规则命中(museFired)。
 * 自重启=定时巡检拉起（每 supervisorPollMinutes 检测；没在跑且本窗口未超 maxRestartsPerWindow 即拉起）。
 * 受 activeHours（设备本地时）约束。仅本地形态（hostExec profile）；未启用/无模型/非本地 → 全 no-op。
 */
import { withoutPluginLines } from '../contracts/modeProvenance.js';
import { v4 as uuidv4 } from 'uuid';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { query, getOlderThanSql } from '../core/db.js';
import { deps } from '../seams/runtime.js';
import { commitMuseCycle, museOccurrences, pendingMuseEntries } from './museSchedule.js';
import { beginScheduledDelivery, pendingFileRetries } from './museScheduleDelivery.js';
import { failQueuedSchedule, scheduleInput, type MuseReceipt } from './agentScheduleExecution.js';
import { getRunForUser, setRunTerminalListener } from './runStore.js';
import { enqueueRun } from './agentLoop.js';
import { effectiveMuseConfig } from './effectiveMuse.js';
import { controlStamp } from './museControl.js';
import { loadSpecialAgentsConfig, legacyMusePrompt, isWithinActiveHours, buildTodoDedupHint, resolveBackgroundModelId, memoryUse, type MuseConfig } from './specialAgentsConfig.js';
import { MAX_STARTERS, starterHint } from './museStarters.js';
import { suggestionHint } from './museAutomationSuggestions.js';
import { MUSE_AGENT_SLUG, ensureMuseAgent, getAgent, listAgents, resolveMemorySlug } from '../agents/agentRegistry.js';
import { runWithAgentSlug, withoutRunContext } from '../seams/runContext.js';
import { DEFAULT_AGENT_SLUG, agentsDir, checkpointsDir, tanguHome } from '../core/tanguHome.js';
import { backgroundClientTag } from '../core/version.js';
import { displayText } from '../core/displayText.js';
import { quotaExhaustedText } from '../llm/retry.js';

import { loadSchedule, entriesOf, dueHere, markEntryFired, ensureEntry, validateEntryInput, type ScheduleEntry } from './agentSchedule.js';
import { L } from '../tui/i18n.js';
import { countPendingApprovals } from './pendingApprovals.js';
import { sendInboxMessage, stripTodoHeaders, MUSE_SENDER_ID } from '../tools/builtin/inboxSend.js';
import { inboxHint, postIntroCard, postObservedRuleCards, recommendHint } from './museCards.js';
import { MUSE_ONBOARDING_DAILY_CAP, MUSE_ONBOARDING_MS, ensureMuseOnboarding, onboardingActive, readMuseOnboarding } from './museState.js';
import { readActivityLines, readUserActivityStamps, activityRhythm, activitySince, parseActivityTs, type ActivityRhythm } from './userActivity.js';
import { notRemoteTaintedSql } from './remoteTaint.js';
import { museStateFile, readLastCycleAt, readMuseSessionId, patchMuseState, getMuseSleep, setMuseSleep, readSpaceLayoutToldAt, type MuseSleep } from './museState.js';
import { loadTriggers, peekTriggers, evaluateTriggers, markTriggersFired, triggerEpoch, disableTriggers, disableTriggersWithReasons, buildTriggerKickoff, type MuseTrigger, type EventCursor, type DbLike } from './museTriggers.js';
import { loadCursors, setCursors, pruneCursors } from './dbCursors.js';
import { readDbOrNull } from './amadeusDb.js';
import { amadeusVaultPath } from '../tools/builtin/amadeus.js';
import { launchAutomationTriggers, launchDueSchedules, advanceSelfCursors } from './automation.js';
import { drainAutomation, isAgentRule } from './automationDrain.js';
import { quotaLetterFacts, settleAutomationQuota } from './automationQuota.js';
import { buildCarry, catchUpNote, currentPause, dbTimeMs, isBlocked, liveOwedRules, noteOwed, notePauseLaunch, roundQuotas, settleQuota, shouldResume, splitOwed, type MuseCarry, type Pause } from './museQuota.js';
import type { QuotaPauseView, RoundQuota } from '../contracts/quotaPause.js';
import { remoteLocked } from './remoteLock.js'; // P1-K2
import { noteRemoteEntriesCarried } from './remoteCreated.js'; // P1-K2
import { ledger } from './telemetryLedger.js';
import { beginMuseCache, clearMuseCache, museCacheDue, refreshMuseCache } from './museCacheKeepalive.js';
import { museCycleStarted, museCycleFinished, museUsage } from './museTelemetry.js';
import { museLibraryDir, museSpaceDir } from './museSpace.js';
import { backgroundLanguage, languagePath, languageRule, type BackgroundLanguage } from './backgroundLanguage.js';

let timer: ReturnType<typeof setTimeout> | null = null;
import { runTagContext, textForThisDevice } from './deviceTagContext.js';
let kickTimer: ReturnType<typeof setTimeout> | null = null;
let windowStartMs = 0;
let restartsThisWindow = 0;
let lastCycleAt = 0;
let lastError: string | null = null;
let lastRunning = false;
let currentSessionId: string | null = null;
/** 上一周期的 run:终态后写一行 Journal(靠 run 终态 → kickMuse → tick 起始 flushJournal)。进程重启即丢(该周期无日志行,可接受)。 */
/** Space 目录内容戳(周期收尾刷新;桌面按它变了才重载 Muse 的插件)。0 = 尚未计算。 */
let spaceStamp = 0;
let pendingJournal: { runId: string; sessionId: string; trigger: string; mode: string; startedAt: number } | null = null;
/** 面板上点了「叫醒」(11-08,Muse Space 右栏方案 B):下一次巡检当作到点 —— 清掉它自己定的休眠、不看心跳间隔与运行时段,
 *  直接起一轮(trigger = 'manual')。额度、每窗口次数、让位(用户有 run 在跑)、急停照守:让位 / 急停挡住的留着等下一次巡检,
 *  额度 / 次数 / 停用 / 没模型挡住的作废,原因写进 wakeBlocked 给面板说清。只在内存:引擎重启即丢,用户再点一次。 */
let wakeRequestedAt = 0;
export type MuseWakeBlock = 'locked' | 'userActive' | 'budget' | 'restartCap' | 'disabled' | 'noModel';
let wakeBlocked: MuseWakeBlock | null = null;
/** 叫醒作废(挡住它的不会自己消失):清掉请求,留下原因。 */
function dropWake(why: MuseWakeBlock): void {
  if (!wakeRequestedAt) return;
  wakeRequestedAt = 0;
  wakeBlocked = why;
}

/** Muse 的工作区 = 自己的 Library(桌面 Muse Space 读的就是它);Space 目录 = 今日简报的布局(space.json,11-08 起;
 *  从前是一个自建桌面插件 manifest.json + main.js,现在 main.js 留在盘上、宿主不再加载)。两个目录住在 museSpace.ts:
 *  muse_space 工具要用,而工具不能 import 本文件(经 agentLoop → registry 成环)。 */
export { museLibraryDir, museSpaceDir };
export function museJournalPath(date = localDate()): string {
  return path.join(museLibraryDir(), 'Journal', `${date}.md`);
}

/** Muse 的运行态落盘(muse-state.json:lastCycleAt + set_next_wake 定的休眠)——实现与安全边界见 museState.ts。
 *  lastCycleAt 只住内存时**每次启动 app 都会在 15s 后必跑一个周期**(§3.4),开机频繁的用户等于把心跳配置架空。 */
export { museStateFile, readLastCycleAt };
export async function writeLastCycleAt(ms: number, sessionId?: string): Promise<void> {
  try { await patchMuseState({ lastCycleAt: ms, ...(sessionId ? { sessionId } : {}) }); } catch (e: any) { log(`写 muse-state.json 失败:${e?.message || e}`); }
}
/** 进程内只读一次(tick 与 museStatus 都等它:桌面每 4s 轮询 status,比首个 tick 早 15 秒)。 */
let stateLoad: Promise<void> | null = null;
function loadMuseState(): Promise<void> {
  if (!stateLoad) {
    stateLoad = (async () => {
      const v = await readLastCycleAt();
      if (v > lastCycleAt) lastCycleAt = v;
      // 活动会话指针(每个周期一个新会话):盘上记的那个还在库里才认,否则回落到按 created_at 查
      const sid = await readMuseSessionId();
      if (sid && !currentSessionId) {
        const ok = await query<any[]>(`SELECT 1 FROM chat_sessions WHERE id = ? AND kind = 'muse' LIMIT 1`, [sid]).catch(() => []);
        if (ok?.length && !currentSessionId) currentSessionId = sid;
      }
    })();
  }
  return stateLoad;
}
export function localDate(d = new Date()): string {
  const p = (x: number): string => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function localTime(d = new Date()): string {
  const p = (x: number): string => String(x).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 周期 run 的 agentConfig(纯函数,按权限档合成;单测钉三档)。
 *  agentThinking = muse 这个文件夹 agent 自己 config.toml 里的思考档(startCycle 读进来):
 *  用户显式设过就尊重他的,没设才用后台缺省。 */
export function museAgentConfig(cfg: MuseConfig, agentThinking?: string): Record<string, unknown> {
  const base = {
    muse: true,
    planMode: false,
    execMode: 'host',
    agentSlug: MUSE_AGENT_SLUG,
    cwd: museLibraryDir(),
    // 后台周期缺省思考·中(09-19 用户拍板,全端档位缺省统一为中;此前 D3 09-14 定的是低,理由是「找 1-3 件值得做的事是判断题,
    // medium 只是多烧推理 token」)。代价要知道:周期受 maxTokensPerWindow 的 5 小时预算约束,推理 token 计入其中 → 同样预算下
    // 能起的周期变少;想省就在 Muse 的详情页把思考档调回低。
    // ⚠️ agentActivation 只在 agentConfig **没有**该字段时才用 def 的值,所以这里必须自己先合一次,
    // 否则硬写缺省值 = 静默压过用户在 config.toml 里的 model_reasoning_effort。
    thinkingLevel: agentThinking || 'medium',
    maxIterations: cfg.maxIterationsPerCycle,
    maxIterationsSource: 'muse', // 收尾提示 / context_info 点名来源:Muse 每周期轮数,不是会话 /loop
    automationOrigin: MUSE_AGENT_SLUG, // 活动行 o=muse:自己写的 agent.edit 不唤醒盯自己的规则
  };
  if (cfg.mode === 'auto') return { ...base, approvalMode: 'full-auto', extraRoots: [museSpaceDir(), ...cfg.allowedFolders.slice(0, 8)] };
  return { ...base, approvalMode: 'auto-edit', approvalDeferral: cfg.mode === 'agent' ? 'agent' : 'queue', extraRoots: [museSpaceDir()] };
}

/** Journal 行(纯函数,单测钉格式)。note 折成单行、截 120 字。 */
export function formatJournalLine(x: { time: string; mode: string; trigger: string; tokens: number; files: number; status: string; note: string; sleep?: string }): string {
  const note = displayText(x.note, 120);
  const sleep = x.sleep ? ` · sleep → ${displayText(x.sleep, 140)}` : '';
  return `- ${x.time} · ${x.mode} · ${displayText(x.trigger, 80)} · tokens ${x.tokens} · files ${x.files} · ${x.status}${sleep}${note ? ` · ${note}` : ''}`;
}

async function ensureMuseDirs(): Promise<void> {
  await fs.mkdir(path.join(museLibraryDir(), 'Journal'), { recursive: true });
  await fs.mkdir(museSpaceDir(), { recursive: true });
}

/** 追加一行到当日 Journal(文件不存在先写标题)。绝不抛。 */
export async function appendMuseJournal(line: string, date = localDate()): Promise<void> {
  try {
    await ensureMuseDirs();
    const p = museJournalPath(date);
    let exists = true;
    try { await fs.access(p); } catch { exists = false; }
    await fs.appendFile(p, (exists ? '' : `# ${date}\n\n`) + line + '\n', 'utf8');
  } catch (e: any) {
    log(`写 Journal 失败:${e?.message || e}`);
  }
}

/** 检查点 manifest 里本 run 真写过的文件数(run_bash 不在内,与 checkpoints.ts 同口径)。 */
async function filesTouched(sessionId: string, runId: string): Promise<number> {
  try {
    const m = JSON.parse(await fs.readFile(path.join(checkpointsDir(), sessionId, runId, 'manifest.json'), 'utf8'));
    return Array.isArray(m?.entries) ? m.entries.filter((e: any) => !e?.skipped).length : 0;
  } catch { return 0; }
}

/** Space 目录的「内容戳」= 目录内文件的最大 mtime(至多看 200 个条目;跳过点文件与 node_modules)。目录不存在 → 0。
 *  刻意不监听文件:Muse 一个周期里 manifest.json 与 main.js 是两次工具调用,中途求值必是半成品;周期收尾统一刷新一次。 */
export async function spaceDirStamp(dir = museSpaceDir()): Promise<number> {
  let max = 0;
  let seen = 0;
  const walk = async (d: string): Promise<void> => {
    let ents: import('node:fs').Dirent[] = [];
    try { ents = await fs.readdir(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (seen++ >= 200) return;
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) { await walk(p); continue; }
      if (!e.isFile()) continue;
      try { max = Math.max(max, Math.floor((await fs.stat(p)).mtimeMs)); } catch { /* 刚被删 → 忽略 */ }
    }
  };
  await walk(dir);
  return max;
}

/** 上一周期若已终态 → 写 Journal 行(tick 起始调;run 终态会 kickMuse)。 */
async function flushJournal(): Promise<void> {
  const pj = pendingJournal;
  if (!pj) return;
  try {
    const rows = await query<any[]>(`SELECT status, tokens_total, assistant_message_id, updated_at FROM agent_runs WHERE id = ? LIMIT 1`, [pj.runId]);
    const run = rows?.[0];
    if (!run || run.status === 'queued' || run.status === 'running') return;
    pendingJournal = null;
    if (run.status !== 'done') clearMuseCache();
    noteCycleEnd(pj, run);
    let note = '';
    if (run.assistant_message_id) {
      const m = await query<any[]>(`SELECT content FROM chat_messages WHERE id = ? LIMIT 1`, [run.assistant_message_id]).catch(() => []);
      note = String(m?.[0]?.content || '');
    }
    // 这个周期里定的休眠(setAt 落在周期开始之后)记进同一行:用户翻 Journal 能看到「为什么这几个钟头没动静」。
    const slept = await getMuseSleep().catch(() => null);
    const sleep = slept && slept.setAt >= pj.startedAt ? `${localTime(new Date(slept.until))} (${slept.reason})` : '';
    await appendMuseJournal(formatJournalLine({
      time: localTime(new Date(pj.startedAt)), mode: pj.mode, trigger: pj.trigger,
      tokens: Number(run.tokens_total) || 0, files: await filesTouched(pj.sessionId, pj.runId),
      status: String(run.status), note, sleep,
    }), localDate(new Date(pj.startedAt)));
    spaceStamp = await spaceDirStamp().catch(() => spaceStamp); // 周期收尾:Space 变了桌面才重载插件
  } catch (e: any) {
    log(`flushJournal 失败:${e?.message || e}`);
  }
}

/** 周期收尾的计数(遥测账本):结果、token、耗时(run 最后一次更新 − 周期开始)、没产出的周期。 */
function noteCycleEnd(pj: { runId: string; startedAt: number }, run: { status: string; tokens_total: unknown; updated_at: unknown }): void {
  const status = String(run.status);
  if (status === 'done') ledger.inc('daily_muse', 'cyclesDone');
  else if (status === 'failed') ledger.inc('daily_muse', 'cyclesError');
  else if (status === 'aborted') ledger.inc('daily_muse', 'cyclesAborted');
  ledger.inc('daily_muse', 'cycleTokens', { n: Math.max(0, Math.floor(Number(run.tokens_total) || 0)) });
  const end = dbTimeMs(run.updated_at);
  if (Number.isFinite(end) && end >= pj.startedAt) ledger.inc('daily_muse', 'cycleMs', { n: Math.floor(end - pj.startedAt) });
  if (museCycleFinished(pj.runId) === 0) ledger.inc('daily_muse', 'cyclesSilent');
}

/** digest 档:进入新的一天后,把前一天的 Journal 作为日报投递一次(标记文件防重发;urgent=走通道)。 */
async function sendDailyDigestIfDue(cfg: MuseConfig, userId: string): Promise<void> {
  if (cfg.notify !== 'digest') return;
  try {
    const y = localDate(new Date(Date.now() - 86_400_000));
    const marker = path.join(museLibraryDir(), 'Journal', '.digest-sent');
    let sent = '';
    try { sent = (await fs.readFile(marker, 'utf8')).trim(); } catch { /* 首次 */ }
    if (sent >= y) return;
    let body = '';
    try { body = await fs.readFile(museJournalPath(y), 'utf8'); } catch { /* 那天没跑 → 不标记,明天再看(空日不发) */ }
    if (!body.trim()) return;
    // 替用户标已读不单独发消息,日报里一行带过(方案:自动标不打扰)
    const cut = new Date(Date.now() - 86_400_000).toISOString().slice(0, 19).replace('T', ' ');
    const marked = await query<any[]>(`SELECT COUNT(*) AS n FROM inbox_messages WHERE user_id = ? AND read_by = 'muse' AND read_at >= ?`, [userId, cut]).catch(() => []);
    const n = Number(marked?.[0]?.n) || 0;
    const line = n ? `\n\nMarked ${n} inbox message${n > 1 ? 's' : ''} as read for you.` : '';
    const r = await sendInboxMessage(userId, { title: `Muse · ${y}`, body: (stripTodoHeaders(body).slice(0, 3900) + line), senderId: MUSE_SENDER_ID, urgent: true });
    if (r.ok) { ledger.inc('daily_muse', 'digestSent'); await fs.writeFile(marker, y, 'utf8'); } // 频控/落库失败不标记,下个 tick 重试
  } catch (e: any) {
    log(`日报投递失败:${e?.message || e}`);
  }
}

/** Muse 自己 CALENDAR.db 的到期 auto 条目(自触发 / Track)。 */
export async function museDueSchedules(now = new Date()): Promise<ScheduleEntry[]> {
  const db = await loadSchedule(MUSE_AGENT_SLUG);
  const due = db ? dueHere(entriesOf(db), now) : []; // 别的设备排的在那台跑
  // 批准 TODO 建的条目(description = `todo <id>`)只在那条 TODO 真是 injected 时放行:批准路由「先落条目、后改状态」,
  // 两步之间的孤儿条目要等重试把状态改成 injected 才生效;TODO 被忽略了也就不跑。查不到 = 一条都不放(Codex 09-11 P1)。
  const ids = due.map((e) => MUSE_TODO_ENTRY.exec(e.description)?.[1]).filter((x): x is string => !!x);
  if (!ids.length) return due;
  let live = new Set<string>();
  try {
    const rows = await query<any[]>(`SELECT id FROM muse_todos WHERE status = 'injected' AND id IN (${ids.map(() => '?').join(',')})`, ids);
    live = new Set((rows || []).map((r) => String(r.id)));
  } catch { /* fail closed */ }
  return due.filter((e) => { const m = MUSE_TODO_ENTRY.exec(e.description); return !m || live.has(m[1]); });
}
const MUSE_TODO_ENTRY = /^todo ([A-Za-z0-9_-]{1,64})$/;

// ── 每周装备巡检(10-04 用户定「让 Muse 检查最近的工具和技能调用,看能不能降本增效」)────────────────────────
// 一条播种进 Muse 自己 CALENDAR.db 的周期条目:到期时走既有的「自己的日程 → 本周期 kickoff」管道,没有新机制。
// Muse 巡检完当场代收(10-04 用户定「有风险的才需要确认,没有风险的可以做」):收起随时可撤、定义仍可按需加载,不出卡片、不等用户点。
// 能收什么不听模型的:manage_harness propose 那一支由代码重算名单、一周一批、对方拿回来过的不再收(见 manageHarness / loadoutUsage)。
// 痕迹:各 agent「成长 › 进化」里标着「Muse 代为收起」的条目(可撤)+ Muse 自己日志里的一行。条目用户可在 Muse 的日程里改期或删掉 —— 删掉就不再巡检。
const LOADOUT_REVIEW_NAME = { zh: '每周装备巡检', en: 'Weekly loadout review' };
/** 条目的 prompt(模型读,英文)。同时是幂等匹配的依据之一。 */
export const LOADOUT_REVIEW_PROMPT =
  'Weekly loadout review (keep this weekly entry; do not remove it). Call review_loadout with days 30. It reports, per agent, which always-loaded tools and listed skills went unused in the user\'s own sessions, and which of them it suggests shelving this time. ' +
  'If it says there is not enough data, or nothing stands out (under about 3 KB of unused definitions for an agent is not worth acting on), end this item quietly: no change, no todo, no message. ' +
  'Otherwise shelve the suggested items for each agent yourself, now: follow the "Steps for whoever runs this review" paragraph that review_loadout prints at the bottom of its report, one manage_harness call per agent, with exactly the tools and skills on that agent\'s "Suggested … this time" lines. Add no other item, even one the report mentions elsewhere, and leave out agents marked as not judgeable. ' +
  'Shelving only moves a definition to the load-on-demand catalog (the tool or skill still works) and the agent or the user can undo it, so it needs no confirmation: do not file a todo for it and do not ask. ' +
  'Then record one line with log_event: which agents, and how many tools and skills were shelved for each. Change nothing else on any agent, and never remove a capability.';
const LOADOUT_REVIEW_MARKER = '.seeded-loadout-review-v1';

/** 把「每周装备巡检」条目播种进 Muse 的日程:**只播一次**(标记文件在 Muse 的文件夹里)—— 用户删掉条目后不再补种。
 *  锚点 = 今天(本地):第一次巡检在下一个放行的巡检周期就跑(库里本来就有历史用量),之后每 7 天一次。 */
export async function seedLoadoutReviewOnce(now = new Date()): Promise<boolean> {
  const marker = path.join(agentsDir(), MUSE_AGENT_SLUG, LOADOUT_REVIEW_MARKER);
  try { await fs.access(marker); return false; } catch { /* 还没播过 */ }
  const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const v = validateEntryInput({
    name: L(LOADOUT_REVIEW_NAME.zh, LOADOUT_REVIEW_NAME.en), date, repeat: '7d', auto: true, prompt: LOADOUT_REVIEW_PROMPT,
    description: L('看各 Agent 最近 30 天的工具 / 技能用量,把一直没用到的收起(随时可在它的「进化」里撤销);不想要可以直接删掉这条。', 'Checks each agent\'s tool and skill usage over the last 30 days and shelves what went unused (undo it any time under that agent\'s Evolution tab). Delete this entry to stop it.'),
  }, { slug: MUSE_AGENT_SLUG });
  if (!v.ok) throw new Error(v.error);
  const names = new Set(Object.values(LOADOUT_REVIEW_NAME));
  const r = await ensureEntry(MUSE_AGENT_SLUG, v.value, (e) => names.has(e.name) || e.prompt === LOADOUT_REVIEW_PROMPT, 'Muse');
  if (!r.ok) throw new Error(r.error);
  await fs.writeFile(marker, now.toISOString(), 'utf-8');
  return r.created;
}

// A calendar entry saved in the editor has no originating run. Keep seeded
// maintenance and self-authored reminders under the autonomy guard.
export async function userCalendarEntries(due: ScheduleEntry[], user: string) {
  const result: ScheduleEntry[] = [];
  for (const e of due) {
    if (e.prompt === LOADOUT_REVIEW_PROMPT) continue;
    if (!e.originRunId || MUSE_TODO_ENTRY.test(e.description)) {
      result.push(e);
      continue;
    }
    try {
      const run = await getRunForUser(e.originRunId, user);
      if (!run?.input) continue;
      const origin = scheduleInput(run.input);
      if (origin.userMessageId && !origin.background && !origin.agentConfig?.automationOrigin && !origin.scheduleOccurrence)
        result.push(e);
    } catch { /* unknown provenance cannot exempt an autonomous request */ }
  }
  return result;
}

function scheduleKickoff(due: ScheduleEntry[], slots: MuseReceipt[]): string {
  if (!due.length) return '';
  return (
    '\n\n[Scheduled tasks due now] Handle each separately. Keep the calendar receipt. For a requested file, verify it and use deliver_scheduled_file with its occurrence_id and Library path instead of inbox_send. Do not repeat a delivery or DM when retrying. Respect quiet preferences.\n' +
    due.map((e, i) => `- [occurrence_id=${slots[i].occurrenceId}] ${slots[i].summary}${e.repeat ? ` (every ${e.repeat})` : ''}: ${e.prompt || e.name}${e.description ? ` — context: ${e.description.slice(0, 300)}` : ''}`).join('\n')
  );
}

function tierKickoff(cfg: MuseConfig): string {
  const lib = museLibraryDir();
  const common = `Your workspace is your Library (${lib}): keep drafts, notes, plugin drafts and your daily journal (Journal/<date>.md) there — the user can browse it in the app. `;
  // 10-19:Windows 上 Muse 拿 run_bash 的 dir / findstr 读自己的 LOG 和 Library,ask 档每条都排成一张等用户的审批卡。
  // 看 / 读 / 搜文件的工具本来免审批,这句把它们点出来。
  const reads = ' For work requiring approval, invoke the intended tool once to submit the request; saying it needs approval does not queue anything. Only a deferred tool result means it was queued. To look at files (your log, Library and Journal included) use list_dir, read_file, glob_files, search_files or read_log — no approval needed, while run_bash commands usually wait for approval.';
  // 「Space 目录免审」必须写进档位句本身:09-27 实机 Muse 只读到「Library 免审、别处排队」,把 Space 当成「Library 外」
  // 等批准(实际 extraRoots 三档都放行),于是只敢改文案。
  if (cfg.mode === 'auto') {
    return common + 'Permission tier: auto — you have full autonomy inside the authorized folders and your Space folder; every file edit is checkpointed so the user can rewind, but still avoid destructive or external actions.';
  }
  if (cfg.mode === 'agent') {
    return common + 'Permission tier: agent — writes inside your Library and your Space folder are free; writing anywhere else or running shell commands is first judged by the user\'s default agent on their behalf, and queued for the user if declined. Never retry a deferred action in this cycle.' + reads;
  }
  return common + 'Permission tier: ask — writes inside your Library and your Space folder are free; writing anywhere else or running shell commands is queued for the user\'s approval (the outcome shows up in your log next cycle as an [approval] entry). Never retry a deferred action in this cycle.' + reads;
}

function log(msg: string): void {
  try { deps().host.log(`[muse] ${msg}`); } catch { console.log(`[muse] ${msg}`); }
}
function isLocal(): boolean {
  try { return !!deps().profile.capabilities.hostExec; } catch { return false; }
}
export function museUserId(): string {
  return process.env.TANGU_USER_ID || 'local';
}
function nowHour(): number {
  return new Date().getHours();
}

/** 轮换阈值 = 1:会话里一有消息就换 → **每个周期一个新会话**(2026-09-27;09-14 C1a 定的是攒满 30 条)。
 *  30 条时每个周期都把之前所有周期的对话连工具结果整段回放:实机开局上下文从 ~2.3 万 token 一路涨到 17–20 万,
 *  而心跳间隔 2 小时、提示缓存撑不到下一轮 → 每个周期第一次调用就把这整段按未命中计费(24 个周期平均 ~15 万计费,
 *  八成是在重放昨天的活动日志 / 旧 main.js / 技能全文)。连续性本来就不靠对话历史:kickoff 第一步 read_log
 *  (每周期都有 log_event)、Journal、MEMORY、TODO 去重提示、[feedback]/[approval] 行。空会话(周期没写出消息就失败)照常复用。
 *  ponytail: 留着轮换机制而不是删掉 —— 真要让间隔很近的规则周期共享上下文,把这个数调大即可。
 *  仪器:live 台架 muse 场景的「开局上下文 周期1→周期2」(旧行为 ×2.6,判据 ≤ ×1.5)。 */
export const MUSE_SESSION_MAX_MESSAGES = 1;

/** 纯函数(单测钉):这个会话该退休了吗。 */
export function shouldRotateMuseSession(messageCount: number): boolean {
  return messageCount >= MUSE_SESSION_MAX_MESSAGES;
}

/** 当前活动的 Muse 会话 = **最新**的那行(轮换后老会话留在库里只作历史,不再写入)。
 *  museStatus / tick 都经本函数取,桌面 MuseView 读的是 museStatus().sessionId —— 「活动指针」只此一处。 */
export async function getMuseSessionId(userId: string): Promise<string | null> {
  const rows = await query<any[]>(
    `SELECT id FROM chat_sessions WHERE user_id = ? AND kind = 'muse' ORDER BY created_at DESC LIMIT 1`,
    [userId],
  );
  return rows[0]?.id || null;
}

async function messageCount(sessionId: string): Promise<number> {
  const rows = await query<any[]>(`SELECT COUNT(*) AS n FROM chat_messages WHERE session_id = ?`, [sessionId]);
  return Number(rows?.[0]?.n) || 0; // PG 回字符串、SQLite 回数字
}

/** 活动会话;不存在或已攒满 → 开一个新的(标题恒 'Muse':kind='muse' 不进会话列表,重名不可见)。export 供单测钉轮换边界。 */
export async function ensureMuseSession(userId: string, modelId: string): Promise<string> {
  const existing = await getMuseSessionId(userId);
  if (existing && !shouldRotateMuseSession(await messageCount(existing).catch(() => 0))) return existing;
  const id = uuidv4();
  await query(
    `INSERT INTO chat_sessions (id, user_id, app_id, title, model_id, kind) VALUES (?, ?, ?, 'Muse', ?, 'muse')`,
    [id, userId, deps().profile.appId, modelId],
  );
  if (existing) log(`会话 ${existing} 已满 ${MUSE_SESSION_MAX_MESSAGES} 条,轮换到 ${id}`);
  return id;
}

/** 该用户**任何** Muse 会话里有没有排队/运行中的 run。每个周期一个新会话(09-27)后不能只查「最新那行」:
 *  本地 SQLite 的 created_at 只到秒,同一秒建的两个会话谁算最新不确定,会漏看正在跑的那个 → 重复起周期。
 *  孤儿 running 行由引擎重启时的 failStaleRuns / recoverQueuedRuns 收掉,不会把 Muse 永久卡住(同 anyUserRunActive)。 */
export async function anyMuseRunActive(userId: string): Promise<boolean> {
  const rows = await query<any[]>(
    `SELECT 1 FROM agent_runs r JOIN chat_sessions s ON s.id = r.session_id
     WHERE s.kind = 'muse' AND s.user_id = ? AND r.status IN ('queued', 'running') LIMIT 1`,
    [userId],
  );
  return !!rows.length;
}

/** 毛 prompt 上限 = maxTokensPerWindow × 本因子。09-11 实测毛量/计费量 ≈ 3.4–6.7 倍,取 6:典型周期下
 *  仍是计费闸先到(行为不变),只有「命中率变好 → 计费掉下去 → 周期变多」时毛量闸才接手。
 *  ponytail: 不给它单独的配置项 —— 用户只该拨一个预算旋钮(maxTokensPerWindow),这条跟着它按比例走。 */
const GROSS_TOKENS_FACTOR = 6;

/** 该用户**全部** Muse 会话最近 windowHours 小时内的两个量:
 *    billable = Σ 逐次 LLM 调用的 (prompt − cached) + completion —— 成本口径,对应 maxTokensPerWindow;
 *    gross    = Σ prompt —— 毛量口径(缓存命中照算),对应 grossCap:命中率越好 billable 越小、周期越多,
 *               毛量却照涨(每次仍要把整份上下文送上去),只按计费量封顶挡不住「一段时间反复唤醒」。
 *  按 kind='muse' AND user_id 计而不是单个会话:09-14 起会话会轮换,只算活动会话 = 换一次会话预算清零。
 *  取自 agent_run_events 的 usage 事件(每次调用落库,删会话才清;跨进程重启不丢)。不用 agent_runs.tokens_total:
 *  它把每轮重发、命中前缀缓存的 prompt 全额累加。09-11 live 台架两次实测:10 轮周期毛量 ~31 万(计费 ~4.6 万)、
 *  9 轮周期 20.9 万(计费 6.1 万);且它只在 done/超额时写,失败·中止的 run 记 0。
 *  窗口按事件时间(花钱的时刻)。单 run 失控另由 TANGU_MAX_RUN_COST 兜底,此处只算「一段时间反复唤醒」的累计。
 *  ponytail: 缓存读并非免费(约标价 1/10);要计它就在 billableTokens 里给 cached 加权。 */
export async function tokensInWindow(userId: string, windowHours: number, legacyOnly=false): Promise<{ billable: number; gross: number }> {
  // NOT(older than) = 落在窗口内;created_at 有默认值不为空。方言经 getOlderThanSql(限定列名原样内插)。
  const within = `NOT (${getOlderThanSql('e.created_at', Math.round(windowHours * 60))})`;
  const rows = await query<any[]>(
    `SELECT e.payload FROM agent_run_events e JOIN agent_runs r ON r.id = e.run_id
     JOIN chat_sessions s ON s.id = r.session_id
     WHERE s.kind = 'muse' AND s.user_id = ? AND e.type = 'usage' AND ${within}`,
    [userId],
  );
  return rows.reduce(
    (acc, row) => {
      const u = usageOf(row.payload);
      if(legacyOnly && u?.superReceipt)return acc;
      acc.billable += billableTokens(u);
      acc.gross += num(u?.prompt);
      return acc;
    },
    { billable: 0, gross: 0 },
  );
}

/** payload 在 PG 回对象、SQLite 回 JSON 串;坏行 → null(按 0 计)。 */
function usageOf(payload: any): any {
  if (typeof payload !== 'string') return payload;
  try { return JSON.parse(payload); } catch { return null; }
}
function num(v: any): number {
  return Math.max(0, Number(v) || 0);
}

/** 单条 usage 事件的计费 token:缓存命中的 prompt 不计(Anthropic 的 prompt 已含 cache_write,照计)。
 *  只看 prompt/cached/completion 三个字段 —— completion 已含推理 token,另加 reasoningTokens 就是重复计。 */
function billableTokens(u: any): number {
  return Math.max(0, num(u?.prompt) - num(u?.cached)) + num(u?.completion);
}

/** 是否有任何**用户**会话的 run 正在排队/运行——后台 Muse 据此让位，避免与用户抢同一模型账号/速率。 */
async function anyUserRunActive(): Promise<boolean> {
  const rows = await query<any[]>(
    `SELECT 1 FROM agent_runs r JOIN chat_sessions s ON s.id = r.session_id
     WHERE r.status IN ('queued', 'running') AND s.kind = 'user' LIMIT 1`,
  );
  return !!rows.length;
}

/** 自 sinceMs（epoch ms）以来该用户的 user 会话是否有新消息。sinceMs=0（冷启动/重启）→ 视为有活动、放行。 */
async function userActivitySince(userId: string, sinceMs: number): Promise<boolean> {
  if (!sinceMs) return true;
  const rows = await query<any[]>(
    `SELECT 1 FROM chat_messages m JOIN chat_sessions s ON s.id = m.session_id
     WHERE s.user_id = ? AND s.kind = 'user' AND m.timestamp > ? LIMIT 1`,
    [userId, sinceMs],
  );
  return !!rows.length;
}

/** 用户自 sinceMs 起有没有**任何**动作:用户会话的新消息,或应用内活动日志的用户行(引擎后台写的 o= 行不算)。
 *  set_next_wake 的「用户一动就醒」与 kickoff 的安静提示共用。活动行是分钟精度:与 sinceMs 同一分钟的行不算。 */
async function userActiveSince(userId: string, sinceMs: number, minuteLines?: number): Promise<boolean> {
  if (await userActivitySince(userId, sinceMs)) return true;
  if (!sinceMs) return true;
  const days = Math.ceil((Date.now() - sinceMs) / 86_400_000) + 1;
  try { return activitySince(await readUserActivityStamps(Math.min(days, 3)), sinceMs, minuteLines); } catch { return false; }
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** 作息简报(纯函数,单测钉):按本地小时的活动天数 + 最近一次活动 + 现在几点。给 Muse 判断「该不该睡、睡到几点」。 */
export function buildRhythmHint(r: ActivityRhythm, now: Date, days: number): string {
  const head = `\n\n[User rhythm — from the in-app activity log, last ${days} days]\nLocal time now: ${WEEKDAYS[now.getDay()]} ${localTime(now)}.`;
  if (!r.activeDays || !r.last) return `${head} No user activity recorded in this period.`;
  const last = parseActivityTs(r.last);
  const mins = Math.max(0, Math.round((now.getTime() - last.getTime()) / 60_000));
  const ago = mins >= 1440 ? `${Math.floor(mins / 1440)}d ${Math.floor((mins % 1440) / 60)}h` : `${Math.floor(mins / 60)}h ${mins % 60}m`;
  const lastDay = localDate(last) === localDate(now) ? '' : `${WEEKDAYS[last.getDay()]} `;
  const hours = r.hourDays.map((n, h) => `${String(h).padStart(2, '0')}:${n}`).join(' ');
  return `${head} Last user activity: ${lastDay}${localTime(last)} (${ago} ago).\n` +
    `Days with activity by local hour, out of ${r.activeDays} active days: ${hours}`;
}

async function rhythmHint(): Promise<string> {
  try { return buildRhythmHint(activityRhythm(await readUserActivityStamps(14)), new Date(), 14); } catch { return ''; }
}

/**
 * 心跳闸(纯函数,单测钉):没到点 → not_due;到点但 Muse 睡着 → asleep;到点且醒着(或休眠已过期)→ due。
 * 「用户回来了就醒」在调用方每个巡检先判、清掉休眠再进这里;休眠只挡心跳,规则命中 / 到期日程另判,不经这里。
 */
export function heartbeatDecision(x: {
  heartbeatMinutes: number; lastCycleAt: number; now: number; sleep: MuseSleep | null;
}): 'not_due' | 'due' | 'asleep' {
  if (x.heartbeatMinutes <= 0 || x.now - x.lastCycleAt < x.heartbeatMinutes * 60_000) return 'not_due';
  return !x.sleep || x.now >= x.sleep.until ? 'due' : 'asleep';
}

/** 休眠中被规则 / 日程叫醒时的提示:别把这当成一次完整巡视,处理完就收,休眠照旧。 */
function sleepNote(sleep: MuseSleep | null, trigger: string): string {
  if (!sleep || trigger === 'heartbeat') return '';
  const until = new Date(sleep.until);
  return `\n\n(You set yourself to sleep until ${localTime(until)}${localDate(until) === localDate() ? '' : ' tomorrow'} — "${displayText(sleep.reason, 120)}". ` +
    `This cycle was triggered by ${displayText(trigger, 80)}: handle that, keep it short; your sleep stays in effect unless you change it with set_next_wake.)`;
}

/** 取该用户近期 TODO（pending + 已处理/驳回）拼成去重提示，注入 Muse 系统提示。失败 → 空串。 */
async function existingTodoHint(userId: string): Promise<string> {
  try {
    const rows = await query<any[]>(
      `SELECT title, status FROM muse_todos WHERE user_id = ? ORDER BY created_at DESC LIMIT 40`,
      [userId],
    );
    return buildTodoDedupHint(rows || []);
  } catch {
    return '';
  }
}

/** 私聊里最近几条(10-18 方案 B):周期是新会话、看不到私聊,不带上就会把说过的话再说一遍,也不知道用户回了什么。
 *  只取 7 天内的 6 条,每条折一行截 300 字。失败 / 没有私聊 → 空串。 */
export async function museDmHint(userId: string): Promise<string> {
  try {
    const { museDmSessionId } = await import('./museDm.js');
    const sid = await museDmSessionId(userId, deps().profile.appId);
    if (!sid) return '';
    const rows = await query<any[]>(
      `SELECT role, content, timestamp, origin FROM chat_messages WHERE session_id = ? AND timestamp >= ? AND role IN ('user', 'model') ORDER BY timestamp DESC LIMIT 6`,
      [sid, Date.now() - 7 * 86_400_000],
    );
    const lines = (rows || []).reverse()
      .filter((r) => String(r.content || '').trim())
      .map((r) => {
        const who = r.role === 'user' ? 'user' : r.origin ? 'you, from a cycle' : 'you';
        const text = String(r.content).replace(/\s+/g, ' ').trim();
        const when = new Date(Number(r.timestamp) || 0);
        return `- ${who} (${localDate(when)} ${localTime(when)}): ${text.length > 300 ? `${text.slice(0, 300)}…` : text}`;
      });
    return lines.length ? `\n\n[Your direct chat with the user, last 7 days, oldest first — dates are when sent, not today; avoid repeating the same item]\n${lines.join('\n')}` : '';
  } catch {
    return '';
  }
}

/** 授权文件夹的浅列出(注入提示，让 Muse 知道可用 read_file/list_files 探索的路径)。 */
async function folderHint(folders: string[]): Promise<string> {
  if (!folders.length) return '';
  const lines: string[] = [];
  for (const f of folders.slice(0, 10)) {
    try {
      const entries = await fs.readdir(f, { withFileTypes: true });
      const names = entries.slice(0, 20).map((e) => e.name + (e.isDirectory() ? '/' : '')).join(', ');
      lines.push(`- ${f} (${names || 'empty'})`);
    } catch {
      lines.push(`- ${f} (unreadable)`);
    }
  }
  return `\n\nYou are authorized to read the following local folders; explore them with read_file/list_dir (absolute paths):\n${lines.join('\n')}`;
}

/** 最近会话标题。远端驱动过的会话不列(P1 · M1A,G7):手机发第一句就把它截成标题,远端原话会经这里进 Muse 的周期提示词。 */
export async function recentSessionTitles(userId: string): Promise<string> {
  try {
    const rows = await query<any[]>(
      `SELECT s.title FROM chat_sessions s WHERE s.user_id = ? AND s.kind = 'user' AND s.archived = FALSE AND ${notRemoteTaintedSql('s')}
       ORDER BY s.updated_at DESC LIMIT 15`,
      [userId],
    );
    const titles = (rows || []).map((r) => String(r.title || '').trim()).filter(Boolean);
    return titles.length ? `\n\nUser's recent conversation topics: ${titles.join('; ')}` : '';
  } catch {
    return '';
  }
}

/** 用户长期记忆快照(默认 agent 的 MEMORY.md)。Muse 绑定自己的记忆域后,注入 run 的「长期记忆」
 *  是 Muse 自己的,故用户画像须在此显式带入(runWithAgentSlug 临时切域读取)。
 *  human/ 的画像(SOUL.md)和人的本子不在这里拼:周期 run 走 agentLoop,系统提示里已有「About the Human」那一段,再拼一份就是每个周期重复两千字。 */
async function userMemoryHint(userId: string): Promise<string> {
  if (!memoryUse().remember) return ''; // 「设置 › 记忆」关了「让 Agent 记住你」:周期简报里也不带用户的长期记忆
  try {
    const m = await runWithAgentSlug(DEFAULT_AGENT_SLUG, () => deps().brain.memory.getMemory(userId));
    const content = textForThisDevice(withoutPluginLines(String(m?.content || '')).trim(), runTagContext(!!deps().profile.capabilities.hostExec), 'entry').slice(0, 3000); // 别台的条目折成一行(11-06)
    return content ? `\n\n[User's long-term memory]\n${content}` : '';
  } catch {
    return '';
  }
}

/** 本地日期(含今天)倒推 n 天的 YYYY-MM-DD 列表(新→旧)。 */
function lastDates(n: number): string[] {
  const out: string[] = [];
  const p = (x: number): string => String(x).padStart(2, '0');
  for (let i = 0; i < n; i++) {
    const d = new Date(Date.now() - i * 86_400_000);
    out.push(`${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`);
  }
  return out;
}

/** 纯拼装:各记忆域 LOG 尾部截断(单域 ≤1200 字)+ 总量帽(≤4000 字)。抽出便于单测。 */
export function buildActivityDigest(sections: Array<{ scope: string; text: string }>): string {
  const parts: string[] = [];
  let total = 0;
  for (const s of sections) {
    const t = s.text.trim().slice(-1200);
    if (!t) continue;
    if (total + t.length > 4000) break;
    total += t.length;
    parts.push(`--- agent:${s.scope} ---\n${t}`);
  }
  return parts.length
    ? `\n\n[Recent activity across the user's agents (from their daily logs)]\n${parts.join('\n')}`
    : '';
}

/** 跨 agent 近期活动摘要:遍历各 agent 的记忆域(resolveMemorySlug 去重、跳过 muse 自己),
 *  临时切域读近 2 天 LOG。Historian 维护的用户日志与各 agent 的 log_event 都在这里被 Muse 看见。 */
async function recentActivityHint(userId: string): Promise<string> {
  try {
    const defs = await listAgents();
    const scopes: string[] = [];
    for (const d of defs) {
      const scope = resolveMemorySlug(d);
      if (scope !== MUSE_AGENT_SLUG && !scopes.includes(scope)) scopes.push(scope);
    }
    const dates = lastDates(2);
    const sections: Array<{ scope: string; text: string }> = [];
    for (const scope of scopes.slice(0, 20)) {
      let text = '';
      for (const date of dates) {
        try {
          const l = await runWithAgentSlug(scope, () => deps().brain.memory.getLog(userId, date));
          if (l?.content) text += l.content + '\n';
        } catch { /* 单域读失败不阻断 */ }
      }
      if (text.trim()) sections.push({ scope, text });
    }
    return buildActivityDigest(sections);
  } catch {
    return '';
  }
}

/** 用户应用内活动尾部(数据源见 userActivity.ts;桌面埋点+agent.edit 双写)。失败 → 空串。
 *  远程 run 写的行(remote=1)readActivityLines 缺省不给(P1 · M1A,G7:文件路径 / agent 名是远端给的串)。 */
async function activityTailHint(): Promise<string> {
  try {
    const lines = await readActivityLines({ hours: 12, limit: 60 });
    if (!lines.length) return '';
    const text = lines.join('\n').slice(-1500);
    return (
      '\n\n[Recent in-app user activity (last 12h; one event per line, oldest first)]\n' +
      text +
      '\n(Query more or older activity with the read_activity tool.)'
    );
  } catch {
    return '';
  }
}

/** Muse Space 的契约(每周期钉一次,落库前缀里逐字稳定)。11-08 起 Space 是宿主画的「今日简报」布局(方案 D 第一期):
 *  「那句话保持有内容、空着 / 过时了就写一句」是 live 首跑(ask)后补的:只写「每轮最多改一次」时,Luna 读了布局、那句话空着也不写 ——
 *  它把上限读成了许可,不是期望(同一轮里开场建议那句是祈使「Keep N … shown」,它就照做了)。muse_space read 的回执里也带一句提示。
 *  它只交差量(那句话 / 备好的 / 提议),格子归用户;字段细节在 muse_space 的工具定义里,这里只钉规矩。
 *  从前这里是 main.js 自建插件的整套契约(registerView / ctx.agent / 配色变量,约 1.6k 字符),连同「要更多接口再加载
 *  forsion-plugin 技能」一并删掉:main.js 不再加载,Space 用不着那份 84KB 的技能。
 *  「不为刷新时间重写」「墓碑里的 key 不再提」两条是方案 §5 点名的;「main.js 不再显示、别改」防它按旧记忆接着改插件。 */
function spaceKickoff(per = 'cycle'): string {
  return 'Your Space is a layout the desktop draws for the user ("Today\'s brief"); its top line is your message to them, and you fill in your part with the muse_space tool. ' +
    'Call muse_space read first: it returns the effective layout, including how the user arranged it, and you submit only what changes (update, with its expectedRev). ' +
    'Keep the message filled: when it is empty or no longer true, write one line with the most useful thing for the user right now (what you prepared, what needs them, what you noticed). ' +
    `Change it at most once per ${per}, at most 160 characters; it may link Library files as [[path]]; never rewrite it just to refresh times. ` +
    'List up to 3 files you prepared for the user in your Library. ' +
    `Propose at most one new card per ${per} and never re-propose a key the user rejected; to offer a card of your own, create it with muse_space widget first. ` +
    'The user arranges the cards: you cannot move or remove them. ' +
    `main.js in your Space folder (${museSpaceDir()}) is no longer shown — do not edit it.`;
}

/** 升级后第一个周期说一次(走 ephemeralHint,不进落库前缀):老用户的 Muse 记忆里还是「我在迭代自己的 main.js」。 */
export const SPACE_LAYOUT_NOTE = '\n\n(Your Space changed: it is now a layout the desktop draws (Today\'s brief) that you fill in with muse_space; main.js in your Space folder is no longer loaded or shown. Read your layout with muse_space read this cycle and fill in your part.)';

/** 那句升级提示只说一次:说过的时刻记进 muse-state.json(引擎自有状态域)。第一次跑的新用户、Space 里没有 main.js 的
 *  也记上「说过」但不说 —— 他们没有旧 Space 可换。记不下来就这次不说(下个周期再试),不冒「每轮都说」的险。 */
async function spaceUpgradeNote(hadCycle: boolean, now = Date.now()): Promise<string> {
  try {
    if (await readSpaceLayoutToldAt()) return '';
    const hadMainJs = await fs.access(path.join(museSpaceDir(), 'main.js')).then(() => true, () => false);
    await patchMuseState({ spaceLayoutToldAt: now });
    return hadCycle || hadMainJs ? SPACE_LAYOUT_NOTE : '';
  } catch { return ''; }
}

/**
 * 手聊 Muse(私聊,或普通会话里切到 Muse)时并进系统提示的一段 —— agentLoop 对 agentSlug='muse' 且不是周期的 run 注入。
 * 人格(config.toml)写的是周期口径:「每个周期你会收到简报」。聊天里没有简报、用户就在对面;不说清,它会等一份不会来的简报,
 * 也不会把用户交代的「以后怎么干」记下来 —— 下个周期是新会话,只读得到 LOG / 记忆,读不到这段对话。
 * Space 契约在周期里随 kickoff 来,聊天里没有 kickoff,所以一并带上(用户多半正对着 Desk 里的 Space 说话);
 * 用户要挪 / 拿掉卡时它动不了,得告诉用户在页上自己改。
 */
export function museChatSection(opts: { memoryOff?: boolean } = {}): string {
  return '## Talking with the user\n' +
    'This is a direct conversation with the user, not one of your background cycles: no kickoff brief arrives here and the user is reading your replies, so answer them, and ask when something is unclear. ' +
    `What you did in your cycles is in your log (read_log) and your journal (${path.join(museLibraryDir(), 'Journal', '<date>.md')}). ` +
    'Your next cycle starts in a fresh session and will not see this conversation. So when the user tells you how to work in the background ' +
    (opts.memoryOff
      ? '(what to watch, what to stop suggesting, when to stay quiet), save it with log_event before you reply. '
      : '(what to watch, what to stop suggesting, when to stay quiet), save it before you reply: remember for a lasting preference, log_event for a one-off request. ') +
    'Actions here follow this conversation\'s approval setting, with the user present to confirm; your background permission tier applies to your cycles only. ' +
    'Use propose_muse_settings for heartbeat minutes (0 stops periodic heartbeats), active hours, notifications and daily messages (0 removes the daily cap). Use propose_muse_cloud for cloud heartbeat or any prompt cache refresh change (off, cloud or manual). Use propose_muse_config for other explicit requests including permissions and budgets. The user must confirm each card. ' +
    // 11-08:Space 换成布局后,聊天里不再先装 forsion-plugin 技能(从前 10-14 实测要先装才写得对 main.js)。
    spaceKickoff('turn') + ' ' +
    'When the user wants a card moved, hidden or removed, tell them to do it on the page with the edit button at the top; you cannot.';
}

/** Every cycle is private. Delivery is a task outcome, not a side effect of updating the dashboard.
 * Kept independent of the saved persona so existing installs receive the same contract. */
export const MUSE_DELIVERY_GUIDANCE =
  'This background cycle is private: your final response, log, journal, Space and chat starters do not notify the user. ' +
  'Deliver a requested result or a new actionable finding before optional Space or starter maintenance: ' +
  'use message_user for a short heads-up or a question that needs their decision; use inbox_send for finished work to read later. ' +
  'Check the tool result before saying something was sent or marking that delivery task complete. ' +
  'No new feedback on an earlier item is not a request to stay silent about unrelated new work. A dismissal applies to that item, not all future contact. ' +
  'Respect explicit quiet preferences, delivery limits and prior messages; do not repeat a pending question or send filler merely because time passed. ' +
  'If nothing new is worth delivering, staying quiet is fine. ';

/**
 * 周期消息拆两半(纯函数,单测钉)。C1b(2026-09-14):
 *   message       = **落库**的短指令。同一份配置下逐字不变 → 会话内每个后续周期回放的都是同一段前缀,
 *                   可缓存;权限档 / Space 契约 / TODO 配额这些「本周期必须知道的规矩」留在这里。
 *   ephemeralHint = 本周期的时点简报(触发原因、待批数、安静提示、各类摘要),经 input.ephemeralHint
 *                   走尾部 user 通道(与 /skill、@ 提及同一条),**不落 chat_messages、不进历史回放**。
 *                   从前它落库:5k 字符 × 每个后续周期重发一份陈旧副本,既占窗口又打断前缀缓存。
 * 顺序与从前一字不差(quiet → pending → 触发 → 各摘要),模型看到的拼接结果不变。
 */
export function buildCycleMessages(
  cfg: MuseConfig,
  dyn: { extraKickoff?: string; hint?: string; pending?: number; quietSince?: boolean; sleepNote?: string; onboardingNote?: string; spaceNote?: string; languageNote?: string },
  opts: { memoryOff?: boolean } = {},
): { message: string; ephemeralHint: string } {
  const message =
    'Start this round: first use read_log to review your own recent cycles, the [feedback] entries showing how the user handled your previous todos, and any [approval] entries about actions you deferred earlier. ' +
    MUSE_DELIVERY_GUIDANCE +
    'Then combine your long-term memory with the context below to find the 1-3 most worthwhile things to do for the user right now — and do them where your permission tier allows. ' +
    // 10-13:电脑历史摘要由 agentLoop 现算、拼在简报最后(开着才有)。这句只说「有的话怎么用」,不点工具名 ——
    // 这段指令是落库的稳定前缀,电脑历史没开时工具并不存在。也不写摘要的围栏标签原文:台架拿「agent_runs.input 里
    // 不许出现那个标签」当摘要没落库的绊线(live --only computerhistory),这里写了就成了假红。
    'If that context ends with a computer-history block, it is what the user was actually doing on this computer outside Forsion: treat it as your most direct signal of what they are working on. ' +
    tierKickoff(cfg) + ' ' +
    `Avoid the "TODOs you have already proposed" below; use add_muse_todo only for genuinely new, high-value todos (at most ${cfg.maxTodosPerWindow} this period — spend the quota sparingly). ` +
    // 11-22 live:每周手动的活被当成待办提了(待办里写着「可设每周一的规则」)。重复的活走自动化建议,不走待办;预算紧,只留一句。
    (cfg.automationSuggestions ? 'A chore the user repeats by hand goes to set_automation_suggestions, not a todo. ' : '') +
    (cfg.chatStarters ? `Keep ${MAX_STARTERS} new-chat starters shown via set_chat_starters (fill it back up when fewer are shown); change one only when something more timely comes up. ` : '') +
    'Use manage_schedule to plan your own follow-ups (auto=true entries wake you up when due; remove them when done). ' +
    'Pace yourself — every cycle spends the user\'s background budget: when nothing needs you soon (the user is away, or it is outside their usual hours per the user rhythm below), ' +
    'finish briefly and call set_next_wake to sleep until they are likely back; their activity ends the sleep, and your rules and due schedule still wake you meanwhile. ' +
    spaceKickoff() + ' ' +
    (cfg.escalateTo ? `For work that needs a stronger model, delegate to the agent "${cfg.escalateTo}". ` : '') +
    // 10-18 方案 B:要用户回话 / 拍板的进私聊,做好的成品进收件箱;notify 只管日报(每天一封 Journal)发不发。
    // 11-20(借鉴 dsh-superagent 第 3 条):该不该发看内容,和每小时 3 条的频次上限互补。放在节奏规矩之后、原「Reaching the user」的位置 ——
    // 10-30 实测节奏规矩之前多一句,它收尾就容易忘了 set_next_wake;MUSE_DELIVERY_GUIDANCE(11-13 治「太沉默」)不动。
    'Message the user only if they can now review, use, decide or unblock something. Otherwise stay quiet: routine progress belongs in your log. ' +
    'Todos and approval requests already post to your direct chat; do not duplicate them. Saving work in your Library or showing it with display_file does not deliver it' +
    (cfg.notify === 'digest' ? '; your journal also reaches them as a daily digest, so routine progress needs no message. ' : '. ') +
    // 10-30 live:写在节奏规矩前面时,Muse 有一半周期收尾忘了 set_next_wake(同代码去掉这句 4/4 睡,带着 2/4),所以放在「怎么找用户」之后。
    'A rule that should fire on a condition (they open an app, an event nears): call manage_automation set' +
    (cfg.mode === 'auto' ? ' and tell the user. ' : ', which only shows the user a rule card to accept; do not ask in text first. ') +
    // 「设置 › 记忆」关了「让 Agent 记住你」:这一周期没有 remember,别教它去调(开着时逐字不变)
    (opts.memoryOff ? '' : 'You may use remember for durable insights: what the user values, accepts or dismisses goes to your memory, facts about them as a person to scope "person". ') +
    'When done, briefly say what you did and what you deferred.';
  const ephemeralHint =
    (dyn.quietSince ? '\n\n(No new user messages or in-app activity since your last cycle — this is a heartbeat; maintenance, preparation or simply "nothing to do" are all fine answers, and so is set_next_wake.)' : '') +
    (dyn.sleepNote || '') +
    (dyn.onboardingNote || '') +
    (dyn.spaceNote || '') +
    (dyn.pending ? `\n\n(${dyn.pending} of your earlier actions are still waiting for the user's approval — do not re-request them.)` : '') +
    (dyn.extraKickoff || '') +
    (dyn.hint || '') +
    (dyn.languageNote || '');
  return { message, ephemeralHint: ephemeralHint.replace(/^\n+/, '') };
}

/** 磨合期:第一个周期引擎发三问的卡(不花 token,周期照常干活);头两周简报里一句「有话就说」;第 14 天让模型写小结。失败不挡周期。 */
async function onboardingTurn(userId: string, hadCycle: boolean, now = Date.now()): Promise<string> {
  try {
    const ob = await ensureMuseOnboarding(hadCycle, now);
    if (ob.fresh && !ob.introAt) await postIntroCard(userId).catch((e: any) => log(`第一次见面的卡没发出去:${e?.message || e}`));
    if (ob.fresh && !ob.summaryAt && now >= ob.startedAt + MUSE_ONBOARDING_MS) {
      return '\n\n[Two-week summary] You have worked with this user for two weeks. Send your summary now: message_user with card {type:"summary", items:[...]}, 3 to 5 short lessons about how to work with them, one line each, in their language; the text is one line of introduction.';
    }
    return onboardingActive(ob, now)
      ? `\n\n(You are in your first two weeks with this user. When you have something worth saying, say it instead of preparing quietly; at most ${MUSE_ONBOARDING_DAILY_CAP} messages a day. The buttons under your messages tell you what landed.)`
      : '';
  } catch { return ''; }
}

/** 周期提示末尾的语言句:按前台记下的界面语言写明消息、待办、卡片用什么语言(backgroundLanguage.ts);不知道就不加。 */
export function museLanguageNote(lang: BackgroundLanguage | undefined): string {
  return lang ? '\n\n(' + languageRule(lang) + ')' : '';
}

function storedLanguage(): BackgroundLanguage | undefined {
  try { return backgroundLanguage(languagePath()); } catch { return undefined; }
}

/** 用户点「叫醒」起的这一轮(走 ephemeralHint,不落 chat_messages):人就在电脑前、刚点的,要的是完整的一轮,不是心跳。 */
export const MANUAL_WAKE_NOTE = '\n\n(The user just woke you from your panel: they are at the computer right now and want a full round, not a heartbeat check.)';

/** 这一轮因为什么起(落进 agent_runs.input.museTrigger,面板「最近几轮」按它写「怎么醒的」):
 *  用户点了叫醒 > 规则命中 > 自己的到期日程 > 心跳;都不是 → null(不起)。 */
export function cycleTrigger(x: { manual: boolean; fired: readonly { id: string }[]; due: readonly { name: string }[]; heartbeatDue: boolean }): string | null {
  if (x.manual) return 'manual';
  if (x.fired.length) return `rule:${x.fired.map((t) => t.id).join('+')}`;
  if (x.due.length) return `schedule:${x.due.map((e) => e.name).join('+').slice(0, 60)}`;
  return x.heartbeatDue ? 'heartbeat' : null;
}

// The local DB uses "local" for every desktop user. Pin the existing cloud account
// namespace at start, for diagnostics filtering only. Never put it in the prompt or ledger.
function museOwner(): string | null {
  try {
    const owner = deps().brain.amadeus?.accountNamespace?.();
    return owner && /^[a-f0-9]{64}$/.test(owner) ? owner : null;
  } catch { return null; }
}
function cacheScope(owner = museOwner()): string {
  return JSON.stringify([museUserId(), amadeusVaultPath(), memoryUse().remember, owner]);
}

async function startCycle(cfg: MuseConfig, extraKickoff = '', trigger = 'heartbeat', quietSince = false, due: ScheduleEntry[] = [], tickAt = new Date(), scheduledOnly = false, lease?:HeartbeatLease, carry?: MuseCarry): Promise<string> {
  const userId = museUserId();
  const owner = museOwner();
  const hadCycle = lastCycleAt > 0;
  const sessionId = await ensureMuseSession(userId, cfg.modelId);
  await ensureMuseDirs().catch(() => {});
  // 动态上下文全部走 ephemeralHint(每周期新鲜数据,不落库);静态身份(developer_instructions + SOUL + Muse 自己
  // 的长期记忆)由 agentSlug 激活注入 system——不再内联 systemPrompt,否则会覆盖文件夹里的用户编辑。
  const hint = scheduledOnly ? '' :
    (await userMemoryHint(userId)) +
    (await recentActivityHint(userId)) +
    (await activityTailHint()) +
    // 电脑历史摘要(Forsion 之外的活动)**不在这里拼**:ephemeralHint 会随 agent_runs.input 永久落库,
    // 由 agentLoop 对 input.background==='muse' 的 run 现算注入(services/computerHistory.ts computerHistoryDigest)。
    (await recentSessionTitles(userId)) +
    (await folderHint(cfg.allowedFolders)) +
    (await existingTodoHint(userId)) +
    (cfg.chatStarters ? await starterHint(userId) : '') +
    // 11-22 自动化首页的任务建议:用法只写在本周期简报与工具说明里,不进落库的稳定指令(长度预算 4800 已近满)
    (cfg.automationSuggestions ? await suggestionHint(userId) : '') +
    (await museDmHint(userId)) +
    (await recommendHint(userId)) +
    (await inboxHint(userId, cfg)) +
    (await rhythmHint());
  const pending = await countPendingApprovals(userId).catch(() => 0);
  const sleep = await getMuseSleep().catch(() => null);
  const runId = uuidv4();
  const slots = museOccurrences(userId, due, tickAt, runId);
  const retries = scheduledOnly ? [] : await pendingFileRetries(userId).catch(() => []);
  extraKickoff += scheduleKickoff(due, slots);
  if (retries.length) extraKickoff += '\n[Failed inbox deliveries] If still wanted, retry only the saved file using deliver_scheduled_file with occurrence_id alone. Do not redo work or send a DM. IDs: ' + retries.join(', ');
  const { message, ephemeralHint } = scheduledOnly
    ? { message: 'Run only the following calendar tasks. Do not start proactive work, housekeeping or unrelated follow-ups.' + extraKickoff, ephemeralHint: '' }
    : buildCycleMessages(cfg, { extraKickoff, hint, pending, quietSince, sleepNote: sleepNote(sleep, trigger), onboardingNote: await onboardingTurn(userId, hadCycle), spaceNote: await spaceUpgradeNote(hadCycle), languageNote: museLanguageNote(storedLanguage()) },
    { memoryOff: !memoryUse().remember });
  const agentThinking = (await getAgent(MUSE_AGENT_SLUG).catch(() => null))?.thinkingLevel;
  if (owner !== museOwner()) throw new Error('Muse account changed during setup');
  if (cfg.controlledBy !== controlStamp()) throw new Error('Muse managed settings changed during setup');
  // Recheck after slow context preparation, including TODO approval and device ownership.
  if (due.length) {
    const current = await museDueSchedules(new Date());
    if (due.some(e => JSON.stringify(current.find(c => c.id === e.id)) !== JSON.stringify(e))) {
      throw new Error('Muse schedule changed during setup');
    }
  }
  if(trigger==='heartbeat'&&!lease) {
    const selected=effectiveMuseConfig();
    const model=await resolveBackgroundModelId(selected.modelId);
    const fresh=effectiveMuseConfig();
    if(!fresh.enabled||fresh.heartbeatMode!=='fixed'||fresh.heartbeatMinutes!==cfg.heartbeatMinutes||
       model!==cfg.modelId||selected.modelId!==fresh.modelId||remoteLocked()||wakeRequestedAt||deferForWake()||
       !isWithinActiveHours(fresh,nowHour())) throw new Error('heartbeat_changed');
  }
  if(lease && (!lease.valid()||remoteLocked()||wakeRequestedAt||await anyUserRunActive()||!lease.valid()))
    throw new Error('heartbeat_changed');
  await commitMuseCycle({
    id: runId,
    sessionId,
    userId,
    appId: deps().profile.appId,
    modelId: cfg.modelId,
    assistantMessageId: uuidv4(),
    input: {
      message,
      // 本周期简报:agentLoop 把它拼到给模型的最后一条 user 消息上,不写 chat_messages、不进回放(契约 C-3)。
      // 它仍会随 input 落在 agent_runs.input 里(排障可查),但模型侧每周期只见一份最新的。
      ephemeralHint,
      userMessageId: uuidv4(),
      attachments: [],
      client: backgroundClientTag('muse'), // 后台用量归因(api_usage_logs.client),与用户 run 可分
      background: 'muse', // 引擎内部来源标记(路由组装 input 时不透传此键):agentLoop 只对它放行 approvalDeferral
      museOwner: owner,
      ...(lease && {cloudHeartbeat:true}),
      museSettings: { mode: cfg.mode, heartbeatMinutes: cfg.heartbeatMinutes, cacheKeepalive: cfg.cacheKeepalive, cacheKeepaliveMinutes: cfg.cacheKeepaliveMinutes, control: cfg.controlledBy },
      ...(scheduledOnly && { museScheduleOnly: true }),
      ...(carry && { museCarry: carry }), // 带走了哪些规则和日程、标记之前的样子:撞上额度用完时按它退回(museQuota.ts)
      museTrigger: trigger, // 这一轮怎么醒的(面板「最近几轮」读;模型看不到 input 里的这个键)
      agentConfig: museAgentConfig(cfg, agentThinking),
      ...(retries.length && { scheduleRetries: retries }),
    },
  }, slots);
  beginScheduledDelivery(runId, userId, sessionId, slots.length + retries.length);
  currentSessionId = sessionId;
  lastCycleAt = Date.now();
  void writeLastCycleAt(lastCycleAt, sessionId); // 落盘:进程重启后不再「开机 15s 必跑一个周期」;活动会话也记下(重启后 status 指回它)
  lastRunning = true;
  pendingJournal = { runId, sessionId, trigger, mode: cfg.mode, startedAt: lastCycleAt };
  if (cfg.cacheKeepalive && !scheduledOnly) beginMuseCache(cfg, runId, sessionId, cacheScope(owner), lastCycleAt);
  else clearMuseCache();
  museCycleStarted(runId);
  // 叫醒的那轮不进这三类(账本键是和服务端对过的契约,不为它新加键;总数仍可由 cyclesModeX 加出来)
  if (trigger !== 'manual') ledger.inc('daily_muse', trigger.startsWith('rule:') ? 'cyclesRule' : trigger.startsWith('schedule:') ? 'cyclesSchedule' : 'cyclesHeartbeat');
  ledger.inc('daily_muse', cfg.mode === 'auto' ? 'cyclesModeAuto' : cfg.mode === 'agent' ? 'cyclesModeAgent' : 'cyclesModeAsk');
  if(lease)queueHeartbeat(runId,lease);
  try { enqueueRun(sessionId, runId); }
  catch (err) {
    await failQueuedSchedule(userId, runId);
    throw err;
  }
  return runId;
}

/**
 * 周期起跑之后写回到期条目的 lastRun。**先**在远端批准条目的台账里记下 carrier(P1-K2):lastRun 在起跑时就写了、不代表做完,
 * 急停中止了这个周期时要按 carrier 撤回(独立评审 P2);顺序反了会有「lastRun 已写、carrier 还没记」的窗口,急停落在里面条目就丢。
 */
export async function markMuseEntriesFired(runId: string, due: ScheduleEntry[], at = new Date()): Promise<void> {
  if (!due.length) return;
  await noteRemoteEntriesCarried(MUSE_AGENT_SLUG, due.map((e) => e.id), runId).catch((err: any) => log(`远端批准条目记 carrier 失败:${err?.message || err}`));
  for (const e of due) await markEntryFired(MUSE_AGENT_SLUG, e.id, at, e).catch((err: any) => log(`日程 ${e.id} 写回 lastRun 失败:${err?.message || err}`));
}

function rollWindow(cfg: MuseConfig): void {
  const span = cfg.restartWindowHours * 3600_000;
  if (!windowStartMs || Date.now() - windowStartMs >= span) {
    windowStartMs = Date.now();
    restartsThisWindow = 0;
  }
}

let ticking = false;
/** drain 期间到达的 kick 不能丢(桌面写完表踢一下 → 单发闸吃掉 = 退化成等满 5 分钟):记一笔,tick 结束后自唤醒一次。 */
let pendingKick = false;

// ── 睡醒稳定期(11-20 生产遥测):macOS 合盖时机器每十几分钟 DarkWake 一次、只醒几秒。到期的巡检定时器恰在那一秒触发,
// 起的周期(连同规则 / 日程 run)发出请求后机器就回睡,到下一次 DarkWake 才报网络错 / 流超时 —— 白发一份上下文、
// 记一次失败、cycleMs 还把睡眠时间算进去。本机两次失败的 created_at / updated_at 与 pmset 的 DarkWake 逐秒对上。
// 判「刚睡醒」用墙钟上的存活间隔:本机 Node 22(libuv 1.52)的单调钟含睡眠时间,比不出差;只看定时器晚到又会漏掉
// 「刚好在醒来前不久到点」的那次。睡醒后整轮巡检推迟到**连续醒着** WAKE_SETTLE_MS:DarkWake 撑不到这么久,真醒了只晚一分钟。
// 量的是连续醒着多久、不是离第一次醒来多久:DarkWake 常成串来(pmset:17:55:51 / 17:56:18 / 17:56:47 / 17:57:46,
// 中间各睡 11–16 秒),心跳粗、只认大间隔的话,「第一次醒来 + 60s」的补巡检恰好落进下一个几秒的醒窗、照样起周期。
// 所以心跳要比最短的那段睡眠细:5 秒一跳,任何一跳隔了 12 秒以上(= 睡过 ≥12s,或事件循环卡了 7 秒以上)就从此刻重新起算。
/** 两次存活心跳之间隔了这么久 = 机器睡过(或进程被冻住 / 事件循环卡死)。心跳每 ALIVE_BEAT_MS 一次。 */
export const SLEEP_GAP_MS = 12_000;
const ALIVE_BEAT_MS = 5_000;
/** 睡醒后要连续醒着这么久才起后台 run(用户刚点的叫醒除外)。 */
export const WAKE_SETTLE_MS = 60_000;
let lastAliveAt = 0;
let wokeAt = 0;
let aliveTimer: ReturnType<typeof setInterval> | null = null;

/** 记一次「此刻醒着」;离上一次超过 SLEEP_GAP_MS 就把此刻记为刚睡醒。纯状态更新,心跳定时器与 tick 开头都调。 */
function aliveBeat(now = Date.now()): void {
  if (lastAliveAt && now - lastAliveAt > SLEEP_GAP_MS) {
    wokeAt = now;
    log(`${Math.round((now - lastAliveAt) / 1000)}s 没有存活心跳(机器睡过 / 进程被冻住):${WAKE_SETTLE_MS / 1000}s 内不起后台 run`);
  }
  lastAliveAt = now;
}

/** 纯函数,单测钉:此刻还在睡醒稳定期里吗。叫醒请求不早于这次睡醒(人就在跟前点的)→ 不算;
 *  时钟被往回拨到睡醒时刻之前 → 不算(否则要等墙钟追回来才放行)。 */
export function inWakeSettle(s: { now: number; wokeAt: number; wakeRequestedAt: number }): boolean {
  const since = s.now - s.wokeAt;
  return s.wokeAt > 0 && since >= 0 && since < WAKE_SETTLE_MS && !(s.wakeRequestedAt >= s.wokeAt);
}

/** tick 开头与起周期前各判一次(tick 里 await 多,中途机器也可能睡过去):还在睡醒稳定期 → 排一次补巡检、返回 true。
 *  调用方直接 return:到期的规则 / 日程不确认,下一轮照样到期。 */
function deferForWake(): boolean {
  aliveBeat();
  if (!inWakeSettle({ now: Date.now(), wokeAt, wakeRequestedAt })) return false;
  scheduleSettleTick();
  return true;
}
/** 规则 id → **不停用**的暂时性状态位(库不符 / 表暂时读不到 / where 列按名解析不到);每 tick 整份替换。
 *  面板经 GET /agent/special/muse/triggers 的 `notice` 字段读它 —— 从前这些情况一律静默,
 *  规则显示「已启用」却一次都不评估,用户零信号(H3)。 */
let automationNotices: Record<string, string> = {};
export function getAutomationNotices(): Record<string, string> { return automationNotices; }
/** P1-K2:锁定期间整轮暂停的提示只打一次(每个锁定时段一次),解锁后复位。 */
let lockPauseLogged = false;

/** 额度停摆算到哪了(museQuota.ts)。读不出 = 不知道 → null,照常起跑。 */
async function settleQuotaPause(): Promise<Pause | null> {
  let pause: Pause | null = null;
  try {
    const { enabled, modelId } = effectiveMuseConfig();
    const model = enabled ? await resolveBackgroundModelId(modelId) : '';
    if (model) pause = await settleQuota(museUserId(), model, recentMuseRuns, { load: peekTriggers, isMuse: (t) => !isAgentRule(t) }, quotaLetterFacts);
  } catch (e: any) {
    log(`额度停摆状态读不出,这次照常:${e?.message || e}`);
  }
  quotaNextTryAt = pause?.state.nextTryAt ?? 0;
  // 自动化自己撞上的(卜算子关着也算):只管发信和收信,不挡任何一轮
  await settleAutomationQuota(museUserId(), !!pause).catch((e: any) => log(`自动化的额度停摆没处理成,下次巡检再来:${e?.message || e}`));
  return pause;
}
/** 停着时下一次再试的时刻:巡检间隔缩到它,额度一回来就接着跑。0 = 没停。 */
let quotaNextTryAt = 0;

/** 手聊 Muse 也会改 Space(10-13):聊天那一轮收尾 → run 终态 kickMuse → tick → 这里。**任何** run 都不在跑才刷新戳 ——
 *  写到一半的 manifest.json / main.js 不该被桌面重载(同 spaceDirStamp 头注:不监听文件)。不分会话种类:
 *  Muse 也可能作为讨论 / 团队成员在别的会话里写 Space。 */
async function refreshSpaceStampWhenIdle(): Promise<void> {
  try {
    const active = await query<any[]>(`SELECT 1 FROM agent_runs WHERE status IN ('queued', 'running') LIMIT 1`);
    if (!active.length) spaceStamp = await spaceDirStamp();
  } catch { /* DB 不可用 → 这一轮不刷,下一轮再看 */ }
}

function tick(): Promise<void> {
  return withoutRunContext(tickOutsideRun);
}

async function tickOutsideRun(): Promise<void> {
  let allowSuper = false;
  // interval 与 kickMuse 的 setTimeout 会重叠(tick 内多处 await);重入=重复评估/重复起 run。
  if (ticking) { pendingKick = true; return; }
  ticking = true;
  try {
    if (!isLocal()) return;
    if (deferForWake()) return;
    // P1-K2(方案 §6.5):急停锁定了远程访问 → 盯任务规则、Agent 日程、Muse 周期整轮**推迟**(不丢:解锁后下一轮照常评估,
    // 到期条目按 dueEntries 补跑)。急停的语义是「不是我在键盘前发起的一律停」;读不出锁 = 锁定。
    let locked = true;
    try { locked = remoteLocked(); } catch { locked = true; }
    if (locked) {
      clearMuseCache();
      // 急停:叫醒留着,解锁后的下一次巡检照办;锁着时被停用 → 作废(否则重新启用再解锁会补跑停用前的旧请求)
      if (wakeRequestedAt) {
        let on = true;
        try { on = loadSpecialAgentsConfig().muse.enabled; } catch { /* 读不出 = 不知道:留着,解锁后 enabled 闸再判 */ }
        if (on) wakeBlocked = 'locked'; else dropWake('disabled');
      }
      ledger.inc('daily_muse', 'skipRemoteLock');
      if (!lockPauseLogged) { lockPauseLogged = true; log('remote lock on — Muse, watch rules and agent schedules paused until it is unlocked on this computer'); }
      await refreshSpaceStampWhenIdle(); // 锁只停后台:本机聊天里改的 Space 照样要让桌面重载
      return;
    }
    lockPauseLogged = false;
    const vaultPath = amadeusVaultPath();
    await loadMuseState(); // lastCycleAt 落盘值(只读一次):重启后心跳接着上次算,不再开机就跑
    await flushJournal(); // 上一周期若已收尾 → 记一行(run 终态会 kickMuse,所以通常紧跟着周期结束)
    if (!pendingJournal) await refreshSpaceStampWhenIdle();
    // ── 盯任务规则评估(零 token 代码判定)。刻意放在 muse.enabled/activeHours 闸**之前**:
    // 带 agentSlug 的规则属于任意 agent 的自动化,关掉 Muse 不应连它们一起灭。
    // 评估 → 分流 → 起跑 → 提交游标 → (有 db 写入就)重评估,整段在 automationDrain 里循环到无命中/封顶。
    let museFired: MuseTrigger[] = [];
    let trigCursors: Record<string, EventCursor> = {};
    // 停不停要在评估规则之前知道:停着时唤醒 Muse 的数据库改动不推进游标。
    const pause = await settleQuotaPause();
    const holdMuse = !!pause && !wakeRequestedAt && isBlocked(pause, await resolveBackgroundModelId(effectiveMuseConfig().modelId));
    try {
      const triggers = await loadTriggers();
      if (triggers.length) {
        // 盯任务规则照旧看远程 run 的行(includeRemote):event_seen 只拿用户自己写的 match 串比对、行文不进自动化 run 的提示词,
        // 远端只能影响「什么时候触发」(M1A 报告残余一条)。
        const activityLines = await readActivityLines({ hours: 24, limit: 500, includeRemote: true });
        // db_changed 的快照游标单独存文件(不进 triggers.json——那是全表规模的派生数据)。
        const hasDb = triggers.some((t) => t.cond?.type === 'db_changed');
        const r = await drainAutomation({
          loadTriggers,
          loadCursors,
          setCursors,
          evaluate: evaluateTriggers,
          launch: (hits) => launchAutomationTriggers(hits, undefined, vaultPath),
          advanceSelfCursors: (touched) => advanceSelfCursors(touched, { loadTriggers, loadCursors, setCursors, currentVault: vaultPath }),
          markTriggersFired,
          disableTriggers,
          disableTriggersWithReasons,
          activityLines,
          holdMuse,
          currentVault: vaultPath,
          // 缺 → null(表没了,静默);坏 → 抛(评估侧按规则留痕、不推游标)。折成 null 会让坏表长得像空表。
          readDbFile: async (rel: string): Promise<DbLike | null> => vaultPath ? (await readDbOrNull(rel, vaultPath)) as DbLike | null : null,
          log,
        });
        museFired = r.museFired;
        trigCursors = r.trigCursors;
        // H3:**暂时性**状态位只住内存(每 tick 整份替换),不写 triggers.json —— 那是每 5 分钟一次整文件落盘,
        // 而这些状态本来就只在「引擎还活着」的语境下有意义。GET /muse/triggers 合并进 notice 字段给面板。
        automationNotices = r.notices;
        // ⚠️ 名册必须**重读**:tick 起始那份快照是 drain 之前的,期间用户删掉的规则在快照里还活着 ——
        // 按它 prune 等于把已删规则的游标留着,id 复用时下一条规则捡到上一条的基线(满表误触发)。
        if (hasDb) await loadTriggers().then((alive) => pruneCursors(alive.map((t) => t.id))).catch(() => {});
      }
    } catch (e: any) {
      log(`盯任务评估失败:${e?.message || e}`);
    }

    // ── Agent 日程到期评估(agents/<slug>/CALENDAR.db 的 auto 条目;同在 muse.enabled 闸之前)。
    try {
      await launchDueSchedules();
    } catch (e: any) {
      log(`日程评估失败:${e?.message || e}`);
    }

    const cfg = effectiveMuseConfig();
    allowSuper = !!timer && !wakeRequestedAt && !pendingJournal;
    if (!cfg.enabled || (!cfg.cacheKeepalive&&cfg.cacheMode!=='cloud')) clearMuseCache();
    if (!cfg.enabled) { lastRunning = false; dropWake('disabled'); return; }
    // 模型解析:用户显式配置 > admin 后台默认槽 > 对话默认(未选模型=跟随云端,admin 改动下轮生效)。
    cfg.modelId = await resolveBackgroundModelId(cfg.modelId);
    if (!cfg.modelId) { clearMuseCache(); lastRunning = false; dropWake('noModel'); ledger.inc('daily_muse', 'skipNoModel'); log('已启用但无可用模型(本地未选且云端无后台默认),跳过'); return; }
    // 播种/自愈 Muse 系统 agent 文件夹(幂等;首次创建时一次性迁移旧自定义 prompt)。
    await ensureMuseAgent(legacyMusePrompt()).catch((e: any) => log(`播种 muse agent 失败:${e?.message || e}`));
    // 每周装备巡检条目(只播一次);放在读自己到期日程之前,同一个巡检周期就能看到它。失败不挡周期,下个巡检再试。
    await seedLoadoutReviewOnce().then((created) => { if (created) log('已播种日程条目:每周装备巡检'); }).catch((e: any) => log(`播种装备巡检条目失败:${e?.message || e}`));
    const userId = museUserId();
    // Muse 自己定的休眠(set_next_wake)只挡心跳:规则命中、到期日程照常起。
    // 睡着时**每个巡检**都看用户回没回来(一次查询 + 读至多三天的活动文件):回来了就清掉休眠,心跳照常判。
    // 放在运行时段闸与让位闸**之前**:用户正聊着天(让位)或在时段外时也要清,否则状态一直挂着「休眠中」、
    // 之后的规则周期还会收到过时的「休眠照旧」提示(Codex 09-24 两轮)。
    let sleep = await getMuseSleep().catch(() => null);
    if (sleep && (await userActiveSince(userId, sleep.setAt, sleep.minuteLines))) {
      log(`用户回来了,提前结束休眠(原定到 ${localTime(new Date(sleep.until))})`);
      await setMuseSleep(null).catch((e: any) => log(`清休眠失败:${e?.message || e}`));
      ledger.inc('daily_muse', 'skipSleepCleared');
      sleep = null;
    }
    const manual = wakeRequestedAt > 0;
    if (manual && sleep) {
      log(`用户点了叫醒,提前结束休眠(原定到 ${localTime(new Date(sleep.until))})`);
      await setMuseSleep(null).catch((e: any) => log(`清休眠失败:${e?.message || e}`));
      sleep = null;
    }
    if (!manual && !isWithinActiveHours(cfg, nowHour())) { ledger.inc('daily_muse', 'skipOutsideHours'); log(`不在运行时段(当前 ${nowHour()} 时),跳过`); return; }

    if (pause) {
      // 先记账再过后面的闸:让位、预算挡住的这一轮也别让「看到某个活动」过了时效就没了。
      const now = new Date();
      const due = await museDueSchedules(now).then((d) => pendingMuseEntries(userId, d, now)).catch((e: any) => { log(`读自己的日程失败:${e?.message || e}`); return null; });
      await noteOwed(pause, museFired, trigCursors, due, now);
    }
    await sendDailyDigestIfDue(cfg, userId);
    await postObservedRuleCards(userId).catch((e: any) => log(`观察结果卡发送失败:${e?.message || e}`));
    if (pause && !manual && isBlocked(pause, cfg.modelId)) {
      clearMuseCache(); // 续缓存也是一次模型调用
      lastRunning = false;
      log(`后台模型的额度用完了,停着(${pause.state.resetAt ? `${new Date(pause.state.resetAt).toISOString()} 恢复` : '没说几点恢复,每小时试一次'})`);
      return;
    }
    // 后台让位：用户有进行中的 run → 不与之抢模型账号/速率，本轮跳过（下次巡检再来）。
    if (await anyUserRunActive()) {
      lastRunning = false;
      if (manual) wakeBlocked = 'userActive'; // 叫醒留着:用户那个 run 跑完(终态会 kickMuse)就醒
      ledger.inc('daily_muse', 'skipUserActive'); log('用户有进行中的 run，本轮让位'); return;
    }
    // 起周期的三种理由(任一即可;都不豁免 anyMuseRunActive/token/restarts 预算闸——防失控烧穿额度):
    //   ① 盯任务规则命中(museFired)② 自己 CALENDAR.db 的到期条目(自触发/Track)③ 心跳到点(heartbeatHours,0=关)。
    // 2026-09-10 前的「无新用户消息就跳过」降为提示(quietSince 注入 kickoff):用户要的是「默认每 2 小时醒一次」,
    // 安静周期也要在 Journal 里留一笔,而不是静默消失。
    const tickAt = new Date();
    let dueMuse: ScheduleEntry[] = [];
    try { dueMuse = await pendingMuseEntries(userId, await museDueSchedules(tickAt), tickAt); } catch (e: any) { log(`读自己的日程失败:${e?.message || e}`); }
    // 规则表读不出而又欠着规则:不知道要补什么,先不起补跑,读得到了再起
    const allRules = pause ? await peekTriggers() : undefined;
    const resume = !!pause && (!!allRules || !pause.state.owed.some((i) => i.kind === 'rule')) && shouldResume(pause, cfg.modelId);
    let passed: { rules: MuseTrigger[]; entries: ScheduleEntry[] } = { rules: [], entries: [] };
    if (pause) {
      // 欠着的合成一轮:这次命中的和之前记下的规则并在一起,过时的挑出来不交给它做。
      const owed = liveOwedRules(pause, allRules ?? [], (t) => !isAgentRule(t));
      const split = splitOwed(pause, [...new Map([...owed, ...museFired].map((t) => [t.id, t])).values()], dueMuse, tickAt);
      museFired = split.rules; dueMuse = split.entries; passed = split.skipped;
    }
    const priority=manual || resume || museFired.length>0 || dueMuse.length>0;
    const advice=priority?undefined:await readHeartbeat(cfg);
    if(!priority&&cfg.heartbeatFirstRun){pendingKick=true;return;}
    if(!manual&&wakeRequestedAt){pendingKick=true;return;}
    Object.assign(cfg,effectiveHeartbeat(cfg,advice));
    const heartbeatDue = heartbeatDecision({ heartbeatMinutes: cfg.heartbeatMinutes, lastCycleAt, now: Date.now(), sleep }) === 'due';
    let trigger = !manual && resume ? 'catchup' : cycleTrigger({ manual, fired: museFired, due: dueMuse, heartbeatDue });
    const poll = () => { if (timer) void tick(); };
    if (!trigger && (!cfg.cacheKeepalive || pendingJournal || (sleep && sleep.until > Date.now()) || !museCacheDue(cfg, cacheScope(), poll))) {
      lastRunning = false; ledger.inc('daily_muse', 'skipNothingDue'); return;
    }
    if (manual) log('用户点了叫醒');
    if (museFired.length) log(`盯任务命中 ${museFired.length} 条:${museFired.map((t) => t.id).join(', ')}`);
    if (dueMuse.length) log(`自己的日程到期 ${dueMuse.length} 条:${dueMuse.map((e) => e.name).join(', ')}`);
    // 叫醒的那轮人就在跟前:不挂「自上一轮以来没有动静」的心跳提示
    const quietSince = !!trigger && !manual && !(await userActiveSince(userId, lastCycleAt));

    rollWindow(cfg);
    if (await anyMuseRunActive(userId)) {
      lastRunning = true;
      if (manual) { wakeRequestedAt = 0; wakeBlocked = null; } // 已经在想了:叫醒算办到
      ledger.inc('daily_muse', 'skipAlreadyRunning'); return;
    }
    lastRunning = false;

    // token 预算(两道,近 tokenBudgetWindowHours 小时、该用户全部 Muse 会话):任一超限本轮不起新周期。
    //   ① maxTokensPerWindow —— **计费**量(缓存命中不计),成本闸,用户可配;
    //   ② 毛 prompt 闸 —— 缓存命中越好 ① 掉得越快、周期越多,毛量却照涨(每次仍送整份上下文)。
    // 挡的是「后台反复唤醒把一段时间的额度烧穿」;单趟失控由 TANGU_MAX_RUN_COST 兜底,层层不重叠。
    let spent = { billable: 0, gross: 0 };
    const grossCap = cfg.maxTokensPerWindow * GROSS_TOKENS_FACTOR;
    const { sharedUsage } = await import('./superRuntime.js');
    const pool = sharedUsage(Date.now()-cfg.tokenBudgetWindowHours*3600000);
    if (cfg.maxTokensPerWindow > 0 || pool.cap) {
      spent = await tokensInWindow(userId, cfg.tokenBudgetWindowHours,true);
      if (pool.blocked(spent.billable,cfg.maxTokensPerWindow)) {
        dropWake('budget');
        ledger.inc('daily_muse', 'skipBudgetBillable');
        log(`token 预算用尽(近 ${cfg.tokenBudgetWindowHours}h 计费 ${spent.billable+pool.total}/${cfg.maxTokensPerWindow},未缓存 prompt+completion),本轮跳过`);
        return;
      }
      if (grossCap && spent.gross + pool.gross >= grossCap) {
        dropWake('budget');
        ledger.inc('daily_muse', 'skipBudgetGross');
        log(`毛 prompt 预算用尽(近 ${cfg.tokenBudgetWindowHours}h 毛量 ${spent.gross+pool.gross}/${grossCap}),本轮跳过`);
        return;
      }
    }

    const { state: readSuper, statePath } = await import('./superAgent.js');
    const { allowed, paused, unchanged } = await import('./superQuota.js');
    const ownerFile = statePath(), policy = readSuper();
    const guarded = paused(policy, 'muse') || !!(policy.protection?.background || policy.protection?.main);
    const calendar = guarded && dueMuse.length ? await userCalendarEntries(dueMuse, userId) : [];
    const scheduledOnly = calendar.length > 0;
    if (scheduledOnly) {
      // Do not mix an autonomous kickoff into an exempt calendar delivery,
      // or consume an outstanding rule, seed, or manual wake in its place.
      if (ownerFile !== statePath() || remoteLocked()) return;
      dueMuse = calendar;
      museFired = [];
      passed = { rules: [], entries: [] };
      trigger = cycleTrigger({ manual: false, fired: [], due: calendar, heartbeatDue: false });
    } else if (paused(policy, 'muse')) { clearMuseCache(); dropWake('disabled'); return; }
    if (deferForWake()) return; // 上面一串 await 期间机器睡过去又 DarkWake:这时起的周期同样白发
    if (!trigger) {
      // 独立于正式心跳：不消耗周期次数，不改 lastCycleAt。排队、构建请求期间也可能切设置或急停。
      const scope = cacheScope();
      // 不让网络等待阻塞下一次巡检或手动叫醒。新周期、停用和急停会中止旧请求。
      void refreshMuseCache(cfg, scope, poll, async () => {
        if (await anyUserRunActive()) return false;
        const fresh = effectiveHeartbeat(effectiveMuseConfig(),advice);
        if (!fresh.enabled || !fresh.cacheKeepalive || fresh.cacheKeepaliveMinutes !== cfg.cacheKeepaliveMinutes ||
            await resolveBackgroundModelId(fresh.modelId) !== cfg.modelId) return false;
        const latest = sharedUsage(Date.now()-fresh.tokenBudgetWindowHours*3600000);
        if (fresh.maxTokensPerWindow > 0 || latest.cap) {
          const used = await tokensInWindow(userId, fresh.tokenBudgetWindowHours,true);
          if (latest.blocked(used.billable,fresh.maxTokensPerWindow) ||
              (fresh.maxTokensPerWindow && used.gross + latest.gross >= fresh.maxTokensPerWindow * GROSS_TOKENS_FACTOR)) return false;
        }
        return scope === cacheScope() &&
          Date.now() < lastCycleAt + fresh.heartbeatMinutes * 60_000 && isWithinActiveHours(fresh, nowHour()) &&
          !wakeRequestedAt && !remoteLocked() && !deferForWake();
      });
      return;
    }
    // Keep manual chat and user schedules independent of the local autonomy switch.
    // Recheck the resolved model at every metered call, including retries/keepalive.
    if (!scheduledOnly && (policy.protection?.background || policy.protection?.main)) {
      const route = await deps().brain.llm.resolveModelAndKey(cfg.modelId);
      if (!(await allowed(policy, 'muse', route.model)) || ownerFile !== statePath() ||
          !unchanged(policy, readSuper(), 'muse') || remoteLocked() || deferForWake()) {
        dropWake('budget'); return;
      }
    }
    if (restartsThisWindow >= cfg.maxRestartsPerWindow) { dropWake('restartCap'); ledger.inc('daily_muse', 'skipRestartCap'); log(`本窗口预算用尽(${restartsThisWindow}/${cfg.maxRestartsPerWindow})`); return; }
    const lease=trigger==='heartbeat'?await claimHeartbeat(cfg,'heartbeat').catch(()=>null):undefined;
    if(lease===null || (cfg.heartbeatMode==='cloud' && trigger==='heartbeat' && !lease))return;
    let handedOff=false;
    let cycleRunId:string;
    try {
      if(lease&&(!lease.valid()||!unchanged(policy,readSuper(),'muse')||deferForWake()||remoteLocked()))return;
      restartsThisWindow += 1;
      log(`启动第 ${restartsThisWindow}/${cfg.maxRestartsPerWindow} 个思考周期(模型 ${cfg.modelId},档位 ${cfg.mode},触发 ${trigger},计费 ${spent.billable+pool.total}/${cfg.maxTokensPerWindow},毛量 ${spent.gross+pool.gross}/${grossCap})`);
      cycleRunId = await startCycle(cfg, scheduledOnly ? '' : (manual ? MANUAL_WAKE_NOTE : '') + (pause ? catchUpNote(pause, tickAt.getTime()) + buildTriggerKickoff(museFired, 30) : buildTriggerKickoff(museFired)),
        trigger, quietSince, dueMuse, tickAt, scheduledOnly,lease, buildCarry(userId, tickAt, trigCursors, { rules: museFired, entries: dueMuse }, passed, pause?.state.owed));
      handedOff=true;
    } finally {
      if(!handedOff) await lease?.finish(false);
    }
    if (manual && !scheduledOnly) {
      // 起跑的异步准备期间被急停 → agentLoop 把这轮标成 remote_locked 拒跑:叫醒留着,解锁后照办
      let lockedNow = true;
      try { lockedNow = remoteLocked(); } catch { lockedNow = true; }
      if (lockedNow) wakeBlocked = 'locked';
      else { wakeRequestedAt = 0; wakeBlocked = null; }
    }
    // lastFiredAt / lastRun 只在周期真正启动后写回:被上面任何闸挡住 → 下轮重试,不白烧 cooldown。
    // 时刻一律用 tickAt:额度用完退回时按它认「是不是这一轮标的」。过时不补的(passed)一样标成处理过,结果信里会列出来。
    const marked = [...museFired, ...passed.rules];
    if (marked.length) {
      const epochs = new Map(marked.map((t) => [t.id, triggerEpoch(t)]));
      await markTriggersFired([...epochs.keys()], tickAt, trigCursors, epochs);
    }
    await markMuseEntriesFired(cycleRunId, dueMuse, tickAt);
    for (const e of passed.entries) await markEntryFired(MUSE_AGENT_SLUG, e.id, tickAt, e).catch((err: any) => log(`日程 ${e.id} 写回 lastRun 失败:${err?.message || err}`));
    if (pause) await notePauseLaunch(pause, tickAt.getTime()).catch((err: any) => log(`额度停摆状态没写成:${err?.message || err}`));
  } catch (e: any) {
    lastError = e?.message || String(e);
    log(`tick 失败:${lastError}`);
  } finally {
    if (allowSuper && timer && !pendingKick && !wakeRequestedAt && !pendingJournal) {
      try {
        if (remoteLocked()) throw Error('Locked');
        const {runSuper}=await import('./superRuntime.js');
        const user=museUserId();
        await runSuper(user,()=>tokensInWindow(user,loadSpecialAgentsConfig().muse.tokenBudgetWindowHours,true),
          async()=>!!timer && !pendingKick && !wakeRequestedAt && !deferForWake() && !await anyUserRunActive() && !await anyMuseRunActive(user));
      } catch { log('Super Agent activity unavailable'); }
    }
    ticking = false;
    if (pendingKick) { pendingKick = false; kickMuse(); }
  }
}

/** 睡醒稳定期满后补一次巡检(复用 kickTimer:期间来的 kick 会顶掉它,那一轮 tick 仍在稳定期里就再排一次)。
 *  supervisor 没起(单测直调 tick)→ 不自排。 */
function scheduleSettleTick(): void {
  if (!timer) return;
  if (kickTimer) clearTimeout(kickTimer);
  kickTimer = setTimeout(() => { void tick(); }, Math.max(1000, wokeAt + WAKE_SETTLE_MS - Date.now() + 1000));
  (kickTimer as any).unref?.();
}

/** 启动 Muse supervisor（幂等）。间隔取配置的 supervisorPollMinutes；首次 ~15s 后即跑(不必等满一个周期)。 */
/** 巡检间隔(毫秒)= min(supervisorPollMinutes, heartbeatMinutes>0 ? heartbeatMinutes : ∞),下限 1 分钟:
 *  心跳比巡检细时巡检跟着缩,否则「心跳 3 分钟」实际每 5 分钟才醒一次。纯函数,单测钉。 */
export function pollIntervalMs(pollMinutes: number, heartbeatMinutes: number): number {
  const hb = heartbeatMinutes > 0 ? heartbeatMinutes : Number.POSITIVE_INFINITY;
  return Math.max(1, Math.min(pollMinutes, hb)) * 60_000;
}
function nextPollMs(): number {
  let ms = 5 * 60_000;
  try { const m = effectiveMuseConfig(); ms = pollIntervalMs(m.supervisorPollMinutes, m.heartbeatMinutes); } catch { /* 用缺省 */ }
  const wait = quotaNextTryAt - Date.now();
  return wait > 0 ? Math.min(ms, Math.max(wait + 5_000, 15_000)) : ms;
}

export function startMuseSupervisor(): void {
  if (timer) return;
  if (!isLocal()) return;
  // setTimeout 链而非 setInterval:每轮重读配置,用户把心跳改细/改粗下一轮就生效(改配置的路由还会 kickMuse 催一次)。
  const arm = (): void => {
    timer = setTimeout(() => { void tick().finally(() => { if (timer) arm(); }); }, nextPollMs());
    (timer as any).unref?.();
  };
  log(`supervisor 启动(巡检 ${nextPollMs() / 60_000} 分钟;15s 后首次)`);
  arm();
  // 存活心跳:墙钟上隔太久没跳 = 机器睡过,tick 据此推迟起跑(见 aliveBeat)
  lastAliveAt = Date.now();
  aliveTimer = setInterval(() => aliveBeat(), ALIVE_BEAT_MS);
  (aliveTimer as any).unref?.();
  // run 终态 → 催一次评估:event_seen 盯 run.done 的规则不用等满一个巡检周期。
  setRunTerminalListener(() => kickMuse());
  // 首次延迟 15s 即跑(开机不抢资源、但开启后很快就能起来,不必等满一个 poll 周期)。
  kickTimer = setTimeout(() => { void tick(); }, 15_000);
  (kickTimer as any).unref?.();
}

/** 配置变更(如刚启用 Muse)后催一次 tick——免得等满一个巡检周期。 */
export function kickMuse(): void {
  if (!timer) return; // supervisor 未起则不催(boot 时会起)
  if (kickTimer) clearTimeout(kickTimer);
  kickTimer = setTimeout(() => { void tick(); }, 1500);
  (kickTimer as any).unref?.();
}

/** 面板「叫醒」:记一笔、催一次巡检(下一次 tick 当作到点,见 wakeRequestedAt)。supervisor 还没起 → false
 *  (请求照样留着,起来后的第一次巡检照办)。 */
export function requestMuseWake(): boolean {
  aliveBeat(); // 刚开盖就点:先把这次睡醒记上,请求才排在它后面(否则被当成睡前挂着的请求,白等一分钟)
  wakeRequestedAt = Date.now();
  wakeBlocked = null;
  if (!timer) return false;
  kickMuse();
  return true;
}

/** @internal 测试用:跑一轮巡检(P1-K2 锁定测试)。 */
export const __museTickForTests = (): Promise<void> => tick();
/** @internal 测试用:在 now 记一次存活心跳(睡醒稳定期测试)。 */
export const __museAliveBeatForTests = (now: number): void => aliveBeat(now);

export function stopMuseSupervisor(): void {
  void import('./superRuntime.js').then(m=>m.cancelSuper());
  clearMuseCache();
  if (timer) { clearTimeout(timer); timer = null; }
  if (kickTimer) { clearTimeout(kickTimer); kickTimer = null; }
  if (aliveTimer) { clearInterval(aliveTimer); aliveTimer = null; }
}

export interface MuseStatus {
  enabled: boolean;
  hasModel: boolean;
  running: boolean;
  restartsThisWindow: number;
  maxRestartsPerWindow: number;
  lastCycleAt: number | null;
  lastError: string | null;
  sessionId: string | null;
  /** 权限档 / 心跳 / 待批数 / Library 路径(桌面 MuseView 与 Agent Space 用)。 */
  mode: 'ask' | 'agent' | 'auto';
  heartbeatMinutes: number;
  heartbeatAdvice?:Advice;
  pendingApprovals: number;
  libraryDir: string;
  /** 自建 Space:插件目录 + 内容戳(桌面 agentSpaceSync 按戳变化重载 agent-muse 插件;0=目录空/不存在)。 */
  spaceDir: string;
  spaceStamp: number;
  /** Muse 自己定的休眠(set_next_wake):心跳暂停到这个时刻(epoch ms);null = 醒着。 */
  sleepUntil: number | null;
  sleepReason: string | null;
  /** 主动消息下面的反馈按钮开到这个时刻(磨合期 14 天;epoch ms)。null = 还没开始。 */
  feedbackUntil: number | null;
  /** 面板点了「叫醒」、还没起那一轮(11-08)。旧引擎没有这个字段 → 面板不出「叫醒」。 */
  wakePending: boolean;
  /** 上一次叫醒为什么没起来 / 还在等什么;null = 没挡。 */
  wakeBlocked: MuseWakeBlock | null;
  /** 后台模型的额度用完、停着;null = 没停;读不出就没有这个字段(界面不猜)。 */
  quotaPause?: QuotaPauseView | null;
}

export async function museStatus(): Promise<MuseStatus> {
  await loadMuseState(); // 桌面每 4s 轮询,比首个 tick(15s)早:没有这句,启动头 15 秒 lastCycleAt 一律显示「从未」
  let cfg;
  try { cfg = effectiveMuseConfig(); } catch { cfg = null; }
  // sessionId/running 从 DB 实查(进程内 flag 重启后漂移;工作视图的「当前思考」也靠 sessionId 复原)。
  let sessionId = currentSessionId;
  let running = lastRunning;
  try {
    sessionId = sessionId || (await getMuseSessionId(museUserId()));
    running = await anyMuseRunActive(museUserId());
  } catch { /* DB 不可用 → 回退进程内快照 */ }
  let pendingApprovals = 0;
  try { pendingApprovals = await countPendingApprovals(museUserId()); } catch { /* 表未建/DB 不可用 */ }
  if (!spaceStamp) spaceStamp = await spaceDirStamp().catch(() => 0); // 引擎刚起还没跑过周期 → 按磁盘现状算一次
  const sleep = await getMuseSleep().catch(() => null);
  const onboarding = await readMuseOnboarding().catch(() => null);
  const advice=cfg?await heartbeatStatus(cfg):undefined;
  const quotaPause = cfg?.enabled ? await currentPause(museUserId(), await resolveBackgroundModelId(cfg.modelId).catch(() => cfg.modelId)) : null;
  return {
    enabled: !!cfg?.enabled,
    hasModel: !!cfg?.modelId,
    running,
    restartsThisWindow,
    maxRestartsPerWindow: cfg?.maxRestartsPerWindow ?? 0,
    lastCycleAt: lastCycleAt || null,
    lastError,
    sessionId,
    mode: cfg?.mode ?? 'ask',
    heartbeatMinutes: cfg?effectiveHeartbeat(cfg,advice).heartbeatMinutes:120,
    ...(advice&&{heartbeatAdvice:advice}),
    pendingApprovals,
    libraryDir: museLibraryDir(),
    spaceDir: museSpaceDir(),
    spaceStamp,
    sleepUntil: sleep?.until ?? null,
    sleepReason: sleep?.reason ?? null,
    feedbackUntil: onboarding ? onboarding.startedAt + MUSE_ONBOARDING_MS : null,
    wakePending: wakeRequestedAt > 0,
    wakeBlocked,
    ...(quotaPause !== undefined && { quotaPause }),
  };
}

/** 面板「最近几轮」的一行(11-08)。trigger 是 cycleTrigger 的原串(升级前跑的轮次没记 → null);
 *  files = 这一轮真写过的文件数(检查点 manifest,同 Journal 那列);todos = 这一轮提的待办数(每个周期一个会话,按会话数)。 */
export interface MuseRound {
  runId: string;
  sessionId: string;
  status: string;
  trigger: string | null;
  startedAt: number;
  /** 最后一次更新(终态时 = 结束时刻);在跑的轮次是 null。 */
  endedAt: number | null;
  files: number;
  todos: number;
  error: string | null;
  quota?: RoundQuota['quota'];
  stopped?: RoundQuota['stopped'];
  caught?: RoundQuota['caught'];
}

/** 最近几轮周期(新 → 旧)。只取带 `input.background === 'muse'` 的后台周期:手聊进 Muse 会话的 run、
 *  input 读不出的老行都不算。按页往回翻(每页 40、最多 5 页),手聊再多也挤不掉后台轮次;
 *  input 在 PG 是 JSONB、在 SQLite 是文本,过滤放在 JS 里,SQL 两边通用。 */
async function recentMuseRuns(limit: number) {
  const n = Math.min(200, Math.max(1, Math.floor(limit) || 3));
  const userId = museUserId();
  const PAGE = 40;
  const picked: { r: any; input: any }[] = [];
  for (let page = 0; page < 5 && picked.length < n; page++) {
    const rows = await query<any[]>(
      `SELECT r.id, r.session_id, r.status, r.error, r.input, r.model_id, r.created_at, r.updated_at FROM agent_runs r
       JOIN chat_sessions s ON s.id = r.session_id
       WHERE s.kind = 'muse' AND s.user_id = ? ORDER BY r.created_at DESC LIMIT ${PAGE} OFFSET ${page * PAGE}`,
      [userId],
    );
    for (const r of rows || []) {
      let input: any = r.input;
      try { if (typeof input === 'string') input = JSON.parse(input); } catch { input = null; }
      if (input && input.background === 'muse') picked.push({ r, input });
      if (picked.length >= n) break;
    }
    if ((rows || []).length < PAGE) break;
  }
  return picked;
}

export interface MuseFailure {
  kind: 'quota' | 'other';
  /** 走的是 ChatGPT 订阅(codex/ 直连),提示里点名是哪份额度 */
  chatgpt: boolean;
  /** 连着失败的后台轮次;只往回看 FAILURE_LOOKBACK 轮,到顶时 capped = true */
  count: number;
  capped: boolean;
  /** 上游报的额度恢复时刻(ms);没报就没有 */
  resetAt?: number;
  error: string;
}
const FAILURE_LOOKBACK = 20;

/** 最近收尾的后台轮次是不是连着失败(rows 新 → 旧)。排队 / 在跑 / 被停下的不算数;换过模型后旧失败不再代表现状,不报;
 *  额度恢复时刻已过也不报,等下一轮的结果。 */
export function museFailureOf(rows: readonly { status: string; error: unknown; model_id: unknown }[], modelId: string, now = Date.now()): MuseFailure | undefined {
  const ended = rows.filter((r) => r.status === 'done' || r.status === 'failed');
  const ok = ended.findIndex((r) => r.status !== 'failed' || String(r.model_id) !== modelId);
  const count = ok < 0 ? ended.length : ok;
  if (!count) return;
  const raw = String(ended[0].error || '');
  const quota = quotaExhaustedText(raw);
  const at = quota ? Date.parse(/\bat (\d{4}-\d\d-\d\dT[\d:.]+Z)\)/.exec(raw)?.[1] || '') : NaN;
  if (Number.isFinite(at) && at <= now) return;
  return {
    kind: quota ? 'quota' : 'other',
    chatgpt: modelId.startsWith('codex/'),
    count,
    capped: ok < 0 && rows.length >= FAILURE_LOOKBACK,
    ...(Number.isFinite(at) ? { resetAt: at } : {}),
    error: displayText(raw, 200),
  };
}
export async function museFailure(modelId: string): Promise<MuseFailure | undefined> {
  return museFailureOf((await recentMuseRuns(FAILURE_LOOKBACK)).map(({ r }) => r), modelId);
}

/** 本机运行日志。只读白名单字段，续缓存沿用已结束的 runId，不能按结束时间截断。 */
export async function museRuntimeLog() {
  const picked = await recentMuseRuns(20);
  if (!picked.length) return [];
  const rows = await query<any[]>(
    `SELECT run_id, payload, created_at FROM agent_run_events
     WHERE run_id IN (${picked.map(() => '?').join(',')}) AND type = 'usage' ORDER BY run_id, seq`,
    picked.map(({ r }) => r.id),
  );
  type Usage = { input: number; output: number; cached: number; reportedInput: number; calls: number };
  const empty = (): Usage => ({ input: 0, output: 0, cached: 0, reportedInput: 0, calls: 0 });
  const byRun = new Map(picked.map(({ r }) => [r.id, {
    run: empty(), keepalive: empty(), lastRefreshAt: null as number | null,
  }]));
  for (const row of rows) {
    const group = byRun.get(row.run_id);
    if (!group) continue;
    const payload = usageOf(row.payload);
    const usage = museUsage(payload);
    if (!usage) continue;
    const refresh = payload.phase === 'muse-keepalive';
    const stats = refresh ? group.keepalive : group.run;
    if (refresh) group.lastRefreshAt = dbTimeMs(row.created_at);
    stats.calls++;
    stats.input += usage.input;
    stats.output += usage.output;
    if (usage.cached !== null) {
      stats.reportedInput += usage.input;
      stats.cached += usage.cached;
    }
  }
  return picked.map(({ r, input }) => {
    const trigger = String(input.museTrigger || '').split(':')[0];
    const cfg = input.museSettings;
    return {
      startedAt: dbTimeMs(r.created_at),
      endedAt: ['queued', 'running'].includes(r.status) ? null : dbTimeMs(r.updated_at),
      status: r.status,
      model: r.model_id,
      trigger: ['manual', 'heartbeat', 'rule', 'schedule', 'catchup'].includes(trigger) ? trigger : 'unknown',
      settings: cfg ? { mode: cfg.mode, heartbeatMinutes: cfg.heartbeatMinutes, cacheKeepalive: cfg.cacheKeepalive,
        cacheKeepaliveMinutes: cfg.cacheKeepaliveMinutes } : null,
      ...byRun.get(r.id)!,
    };
  });
}

export async function museRecentRounds(limit = 3): Promise<MuseRound[]> {
  const userId = museUserId();
  const picked = await recentMuseRuns(Math.min(20, limit));
  if (!picked.length) return [];
  // 待办按「这一轮」算:同一会话里、这轮开始到结束(在跑 = 到现在)后 60 秒内落的。老版本一个会话跑多轮、
  // 或这轮之后在会话里手聊又提的待办,都不算到这一轮头上。
  const sids = [...new Set(picked.map((x) => String(x.r.session_id)))];
  const todoRows = await query<any[]>(
    `SELECT source_session_id, created_at FROM muse_todos WHERE user_id = ? AND source_session_id IN (${sids.map(() => '?').join(',')})`,
    [userId, ...sids],
  ).catch(() => []);
  const todosIn = (sid: string, from: number, to: number): number =>
    (todoRows || []).filter((t) => String(t.source_session_id) === sid && (() => { const at = dbTimeMs(t.created_at); return at >= from - 5_000 && at <= to + 60_000; })()).length;
  const quotas = await roundQuotas(userId, picked);
  return Promise.all(picked.map(async ({ r, input }) => {
    const live = r.status === 'queued' || r.status === 'running';
    const startedAt = dbTimeMs(r.created_at);
    const endedAt = live ? null : dbTimeMs(r.updated_at);
    return {
      runId: String(r.id),
      sessionId: String(r.session_id),
      status: String(r.status),
      trigger: typeof input?.museTrigger === 'string' ? input.museTrigger : null,
      startedAt: Number.isFinite(startedAt) ? startedAt : 0,
      endedAt: endedAt != null && Number.isFinite(endedAt) ? endedAt : null,
      files: await filesTouched(String(r.session_id), String(r.id)),
      todos: Number.isFinite(startedAt) ? todosIn(String(r.session_id), startedAt, endedAt != null && Number.isFinite(endedAt) ? endedAt : Date.now()) : 0,
      error: r.error ? displayText(String(r.error), 200) : null,
      ...quotas.get(String(r.id)),
    };
  }));
}
