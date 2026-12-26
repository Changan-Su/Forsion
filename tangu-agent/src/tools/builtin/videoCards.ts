import { isMultiAccount } from '../../core/accountScope.js';
import { deps } from '../../seams/runtime.js';
import type { ToolContext } from '../toolTypes.js';

const GUI = /^(desktop|web|mobile)\//;
const connected = (): boolean => { try { return !!deps().brain?.videos; } catch { return false; } }; // 引擎还没装配好时也会被问到
/** 有卡可点的地方才给:图形客户端里的对话,以及没人在看的场合(卡留着、发通知)。终端 / 命令行没有卡。 */
export function cardsAvailable(ctx: ToolContext): boolean {
  return !isMultiAccount() && connected() && !ctx.planMode && !(ctx.subAgentDepth && ctx.subAgentDepth >= 1)
    && (GUI.test(ctx.client || '') || ctx.runOrigin === 'unattended' || ctx.runOrigin === 'channel');
}
