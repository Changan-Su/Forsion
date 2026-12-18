/**
 * scripts/lib/visual-layers-judge.mjs(live 台架 visuallayers 的判据)假绿回归(Codex 评审 12-18 #12/#13):
 * 失败调用里的合法图 + 另一次成功调用只有段落、注释里的合法图都必须判红;无引号 type=application/json 的合法图要判绿;
 * 只画一两栏、没有三框 row、没有栏底代价的也判红。真模型那半在 `--only visuallayers` 里跑,不在这里。
 */
import { describe, it, expect } from 'vitest';
import { loadLayers, fsLayersSources, judgeVisualLayers } from '../scripts/lib/visual-layers-judge.mjs';

const Layers = loadLayers();
const col = (label, layers, notes) => ({ label, layers, ...(notes ? { notes } : {}) });
const FOUR = {
  title: 'Four ways to extend a plugin',
  columns: [
    col('A Edit the plugin', [{ label: 'My changes' }, { label: 'Original plugin', detail: 'Edited; upgrades conflict', tone: 'warn' }], ['Every upgrade conflicts', 'Hard to undo']),
    col('B Extension packs', [{ row: [{ label: 'Ext 1' }, { label: 'Ext 2' }, { label: 'Ext 3' }] }, { label: 'Host hook table', detail: 'Merged at use' }, { label: 'Original plugin', tone: 'strong' }], ['Anchors checked per release']),
    col('C Fork', [{ label: 'My copy' }, { label: 'Original plugin', detail: 'No longer followed' }], ['Upstream fixes lost']),
    col('D Script only', [{ label: 'Script' }, { label: 'Public API', detail: 'Only what the author exposes' }]),
  ],
};
const figure = (data, type = '"application/json"') => `<fs-layers><script type=${type}>${JSON.stringify(data)}</script></fs-layers>`;
let seq = 0;
const call = (html, isError = false) => {
  const id = `call_${++seq}`;
  return { arg: { id, name: 'sketch', arguments: JSON.stringify({ html }) }, res: { id, name: 'sketch', isError } };
};
const ev = (...calls) => ({ toolArgs: calls.map((c) => c.arg), toolResults: calls.map((c) => c.res) });

describe('visuallayers judge', () => {
  it('passes one successful card with a valid four-column figure (baseline)', () => {
    const r = judgeVisualLayers(ev(call(figure(FOUR))), Layers);
    expect(r.detail).toContain('shape=true');
    expect(r.pass).toBe(true);
  });

  it('does not stitch a failed call holding the figure to a successful call holding only prose', () => {
    expect(judgeVisualLayers(ev(call(figure(FOUR), true), call('<p>Here is the comparison.</p>')), Layers).pass).toBe(false);
  });

  it('ignores a figure inside an HTML comment', () => {
    expect(fsLayersSources(`<!-- ${figure(FOUR)} --><p>prose</p>`)).toEqual([]);
    expect(judgeVisualLayers(ev(call(`<!-- ${figure(FOUR)} --><p>prose</p>`)), Layers).pass).toBe(false);
  });

  it('accepts an unquoted type=application/json data script', () => {
    expect(judgeVisualLayers(ev(call(figure(FOUR, 'application/json'))), Layers).pass).toBe(true);
  });

  it('fails when any fs-layers is invalid or the figure lacks the asked-for shape', () => {
    const broken = { columns: [col('X', [{ row: [{ label: 'only one' }] }])] };
    expect(judgeVisualLayers(ev(call(figure(FOUR) + figure(broken))), Layers).pass).toBe(false);
    expect(judgeVisualLayers(ev(call(figure({ columns: FOUR.columns.slice(0, 2) }))), Layers).pass).toBe(false);
    const noRow = { columns: FOUR.columns.map((c) => ({ ...c, layers: c.layers.filter((L) => !('row' in L)) })) };
    expect(judgeVisualLayers(ev(call(figure(noRow))), Layers).pass).toBe(false);
    const noNotes = { columns: FOUR.columns.map(({ notes, ...c }) => c) };
    expect(judgeVisualLayers(ev(call(figure(noNotes))), Layers).pass).toBe(false);
    expect(judgeVisualLayers(ev(call('<fs-layers><script type="application/json">{broken</script></fs-layers>')), Layers).pass).toBe(false);
  });
});
