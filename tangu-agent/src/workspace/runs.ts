/**
 * Which engine runs belong to a workspace task. Kept in memory and written only by the task runner (tasks.ts): a run cannot claim a
 * workspace through its input, and a run picked up again after a restart has none.
 */
export interface WorkspaceDomain {
  taskId: string;
  /** offer: the chat turn that may start the task. work: the background run that does it. */
  role: 'offer' | 'work';
  /** Folder name for people. */
  folder: string;
  /** Working folder of the task; empty for an offer. */
  root: string;
  /** root is the engine's own copy of a repository. Otherwise it is the owner's folder itself. */
  git: boolean;
  shell: boolean;
  online: boolean;
  /** Set when the task ends: a tool call that is still running reaches nothing any more. */
  closed?: boolean;
}

/** Any spelling of `.git` a file system or git itself takes for it: case, ignorable characters, trailing dots and spaces, streams, the Windows short name. */
export const isGitName = (part: string): boolean => /^(?:\.git|git~\d+)$/i.test(part.normalize('NFKC').replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, '').replace(/:.*$/, '').replace(/[. ]+$/, ''));

export interface CommandInput { command: string; test?: boolean; timeoutMs?: number; signal?: AbortSignal }
/** What the tools of a run may do. Every call answers with text for the model. */
export interface WorkspaceHandle {
  start?(input: { title: string; brief: string }): Promise<string>;
  run?(input: CommandInput): Promise<string>;
  runOnline?(input: CommandInput & { hosts: unknown; reason: string }): Promise<string>;
  changes?(input: { path?: string; signal?: AbortSignal }): Promise<string>;
  push?(input: { branch: string; message: string; signal?: AbortSignal }): Promise<string>;
  remove?(input: { path: string; reason: string; signal?: AbortSignal }): Promise<string>;
}
export interface WorkspaceRun { domain: WorkspaceDomain; handle: WorkspaceHandle }

const runs = new Map<string, WorkspaceRun>();
export const workspaceRun = (runId: string | undefined): WorkspaceRun | undefined => (runId ? runs.get(runId) : undefined);
export function bindWorkspaceRun(runId: string, run: WorkspaceRun | null): void { if (run) runs.set(runId, run); else runs.delete(runId); }

/** Tools a workspace run adds to the stand-in's own list, by what the task can do. */
export function workspaceToolNames(d: WorkspaceDomain): string[] {
  if (d.role === 'offer') return ['start_workspace_task'];
  return [...(d.shell ? ['workspace_run'] : []), ...(d.shell && d.online ? ['workspace_run_online'] : []), ...(d.git ? ['workspace_changes', 'workspace_push'] : ['workspace_delete'])];
}
/**
 * Kind of the sessions background work runs in. Everything that carries history into another conversation (search_sessions, read_session, recall,
 * the summary and memory upkeep after a run, Muse) takes sessions of kind 'user' only, so none of it sees these: a chat learns what was posted in it.
 * Only the session list of the owner shows both kinds.
 */
export const WORKSPACE_KIND = 'workspace';
export const WORKSPACE_TOOLS: ReadonlySet<string> = new Set(['start_workspace_task', 'workspace_run', 'workspace_run_online', 'workspace_changes', 'workspace_push', 'workspace_delete']);
/** Of the stand-in's tools, the ones the background run keeps: files of the task, and nothing that reaches the network, other people, other sessions or what the stand-in keeps for itself. */
const WORK_BUILTINS: ReadonlySet<string> = new Set([
  'read_file', 'list_dir', 'glob_files', 'search_files', 'write_file', 'edit_file', 'multi_edit', 'view_image', 'read_document',
  'calculator', 'get_datetime', 'todo_read', 'todo_write', 'use_skill', 'load_tools',
]);
/** In the owner's own folder these can remove a file that was there before; workspace_delete asks for each one instead. */
const COPY_ONLY: ReadonlySet<string> = new Set(['apply_patch', 'move_path', 'copy_path', 'delete_path']);
export function workspaceToolAllowed(d: WorkspaceDomain, name: string): boolean {
  if (WORKSPACE_TOOLS.has(name)) return workspaceToolNames(d).includes(name);
  return d.role === 'work' && (WORK_BUILTINS.has(name) || (d.git && COPY_ONLY.has(name)));
}

export function workspaceSection(d: WorkspaceDomain): string {
  if (d.role === 'offer') {
    return '## Workspace\n' +
      `The owner of this computer lets this person have work done in the folder "${d.folder}". You cannot see it from this conversation. ` +
      'When the request needs files or commands there, call start_workspace_task with a complete brief, then say in one short sentence that you have started. The work runs in the background and its result is posted here. ' +
      'Answer everything else directly, without a task.';
  }
  return '## Workspace Task\n' +
    `You are doing one piece of work in the background, in ${d.git ? `a separate copy of the repository "${d.folder}" (last commit only)` : `the folder "${d.folder}"`}. Your working directory is ${d.root}. ` +
    'Someone in a chat asked for it and nobody can answer questions while you work: decide, and say what you assumed. Your last message is posted in the chat as the result. Write it for a person who has not seen the work: what changed, what you checked, what is left. Do not include file paths outside the project.\n' +
    (d.shell
      ? `- Commands run with workspace_run. They see this folder, the installed toolchains and a temporary folder: no network, not even local ports, and no other files of this computer.${d.git ? '' : ' They can read this folder but write only the temporary one; change files with the file tools.'} Everything a command starts ends with it.\n- Run the project's tests through workspace_run with "test": true. The result shown to the owner is taken from that run, and any later change to the files makes it count as not run.\n`
      : '- There is no command line on this computer, only file tools. Say that nothing was run.\n') +
    (d.git ? '- The copy has no remote: git push, fetch and pull cannot work in it. When the request says to push, or when code is to be handed over, call workspace_push once with a new branch name. It reaches the remote of the owner\'s repository; the owner sees the change and decides. Without it the work stays in the copy.\n' : '- Files that are already here can be deleted only with workspace_delete, which asks the owner.\n') +
    '- When the owner declines something, do not try another way to do the same thing. Finish what is possible and say so.';
}
