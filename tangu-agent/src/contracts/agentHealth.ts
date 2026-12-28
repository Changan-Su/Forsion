/**
 * 本机 Agent 健康检测的形状:引擎算(agents/agentHealth.ts),桌面宿主转交,Forsion Extend 上报 / 放进诊断快照,
 * 服务端再按白名单投影一遍。这一份本身就是「可以出这台电脑」的形状:
 *   · 只有枚举、计数、版本号、时间和 slug;
 *   · slug 只出内置 Agent 和它们的固定形状副本(`xyra-personal`、`aria-personal-2` …),别的一律 null ——
 *     自建 Agent 的名字、迁移时用户自己起的副本名都是用户写的字,只进计数;
 *   · 读失败一律记 `unknown`,不当「没有」。
 * 「算不算故障」不在这里判:级别由服务端按规则算,规则改了不用发桌面版。
 */

export const AGENT_HEALTH_VERSION = 1 as const;

/** 出厂带的 Agent(含已退役的三个):只有这些名字原样出去。 */
export const BUILTIN_AGENT_SLUGS = ['xyra', 'aria', 'recita', 'muse', 'coding', 'dsh', 'general-assistant', 'code-reviewer', 'writing-polish'] as const;
/** 内置迁移会给这几位生成个人副本。 */
export const PERSONA_SLUGS = ['xyra', 'aria', 'recita', 'muse'] as const;
/** 可以原样出去的 slug:内置名,或内置迁移生成的固定形状副本名。 */
export const PUBLIC_AGENT_SLUG_RE = /^(?:xyra|aria|recita|muse|coding|dsh|general-assistant|code-reviewer|writing-polish)(?:-personal(?:-[0-9]{1,3})?)?$/;
/** 只认 .persona-v2 里记下的迁移去向才是副本:自建 Agent 起名「Aria Personal 42」得到的 slug 形状一样,但它是用户写的字。 */

export type AgentHealthRole = 'builtin' | 'personal-copy' | 'custom';
export type AgentConfigState = 'ok' | 'missing' | 'unparsable' | 'unknown';
/** 用户看到的头像:builtin-new = 现在的出厂形象(含引擎显示时换上的);legacy-stock = 旧出厂图原样显示。 */
export type AgentPortraitState = 'builtin-new' | 'legacy-stock' | 'custom' | 'removed' | 'none' | 'file-missing' | 'unreadable' | 'unknown';
export type AgentsMetaState = 'absent' | 'ok' | 'unparsable' | 'not-object' | 'unknown';
export type DefaultAgentTarget = 'exists' | 'dir-missing' | 'retired' | 'stand-in' | 'invalid' | 'unknown';
export type PersonaMarkerState = 'absent' | 'new' | 'done' | 'unparsable' | 'unknown';
export type PersonaJournalState = 'none' | 'pending-v2' | 'pending-v3' | 'pending-v4' | 'conflicting' | 'invalid' | 'backup-missing' | 'unknown';

export interface AgentHealthAgent {
  /** 内置名或固定形状的副本名;用户自己起名的副本 = null。 */
  slug: string | null;
  role: Exclude<AgentHealthRole, 'custom'>;
  config: AgentConfigState;
  portrait: AgentPortraitState;
}

export interface AgentHealthReport {
  v: typeof AGENT_HEALTH_VERSION;
  checkedAt: string;
  engine: string;
  /** Agent 目录本身读不读得了;unreadable 时下面各项都是 unknown。dirError 只是错误码(EACCES …)。 */
  dir: 'ok' | 'unreadable';
  dirError?: string;
  /** agents/.meta.json(列表顺序 + 默认 Agent);order 不出去(里面是自建 Agent 的名字)。 */
  meta: AgentsMetaState;
  /** 按文件里的原始值判,不按引擎读时回落后的值:回落会把「默认 Agent 指向坏了」藏起来。 */
  defaultAgent: {
    slug: string | null;
    role: AgentHealthRole | 'unknown';
    target: DefaultAgentTarget;
    /** false = 没写过默认 Agent(用出厂缺省)。 */
    explicit: boolean;
    /** 默认 Agent 自己的配置与头像(按目录读,不靠 slug 对行:用户起名的副本 slug 出不去)。目录不在 / 没判出来 = unknown。 */
    config: AgentConfigState;
    portrait: AgentPortraitState;
  };
  migration: {
    /** .persona-v2:new = 新装不需要迁移;done = 做过。 */
    marker: PersonaMarkerState;
    /** 做过时每位内置的选择:direct = 直接更新,personal = 留了个人副本(id 规则同 slug)。 */
    choices: Array<{ slug: string; mode: 'direct' | 'personal'; id: string | null }>;
    /** 中途日志:除 none 以外都表示迁移没走完(引擎启动时会续做)。 */
    journal: PersonaJournalState;
    /** .persona-backup-* 的个数(成功后本来就留着,只是信息)。 */
    backups: number | null;
  };
  /** 内置 Agent 与个人副本逐个一行。 */
  agents: AgentHealthAgent[];
  /** 自建 Agent 只计数;unknown = 读不了、判不出来的项数。 */
  custom: { total: number; configBad: number; portraitBad: number; unknown: number };
  /** 目录太多、只看了前一部分。 */
  truncated?: true;
}

export function publicAgentSlug(slug: unknown): string | null {
  return typeof slug === 'string' && PUBLIC_AGENT_SLUG_RE.test(slug) ? slug : null;
}
