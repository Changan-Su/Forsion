import { describe, expect, it } from 'vitest';
import { changedColumnPlan, ColumnRead, planNoteColumns } from './noteColumns.js';
import type { ToolCall } from '../core/types.js';
import { deferredPreview } from '../services/approvals.js';

const oldRow = { columns: [{ refs: ['aa'], width: 2 }, { refs: ['bb'], width: 1 }], tail: 'zz' };
const meta = 'amadeus_layout: ' + JSON.stringify({ v: 4, rows: [oldRow] });
const raw = ['---', 'amadeus_schema: amadeus.page/4', meta, 'tags: [a]', '---', '# Page', '',
  '**North**', '', '![[North.png|400]]', '', '**South**', '', '![[South.png|400]]', '',
  '## Previous', '', '<!-- a aa -->', 'A', '<!-- a bb -->', 'B', '<!-- a zz -->', '',
  'C', '', 'D', '', 'End'].join('\n');

function apply(text: string, specs: string[]) {
  return planNoteColumns(text, specs).reduce((s, e) => s.replace(e.old_string, () => e.new_string), text);
}
function rows(text: string) {
  return JSON.parse(/^amadeus_layout: (.+)$/m.exec(text)![1]).rows;
}

describe('note column plans', () => {
  it.each(['\n', '\r\n'])('inserts two rows around an unchanged original using %j', nl => {
    const text = raw.replaceAll('\n', nl);
    const next = apply(text, ['8-10,12-14', '24,26']);
    const [first, original, last] = rows(next);
    expect(original).toEqual(oldRow);
    expect(next).toContain(text.slice(text.indexOf('## Previous'), text.indexOf('<!-- a zz -->')));
    expect(next).toContain('tags: [a]' + nl + '---' + nl + '# Page');
    expect(next).toContain('<!-- a ' + first.columns[0].refs[0] + ' -->' + nl + nl + '**North**');
    expect(next).toContain('<!-- a ' + last.tail + ' -->' + nl + nl + 'End');
    const marks = [...next.matchAll(/^<!-- a ([\w-]+) -->/gm)].map(m => m[1]);
    expect(new Set(marks).size).toBe(9);
    expect(marks).toEqual(rows(next).flatMap((r: typeof oldRow) => [...r.columns.flatMap(c => c.refs), r.tail]));
    if (nl.length === 2) expect(next.replaceAll(nl, '')).not.toContain('\n');
  });

  it.each([['', '1,3'], ['\n', '2,4'], ['\n# Page\n\n', '4,6'], ['---\ntags: [kept]\n---\n', '4,6'], ['# Atlas\n\n', '3,5']])('upgrades only plain Markdown %s', (prefix, spec) => {
    const next = apply(prefix + 'Left\n\nRight', [spec]);
    expect(next).toContain('amadeus_schema: amadeus.page/4');
    expect(rows(next)).toHaveLength(1);
    expect(next).toContain(prefix.replace(/^---\n/, ''));
    expect(next).toMatch(/Left[\s\S]+Right/);
  });

  it.each(['8,14', '14,8', '8-10,10-14', '2,4', '8,9', '18,20', '24,900', '8-10', '0,2', '8,12;13'])(
    'rejects unsafe or incomplete ranges %s', spec => expect(() => apply(raw, [spec])).toThrow());

  it.each([
    raw.replace('page/4', 'page/5'), raw.replace('page/4', 'page/3'), raw.replace('tags:', 'amadeus_canvas:'),
    raw.replace('tags:', 'amadeus_private:'), raw.replace('"width":2', '"width":0'),
    raw.replace(' a zz ', ' a aa '), raw.replace(' a aa ', ' a kk '), raw.replace('tags:', 'amadeus_layout:'),
    raw.replace('## Previous', '~~~'), raw.replace('tags:', 'amadeus_page:'),
  ])('leaves malformed or unsupported structure untouched %#', text => {
    expect(() => apply(text, ['8-10,12-14'])).toThrow();
  });

  it.each(['{tags: [x]}', '  title: nested'])('rejects unsafe header insertions (%s)', property => {
    expect(() => apply('---\n' + property + '\n---\nLeft\n\nRight', ['4,6'])).toThrow(/frontmatter/);
  });

  it.each(['<!--', '<pre>', '$$'])('refuses blocks inside %s', start => {
    expect(() => apply(start + '\n\nNorth\n\nSouth\n\n-->\n', ['3,5'])).toThrow();
  });

  it('never splits contiguous Markdown lines into columns', () => {
    expect(() => apply('Title\n====\n', ['1,2'])).toThrow(/blank lines/);
  });

  it('produces an exact reviewable diff and binds it to the complete read', () => {
    const c = new ColumnRead(), errors = new WeakMap<ToolCall, string>();
    const call = (): ToolCall => ({ id: 'col', type: 'function', function: { name: 'multi_edit',
      arguments: JSON.stringify({ path: 'note.md', note_columns: ['8-10,12-14'], edits: [] }) } });
    const expand = () => c.expand(call(), p => p, errors);
    expect(errors.get(expand())).toContain('read the complete');
    c.remember('other.md', raw);
    expect(errors.get(expand())).toContain('read the complete');
    c.remember('note.md', raw);
    const planned = expand();
    expect(errors.has(planned)).toBe(false);
    const a = JSON.parse(planned.function.arguments);
    const override = (args: object) => ({ ...planned, function: { ...planned.function, arguments: JSON.stringify(args) } });
    expect(changedColumnPlan(planned, override({ path: a.path, edits: a.edits }))).toBe(true);
    expect(changedColumnPlan(planned, override({ ...a, path: 'other.md' }))).toBe(true);
    expect(changedColumnPlan(planned, override({ ...a, edits: [] }))).toBe(true);
    expect(changedColumnPlan(planned, override(a))).toBe(false);
    expect(a.note_revision).toBeTruthy();
    expect(a.edits).toHaveLength(2);
    const preview = deferredPreview(planned, 'edit');
    expect(preview).toContain('North.png');
    expect(preview).toContain('amadeus_layout');
    expect(preview).toContain(rows(a.edits[1].new_string)[0].tail);
  });
});
