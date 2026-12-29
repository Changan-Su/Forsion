/**
 * File tools must not write over a table in the user's library: they would skip the lock, the row merge, the approval
 * card and the per-cell undo, and one wrong character makes the table unreadable. Only files that are tables by content,
 * inside a library, are held back: a project's own SQLite `.db` and a widget's data.db are ordinary files here. Moving or
 * trashing a whole table stays a file operation. Commands (run_bash) are not covered.
 *
 * A new table is held back too, where amadeus_create_table can make it: a file copied by hand may take the tableId and the
 * view ids of the old one along, and links, undo and publishing all go by those.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { canonicalFuturePath, pathWithin } from '../sandbox/hostSandboxProtection.js';
import { isTable } from '../services/tableStore.js';
import { TABLE_CREATE_TOOL } from '../contracts/tableChange.js';
import { deps, isConfigured } from '../seams/runtime.js';
import { isDeferredIn, resolveTools } from './toolRegistry.js';
import type { ToolContext } from './toolTypes.js';
import { selectedVault } from './builtin/amadeus.js';

const WIDGET_DATA = /(?:^|\/)WidgetData\/[^/]+\/data\.db$/i;

/** This run has the tool that makes tables, in view or through load_tools. Not known = no: without it there would be no way left. */
function canCreateTable(ctx: ToolContext): boolean {
  const profile = ctx.profile ?? (isConfigured() ? deps().profile : undefined);
  const tool = profile && resolveTools(profile, ctx).get(TABLE_CREATE_TOOL);
  return !!tool && (!!ctx.unlockTools || !!ctx.unlockedTools?.has(tool.name) || !isDeferredIn(ctx, tool.name, tool.deferred));
}
/** Looser than isTable: a table written by hand with a mistake in a row is still meant as one. */
function looksLikeTable(text: string): boolean {
  if (!/^\uFEFF?\s*\{/.test(text)) return false;
  try { const d = JSON.parse(text.replace(/^\uFEFF/, '')); return Array.isArray(d.columns) && (Array.isArray(d.rows) || Array.isArray(d.views)); } catch { return false; }
}

/** Why this path must not be written by a file tool, or null. `next` = what would be written, when the whole content is known. */
export function tableFileRefusal(ctx: ToolContext, abs: string, next?: string): string | null {
  const real = canonicalFuturePath(path.resolve(abs));
  // Either name may be the one the app shows: a link called notes.txt can lead to a table, and Trips.db can be a link.
  if (![abs, real].some((p) => /\.db$/i.test(p)) || WIDGET_DATA.test(real.split(path.sep).join('/'))) return null;
  const vault = selectedVault(ctx);
  const roots = [
    ...(vault.kind === 'local' ? [vault.root] : []), ...vault.protectedRoots, ...(vault.registeredRoots ?? []),
    ...(ctx.amadeusWork ? [ctx.amadeusWork.root] : []),
  ];
  const within = (r: string): boolean => { const root = canonicalFuturePath(path.resolve(r)); return pathWithin(real, root) || pathWithin(path.resolve(abs), root); };
  if (!roots.some(within)) return null;
  // The create tool works in the library that is open now; in another registered one there is no other way.
  const open = [...(vault.kind === 'local' ? [vault.root] : []), ...(ctx.amadeusWork ? [ctx.amadeusWork.root] : [])];
  const made = (): string | null => (next !== undefined && looksLikeTable(next) && open.some(within) && canCreateTable(ctx)
    ? "File tools do not make tables in the user's library. Use amadeus_create_table (load it with load_tools): it makes the columns, views and form questions in one call. " +
      'For a table like an existing one, amadeus_list_tables with table shows how that one is set up.'
    : null);
  let text: string;
  // Not there yet, or unreadable: the write itself reports what is wrong.
  try { text = readFileSync(real, 'utf8'); } catch { return made(); }
  if (!/^\uFEFF?\s*\{/.test(text)) return made();
  try { if (!isTable(JSON.parse(text.replace(/^\uFEFF/, '')))) return made(); } catch { return made(); }
  return "This file is one of the user's tables; file tools do not write tables. Use amadeus_add_rows, amadeus_edit_rows or amadeus_delete_rows " +
    '(load them with load_tools; amadeus_list_tables finds the table). Columns, options, views and form questions: amadeus_change_table.';
}
