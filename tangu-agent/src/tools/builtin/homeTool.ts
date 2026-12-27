import type { ToolProvider } from '../toolRegistry.js';
import { effectiveRemote } from '../../services/remoteOrigin.js';
import { maintain } from '../../services/homeMaintenance.js';

export const homeToolProvider: ToolProvider = {
  id: 'builtin:home_dashboard',
  tools: () => [
    {
      name: 'home_dashboard',
      mode: 'host',
      isEnabledFor: (profile, ctx) =>
        !!profile.capabilities.hostExec && !!ctx.agentSlug && !ctx.remote && !ctx.subAgentDepth,
      capabilities: { sideEffect: 'write', parallel: false, defaultTimeoutMs: 10000 },
      definition: {
        type: 'function',
        function: {
          name: 'home_dashboard',
          description:
            'Maintain plain briefing cards only when tasked. list shows your own and delegated dashboards. create only your own Board-Name.dashboard.md. read before update. Include the same owner and name, its pageId, baseVersion, a unique opId (reuse only for identical retries) and operations. edit replaces title and text, move sets [order,width,height]. Pending items need human review. Never change permissions, source data or schedules.',
          parameters: {
            type: 'object',
            required: ['action'],
            properties: {
              action: { type: 'string', enum: ['list', 'read', 'create', 'update'] },
              owner: { type: 'string', enum: ['agent', 'human'] },
              name: { type: 'string' },
              pageId: { type: 'string' },
              baseVersion: { type: 'string' },
              opId: { type: 'string' },
              operations: {
                type: 'array',
                items: {
                  type: 'object',
                  required: ['kind', 'id'],
                  properties: {
                    kind: { type: 'string', enum: ['add', 'edit', 'move', 'remove'] },
                    id: { type: 'string' },
                    title: { type: 'string' },
                    text: { type: 'string' },
                    place: { type: 'array', items: { type: 'integer' } },
                  },
                },
              },
            },
          },
        },
      },
      execute: async (args, ctx) => {
        const slug = ctx.agentSlug;
        const local = () =>
          !!slug &&
          ctx.agentSlug === slug &&
          !ctx.subAgentDepth &&
          !ctx.standIn &&
          ctx.runOrigin !== 'channel' &&
          ctx.runOrigin !== 'remote' &&
          !effectiveRemote(ctx);
        if (!slug || !local()) return 'Error: Local agent only.';
        try {
          return JSON.stringify(await maintain({ ...args, action: String(args.action) }, { slug, local }));
        } catch {
          return 'Error: Dashboard unavailable, permission denied or changed. List and read again.';
        }
      },
    },
  ],
};
