import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardRevision, formatBoardHead, parseBoardHead } from '../contracts/board.js';
import {
  BLANK_SCENE_JSON, blankDrawing, boardSnapshot, diffBoardSnapshots, findFrame, formatUserChanges, parseBoardScene, parseDrawing, renderBoardListing,
  type RawElement,
} from './boardFile.js';
import { compressedBoard, el, fixtureElements, plainBoard } from '../../test/fixtures/boardFixtures.js';

const scene = (els: RawElement[]) => parseBoardScene(plainBoard(els))!;
const listing = (els: RawElement[], opts = {}) => renderBoardListing('Plans/Arch.excalidraw.md', scene(els), opts) as string;

describe('file format (copy of desktop format.ts)', () => {
  it('parses plain and compressed boards to the same scene; revision = boardRevision over every element incl. tombstones', () => {
    const els = fixtureElements();
    const plain = parseDrawing(plainBoard(els))!;
    const packed = parseDrawing(compressedBoard(els))!;
    expect(plain.compressed).toBe(false);
    expect(packed.compressed).toBe(true);
    expect(packed.sceneJson).toBe(plain.sceneJson);
    const s = parseBoardScene(compressedBoard(els))!;
    expect(s.elements).toHaveLength(els.length);
    expect(s.revision).toBe(boardRevision(els));
  });

  it('revision: ≥ 64 bits, so element versions that collided under FNV-1a 32 alone now differ; head line still parses', () => {
    // Under the old single FNV-1a 32 both of these were "r21dx1h1" (review finding): a stale edit passed the check.
    const a = boardRevision([{ id: 'shape', version: 1, versionNonce: 1893934050 }]);
    const b = boardRevision([{ id: 'shape', version: 2, versionNonce: 2095039382 }]);
    expect(a).not.toBe(b);
    for (const r of [a, b, boardRevision([])]) expect(r).toMatch(/^r[0-9a-z]{18}[0-9a-z]+$/);
    expect(boardRevision([{ id: 'x', version: 3, versionNonce: 7 }, { id: 'y', version: 1, versionNonce: 2 }]))
      .toBe(boardRevision([{ id: 'y', version: 1, versionNonce: 2 }, { id: 'x', version: 3, versionNonce: 7 }])); // order-free
    expect(boardRevision([{ id: 'a:1', version: 1, versionNonce: 1 }])).not.toBe(boardRevision([{ id: 'a', version: 1, versionNonce: 1 }]));
    expect(parseBoardHead(formatBoardHead('B.excalidraw.md', { added: 1, updated: 0, deleted: 0 }, a))?.revision).toBe(a);
  });

  it('refuses what is not a board (no Drawing section, damaged JSON, no elements array)', () => {
    expect(parseBoardScene('# Just a note\n')).toBeNull();
    expect(parseBoardScene(blankDrawing('{"elements": [oops'))).toBeNull();
    expect(parseBoardScene(blankDrawing('{"type":"excalidraw"}'))).toBeNull();
  });

  it('blank board: parses to no elements', () => {
    const s = parseBoardScene(blankDrawing(BLANK_SCENE_JSON))!;
    expect(s.elements).toEqual([]);
    expect(s.revision).toBe(boardRevision([]));
    expect(renderBoardListing('B.excalidraw.md', s)).toBe(`Board "B.excalidraw.md": revision ${boardRevision([])}; it is empty.`);
  });

  // 同步义务的仪器:desktop 那份在旁边(Genesis 仓)时逐字节比对;单独 vendor 出去时跳过
  const here = path.dirname(fileURLToPath(import.meta.url));
  const desktopFormat = path.resolve(here, '../../../desktop/shared/amadeus/excalidraw/format.ts');
  const desktopLz = path.resolve(here, '../../../desktop/node_modules/lz-string');
  it.skipIf(!existsSync(desktopFormat) || !existsSync(desktopLz))('stays byte-identical to desktop/shared/amadeus/excalidraw/format.ts', async () => {
    const d = await import(desktopFormat);
    expect(BLANK_SCENE_JSON).toBe(d.BLANK_SCENE_JSON);
    expect(blankDrawing(BLANK_SCENE_JSON)).toBe(d.blankDrawing(d.BLANK_SCENE_JSON));
    for (const src of [plainBoard(fixtureElements()), compressedBoard(fixtureElements()), '# nope\n']) expect(parseDrawing(src)).toEqual(d.parseDrawing(src));
  });
});

describe('listing', () => {
  it('header: path, revision, element count, content span, frames; one line per element; bound text folded; tombstones out', () => {
    const els = fixtureElements();
    const out = listing(els);
    const lines = out.split('\n');
    expect(lines[0]).toBe(`Board "Plans/Arch.excalidraw.md": revision ${boardRevision(els)}; 6 element(s) (text bound to a shape or arrow is shown as its label); content spans x -20..1120, y -20..700.`);
    expect(lines[1]).toBe('Frames: f1 "Phase 1" (2)');
    expect(lines).toContain('f1 frame "Phase 1" @-20,-20 600x400 (2 inside)');
    expect(lines).toContain('r1 rectangle "Login" @0,0 160x80 in f1 bg #a5d8ff');
    expect(lines).toContain('e2 ellipse "API" @300,0 120x80 in f1');
    expect(lines).toContain('a1 arrow "calls" r1→e2');
    expect(lines).toContain('tx text "Free note\\nsecond line" @1000,500 120x50 group g1');
    expect(lines.some((l) => /^(t1|t2|t3|d1) /.test(l))).toBe(false);
    expect(out).not.toMatch(/Showing|Next page/);
  });

  it('unbound arrow ends show as coordinates', () => {
    const out = listing([el({ id: 'a9', type: 'arrow', x: 10, y: 20, points: [[0, 0], [100, 50]] })]);
    expect(out).toContain('a9 arrow (10,20)→(110,70)');
  });

  it('query: case-insensitive text search', () => {
    const out = listing(fixtureElements(), { query: 'LOGIN' });
    expect(out).toContain('Filter: query "LOGIN" → 1 of 6 element(s) match.');
    expect(out).toContain('r1 rectangle "Login"');
    expect(out).not.toContain('e2 ellipse');
  });

  it('frame by name (any case) or id: the frame, its members, and arrows bound into it', () => {
    for (const frame of ['phase 1', 'f1']) {
      const out = listing(fixtureElements(), { frame });
      expect(out).toContain('Filter: frame f1 "Phase 1" → 4 of 6 element(s) match.');
      for (const id of ['f1 ', 'r1 ', 'e2 ', 'a1 ']) expect(out.split('\n').some((l) => l.startsWith(id))).toBe(true);
      expect(out).not.toMatch(/^(tx|r3) /m);
    }
    expect(findFrame(fixtureElements(), 'PHASE 1')).toEqual({ id: 'f1', name: 'Phase 1' });
    const err = renderBoardListing('B.excalidraw.md', scene(fixtureElements()), { frame: 'nope' });
    expect(err).toEqual({ error: 'no frame "nope" on this board. Frames: f1 "Phase 1".' });
  });

  it('region: elements overlapping the rectangle', () => {
    const out = listing(fixtureElements(), { region: { x: 900, y: 450, width: 300, height: 300 } });
    expect(out).toContain('→ 2 of 6 element(s) match.');
    expect(out).toMatch(/^tx text/m);
    expect(out).toMatch(/^r3 rectangle/m);
    expect(out).not.toMatch(/^r1 /m);
  });

  it('ids: full text, bound-text ids map to their shape, unknown ids reported', () => {
    const long = 'x'.repeat(200);
    const els = [...fixtureElements(), el({ id: 'long', type: 'text', text: long, x: 0, y: 900 })];
    expect(listing(els)).toContain(`long text "${'x'.repeat(80)}…"`);
    const out = listing(els, { ids: ['long', 't1', 'zz'] });
    expect(out).toContain(`long text "${long}"`);
    expect(out).toMatch(/^r1 rectangle "Login"/m);
    expect(out).toContain('Not on the board (deleted or never existed): zz');
  });

  it('paging: default 150 per page, footer points at the next offset', () => {
    const els = Array.from({ length: 200 }, (_, i) => el({ id: `n${i}`, type: 'rectangle', x: i * 10 }));
    const p1 = listing(els).split('\n');
    expect(p1.filter((l) => /^n\d+ rectangle/.test(l))).toHaveLength(150);
    expect(p1.at(-1)).toBe('Showing 1–150 of 200. Next page: offset 150.');
    const p2 = listing(els, { offset: 150 }).split('\n');
    expect(p2.filter((l) => /^n\d+ rectangle/.test(l))).toHaveLength(50);
    expect(p2).toContain('n150 rectangle @1500,0 100x50');
    expect(p2.at(-1)).toBe('Showing 151–200 of 200 (end).');
    expect(listing(els, { limit: 10, offset: 5 }).split('\n').at(-1)).toBe('Showing 6–15 of 200. Next page: offset 15.');
    expect(listing(els, { offset: 500 }).split('\n').at(-1)).toBe('Offset 500 is past the end (200 matching element(s)).');
  });
});

describe('user-change diff', () => {
  const bump = (e: RawElement, o: Partial<RawElement>): RawElement => ({ ...e, ...o, version: Number(e.version) + 1, versionNonce: Number(e.versionNonce) + 7 });

  it('added / deleted / moved / resized / retexted / restyled / reconnected, nothing for arrows that only followed their shapes', () => {
    const before = fixtureElements();
    const after = before.map((e) => {
      if (e.id === 'r3') return bump(e, { isDeleted: true });
      if (e.id === 'e2') return bump(e, { x: 350, backgroundColor: '#ffc9c9' });
      if (e.id === 't2') return bump(e, { x: 390 });
      if (e.id === 'r1') return bump(e, { width: 200 });
      if (e.id === 't1') return bump(e, { text: 'Sign in', originalText: 'Sign in' });
      if (e.id === 'a1') return bump(e, { width: 190, points: [[0, 0], [190, 0]] }); // 跟着 e2 挪了,不算用户动了它
      if (e.id === 'tx') return bump(e, { text: 'Edited', originalText: 'Edited', width: 60 });
      return e;
    });
    after.push(el({ id: 'n1', type: 'diamond', x: 0, y: 300 }));
    const lines = diffBoardSnapshots(boardSnapshot(scene(before)), boardSnapshot(scene(after)));
    expect(lines).toEqual([
      '- added n1 diamond @0,300 100x50',
      '- deleted r3 rectangle',
      '- moved e2 ellipse "API" from 300,0 to 350,0',
      '- resized r1 rectangle "Sign in" from 160x80 to 200x80',
      '- retexted r1 rectangle: "Login" → "Sign in"',
      '- retexted tx text: "Free note\\nsecond line" → "Edited"',
      '- restyled e2 ellipse "API": backgroundColor "transparent" → "#ffc9c9"',
    ]);
    const text = formatUserChanges(boardSnapshot(scene(before)), boardSnapshot(scene(after)));
    expect(text.startsWith('Since your last write, the user changed this board (7 change(s)):\n- added n1')).toBe(true);
    expect(formatUserChanges(boardSnapshot(scene(before)), boardSnapshot(scene(before)))).toBe('');
  });

  it('rebinding an arrow is reported as reconnected', () => {
    const before = [...fixtureElements(), el({ id: 'r9', type: 'rectangle', x: 600, y: 0 })];
    const after = before.map((e) => (e.id === 'a1' ? { ...e, version: 9, endBinding: { elementId: 'r9' } } : e));
    expect(diffBoardSnapshots(boardSnapshot(scene(before)), boardSnapshot(scene(after)))).toEqual(['- reconnected a1 arrow "calls": r1→e2 now r1→r9']);
  });

  it('caps at 30 lines', () => {
    const before: RawElement[] = [];
    const after = Array.from({ length: 45 }, (_, i) => el({ id: `n${i}`, type: 'rectangle' }));
    const text = formatUserChanges(boardSnapshot(scene(before)), boardSnapshot(scene(after)));
    const lines = text.trimEnd().split('\n');
    expect(lines).toHaveLength(1 + 30 + 1);
    expect(lines.at(-1)).toBe('… and 15 more');
  });
});
