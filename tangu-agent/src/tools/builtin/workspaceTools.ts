/**
 * Tools of a workspace task. The chat turn gets one tool that starts it, the background run gets the rest; which of them exist
 * depends on the folder and on this computer (workspace/runs.ts). The work itself is in workspace/tasks.ts.
 */
import type { Tool } from '../../core/types.js';
import type { ToolContext } from '../toolTypes.js';
import type { ToolProvider } from '../toolRegistry.js';
import { workspaceRun, workspaceToolNames, type WorkspaceHandle } from '../../workspace/runs.js';

const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
/** The engine's own record decides, not the context the model's run carries. */
function handleOf(ctx: ToolContext, name: string): WorkspaceHandle | null {
  const run = workspaceRun(ctx.runId);
  if (!run || ctx.subAgentDepth || ctx.standIn?.workspace?.taskId !== run.domain.taskId || !workspaceToolNames(run.domain).includes(name)) return null;
  return run.handle;
}

function tool(name: string, description: string, properties: Record<string, unknown>, required: string[], call: (h: WorkspaceHandle, args: Record<string, any>, ctx: ToolContext) => Promise<string>) {
  const definition: Tool = { type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } };
  return {
    name, mode: 'host' as const, definition,
    // No time limit here: several of these wait for the owner. Never parallel, so no command runs while a file tool resolves a path.
    capabilities: { sideEffect: 'system' as const, parallel: false },
    isEnabledFor: (_p: unknown, ctx: ToolContext) => !!handleOf(ctx, name),
    execute: async (args: Record<string, any>, ctx: ToolContext) => {
      const handle = handleOf(ctx, name);
      if (!handle) return 'Error: this workspace task has ended.';
      try { return await call(handle, args, ctx); } catch (e: any) { return `Error: ${e?.message || e}`; }
    },
  };
}
const COMMAND = {
  command: { type: 'string', description: 'Shell command, run by /bin/sh in the workspace folder' },
  timeout_seconds: { type: 'number', description: 'Stop the command after this long. Default 300, at most 1200' },
};
const command = (args: Record<string, any>, ctx: ToolContext) => ({
  command: text(args.command, 20_000), timeoutMs: Math.min(1200, Math.max(1, Number(args.timeout_seconds) || 300)) * 1000, signal: ctx.signal,
});

export const workspaceToolsProvider: ToolProvider = {
  id: 'builtin:workspace',
  tools: () => [
    tool('start_workspace_task',
      'Start the work the person asked for, in the background, in the folder the owner opened for them. Use it when the request needs files or commands there. It works on its own and cannot ask back, so the brief has to be complete. Its result is posted in this chat. One call per message.',
      { title: { type: 'string', description: 'What this is, in a few words, in the language of the chat. Everyone in the chat sees it' },
        brief: { type: 'string', description: 'The complete task: what to do, what counts as done, and every detail from the chat that matters. The original message is added automatically' } },
      ['title', 'brief'],
      (h, a) => h.start!({ title: text(a.title, 80), brief: text(a.brief, 20_000) })),
    tool('workspace_run',
      'Run a command in the workspace. No network, and no access to anything else on this computer. Processes it leaves behind are ended when it returns.',
      { ...COMMAND, test: { type: 'boolean', description: 'true when this command is the project\'s tests or checks. The exit code becomes the test result shown to the owner. Every such command counts with its last run on the current files: if one failed, the tests failed, even when a narrower one passes later' } },
      ['command'], (h, a, c) => h.run!({ ...command(a, c), test: a.test === true })),
    tool('workspace_run_online',
      'Ask the owner to let one command use the network, for example to install dependencies, and run it if they agree. They see the exact command and hosts. The agreement covers this one run; a different command asks again.',
      { ...COMMAND, hosts: { type: 'array', items: { type: 'string' }, description: 'Exact host names it needs, e.g. ["registry.npmjs.org"]. Everything else stays closed' }, reason: { type: 'string', description: 'Why it is needed, one sentence for the owner' } },
      ['command', 'hosts', 'reason'], (h, a, c) => h.runOnline!({ ...command(a, c), hosts: a.hosts, reason: text(a.reason, 300) })),
    tool('workspace_changes', 'Show what differs from the version this task started from: the list of files and the diff.',
      { path: { type: 'string', description: 'Limit the diff to this file or folder' } }, [],
      (h, a, c) => h.changes!({ path: text(a.path, 500) || undefined, signal: c.signal })),
    tool('workspace_push',
      'The way to push to the remote; git push in a command cannot. Hands the work over: commits what is left, shows the owner the change, and pushes it to a new branch if they agree. Existing and shared branches are refused. Call it once, when the work is finished and tested.',
      { branch: { type: 'string', description: 'New branch name, e.g. "fix/date-format"' }, message: { type: 'string', description: 'Commit message for changes that are not committed yet' } },
      ['branch', 'message'], (h, a, c) => h.push!({ branch: text(a.branch, 100), message: text(a.message, 2000), signal: c.signal })),
    tool('workspace_delete', 'Ask the owner to delete one file or folder of the workspace, and delete it if they agree.',
      { path: { type: 'string', description: 'Path inside the workspace' }, reason: { type: 'string', description: 'Why, one sentence for the owner' } },
      ['path', 'reason'], (h, a, c) => h.remove!({ path: text(a.path, 1000), reason: text(a.reason, 300), signal: c.signal })),
  ],
};
