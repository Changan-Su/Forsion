/** Everything about a task that people read: step lines, reasons, and the removal of this computer's paths from both. */
import os from 'node:os';
import path from 'node:path';
import { tanguHome } from '../core/tanguHome.js';

/**
 * Titles, steps and results are read by other people. Paths inside the workspace become relative, any other absolute path keeps
 * only its last part.
 */
export function withoutPaths(text: string, own: Array<string | undefined>): string {
  let out = text;
  for (const dir of [...new Set(own.filter((p): p is string => !!p && p.length > 1))].sort((a, b) => b.length - a.length)) {
    out = out.split(dir + path.sep).join('').split(dir).join('.');
  }
  // The home folder and the engine's folder first and literally: they may contain spaces, which the pattern below stops at.
  for (const dir of [tanguHome(), os.homedir()]) if (dir.length > 1) out = out.split(dir).join('~');
  return out
    .replace(/(?<![\w./@-])(?:file:\/\/)?(?:~|\/(?:Users|home|private|var|tmp|opt|usr|etc|bin|dev|Library|Applications|Volumes|System|root|mnt|srv|data|media))(?:\/[^\s"'`<>|:;,()[\]{}*?]+)+/g, (m) => m.split('/').filter(Boolean).pop()!)
    .replace(/(?<!\w)[A-Za-z]:\\(?:[^\s"'`<>|:;,*?\\]+\\)*([^\s"'`<>|:;,*?\\]*)/g, '$1');
}
export const clip = (text: string, max: number): string => { const one = [...text]; return one.length > max ? `${one.slice(0, max - 1).join('')}…` : text; };

export type Locale = 'zh' | 'en';
const TEXT = {
  look: ['查看文件', 'Looking at files'],
  edit: ['修改 {x}', 'Editing {x}'],
  remove: ['删除 {x}', 'Deleting {x}'],
  move: ['移动 {x}', 'Moving {x}'],
  run: ['运行 {x}', 'Running {x}'],
  test: ['跑测试：{x}', 'Running tests: {x}'],
  online: ['申请联网运行 {x}', 'Asking to run online: {x}'],
  push: ['申请推送分支 {x}', 'Asking to push branch {x}'],
  prepare: ['准备独立副本', 'Preparing a separate copy'],
  begin: ['开始做', 'Starting'],
  continued: ['继续做', 'Continuing'],
  restarted: ['引擎重启时这件事还没做完，已停下，没有自动重跑。', 'The engine restarted before this was finished. It was stopped and not run again.'],
  timedOut: ['做了 {x} 分钟还没做完，已停下。副本还在，可以继续。', 'Stopped after {x} minutes of work. The copy is kept, so it can be continued.'],
  failed: ['没做成：{x}', 'This did not work: {x}'],
  cancelled: ['已取消。', 'Cancelled.'],
  noText: ['做完了。', 'Done.'],
  cardPush: ['推送到新分支 {x}', 'Push to the new branch {x}'],
  cardOnline: ['联网运行一条命令，只能连 {x}', 'Run one command online, with access to {x} only'],
  cardDelete: ['删除 {x}', 'Delete {x}'],
  cardFiles: ['{x} 个文件，新增 {a} 行，删除 {b} 行', '{x} files, {a} lines added, {b} removed'],
  testsPassed: ['测试通过：{x}', 'Tests passed: {x}'],
  testsFailed: ['测试没通过：{x}', 'Tests failed: {x}'],
  testsNone: ['这一版没有跑过测试', 'No tests were run on this version'],
  reason: ['原因：{x}', 'Reason: {x}'],
  cleanTitle: ['「{x}」的副本明天清理', 'The copy of "{x}" will be removed tomorrow'],
  cleanBody: ['这件活做完快 7 天了，副本里还有没推送的提交。要留下的话，今天在对话里让它推送，或自己从副本取走：\n{p}', 'This work finished almost 7 days ago and its copy has commits that were not pushed. To keep them, ask for a push in the chat today or take them from the copy yourself:\n{p}'],
} satisfies Record<string, [zh: string, en: string]>;
export function say(locale: Locale, key: keyof typeof TEXT, vars: Record<string, string | number> = {}): string {
  return TEXT[key][locale === 'zh' ? 0 : 1].replace(/\{(\w)\}/g, (_m, k: string) => String(vars[k] ?? ''));
}

/** One line per tool call, built here and not by the model. null = nothing worth a line. */
export function stepText(locale: Locale, tool: string, args: Record<string, any>): string | null {
  const one = (v: unknown): string => String(v ?? '').replace(/\s+/g, ' ').trim();
  const target = one(args.path ?? args.file_path ?? args.from ?? args.source);
  switch (tool) {
    case 'read_file': case 'list_dir': case 'glob_files': case 'search_files': case 'view_image': case 'read_document': case 'workspace_changes': return say(locale, 'look');
    case 'write_file': case 'edit_file': case 'multi_edit': case 'copy_path': return say(locale, 'edit', { x: target });
    case 'apply_patch': return say(locale, 'edit', { x: [...one(args.patch ?? args.input).matchAll(/\*\*\* (?:Add|Update|Delete) File: (\S+)/g)].map((m) => m[1]).slice(0, 3).join(', ') });
    case 'delete_path': case 'workspace_delete': return say(locale, 'remove', { x: target });
    case 'move_path': return say(locale, 'move', { x: target });
    case 'workspace_run': return say(locale, args.test === true ? 'test' : 'run', { x: one(args.command) });
    case 'workspace_run_online': return say(locale, 'online', { x: one(args.command) });
    case 'workspace_push': return say(locale, 'push', { x: one(args.branch) });
    default: return null;
  }
}
