import path from 'node:path';
import type { RunAmadeusVault } from '../core/amadeusVault.js';
import type { ToolCall } from '../core/types.js';
import { canonicalFuturePath, pathWithin } from '../sandbox/hostSandboxProtection.js';
import { effectiveRemote } from '../services/remoteOrigin.js';
import { fromShellPath, windowsToMsysPath } from './hostShell.js';
import type { ToolContext } from './toolTypes.js';
import { writeTargetsOf } from './writeTargets.js';

const FILE_TOOLS = new Set([
  'read_file', 'write_file', 'edit_file', 'multi_edit', 'apply_patch', 'list_dir', 'glob_files', 'search_files',
  'move_path', 'copy_path', 'delete_path', 'read_document', 'view_image',
]);

export function isPriorAmadeusCwd(cwd?: string, vault?: RunAmadeusVault): boolean {
  return !!cwd && !!vault?.managed && vault.kind !== 'local' && vault.protectedRoots.some(
    root => pathWithin(canonicalFuturePath(cwd), canonicalFuturePath(root)),
  );
}

/** Compute the same cwd and write roots for approval and execution. No disk pull here. */
export function scopeAmadeusWork(call: ToolCall, ctx: ToolContext): ToolContext {
  const copy = ctx.amadeusWork;
  if (ctx.execMode !== 'host' || !ctx.amadeusVault?.managed || ctx.amadeusVault.kind === 'local') return ctx;
  const name = call.function.name;
  const shell = name === 'run_bash' || name === 'run_background';
  if (!shell && !FILE_TOOLS.has(name)) return ctx;
  let args: Record<string, unknown>;
  try { args = JSON.parse(call.function.arguments || '{}') ?? {}; } catch { return ctx; }
  const cwd = ctx.cwd;
  const oldVaultCwd = isPriorAmadeusCwd(cwd, ctx.amadeusVault);
  const fallback = !cwd || oldVaultCwd;
  const paths = toolPaths(call, args);
  const relative = !paths.length || paths.some(p => !path.isAbsolute(p));
  if (!copy) return oldVaultCwd && (shell || relative) ? { ...ctx, amadeusWorkAccess: true } : ctx;
  const absoluteInCopy = paths.some(p => path.isAbsolute(p) && pathWithin(path.resolve(p), copy.root));
  const command = typeof args.command === 'string' ? args.command : '';
  const usesCopy = shell ? fallback || command.includes(copy.root) || (process.platform === 'win32' && command.includes(windowsToMsysPath(copy.root)))
    : absoluteInCopy || (fallback && relative);
  if (!usesCopy) return ctx;
  return {
    ...ctx,
    cwd: fallback ? copy.root : cwd,
    extraRoots: [...new Set([...(ctx.extraRoots ?? []), copy.root])],
    amadeusWorkAccess: true,
    steerHandoff: undefined,
  };
}

function toolPaths(call: ToolCall, args: Record<string, unknown>): string[] {
  return [args.path, args.from, args.to, ...writeTargetsOf(call)]
    .filter((value): value is string => typeof value === 'string').map(p => fromShellPath(p));
}

export async function prepareAmadeusTool(ctx: ToolContext, call: ToolCall, args: Record<string, unknown>): Promise<void> {
  if (!ctx.amadeusWorkAccess) return;
  if (!ctx.amadeusWork || effectiveRemote(ctx) || ctx.standIn || ctx.subAgentDepth) {
    throw new Error('The Amadeus working copy is unavailable in this session.');
  }
  if (call.function.name === 'run_background') throw new Error('Use run_bash for commands in the Amadeus working copy.');
  await ctx.amadeusWork.prepare();
  const root = ctx.amadeusWork.root;
  for (const p of toolPaths(call, args)) {
    const abs = path.resolve(ctx.cwd || process.cwd(), p);
    const withinCopy = pathWithin(abs, root) || (!path.isAbsolute(p) && ctx.cwd === root);
    if (withinCopy && !pathWithin(canonicalFuturePath(abs), canonicalFuturePath(root))) {
      throw new Error('The path leaves the Amadeus working copy.');
    }
  }
}
