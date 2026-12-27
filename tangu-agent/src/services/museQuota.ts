/**
 * 后台模型的额度用完了:停住、说一声、到点补上。
 *
 * 一次停摆 = 第一次因额度失败的那一轮,到下一轮跑成为止;一行 muse_quota_pauses,一封信。
 * 自动化自己撞上额度的停摆(卜算子关着,或者它还没醒)在 automationQuota.ts:同一张表,state.kind = 'automation',不进这里的状态机;
 * 同一份额度两边都撞上时合成一封信(卜算子接手原来那封)。
 * 巡检(muse.ts tick)是唯一的写者:settleQuota 按 agent_runs 里收尾了的轮次推进状态,noteOwed 记下被挡住的事。
 * 界面(状态、信里的卡、最近几轮)只经 currentPause / readPause / roundQuotas 读这一行,不各算各的。
 *
 * 不变量:
 *  1. 被挡下的规则和日程不标成处理过。标成「没补」的先记进 skipped,结尾的信里一定列出来。
 *  2. 一轮带走的事只有在「额度用完,且一个工具都没调用」时退回(release);查不出动没动过工具 = 不退回。
 *     别的失败、动过工具的,记进 half,不重做。
 *  3. 停摆状态读不出来 = 不知道:照常起跑,不当停着,也不当恢复了,更不写回。
 *  4. 停摆与信的编号都由第一次失败的 runId 推出来,行丢了从 agent_runs 重新推出同一个编号,不会有第二封信。
 *  5. 退回和补跑都先比对:规则比 triggerEpoch 和 lastFiredAt,日程比 executionRevision;用户改过、删掉的以用户的为准。
 *
 * 欠账为什么要落库、不等恢复后再评估一次:「每天几点」只认当天,活动日志只读近一天,电脑上的事件两小时就不新鲜,
 * 停几天之后再评估,这些事已经看不见了。
 */
import { v5 as uuidv5 } from 'uuid';
import { query } from '../core/db.js';
import { deps } from '../seams/runtime.js';
import { relaySettings } from '../llm/quotaRelay.js';
import { classifyRunErrorText } from '../contracts/runErrorKind.js';
import { isChatgptPlan, quotaSource } from '../contracts/quotaSource.js';
import type { QuotaItemView, QuotaPauseView, RoundQuota } from '../contracts/quotaPause.js';
import { MUSE_SENDER_ID, sendInboxMessage } from '../tools/builtin/inboxSend.js';
import { MUSE_AGENT_SLUG } from '../agents/agentRegistry.js';
import { executionRevision, scheduleInput, type MuseReceipt } from './agentScheduleExecution.js';
import { parseRepeat, restoreEntryRun, type ScheduleEntry } from './agentSchedule.js';
import { museSlot } from './museSchedule.js';
import { getTriggerSource } from './triggerRegistry.js';
import { forgetQuotaOut, isDirectModel } from './memoryQuotaFallback.js';
import { hostedQuota, readBalance, type HostedQuota } from './superQuota.js';
import { parseEveryInterval, parseLocalMinute, restoreTriggers, triggerEpoch, type EventCursor, type MuseTrigger, type TriggerMark } from './museTriggers.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** 停着时隔这么久再看一次云端余额。 */
const BALANCE_EVERY_MS = 60_000;
/** 看时候的事,晚过这么久就不补。 */
export const STALE_AFTER_MS = 12 * HOUR;
/** 说了几点恢复、停不到这么久的不发信;没说几点恢复的,用完就发。 */
export const LETTER_AFTER_MS = 6 * HOUR;
/** 没说几点恢复:隔这么久试一次。 */
export const RETRY_EVERY_MS = HOUR;
/** 命中了却说不出发生时刻的规则(电脑上的事件、日历):同一个信号最多连着命中两小时,隔得更久算新的一次。 */
const SAME_SIGNAL_MS = 2 * HOUR;

/** 欠着的一件事。epoch = 规则的 triggerEpoch / 日程的 executionRevision;dueAt = 最近一次该跑的时刻。 */
export interface QuotaItem { kind: 'rule' | 'schedule'; id: string; epoch: string; name: string; dueAt: number; lasting: boolean }

/** 起跑时写进 agent_runs.input.museCarry:这一轮带走了什么、标记之前是什么样,失败后按它退回。 */
export interface MuseCarry {
  /** 标记时写下的时刻(ISO);退回前拿它比对,不是它写的不动。 */
  firedAt: string;
  items: QuotaItem[];
  skipped: QuotaItem[];
  rules: Record<string, TriggerMark>;
  entries: Record<string, { epoch: string; lastRun: string }>;
}

interface PauseResult { runId: string; sessionId: string; at: number; via: 'quota' | 'model' | 'fallback' }
export interface PauseState {
  /** 自动化自己的停摆(automationQuota.ts);不写 = 卜算子的。 */
  kind?: 'automation';
  /** 托管模型用完的是哪一桶哪一档(从云端余额推;读不到就没有)。有它时 resetAt 也来自余额。 */
  hosted?: Pick<HostedQuota, 'background' | 'period'> | null;
  /** 接手的那封信属于哪次停摆;不写 = 自己的。 */
  letterOf?: string;
  /** 自动化的停摆:因额度没跑成的次数。 */
  failed?: number;
  /** 最近一次因额度失败的模型。 */
  modelId: string;
  startedAt: number;
  firstRunId: string;
  resetAt: number | null;
  /** 到这时再起一轮;null = 已经起过,结果不是额度问题,按平常的节奏跑。 */
  nextTryAt: number | null;
  /** 过了额度这一关、但那一轮因为别的原因没成:到这时再起一轮。不算停着;没有心跳的人也等得到收尾。 */
  resumeAt: number | null;
  /** 用户最近一次「试一次」没成的时刻。 */
  triedAt: number | null;
  /** 最近一次失败时没接住的后备模型:换过去它也用完了,或者设着却没换过去(接力不认的报错)。 */
  fallback: string | null;
  /** 额度回来的时刻:迟到算到这里为止。 */
  clearedAt: number | null;
  owed: QuotaItem[];
  done: QuotaItem[];
  skipped: QuotaItem[];
  half: QuotaItem[];
  /** 已经算进来的最后一轮。 */
  lastRunId: string;
  /** 这一轮要退回、还没确认退完;中途断电,下次巡检接着退。 */
  releaseRunId: string | null;
  letter: { sentAt: number; digest: string } | null;
  result: PauseResult | null;
}
export interface Pause { id: string; userId: string; endedAt: number | null; state: PauseState }

/** 收尾了的后台轮次(recentMuseRuns 的一行)。 */
export interface QuotaRun { r: { id: string; session_id: unknown; status: string; error: unknown; model_id: unknown; created_at: unknown; updated_at: unknown }; input: Record<string, any> }

const PAUSE_NS = uuidv5('tangu:muse-quota-pause', uuidv5.URL);
export const pauseIdOf = (userId: string, runId: string): string => uuidv5(`${userId}:${runId}`, PAUSE_NS);
const letterIdOf = (pauseId: string): string => uuidv5(`letter:${pauseId}`, PAUSE_NS);
const itemKey = (i: QuotaItem): string => `${i.kind}:${i.id}`;
const log = (m: string): void => { try { deps().host.log?.(`[muse] ${m}`); } catch { /* 宿主还没接上 */ } };

/** 库里的时间列 → epoch ms:SQLite 的 CURRENT_TIMESTAMP 是不带时区的 UTC 串,PG 回 Date。读不出 → NaN。 */
export function dbTimeMs(v: unknown): number {
  if (v instanceof Date) return v.getTime();
  const s = String(v || '');
  return s ? Date.parse(s.replace(' ', 'T') + (/(?:[zZ]|[+-]\d\d:?\d\d)$/.test(s) ? '' : 'Z')) : NaN;
}

/** 报错里写明的恢复时刻(openaiResponses 拼的 `at <ISO>)`);没写 → null。 */
export function quotaResetFrom(error: unknown): number | null {
  const at = Date.parse(/\bat (\d{4}-\d\d-\d\dT[\d:.]+Z)\)/.exec(String(error || ''))?.[1] || '');
  return Number.isFinite(at) ? at : null;
}
export const isQuotaFailure = (run: Pick<QuotaRun, 'r'>): boolean => run.r.status === 'failed' && classifyRunErrorText(String(run.r.error || '')) === 'quota';

// ── 存取 ────────────────────────────────────────────────────────────────────

function parsePause(row: any): Pause {
  const state = JSON.parse(String(row.state)) as PauseState;
  if (!state || typeof state.modelId !== 'string' || !Array.isArray(state.owed) || !Number.isFinite(state.startedAt)) throw new Error('Invalid quota pause');
  return { id: String(row.id), userId: String(row.user_id), endedAt: row.ended_at == null ? null : Number(row.ended_at), state };
}
/** 还没结束的停摆,新 → 旧,两种都在。 */
export const openPauses = async (userId: string): Promise<Pause[]> =>
  (await query<any[]>('SELECT * FROM muse_quota_pauses WHERE user_id = ? AND ended_at IS NULL ORDER BY started_at DESC', [userId])).map(parsePause);
/** 卜算子开着的那次停摆;没有 → null。读不出、解析不了 → 抛(不知道),调用方照常起跑、不写回。 */
export const openPause = async (userId: string): Promise<Pause | null> => (await openPauses(userId)).find((p) => p.state.kind !== 'automation') ?? null;
/** 记忆用:这个模型是不是已经知道停着(卜算子或自动化撞上的)。 */
export const pausedOn = async (userId: string, modelId: string): Promise<boolean> =>
  (await openPauses(userId)).some(({ state: s }) => s.modelId === modelId && s.nextTryAt !== null && Date.now() < s.nextTryAt);
export const anyPaused = async (userId: string): Promise<boolean> => (await openPauses(userId)).length > 0;
export async function readPause(userId: string, id: string): Promise<Pause | null> {
  const [row] = await query<any[]>('SELECT * FROM muse_quota_pauses WHERE id = ? AND user_id = ?', [id, userId]);
  return row ? parsePause(row) : null;
}
export async function savePause(p: Pause): Promise<void> {
  await query(
    `INSERT INTO muse_quota_pauses (id, user_id, started_at, ended_at, state) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET ended_at = excluded.ended_at, state = excluded.state`,
    [p.id, p.userId, p.state.startedAt, p.endedAt, JSON.stringify(p.state)],
  );
}

// ── 欠着的事 ────────────────────────────────────────────────────────────────

const WEEK = 7 * DAY;
/** 晚了也有用:一周以上一次的、文件和表格改动触发的。其余都是看时候的事,周期在一天以上、不到一周的也算。 */
const lastingRule = (t: MuseTrigger): boolean =>
  t.cond.type === 'db_changed' || t.cond.type === 'file_chars_gte' || (t.cond.type === 'every' && (parseEveryInterval(t.cond.interval) ?? 0) >= WEEK);

/** 规则这次命中是几点的事;说不出 → null。 */
function occurredAt(t: MuseTrigger, cursor: EventCursor | undefined, now: number): number | null {
  const m = t.cond.type === 'event_seen' && /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)$/.exec(cursor?.ts ?? '');
  const at = m ? parseLocalMinute(`${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}`)?.getTime()
    : Date.parse(getTriggerSource(t.cond.type)?.nextRunAt?.(t, new Date(now)) ?? '');
  return at !== undefined && Number.isFinite(at) && at <= now ? at : null;
}
const ruleItem = (t: MuseTrigger, dueAt: number): QuotaItem => ({ kind: 'rule', id: t.id, epoch: triggerEpoch(t), name: t.desc, dueAt, lasting: lastingRule(t) });
const entryItem = (userId: string, e: ScheduleEntry, now: Date): QuotaItem => ({
  kind: 'schedule', id: e.id, epoch: executionRevision(e), name: e.name,
  dueAt: Date.parse(museSlot(userId, e, now)?.dueAt ?? '') || now.getTime(), lasting: (parseRepeat(e.repeat) ?? 0) >= WEEK,
});

/** 起跑时要写进 run 的那份底:带走什么、跳过什么、标记之前各是什么样。 */
export function buildCarry(userId: string, now: Date, cursors: Record<string, EventCursor>, taken: { rules: MuseTrigger[]; entries: ScheduleEntry[] },
  skipped: { rules: MuseTrigger[]; entries: ScheduleEntry[] }, owed: readonly QuotaItem[] = []): MuseCarry | undefined {
  const known = new Map(owed.map((i) => [itemKey(i), i]));
  const itemOf = (t: MuseTrigger): QuotaItem => known.get(`rule:${t.id}`) ?? ruleItem(t, occurredAt(t, cursors[t.id], now.getTime()) ?? now.getTime());
  const items = [...taken.rules.map(itemOf), ...taken.entries.map((e) => entryItem(userId, e, now))];
  const passed = [...skipped.rules.map(itemOf), ...skipped.entries.map((e) => entryItem(userId, e, now))];
  if (!items.length && !passed.length) return undefined;
  return {
    firedAt: now.toISOString(), items, skipped: passed,
    rules: Object.fromEntries(taken.rules.map((t) => [t.id, { epoch: triggerEpoch(t), enabled: t.enabled, lastFiredAt: t.lastFiredAt, lastEventCursor: t.lastEventCursor, firedDay: t.firedDay }])),
    entries: Object.fromEntries(taken.entries.map((e) => [e.id, { epoch: executionRevision(e), lastRun: e.lastRun }])),
  };
}

/** 把这次巡检看到的事并进欠账。规则按 id 只留最近一次;日程的到期算得出来,整份按现状替换。 */
export async function noteOwed(p: Pause, rules: MuseTrigger[], cursors: Record<string, EventCursor>, entries: ScheduleEntry[] | null, now: Date): Promise<void> {
  const at = now.getTime();
  const next = new Map(p.state.owed.filter((i) => entries === null || i.kind === 'rule').map((i) => [itemKey(i), i]));
  for (const t of rules) {
    const prev = next.get(`rule:${t.id}`);
    const seen = occurredAt(t, cursors[t.id], at) ?? (prev?.epoch === triggerEpoch(t) && at - prev.dueAt < SAME_SIGNAL_MS ? prev.dueAt : at);
    next.set(`rule:${t.id}`, ruleItem(t, seen));
  }
  for (const e of entries ?? []) next.set(`schedule:${e.id}`, entryItem(p.userId, e, now));
  const owed = [...next.values()];
  if (JSON.stringify(owed) === JSON.stringify(p.state.owed)) return;
  p.state.owed = owed;
  await savePause(p);
}

/** 欠着的规则里现在还作数的:还在、还开着、触发条件没改过、仍归 Muse 做。 */
export function liveOwedRules(p: Pause, triggers: MuseTrigger[], isMuseRule: (t: MuseTrigger) => boolean): MuseTrigger[] {
  const byId = new Map(triggers.map((t) => [t.id, t]));
  return p.state.owed.flatMap((i) => {
    const t = i.kind === 'rule' ? byId.get(i.id) : undefined;
    return t && t.enabled && triggerEpoch(t) === i.epoch && isMuseRule(t) ? [t] : [];
  });
}

/** 这件事过时了没有。迟到从该跑的那一刻算到额度回来的那一刻;停摆之前就因为别的原因(关机、让位)晚了十二小时以上的,
 *  那一段不算在额度头上,从停摆开始算。 */
export function isStale(item: Pick<QuotaItem, 'dueAt' | 'lasting'>, startedAt: number, cutoff: number): boolean {
  if (item.lasting) return false;
  const from = startedAt - item.dueAt > STALE_AFTER_MS ? startedAt : item.dueAt;
  return cutoff - from > STALE_AFTER_MS;
}

export interface CatchUp { rules: MuseTrigger[]; entries: ScheduleEntry[]; skipped: { rules: MuseTrigger[]; entries: ScheduleEntry[] } }
/** 起跑前把欠着的分成补和不补。 */
export function splitOwed(p: Pause, rules: MuseTrigger[], entries: ScheduleEntry[], now: Date): CatchUp {
  const { startedAt, resetAt, clearedAt, owed } = p.state;
  const at = now.getTime();
  const cutoff = clearedAt ?? (resetAt !== null && resetAt <= at ? resetAt : at);
  const items = new Map(owed.map((i) => [itemKey(i), i]));
  const stale = (key: string, fallback: () => QuotaItem): boolean => isStale(items.get(key) ?? fallback(), startedAt, cutoff);
  const out: CatchUp = { rules: [], entries: [], skipped: { rules: [], entries: [] } };
  for (const t of rules) (stale(`rule:${t.id}`, () => ruleItem(t, at)) ? out.skipped : out).rules.push(t);
  for (const e of entries) (stale(`schedule:${e.id}`, () => entryItem(p.userId, e, now)) ? out.skipped : out).entries.push(e);
  return out;
}

/** 起跑成功:记下额度算哪一刻回来的,之后再起的轮次按同一刻算迟到。 */
export async function notePauseLaunch(p: Pause, now: number): Promise<void> {
  const { resetAt } = p.state;
  p.state.clearedAt ??= resetAt !== null && resetAt <= now ? resetAt : now;
  await savePause(p);
}

// ── 停不停 ──────────────────────────────────────────────────────────────────

/** 现在设着的后备模型;没设、开着「换之前先问我」(后台没人可问)→ null。 */
const usableFallback = (): string | null => { const { fallback, ask } = relaySettings(); return ask ? null : fallback; };
/** 它接不接得住:没有、和后台模型同一份额度、或者上次就没接住 → 接不住。 */
function fallbackCovers(state: PauseState, modelId: string): boolean {
  const fallback = usableFallback();
  return !!fallback && quotaSource(fallback) !== quotaSource(modelId) && fallback !== state.fallback;
}
/** 额度还没回来(界面显示「停着」)。换了来源或有后备接着 = 不停。 */
export function isPaused(p: Pause, modelId: string, now = Date.now()): boolean {
  const s = p.state;
  return !p.endedAt && s.nextTryAt !== null && now < s.nextTryAt && quotaSource(modelId) === quotaSource(s.modelId) && !fallbackCovers(s, modelId);
}
/** 这次巡检不许起轮:停着,而且还是上次失败的那个模型(换到同一份订阅的别的模型,放它试一次)。 */
export const isBlocked = (p: Pause, modelId: string, now = Date.now()): boolean => isPaused(p, modelId, now) && modelId === p.state.modelId;
/** 该起补跑的那一轮了:到了再试的时刻,或者换了模型、有了后备。 */
export const shouldResume = (p: Pause, modelId: string, now = Date.now()): boolean =>
  !p.endedAt && (p.state.owed.some((i) => i.kind === 'rule') || (p.state.nextTryAt !== null && !isBlocked(p, modelId, now)) || (!!p.state.resumeAt && now >= p.state.resumeAt));
/** 停摆期间的事还有没补的(还欠着就不收尾);额度回来之后才到期的按平常的节奏走,不算。欠着的日程自己会到期起跑,不用 shouldResume 催。 */
const stillOwed = (s: PauseState): boolean => s.owed.some((i) => i.kind === 'rule' || i.dueAt <= (s.clearedAt ?? Infinity));

// ── 按收尾了的轮次推进 ──────────────────────────────────────────────────────

/** 这一轮动没动过工具。查询失败往上抛 = 不知道,这次巡检不推进。 */
async function usedTools(runId: string): Promise<boolean> {
  const events = await query<any[]>("SELECT 1 FROM agent_run_events WHERE run_id = ? AND type IN ('tool_call', 'tool_result') LIMIT 1", [runId]);
  if (events.length) return true;
  const steps = await query<any[]>('SELECT tool_calls FROM agent_steps WHERE run_id = ? AND tool_calls IS NOT NULL', [runId]);
  return steps.some((s) => !['', '[]', 'null'].includes(typeof s.tool_calls === 'string' ? s.tool_calls : JSON.stringify(s.tool_calls)));
}
/** 这一轮因为额度用完换过的后备模型(agentLoop 的 model_fallback 状态行)。 */
export async function relayedTo(runId: string): Promise<string | null> {
  const rows = await query<any[]>("SELECT payload FROM agent_run_events WHERE run_id = ? AND type = 'status'", [runId]);
  for (const { payload } of rows) {
    const p = typeof payload === 'string' ? JSON.parse(payload) : payload;
    if (p?.phase === 'model_fallback' && p.reason === 'quota' && p.to) return String(p.to);
  }
  return null;
}
/** 402 不带恢复时刻:托管模型从云端余额推。自己接的来源、读不到余额 → undefined。 */
export const hostedState = async (modelId: string): Promise<HostedQuota | undefined> => (isDirectModel(modelId) ? undefined : hostedQuota(await readBalance().catch(() => undefined), modelId, true));
const merge = (into: QuotaItem[], add: QuotaItem[]): QuotaItem[] => [...new Map([...into, ...add].map((i) => [`${itemKey(i)}:${i.dueAt}`, i])).values()];
const without = (from: QuotaItem[], drop: QuotaItem[]): QuotaItem[] => { const keys = new Set(drop.map(itemKey)); return from.filter((i) => !keys.has(itemKey(i))); };

/** 几点恢复:报错里写了就用它,没写又是托管模型就看余额。 */
export async function noteReset(s: PauseState, error: unknown, at: number): Promise<void> {
  const told = quotaResetFrom(error);
  const hosted = told === null ? await hostedState(s.modelId) : undefined;
  if (hosted) balanceSeenAt.set(s.modelId, Date.now());
  s.hosted = hosted?.out ? { background: hosted.background, period: hosted.period } : null;
  s.resetAt = told !== null ? (told > at ? told : null) : hosted?.out ? hosted.resetAt : null;
}
const balanceSeenAt = new Map<string, number>();
/**
 * 停着的时候再看一眼余额:额度提前回来了(转入、重置卡、打开「用完后改用 AI 额度继续」)就不用等到重置日。
 * 只认之前余额确实说过「用完了」的那种:余额一直说还有、调用却被拒,是别的原因,照每小时一次试。
 * 返回 true = 回来了。
 */
export async function hostedBack(s: PauseState, now: number): Promise<boolean> {
  const due = s.resetAt !== null && s.resetAt <= now; // 说好的时刻到了:一定看一眼,可能还欠着上一期的
  if (!s.hosted || (!due && now - (balanceSeenAt.get(s.modelId) ?? 0) < BALANCE_EVERY_MS)) return false;
  balanceSeenAt.set(s.modelId, now);
  const q = await hostedState(s.modelId);
  if (!q) return false;
  if (!q.out) return true;
  s.hosted = { background: q.background, period: q.period };
  if (q.resetAt !== null && q.resetAt !== s.resetAt) s.nextTryAt = s.resetAt = q.resetAt;
  return false;
}

async function absorb(p: Pause, run: QuotaRun): Promise<void> {
  const s = p.state;
  const carry = run.input.museCarry as MuseCarry | undefined;
  const items = carry?.items ?? [];
  const model = String(run.r.model_id || '');
  const at = dbTimeMs(run.r.updated_at) || Date.now();
  const manual = run.input.museTrigger === 'manual';
  if (isQuotaFailure(run)) {
    const touched = items.length > 0 && await usedTools(run.r.id);
    const relayed = await relayedTo(run.r.id);
    if (touched) s.half = merge(s.half, items);
    else if (items.length) s.releaseRunId = run.r.id;
    s.owed = touched ? without(s.owed, items) : [...new Map([...s.owed, ...items].map((i) => [itemKey(i), i])).values()];
    s.modelId = model;
    s.fallback = relayed ?? usableFallback();
    await noteReset(s, run.r.error, at);
    s.nextTryAt = s.resetAt ?? at + RETRY_EVERY_MS;
    s.clearedAt = null;
    s.triedAt = manual ? at : null;
    s.resumeAt = null;
    s.result = null;
  } else {
    s.owed = without(s.owed, items);
    if (run.r.status === 'done') {
      s.done = merge(s.done, items);
      s.result = { runId: run.r.id, sessionId: String(run.r.session_id || ''), at: dbTimeMs(run.r.created_at) || at, via: quotaSource(model) !== quotaSource(s.modelId) ? 'model' : await relayedTo(run.r.id) ? 'fallback' : 'quota' };
      s.nextTryAt = null;
      s.resumeAt = null;
    } else {
      s.half = merge(s.half, items);
      // 停着的时候手动试的那一轮因为别的原因没成:额度还是没回来,接着等;其余的说明已经过了额度这一关。
      if (!isBlocked(p, model)) { s.nextTryAt = null; s.resumeAt = s.result ? null : at + RETRY_EVERY_MS; }
    }
  }
  s.skipped = merge(s.skipped, carry?.skipped ?? []);
  s.owed = without(s.owed, carry?.skipped ?? []);
  s.lastRunId = run.r.id;
}

/** 退回一轮带走的事:删掉它占住的日程回执,再把日程和规则改回标记之前的样子。每一步都可以重做。 */
async function release(p: Pause, run: QuotaRun): Promise<void> {
  const carry = run.input.museCarry as MuseCarry;
  const moved = new Set<string>(); // 回执已经归了别的轮次:lastRun 是那一轮的,不动
  for (const slot of (scheduleInput(run.input).scheduleOccurrences ?? []) as MuseReceipt[]) {
    // 先删回执再还原 lastRun:反过来的话,pendingMuseEntries 看到回执还在,会把 lastRun 重新写上。
    const [row] = await query<any[]>("SELECT steps FROM automation_executions WHERE id = ? AND user_id = ? AND trigger_id LIKE 'sched:muse:%'", [slot.occurrenceId, p.userId]);
    if (!row) continue;
    if ((JSON.parse(String(row.steps)) as MuseReceipt[])[0]?.executionRunId !== run.r.id) moved.add(slot.entryId);
    else await query('DELETE FROM automation_executions WHERE id = ? AND user_id = ? AND steps = ?', [slot.occurrenceId, p.userId, row.steps]);
  }
  for (const [id, was] of Object.entries(carry.entries)) if (!moved.has(id)) await restoreEntryRun(MUSE_AGENT_SLUG, id, was.lastRun, carry.firedAt, (e) => executionRevision(e) === was.epoch);
  await restoreTriggers(carry.rules, carry.firedAt);
}

/** 从最近的轮次里认出一次新的停摆:往回找到上一次跑成之后的第一次额度失败。
 *  runs = 那一轮起的所有轮次(新 → 旧),逐轮算进来:状态读不到的那段时间可能已经失败过好几轮,每一轮带走的事都要退回。 */
function detect(userId: string, runs: readonly QuotaRun[]): { pause: Pause; runs: QuotaRun[] } | null {
  const ended = runs.filter((x) => !['queued', 'running'].includes(x.r.status));
  const ok = ended.findIndex((x) => x.r.status === 'done');
  const since = ok < 0 ? ended : ended.slice(0, ok);
  const first = since.filter(isQuotaFailure).at(-1);
  if (!first) return null;
  const startedAt = dbTimeMs(first.r.created_at) || Date.now();
  return { runs: since.slice(0, since.indexOf(first) + 1), pause: {
    id: pauseIdOf(userId, first.r.id), userId, endedAt: null,
    state: { modelId: String(ended[0].r.model_id || ''), startedAt, firstRunId: first.r.id, resetAt: null, nextTryAt: null, resumeAt: null, triedAt: null, fallback: null, clearedAt: null,
      owed: [], done: [], skipped: [], half: [], lastRunId: '', releaseRunId: null, letter: null, result: null },
  } };
}

/**
 * 巡检开头调一次:把上次巡检之后收尾的轮次算进停摆状态,该退回的退回,该写信的写信。返回开着的停摆,没有 → null。
 * 抛错 = 不知道(见头注第 3 条)。runs(n) 给最近 n 轮后台周期,新 → 旧。
 */
export async function settleQuota(userId: string, modelId: string, runs: (n: number) => Promise<QuotaRun[]>,
  rules: { load: () => Promise<MuseTrigger[] | undefined>; isMuse: (t: MuseTrigger) => boolean },
  facts: (modelId: string) => Promise<LetterFacts>): Promise<Pause | null> {
  let p = await openPause(userId);
  const recent = await runs(20);
  let fresh: QuotaRun[];
  if (p) {
    const seen = recent.findIndex((x) => x.r.id === p!.state.lastRunId);
    fresh = seen < 0 ? recent.filter((x) => dbTimeMs(x.r.created_at) > p!.state.startedAt) : recent.slice(0, seen);
  } else {
    // 不能只看最近一轮:状态读不到的那次巡检会照常起跑,额度失败后面可能已经跟着一轮别的失败。
    if (!detect(userId, recent)) return null;
    const found = detect(userId, await runs(200));
    if (!found) return null;
    p = found.pause;
    fresh = found.runs;
    const { r } = fresh.find(isQuotaFailure)!;
    // 早就过去的失败(升级前的、关机期间恢复了的),又没有要退回的事:没什么可停的。
    if (!fresh.some((x) => isQuotaFailure(x) && (x.input.museCarry as MuseCarry | undefined)?.items.length) &&
      (quotaResetFrom(r.error) ?? (dbTimeMs(r.updated_at) || 0) + RETRY_EVERY_MS) <= Date.now()) return null;
    // 自动化先撞上了同一份额度、信也发过:接手那封信,不发第二封
    const twin = (await openPauses(userId)).find((x) => x.state.kind === 'automation' && quotaSource(x.state.modelId) === quotaSource(p!.state.modelId));
    if (twin) { p.state.letter = twin.state.letter; p.state.letterOf = twin.id; }
  }
  const pause = p;
  // releaseRunId 先落库再退:退到一半断电,下次巡检接着退完,才往下算
  const finishRelease = async (): Promise<void> => {
    const id = pause.state.releaseRunId;
    if (!id) return;
    const run = [...fresh, ...recent].find((x) => x.r.id === id) ?? (await runs(200)).find((x) => x.r.id === id);
    if (run) await release(pause, run);
    pause.state.releaseRunId = null;
    await savePause(pause);
  };
  await finishRelease();
  for (const run of [...fresh].reverse()) {
    if (['queued', 'running'].includes(run.r.status)) break;
    await absorb(p, run);
    await savePause(p);
    await finishRelease();
  }
  if (p.state.owed.some((i) => i.kind === 'rule')) {
    const triggers = await rules.load(); // 规则表读不出 = 不知道,欠账原样留着
    const live = triggers && new Set(liveOwedRules(p, triggers, rules.isMuse).map((t) => t.id));
    const owed = p.state.owed.filter((i) => i.kind !== 'rule' || !live || live.has(i.id));
    if (owed.length !== p.state.owed.length) { p.state.owed = owed; await savePause(p); }
  }
  if (p.state.result && !stillOwed(p.state)) { await closePause(p); return null; }
  const now = Date.now();
  if (p.state.nextTryAt !== null && now < p.state.nextTryAt) {
    const before = JSON.stringify([p.state.resetAt, p.state.hosted]);
    const back = await hostedBack(p.state, now);
    if (back) { p.state.nextTryAt = now; p.state.clearedAt = now; }
    if (back || JSON.stringify([p.state.resetAt, p.state.hosted]) !== before) await savePause(p);
  }
  await writeLetter(p, modelId, facts);
  return p;
}

// ── 信 ──────────────────────────────────────────────────────────────────────

const two = (n: number): string => String(n).padStart(2, '0');
const EN_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const when = { zh: (ms: number): string => { const d = new Date(ms); return `${d.getMonth() + 1}月${d.getDate()}日 ${two(d.getHours())}:${two(d.getMinutes())}`; },
  en: (ms: number): string => { const d = new Date(ms); return `${EN_MONTHS[d.getMonth()]} ${d.getDate()} at ${two(d.getHours())}:${two(d.getMinutes())}`; } };
export interface Copy { title: string; body: string; en: { title: string; body: string } }

/** 信里「哪些停了、记忆怎么样」。memory:chat = 改用对话的模型;paused = 开关关着,停着;null = 记忆不用这份额度,或补记和摘要都关着,不提。 */
export interface LetterFacts { muse: boolean; automations: number; memory: 'chat' | 'paused' | null }

/** 用完的是哪份额度,写进标题和正文。 */
export function quotaName(s: PauseState): { zh: string; en: string; title: { zh: string; en: string } } {
  if (isChatgptPlan(s.modelId)) return { zh: 'ChatGPT 额度', en: 'Your ChatGPT quota', title: { zh: 'ChatGPT 额度用完', en: 'ChatGPT quota used up' } };
  if (!s.hosted) return { zh: '后台模型的额度', en: 'The background model’s quota', title: { zh: '后台模型的额度用完', en: 'model quota used up' } };
  const period = s.hosted.period === 'daily' ? { zh: '今日', en: 'Today’s' } : { zh: '本周', en: 'This week’s' };
  return s.hosted.background
    ? { zh: `${period.zh}后台额度`, en: `${period.en} background quota`, title: { zh: '后台额度用完', en: 'background quota used up' } }
    : { zh: `${period.zh} AI 额度`, en: `${period.en} AI quota`, title: { zh: 'AI 额度用完', en: 'AI quota used up' } };
}

export function stoppedCopy(s: PauseState, f: LetterFacts): Copy {
  const name = quotaName(s);
  const many = f.automations > 0;
  const who = {
    zh: [f.muse && '卜算子', many && `${f.automations} 个自动化`].filter(Boolean).join('、'),
    en: [f.muse && 'Muse', many && `${f.automations} automation${f.automations === 1 ? '' : 's'}`].filter(Boolean).join(' and '),
  };
  const self = many ? 'They pick up by themselves' : 'It picks up by itself';
  // 卜算子会补上欠下的;自动化没跑成的那几次不补,下一次触发时接着跑
  const next = f.muse
    ? s.resetAt ? { zh: '到点会自己接着跑。', en: `${self} then.` } : { zh: '额度回来后会自己接着跑。', en: `${self} once the quota is back.` }
    : { zh: '额度恢复后，下一次触发时照常跑。', en: `${f.automations === 1 ? 'It runs again the next time it is triggered' : 'They run again the next time they are triggered'}, once the quota is back.` };
  // 一次性的自动化没跑成之后就不在「开着的」里了
  const missed = !who.zh && s.failed ? { zh: `有 ${s.failed} 次自动化没跑成，不会补跑。`, en: `${s.failed} automation run${s.failed === 1 ? '' : 's'} did not finish and will not be repeated.` } : null;
  const memory = f.memory === 'chat'
    ? { zh: '记忆照常：补记和摘要先用你正在聊的模型，计入它的额度。', en: 'Memory keeps working: fill-in and summaries use the model you are chatting with for now and count against its quota.' }
    : f.memory === 'paused' ? { zh: '记忆停着：补记和摘要等额度恢复后继续。', en: 'Memory is paused: fill-in and summaries continue once the quota is back.' } : null;
  return {
    title: `后台停下了：${name.title.zh}`,
    body: [
      `${name.zh}在 ${when.zh(s.startedAt)} 用完，${s.resetAt ? `${when.zh(s.resetAt)} 恢复。` : `没说几点恢复${f.muse ? '，每小时试一次' : ''}。`}`,
      who.zh ? `停着的：${who.zh}。${next.zh}` : missed?.zh,
      memory?.zh,
    ].filter(Boolean).join('\n\n'),
    en: {
      title: `Background runs paused: ${name.title.en}`,
      body: [
        `${name.en} ran out on ${when.en(s.startedAt)} ${s.resetAt ? `and resets on ${when.en(s.resetAt)}.` : `with no reset time given${f.muse ? ', so Muse checks once an hour' : ''}.`}`,
        who.en ? `Paused: ${who.en}. ${next.en}` : missed?.en,
        memory?.en,
      ].filter(Boolean).join('\n\n'),
    },
  };
}
function resultCopy(s: PauseState): Copy {
  const { at, via } = s.result!;
  const gpt = isChatgptPlan(s.modelId);
  const zhWhy = via === 'quota' ? (gpt ? 'ChatGPT 额度回来了' : '额度回来了') : via === 'model' ? '换了后台模型' : '改用了后备模型';
  const enWhy = via === 'quota' ? (gpt ? 'ChatGPT quota is back' : 'quota is back') : via === 'model' ? 'new background model' : 'using the fallback model';
  const zh = (items: QuotaItem[], late = false): string => items.map((i) => (late && !i.lasting ? `${when.zh(i.dueAt)} ${i.name}` : i.name)).join('、');
  const en = (items: QuotaItem[], late = false): string => items.map((i) => (late && !i.lasting ? `${when.en(i.dueAt)}, ${i.name}` : i.name)).join('; ');
  const n = (items: QuotaItem[]): string => `${items.length} item${items.length === 1 ? '' : 's'}`;
  const lines = (pairs: Array<[QuotaItem[], string]>): string => pairs.filter(([items]) => items.length).map(([, text]) => `- ${text}`).join('\n');
  const join = (...parts: string[]): string => parts.filter(Boolean).join('\n\n');
  return {
    title: `后台已恢复：${zhWhy}`,
    body: join(`卜算子在 ${when.zh(s.startedAt)} 因为${gpt ? ' ChatGPT ' : ''}额度用完停下，${when.zh(at)} 接着跑了。`, lines([
      [s.done, `补上 ${s.done.length} 件：${zh(s.done)}`],
      [s.skipped, `没补 ${s.skipped.length} 件，已经过时：${zh(s.skipped, true)}`],
      [s.half, `做到一半 ${s.half.length} 件，没有重做：${zh(s.half)}`],
    ])),
    en: {
      title: `Background runs resumed: ${enWhy}`,
      body: join(`Muse stopped on ${when.en(s.startedAt)} when the ${gpt ? 'ChatGPT ' : ''}quota ran out, and picked up again on ${when.en(at)}.`, lines([
        [s.done, `Caught up on ${n(s.done)}: ${en(s.done)}`],
        [s.skipped, `Skipped ${n(s.skipped)}, out of date: ${en(s.skipped, true)}`],
        [s.half, `Left ${n(s.half)} half done, not repeated: ${en(s.half)}`],
      ])),
    },
  };
}

const letterKey = (p: Pause): string => letterIdOf(p.state.letterOf ?? p.id);
const threadOf = (p: Pause): { kind: 'quota-pause'; pauseId: string } => ({ kind: 'quota-pause', pauseId: p.id });
export async function sendLetter(p: Pause, copy: Copy): Promise<void> {
  const r = await sendInboxMessage(p.userId, { ...copy, senderId: MUSE_SENDER_ID, forward: false, thread: threadOf(p) }, letterKey(p));
  if (!r.ok) throw new Error(r.error);
}
const sqlUtc = (ms: number): string => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
/** 改写原信;用户删掉或归档了的不碰。again = 重新变成未读、排回最前(桌面据此再弹一次)。 */
export async function rewriteLetter(p: Pause, copy: Copy, again: boolean): Promise<void> {
  const now = sqlUtc(Date.now());
  await query(`UPDATE inbox_messages SET title = ?, body = ?, title_en = ?, body_en = ?, thread = ?, revised_at = ?${again ? ', read_at = NULL, read_by = NULL, created_at = ?' : ''}
    WHERE id = ? AND user_id = ? AND deleted_at IS NULL AND archived_at IS NULL`,
  [copy.title, copy.body, copy.en.title, copy.en.body, JSON.stringify(threadOf(p)), now, ...(again ? [now] : []), letterKey(p), p.userId]);
}

/** 停着的那封信:第一次够条件时发,之后内容变了就改原信。发不出去(频次上限、库忙)下次巡检再来,不影响停。 */
async function writeLetter(p: Pause, modelId: string, facts: (modelId: string) => Promise<LetterFacts>): Promise<void> {
  if (!isPaused(p, modelId)) return;
  const f = await facts(p.state.modelId).catch((e: any) => { log(`停摆信要写的情况读不出,下次巡检再写:${e?.message || e}`); return null; });
  if (f) await writeStopped(p, { ...f, muse: true });
}
/** 说了几点恢复、停不到六小时的不发;发过的按 digest 判内容变没变。 */
export async function writeStopped(p: Pause, f: LetterFacts): Promise<void> {
  const s = p.state;
  if (!s.letter && s.resetAt && s.resetAt - s.startedAt <= LETTER_AFTER_MS) return;
  const digest = JSON.stringify([p.id, s.modelId, s.startedAt, s.resetAt, s.hosted, f]);
  if (s.letter?.digest === digest) return;
  const copy = stoppedCopy(s, f);
  try {
    if (s.letter) await rewriteLetter(p, copy, false);
    else await sendLetter(p, copy);
  } catch (e: any) { log(`额度停摆的信没写成:${e?.message || e}`); return; }
  s.letter = { sentAt: s.letter?.sentAt ?? Date.now(), digest };
  await savePause(p);
}

/** 停摆结束。信没写成就不结束,下次巡检再来 —— 「没补」的事必须能在信里看到。 */
async function closePause(p: Pause): Promise<void> {
  const s = p.state;
  const copy = resultCopy(s);
  if (s.letter) await rewriteLetter(p, copy, s.skipped.length + s.half.length > 0);
  else if (s.skipped.length) { await sendLetter(p, copy); s.letter = { sentAt: Date.now(), digest: '' }; }
  p.endedAt = Date.now();
  await savePause(p);
  forgetQuotaOut(s.modelId); // 补记和摘要跟着换回后台模型
}

// ── 给界面 ──────────────────────────────────────────────────────────────────

const viewItem = ({ name, dueAt, lasting }: QuotaItem): QuotaItemView => ({ name, dueAt, lasting });
export function pauseView(p: Pause, modelId: string, now = Date.now()): QuotaPauseView {
  const s = p.state;
  return {
    id: p.id, phase: p.endedAt ? 'done' : s.kind === 'automation' || isPaused(p, modelId, now) ? 'stopped' : 'resuming',
    ...(s.kind === 'automation' && { automationOnly: true as const }),
    chatgpt: isChatgptPlan(s.modelId), modelId: s.modelId, startedAt: s.startedAt, resetAt: s.resetAt, triedAt: s.triedAt, owed: s.owed.map(viewItem),
    result: p.endedAt && s.result ? { ...s.result, done: s.done.map(viewItem), skipped: s.skipped.map(viewItem), half: s.half.map(viewItem) } : null,
  };
}
/** 状态口用:停着 → 视图;没停 → null;读不出 → undefined(界面照没有这回事显示)。 */
export async function currentPause(userId: string, modelId: string): Promise<QuotaPauseView | null | undefined> {
  try {
    const p = await openPause(userId);
    return p && isPaused(p, modelId) ? pauseView(p, modelId) : null;
  } catch { return undefined; }
}

/** 最近几轮要写的停摆信息,runId → 说明。读不出 → 空,那几轮照旧只写失败原因。 */
export async function roundQuotas(userId: string, runs: readonly QuotaRun[]): Promise<Map<string, RoundQuota>> {
  const out = new Map<string, RoundQuota>();
  for (const run of runs) if (isQuotaFailure(run)) out.set(run.r.id, { quota: isChatgptPlan(String(run.r.model_id || '')) ? 'chatgpt' : 'other' });
  try {
    for (const row of await query<any[]>('SELECT * FROM muse_quota_pauses WHERE user_id = ? ORDER BY started_at DESC LIMIT 40', [userId])) {
      const p = parsePause(row);
      if (p.state.kind === 'automation') continue;
      const { firstRunId, result, done, skipped, half } = p.state;
      if (out.has(firstRunId)) out.get(firstRunId)!.stopped = { until: p.endedAt ? result?.at ?? p.endedAt : null };
      if (p.endedAt && result) out.set(result.runId, { ...out.get(result.runId), caught: { done: done.map(viewItem), skipped: skipped.map(viewItem), half: half.map(viewItem) } });
    }
  } catch { /* 见上 */ }
  return out;
}

/** 补跑那一轮的简报附言(英文,给模型)。 */
export const catchUpNote = (p: Pause, now: number): string =>
  `\n\n(Your background runs were paused from ${new Date(p.state.startedAt).toISOString()} to ${new Date(now).toISOString()} because the model quota ran out. ` +
  'Anything listed below that came due during the pause is overdue, not repeated: handle each item once, for its latest due time.' +
  (p.state.half.length ? ` These were already started before the quota ran out and may be half done. Do not redo or continue them this cycle: ${p.state.half.map((i) => i.name).join('; ')}.` : '') + ')';
