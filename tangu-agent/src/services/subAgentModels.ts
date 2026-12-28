/**
 * 派出去的活用哪个模型:delegate(子代理)与 start_session(子会话)共用的名册、挑选口径和认名字。
 *
 * - 名册进系统提示,不进工具说明:工具说明要逐字节稳定,目录会变。每个会话 × 主模型只拼一次,之后原样复用,
 *   前缀缓存不断;换了主模型本来就是另一份缓存。目录没读全时照拼但不记住,读到了再换成全的。
 * - 只列菜单里看得见的聊天模型、当前会员用得了的,最多 8 个。会员上限读不到 = 不知道,一个都不拿掉(同客户端 isModelTierLocked)。
 * - 只提醒「比当前贵的要用户点名」,不硬拦。
 */
import { isMultiAccount } from '../core/accountScope.js';
import { getRawSection } from '../core/config.js';
import { deps } from '../seams/runtime.js';
import type { AppProfile } from '../seams/appProfile.js';
import { chatModels, listModelCatalog, resolveModelQuery, type CatalogModel } from './modelCatalog.js';

export const SUB_MODELS_HEADER = '## Models for delegated work';
/** 挑模型的口径:start_session 的说明与名册逐字共用。 */
export const MODEL_CHOICE_GUIDE =
  'For read-only work (searching, reading, counting, research) pick a cheaper model. For writing code or anything that needs judgement, leave model out. '
  + 'Pick a model that costs more than this session\'s only when the user asks for it.';
const MAX_LISTED = 8;
const LIST_WAIT_MS = 2_500;

/** 设置 → 默认模型 → 子代理(config.json models.subagent)。读不到 / 没设 = 空:跟当前会话。多账号引擎不套机器主人的设置。 */
export function subAgentDefaultModel(): string {
  if (isMultiAccount()) return '';
  const v = getRawSection('models')?.subagent;
  return typeof v === 'string' ? v.trim() : '';
}

/** 当前会员的倍率上限和正在限时开放的模型。cap null = 没有上限或不知道;known = 有答复(连老服务端没有这个字段、不放行这条路由也算),不必再问。 */
async function membership(): Promise<{ cap: number | null; trials: Set<string>; known: boolean }> {
  const cloud = deps().brain.cloud;
  const r = await cloud?.request({ path: '/api/token-quota/my', signal: AbortSignal.timeout(4_000) }).catch(() => null);
  const q = r && r.status === 200 ? r.json : null;
  const cap = q?.modelMultiplierCap;
  return {
    known: !cloud || (!!r && r.status > 0 && r.status < 500),
    cap: typeof cap === 'number' && Number.isFinite(cap) && cap >= 0 ? cap : null,
    trials: new Set((Array.isArray(q?.modelTrials) ? q.modelTrials : []).filter((x: any) => Date.parse(x?.endsAt) > Date.now()).map((x: any) => String(x.modelId))),
  };
}

/** complete:云端目录和会员上限都有答复。没登录的机器目录永远读不到:照样列自己接的模型,只是不记住。 */
async function usableModels(profile?: AppProfile): Promise<{ usable: CatalogModel[]; locked: CatalogModel[]; complete: boolean; catalogError: boolean }> {
  const [catalog, member] = await Promise.all([listModelCatalog(profile ?? deps().profile), membership()]);
  const usable: CatalogModel[] = [], locked: CatalogModel[] = [];
  for (const m of chatModels(catalog.models)) {
    const over = m.source === 'forsion' && member.cap !== null && typeof m.multiplier === 'number' && m.multiplier > member.cap && !member.trials.has(m.id);
    (over ? locked : usable).push(m);
  }
  const catalogError = catalog.forsion.status === 'error';
  return { usable, locked, complete: !catalogError && member.known, catalogError };
}

const costOf = (m: CatalogModel): string => (typeof m.multiplier === 'number' ? `${m.multiplier.toFixed(2)}x` : m.source === 'direct' ? "user's own account" : '');
const lineOf = (m: CatalogModel): string => `- ${m.name}${m.name === m.id ? '' : ` (\`${m.id}\`)`}${costOf(m) ? ` — ${costOf(m)}` : ''}`;

/** 菜单顺序;超过 8 个时先保住最便宜的三个(不然只读的活没得挑)。当前模型不占名额,写在开头那句里。 */
export function listedModels(models: CatalogModel[], currentId: string): CatalogModel[] {
  const pool = models.filter((m) => m.id !== currentId);
  if (pool.length <= MAX_LISTED) return pool;
  const cheap = pool.filter((m) => typeof m.multiplier === 'number').sort((a, b) => a.multiplier! - b.multiplier!).slice(0, 3);
  const picked = new Set([...new Set([...cheap, ...pool])].slice(0, MAX_LISTED));
  return pool.filter((m) => picked.has(m));
}

const memo = new Map<string, string>();
const remember = (key: string, text: string): string => {
  memo.set(key, text);
  if (memo.size > 200) memo.delete(memo.keys().next().value!);
  return text;
};

/** 系统提示里那一段。空串 = 没有可挑的,不注入。目录慢时最多等 2.5 秒,这一轮不写,读到后从下一轮起写。 */
export async function subModelsSection(sessionId: string, currentId: string, profile?: AppProfile): Promise<string> {
  const key = `${sessionId}|${currentId}`;
  const hit = memo.get(key);
  if (hit !== undefined) return hit;
  const build = usableModels(profile).then(({ usable, complete }) => {
    const list = listedModels(usable, currentId);
    const current = usable.find((m) => m.id === currentId);
    const text = !list.length ? '' : `${SUB_MODELS_HEADER}\n`
      + `\`delegate\` and \`start_session\` take an optional model. ${MODEL_CHOICE_GUIDE} When the user names a model, pass that one.\n`
      + `This session runs on ${current ? `${current.name}${costOf(current) ? ` (${costOf(current)})` : ''}` : currentId}. You can also use (relative cost after each name):\n`
      + list.map(lineOf).join('\n');
    return complete ? remember(key, text) : text;
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([build.catch(() => ''), new Promise<string>((r) => { timer = setTimeout(r, LIST_WAIT_MS, ''); timer.unref?.(); })]);
  } finally { clearTimeout(timer); }
}

/** 名册的进程内记忆清空(单测用)。 */
export const __resetSubModels = (): void => memo.clear();

/**
 * 这个子代理用哪个模型:这次点名的 > 点名的那个 Agent 自己的 > 设置里的「子代理」 > 当前会话的。
 * note 接在回报里:点名的没用上时列候选,并说清实际用了哪个、为什么是它。
 */
export async function pickSubAgentModel(p: { want?: string; agentModel?: string; sessionModel: string; profile?: AppProfile }): Promise<{ modelId: string; note?: string }> {
  const want = String(p.want || '').trim();
  const setting = p.agentModel ? '' : subAgentDefaultModel();
  if (!want && !setting) return { modelId: p.agentModel || p.sessionModel };
  const { usable, locked, catalogError } = await usableModels(p.profile);
  let fallback = p.agentModel ? { modelId: p.agentModel, why: "that agent's own model" } : { modelId: p.sessionModel, why: "this session's model" };
  let note = '';
  if (setting) {
    // 设置里那个已经不在目录里(下架、服务商删了)→ 跟当前会话;目录没读到时不知道在不在,照用
    if (catalogError || [...usable, ...locked].some((m) => m.id === setting)) fallback = { modelId: setting, why: 'the default subagent model from Settings' };
    else note = `The default subagent model in Settings ("${setting}") is no longer available.`;
  }
  if (want) {
    const hit = resolveModelQuery(want, usable);
    if (hit.kind === 'hit') return { modelId: hit.model.id };
    const over = resolveModelQuery(want, locked);
    const options = hit.kind === 'ambiguous' ? hit.candidates : listedModels(usable, '');
    note = hit.kind === 'ambiguous' ? `"${want}" matches several models: ${ids(options)}.`
      : over.kind === 'hit' ? `${over.model.name} is not included in the user's membership.`
      : catalogError ? `The full model list could not be read, so "${want}" could not be checked.`
      : `No model matches "${want}".${options.length ? ` Available: ${ids(options)}.` : ''}`;
  }
  return { modelId: fallback.modelId, ...(note ? { note: `${note} This ran on ${fallback.modelId} instead (${fallback.why}).` } : {}) };
}
const ids = (models: CatalogModel[]): string => models.slice(0, MAX_LISTED).map((m) => m.id).join(', ');
