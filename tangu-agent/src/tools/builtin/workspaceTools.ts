/**
 * Tools of a workspace task. The chat turn gets one tool that starts it, the background run gets the rest; which of them exist
 * depends on the folder and on this computer (workspace/runs.ts). The work itself is in workspace/tasks.ts.
 */
import type { Tool } from '../../core/types.js';
import type { ToolContext } from '../toolTypes.js';
import type { ToolProvider } from '../toolRegistry.js';
import { workspaceRun, workspaceToolNames, type WorkspaceHandle } from '../../workspace/runs.js';
import { MAX_CARD_COMMAND } from '../../workspace/taskText.js';

const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
/** For what is run, opened or deleted: a part of it would be something else, so a longer one is an error. */
function whole(v: unknown, max: number, what: string): string {
  const s = typeof v === 'string' ? v.trim() : '';
  if (s.length > max) throw new Error(`the ${what} is too long (${s.length} characters, at most ${max}). Nothing was done.`);
  return s;
}
const pathOf = (v: unknown): string => whole(v, 1000, 'path');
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
const PATH = { type: 'string', description: 'Path inside the workspace' };
const command = (args: Record<string, any>, ctx: ToolContext, max = 20_000) => ({
  command: whole(args.command, max, 'command'), timeoutMs: Math.min(1200, Math.max(1, Number(args.timeout_seconds) || 300)) * 1000, signal: ctx.signal,
});

export const workspaceToolsProvider: ToolProvider = {
  id: 'builtin:workspace',
  tools: () => [
    tool('start_workspace_task',
      'Start the work the person asked for, in the background, in the workspace that was opened for them. Use it when the request needs files or commands there. It works on its own and cannot ask back, so the brief has to be complete. Its result is posted in this chat. One call per message.',
      { title: { type: 'string', description: 'What this is, in a few words, in the language of the chat. Everyone in the chat sees it' },
        brief: { type: 'string', description: 'The complete task: what to do, what counts as done, and every detail from the chat that matters. The original message is added automatically' } },
      ['title', 'brief'],
      (h, a) => h.start!({ title: text(a.title, 80), brief: whole(a.brief, 20_000, 'brief') })),
    tool('workspace_run',
      'Run a command in the workspace. No network, and no access to anything else on this computer. Processes it leaves behind are ended when it returns.',
      { ...COMMAND, test: { type: 'boolean', description: 'true when this command is the project\'s tests or checks. The exit code becomes the test result shown to the owner. Every such command counts with its last run on the current files: if one failed, the tests failed, even when a narrower one passes later' } },
      ['command'], (h, a, c) => h.run!({ ...command(a, c), test: a.test === true })),
    tool('workspace_run_online',
      'Ask the owner to let one command use the network, for example to install dependencies, and run it if they agree. They see the whole command and the hosts, so the command can have at most 4000 characters and no full paths: it starts in the workspace folder, use relative ones. The agreement covers this one run; a different command asks again.',
      { ...COMMAND, hosts: { type: 'array', items: { type: 'string' }, description: 'Exact host names it needs, e.g. ["registry.npmjs.org"]. Everything else stays closed' }, reason: { type: 'string', description: 'Why it is needed, one sentence for the owner' } },
      ['command', 'hosts', 'reason'], (h, a, c) => h.runOnline!({ ...command(a, c, MAX_CARD_COMMAND), hosts: a.hosts, reason: text(a.reason, 2000) })),
    tool('workspace_changes', 'Show what differs from the version this task started from: the list of files and the diff.',
      { path: { type: 'string', description: 'Limit the diff to this file or folder' } }, [],
      (h, a, c) => h.changes!({ path: pathOf(a.path) || undefined, signal: c.signal })),
    tool('workspace_push',
      'The way to push to the remote; git push in a command cannot. Hands the work over: commits what is left, shows the owner the change, and pushes it to a new branch if they agree. Existing and shared branches are refused. Call it once, when the work is finished and tested.',
      { branch: { type: 'string', description: 'New branch name, e.g. "fix/date-format"' }, message: { type: 'string', description: 'Commit message for changes that are not committed yet' } },
      ['branch', 'message'], (h, a, c) => h.push!({ branch: whole(a.branch, 100, 'branch name'), message: whole(a.message, 2000, 'message'), signal: c.signal })),
    tool('workspace_delete', 'Ask the owner to delete one file or folder of the workspace, and delete it if they agree.',
      { path: { type: 'string', description: 'Path inside the workspace' }, reason: { type: 'string', description: 'Why, one sentence for the owner' } },
      ['path', 'reason'], (h, a, c) => h.remove!({ path: pathOf(a.path), reason: text(a.reason, 2000), signal: c.signal })),
    // Work on another computer (workspace/remote.ts).
    tool('workspace_network_run',
      'Ask for one command to go online, for example to install dependencies, and run it if that is approved. People see the whole command and the minutes, so the command can have at most 4000 characters. The agreement covers this one run; a different command asks again.',
      { command: COMMAND.command, minutes: { type: 'integer', description: 'How long it may run and be online, 1 to 30. It is stopped after that' }, reason: { type: 'string', description: 'Why it is needed, one sentence for the people who decide' } },
      ['command', 'minutes', 'reason'], (h, a, c) => h.remote!.runOnline({ command: whole(a.command, MAX_CARD_COMMAND, 'command'), minutes: Number(a.minutes), reason: text(a.reason, 2000), signal: c.signal })),
    tool('workspace_read', 'Read a text file of the workspace, with line numbers.',
      { path: PATH, offset: { type: 'integer', description: 'First line, from 1' }, limit: { type: 'integer', description: 'Number of lines, at most 2000' } },
      ['path'], (h, a, c) => h.remote!.read({ path: pathOf(a.path), offset: Number(a.offset) || undefined, limit: Number(a.limit) || undefined, signal: c.signal })),
    tool('workspace_write', 'Write a text file of the workspace. An existing file is replaced as a whole; folders are made as needed.',
      { path: PATH, content: { type: 'string', description: 'The complete content' } },
      ['path', 'content'], (h, a, c) => (typeof a.content === 'string' ? h.remote!.write({ path: pathOf(a.path), content: a.content, signal: c.signal }) : Promise.resolve('Error: content is required.'))),
    tool('workspace_edit', 'Replace text in a file of the workspace.',
      { path: PATH, old_text: { type: 'string', description: 'The text to replace, exactly as it is in the file. It must be there once' }, new_text: { type: 'string', description: 'What to put there' }, replace_all: { type: 'boolean', description: 'Replace every place it is found' } },
      ['path', 'old_text', 'new_text'], (h, a, c) => h.remote!.edit({ path: pathOf(a.path), oldText: String(a.old_text ?? ''), newText: String(a.new_text ?? ''), all: a.replace_all === true, signal: c.signal })),
    tool('workspace_list', 'List a folder of the workspace.', { path: { type: 'string', description: 'Folder inside the workspace. Default: the working directory' } }, [],
      (h, a, c) => h.remote!.list({ path: pathOf(a.path), signal: c.signal })),
    tool('workspace_search', 'Search the text files of the workspace.',
      { pattern: { type: 'string', description: 'Extended regular expression' }, path: { type: 'string', description: 'File or folder to search. Default: everything' } },
      ['pattern'], (h, a, c) => h.remote!.search({ pattern: whole(a.pattern, 1000, 'pattern'), path: pathOf(a.path), signal: c.signal })),
    tool('workspace_chat_files', 'List the files of the chat this work came from: id, size and name.', {}, [], (h, _a, c) => h.remote!.chatFiles({ signal: c.signal })),
    tool('workspace_take_file', 'Copy a file of the chat into the workspace.',
      { id: { type: 'string', description: 'Its id from workspace_chat_files' }, path: { type: 'string', description: 'Where to put it. Default: its own name in the working directory' } },
      ['id'], (h, a, c) => h.remote!.take({ id: text(a.id, 200), path: pathOf(a.path), signal: c.signal })),
    tool('workspace_hand_over', 'Post files of the workspace in the chat this work came from. Everyone there can open them.',
      { paths: { type: 'array', items: { type: 'string' }, description: 'Files to post, at most 10' }, patch: { type: 'boolean', description: 'Also post everything that changed since this task started, as changes.patch' } },
      [], (h, a, c) => h.remote!.handOver({ paths: Array.isArray(a.paths) ? a.paths.filter((p: unknown): p is string => typeof p === 'string' && !!p).map(pathOf) : [], patch: a.patch === true, signal: c.signal })),
  ],
};
