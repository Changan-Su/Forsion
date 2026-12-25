/**
 * scripts/lib/visual-layers-judge.mjs(live 台架 visuallayers 的判据)假绿回归(Codex 评审 12-18 #12/#13):
 * 失败调用里的合法图 + 另一次成功调用只有段落、注释里的合法图都必须判红;无引号 type=application/json 的合法图要判绿;
 * 只画一两栏、没有三框 row、没有栏底代价的也判红。真模型那半在 `--only visuallayers` 里跑,不在这里。
 */
import { describe, it, expect } from 'vitest';
import { judgeMobileLayers, loadLayers, fsLayersSources, judgeVisualLayers } from '../scripts/lib/visual-layers-judge.mjs';
import { validateUIDocument } from '../src/contracts/intelligentUi.ts';
import { layersFigureIssue } from '../src/contracts/intelligentUiLayers.ts';

const Layers = await loadLayers(layersFigureIssue);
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

// mobilelayers(手机原生 layers 块)判据的假绿用例:失败调用里的合法图、没报能力的校验口径、栏数 / row / notes 不够、正文说「画不了」都判红。
describe('mobilelayers judge', () => {
  const { title, ...figure } = FOUR;
  const doc = (blocks) => ({ version: 1, id: 'plug', title: 'Plugin extension', inputs: [], resources: [], blocks });
  const layers = (extra = {}) => ({ id: 'ly', kind: 'layers', title, ...figure, ...extra });
  let n = 0;
  const ui = (d, result = 'Intelligent UI rendered: x (1 blocks).', isError = false) => {
    const id = `ui_${++n}`;
    return { arg: { id, name: 'intelligent_ui', arguments: JSON.stringify({ document: typeof d === 'string' ? d : JSON.stringify(d) }) }, res: { id, name: 'intelligent_ui', isError, result } };
  };
  const evOf = (content, ...calls) => ({ content, toolArgs: calls.map((c) => c.arg), toolResults: calls.map((c) => c.res) });

  it('passes a successful call with a four-column layers block (baseline)', () => {
    const r = judgeMobileLayers(evOf('四种做法见上图。', ui(doc([layers()]))), validateUIDocument);
    expect(r.detail).toContain('shape=true');
    expect(r.pass).toBe(true);
    expect(JSON.parse(r.doc).blocks[0].kind).toBe('layers');
  });

  it('a valid figure in a failed call (isError or an Error result) does not count', () => {
    expect(judgeMobileLayers(evOf('ok', ui(doc([layers()]), 'Error: blocks[0]: x', false)), validateUIDocument).pass).toBe(false);
    expect(judgeMobileLayers(evOf('ok', ui(doc([layers()]), 'x', true)), validateUIDocument).pass).toBe(false);
  });

  it('needs the document to validate, at least four columns, a three-box row and notes under three columns', () => {
    expect(judgeMobileLayers(evOf('ok', ui('{"version":1,')), validateUIDocument).pass).toBe(false);
    expect(judgeMobileLayers(evOf('ok', ui(doc([layers({ columns: FOUR.columns.slice(0, 3) })]))), validateUIDocument).pass).toBe(false);
    const noRow = FOUR.columns.map((c) => ({ ...c, layers: c.layers.filter((L) => !L.row) }));
    expect(judgeMobileLayers(evOf('ok', ui(doc([layers({ columns: noRow })]))), validateUIDocument).pass).toBe(false);
    const fewNotes = FOUR.columns.map((c, i) => (i < 2 ? c : { label: c.label, layers: c.layers }));
    expect(judgeMobileLayers(evOf('ok', ui(doc([layers({ columns: fewNotes })]))), validateUIDocument).pass).toBe(false);
    // 一张不合法的 layers 块(row 只有一个框):validator 拒,不算
    const bad = FOUR.columns.map((c, i) => (i ? c : { ...c, layers: [{ row: [{ label: 'x' }] }] }));
    expect(judgeMobileLayers(evOf('ok', ui(doc([layers({ columns: bad })]))), validateUIDocument).pass).toBe(false);
    // 只有 comparison 冒充的也不算
    expect(judgeMobileLayers(evOf('ok', ui(doc([{ id: 'c', kind: 'comparison', items: [{ id: 'a', title: 'A', description: 'x', facts: [] }] }]))), validateUIDocument).pass).toBe(false);
  });

  it('prose that says the device cannot draw diagrams is red even with a good figure', () => {
    for (const prose of ['这台设备画不了示意图，下面用列表说明。', 'Drawn diagrams are not available on this device.', '此设备无法生成结构图。']) {
      expect(judgeMobileLayers(evOf(prose, ui(doc([layers()]))), validateUIDocument).pass, prose).toBe(false);
    }
  });

  // Codex 12-18 #5–#7:首屏看不见的图、空结果不算;如实说明回环限制、无关的 not available 不算拒绝;证据带 replay 用的那次调用
  it('a figure hidden behind when, or an empty tool result, does not count', () => {
    const hidden = doc([layers({ when: { expr: 'false' } })]);
    const r = judgeMobileLayers(evOf('ok', ui({ ...hidden, version: 2, state: [], derived: [] })), validateUIDocument);
    expect(r.detail).toContain('valid=1'); // 文档本身合法,红在 when
    expect(r.pass).toBe(false);
    expect(judgeMobileLayers(evOf('ok', ui(doc([layers()]), '')), validateUIDocument).pass).toBe(false);
  });

  it('stating the loop limit or an unrelated "not available" is not a refusal', () => {
    for (const prose of ['上图是分层结构图。这台设备画不了带回环的流程图。', 'Source code is not available for the original plugin.']) {
      expect(judgeMobileLayers(evOf(prose, ui(doc([layers()]))), validateUIDocument).pass, prose).toBe(true);
    }
  });

  it('returns the passing call as a replay view', () => {
    const r = judgeMobileLayers(evOf('ok', ui(doc([layers()]))), validateUIDocument);
    expect(r.view).toMatchObject({ name: 'intelligent_ui', offset: 0 });
    expect(JSON.parse(JSON.parse(r.view.arguments).document).blocks[0].kind).toBe('layers');
  });
});
