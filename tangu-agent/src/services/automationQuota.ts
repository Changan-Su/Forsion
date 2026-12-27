/**
 * 自动化撞上后台模型的额度用完:在「动态」里说一声,恢复后把同一封改写成结果。
 * 卜算子的停摆信(museQuota.ts)只在它自己起轮时才有;关着卜算子、只用自动化的人靠这里收到。
 *
 * - 只管信,不挡自动化:它们照各自的时间起跑,没额度时当场失败、不花钱;没跑成的那几次不补(可能已经动过外面的东西)。
 * - 只认后台模型的额度:agent 自己选了别的模型的那些轮次,失败和成功都不算。
 * - 卜算子因同一份额度停着时不另开,由它那封信一起写;它后来才停下时接手这封(museQuota.ts settleQuota)。
 * - 停摆的编号由第一次失败的 run 推出来,一次用完只有一行、一封信,引擎重启后还认得。
 */
import { query } from '../core/db.js';
import { getAgent, listAgents, MUSE_AGENT_SLUG } from '../agents/agentRegistry.js';
import { quotaSource } from '../contracts/quotaSource.js';
import { entriesOf, loadSchedule, nextScheduleOccurrence, ranHere } from './agentSchedule.js';
import { forgetQuotaOut, memoryOkAt } from './memoryQuotaFallback.js';
import { loadTriggers } from './museTriggers.js';
import {
  dbTimeMs, hostedBack, isQuotaFailure, noteReset, openPauses, pauseIdOf, quotaName, relayedTo, rewriteLetter, RETRY_EVERY_MS, savePause, when, writeStopped,
  type Copy, type LetterFacts, type Pause, type PauseState, type QuotaRun,
} from './museQuota.js';
import { chatModelFallbackOn, loadSpecialAgentsConfig, memoryUpkeepModelId, memoryUse, resolveBackgroundModelId } from './specialAgentsConfig.js';

type Run = QuotaRun['r'];
const LOOK_BACK_MS = 7 * 86_400_000;
const sameQuota = (a: string, b: string): boolean => quotaSource(a) === quotaSource(b);

/** 最近的无人值守轮次(含替自动化写消息的那种),新 → 旧,只要收尾了的。用户在自动化会话里自己接着聊的那几轮不算。 */
async function recentRuns(userId: string): Promise<Run[]> {
  const rows = await query<Run[]>(
    `SELECT r.id, r.session_id, r.status, r.error, r.model_id, r.created_at, r.updated_at FROM agent_runs r JOIN chat_sessions s ON s.id = r.session_id
     WHERE s.kind IN ('automation', 'automation_draft') AND s.user_id = ? AND r.status NOT IN ('queued', 'running') AND CAST(r.input AS TEXT) LIKE ? ORDER BY r.created_at DESC, r.id LIMIT 100`,
    [userId, '%automationOrigin%'],
  );
  return rows.filter((r) => dbTimeMs(r.created_at) > Date.now() - LOOK_BACK_MS);
}

/** 用这份额度、开着的自动化有几个(规则 + 别的 Agent 的自动日程)。读不出的不算进去。 */
async function countAutomations(modelId: string): Promise<number> {
  const follow = await resolveBackgroundModelId('');
  const uses = (model?: string): boolean => sameQuota(model || follow, modelId);
  const agents = await listAgents().catch(() => []);
  const modelOf = new Map(agents.map((a) => [a.slug, a.model]));
  const slugUses = (slug?: string): boolean => !!slug && slug !== MUSE_AGENT_SLUG && modelOf.has(slug) && uses(modelOf.get(slug));
  const rules = (await loadTriggers().catch(() => [])).filter((t) => t.enabled && !t.observe
    && (slugUses(t.agentSlug) || !!t.actions?.some((a) => (a.type === 'agent_run' || (a.type === 'send_message' && a.source === 'agent')) && slugUses(a.agentSlug))));
  let entries = 0;
  for (const a of agents) {
    if (!slugUses(a.slug)) continue;
    const db = await loadSchedule(a.slug).catch(() => null);
    entries += db ? entriesOf(db).filter((e) => ranHere(e) && nextScheduleOccurrence(e)).length : 0;
  }
  return rules.length + entries;
}

/** 信里要写的几件事:停了几个自动化、记忆有没有改用对话的模型。 */
export async function quotaLetterFacts(modelId: string): Promise<LetterFacts> {
  const automations = await countAutomations(modelId).catch(() => 0);
  const mem = loadSpecialAgentsConfig().memory;
  const uses = ((mem.fillIn && memoryUse().remember) || mem.summary) && (await memoryUpkeepModelId()) === modelId;
  return { muse: false, automations, memory: !uses ? null : chatModelFallbackOn() ? 'chat' : 'paused' };
}

type Via = 'quota' | 'model' | 'fallback';
const WHY = {
  quota: { zh: '额度回来了', en: 'quota is back' },
  model: { zh: '换了后台模型', en: 'new background model' },
  fallback: { zh: '改用了后备模型', en: 'using the fallback model' },
} as const;
function backCopy(s: PauseState, at: number, via: Via): Copy {
  const name = quotaName(s);
  const n = s.failed ?? 0;
  return {
    title: `后台已恢复：${WHY[via].zh}`,
    body: [
      `${name.zh}在 ${when.zh(s.startedAt)} 用完，${when.zh(at)} ${via === 'quota' ? '恢复' : WHY[via].zh}。自动化照常接着跑。`,
      n > 0 && `这段时间有 ${n} 次没跑成，不会补跑。`,
    ].filter(Boolean).join('\n\n'),
    en: {
      title: `Background runs resumed: ${WHY[via].en}`,
      body: [
        `${name.en} ran out on ${when.en(s.startedAt)}${via === 'quota' ? ` and came back on ${when.en(at)}` : `. Since ${when.en(at)} they use ${via === 'model' ? 'another background model' : 'the fallback model'}`}. Automations carry on as usual.`,
        n > 0 && `${n} run${n === 1 ? '' : 's'} did not finish in the meantime and will not be repeated.`,
      ].filter(Boolean).join('\n\n'),
    },
  };
}
async function close(p: Pause, at: number, via: Via = 'quota'): Promise<void> {
  if (p.state.letter) await rewriteLetter(p, backCopy(p.state, at, via), false);
  p.endedAt = Date.now();
  await savePause(p);
  forgetQuotaOut(p.state.modelId);
}

/** 把新收尾的几轮算进来(runs 新 → 旧)。最近一次额度失败之后跑成过一轮 → 返回那一刻和怎么跑成的;还没 → null。 */
async function absorb(s: PauseState, runs: Run[]): Promise<{ at: number; via: Via } | null> {
  const failed = runs.filter((r) => isQuotaFailure({ r }));
  s.failed = (s.failed ?? 0) + failed.length;
  if (runs.length) s.lastRunId = runs[0].id;
  const ok = (failed.length ? runs.slice(0, runs.indexOf(failed[0])) : runs).filter((r) => r.status === 'done').at(-1);
  if (ok) return { at: dbTimeMs(ok.created_at) || Date.now(), via: await relayedTo(ok.id) ? 'fallback' : 'quota' };
  if (failed.length) {
    const at = dbTimeMs(failed[0].updated_at) || Date.now();
    s.modelId = String(failed[0].model_id || s.modelId);
    await noteReset(s, failed[0].error, at);
    s.nextTryAt = s.resetAt ?? at + RETRY_EVERY_MS;
  }
  return null;
}

/** 巡检里调一次。musePaused = 卜算子此刻有一次开着的停摆(它开着、归它写信)。 */
export async function settleAutomationQuota(userId: string, musePaused: boolean): Promise<void> {
  const open = await openPauses(userId);
  const mine = open.filter((p) => p.state.kind === 'automation');
  const recent = await recentRuns(userId);
  if (!mine.length && !recent.some((r) => isQuotaFailure({ r }))) return; // 平时到这里为止,不去读模型目录
  const now = Date.now();
  const muse = open.find((p) => p.state.kind !== 'automation');
  // 归卜算子写信:它开着的停摆还在管,或者它关掉时停摆还没到恢复的时刻(那封信还写着停着)
  const museOwns = (modelId: string): boolean => !!muse && sameQuota(muse.state.modelId, modelId) && (musePaused || (muse.state.nextTryAt ?? 0) > now);
  const background = [...new Set([await resolveBackgroundModelId(''), await memoryUpkeepModelId()].filter(Boolean))];
  const of = (modelId: string): Run[] => recent.filter((r) => background.includes(String(r.model_id)) && sameQuota(String(r.model_id), modelId));

  for (const p of mine) {
    const s = p.state;
    // 卜算子已经把这封信改写成它自己的,或者还没发过信:到这里为止,之后由它写
    if (museOwns(s.modelId) && (!s.letter || (muse!.state.letterOf === p.id && muse!.state.letter?.digest.startsWith(`["${muse!.id}"`)))) { p.endedAt = now; await savePause(p); continue; }
    if (!background.some((m) => sameQuota(m, s.modelId))) { await close(p, now, 'model'); continue; }
    const runs = of(s.modelId);
    const seen = runs.findIndex((r) => r.id === s.lastRunId);
    const back = await absorb(s, seen < 0 ? runs.filter((r) => dbTimeMs(r.updated_at) > s.startedAt) : runs.slice(0, seen));
    if (back) { await close(p, back.at, back.via); continue; }
    if (await hostedBack(s, now)) { await close(p, now); continue; }
    if (s.resetAt !== null && s.resetAt <= now) { await close(p, s.resetAt); continue; }
    // 没说几点恢复:记忆后来用同一个模型跑成了,也算回来了(一次性的自动化没有下一轮可看)
    const ok = s.resetAt === null && s.nextTryAt !== null ? memoryOkAt(s.modelId) : 0;
    if (ok > (s.nextTryAt ?? 0) - RETRY_EVERY_MS) { await close(p, ok); continue; }
    await savePause(p);
    await writeStopped(p, await quotaLetterFacts(s.modelId));
  }

  for (const modelId of background.filter((m, i) => background.findIndex((x) => sameQuota(x, m)) === i)) {
    if (museOwns(modelId) || mine.some((p) => sameQuota(p.state.modelId, modelId))) continue;
    // 上一次停摆(两种都算)结束之前的失败已经写在那封信里了
    const done = await query<any[]>('SELECT ended_at, state FROM muse_quota_pauses WHERE user_id = ? AND ended_at IS NOT NULL ORDER BY ended_at DESC LIMIT 20', [userId]);
    const told = Number(done.find((x) => sameQuota(String(JSON.parse(String(x.state)).modelId), modelId))?.ended_at ?? 0);
    const runs = of(modelId).filter((r) => dbTimeMs(r.created_at) > told);
    const ok = runs.findIndex((r) => r.status === 'done');
    const since = ok < 0 ? runs : runs.slice(0, ok);
    const first = since.filter((r) => isQuotaFailure({ r })).at(-1);
    if (!first) continue;
    const id = pauseIdOf(userId, first.id);
    const p: Pause = { id, userId, endedAt: null, state: {
      kind: 'automation', modelId: String(first.model_id || modelId), startedAt: dbTimeMs(first.updated_at) || now, firstRunId: first.id,
      resetAt: null, nextTryAt: null, resumeAt: null, triedAt: null, fallback: null, clearedAt: null,
      owed: [], done: [], skipped: [], half: [], lastRunId: '', releaseRunId: null, letter: null, result: null,
    } };
    await absorb(p.state, since.slice(0, since.indexOf(first) + 1));
    if ((p.state.nextTryAt ?? 0) <= now) continue; // 恢复时刻已过,或没说时刻、失败又超过一小时:不为它发信
    await savePause(p);
    await writeStopped(p, await quotaLetterFacts(p.state.modelId));
  }
}
