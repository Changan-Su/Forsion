/**
 * File tools must not write over a table in the user's library: they would skip the lock, the row merge, the approval
 * card and the per-cell undo, and one wrong character makes the table unreadable. Only files that are tables by content,
 * inside a library, are held back: a project's own SQLite `.db` and a widget's data.db are ordinary files here. Moving or
 * trashing a whole table stays a file operation. Commands (run_bash) are not covered.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { canonicalFuturePath, pathWithin } from '../sandbox/hostSandboxProtection.js';
import { isTable } from '../services/tableStore.js';
import type { ToolContext } from './toolTypes.js';
import { selectedVault } from './builtin/amadeus.js';

const WIDGET_DATA = /(?:^|\/)WidgetData\/[^/]+\/data\.db$/i;

/** Why this path must not be written by a file tool, or null. */
export function tableFileRefusal(ctx: ToolContext, abs: string): string | null {
  if (!/\.db$/i.test(abs)) return null;
  const real = canonicalFuturePath(path.resolve(abs));
  if (!/\.db$/i.test(real) || WIDGET_DATA.test(real.split(path.sep).join('/'))) return null;
  const vault = selectedVault(ctx);
  const roots = [
    ...(vault.kind === 'local' ? [vault.root] : []), ...vault.protectedRoots, ...(vault.registeredRoots ?? []),
    ...(ctx.amadeusWork ? [ctx.amadeusWork.root] : []),
  ];
  if (!roots.some((r) => pathWithin(real, canonicalFuturePath(path.resolve(r))))) return null;
  let text: string;
  // Not there yet, or unreadable: the write itself reports what is wrong.
  try { text = readFileSync(real, 'utf8'); } catch { return null; }
  if (!/^\uFEFF?\s*\{/.test(text)) return null;
  try { if (!isTable(JSON.parse(text.replace(/^\uFEFF/, '')))) return null; } catch { return null; }
  return "This file is one of the user's tables; file tools do not write tables. Use amadeus_add_rows, amadeus_edit_rows or amadeus_delete_rows " +
    '(load them with load_tools; amadeus_list_tables finds the table). To change columns or views, ask the user to do it in the app.';
}
