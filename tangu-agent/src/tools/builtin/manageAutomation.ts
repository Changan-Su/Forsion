import { scheduleTime } from '../../services/agentSchedule.js';
import { splitZone } from '../../contracts/requestZone.js';
/**
 * manage_automation(原 muse_watch)—— 在任意聊天里管理自动化规则:触发条件 × 动作链。
 *
 * 规则落 ~/.tangu/agents/muse/triggers.json,由 supervisor tick 零 token 评估(见 services/museTriggers.ts):
 * 命中 → 动作链(runActions)或旧式 agentSlug 无人值守 run,两者皆无则唤醒 Muse。
 * 可见性:本地限定(hostExec,照 inbox_send);不进 PLAN_MODE_TOOLS(写操作)。Muse 三档都看得见本工具:
 *   ask / agent 档 set = 只提规则卡(services/museCards,用户点「好」才建),只许直接提醒 / 通知 / 叫醒自己,list 之外别的动作都拒;
 *   auto 档直接建,工具结果提醒它在私聊里说一声。
 * 唤醒自己的规则:只有事件不是 Muse 自己造得出来的触发源(selfWakeSafe:电脑上 / 日历)才行,否则是自激回路,
 * Muse 自己的定时工作走 manage_schedule(回灌周期、过预算闸)。
 * **tool_call 步骤刻意不在本工具开放**(validateTriggerInput allowToolCall=false):
 * 聊天 agent 在 full-auto 下能自建规则,放开=自授权 run_bash 提权链;tool_call 只走桌面构建器(人工预批)。
 * 旧名 muse_watch 在 registry.executeTool 留静默别名(不进 defs/快照,只兜升级瞬间的存量调用)。
 * 审批(H1 控制面,见 approvals.controlPlaneCall):建 / 改 / 启用含 agent_run(或旧式 agent 简写)的规则 ——
 * 到点以 full-auto 无人值守跑 —— 在询问我批准 / 替我批准两档每次都问、不进「总允许」;本机 sandbox 会话里不论档位都问
 * (本工具 mode:'both',sandbox 会话也看得见)。list / remove / 纯停用(不同时改写 agent_run 链或旧式 agent)/
 * 纯 notify·db 动作链免批。改本工具的参数口径(enabled / agent / actions 的缺省语义)须同步那边的分类器。
 */
import type { ToolProvider } from '../toolRegistry.js';
import {
  loadTriggers,
  removeTrigger,
  validateTriggerInput,
  upsertTrigger,
  canObserve,
  condSummary,
  nextRunAt,
  evaluateTriggers,
  triggerRev,
  isPluginTriggerId,
  precheckWatchCols,
  MAX_ACTIONS,
  triggerUnmet,
  type MuseTrigger,
  type DbLike,
  type ValidatedTrigger,
} from '../../services/museTriggers.js';
import { getTriggerSource, listTriggerSources } from '../../services/triggerRegistry.js';
import { listMuseCards, postMuseCard } from '../../services/museCards.js';
import { readDbOrNull } from '../../services/amadeusDb.js';
import { dropCursors } from '../../services/dbCursors.js';
import { automationSenderError } from '../../services/automationMessage.js';
import { getAgent } from '../../agents/agentRegistry.js';
import { amadeusVaultPath } from './amadeus.js';
import { effectiveRemote, remoteManagementDenied } from '../../services/remoteOrigin.js';
import { ledger } from '../../services/telemetryLedger.js';

const MAX_PENDING_RULE_CARDS = 3;

/** 插件登记的触发源(没有就是空串,工具说明一个字不变)。只列校验过形状的 id 和参数名:显示名是插件写的文本,不进工具说明。 */
function pluginTriggersNote(): string {
  const list = listTriggerSources().filter((s) => s.group === 'plugin')
    .map((s) => (s.params.length ? `${s.id} (params: ${s.params.map((p) => p.key).join(', ')})` : s.id));
  return list.length ? ` Plugin triggers: ${list.join(', ')}.` : '';
}

// nextRunAt supplies the clock anchor. The executor applies weekday, local
// hour and daily limits at tick time, including overdue catch-up. Check only
// built-in clocks: listing rules must not query any external trigger sources.
async function eligibleTime(t: MuseTrigger, now: Date): Promise<Date | undefined> {
  if (!['at', 'daily_at', 'every'].includes(t.cond.type)) return;
  let from = now;
  // A blocked slot may become eligible at the next window or at midnight.
  // Bound the search to two boundaries per day plus a full weekly cycle.
  for (let i = 0; i < 18; i++) {
    const next = nextRunAt(t, from);
    if (!next) return;
    const at = new Date(Math.max(from.getTime(), Date.parse(next)));
    if (!Number.isFinite(+at)) return;
    if (!t.only && !t.maxPerDay) return at;
    if ((await evaluateTriggers([t], { now: at })).length) return at;
    const start = t.only?.hours?.start;
    from = new Date(at);
    from.setHours(start !== undefined && start > at.getHours() ? start : 24, 0, 0, 0);
  }
}

async function timing(t: MuseTrigger): Promise<string> {
  if (!t.enabled || t.observe || triggerUnmet(t)) return '';
  const next = await eligibleTime(t, new Date());
  if (!next) return '';
  const zone = 'timeZone' in t.cond ? t.cond.timeZone : undefined;
  return ` Next due ${scheduleTime(next, zone)} on this device while awake. ${t.cond.type === 'at' ? 'One occurrence.' : 'Repeats until disabled or removed.'}`;
}

async function fmt(t: MuseTrigger, format: 'list' | 'receipt'): Promise<string> {
  const act = t.actions?.length
    ? `, actions: ${t.actions.map((a) =>
        a.type === 'tool_call' ? `tool_call(${a.tool})`
        : a.type === 'agent_run' ? `agent_run(${a.agentSlug})`
        : a.type === 'send_message' ? `send_message(${a.agentSlug} → ${a.delivery}, ${a.source})`
        : a.type === 'db_row_add' || a.type === 'db_row_edit' ? `${a.type}(${a.path})`
        : a.type).join(' → ')}`
    : t.agentSlug ? `, runs agent "${t.agentSlug}"` : ', wakes Muse';
  const tasks = t.actions?.flatMap(a => a.type === 'agent_run' ? [a.prompt] : []) ?? [];
  if (!t.actions?.length && t.prompt) tasks.push(t.prompt);
  const expected = format === 'receipt' && tasks.length ? ' Expected work/output: ' + JSON.stringify(tasks) + '.' : '';
  const cd = t.cooldownHours ? `, cooldown ${t.cooldownHours}h` : '';
  const state = !t.enabled ? 'disabled' : t.observe ? 'observing' : '';
  const header = format === 'receipt'
    ? `${t.id}${state ? ` [${state}]` : ''}: ${JSON.stringify(t.desc)}`
    : `${t.id}${state ? ` (${state})` : ''} — ${t.desc}`;
  return `${header} [${condSummary(t.cond)}]${act}${cd}, last fired ${t.lastFiredAt || 'never'}.${await timing(t)}${expected}`;
}

/** 规则命中后会跑 agent、调工具或写表格(只发提醒、通知、叫醒 Muse 的不算)。 */
const rewritesThings = (v: ValidatedTrigger): boolean =>
  (!!v.agentSlug && v.agentSlug !== 'muse') || !!v.actions?.some((a) => a.type !== 'notify' && a.type !== 'remind');

/** ask / agent 档 Muse 的 set:发规则卡,不写规则。卡上存校验过的规则(画「当 · 只在 · 做」)和入参(点「好」时再校验一次建出来)。 */
async function proposeRule(userId: string, cwd: string | undefined, args: Record<string, any>, v: ValidatedTrigger): Promise<string> {
  if (String(args.id || '').trim()) return 'Error: at your permission level you can only propose new rules, not change existing ones.';
  // 卡上「做」只有一行:只收一步,点「好」建出来的和卡上写的是一回事。
  const steps = v.actions ?? [];
  if (v.agentSlug || steps.length > 1 || steps.some((a) => a.type !== 'remind' && a.type !== 'notify' && a.type !== 'send_message')) {
    return 'Error: a proposed rule does one thing: remind the user (one remind, notify, or send_message action) or wake you (no actions). Ask the user to set up anything else in Automation.';
  }
  const pending = await listMuseCards(userId, 'pending');
  if (pending.filter((c) => c.kind === 'rule').length >= MAX_PENDING_RULE_CARDS) return `Error: ${MAX_PENDING_RULE_CARDS} rule proposals are already waiting for the user. Wait for an answer first.`;
  const { desc, cond, prompt, cooldownHours, actions, only, maxPerDay } = v;
  const { action: _a, ...input } = args;
  const r = await postMuseCard(userId, {
    kind: 'rule',
    // cwd 随卡存:入参里的相对路径点「好」时要按建卡时的目录解析,引擎自己的工作目录是另一回事。
    payload: { rule: { desc, cond, prompt, cooldownHours, actions, only, maxPerDay }, input: { ...input, cooldown_hours: cooldownHours }, cwd },
    text: desc,
  });
  return r.ok ? 'Proposed. A rule card is at the end of your direct chat with the user; the rule exists only after they accept it. Do not ask again in text.' : r.error;
}

export const manageAutomationProvider: ToolProvider = {
  id: 'builtin:manage_automation',
  tools: () => [
    {
      name: 'manage_automation',
      mode: 'both',
      // 本地限定(云端 no-op)。ask/agent 档的 Muse 也看得见,但 execute 只让它提规则卡:它若能直接建 agent_run 规则,
      // 到期起跑的是对方 agent 的 full-auto 会话 —— 等于把自己的审批档洗成别人的全开(Codex 09-10 P0-2)。
      isEnabledFor: (profile) => !!profile.capabilities.hostExec,

      deferred: true, // P0-2:大 schema(11-21 去重后约 6.6KB),低频管理面 → 按需装载(Muse/自动化 run 例外全量可见)
      deferHint: 'Set up/list/remove automations: reminders ("remind me at 9am"), event watchers, scheduled or recurring agent tasks.',
      definition: {
        type: 'function',
        function: {
          name: 'manage_automation',
          description:
            'User-authorized rules only. Confirm owner, local time, zone, output and destination. Never duplicate manage_schedule or automate vague deferrals or current waits. Saved or queued does not mean delivered. ' +
            'Triggers: at (one time; the rule disables itself after firing), every (recurring), daily_at (once a day after HH:MM), ' +
            'event_seen (in-app activity contains match), file_chars_gte (file reaches n non-whitespace chars), ' +
            'manual (fires from a button block in a note), ' +
            'db_changed (a row added to, or a column changed in, an Amadeus database; needs path + event, and cell_changed also needs column_id or column_ids), ' +
            'computer.app_opened (params.app: switched to app name or bundle id), computer.app_used (params.app + params.minutes of continuous use), ' +
            'computer.returned (params.minutes: back after being away at least that long), computer.unlocked (screen unlocked or the computer woke), ' +
            'calendar.before (params.minutes before a timed event). computer.* rules need Computer History on; only the firing is shared. ' +
            'Without actions the rule wakes Muse (legacy); `agent` is shorthand for a single agent_run.' +
            pluginTriggersNote(),
          parameters: {
            type: 'object',
            properties: {
              action: { type: 'string', enum: ['set', 'list', 'remove'], description: 'set=add/update, list, remove=delete by id' },
              id: { type: 'string', description: 'Rule id: list details, update or remove' },
              desc: { type: 'string', description: 'set: user-facing description' },
              cond_type: { type: 'string', enum: listTriggerSources().map((s) => s.id), description: 'set: trigger type' },
              params: { type: 'object', description: 'computer.*, calendar.before and plugin parameters' },
              only: {
                type: 'object',
                description: 'set: fire only in these local hours and weekdays',
                properties: {
                  hours: { type: 'object', properties: { start: { type: 'number' }, end: { type: 'number' } }, description: '0-24; start > end spans midnight' },
                  weekdays: { type: 'array', items: { type: 'number' }, description: '0=Sunday … 6=Saturday' },
                },
              },
              max_per_day: { type: 'number', description: 'set: at most this many firings a day' },
              observe: { type: 'boolean', description: 'set: true = record each firing and run nothing, not even a Muse wake or `agent` (not for at or manual rules). Only the user can turn an observing rule on.' },
              event: { type: 'string', enum: ['row_added', 'cell_changed'], description: 'set(db_changed): which change to watch' },
              column_id: { type: 'string', description: 'cell_changed: column ID from .db JSON, NOT its name' },
              column_ids: { type: 'array', items: { type: 'string' }, description: 'cell_changed: ANY listed column ID (max 10, union with column_id). Prefer one rule.' },
              equals: { type: 'string', description: 'set(cell_changed): fire only when the cell becomes exactly this value (omit = any change)' },
              where: {
                type: 'array',
                description: 'set(db_changed): extra AND conditions on the matched row, compared as strings after computed columns resolve. Max 10.',
                items: {
                  type: 'object',
                  properties: {
                    column: { type: 'string', description: 'column ID or name' },
                    op: { type: 'string', enum: ['eq', 'ne', 'empty', 'notempty'] },
                    value: { type: 'string', description: 'for eq/ne' },
                  },
                  required: ['column', 'op'],
                },
              },
              datetime: { type: 'string', description: 'at: YYYY-MM-DD HH:mm[@Area/City]' },
              interval: { type: 'string', description: 'set(every): interval like "30m"/"2h"/"1d" (min 15m; min 1h when any agent runs)' },
              time: { type: 'string', description: 'daily_at: HH:mm[@Area/City]' },
              match: { type: 'string', description: 'set(event_seen): substring, e.g. a file name, "note.edit", "run.done agent=historian", "plugin:activitywatch:focus"' },
              path: { type: 'string', description: 'set(file_chars_gte): file path, absolute or relative to the current workspace. set(db_changed): vault-relative .db path, e.g. "Tasks.db"' },
              n: { type: 'number', description: 'set(file_chars_gte): the threshold' },
              actions: {
                type: 'array',
                description:
                  `set: ordered steps; stop on failure. Max ${MAX_ACTIONS}. ` +
                  'notify {title, body?}: inbox message with push, zero cost; the right way to deliver timed reminders. ' +
                  'remind {title, body?}: system notification plus one line in the Muse chat; no model, nothing leaves this computer, skipped outside Muse active hours. ' +
                  'agent_run {agentSlug, prompt}: run that agent unattended. ' +
                  'send_message {agentSlug, delivery, source, body|prompt}: send as that Agent to the user. ' +
                  'delivery=solo uses their existing direct chat (the user can reply there); inbox uses Forsion Inbox. ' +
                  'fixed: send body; agent: draft from prompt with read-only tools, then send the final text. ' +
                  'db_row_add {path, cells, skipIfEmpty?}: append a row (skipIfEmpty = a cells key; skip the step when that value expands to empty). ' +
                  'db_row_edit {path, cells, rowId? | rowFrom? | match?}: rowId = one row; rowFrom = a relation column (ID or name) of the trigger row, edits each linked row (as {{target.X}}); ' +
                  'match = {column, value} edits every row of the target table whose column equals value (value may be a template like {{row.id}}); none = the row the trigger matched. ' +
                  'path is a vault-relative Amadeus .db; cells maps a column ID (or name) to a value. ' +
                  'Templates {{row.<column>}}, {{target.<column>}}, {{now}}, {{today}} and arithmetic {{= {target.qty} - {row.qty} }} (formula syntax, column refs in single braces) ' +
                  'expand in notify/remind and send_message fixed text, or db cell values, never in prompts, paths or tool arguments. Computed columns (lookup/formula) of the trigger row are resolved first.',
                items: {
                  type: 'object',
                  properties: {
                    type: { type: 'string', enum: ['notify', 'remind', 'agent_run', 'send_message', 'db_row_add', 'db_row_edit'] },
                    title: { type: 'string' },
                    body: { type: 'string' },
                    agentSlug: { type: 'string' },
                    delivery: { type: 'string', enum: ['inbox', 'solo'] },
                    source: { type: 'string', enum: ['fixed', 'agent'] },
                    prompt: { type: 'string' },
                    path: { type: 'string' },
                    rowId: { type: 'string' },
                    rowFrom: { type: 'string' },
                    match: { type: 'object', properties: { column: { type: 'string' }, value: { type: 'string' } }, required: ['column', 'value'] },
                    skipIfEmpty: { type: 'string' },
                    cells: { type: 'object' },
                  },
                  required: ['type'],
                },
              },
              prompt: { type: 'string', description: 'set(legacy, no actions): extra instruction for the runner' },
              cooldown_hours: { type: 'number', description: 'set: hours before the rule may fire again (default 24; min 1 with agent runs, min 0.25 for notify-only chains; db_changed rules with only notify/db actions default to and allow 0, firing per row; ignored for at/every/daily_at)' },
              agent: { type: 'string', description: 'set(legacy, no actions): agent slug to run the prompt unattended (omit = wake Muse)' },
            },
            required: ['action'],
          },
        },
      },
      execute: async (args, ctx) => {
        const action = String(args.action || '');
        // 远程污点 run 只许 list(P0 第三轮 E6):规则到点起的 agent_run 强制 full-auto、不带远程污点 = 远端借自动化越过上限档。
        const remoteDenied = effectiveRemote(ctx) ? remoteManagementDenied('manage_automation', args.action) : null;
        if (remoteDenied) return `Error: ${remoteDenied}`;
        if (action === 'list') {
          const list = await loadTriggers();
          const id = String(args.id || '').trim();
          if (id) {
            const rule = list.find((t) => t.id === id);
            // origin / edited(随包模板的来源与「用户改过」)是宿主簿记,不进给模型看的文本。
            if (!rule) return `Error: rule ${id} not found`;
            const { origin: _origin, edited: _edited, pausedByPlugin: _paused, ...shown } = rule;
            return JSON.stringify(shown);
          }
          return list.length ? `${list.length} automation rule(s):\n${(await Promise.all(list.map(t => fmt(t, 'list')))).join('\n')}` : '(no automation rules)';
        }
        // ask / agent 档的 Muse:只能看、只能提。
        const proposing = !!ctx.muse && ctx.approvalMode !== 'full-auto';
        if (proposing && action !== 'set') return 'Error: at your permission level you can list rules and propose new ones (action=set); the user changes or removes rules.';
        if (action === 'remove') {
          const id = String(args.id || '').trim();
          if (!id) return 'Error: id is required (use list to see ids).';
          if (isPluginTriggerId(id)) return `Error: rule ${id} is managed by a plugin; the user can disable it in that plugin's settings.`;
          const gone = await removeTrigger(id);
          // L13(2026-09-02):派生游标随规则一起走 —— HTTP DELETE 一直这么做,这条路从前漏了。
          // 兜底的 pruneCursors 被 tick 起始的「名册里还有 db 规则吗」门控:删掉最后一条 db 规则后 prune
          // 再也不跑 → 孤儿游标永久留在 db-cursors.json 里(文件长胖;id 复用时读端自证兜住误触发)。
          if (gone) await dropCursors([id]).catch(() => {});
          return gone ? `Removed rule ${id}.` : `Error: rule ${id} not found`;
        }
        if (action !== 'set') return 'Error: action must be set/list/remove';

        // 工具参数名是 agent(对模型友好),校验层键是 agent_slug——这里显式映射(修 muse_watch 时代静默掉落的 bug)。
        const vaultPath = amadeusVaultPath(ctx);
        const id = String(args.id || '').trim() || undefined;
        const prev = id ? (await loadTriggers()).find((x) => x.id === id) : undefined;
        if (id && !prev) return 'Error: rule not found or unreadable. List rules before editing.';
        const key = args.cond_type === 'at' ? 'datetime' : args.cond_type === 'daily_at' ? 'time' : undefined;
        const { local, zone } = splitZone(key && args[key]);
        const time_zone = zone ?? (prev && prev.cond.type === args.cond_type ? ('timeZone' in prev.cond ? prev.cond.timeZone : undefined) : ctx.timeZone);
        const normalized = key ? { ...args, [key]: local, time_zone } : args;
        const v = validateTriggerInput({ ...normalized, agent_slug: args.agent_slug ?? args.agent } as any, { cwd: ctx.cwd, vaultPath: vaultPath ?? undefined });
        if (!v.ok) return `Error: ${v.error}`;
        // Muse 自激防线:没有动作、也没有 agent 的规则 = 唤醒 Muse。事件它自己造不出来的触发源(电脑上 / 日历)才行;
        // 含 agent_run→muse 的动作链在 validate 里已拒。
        const wakesMuse = !v.value.actions?.length && (!v.value.agentSlug || v.value.agentSlug === 'muse');
        if (ctx.muse && wakesMuse && !getTriggerSource(v.value.cond.type)?.selfWakeSafe) {
          return 'Error: Muse cannot create automations that wake itself from this kind of trigger (self-trigger loop). For your own timed follow-ups use manage_schedule; rules that wake you must use a computer.* or calendar.before trigger.';
        }
        if (v.value.agentSlug && !(await getAgent(v.value.agentSlug))) {
          return `Error: agent "${v.value.agentSlug}" not found (use manage_agent action=list to see agents)`;
        }

        // 插件种子规则归插件的 ensure 管，聊天 Agent 不能修改或伪造。
        if (id && isPluginTriggerId(id)) return `Error: rule ${id} is managed by a plugin and cannot be changed with this tool.`;

        const senderActions = v.value.actions === undefined ? prev?.actions : v.value.actions;
        if (v.value.enabled || !prev) {
          for (const a of senderActions ?? []) {
            if (a.type !== 'send_message') continue;
            const error = await automationSenderError(a);
            if (error) return `Error: ${error}`;
          }
        }
        for (const a of v.value.actions ?? []) {
          if (a.type === 'agent_run' && !(await getAgent(a.agentSlug))) {
            return `Error: agent "${a.agentSlug}" not found (use manage_agent action=list to see agents)`;
          }
        }
        if (v.value.enabled && senderActions?.some((a, index) =>
          ['notify', 'remind', 'send_message'].includes(a.type) && senderActions.slice(0, index).some(s => s.type === 'agent_run'))) {
          return 'Error: agent_run only queues work. Request delivery in the agent task after verification instead of adding a later message step.';
        }
        if (proposing) return proposeRule(ctx.userId, ctx.cwd, normalized, v.value);
        // auto 档 Muse 自建的会执行动作的规则先观察。
        const forcedObserve = !!ctx.muse && !id && canObserve(v.value.cond) && rewritesThings(v.value) && !v.value.observe;
        if (ctx.muse && !id && canObserve(v.value.cond) && rewritesThings(v.value)) v.value.observe = true;
        // 监听列必须是落盘列:公式/引用/投影列的值不落盘,游标恒空 → 规则一次都不触发、零日志、面板正常。
        // 桌面构建器早就把它们过滤掉了,引擎侧从前没有对等闸(这条工具能建出这种「永远不响」的规则)。
        // ⚠️ H2 同款闸(与 HTTP 路由对齐):只在新建 / cond 实质变化 / 本次要置为 enabled:true 时体检。
        // set 是**整量** upsert,agent 要「把这条规则关掉」也走这里 —— 关规则永远不许被预检挡住。
        // 观察转启用只有用户能做(面板和结果卡):改成一次性条件也等于转成启用。
        if (prev?.observe && (v.value.observe === false || !canObserve(v.value.cond))) {
          return 'Error: only the user can turn an observing rule on. Tell them to enable it in Automation.';
        }
        if (vaultPath && (!prev || JSON.stringify(prev.cond) !== JSON.stringify(v.value.cond) || (v.value.enabled && !prev.enabled))) {
          const badCol = await precheckWatchCols(v.value.cond, (rel) => readDbOrNull(rel, vaultPath) as Promise<DbLike | null>, vaultPath);
          if (badCol) return `Error: ${badCol}`;
        }
        // actor='user':agent 经本工具的启停是**显式**操作(与面板同档),不是插件 ensure 那种幂等重放。
        const r = await upsertTrigger(v.value, id, { actor: 'user', originRunId: ctx.runId, ...(prev && { expectedRev: triggerRev(prev) }), ...(ctx.muse ? { observeBy: 'muse' as const } : {}) });
        if (!r.ok) return `Error: ${r.error}`;
        const saved = (await loadTriggers()).find(x => x.id === r.trigger.id);
        if (!saved || saved.enabled !== v.value.enabled || triggerRev(saved) !== triggerRev(r.trigger)) {
          return 'Error: automation state unconfirmed. List rules before retrying.';
        }
        if (r.created) ledger.inc('daily_muse', ctx.muse ? 'ruleCreatedMuse' : 'ruleCreatedUser');
        if (r.created && forcedObserve) ledger.inc('daily_muse', 'ruleObserveForced');
        const paused = saved.enabled && triggerUnmet(saved) ? ' Paused until Computer History is enabled.' : '';
        const state = saved.enabled && saved.observe ? ' Runs nothing until the user enables it.' : '';
        const note = saved.cond.type === 'manual' ? ' Manual only.'
          : !saved.enabled || saved.observe || paused ? '' : ' Periodically evaluated while awake.';
        // auto 档的 Muse 直接建,用户不会自己翻到这条规则。
        const tell = ctx.muse && r.created ? ' Tell the user in one short message_user line what you set up and how to turn it off.' : '';
        return `${r.created ? 'Created' : id ? 'Updated' : 'Found existing'} automation ${await fmt(saved, 'receipt')}${state}${note}${paused}${tell} Rule state only. Execution and delivery are unverified.`;
      },
    },
  ],
};
