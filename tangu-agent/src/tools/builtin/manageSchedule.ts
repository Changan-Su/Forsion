import { splitZone } from '../../contracts/requestZone.js';
/**
 * manage_schedule —— agent 管理自己的日程(agents/<slug>/CALENDAR.db,原 SCHEDULE.db;见 services/agentSchedule.ts)。
 *
 * 条目两类:auto=true 到点走 automation 管道无人值守执行 prompt;auto=false 纯规划(只是日历
 * 记录——agent 对自己的日程规划)。日程会显示在桌面 Calendar Space(按 agent 标色,只读)。
 * 缺省操作 ctx.agentSlug 自己的日程;显式传 agent 可管他人(与 manage_agent 权限面一致)。
 * 可见性:本地限定(hostExec,照 muse_watch);不进 PLAN_MODE_TOOLS(写操作)。
 * 审批(H1 控制面,见 approvals.controlPlaneCall):set + auto=true 在询问我批准 / 替我批准两档每次都问、不进「总允许」
 * (到期经 automation 管道以 host + full-auto 起跑);本机 sandbox 会话里不论档位都问(本工具 mode:'both')。
 * auto=false 纯规划、list / remove 免批。唯一豁免:Muse 后台周期给自己排的 auto 条目(回灌进 Muse 自己的周期、
 * 按它当前档跑)。改 auto / agent 的解析口径须同步那边的分类器。
 */
import type { ToolProvider } from '../toolRegistry.js';
import {
  loadSchedule,
  nextScheduleOccurrence,
  scheduleTime,
  entriesOf,
  validateEntryInput,
  upsertEntry,
  ensureEntry,
  removeEntry,
  ranHere,
  type ScheduleEntry,
} from '../../services/agentSchedule.js';
import { scheduleOutcome } from '../../services/agentScheduleExecution.js';
import { getAgent } from '../../agents/agentRegistry.js';
import { DEFAULT_AGENT_SLUG } from '../../core/tanguHome.js';
import { effectiveRemote, remoteManagementDenied } from '../../services/remoteOrigin.js';
import { standInManageDenied, standInOf } from '../../services/accessDomain.js';

function fmt(e: ScheduleEntry): string {
  const due = nextScheduleOccurrence(e);
  const when = due ? ' next due ' + scheduleTime(due, e.timeZone) : e.auto ? ' no confirmed next occurrence' : '';
  const tags = [
    e.repeat ? `every ${e.repeat}` : 'once',
    e.auto ? (ranHere(e) ? 'auto' : 'auto, runs on another device') : 'planning-only', // 日历上云后别的设备排的也列得出来:到点在那台跑
    e.todo ? 'todo' : '',
  ].filter(Boolean).join(', ');
  return `${e.id} — ${e.name} [${e.date || 'no date'}${e.timeZone ? ' ' + e.timeZone : ''}] (${tags})` +
    `${e.prompt ? ` prompt: ${e.prompt.slice(0, 80)}` : ''}${e.lastRun ? ` last trigger ${e.lastRun}` : ''}${when}`;
}

export const manageScheduleProvider: ToolProvider = {
  id: 'builtin:manage_schedule',
  tools: () => [
    {
      name: 'manage_schedule',
      mode: 'both',
      isEnabledFor: (profile) => !!profile.capabilities.hostExec, // 本地限定;云端 no-op
      deferred: true, // P0-2:2KB schema,低频管理面 → 按需装载
      deferHint: 'Your own calendar: put your commitments and plans on it, or schedule tasks that run when due (shown in the user\'s Calendar).',
      definition: {
        type: 'function',
        function: {
          name: 'manage_schedule',
          description:
            'Manage your own schedule (per-agent calendar, shown in the user\'s Calendar). Entries are either plain planning items (auto=false, just a calendar record) ' +
            'or automated tasks (auto=true: when due, you are woken up unattended to run the prompt). ' +
            'Only schedule unattended work explicitly requested by the user. Confirm the agent, local time, zone, expected output and destination. ' +
            'Do not schedule a current wait or vague deferral. Use one scheduler only. For a fixed local hour across DST use manage_automation daily_at where permitted. ' +
            'date format: YYYY-MM-DD (all-day, due at local 00:00) or YYYY-MM-DDTHH:mm, optionally "/end" for a range. ' +
            'repeat: empty=one-off, or "<n>h"/"<n>d" (e.g. 1h, 1d, 3d; min 1h) rolling from the date anchor. One day is exactly 24 hours, so the local hour can change across DST. ' +
            'Your upcoming schedule is injected into your prompt at activation. Entries are evaluated every few minutes at zero cost.',
          parameters: {
            type: 'object',
            properties: {
              action: { type: 'string', enum: ['set', 'list', 'remove'], description: 'set=add/update an entry, list=show entries, remove=delete by id' },
              agent: { type: 'string', description: 'agent slug whose schedule to manage (default: yourself)' },
              id: { type: 'string', description: 'set: entry id to update (omit = create new); remove: entry id' },
              name: { type: 'string', description: 'set: entry name (required; shown on the calendar)' },
              date: { type: 'string', description: 'set: anchor date "YYYY-MM-DD[THH:mm][/end]" (request time, append @Area/City to override)' },
              repeat: { type: 'string', description: 'set: repeat interval "<n>h"/"<n>d" rolling from date; omit for one-off' },
              auto: { type: 'boolean', description: 'set: true = run the prompt unattended when due (requires date + prompt); false/omit = planning-only' },
              prompt: { type: 'string', description: 'set: what to do when the entry is due (required when auto=true)' },
              description: { type: 'string', description: 'set: optional context/notes' },
              todo: { type: 'boolean', description: 'set: mark as a todo item' },
            },
            required: ['action'],
          },
        },
      },
      execute: async (args, ctx) => {
        // 远程污点 run 只许 list(P0 第三轮 E6):auto 条目到点以无人值守 run 执行,planning 条目也会注入本机 Agent 的提示词。
        const remoteDenied = effectiveRemote(ctx) ? remoteManagementDenied('manage_schedule', args.action) : null;
        if (remoteDenied) return `Error: ${remoteDenied}`;
        // 同 manage_automation 的信任边界:ask/agent 档的 Muse 只能管自己的日程(别人的 auto 条目到期是对方的 full-auto 会话)。
        if ((ctx as any).muse && ctx.approvalMode !== 'full-auto' && args.agent && String(args.agent) !== (ctx.agentSlug || 'muse')) {
          return 'Error: in your current permission tier you can only manage your own schedule (omit the agent parameter).';
        }
        const standInRefusal = standInManageDenied(standInOf(ctx), 'manage_schedule', args); // 分身:只管自己的日程
        if (standInRefusal) return standInRefusal;
        const action = String(args.action || '');
        const slug = String(args.agent || ctx.agentSlug || DEFAULT_AGENT_SLUG).trim();
        const def = await getAgent(slug);
        if (!def) return `Error: agent "${slug}" not found`;
        if (action === 'list') {
          const db = await loadSchedule(slug);
          const entries = db ? entriesOf(db) : [];
          return entries.length
            ? `${entries.length} schedule entr${entries.length > 1 ? 'ies' : 'y'} of "${slug}":\n${(await Promise.all(entries.map(async e => fmt(e) + await scheduleOutcome(slug, e, ctx.userId)))).join('\n')}`
            : `(no schedule entries for "${slug}")`;
        }
        if (action === 'remove') {
          const id = String(args.id || '').trim();
          if (!id) return 'Error: id is required (use list to see ids)';
          return (await removeEntry(slug, id)) ? `Removed entry ${id}.` : `Error: entry ${id} not found`;
        }
        if (action !== 'set') return 'Error: action must be set/list/remove';
        const id = args.id ? String(args.id).trim() : undefined;
        const existing = id ? await loadSchedule(slug) : null;
        const prior = existing && entriesOf(existing).find(e => e.id === id);
        if (id && !prior) return 'Error: schedule entry not found or unreadable. List entries before editing.';
        const { local: date, zone } = splitZone(args.date);
        const timeZone = zone ?? (prior ? prior.timeZone : ctx.timeZone);
        const v = validateEntryInput({ ...args, date, timeZone }, { slug });
        if (!v.ok) return `Error: ${v.error}`;
        const value = { ...v.value, ...(ctx.runId && { originRunId: ctx.runId }) };
        const r = !id && ctx.runId
          ? await ensureEntry(slug, value, e => Object.entries(value).every(([k, val]) => e[k as keyof ScheduleEntry] === val), def.name)
          : await upsertEntry(slug, value, id, def.name, prior ?? undefined);
        if (!r.ok) return `Error: ${r.error}`;
        const saved = await loadSchedule(slug);
        const entry = saved && entriesOf(saved).find(e => e.id === r.entry.id);
        if (!entry || JSON.stringify(entry) !== JSON.stringify(r.entry)) {
          return 'Error: schedule write could not be confirmed. List entries before retrying.';
        }
        const owner = ranHere(entry) ? 'this device' : 'the originating device';
        const expected = entry.auto ? ` Expected work/output: ${JSON.stringify(entry.prompt)}.` : '';
        const note = entry.auto
          ? ` (estimated while awake on ${owner}; ${entry.repeat ? 'repeats until disabled or removed' : 'one occurrence'}; destination depends on the task)`
          : ' (planning-only; shows on the calendar, never runs by itself)';
        return `${r.created ? 'Created' : id ? 'Updated' : 'Found existing'} schedule entry ${entry.id} for ${slug}: ${fmt(entry)}${note}.${expected} Scheduling only. Execution and delivery are unverified.`;
      },
    },
  ],
};
