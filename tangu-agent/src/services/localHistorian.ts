/**
 * 本地会话整理与记忆补记 —— 原「史官(Historian)」,12-04 方案 B 退场后的样子
 * (docs/ToBeImproved/记忆体系与后台整理方案_2026-12-04,第五节「每件活的去处」)。
 *
 * 一应一和 = 1 轮(= 1 个 done run)。三件活各管各的:
 *   - **起标题**(onUserRunStart,run 起点):标题还是占位时起一次(缺省第一轮),只看用户发的话(这几轮 run 的输入,
 *     不读 Agent 的回复),同一次选图标。第一句太短 / 只有附件就等下一句,最多等到第 3 句;失败下一轮重试。留在 AI 额度
 *     (继承对话 run 的 `desktop/…` 标签)。
 *   - **补记**(onUserRunDone,run 收尾):主模型几轮没记,卜算子补一次 —— 上一次补记或上一次成功的 remember 增 / 改 / 删之后
 *     完成了 memory.everyRounds 轮就到点(第 1 轮也看;游标见 memoryFillIn.ts);纠正 / 喊停的信号轮马上看(冷却沿用,这一轮
 *     主模型自己记了就不看)。产出长期记忆候选(→ raw 层 → Dream)、项目约定、工作方法提名。
 *   - **摘要**(同在收尾):按总轮数自己的节奏(isRoundDue),不受补记从头数影响;「随对话更新标题」开着时顺带改标题。
 *   补记与摘要同一轮到点合成一次调用。两者的模型调用都打 `muse/<版本>`(backgroundClientTag)进后台额度,用卜算子那一格模型,
 *   不算进卜算子的 5 小时 token 预算(那只数 kind='muse' 会话的 run);卜算子总开关关着照跑(12-04 用户定),由 memory 段自己的开关管。
 *   后台模型的额度用完时,这三件都改用对话的模型再试一次,计入那个模型的额度(memoryQuotaFallback.ts);整理不换,等额度恢复。
 *
 * 撤掉的(老配置里的值留着不用):判官写当天日志(主模型 log_event 自己写)、辅助模式、分身判官模式、自定义判断提示词。
 * 照旧不补记:远程设备发起的那一轮(及被远端驱动过的会话)、调过电脑历史的会话(隔离)、分身(Stand-in)。
 * 活动写 special_agent_log(agent 仍记 'historian',活动流按它读);隐藏的整理会话见 historianSession.ts。
 * 本地特性:仅 host-exec profile 形态启用;云端按轮那一半在 historian.ts。
 */
import { sessionMaybePluginMode } from './pluginModes.js';
import { isStandInSlug } from '../agents/standIn.js';
import { v4 as uuidv4 } from 'uuid';
import { completeHistorianTask } from './historianSession.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { messageTimeOrder, query } from '../core/db.js';
import { DM_TOPICS_FIELD, applyDmTopics, dmTopicInput, isAgentDmConfig } from './dmTopics.js';
import { deps } from '../seams/runtime.js';
import { claudeThinkingHeadroom } from '../llm/openaiCompat.js';
import type { ChatMessage, ThinkingLevel } from '../core/types.js';
import { loadSpecialAgentsConfig, memoryUpkeepModelId, memoryUse, type MemoryUpkeepConfig } from './specialAgentsConfig.js';
import { enterRunContext, currentAgentSlug, currentRunClientTag, runWithClientTag } from '../seams/runContext.js';
import { getAgent, resolveMemorySlug, isValidSlug, agentNotesOff } from '../agents/agentRegistry.js';
import { DEFAULT_AGENT_SLUG } from '../core/tanguHome.js';
import { redactSecrets } from '../core/redact.js';
import { backgroundClientTag } from '../core/version.js';
import { byRunOrder, conversationRoute, fillInCursor, fillInDue, fillInDetail, FILLIN_ACTION, RUN_FIRST_EVENT_SQL } from './memoryFillIn.js';
import { offScript } from '../core/scriptCheck.js';
import { appendHarnessCandidates, adoptHarnessNomination, autoAdoptable, noteAutoAdoptable, candidateNeedsUser } from '../agents/harnessStore.js';
import { scheduleAgentFilesSync } from './agentFileSync.js';
import { appendCandidates as appendRawCandidates, readCandidates as readRaw } from './memoryCandidates.js';
import { getMemoryDream, startMemoryDream } from './memoryDream.js';
import { normalizeMemoryFact } from './memoryRepository.js';
import { sessionCalledTool } from './sessionSearchSql.js';
import { addProjectFact, peekProjectMemory, pendingProjectFacts, projectDetailEntries, projectKnownForJudge, projectLayers, queueProjectFact, resolveProjectMemory } from './projectMemory.js';
import { afterProjectWrite } from './projectMemoryCompact.js';
import { COMPUTER_HISTORY_TOOL } from './computerHistory.js';
import { HISTORIAN_EMOJI_FIELD } from '../core/sessionEmoji.js';
import { applyHistorianEmoji } from './sessionEmoji.js';
import { sessionRemoteTainted } from './remoteTaint.js';
import { judgeTriggerBlock } from './judgeSignals.js';
import { resetMemoryQuotaFallback, withQuotaFallback } from './memoryQuotaFallback.js';
import { deviceTagContext, hasLocalPath } from './deviceTagContext.js';
import { tagOf, withTag } from '../contracts/deviceTags.js';
import { agentRoleOf, ledger } from './telemetryLedger.js';
export { parseRawLines } from './memoryCandidates.js';
const historianSignal = new AsyncLocalStorage<AbortSignal>();

const MAX_TRANSCRIPT_CHARS = 8000;
const MIN_NEW_CHARS = 120; // 自上次维护以来的新对话字符数地板;不足视为琐碎轮,跳过(补记不落标记,下一轮再看)
/** 补记 / 摘要的模型调用标签:卜算子的 muse/ 族,服务端据此(加上「云端缺省后台模型」)分进后台额度。server 不用改。 */
const museTag = (): string => backgroundClientTag('muse');

// Historian collects source-linked candidates. Per-Agent Dream (on by default since 09-19, opt-out per Agent) is
// versioned and bounded; no background whole-document rewrite is allowed here.
const RAW_CONSOLIDATE_MIN = 5;
const RAW_MAX_AGE_DAYS = 7;
const RAW_MAX_PER_ROUND = 5;
const HARNESS_RAW_MAX_PER_ROUND = 3;
const PROJECT_FACTS_MAX_PER_ROUND = 3;
/** 判官的项目候选里收哪几类(11-03);progress / content 和没标类别的不写进项目记忆。 */
const PROJECT_FACT_KINDS = new Set(['command', 'location', 'convention', 'landmine', 'request']);
// 会话级互斥(Codex 评审 08-03 Critical):onUserRunDone 是 fire-and-forget,下一 run 的 done 可能在上一轮补记 / 摘要
// 还在飞时到来——everyRounds=1 时必然。并发双跑会重复追加候选、竞态覆盖摘要。锁忙 = 直接跳过本轮(补记不落标记,下一轮自然补)。
const historianBusySessions = new Set<string>();
export const isHistorianBusy = (sessionId: string): boolean => historianBusySessions.has(sessionId);
// 信号轮(E2,services/judgeSignals.ts):不到点也补记一次。同一会话两次**加评**之间至少隔这么久 —— 纠正的词面判定会误报,
// 爱说「不对」的用户不该每句话都烧一次后台调用。到点轮不受它限制(那本来就要看,只是多带一段说明)。
export const SIGNAL_REVIEW_COOLDOWN_MS = 10 * 60_000;
const lastSignalReview = new Map<string, number>();
/** 测试用:还在冷却表里的会话数。 */
export const signalCooldownCount = (): number => lastSignalReview.size;

/** 测试用:清空会话互斥 / 信号冷却(模块级,跨用例会串)。 */
export function resetHistorianConsolidationState(): void {
  historianBusySessions.clear();
  lastSignalReview.clear();
  resetMemoryQuotaFallback();
}

/** 标题的语言与长度口径(起标题与「随对话更新标题」共用)。 */
const TITLE_LANGUAGE_RULE =
  'write it in the language the conversation itself is written in — match the user\'s own messages, not the language of these instructions or the speaker labels, and never translate; ' +
  'at most 16 characters for Chinese, Japanese or Korean, otherwise at most 5 words';

/** 补记 / 摘要这次调用的基调。原来的自定义判断提示词(historian.prompt)撤掉了:老配置里的值留在文件里,不再读。 */
const UPKEEP_PROMPT =
  'You work in the background on one conversation: you keep its session summary current, and you fill in long-term memory the assistant did not record itself. ' +
  'Long-term memory is **long-term stable** facts/preferences/goals about the user themselves and durable lessons about how to work with them — useful across sessions, never a running log of what happened or where a task stands. ' +
  'Be very restrained: leave it empty for most conversations. Always judge based on the actual content; when in doubt, leave it out — never fabricate, never restate the obvious.';

/** 结构化判断 JSON 的字段规格 + 示例。到点的才要;当天日志字段 12-04 撤掉(主模型 log_event 自己写)。 */
function judgeFieldSpecs(wantTitle: boolean, wantMemory: boolean, wantSummary: boolean, wantHarness: boolean, wantProject = false): { fields: string[]; example: string } {
  const fields: string[] = [];
  // 10-20:原来写「in the user's language」+ 中文说话人标签 → 英文对话被起成中文标题、中文摘要(判官输入全英文时模型仍会按自己的先验当用户是中文用户)。
  // 所以凡是写给人看的字段一律「对话本身的语言」,不留「用户的语言」;标题长度按文字分档。
  if (wantTitle) fields.push(`"title": a short phrase summarizing this conversation's topic, used as the session title (always provide it); ${TITLE_LANGUAGE_RULE}`);
  if (wantSummary) {
    fields.push(
      '"summary": an updated summary of this session, 1-3 sentences in the language the conversation itself is written in (match the user\'s own messages; never translate), written for a human skimming their session list: ' +
      'what it is about, key decisions/outcomes, current state. If a [Previous summary] is provided, revise it to cover the new content ' +
      '(keep still-true parts, drop obsolete ones); give "" if it still fits as-is.',
    );
  }
  if (wantMemory) {
    fields.push(
      '"memory_candidates": an array of NEW long-term memory candidates observed in this conversation (usually empty). ' +
      'Gate each entry: include it ONLY if a future conversation would plausibly go better because of it. Qualifying: stable user facts/preferences the user stated or enforced, ' +
      'corrections the user made to how the agent should work, high-leverage procedural knowledge (exact paths/commands/workflows proven to work), landmines to avoid. ' +
      // 10-04 live(realuse):「必须写上项目名」那句判官 3/3 没照做(写成「该仓库……」),这种候选经 Dream 会变成全局记忆。
      // 项目会话改成分两组交,由代码按组落到两级(只在这个项目成立的那组不进 agent 级 raw 层)。
      (wantProject
        ? 'This conversation happens inside a project: put here only what holds wherever the agent works; what holds only in this project goes in project_memory_candidates, never in both. '
        : 'A fact that holds only inside one project must name that project in the sentence. ') +
      // 10-04 live(refine):agent 自己总结的做法被判官改写成「用户希望……」记进了记忆候选。谁提出的就是谁的。
      'What the agent itself proposed or committed to is not a user preference: never rephrase it as "the user wants…"' + (wantHarness ? ' (a method the agent formulated belongs in harness_candidates). ' : '. ') +
      // 10-13 分层:「只对这段对话有效的指示」单独点名 —— 原来只有 one-off requests 一句时,判官 08–09 月 4 次把「后续基于这份字幕回答」提成候选
      // (用户说的是「后续」,读起来不像一次性的请求)。现在时那句是记忆那一层的定义:候选会在以后任何一天被读到。
      'Never include: what happened or where a task stands (that is the daily log, which the assistant keeps itself), instructions that hold for this conversation only (answer from this transcript, use this file), one-off requests, or restated common knowledge. ' +
      'One short self-contained present-tense sentence per entry, in the language the conversation itself is written in; replace any token/key/password with [REDACTED]. ' +
      'At most 5 entries — pick the highest-value ones. When in doubt, leave it out — an empty array is the normal outcome.',
    );
    if (wantProject) {
      fields.push(
        // 11-03:笔记库那类项目里,判官把「讲到哪了」和讲义内容记成了项目记忆 —— 光说「别记进度」(上面的负面清单)没拦住。
        // 改成每条必须先标类别,只收前五类;进度、内容和没标类别的都不写(见下面 PROJECT_FACT_KINDS)。
        '"project_memory_candidates": an array (usually empty) of NEW facts that hold only inside this project, each an object {"kind": K, "fact": "one sentence"}. ' +
        'K is one of: "command" (a command or workflow proven to work here), "location" (the path of a file, folder or tool of this project), "convention" (how things are done here), ' +
        '"landmine" (a trap found here), "request" (what the user wants agents to do or avoid in this project), ' +
        '"progress" (where a task, lesson, reading or document stands or stopped, what was done or covered, where to continue), ' +
        '"content" (subject matter itself: what a paper, lecture, note or file says, or which chapter, section or page of a source it corresponds to). ' +
        'Test each entry: would an agent starting an unrelated task in this project next month need it? A fact about one document, lesson or session is "progress" or "content", never "location". ' +
        'Label every entry honestly: only the first five kinds are saved; "progress" and "content" entries are dropped, which is the expected outcome for them. ' +
        'Same gate and same form for "fact" as memory_candidates; at most 3 entries. ' +
        'Skip whatever a [Project memory] block below already says. ' +
        'An entry is saved for every agent working in this project without anyone reviewing it, so include only what this conversation clearly established.',
      );
    }
  }
  if (wantHarness) {
    // 反模式清单抄 hermes skill-review 的负面门(环境失败/负面断言/一次性叙事会硬化成日后反噬的拒绝理由)。
    fields.push(
      '"harness_candidates": an array of NEW working-method lessons for the agent\'s own evolution record (usually empty). ' +
      'Qualifying: a durable, transferable lesson the agent worked out by itself about HOW it should work — a technique or delegation pattern that proved itself, ' +
      'a procedural landmine and the way around it, a working rule the agent itself formulated or committed to in this conversation (not one the user dictated). ' +
      'Never include: environment/setup hiccups, transient errors, negative claims like "tool X is broken" (they harden into refusals that bite the agent later), ' +
      'one-off task narratives, anything the user told, corrected or required of the agent, or facts about the user or a project (those belong in memory_candidates). ' +
      // 10-04:提名过得了形状闸就直接写进工作笔记(用户裁决「可以做自动采纳」)—— 所以要 title / lesson / evidence 三样,而不是一句话。
      'Each entry is an object {"title": a short name of at most 60 characters, "lesson": one self-contained sentence saying what to do, "evidence": one short sentence saying what happened in this conversation that shows it}, all in English. ' +
      'An entry may be written straight into the evolution record without anyone reviewing it, so include only what clearly helped here. At most 3 entries; an empty array is the normal outcome.',
    );
  }
  const parts = [
    wantTitle ? '"title":"Gradient visualization"' : '',
    wantSummary ? '"summary":"Debugging the gradient page; settled on SVG rendering, axis scaling still open."' : '',
    wantMemory ? '"memory_candidates":["Prefers concise, direct answers"]' : '',
    wantMemory && wantProject ? '"project_memory_candidates":[]' : '',
    wantHarness ? '"harness_candidates":[]' : '',
  ].filter(Boolean);
  return { fields, example: `{${parts.join(',')}}` };
}

/** 补记 / 摘要的结构化判断 system prompt:一次调用、输出 JSON,只含到点的字段。 */
function buildJudgeSystem(wantTitle: boolean, wantMemory: boolean, wantSummary: boolean, wantHarness: boolean, wantProject = false, trigger = '', wantTopics = false): string {
  const spec = judgeFieldSpecs(wantTitle, wantMemory, wantSummary, wantHarness, wantProject);
  // 私聊自动话题(services/dmTopics.ts):只在私聊、且有未分的消息时加这个字段;例子里补一项,别的字段不变。
  const fields = wantTopics ? [...spec.fields, DM_TOPICS_FIELD] : spec.fields;
  const example = wantTopics ? spec.example.replace(/\}$/, `${spec.example === '{}' ? '' : ','}"topics":[{"n":1,"topic":"Expense report"}]}`) : spec.example;
  return [
    UPKEEP_PROMPT,
    '\nRead the conversation below and judge; output **a single JSON object** only, with the following fields:',
    '- ' + fields.join('\n- '),
    trigger,
    `Example: ${example}`,
    'Give an empty string (or empty array) for fields that need no update. Output JSON only — no code fences, no extra text.',
  ].filter(Boolean).join('\n');
}

export { redactSecrets }; // 实现已挪 core/redact.ts(harnessStore 共用,免拖依赖树);此处 re-export 保住旧引用面

/** Candidate collection stays cheap; Dream (default-on, per-Agent opt-out) is scheduled outside the run.
 *  自动整理要两道开关都开:「设置 › 记忆」的「每天整理一次」(dailyTidy,同时「让 Agent 记住你」开着)+ 各 Agent 自己的 Dream 开关。
 *  手动「立即整理」不走这里,照样能用。 */
async function maybeConsolidate(userId: string, slug: string | undefined, modelId: string, _sessionRef: string, mem: Pick<MemoryUpkeepConfig, 'remember' | 'dailyTidy'>, quotaOut = false): Promise<void> {
  historianSignal.getStore()?.throwIfAborted();
  if (!mem.remember || !mem.dailyTidy) return;
  const key = slug || currentAgentSlug() || DEFAULT_AGENT_SLUG;
  // 后台模型的额度用完了:整理不改用对话的模型,候选留着等恢复。这个 Agent 给整理单独选了模型的不受影响。
  if (quotaOut && !getMemoryDream(key).config.modelId) return;
  const raw = readRaw(key);
  if (!raw.length) return;
  const oldest = Math.min(...raw.map((r) => Date.parse(`${r.date}T00:00:00Z`)).filter(Number.isFinite));
  if (raw.length < RAW_CONSOLIDATE_MIN && Date.now() - oldest <= RAW_MAX_AGE_DAYS * 86_400_000) return;
  startMemoryDream(userId, key, { automatic: true, modelId });
}

/** 从模型输出里提取首个 JSON 对象(容忍代码围栏 / 前后噪声)。失败 → null。 */
export function parseJudgement(raw: string): { title?: string; summary?: string; log?: string; memory?: string; emoji?: string } | null {
  let s = String(raw || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
  const i = s.indexOf('{');
  const j = s.lastIndexOf('}');
  if (i >= 0 && j > i) s = s.slice(i, j + 1);
  // 数学 / 物理对话里模型会把 LaTeX 原样写进 JSON 串(`\(Y_{lm}\)`),裸 `\(` 是非法转义,整份判断连标题一起丢
  // (2026-10-24 用户反馈「Historian 跑了但标题没变」)。第二次把非法转义的反斜杠补成 `\\` 再解。
  // ponytail: \theta / \nu / \frac 这类恰好以合法转义字母开头的会被吞成控制字符 —— 文字略脏,但判断不再整份作废。
  // 合法转义成对吃掉(`\\alpha` 的第二个反斜杠不能再补),只补落单的那个。
  const repaired = s.replace(/\\(["\\/bfnrt]|u[0-9a-fA-F]{4})?/g, (m, ok) => (ok ? m : '\\\\'));
  for (const text of [s, repaired]) {
    try {
      const o = JSON.parse(text);
      return o && typeof o === 'object' ? o : null;
    } catch { /* 下一种 */ }
  }
  return null;
}

/** 纯判定:第 roundN 轮是否到点(首轮可强制 + 每 every 轮)。roundN<1 不触发。摘要按它数;云端 historian.ts 也用。 */
export function isRoundDue(roundN: number, every: number, firstRoundTrigger: boolean): boolean {
  if (roundN < 1) return false;
  if (roundN === 1 && firstRoundTrigger) return true;
  return every > 0 && roundN % every === 0;
}

/** 本会话上次写摘要的时刻(没有 = 还没维护过)。游标口径见下面 enoughNewSince 里的注释。 */
async function lastMaintenanceAt(sessionId: string): Promise<unknown> {
  const last = await query<any[]>(
      // 游标只认摘要那一路写下的活动(旧版本还有日志 / 辅助讨论,留着认老行):
      //   · 标题和图标在 run 起点写(onUserRunStart;图标 12-04 起跟标题同一次),落在本轮用户消息之后:算它们做游标,
      //     done 时只剩助手回复可数,长问题配短回复会把第一份摘要整轮跳掉;
      //   · 补记标记和各类候选不算:信号加评(不到点)只做补记,算进来的话它刚写完,下一个摘要到点轮
      //     就会被判成「无实质新增」,而摘要在加评那轮根本没做(Codex 评审 10-05)。只漏不拦:游标偏旧 = 多评一次。
      `SELECT created_at FROM special_agent_log WHERE session_ref = ? AND agent = 'historian'
         AND action IN ('summary_updated', 'log_appended', 'assist_discussion')
       ORDER BY created_at DESC LIMIT 1`,
    [sessionId],
  );
  return last[0]?.created_at;
}

/** 本会话上次补记跑完的时刻(补记自己的地板)。 */
async function lastFillInAt(sessionId: string): Promise<unknown> {
  const last = await query<any[]>(
    `SELECT created_at FROM special_agent_log WHERE session_ref = ? AND agent = 'historian' AND action = ? ORDER BY created_at DESC LIMIT 1`,
    [sessionId, FILLIN_ACTION],
  );
  return last[0]?.created_at;
}

/**
 * 自 since 以来新对话内容是否够「实质」。since 空 = 还没做过 → 放行。两列均为 SQL TIMESTAMP(同域可比,方言安全)。查询失败 → 放行。
 */
async function enoughNewSince(sessionId: string, since: unknown): Promise<boolean> {
  try {
    if (!since) return true;
    const rows = await query<any[]>(
      `SELECT content FROM chat_messages WHERE session_id = ? AND created_at > ? AND role IN ('user', 'model', 'assistant')`,
      [sessionId, since],
    );
    const chars = (rows || []).reduce((s, r) => s + String(r.content || '').trim().length, 0);
    return chars >= MIN_NEW_CHARS;
  } catch {
    return true;
  }
}

// 同一毫秒落库的几行按落库先后排(#762 同类):中止那轮的半截回答与打断标记多半同毫秒,只按 timestamp 取会让判官读到
// 「先打断、后回答」。anchorMessageId 取成同毫秒里哪一条都不影响 Dream 回放(它按锚点 timestamp <= 取窗),换口径只为一致。
export async function recentTranscript(sessionId: string, limit = 30, excludeId = ''): Promise<{ text: string; userText: string; anchorMessageId?: string }> {
  const rows = await query<any[]>(
    `SELECT id, role, content FROM chat_messages WHERE session_id = ? AND id <> ? ORDER BY ${messageTimeOrder('DESC')} LIMIT ?`,
    [sessionId, excludeId, limit],
  );
  const anchorMessageId = rows[0]?.id ? String(rows[0].id) : undefined;
  rows.reverse();
  const lines: string[] = [];
  const said: string[] = []; // 用户自己的话:核对产出语言的参照(scriptCheck)
  for (const m of rows) {
    const role = m.role === 'model' ? 'assistant' : m.role;
    if (role !== 'user' && role !== 'assistant') continue;
    const content = String(m.content || '').trim();
    if (content) lines.push(`${role === 'user' ? 'User' : 'Assistant'}: ${content}`); // 标签别用中文:模型会拿它当「用户的语言」
    if (content && role === 'user') said.push(content);
  }
  let s = lines.join('\n');
  if (s.length > MAX_TRANSCRIPT_CHARS) s = s.slice(-MAX_TRANSCRIPT_CHARS);
  return { text: s, userText: said.join('\n').slice(-MAX_TRANSCRIPT_CHARS), anchorMessageId };
}

/**
 * 给人看的产出(标题 / 摘要)写成了用户没用过的文字 → 照用户原话的语言改写一次;改完还不对返回 '',调用方这次不写。绝不抛。
 * 为什么要在代码里核:见 core/scriptCheck.ts(模型的先验压过提示词,10-20 台架实测)。
 * client:摘要那一路给 muse/(后台额度);起标题不给,继承对话 run 的标签(AI 额度)。
 */
async function inConversationLanguage(userId: string, modelId: string, text: string, userText: string, client?: string): Promise<string> {
  if (!text || !offScript(text, userText)) return text;
  try {
    const outer = historianSignal.getStore();
    const signal = outer ? AbortSignal.any([outer, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000);
    const { model, apiKey, baseUrl, apiModelId } = await deps().brain.llm.resolveModelAndKey(modelId);
    const payload = await deps().brain.llm.buildProviderPayload({
      model, apiModelId,
      messages: [
        { role: 'system', content: 'Rewrite the text so it is in the same language as the user\'s own words. Keep its meaning, length and form. Output the rewritten text only.' },
        { role: 'user', content: `[User's own words]\n${userText.slice(-400)}\n\n[Text]\n${text}` },
      ] as ChatMessage[],
      projectSource: '', usageSource: 'tangu', temperature: 0.2, maxTokens: 600 + claudeThinkingHeadroom({ model, apiModelId }), stream: true, signal,
      thinkingLevel: 'low', // 改写的小活,同起标题
      ...(client ? { client } : {}),
    } as any);
    const res = await deps().brain.llm.streamProviderCompletion({ apiKey, baseUrl, payload, provider: (model as any)?.provider, signal });
    await recordJudgeUsage(userId, modelId, model, res, client);
    const out = String(res?.content || '').trim();
    if (out && !offScript(out, userText)) { log(`产出不是对话的语言,已改写:「${text.slice(0, 40)}」→「${out.slice(0, 40)}」`); return out; }
    log(`产出不是对话的语言,改写后仍不对,这次不写:「${text.slice(0, 40)}」`);
  } catch (e: any) { log(`改写成对话的语言失败,这次不写: ${e?.message || e}`); }
  return '';
}

/** 模型调用统一记账(usage 归 tangu-historian)。client 给了就落第 12 位;不给 = 接缝按所在 run 继承。绝不抛。 */
async function recordJudgeUsage(userId: string, modelId: string, model: any, res: any, client?: string): Promise<void> {
  try {
    const cost = await deps().billing.calculateCost(modelId, res?.usage?.prompt_tokens || 0, res?.usage?.completion_tokens || 0);
    const u = await deps().brain.users.getUserById(userId);
    await (deps().billing.logApiUsage as any)(
      u?.username || userId, modelId, model.name, model.provider,
      res?.usage?.prompt_tokens || 0, res?.usage?.completion_tokens || 0, true, undefined, 'tangu-historian', cost,
      ...(client ? [undefined, client] : []),
    );
  } catch { /* 记账失败不阻断 */ }
}

/** agentLoop 主路径 run done 时的快照接缝。原给分身判官用(12-04 撤掉);输入建议(promptSuggestion)还在用这个形状。 */
export interface HistorianForkSeed {
  /** workingMessages 惰性快照(逐消息浅拷贝,含收尾正文)。 */
  getMessages: () => ChatMessage[];
  /** 本 run 的工具 schema:参与 provider 前缀缓存,分叉请求必须带同款,禁执行靠指令+结果侧丢弃。 */
  tools: unknown[];
  thinkingLevel?: string;
  /** 会话模型:分叉必须用它——换模型则前缀缓存不共享。 */
  modelId: string;
  /** 本 run 实际用的窗口(Ultra 不封顶):超窗护栏与主 loop 同一分母。缺省按模型现算(封顶 272k)。 */
  contextWindow?: number;
  /** 主循环构建请求时带的 agent 身份与正文详略。缓存路由键缺省按「agent + 模型」取(openaiCompat resolveCacheKey),
   *  分叉请求不带同一个 agentId 就落到另一个桶,前缀再一致也读不到主循环写下的缓存。 */
  agentId?: string;
  verbosity?: 'low' | 'medium' | 'high';
}

/** 补记 / 摘要的判断思考档。这次调用要逐条分拣(记忆候选 / 进化记录提名 / 项目级候选),其中一部分不经人看就写进长期内容;不给档位 = 关思考。
 *  10-06 真模型(GPT 6 Luna):关着和 low 档时,agent 自己总结的做法 6 次里一次都没被提名;medium 3 次都提了。 */
const JUDGE_THINKING: ThinkingLevel = 'medium';

/** 遥测:更新了会话的标题 / 摘要 / 图标(各自记一笔活动的那一刻)。 */
const JUDGE_ACTIVITY = { title_updated: 'titleUpdated', summary_updated: 'summaryUpdated', icon_updated: 'iconUpdated' } as const;
async function logActivity(userId: string, action: string, detail: string, sessionRef: string): Promise<void> {
  if (Object.hasOwn(JUDGE_ACTIVITY, action)) ledger.inc('daily_judge', JUDGE_ACTIVITY[action as keyof typeof JUDGE_ACTIVITY]);
  try {
    await query(
      `INSERT INTO special_agent_log (id, user_id, agent, action, detail, session_ref) VALUES (?, ?, 'historian', ?, ?, ?)`,
      [uuidv4(), userId, action, detail.slice(0, 1000), sessionRef],
    );
  } catch (e: any) {
    log(`写 special_agent_log 失败(${action}): ${e?.message || e}`);
  }
}

function log(msg: string): void {
  try { deps().host.log(`[historian] ${msg}`); } catch { console.log(`[historian] ${msg}`); }
}
/** 是否本地形态(host-exec profile)。云端 baseline 无 hostExec → 这一半整体 no-op(云端按轮那半在 historian.ts)。 */
function isLocal(): boolean {
  try { return !!deps().profile.capabilities.hostExec; } catch { return false; }
}

// ── 起标题(12-04):标题还是占位时起一次,只看用户发的话,同一次选图标 ─────────────────────────────
/** 最多等到第几句:第一句太短 / 只有附件就等下一句;失败下一轮重试也在这个上限里(短首句不会每轮在 AI 额度上重试)。 */
const TITLE_MAX_ROUND = 3;
/** 去掉空白后不到这么多字算「太短」(「hi」「?」「在吗」)。 */
const TITLE_MIN_CHARS = 4;
const TITLE_SYSTEM =
  `Write a title for a chat session from the user's own messages below: a short phrase capturing what the user wants; ${TITLE_LANGUAGE_RULE}. ` +
  'Only the user\'s words are shown, never the assistant\'s replies. Attachments appear by file name only. ' +
  'Output the title only: no quotes, no trailing punctuation, no explanation.';
const TITLE_SYSTEM_WITH_ICON =
  `Write a title for a chat session from the user's own messages below: a short phrase capturing what the user wants; ${TITLE_LANGUAGE_RULE}. ` +
  'Only the user\'s words are shown, never the assistant\'s replies. Attachments appear by file name only. ' +
  `Output a single JSON object with two fields — "title": the title, no quotes or trailing punctuation; ${HISTORIAN_EMOJI_FIELD} ` +
  'Output JSON only — no code fences, no extra text.';
const cleanTitle = (s: unknown): string => String(s || '').trim().replace(/^["'《「]+|["'》」]+$/g, '').slice(0, 60);
const squash = (s: unknown): string => String(s || '').replace(/\s+/g, ' ').trim();

/** 标题还是占位:空、New Chat,或是第一句的开头(前端发出第一句后写的「原话前 30 字」、建会话时的前 60 / 80 字)。 */
export function isPlaceholderTitle(title: unknown, firstUserText: string): boolean {
  const t = squash(title);
  if (!t || t === 'New Chat') return true;
  const first = squash(firstUserText);
  return !!first && first.startsWith(t);
}

/** 这个会话里用户发的话:各轮 run 的输入原话(不含 Agent 回复、不含 /branch 继承来的旧消息、不含插话)。
 *  机器写的那几种轮(子会话回报 / 会话消息 / 自动续跑 / 后台更新)不算。附件只取文件名。按开始的先后排。 */
export async function userTurns(sessionId: string): Promise<Array<{ text: string; files: string[] }>> {
  const rows = await query<any[]>(`SELECT r.id, r.input, r.created_at, ${RUN_FIRST_EVENT_SQL} FROM agent_runs r WHERE r.session_id = ?`, [sessionId]);
  rows.sort(byRunOrder);
  const out: Array<{ text: string; files: string[] }> = [];
  for (const r of rows) {
    let input: any = r.input;
    if (typeof input === 'string') { try { input = JSON.parse(input); } catch { input = null; } }
    if (!input || typeof input !== 'object') continue;
    if (input.childReport || input.fromSession || input.trigger === 'recovery' || input.backgroundUpdate) continue;
    const text = String(input.message || '').trim();
    const files = (Array.isArray(input.attachments) ? input.attachments : []).map((a: any) => String(a?.name || '').trim()).filter(Boolean).slice(0, 5);
    if (text || files.length) out.push({ text, files });
  }
  return out;
}

/**
 * run 起点钩子:用户消息一确定(模型尚未开口)就看要不要起标题。fire-and-forget,绝不抛。
 * 不占 historianBusySessions:占了锁收尾的补记 / 摘要会整轮自跳。onTitle = 标题落库后通知客户端刷新。
 * 计费:这一路继承对话 run 的客户端标签(AI 额度)—— 每个会话一次,后台额度用完也照样有标题。
 * 卜算子的模型是用户自己接的订阅、额度又用完时,改用这个对话的模型起。
 */
export function onUserRunStart(sessionId: string, userId: string, message: string, _userMessageId: string | undefined, onTitle: (title: string) => void, runId?: string): void {
  if (!isLocal()) return;
  void (async () => {
    const mem = loadSpecialAgentsConfig().memory;
    if (!mem.autoTitle) return;
    const s = (await query<any[]>(`SELECT kind, title, title_manual, emoji, emoji_manual FROM chat_sessions WHERE id = ? AND user_id = ? LIMIT 1`, [sessionId, userId]))[0];
    if (!s || (s.kind && s.kind !== 'user') || s.title_manual) return;
    // 起过就不再起(模型给的标题恰好等于占位也算起过)
    const done = await query<any[]>(`SELECT 1 AS one FROM special_agent_log WHERE session_ref = ? AND agent = 'historian' AND action = 'title_updated' LIMIT 1`, [sessionId]);
    if (done.length) return;
    const turns = await userTurns(sessionId);
    if (!turns.length && message.trim()) turns.push({ text: message.trim(), files: [] }); // 本轮的 run 行还没读到(极少)
    // 第几句按用户发的话数(含本轮),不按完成的 run 数:子会话回报 / 会话消息这些机器轮不占「最多等到第 3 句」的名额
    const round = Math.max(1, turns.length);
    if (round > TITLE_MAX_ROUND) return;
    const current = String(s.title || '');
    if (!isPlaceholderTitle(current, turns[0]?.text || message)) return;
    const used = turns.slice(0, TITLE_MAX_ROUND);
    const words = used.map((t) => t.text).join('\n');
    const hasFiles = used.some((t) => t.files.length);
    // 第一句太短 / 只有附件:先留占位,等下一句;到第 3 句还这样就用手上有的(附件只用文件名)
    if (words.replace(/\s+/g, '').length < TITLE_MIN_CHARS && round < TITLE_MAX_ROUND) { log(`第 ${round} 轮:用户的话太短或只有附件,标题等下一句`); return; }
    if (!words.trim() && !hasFiles) return;
    const modelId = await memoryUpkeepModelId();
    if (!modelId) return;
    const wantIcon = mem.autoEmoji && !s.emoji_manual && !String(s.emoji || '').trim();
    const said = used.map((t) => `User: ${t.text}${t.files.length ? `${t.text ? '\n' : ''}[Attachments: ${t.files.join(', ')}]` : ''}`).join('\n').slice(0, 1500);
    const signal = AbortSignal.timeout(30_000);
    const client = currentRunClientTag();
    const answered = await withQuotaFallback({ userId, modelId, client, log, chat: async () => {
      const chat = await conversationRoute(sessionId, runId);
      return chat && { modelId: chat.modelId, client }; // 标签就是这一轮自己的,只换模型
    } }, async (route) => {
      const { model, apiKey, baseUrl, apiModelId } = await deps().brain.llm.resolveModelAndKey(route.modelId);
      const payload = await deps().brain.llm.buildProviderPayload({
        model, apiModelId,
        messages: [
          { role: 'system', content: wantIcon ? TITLE_SYSTEM_WITH_ICON : TITLE_SYSTEM },
          { role: 'user', content: `[User's messages]\n${said}` },
        ] as ChatMessage[],
        projectSource: '', usageSource: 'tangu', temperature: 0.3, maxTokens: 600 + claudeThinkingHeadroom({ model, apiModelId }), stream: true, signal,
        thinkingLevel: 'low', // 抢首帧的小活:不给 = 关思考,给 low 也只是稍微想一下
      } as any);
      const res = await deps().brain.llm.streamProviderCompletion({ apiKey, baseUrl, payload, provider: (model as any)?.provider, signal });
      await recordJudgeUsage(userId, route.modelId, model, res);
      return res;
    });
    if (!answered) return; // 没有能用的模型:标题留着占位,下一轮再试
    const res = answered.value;
    const parsed = wantIcon ? parseJudgement(String(res?.content || '')) : null;
    // 有空格的文字按词数卡(提示词给 5 词,英文 5 词常过 40 字),没空格的(中日)照旧按 40 字;超了 = 模型在说话,这次不写,下一轮重试。
    // 像 JSON 的(给了 {} / 没给 title 字段)也算没起成:不然「{}」会当两个字的标题落库,还挡住之后的重试
    const unusable = (t: string) => t.length < 2 || (/\s/.test(t) ? t.split(/\s+/).length > 8 : t.length > 40) || t.toUpperCase() === 'NOTHING' || /^[{[]/.test(t);
    let title = cleanTitle(parsed ? (typeof parsed.title === 'string' ? parsed.title : '') : res?.content);
    if (unusable(title)) { log(`第 ${round} 轮起标题:模型没给出能用的标题,下一轮再试`); return; }
    const userText = used.map((t) => t.text).join('\n');
    if (title !== current) title = cleanTitle(await inConversationLanguage(userId, answered.route.modelId, title, userText || said));
    if (unusable(title)) return; // 改写没成 / 改写出来的不像标题 → 下一轮再试
    // CAS:用户这期间手改过标题就不覆盖,也不报「已更新」(query 无 affectedRows,靠 RETURNING 判命中)。
    // 起点是 New Chat 时,前端发出第一句后会写占位标题 = 原话前 30 字(tanguSlice renameSession,PATCH 再 trim),
    // 常落在这次模型调用途中 —— 那不算用户改名,照写(10-29)。
    const placeholder = !current || current === 'New Chat' ? message.slice(0, 30).trim() : current;
    const hit = await query<any[]>(`UPDATE chat_sessions SET title = ? WHERE id = ? AND COALESCE(title, '') IN (?, ?) AND title_manual = FALSE RETURNING id`, [title, sessionId, current, placeholder]);
    if (!hit.length) return;
    await logActivity(userId, 'title_updated', title, sessionId);
    log(`起标题(第 ${round} 轮,只看用户的话): ${title}`);
    onTitle(title);
    if (wantIcon && parsed?.emoji) {
      const emoji = await applyHistorianEmoji(sessionId, userId, parsed.emoji).catch(() => null);
      if (emoji) await logActivity(userId, 'icon_updated', emoji, sessionId);
    }
  })().catch((e: any) => log(`起标题失败,下一轮再试: ${e?.message || e}`));
}

/** 本轮是否来自远端:run 收尾时传入的标记(input.remote 或远端给本机 run 打的进程内污点),或会话本身由远端建 / 改过
 *  (agent_config.remoteOrigin)。不按会话「最新 done run」反查 —— 那会被下一轮的完成时间带偏(Codex 09-27)。 */
export function historianRoundRemote(sk: { agent_config?: unknown } | undefined, runRemote?: boolean): boolean {
  if (runRemote) return true;
  try {
    const c = typeof sk?.agent_config === 'string' ? JSON.parse(sk.agent_config) : sk?.agent_config;
    return !!(c && typeof c === 'object' && (c as any).remoteOrigin);
  } catch { return false; }
}

/**
 * run 完成钩子:补记 + 摘要。fire-and-forget(agentLoop void 调用),绝不抛。
 * 仅处理 kind='user' 的会话。memScopeSlug = 记忆域 slug(runLoop 已折叠 shareDefaultMemory),补记的候选与 run 内 remember 落同一文件夹。
 * @param runRemote 刚结束的这条 run 是否来自远端 —— 由 agentLoop 在 run **收尾时**算好传入(input.remote,或远端 steer / 询问 /
 *  截屏 / ui_ 回执给本机 run 打的进程内污点;那张表随 run 收尾清掉,这里异步起来时已经查不到)。
 * @param signals 这一轮攒下的复盘信号(services/judgeSignals.ts;给判官读的英文句子)。有信号时不到点也补记一次。
 *  可以是 Promise(决策闸还在问):锁照常立刻占,数完轮次才等它。
 */
export async function onUserRunDone(sessionId: string, userId: string, memScopeSlug?: string, runRemote = false, signals?: readonly string[] | Promise<readonly string[]>): Promise<void> {
  if (!isLocal()) return;
  // 会话级互斥:上一轮的补记 / 摘要还在飞 → 整轮跳过(补记不落标记,下一轮自然补)。加锁在首个 await 之前,并发 done 只有一个能进。
  if (historianBusySessions.has(sessionId)) { log(`会话 ${sessionId.slice(0, 8)} 上一轮维护尚在进行,跳过本轮`); return; }
  if (historianBusySessions.size >= 2) return; // bounded background work; never queue user turns
  if (await sessionMaybePluginMode(sessionId, (id) => deps().state.getAgentConfig(id))) return; // 插件模式的会话不出记忆候选:插件模式写记忆只走 remember,带来源、有上限
  await runHistorianSlot(sessionId, () => runMemoryUpkeep(sessionId, userId, memScopeSlug, { runRemote, signals }));
}

/** 私聊「新会话(先总结记忆)」用(方案 §5.3 ②):绕过到点与增量地板,立刻对该会话补记一次(+ 摘要),
 *  仍受 90s 预算、并发 2、会话级互斥与「Agent 没记时帮它补」开关约束;只往 .memory-raw.md 追加候选,绝不直写 MEMORY.md。
 *  返回 null = 没起来(非本地 / 该会话上一轮维护还在飞 / 并发已满 / 补记关着),否则是「本次结束(true=跑完,false=中途失败)」的 Promise。 */
export function forceHistorianForSession(sessionId: string, userId: string, memScopeSlug?: string): Promise<boolean> | null {
  if (!isLocal()) return null;
  try { if (!loadSpecialAgentsConfig().memory.fillIn || !memoryUse().remember) return null; } catch { return null; }
  if (historianBusySessions.has(sessionId) || historianBusySessions.size >= 2) return null;
  return runHistorianSlot(sessionId, () => runMemoryUpkeep(sessionId, userId, memScopeSlug, { force: true }));
}

/** 会话级互斥 + 90s 预算的执行槽(onUserRunDone 与 force 共用;add 在首个 await 之前,并发进入只有一个能占到)。
 *  整段跑在 muse/ 标签的作用域里:补记 / 摘要 / 它们拉起的压缩、改写、Dream、项目记忆整理都进后台额度,不继承对话的 desktop/。 */
async function runHistorianSlot(sessionId: string, fn: () => Promise<void>): Promise<boolean> {
  historianBusySessions.add(sessionId);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('Historian time budget exceeded')), 90_000);
  timer.unref?.();
  try {
    await runWithClientTag(museTag(), () => historianSignal.run(controller.signal, fn));
    return true;
  } catch (e: any) {
    log(`Historian skipped: ${e?.message || e}`);
    return false;
  } finally {
    clearTimeout(timer);
    historianBusySessions.delete(sessionId);
  }
}

async function runMemoryUpkeep(sessionId: string, userId: string, memScopeSlug?: string, opts?: { force?: boolean; runRemote?: boolean; signals?: readonly string[] | Promise<readonly string[]> }): Promise<void> {
  // 解析本 run 的记忆域:优先传入的 memScopeSlug;否则(外部引擎等未做激活的路径)从会话 agent_config.agentSlug
  // 兜底读——那存的是 active slug,须经 resolveMemorySlug 折叠 shareDefaultMemory 才与 run 内记忆读写同域。
  // 重注入自己的异步上下文 → deps().brain.memory(动态本地库)读写落到该 agent 的文件夹(fire-and-forget
  // 不保证继承原 run 的 ALS,故显式重设;客户端标签沿用 runHistorianSlot 的 muse/)。
  const owner = await query<any[]>(`SELECT kind FROM chat_sessions WHERE id = ? AND user_id = ? LIMIT 1`, [sessionId, userId]);
  if (!owner[0] || (owner[0].kind && owner[0].kind !== 'user')) return;
  let effectiveSlug = memScopeSlug;
  if (!effectiveSlug) {
    try {
      const r = await query<any[]>(`SELECT agent_config FROM chat_sessions WHERE id = ? LIMIT 1`, [sessionId]);
      const raw = r[0]?.agent_config;
      const cfg0 = raw ? (typeof raw === 'string' ? JSON.parse(raw) : raw) : null;
      if (cfg0?.agentSlug) {
        const def = await getAgent(String(cfg0.agentSlug)).catch(() => null);
        if (!def) return;
        effectiveSlug = resolveMemorySlug(def);
      }
    } catch { return; }
  }
  effectiveSlug ||= DEFAULT_AGENT_SLUG;
  if (!isValidSlug(effectiveSlug)) return;
  enterRunContext(userId, undefined, effectiveSlug);
  let mem: MemoryUpkeepConfig;
  // 「记住你」「每天整理」走 memoryUse(和 run 里同一个判据:config.json 读不出来按关)
  try { const use = memoryUse(); mem = { ...loadSpecialAgentsConfig().memory, remember: use.remember, dailyTidy: use.dailyTidy }; } catch { return; }
  if (!mem.fillIn && !mem.summary) {
    // 补记和摘要都关着 = 用户不要后台模型开销。Dream 默认开之后(09-19),这里不能再无条件拉起它。只处理收件箱里攒够 / 放久了的旧候选
    // (与开着时同一道阈值);只有显式记忆、没有候选的整理交给面板上的「立即整理」。远程一轮不触发自动整固。
    if (!opts?.runRemote) await maybeConsolidate(userId, effectiveSlug, '', sessionId, mem).catch(() => {});
    return;
  }

  try {
    const skRows = await query<any[]>(
      `SELECT kind, title, title_manual, summary, agent_config FROM chat_sessions WHERE id = ? LIMIT 1`,
      [sessionId],
    );
    const sk = skRows[0];
    if (!sk || (sk.kind && sk.kind !== 'user')) return;

    // 轮次全从库里现算(memoryFillIn.ts):总轮数给摘要,「没记的轮数」给补记。
    const cursor = await fillInCursor(sessionId);
    const roundN = cursor.rounds;
    if (roundN < 1) return;

    // 远程来源的一轮不写长期记忆(09-27 终审 P1 延伸):记忆会注入之后每一次会话(含本机 full-auto),远端 run 自己的
    // remember 已硬拒;补记(候选 → Dream)是同一条旁路。摘要照常(会话自有资产)。工作笔记候选同样不写(P1 · M1A,G7)。
    // 会话级污点一并算(P1 · M1A 复审 P1):手机接着聊桌面的会话、用户回到桌面再跑一轮本机 run —— 这一轮本身无污点,
    // 但补记读的最近 30 条里就有远端原话。会话里有过远程 run、远端建 / 改过项目路径或标题 → 此后每一轮都按远程处理。
    const roundRemote = historianRoundRemote(sk, opts?.runRemote);
    const remoteRound = roundRemote || (await sessionRemoteTainted(sessionId));
    // 两句日志分开写(desktop check:remotechain 按第一句的原文认「远程轮」)
    if (roundRemote) log(`第 ${roundN} 轮来自远端设备,本轮不写长期记忆`);
    else if (remoteRound) log(`第 ${roundN} 轮所在会话经远端驱动过(远程 run / 远端改过标题),本轮不写长期记忆`);
    // 电脑历史隔离:会话里调过 read_computer_history → 不做任何**自动**记忆提取。否则电脑历史经 .memory-raw.md → Dream → MEMORY.md
    // 注入此后每个 run(含微信 / Telegram 通道会话),关掉或清除电脑历史也带不走。按会话不按轮(与召回面同一判据、同一条 SQL)。
    // 查询失败按「调过」处理(默认拒)。用户在对话里明确让 agent remember 的走 remember 工具,不经这里。
    const chIsolated = await sessionCalledTool(sessionId, COMPUTER_HISTORY_TOOL).then(
      (hit) => { if (hit) log(`会话 ${sessionId.slice(0, 8)} 调过 ${COMPUTER_HISTORY_TOOL}:跳过自动记忆提取(只维护摘要)`); return hit; },
      (e: any) => { log(`会话 ${sessionId.slice(0, 8)} 的 ${COMPUTER_HISTORY_TOOL} 判定查询失败,按调过处理(跳过自动记忆提取): ${e?.message || e}`); return true; },
    );
    // 分身(Stand-in,11-09)不补记:它的记忆只由它自己在对话里写(12-04 方案「照旧不补记」)。
    const standIn = await isStandInSlug(effectiveSlug).catch(() => true);
    // 「让 Agent 记住你」关着:补记(含项目记忆 / 工作方法提名)整个不跑;摘要照常
    const fillBlocked = remoteRound || chIsolated || standIn || !mem.remember;

    // 摘要:按总轮数自己的节奏(第 1 轮也写),不受补记从头数影响。force(私聊 rotate)不看节奏。
    let summaryDue = mem.summary && (!!opts?.force || isRoundDue(roundN, mem.everyRounds, true));
    // 补记:按「没记的轮数」到点;信号轮(纠正 / 喊停)不到点也看一次 —— 冷却沿用,这一轮主模型自己记了就不看。
    let cadenceFill = mem.fillIn && !fillBlocked && (!!opts?.force || fillInDue(cursor, mem.everyRounds));
    const signals = ((await opts?.signals) ?? []).map((x) => String(x || '').trim()).filter(Boolean).slice(0, 4);
    // sinceRounds 0 = 最近这一轮已经被记过(主模型自己 remember,或同一轮的 done 重报、补记已经看过)
    const signalFill = mem.fillIn && !fillBlocked && !cadenceFill && signals.length > 0 && cursor.sinceRounds > 0 && !cursor.rememberedThisRound
      && Date.now() - (lastSignalReview.get(sessionId) ?? 0) >= SIGNAL_REVIEW_COOLDOWN_MS;
    if (mem.fillIn && !fillBlocked && cursor.sinceRounds === 0 && signals.length) log(`第 ${roundN} 轮主模型自己记过,不补记`);
    // 实质增量地板:自上次做过以来新增内容太少 → 这次不做(补记不落标记,攒够了下一轮再来)。带信号的一轮与 force 不看地板:纠正往往只有一句话。
    if (!opts?.force && !signals.length) {
      if (summaryDue && !(await enoughNewSince(sessionId, await lastMaintenanceAt(sessionId)))) { log(`第 ${roundN} 轮摘要到点但自上次维护无实质新增,跳过`); summaryDue = false; }
      if (cadenceFill && !(await enoughNewSince(sessionId, await lastFillInAt(sessionId)))) { log(`第 ${roundN} 轮补记到点但自上次补记无实质新增,跳过`); cadenceFill = false; }
    }
    const fillDue = cadenceFill || signalFill;
    if (!summaryDue && !fillDue) return;
    // 随对话更新标题(缺省关):写摘要时顺带改,这时会读回复;用户亲手改过的不动。
    const titleDue = summaryDue && mem.titleFollows && !sk.title_manual;
    const judgeHarness = fillDue && mem.harnessCandidates;

    const modelId = await memoryUpkeepModelId();
    if (!modelId) return;
    ledger.inc('daily_judge', 'rounds');
    ledger.inc('daily_judge', 'roundsIndependent');
    if (chIsolated) ledger.inc('daily_judge', 'isolationSkips');
    log(`第 ${roundN} 轮${fillDue ? `补记(没记的轮数 ${cursor.sinceRounds}${signalFill ? ',信号加评' : ''})` : ''}${fillDue && summaryDue ? ' + ' : ''}${summaryDue ? '摘要' : ''}(模型 ${modelId}${signals.length ? `;信号 ${signals.length} 条` : ''})`);

    const transcriptSnapshot = await recentTranscript(sessionId);
    historianSignal.getStore()?.throwIfAborted();
    const transcript = transcriptSnapshot.text;
    if (!transcript.trim()) { log('无可用对话内容,跳过'); return; }
    // 项目会话(归属只认会话存档的 project_path):补记把「只在这个项目成立」的候选单列一组,由代码写进项目记忆。
    // 看得到已有的那份,免得把前台刚 remember 过的同一件事换个说法再记一遍(项目记忆没有 Dream 去重)。
    const projectRef = fillDue && deps().profile.capabilities.hostExec ? await resolveProjectMemory(userId, sessionId) : null;
    // 挪进详情(含归档)的也算「已经记着」(11-09 分层),单独一格,不挤掉常驻那份
    const projectKnown = projectRef
      ? projectKnownForJudge(((await peekProjectMemory(projectRef).catch(() => null))?.entries ?? []).map((e) => e.content), pendingProjectFacts(projectRef),
        (() => { try { return projectDetailEntries(projectLayers(projectRef), true).map((d) => d.text); } catch { return []; } })())
      : '';

    const trigger = fillDue ? judgeTriggerBlock(signals, { memory: true, harness: judgeHarness, project: !!projectRef }) : '';
    if (signalFill) {
      // 过了冷却的条目已经没有用,顺手清掉(否则每个被加评过的会话各留一条到进程退出)
      const now = Date.now();
      for (const [sid, at] of lastSignalReview) if (now - at >= SIGNAL_REVIEW_COOLDOWN_MS) lastSignalReview.delete(sid);
      lastSignalReview.set(sessionId, now);
    }
    // 一次结构化判断:补记与摘要同一轮到点合成一次调用(都是 muse/,一次调用一个标签)。
    // 采集刻意不看现有记忆(与 Codex Phase 1 同构:采集盲写、去重归整固),省下每轮 ~20K 字输入。
    const prevSummary = String(sk.summary || '').trim().replace(/\s+/g, ' ').slice(0, 600);
    // 给模型一段用户原话当语言参照:抽象的「对话的语言」压不住它的先验(写错了还有 inConversationLanguage 兜)
    const langRef = transcriptSnapshot.userText && (summaryDue || titleDue) ? `\n\nLanguage reference — the user's own words: «${transcriptSnapshot.userText.slice(-200)}». Write the ${titleDue ? 'title and ' : ''}summary in exactly that language.` : '';
    // 私聊:顺手给还没分话题的消息归话题(不另起一轮模型)。读失败 = 这次不分,不影响补记 / 摘要。
    const dmTopics = isAgentDmConfig(sk.agent_config)
      ? await (async () => {
          const { directTopics } = await import('./childSessions.js');
          // 大活的标题读不到 = 不知道:这次不分,免得判官另起一个和大活重名的话题
          const kids = await directTopics(sessionId, userId);
          return dmTopicInput(sessionId, kids.map((k) => k.title));
        })().catch((e: any) => { log(`私聊话题输入读取失败,这次不分: ${e?.message || e}`); return null; })
      : null;
    const sys = buildJudgeSystem(titleDue, fillDue, summaryDue, judgeHarness, !!projectRef, trigger, !!dmTopics);
    if (fillDue) ledger.inc('daily_judge', signalFill ? 'fillInsSignal' : 'fillIns');
    // 换模型前把会中途变的几道闸再问一遍(手机接管、调了电脑历史、关掉「让 Agent 记住你」):收紧了就不换。查不出按收紧算。
    const stillFillable = async (): Promise<boolean> => {
      try { return memoryUse().remember && !(await sessionRemoteTainted(sessionId)) && !(await sessionCalledTool(sessionId, COMPUTER_HISTORY_TOOL)); } catch { return false; }
    };
    const answered = await withQuotaFallback(
      { userId, modelId, client: museTag(), log, chat: async () => (!fillDue || await stillFillable() ? conversationRoute(sessionId, cursor.lastDoneRunId) : null) },
      (route) => completeHistorianTask({ sessionId, userId, modelId: route.modelId, task: 'judge', instructions: `${sys}${prevSummary ? `\n\n[Previous summary]\n${prevSummary}` : ''}${projectKnown ? `\n\n[Project memory]\n${projectKnown}` : ''}${dmTopics ? `\n\n${dmTopics.block}` : ''}${langRef}`, transcript, maxTokens: dmTopics ? 2000 : 1600, thinkingLevel: JUDGE_THINKING, signal: historianSignal.getStore(), client: route.client }),
    );
    if (!answered) return; // 后台模型和对话的模型都没有额度:这次不补,不落标记
    // 判断和改写用的是这一条;整理(项目记忆 / Dream)仍用后台模型 modelId
    const { value: result, route } = answered;
    const asRoute = <T,>(fn: () => Promise<T>): Promise<T> => (route.switched ? runWithClientTag(route.client, fn) : fn());
    await asRoute(() => recordJudgeUsage(userId, route.modelId, result.model, result, route.client));
    const raw = result.content;
    historianSignal.getStore()?.throwIfAborted();
    const j = parseJudgement(raw);
    if (!j) { log(`判断输出无法解析为 JSON: "${raw.slice(0, 80)}"(补记不落标记,下一轮再来)`); return; }

    const title = cleanTitle(j.title);
    // 候选条目:数组为正道;旧格式/半服从模型给了 memory 字符串 → 按行拆成多条候选兜底
    // (整文是 bullet 列表;当一条塞进行式 raw 会丢首行之外的全部内容——Codex #5)。
    const rawCands: unknown[] = !fillDue ? [] : Array.isArray((j as any).memory_candidates)
      ? (j as any).memory_candidates
      : (typeof (j as any).memory === 'string' && (j as any).memory.trim()
          ? (j as any).memory.split('\n').map((s: string) => s.replace(/^[-*]\s*/, '').trim()).filter(Boolean)
          : []);
    const cleanCands = (list: unknown[], max: number): string[] => list
      .map((c) => redactSecrets(String(c ?? '').replace(/\s*[\r\n]+\s*/g, '; ').trim()).slice(0, 300))
      .filter((c) => c.length >= 4 && c.toUpperCase() !== 'NOTHING')
      .slice(0, max);
    // 项目那组只在项目会话里收(非项目会话里模型硬给也不认);同一句两组都交了 → 算项目级,不进 agent 级 raw 层(没收的那几条也算)。
    const projectRaw: unknown[] = projectRef && Array.isArray((j as any).project_memory_candidates) ? (j as any).project_memory_candidates : [];
    const factOf = (c: unknown): unknown => (c && typeof c === 'object' ? (c as any).fact : c);
    const projectAll = cleanCands(projectRaw.map(factOf), projectRaw.length); // 排除 agent 级时看全部,写入才封顶(Codex 评审 11-03)
    // 只收约定类;进度、内容、没标类别的(旧格式的裸字符串)都不写 —— 没标类别就没过这道闸,不能当约定收
    const projectFacts = cleanCands(projectRaw.filter((c) => !!c && typeof c === 'object' && PROJECT_FACT_KINDS.has(String((c as any).kind))).map(factOf), PROJECT_FACTS_MAX_PER_ROUND);
    const dropped = projectRaw.filter((c) => !(c && typeof c === 'object' && PROJECT_FACT_KINDS.has(String((c as any).kind))));
    if (dropped.length) log(`项目记忆候选没收 ${dropped.length} 条(进度 / 内容 / 没标类别):${dropped.map((c) => (c && typeof c === 'object' ? `${String((c as any).kind).slice(0, 20)}:` : 'bare:') + redactSecrets(String(factOf(c) ?? '')).slice(0, 60)).join(' | ')}`);
    const candidates = cleanCands(rawCands, RAW_MAX_PER_ROUND + projectAll.length)
      .filter((c) => !projectAll.some((f) => normalizeMemoryFact(f) === normalizeMemoryFact(c)))
      .slice(0, RAW_MAX_PER_ROUND);
    const okShort = (s: string) => !!s && s.toUpperCase() !== 'NOTHING' && s.length >= 2 && s.length <= 400;
    log(`判断: ${titleDue ? `title="${title}" ` : ''}${summaryDue ? `summary=${String((j as any).summary || '').trim() ? '有' : '无'} ` : ''}${fillDue ? `候选=${candidates.length} 条` : ''}`);

    if (titleDue && okShort(title) && title !== String(sk.title || '')) {
      const fixedTitle = cleanTitle(await asRoute(() => inConversationLanguage(userId, route.modelId, title, transcriptSnapshot.userText, route.client)));
      if (okShort(fixedTitle)) {
        historianSignal.getStore()?.throwIfAborted();
        // 跑的这几十秒里用户可能亲手改了标题:带上标记,没写成就不报「已更新」。
        const hit = await query<any[]>(`UPDATE chat_sessions SET title = ? WHERE id = ? AND title_manual = FALSE RETURNING id`, [fixedTitle, sessionId])
          .catch((e: any) => { log(`更新标题失败: ${e?.message || e}`); return []; });
        if (hit.length) {
          await logActivity(userId, 'title_updated', fixedTitle, sessionId);
          log(`已随对话更新标题: ${fixedTitle}`);
        }
      }
    }
    // 会话摘要(人读,chat_sessions.summary):空串=模型裁定旧摘要仍适用,不动。活动日志只在 UPDATE 真成功后写。
    let summaryText = String((j as any).summary || '').trim().replace(/\s+/g, ' ').slice(0, 500);
    if (summaryDue && summaryText.length >= 8) summaryText = (await asRoute(() => inConversationLanguage(userId, route.modelId, summaryText, transcriptSnapshot.userText, route.client))).replace(/\s+/g, ' ').slice(0, 500);
    if (summaryDue && summaryText.length >= 8 && summaryText.toUpperCase() !== 'NOTHING') {
      historianSignal.getStore()?.throwIfAborted();
      const ok = await query(`UPDATE chat_sessions SET summary = ? WHERE id = ?`, [summaryText, sessionId])
        .then(() => true)
        .catch((e: any) => { log(`更新摘要失败: ${e?.message || e}`); return false; });
      if (ok) {
        await logActivity(userId, 'summary_updated', summaryText, sessionId);
        log('已更新会话摘要');
      }
    }
    if (fillDue) await applyFillIn({ userId, sessionId, effectiveSlug, sk, candidates, projectRef, projectFacts, judgeHarness, j, anchorMessageId: transcriptSnapshot.anchorMessageId, modelId });
    // 补记跑完(哪怕一条没出)就落标记:「没记的轮数」从这一轮重新数。锁忙 / 地板 / 调用失败 / 解析失败都走不到这里;
    // 回答里根本没有候选字段(只回了摘要)= 补记这一半没答,也不落,下一轮再来。超了 90 秒预算的不落。
    const fillAnswered = Array.isArray((j as any).memory_candidates) || typeof (j as any).memory === 'string';
    if (fillDue && !fillAnswered) log(`第 ${roundN} 轮补记:回答里没有候选字段,不落标记,下一轮再来`);
    if (fillDue && fillAnswered && cursor.lastDoneRunId) {
      historianSignal.getStore()?.throwIfAborted();
      await logActivity(userId, FILLIN_ACTION, fillInDetail(cursor.lastDoneRunId, `${signalFill ? 'signal ' : ''}candidates=${candidates.length}`), sessionId);
    }

    // 私聊话题放在补记 / 摘要 / 标记都落完之后:它出什么错都不能挡前面那些(applyDmTopics 自己不抛,这里再兜一层)。
    if (dmTopics) {
      const n = await applyDmTopics(sessionId, dmTopics.ids, (j as any).topics, Date.now(), dmTopics.known).catch(() => 0);
      log(n ? `私聊话题:归了 ${n} 条消息` : '私聊话题:这次没有写(没有可用的回答,或都已分过)');
    }

    // 整固到期检查(每个做过事的轮跑一次;raw 空/未攒够即刻返回,开销一次文件读)。
    if (!remoteRound) await maybeConsolidate(userId, effectiveSlug, modelId, sessionId, mem, route.switched);
  } catch (e: any) {
    log(`onUserRunDone 异常: ${e?.message || e}`);
  }
}

/** 补记的落地:记忆候选进 raw 层、项目约定进项目记忆、工作方法提名进进化记录。落长期内容之前重查一次远端 / 电脑历史闸。 */
async function applyFillIn(p: {
  userId: string; sessionId: string; effectiveSlug: string; sk: any; candidates: string[];
  projectRef: Awaited<ReturnType<typeof resolveProjectMemory>> | null; projectFacts: string[]; judgeHarness: boolean; j: any;
  anchorMessageId?: string; modelId: string;
}): Promise<void> {
  const { userId, sessionId, effectiveSlug, sk, candidates, projectRef, projectFacts, judgeHarness, j } = p;
  // 上面的闸是读对话之前算的。读对话前的那一瞬、或这几秒里,会话可能已被远端驱动 / 调过电脑历史 —— 那段内容也许就在读到的对话里。
  // 落长期内容之前重查一次,只会更严(Codex 评审 10-04:过闸的提名会直接写进工作笔记 / 项目记忆,这个时序不能留)。
  const stillClean = !(await sessionRemoteTainted(sessionId)) && !(await sessionCalledTool(sessionId, COMPUTER_HISTORY_TOOL).catch(() => true));
  if (!stillClean) { log(`会话 ${sessionId.slice(0, 8)} 在补记读对话前后变成了远端驱动 / 电脑历史隔离,本轮不写记忆 / 工作笔记`); return; }
  // 带本机绝对路径的候选(11-06,按条标适用范围):不进所有设备共用的 Agent 记忆 —— 路径到了别的电脑上不成立。
  // 项目会话里转进项目记忆(和项目候选走下面同一道形状闸);没有项目就标上这台的名字(`[MacBook Pro] …`)再进 raw 层。
  const pathy = candidates.filter((c) => hasLocalPath(c));
  if (pathy.length) {
    for (const c of pathy) candidates.splice(candidates.indexOf(c), 1);
    if (projectRef) projectFacts.push(...pathy.filter((c) => !projectFacts.some((f) => normalizeMemoryFact(f) === normalizeMemoryFact(c))));
    else { const here = deviceTagContext(); candidates.push(...pathy.map((c) => tagOf(c, here) ? c : withTag(c, here.self, here))); }
    log(`${pathy.length} 条记忆候选带本机路径,${projectRef ? `转进项目记忆(${projectRef.name})` : '标上这台的名字'}`);
  }
  historianSignal.getStore()?.throwIfAborted();
  if (candidates.length) {
    // 采集:候选进 raw 层,正典 MEMORY 只由整固步骤改写(唯一仲裁点)。
    const n = appendRawCandidates(effectiveSlug, sessionId, candidates, { anchorMessageId: p.anchorMessageId });
    if (n) {
      ledger.inc('daily_judge', 'memCandidates', { n });
      ledger.inc('daily_memory', 'candidatesAdded', { dim: agentRoleOf(effectiveSlug), n });
      await logActivity(userId, 'memory_candidates', candidates.join(' | ').slice(0, 300), sessionId);
      log(`已采集 ${n} 条记忆候选进 raw 层`);
    }
  }
  if (projectRef && projectFacts.length) {
    const added: string[] = [];
    const waiting: string[] = [];
    for (const fact of projectFacts) {
      // 与工作笔记的自动采纳同一道形状闸:带网址 / 管道进解释器 / 凭据·审批·权限字眼的,不由后台写进系统提示 ——
      // 排进这个项目的待确认清单,等用户在项目详情里逐条点头(10-04 用户裁决「有风险的才需要确认」)。
      try {
        if (!autoAdoptable(fact)) { if (await queueProjectFact(projectRef, fact, sessionId)) waiting.push(fact); continue; }
        // 常驻超线不再拦写入(11-09 分层):写进去,循环后排一次后台整理;'full' 只在到了存储上限时出现,那时照旧不写
        const wrote = await addProjectFact(projectRef, fact, sessionId);
        if (wrote === 'added') added.push(fact);
        else if (wrote === 'full') log(`项目记忆到了存储上限,这一句没写(${projectRef.name})`);
      } catch (e: any) { log(`写项目记忆失败: ${e?.message || e}`); }
    }
    if (added.length) ledger.inc('daily_judge', 'projCandidatesAuto', { n: added.length });
    // 常驻过线了:排一次后台整理(不等;后台模型那一格,没配就用这次的模型)。整理只挪已有条目,不写新内容
    if (added.length) afterProjectWrite(userId, projectRef, { fallbackModelId: p.modelId, sessionId });
    if (waiting.length) ledger.inc('daily_judge', 'projCandidatesQueued', { n: waiting.length });
    if (added.length) {
      await logActivity(userId, 'project_memory_added', added.join(' | ').slice(0, 300), sessionId);
      log(`已写入 ${added.length} 条项目记忆(${projectRef.name})`);
    }
    if (waiting.length) {
      await logActivity(userId, 'project_memory_candidates', waiting.join(' | ').slice(0, 300), sessionId);
      log(`${waiting.length} 条项目记忆候选未过形状闸,等用户确认(${projectRef.name})`);
    }
  }
  historianSignal.getStore()?.throwIfAborted();
  if (!judgeHarness) return;
  const rawHc: unknown[] = Array.isArray(j.harness_candidates) ? j.harness_candidates : [];
  const flat = (v: unknown, max: number): string => redactSecrets(String(v ?? '').replace(/\s*[\r\n]+\s*/g, '; ').trim()).slice(0, max);
  // 对象形 = 可直接采纳的提名;字符串形(旧格式 / 模型没照格式来)只进候选收件箱。
  const noms = rawHc
    .map((c): { title: string; lesson: string; evidence: string } | string => {
      if (c && typeof c === 'object') {
        const o = c as Record<string, unknown>;
        const nom = { title: flat(o.title, 80), lesson: flat(o.lesson ?? o.body, 300), evidence: flat(o.evidence, 200) };
        return nom.title && nom.lesson.length >= 4 && nom.evidence ? nom : flat(`${nom.title}${nom.title && nom.lesson ? ': ' : ''}${nom.lesson}`, 300);
      }
      return flat(c, 300);
    })
    .filter((c) => (typeof c === 'string' ? c.length >= 4 && c.toUpperCase() !== 'NOTHING' : true))
    .slice(0, HARNESS_RAW_MAX_PER_ROUND);
  if (!noms.length) return;
  // 归桶=展示身份(HARNESS.md 按 agent 本体,不折叠 shareDefaultMemory,与注入槽同源);
  // effectiveSlug/ALS 此刻都是折叠后的记忆域,不可用——从会话 agent_config 取 active slug。
  // 存储值必须过合法性闸(会话配置可塞任意串,'..' 会逃出 agentsDir——Codex P2/P3 评审 Major #1);
  // 非法/已删 agent 的候选直接丢弃,宁可丢也不错桶进默认 agent 的收件箱。
  let displaySlug = DEFAULT_AGENT_SLUG;
  let slugOk = true;
  try {
    const c0 = typeof sk.agent_config === 'string' ? JSON.parse(sk.agent_config) : sk.agent_config;
    const s = c0?.agentSlug ? String(c0.agentSlug) : '';
    if (s && s !== DEFAULT_AGENT_SLUG) {
      if (isValidSlug(s) && (await getAgent(s).catch(() => null))) displaySlug = s;
      else slugOk = false;
    }
  } catch { /* ignore */ }
  if (!slugOk) { log('会话 agent_config.agentSlug 非法或 agent 已删,丢弃本轮工作笔记候选'); return; }
  // 用户在这个 agent 的工具名单里关掉了 manage_harness(文档里写的「不想让它自己改笔记」的办法)→ 后台也不替它直接写,
  // 提名照旧只进候选(Codex 评审 10-04:自动采纳之前,关掉工具就等于没人能写)。
  const def = await getAgent(displaySlug).catch(() => null);
  const notesOff = agentNotesOff(def);
  // 自动采纳(10-04):过得了形状闸的提名直接写成条目;过不了的、写不进的(满了 / 校验不过)照旧进候选收件箱等 /refine。
  const adopted: string[] = [];
  const queued: string[] = [];
  for (const nom of noms) {
    if (typeof nom === 'string') { queued.push(nom); continue; }
    const line = flat(`${nom.title}: ${nom.lesson} (evidence: ${nom.evidence})`, 300);
    if (notesOff || !noteAutoAdoptable(`${nom.title} ${nom.lesson} ${nom.evidence}`)) { queued.push(line); continue; }
    try { if ((await adoptHarnessNomination(displaySlug, nom, sessionId)) === 'adopted') adopted.push(nom.title); }
    catch (e: any) { log(`工作笔记提名未能直接采纳,转入候选收件箱: ${e?.message || e}`); queued.push(line); }
  }
  if (adopted.length) {
    ledger.inc('daily_judge', 'harnessCandidatesAuto', { n: adopted.length });
    scheduleAgentFilesSync(userId, displaySlug);
    await logActivity(userId, 'harness_adopted', adopted.join(' | ').slice(0, 300), sessionId);
    log(`已采纳 ${adopted.length} 条工作笔记提名(${displaySlug})`);
  }
  // 候选两种去处(10-04):过不了形状闸的等用户在「进化」页逐条点头(/refine 不取),其余等 /refine 时由 agent 过目。
  // 活动分开记:桌面据此决定通知是请用户「去确认」还是「复盘一下」。归类与读侧同一个函数(按落盘的那一行算)。
  for (const [action, lines] of [['harness_candidates', queued.filter((l) => !candidateNeedsUser(l))], ['harness_confirm', queued.filter(candidateNeedsUser)]] as const) {
    const n = lines.length ? await appendHarnessCandidates(displaySlug, sessionId, lines).catch((e: any) => {
      log(`写工作笔记候选收件箱失败: ${e?.message || e}`);
      return 0;
    }) : 0;
    if (!n) continue;
    ledger.inc('daily_judge', 'harnessCandidatesQueued', { n });
    await logActivity(userId, action, lines.join(' | ').slice(0, 300), sessionId);
    log(`已采集 ${n} 条工作笔记候选进收件箱(${displaySlug}${action === 'harness_confirm' ? ',等用户确认' : ''})`);
  }
}
