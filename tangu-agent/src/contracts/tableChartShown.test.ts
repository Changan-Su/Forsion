import { describe, expect, it } from 'vitest';
import { tableChartShown } from './tableChange.js';

const query = (as?: string, over: object = {}) => ({ name: 'amadeus_query_table', isError: false, metadata: { dbCard: { v: 1, db: 'a.db', ...(as ? { as } : {}) } }, ...over });
describe('tableChartShown', () => {
  it('counts a table query drawn as a chart, calendar or board as the visual that was asked for', () => {
    for (const as of ['chart', 'line', 'calendar', 'board']) expect(tableChartShown([query(as)])).toBe(true);
  });
  it('goes by the card that is left: the last query of a table, and none for a table that was changed', () => {
    const change = { name: 'amadeus_edit_rows', isError: false, metadata: { tableChange: { v: 1, changeId: 'x', db: 'a.db', name: 'A', columns: [], added: [], edited: [], deleted: [], counts: { added: 0, edited: 0, deleted: 0 } } } };
    expect(tableChartShown([query('chart'), query()])).toBe(false);
    expect(tableChartShown([query(), query('chart')])).toBe(true);
    expect(tableChartShown([query('chart'), change])).toBe(false);
    expect(tableChartShown([query('chart'), query('chart', { metadata: { dbCard: { v: 1, db: 'a.db', none: true } } })])).toBe(false);
  });
  it('does not count plain rows, a failed query, or another tool naming its metadata the same way', () => {
    expect(tableChartShown([query(), query('table'), query('chart', { isError: true }), query('chart', { name: 'mcp__x__y' }), {}])).toBe(false);
  });
});
