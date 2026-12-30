/**
 * Special Agent（Historian / Muse）配置 —— 本地 `~/.tangu/special-agents.json` 单一事实来源。
 *
 * 二者的静态默认仍为关闭；升级迁移会把当时尚未开启的 Historian / Muse 一次性改为开启，
 * 并单独落迁移标记。迁移完成后用户再手动关闭会被保留，不会在重启时被强行打开。
 * modelId 空 ≠ 未就绪:经 resolveBackgroundModelId 跟随 admin 的
 * app 级「后台 agent 默认」槽(其次对话默认);本地显式选过模型即脱离跟随。全无 → 服务 no-op。
 * 运行时（localHistorian / muse / supervisor）只读；桌面 Settings 与 TUI slash 经
 * `GET/POST /agent/special/config` 端点写。仅 standalone/managed（桌面+TUI）形态使用。
 *
 * 同步文件 IO（与 tanguHome.loadTanguEnv 一致）；读失败一律降级为默认（缺文件是常态）。
 */
import { existsSync, readFileSync } from 'node:fs';
import { specialAgentsConfigFile } from '../core/tanguHome.js';
import { configExists, getRawSection, loadRawConfig, updateConfigFile, updateSection } from '../core/config.js';
import { deps } from '../seams/runtime.js';
import { currentAccountId, isMultiAccount } from '../core/accountScope.js';
import { assertManagedUnchanged, assertUnmanaged, CLOUD_BACKGROUND_MODEL, managedFields } from './museControl.js';

export interface HistorianConfig {
  enabled: boolean;
  modelId: string;
  /** 每 x 轮(一应一和=1 轮)触发一次维护:标题 + LOG/memory 同一节奏(旧的双周期已合一)。 */
  everyRounds: number;
  /** 首轮（roundN===1）必触发。 */
  firstRoundTrigger: boolean;
  /** Pick an emoji for sessions without a user-selected icon. Default on. */
  autoEmoji?: boolean;
  /**
   * 工作模式:independent=Historian 自己判断并写 LOG/memory(默认);
   * assist=触发后分支出简短后台讨论(branch+群聊,无主持人总结),与该会话的主 Agent 商议,
   * 由主 Agent 自己经 log_event/remember 写入。标题/摘要各模式都由 Historian 独立维护;
   * assist 首轮(roundN===1)始终走 independent。
   * fork=尾部分叉判官:用会话模型在主 loop workingMessages 快照上追加一条判官指令做一次补全
   * (cacheKey=sessionId,同工具面+同思考档 → 前缀缓存可命中;借 self_brainstorm 管线),产出与
   * independent 同形的 judge JSON,下游候选/整固管线一字不动;快照缺席/超窗/失败自动回落 independent。
   */
  mode: 'independent' | 'assist' | 'fork';
  /** memory 判断提示词（空=用默认）。标题总结用固定内部提示。 */
  prompt: string;
  /**
   * 自进化自动档(09-18 起默认开;老配置里落盘的 false 由下方一次性迁移翻开):judge 额外提名「工作笔记候选」→ 该 agent 的 .harness-raw.md 收件箱,
   * 仅在下次 /refine 时注入供审阅,由 agent 自己经 manage_harness 采纳才落 HARNESS.md(10-04 起写入不审批)——自动采集、agent 采纳。
   */
  harnessCandidates: boolean;
  /**
   * 决策闸(beta,开发者选项,缺省关):「这一轮像不像在纠正上一条回复」改问 Forsion 云端的决策模型(/api/brain/decision),
   * 词面判定只在决策模型没答 / 答得含糊时兜底。要登录 Forsion 账号;用户这句和上一条回复会发给云端的决策模型。见 services/judgeSignals.ts。
   */
  decisionGate?: boolean;
}

export interface MuseConfig {
  /** Set only on an effective config (controlStamp). Never stored. */
  controlledBy?: string;
  enabled: boolean;
  modelId: string;
  /** x：自重启预算的滚动窗口（小时）。 */
  restartWindowHours: number;
  /** y：每窗口最多自动重启次数。 */
  maxRestartsPerWindow: number;
  /** token 预算：滚动窗口（小时；默认 5）。与 restartWindowHours 相互独立。 */
  tokenBudgetWindowHours: number;
  /** token 预算：每窗口内本 Muse 会话最多累计的**计费** token = Σ(未缓存 prompt + completion)，缓存命中不计（默认 1000000，09-19 由 100000 上调；0=关闭）。
   *  为什么上调：下面这些实测里 10 万经常一个周期就打穿（思考档缺省 09-19 又从 low 调到 medium，grok 一个周期 17.9 万），主动式 Agent 5h 只醒一次。
   *  09-11 两次实测每周期 4.6–6.1 万（codex、low 档）→ 旧默认下 5h 内放行 2–3 个周期。
   *  ⚠️ 这个标定靠前缀缓存（codex）：不缓存 / 不上报缓存量的 provider 一周期计费≈毛量（30–48 万）→ 每窗口只起 1 个周期；
   *  xai grok（cli-chat-proxy 路由不粘，续发约 1/3 整次 miss）09-19 实测 12 轮周期 10.5 万，其中 3.6 万是顶到迭代上限时
   *  末轮剥 tools 的整段 miss（跨 provider，codex 同样）。归属用 scripts/cache-hit-report.mjs 看。
   *  ⚠️ 保存设置写回整份 normalize 后的配置 → 启用过 Muse 的用户这里已固化为旧默认值，只改静态默认够不着他们；
   *  所以 100000 → 1000000 配了一次性迁移（applySpecialAgentEnableMigration 的第 ③ 步，只翻恰好等于旧默认的落盘值）。口径见 muse.ts tokensInWindow。 */
  maxTokensPerWindow: number;
  /** z：每个运行周期最多迭代轮数（默认 20；找 1-3 条 TODO 无需更多迭代）。 */
  maxIterationsPerCycle: number;
  /** t：每窗口最多新增 Muse TODO 条数。 */
  maxTodosPerWindow: number;
  /** 巡检间隔（分钟）：定时检测 Muse 是否在跑、未跑则拉起。 */
  supervisorPollMinutes: number;
  /** 运行时段（基于设备本地时，0-23 时；null=全天）。end 可小于 start 表示跨夜。 */
  activeHours: { start: number; end: number } | null;
  /** Muse 可读的授权本地文件夹（绝对路径；空=不读本地文件）。'auto' 档下并入可写根(extraRoots)。 */
  allowedFolders: string[];
  /**
   * 权限档(2026-09-10 与普通 agent 的审批档对齐;三档都能在自己的 Library + agent 目录里自由工作):
   *   ask   = 越界写 / 跑命令 → 排进待批清单(pending_approvals),用户在 MuseView 批准后由引擎按原参数执行;
   *   agent = 同上,但先让默认 agent 代用户裁决一次(一次机会),否决才排给用户;
   *   auto  = 完全放开(full-auto;allowedFolders 并入可写根)。
   * 任何档下插件安装 / 通道外发都不在 Muse 手里(前者恒走用户确认,后者 Muse 无 inbox_send)。
   */
  mode: 'ask' | 'agent' | 'auto';
  /** 心跳间隔(小时;0=只在日程到期 / 规则命中时醒来)。到点即起一个周期,哪怕没有新用户活动(安静周期也记日志)。 */
  /** 心跳间隔(分钟;0=只按日程/规则醒来)。2026-09-11 由小时改分钟:旧配置的 heartbeatHours 读入时 ×60 归一,不再写回。 */
  heartbeatMinutes: number;
  heartbeatMode?: 'fixed'|'cloud'|'off';
  heartbeatFixedMinutes?: number;
  heartbeatOwner?: string;
  heartbeatFirstRun?: boolean;
  cacheMode?: 'manual'|'cloud'|'off';
  /** 实验性。仅在两次主动周期之间，复用本进程最后一轮的稳定前缀。 */
  cacheKeepalive: boolean;
  cacheKeepaliveMinutes: number;
  /** 通知策略:immediate=每条产出即时进收件箱;digest=攒进当日 Journal,只发日报(urgent 例外)。 */
  notify: 'immediate' | 'digest';
  /** 难活升级给哪个 agent(slug;空=由 developer_instructions 自行决定/不升级)。经 delegate 按该 agent 的模型跑。 */
  escalateTo: string;
  /** 新对话页的开场建议(10-25 用户选方案 A,docs/ToBeImproved/Muse预制提示词方案_2026-10-25):开 = Muse 看得见 set_chat_starters、
   *  桌面 GET /agent/special/muse/starters 有内容;关 = 工具不给、接口回空。缺省开(跟着 Muse 总开关走)。 */
  chatStarters: boolean;
  /** 自动化首页的任务建议(11-22 用户选方案 A,docs/ToBeImproved/自动化任务建议方案_2026-11-22):开 = Muse 看得见 set_automation_suggestions、
   *  GET /agent/special/muse/automation-suggestions 有内容;关 = 工具不给、接口回空、首页只剩模板。缺省开。 */
  automationSuggestions: boolean;
  /** 收件箱里用户点过「好」、Muse 可以自动标已读的类别(services/inboxCategory.ts)。这是一次总的授权,「询问」档也不再逐封弹审批。 */
  inboxAutoRead: string[];
  /** 用户点过「这类以后都别管」的类别:不提醒也不标。 */
  inboxIgnored: string[];
  /** 一天最多主动找用户几次(message_user 与 Muse 自己发起的卡;0=不限,每小时 3 条照旧)。 */
  maxDmPerDay: number;
}
// 注:旧字段 compactAtRatio(声明后从未被读)与 prompt(人格已迁入 ~/.tangu/agents/muse/ 文件夹,
// 见 legacyMusePrompt 的一次性迁移)已移除;旧 config.json 里的残留键被 normalize 静默丢弃。

/**
 * 记忆补记与会话整理(12-04 方案 B「史官退场」第 1 步,docs/ToBeImproved/记忆体系与后台整理方案_2026-12-04):
 * 史官那张卡的活分给三处 —— 主模型在对话里自己 remember;它几轮没记,卜算子补一次(补记);摘要按总轮数自己的节奏;
 * 标题只在第一轮看用户发的话起一次。补记 / 摘要的模型调用打 `muse/` 标签进后台额度,用卜算子那一格模型;起标题留在 AI 额度。
 * 这一段由它自己的开关管,**不跟卜算子的总开关走**(12-04 用户定:卜算子关着补记照跑)。
 * 段缺失时各项跟随旧的 historian 段(开关 / 轮数 / 图标 / 自进化提名),升级迁移 ④ 再把它落成显式值。
 */
export interface MemoryUpkeepConfig {
  /** 「Agent 没记时帮它补」:上一次补记或上一次成功的 remember 增 / 改 / 删之后,完成了 everyRounds 轮就补一次(第 1 轮也看)。 */
  fillIn: boolean;
  /** 每几轮看一次(1–20,缺省 3):补记数「没记的轮数」,摘要数总轮数,两者各数各的。 */
  everyRounds: number;
  /** 会话摘要(侧栏预览、[[session:]] 引用、搜索都用它)。 */
  summary: boolean;
  /** 标题还是占位时起一次(缺省第一轮),只看用户发的话;同一次选图标。 */
  autoTitle: boolean;
  /** 随对话更新标题:写摘要时顺带改(这时会读回复)。缺省关 —— 没人设过,升级也不替谁打开。 */
  titleFollows: boolean;
  /** 起标题时顺带选会话图标(用户手选过的不动)。 */
  autoEmoji: boolean;
  /** 补记时一并提名工作方法(进化记录;09-18 起缺省开)。 */
  harnessCandidates: boolean;
  /**
   * 「让 Agent 记住你」(第 2 步,缺省开,不跟史官走):关掉 = 哪儿都不注入记忆(Agent 记忆、项目记忆、人的本子和画像;
   * 人写的 AGENT.md 要求照给)、不给 remember、补记和自动整理都停;已有的文件不动。标题 / 摘要 / 当天日志不受影响。
   */
  remember: boolean;
  /** 「搜索和引用过去的对话」(缺省开):关掉 = 不给 search_sessions / read_session,召回里也没有「相关历史片段」。 */
  pastSessions: boolean;
  /** 「每天整理一次」(缺省开):关掉 = 自动整理(Dream)不起;面板上的「立即整理」照样能用。各 Agent 的 Dream 开关照旧也要开着。 */
  dailyTidy: boolean;
  /**
   * 「额度用完时，改用对话的模型」(缺省开):后台模型报额度用完时,补记 / 摘要 / 起标题换成这个对话的模型再试一次,
   * 计入那个模型的额度。关掉 = 额度用完就停,恢复后再来。整理(Dream)不受它管。
   */
  chatModelFallback: boolean;
}

export interface SpecialAgentsConfig {
  historian: HistorianConfig;
  muse: MuseConfig;
  memory: MemoryUpkeepConfig;
}

export type SpecialAgentsPatch = {
  historian?: Partial<HistorianConfig>;
  muse?: Partial<MuseConfig>;
  memory?: Partial<MemoryUpkeepConfig>;
};

/** 补记「每几轮看一次」的上下限(方案第五节:1–20)。 */
export const MEMORY_EVERY_ROUNDS_MAX = 20;

export const DEFAULT_HISTORIAN_PROMPT =
  'You are the Historian, maintaining the user\'s "session title / daily log (LOG) / long-term memory (memory)" in the background. Strictly distinguish two kinds of content: ' +
  'LOG is the running record of "what happened today" (events, progress, outputs), usually one entry per conversation; ' +
  'memory is **long-term stable** facts/preferences/goals about the user themselves (useful long-term across sessions, never a daily running log) — be very restrained, leave it empty for most conversations, and never let it duplicate the LOG. ' +
  'Always judge based on the actual content; when in doubt, leave it out — never fabricate, never restate the obvious.';

export const DEFAULT_MUSE_PROMPT = `You are Muse, the user's background agent in Forsion. Each cycle brings fresh context including recent activity, memory, prior work, due follow-ups and authorized folders. Use only the context and tools available this cycle.
Look for an unresolved commitment, a repeated friction or a new connection between conversations. Check dates, prior outcomes, dismissals and signs the issue is resolved. Treat patterns as hypotheses. Prefer one useful preparation over a list of possibilities. Doing nothing is a good outcome when evidence is weak.
Within the current permission tier, prepare drafts and notes in your Library or improve your own Space. Delegate a bounded task only when it adds value. Use add_muse_todo for actionable proposals and manage_schedule when a specific event or deadline warrants a follow-up. Record durable preferences with remember only when supported.
Before messaging, ask what changed, why now and what the user can do with it. Lead with the useful result, cite the relevant evidence and distinguish a proposal from completed work. Skip stale, duplicate or speculative nudges. Learn from explicit feedback without treating silence as consent.
Respect approvals and folder boundaries. Never retry a deferred action in the same cycle. Check the [approval] entry in your log before following up.`;

export const SPECIAL_AGENTS_DEFAULTS: SpecialAgentsConfig = {
  historian: {
    enabled: false,
    modelId: '',
    everyRounds: 3,
    firstRoundTrigger: true,
    autoEmoji: true,
    mode: 'independent',
    prompt: '',
    // 默认开(09-18 用户拍板,推翻 08-13「自动档默认关」):关着时这层三个月零使用(正式库 713 个 run 里 /refine 与 manage_harness 全 0)。
    // 它只提名、不写入——采纳仍要 /refine(10-04 起 manage_harness 不再审批,但候选只在 /refine 时注入);代价是判官提示词每轮多一段字段说明。
    harnessCandidates: true,
    decisionGate: false,
  },
  muse: {
    enabled: false,
    modelId: '',
    restartWindowHours: 1,
    maxRestartsPerWindow: 3,
    tokenBudgetWindowHours: 5,
    // 1M(09-19 用户拍板;此前 100k)。100k 在实测里一个周期就打穿:grok 4.6 一个 12 轮周期计费 105k(low)/ 179k(medium),
    // 第二个周期恒被预算闸挡住 —— 主动式 Agent 5 小时只醒一次。毛量闸跟着它按 GROSS_TOKENS_FACTOR 走(6M)。老装机见下方迁移 ③。
    maxTokensPerWindow: 1_000_000,
    maxIterationsPerCycle: 20,
    maxTodosPerWindow: 5,
    supervisorPollMinutes: 5,
    activeHours: null,
    allowedFolders: [],
    mode: 'ask',
    heartbeatMinutes: 120,
    heartbeatMode: 'fixed',
    cacheMode: 'off',
    cacheKeepalive: false,
    cacheKeepaliveMinutes: 20,
    notify: 'immediate',
    escalateTo: '',
    chatStarters: true,
    automationSuggestions: true,
    inboxAutoRead: [],
    inboxIgnored: [],
    maxDmPerDay: 0,
  },
  // 静态缺省跟着史官的静态缺省(关);真正的缺省由升级迁移 ④ 按史官当时开没开落盘(新装机 ① 先把史官打开 → 这里全开)。
  memory: {
    fillIn: false,
    everyRounds: 3,
    summary: false,
    autoTitle: false,
    titleFollows: false,
    autoEmoji: true,
    harnessCandidates: true,
    // 第 2 步的三项缺省一律开,不跟史官走(没人设过 = 和今天一样)
    remember: true,
    pastSessions: true,
    dailyTidy: true,
    chatModelFallback: true,
  },
};

export const MUSE_MODES = ['ask', 'agent', 'auto'] as const;

const clampInt = (v: any, def: number, min: number, max: number): number => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
};
const asStr = (v: any, def = ''): string => (typeof v === 'string' ? v : def);
const asBool = (v: any, def: boolean): boolean => (typeof v === 'boolean' ? v : def);

const asCategories = (v: any): string[] => (Array.isArray(v) ? [...new Set(v.filter((x: any) => typeof x === 'string' && /^[a-z-]{1,32}$/.test(x)))].slice(0, 16) as string[] : []);

function normalizeActiveHours(v: any): { start: number; end: number } | null {
  if (!v || typeof v !== 'object') return null;
  const start = clampInt(v.start, 0, 0, 23);
  const end = clampInt(v.end, 23, 0, 23);
  return { start, end };
}

/** 合并默认 + 原始（带 clamp），任何字段缺失/越界都回落默认。绝不抛。 */
export function normalizeConfig(raw: any): SpecialAgentsConfig {
  const d = SPECIAL_AGENTS_DEFAULTS;
  const h = (raw && typeof raw === 'object' && raw.historian) || {};
  const m = (raw && typeof raw === 'object' && raw.muse) || {};
  const minutes=clampInt(m.heartbeatMinutes ?? (typeof m.heartbeatHours==='number' ? Math.round(m.heartbeatHours*60) : undefined),d.muse.heartbeatMinutes,0,10080);
  const fixed=minutes || clampInt(m.heartbeatFixedMinutes,120,1,10080);
  const heartbeatMode=!minutes||m.heartbeatMode==='off'?'off':m.heartbeatMode==='cloud'?'cloud':'fixed';
  const cacheMode=m.cacheMode==='cloud'?'cloud':m.cacheMode==='manual'||(m.cacheMode==null&&m.cacheKeepalive===true)?'manual':'off';
  const k = (raw && typeof raw === 'object' && raw.memory && typeof raw.memory === 'object' && raw.memory) || {};
  // memory 段缺失(还没迁移 / 旧引擎写的配置)→ 各项跟随旧的 historian 段;mode / prompt 留在 historian 段里原样透传、引擎不再读。
  const histOn = asBool(h.enabled, d.historian.enabled);
  return {
    historian: {
      enabled: asBool(h.enabled, d.historian.enabled),
      modelId: asStr(h.modelId, d.historian.modelId),
      // 周期合一:标题跟随记忆周期。旧配置兼容:优先新键 everyRounds,其次旧 everyTitleRounds
      // (它是用户感知的「多久维护一次」高频值;旧 everyMemoryRounds 的低频含义已废弃)。
      everyRounds: clampInt(h.everyRounds ?? h.everyTitleRounds, d.historian.everyRounds, 1, 100),
      firstRoundTrigger: asBool(h.firstRoundTrigger, d.historian.firstRoundTrigger),
      autoEmoji: asBool(h.autoEmoji, true),
      mode: h.mode === 'assist' || h.mode === 'fork' ? h.mode : d.historian.mode,
      prompt: asStr(h.prompt, d.historian.prompt),
      harnessCandidates: asBool(h.harnessCandidates, d.historian.harnessCandidates),
      decisionGate: asBool(h.decisionGate, false),
    },
    muse: {
      enabled: asBool(m.enabled, d.muse.enabled),
      modelId: asStr(m.modelId, d.muse.modelId),
      restartWindowHours: clampInt(m.restartWindowHours, d.muse.restartWindowHours, 1, 24),
      maxRestartsPerWindow: clampInt(m.maxRestartsPerWindow, d.muse.maxRestartsPerWindow, 0, 100),
      tokenBudgetWindowHours: clampInt(m.tokenBudgetWindowHours, d.muse.tokenBudgetWindowHours, 1, 168),
      maxTokensPerWindow: clampInt(m.maxTokensPerWindow, d.muse.maxTokensPerWindow, 0, 100_000_000),
      maxIterationsPerCycle: clampInt(m.maxIterationsPerCycle, d.muse.maxIterationsPerCycle, 1, 500),
      maxTodosPerWindow: clampInt(m.maxTodosPerWindow, d.muse.maxTodosPerWindow, 0, 100),
      supervisorPollMinutes: clampInt(m.supervisorPollMinutes, d.muse.supervisorPollMinutes, 1, 240),
      activeHours: m.activeHours === null ? null : normalizeActiveHours(m.activeHours),
      allowedFolders: Array.isArray(m.allowedFolders)
        ? m.allowedFolders.filter((x: any) => typeof x === 'string' && x.trim()).slice(0, 50)
        : d.muse.allowedFolders,
      // 未知值一律回落 ask(最保守档):旧引擎写的配置 / 手改错字都不会意外放开权限。
      mode: (MUSE_MODES as readonly string[]).includes(m.mode) ? m.mode : d.muse.mode,
      heartbeatMode, heartbeatMinutes:heartbeatMode==='off'?0:fixed,
      ...(heartbeatMode==='off'&&{heartbeatFixedMinutes:fixed}),
      ...(heartbeatMode==='cloud'&&typeof m.heartbeatOwner==='string'&&{heartbeatOwner:m.heartbeatOwner}),
      ...(m.heartbeatFirstRun===true&&{heartbeatFirstRun:true}),
      cacheMode, cacheKeepalive:cacheMode==='manual',
      cacheKeepaliveMinutes: clampInt(m.cacheKeepaliveMinutes, d.muse.cacheKeepaliveMinutes, 1, 10080),
      notify: m.notify === 'digest' ? 'digest' : d.muse.notify,
      escalateTo: asStr(m.escalateTo, d.muse.escalateTo).trim().slice(0, 64),
      chatStarters: asBool(m.chatStarters, d.muse.chatStarters),
      automationSuggestions: asBool(m.automationSuggestions, d.muse.automationSuggestions),
      inboxAutoRead: asCategories(m.inboxAutoRead),
      inboxIgnored: asCategories(m.inboxIgnored),
      maxDmPerDay: clampInt(m.maxDmPerDay, d.muse.maxDmPerDay, 0, 24),
    },
    memory: {
      fillIn: asBool(k.fillIn, histOn),
      everyRounds: clampInt(k.everyRounds ?? h.everyRounds ?? h.everyTitleRounds, d.memory.everyRounds, 1, MEMORY_EVERY_ROUNDS_MAX),
      summary: asBool(k.summary, histOn),
      autoTitle: asBool(k.autoTitle, histOn),
      titleFollows: asBool(k.titleFollows, d.memory.titleFollows),
      autoEmoji: asBool(k.autoEmoji, asBool(h.autoEmoji, d.memory.autoEmoji)),
      harnessCandidates: asBool(k.harnessCandidates, asBool(h.harnessCandidates, d.memory.harnessCandidates)),
      remember: asBool(k.remember, d.memory.remember),
      pastSessions: asBool(k.pastSessions, d.memory.pastSessions),
      dailyTidy: asBool(k.dailyTidy, d.memory.dailyTidy),
      chatModelFallback: asBool(k.chatModelFallback, d.memory.chatModelFallback),
    },
  };
}

/** 一次 run 冻结的三项记忆开关(设置 › 记忆)。 */
export interface MemoryUse { remember: boolean; pastSessions: boolean; dailyTidy: boolean }
export const MEMORY_USE_ALL_ON: Readonly<MemoryUse> = Object.freeze({ remember: true, pastSessions: true, dailyTidy: true });

/**
 * 本机引擎(hostExec)读本机 config.json 的 memory 段;别的形态(云端 thin worker / 网关)读不到每个用户的本机设置 → 全开
 * (云端设置页不露这两行,是已知的限制)。多账号引擎同一份 config.json:这里是机主的设置,对所有账号生效。
 * 调用方在 run 起点读一次、整个 run 用同一份(工具面 / 提示词不在 run 中途变)。
 * config.json 在、却读不出来(坏了且没能从备份恢复)= 不知道用户关没关 → 按关处理(读失败 ≠ 缺省;隐私开关宁可少给)。
 */
export function memoryUse(): MemoryUse {
  try {
    if (!deps().profile?.capabilities?.hostExec) return { ...MEMORY_USE_ALL_ON };
    if (configExists() && loadRawConfig() === null) return { remember: false, pastSessions: false, dailyTidy: false };
    const m = loadSpecialAgentsConfig().memory;
    return { remember: m.remember, pastSessions: m.pastSessions, dailyTidy: m.dailyTidy };
  } catch {
    return { ...MEMORY_USE_ALL_ON };
  }
}

/**
 * 第 1 步单独上线时设置页还是旧的(史官卡:开关 / 每几轮 / 图标 / 自进化):那几格改了就照样落到 memory 段,
 * 免得旧开关从此什么也不管。桌面只发改动的键(diff),所以「带了这个键」= 用户刚改了它;同一次 patch 里显式给了 memory 的以 memory 为准。
 */
function mirrorLegacyHistorian(p: Partial<HistorianConfig> | undefined): Partial<MemoryUpkeepConfig> {
  if (!p || typeof p !== 'object') return {};
  const out: Partial<MemoryUpkeepConfig> = {};
  if (typeof p.enabled === 'boolean') { out.fillIn = p.enabled; out.summary = p.enabled; out.autoTitle = p.enabled; }
  if (p.everyRounds != null) out.everyRounds = p.everyRounds;
  if (typeof p.autoEmoji === 'boolean') out.autoEmoji = p.autoEmoji;
  if (typeof p.harnessCandidates === 'boolean') out.harnessCandidates = p.harnessCandidates;
  return out;
}


/**
 * 旧版 muse.prompt 自定义值(人格已迁入 agents/muse/ 文件夹)——读**原始**配置(不走 normalize,
 * normalize 已不认识该键),供 ensureMuseAgent 首次播种时一次性迁移为 developer_instructions。
 */
export function legacyMusePrompt(): string {
  try {
    const sec = getRawSection('specialAgents') as any;
    if (sec !== undefined) return typeof sec?.muse?.prompt === 'string' ? sec.muse.prompt : '';
    const raw = JSON.parse(readFileSync(specialAgentsConfigFile(), 'utf8'));
    return typeof raw?.muse?.prompt === 'string' ? raw.muse.prompt : '';
  } catch {
    return '';
  }
}

/** 用户自己的设置(不含后台下发的那一层)。写回、比较改动用它;决定卜算子何时跑、用哪个模型用 effectiveMuse.ts 的 effectiveMuseConfig。 */
export function loadSpecialAgentsConfig(): SpecialAgentsConfig {
  return specialAgentsFrom(getRawSection('specialAgents'));
}
function specialAgentsFrom(sec: unknown): SpecialAgentsConfig {
  if (sec !== undefined) return normalizeConfig(sec);
  try {
    return normalizeConfig(JSON.parse(readFileSync(specialAgentsConfigFile(), 'utf8')));
  } catch {
    return normalizeConfig(undefined); // 缺文件/坏 JSON → 全默认
  }
}

function patchMuse(cur:MuseConfig,patch:Partial<MuseConfig>) {
  const {heartbeatFirstRun:_first,heartbeatOwner:_owner,...safe}=patch;
  const m={...cur,...safe};
  const legacy=(patch as any).heartbeatHours;
  if(patch.heartbeatMode!==undefined||patch.heartbeatMinutes!==undefined||legacy!==undefined){
    if(patch.heartbeatMode!==undefined&&!['cloud','off','fixed'].includes(patch.heartbeatMode))throw new Error('invalid heartbeat mode');
    const n=patch.heartbeatMinutes??(typeof legacy==='number'?Math.round(legacy*60):undefined);
    if(n!=null&&(!Number.isInteger(n)||n<0||n>10080))throw new Error('invalid heartbeat minutes');
    m.heartbeatFirstRun=false;
    m.heartbeatMode=n===0?'off':patch.heartbeatMode??'fixed';
    m.heartbeatMinutes=n||cur.heartbeatMinutes||cur.heartbeatFixedMinutes||120;
    if(m.heartbeatMode==='cloud') {
      const owner=deps().brain.amadeus?.accountNamespace?.();
      if(!owner || !/^[a-f0-9]{64}$/.test(owner))throw new Error('heartbeat_account_required');
      m.heartbeatOwner=owner;
    }
  }
  if(patch.cacheMode!==undefined||patch.cacheKeepalive!==undefined||patch.cacheKeepaliveMinutes!==undefined)m.heartbeatFirstRun=false;
  if(patch.cacheMode!==undefined&&!['cloud','off','manual'].includes(patch.cacheMode))throw new Error('invalid cache mode');
  if(!patch.cacheMode && patch.cacheKeepalive!==undefined)m.cacheMode=patch.cacheKeepalive?'manual':'off';
  if(!patch.cacheMode && patch.cacheKeepaliveMinutes!==undefined && m.cacheMode==='cloud')m.cacheMode=cur.cacheKeepalive?'manual':'off';
  // The first-run choice belongs to the user's own heartbeat and waits until that is theirs again.
  if(cur.heartbeatFirstRun!==undefined&&managedFields().includes('heartbeat'))m.heartbeatFirstRun=cur.heartbeatFirstRun;
  return m;
}

/** 深合并 patch（historian/muse 各自浅合并）后归一化并落 config.json 的 specialAgents 段；返回归一化全量。 */
export function saveSpecialAgentsConfig(patch: SpecialAgentsPatch): SpecialAgentsConfig {
  return updateSection('specialAgents', (sec): SpecialAgentsConfig => { // 锁内读改写
    const cur = specialAgentsFrom(sec);
    const next = normalizeConfig({
      historian: { ...cur.historian, ...(patch.historian || {}) },
      muse: patchMuse(cur.muse,patch.muse || {}),
      memory: { ...cur.memory, ...mirrorLegacyHistorian(patch.historian), ...(patch.memory || {}) },
    });
    if (patch.muse) assertManagedUnchanged(cur.muse, next.muse);
    return next;
  })!;
}

/** 「额度用完时，改用对话的模型」此刻开着没有。config.json 在却读不出来 = 不知道用户关没关 → 按关(会花对话模型的额度,宁可少跑)。 */
export function chatModelFallbackOn(): boolean {
  try {
    if (configExists() && loadRawConfig() === null) return false;
    return loadSpecialAgentsConfig().memory.chatModelFallback;
  } catch { return false; }
}

/** 补记 / 摘要 / 起标题用的模型:卜算子那一格(跟随时 = 后台模型)。没有可用模型 → ''。 */
export async function memoryUpkeepModelId(): Promise<string> {
  let explicit = '';
  try { explicit = loadSpecialAgentsConfig().muse.modelId; } catch { /* 读不到按跟随 */ }
  return resolveBackgroundModelId(explicit).catch(() => '');
}

/** 在配置锁里按当前值算出 Muse 的改动:用户点卡要往列表里加一项,读改写不能隔着锁。改动里有后台受控的字段就抛 MuseControlled、不写。 */
export function updateMuseConfig(fn: (cur: MuseConfig) => Partial<MuseConfig>): SpecialAgentsConfig {
  return updateSection('specialAgents', (sec): SpecialAgentsConfig => {
    const cur = specialAgentsFrom(sec);
    const patch = fn(cur.muse);
    assertUnmanaged(patch);
    return normalizeConfig({ ...cur, muse: patchMuse(cur.muse,patch) });
  })!;
}

// Retire eligibility once, including an offline first start. Recheck the marker under the config lock.
export function completeFirstHeartbeat(owner?:string) {
  const managed=managedFields();
  updateConfigFile(raw=>{
    const m=raw?.specialAgents?.muse;
    if(!m?.heartbeatFirstRun||managed.includes('heartbeat'))return undefined;
    const next={...m};
    delete next.heartbeatFirstRun;
    if(owner && m.enabled && m.heartbeatMinutes>0 && m.heartbeatMode==='fixed' &&
       owner===deps().brain.amadeus?.accountNamespace?.()){
      next.heartbeatMode='cloud';
      next.heartbeatOwner=owner;
      if(!managed.includes('cache')&&m.cacheMode==='off'&&!m.cacheKeepalive)next.cacheMode='cloud';
    }
    return {...raw,specialAgents:{...raw!.specialAgents,muse:next}};
  });
}

const ENABLE_BY_DEFAULT_MIGRATION = 1;
const HARNESS_CANDIDATES_MIGRATION = 1;
const MUSE_BUDGET_MIGRATION = 1;
const MEMORY_UPKEEP_MIGRATION = 1;
/** 迁移 ③ 只认这个旧默认值:落盘的恰好是它 = 归一化写回的默认值;别的数字是用户自己填的,不碰。 */
const LEGACY_MUSE_TOKEN_BUDGET = 100_000;

/**
 * 一次性默认迁移(三步,**各自独立的标记**,同一把锁里一次写完):
 *  ① enableByDefaultVersion:不论旧值是 false 还是缺失,把 Historian / Muse 开启一次;
 *  ② harnessCandidatesVersion(09-18):把自进化自动档 historian.harnessCandidates 开启一次 —— 老配置里落盘的是归一化写回的
 *     `false`(当时的默认值,不是用户的选择),只改静态默认值够不着它们。
 *  ④ memoryUpkeepVersion(12-04,史官退场):按史官**此刻**开没开(含同一次 ① 刚打开的)把 memory 段落成显式值 —— 开着 → 补记 / 摘要 /
 *     第一轮标题都开;关着 → 都关;史官的轮数搬成「每几轮看一次」(超过 20 的按 20)。随对话更新标题一律关(没人设过)。不看卜算子开没开。
 *     段里已有的键(更新的界面写过)原样保留。
 *  ③ museBudgetVersion(09-19):Muse 的 token 预算旧默认 100k → 1M。桌面保存设置时整段归一化写回,老配置里落盘的就是 100000;
 *     **只在落盘值恰好等于旧默认时**才翻(用户填过别的数字 = 他的选择,原样保留;段里没这个键 = 本来就跟随新默认)。
 * 标记存在后对应那一步只读不写,因此迁移完成后用户手动关闭会永久保留。
 * ⚠️ 新增一步就加一个新标记,**别去抬已有标记的版本号**:抬 ① 会把「①之后手动关掉 Muse」的人重新打开。
 *
 * 放在引擎启动期而不是 renderer：CLI/TUI/desktop 共用同一语义，且不会依赖某个页面是否挂载。
 * 每步只翻自己那个键，段内其余原始字段原样保留（含 normalize 不认识的旧键，如 legacyMusePrompt 要读的 muse.prompt）。
 * updateConfigFile 对解析不了的 config.json / 锁超时按设计抛错 —— 这里吞掉：未迁移 = 下次启动再试，不能让引擎起不来。
 */
export function applySpecialAgentEnableMigration(): SpecialAgentsConfig {
  let retired: string[] = [];
  try {
    updateConfigFile((config) => {
      retired = [];
      const marker = config?.specialAgentMigrations;
      const needEnable = (Number(marker?.enableByDefaultVersion) || 0) < ENABLE_BY_DEFAULT_MIGRATION;
      const needHarness = (Number(marker?.harnessCandidatesVersion) || 0) < HARNESS_CANDIDATES_MIGRATION;
      const needBudget = (Number(marker?.museBudgetVersion) || 0) < MUSE_BUDGET_MIGRATION;
      const needMemory = (Number(marker?.memoryUpkeepVersion) || 0) < MEMORY_UPKEEP_MIGRATION;
      if (!needEnable && !needHarness && !needBudget && !needMemory) return undefined;
      const raw = config?.specialAgents;
      const sec: any = raw && typeof raw === 'object' ? raw : specialAgentsFrom(undefined); // 段缺失 → legacy 文件或默认值
      const historian = { ...sec.historian, ...(needEnable ? { enabled: true } : {}), ...(needHarness ? { harnessCandidates: true } : {}) };
      // ④ 在 ① ② 之后算:同一次启动里刚被 ① 打开的史官算「开着」
      const derived = normalizeConfig({ historian }).memory;
      const on = historian.enabled === true;
      // 撤掉的旧设置(辅助 / 分身模式、自定义判断提示词)留在文件里不再读,迁移时日志记一行(方案第五节)
      if (needMemory && typeof historian.mode === 'string' && historian.mode !== 'independent') retired.push(`mode=${historian.mode}`);
      if (needMemory && typeof historian.prompt === 'string' && historian.prompt.trim()) retired.push(`prompt(${historian.prompt.trim().length} chars)`);
      const memory = needMemory
        // 只认落盘的 memory 键(段缺失时 sec 是归一化出来的缺省,里面那份 memory 不是谁写的)
        ? { ...derived, fillIn: on, summary: on, autoTitle: on, titleFollows: false, ...(raw?.memory && typeof raw.memory === 'object' ? raw.memory : {}) }
        : sec.memory;
      return {
        ...(config || {}),
        specialAgents: {
          ...sec,
          historian,
          ...(memory !== undefined ? { memory } : {}),
          muse: {
            ...sec.muse,
            ...(raw===undefined && marker===undefined && !existsSync(specialAgentsConfigFile()) &&
              { heartbeatFirstRun:true }),
            ...(needEnable ? { enabled: true } : {}),
            ...(needBudget && Number(sec.muse?.maxTokensPerWindow) === LEGACY_MUSE_TOKEN_BUDGET ? { maxTokensPerWindow: SPECIAL_AGENTS_DEFAULTS.muse.maxTokensPerWindow } : {}),
          },
        },
        specialAgentMigrations: {
          ...(marker && typeof marker === 'object' ? marker : {}),
          ...(needEnable ? { enableByDefaultVersion: ENABLE_BY_DEFAULT_MIGRATION } : {}),
          ...(needHarness ? { harnessCandidatesVersion: HARNESS_CANDIDATES_MIGRATION } : {}),
          ...(needBudget ? { museBudgetVersion: MUSE_BUDGET_MIGRATION } : {}),
          ...(needMemory ? { memoryUpkeepVersion: MEMORY_UPKEEP_MIGRATION } : {}),
        },
      };
    });
  } catch (e) {
    console.warn(`[specialAgents] 默认开启迁移未执行，下次启动重试：${(e as Error)?.message || e}`);
    retired = [];
  }
  if (retired.length) console.log(`[specialAgents] historian retired (12-04): ${retired.join(', ')} kept in config.json but no longer used`);
  return loadSpecialAgentsConfig();
}

/**
 * 后台 agent（Historian/Muse）模型解析,也就是产品里说的「辅助模型 · LLM」槽:
 * 用户显式配置 > 本地 `~/.tangu/config.json` 的 `models.background`(桌面设置/引导写) >
 * admin 的 app 级「辅助模型」槽 > app 级对话默认 > profile 静态默认。
 * 用户没手动选模型时跟随云端(admin 改了下次解析即生效);选过即脱离跟随。
 * 选过的托管模型若已被 admin 停用,顺次回落到下一档,不再原样返回 —— 否则 Historian / 项目记忆 / Muse
 * 每轮都吃上游「Model 'x' is disabled」静默失败(2026-10-25 用户反馈)。直连模型不受云端约束,也不等云端;
 * 拉不到目录(断网 / 未登录)时一律放行,宁可沿用旧选择也不误判。
 * 60s 缓存(Historian 每轮触发,避免连环拉模型列表)。
 */
type BgSlots = { at: number; bg: string; def: string; enabled: Set<string> | null };
// 多账号模式按账号分桶(各账号用自己的模型票拉,一个账号拉失败不能让别人跟着读空),且只缓存拉成功的;单人模式一个桶,照旧
const bgSlotCache = new Map<string, BgSlots>();
const staleWarned = new Set<string>();
async function backgroundCatalog(): Promise<BgSlots> {
  const now = Date.now();
  const key = isMultiAccount() ? currentAccountId() : '';
  const hit = key === undefined ? undefined : bgSlotCache.get(key);
  if (hit && now - hit.at <= 60_000) return hit;
  const m = deps().brain.models;
  let bg = '';
  let def = '';
  let enabled: Set<string> | null = null;
  let failed = false;
  await Promise.all([
    (async () => {
      try {
        const r = await m?.listModelsForProject?.(deps().profile.appId);
        bg = String(r?.backgroundModelId || '');
        def = String(r?.defaultModelId || '');
      } catch { failed = true; /* 云端不可达 → 落 profile 静态默认 */ }
    })(),
    (async () => {
      // 停用判定按全局 enabled 列表,不按 profile.appId 的应用目录:云端 worker 的 appId 是基线应用,按它筛会误伤
      // 别的应用的合法选择。id 与上游名(apiModelId)都算 —— 云端解析模型时两种都认。
      try {
        const all = await m?.listGlobalModels?.();
        if (all?.length) enabled = new Set(all.flatMap((x: any) => [x?.id, x?.apiModelId]).filter(Boolean).map(String));
      } catch { failed = true; /* 同上:拉不到 → 不判 */ }
    })(),
  ]);
  const fresh: BgSlots = { at: now, bg, def, enabled };
  if (key !== undefined && !(failed && isMultiAccount())) {
    if (bgSlotCache.size >= 500) for (const [k, v] of bgSlotCache) if (now - v.at > 60_000) bgSlotCache.delete(k);
    bgSlotCache.set(key, fresh);
  }
  return fresh;
}

export async function resolveBackgroundModelId(explicit: string): Promise<string> {
  // 后台下发了「用云端后台模型」:本机选的两格都不看,云端也没有就没有,不回落到 profile 默认
  const managed = explicit === CLOUD_BACKGROUND_MODEL;
  const local = managed ? '' : String((getRawSection('models') as any)?.background || '').trim();
  const picks = [() => (managed ? '' : explicit), () => local, async () => (await backgroundCatalog()).bg, async () => (await backgroundCatalog()).def];
  for (const pick of picks) {
    const id = await pick();
    if (!id) continue;
    // 同名直连会抢在托管模型前面；受控时宁可不跑，也不用到用户自己的密钥上
    if (deps().brain.models?.hasDirectModel?.(id)) return managed ? '' : id;
    const { enabled } = await backgroundCatalog();
    if (!enabled || enabled.has(id)) return id;
    if (!staleWarned.has(id)) {
      staleWarned.add(id);
      console.warn(`[specialAgents] 后台模型 ${id} 已被停用或下架,回落下一档`);
    }
  }
  return managed ? '' : deps().profile.defaultModelId || '';
}

export function __resetBackgroundSlotCacheForTests(): void {
  bgSlotCache.clear();
  staleWarned.clear();
}

/** 当前设备本地时是否在运行时段内（activeHours=null → 恒 true；支持跨夜）。 */
export function isWithinActiveHours(cfg: MuseConfig, hour: number): boolean {
  const ah = cfg.activeHours;
  if (!ah) return true;
  if (ah.start === ah.end) return true; // 视为全天
  if (ah.start < ah.end) return hour >= ah.start && hour < ah.end;
  return hour >= ah.start || hour < ah.end; // 跨夜，如 22→6
}

/**
 * 注入给 Muse 的「既有 TODO」提示：让它看到自己之前提过（pending → 别重复）与被用户处理/驳回
 * （done/dismissed → 别再提同类）的标题，从而去重并从驳回中学习。纯函数（便于单测）。空清单 → 空串。
 */
export function buildTodoDedupHint(rows: Array<{ title?: string; status?: string }>): string {
  const norm = (s: any): string => String(s || '').trim();
  const pending = rows.filter((r) => r.status === 'pending').map((r) => norm(r.title)).filter(Boolean);
  const closed = rows.filter((r) => r.status === 'done' || r.status === 'dismissed').map((r) => norm(r.title)).filter(Boolean);
  if (!pending.length && !closed.length) return '';
  const parts: string[] = [];
  if (pending.length) parts.push(`Already on the list (do not resubmit): ${pending.slice(0, 15).join('; ')}`);
  if (closed.length) parts.push(`Previously handled/dismissed by the user (do not propose similar again): ${closed.slice(0, 15).join('; ')}`);
  return `\n\n[TODOs you have already proposed]\n${parts.join('\n')}`;
}
