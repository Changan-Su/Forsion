import { randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { parseDocument } from 'yaml';
import type { ToolCall } from '../core/types.js';
import { contentFingerprint } from './readState.js';

type Column = { refs: string[]; width: number };
type Row = { columns: Column[]; tail: string; section?: unknown };
type Edit = { old_string: string; new_string: string };

function requireLayout(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error(reason);
}

// Compile only complete, already read local notes. Never read a path from a tool argument here.
// These are ordinary exact replacements before approval, incl. the original bytes of every affected range.
export function planNoteColumns(text: string, specs: unknown): Edit[] {
  requireLayout(Array.isArray(specs) && specs.length > 0 && specs.length <= 24, 'Specify 1–24 rows.');
  requireLayout(!/[\0\uFFFD]|\r(?!\n)|^\uFEFF/.test(text), 'Unsupported source encoding.');
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(nl);
  requireLayout(!lines.some(s => s.includes('\n')), 'Mixed line endings.');
  const header = lines[0] === '---';
  const close = header ? lines.indexOf('---', 1) : -1;
  requireLayout(header ? close > 0 : !/^---/.test(lines[0]), 'Unclear frontmatter boundary.');
  const fm = lines.slice(1, close > 0 ? close : 1);
  const doc = parseDocument(fm.join('\n'));
  requireLayout(!doc.errors.length && !doc.warnings.length, 'Invalid frontmatter.');
  const props = doc.toJS({ maxAliasCount: 0 }) ?? {};
  requireLayout(typeof props === 'object' && !Array.isArray(props), 'Expected a frontmatter map.');
  const keys = Object.keys(props).filter(k => k.startsWith('amadeus_'));
  const prefix = 'amadeus_layout: ';
  const line = fm.find(s => s.startsWith(prefix));
  const plain = !keys.length;
  requireLayout(plain || (keys.length === 2 && props.amadeus_schema === 'amadeus.page/4' &&
    keys.includes('amadeus_layout') && line), 'Only plain Markdown and simple page/4 layouts are supported.');
  const layout = plain ? { v: 4, rows: [] } : JSON.parse(line!.slice(prefix.length));
  // No reformatting of existing layout metadata (including numbers and unknown extensions).
  requireLayout(layout?.v === 4 && Array.isArray(layout.rows) && (plain || prefix + JSON.stringify(layout) === line),
    'Expected compact v4 layout JSON.');
  const ids = new Map<string, number>();
  lines.forEach((s, i) => {
    if (i <= close) return;
    requireLayout(!/^\s*(?:\x60{3,}|~{3,})/.test(s), 'Cannot safely infer blocks around code fences.');
    const id = /^<!-- a ([\w-]+) -->$/.exec(s)?.[1];
    if (id) {
      requireLayout(!ids.has(id), 'Duplicate marker.');
      ids.set(id, i + 1);
    } else requireLayout(!/<!--|-->|^\s*(?:<\/?[a-zA-Z]|\$\$)|^(?: {4}|\t)\S/.test(s),
      'Cannot safely infer blocks around HTML, math, indentation or paired markers.');
  });
  const rows: { first: number; last: number; row: Row }[] = [];
  const ordered = [...ids.keys()];
  let cursor = 0;
  for (const row of layout.rows as Row[]) {
    requireLayout(!row?.section && Array.isArray(row?.columns) && row.columns.length >= 2, 'Invalid or styled row.');
    const first = ids.get(ordered[cursor]);
    for (const c of row.columns) {
      requireLayout(Array.isArray(c?.refs) && c.refs.length && Number.isFinite(c.width) && c.width > 0, 'Invalid column.');
      for (const ref of c.refs) requireLayout(typeof ref === 'string' && ordered[cursor++] === ref, 'Missing or reordered reference.');
    }
    requireLayout(first && typeof row.tail === 'string' && ordered[cursor++] === row.tail, 'Missing row boundary.');
    rows.push({ first, last: ids.get(row.tail)!, row });
  }
  requireLayout(cursor === ordered.length, 'Unbound markers require manual review.');
  const fresh = () => {
    let id: string;
    do { id = 'c' + randomBytes(5).toString('hex'); } while (ids.has(id) || text.includes(id));
    ids.set(id, -1);
    return id;
  };
  const anchor = (id: string) => '<!-- a ' + id + ' -->';
  const edits: Edit[] = [];
  let previous = close + 1;
  for (const spec of specs) {
    requireLayout(typeof spec === 'string' && spec.length <= 96, 'Use one short line-range string per row.');
    const spans = spec.split(',').map(part => {
      const m = /^([1-9]\d*)(?:-([1-9]\d*))?$/.exec(part.trim());
      requireLayout(m, 'Expected 1-based ranges like 8-12,14-18.');
      const start = Number(m[1]), end = Number(m[2] ?? m[1]);
      requireLayout(start > previous && start <= end && end <= lines.length &&
        lines[start - 1].trim() && lines[end - 1].trim(), 'Use ordered, nonempty body ranges.');
      previous = end;
      return { start, end };
    });
    requireLayout(spans.length >= 2 && spans.length <= 6, 'Select 2–6 columns per row.');
    const first = spans[0].start, last = spans[spans.length - 1].end;
    requireLayout(rows.every(r => last < r.first || first > r.last), 'Selection overlaps an existing row.');
    requireLayout((first === close + 2 || !lines[first - 2].trim()) && !lines[last]?.trim(),
      'Select whole blocks with a blank line before and after.');
    const body = lines.slice(first - 1, last);
    const columns = spans.map(({ start }, i) => {
      if (i) {
        const gap = lines.slice(spans[i - 1].end, start - 1);
        requireLayout(gap.length && gap.every(l => !l.trim()), 'Separate complete columns with blank lines only.');
      }
      const id = fresh();
      body[start - first] = anchor(id) + nl + nl + body[start - first];
      return { refs: [id], width: 1 };
    });
    const tail = fresh();
    body.push('', anchor(tail));
    rows.push({ first, last, row: { columns, tail } });
    edits.push({ old_string: lines.slice(first - 1, last).join(nl), new_string: body.join(nl) });
  }
  layout.rows = rows.sort((a, b) => a.first - b.first).map(r => r.row);
  const updated = prefix + JSON.stringify(layout);
  // A flow map or indented frontmatter can be valid on its own but invalid after inserting
  // top-level keys. Check the resulting header and retain every non-layout property.
  const schema = 'amadeus_schema: amadeus.page/4';
  const nextHeader = plain ? [schema, updated, ...fm] : fm.map(s => s === line ? updated : s);
  const next = parseDocument(nextHeader.join('\n'));
  requireLayout(!next.errors.length && !next.warnings.length &&
    isDeepStrictEqual(next.toJS({ maxAliasCount: 0 }), { ...props, amadeus_schema: 'amadeus.page/4', amadeus_layout: layout }),
    'Cannot safely insert layout into this frontmatter.');
  if (plain) {
    const block = ['---', schema, updated, ...(header ? [] : ['---'])].join(nl) + nl;
    if (header) {
      // Match only the opening and first property, not the whole private header.
      const original = lines.slice(0, 2).join(nl);
      edits.push({ old_string: original, new_string: block + lines[1] });
    } else {
      const firstLine = lines.findIndex(l => l.trim());
      const opening = lines.slice(0, firstLine + 1).join(nl);
      if (text.startsWith(edits[0].old_string, opening.length - lines[firstLine].length)) {
        const leading = opening.slice(0, opening.length - lines[firstLine].length);
        edits[0].old_string = leading + edits[0].old_string;
        edits[0].new_string = block + leading + edits[0].new_string;
      } else edits.push({ old_string: opening, new_string: block + opening });
    }
  } else edits.push({ old_string: line!, new_string: updated });
  for (const edit of edits) {
    const from = text.indexOf(edit.old_string);
    requireLayout(edit.old_string && from >= 0 && text.lastIndexOf(edit.old_string) === from, 'Ambiguous selection. Include unique surrounding lines.');
  }
  return edits;
}

export class ColumnRead {
  private source?: { path: string; text: string };
  remember(path: string, text: string): void {
    if (/\.md$/i.test(path) && !/\.(mindmap|excalidraw|db)\.md$/i.test(path) && text.length <= 32_000) this.source = { path, text };
  }

  expand(call: ToolCall, resolve: (p: string) => string, errors: WeakMap<ToolCall, string>): ToolCall {
    if (call.function.name !== 'multi_edit') return call;
    let a;
    try { a = JSON.parse(call.function.arguments); } catch { return call; }
    if (!a || a.note_columns == null || (Array.isArray(a.note_columns) && !a.note_columns.length)) return call;
    try {
      requireLayout(Array.isArray(a.edits) && !a.edits.length, 'Use edits: [] with note_columns.');
      requireLayout(this.source && typeof a.path === 'string' && resolve(a.path) === this.source.path,
        'First read the complete target note (up to 32000 characters).');
      const edits = planNoteColumns(this.source.text, a.note_columns);
      const args = { path: a.path, edits, note_revision: contentFingerprint(this.source.text) };
      const planned = { ...call, function: { ...call.function, arguments: JSON.stringify(args) } };
      plans.add(planned);
      return planned;
    } catch (error) {
      errors.set(call, 'Error: No edits applied. ' + (error instanceof Error ? error.message : 'Invalid note.'));
      return call;
    }
  }
}

// Only the engine can mark a prepared call. A hook or approval override may reserialize
// it, but cannot drop the read revision, retarget it or alter the approved replacements.
const plans = new WeakSet<ToolCall>();
export function changedColumnPlan(original: ToolCall, rewritten: ToolCall): boolean {
  if (original === rewritten || !plans.has(original)) return false;
  try {
    return !isDeepStrictEqual(JSON.parse(original.function.arguments), JSON.parse(rewritten.function.arguments));
  } catch { return true; }
}
