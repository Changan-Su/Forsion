/**
 * 插件模式的运行时登记处(引擎这半)。插件清单里的 `modes` 段装载时并进来、卸载时撤掉。
 *
 * 一条会话存的模式是插件模式时,只有这里说「能跑」才起跑;插件不在、停用、闸关着、声明读不出,一律不跑:
 * 会话能看不能发,绝不悄悄按任务模式接着跑(那样一条插件模式的对话会突然拿到全部工具)。
 */
import { parsePluginMode } from '../core/modeTable.js';

/** 这条插件模式现在能不能接着跑。登记处还没接上插件装载,一律不能。 */
export function pluginModeRunnable(modeId: string): boolean {
  return parsePluginMode(modeId) !== null && false;
}

export const MODE_UNAVAILABLE_DETAIL = 'This chat uses a mode added by a plugin that is not available here. Reinstall or enable the plugin to continue, or quote the parts you need into a new task.';
