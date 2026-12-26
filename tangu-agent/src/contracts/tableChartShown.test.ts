import { describe, expect, it } from 'vitest';
import { tableChartShown } from './tableChange.js';

const query = (as?: string, over: object = {}) => ({ name: 'amadeus_query_table', isError: false, metadata: { dbCard: { v: 1, db: 'a.db', ...(as ? { as } : {}) } }, ...over });
describe('tableChartShown', () => {
  it('counts a table query drawn as a chart, calendar or board as the visual that was asked for', () => {
    for (const as of ['chart', 'line', 'calendar', 'board']) expect(tableChartShown([query(as)])).toBe(true);
  });
  it('does not count plain rows, a failed query, or another tool naming its metadata the same way', () => {
    expect(tableChartShown([query(), query('table'), query('chart', { isError: true }), query('chart', { name: 'mcp__x__y' }), {}])).toBe(false);
  });
});
