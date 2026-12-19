/**
 * Chat 模式:一条会话「怎么跑 + 怎么画」的名字。内置三个(任务 / 私聊 / 团队),插件加的写成 `plugin:<插件 id>/<模式 id>`。
 *
 * 真源是会话存值,由引擎在一处算出来(computeSessionMode),随会话发给界面;界面不自己推。
 * - 插件模式只认存值里的 `mode` 键:只在建会话时写,写了就锁(routes/sessions.ts 的 LOCKED_SESSION_FACT_KEYS)。
 * - 内置模式从现有的键算:有 soloAgentSlug 或 soloEngineId = 私聊;有 teamSlug 或 groupChat 开着 = 团队;其余 = 任务。
 *   存值里写着 `mode: 'task'` 这类内置名时照样按键算:临时拉人(groupChat)能在对话中途开关,任务 ⇄ 团队跟着它实时变,
 *   这是「换模式只给另开」唯一的例外。
 * - Chat / 编码预设(preset)是引擎内部的工具面档,不是模式:带 preset 的会话算成任务。
 *
 * 纯数据、零运行时依赖(同 presetTable.ts):路由、agentLoop、前端契约都能引。
 */

export type BuiltinModeId = 'task' | 'direct' | 'team';
export const BUILTIN_MODE_IDS: readonly BuiltinModeId[] = ['task', 'direct', 'team'];

/** 插件模式全名:`plugin:<插件 id>/<模式 id>`,两段都是 kebab。 */
const PLUGIN_MODE_RE = /^plugin:([a-z0-9][a-z0-9-]{0,63})\/([a-z][a-z0-9-]{0,31})$/;

export function isBuiltinMode(v: unknown): v is BuiltinModeId {
  return v === 'task' || v === 'direct' || v === 'team';
}

/** 合法插件模式名 → { plugin, mode };否则 null。 */
export function parsePluginMode(v: unknown): { plugin: string; mode: string } | null {
  if (typeof v !== 'string') return null;
  const m = PLUGIN_MODE_RE.exec(v);
  return m ? { plugin: m[1], mode: m[2] } : null;
}

/** 存值里的 `mode` 键能不能落库:缺省 / null / 内置名 / 合法插件模式名。写接口对别的值 400。 */
export function validModeKey(v: unknown): boolean {
  return v == null || isBuiltinMode(v) || parsePluginMode(v) !== null;
}

export interface SessionMode {
  /** 模式名:内置三个之一,或插件模式全名。 */
  id: string;
  /** 'plugin' = 插件加的模式(要插件在场、闸开着才能接着跑)。 */
  kind: 'builtin' | 'plugin';
}

/** 从会话存值算模式。读不出(不是对象)按空存值算 = 任务。 */
export function computeSessionMode(stored: unknown): SessionMode {
  const cfg = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored as Record<string, unknown> : {};
  if (parsePluginMode(cfg.mode)) return { id: cfg.mode as string, kind: 'plugin' };
  if (typeof cfg.soloAgentSlug === 'string' && cfg.soloAgentSlug) return { id: 'direct', kind: 'builtin' };
  if (typeof cfg.soloEngineId === 'string' && cfg.soloEngineId) return { id: 'direct', kind: 'builtin' };
  if (typeof cfg.teamSlug === 'string' && cfg.teamSlug && cfg.groupChat !== false) return { id: 'team', kind: 'builtin' };
  if (cfg.groupChat === true) return { id: 'team', kind: 'builtin' };
  return { id: 'task', kind: 'builtin' };
}
