/**
 * What people outside see of a table: which of its views are published, and what taking back a change of the agent would show
 * them again. The state of a view is looked up before the write lock is taken; the content is compared again under it.
 */
import { createHash } from 'node:crypto';
import { deps, isConfigured } from '../seams/runtime.js';
import { publicForm, withKeep } from '../contracts/db/formView.js';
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

/** The rows a visitor sees, and the places they see something in. For a form: the questions, and what a question asks to fill in. */
interface Shown { rows: Set<string>; places: Map<string, { row: string; col: string; name: string; value: unknown }> }

function shown(db: DbFile, view: DbView | undefined, rel: string, now: Date, info?: PublishInfo): Shown {
  const out: Shown = { rows: new Set(), places: new Map() };
  const put = (row: string, col: string, name: string, value: unknown): void => { out.places.set(JSON.stringify([row, col]), { row, col, name, value }); };
  if (!view) return out;
  if (view.type === 'form') {
    for (const q of publicForm(db, withKeep(view, info?.keep)).questions) {
      put('', q.id, q.label, q);
      for (const f of q.fill ?? []) put(f.option, f.id, db.columns.find((c) => c.id === f.id)?.name ?? f.option, f);
    }
    return out;
  }
  const r = projectView(db, view, rel, now);
  if (!r.ok) return out;
  for (const row of r.db.rows) {
    out.rows.add(row.id);
    for (const c of r.db.columns) {
      const value = row.cells[c.id];
      if (value != null && value !== '' && !(Array.isArray(value) && !value.length)) put(row.id, c.id, c.name, value);
    }
  }
  return out;
}

export interface Exposures {
  list: TableExposure[];
  /** Differs as soon as one of these views, its state, or something that would come into sight differs. */
  token: string;
  /** Views that have to be looked up before `list` can be relied on. */
  missing: string[];
}

/** Places that are blank or hidden for visitors now and would show something after. What only reads differently in a place they
 *  see anyway does not count. `facts`: what was looked up, by view id. */
export function exposures(before: DbFile, after: DbFile, rel: string, now: Date, facts: ReadonlyMap<string, PublishInfo>): Exposures {
  const list: TableExposure[] = [], missing: string[] = [], seen: unknown[] = [];
  const was = new Map(viewsOf(before).map((v) => [v.id, v]));
  const asks = (db: DbFile, v: DbView): string => JSON.stringify([v.form, v.hidden, db.columns.map((c) => [c.id, c.type])]);
  for (const v of viewsOf(after)) {
    const old = was.get(v.id), info = facts.get(v.id), form = v.type === 'form';
    if (info?.state === 'none') continue;
    // A form that lost its list of questions: only the server knows which ones visitors see.
    if (form && !info && (!v.form?.fields || (old && !old.form?.fields)) && !(old && asks(before, old) === asks(after, v))) { missing.push(v.id); continue; }
    const had = shown(before, old, rel, now, info), fresh = [...shown(after, v, rel, now, info).places].filter(([k]) => !had.places.has(k)).map(([, x]) => x);
    if (!fresh.length) continue;
    if (!info) { missing.push(v.id); continue; }
    const cols = new Set([...had.places.values()].map((x) => x.col));
    const names = (of: typeof fresh): string[] => [...new Map(of.map((x) => [x.col, x.name])).values()];
    const back = form ? [] : fresh.filter((x) => !had.rows.has(x.row));
    // A column nobody saw before is named as a column, also when it comes with new rows.
    list.push({
      view: String(v.name ?? ''), state: info.state, ...(form ? { form: true } : {}),
      cols: names(fresh.filter((x) => form || !cols.has(x.col) || had.rows.has(x.row))),
      rows: new Set(back.map((x) => x.row)).size, rowCols: names(back),
    });
    seen.push([v.id, info.state, v.name, fresh.map((x) => JSON.stringify([x.row, x.col, x.name, x.value])).sort()]);
  }
  return { list, missing, token: createHash('sha256').update(JSON.stringify(seen)).digest('hex') };
}
