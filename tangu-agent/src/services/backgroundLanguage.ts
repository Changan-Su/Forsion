import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { withConfigLock, writeAtomic } from '../core/config.js';
import { statePath } from './superAgent.js';

/**
 * 后台轮次(Super Agent 的帖子 / 日志 / 私信、Muse 周期)写给用户看的语言。
 *
 * 后台轮次里没有用户原话,提示词只写「Use the user's language」时模型无从判断,多半写英文。
 * 前台 run 开始时把客户端上报的界面语言(uiSettings.locale,zh / en)记下来,后台轮次按它写明目标语言。
 *
 * - 存在 Super Agent 状态文件旁的 `ui-locale.json`,和它同一个账号作用域;不写进 super-agents.json
 *   (那份文件每次写入都会跑迁移),也不写进任何 Agent 的档案。
 * - 生效时机:用户切换界面语言后,下一次前台 run 开始时记下;后台轮次每次现读,不缓存。
 * - 读不到、解析不了、值不认识 = 不知道:调用方保持原来的提示词。写入只在文件不存在或内容是认识的值时进行,
 *   坏文件和不认识的值原样留着。
 */
export type BackgroundLanguage = 'zh' | 'en';

const known = (v: unknown): v is BackgroundLanguage => v === 'zh' || v === 'en';

/** 和 statePath() 同目录、同账号作用域。 */
export function languagePath(stateFile = statePath()): string {
  return join(dirname(stateFile), 'ui-locale.json');
}

type Stored = { kind: 'missing' } | { kind: 'known'; value: BackgroundLanguage } | { kind: 'unknown' };

function readStored(file: string): Stored {
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (e) {
    return (e as NodeJS.ErrnoException)?.code === 'ENOENT' ? { kind: 'missing' } : { kind: 'unknown' };
  }
  try {
    const v = JSON.parse(raw)?.locale;
    return known(v) ? { kind: 'known', value: v } : { kind: 'unknown' };
  } catch {
    return { kind: 'unknown' };
  }
}

/**
 * 前台 run 开始时在 run 的账号作用域里同步调;where 缺省取 languagePath()。不认识的值忽略;
 * 和已存的一样就不加锁;失败只记日志,不挡对话。
 */
export function rememberUiLocale(value: unknown, where: () => string = languagePath): void {
  if (!known(value)) return;
  try {
    const file = where();
    const seen = readStored(file);
    if (seen.kind === 'unknown' || (seen.kind === 'known' && seen.value === value)) return;
    withConfigLock(file, (mine) => {
      const cur = readStored(file);
      if (cur.kind === 'missing' || (cur.kind === 'known' && cur.value !== value))
        writeAtomic(file, JSON.stringify({ locale: value, at: Date.now() }), mine);
    });
  } catch (e) {
    console.error('[super-agent] 界面语言没记下:', (e as Error)?.message || e);
  }
}

/** 后台轮次调:用户的界面语言;不知道时 undefined。 */
export function backgroundLanguage(file: string): BackgroundLanguage | undefined {
  const s = readStored(file);
  return s.kind === 'known' ? s.value : undefined;
}

const NAMES: Record<BackgroundLanguage, string> = { zh: 'Simplified Chinese', en: 'English' };

export const languageName = (lang: BackgroundLanguage): string => NAMES[lang];

/**
 * 写给模型的语言规矩(提示词一律英文,只写明目标语言)。调用方把它放在提示词末尾,紧挨输出格式说明。
 * 只管新写的文字:引文、证据原话、标识符、要原样复用的标签照抄;任务本身要求了语言的照任务。
 */
export function languageRule(lang: BackgroundLanguage): string {
  return (
    `Write the new text you author for the user in ${languageName(lang)}, even when the persona, the inputs or your earlier posts use another language, and translate what you summarize. ` +
    'Copy quotations, evidence quotes, names, code, URLs, JSON keys and values you are told to reuse (such as tentativeInterest or replyTo) exactly as given. ' +
    'If the task itself asks for a specific language, follow the task.'
  );
}
