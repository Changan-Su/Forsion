/**
 * What people outside see of a table: which of its views are published, and what taking back a change of the agent would show
 * them again. Asked before anything is written; looked at once more under the write lock.
 */
import { createHash } from 'node:crypto';
import { deps, isConfigured } from '../seams/runtime.js';
import { formColumns, formFields, formLabel, withKeep } from '../contracts/db/formView.js';
import { projectView } from '../contracts/db/publishView.js';
import { viewsOf, type DbFile, type DbView } from '../contracts/db/types.js';
import type { TableExposure } from '../contracts/tableChange.js';
import type { PublishInfo } from './tableSetup.js';
import type { TableSource } from './tableStore.js';

const PUBLISH_WAIT_MS = 6_000;
/** An old table without views shows one with this id, so many tables share it. */
const SHARED_VIEW_ID = 'v-default';
export const nfc = (p: string): string => p.normalize('NFC').replace(/\\/g, '/').replace(/^\.\//, '');
/** Two names that differ in case are one file on most computers. */
const fileOf = (p: string): string => nfc(p).split('/').pop()!.toLowerCase();

/** Asked with the signed-in account, by view id: a local library does not know its place in the cloud. Without an account, or on
 *  a server without the feature, nothing can be published (the app reads it the same way, useFormPublish.ts). */
export async function publishInfo(src: TableSource, rel: string, viewId: string): Promise<PublishInfo> {
  const ask = isConfigured() ? deps().brain.amadeus?.viewPublishes : undefined;
  // An online library is always the account's; there, no way to ask is not an answer.
  if (!ask) return { state: src.kind === 'online' ? 'unknown' : 'none' };
  let list;
  try { list = await ask(viewId, { signal: AbortSignal.timeout(PUBLISH_WAIT_MS) }); } catch { return { state: 'unknown' }; }
  if (!list) return { state: 'none' };
  // The settings of a form are taken only from the link of this very file: a copy of a table has the same view ids.
  // An online library is known by its id; a local one only by the name of the file, and then two tables of that name leave open
  // whose settings these are.
  const mine = list.filter((p) => p.viewId === viewId && fileOf(p.path) === fileOf(rel)), exact = src.kind === 'online' ? mine.filter((p) => p.vaultId === src.ref.vaultId) : mine;
  const [here, ...more] = exact.length ? exact : mine;
  if (here) return { state: 'live', ...(here.keep && exact.length > 0 && `/${nfc(here.path)}`.toLowerCase().endsWith(`/${nfc(rel)}`.toLowerCase()) && more.every((p) => p.vaultId === here.vaultId && p.path === here.path) ? { keep: here.keep } : {}) };
  return { state: list.some((p) => p.viewId === viewId) && viewId !== SHARED_VIEW_ID ? 'unknown' : 'none' };
}

// ── What an undo would show again ──────────────────────────────────────────

/** Places a visitor sees something in, [row, column] → what is there. For a form: the questions. */
type Shown = Map<string, { row: string; col: string; name: string; value: unknown }>;
const at = (row: string, col: string): string => JSON.stringify([row, col]);

function shown(db: DbFile, view: DbView | undefined, rel: string, now: Date, info?: PublishInfo): Shown {
  const out: Shown = new Map();
  if (!view) return out;
  if (view.type === 'form') {
    // A form that lost its list, and nobody knows what it was: count no question as visible now.
    if (!view.form?.fields && !info?.keep) return out;
    const own = withKeep(view, info?.keep);
    for (const c of formFields(formColumns(db), own)) out.set(at('', c.id), { row: '', col: c.id, name: formLabel(own, c), value: '' });
    return out;
  }
  const r = projectView(db, view, rel, now);
  if (!r.ok) return out;
  for (const row of r.db.rows) for (const c of r.db.columns) {
    const value = row.cells[c.id];
    if (value != null && value !== '') out.set(at(row.id, c.id), { row: row.id, col: c.id, name: c.name, value });
  }
  return out;
}

export interface Exposures { list: TableExposure[]; /** Stands for exactly this content in exactly these views. */ token: string; /** Views whose state was not looked up. */ missing: string[] }

/** Places that are blank or hidden for visitors now and would show something after. What only reads differently in a place they
 *  see anyway does not count. `facts`: what is known about each view; without an entry it is taken as not known. */
export function exposures(before: DbFile, after: DbFile, rel: string, now: Date, facts: ReadonlyMap<string, PublishInfo>): Exposures {
  const list: TableExposure[] = [], missing: string[] = [], seen: unknown[] = [];
  const was = new Map(viewsOf(before).map((v) => [v.id, v]));
  for (const v of viewsOf(after)) {
    const old = was.get(v.id), info = facts.get(v.id);
    if (info?.state === 'none') continue;
    // The same settings on the same columns ask the same questions, also when nobody knows which.
    if (v.type === 'form' && old && JSON.stringify([old.form, old.hidden]) === JSON.stringify([v.form, v.hidden]) && JSON.stringify(before.columns.map((c) => [c.id, c.type])) === JSON.stringify(after.columns.map((c) => [c.id, c.type]))) continue;
    const had = shown(before, old, rel, now, info), fresh = [...shown(after, v, rel, now, info)].filter(([k]) => !had.has(k)).map(([, x]) => x);
    if (!fresh.length) continue;
    if (!info) missing.push(v.id);
    const rows = new Set([...had.values()].map((x) => x.row)), cols = new Set([...had.values()].map((x) => x.col));
    const newRows = new Set(fresh.filter((x) => !rows.has(x.row)).map((x) => x.row));
    const names = new Map(fresh.filter((x) => !cols.has(x.col) || rows.has(x.row)).map((x) => [x.col, x.name]));
    const state = info?.state === 'live' ? 'live' : 'unknown';
    list.push({ view: String(v.name ?? ''), state, cols: [...names.values()], rows: v.type === 'form' ? 0 : newRows.size, ...(v.type === 'form' ? { form: true } : {}) });
    seen.push([v.id, state, v.name, fresh.map((x) => [x.row, x.col, x.name, x.value]).sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1))]);
  }
  return { list, missing, token: createHash('sha256').update(JSON.stringify(seen)).digest('hex') };
}
