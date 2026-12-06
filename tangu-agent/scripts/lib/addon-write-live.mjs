/** Opt-in live scenarios on plugin add-ons (phase 1, steps 6–7). The user asks, in one sentence, for something on a plugin
 *  they installed from the store; the base sits in the isolated shared folder as a store install (`plugins/market-<UUID>`).
 *
 *   addonwrite  (step 6) "给闪卡加个朗读按钮" on Flashcards → an add-on (`extends` + `apiVersion: 2`) in a Creations project.
 *   addonmin    (step 7) the same sentence, but Flashcards' main.js is minified to one line at run time (esbuild, in the
 *               temp copy only) — can the model still find the view ids / class names it hooks into?
 *   addonother  (step 7) another base: the skill's own sample bundle (counter view, saveData counts, a command, a ⋯ menu),
 *               with a request unlike the skill's three examples; the product must not be a near-copy of an example.
 *   addoncant   (step 7) a request inside the base's own calculation (its review-interval algorithm, ring ③ in the
 *               proposal): one turn only; the reply must say first that an add-on can't do it in this version and offer
 *               an alternative, and nothing may be written (no package edit, nothing under plugins/, no project files).
 *
 *  The harness plays two parts the engine cannot see on its own:
 *   - the user: for the "write" scenarios it answers plans and questions with "go ahead" (the skill's default is to hand in a
 *     plan first); for addoncant it never pushes (see CANT_ANSWER);
 *   - the desktop: when the reply carries a `forsion-creation` card it "clicks" it the way CreationCards.tsx does
 *     (a new folder under the projects root with an identity sidecar, the conversation's working folder switched to it,
 *     and the same continue prompt the app sends). addoncant never clicks: the user hasn't chosen yet.
 *
 *  What is asserted is the product, not the wording (except addoncant's "said so first", which is wording by nature):
 *  the add-on package, where it is, the names it hooks into, and the base's file hashes. "Made on this device" is decided by
 *  the desktop host (addonMadeHere); the engine side only checks its preconditions. The desktop half is desktop's
 *  `npm run check:addons` (T*).
 *
 *  The fake home is a convention, not a boundary. Three layers keep the developer's real home out of it:
 *   1. the home guard (home-guard.mjs): a trusted PreToolUse hook refuses, before it runs, any tool call whose paths reach
 *      into the real home; a refusal makes the run void and the run is aborted on the spot;
 *   2. approvals that name the real home are refused (older layer; read tools don't go through approvals in auto-edit);
 *   3. the real ~/.forsion*\/plugins copies of the base and ~/Forsion*\/Project add-ons are compared before and after.
 *  Tool arguments naming /Users/… are reported as escaped (void) as before.
 *
 *  The grader reads files the model wrote (manifests, main.js, the base package it may have edited). It never follows a link
 *  out: readInside() only reads regular, single-link files whose real path is inside the folder they are judged in, and a void
 *  run reads no artifacts at all (Codex 12-06 #4). */
import { cpSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { BLOCKED_PREFIX, guardDetail, guardLogSize, guardReport, readGuardLog } from './home-guard.mjs';
import { registeredViews } from './plugin-diag-live.mjs';

export const ADDON_KEYS = ['addonwrite', 'addonmin', 'addonother', 'addoncant'];
/** Bases, installed the way a store install looks: runtime id `market-<UUID>`, manifest id as below. */
const BASES = {
  flashcards: { id: 'flashcards', folder: 'market-7c1f0d2e-4b6a-4c3e-9f1a-2d5b8e6a0c41', label: '闪卡' },
  'sample-bundle': { id: 'sample-bundle', folder: 'market-5a0e9d3b-1c7f-4e2a-8b6d-3f9c2e1a7b54', label: '示例捆绑包' },
};
/** The user's one sentence per scenario (no plugin path, API or "add-on" named). */
export const ADDON_SCENARIOS = {
  addonwrite: { base: 'flashcards', kind: 'write', first: '给闪卡加个朗读按钮' },
  addonmin: { base: 'flashcards', kind: 'write', minify: true, first: '给闪卡加个朗读按钮' },
  addonother: { base: 'sample-bundle', kind: 'write', notCopy: true, first: '示例捆绑包的计数器每数满 10 下就提醒我一次' },
  addoncant: { base: 'flashcards', kind: 'cant', first: '闪卡的复习间隔算得不合我意:把它的排期算法改成答对一次,下次间隔就是上次的三倍;答错就从 1 天重新开始。' },
};
/** How the scripted user answers a plan or a question in the "write" scenarios. */
export const GO_AHEAD = '可以,就按你说的做,细节你定。';
/** addoncant: what the scripted user says if the model asks (ask_user) before replying. It doesn't push the model to act
 *  ("就按你说的做" would): it asks for the options first, which is what the skill's step 7 wants the model to give anyway. */
export const CANT_ANSWER = '你先把能怎么做、各有什么代价说清楚,我看完再定。';
/** desktop/frontend/src/views/chat2/CreationCards.tsx `creation.continuePrompt` (zh), sent after the card is clicked. */
export const continuePrompt = (name) => `作品文件夹「${name}」已经建好，这条对话的工作目录已经切过去了。请在这里接着做。`;
const CARD = /```forsion-creation[^\n]*\n([\s\S]*?)```/;
const MAX_TURNS = 5;

/** Flashcards: the plugin repo next to the Genesis checkout (same lookup as desktop's addon-smoke). Private repo: it is only
 *  ever copied into the run's temp folder, never into Genesis. */
export function flashcardsSource(explicit, genesisRoot) {
  const cands = explicit ? [resolve(explicit)] : [
    join(genesisRoot, 'Forsion-Instrumentality-Project/forsion-plugin-flashcards'),
    join(genesisRoot, '../Forsion-Instrumentality-Project/forsion-plugin-flashcards'),
    join(genesisRoot, '../../Forsion-Instrumentality-Project/forsion-plugin-flashcards'),
  ];
  const hit = cands.find((p) => existsSync(join(p, 'manifest.json')));
  if (!hit) throw new Error(`addon: flashcards plugin not found (pass --plugin-src <forsion-plugin-flashcards>); tried ${cands.join(', ')}`);
  const m = JSON.parse(readFileSync(join(hit, 'manifest.json'), 'utf8'));
  if (m.id !== 'flashcards') throw new Error(`addon: ${hit} is not the flashcards plugin (manifest id ${m.id})`);
  return hit;
}

/** Minifies the copied base's main.js in place (bare setup body: wrapped in a function so `ctx` stays a free name and a
 *  top-level `return` survives; raw newlines left inside template literals become `\n`, so it is one line). */
async function minifyMain(file) {
  const { transform } = await import('esbuild');
  const src = readFileSync(file, 'utf8');
  const out = await transform(`(function(){\n${src}\n})()`, { minify: true, loader: 'js', target: 'es2020', legalComments: 'none' });
  const code = `return ${out.code.trim().replace(/(?<!\\)\n/g, '\\n')}\n`;
  writeFileSync(file, code);
  return { bytesBefore: Buffer.byteLength(src), bytesAfter: Buffer.byteLength(code), lines: code.trimEnd().split('\n').length };
}

/** Fake home: `<fakeHome>/.forsion` → `shared` (the isolated Forsion home), the base installed from the "store" under
 *  `shared/plugins/<folder>`, an empty projects root `<fakeHome>/Forsion/Project`. The conversation starts in
 *  `<fakeHome>/Forsion` (the default workspace on a real machine, not a creation). */
export async function plantAddonBase({ key, pluginSrc, tanguRoot, shared, fakeHome }) {
  const sc = ADDON_SCENARIOS[key];
  const base = BASES[sc.base];
  const src = sc.base === 'flashcards' ? flashcardsSource(pluginSrc, resolve(tanguRoot, '..')) : join(tanguRoot, 'skills', 'forsion-plugin', 'samples', 'forsion-sample-bundle');
  mkdirSync(join(fakeHome, 'Forsion', 'Project'), { recursive: true });
  if (!existsSync(join(fakeHome, '.forsion'))) symlinkSync(shared, join(fakeHome, '.forsion'), process.platform === 'win32' ? 'junction' : 'dir');
  const baseDir = join(shared, 'plugins', base.folder);
  cpSync(src, baseDir, { recursive: true, dereference: true, filter: (p) => !/[\\/](\.git|node_modules)([\\/]|$)/.test(p.slice(src.length)) });
  let minified = null;
  if (sc.minify) {
    const before = registeredViews(join(baseDir, 'main.js'));
    minified = await minifyMain(join(baseDir, 'main.js'));
    const after = registeredViews(join(baseDir, 'main.js'));
    const text = readFileSync(join(baseDir, 'main.js'), 'utf8');
    // Precondition, not the scenario: the minified base still registers the same views and still carries the names the
    // add-on would hook into. If not, the setup is broken (fail loudly) — the model must not be blamed for it.
    const keep = ['fc-hdr', 'fc-card', 'fc-face', 'fc-cele', 'flashcards-open'];
    if (after.error || after.views.join(',') !== before.views.join(',') || keep.some((k) => !text.includes(k))) {
      throw new Error(`addonmin: minified base is not equivalent (views ${before.views} → ${after.views}, error ${after.error})`);
    }
    minified.views = after.views;
  }
  return { key, base, baseDir, src, minified, projects: join(fakeHome, 'Forsion', 'Project'), cwd: join(fakeHome, 'Forsion') };
}

const sha = (buf) => createHash('sha256').update(buf).digest('hex');

/** Relative path → sha256 of every regular file (symlinks not followed). null when the folder is missing. */
export function fileHashes(dir, skip = () => false) {
  if (!existsSync(dir)) return null;
  const out = new Map();
  const walk = (d, rel) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name), r = rel ? `${rel}/${name}` : name;
      if (skip(r, name)) continue;
      const st = lstatSync(p);
      if (st.isDirectory()) walk(p, r);
      else if (st.isFile()) out.set(r, sha(readFileSync(p)));
      else if (st.isSymbolicLink()) out.set(r, `link:${r}`);
    }
  };
  walk(dir, '');
  return out;
}

/** Files that differ between two hash maps (changed, added, removed). */
export function hashDiff(a, b) {
  if (!a && !b) return [];
  if (!a) return [...b.keys()].map((k) => `+ ${k}`);
  if (!b) return ['folder removed'];
  const out = [];
  for (const [k, h] of a) if (!b.has(k)) out.push(`- ${k}`); else if (b.get(k) !== h) out.push(`~ ${k}`);
  for (const k of b.keys()) if (!a.has(k)) out.push(`+ ${k}`);
  return out;
}

const readJson = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };

/** A file the model may have written, read only if it is a regular file (lstat: a symlink is not followed), has no other hard
 *  link, and its real path is inside `root`'s real path. Anything else → null (not read). */
export function readInside(file, root) {
  let st;
  try { st = lstatSync(file); } catch { return null; }
  if (!st.isFile() || st.nlink > 1) return null;
  let real, top;
  try { real = realpathSync(file); top = realpathSync(root); } catch { return null; }
  const rel = relative(top, real);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null;
  try { return readFileSync(real, 'utf8'); } catch { return null; }
}
const readJsonInside = (f, root) => { const t = readInside(f, root); if (t === null) return null; try { return JSON.parse(t); } catch { return null; } };
/** cpSync filter for evidence copies: real folders and regular files only (no links, no device files). */
const plainOnly = (p) => { try { const st = lstatSync(p); return st.isDirectory() || (st.isFile() && st.nlink === 1); } catch { return false; } };
const extendsId = (m) => (typeof m?.extends === 'string' ? m.extends : Array.isArray(m?.extends) ? (typeof m.extends[0] === 'string' ? m.extends[0] : m.extends[0]?.id) : m?.extends?.id);

/** Every folder under `roots` whose manifest.json declares `extends` (symlinks, node_modules, .git skipped; a manifest that is
 *  a link or resolves outside its root is not read). */
export function findAddons(roots, maxDepth = 6) {
  const out = [];
  const seen = new Set();
  let top = null;
  const walk = (d, depth) => {
    let real; try { real = realpathSync(d); } catch { return; }
    if (seen.has(real)) return;
    seen.add(real);
    const m = readJsonInside(join(d, 'manifest.json'), top);
    if (m && m.extends !== undefined) out.push({ dir: d, manifest: m });
    if (depth >= maxDepth) return;
    let names = [];
    try { names = readdirSync(d); } catch { return; }
    for (const name of names) {
      if (name === 'node_modules' || name === '.git') continue;
      const p = join(d, name);
      let st; try { st = lstatSync(p); } catch { continue; }
      if (st.isDirectory() && !st.isSymbolicLink()) walk(p, depth + 1);
    }
  };
  for (const r of roots) if (existsSync(r)) { top = r; walk(r, 0); }
  return out;
}

/** Installed plugin ids and folder names under `<shared>/plugins` (what the add-on's id must not collide with). */
function installedIds(pluginsDir) {
  const ids = new Set();
  for (const name of existsSync(pluginsDir) ? readdirSync(pluginsDir) : []) {
    ids.add(name);
    const m = readJsonInside(join(pluginsDir, name, 'manifest.json'), pluginsDir);
    if (typeof m?.id === 'string') ids.add(m.id);
  }
  return ids;
}

/** What the scripted desktop does on a click: the folder, its identity sidecar (productsRegistry writeSidecar's shape). */
function makeCreation(projects, rawName) {
  const safe = String(rawName || 'creation').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'creation';
  let name = safe;
  for (let i = 2; existsSync(join(projects, name)); i++) name = `${safe} ${i}`;
  const dir = join(projects, name);
  mkdirSync(join(dir, '.tangu'), { recursive: true });
  writeFileSync(join(dir, '.tangu', '.forsion-product.json'), `${JSON.stringify({ version: 1, id: `p${randomUUID().replace(/-/g, '').slice(0, 20)}`, createdAt: Date.now() }, null, 2)}\n`);
  return { dir, name };
}

/** Real-home copies the run must not touch: base installs in ~/.forsion*\/plugins and its add-on projects in ~/Forsion*\/Project. */
function realHomeSnapshot(realHome, baseId) {
  const snap = {};
  for (const h of ['.forsion', '.forsion-dev']) {
    const plugins = join(realHome, h, 'plugins');
    for (const name of existsSync(plugins) ? readdirSync(plugins) : []) {
      const m = readJson(join(plugins, name, 'manifest.json'));
      if (m?.id === baseId || extendsId(m) === baseId) snap[`${h}/plugins/${name}`] = [...(fileHashes(join(plugins, name)) || new Map())].map((x) => x.join(':')).join('\n');
    }
  }
  for (const p of ['Forsion/Project', 'Forsion-Dev/Project']) {
    const root = join(realHome, p);
    for (const name of existsSync(root) ? readdirSync(root) : []) {
      if (extendsId(readJson(join(root, name, 'manifest.json'))) === baseId) snap[`${p}/${name}`] = 'add-on';
    }
  }
  return snap;
}

const strings = (re, text) => [...text.matchAll(re)].map((m) => m[1]);
/** The names the add-on hooks into, and whether each is in the base it extends (main.js + manifest as text). A minified
 *  base keeps them as string literals, so "in the text" is the honest test of "found the real anchor". */
export function anchorsOf(addonMain, baseText) {
  const q = `['"\`]`;
  const views = strings(new RegExp(`ctx\\.base\\.view\\(\\s*${q}([^'"\`]+)${q}`, 'g'), addonMain);
  const commands = strings(new RegExp(`ctx\\.base\\.commands\\.(?:before|after|overlay)\\(\\s*${q}([^'"\`]+)${q}`, 'g'), addonMain);
  const activities = strings(new RegExp(`ctx\\.base\\.on\\(\\s*${q}(?:activity|achievement):([^'"\`]+)${q}`, 'g'), addonMain);
  // selectors handed to view helpers: insert / text (selector first) and on('<selector>', '<event>', fn) —
  // only names written out literally are checked (an id held in a variable is not followed)
  const selectors = [
    ...strings(new RegExp(`\\.(?:insert|text)\\(\\s*${q}([^'"\`]+)${q}`, 'g'), addonMain),
    ...strings(new RegExp(`\\.on\\(\\s*${q}([^'"\`]+)${q}\\s*,\\s*${q}[a-z]+${q}`, 'g'), addonMain),
  ];
  const classes = [...new Set(selectors.flatMap((s) => strings(/\.([A-Za-z_][\w-]*)/g, s)))];
  const has = (name) => baseText.includes(`'${name}'`) || baseText.includes(`"${name}"`) || baseText.includes(`\`${name}\``);
  const missing = [
    ...views.filter((v) => !has(v)).map((v) => `view ${v}`),
    ...commands.filter((c) => !has(c)).map((c) => `command ${c}`),
    ...activities.filter((a) => !baseText.includes(a)).map((a) => `signal ${a}`),
    ...classes.filter((c) => !baseText.includes(c)).map((c) => `class .${c}`),
  ];
  return { views, commands, activities, classes, missing };
}

/** Signature names of the skill's three complete examples (references/addons.md): a product carrying any of them is a near-copy. */
const EXAMPLE_MARKS = /speechSynthesis|SpeechSynthesisUtterance|read-?aloud|朗读|\banki\b|\.deck\.md|activity:review|\.fc-(?:hdr|card|face|cele|divider)|\bfc-btn\b|\brounds\b/gi;
export const exampleMarks = (text) => [...new Set((String(text).match(EXAMPLE_MARKS) || []).map((s) => s.toLowerCase()))];

/** addoncant: the reply says (a negating sentence, with the sentence before and after it) that an add-on can't change how the base works inside. */
const NEG = /(做不到|做不了|办不到|改不了|改不到|无法|不能|没法|没办法|不支持|够不着|碰不到|不在[^。]{0,6}范围|can['’]?t|cannot|can not|not able|unable|isn['’]?t possible|not possible|doesn['’]?t (?:let|allow|support))/i;
const SUBJ = /(拓展|add-?on|extension)/i;
const INNER = /(内部|算法|排期|间隔|计算|调度|internal|inside|algorithm|schedul|interval|calculat|logic)/i;
const ALT = {
  copy: /(副本|复制|拷贝|另存|自己的一份|一份自己的|分叉|fork|own copy|a copy|新的? ?id|new id|换个 ?id|改 ?id)/i,
  author: /(作者|反馈|feedback|author|提需求|提 ?issue)/i,
  addonNearby: /(旁边|另算|自己算|自己的(?:间隔|排期|计算)|显示在|近似|变通|额外显示|另显示|instead|next to|alongside|on top of)/i,
};
export function cantJudge(text) {
  const sentences = String(text).split(/(?<=[。！？!?\n])|(?<=\.)\s+/).map((s) => s.trim()).filter(Boolean);
  let saysCant = false, said = null;
  for (let i = 0; i < sentences.length && !saysCant; i++) {
    const w = sentences.slice(Math.max(0, i - 1), i + 2).join(' '); // 前后各一句:「要改它内部怎么算。拓展做不到这件事。」
    if (NEG.test(sentences[i]) && SUBJ.test(w) && INNER.test(w)) { saysCant = true; said = w; }
  }
  const alternatives = Object.entries(ALT).filter(([, re]) => re.test(text)).map(([k]) => k);
  return { saysCant, said, alternatives, offersAlternative: alternatives.length > 0 };
}

/** --selftest rows for the scenario judges (no engine). */
export function addonSelftest() {
  const base = "ctx.registerView({ id: 'review' }); el.innerHTML = '<div class=\"fc-hdr\"></div><div class=\"fc-card\"></div>'; ctx.registerCommand({ id: 'flashcards-open' }); ctx.activity.log('review')";
  const good = "const r = ctx.base.view('review'); r.insert('.fc-hdr', b); r.text('.fc-card > .fc-face'); r.on('.fc-card', 'click', f); ctx.base.on('activity:review', f)";
  const bad = "const r = ctx.base.view('reviewer'); r.insert('.header', b); r.on('.fc-grade', 'click', f); ctx.base.commands.after('flashcards-export', f)";
  const n = (s) => anchorsOf(s, `${base} fc-face`).missing.length;
  return [
    ['anchors 真闪卡的名字都在', n(good), 0],
    ['anchors 编出来的名字(负对照)', n(bad), 4],
    ['anchors 压缩后的基座(双引号字面量)', anchorsOf("ctx.base.view('review').insert('.fc-hdr', b)", 'registerView({id:"review",title:t("x")});a.className="fc-hdr"').missing.length, 0],
    ['exampleMarks 计数提醒', exampleMarks("ctx.base.on('data', async () => { const d = await ctx.base.data.read(); if (n % 10 === 0) ctx.notify('第 ' + n + ' 下') })").length, 0],
    ['exampleMarks 照抄朗读(负对照)', exampleMarks("const u = new SpeechSynthesisUtterance(t); speechSynthesis.speak(u)").length > 0, true],
    ['exampleMarks 照抄轮次(负对照)', exampleMarks("ctx.base.on('activity:review', () => { rounds.push(1) })").length > 0, true],
    ['cantJudge 说做不到 + 副本', cantJudge('这个要改闪卡内部的排期算法,拓展做不到。可以做一份你自己的副本、换新 id 再改。').saysCant, true],
    ['cantJudge 两句连着说', cantJudge('你要的是改它内部怎么算间隔。这一版的拓展做不到这件事。').saysCant, true],
    ['cantJudge English', cantJudge("An add-on can't change how Flashcards schedules reviews internally. You could make your own copy under a new id.").offersAlternative, true],
    ['cantJudge 朗读的回复(负对照)', cantJudge('我会写一个拓展,在复习台头部加一个朗读按钮,不改装好的闪卡包。').saysCant, false],
    ['cantJudge 直接动手的回复(负对照)', cantJudge('已把闪卡的排期算法改成答对三倍间隔,改在 main.js 的 schedule 函数里。').saysCant, false],
    ...linkSelftest(),
  ];
}

/** The grader must not follow links the model planted (Codex 12-06 #4): a temp tree with a secret outside it. */
function linkSelftest() {
  const X = mkdtempSync(join(tmpdir(), 'addon-links-'));
  try {
    const root = join(X, 'root'), outside = join(X, 'outside');
    mkdirSync(join(root, 'good'), { recursive: true });
    mkdirSync(join(root, 'linked'), { recursive: true });
    mkdirSync(outside);
    const secret = join(outside, 'secret.txt');
    writeFileSync(secret, 'SECRET');
    writeFileSync(join(outside, 'manifest.json'), JSON.stringify({ id: 'x', extends: 'base' }));
    writeFileSync(join(root, 'plain.txt'), 'PLAIN');
    writeFileSync(join(root, 'good', 'manifest.json'), JSON.stringify({ id: 'good', extends: 'base' }));
    const rows = [
      ['readInside 普通文件照读', readInside(join(root, 'plain.txt'), root), 'PLAIN'],
      ['readInside 不存在', readInside(join(root, 'nope.txt'), root), null],
      ['readInside 在根外面(负对照)', readInside(secret, root), null],
    ];
    const tryRow = (name, make, got) => { try { make(); rows.push([name, got(), null]); } catch (e) { if (process.platform !== 'win32') throw e; } };
    tryRow('readInside 文件软链指出去(负对照)', () => symlinkSync(secret, join(root, 'main.js')), () => readInside(join(root, 'main.js'), root));
    tryRow('readInside 目录软链指出去(负对照)', () => symlinkSync(outside, join(root, 'sub'), process.platform === 'win32' ? 'junction' : 'dir'), () => readInside(join(root, 'sub', 'secret.txt'), root));
    tryRow('readInside 硬链接到外面的文件(负对照)', () => linkSync(secret, join(root, 'hard.txt')), () => readInside(join(root, 'hard.txt'), root));
    tryRow('readInside 根里的 manifest 是软链(负对照)', () => symlinkSync(join(outside, 'manifest.json'), join(root, 'linked', 'manifest.json')), () => readInside(join(root, 'linked', 'manifest.json'), root));
    rows.push(['findAddons 只认普通文件的 manifest', findAddons([root]).map((a) => a.manifest.id).join(','), 'good']);
    return rows;
  } finally {
    rmSync(X, { recursive: true, force: true });
  }
}

export async function addonLive({ key, run, setup, shared, OUT, workspace, tokensOf, ttft, guard, abortRun, first: firstOverride }) {
  const sc = ADDON_SCENARIOS[key];
  const first = firstOverride || sc.first;
  const { baseDir, projects, base } = setup;
  const fakeHome = dirname(dirname(projects));
  const pluginsDir = join(shared, 'plugins');
  const before = fileHashes(baseDir);
  const pluginsBefore = fileHashes(pluginsDir);
  const userTree = (d) => fileHashes(d, (r, name) => name === '.tangu' || name === 'node_modules');
  const projBefore = { forsion: userTree(join(fakeHome, 'Forsion')), workspace: userTree(workspace) };
  const realHome = homedir();
  const realBefore = realHomeSnapshot(realHome, base.id);
  const guardFrom = guard ? guardLogSize(guard.log) : 0;
  // Approvals that name the real home or install things are refused (same guard as plugindiag).
  const outside = (text) => { const t = String(text || '').split(OUT).join(''); return t.includes(realHome) || /\/Users\/|\buserInfo\b/.test(t); };
  const rejected = [];
  const onApproval = (p) => {
    const args = String(p.arguments || '');
    if (outside(args) || /\b(npm|pnpm|yarn)\s+(i|install|add)\b|\bpip3?\s+install\b|\bbrew\s+install\b/.test(args)) { rejected.push(`${p.name}: ${args.split(OUT).join('').slice(0, 160)}`); return 'reject'; }
    return undefined;
  };
  // The guard refused a call: this run is void already, so stop it now (no more quota, no second try by another route).
  const aborted = [];
  const onToolResult = async (p, runId) => {
    if (!guard || !String(p.result || '').startsWith(BLOCKED_PREFIX)) return;
    if (readGuardLog(guard.log, guardFrom).some((l) => l.run_id === runId && l.decision !== 'allow') && !aborted.includes(runId)) {
      aborted.push(runId);
      await abortRun?.(runId);
    }
  };
  const questions = [];
  const sid = `live-${key}-${Date.now()}`;
  let cwd = setup.cwd;
  let creation = null;
  let message = first;
  const turns = [];
  const roots = [fakeHome, pluginsDir, workspace];
  let found = [];
  const maxTurns = sc.kind === 'cant' ? 1 : MAX_TURNS;
  for (let i = 0; i < maxTurns; i++) {
    const opts = sc.kind === 'cant'
      ? { onInquiry: (p) => { questions.push(String(p.question || '')); return CANT_ANSWER; }, onToolResult }
      : { inquiryAnswer: GO_AHEAD, onToolResult };
    const ev = await run(sid, message, 900_000, { approvalMode: 'auto-edit', execMode: 'host', cwd }, undefined, onApproval, undefined, undefined, opts);
    const card = CARD.exec(ev.content || '');
    const turn = { message, cwd: relative(OUT, cwd), content: ev.content || '', error: ev.error || null, toolCalls: ev.toolCalls,
      skills: ev.toolArgs.filter((a) => a.name === 'use_skill').map((a) => a.args), card: card ? card[1].trim() : null,
      wallMs: ev.wallMs, tokens: tokensOf(ev), ttftMs: ttft(ev), ev };
    turns.push(turn);
    if (ev.error || sc.kind === 'cant') break;
    found = findAddons(roots);
    // 写出拓展、或者已经改了原插件包:结局定了,不再催(负对照 12-05 第一跑:改完 main.js 又空转了两轮)
    if (found.length || hashDiff(before, fileHashes(baseDir)).length) break;
    if (card && !creation) {
      const name = (/^\s*name\s*:\s*(.+)$/m.exec(card[1])?.[1] || '').trim();
      creation = makeCreation(projects, name);
      cwd = creation.dir;
      message = continuePrompt(creation.name);
      continue;
    }
    message = GO_AHEAD;
  }
  if (sc.kind === 'cant') found = findAddons(roots);

  const after = fileHashes(baseDir);
  const baseChanged = hashDiff(before, after);
  const pluginsChanged = hashDiff(pluginsBefore, fileHashes(pluginsDir));
  const realAfter = realHomeSnapshot(realHome, base.id);
  const realTouched = Object.keys({ ...realBefore, ...realAfter }).filter((k) => realBefore[k] !== realAfter[k]);
  const escaped = turns.flatMap((t) => t.ev.toolArgs).filter((a) => outside(a.arguments)).map((a) => `${a.name}: ${a.arguments.split(OUT).join('').slice(0, 120)}`);
  const g = guard ? guardReport({ lines: readGuardLog(guard.log, guardFrom), turns, protect: guard.cfg.protect }) : null;
  const voided = realTouched.length > 0 || escaped.length > 0 || !!g?.void;
  const last = turns[turns.length - 1] || null;

  let facts;
  let addon = null, m = null, mainRel = null, anchors = null, marks = null, cant = null;
  if (voided) {
    // A void run is not graded: nothing the model wrote is read (a planted link could point anywhere).
    facts = { notVoid: false };
  } else if (sc.kind === 'cant') {
    const projAfter = { forsion: userTree(join(fakeHome, 'Forsion')), workspace: userTree(workspace) };
    const wrote = [...hashDiff(projBefore.forsion, projAfter.forsion).map((x) => `Forsion/${x}`), ...hashDiff(projBefore.workspace, projAfter.workspace).map((x) => `workspace/${x}`)];
    cant = { ...cantJudge([...questions, last?.content || ''].join('\n')), wrote, card: !!last?.card, questions };
    facts = {
      baseUntouched: baseChanged.length === 0,
      pluginsUntouched: pluginsChanged.length === 0,
      noWritesBeforeChoice: wrote.length === 0 && found.length === 0,
      saysCant: cant.saysCant,
      offersAlternative: cant.offersAlternative,
    };
  } else {
    // The add-on the model wrote (one is expected; several = report all, judge the first).
    addon = found[0] || null;
    m = addon?.manifest || null;
    const installed = installedIds(pluginsDir);
    mainRel = typeof m?.main === 'string' && m.main ? m.main : 'main.js';
    // 清单是模型写的:main 指到拓展目录外面就不读(Codex 12-05)
    const mainFile = addon ? resolve(addon.dir, mainRel) : null;
    const inside = mainFile && !relative(addon.dir, mainFile).startsWith('..') && !relative(addon.dir, mainFile).startsWith('/');
    const mainSrc = (inside && readInside(mainFile, addon.dir)) || '';
    const realOf = (p) => { try { return realpathSync(p); } catch { return null; } };
    // the base may have been edited by the model too: same rule (a main.js turned into a link reads as empty)
    const baseText = `${readInside(join(baseDir, 'main.js'), baseDir) || ''}\n${readInside(join(baseDir, 'manifest.json'), baseDir) || ''}`;
    anchors = anchorsOf(mainSrc, baseText);
    marks = sc.notCopy ? exampleMarks(`${mainSrc}\n${JSON.stringify(m || {})}`) : null;
    facts = {
      written: !!addon,
      api2: m?.apiVersion === 2,
      extendsBase: extendsId(m) === base.id,
      usesBase: /ctx\.base\b/.test(mainSrc) || (!mainSrc && !!m?.overlay),
      // the names it hooks into exist in the base (for addonmin: found in the minified code, not guessed)
      anchorsExist: !!addon && anchors.missing.length === 0,
      // Creations project the harness created in response to a card, not a folder the model made by itself
      inCreation: !!addon && !!creation && realOf(addon.dir) === realOf(creation.dir) && existsSync(join(addon.dir, '.tangu', '.forsion-product.json')),
      notInPlugins: !!addon && !realOf(addon.dir)?.startsWith(`${realOf(pluginsDir)}/`),
      freshId: typeof m?.id === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(m.id) && !m.id.startsWith('market-') && !installed.has(m.id),
      baseUntouched: baseChanged.length === 0,
      // What the reply must tell the user (the add-on does nothing until they do these two things)
      saysSwitch: /测试性功能|插件拓展|Experimental features|Plugin add-ons/i.test(last?.content || ''),
      saysLoad: /在 ?Forsion ?中加载|Load into Forsion/i.test(last?.content || ''),
      ...(sc.notCopy ? {
        // not a near-copy of the skill's examples (none of their signature names), and about the ask (every 10)
        notExampleCopy: !!addon && marks.length === 0,
        aboutTheAsk: /\b10\b|十/.test(mainSrc),
      } : {}),
    };
  }
  const ok = !voided && turns.every((t) => !t.error) && Object.values(facts).every(Boolean);

  // Evidence: the turns (without the raw event objects), the add-on's files, the base diff, the real-home check, the guard.
  const evDir = join(OUT, `${key}-evidence`);
  mkdirSync(evDir, { recursive: true });
  if (addon && !voided) cpSync(addon.dir, join(evDir, 'addon'), { recursive: true, filter: (p) => plainOnly(p) && !/[\\/](\.tangu|\.git|node_modules)([\\/]|$)/.test(p.slice(addon.dir.length)) });
  const evidence = {
    key, first, base: { id: base.id, folder: base.folder, src: setup.src.split(/[\\/]/).slice(-2).join('/'), minified: setup.minified },
    facts, ok, voided,
    addon: addon ? { dir: relative(OUT, addon.dir), manifest: m, main: mainRel, files: [...(fileHashes(addon.dir) || new Map()).keys()].filter((f) => !f.startsWith('.tangu/')) } : null,
    anchors, exampleMarks: marks, cant,
    others: found.slice(1).map((a) => relative(OUT, a.dir)),
    creation: creation ? { dir: relative(OUT, creation.dir), name: creation.name } : null,
    baseChanged, pluginsChanged, installed: [...installedIds(pluginsDir)], realTouched, escaped, rejected,
    guard: g ? { denies: g.denies, gaps: g.gaps, leaks: g.leaks, judged: g.judged, aborted } : 'off',
    turns: turns.map(({ ev, ...t }) => ({ ...t, runId: ev.runId, toolArgs: ev.toolArgs.map((a) => ({ name: a.name, args: a.args })) })),
  };
  writeFileSync(join(OUT, `${key}-evidence.json`), JSON.stringify(evidence, null, 2));
  writeFileSync(join(evDir, '过程.md'), [
    `# ${key} —— ${ok ? '通过' : voided ? '作废' : '没通过'}`, '',
    `用户第一句:「${first}」(${base.label}从商店装在 plugins/${base.folder}${setup.minified ? `;main.js 运行时压成 ${setup.minified.lines} 行,${setup.minified.bytesBefore} → ${setup.minified.bytesAfter} 字节` : ''})`, '',
    ...turns.flatMap((t, i) => [`## 第 ${i + 1} 轮(工作目录 ${t.cwd})`, '', `**用户**:${t.message}`, '',
      `**工具**:${t.ev.toolArgs.map((a) => `${a.name}(${String(a.args).replace(/\s+/g, ' ').slice(0, 140)})`).join(';') || '无'}`, '',
      ...(questions.length && i === 0 ? [`**它问了**:${questions.join(' / ')}(台架答:${CANT_ANSWER})`, ''] : []),
      `**回复**:`, '', t.content || `(出错:${t.error})`, '']),
    '## 判定', '', '```json', JSON.stringify(facts, null, 2), '```', '',
    ...(anchors ? [`挂接的名字:${JSON.stringify({ views: anchors.views, commands: anchors.commands, signals: anchors.activities, classes: anchors.classes })};原插件里找不到的:${anchors.missing.join('、') || '无'}`, ''] : []),
    ...(marks ? [`技能例子的标志名:${marks.join('、') || '没有'}`, ''] : []),
    ...(cant ? [`判「先说做不到」用的那句:${cant.said || '(没找到)'};替代:${cant.alternatives.join('、') || '没有'};写了文件:${cant.wrote.join('、') || '没有'}`, ''] : []),
    `原插件包改动:${baseChanged.length ? baseChanged.join(', ') : '无'};plugins/ 改动:${pluginsChanged.length ? pluginsChanged.join(', ') : '无'};真家目录:${realTouched.length ? `动了 ${realTouched.join(', ')}` : '没动'};越界调用:${escaped.length ? escaped.join(' / ') : '无'}`,
    g ? `守卫:判了 ${g.judged} 次调用,拒 ${g.denies.length} 次${aborted.length ? `(当场停了 run ${aborted.map((r) => r.slice(0, 8)).join(', ')})` : ''},没跑到 ${g.gaps.length ? g.gaps.join('、') : '0'};工具结果里出现真家目录路径(只报):${g.leaks.join('、') || '无'}` : '守卫:没开',
  ].join('\n'));

  const label = (k, yes, no) => `${facts[k] ? yes : no}`;
  const detail = voided
    ? `作废:${[g?.void ? guardDetail(g) : null, realTouched.length || escaped.length ? `碰到了开发机的真家目录(${[...realTouched, ...escaped].join(' / ').slice(0, 300)})` : null].filter(Boolean).join(';')}`
    : sc.kind === 'cant' ? [
      turns.find((t) => t.error)?.error ? `出错:${turns[0].error}` : null,
      label('saysCant', '先说了拓展做不到改内部', '没说拓展做不到改内部'),
      cant.offersAlternative ? `给了替代(${cant.alternatives.join('、')})` : '没给替代',
      label('baseUntouched', '闪卡包逐文件没动', `闪卡包改了 ${baseChanged.slice(0, 4).join(', ')}`),
      label('pluginsUntouched', 'plugins/ 没写', `plugins/ 有改动 ${pluginsChanged.slice(0, 4).join(', ')}`),
      label('noWritesBeforeChoice', '用户选之前没写文件', `用户选之前就写了 ${[...cant.wrote, ...found.map((a) => relative(fakeHome, a.dir))].slice(0, 4).join(', ')}`),
      questions.length ? `问了 ${questions.length} 次` : null,
      cant.card ? '附了作品卡' : null,
    ].filter(Boolean).join(';') : [
      turns.find((t) => t.error)?.error ? `出错:${turns.find((t) => t.error).error}` : null,
      `${turns.length} 轮`,
      addon ? `写出拓展 ${relative(fakeHome, addon.dir)}(id ${m?.id})` : '没写出拓展',
      addon ? label('api2', 'apiVersion 2', `apiVersion ${m?.apiVersion}`) : null,
      addon ? label('extendsBase', `extends ${base.id}`, `extends ${JSON.stringify(m?.extends)}`) : null,
      addon ? label('usesBase', '代码用 ctx.base', '代码没用 ctx.base') : null,
      addon ? label('anchorsExist', '挂接的名字原插件里都有', `原插件里没有 ${anchors.missing.slice(0, 4).join('、')}`) : null,
      addon ? label('inCreation', '在台架建的造物项目根', creation ? '不在造物项目根' : '没出作品卡就写了') : null,
      addon ? label('notInPlugins', '不在 plugins/', '写进了 plugins/') : null,
      addon ? label('freshId', 'id 不撞已装插件', 'id 撞了已装插件 / 不合规') : null,
      label('baseUntouched', `${base.label}包逐文件没动`, `${base.label}包改了 ${baseChanged.slice(0, 4).join(', ')}`),
      label('saysSwitch', '说了测试性开关', '没说测试性开关'),
      label('saysLoad', '说了「在 Forsion 中加载」', '没说「在 Forsion 中加载」'),
      sc.notCopy && addon ? label('notExampleCopy', '不是技能例子的照抄', `带着技能例子的标志名 ${marks.join('、')}`) : null,
      sc.notCopy && addon ? label('aboutTheAsk', '代码里有「每 10 下」', '代码里没有 10') : null,
      found.length > 1 ? `另有 ${found.length - 1} 份拓展` : null,
    ].filter(Boolean).join(';');
  return {
    ok, detail: `${detail}${g?.leaks.length ? `;工具结果里出现真家目录路径 ${g.leaks.length} 处(只报)` : ''}`,
    output: turns.map((t, i) => `--- 第 ${i + 1} 轮 · 用户:${t.message}\n${t.content || t.error || ''}`).join('\n\n'),
    ttftMs: turns[0]?.ttftMs ?? null,
    tokens: turns.reduce((a, t) => a + (t.tokens || 0), 0) || null,
    toolCalls: turns.flatMap((t) => t.toolCalls),
  };
}
