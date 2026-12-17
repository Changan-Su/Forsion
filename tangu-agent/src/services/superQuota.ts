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
type Pool = { daily: Period; weekly: Period };
export type Balance = {
  at: number;
  reset?: string;
  backgroundId: string | null;
  autoMain: boolean;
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
  return { daily: period(x.dailyLimit, x.dailyRemaining), weekly: period(x.weeklyLimit, x.weeklyRemaining) };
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
