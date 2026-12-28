/** 白板测试夹具(src/services/boardFile.test.ts 与 src/tools/builtin/board.test.ts 共用)。 */
import LZString from 'lz-string';
import { blankDrawing, type RawElement } from '../../src/services/boardFile.js';

export const el = (o: Partial<RawElement> & { id: string; type: string }): RawElement => ({
  x: 0, y: 0, width: 100, height: 50, version: 1, versionNonce: 1, isDeleted: false, groupIds: [], frameId: null,
  strokeColor: '#1e1e1e', backgroundColor: 'transparent', ...o,
});

/** 一块小板:frame 里两个带字形状 + 一根带字箭头;frame 外一段自由文字和一个形状成组;一个墓碑。 */
export const fixtureElements = (): RawElement[] => [
  el({ id: 'f1', type: 'frame', name: 'Phase 1', x: -20, y: -20, width: 600, height: 400 }),
  el({ id: 'r1', type: 'rectangle', x: 0, y: 0, width: 160, height: 80, frameId: 'f1', backgroundColor: '#a5d8ff', boundElements: [{ id: 't1', type: 'text' }] }),
  el({ id: 't1', type: 'text', text: 'Login', originalText: 'Login', containerId: 'r1', x: 50, y: 30, width: 60, height: 25, frameId: 'f1' }),
  el({ id: 'e2', type: 'ellipse', x: 300, y: 0, width: 120, height: 80, frameId: 'f1' }),
  el({ id: 't2', type: 'text', text: 'API', originalText: 'API', containerId: 'e2', x: 340, y: 30, width: 40, height: 25, frameId: 'f1' }),
  el({ id: 'a1', type: 'arrow', x: 160, y: 40, width: 140, height: 0, points: [[0, 0], [140, 0]], startBinding: { elementId: 'r1' }, endBinding: { elementId: 'e2' } }),
  el({ id: 't3', type: 'text', text: 'calls', containerId: 'a1', x: 210, y: 30, width: 40, height: 20 }),
  el({ id: 'tx', type: 'text', text: 'Free note\nsecond line', x: 1000, y: 500, width: 120, height: 50, groupIds: ['g1'] }),
  el({ id: 'r3', type: 'rectangle', x: 1000, y: 600, width: 100, height: 100, groupIds: ['g1'] }),
  el({ id: 'd1', type: 'rectangle', x: 5000, y: 5000, isDeleted: true }),
];

const sceneJson = (els: RawElement[]): string => JSON.stringify({ type: 'excalidraw', version: 2, source: 'test', elements: els, appState: { viewBackgroundColor: '#ffffff' } });
export const plainBoard = (els: RawElement[]): string => blankDrawing(sceneJson(els));
/** 压缩态,照 desktop format.ts 的 compress:compressToBase64,每 256 字一块、块后空一行。 */
export const compressedBoard = (els: RawElement[]): string => {
  const b64 = LZString.compressToBase64(sceneJson(els));
  let chunks = '';
  for (let i = 0; i < b64.length; i += 256) chunks += `${b64.slice(i, i + 256)}\n\n`;
  return '---\n\nexcalidraw-plugin: parsed\ntags: [excalidraw]\n\n---\n==⚠  Switch to EXCALIDRAW VIEW ⚠==\n\n\n# Excalidraw Data\n\n## Text Elements\nLogin ^t1\n\n%%\n'
    + `## Drawing\n\`\`\`compressed-json\n${chunks.trim()}\n\`\`\`\n%%`;
};

