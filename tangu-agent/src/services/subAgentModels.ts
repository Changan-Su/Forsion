/**
 * 派出去的活用哪个模型。名册和挑选口径由 delegate(子代理)与 start_session(子会话)共用;
 * pickSubAgentModel 只管 delegate,start_session 自己认名字(tools/builtin/childSessions.ts)。
 *
 * - 名册进系统提示,不进工具说明:工具说明要逐字节稳定,目录会变。每个会话 × 主模型只拼一次,之后原样复用,
 *   前缀缓存不断;换了主模型本来就是另一份缓存。目录没读全时先用拼得出的那份,读全了换一次,之后不再变。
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
const PICK_WAIT_MS = 8_000;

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
    known: !cloud || !!r && (r.status === 200 || r.status === 403 || r.status === 404),
    cap: typeof cap === 'number' && Number.isFinite(cap) && cap >= 0 ? cap : null,
    trials: new Set((Array.isArray(q?.modelTrials) ? q.modelTrials : []).filter((x: any) => Date.parse(x?.endsAt) > Date.now()).map((x: any) => String(x.modelId))),
  };
}

/** 目录里的名字和 id 来自服务商、插件,进系统提示前压成一行并截短;id 不成样子的整条不列。 */
const clean = (s: string): string => s.replace(/[\p{C}\s]+/gu, ' ').trim().slice(0, 80);
const listable = (m: CatalogModel): boolean => m.id.length <= 120 && !/[\p{C}\s`]/u.test(m.id);

/** complete:云端目录和会员上限都有答复。没登录的机器目录永远读不到:照样列自己接的模型,只是不记住。 */
async function usableModels(profile?: AppProfile): Promise<{ usable: CatalogModel[]; locked: CatalogModel[]; complete: boolean; catalogError: boolean }> {
  const [catalog, member] = await Promise.all([listModelCatalog(profile ?? deps().profile, { includeVideo: false }), membership()]);
  const usable: CatalogModel[] = [], locked: CatalogModel[] = [];
  for (const m of chatModels(catalog.models)) {
    const over = m.source === 'forsion' && member.cap !== null && typeof m.multiplier === 'number' && m.multiplier > member.cap && !member.trials.has(m.id);
    (over ? locked : usable).push(m);
  }
  const catalogError = catalog.forsion.status === 'error';
  return { usable, locked, complete: !catalogError && member.known, catalogError };
}

const costOf = (m: CatalogModel): string => (typeof m.multiplier === 'number' ? `${m.multiplier.toFixed(2)}x` : m.source === 'direct' ? "user's own account" : '');
const lineOf = (m: CatalogModel, current?: CatalogModel): string => `- ${clean(m.name)}${m.name === m.id ? '' : ` (\`${m.id}\`)`}${current && sameName(m.name, current.name) ? `, same model as this session through ${clean(m.provider)}; pass the full id` : ''}${costOf(m) ? ` — ${costOf(m)}` : ''}`;

const plain = (s: string): string => s.toLowerCase().replace(/[\s_-]+/g, ''); // + 和小数点留着:Max+ 不是 Max,2.5 不是 25
const cheaper = (a: CatalogModel, b: CatalogModel): boolean => typeof a.multiplier === 'number' && typeof b.multiplier === 'number' && a.multiplier < b.multiplier;
const sameName = (a: string, b: string): boolean => plain(a) === plain(b);

/** 菜单顺序;超过 8 个时先保住最便宜的三个(不然只读的活没得挑)。当前模型不占名额,写在开头那句里;
 *  别的渠道上和它同名的,只有两边都有倍率、而且它更便宜才列;其余的列出来会被当成当前模型,把花费挪到另一个账号。
 *  没列的写完整 id 仍能用;只写名字可能认成几个。 */
export function listedModels(models: CatalogModel[], currentId: string): CatalogModel[] {
  const current = models.find((m) => m.id === currentId);
  const pool = models.filter((m) => m.id !== currentId && listable(m) && !(current && sameName(m.name, current.name) && !cheaper(m, current)));
  if (pool.length <= MAX_LISTED) return pool;
  const cheap = pool.filter((m) => typeof m.multiplier === 'number').sort((a, b) => a.multiplier! - b.multiplier!).slice(0, 3);
  const picked = new Set([...new Set([...cheap, ...pool])].slice(0, MAX_LISTED));
  return pool.filter((m) => picked.has(m));
}

/** done = 目录和会员上限都读全了,这份不再变。没读全的也留着:下一轮不为它等,目录仍慢时照用同一份。 */
const memo = new Map<string, { text: string; done: boolean }>();
const remember = (key: string, text: string, done: boolean): string => {
  if (!memo.get(key)?.done) memo.set(key, { text, done });
  if (memo.size > 200) memo.delete(memo.keys().next().value!);
  return text;
};

/** 系统提示里那一段。空串 = 没有可挑的,不注入。目录慢时一个会话只等一次,最多 2.5 秒;没等到的这一轮不写,读到后从下一轮起写。 */
export async function subModelsSection(sessionId: string, currentId: string, profile?: AppProfile): Promise<string> {
  const key = `${sessionId}|${currentId}`;
  const hit = memo.get(key);
  if (hit?.done) return hit.text;
  const build = usableModels(profile).then(({ usable, complete }) => {
    const list = listedModels(usable, currentId);
    const current = usable.find((m) => m.id === currentId);
    const text = !list.length ? '' : `${SUB_MODELS_HEADER}\n`
      + `\`delegate\` and \`start_session\` take an optional model. ${MODEL_CHOICE_GUIDE} When the user names a model, pass that one.\n`
      + `This session runs on ${current ? `${clean(current.name)}${costOf(current) ? ` (${costOf(current)})` : ''}` : currentId}. You can also use (relative cost after the name where known):\n`
      + list.map((m) => lineOf(m, current)).join('\n');
    return remember(key, text, complete);
  });
  if (hit) { build.catch(() => {}); return hit.text; } // 上次没读全:这一轮照用,后台再读一次
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      build.catch(() => remember(key, '', false)),
      new Promise<string>((r) => { timer = setTimeout(() => r(remember(key, '', false)), LIST_WAIT_MS); timer.unref?.(); }),
    ]);
  } finally { clearTimeout(timer); }
}

/** 名册的进程内记忆清空(单测用)。 */
export const __resetSubModels = (): void => memo.clear();

/** 挑模型时读目录:抛错或超过 8 秒都当「没读到」,不拖住委派。 */
async function usableOrUnknown(profile?: AppProfile): ReturnType<typeof usableModels> {
  const unknown = { usable: [], locked: [], complete: false, catalogError: true };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      usableModels(profile).catch(() => unknown),
      new Promise<typeof unknown>((r) => { timer = setTimeout(r, PICK_WAIT_MS, unknown); timer.unref?.(); }),
    ]);
  } finally { clearTimeout(timer); }
}

/**
 * 这个子代理用哪个模型:这次点名的 > 点名的那个 Agent 自己的 > 设置里的「子代理」 > 当前会话的。
 * 会员用不了的、已经不在目录里的跳到下一顺位;目录没读到时不知道在不在,照用。
 * note 接在回报里:点名的没用上时列候选,并说清实际用了哪个、为什么是它。
 */
export async function pickSubAgentModel(p: { want?: string; agentModel?: string; sessionModel: string; profile?: AppProfile }): Promise<{ modelId: string; note?: string }> {
  const want = String(p.want || '').trim();
  const setting = subAgentDefaultModel();
  if (!want && (p.agentModel || !setting)) return { modelId: p.agentModel || p.sessionModel };
  const { usable, locked, catalogError } = await usableOrUnknown(p.profile);
  const all = [...usable, ...locked];
  const notes: string[] = [];
  if (want) {
    // 先在整份目录里认:点名的是会员用不了的那个时,不能悄悄换成名字相近、用得了的另一个
    const any = resolveModelQuery(want, all);
    const hit = any.kind === 'ambiguous' ? resolveModelQuery(want, usable) : any;
    if (hit.kind === 'hit' && usable.includes(hit.model)) return { modelId: hit.model.id };
    const options = listedModels(usable, '');
    const available = options.length ? ` Available: ${ids(options)}.` : '';
    notes.push(hit.kind === 'ambiguous' ? `"${clean(want)}" matches several models: ${ids(hit.candidates)}.`
      : any.kind !== 'none' ? `${any.kind === 'hit' ? clean(any.model.name) : `"${clean(want)}"`} is not included in the user's membership.${available}`
      : catalogError ? `The full model list could not be read, so "${clean(want)}" could not be checked.${available}`
      : `No model matches "${clean(want)}".${available}`);
  }
  const usableNow = (id: string): boolean => usable.some((m) => m.id === id) || (catalogError && !locked.some((m) => m.id === id));
  const next = [
    ...(p.agentModel ? [{ id: p.agentModel, why: "that agent's own model", what: "That agent's own model" }] : []),
    ...(setting ? [{ id: setting, why: 'the default subagent model from Settings', what: 'The default subagent model in Settings' }] : []),
  ];
  for (const c of next) {
    if (usableNow(c.id)) return { modelId: c.id, ...ranOnNote(notes, c.id, c.why) };
    notes.push(`${c.what} ("${c.id}") is ${locked.some((m) => m.id === c.id) ? "not included in the user's membership" : 'no longer available'}.`);
  }
  return { modelId: p.sessionModel, ...ranOnNote(notes, p.sessionModel, "this session's model") };
}
const ranOnNote = (notes: string[], id: string, why: string): { note?: string } => (notes.length ? { note: `${notes.join(' ')} This ran on ${id} instead (${why}).` } : {});
const ids = (models: CatalogModel[]): string => models.filter(listable).slice(0, MAX_LISTED).map((m) => m.id).join(', ');
