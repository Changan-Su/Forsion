/** Who uses a column of a table. Pure. Asked before a column is deleted, and before undo takes out one the agent added. */
import { renameColumnAndFormulas } from '../contracts/db/formula.js';
import { fillCols, formColumns, formFields, whenOf } from '../contracts/db/formView.js';
import { groupValueKey } from '../contracts/db/groupRows.js';
import { removeOption } from '../contracts/db/options.js';
import { sortsOf, viewsOf, type DbColumn, type DbFile, type DbView } from '../contracts/db/types.js';
import type { DesignUse } from '../contracts/tableChange.js';

/** Within its own table. `self`: the path of the table, for columns that link back to it. */
export function columnUses(db: DbFile, col: DbColumn, self?: string): DesignUse[] {
  // A formula names a column by its name or its id. The first kind is what a rename would touch, the second is looked for as text.
  const renamed = renameColumnAndFormulas(db.columns, col.id, '\u0001'), byId = [col.id, `id/${encodeURIComponent(col.id)}`];
  const names = (formula: string | undefined): boolean => [...(formula ?? '').matchAll(/\{([^{}]*)\}/g)].some((m) => byId.includes(m[1]!.trim().replace(/^@+/, '')));
  const out: DesignUse[] = db.columns.flatMap((c, i): DesignUse[] => (c.id === col.id ? []
    : c.formula !== renamed[i]!.formula || (c.type === 'formula' && names(c.formula)) ? [{ k: 'formula', name: c.name }]
      : c.lookupRel === col.id || (self !== undefined && readsColumn({ ...db, columns: db.columns.filter((x) => x.id === c.id || x.id === c.lookupRel) }, self, col.id, c.id)) ? [{ k: 'lookup', name: c.name }] : []));
  for (const v of viewsOf(db)) {
    if (v.type === 'form') {
      const at = formFields(formColumns(db), v).findIndex((c) => c.id === col.id);
      const leads = Object.keys(v.form?.when ?? {}).some((id) => whenOf(db.columns, v, id)?.id === col.id);
      if (at >= 0 || leads || fillCols(v).has(col.id) || v.form?.submitterCol === col.id) out.push({ k: 'question', name: v.name, ...(at >= 0 ? { n: at + 1 } : {}) });
    } else if ([...implied(db, v), v.freezeCol, v.groupBy, v.dateCol, v.valueCol, v.treeCol, v.gantt?.startCol, v.gantt?.endCol, v.fold?.timeCol, ...(v.fold?.by ?? []), ...(v.filters ?? []).map((f) => f.colId), ...sortsOf(v).map((s) => s.colId), ...Object.keys(v.stats ?? {})].includes(col.id)) out.push({ k: 'view', name: v.name });
  }
  return out;
}

/** What a view falls back to when it does not say: a board its first select column, a calendar or gantt its first date. */
const implied = (db: DbFile, v: DbView): Array<string | undefined> => {
  const first = (...types: string[]): string | undefined => db.columns.find((c) => types.includes(c.type))?.id, there = (id: string | undefined): boolean => !!id && db.columns.some((c) => c.id === id);
  return v.type === 'kanban' && !there(v.groupBy) ? [first('select')] : v.type === 'calendar' && !there(v.dateCol) ? [first('calendarDate', 'date')] : v.type === 'gantt' && !there(v.gantt?.startCol) ? [first('calendarDate')] : [];
};

/** Another table that reads this column of `self`: through a link that shows it as the title or filters by it, or a lookup.
 *  `only`: ask about this one column of `other`. */
export function readsColumn(other: DbFile, self: string, colId: string, only?: string): boolean {
  const norm = (p: string | undefined): string => String(p ?? '').replace(/\\/g, '/').replace(/^\.\//, '').normalize('NFC');
  const here = norm(self), rel = new Map(other.columns.map((c) => [c.id, c]));
  return other.columns.some((c) => (only === undefined || c.id === only) && ((norm(c.refDb) === here && !!c.refDb && (c.titleCol === colId || c.lookupBackCol === colId || c.lookupCol === colId || !!c.refFilter?.some((f) => f.colId === colId))) ||
    (c.type === 'lookup' && c.lookupCol === colId && !!c.lookupRel && norm(rel.get(c.lookupRel)?.refDb) === here)));
}

/** A view or form refers to this option: a filter, the order or hiding of groups, a default, a condition, a follow-up. */
export function optionInViews(db: DbFile, col: DbColumn, option: string): boolean {
  const cut = removeOption(db, col.id, option);
  if (cut !== db && cut.views !== db.views) return true;
  return !!db.views?.some((v) => v.filters?.some((f) => f.colId === col.id && (Array.isArray(f.value) ? (f.value as unknown[]).includes(option) : f.value === option)) ||
    (v.groupBy === col.id && [...(v.groupOrder ?? []), ...(v.groupHidden ?? [])].includes(groupValueKey(option))));
}
