import { LlmError } from '../core/types.js';
import { allowed, paused, unchanged } from './superQuota.js';
import { randomUUID } from 'node:crypto';
import { state, statePath, usage, type State } from './superAgent.js';
import { loadSpecialAgentsConfig } from './specialAgentsConfig.js';

type Receipt = { prompt_tokens?: number; completion_tokens?: number; cached_tokens?: number };
export function settle(s: State, id: string, u?: Receipt, failed = false) {
  const row = s.charges.find((c) => c.id === id && c.pending);
  if (!row) return;
  row.elapsedMs ??= Math.max(0, Date.now() - row.at);
  if (!u?.prompt_tokens) {
    if (failed) row.failedWithoutUsage = true;
    return;
  }
  delete row.failedWithoutUsage;
  row.pending = false;
  row.gross = u.prompt_tokens;
  row.output = Math.max(0, u.completion_tokens || 0);
  row.cached = Math.min(row.gross, Math.max(0, u.cached_tokens || 0));
  row.tokens = row.gross - row.cached + row.output;
}

// Untagged usage (older builds, auxiliary calls) stays in the DB. Each new
// request has a durable receipt independent of run/session retention.
export function admitMuse(
  s: State,
  now: number,
  since: number,
  total: number,
  legacy: { billable: number; gross: number },
  estimate: number,
  model: string,
  phase: string,
  scheduledOnly = false,
) {
  if (!(scheduledOnly && phase === 'cycle') && paused(s, 'muse')) return;
  const u = usage(s, since);
  const cap = s.profiles.muse?.cap;
  const own = s.charges.reduce((a, c) => a + (c.at >= since && c.slug === 'muse' ? c.tokens : 0), legacy.billable);
  const multi = Object.entries(s.profiles).some(
    ([key, p]) => p.enabled && (key !== 'muse' || p.social || p.share || p.reading || p.project || p.focus),
  );
  const work = multi || s.life + s.social === 100 ? 100 - s.life - s.social : 100;
  if (
    !work ||
    !Number.isSafeInteger(estimate) ||
    estimate <= 0 ||
    (cap && own + estimate > cap) ||
    (total &&
      (u.total + legacy.billable + estimate > total ||
        u.work + legacy.billable + estimate > (total * work) / 100 ||
        u.gross + legacy.gross + estimate > total * 6))
  )
    return;
  const id = randomUUID();
  s.charges = s.charges.filter((c) => c.at >= now - 31 * 86400000);
  s.charges.push({
    slug: 'muse',
    id,
    at: now,
    lane: 'work',
    tokens: estimate,
    gross: estimate,
    pending: true,
    model,
    phase,
  });
  return id;
}

export function outputAllowance(prompt: number) {
  const limit = loadSpecialAgentsConfig().muse.maxTokensPerWindow;
  const cap = state().profiles.muse?.cap;
  const available = Math.min(limit || Infinity, cap || Infinity);
  return Math.min(8192, Math.max(64, Math.floor(available - Math.ceil(prompt * 1.25) - 128)));
}

export async function meterMuse(model: string, estimate: number, phase: string, signal: AbortSignal, route: import('../core/types.js').AgentModel, scheduledOnly = false) {
  const schedule = scheduledOnly && phase === 'cycle';
  const file = statePath();
  const cfg = loadSpecialAgentsConfig().muse;
  const { tokensInWindow } = await import('./muse.js');
  const legacy = await tokensInWindow(process.env.TANGU_USER_ID || 'local', cfg.tokenBudgetWindowHours, true);
  const before = state();
  if (file !== statePath() || (!schedule && !(await allowed(before, 'muse', route, signal)))) throw new LlmError(409, 'Super Agent paused');
  const now = Date.now();
  let id: string | undefined;
  state((s) => {
    if (
      signal.aborted || (!schedule && !unchanged(before, s, 'muse')) ||
      statePath() !== file ||
      !cfg.enabled ||
      JSON.stringify(loadSpecialAgentsConfig().muse) !== JSON.stringify(cfg)
    )
      return;
    id = admitMuse(
      s,
      now,
      now - cfg.tokenBudgetWindowHours * 3600000,
      cfg.maxTokensPerWindow,
      legacy,
      estimate,
      model,
      phase,
      schedule,
    );
  }, file);
  if (!id) throw new LlmError(409, 'Muse background budget or permission unavailable');
  const key = id;
  return { id: key, finish: (u?: Receipt, failed = false) => state((s) => settle(s, key, u, failed), file) };
}
