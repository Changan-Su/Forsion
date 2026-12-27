/**
 * 记忆的退路:后台模型的额度用完时,补记 / 摘要 / 起标题改用这个对话的模型(设置 › AI › 记忆 的 chatModelFallback,缺省开)。
 *
 * - 只认「额度用完」(llm/runErrorKind.ts 判成 quota)。断网、超时、限流、回答解析不了都不换,下一轮照旧再来。
 * - 换了之后带对话那一轮的客户端标签,不带 `muse/`:服务端按「标签 × 模型」分桶,带着 muse/ 会继续扣后台额度。
 *   所以托管模型的「用完」按桶分开记 —— 对话用的就是云端默认后台模型时,换掉标签仍然跑得动。
 * - 记着「已用完」只为少撞一次失败:最多记一小时;托管模型每次先看一眼余额,后台额度一回来就换回去。
 *   卜算子或自动化已经停着(museQuota.ts)也算已知,引擎重启后靠它认得。
 * - 对话的模型也用完了 → 返回 null,调用方这次不做、不落标记。
 * - 换到托管模型扣的是 AI 额度,用户开着「用积分继续」时超出的部分会扣积分。换之前先看余额:读不到、已经用完、
 *   或开着积分又所剩不多,都不换。余额是预查的,单次调用特别大时仍可能扣到一点。
 * - 整理(Dream)不走这里,等后台额度恢复。
 * 能不能补记的几道闸(远程来源、电脑历史、分身、「让 Agent 记住你」)都在 localHistorian.ts 里、在它之前判。
 */
import { classifyRunError } from '../llm/runErrorKind.js';
import { deps } from '../seams/runtime.js';
import { runWithClientTag } from '../seams/runContext.js';
import { chatModelFallbackOn, memoryUpkeepModelId } from './specialAgentsConfig.js';
import { hostedQuota, readBalance, type Balance } from './superQuota.js';

const REMEMBER_OUT_MS = 60 * 60_000;
/** 开着「用积分继续」时,AI 额度少于这个百分比就不换:一次调用超出余额的部分会扣积分。 */
const POINTS_ROOM_PCT = 5;
const out = new Map<string, number>();
const okAt = new Map<string, number>();

/** 服务端把这两族标签当后台(server clientTag.isBackgroundClientTag)。 */
const isBackgroundTag = (client?: string): boolean => /^(?:muse|automation)\//.test(client || '');
/** 用户自己接的来源(订阅、API key)。没有目录可查时按「来源/模型」的写法认。 */
export function isDirectModel(modelId: string): boolean {
  const models = deps().brain.models;
  return models?.hasDirectModel ? models.hasDirectModel(modelId) : modelId.includes('/');
}
const keyOf = (modelId: string, background: boolean): string => (isDirectModel(modelId) ? modelId : `${modelId}#${background ? 'background' : 'main'}`);

export const forgetQuotaOut = (modelId: string): void => { out.delete(keyOf(modelId, true)); };
export const resetMemoryQuotaFallback = (): void => { out.clear(); okAt.clear(); };
/** 后台模型上一次替记忆跑成的时刻;没有 → 0。自动化那封停摆信拿它当「额度回来了」的证据。 */
export const memoryOkAt = (modelId: string): number => okAt.get(keyOf(modelId, true)) ?? 0;
/** 报错里写了恢复时刻、又不到一小时的,记到那一刻为止。 */
async function rememberOut(key: string, error: any): Promise<void> {
  const reset = await import('./museQuota.js').then((m) => m.quotaResetFrom(error?.message)).catch(() => null);
  const until = Date.now() + REMEMBER_OUT_MS;
  okAt.delete(key);
  out.set(key, reset && reset > Date.now() ? Math.min(until, reset) : until);
}

type ReadBalance = () => Promise<Balance | undefined>;
const balanceOnce = (): ReadBalance => {
  let read: Promise<Balance | undefined> | undefined;
  return () => (read ??= readBalance());
};

/** 已经知道用完了、还没恢复。 */
async function knownOut(userId: string, modelId: string, background: boolean, balance: ReadBalance): Promise<boolean> {
  const key = keyOf(modelId, background);
  const until = out.get(key) ?? 0;
  if (until <= Date.now()) out.delete(key);
  const known = until > Date.now()
    || (background && await import('./museQuota.js').then((m) => m.pausedOn(userId, modelId)).catch(() => false)); // 停摆状态读不出 = 不知道,照常先试
  if (!known) return false;
  if (!isDirectModel(modelId) && hostedQuota(await balance(), modelId, background)?.out === false) { out.delete(key); return false; }
  return true;
}

/** 设置 › 记忆的状态行:补记和摘要的模型此刻是不是用完了额度。 */
export async function memoryModelOut(userId: string): Promise<boolean> {
  if (!out.size && !(await import('./museQuota.js').then((m) => m.anyPaused(userId)))) return false; // 平时不为它去读模型目录和余额
  const modelId = await memoryUpkeepModelId();
  return !!modelId && knownOut(userId, modelId, true, balanceOnce());
}

export interface UpkeepRoute { modelId: string; client?: string; switched: boolean }

/**
 * 用后台模型跑 call;它报额度用完就换成对话的模型再跑一次。已经知道它没恢复、又有得换的时候直接换,不先撞一次。
 * 返回 null = 后台模型用完了,又没有别的可用(开关关着、对话的模型也用完了)。别的错误原样抛。
 */
export async function withQuotaFallback<T>(
  p: { userId: string; modelId: string; client?: string; chat: () => Promise<{ modelId: string; client?: string } | null>; log: (m: string) => void },
  call: (route: UpkeepRoute) => Promise<T>,
): Promise<{ value: T; route: UpkeepRoute } | null> {
  const balance = balanceOnce();
  const background = isBackgroundTag(p.client);
  const key = keyOf(p.modelId, background);

  /** 能换过去的对话模型;没有 → null,原因写进日志。 */
  const replacement = async (): Promise<UpkeepRoute | null> => {
    const none = (why: string): null => { p.log(`后台模型 ${p.modelId} 的额度用完了,${why}`); return null; };
    if (!chatModelFallbackOn()) return none('没开「改用对话的模型」,等恢复');
    const chat = await p.chat();
    if (!chat) return none('这个对话没有能换过去的模型');
    const chatBackground = isBackgroundTag(chat.client);
    if (keyOf(chat.modelId, chatBackground) === key || await knownOut(p.userId, chat.modelId, chatBackground, balance)) return none(`对话的模型 ${chat.modelId} 也用完了`);
    if (!isDirectModel(chat.modelId)) {
      const q = await balance();
      const left = hostedQuota(q, chat.modelId, chatBackground);
      if (!q || !left) return none('读不到 AI 额度的余额,不换');
      if (left.out) return none(`对话的模型 ${chat.modelId} 也用完了`);
      if (!left.background && q.points && [q.main.daily, q.main.weekly].some((x) => typeof x === 'number' && x < POINTS_ROOM_PCT)) return none('AI 额度快用完了,再用会扣积分,不换');
    }
    return { ...chat, switched: true };
  };

  let route = await knownOut(p.userId, p.modelId, background, balance) ? await replacement() : null;
  if (!route) {
    try {
      const value = await call({ modelId: p.modelId, client: p.client, switched: false });
      out.delete(key);
      okAt.set(key, Date.now());
      return { value, route: { modelId: p.modelId, client: p.client, switched: false } };
    } catch (e) {
      if (classifyRunError(e) !== 'quota') throw e;
      await rememberOut(key, e);
    }
    route = await replacement();
    if (!route) return null;
  }
  const to = route;
  p.log(`后台模型 ${p.modelId} 的额度用完了,改用这个对话的模型 ${to.modelId}`);
  try {
    return { value: await runWithClientTag(to.client, () => call(to)), route: to };
  } catch (e) {
    if (classifyRunError(e) !== 'quota') throw e;
    await rememberOut(keyOf(to.modelId, isBackgroundTag(to.client)), e);
    p.log(`对话的模型 ${to.modelId} 也用完了额度,这次不做`);
    return null;
  }
}
