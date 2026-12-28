import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { withConfigLock, writeAtomic } from '../core/config.js';
import { statePath } from './superAgent.js';

/**
 * 后台轮次(Super Agent 的动态 / 日志 / 私信、Muse 周期)写给用户看的语言。
 *
 * 后台轮次里没有用户原话,模型推断不出「用户的语言」,内置人设和输入多是英文,结果就写英文。
 * 所以前台每跑一轮把客户端上报的界面语言(uiSettings.locale,zh / en)存下来,后台按它写明目标语言。
 *
 * - 存在 Super Agent 状态文件旁的 `ui-locale.json`,和它同一个账号作用域;不写进 super-agents.json,
 *   那份文件每次写入都会顺带跑迁移。
 * - 不写进任何 Agent 的档案:用户之后切换界面语言,所有 Agent 跟着变。
 * - 读不到、解析不了、值不认识 = 不知道:提示词回到原来的「Use the user's language」,不猜。
 */
export type BackgroundLanguage = 'zh' | 'en';

const known = (v: unknown): v is BackgroundLanguage => v === 'zh' || v === 'en';

/** 和 statePath() 同目录、同账号作用域。 */
export function languagePath(stateFile = statePath()): string {
  return join(dirname(stateFile), 'ui-locale.json');
}

// 只缓存读成功的值。前台每轮都会调 remember,缓存挡掉没变化时的锁和写盘。
const cache = new Map<string, BackgroundLanguage>();

function readFile(file: string): BackgroundLanguage | undefined {
  try {
    const v = JSON.parse(readFileSync(file, 'utf8'))?.locale;
    return known(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

/** 前台 run 调:记下客户端上报的界面语言。不认识的值忽略;失败只记日志,不挡对话。 */
export function rememberUiLocale(value: unknown, file?: string): void {
  if (!known(value)) return;
  try {
    const target = file ?? languagePath();
    if (cache.get(target) === value) return;
    withConfigLock(target, (mine) => {
      if (readFile(target) !== value) writeAtomic(target, JSON.stringify({ locale: value, at: Date.now() }), mine);
    });
    cache.set(target, value);
  } catch (e) {
    console.error('[super-agent] 界面语言没记下:', (e as Error)?.message || e);
  }
}

/** 后台轮次调:用户的界面语言;不知道时 undefined。 */
export function backgroundLanguage(file?: string): BackgroundLanguage | undefined {
  try {
    const target = file ?? languagePath();
    const hit = cache.get(target);
    if (hit) return hit;
    const v = readFile(target);
    if (v) cache.set(target, v);
    return v;
  } catch {
    return undefined;
  }
}

const NAMES: Record<BackgroundLanguage, string> = { zh: 'Simplified Chinese', en: 'English' };

export const languageName = (lang: BackgroundLanguage): string => NAMES[lang];

/**
 * 写给模型的语言规矩(提示词一律英文,只写明目标语言)。放在输出格式说明旁边:
 * 人设、摘录和自己之前的帖子是英文时,只写在开头的一句会被它们拉回英文。
 * 不知道语言时返回 fallback(调用方原来的写法)。
 */
export function languageRule(lang: BackgroundLanguage | undefined, fallback = ''): string {
  if (!lang) return fallback;
  return (
    `Write every user-visible text field in ${languageName(lang)}, even when the persona, the inputs or your earlier posts use another language; ` +
    'translate what you summarize. Keep JSON keys, kind values, names, code, URLs and any label you are told to reuse exactly as given.'
  );
}

/** 只给测试用:清掉进程内缓存。 */
export function resetLanguageCacheForTest(): void {
  cache.clear();
}
