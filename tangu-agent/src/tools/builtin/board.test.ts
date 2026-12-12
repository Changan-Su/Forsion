import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTanguProfile } from '../../profiles/index.js';
import { executeTool, getToolDefinitions, listDeferredTools, type ToolContext } from '../registry.js';
import type { ClientActionRequest, ClientActionResult } from '../toolTypes.js';
import { toolNeedsApproval } from '../../services/approvals.js';
import { configureTangu } from '../../seams/runtime.js';
import { AmadeusNotFoundError, type AmadeusBrain } from '../../seams/cloudBrain.js';
import { boardRevision, parseBoardHead } from '../../contracts/board.js';
import { BLANK_SCENE_JSON, blankDrawing, type RawElement } from '../../services/boardFile.js';
import { compressedBoard, fixtureElements, plainBoard } from '../../../test/fixtures/boardFixtures.js';
import { appendEmbed, checkEditArgs, resolveBoardPath } from './board.js';

const tangu = createTanguProfile({ sandboxMode: 'none' });
let root: string;
let home: string;
const prevHome = process.env.TANGU_HOME;
let session = 0;

const BOARD = 'Plans/Arch.excalidraw.md';
const boardAbs = () => path.join(root, BOARD);
const writeBoard = (els: RawElement[], rel = BOARD) => fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true }).then(() => fs.writeFile(path.join(root, rel), plainBoard(els)));

beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'board-vault-'));
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'board-home-'));
  process.env.TANGU_HOME = home;
  await fs.mkdir(path.join(root, 'Notes'), { recursive: true });
  await fs.writeFile(path.join(root, 'Notes/Home.md'), 'Hello');
  await fs.writeFile(path.join(root, 'Notes/Map.mindmap.md'), '---\nmindmap: {}\n---\n');
  await fs.writeFile(path.join(root, 'Notes/Canvas.md'), "---\namadeus_schema: amadeus.page/4\namadeus_canvas: '{\"v\":1}'\n---\nbody\n");
  await fs.writeFile(path.join(root, 'Bad.excalidraw.md'), 'just text\n');
  await fs.writeFile(path.join(root, 'Packed.excalidraw.md'), compressedBoard(fixtureElements()));
});
afterAll(async () => {
  await fs.rm(root, { recursive: true, force: true });
  await fs.rm(home, { recursive: true, force: true });
  if (prevHome === undefined) delete process.env.TANGU_HOME; else process.env.TANGU_HOME = prevHome;
});

const host = (over: Partial<ToolContext> = {}): ToolContext => ({
  userId: 'u1', sessionId: `s${++session}`, appId: tangu.appId, profile: tangu, execMode: 'host', cwd: root, runId: 'run-1',
  client: 'desktop/2.14.0', clientCapabilities: ['board.agent'], unlockTools: () => {},
  hostSandbox: { mode: 'off', network: 'deny' },
  amadeusVault: { kind: 'local', root, managed: false, protectedRoots: [], generation: 'g1' } as any,
  ...over,
});

const call = (name: string, args: Record<string, unknown>, ctx: ToolContext) =>
  executeTool({ id: 'c1', type: 'function', function: { name, arguments: JSON.stringify(args) } } as any, ctx);

function fake(ctx: ToolContext, respond: (req: ClientActionRequest) => ClientActionResult | Promise<ClientActionResult>) {
  const seen: ClientActionRequest[] = [];
  const images: string[] = [];
  Object.assign(ctx, {
    requestClientAction: async (req: ClientActionRequest) => { seen.push(JSON.parse(JSON.stringify(req))); return respond(req); },
    collectImage: (img: { url: string }) => { images.push(img.url); },
  });
  return { seen, images };
}

const okReply = (els: RawElement[], over: Record<string, unknown> = {}): ClientActionResult => ({
  ok: true,
  text: JSON.stringify({ status: 'ok', revision: boardRevision(els), idMap: {}, changed: { added: [], updated: [], deleted: [] }, issues: [], ...over }),
});
const bump = (e: RawElement, o: Partial<RawElement>): RawElement => ({ ...e, ...o, version: Number(e.version) + 1, versionNonce: Number(e.versionNonce) + 3 });

const names = (ctx: ToolContext) => getToolDefinitions(ctx).map((d) => d.function.name);
const deferred = (ctx: ToolContext) => listDeferredTools(ctx).map((d) => d.name);

describe('visibility and approval', () => {
  it('desktop host run with a local vault and board.agent: read + edit resident, look + create on demand', () => {
    const ctx = host();
    expect(names(ctx)).toEqual(expect.arrayContaining(['board_read', 'board_edit']));
    expect(deferred(ctx)).toEqual(expect.arrayContaining(['board_look', 'board_create']));
    expect(names({ ...host(), client: 'mobile/2.14.0' })).toContain('board_edit');
  });

  it('board_edit / board_look need the declared capability from a desktop or mobile window, outside sub-agents', () => {
    for (const ctx of [
      host({ clientCapabilities: [] }),
      host({ client: 'web/2.14.0' }),
      host({ client: undefined }),
      host({ subAgentDepth: 1 }),
      host({ amadeusVault: { kind: 'none', managed: false, protectedRoots: [], generation: 'g1' } as any }),
    ]) {
      expect(names(ctx)).not.toContain('board_edit');
      expect(deferred(ctx)).not.toContain('board_look');
    }
    // 不声明能力也有 board_read / board_create(纯 Node)
    const plain = host({ clientCapabilities: [] });
    expect(names(plain)).toContain('board_read');
    expect(deferred(plain)).toContain('board_create');
  });

  it('writes sit in the write_file approval tier; reads never ask', () => {
    for (const name of ['board_edit', 'board_create']) {
      expect(toolNeedsApproval(name, 'readonly', { profile: tangu })).toBe(true);
      expect(toolNeedsApproval(name, 'auto-edit', { profile: tangu })).toBe(false);
    }
    for (const name of ['board_read', 'board_look']) expect(toolNeedsApproval(name, 'readonly', { profile: tangu })).toBe(false);
  });
});

describe('paths', () => {
  const local = () => ({ kind: 'local' as const, root });
  it('accepts vault-relative, absolute-inside, ".excalidraw" and bare names; refuses outside and non-board files', () => {
    expect(resolveBoardPath('Plans/Arch.excalidraw.md', local())).toEqual({ rel: BOARD });
    expect(resolveBoardPath('Plans/Arch.excalidraw', local())).toEqual({ rel: BOARD });
    expect(resolveBoardPath('Plans/Arch', local())).toEqual({ rel: BOARD });
    expect(resolveBoardPath(path.join(root, BOARD), local())).toEqual({ rel: BOARD });
    expect(resolveBoardPath('../x.excalidraw.md', local())).toMatchObject({ error: expect.stringMatching(/outside the Amadeus vault/) });
    expect(resolveBoardPath('/etc/x.excalidraw.md', local())).toMatchObject({ error: expect.stringMatching(/outside the Amadeus vault/) });
    expect(resolveBoardPath('Notes/Home.md', local())).toMatchObject({ error: expect.stringMatching(/not a whiteboard/) });
    expect(resolveBoardPath('Notes/Map.mindmap.md', local())).toMatchObject({ error: expect.stringMatching(/not a whiteboard/) });
    const remote = { kind: 'remote' as const, read: async () => '' };
    expect(resolveBoardPath('/Plans/Arch.excalidraw.md', remote)).toMatchObject({ error: expect.stringMatching(/vault-relative/) });
    expect(resolveBoardPath('Plans/../../x', remote)).toMatchObject({ error: expect.stringMatching(/outside/) });
    expect(resolveBoardPath('Plans/Arch', remote)).toEqual({ rel: BOARD });
  });
});

describe('board_read', () => {
  it('lists a board; compressed boards read the same; refuses non-boards and missing files', async () => {
    await writeBoard(fixtureElements());
    const ctx = host();
    const r = await call('board_read', { path: 'Plans/Arch.excalidraw' }, ctx);
    expect(r.isError).toBe(false);
    expect(r.result.split('\n')[0]).toContain(`Board "${BOARD}": revision ${boardRevision(fixtureElements())}; 6 element(s)`);
    expect(r.result).toContain('a1 arrow "calls" r1→e2');
    expect(parseBoardHead(r.result)).toBeNull(); // 读不出卡

    const packed = await call('board_read', { path: 'Packed.excalidraw.md', query: 'api' }, ctx);
    expect(packed.result).toContain(`revision ${boardRevision(fixtureElements())}`);
    expect(packed.result).toContain('e2 ellipse "API"');

    expect((await call('board_read', { path: 'Bad.excalidraw.md' }, ctx)).result).toMatch(/^Error: board_read: "Bad.excalidraw.md" is not a readable whiteboard/);
    expect((await call('board_read', { path: 'Nope' }, ctx)).result).toMatch(/^Error: board_read: no whiteboard at "Nope.excalidraw.md"/);
    expect((await call('board_read', { path: '../outside.excalidraw.md' }, ctx)).isError).toBe(true);
    expect((await call('board_read', { path: BOARD, region: { x: 0, y: 0, width: -1, height: 5 } }, ctx)).result).toMatch(/region needs numbers/);
  });
});

describe('board_edit', () => {
  it('checks the batch shape before sending anything', () => {
    expect(checkEditArgs({ ops: [{ op: 'add', type: 'rectangle' }] })).toMatchObject({ error: expect.stringMatching(/expectedRevision is required: call board_read/) });
    expect(checkEditArgs({ expectedRevision: 'r1', ops: [] })).toMatchObject({ error: expect.stringMatching(/nothing to do/) });
    expect(checkEditArgs({ expectedRevision: 'r1', ops: Array.from({ length: 201 }, () => ({ op: 'delete', ids: ['x'] })) })).toMatchObject({ error: expect.stringMatching(/at most 200/) });
    expect(checkEditArgs({ expectedRevision: 'r1', ops: [{ op: 'paint' }] })).toMatchObject({ error: expect.stringMatching(/^ops\[0\]/) });
    expect(checkEditArgs({ expectedRevision: 'r1', mermaid: 'x'.repeat(20_001) })).toMatchObject({ error: expect.stringMatching(/limit is 20000/) });
    expect(checkEditArgs({ expectedRevision: 'r1', graph: { nodes: Array.from({ length: 201 }, (_, i) => ({ id: `n${i}`, label: 'x' })) } })).toMatchObject({ error: expect.stringMatching(/1 to 200 nodes/) });
    expect(checkEditArgs({ expectedRevision: 'r1', graph: { nodes: [{ id: 'a', label: 'A' }], edges: [{ from: 'a' }] } })).toMatchObject({ error: expect.stringMatching(/edges\[0\]/) });
    expect(checkEditArgs({ expectedRevision: 'r1', graph: { nodes: [{ id: 'a', label: 'A' }] } })).toEqual({ expectedRevision: 'r1', graph: { nodes: [{ id: 'a', label: 'A' }] } });
  });

  it('missing expectedRevision: error points at board_read and nothing is sent', async () => {
    await writeBoard(fixtureElements());
    const ctx = host();
    const { seen } = fake(ctx, () => okReply([]));
    const r = await call('board_edit', { path: BOARD, ops: [{ op: 'delete', ids: ['r3'] }] }, ctx);
    expect(r.isError).toBe(true);
    expect(r.result).toMatch(/call board_read on this board first/);
    expect(seen).toEqual([]);
  });

  it('ok: head line for the card, id map, layout issues, look nudge; then the user-change diff on the next read', async () => {
    const before = fixtureElements();
    await writeBoard(before);
    const ctx = host();
    const written = [...before, { id: 'n1', type: 'rectangle', x: 0, y: 300, width: 160, height: 80, version: 2, versionNonce: 5, isDeleted: false, groupIds: [], frameId: null } as RawElement];
    const { seen } = fake(ctx, async () => {
      await writeBoard(written); // 窗口那边确认写盘之后才回
      return okReply(written, { idMap: { a: 'n1' }, changed: { added: ['n1'], updated: [], deleted: [] }, issues: [{ kind: 'overlap', ids: ['n1', 'r1'], note: 'n1 overlaps r1' }] });
    });
    const ops = [{ op: 'add', tempId: 'a', type: 'rectangle', label: 'Billing', at: { below: 'r1' } }];
    const r = await call('board_edit', { path: 'Plans/Arch', expectedRevision: boardRevision(before), ops }, ctx);
    expect(r.isError).toBe(false);
    expect(seen).toEqual([{ ns: 'board', op: 'edit', args: { path: BOARD, vault: path.resolve(root), runId: 'run-1', expectedRevision: boardRevision(before), ops } }]);
    expect(parseBoardHead(r.result)).toEqual({ path: BOARD, added: 1, updated: 0, deleted: 0, revision: boardRevision(written) });
    expect(r.result).toContain('New ids: a → n1');
    expect(r.result).toContain('- overlap n1, r1: n1 overlaps r1');
    expect(r.result.split('\n').at(-1)).toBe('Look at the result with board_look before telling the user it is done.');

    // 用户在应用里改了:删 r3、把 e2 的字改了
    const byUser = written.filter((e) => e.id !== 'r3').map((e) => (e.id === 't2' ? bump(e, { text: 'Gateway', originalText: 'Gateway' }) : e));
    await writeBoard(byUser);
    const read = await call('board_read', { path: BOARD }, ctx);
    expect(read.result.split('\n').slice(0, 3)).toEqual([
      'Since your last write, the user changed this board (2 change(s)):',
      '- deleted r3 rectangle',
      '- retexted e2 ellipse: "API" → "Gateway"',
    ]);
    expect(read.result).toContain(`revision ${boardRevision(byUser)}`);
    // 快照已前移:再读不重复报
    expect((await call('board_read', { path: BOARD }, ctx)).result.startsWith('Board "')).toBe(true);
    // 别的会话从没写过这块板:不报
    expect((await call('board_read', { path: BOARD }, host())).result.startsWith('Board "')).toBe(true);
  });

  it('stale from the app (even with ok:false): fresh listing with the user diff and the new revision, nothing written', async () => {
    const before = fixtureElements();
    await writeBoard(before);
    const ctx = host();
    let mode: 'ok' | 'stale' = 'ok';
    const flushed = before.map((e) => (e.id === 'r3' ? bump(e, { x: 1200 }) : e));
    const { seen } = fake(ctx, async () => {
      if (mode === 'ok') return okReply(before, { changed: { added: [], updated: ['r1'], deleted: [] } });
      await writeBoard(flushed); // 窗口先冲掉画布里没存的改动,再比 revision
      return { ok: false, code: 'stale', text: JSON.stringify({ status: 'stale', revision: boardRevision(flushed) }) };
    });
    await call('board_edit', { path: BOARD, expectedRevision: boardRevision(before), ops: [{ op: 'update', id: 'r1', label: 'Login' }] }, ctx);
    mode = 'stale';
    const r = await call('board_edit', { path: BOARD, expectedRevision: boardRevision(before), ops: [{ op: 'delete', ids: ['tx'] }] }, ctx);
    expect(seen).toHaveLength(2);
    expect(r.isError).toBe(true);
    expect(r.result.split('\n')[0]).toBe(`Error: board_edit: "${BOARD}" changed since revision ${boardRevision(before)} (it is now at ${boardRevision(flushed)}), so nothing was written. `
      + 'Re-plan against the current board below; do not resend the same batch blindly.');
    expect(r.result).toContain('Since your last write, the user changed this board (1 change(s)):\n- moved r3 rectangle from 1000,600 to 1200,600');
    expect(r.result).toContain(`Board "${BOARD}": revision ${boardRevision(flushed)}`);
    expect(r.result).toMatch(/^r3 rectangle @1200,600/m);
  });

  it('stale detected by the engine (disk already moved on): no round trip', async () => {
    const before = fixtureElements();
    await writeBoard(before);
    const ctx = host();
    const { seen } = fake(ctx, () => okReply(before));
    const r = await call('board_edit', { path: BOARD, expectedRevision: 'r0old', ops: [{ op: 'delete', ids: ['tx'] }] }, ctx);
    expect(seen).toEqual([]);
    expect(r.isError).toBe(true);
    expect(r.result).toContain(`changed since revision r0old (it is now at ${boardRevision(before)})`);
    expect(r.result).toContain('a1 arrow "calls" r1→e2');
  });

  it('invalid / missing / no report / not a board reply', async () => {
    const before = fixtureElements();
    await writeBoard(before);
    const rev = boardRevision(before);
    const send = async (res: ClientActionResult) => {
      const ctx = host();
      fake(ctx, () => res);
      return call('board_edit', { path: BOARD, expectedRevision: rev, ops: [{ op: 'delete', ids: ['e9'] }] }, ctx);
    };
    const invalid = await send({ ok: false, code: 'invalid', text: JSON.stringify({ status: 'invalid', errors: ['op 1: no element e9'] }) });
    expect(invalid.result).toBe(`Error: board_edit: the batch was rejected and nothing was written (the board is still at revision ${rev}). Fix these and send it again:\n- op 1: no element e9`);
    expect((await send({ ok: true, text: JSON.stringify({ status: 'missing' }) })).result).toMatch(/no longer exists .* nothing was written/);
    const noReport = await send({ ok: false, code: 'no_report', error: 'x' });
    expect(noReport.result).toMatch(/may or may not have changed\. Call board_read before retrying/);
    expect((await send({ ok: false, code: 'not_picked_up' })).result).toMatch(/did not pick this up, so nothing was done/);
    expect((await send({ ok: true, text: 'done' })).result).toMatch(/not a board reply .* Call board_read/);
    const wrongVault = await send({ ok: false, code: 'wrong_vault', error: 'x' });
    expect(wrongVault.result).toMatch(/^Error: board_edit: The Forsion app has another library open, not the one this conversation works in, so nothing was done\./);
    expect(wrongVault.result).not.toMatch(/unknown whether/);
    expect((await send({ ok: false, code: 'constructor', error: 'odd' })).result).toMatch(/^Error: board_edit: odd It is unknown whether/);
  });

  it('a big change: the head uses the exact counts; "first N shown" only for what the model reads and was cut', async () => {
    const before = fixtureElements();
    await writeBoard(before);
    const ids = (n: number, p: string) => Array.from({ length: n }, (_, i) => `${p}${i}`);
    const idMap = Object.fromEntries(ids(150, 't').map((t, i) => [t, `n${i}`]));
    const edit = async (over: Record<string, unknown>) => {
      const ctx = host();
      fake(ctx, () => okReply(before, over));
      return (await call('board_edit', { path: BOARD, expectedRevision: boardRevision(before), ops: [{ op: 'delete', ids: ['f1'] }] }, ctx)).result;
    };
    // Lists capped (truncated) but the idMap complete: no "first N shown".
    const capped = await edit({ idMap, changed: { added: ids(200, 'n'), updated: ids(200, 'u'), deleted: [] }, counts: { added: 3000, updated: 4100, deleted: 0 }, truncated: true });
    expect(parseBoardHead(capped)).toMatchObject({ added: 3000, updated: 4100, deleted: 0 });
    expect(capped).toContain('New ids: t0 → n0, ');
    expect(capped).not.toMatch(/first \d+ shown|more \(board_read/);
    // idMap and issues cut by the app: say how much there was.
    const cut = await edit({ idMap, issues: [{ kind: 'overlap', ids: ['n1', 'r1'], note: 'n1 overlaps r1' }], counts: { added: 3000, updated: 0, deleted: 0 }, truncated: true, totals: { idMap: 3000, issues: 45 } });
    expect(cut).toContain('New ids (first 150 shown): t0 → n0, ');
    expect(cut).toContain(', … and 2850 more (board_read lists the board)');
    expect(cut).toContain('… and 44 more');
    // Everything but the counts dropped (last resort).
    const bare = await edit({ idMap: undefined, issues: undefined, changed: undefined, counts: { added: 5, updated: 0, deleted: 0 }, truncated: true, totals: { idMap: 5 } });
    expect(bare).toContain('New ids: 5 were left out of the app\'s reply to keep it small; board_read lists the board.');
    // An older client (no counts): the list lengths.
    const old = await edit({ changed: { added: ['a', 'b'], updated: [], deleted: ['c'] } });
    expect(parseBoardHead(old)).toMatchObject({ added: 2, updated: 0, deleted: 1 });
  });
});

describe('board_look', () => {
  it('sends the frame id for a frame name, attaches the picture, never puts the data URL in the text', async () => {
    await writeBoard(fixtureElements());
    const ctx = host();
    const png = 'data:image/png;base64,iVBORw0KGgo=';
    const { seen, images } = fake(ctx, () => ({ ok: true, text: JSON.stringify({ status: 'ok', width: 800, height: 600 }), image: png }));
    const r = await call('board_look', { path: BOARD, frame: 'Phase 1', maxSize: 9999 }, ctx);
    expect(r.isError).toBe(false);
    expect(seen).toEqual([{ ns: 'board', op: 'look', args: { path: BOARD, vault: path.resolve(root), frame: 'f1', maxSize: 2400 } }]);
    expect(images).toHaveLength(1);
    expect(r.result).not.toContain('data:');
    expect(r.result).toMatch(/^Rendered frame f1 "Phase 1" of "Plans\/Arch.excalidraw.md" at 800×600 px; the picture is attached/);
    expect((await call('board_look', { path: BOARD, frame: 'nope' }, ctx)).result).toMatch(/no frame "nope"/);
  });

  it('empty and no-image answers', async () => {
    await writeBoard(fixtureElements());
    const ctx = host();
    fake(ctx, () => ({ ok: true, text: JSON.stringify({ status: 'empty' }) }));
    expect((await call('board_look', { path: BOARD, ids: ['zz'] }, ctx)).result).toMatch(/^Nothing to draw: 1 element\(s\)/);
    const ctx2 = host();
    fake(ctx2, () => ({ ok: true, text: JSON.stringify({ status: 'ok' }) }));
    expect((await call('board_look', { path: BOARD }, ctx2)).result).toMatch(/^Error: board_look: the app answered but no picture came back/);
  });

  it('refuses frame and ids together (the app would draw the whole frame), without asking the app', async () => {
    await writeBoard(fixtureElements());
    const ctx = host();
    const { seen } = fake(ctx, () => ({ ok: true, text: JSON.stringify({ status: 'ok', width: 800, height: 600 }), image: 'data:image/png;base64,iVBORw0KGgo=' }));
    const r = await call('board_look', { path: BOARD, frame: 'Phase 1', ids: ['a1'] }, ctx);
    expect(r.isError).toBe(true);
    expect(r.result).toMatch(/^Error: board_look: give frame or ids, not both\./);
    expect(seen).toEqual([]);
    // An empty ids list still means "not given".
    expect((await call('board_look', { path: BOARD, frame: 'Phase 1', ids: [] }, ctx)).result).toMatch(/^Rendered frame f1 "Phase 1"/);
  });
});

describe('board_create', () => {
  it('creates the same bytes as the desktop "new whiteboard", embeds it in a note, refuses to overwrite', async () => {
    const ctx = host();
    const r = await call('board_create', { path: 'Boards/Q1/Roadmap', embedIn: 'Notes/Home' }, ctx);
    expect(r.isError).toBe(false);
    const rel = 'Boards/Q1/Roadmap.excalidraw.md';
    expect(await fs.readFile(path.join(root, rel), 'utf8')).toBe(blankDrawing(BLANK_SCENE_JSON));
    expect(parseBoardHead(r.result)).toEqual({ path: rel, added: 0, updated: 0, deleted: 0, revision: boardRevision([]) });
    expect(r.result).toContain('Embedded it at the end of "Notes/Home.md" (![[Roadmap.excalidraw]]).');
    expect(r.result).toContain(`Draw on it with board_edit (expectedRevision ${boardRevision([])}).`);
    expect(await fs.readFile(path.join(root, 'Notes/Home.md'), 'utf8')).toBe('Hello\n\n![[Roadmap.excalidraw]]\n');

    const again = await call('board_create', { path: rel }, ctx);
    expect(again.isError).toBe(true);
    expect(again.result).toMatch(/already exists, so nothing was written/);
    expect(await fs.readFile(path.join(root, rel), 'utf8')).toBe(blankDrawing(BLANK_SCENE_JSON));
  });

  it('refuses structured / canvas / missing embed targets and paths outside the vault, creating nothing', async () => {
    const ctx = host({ clientCapabilities: [] });
    for (const [embedIn, re] of [
      ['Notes/Map.mindmap.md', /not a plain note/],
      ['Notes/Canvas.md', /is a canvas note/],
      ['Notes/Missing', /there is no note "Notes\/Missing.md"/],
    ] as const) {
      const r = await call('board_create', { path: 'Boards/Refused', embedIn }, ctx);
      expect(r.result).toMatch(re);
      await expect(fs.stat(path.join(root, 'Boards/Refused.excalidraw.md'))).rejects.toThrow();
    }
    expect((await call('board_create', { path: '../Escape' }, ctx)).result).toMatch(/outside the Amadeus vault/);
    const plain = await call('board_create', { path: 'Boards/NoClient' }, ctx);
    expect(plain.result).toMatch(/not attached to a Forsion app window/);
  });

  // Runs `meanwhile` once, right after the embed's temp file was written (= between reading the note and replacing it).
  const realWrite = fs.writeFile.bind(fs);
  const raceEmbed = (meanwhile: () => Promise<void>) => {
    let done = false;
    return vi.spyOn(fs, 'writeFile').mockImplementation(async (...a: Parameters<typeof fs.writeFile>) => {
      await realWrite(...a);
      if (!done && String(a[0]).includes('.tmp-')) { done = true; await meanwhile(); }
    });
  };
  const tmpLeft = async () => (await fs.readdir(path.join(root, 'Notes'))).filter((n) => n.includes('.tmp-'));

  it('embedding re-reads the note right before replacing it: an editor save meanwhile is kept', async () => {
    const saved = path.join(root, 'Notes/Race.md');
    await realWrite(saved, 'Draft');
    const spy = raceEmbed(() => realWrite(saved, 'Draft\nsaved by the editor meanwhile'));
    try {
      const r = await call('board_create', { path: 'Boards/Race', embedIn: 'Notes/Race' }, host());
      expect(r.result).toContain('Embedded it at the end of "Notes/Race.md" (![[Race.excalidraw]]).');
    } finally { spy.mockRestore(); }
    expect(await fs.readFile(saved, 'utf8')).toBe('Draft\nsaved by the editor meanwhile\n\n![[Race.excalidraw]]\n');
    expect(await tmpLeft()).toEqual([]);
  });

  it('embedding never recreates a note deleted meanwhile; the board stays created', async () => {
    const gone = path.join(root, 'Notes/Gone.md');
    await realWrite(gone, 'About to be deleted');
    const spy = raceEmbed(() => fs.rm(gone));
    try {
      const r = await call('board_create', { path: 'Boards/Gone', embedIn: 'Notes/Gone' }, host());
      expect(r.isError).toBe(false);
      expect(r.result).toMatch(/Could not embed it in "Notes\/Gone.md": .*The board itself was created\./);
    } finally { spy.mockRestore(); }
    await expect(fs.stat(gone)).rejects.toThrow();
    expect(await fs.readFile(path.join(root, 'Boards/Gone.excalidraw.md'), 'utf8')).toBe(blankDrawing(BLANK_SCENE_JSON));
    expect(await tmpLeft()).toEqual([]);
  });

  it('appendEmbed keeps a blank line before the embed', () => {
    expect(appendEmbed('', '![[A.excalidraw]]')).toBe('![[A.excalidraw]]\n');
    expect(appendEmbed('x\n', '![[A.excalidraw]]')).toBe('x\n\n![[A.excalidraw]]\n');
    expect(appendEmbed('x\n\n', '![[A.excalidraw]]')).toBe('x\n\n![[A.excalidraw]]\n');
  });
});

// 放在最后:configureTangu 装上云端 facet 之后,后面的用例都会看到它
describe('board_read on a cloud vault (worker: execMode sandbox, brain.amadeus)', () => {
  const store = new Map<string, string>();
  const facet = {
    list: async () => [...store.keys()].map((p) => ({ path: p, size: store.get(p)!.length })),
    read: async (p: string) => {
      if (!store.has(p)) throw new AmadeusNotFoundError(p);
      return { content: store.get(p)!, seq: 1 };
    },
    write: async () => { throw new Error('board_read must not write'); },
  } as unknown as AmadeusBrain;
  const docker = createTanguProfile({ sandboxMode: 'docker' });
  const cloud = (): ToolContext => ({
    userId: 'u1', sessionId: `s${++session}`, appId: docker.appId, profile: docker, execMode: 'sandbox', runId: 'run-c',
    client: 'web/2.14.0', clientCapabilities: ['board.agent'], unlockTools: () => {},
    amadeusVault: { kind: 'none', managed: false, protectedRoots: [], generation: 'g1' } as any,
  });

  beforeAll(() => {
    configureTangu({ host: {} as any, brain: { amadeus: facet } as any, billing: {} as any, profile: docker });
    store.set(BOARD, compressedBoard(fixtureElements()));
  });

  it('reads the raw file through the cloud API; edit / look / create are not offered there', async () => {
    const ctx = cloud();
    expect(names(ctx)).toContain('board_read');
    expect(names(ctx)).not.toContain('board_edit');
    expect(deferred(ctx)).not.toEqual(expect.arrayContaining(['board_look']));
    expect(deferred(ctx)).not.toContain('board_create');
    const r = await call('board_read', { path: 'Plans/Arch', frame: 'Phase 1' }, ctx);
    expect(r.isError).toBe(false);
    expect(r.result).toContain(`Board "${BOARD}": revision ${boardRevision(fixtureElements())}`);
    expect(r.result).toContain('a1 arrow "calls" r1→e2');
    expect((await call('board_read', { path: 'Plans/Gone' }, ctx)).result).toMatch(/^Error: board_read: no whiteboard at "Plans\/Gone.excalidraw.md"/);
    expect((await call('board_read', { path: '/abs/Plans/Arch.excalidraw.md' }, ctx)).result).toMatch(/vault-relative/);
  });
});
