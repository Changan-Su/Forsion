/**
 * propose_muse_settings —— 用户在私聊里说「晚上 11 点以后别找我」,Muse 回一张设置变更卡,点「改」才写进设置。
 * 只出卡,不写配置:写配置走用户点的那一下(services/museCards.ts decideMuseCard)。
 * 原作息卡只支持四项。权限、目录和预算等配置单独发卡，只有本机用户核对后才能应用。
 * 卜算子的周期和手聊保留原工具，排除子代理。其他本机主 Agent 可提议相同的四项。云端提议仅限本机主 Agent。
 */
import { configFields, configProposal } from '../../services/museConfigProposal.js';
import { routineProposal } from '../../services/museRoutineProposal.js';
import { cloudProposal } from '../../services/museCloudProposal.js';
import { effectiveRemote } from '../../services/remoteOrigin.js';
import type { ToolContext } from '../toolTypes.js';
import { MUSE_AGENT_SLUG } from '../../agents/agentRegistry.js';
import type { ToolProvider } from '../toolRegistry.js';
import { loadSpecialAgentsConfig } from '../../services/specialAgentsConfig.js';
import { postMuseCard, pickMuseSettings } from '../../services/museCards.js';
import { managedFields, readMuseControl, type MuseControlField } from '../../services/museControl.js';

// All cache choices share one mode selector. A number alone can never mean "turn off".
const { cacheKeepaliveMinutes: manualInterval, ...otherSettings } = configFields;
const KNOWN = new Set(['heartbeat_minutes', 'active_hours', 'all_day', 'notify', 'max_messages_per_day']);
const int = (v: unknown, lo: number, hi: number): boolean => Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;

const canSuggestLocally = (ctx: ToolContext) => !!ctx.agentSlug && !ctx.subAgentDepth && !ctx.standIn &&
  !ctx.automationOrigin && !ctx.inDiscussion && !ctx.planMode &&
  ctx.runOrigin === 'local' && !effectiveRemote(ctx);

const CONTROL_FIELD: Record<string, MuseControlField> = {
  heartbeat_minutes: 'heartbeat', heartbeat_mode: 'heartbeat', active_hours: 'activeHours', all_day: 'activeHours',
  cache_mode: 'cache', manual_minutes: 'cache', modelId: 'model',
};
const FIELD_LABEL: Record<MuseControlField, string> = { heartbeat: 'heartbeat', cache: 'cache refresh', activeHours: 'active hours', model: 'background model' };
/** Settings managed by Forsion never get a card. The user could tap it and nothing would change. */
function managedError(args: object | undefined): string | null {
  const layer = readMuseControl();
  const locked = managedFields(layer);
  const hit = [...new Set(Object.entries(args || {}).filter(([, v]) => v !== undefined).map(([k]) => CONTROL_FIELD[k]))].filter((f) => f && locked.includes(f));
  if (!hit.length) return null;
  const names = hit.map((f) => FIELD_LABEL[f]).join(', ');
  return layer.state === 'unreadable'
    ? `Error: Forsion could not check whether ${names} can be changed on this computer. No card was sent. Tell the user to try again later.`
    : `Error: ${names} is managed by Forsion for this account and cannot be changed on this computer. No card was sent. Tell the user, and do not retry. Other Muse settings can still be proposed.`;
}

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
            'Covers a fixed heartbeat, active hours, daily digest and daily message limit. For cloud heartbeat or cache refresh use propose_muse_cloud. For permissions, folders, budgets or other settings use propose_muse_config when available.',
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
        if (other.length) return `Error: ${other.join(', ')} can't be changed from here. Use propose_muse_config if available.`;
        const h = args.active_hours;
        if ((args.heartbeat_minutes !== undefined && !int(args.heartbeat_minutes, 0, 10080))
          || (args.max_messages_per_day !== undefined && !int(args.max_messages_per_day, 0, 24))
          || (args.notify !== undefined && args.notify !== 'immediate' && args.notify !== 'digest')
          || (h !== undefined && !(int(h?.start, 0, 23) && int(h?.end, 0, 23) && h.start !== h.end))) return 'Error: a value is out of range.';
        const managed = managedError(args);
        if (managed) return managed;
        const cur = loadSpecialAgentsConfig().muse;
        if (canSuggestLocally(ctx)) {
          const result = routineProposal(cur, MUSE_AGENT_SLUG, args);
          if (!result.payload) return 'Error: ' + result.error;
          const r = await postMuseCard(ctx.userId, { kind: 'settings', payload: result.payload, text: '', uncapped: true });
          return r.ok ? 'No settings changed. Ask the user to confirm the card in this private chat.' : r.error;
        }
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
          description: 'Propose a cloud heartbeat or any prompt cache refresh change for Muse (卜算子) only on explicit request. To stop refresh use cache_mode=off alone. Never infer an interval. ' +
            'Send a confirmation card to the user’s private chat with Muse. Include only explicitly requested preferences. ' +
            'The user must confirm on this computer. Cloud availability and intervals depend on the account policy and background quota.',
          parameters: {
            type: 'object',
            properties: {
              heartbeat_mode: { type: 'string', enum: ['cloud'], description: 'Let the cloud choose the scheduled heartbeat interval.' },
              cache_mode: { type: 'string', enum: ['off', 'cloud', 'manual'], description: 'Off stops renewal. Cloud follows the cloud heartbeat. Manual enables timed renewal.' },
              manual_minutes: { ...manualInterval, description: 'Only with cache_mode=manual. Use the exact interval the user asked for.' },
            },
            additionalProperties: false,
          },
        },
      },
      execute: async (args, ctx) => {
        if (!canSuggestLocally(ctx)) return 'Error: only a local primary agent may propose these settings.';
        const managed = managedError(args);
        if (managed) return managed;
        if (args?.cache_mode === 'manual') {
          if (!int(args.manual_minutes, manualInterval.minimum, manualInterval.maximum) ||
              Object.keys(args).some(k => k !== 'cache_mode' && k !== 'manual_minutes'))
            return 'Error: manual refresh requires an explicit minute interval and a separate card.';
          const proposal = await configProposal(loadSpecialAgentsConfig().muse, ctx.agentSlug!, { cacheKeepaliveMinutes: args.manual_minutes });
          if (!proposal.payload) return 'Error: ' + proposal.error;
          if (!canSuggestLocally(ctx)) return 'Error: request is no longer local.';
          const sent = await postMuseCard(ctx.userId, { kind: 'settings', payload: proposal.payload, text: '', uncapped: true });
          return sent.ok ? `Proposed enabling manual refresh every ${args.manual_minutes} minutes. Nothing changed. Ask the user to review and confirm in their Muse chat.` : sent.error;
        }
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
              heartbeat_minutes: { type: 'integer', minimum: 0, maximum: 10080, description: '0 disables periodic heartbeats only. A positive interval selects fixed mode. Either choice replaces cloud heartbeat.' },
              max_messages_per_day: { type: 'integer', minimum: 0, maximum: 24, description: 'Daily proactive message cap. 0 removes the daily cap, it does not mute messages.' },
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
        const managed = managedError(args);
        if (managed) return managed;
        const result = routineProposal(loadSpecialAgentsConfig().muse, ctx.agentSlug!, args);
        if (!result.payload) return 'Error: ' + result.error;
        const r = await postMuseCard(ctx.userId, { kind: 'settings', payload: result.payload, text: '', uncapped: true });
        return r.ok ? 'No setting changed. Ask the user to review and confirm the proposal in their private chat with Muse.' : r.error;
      },
    },
    {
      name: 'propose_muse_config',
      mode: 'both',
      isEnabledFor: (profile, ctx) => !!profile.capabilities.hostExec && canSuggestLocally(ctx),
      definition: {
        type: 'function',
        function: {
          name: 'propose_muse_config',
          description: 'Only on an explicit user request, propose ONE local Muse (卜算子) setting per private confirmation card. ' +
            'Use the exact requested value. Never guess access, grant yourself rights or use this for another agent. ' +
            'For heartbeat, hours, notifications or daily message limits use the routine or settings tool. For all cache settings use propose_muse_cloud. ' +
            'No setting changes until the user reviews the impact and confirms on this computer.',
          parameters: { type: 'object', properties: otherSettings, additionalProperties: false },
        },
      },
      execute: async (args, ctx) => {
        if (!canSuggestLocally(ctx)) return 'Error: only local primary agents can propose these settings.';
        if (args && Object.hasOwn(args, 'cacheKeepaliveMinutes')) return 'Error: use propose_muse_cloud with an explicit cache_mode.';
        const managed = managedError(args);
        if (managed) return managed;
        const result = await configProposal(loadSpecialAgentsConfig().muse, ctx.agentSlug!, args);
        if (!result.payload) return 'Error: ' + result.error;
        if (!canSuggestLocally(ctx)) return 'Error: request is no longer local.';
        const r = await postMuseCard(ctx.userId, { kind: 'settings', payload: result.payload, text: '', uncapped: true });
        return r.ok ? 'Nothing changed. Ask the user to review the impact and confirm the card in the Muse private chat on this computer.' : r.error;
      },
    },
  ],
};
