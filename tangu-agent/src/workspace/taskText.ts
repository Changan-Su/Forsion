/** Everything about a task that people read: step lines, reasons, and the removal of this computer's paths from both. */
import os from 'node:os';
import { tanguHome } from '../core/tanguHome.js';
import type { RemoteWorkspaceReason } from '../channels/types.js';

/** An address on another computer, up to its query: its path says nothing about this one. What a shell or a sentence may put right after it is not part of it. */
const ADDRESS = /((?:https?|ssh|git):\/\/(?!localhost\b|127\.|0\.0\.0\.0|\[)[^\s"'`<>?#,;&|()[\]{}*\\/]+(?:\/[^\s"'`<>?#,;:&|()[\]{}*\\]*)?)/i;
/** The same on every computer. */
const COMMON = /^\/(?:dev\/(?:null|zero|stdin|stdout|stderr|tty|u?random|fd\/\d)|(?:usr\/)?bin\/[\w.+-]+)$/;
/**
 * Titles, steps and results are read by other people. Paths inside the workspace become relative, any other absolute path keeps
 * only its last part. Addresses on the internet, /dev/null and programs in /bin and /usr/bin stay as they are.
 */
export function withoutPaths(text: string, own: Array<string | undefined>): string {
  return text.split(ADDRESS).map((part, i) => (i % 2 ? part : hidePaths(part, own))).join('');
}
const WINDOWS = /^(?:[A-Za-z]:[\\/]|\\\\)/;
/** A folder of a Windows computer as programs print it: either separator (git prints /), any case, with or without the \\?\ prefix. */
const windowsDir = (dir: string, after = '(?![\\w-])'): RegExp => new RegExp(`(?:[\\\\/]{2}[?.][\\\\/])?${dir.split(/[\\/]+/).map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\\\/]+')}${after}`, 'gi');
function hidePaths(text: string, own: Array<string | undefined>): string {
  let out = text;
  for (const dir of [...new Set(own.filter((p): p is string => !!p && p.length > 1))].sort((a, b) => b.length - a.length)) {
    out = WINDOWS.test(dir) ? out.replace(windowsDir(dir, '[\\\\/]+'), '').replace(windowsDir(dir), '.') : out.split(`${dir}/`).join('').split(dir).join('.');
  }
  // The home folder and the engine's folder first and literally: they may contain spaces, which the pattern below stops at.
  for (const dir of [tanguHome(), os.homedir()]) if (dir.length > 1) out = WINDOWS.test(dir) ? out.replace(windowsDir(dir), '~') : out.split(dir).join('~');
  return out
    // Drives before the POSIX folders: in C:/Users/x/b.txt the second pattern would see only /Users/x/b.txt.
    .replace(/(?<!\w)(?:[\\/]{2}[?.][\\/])?[A-Za-z]:[\\/](?:[^\s"'`<>|:;,*?\\/]+[\\/]+)*([^\s"'`<>|:;,*?\\/]*)/g, '$1')
    .replace(/(?<![\w\\])\\\\[\w.$-]+\\(?:[^\s"'`<>|:;,*?\\/]+[\\/]+)*([^\s"'`<>|:;,*?\\/]*)/g, '$1')
    .replace(/(?<![\w./@\\-])~(?:\\[^\s"'`<>|:;,*?\\/]+)+/g, (m) => m.split('\\').pop()!)
    .replace(/(?<![\w./@-])(?:file:\/\/)?(?:~|\/(?:Users|home|private|var|tmp|opt|usr|etc|bin|dev|Library|Applications|Volumes|System|root|mnt|srv|data|media))(?:\/[^\s"'`<>|:;,()[\]{}*?]+)+/g, (m) => (COMMON.test(m) ? m : m.split('/').filter(Boolean).pop()!));
}
export const clip = (text: string, max: number): string => { const one = [...text]; return one.length > max ? `${one.slice(0, max - 1).join('')}…` : text; };

/**
 * Names and messages come from the task and from files. Characters that move or hide text (line breaks, control characters, writing
 * direction, zero width) are shown as symbols, so a name cannot look like another line of a card. `multiline` keeps line breaks and tabs.
 */
export const visible = (text: string, multiline = false): string => text.replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, (c) => {
  if (multiline && (c === '\n' || c === '\t')) return c;
  const code = c.charCodeAt(0);
  return code < 0x20 ? String.fromCharCode(0x2400 + code) : code === 0x7f ? '\u2421' : `<U+${code.toString(16).toUpperCase().padStart(4, '0')}>`;
});

export type Locale = 'zh' | 'en';
const REMOTE: Record<RemoteWorkspaceReason, [zh: string, en: string]> = {
  no_room: ['云端现在没有空位，过一会儿再派一次', 'The cloud has no free place right now. Ask again later'],
  hours_used_up: ['这个组织本月的云端时长用完了，下个月 1 号恢复。已经做好的文件还能取出来', 'This organization has used its cloud hours for the month. They reset on the 1st. Finished files can still be handed over'],
  offline: ['组织的设备现在连不上，过一会儿再试', 'The device of the organization cannot be reached right now. Try again later'],
  outdated: ['组织设备上的版本太旧，要管理员更新后才能用云端工作间', 'The device of the organization runs a version that is too old for this. An administrator has to update it'],
  network_unavailable: ['云端那台机器没有配好联网，这条命令没有运行，别的照常可用', 'The computer in the cloud is not set up for network access, so the command did not run. Everything else still works'],
  not_approved: ['这次联网的批准已经失效，命令没有运行', 'The approval to go online is no longer valid, so the command did not run'],
  too_large: ['文件超过 20 MB，放不进云端也取不出来', 'The file is larger than 20 MB, which is the limit in the cloud'],
  not_found: ['没有这个文件', 'There is no such file'],
  removed: ['这个 Agent 的云端工作间已经关掉或删除了', 'The cloud workspace of this agent was closed or removed'],
  failed: ['云端工作间出错了，过一会儿再试', 'Something went wrong in the cloud workspace. Try again later'],
};
export const remoteSentence = (locale: Locale, reason: RemoteWorkspaceReason): string => REMOTE[reason][locale === 'zh' ? 0 : 1];
const TEXT = {
  look: ['查看文件', 'Looking at files'],
  edit: ['修改 {x}', 'Editing {x}'],
  remove: ['删除 {x}', 'Deleting {x}'],
  move: ['移动 {x}', 'Moving {x}'],
  run: ['运行 {x}', 'Running {x}'],
  test: ['跑测试：{x}', 'Running tests: {x}'],
  files: ['查看群里的文件', 'Looking at the files of the chat'],
  take: ['取用群里的文件', 'Taking a file from the chat'],
  handOver: ['交回文件', 'Handing files over'],
  online: ['申请联网运行 {x}', 'Asking to run online: {x}'],
  push: ['申请推送分支 {x}', 'Asking to push branch {x}'],
  prepare: ['准备独立副本', 'Preparing a separate copy'],
  wake: ['打开云端工作间', 'Opening the cloud workspace'],
  begin: ['开始做', 'Starting'],
  continued: ['继续做', 'Continuing'],
  restarted: ['引擎重启时这件事还没做完，已停下，没有自动重跑。', 'The engine restarted before this was finished. It was stopped and not run again.'],
  timedOut: ['做了 {x} 分钟还没做完，已停下。文件还在，可以继续。', 'Stopped after {x} minutes of work. The files are kept, so it can be continued.'],
  failed: ['没做成：{x}', 'This did not work: {x}'],
  cancelled: ['已取消。', 'Cancelled.'],
  stopping: ['正在停下', 'Stopping'],
  grantGone: ['工作间的设置变了，这件活没有开始。', 'The workspace settings changed, so this was not started.'],
  tooLarge: ['这个文件夹要复制 {x}，超过一件活的上限 {m}', 'the folder needs a copy of {x}, more than the {m} one piece of work may use'],
  copiesFull: ['之前几件活的副本已经占了 {x}，加上这件会超过上限 {m}。副本在做完 7 天后清理', 'the copies of earlier work take {x}, and with this one they would exceed {m}. They are removed 7 days after the work'],
  diskFull: ['这台电脑的磁盘只剩 {x}，放不下 {m} 的副本', 'this computer has only {x} of free disk space, not enough for a copy of {m}'],
  noText: ['做完了。', 'Done.'],
  cardPush: ['推送到新分支 {x}', 'Push to the new branch {x}'],
  cardRemote: ['远端：{x}', 'Remote: {x}'],
  cardCommit: ['提交：{x}', 'Commit: {x}'],
  cardChanged: ['上一张卡之后内容变了，上一次的批准作废，请重新看', 'This changed after the previous card, so that approval no longer counts. Please check it again'],
  more: ['另有 {x} 个没有列出', '{x} more are not listed'],
  cardOnline: ['联网运行一条命令，只能连 {x}', 'Run one command online, with access to {x} only'],
  cardNetwork: ['在云端工作间联网运行一条命令，最多 {x} 分钟，期间能连公网上的任何地址', 'Run one command online in the cloud workspace, for at most {x} minutes, with access to any public address'],
  noPush: ['云端还不能直接推代码，这次的改动没有推送。', 'Code cannot be pushed from the cloud yet, so these changes were not pushed.'],
  cardDelete: ['删除 {x}', 'Delete {x}'],
  cardFiles: ['{x} 个文件，新增 {a} 行，删除 {b} 行', '{x} files, {a} lines added, {b} removed'],
  testsPassed: ['测试通过：{x}', 'Tests passed: {x}'],
  testsFailed: ['测试没通过：{x}', 'Tests failed: {x}'],
  testsNone: ['这一版没有跑过测试', 'No tests were run on this version'],
  reason: ['原因：{x}', 'Reason: {x}'],
  cleanTitle: ['「{x}」的副本明天清理', 'The copy of "{x}" will be removed tomorrow'],
  cleanBody: ['这件活做完快 7 天了，副本里还有没推送的改动。要留下的话，今天在对话里让它推送，或自己从副本取走：\n{p}', 'This work finished almost 7 days ago and its copy has changes that were not pushed. To keep them, ask for a push in the chat today or take them from the copy yourself:\n{p}'],
} satisfies Record<string, [zh: string, en: string]>;
export function say(locale: Locale, key: keyof typeof TEXT, vars: Record<string, string | number> = {}): string {
  return TEXT[key][locale === 'zh' ? 0 : 1].replace(/\{(\w)\}/g, (_m, k: string) => String(vars[k] ?? ''));
}

/** A channel may store only the first 8000 characters of a card. What does not fit is refused or counted, never cut: people decide on what they can read. */
export const MAX_CARD = 7999;
/** A command on a card, as it is shown there. */
export const MAX_CARD_COMMAND = 4000;
/** As many lines as fit into `room` characters, and how many of `total` are not among them. */
export function listed(locale: Locale, lines: string[], total: number, room: number): string[] {
  const out: string[] = [];
  let left = room - 60; // the line that counts the rest
  for (const line of lines) { if ((left -= line.length + 1) < 0) break; out.push(line); }
  return total > out.length ? [...out, say(locale, 'more', { x: total - out.length })] : out;
}

/** One line per tool call, built here and not by the model. null = nothing worth a line. */
export function stepText(locale: Locale, tool: string, args: Record<string, any>): string | null {
  const one = (v: unknown): string => visible(String(v ?? '').replace(/\s+/g, ' ').trim());
  const target = one(args.path ?? args.file_path ?? args.from ?? args.source);
  switch (tool) {
    case 'read_file': case 'list_dir': case 'glob_files': case 'search_files': case 'view_image': case 'read_document': case 'workspace_changes':
    case 'workspace_read': case 'workspace_list': case 'workspace_search': return say(locale, 'look');
    case 'write_file': case 'edit_file': case 'multi_edit': case 'copy_path': case 'workspace_write': case 'workspace_edit': return say(locale, 'edit', { x: target });
    case 'apply_patch': return say(locale, 'edit', { x: [...one(args.patch ?? args.input).matchAll(/\*\*\* (?:Add|Update|Delete) File: (\S+)/g)].map((m) => m[1]).slice(0, 3).join(', ') });
    case 'delete_path': case 'workspace_delete': return say(locale, 'remove', { x: target });
    case 'move_path': return say(locale, 'move', { x: target });
    case 'workspace_run': return say(locale, args.test === true ? 'test' : 'run', { x: one(args.command) });
    case 'workspace_chat_files': return say(locale, 'files');
    case 'workspace_take_file': return say(locale, 'take');
    case 'workspace_hand_over': return say(locale, 'handOver');
    case 'workspace_run_online': case 'workspace_network_run': return say(locale, 'online', { x: one(args.command) });
    case 'workspace_push': return say(locale, 'push', { x: one(args.branch) });
    default: return null;
  }
}
