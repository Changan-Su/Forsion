// Local preflight for unattended Super Agent calls. Never estimate account
// percentages from token receipts, and never change the account's fallback.
import { LlmError } from '../core/types.js';
import { deps } from '../seams/runtime.js';
import { DIRECT_MARK } from '../llm/openaiCompat.js';
import { state, statePath, type State } from './superAgent.js';

export type Protection = { background: number; main: number; paused: boolean };
export const unprotected: Protection = { background: 0, main: 0, paused: false };
type Source = 'background' | 'main' | 'direct' | 'unknown';
type Period = number | 'unlimited' | null;
type Pool = { daily: Period; weekly: Period; /** 上限本身就是 0:过了重置日也不会有。 */ none?: true };
export type Balance = {
  at: number;
  reset?: string;
  backgroundId: string | null;
  autoMain: boolean;
  /** 用户开了「用积分继续」:带对话标签的调用超出 AI 额度的部分会扣积分。 */
  points?: true;
  main: Pool;
  background?: Pool;
};
export function validProtection(x: Protection) {
  return (
    x && typeof x.paused === 'boolean' && [x.background, x.main].every((n) => Number.isInteger(n) && n >= 0 && n < 100)
  );
}
export function paused(s: State, slug: string) {
  return !!(s.protection?.paused || s.pauses?.[slug]);
}

function period(limit: unknown, remaining: unknown): Period {
  if (limit === -1) return 'unlimited';
  if (typeof limit !== 'number' || !Number.isFinite(limit) || limit < 0) return null;
  if (limit === 0) return 0;
  if (typeof remaining !== 'number' || !Number.isFinite(remaining) || remaining < 0) return null;
  return Math.min(100, (remaining * 100) / limit);
}
function pool(x: Record<string, unknown>): Pool {
  return {
    daily: period(x.dailyLimit, x.dailyRemaining),
    weekly: period(x.weeklyLimit, x.weeklyRemaining),
    ...((x.dailyLimit === 0 || x.weeklyLimit === 0) && { none: true as const }),
  };
}
export function parseBalance(raw: unknown, at: number): Balance | undefined {
  if (!raw || typeof raw !== 'object') return;
  const q = raw as Record<string, unknown>;
  const bg = q.background as Record<string, unknown> | undefined;
  if (
    !bg ||
    (bg.modelId !== null && (typeof bg.modelId !== 'string' || !bg.modelId.trim())) ||
    (bg.modelId && typeof bg.autoMain !== 'boolean')
  )
    return;
  return {
    at,
    reset:
      typeof q.weeklyResetAt === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(q.weeklyResetAt) ? q.weeklyResetAt : undefined,
    main: pool(q),
    background: bg.modelId ? pool(bg) : undefined,
    backgroundId: bg.modelId as string | null,
    autoMain: !!bg.modelId && bg.autoMain === true,
    ...(q.pointsAutoDeduct === true && { points: true as const }),
  };
}
export async function readBalance(signal?: AbortSignal) {
  const cloud = deps().brain.cloud;
  if (!cloud) return;
  const file = statePath(),
    binding = cloud.accountBinding?.();
  try {
    const r = await cloud.request({ path: '/api/token-quota/my', timeoutMs: 4500, signal });
    if (r.status === 200 && !signal?.aborted && file === statePath() && binding === cloud.accountBinding?.())
      return parseBalance(r.json, Date.now());
  } catch {
    /* unknown, never zero */
  }
}

const DAY = 86_400_000;
const BEIJING = 8 * 3_600_000;
/** 托管额度按北京时间 0 点换日;weeklyResetAt 是北京日历日。 */
const dailyReset = (now: number): number => now + DAY - ((now + BEIJING) % DAY);
const weeklyReset = (date?: string): number | null => {
  const at = Date.parse(`${date || ''}T00:00:00Z`);
  return Number.isFinite(at) ? at - BEIJING : null;
};
export type HostedQuota = {
  /** 扣的是后台额度(否则是 AI 额度)。 */
  background: boolean;
  out: boolean;
  /** 用完的是哪一档;没用完 → null。 */
  period: 'daily' | 'weekly' | null;
  /** 几点恢复;没用完、或说不出 → null。 */
  resetAt: number | null;
};
/**
 * 托管模型在这一桶里还有没有额度、几点恢复。402 的报错不带恢复时刻,只能从余额推。
 * backgroundTag = 这次调用带的是后台标签(muse/、automation/):只有云端默认后台模型才进后台额度,别的模型仍扣 AI 额度。
 * 余额里有读不懂的数 → undefined(不知道)。
 */
export function hostedQuota(q: Balance | undefined, modelId: string, backgroundTag: boolean): HostedQuota | undefined {
  if (!q) return;
  const background = backgroundTag && modelId === q.backgroundId;
  const read = (pool?: Pool): Pick<HostedQuota, 'out' | 'period' | 'resetAt'> | undefined => {
    if (!pool || pool.daily === null || pool.weekly === null) return;
    const period = pool.weekly === 0 ? 'weekly' : pool.daily === 0 ? 'daily' : null;
    const resetAt = !period || pool.none ? null : period === 'weekly' ? weeklyReset(q.reset) : dailyReset(q.at);
    return { out: !!period, period, resetAt: resetAt !== null && resetAt > q.at ? resetAt : null };
  };
  const own = read(background ? q.background : q.main);
  if (!own) return;
  if (!background || !own.out || !q.autoMain) return { background, ...own };
  // 「用完后改用 AI 额度继续」开着:两份都用完才算用完,哪份先恢复就从哪份接着跑
  const main = read(q.main);
  if (!main) return;
  const first = [own.resetAt, main.resetAt].filter((x): x is number => x !== null);
  return main.out ? { background, out: true, period: own.period, resetAt: first.length ? Math.min(...first) : null } : { background, ...main };
}

type Route = { id?: unknown; [DIRECT_MARK]?: unknown };
export function sourceOf(model?: Route, balance?: Balance): Source {
  if (model?.[DIRECT_MARK]) return 'direct';
  if (!balance || typeof model?.id !== 'string' || !model.id) return 'unknown';
  return model.id === balance.backgroundId ? 'background' : 'main';
}
export function restriction(source: Source, guard: Protection, q?: Balance) {
  if (source === 'direct' || !(guard.background || guard.main)) return;
  if (source === 'unknown' || !q) return 'unknown';
  // With spillover enabled the service can also charge main on this request.
  // Its final price isn't known locally, so respect both protected pools.
  const pools: ('background' | 'main')[] = source === 'background' && q.autoMain ? ['background', 'main'] : [source];
  for (const name of pools) {
    const floor = guard[name];
    if (!floor) continue;
    const pair = q[name];
    if (!pair || pair.daily === null || pair.weekly === null) return 'unknown';
    if (typeof pair.daily === 'number' && pair.daily <= floor) return name;
    if (typeof pair.weekly === 'number' && pair.weekly <= floor) return name;
  }
}
// One blocked group of agents needs one balance read, not one per member.
// A pass never outlives its scheduler tick and cannot cross an account change.
export function admissionPass(signal: AbortSignal) {
  const cloud = deps().brain.cloud;
  const binding = cloud?.accountBinding?.(),
    file = statePath();
  let checked: number | undefined, q: Balance | undefined;
  return async (s: State, slug: string, model: Route, sending = false) => {
    if (signal.aborted || paused(s, slug) || file !== statePath() || binding !== cloud?.accountBinding?.())
      return false;
    if (model[DIRECT_MARK] || (!s.protection?.main && !s.protection?.background)) return true;
    if (sending || checked === undefined || Date.now() - checked >= 5000 || Date.now() < checked) {
      q = await readBalance(signal);
      checked = Date.now();
    }
    return (
      !signal.aborted &&
      file === statePath() &&
      binding === cloud?.accountBinding?.() &&
      !restriction(sourceOf(model, q), s.protection, q)
    );
  };
}
export async function allowed(s: State, slug: string, model: Route, signal?: AbortSignal) {
  if (paused(s, slug) || signal?.aborted) return false;
  const guard = s.protection;
  if (!guard || !(guard.background || guard.main) || model[DIRECT_MARK]) return true;
  const q = await readBalance(signal);
  return !signal?.aborted && !restriction(sourceOf(model, q), guard, q);
}
// Summary usage is already included through the Muse usage-event ledger.
export async function checkMuseSummary(model: Route, signal?: AbortSignal) {
  const file = statePath();
  const before = state();
  if (!(await allowed(before, 'muse', model, signal)) || file !== statePath() || !unchanged(before, state(), 'muse'))
    throw new LlmError(409, 'Super Agent paused');
}

export function unchanged(before: State, latest: State, slug: string) {
  return (
    !paused(latest, slug) &&
    before.protection?.main === latest.protection?.main &&
    before.protection?.background === latest.protection?.background
  );
}
