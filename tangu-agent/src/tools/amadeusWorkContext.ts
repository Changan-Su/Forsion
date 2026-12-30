import path from 'node:path';
import type { RunAmadeusVault } from '../core/amadeusVault.js';
import { vaultSealMessage } from '../core/amadeusWorkProtocol.js';
import type { ToolCall } from '../core/types.js';
import { canonicalFuturePath, pathWithin } from '../sandbox/hostSandboxProtection.js';
import { effectiveRemote } from '../services/remoteOrigin.js';
import { amadeusWorkLifecycle } from '../services/amadeusWorkLifecycle.js';
import { fromShellPath, windowsToMsysPath } from './hostShell.js';
import type { ToolContext } from './toolTypes.js';
import { WRITE_TOOLS, writeTargetsOf } from './writeTargets.js';
import { canonicalToolName } from './toolRegistry.js';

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
  if (!copy) return (oldVaultCwd || (!cwd && ctx.amadeusVault.kind === 'online')) && (shell || relative) ? { ...ctx, amadeusWorkAccess: true } : ctx;
  const inCopy = paths.some(p => (path.isAbsolute(p) || cwd) && pathWithin(path.resolve(cwd ?? copy.root, p), copy.root));
  const command = typeof args.command === 'string' ? args.command : '';
  const usesCopy = shell ? fallback || !!cwd && pathWithin(cwd, copy.root) || command.includes(copy.root) ||
    (process.platform === 'win32' && command.includes(windowsToMsysPath(copy.root))) : inCopy || (fallback && relative);
  if (!usesCopy) return ctx;
  return {
    ...ctx,
    cwd: fallback ? copy.root : cwd,
    extraRoots: [...new Set([...(ctx.extraRoots ?? []), copy.root])],
    amadeusWorkAccess: true,
    steerHandoff: undefined,
  };
}

export function amadeusCutoverToolError(call: ToolCall, ctx: ToolContext): string | undefined {
  const lifecycle = amadeusWorkLifecycle();
  if (!lifecycle) return;
  const name = canonicalToolName(call.function.name);
  const vault = ctx.amadeusVault;
  const status = vault?.kind === 'online' ? lifecycle.writeStatus(vault.ref, ctx.runId) : undefined;
  if (status && (name === 'amadeus_write_note' || /^amadeus_(add|edit|delete)_rows$/.test(name))) {
    let name: unknown;
    try { const args = JSON.parse(call.function.arguments || '{}'); name = args?.path ?? args?.table; } catch { /* Invalid calls have no named file. */ }
    return `Error: ${vaultSealMessage(false, typeof name === 'string' ? [name] : [], status === 'committed')}`;
  }
  if (ctx.execMode !== 'host' || !WRITE_TOOLS.has(name)) return;
  const canonicalCall = name === call.function.name ? call : { ...call, function: { ...call.function, name } };
  const targets = writeTargetsOf(canonicalCall);
  const blocked = targets.some(target => lifecycle.blocksWorkPath(path.resolve(ctx.cwd ?? process.cwd(), target), ctx.runId));
  const revoked = status === 'committed' && !!ctx.amadeusWork && targets.some(target =>
    pathWithin(canonicalFuturePath(path.resolve(ctx.cwd ?? process.cwd(), target)), canonicalFuturePath(path.dirname(ctx.amadeusWork!.root))));
  if (blocked || revoked) return `Error: ${vaultSealMessage(false, targets.map(target => path.basename(target)), revoked)}`;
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
  // list_dir can read a fresh online directory from its scoped metadata tree.
  if (call.function.name !== 'list_dir') await ctx.amadeusWork.prepare();
  const root = ctx.amadeusWork.root;
  for (const p of toolPaths(call, args)) {
    const abs = path.resolve(ctx.cwd || process.cwd(), p);
    const withinCopy = pathWithin(abs, root) || (!path.isAbsolute(p) && ctx.cwd === root);
    if (withinCopy && !pathWithin(canonicalFuturePath(abs), canonicalFuturePath(root))) {
      throw new Error('The path leaves the Amadeus working copy.');
    }
  }
}
