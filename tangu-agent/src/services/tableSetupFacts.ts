/**
 * What a change of a table's setup has to know from elsewhere (services/tableSetup.ts asks with `NeedsFacts`): which of its views
 * are published, and who outside the table uses a column that is about to be deleted. Read outside the write lock, which is
 * taken for stale after ten seconds.
 *
 * Not knowing is an answer of its own, never "no": a view whose state could not be read is `unknown`, a search that missed a
 * place is not `complete`.
 */
import { deps, isConfigured } from '../seams/runtime.js';
import type { DbFile } from '../contracts/db/types.js';
import type { DesignUse } from '../contracts/tableChange.js';
import { loadTriggersStrict, sameVault, watchedCols, type ActionSpec } from './museTriggers.js';
import { NeedsFacts, planSetup, setupLinkRefs, type ColumnUses, type PublishInfo, type SetupContext, type SetupFacts, type SetupPlan } from './tableSetup.js';
import { TableInputError } from './tableQuery.js';
import { listDbFiles, readLinked, readTable, type TableSource } from './tableStore.js';
import { readsColumn } from './tableUses.js';
import { listAllWidgets, readWidgetData } from './widgetStore.js';

const PUBLISH_WAIT_MS = 6_000;
/** An old table without views shows one with this id, so many tables share it. */
const SHARED_VIEW_ID = 'v-default';
const nfc = (p: string): string => p.normalize('NFC').replace(/\\/g, '/').replace(/^\.\//, '');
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

/** Other tables, widgets and automations that use a column of this table. */
export async function columnUsesOutside(src: TableSource, rel: string, db: DbFile, colId: string, projectDir?: string | null): Promise<ColumnUses> {
  const uses: DesignUse[] = [];
  let complete = true;
  try {
    const { paths, unreadable } = await listDbFiles(src);
    if (unreadable.length) complete = false;
    for (const p of paths) {
      if (nfc(p) === nfc(rel) || /(?:^|\/)WidgetData\//.test(p)) continue;
      try { const other = (await readTable(src, p)).db; if (readsColumn(other, rel, colId)) uses.push({ k: 'table', name: String(other.name || fileOf(p)) }); } catch { complete = false; }
    }
  } catch { complete = false; }
  try {
    const { widgets, unreadable } = listAllWidgets({ projectDir });
    if (unreadable.length) complete = false;
    for (const w of widgets) {
      if (w.manifest.deletedAt) continue;
      try { const { link } = readWidgetData(w); if (link && db.tableId && link.t === db.tableId && link.fields.some((f) => f.c === colId)) uses.push({ k: 'widget', name: w.manifest.title || w.manifest.name }); } catch { complete = false; }
    }
  } catch { complete = false; }
  // Rules work on the local library only.
  if (src.kind === 'local') try {
    const col = db.columns.find((c) => c.id === colId), names = (ref: string | undefined): boolean => !!ref && (ref === colId || ref.trim().toLowerCase() === String(col?.name ?? '').trim().toLowerCase());
    const here = (p: string): boolean => nfc(p) === nfc(rel);
    for (const t of await loadTriggersStrict()) {
      const c = t.cond as Extract<typeof t.cond, { type: 'db_changed' }>;
      // A rule belongs to the library it was made in; another library may have a table with the same path.
      const pinned = (t.cond.type === 'db_changed' && c.vault) || (t.origin && 'vault' in t.origin ? t.origin.vault : undefined);
      if (pinned && !sameVault(src.root, pinned)) continue;
      const watches = t.cond.type === 'db_changed' && here(c.path) && (watchedCols(c).some(names) || !!c.where?.some((w) => names(w.column)));
      const writes = (a: ActionSpec): boolean => (a.type === 'db_row_add' || a.type === 'db_row_edit') && ((here(a.path) && (Object.keys(a.cells).some(names) || (a.type === 'db_row_edit' && names(a.match?.column)))) ||
        (a.type === 'db_row_edit' && t.cond.type === 'db_changed' && here(c.path) && names(a.rowFrom)));
      if (watches || t.actions?.some(writes)) uses.push({ k: 'automation', name: t.desc });
    }
  } catch { complete = false; }
  return { uses, complete };
}

export interface PreparedSetup { plan: SetupPlan; ctx: SetupContext }

/** Run the plan, looking up what it asks for. The context that comes back answers the same questions under the lock. */
export async function prepareSetup(src: TableSource, rel: string, db: DbFile, changes: unknown, opts: {
  newId(key: string): string; locale?: string; projectDir?: string | null; findTable(ref: string): Promise<string>;
}): Promise<PreparedSetup> {
  const linked = new Map<string, { rel: string; db: DbFile }>();
  for (const ref of setupLinkRefs(changes)) {
    const to = await opts.findTable(ref), at = to === rel ? db : (await readTable(src, to)).db;
    if (at.source) throw new TableInputError('A link column cannot point at a table whose rows are notes.', { links_to: ref });
    linked.set(ref, { rel: to, db: at });
  }
  const links = new Map([...await readLinked(src, db), ...[...linked.values()].map((t) => [t.rel, t.db] as const)]);
  const facts: SetupFacts = { publish: new Map(), uses: new Map() };
  const ctx: SetupContext = { newId: opts.newId, locale: opts.locale, linked, links, self: rel, facts };
  for (;;) {
    try { return { plan: planSetup(db, changes, ctx), ctx }; } catch (e) {
      if (!(e instanceof NeedsFacts)) throw e;
      await Promise.all([
        ...e.views.map(async (id) => { facts.publish.set(id, await publishInfo(src, rel, id)); }),
        ...e.columns.map(async (id) => { facts.uses.set(id, await columnUsesOutside(src, rel, db, id, opts.projectDir)); }),
      ]);
    }
  }
}
