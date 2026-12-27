/**
 * Special Agent（Historian / Muse）配置 + 工作视图数据 + Muse TODO 操作。handler 自带 authMiddleware。
 *   GET/POST /agent/special/config                     读/写 ~/.tangu/special-agents.json
 *   GET      /agent/special/historian/activity?limit=  Historian 活动流（special_agent_log）
 *   POST     /agent/special/muse/intro                 首启引导答的第一次见面(作息 / 主动程度 / 关注),本机专用
 *   GET      /agent/special/muse/todos?status=         Muse TODO 列表
 *   GET      /agent/special/muse/todos/:id             单条 TODO(收件箱任务卡按真状态决定给不给按钮;带 evidence 依据)
 *   PATCH    /agent/special/muse/todos/:id { status, from? }  改 TODO 状态(带 from = CAS,不符 409)
 *   POST     /agent/special/muse/todos/:id/approve     批准 TODO → 一次性、此刻到期的 Muse 日程(收件箱任务卡「交给 Muse 执行」)
 *   POST     /agent/special/muse/todos/inject { todoIds, sessionId }  注入选中 TODO 到会话并起 run
 *   GET      /agent/special/muse/status                Muse 运行态 + 本窗口预算余量
 *   POST     /agent/special/muse/wake                  面板「叫醒」:下一次巡检当作到点(清休眠、不看心跳与运行时段;额度 / 次数 / 让位 / 急停照守;只认本机)
 *   GET      /agent/special/muse/runtime               最近 20 轮的用量和配置快照（本机）
 *   GET      /agent/special/muse/rounds?limit=3        最近几轮周期(怎么醒的 / 用时 / 写了几个文件 / 提了几条待办;只认本机)
 *   GET      /agent/special/muse/space                 今日简报的有效布局(卜算子那份 × 你的摆放合成,契约 contracts/museSpace.ts;只认本机)
 *   POST     /agent/special/muse/space/placement { expectedRev, op }  你在页上做的一下(挪 / 藏 / 显 / 添加 / 接受 / 拒绝提议 / 恢复默认):
 *                                                      200 { view } / 409 { detail, view }(rev 对不上、格子变了、摆放文件读坏拒写)/ 400 坏 op;只认本机
 *   GET      /agent/special/muse/triggers              自动化规则列表(manage_automation 工具/构建器写入;附 nextRunAt)
 *   POST     /agent/special/automation/triggers/:id/fire  立即执行(origin=manual 试跑 / button 按钮点击,不动 lastFiredAt)
 *   POST     /agent/special/automation/kick            唤醒巡检(桌面写完 .db 后踢一下,db_changed 从 5min 降到 ~2s;{scope:'computer'} = 电脑历史落盘后踢,没有电脑类规则就不醒)
 *   GET      /agent/special/automation/sources         触发源注册表(界面菜单;每源带 available / reason)
 *   POST     /agent/special/automation/plugin-triggers  渲染层插件登记触发源(ctx.automation.registerTrigger;只在内存,重启后宿主补登)
 *   DELETE   /agent/special/automation/plugin-triggers/:pluginId/:key       注销(插件停用 / 卸载 / 重载)
 *   POST     /agent/special/automation/plugin-triggers/:pluginId/:key/emit  插件事件(ctx.automation.emit)
 *   GET      /agent/special/automation/actions          tool_call 动作目录(白名单+automationSafe)
 *   GET      /agent/special/automation/plugin-templates?plugin=<id>  插件随包自动化模板列表(先跑一次该插件的模板同步;只认本机)
 *   POST     /agent/special/automation/plugin-templates/enable { plugin, key, params, locale }  按模板建实例(要人看过的不建,回 draft,存成 w- 规则;只认本机)
 *   POST     /agent/special/automation/plugin-templates/reset { plugin, key }  实例按当前模板重建内容、清 edited,启停不动(只认本机)
 *   POST     /agent/special/automation/plugin-templates/pause { plugin }  插件停用:关掉它的模板实例,不记 disabledBy(只认本机)
 *   POST     /agent/special/automation/plugin-templates/resume { plugin }  插件启用:开回没人认领的模板实例(只认本机)
 *   POST     /agent/special/automation/template-draft { template, params?, source:{kind:'market',itemId,version} }  商店条目的只读草稿(只认本机)
 *   POST     /agent/special/automation/export { id }  一条规则导出成模板格式,本机值换成参数位(只读,只认本机)
 *   GET      /agent/special/automation/executions       动作链执行账本(?triggerId=&limit=)
 *   POST     /agent/special/muse/triggers              upsert 规则(带 id 改/无 id 建;桌面「自动化」构建器)
 *   DELETE   /agent/special/muse/triggers/:id          删除一条盯任务规则
 *   GET      /agent/special/automation/sessions        agent 自动化的常驻会话列表(?triggerId= 过滤)
 *   GET      /agent/special/automation/runs?sessionId= 某会话的历次运行(muse 会话与自动化会话通用)
 *   GET      /agent/special/schedule                    全 agent 日程聚合(CALENDAR.db;Calendar/自动化 Space)
 *   POST     /agent/special/schedule/:slug/entries      upsert 日程条目(带 id 改/无 id 建;muse 的 auto 条目=自触发/Track)
 *   DELETE   /agent/special/schedule/:slug/entries/:id  删除一条日程条目
 *   GET      /agent/special/approvals?status=           无人值守 run 的待批/已批清单(pending_approvals)
 *   GET      /agent/special/approvals/:id               按 id 读一行(收件箱审批卡)
 *   POST     /agent/special/approvals/:id/approve       用户批准 → 引擎按原参数执行(结果随响应回)
 *   POST     /agent/special/approvals/:id/reject        用户拒绝({ note? })
 *   GET      /agent/special/muse/library                Muse Library 目录树(桌面 Agent Space 左栏;含子目录)
 *   GET      /agent/special/muse/library/file?path=     读 Library 里一个文本文件(Muse 自建 Space 的 ctx.agent.library.read)
 *   POST     /agent/special/muse/feedback { text }      往 Muse 的 LOG 追加一条 [feedback] 行(任务卡落点回执等)
 *   GET      /agent/special/muse/starters               新对话页的开场建议(Muse 关着 / chatStarters 关着 → 空)
 *   PATCH    /agent/special/muse/starters/:id { status: dismissed|used, mute? }  用户点了 × / 点行发出去了(只认 active,写回 Muse 的 LOG)
 *   GET      /agent/special/muse/automation-suggestions      自动化首页的任务建议(Muse 关着 → 空)
 *   PATCH    /agent/special/muse/automation-suggestions/:id { status: dismissed|used, reason? }  用户点了 × / 草稿存成了规则(只认 active,写回 Muse 的 LOG)
 *   GET      /agent/special/muse/cards?status=          Muse 私聊里要用户点的卡(services/museCards.ts)
 *   GET      /agent/special/muse/cards/:id              单张卡(流里那一行按 id 读)
 *   POST     /agent/special/muse/cards/:id/decide { action }  用户点卡:效果在引擎里按 kind 白名单执行,CAS pending,不符 409
 *   POST     /agent/special/muse/cards/:id/summary-edit { index, expected, text }  改小结里的一条(记忆跟着改)
 *   POST     /agent/special/muse/messages/:id/feedback { verdict }  主动消息下面的「有用 / 少来点这种」
 *
 * 本地特性：profile.capabilities.hostExec=false（云端）一律 404；例外 = /agent/special/config(云端返回每用户的按轮 Historian 设置)。
 * 远程来源(x-forsion-remote)读 /agent/special/config 只拿最小投影(开关 + 两个节奏值,remote:true;P1 · K10b)。
 */
import { configVisible } from '../services/museConfigProposal.js';
import { clearMuseCache } from '../services/museCacheKeepalive.js';
import { automationSenderError } from '../services/automationMessage.js';
import { Router } from 'express';
import { L } from '../tui/i18n.js';
import { v4 as uuidv4 } from 'uuid';
import { authMiddleware, AuthRequest, sendInternalError } from '../core/http.js';
import { deps } from '../seams/runtime.js';
import { query } from '../core/db.js';
import { isHistorianBusy } from '../services/localHistorian.js';
import { hasHistorianTask } from '../services/historianSession.js';
import { createRun } from '../services/runStore.js';
import { parseRemoteOrigin, sanitizeRemoteAgentConfig, remoteCwdViolation, remoteCwdErrorBody, remoteArgsOverrideRejected, remoteArgsOverrideBody } from '../services/remoteOrigin.js';
import { enqueueRun } from '../services/agentLoop.js';
import { assertPagePatch, assertUnmanaged, MuseControlled } from '../services/museControl.js';
import { museControlView } from '../services/museControlState.js';
import { effectiveMuseConfig } from '../services/effectiveMuse.js';
import { loadSpecialAgentsConfig, resolveBackgroundModelId, saveSpecialAgentsConfig, DEFAULT_HISTORIAN_PROMPT, legacyMusePrompt, SPECIAL_AGENTS_DEFAULTS, type SpecialAgentsConfig } from '../services/specialAgentsConfig.js';
import { loadUserHistorianConfig, saveUserHistorianConfig, type UserHistorianConfig } from '../services/historianConfig.js';
import { museStatus, kickMuse, getAutomationNotices, requestMuseWake, museRecentRounds, museRuntimeLog } from '../services/muse.js';
import { listActiveStarters, markStarter } from '../services/museStarters.js';
import { listActiveSuggestions, markSuggestion } from '../services/museAutomationSuggestions.js';
import { loadTriggers, loadTriggersStrict, peekTriggers, setTemplateInstancesEnabled, setTemplateInstanceEnabled, pausedPlugins, StalePluginSeq, removeTrigger, validateTriggerInput, upsertTrigger, nextRunAt, isPluginTriggerId, precheckWatchCols, needsWatchColPrecheck, triggerUnmet, triggerRev, type DbLike, type MuseTrigger, type TriggerOrigin } from '../services/museTriggers.js';
import { getTriggerSource, listTriggerSources } from '../services/triggerRegistry.js';
import { emitPluginTrigger, registerPluginTrigger, unregisterPluginTrigger } from '../plugins/automation.js';
import type { MarketOrigin } from '../services/museTriggers.js';
import { defaultTemplateEnv, draftMarketTemplate, draftTemplate, enableTemplate, exportRuleTemplate, isTemplatePluginId, originForSave, parseOriginInput, pluginAutomationSafeTools, readPluginTemplates, resetTemplateInstance, syncPluginTemplates, templateListBody } from '../plugins/automationTemplates.js';
import { phoneMode } from '../core/phoneMode.js';
import { readDbOrNull } from '../services/amadeusDb.js';
import { dropCursors } from '../services/dbCursors.js';
import { amadeusVaultPath } from '../tools/builtin/amadeus.js';
import { parseStoredEvidence } from '../tools/builtin/museTodo.js';
import { listAutomationSessions, fireTrigger, executionReply, listExecutions, isAutomationTool, launchUnattendedRun, automationMessage } from '../services/automation.js';
import { resolveTools, declaredApproval } from '../tools/toolRegistry.js';
import type { ToolContext } from '../tools/toolTypes.js';
import { loadSchedule, entriesOf, validateEntryInput, upsertEntry, ensureEntry, removeEntry } from '../services/agentSchedule.js';
import { MUSE_AGENT_SLUG, ensureMuseAgent, getAgent, listAgents, isValidSlug } from '../agents/agentRegistry.js';
import { answerOffer, dismissedPlugins, dismissPlugin, offerStates, restorePlugin } from '../services/storeOffers.js';
import { pagePicks, picksModelId, picksRunning, refreshPicks } from '../services/storePicks.js';
import { setStoreSuggestions, storeSuggestionsOn } from '../services/storeSettings.js';
import { marketplaceId } from '../shared/marketplace.js';
import { listApprovals, decideApproval, getApproval } from '../services/pendingApprovals.js';
import { APPROVAL_LOCAL_ONLY_BODY } from '../services/approvals.js';
import { museLibraryDir } from '../services/muse.js';
import { museSpaceView, applyMusePlacement } from '../services/museSpace.js';
import { sanitizePlacementOp } from '../contracts/museSpace.js';
import { recordRemoteCreated } from '../services/remoteCreated.js'; // P1-K2
import { appendMuseFeedback, applyOnboardingIntro, countObservedHits, decideMuseCard, getMuseCard, listMuseCards, museDismissReason, recordMessageFeedback } from '../services/museCards.js';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { ledger } from '../services/telemetryLedger.js';
import { rawConfigIsPluginMode } from '../services/pluginModes.js';

const router = Router();

function ensureLocal(res: any): boolean {
  if (!deps().profile.capabilities.hostExec) {
    res.status(404).json({ detail: 'Special Agents 仅在本地（桌面/TUI）可用' });
    return false;
  }
  return true;
}

/** 云端(web/安卓)只有按轮的补记 + 第一轮标题,每用户一份。回完整形状(Muse 等取缺省)让前端 dirty 判定稳定;cloud:true 让前端只露云端有的那几项。
 *  memory 段按每用户那份现算(不能摊 SPECIAL_AGENTS_DEFAULTS.memory:那是桌面的静态缺省 = 全关);云端没有摘要 / 随对话改标题 / 每天整理 /
 *  工作方法提名;「记住你」「过去的对话」两项云端读不到每人的本机设置,恒开(设置页不露这两行)。 */
// 云端没有「额度用完时改用对话的模型」:那里的补记本来就扣 AI 额度
const { chatModelFallback: _localOnly, ...CLOUD_MEMORY_DEFAULTS } = SPECIAL_AGENTS_DEFAULTS.memory;
const cloudConfigView = (h: UserHistorianConfig) => ({
  config: {
    ...SPECIAL_AGENTS_DEFAULTS,
    historian: { ...SPECIAL_AGENTS_DEFAULTS.historian, enabled: h.enabled, modelId: h.modelId, everyRounds: h.everyRounds, firstRoundTrigger: h.firstRoundTrigger, autoEmoji: h.autoEmoji },
    memory: {
      ...CLOUD_MEMORY_DEFAULTS,
      fillIn: h.fillIn, everyRounds: h.everyRounds, autoTitle: h.autoTitle, autoEmoji: h.autoEmoji,
      summary: false, titleFollows: false, harnessCandidates: false,
      remember: true, pastSessions: true, dailyTidy: false,
    },
  },
  defaults: { historianPrompt: '' },
  cloud: true,
});

/** 云端 POST 的两段并成每用户那份的 patch:新界面发 memory(fillIn / everyRounds / autoTitle / autoEmoji),旧界面发 historian(enabled / modelId / …);
 *  模型只在 historian 段里(补记和起标题用的那一格)。同一个键两段都给了,以 memory 为准。 */
function cloudConfigPatch(body: any): Partial<UserHistorianConfig> {
  const h = body?.historian && typeof body.historian === 'object' ? body.historian : {};
  const m = body?.memory && typeof body.memory === 'object' ? body.memory : {};
  const pick = (src: any, keys: readonly string[]) => Object.fromEntries(keys.filter((k) => k in src).map((k) => [k, src[k]]));
  return {
    ...pick(h, ['enabled', 'modelId', 'everyRounds', 'firstRoundTrigger', 'autoEmoji']),
    ...pick(m, ['fillIn', 'everyRounds', 'autoTitle', 'autoEmoji']),
  };
}

/**
 * 远程来源(unitWeb 盖了 x-forsion-remote:手机经隧道 / 设备页 / 局域网 / P2P)的最小投影(P1 · K10b,INTEGRATION §4 G3)。
 * 这条 GET 远端是 allow(渲染层鉴权探针)。整份配置里的 Historian 自定义提示词、默认提示词、Muse 授权文件夹的本机绝对路径、
 * 两者的模型、活跃时段、token / 次数预算、通知与升级对象 —— 这条路由不再回给远端。只回渲染层远端调用点真读的四个字段:
 *   enabled ×2 —— appStore.refreshSpecialEnabled(手机焦点在「我的电脑」时点亮 Historian / Muse 入口);
 *   historian.everyRounds / muse.supervisorPollMinutes —— 设备页自动化 Space 详情卡的「触发」一栏。
 * remote:true 让设置页(设备页的 SpecialAgentsTab)改显示「只能在那台电脑上设置」;写入(POST)远端本就 deny-remote。
 * ⚠️ 投影只管这一条路由:GET /agent/special/muse/status(allow)另有投影(remoteMuseStatusView:仍回 Muse 的权限档 mode 与
 *    heartbeatMinutes —— MuseView 与 Muse Space 的 ctx.agent.status() 要用);GET /agent/agents(allow)另有投影(不回人格 / 指令,
 *    审批档按远程上限钳后回)。
 * ⚠️ 新增字段先找到远端真用它的调用点,再改 test/specialConfigRemoteProjection.test.ts 的精确相等断言。
 */
const remoteConfigView = (c: SpecialAgentsConfig) => ({
  config: {
    // enabled:史官退场后(12-04)报「后台记忆维护开着没有」= 补记 / 摘要 / 起标题任一项开着(渲染层拿它点亮后台活的指示);
    // everyRounds 读 memory 段:设置 › 记忆只写那一份
    historian: { enabled: c.memory.fillIn || c.memory.summary || c.memory.autoTitle, everyRounds: c.memory.everyRounds },
    muse: { enabled: c.muse.enabled, supervisorPollMinutes: c.muse.supervisorPollMinutes },
  },
  remote: true as const,
});

router.get('/agent/special/config', authMiddleware, async (req: AuthRequest, res) => {
  if (!deps().profile.capabilities.hostExec) {
    try { res.json(cloudConfigView(await loadUserHistorianConfig(req.user!.userId))); } catch (e: any) { res.status(500).json({ detail: e?.message || 'load config failed' }); }
    return;
  }
  try {
    // 头在就按远程(值不在契约内也算 —— 同 parseRemoteOrigin 的 fail-closed:标记只会收紧)
    if (parseRemoteOrigin(req.headers)) { res.json(remoteConfigView(loadSpecialAgentsConfig())); return; }
    // 设置 › 记忆的状态行:补记和摘要的模型此刻是不是用完了额度(读不出、太慢就不带)
    const { memoryModelOut } = await import('../services/memoryQuotaFallback.js');
    const modelOut = await Promise.race([memoryModelOut(req.user!.userId).catch(() => false), new Promise<false>((done) => { setTimeout(() => done(false), 1500).unref?.(); })]);
    res.json({
      config: loadSpecialAgentsConfig(),
      ...(modelOut && { memoryModelOut: true }),
      // 默认提示词随配置下发,供前端预填进「可修改框」(留空=用默认)。
      // Muse 的人格/指令已迁入 ~/.tangu/agents/muse/(在 Agent 名册编辑),不再有 musePrompt。
      defaults: { historianPrompt: DEFAULT_HISTORIAN_PROMPT },
      // 后台受控的几项(没有 = 不带)。config 里仍是用户自己的值
      ...museControlView(),
    });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'load config failed' });
  }
});

router.post('/agent/special/config', authMiddleware, async (req: AuthRequest, res) => {
  if (!deps().profile.capabilities.hostExec) {
    // 只收 historian 的五个键 + memory 的四个键;旧版前端整包 POST 的 muse / mode / prompt 等一律忽略。
    try { res.json(cloudConfigView(await saveUserHistorianConfig(req.user!.userId, cloudConfigPatch(req.body || {})))); } catch (e: any) { res.status(400).json({ detail: e?.message || 'save config failed' }); }
    return;
  }
  try {
    const patch = req.body && typeof req.body === 'object' ? req.body : {};
    // 旧自定义 muse prompt 必须在保存前捕获:保存落盘的是 normalize 后的段(已不含 prompt 键)。
    const legacy = legacyMusePrompt();
    if (patch.muse && typeof patch.muse === 'object') assertPagePatch(patch.muse);
    const config = saveSpecialAgentsConfig(patch);
    if(patch.muse) (await import('../services/museHeartbeat.js')).resetHeartbeat();
    if (patch.muse?.enabled!==undefined || patch.muse?.modelId!==undefined) {
      const {state}=await import('../services/superAgent.js');
      if(state().profiles.muse) state(s=>{
        if (s.profiles.muse) Object.assign(s.profiles.muse,{enabled:config.muse.enabled,model:config.muse.modelId});
      });
    }
    const running = effectiveMuseConfig();
    if (!running.enabled || (!running.cacheKeepalive && running.cacheMode !== 'cloud') || !running.heartbeatMinutes ||
        patch.muse?.modelId !== undefined || patch.memory?.remember !== undefined) clearMuseCache();
    // 刚启用 Muse → 立即播种其系统 agent 文件夹(名册马上可见)并催一次巡检,免得等满一个周期。
    // modelId 空不再挡:未选模型=跟随 admin 后台默认槽,可用性由 tick 内 resolveBackgroundModelId 判定。
    if (config.muse.enabled) {
      void ensureMuseAgent(legacy).catch(() => {});
      kickMuse();
    }
    res.json({ config, ...museControlView() });
  } catch (e: any) {
    if (e instanceof MuseControlled) return void res.status(409).json({ error: e.code, detail: e.message, fields: e.fields });
    res.status(400).json({ detail: e?.message || 'save config failed' });
  }
});

/** 首启引导「认识你的 Agents 团队」答的第一次见面:什么时候能找你 / 主动程度 / 盯什么(+ 自己写的一条)。
 *  本机专用:远程来源 403(自由文本会进 Muse 记忆)。写完记 introAt,私聊里不再发「第一次见面」卡。 */
router.post('/agent/special/muse/intro', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  if (parseRemoteOrigin(req.headers)) return void res.status(403).json({ detail: 'Only on this computer' });
  try {
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    await ensureMuseAgent().catch(() => {});
    await applyOnboardingIntro(req.user!.userId, {
      when: typeof b.when === 'string' ? b.when : undefined,
      proactivity: typeof b.proactivity === 'string' ? b.proactivity : undefined,
      focus: Array.isArray(b.focus) ? b.focus.filter((f: unknown) => typeof f === 'string') : undefined,
      focusText: b.focusText,
    });
    res.json({ ok: true, config: loadSpecialAgentsConfig() });
  } catch (e: any) {
    res.status(400).json({ detail: e?.message || 'save intro failed' });
  }
});

router.get('/agent/special/historian/activity', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    const userId = req.user!.userId;
    const limit = Math.min(Math.max(1, Number(req.query.limit) || 50), 200);
    const sessionId = typeof req.query.sessionId === 'string' ? req.query.sessionId : '';
    if (sessionId) {
      const own = await query<any[]>('SELECT id FROM chat_sessions WHERE id = ? AND user_id = ? LIMIT 1', [sessionId, userId]);
      if (!own[0]) return res.status(404).json({ detail: 'Session not found' });
    }
    const rows = await query<any[]>(
      `SELECT id, action, detail, session_ref, created_at FROM special_agent_log
       WHERE user_id = ? AND agent = 'historian'${sessionId ? ' AND session_ref = ?' : ''} ORDER BY created_at DESC LIMIT ${Math.floor(limit)}`,
      sessionId ? [userId, sessionId] : [userId],
    );
    if (!sessionId) return res.json({ activity: rows || [] });
    const assist = await query<any[]>(`SELECT s.agent_config FROM agent_runs r JOIN chat_sessions s ON s.id = r.session_id
      WHERE s.parent_session_id = ? AND s.user_id = ? AND s.kind = 'discussion'
      AND r.status IN ('queued', 'running')`, [sessionId, userId]);
    const assisting = assist.some((row) => {
      try { return !!(typeof row.agent_config === 'string' ? JSON.parse(row.agent_config) : row.agent_config)?.historianAssist; } catch { return false; }
    });
    const records = req.query.detail === '1' ? await query<any[]>(`SELECT m.id, m.content, m.timestamp FROM chat_messages m
      JOIN chat_sessions s ON s.id = m.session_id WHERE s.parent_session_id = ? AND s.user_id = ?
      AND s.kind = 'historian' AND m.role = 'model' ORDER BY m.timestamp DESC LIMIT 6`, [sessionId, userId]) : [];
    res.json({ activity: rows || [], records, running: isHistorianBusy(sessionId) || hasHistorianTask(userId, sessionId) || assisting });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'activity failed' });
  }
});

router.get('/agent/special/muse/todos', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    const userId = req.user!.userId;
    const status = typeof req.query.status === 'string' ? req.query.status : '';
    const rows = await query<any[]>(
      `SELECT id, title, detail, status, source_session_id, created_at, evidence FROM muse_todos
       WHERE user_id = ?${status ? ' AND status = ?' : ''} ORDER BY created_at DESC LIMIT 500`,
      status ? [userId, status] : [userId],
    );
    res.json({ todos: (rows || []).map((r) => ({ ...r, evidence: parseStoredEvidence(r.evidence) })) });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'todos failed' });
  }
});

// 单条 TODO:收件箱任务卡按它的真状态决定给不给按钮(列表接口有 500 行上限,老 TODO 会查不到 → 被当成 pending)。
router.get('/agent/special/muse/todos/:id', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    // evidence:卡上「依据 · N 条」只从这里读(不进 forsion-task 围栏,正文冒充不了);老行 NULL → []。
    const rows = await query<any[]>(`SELECT id, title, status, evidence FROM muse_todos WHERE id = ? AND user_id = ? LIMIT 1`, [req.params.id, req.user!.userId]);
    if (!rows?.[0]) return res.status(404).json({ error: 'todo_not_found', detail: 'todo not found' });
    res.json({ todo: { ...rows[0], evidence: parseStoredEvidence(rows[0].evidence) } });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'todo failed' });
  }
});

const TODO_STATUSES = ['pending', 'injected', 'done', 'dismissed'];
router.patch('/agent/special/muse/todos/:id', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    const userId = req.user!.userId;
    const status = String(req.body?.status || '');
    if (!TODO_STATUSES.includes(status)) {
      return res.status(400).json({ detail: 'invalid status' });
    }
    // from = CAS(收件箱任务卡用):当前状态正是 from 才改,否则 409 —— 别处处理过的待办不许被一张旧卡改回去 / 改成忽略。
    // 不带 from = 照旧无条件改(MuseView)。
    const from = req.body?.from == null ? '' : String(req.body.from);
    if (from && !TODO_STATUSES.includes(from)) return res.status(400).json({ detail: 'invalid from' });
    // 遥测只数真的换了状态的(不带 from 的整量改写,done → done 也回一行)
    const prevStatus = from || (await query<any[]>(`SELECT status FROM muse_todos WHERE id = ? AND user_id = ?`, [req.params.id, userId]).catch(() => []))?.[0]?.status;
    const rows = await query<any[]>(
      `UPDATE muse_todos SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ?${from ? ' AND status = ?' : ''} RETURNING title`,
      from ? [status, req.params.id, userId, from] : [status, req.params.id, userId],
    );
    if (from && !rows?.length) return res.status(409).json({ error: 'todo_not_pending', detail: `todo is not ${from}` });
    if (rows?.length && status !== 'pending' && prevStatus && prevStatus !== status) ledger.inc('daily_muse', status === 'injected' ? 'todoInjected' : status === 'done' ? 'todoDone' : 'todoDismissed');
    if (from === 'pending' && (status === 'injected' || status === 'dismissed')) {
      // 卡片落点(新会话 / 在此 / 忽略)走这里、不走批准路由:此前某次批准若停在「条目已落、状态未改」,那条孤儿条目
      // 这时就该撤掉 —— 否则状态一变 injected,到期闸会放它跑,Muse 与会话各做一遍(Codex 09-11 P1)。
      const db = await loadSchedule(MUSE_AGENT_SLUG).catch(() => null);
      for (const e of db ? entriesOf(db).filter((x) => x.description === `todo ${req.params.id}`) : []) {
        await removeEntry(MUSE_AGENT_SLUG, e.id).catch(() => {});
      }
    }
    // 反馈闭环:完成/驳回写进 Muse 的 LOG,下周期它 read_log 即见,据此校准后续提议。
    const title = String(rows?.[0]?.title || '').trim();
    if (title && (status === 'done' || status === 'dismissed')) {
      void appendMuseFeedback(userId, `[feedback] todo "${title}" marked ${status} by user`);
    }
    res.json({ ok: true });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'update todo failed' });
  }
});

/** 本地时刻 → 日程锚点 `YYYY-MM-DDTHH:mm`(dueEntries 按本地时间解析;与桌面 taskLanding.localStamp 同格式)。 */
function localMinute(d: Date): string {
  const p = (x: number): string => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
const MUSE_TODO_EXEC_PREFIX = 'The user approved this todo you proposed: carry it out now within your permission tier, then remove this entry. ';

// 批准 Muse 的 TODO(收件箱任务卡「交给 Muse 执行」,2026-09-11):任务书按 id 从库里取规范 title/detail —— 不信信件正文;
// 建一条一次性、此刻到期的 Muse 日程(到期回灌 Muse 周期,按它自己的权限档执行,越档动作照常回到审批卡),再 CAS pending → injected。
// 顺序是「日程先落、状态后改」:两步之间进程退出 = TODO 仍 pending、条目已在,再点一次按 `todo <id>` 找回同一条、只改状态
// —— 不会出现「已 injected 却没有条目」、也不会重复建(Codex 09-11 P1)。
router.post('/agent/special/muse/todos/:id/approve', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  const userId = req.user!.userId;
  const id = String(req.params.id || '');
  try {
    if (!loadSpecialAgentsConfig().muse.enabled) return res.status(409).json({ error: 'muse_disabled', detail: 'Muse is disabled' });
    const t = (await query<any[]>(`SELECT title, detail, status FROM muse_todos WHERE id = ? AND user_id = ? LIMIT 1`, [id, userId]))?.[0];
    if (!t || t.status !== 'pending') return res.status(409).json({ error: 'todo_not_pending', detail: 'todo not found or already handled' });
    const title = String(t.title || '').trim();
    const v = validateEntryInput({
      name: title,
      date: localMinute(new Date()),
      auto: true,
      todo: true,
      prompt: MUSE_TODO_EXEC_PREFIX + title + (t.detail ? `\n\n${t.detail}` : ''),
      description: `todo ${id}`,
    }, { maxPrompt: 4500 }); // 前缀 + 标题 200 + detail 4000 装得下;别的日程入口仍是 4000
    if (!v.ok) throw new Error(v.error);
    const r = await ensureEntry(MUSE_AGENT_SLUG, v.value, (e) => e.description === `todo ${id}`, (await getAgent(MUSE_AGENT_SLUG))?.name);
    if (!r.ok) throw new Error(r.error);
    const won = await query<any[]>(
      `UPDATE muse_todos SET status = 'injected', updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND user_id = ? AND status = 'pending' RETURNING id`,
      [id, userId],
    );
    if (!won?.length) {
      // 查的时候还是 pending、改的时候已经不是:另一次批准赢了(injected)就留着同一条条目;被忽略 / 完成了才撤回这次新建的。
      const now = (await query<any[]>(`SELECT status FROM muse_todos WHERE id = ? AND user_id = ? LIMIT 1`, [id, userId]))?.[0]?.status;
      if (r.created && now !== 'injected') await removeEntry(MUSE_AGENT_SLUG, r.entry.id);
      return res.status(409).json({ error: 'todo_not_pending', detail: 'todo already handled' });
    }
    // P1-K2(方案 §6.5「暂停远程条目」):远端批准建出的条目进台账,急停时撤回(还没跑的删掉、TODO 回 pending)。
    // 台账写失败不挡批准(锁定期间 Muse 整个暂停,解锁后照常执行 = 本机用户已知的结果),只留日志。
    const remote = parseRemoteOrigin(req.headers);
    if (remote) {
      await recordRemoteCreated({
        kind: 'muse-todo', slug: MUSE_AGENT_SLUG, entryId: r.entry.id, todoId: id,
        ...(remote.via ? { via: remote.via } : {}), ...(remote.callerUnit ? { callerUnit: remote.callerUnit } : {}),
      }).catch((e: any) => console.warn('[special] remote-created ledger write failed:', e?.message || e));
    }
    ledger.inc('daily_muse', 'todoApproved');
    void appendMuseFeedback(userId, `[feedback] todo "${title}" approved by user: Muse should carry it out now`);
    kickMuse();
    res.json({ ok: true, entry: r.entry });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'approve todo failed' });
  }
});

// 注入选中 TODO 到目标会话并起一个 run（把 TODO 详情拼成首条消息）。
router.post('/agent/special/muse/todos/inject', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    const userId = req.user!.userId;
    const todoIds: string[] = Array.isArray(req.body?.todoIds) ? req.body.todoIds.filter((x: any) => typeof x === 'string') : [];
    const sessionId = String(req.body?.sessionId || '');
    if (!todoIds.length || !sessionId) return res.status(400).json({ detail: 'todoIds 与 sessionId 必填' });

    // 校验会话归属 + 取模型 + 取会话 agent_config(注入 run 以会话自身的 agent/群聊身份跑,而非默认 agent)。
    const sRows = await query<any[]>(`SELECT user_id, model_id, agent_config FROM chat_sessions WHERE id = ? LIMIT 1`, [sessionId]);
    const s = sRows[0];
    if (!s || s.user_id !== userId) return res.status(404).json({ detail: 'Session not found' });
    // 插件模式的会话不收 Muse 待办:不起 run、不写历史,待办也不标成已注入
    if (rawConfigIsPluginMode(s.agent_config)) return res.status(409).json({ detail: 'Not available in this mode', code: 'mode_entry_denied' });
    let sessionAgentConfig: any = {};
    try {
      const raw = s.agent_config;
      const parsed = raw ? (typeof raw === 'string' ? JSON.parse(raw) : raw) : null;
      if (parsed && typeof parsed === 'object') sessionAgentConfig = parsed;
    } catch { /* 坏 JSON → 空配置,与旧行为一致 */ }
    // 远程来源(契约 C1):注入 run 同样带污点、同样过字段钳制(它照抄会话存值当 agentConfig)。
    const remote = parseRemoteOrigin(req.headers);
    const badCwd = remote ? remoteCwdViolation(sessionAgentConfig?.cwd) : null;
    if (badCwd) return res.status(400).json(remoteCwdErrorBody(badCwd));
    if (remote) sessionAgentConfig = sanitizeRemoteAgentConfig(sessionAgentConfig);

    // 取选中 TODO（限本人）。
    const placeholders = todoIds.map(() => '?').join(',');
    const todos = await query<any[]>(
      `SELECT id, title, detail FROM muse_todos WHERE user_id = ? AND id IN (${placeholders})`,
      [userId, ...todoIds],
    );
    if (!todos.length) return res.status(404).json({ detail: 'no matching todos' });

    const message =
      '请处理以下来自 Muse 的待办：\n\n' +
      todos.map((t, i) => `${i + 1}. ${t.title}${t.detail ? `\n   ${t.detail}` : ''}`).join('\n\n');

    const profile = deps().profile;
    const modelId = s.model_id || profile.defaultModelId || '';
    const runId = uuidv4();
    const assistantMessageId = uuidv4();
    const userMessageId = uuidv4();
    await createRun({
      id: runId, sessionId, userId, appId: profile.appId, modelId, assistantMessageId,
      input: { message, userMessageId, attachments: [], agentConfig: sessionAgentConfig, ...(remote ? { remote } : {}) },
    });
    enqueueRun(sessionId, runId);

    await query(
      `UPDATE muse_todos SET status = 'injected', updated_at = CURRENT_TIMESTAMP WHERE user_id = ? AND id IN (${placeholders})`,
      [userId, ...todoIds],
    ).then(() => ledger.inc('daily_muse', 'todoInjected', { n: todos.length }), () => {});
    // 反馈闭环:注入即「被采纳」,写进 Muse 的 LOG。
    void appendMuseFeedback(userId, `[feedback] todos injected into a session by user: ${todos.map((t) => `"${String(t.title || '').trim()}"`).join('; ')}`);

    res.json({ ok: true, runId, assistantMessageId, userMessageId });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'inject failed' });
  }
});

/**
 * `GET /agent/special/muse/status` 对远程来源的投影(P1 · M1A,K10b openIssues)。只留渲染层远端调用点真读的字段:
 *   enabled / mode / running / sleepUntil / sleepReason —— MuseView 的状态药丸与「休眠中」提示;
 *   sessionId / running —— MuseView 取最近几条思考、自动化 Space 的「运行记录」;lastCycleAt —— 自动化详情卡「上次运行」;
 *   spaceStamp —— Muse Space 按戳热重载(builtins/muse.tsx、MuseView → syncAgentSpace);
 *   feedbackUntil —— 手机上 Muse 私聊的「有用 / 少来点这种」到什么时候收起(MuseCards.tsx MuseFeedbackRow);
 *   running / lastCycleAt / sleepUntil / sleepReason / mode / heartbeatMinutes / pendingApprovals —— Muse 自建 Space 的
 *     ctx.agent.status() 契约(tanguProbe.museSelf;手机整端切到这台电脑时它的请求就打到这里)。
 * 不回:libraryDir / spaceDir(本机绝对路径,渲染层没有读者)、hasModel、restartsThisWindow / maxRestartsPerWindow(次数预算)、
 * lastError(可能带路径与上游错误原文)。remote:true 与 GET /agent/special/config 的投影同一口径。
 * ⚠️ 新增字段先找到远端真用它的调用点,再改 test/remoteProjectionRoutes.test.ts 的精确相等断言。
 */
const remoteMuseStatusView = (s: Awaited<ReturnType<typeof museStatus>>) => ({
  enabled: s.enabled, running: s.running, lastCycleAt: s.lastCycleAt, sessionId: s.sessionId,
  mode: s.mode, heartbeatMinutes: s.heartbeatMinutes, pendingApprovals: s.pendingApprovals,
  spaceStamp: s.spaceStamp, sleepUntil: s.sleepUntil, sleepReason: s.sleepReason, feedbackUntil: s.feedbackUntil,
});

router.get('/agent/special/muse/status', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    // 头在就按远程(值不在契约内也算 —— 同 parseRemoteOrigin 的 fail-closed)
    if (parseRemoteOrigin(req.headers)) { res.json({ status: remoteMuseStatusView(await museStatus()), remote: true }); return; }
    res.json({ status: await museStatus() });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'status failed' });
  }
});

// 面板「叫醒」(11-08,Muse Space 右栏方案 B):记一笔、催一次巡检,回最新状态(wakePending / wakeBlocked)。
// 远程来源一律拒:急停的语义是「不是在这台电脑前发起的一律停」,叫醒也一样。
router.post('/agent/special/muse/wake', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  if (parseRemoteOrigin(req.headers)) return void res.status(403).json({ detail: 'Only on this computer' });
  try {
    if (!loadSpecialAgentsConfig().muse.enabled) return void res.status(409).json({ detail: 'Muse is off' });
    const kicked = requestMuseWake();
    res.status(kicked ? 200 : 202).json({ status: await museStatus() });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'wake failed' });
  }
});

// 收件箱里「后台停下了」那封信的卡:按编号现读这次停摆(停着 / 已恢复、欠着什么、补了什么)。
router.get('/agent/special/muse/pause/:id', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  if (parseRemoteOrigin(req.headers)) return void res.status(403).json({ detail: 'Only on this computer' });
  try {
    const { pauseView, readPause } = await import('../services/museQuota.js');
    const pause = await readPause(req.user!.userId, String(req.params.id));
    if (!pause) return void res.status(404).json({ detail: 'pause not found' });
    res.json({ pause: pauseView(pause, await resolveBackgroundModelId(effectiveMuseConfig().modelId)) });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'pause failed' });
  }
});

async function superView(req:AuthRequest,slug:string,before?:string) {
  const { snapshot,statePath,state,withChannelHolds,participatesInSuper,valid }=await import('../services/superAgent.js');
  const file=statePath();
  // cfg = 用户自己的值(资料页可改的那几格);effective = 实际按它跑的
  const cfg=loadSpecialAgentsConfig().muse, effective=effectiveMuseConfig();
  const legacy=await (await import('../services/muse.js')).tokensInWindow(req.user!.userId,cfg.tokenBudgetWindowHours,true).catch(()=>null);
  if(file!==statePath())throw Error('Account changed');
  const { backgroundBucket } = await import('../services/superRuntime.js');
  const view = await withChannelHolds(state(), effective, Date.now(), backgroundBucket);
  const needsLifePool = Object.values(view.minds).some(m => m.skip === 'budget' && m.denied?.lane === 'life');
  const active = needsLifePool ? (await listAgents()).filter(a =>
    valid(a.slug) && !a.disabled && !a.engine && !a.standInOf && participatesInSuper(view, a.slug, cfg.enabled)
  ).map(a => a.slug) : undefined;
  if (file !== statePath()) throw Error('Account changed');
  return { ...snapshot(slug,slug==='muse'?{...cfg,activeHours:effective.activeHours}:cfg,before,legacy?.billable??null,view,legacy?.gross,active), ...await modelFacts(slug, effective), ...(slug==='muse'&&museControlView()) };
}
/** 资料页要写明的两件事:选「跟随默认」时实际会用哪个模型(本机后台任务槽 → 云端后台默认 → 对话默认),以及卜算子是不是正连着失败。
 *  读不出就不带这个字段,界面不猜;云端目录慢时不拖住整页。 */
async function modelFacts(slug: string, cfg: { enabled: boolean; modelId: string }) {
  const soon = async <T,>(task: Promise<T>): Promise<T | undefined> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try { return await Promise.race([task, new Promise<undefined>((done) => { timer = setTimeout(() => done(undefined), 1500); })]); }
    catch { return undefined; }
    finally { clearTimeout(timer); }
  };
  const [followModel, actual] = await Promise.all([
    soon(resolveBackgroundModelId('')),
    slug === 'muse' && cfg.enabled ? soon(resolveBackgroundModelId(cfg.modelId)) : undefined,
  ]);
  const { museFailure, museUserId } = await import('../services/muse.js');
  const failure = actual ? await soon(museFailure(actual)) : undefined;
  const quotaPause = actual ? await soon((await import('../services/museQuota.js')).currentPause(museUserId(), actual)) : undefined;
  return { ...(followModel && { followModel }), ...(failure && { failure }), ...(quotaPause && { quotaPause }) };
}
router.get('/agent/special/super', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  if (parseRemoteOrigin(req.headers)) return void res.sendStatus(403);
  try {
    if (req.query.center === '1') {
      const { center } = await import('../services/superCenter.js');
      return void res.json(await center(req.user!.userId));
    }
    if (req.query.flags === '1') {
      const { enabledSuperAgents, state } = await import('../services/superAgent.js');
      return void res.json({ enabled: enabledSuperAgents(state(), loadSpecialAgentsConfig().muse.enabled) });
    }
    res.json(await superView(req,String(req.query.slug), typeof req.query.before === 'string' ? req.query.before : undefined));
  } catch {
    res.sendStatus(503);
  }
});
router.post('/agent/special/super', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  if (parseRemoteOrigin(req.headers)) return void res.sendStatus(403);
  try {
    if (req.body.center) {
      const { editCenter } = await import('../services/superCenter.js');
      await editCenter(req.body.scope, req.body.center);
      // Lane shares change every member's admission, same as the per-agent route below.
      if (req.body.center?.key === 'shares')
        (await import('../services/superRuntime.js')).cancelSuper();
      kickMuse();
      return void res.json({ ok: true });
    }
    const { slug, patch, approve, command } = req.body;
    const { state, updatePreferences, valid, bindIdentity } = await import('../services/superAgent.js');
    if (!valid(slug) || !(await (await import('../agents/agentRegistry.js')).getAgent(slug)))
      return void res.sendStatus(400);
    if(typeof command==='string' && !patch && !approve) {
      const { control }=await import('../services/superAgent.js');
      const {changeRoom}=await import('../services/superRooms.js');
      state(s=>{
        const [op,id]=command.split('/');
        if(id)changeRoom(s,slug,id,op);
        else control(s,slug,command);
      });
      (await import('../services/superRuntime.js')).cancelSuper(slug);
      kickMuse();
      return void res.json(await superView(req,slug));
    }
    if (typeof approve === 'string' && !patch) {
      await (await import('../services/superRuntime.js')).approveActivity(req.user!.userId, slug, approve);
      return void res.json(await superView(req,slug));
    }
    const cfg = loadSpecialAgentsConfig().muse;
    const { total, ...prefs } = patch;
    if (slug === 'muse' && prefs.model !== undefined) assertUnmanaged({ modelId: prefs.model });
    if (total !== undefined && (!Number.isInteger(total) || total < 0 || total > 100000000))
      return void res.sendStatus(400);
    const scope=typeof prefs.project==='string' && prefs.project ?
      (await import('../services/superProject.js')).projectScope((await import('../tools/builtin/amadeus.js')).amadeusVaultPath(),prefs.project).scope:undefined;
    const next = state((s) => {
      bindIdentity(s,slug);
      updatePreferences(s, slug, slug === 'muse' ? { enabled: cfg.enabled, model: cfg.modelId, ...prefs } : prefs);
      if(scope)s.minds[slug].scope=scope;
    });
    const p = next.profiles[slug];
    if (slug === 'muse' || total !== undefined)
      saveSpecialAgentsConfig({
        muse: {
          ...(slug === 'muse' ? { enabled: p.enabled, modelId: p.model } : {}),
          ...(total !== undefined ? { maxTokensPerWindow: total } : {}),
        },
      });
    if (slug==='muse' && (prefs.model!==undefined || !p.enabled)) {
      clearMuseCache();
      (await import('../services/museHeartbeat.js')).resetHeartbeat();
    }
    (await import('../services/superRuntime.js')).cancelSuper(total!==undefined || prefs.life!==undefined || prefs.socialShare!==undefined ? undefined:slug);
    kickMuse();
    res.json(await superView(req,slug));
  } catch (e) {
    if (e instanceof MuseControlled) return void res.status(409).json({ error: e.code, detail: e.message, fields: e.fields });
    res.sendStatus(400);
  }
});

router.get('/agent/special/muse/runtime', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  if (parseRemoteOrigin(req.headers)) return void res.status(403).json({ detail: 'Only on this computer' });
  try {
    res.json({ rounds: await museRuntimeLog() });
  } catch {
    res.status(500).json({ detail: 'Muse runtime log unavailable' });
  }
});

// 最近几轮(面板「最近几轮」):只认本机 —— 带运行错误原文,远程投影本来就不回 lastError。
router.get('/agent/special/muse/rounds', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  if (parseRemoteOrigin(req.headers)) return void res.status(403).json({ detail: 'Only on this computer' });
  try {
    res.json({ rounds: await museRecentRounds(Number(req.query.limit) || 3) });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'rounds failed' });
  }
});

// 今日简报(11-08,Muse Space 方案 D 第一期):宿主画页用的有效布局。只认本机:回 Library 绝对路径、读的是本机文件。
router.get('/agent/special/muse/space', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  if (parseRemoteOrigin(req.headers)) return void res.status(403).json({ detail: 'Only on this computer' });
  try {
    res.json({ view: await museSpaceView() });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'space failed' });
  }
});

// 你在今日简报上的一下(摆放归你:写 <tangu home>/ui/muse-space.json,卜算子写不到)。冲突 / 不适用 / 摆放文件读坏 → 409 + 最新 view,宿主照它重画。
router.post('/agent/special/muse/space/placement', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  if (parseRemoteOrigin(req.headers)) return void res.status(403).json({ detail: 'Only on this computer' });
  const expectedRev = req.body?.expectedRev;
  const op = sanitizePlacementOp(req.body?.op);
  if (!Number.isInteger(expectedRev) || expectedRev < 0) return void res.status(400).json({ detail: 'expectedRev must be a non-negative integer' });
  if (!op) return void res.status(400).json({ detail: 'op is not a valid placement operation' });
  try {
    const r = await applyMusePlacement(expectedRev, op);
    if (r.ok) return void res.json({ view: r.view });
    res.status(409).json({ detail: r.detail, reason: r.reason, view: r.view });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'placement failed' });
  }
});

// 盯任务规则(manage_automation 工具写入;面板列表+删除)。nextRunAt 服务端权威计算(时区/补发语义都在引擎)。
router.get('/agent/special/muse/triggers', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    // 远程(手机经隧道等)读到的列表:模板来源只留 plugin / key / rev(商店来源只留 itemId / version / rev),本机参数与库路径不出去
    const remote = !!parseRemoteOrigin(req.headers);
    const list: MuseTrigger[] = (await loadTriggers()).map((t) => (remote && t.origin
      ? { ...t, origin: t.origin.kind === 'market'
        ? { kind: 'market' as const, itemId: t.origin.itemId, version: t.origin.version, rev: t.origin.rev }
        : { kind: 'plugin-template' as const, plugin: t.origin.plugin, key: t.origin.key, rev: t.origin.rev } } : t));
    // notice = 引擎侧**不停用**的暂时性状态位(库不符 / 表暂时读不到 / where 列按名解析不到);
    // 与 disabledReason 互补:那条是「已经停了,为什么」,这条是「还开着,但为什么不动」(H3)。
    // 暂停原因(触发源没了 / 电脑历史关了)现算,关掉的那一刻面板就写明,不等下一 tick。
    const notices = getAutomationNotices();
    const observed = new Map(await Promise.all(list.filter((t) => t.observe).map(async (t) => [t.id, await countObservedHits(t.id, t.observeSince)] as const)));
    res.json({ triggers: list.map((t) => {
      const notice = (t.enabled ? triggerUnmet(t) : null) ?? notices[t.id];
      return { ...t, rev: triggerRev(t), nextRunAt: nextRunAt(t), ...(notice ? { notice } : {}), ...(observed.has(t.id) ? { observeHits: observed.get(t.id) } : {}) };
    }) });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'triggers failed' });
  }
});

router.delete('/agent/special/muse/triggers/:id', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    const id = String(req.params.id || '');
    const ok = await removeTrigger(id);
    if (!ok) return res.status(404).json({ detail: 'trigger not found' });
    await dropCursors([id]).catch(() => {}); // 派生游标随规则一起走,否则 id 复用会捡到别人的快照
    res.json({ ok: true });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'delete trigger failed' });
  }
});

async function readPreviousTrigger(id: string): Promise<MuseTrigger | undefined> {
  const rules = await peekTriggers();
  if (!rules) throw new Error('Automation rules file is unreadable');
  return rules.find((rule) => rule.id === id);
}

// upsert 规则(桌面「自动化」构建器;校验与 manage_automation 工具共用)。HTTP 无 cwd → path 需绝对路径(~ 展开可用)。
// tool_call 步骤只在这条 UI 通道放行(allowToolCall:保存即人工预批);agent 经工具只能建 notify/agent_run。
// 插件种子规则(id `plugin:<插件id>:<key>`,宿主 ctx.automation.ensure 下发):**先读 id 再校验**——
// 插件规则 allowToolCall:false 且拒 agent_run(引擎侧兜底,不只靠宿主);id 不存在时按该 id 幂等创建(allowPluginCreate 只在这条路由开)。
router.post('/agent/special/muse/triggers', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    const body = req.body || {};
    const id = typeof body.id === 'string' && body.id.trim() ? body.id.trim() : undefined;
    const isPlugin = !!id && isPluginTriggerId(id);
    // 调用来源(H1):'user'=面板开关/构建器保存/manage_automation 这类**显式**操作;
    // 'plugin-ensure'=插件 ctx.automation.ensure 的幂等重放(每次 setup 全量重发)。
    // 只影响停用簿记(见 upsertTrigger 的 blockedEnable):重放不许开回 engine/user 关掉的规则。
    // 插件传不了这个字段 —— ensure 的 payload 由 pluginAutomation.buildPluginTriggerUpsert 整个重建,
    // 插件给的 rule 对象里多余的键一进一出即蒸发。
    const actor = body.actor === 'plugin-ensure' ? 'plugin-ensure' : body.actor === 'user' ? 'user' : undefined;
    const vaultPath = amadeusVaultPath();
    // 随包自动化模板:origin 只是出处记录,不当权限凭证。要人看过的模板草稿存成普通 w- 规则(带 origin 的请求只认非 plugin: id);
    // plugin: 前缀的规则一律照旧不许 agent_run / send_message(不看 origin、不看 actor)。
    let bodyOrigin: TriggerOrigin | undefined;
    if (body.origin !== undefined && body.origin !== null) {
      const po = parseOriginInput(body.origin, id);
      if (!po.ok) return res.status(400).json({ detail: po.error });
      bodyOrigin = po.value;
    }
    // 前置读无副作用(坏文件不改名搬走;是否新建、提交都在 upsertTrigger 的锁里对实际记录判)
    const prev = id ? await readPreviousTrigger(id) : undefined;
    if (bodyOrigin?.kind === 'market' && prev) {
      // 「换成新版」:启停沿用原规则(没写 enabled 就不当成「开」);库沿用原绑定,当前库不是它就拒,让用户切回去再换
      if (body.enabled === undefined) body.enabled = prev.enabled;
      const bound = (prev.cond as { vault?: unknown }).vault;
      if (typeof bound === 'string' && bound && (vaultPath ?? '') !== bound) return res.status(409).json({ error: 'vault-mismatch', detail: 'This rule is bound to another vault; switch back to it first' });
    }
    // 插件的规则(plugin: id,或带模板来源的)可以带 tool_call,但只许那个插件自己的 automationSafe 工具(和执行时的归属核对同一口径;
    // 来源在这里只收紧、不放行)。plugin: 前缀的 ensure 重放照旧不许 tool_call。
    // 商店来源(origin.kind='market')不归任何插件:照普通用户规则判(用户在构建器里看过、存下 = 预批)。
    const templatePlugin = (o: TriggerOrigin | undefined): string | undefined => (o?.kind === 'plugin-template' ? o.plugin : undefined);
    const idPlugin = isPlugin ? id!.split(':')[1] : templatePlugin(bodyOrigin) ?? templatePlugin(prev?.origin);
    const v = validateTriggerInput(body, { allowToolCall: !isPlugin || actor !== 'plugin-ensure', vaultPath: vaultPath ?? undefined });
    if (!v.ok) return res.status(400).json({ detail: v.error });
    if (v.value.agentSlug && !(await getAgent(v.value.agentSlug))) {
      return res.status(400).json({ detail: `agent "${v.value.agentSlug}" 不存在` });
    }
    if (isPlugin && (v.value.agentSlug || v.value.actions?.some((a) => a.type === 'agent_run' || a.type === 'send_message'))) {
      return res.status(400).json({ detail: '插件规则不能起 agent run 或以 Agent 身份发消息' });
    }
    const senderActions = v.value.actions === undefined ? prev?.actions : v.value.actions;
    if (v.value.enabled || !prev) {
      for (const a of senderActions ?? []) {
        if (a.type !== 'send_message') continue;
        const error = await automationSenderError(a);
        if (error) return res.status(400).json({ detail: error });
      }
    }
    for (const a of v.value.actions || []) {
      if (a.type === 'agent_run' && !(await getAgent(a.agentSlug))) {
        return res.status(400).json({ detail: `agent "${a.agentSlug}" 不存在` });
      }
      if (a.type !== 'tool_call') continue;
      // 插件规则里原样留着的步骤只在「关掉」时不再验:关规则 / 插件停用逐条关时工具可能已经不在了,关规则永远不许被挡住
      // (执行器到点按实际解析到的实现核归属,不是本插件的就停用并说明)。
      if (idPlugin && !v.value.enabled && prev?.actions?.some((p) => JSON.stringify(p) === JSON.stringify(a))) continue;
      if (!isAutomationTool(a.tool)) {
        return res.status(400).json({ detail: `工具 "${a.tool}" 不可作自动化动作(不在白名单且未声明 automationSafe)` });
      }
      if (idPlugin && !pluginAutomationSafeTools(idPlugin).includes(a.tool)) {
        return res.status(400).json({ detail: `tool_call step "${a.tool}" is not an automation-safe tool of this plugin` });
      }
    }
    // 监听列不能是公式/引用/投影列:它们的值不落盘,游标恒空 → 规则一次都不会触发(桌面构建器已经过滤,
    // 这是引擎侧的对等闸,兜住手改/插件/别的客户端)。
    // ⚠️ H2(2026-09-02):预检**只挂在「让规则更活跃」的那几条路上** —— 新建 / cond 实质变化 / 本次要置为 enabled:true。
    // 从前对**每一次** POST 都跑,而面板启停就是整量 upsert:一条监听列后来被改成公式列的规则,连「关掉」都被 400 挡回,
    // 用户无法停用它。更糟的是 pluginStore 禁用插件时逐条 upsert 成 enabled:false 走同一条路由,而那边的待停用重放
    // **刻意不封顶**(关不掉 = 用户以为停了、引擎里照跑),400 会让它无限重试成风暴。
    // **关规则永远不许被预检挡住。**
    // 判据单源在 museTriggers.needsWatchColPrecheck(那里有断言;内联一份 = 两处会漂)。
    if (vaultPath && needsWatchColPrecheck(prev, v.value)) {
      const badCol = await precheckWatchCols(v.value.cond, (rel) => readDbOrNull(rel, vaultPath) as Promise<DbLike | null>, vaultPath);
      if (badCol) return res.status(400).json({ detail: badCol });
    }
    // ⚠️ 游标作废(cond 换了 / 停用→启用)的**唯一真源在 upsertTrigger**,且跑在 saveTriggers **之前**。
    // 这里从前还有一份「保存后再 dropCursors」的双保险 —— 顺序是反的(规则先上线、游标后清,中间任何一次
    // evaluate 都会把积压打出去),而且它兜不住换表那类身份变化(drain 的 setCursors 会把删掉的键合并写回)。
    // 真正与时序无关的防线是读端 museTriggers.cursorMismatch(游标自证 path/event/vault/cols)。
    const expectedRev = typeof body.expectedRev === 'string' && body.expectedRev ? body.expectedRev : undefined;
    // 带 origin:服务端核模板在、版本对得上,补全 origin(参数类型、库),比出是否改过草稿;新建还是「换成新版」的提交、
    // 同一模板只一条实例、已存的是不是同一份模板,都在 upsertTrigger 的锁里对实际记录判(严格读,坏文件拒绝、不新建)。
    let originOpts: { origin?: TriggerOrigin; createEdited?: boolean } = {};
    if (bodyOrigin) {
      const fo = await originForSave(bodyOrigin, v.value, await defaultTemplateEnv(), prev?.origin?.kind === 'plugin-template' ? prev.origin.vault : undefined);
      if (!fo.ok) return res.status(fo.status).json({ detail: fo.error, ...(fo.code ? { error: fo.code } : {}) });
      originOpts = { origin: fo.origin, createEdited: fo.edited };
    }
    const r = await upsertTrigger(v.value, id, { allowPluginCreate: isPlugin, actor, expectedRev, ...originOpts });
    if (!r.ok && r.gone) return res.status(409).json({ detail: 'This rule no longer exists' });
    if (!r.ok && r.conflict) return res.status(409).json({ ...(r.error === 'instance-exists' ? { error: 'instance-exists' } : {}), detail: r.error, trigger: { ...r.conflict, rev: triggerRev(r.conflict) } });
    if (!r.ok) return res.status(id && !isPlugin ? 404 : 400).json({ detail: r.error });
    if (r.created && !isPlugin && actor !== 'plugin-ensure') ledger.inc('daily_muse', 'ruleCreatedUser');
    kickMuse(); // 新/改规则尽快被下一次巡检评估
    res.json({ trigger: { ...r.trigger, rev: triggerRev(r.trigger) }, created: r.created });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'save trigger failed' });
  }
});

// 立即执行动作链(同一执行器,不动 lastFiredAt/enabled)。两种来源,闸不同:
//   origin='manual'(默认,面板试跑)—— 任意规则,**允许对已停用规则跑**(调试用);
//   origin='button'(Amadeus 按钮块点击)—— 只许 cond.type==='manual' 且 enabled 的规则。
// button 的两道闸是信任模型的一部分:笔记里的按钮只存 triggerId,若能点任意规则,按钮块就成了
// 「笔记内容可远程调用任意已存在自动化」的 RPC 面;限定 manual 类=只能点用户为按钮专门建的那种。
// 旧式 agentSlug 规则=直接起一次无人值守 run;Muse 唤醒类无独立动作,不支持。
router.post('/agent/special/automation/triggers/:id/fire', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    const id = String(req.params.id || '');
    const origin = req.body?.origin === 'button' ? 'button' : 'manual';
    const t = (await loadTriggers()).find((x) => x.id === id);
    if (!t) return res.status(404).json({ detail: 'trigger not found' });
    if (origin === 'button') {
      if (t.cond?.type !== 'manual') return res.status(400).json({ detail: '按钮只能触发「手动」类型的自动化' });
      if (!t.enabled) return res.status(409).json({ detail: '该自动化已停用' });
    }
    if (t.actions?.length) {
      // ⚠️ 必须走 fireTrigger(= runActions + advanceSelfCursors):直接 runActions 会丢掉 touched,
      // 「写自己盯的那张表」的规则点一次试跑,下一 tick 会把试跑写的行当成真事件再跑一遍整条链(M5)。
      const r = await fireTrigger(t, origin);
      // busy=上一次点击还在跑(单飞);409 让前端显示「正在执行」而不是伪装成失败。
      if (r.status === 'busy') return res.status(409).json({ detail: '上一次执行还没结束', status: 'busy' });
      return res.json({ ok: r.status === 'done', execId: r.execId, status: r.status, steps: r.steps });
    }
    if (t.agentSlug && t.agentSlug !== MUSE_AGENT_SLUG) {
      const ok = await launchUnattendedRun({ agentSlug: t.agentSlug, triggerKey: t.id, title: t.desc, message: automationMessage(t) });
      return res.json({ ok, status: ok ? 'launched' : 'busy' });
    }
    return res.status(400).json({ detail: 'Muse 唤醒类规则没有独立动作,不支持试跑' });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'fire failed' });
  }
});

/**
 * 唤醒巡检 —— 桌面写完一张 `.db` 后踢一下,让 db_changed 从「最多等 5 分钟」变成「约 2 秒」。
 * 刻意不收任何业务 payload:唤醒之后仍由引擎自己重读磁盘做权威判定,绝不信客户端传来的行内容
 * (否则「谁能发这个请求」就变成了「谁能伪造表格变化」)。调用方自己节流。
 */
router.post('/agent/special/automation/kick', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    // 电脑历史每次切 App 都来一下(主进程节流 5s):没有电脑类规则的用户不该为此跑整个 tick。
    if (req.body?.scope === 'computer') {
      const list = await loadTriggers().catch(() => undefined);
      if (!list) return void res.status(500).json({ ok: false, error: 'rules-unreadable' });
      if (!list.some((t) => t.enabled && getTriggerSource(t.cond?.type)?.eventSource === 'computer')) { res.json({ ok: true, skipped: true }); return; }
    }
    kickMuse();
    res.json({ ok: true });
  } catch (e) {
    sendInternalError(res, e, L('无法启动自动化检查', 'Failed to start automation check'));
  }
});

router.post('/agent/special/automation/plugin-triggers', authMiddleware, (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    registerPluginTrigger(String(req.body?.pluginId ?? ''), req.body?.trigger);
    res.json({ ok: true });
  } catch (e: any) { res.status(400).json({ error: 'bad_trigger', detail: e?.message }); }
});
router.delete('/agent/special/automation/plugin-triggers/:pluginId/:key', authMiddleware, (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  unregisterPluginTrigger(String(req.params.pluginId), String(req.params.key));
  res.json({ ok: true });
});
router.post('/agent/special/automation/plugin-triggers/:pluginId/:key/emit', authMiddleware, (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    emitPluginTrigger(String(req.params.pluginId), String(req.params.key), req.body?.payload);
    res.json({ ok: true });
  } catch (e: any) { res.status(404).json({ error: 'unknown_trigger', detail: e?.message }); }
});

// ── 插件随包自动化模板(plugins/automationTemplates.ts):只认这台电脑上的桌面引擎 ——
// 云端(hostExec=false)404、手机自带引擎(phoneMode)与经隧道 / 代理来的(远程来源头)403、不是回环直连的 403。
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
function ensureThisComputer(req: AuthRequest, res: any): boolean {
  if (!ensureLocal(res)) return false;
  if (phoneMode() || parseRemoteOrigin(req.headers) || !LOOPBACK.has(String(req.socket?.remoteAddress ?? ''))) {
    res.status(403).json({ ok: false, error: 'forbidden', detail: 'Only on this computer' });
    return false;
  }
  return true;
}
const templateKeyOk = (k: unknown): k is string => typeof k === 'string' && /^[a-z0-9][a-z0-9-]{0,62}$/.test(k);

router.get('/agent/special/automation/plugin-templates', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureThisComputer(req, res)) return;
  const plugin = String(req.query.plugin ?? '');
  if (!isTemplatePluginId(plugin)) return res.status(400).json({ detail: 'plugin must be a plugin id of lowercase letters, digits and hyphens' });
  try {
    // ?sync=0(设置页只用这个):纯读,不同步、不写盘;规则文件 / 暂停账读不出来 → 500,不当成「没有实例」。
    if (req.query.sync === '0') {
      const r = await readPluginTemplates(plugin, await defaultTemplateEnv());
      if (!r.ok) return res.status(500).json({ detail: r.error });
      return res.json(templateListBody(plugin, r.templates, r.rules, r.blocked, r.paused));
    }
    // 不带 sync=0:列表时同步一次(没变化不写),响应用同步那份快照。
    const sync = await syncPluginTemplates(plugin, await defaultTemplateEnv());
    if (sync.changed.length) kickMuse();
    if (sync.error || !sync.templates || !sync.rules) return res.status(500).json({ detail: sync.error ?? 'plugin templates failed' });
    res.json(templateListBody(plugin, sync.templates, sync.rules, sync.blocked, (await pausedPlugins()).has(plugin)));
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'plugin templates failed' });
  }
});

router.post('/agent/special/automation/plugin-templates/enable', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureThisComputer(req, res)) return;
  const body = req.body || {};
  const plugin = String(body.plugin ?? '');
  if (!isTemplatePluginId(plugin) || !templateKeyOk(body.key)) return res.status(400).json({ ok: false, error: 'bad-request', detail: 'plugin and key are required' });
  try {
    // 起 agent run / 以 agent 身份发消息的(代入后判)不在这里建:交回草稿,用户在构建器里看过再存成普通规则(带 origin)。
    const r = await enableTemplate(plugin, body.key, body.params, body.locale === 'zh' ? 'zh' : 'en', await defaultTemplateEnv(), typeof body.rev === 'string' ? body.rev : undefined);
    if (!r.ok) return res.status(r.status).json({ ok: false, error: r.error, ...(r.detail ? { detail: r.detail } : {}), ...(r.draft ? { draft: r.draft } : {}) });
    kickMuse();
    res.json({ ok: true, trigger: { ...r.trigger, rev: triggerRev(r.trigger) } });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: 'failed', detail: e?.message || 'enable template failed' });
  }
});

router.post('/agent/special/automation/plugin-templates/reset', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureThisComputer(req, res)) return;
  const body = req.body || {};
  const plugin = String(body.plugin ?? '');
  if (!isTemplatePluginId(plugin) || !templateKeyOk(body.key)) return res.status(400).json({ ok: false, error: 'bad-request', detail: 'plugin and key are required' });
  try {
    const r = await resetTemplateInstance(plugin, body.key, await defaultTemplateEnv(), {
      ...(typeof body.rev === 'string' ? { rev: body.rev } : {}),
      ...(typeof body.expectedRev === 'string' ? { expectedRev: body.expectedRev } : {}),
    });
    if (!r.ok) return res.status(r.status).json({ ok: false, error: r.error, detail: r.detail ?? r.error, ...(r.draft ? { draft: r.draft } : {}) });
    kickMuse();
    res.json({ ok: true, trigger: { ...r.trigger, rev: triggerRev(r.trigger) } });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: 'failed', detail: e?.message || 'reset template failed' });
  }
});

// 只读草稿(主窗口打开模板草稿只经它):什么都不建、不改,交回代入后的规则输入(带解析出的库)。
router.post('/agent/special/automation/plugin-templates/draft', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureThisComputer(req, res)) return;
  const body = req.body || {};
  const plugin = String(body.plugin ?? '');
  if (!isTemplatePluginId(plugin) || !templateKeyOk(body.key) || typeof body.rev !== 'string') return res.status(400).json({ ok: false, error: 'bad-request', detail: 'plugin, key and rev are required' });
  try {
    const r = await draftTemplate(plugin, body.key, body.params, body.rev, body.locale === 'zh' ? 'zh' : 'en', await defaultTemplateEnv());
    if (!r.ok) return res.status(r.status).json({ ok: false, error: r.error, ...(r.detail ? { detail: r.detail } : {}) });
    res.json({ ok: true, draft: r.draft, needsReview: r.needsReview });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: 'failed', detail: e?.message || 'template draft failed' });
  }
});

// 商店自动化条目的只读草稿(「添加到自动化」只经它):模板来自商店条目详情,按插件模板同一套校验与代入;什么都不建、不改。
// 草稿带解析出的库与 origin(kind:'market'),构建器存成普通 w- 规则;origin 不放行任何东西。
router.post('/agent/special/automation/template-draft', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureThisComputer(req, res)) return;
  const body = req.body || {};
  try {
    const r = draftMarketTemplate(body.template, body.params, body.source, body.locale === 'zh' ? 'zh' : 'en', await defaultTemplateEnv());
    if (!r.ok) return res.status(r.status).json({ ok: false, error: r.error, ...(r.detail ? { detail: r.detail } : {}) });
    res.json({ ok: true, draft: r.draft, needsReview: r.needsReview, missing: r.missing });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: 'failed', detail: e?.message || 'template draft failed' });
  }
});

// 商店只查带来源的规则摘要。和普通列表一样，读不出就返回 500，但商店查询只读，单账号也不另存副本。
router.get('/agent/special/automation/market-rules', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureThisComputer(req, res)) return;
  try {
    const rules = (await loadTriggersStrict()).filter((t) => t.origin?.kind === 'market').map((t) => {
      const o = t.origin as MarketOrigin;
      const vault = (t.cond as { vault?: unknown }).vault;
      return { id: t.id, ruleRev: triggerRev(t), itemId: o.itemId, version: o.version, rev: o.rev, enabled: t.enabled, observe: !!t.observe, ...(typeof vault === 'string' && vault ? { vault } : {}), ...(o.params ? { params: o.params } : {}) };
    });
    res.json({ ok: true, rules });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: 'rules-unreadable', detail: e?.message || 'rules unreadable' });
  }
});

// 「发布到商店」:一条规则导出成模板格式(只读;规则文件读不出来 = 500,不当成没有这条)。
router.post('/agent/special/automation/export', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureThisComputer(req, res)) return;
  const id = typeof req.body?.id === 'string' ? req.body.id : '';
  if (!id) return res.status(400).json({ ok: false, error: 'bad-request', detail: 'id is required' });
  try {
    const t = (await loadTriggersStrict()).find((x) => x.id === id);
    if (!t) return res.status(404).json({ ok: false, error: 'not-found', detail: 'This rule no longer exists' });
    const r = exportRuleTemplate(t);
    if (!r.ok) return res.status(400).json({ ok: false, error: r.error, detail: r.detail });
    res.json({ ok: true, template: r.template, replaced: r.replaced, ...(r.maxParams ? { maxParams: r.maxParams } : {}) });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: 'failed', detail: e?.message || 'export failed' });
  }
});

// 设置页「自动化」组的开关:只翻一条模板实例的 enabled(用户语义),不碰内容、不记 edited。规则不在了 / 不是这份模板的 → 409,不重建。
router.post('/agent/special/automation/plugin-templates/set-enabled', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureThisComputer(req, res)) return;
  const body = req.body || {};
  const plugin = String(body.plugin ?? '');
  const id = typeof body.id === 'string' ? body.id : '';
  if (!isTemplatePluginId(plugin) || !templateKeyOk(body.key) || !id || typeof body.enabled !== 'boolean') {
    return res.status(400).json({ ok: false, error: 'bad-request', detail: 'id, plugin, key and enabled are required' });
  }
  try {
    if (body.enabled) {
      // 打开 = 让规则更活跃:和规则保存同一套闸(以 Agent 身份发消息的发件人、监听列预检),按现在存着的那份判
      const prev = await readPreviousTrigger(id);
      for (const a of prev?.actions ?? []) {
        if (a.type !== 'send_message') continue;
        const error = await automationSenderError(a);
        if (error) return res.status(400).json({ ok: false, error: 'invalid-rule', detail: error });
      }
      const vault = (prev?.origin?.kind === 'plugin-template' ? prev.origin.vault : undefined) ?? (prev?.cond as { vault?: string } | undefined)?.vault;
      const env = await defaultTemplateEnv();
      if (prev && vault && env.precheck) {
        const bad = await env.precheck({ ...prev, enabled: true } as unknown as Parameters<NonNullable<typeof env.precheck>>[0], vault, prev);
        if (bad) return res.status(400).json({ ok: false, error: 'invalid-rule', detail: bad });
      }
    }
    const r = await setTemplateInstanceEnabled(id, plugin, body.key, body.enabled);
    if (!r.ok) return res.status(409).json({ ok: false, error: 'rule-gone', detail: 'This rule no longer exists' });
    if (r.trigger.enabled) kickMuse();
    res.json({ ok: true, trigger: { ...r.trigger, rev: triggerRev(r.trigger) }, pausedByPlugin: !!r.trigger.pausedByPlugin });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: 'failed', detail: e?.message || 'switching the rule failed' });
  }
});

// 插件停用 / 启用:只翻该插件模板实例(按 origin.plugin,含 w- id)的开关,不整量重存,先记暂停账(见 setTemplateInstancesEnabled)。
// seq = 界面点下去那一刻的毫秒时间戳:同一插件只认 ≥ 见过的最大值,旧的回 409 stale-seq、不执行(界面据此销账)。
const templatesSwitch = (on: boolean) => async (req: AuthRequest, res: any) => {
  if (!ensureThisComputer(req, res)) return;
  const plugin = String(req.body?.plugin ?? '');
  const seq = req.body?.seq;
  if (!isTemplatePluginId(plugin) || typeof seq !== 'number' || !Number.isFinite(seq) || seq < 0) {
    return res.status(400).json({ ok: false, error: 'bad-request', detail: 'plugin and seq are required' });
  }
  try {
    const ids = await setTemplateInstancesEnabled(plugin, on, seq);
    if (ids.length && on) kickMuse();
    res.json({ ok: true, ids });
  } catch (e: any) {
    if (e instanceof StalePluginSeq) return res.status(409).json({ ok: false, error: 'stale-seq', detail: 'A newer switch of this plugin already happened' });
    res.status(500).json({ ok: false, error: 'failed', detail: e?.message || 'switching templates failed' });
  }
};
router.post('/agent/special/automation/plugin-templates/pause', authMiddleware, templatesSwitch(false));
router.post('/agent/special/automation/plugin-templates/resume', authMiddleware, templatesSwitch(true));

// 触发源目录(自动化画布的类型菜单直接从这里出)。电脑那组:本平台没有电脑历史 = 不给(Linux);关着 = 给但 available:false,界面灰掉。
router.get('/agent/special/automation/sources', authMiddleware, async (_req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    const supported = process.platform === 'darwin' || process.platform === 'win32';
    const sources = listTriggerSources()
      .filter((s) => supported || !s.requires?.includes('computer_history'))
      .map((s) => {
        const reason = triggerUnmet({ cond: { type: s.id } as MuseTrigger['cond'] });
        return { id: s.id, group: s.group, name: s.name, params: s.params, requires: s.requires ?? [], eventSource: s.eventSource, defaultCooldownHours: s.defaultCooldownHours, timed: !!s.timed, available: !reason, ...(reason ? { reason } : {}) };
      });
    res.json({ sources });
  } catch (e) {
    sendInternalError(res, e, L('无法读取触发源列表', 'Failed to list trigger sources'));
  }
});

// 动作目录:tool_call 步骤选择器的数据源(白名单内置 + automationSafe 插件工具;参数 JSON schema 供表单生成)。
router.get('/agent/special/automation/actions', authMiddleware, async (_req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    const ctx: ToolContext = { userId: 'local', sessionId: 'catalog', appId: deps().profile.appId, execMode: 'host' };
    const tools = [];
    for (const [name, t] of resolveTools(deps().profile, ctx)) {
      if (!isAutomationTool(name)) continue;
      tools.push({
        name,
        description: String(t.definition?.function?.description || '').split('\n')[0].slice(0, 200),
        parameters: t.definition?.function?.parameters || { type: 'object', properties: {} },
        // 'edit'(写文件档)和 write_file 一样不标危险;跑命令档与每次都问的才标
        dangerous: name === 'run_bash' || ['command', 'always'].includes(declaredApproval(name) ?? ''),
      });
    }
    res.json({ tools });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'actions catalog failed' });
  }
});

// 执行账本(动作链规则的「触发记录」;agent run 类记录仍走 automation/runs)。
router.get('/agent/special/automation/executions/:executionId/runs/:runId', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  res.set('Cache-Control', 'private, no-store');
  try {
    const reply = await executionReply(req.query.triggerId, req.params.executionId, req.params.runId);
    if (!reply) { res.sendStatus(404); return; }
    res.json(reply);
  } catch { res.sendStatus(503); }
});
router.get('/agent/special/automation/executions', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    const triggerId = typeof req.query.triggerId === 'string' && req.query.triggerId ? req.query.triggerId : undefined;
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
    res.json({ executions: await listExecutions(triggerId, limit) });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'executions failed' });
  }
});

// agent 自动化常驻会话列表(右栏「触发记录」定位 sessionId;triggerId 可选过滤)。
router.get('/agent/special/automation/sessions', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    const triggerId = typeof req.query.triggerId === 'string' && req.query.triggerId ? req.query.triggerId : undefined;
    res.json({ sessions: await listAutomationSessions(triggerId) });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'automation sessions failed' });
  }
});

// ── Agent 日程(agents/<slug>/CALENDAR.db;manage_schedule 工具同源) ──────────

// 全 agent 日程聚合(桌面 Calendar 合成只读源 + 自动化 Space「Agent 日程」组;只含有文件的 agent)。
router.get('/agent/special/schedule', authMiddleware, async (_req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    const schedules: { slug: string; name: string; db: unknown; entries: unknown[] }[] = [];
    for (const a of await listAgents()) {
      const db = await loadSchedule(a.slug);
      if (db) schedules.push({ slug: a.slug, name: a.name, db, entries: entriesOf(db) });
    }
    res.json({ schedules });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'schedule failed' });
  }
});

// upsert 日程条目(带 id 改/无 id 建;校验与 manage_schedule 工具共用)。muse 的 auto 条目 = 自触发 / Track
// (任务卡「交给 Muse 追踪」就打到这里,slug=muse),到期由 muse.ts 回灌进 Muse 周期,不走 automation 会话。
router.post('/agent/special/schedule/:slug/entries', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    const slug = String(req.params.slug || '');
    const def = isValidSlug(slug) ? await getAgent(slug) : null;
    if (!def) return res.status(404).json({ detail: `agent "${slug}" 不存在` });
    const body = req.body || {};
    const v = validateEntryInput(body, { slug });
    if (!v.ok) return res.status(400).json({ detail: v.error });
    const id = typeof body.id === 'string' && body.id.trim() ? body.id.trim() : undefined;
    const r = await upsertEntry(slug, v.value, id, def.name);
    if (!r.ok) return res.status(id ? 404 : 400).json({ detail: r.error });
    kickMuse(); // auto 条目尽快被下一次巡检评估
    res.json({ entry: r.entry, created: r.created });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'save schedule entry failed' });
  }
});

router.delete('/agent/special/schedule/:slug/entries/:id', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    const slug = String(req.params.slug || '');
    if (!isValidSlug(slug)) return res.status(404).json({ detail: 'agent not found' });
    const ok = await removeEntry(slug, String(req.params.id || ''));
    if (!ok) return res.status(404).json({ detail: 'entry not found' });
    res.json({ ok: true });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'delete schedule entry failed' });
  }
});

// 反馈行(任务卡「在此/新会话/交给 Muse/忽略」等用户动作):与 TODO 处理同一条 [feedback] 通道,下周期 read_log 即见。
router.post('/agent/special/muse/feedback', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  let text: string | undefined;
  try {
    text = String(req.body?.text || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  } catch {
    text = undefined;
  }
  if (!text) return res.status(400).json({ detail: 'text required' });
  try {
    await appendMuseFeedback(req.user!.userId, `[feedback] ${text}`);
    res.json({ ok: true });
  } catch (e) {
    sendInternalError(res, e, L('无法保存反馈', 'Failed to save feedback'));
  }
});

// ── 新对话页的开场建议(muse_starters;方案 docs/ToBeImproved/Muse预制提示词方案_2026-10-25) ──
router.get('/agent/special/muse/starters', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    const m = loadSpecialAgentsConfig().muse;
    if (!m.enabled || !m.chatStarters) return res.json({ starters: [] });
    res.json({ starters: await listActiveStarters(req.user!.userId) });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'starters failed' });
  }
});

router.patch('/agent/special/muse/starters/:id', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  const status = req.body?.status;
  if (status !== 'dismissed' && status !== 'used') return res.status(400).json({ detail: 'status must be dismissed or used' });
  try {
    const userId = req.user!.userId;
    const text = await markStarter(userId, String(req.params.id), status);
    if (text === null) return res.status(409).json({ detail: 'starter is not active' });
    ledger.inc('daily_muse', status === 'used' ? 'starterUsed' : 'starterDismissed');
    if (status === 'dismissed' && req.body?.mute) ledger.inc('daily_muse', 'starterMuted');
    const quoted = `"${text.replace(/\s+/g, ' ').slice(0, 200)}"`;
    void appendMuseFeedback(userId, status === 'used'
      ? `[feedback] chat starter ${quoted} used by user`
      : `[feedback] chat starter ${quoted} dismissed by user${req.body?.mute ? '; the user asked not to be suggested this kind of thing again' : ''}`);
    res.json({ ok: true });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'starter update failed' });
  }
});

// ── 自动化首页的任务建议(muse_automation_suggestions;方案 docs/ToBeImproved/自动化任务建议方案_2026-11-22) ──
const SUGGESTION_REASONS = ['irrelevant', 'timing', 'exists', 'less'] as const;
router.get('/agent/special/muse/automation-suggestions', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    const m = loadSpecialAgentsConfig().muse;
    if (!m.enabled || !m.automationSuggestions) return res.json({ suggestions: [] });
    res.json({ suggestions: await listActiveSuggestions(req.user!.userId) });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'suggestions failed' });
  }
});

router.patch('/agent/special/muse/automation-suggestions/:id', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  const status = req.body?.status;
  if (status !== 'dismissed' && status !== 'used') return res.status(400).json({ detail: 'status must be dismissed or used' });
  const reason = (SUGGESTION_REASONS as readonly string[]).includes(req.body?.reason) ? String(req.body.reason) : null;
  try {
    const userId = req.user!.userId;
    const title = await markSuggestion(userId, String(req.params.id), status);
    if (title === null) return res.status(409).json({ detail: 'suggestion is not active' });
    const quoted = `"${title.replace(/\s+/g, ' ').slice(0, 120)}"`;
    const why = reason === 'irrelevant' ? '; reason: not useful to them'
      : reason === 'timing' ? '; reason: wrong timing'
      : reason === 'exists' ? '; reason: they already have this'
      : reason === 'less' ? '; the user asked for fewer suggestions like this' : '';
    void appendMuseFeedback(userId, status === 'used'
      ? `[feedback] automation suggestion ${quoted} saved as a rule by user`
      : `[feedback] automation suggestion ${quoted} dismissed by user${why}`);
    res.json({ ok: true });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'suggestion update failed' });
  }
});

// 对话里主动推荐过的商店插件:读状态与回应。只改这一个插件的一行状态,对远端放行(手机上点「不感兴趣」)。
router.get('/agent/store/offers', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    const ids = String(req.query.ids || '').split(',').filter(marketplaceId);
    res.json({ offers: await offerStates(req.user!.userId, ids) });
  } catch (e: any) { res.status(500).json({ detail: e?.message || 'offers failed' }); }
});
router.post('/agent/store/offers/:id', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  const action = req.body?.action;
  if (!marketplaceId(req.params.id) || (action !== 'dismiss' && action !== 'undo' && action !== 'installed')) return res.status(400).json({ detail: 'invalid offer action' });
  try {
    const status = await answerOffer(req.user!.userId, req.params.id, action);
    if (!status) return res.status(404).json({ detail: 'offer not found' });
    res.json({ status });
  } catch (e: any) { res.status(500).json({ detail: e?.message || 'offer update failed' }); }
});

// 每周的推荐名单(services/storePicks.ts):商店首页的「为你推荐」和推荐设置。打开商店读一次,过期了在后台重做,下次打开才换上。
router.get('/agent/store/picks', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    const userId = req.user!.userId, on = storeSuggestionsOn();
    const version = String(req.query.version || ''), platform = String(req.query.platform || '');
    const { picks, madeAt } = await pagePicks(userId, version && platform ? { version, platform } : undefined);
    if (on) void refreshPicks(userId);
    res.json({ on, canTurnOn: !parseRemoteOrigin(req.headers), picks, madeAt, making: picksRunning(), model: await picksModelId().catch(() => ''), dismissed: await dismissedPlugins(userId) });
  } catch (e: any) { res.status(500).json({ detail: e?.message || 'store picks failed' }); }
});
router.post('/agent/store/picks/refresh', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try { res.json({ outcome: await refreshPicks(req.user!.userId, true) }); }
  catch (e: any) { res.status(500).json({ detail: e?.message || 'store picks failed' }); }
});
router.put('/agent/store/suggestions', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  if (typeof req.body?.on !== 'boolean') return res.status(400).json({ detail: 'on must be a boolean' });
  // 关在哪里都行;打开等于同意发送四类信息,只能在这台电脑上点
  if (req.body.on && parseRemoteOrigin(req.headers)) return res.status(403).json({ detail: 'turn suggestions on from the computer itself' });
  try { setStoreSuggestions(req.body.on); res.json({ on: storeSuggestionsOn() }); }
  catch (e: any) { res.status(500).json({ detail: e?.message || 'store suggestions failed' }); }
});
router.put('/agent/store/dismissed/:id', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  if (!marketplaceId(req.params.id) || typeof req.body?.dismissed !== 'boolean') return res.status(400).json({ detail: 'invalid plugin' });
  try {
    await (req.body.dismissed ? dismissPlugin : restorePlugin)(req.user!.userId, req.params.id);
    res.json({ dismissed: await dismissedPlugins(req.user!.userId) });
  } catch (e: any) { res.status(500).json({ detail: e?.message || 'store dismissal failed' }); }
});

// 私聊里的卡:读与点。点卡对远端放行(手机私聊同一张卡),客户端只传 action,改什么在引擎里定。
router.get('/agent/special/muse/cards', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    const cards = await listMuseCards(req.user!.userId, status, !!parseRemoteOrigin(req.headers));
    res.json({ cards });
  } catch (e: any) { res.status(500).json({ detail: e?.message || 'cards failed' }); }
});

router.get('/agent/special/muse/cards/:id', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    const card = await getMuseCard(req.user!.userId, req.params.id);
    if (!card || (card.payload.configProposal && (parseRemoteOrigin(req.headers) || !configVisible(card.payload))))
      return res.status(404).json({ detail: 'card not found' });
    res.json({ card });
  } catch (e: any) { res.status(500).json({ detail: e?.message || 'card failed' }); }
});

router.post('/agent/special/muse/cards/:id/decide', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    const b = req.body || {};
    const r = await decideMuseCard(req.user!.userId, req.params.id, String(b.action || ''), {
      messageId: typeof b.messageId === 'string' ? b.messageId : undefined,
      answers: b.answers && typeof b.answers === 'object' ? { when: String(b.answers.when || ''), pace: String(b.answers.pace || ''), focus: Array.isArray(b.answers.focus) ? b.answers.focus.map(String) : [] } : undefined,
      index: typeof b.index === 'number' ? b.index : undefined,
      expected: typeof b.expected === 'string' ? b.expected : undefined,
      remote: !!parseRemoteOrigin(req.headers),
      // 拒绝理由(帮助改进 P3):只是一个枚举,手机上点的也收;认不得的当没给
      reason: b.action === 'dismiss' ? museDismissReason(b.reason) : undefined,
    });
    if (!r.ok) return res.status(r.status).json({ error: r.error, detail: r.detail });
    if (r.card.kind === 'settings' && b.action === 'apply_config') {
      const key = r.card.payload.configProposal.key;
      if (['enabled', 'modelId', 'cacheKeepaliveMinutes', 'mode', 'addFolder', 'removeFolder'].includes(key)) {
        clearMuseCache();
        (await import('../services/museHeartbeat.js')).resetHeartbeat();
      }
      if (key === 'enabled' && r.card.payload.configProposal.value) void ensureMuseAgent().catch(() => {});
      const shared = key === 'maxTokensPerWindow' || key === 'tokenBudgetWindowHours';
      (await import('../services/superRuntime.js')).cancelSuper(shared ? undefined : 'muse');
    }
    if (r.card.kind === 'settings' && (b.action === 'apply_cloud' ||
        (b.action === 'apply_routine' && r.card.payload.routineProposal?.choice?.heartbeat_minutes !== undefined))) {
      (await import('../services/museHeartbeat.js')).resetHeartbeat();
      clearMuseCache();
    }
    if ((r.card.kind === 'settings' && b.action !== 'dismiss') || r.card.kind === 'intro') kickMuse(); // 心跳 / 作息变了:巡检节奏下一轮就跟上
    res.json({ ok: true, card: r.card, ...(r.trigger ? { trigger: r.trigger } : {}) });
  } catch (e: any) { res.status(500).json({ detail: e?.message || 'decide failed' }); }
});

// 改小结里的一条 = 往 Muse 的长期记忆写用户的原话,拒远端(同 /muse/feedback);上面的 decide 对远端放行,所以不收文本。
router.post('/agent/special/muse/cards/:id/summary-edit', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    const b = req.body || {};
    const r = await decideMuseCard(req.user!.userId, req.params.id, 'edit', {
      index: typeof b.index === 'number' ? b.index : undefined,
      expected: typeof b.expected === 'string' ? b.expected : undefined,
      text: typeof b.text === 'string' ? b.text : undefined,
    });
    if (!r.ok) return res.status(r.status).json({ error: r.error, detail: r.detail });
    res.json({ ok: true, card: r.card });
  } catch (e: any) { res.status(500).json({ detail: e?.message || 'edit failed' }); }
});

// 主动消息下面的「有用 / 少来点这种」(磨合期两周)。和 /muse/feedback 同一条 [feedback] 通道,但只收一个枚举 + 消息 id、行文引擎自己拼:
// 这条对远端放行(手机私聊同一排按钮),而 /muse/feedback 收任意文本、拒远端 —— 那是往自治 Agent 的 LOG 里写字。
router.post('/agent/special/muse/messages/:id/feedback', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  const verdict = String(req.body?.verdict || '');
  if (verdict !== 'up' && verdict !== 'down') return res.status(400).json({ detail: 'verdict must be up or down' });
  try {
    if (!(await recordMessageFeedback(req.user!.userId, req.params.id, verdict))) return res.status(404).json({ detail: 'message not found' });
    res.json({ ok: true });
  } catch (e: any) { res.status(500).json({ detail: e?.message || 'feedback failed' }); }
});

// ── 异步审批(pending_approvals;Muse ask/agent 档的越界动作) ──────────────


router.get('/agent/special/approvals', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    const status = typeof req.query.status === 'string' && req.query.status ? req.query.status : undefined;
    const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 100));
    res.json({ approvals: await listApprovals(req.user!.userId, status, limit) });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'approvals failed' });
  }
});

router.get('/agent/special/approvals/:id', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    const row = await getApproval(req.user!.userId, String(req.params.id || ''));
    if (!row) return res.status(404).json({ detail: 'approval not found' });
    res.json({ approval: row });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'approval failed' });
  }
});

/** 远端(x-forsion-remote)答异步审批时带的 note 一律丢掉(M1A 复审 P1):拒绝时 note 原样进该 Agent 的每日日志
 *  (`[approval] rejected by user: … — note`),随后叫醒 Muse —— Muse 每周期先 read_log、专看 [approval] 行,普通 Agent 的 LOG
 *  还经活动摘要进 Muse 周期提示词。等于远端写一条日志,而 log_event 与 POST /agent/log 对远端本就硬拒。批准时 note 只落行里,
 *  同样不收(远端的决定照常生效,只是不带附言)。 */
function remoteSafeNote(remote: boolean, note: unknown): string | undefined {
  return remote ? undefined : (note as string | undefined); // 本机照旧原样传(decideApproval 自己 displayText 截断)
}

router.post('/agent/special/approvals/:id/approve', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  // 契约 C9:异步审批只有 approve / reject 两个动作(没有「总允许」);远端夹带 argsOverride → 400。
  if (remoteArgsOverrideRejected(req.headers, req.body)) return res.status(400).json(remoteArgsOverrideBody);
  try {
    // P1 · K3(方案 §6.3):排队的受保护路径写入(凭据 / ~/.forsion 配置)只在执行设备本机批准;远端只能拒绝(reject 不拦)。
    const remote = !!parseRemoteOrigin(req.headers);
    if (remote) {
      const row = await getApproval(req.user!.userId, String(req.params.id || ''));
      let kind: unknown;
      try { kind = row?.reason ? JSON.parse(String(row.reason))?.kind : undefined; } catch { kind = undefined; }
      if (kind === 'protected') return res.status(403).json(APPROVAL_LOCAL_ONLY_BODY);
    }
    const r = await decideApproval(String(req.params.id || ''), req.user!.userId, 'approve', 'user', remoteSafeNote(remote, req.body?.note));
    if (!r.ok) return res.status(r.status ? 409 : 404).json({ detail: r.error, status: r.status });
    res.json({ ok: true, status: r.status, result: r.result });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'approve failed' });
  }
});

router.post('/agent/special/approvals/:id/reject', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  if (remoteArgsOverrideRejected(req.headers, req.body)) return res.status(400).json(remoteArgsOverrideBody);
  try {
    const r = await decideApproval(String(req.params.id || ''), req.user!.userId, 'reject', 'user', remoteSafeNote(!!parseRemoteOrigin(req.headers), req.body?.note));
    if (!r.ok) return res.status(r.status ? 409 : 404).json({ detail: r.error, status: r.status });
    res.json({ ok: true, status: r.status });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'reject failed' });
  }
});

// Muse Library 目录树(桌面 Agent Space 左栏)。routes/agents.ts 的 /library 是扁平的(拒子目录),
// Journal/ 与草稿子目录需要递归;只列相对路径与大小,不读内容(内容走 fs 读接口/ /library/file)。
router.get('/agent/special/muse/library', authMiddleware, async (_req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    const root = museLibraryDir();
    const out: { path: string; size: number; mtime: number; dir: boolean }[] = [];
    const walk = async (dir: string, rel: string, depth: number): Promise<void> => {
      if (depth > 6 || out.length >= 2000) return;
      let entries: import('node:fs').Dirent[] = [];
      try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (out.length >= 2000) return; // 帽子要在循环里也管用:一个 5000 文件的宽目录不能靠入口那一次检查兜住
        if (e.name.startsWith('.')) continue;
        const relPath = rel ? `${rel}/${e.name}` : e.name;

        if (e.isDirectory()) { out.push({ path: relPath, size: 0, mtime: 0, dir: true }); await walk(path.join(dir, e.name), relPath, depth + 1); continue; }
        if (!e.isFile()) continue;
        try {
          const st = await fs.stat(path.join(dir, e.name));
          out.push({ path: relPath, size: st.size, mtime: st.mtimeMs, dir: false });
        } catch { /* 竞态删除 */ }
      }
    };
    await walk(root, '', 0);
    res.json({ root, files: out });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'library failed' });
  }
});

/** Library 单文件读取上限:Space 是拿来渲染的,再大就该自己分页 / 摘要,不该整份塞进渲染进程。 */
const LIBRARY_READ_MAX = 1024 * 1024;

// 读 Library 里一个文件(2026-09-27,Muse 自建 Space 的 ctx.agent.library.read)。只认 Library 内的普通文件:
// 相对路径、不含 `..`、不读隐藏段(与目录树同口径);realpath 之后仍须在 Library 内 —— 软链指出去的一律不认。
router.get('/agent/special/muse/library/file', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    const rel = String(req.query.path || '').trim();
    const segs = rel.split(/[\\/]/);
    if (!rel || path.isAbsolute(rel) || segs.some((seg) => !seg || seg === '..' || seg.startsWith('.'))) {
      return res.status(400).json({ detail: 'path must be a relative path inside the Library' });
    }
    const root = museLibraryDir();
    let realRoot: string;
    let real: string;
    try {
      realRoot = await fs.realpath(root);
      real = await fs.realpath(path.resolve(root, rel));
    } catch {
      return res.status(404).json({ detail: 'not found' });
    }
    if (!real.startsWith(realRoot + path.sep)) return res.status(403).json({ detail: 'outside the Library' });
    // 软链落到 Library 里的隐藏文件(public.md → .secret)也不认:隐藏段按**解析后**的真实路径再查一遍
    if (path.relative(realRoot, real).split(path.sep).some((seg) => seg.startsWith('.'))) return res.status(403).json({ detail: 'hidden file' });
    // 校验与读取之间换成软链(TOCTOU):O_NOFOLLOW 打开、大小与内容都走同一个句柄 —— 读到的就是刚才校验过的那个文件。
    const fh = await fs.open(real, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0)).catch(() => null);
    if (!fh) return res.status(404).json({ detail: 'not found' });
    try {
      const st = await fh.stat();
      if (!st.isFile()) return res.status(404).json({ detail: 'not a file' });
      // 中间目录在 realpath 与 open 之间被换成软链(O_NOFOLLOW 只管最后一段):打开之后再解析一次,
      // 仍须落在 Library 内、不含隐藏段,且与打开的是同一个文件(dev+ino)—— 换过去又换回来也对不上号。
      const again = await fs.realpath(real).catch(() => '');
      const st2 = again ? await fs.stat(again).catch(() => null) : null;
      if (!again.startsWith(realRoot + path.sep) || path.relative(realRoot, again).split(path.sep).some((seg) => seg.startsWith('.'))
        || !st2 || st2.dev !== st.dev || st2.ino !== st.ino) {
        return res.status(403).json({ detail: 'outside the Library' });
      }
      if (st.size > LIBRARY_READ_MAX) return res.status(413).json({ detail: `file too large (> ${LIBRARY_READ_MAX} bytes)` });
      // 固定只读到上限 +1 字节、循环读到 EOF 或读满:stat 之后文件还在长(Muse 正往里追加)既不会整份读进内存,
      // 也不会按旧大小截成半截还回 200(Codex 09-27)
      const buf = Buffer.alloc(LIBRARY_READ_MAX + 1);
      let n = 0;
      while (n < buf.length) {
        const { bytesRead } = await fh.read(buf, n, buf.length - n, n);
        if (!bytesRead) break;
        n += bytesRead;
      }
      if (n > LIBRARY_READ_MAX) return res.status(413).json({ detail: `file too large (> ${LIBRARY_READ_MAX} bytes)` });
      res.json({ path: rel, content: buf.subarray(0, n).toString('utf8'), size: n, mtime: st.mtimeMs });
    } finally {
      await fh.close().catch(() => {});
    }
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'library read failed' });
  }
});

// 某会话的历次运行(muse 会话与自动化会话通用;只回自动化相关 kind,防任意会话被枚举 run 元数据)。

router.get('/agent/special/automation/runs', authMiddleware, async (req: AuthRequest, res) => {
  if (!ensureLocal(res)) return;
  try {
    const sessionId = String(req.query.sessionId || '');
    if (!sessionId) return res.status(400).json({ detail: 'sessionId required' });
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
    // 会话必须是请求者自己的:muse 会话要展开成该用户全部 muse 会话的运行,不校验归属就能拿别人的 id 读别人的历史
    const own = await query<any[]>(
      `SELECT kind, user_id FROM chat_sessions WHERE id = ? AND user_id = ? AND kind IN ('muse', 'automation') LIMIT 1`,
      [sessionId, req.user!.userId],
    );
    if (!own.length) return res.status(404).json({ detail: 'session not found' });
    // Muse 每个周期一个新会话(09-27):它的「历次运行」要跨该用户全部 muse 会话列,只按传进来的会话列就只剩最近一次。
    const rows = own[0].kind === 'muse'
      ? await query<any[]>(
        `SELECT r.id, r.status, r.tokens_total, r.error, r.created_at, r.updated_at FROM agent_runs r
         JOIN chat_sessions s ON s.id = r.session_id
         WHERE s.kind = 'muse' AND s.user_id = ? ORDER BY r.created_at DESC LIMIT ${limit}`,
        [own[0].user_id],
      )
      : await query<any[]>(
        `SELECT id, status, tokens_total, error, created_at, updated_at FROM agent_runs
         WHERE session_id = ? ORDER BY created_at DESC LIMIT ${limit}`,
        [sessionId],
      );
    res.json({ runs: rows || [] });
  } catch (e: any) {
    res.status(500).json({ detail: e?.message || 'automation runs failed' });
  }
});

export default router;
