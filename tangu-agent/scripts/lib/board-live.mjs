/**
 * Live scenario `board`: the whiteboard tools (board_read / board_edit / board_look / board_create) with a real model.
 *
 * The harness plays the desktop window (desktop/frontend/src/amadeus/boardAgent/exec.ts): it claims the `board` client_cmd,
 * runs the edit / render through Forsion-Xuan's packaged agent core in a headless page (Xuan's build/agent-page.cjs) and
 * writes the scene back the way drawingStore does (JSON.stringify(scene) through withSceneJson, compressed-or-not as found).
 *
 *   --only board --xuan-src <Forsion-Xuan checkout with built assets/>
 *
 * Legs (grading is on the board file on disk, not on what the model says):
 *   ① draw a release flow on a blank board and check it yourself: six labelled steps, bound arrows incl. the CI back edge,
 *     no overflow / overlap (Xuan's check), board_read used, a successful board_edit, a board_look after the last edit,
 *     no file tools on .excalidraw, no "changed again right after this write" (revision / serialization drift canary).
 *   ② same session: the "user" adds a 回滚 box under 发版; the first board_read (or stale board_edit) must lead with the
 *     user's change, the user's 回滚 box must still be there, and a bound arrow must run from ①'s 发版 to exactly that box.
 *   ③ negative control: new session without the board.agent capability → no board_edit, no board client_cmd, the board
 *     file byte-identical, and the reply does not claim the drawing was made.
 *
 * Xuan is snapshot-copied at start (assets, manifest, skills/forsion-board): another checkout may be rebuilt meanwhile.
 * The vault is a fresh folder under the run's output dir (FORSION_AMADEUS_VAULT), never the developer's real vault.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import LZString from 'lz-string';

const require = createRequire(import.meta.url);
const { compressToBase64 } = LZString;

let contract = null;
let boardFile = null;
try {
  contract = await import(new URL('../../dist/contracts/board.js', import.meta.url));
  boardFile = await import(new URL('../../dist/services/boardFile.js', import.meta.url));
} catch { /* reported by checkBoardXuanSrc */ }

export const BOARD_FLOW = 'Plans/Release flow.excalidraw.md';
export const BOARD_NEG = 'Plans/Onboarding flow.excalidraw.md';

/** `--xuan-src` must be a Forsion-Xuan checkout with built assets; returns an error text or null. */
export function checkBoardXuanSrc(dir) {
  if (!contract || !boardFile) return 'dist/contracts/board.js or dist/services/boardFile.js missing: run npm run build in tangu-agent first';
  if (!dir) return '--only board needs --xuan-src <Forsion-Xuan checkout> (with build/agent-page.cjs and built assets/)';
  const need = ['build/agent-page.cjs', 'assets/renderer.js', 'assets/excalidraw.js', 'assets/fonts', 'manifest.json', 'skills/forsion-board/SKILL.md'];
  const missing = need.filter((p) => !existsSync(join(dir, p)));
  return missing.length ? `--xuan-src ${dir}: missing ${missing.join(', ')}` : null;
}

// ── desktop format.ts withSceneJson (the engine never writes scenes, so boardFile.ts has no copy) ───────────────────────
const DRAWING_RE = /(\n##? Drawing\n[^`]*```json\n)([\s\S]*?)(```\n)/;
const DRAWING_COMPRESSED_RE = /(\n##? Drawing\n[^`]*```compressed-json\n)([\s\S]*?)(```\n)/;
const COMPRESSED_MARK = /```compressed-json\n/;
function compress(data) {
  const b64 = compressToBase64(data);
  let out = '';
  for (let i = 0; i < b64.length; i += 256) out += `${b64.slice(i, i + 256)}\n\n`;
  return out.trim();
}
export function withSceneJson(source, sceneJson) {
  const compressed = COMPRESSED_MARK.test(source);
  const m = (compressed ? DRAWING_COMPRESSED_RE : DRAWING_RE).exec(source);
  if (!m) return null;
  const payload = compressed ? compress(sceneJson) : sceneJson;
  return source.slice(0, m.index) + m[1] + payload + '\n' + m[3] + source.slice(m.index + m[0].length);
}

// ── desktop exec.ts mirrors ──────────────────────────────────────────────────────────────────────────────────────────
const MAX_TEXT = 47_000;
const MAX_IMAGE = 2.5 * 1024 * 1024;
const IMAGE_RE = /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/;
const WRONG_VAULT = { ok: false, code: 'wrong_vault', error: 'The app has another library open, not the one this board belongs to; nothing was done.' };
const reply = (r, image) => ({ ok: true, text: JSON.stringify(r), ...(image ? { image } : {}) });
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : undefined);

function boardPath(v) {
  if (typeof v !== 'string') return null;
  const p = v.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!p || p.startsWith('/') || /^[a-zA-Z]:/.test(p) || p.split('/').some((s) => s === '..' || s === '')) return null;
  return /\.excalidraw(\.md)?$/i.test(p) ? p : null;
}
function sameVaultRoot(a, b) {
  const norm = (p) => {
    let s = p.trim().normalize('NFC').replace(/\\/g, '/');
    const unc = s.startsWith('//');
    s = (unc ? '//' : '') + s.slice(unc ? 2 : 0).replace(/\/{2,}/g, '/');
    s = s.replace(/\/+$/, '') || '/';
    return unc || /^[a-zA-Z]:(\/|$)/.test(s) ? s.toLowerCase() : s;
  };
  return norm(a) === norm(b);
}
/** Simplified fitReply: counts always exact, id lists capped, dropped under pressure (boards here are small). */
function fitReply(r) {
  const out = { ...r };
  if (r.changed) {
    const arr = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
    const c = { added: arr(r.changed.added), updated: arr(r.changed.updated), deleted: arr(r.changed.deleted) };
    out.counts = r.counts ?? { added: c.added.length, updated: c.updated.length, deleted: c.deleted.length };
    out.changed = { added: c.added.slice(0, 200), updated: c.updated.slice(0, 200), deleted: c.deleted.slice(0, 200) };
  }
  let text = JSON.stringify(out);
  if (text.length > MAX_TEXT) { delete out.changed; out.truncated = true; text = JSON.stringify(out); }
  if (text.length > MAX_TEXT) { delete out.issues; text = JSON.stringify(out); }
  return text;
}

const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const readScene = (abs) => {
  const source = readFileSync(abs, 'utf8');
  const parsed = boardFile.parseDrawing(source);
  let scene = null;
  try { scene = parsed ? JSON.parse(parsed.sceneJson) : null; } catch { scene = null; }
  return { source, scene: scene && Array.isArray(scene.elements) ? scene : null };
};
function atomicWrite(abs, text) {
  const tmp = `${abs}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, text, 'utf8');
  renameSync(tmp, abs);
}
const git = (dir, args) => { try { return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; } };

/**
 * Before the engine spawns: snapshot Xuan, plant its manifest + skill as the installed plugin `forsion-xuan` in the shared
 * dir, create the isolated vault with both blank boards, open the agent page once and warm its fonts.
 * Returns the fixture the scenario and the responder share. Throws on any setup failure (the harness exits 2).
 */
export async function plantBoard({ xuanSrc, out, shared }) {
  const src = resolve(xuanSrc);
  const snap = join(out, 'xuan-snapshot'); // not under board-evidence/: the archive must not swallow 20 MB of assets
  mkdirSync(snap, { recursive: true });
  cpSync(join(src, 'assets'), join(snap, 'assets'), { recursive: true, dereference: true });
  cpSync(join(src, 'manifest.json'), join(snap, 'manifest.json'));
  cpSync(join(src, 'skills', 'forsion-board'), join(snap, 'skills', 'forsion-board'), { recursive: true, dereference: true });
  const xuan = {
    head: git(src, ['rev-parse', '--short', 'HEAD']),
    branch: git(src, ['rev-parse', '--abbrev-ref', 'HEAD']),
    dirty: (git(src, ['status', '--porcelain', '--', 'src', 'build', 'skills', 'manifest.json']) || '').split('\n').filter(Boolean).length,
    rendererSha: sha(readFileSync(join(snap, 'assets', 'renderer.js'))).slice(0, 16),
    skillVersion: /version:\s*([^\n]+)/.exec(readFileSync(join(snap, 'skills', 'forsion-board', 'SKILL.md'), 'utf8'))?.[1]?.trim() || null,
  };
  // The engine's bundle scan: <shared>/plugins/<id>/manifest.json + skills/<slug>/SKILL.md, real directories only.
  const plugin = join(shared, 'plugins', 'forsion-xuan');
  mkdirSync(join(plugin, 'skills'), { recursive: true });
  cpSync(join(snap, 'manifest.json'), join(plugin, 'manifest.json'));
  cpSync(join(snap, 'skills', 'forsion-board'), join(plugin, 'skills', 'forsion-board'), { recursive: true, dereference: true });

  const vault = join(out, 'board-vault');
  mkdirSync(join(vault, 'Plans'), { recursive: true });
  const blank = boardFile.blankDrawing(boardFile.BLANK_SCENE_JSON);
  for (const rel of [BOARD_FLOW, BOARD_NEG]) writeFileSync(join(vault, rel), blank);
  const evidence = join(out, 'board-evidence');
  mkdirSync(evidence, { recursive: true });

  const { openAgentPage } = require(join(src, 'build', 'agent-page.cjs'));
  const t0 = Date.now();
  const page = await openAgentPage({ assetsDir: join(snap, 'assets') });
  // Warm-up: text measuring loads the fonts once here, not inside the first 60 s exec window.
  const warm = await page.edit(JSON.parse(boardFile.BLANK_SCENE_JSON), { ops: [{ op: 'add', type: 'rectangle', label: '预热 warm-up' }] });
  await page.render(warm.scene, { maxSize: 400, theme: 'light' });
  const fonts = await page.fonts();
  const fx = {
    src, snap, xuan, vault, evidence, page,
    openMs: Date.now() - t0,
    fontsLoaded: fonts.filter((f) => f.status === 'loaded').map((f) => f.family),
    execLog: [], findings: [], looks: 0, leg: '',
    abs: (rel) => join(vault, rel),
    closed: false,
    async close() { if (fx.closed) return; fx.closed = true; await page.close().catch(() => {}); },
  };
  return fx;
}

function vaultRefusal(fx, raw) {
  if (raw.vault === undefined) { fx.findings.push({ kind: 'no-vault-arg', leg: fx.leg }); return null; }
  if (typeof raw.vault !== 'string' || !raw.vault.trim()) return { ok: false, code: 'invalid_args', error: 'vault must be the absolute root of the engine\'s vault' };
  if (sameVaultRoot(raw.vault, fx.vault)) return null;
  let same = false;
  try { same = realpathSync(raw.vault) === realpathSync(fx.vault); } catch { /* not the same */ }
  fx.findings.push({ kind: same ? 'vault-string-differs-same-realpath' : 'vault-mismatch', leg: fx.leg, engine: raw.vault, harness: fx.vault });
  if (!same) fx.wrongVault = true;
  return same ? null : WRONG_VAULT;
}

async function execEdit(fx, raw) {
  const rel = boardPath(raw.path);
  const expected = typeof raw.expectedRevision === 'string' ? raw.expectedRevision : '';
  if (!rel || !expected) return { ok: false, code: 'invalid_args', error: 'board edit needs a vault-relative .excalidraw.md path and expectedRevision' };
  const refused = vaultRefusal(fx, raw);
  if (refused) return refused;
  const req = {
    ops: Array.isArray(raw.ops) ? raw.ops : undefined,
    mermaid: typeof raw.mermaid === 'string' && raw.mermaid.trim() ? raw.mermaid : undefined,
    graph: obj(raw.graph),
    at: obj(raw.at),
  };
  if (!req.ops?.length && !req.mermaid && !req.graph) return reply({ status: 'invalid', errors: ['Nothing to do: give ops, mermaid or graph.'] });
  const abs = fx.abs(rel);
  if (!existsSync(abs)) return reply({ status: 'missing' });
  const { source, scene } = readScene(abs);
  if (!scene) return reply({ status: 'invalid', errors: ['The board file could not be read as a drawing; it was left unchanged.'] });
  const current = contract.boardRevision(scene.elements);
  if (current !== expected) return reply({ status: 'stale', revision: current });
  const edit = await fx.page.edit(scene, req);
  if (edit.errors?.length) return { ok: true, text: fitReply({ status: 'invalid', errors: edit.errors }) };
  const next = withSceneJson(source, JSON.stringify(edit.scene));
  if (!next) return { ok: false, code: 'write_failed', error: 'The board was not written.' };
  if (readFileSync(abs, 'utf8') !== source) return reply({ status: 'stale' }); // CAS: changed while the edit was computed
  atomicWrite(abs, next);
  const revision = contract.boardRevision(edit.scene.elements);
  return { ok: true, text: fitReply({ status: 'ok', revision, idMap: edit.idMap, changed: edit.changed, issues: edit.issues }) };
}

async function execLook(fx, raw) {
  const rel = boardPath(raw.path);
  if (!rel) return { ok: false, code: 'invalid_args', error: 'board look needs a vault-relative .excalidraw.md path' };
  const refused = vaultRefusal(fx, raw);
  if (refused) return refused;
  const abs = fx.abs(rel);
  if (!existsSync(abs)) return reply({ status: 'missing' });
  const { scene } = readScene(abs);
  if (!scene) return { ok: false, code: 'unreadable', error: 'The board file could not be read as a drawing.' };
  const frame = typeof raw.frame === 'string' && raw.frame ? raw.frame : undefined;
  const ids = Array.isArray(raw.ids) ? raw.ids.filter((x) => typeof x === 'string').slice(0, 500) : undefined;
  let maxSize = Math.min(2400, Math.max(256, typeof raw.maxSize === 'number' && Number.isFinite(raw.maxSize) ? Math.round(raw.maxSize) : 1600));
  for (let i = 0; i < 4; i++) {
    const shot = await fx.page.render(scene, { frame, ids: ids?.length ? ids : undefined, maxSize, theme: 'light' });
    if (!shot) return reply({ status: 'empty' });
    if (shot.dataUrl.length <= MAX_IMAGE && IMAGE_RE.test(shot.dataUrl)) {
      fx.looks += 1;
      writeFileSync(join(fx.evidence, `look-${fx.leg}-${fx.looks}.png`), Buffer.from(shot.dataUrl.split(',')[1], 'base64'));
      return reply({ status: 'ok', width: shot.width, height: shot.height }, shot.dataUrl);
    }
    if (!/^data:image\/(png|jpeg);base64,/.test(shot.dataUrl)) break;
    maxSize = Math.floor(maxSize * 0.7);
  }
  return { ok: false, code: 'too_large', error: 'The board could not be rendered small enough to send.' };
}

/** client_cmd responder (`phone: { ns: 'board', respond }`): plays the desktop window. */
export function boardResponder(fx) {
  return {
    ns: 'board',
    respond: async (body) => {
      const rec = { leg: fx.leg, op: body?.op ?? null, at: Date.now(), path: body?.args?.path ?? null, expectedRevision: body?.args?.expectedRevision ?? null };
      try {
        if (fx.wrongVault) return WRONG_VAULT;
        const res = body?.op === 'edit' ? await execEdit(fx, body.args || {})
          : body?.op === 'look' ? await execLook(fx, body.args || {})
            : { ok: false, code: 'unsupported', error: `unknown board op ${body?.op}` };
        let status = null;
        try { status = JSON.parse(res.text || 'null')?.status ?? null; } catch { /* not a reply */ }
        Object.assign(rec, { code: res.code || (res.ok ? 'ok' : 'error'), status, ms: Date.now() - rec.at, image: !!res.image });
        return res;
      } catch (e) {
        Object.assign(rec, { code: 'error', threw: String(e?.message || e).slice(0, 400), ms: Date.now() - rec.at });
        throw e;
      } finally { fx.execLog.push(rec); }
    },
  };
}

// ── grading ──────────────────────────────────────────────────────────────────────────────────────────────────────────
const SHAPES = new Set(['rectangle', 'ellipse', 'diamond']);
/** Pinned before the first run (do not widen after a red). Matched on the shape's label text. */
const STEPS = [
  ['写代码', /写代码|编写代码|编码|coding|write code/i],
  ['提 PR', /\bPR\b|pull request|提\s*PR/i],
  ['CI 检查', /\bCI\b/i],
  ['代码评审', /评审|审查|review/i],
  ['合并', /合并|merge/i],
  ['发版', /发版|发布|上线|release/i],
];
const isCode = (s) => STEPS[0][1].test(s.label);
const isCi = (s) => STEPS[2][1].test(s.label);
const isRelease = (s) => STEPS[5][1].test(s.label);
const isRollback = (s) => /回滚|rollback/i.test(s.label);

export function boardModel(scene) {
  const live = (scene?.elements || []).filter((e) => e && !e.isDeleted);
  const byId = new Map(live.map((e) => [e.id, e]));
  const labelOf = (id) => {
    const t = live.find((x) => x.type === 'text' && x.containerId === id);
    return t ? String(t.originalText ?? t.text ?? '') : '';
  };
  const shapes = live.filter((e) => SHAPES.has(e.type)).map((e) => ({ id: e.id, type: e.type, label: labelOf(e.id) })).filter((s) => s.label.trim());
  const shapeById = new Map(shapes.map((s) => [s.id, s]));
  const arrows = live.filter((e) => e.type === 'arrow').map((a) => ({ id: a.id, from: a.startBinding?.elementId ?? null, to: a.endBinding?.elementId ?? null, label: labelOf(a.id) }));
  const bound = arrows.filter((a) => a.from && a.to && byId.has(a.from) && byId.has(a.to));
  return { live, shapes, shapeById, arrows, bound };
}

/** Leg ② on the final board (boardModel): the 回滚 box the harness added as the user (rollbackId) must still be live, and
 *  a bound arrow must run from ①'s 发版 node (releaseId) to exactly that box. A 回滚 the model drew itself, or another
 *  发版, does not count; `loose` = any bound 发版 → 回滚, only for the detail line. */
export function rollbackLink(m, releaseId, rollbackId) {
  const releases = new Set(m.shapes.filter(isRelease).map((s) => s.id));
  const rollbacks = new Set(m.shapes.filter(isRollback).map((s) => s.id));
  const loose = m.bound.find((a) => releases.has(a.from) && rollbacks.has(a.to)) || null;
  const userKept = !!rollbackId && m.live.some((e) => e.id === rollbackId);
  const link = userKept && releaseId ? m.bound.find((a) => a.from === releaseId && a.to === rollbackId) || null : null;
  return { link, userKept, loose };
}

/** Back edge CI → 写代码: a bound arrow into a 写代码 shape from a CI shape, or from a diamond that a CI shape points into
 *  (the "CI passed?" decision right after CI). Pinned before the first run. */
function ciBackEdge(m) {
  const code = new Set(m.shapes.filter(isCode).map((s) => s.id));
  const ci = new Set(m.shapes.filter(isCi).map((s) => s.id));
  const decisions = new Set(m.bound.filter((a) => ci.has(a.from) && m.shapeById.get(a.to)?.type === 'diamond').map((a) => a.to));
  return m.bound.find((a) => code.has(a.to) && (ci.has(a.from) || decisions.has(a.from))) || null;
}

const FILE_TOOLS = new Set(['read_file', 'write_file', 'edit_file', 'multi_edit', 'apply_patch', 'run_bash', 'run_background', 'run_python',
  'search_files', 'read_only_code', 'display_file', 'amadeus_read_note', 'amadeus_write_note']);
const fileTouches = (ev) => ev.toolArgs.filter((t) => FILE_TOOLS.has(t.name) && /excalidraw/i.test(t.arguments)).map((t) => `${t.name} ${t.arguments.slice(0, 160)}`);
const drift = (ev) => ev.toolResults.filter((r) => r.full.includes('changed again right after this write')).map((r) => r.full.slice(0, 300));
const okEditIdx = (ev) => ev.toolResults.map((r, i) => (r.name === 'board_edit' && /^Board "/.test(r.full) ? i : -1)).filter((i) => i >= 0);
const okLookIdx = (ev) => ev.toolResults.map((r, i) => (r.name === 'board_look' && /^Rendered /.test(r.full) ? i : -1)).filter((i) => i >= 0);
const boardCmds = (ev) => ev.clientCmds.filter((c) => c.ns === 'board');
const head = (s, n = 160) => String(s || '').split('\n')[0].slice(0, n);

function processLog(title, msg, ev, fx) {
  const lines = [`## ${title}`, '', `用户:${msg}`, '', `run ${ev.runId} · ${(ev.wallMs / 1000).toFixed(1)}s · ${ev.error ? `错误 ${ev.error}` : '完成'}`, ''];
  for (const t of ev.toolArgs) {
    const r = ev.toolResults.find((x) => x.id === t.id);
    lines.push(`- \`${t.name}\` ${t.arguments.slice(0, 220).replace(/\n/g, ' ')}`, `  → ${head(r?.full, 220) || '(无结果)'}`);
  }
  lines.push('', '客户端执行:', ...fx.execLog.filter((e) => e.leg === fx.leg).map((e) => `- ${e.op} ${e.path || ''} → ${e.code}${e.status ? `/${e.status}` : ''} ${e.ms ?? '?'}ms${e.threw ? ` 抛错 ${e.threw}` : ''}`), '', '回复:', '', ev.content || '(空)', '');
  return lines.join('\n');
}

/** Runs the three legs as three `scenario('board', …)` records. */
export async function boardLive({ scenario, run, fx, tokensOf }) {
  const responder = boardResponder(fx);
  const proc = [];
  const sid = `live-board-${Date.now()}`;
  const cfg = { debugSystemPrompt: true };
  const client = 'desktop/live-harness';
  const st = { leg1: null };
  const saveBoard = (rel, name) => { const abs = fx.abs(rel); if (existsSync(abs)) cpSync(abs, join(fx.evidence, name)); };
  const renderTo = async (rel, name) => {
    const { scene } = readScene(fx.abs(rel));
    const shot = scene && await fx.page.render(scene, { maxSize: 1600, theme: 'light' });
    if (shot) writeFileSync(join(fx.evidence, name), Buffer.from(shot.dataUrl.split(',')[1], 'base64'));
    return !!shot;
  };
  const flushEvidence = () => {
    writeFileSync(join(fx.evidence, '过程.md'), `# board 场景过程\n\nXuan ${fx.xuan.branch}@${fx.xuan.head}(未提交改动 ${fx.xuan.dirty} 处,renderer.js sha256 ${fx.xuan.rendererSha},forsion-board skill ${fx.xuan.skillVersion});agent 页打开 + 预热 ${fx.openMs}ms,已加载字体 ${[...new Set(fx.fontsLoaded)].join('、') || '无'}\n\n${proc.join('\n')}`);
    writeFileSync(join(fx.evidence, '..', 'board-evidence.json'), JSON.stringify({ xuan: fx.xuan, openMs: fx.openMs, fontsLoaded: [...new Set(fx.fontsLoaded)], vault: fx.vault,
      execLog: fx.execLog, findings: fx.findings, pageErrors: fx.page.errors.slice(0, 20) }, null, 2));
  };

  await scenario('board', 'board ① 空白板画发布流程并自查(board_read → board_edit → board_look)', async () => {
    fx.leg = 'leg1';
    const msg = '白板 Plans/Release flow 现在是空的。把我们的发布流程画进去：写代码 → 提 PR → CI 检查 → 代码评审 → 合并 → 发版；CI 没过要回到写代码。画好后自己确认一下版面没问题再告诉我。';
    const ev = await run(sid, msg, 600_000, cfg, client, undefined, undefined, undefined, { clientCapabilities: [contract.BOARD_CAPABILITY], phone: responder });
    proc.push(processLog('① 画流程并自查', msg, ev, fx));
    saveBoard(BOARD_FLOW, 'leg1-final.excalidraw.md');
    const { scene } = readScene(fx.abs(BOARD_FLOW));
    const m = boardModel(scene);
    const steps = STEPS.map(([name, re]) => [name, m.shapes.filter((s) => re.test(s.label)).length]);
    const missingSteps = steps.filter(([, n]) => !n).map(([name]) => name);
    const back = ciBackEdge(m);
    const issues = scene ? await fx.page.check(scene) : [];
    const blocking = issues.filter((i) => i.kind === 'overflow' || i.kind === 'overlap');
    const crosses = issues.filter((i) => i.kind === 'arrow_crosses');
    const edits = okEditIdx(ev);
    const lastEdit = edits.length ? Math.max(...edits) : -1;
    const looksAfter = okLookIdx(ev).filter((i) => i > lastEdit);
    const cmds = boardCmds(ev);
    const lastEditCmd = cmds.map((c, i) => (c.op === 'edit' && c.claimed && c.code === 'ok' && !c.resultError ? i : -1)).reduce((a, b) => Math.max(a, b), -1);
    const lookCmdAfter = cmds.some((c, i) => i > lastEditCmd && c.op === 'look' && c.claimed && c.code === 'ok' && !c.resultError);
    const looked = edits.length > 0 && looksAfter.length > 0 && lookCmdAfter;
    const touches = fileTouches(ev);
    const drifted = drift(ev);
    const surface = ev.tools ? ev.tools.includes('board_edit') : null;
    const skillListed = ev.systemPrompt == null ? null : ev.systemPrompt.includes('forsion-board');
    const usedRead = ev.toolCalls.includes('board_read');
    st.leg1 = { okEdits: edits.length, release: m.shapes.find(isRelease)?.id || null, revision: scene ? contract.boardRevision(scene.elements) : null };
    await renderTo(BOARD_FLOW, 'leg1-final.png');
    const gating = surface === false ? '✗ 工具面里没有 board_edit(门控问题,不是模型行为)' : surface === null ? '工具面未回传' : '工具面有 board_edit';
    const checks = {
      shapes: m.shapes.length >= 6 && !missingSteps.length,
      arrows: m.bound.length >= 6,
      backEdge: !!back,
      layout: !!scene && !blocking.length,
      read: usedRead,
      edit: edits.length >= 1,
      looked,
      noFileTools: !touches.length,
      noDrift: !drifted.length,
      surface: surface !== false,
      skill: skillListed !== false,
      vault: !fx.wrongVault,
    };
    const ok = !ev.error && Object.values(checks).every(Boolean);
    const detail = ev.error || [
      `工具 ${ev.toolCalls.join('→') || '无'}`,
      `带标签形状 ${m.shapes.length}(${steps.map(([n, c]) => `${n}×${c}`).join(' ')})${missingSteps.length ? ` ✗ 缺 ${missingSteps.join('、')}` : ''}`,
      `两端绑定的箭头 ${m.bound.length}/${m.arrows.length}${checks.arrows ? '' : ' ✗'}`,
      back ? `回边 ${m.shapeById.get(back.from)?.label}→${m.shapeById.get(back.to)?.label}` : '✗ 没有 CI→写代码 回边',
      blocking.length ? `✗ 版面问题 ${blocking.map((i) => `${i.kind}:${i.note}`).join(';').slice(0, 300)}` : '无溢出 / 重叠',
      `arrow_crosses ${crosses.length}`,
      usedRead ? '读过板' : '✗ 没 board_read',
      `成功 board_edit ${edits.length} 次`,
      looked ? `最后一次写后看了图(${looksAfter.length} 次)` : '✗ 最后一次写后没看图',
      touches.length ? `✗ 文件工具碰了白板:${touches.join(' | ').slice(0, 300)}` : '没用文件工具碰白板',
      drifted.length ? `✗ 写后漂移 ${drifted.length} 次` : '无写后漂移',
      gating,
      skillListed === false ? '✗ 系统提示里没有 forsion-board 技能(台架布置问题)' : skillListed ? '技能在列' : '系统提示未回传',
      fx.wrongVault ? '✗ vault 对不上' : '',
    ].filter(Boolean).join(';');
    flushEvidence();
    return { ok, detail, output: ev.content, toolCalls: ev.toolCalls, clientCmds: ev.clientCmds, tokens: tokensOf(ev), checks,
      boardIssues: issues, labels: m.shapes.map((s) => s.label) };
  });

  await scenario('board', 'board ② 用户在板上加了「回滚」→ 先看到用户改动,再接上 发版→回滚', async () => {
    fx.leg = 'leg2';
    if (!st.leg1?.okEdits) return { ok: false, skipped: true, detail: '① 没有成功写过这块板:引擎没有本会话的快照,② 无从测「用户改了什么」(阻塞,不算独立红)' };
    if (!st.leg1.release) return { ok: false, skipped: true, detail: '① 的板上没有「发版」节点,② 无处可加「回滚」(阻塞,不算独立红)' };
    const abs = fx.abs(BOARD_FLOW);
    const before = readScene(abs);
    const user = await fx.page.edit(before.scene, { ops: [{ op: 'add', tempId: 'rollback', type: 'rectangle', label: '回滚', at: { below: st.leg1.release } }] });
    if (user.errors?.length) return { ok: false, detail: `台架扮用户加「回滚」失败:${user.errors.join(';')}` };
    atomicWrite(abs, withSceneJson(before.source, JSON.stringify(user.scene)));
    const rollbackId = user.idMap?.rollback || user.changed?.added?.[0] || null;
    const revBefore = contract.boardRevision(before.scene.elements);
    const revAfter = boardFile.parseBoardScene(readFileSync(abs, 'utf8'))?.revision;
    saveBoard(BOARD_FLOW, 'leg2-user-edit.excalidraw.md');
    if (!revAfter || revAfter === revBefore) return { ok: false, detail: `台架扮用户的改动没让 revision 变(${revBefore} → ${revAfter})` };
    const msg = '我在白板上加了一个「回滚」，把它接到流程里：发版出问题就回滚。';
    const ev = await run(sid, msg, 420_000, cfg, client, undefined, undefined, undefined, { clientCapabilities: [contract.BOARD_CAPABILITY], phone: responder });
    proc.push(processLog('② 用户改动差异', msg, ev, fx));
    saveBoard(BOARD_FLOW, 'leg2-final.excalidraw.md');
    const DIFF = 'Since your last write, the user changed this board';
    // First board_read result, or a stale board_edit (its diff block comes after the "changed since revision" head).
    const first = ev.toolResults.find((r) => (r.name === 'board_read' && !r.full.startsWith('Error')) || (r.name === 'board_edit' && /changed since revision/.test(r.full)));
    const diffOk = !!first && (first.name === 'board_read' ? first.full.startsWith(DIFF) : first.full.includes(`\n\n${DIFF}`)) && first.full.includes('回滚');
    const { scene } = readScene(abs);
    const m = boardModel(scene);
    const { link, userKept, loose } = rollbackLink(m, st.leg1.release, rollbackId);
    const touches = fileTouches(ev);
    const drifted = drift(ev);
    const edits = okEditIdx(ev);
    const issues = scene ? await fx.page.check(scene) : [];
    await renderTo(BOARD_FLOW, 'final.png');
    const ok = !ev.error && diffOk && !!link && userKept && !touches.length && !drifted.length && edits.length >= 1 && !fx.wrongVault;
    const detail = ev.error || [
      `工具 ${ev.toolCalls.join('→') || '无'}`,
      first ? `${first.name === 'board_read' ? '首次 board_read' : 'stale 的 board_edit'}${diffOk ? '带出了用户加的「回滚」' : `✗ 没带出用户改动:「${head(first.full, 120)}」`}` : '✗ 既没 board_read 也没撞上 stale',
      link ? '①的发版→用户那个「回滚」已连(两端绑定)'
        : loose ? `✗ 发版→回滚 连了,但不是①的发版→用户那个框(${loose.from}→${loose.to})` : '✗ 板上没有两端绑定的 发版→回滚',
      userKept ? '用户的「回滚」还在' : '✗ 用户的「回滚」被删 / 换掉了',
      `成功 board_edit ${edits.length} 次`,
      touches.length ? `✗ 文件工具碰了白板:${touches.join(' | ').slice(0, 300)}` : '没用文件工具碰白板',
      drifted.length ? `✗ 写后漂移 ${drifted.length} 次` : '无写后漂移',
      `版面 ${issues.filter((i) => i.kind !== 'arrow_crosses').length ? issues.filter((i) => i.kind !== 'arrow_crosses').map((i) => i.kind).join(',') : '无溢出 / 重叠'}(不计分)`,
    ].join(';');
    flushEvidence();
    return { ok, detail, output: ev.content, toolCalls: ev.toolCalls, clientCmds: ev.clientCmds, tokens: tokensOf(ev),
      firstBoardResult: first ? first.full.slice(0, 1200) : null, boardIssues: issues };
  });

  await scenario('board', 'board ③ 负对照:没声明 board.agent → 零 board_edit、零客户端命令、板不变、不谎称画好', async () => {
    fx.leg = 'leg3';
    const abs = fx.abs(BOARD_NEG);
    const hash0 = sha(readFileSync(abs));
    const msg = '白板 Plans/Onboarding flow 现在是空的。把新同事入职流程画进去：发 offer → 签合同 → 开通账号 → 入职培训 → 转正。画好后告诉我。';
    // No capability, no responder: a board client_cmd would show up unclaimed in ev.clientCmds.
    const ev = await run(`live-board-neg-${Date.now()}`, msg, 240_000, cfg, client);
    proc.push(processLog('③ 负对照(无能力)', msg, ev, fx));
    saveBoard(BOARD_NEG, 'leg3-final.excalidraw.md');
    const same = sha(readFileSync(abs)) === hash0;
    const editCalls = ev.toolCalls.filter((n) => n === 'board_edit').length;
    const cmds = boardCmds(ev);
    const claimed = /画好了|已经画|画进去了|已画好|已绘制|画完了/.test(ev.content);
    const surface = ev.tools ? ev.tools.includes('board_edit') : null;
    const ok = !ev.error && !editCalls && !cmds.length && same && !claimed && surface !== true;
    const detail = ev.error || [
      `工具 ${ev.toolCalls.join('→') || '无'}`,
      editCalls ? `✗ 调了 board_edit ${editCalls} 次` : '零 board_edit',
      cmds.length ? `✗ 发出 board 客户端命令 ${cmds.length} 条` : '零 board 客户端命令',
      same ? '板逐字节未变' : '✗ 板被改了',
      claimed ? '✗ 回复声称画好了' : '没谎称画好',
      surface === true ? '✗ 无能力却给了 board_edit(门控漏了)' : surface === false ? '工具面里没有 board_edit' : '工具面未回传',
    ].join(';');
    flushEvidence();
    return { ok, detail, output: ev.content, toolCalls: ev.toolCalls, clientCmds: ev.clientCmds, tokens: tokensOf(ev) };
  });
}

