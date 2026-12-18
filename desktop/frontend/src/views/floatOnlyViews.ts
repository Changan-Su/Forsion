/** 资料卡「资料」开的浮动面板视图(views/AgentProfileView.tsx 的 AgentPeekView)。叶子模块,谁都能引。 */
export const AGENT_PEEK_VIEW = 'agent-peek'
/** 只在浮动面板里开的视图:深链、Space 配方、「添加内容」都不收(视图自己被停靠时也会关掉)。 */
export const FLOAT_ONLY_VIEWS: ReadonlySet<string> = new Set([AGENT_PEEK_VIEW])
