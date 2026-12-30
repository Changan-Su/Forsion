import { createHash } from 'node:crypto';
import { listAgents } from '../agents/agentRegistry.js';
import { deps } from '../seams/runtime.js';
import type { SuperCenter, SuperCenterEdit } from '../contracts/clientTypes.js';
import { effectiveMuseConfig } from './effectiveMuse.js';
import { loadSpecialAgentsConfig, resolveBackgroundModelId, saveSpecialAgentsConfig } from './specialAgentsConfig.js';
import {
  bindIdentity,
  enabledSuperAgents,
  mind,
  overview,
  participatesInSuper,
  state,
  statePath,
  valid,
  withChannelHolds,
  type State,
} from './superAgent.js';
import { readBalance, restriction, sourceOf, unprotected, validProtection } from './superQuota.js';
import { DIRECT_MARK } from '../llm/openaiCompat.js';

function scope() {
  return createHash('sha256')
    .update(statePath())
    .update('\0')
    .update(deps().brain.cloud?.accountBinding?.() || '')
    .digest('hex');
}
async function members() {
  return (await listAgents())
    .filter((a) => valid(a.slug) && !a.disabled && !a.engine && !a.standInOf)
    .map((a) => a.slug);
}

export function setProtection(s: State, edit: SuperCenterEdit) {
  if (edit.key === 'shares') {
    // Both shares in one write: a half-applied pair would give work the wrong remainder.
    const { life, socialShare } = edit;
    const ok = (n: unknown) => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 100;
    if (!ok(life) || !ok(socialShare) || life + socialShare > 100) throw Error('Invalid share');
    s.life = life;
    s.social = socialShare;
    return;
  }
  const guard = { ...unprotected, ...s.protection };
  if (edit.key === 'paused') {
    if (typeof edit.value !== 'boolean') throw Error('Invalid pause');
    if (edit.slug !== undefined) {
      if (!valid(edit.slug)) throw Error('Invalid member');
      if (edit.value) (s.pauses ??= {})[edit.slug] = true;
      else if (s.pauses) delete s.pauses[edit.slug];
      return;
    }
    guard.paused = edit.value;
  } else if (edit.key === 'main' || edit.key === 'background') guard[edit.key] = edit.value;
  else throw Error('Invalid policy');
  if (!validProtection(guard)) throw Error('Invalid threshold');
  s.protection = guard;
}

export async function editCenter(owner: string, edit: SuperCenterEdit) {
  if (!owner || owner !== scope()) throw Error('Account changed');
  if (edit.key === 'total') {
    if (!Number.isInteger(edit.value) || edit.value < 0 || edit.value > 100000000) throw Error('Invalid limit');
    saveSpecialAgentsConfig({ muse: { maxTokensPerWindow: edit.value } });
    return;
  }
  const slug = edit.key === 'paused' ? edit.slug : undefined;
  if (slug !== undefined && !(await members()).includes(slug)) throw Error('Invalid member');
  if (owner !== scope()) throw Error('Account changed');
  const enabled = loadSpecialAgentsConfig().muse.enabled;
  state((s) => {
    if (slug !== undefined) {
      if (!enabledSuperAgents(s, enabled).includes(slug)) throw Error('Disabled member');
      bindIdentity(s, slug);
    }
    setProtection(s, edit);
  });
}

export async function center(user: string): Promise<SuperCenter> {
  const owner = scope();
  const cfg = effectiveMuseConfig();
  const now = Date.now();
  const s = state();
  const eligible = new Set(await members());
  const slugs = enabledSuperAgents(s, cfg.enabled).filter((slug) => eligible.has(slug));
  const active = slugs.filter((slug) => participatesInSuper(s, slug, cfg.enabled));
  const { backgroundBucket } = await import('./superRuntime.js');
  const { tokensInWindow } = await import('./muse.js');
  const [view, legacy] = await Promise.all([
    withChannelHolds(s, cfg, now, backgroundBucket),
    tokensInWindow(user, cfg.tokenBudgetWindowHours, true).catch(() => null),
  ]);
  const { agents, remaining } = overview(view, cfg, now, legacy?.billable, legacy?.gross, active);
  const routes = new Map<string, Promise<{ id: string; [DIRECT_MARK]?: boolean } | undefined>>();
  async function resolve(id: string) {
    if (deps().brain.models?.hasDirectModel?.(id)) return { id, [DIRECT_MARK]: true };
    const { model } = await deps().brain.llm.resolveModelAndKey(id);
    return { id: model.id, [DIRECT_MARK]: !!model[DIRECT_MARK] };
  }
  const models = await Promise.all(
    slugs.map(async (slug) => {
      const p = s.profiles[slug];
      const id = p?.localOnly
        ? p.model
        : await resolveBackgroundModelId(slug === 'muse' ? cfg.modelId : p?.model || '');
      if (!id) return;
      if (!routes.has(id))
        routes.set(
          id,
          resolve(id).catch(() => undefined),
        );
      return routes.get(id);
    }),
  );
  const q = models.some((m) => !m?.[DIRECT_MARK]) ? await readBalance() : undefined;
  if (owner !== scope()) throw Error('Account changed');
  const protection = s.protection ?? unprotected;
  const windowMs = cfg.tokenBudgetWindowHours * 3600000;
  const bySlug = new Map(agents.map((a) => [a.slug, a]));
  return {
    scope: owner,
    protection,
    hours: cfg.tokenBudgetWindowHours,
    total: cfg.maxTokensPerWindow,
    life: s.life,
    socialShare: s.social,
    measured: !!legacy,
    remaining: legacy ? remaining : null,
    used: agents.reduce((n, a) => n + a.used, 0),
    pending: agents.reduce((n, a) => n + a.pending, 0),
    balance: q && { at: q.at, reset: q.reset, main: q.main, background: q.background, autoMain: q.autoMain },
    agents: slugs.map((slug, i) => {
      const row = bySlug.get(slug)!;
      const source = sourceOf(models[i], q);
      const m = mind(s, slug),
        p = s.profiles[slug];
      const task =
        (m.goal && !['done', 'stopped'].includes(m.goal.phase) && m.goal.question) || p?.focus || m.workPlan || m.plan;
      const holds = s.charges.filter((c) => c.slug === slug && c.pending && c.at >= now - windowMs && c.at <= now);
      return {
        ...row,
        slug,
        paused: !!s.pauses?.[slug],
        source,
        model: models[i]?.id,
        blocked: restriction(source, protection, q),
        task: task?.slice(0, 160),
        release: holds.length ? holds.reduce((n, c) => Math.max(n, c.at), 0) + windowMs + 1 : undefined,
      };
    }),
  };
}
