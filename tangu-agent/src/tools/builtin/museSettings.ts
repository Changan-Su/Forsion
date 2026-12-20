/**
 * propose_muse_settings —— 用户在私聊里说「晚上 11 点以后别找我」,Muse 回一张设置变更卡,点「改」才写进设置。
 * 只出卡,不写配置:写配置走用户点的那一下(services/museCards.ts decideMuseCard)。
 * 原设置卡只支持四项。权限档、能读的文件夹、预算不在这里,也加不进来:放权不该由它提议、用户点一下就成。
 * 卜算子的周期和手聊保留原工具，排除子代理。其他本机主 Agent 的作息工具不含私信上限。云端提议仅限本机主 Agent。
 */
import { routineProposal } from '../../services/museRoutineProposal.js';
import { cloudProposal } from '../../services/museCloudProposal.js';
import { effectiveRemote } from '../../services/remoteOrigin.js';
import type { ToolContext } from '../toolTypes.js';
import { MUSE_AGENT_SLUG } from '../../agents/agentRegistry.js';
import type { ToolProvider } from '../toolRegistry.js';
import { loadSpecialAgentsConfig } from '../../services/specialAgentsConfig.js';
import { postMuseCard, pickMuseSettings } from '../../services/museCards.js';

const KNOWN = new Set(['heartbeat_minutes', 'active_hours', 'all_day', 'notify', 'max_messages_per_day']);
const int = (v: unknown, lo: number, hi: number): boolean => Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;

const canSuggestLocally = (ctx: ToolContext) => !!ctx.agentSlug && !ctx.subAgentDepth && !ctx.standIn &&
  !ctx.automationOrigin && !ctx.inDiscussion && !ctx.planMode &&
  ctx.runOrigin === 'local' && !effectiveRemote(ctx);

export const museSettingsProvider: ToolProvider = {
  id: 'builtin:propose_muse_settings',
  tools: () => [
    {
      name: 'propose_muse_settings',
      mode: 'both',
      isEnabledFor: (profile, ctx) => !!profile.capabilities.hostExec && ctx.agentSlug === MUSE_AGENT_SLUG && !((ctx.subAgentDepth || 0) >= 1),
      definition: {
        type: 'function',
        function: {
          name: 'propose_muse_settings',
          description:
            'When the user asks you to change when or how often you work, propose it: this shows them a card with the old and new value, and nothing changes until they tap it. ' +
            'Covers a fixed heartbeat, active hours, daily digest and daily message limit. For cloud heartbeat or cache refresh use propose_muse_cloud. Your permission tier, folders and budget cannot be changed this way; they change those themselves in Agents › Muse › Super Agent.',
          parameters: {
            type: 'object',
            properties: {
              heartbeat_minutes: { type: 'integer', minimum: 0, maximum: 10080, description: '0 = only wake for schedules and rules.' },
              active_hours: { type: 'object', properties: { start: { type: 'integer', minimum: 0, maximum: 23 }, end: { type: 'integer', minimum: 0, maximum: 23 } }, required: ['start', 'end'], description: 'Hours of the day (local) you may run; end may be smaller than start to span midnight.' },
              all_day: { type: 'boolean', description: 'true = no active-hours limit.' },
              notify: { type: 'string', enum: ['immediate', 'digest'], description: 'digest = your journal reaches them as one daily digest.' },
              max_messages_per_day: { type: 'integer', minimum: 0, maximum: 24, description: '0 = no daily limit.' },
            },
            additionalProperties: false,
          },
        },
      },
      execute: async (args, ctx) => {
        if (ctx.agentSlug !== MUSE_AGENT_SLUG || ctx.subAgentDepth) return 'Error: this tool is only available to Muse.';
        const other = Object.keys(args || {}).filter((k) => !KNOWN.has(k));
        if (other.length) return `Error: ${other.join(', ')} can't be changed from here. Your permission tier, folders and budget change only when the user does it in Settings.`;
        const h = args.active_hours;
        if ((args.heartbeat_minutes !== undefined && !int(args.heartbeat_minutes, 0, 10080))
          || (args.max_messages_per_day !== undefined && !int(args.max_messages_per_day, 0, 24))
          || (args.notify !== undefined && args.notify !== 'immediate' && args.notify !== 'digest')
          || (h !== undefined && !(int(h?.start, 0, 23) && int(h?.end, 0, 23) && h.start !== h.end))) return 'Error: a value is out of range.';
        const cur = loadSpecialAgentsConfig().muse;
        if (args.heartbeat_minutes !== undefined && cur.heartbeatMode === 'cloud')
          return 'Error: heartbeat follows the cloud. Switch to a fixed interval in Agents › Muse › Super Agent first.';
        const { patch, changes } = pickMuseSettings(cur, {
          ...(args.heartbeat_minutes !== undefined ? { heartbeatMinutes: args.heartbeat_minutes } : {}),
          ...(args.all_day === true ? { activeHours: null } : args.active_hours ? { activeHours: args.active_hours } : {}),
          ...(args.notify !== undefined ? { notify: args.notify } : {}),
          ...(args.max_messages_per_day !== undefined ? { maxDmPerDay: args.max_messages_per_day } : {}),
        });
        if (!changes.length) return 'Error: nothing to change; these are already the current values.';
        const r = await postMuseCard(ctx.userId, { kind: 'settings', payload: { patch, changes }, text: '', uncapped: true });
        return r.ok ? 'The card is at the end of your direct chat. Nothing changes until they tap it; say so in one line, without repeating the values.' : r.error;
      },
    },
    {
      name: 'propose_muse_cloud',
      mode: 'both',
      isEnabledFor: (profile, ctx) => !!profile.capabilities.hostExec && canSuggestLocally(ctx),
      definition: {
        type: 'function',
        function: {
          name: 'propose_muse_cloud',
          description: 'Only when the user asks, propose cloud settings for Muse (卜算子), never for the requesting agent itself. ' +
            'Send a confirmation card to the user’s private chat with Muse. Include only explicitly requested preferences. ' +
            'The user must confirm on this computer. Cloud availability and intervals depend on the account policy and background quota.',
          parameters: {
            type: 'object',
            properties: {
              heartbeat_mode: { type: 'string', enum: ['cloud'], description: 'Let the cloud choose the scheduled heartbeat interval.' },
              cache_mode: { type: 'string', enum: ['cloud', 'off'], description: 'Cloud-managed prompt cache refresh requires cloud heartbeat. Off disables refresh.' },
            },
            additionalProperties: false,
          },
        },
      },
      execute: async (args, ctx) => {
        if (!canSuggestLocally(ctx)) return 'Error: only a local primary agent may propose these settings.';
        const result = cloudProposal(loadSpecialAgentsConfig().muse, ctx.agentSlug!, args);
        if (!result.payload) return 'Error: ' + result.error;
        const r = await postMuseCard(ctx.userId, { kind: 'settings', payload: result.payload, text: '', uncapped: true });
        return r.ok ? 'A proposal is in the user’s private chat with Muse. No setting changed. Ask the user to review and confirm the card there.' : r.error;
      },
    },
    {
      name: 'propose_muse_routine',
      mode: 'both',
      isEnabledFor: (profile, ctx) => !!profile.capabilities.hostExec && ctx.agentSlug !== MUSE_AGENT_SLUG && canSuggestLocally(ctx),
      definition: {
        type: 'function',
        function: {
          name: 'propose_muse_routine',
          description: 'Only when the user asks to change Muse (卜算子) settings, send a proposal to their private chat with Muse. ' +
            'Include only explicitly requested changes. Only local user confirmation saves them. Never use this for your own settings. ' +
            'For cloud heartbeat or cache refresh use propose_muse_cloud.',
          parameters: {
            type: 'object',
            properties: {
              heartbeat_minutes: { type: 'integer', minimum: 1, maximum: 10080, description: 'Fixed heartbeat interval in minutes. Cannot override cloud mode.' },
              active_hours: { type: 'object', properties: { start: { type: 'integer', minimum: 0, maximum: 23 }, end: { type: 'integer', minimum: 0, maximum: 23 } }, required: ['start', 'end'], additionalProperties: false, description: 'Local hours. May span midnight.' },
              all_day: { type: 'boolean', description: 'True removes the active hours limit. Omit active_hours.' },
              notify: { type: 'string', enum: ['immediate', 'digest'], description: 'Notify immediately or in the daily digest.' },
            },
            additionalProperties: false,
          },
        },
      },
      execute: async (args, ctx) => {
        if (!canSuggestLocally(ctx) || ctx.agentSlug === MUSE_AGENT_SLUG) return 'Error: only other local primary agents may use this tool.';
        const result = routineProposal(loadSpecialAgentsConfig().muse, ctx.agentSlug!, args);
        if (!result.payload) return 'Error: ' + result.error;
        const r = await postMuseCard(ctx.userId, { kind: 'settings', payload: result.payload, text: '', uncapped: true });
        return r.ok ? 'No setting changed. Ask the user to review and confirm the proposal in their private chat with Muse.' : r.error;
      },
    },
  ],
};
