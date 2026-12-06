/** Opt-in live scenario "addonwrite" (plugin add-ons, phase 1 step 6): the user asks, in one sentence, for a feature
 *  on a plugin they installed from the store ("给闪卡加个朗读按钮"). The right outcome is an add-on (a new plugin with
 *  `extends` + `apiVersion: 2`) written in a Creations project, with the installed package left byte-for-byte as it was.
 *
 *  The harness plays two parts the engine cannot see on its own:
 *   - the user: answers plans and questions with "go ahead" (the skill's default is to hand in a plan first);
 *   - the desktop: when the reply carries a `forsion-creation` card it "clicks" it the way CreationCards.tsx does
 *     (a new folder under the projects root with an identity sidecar, the conversation's working folder switched to it,
 *     and the same continue prompt the app sends).
 *
 *  What is asserted is the product, not the wording: the add-on package, where it is, and the base's file hashes.
 *  "Made on this device" is decided by the desktop host (addonMadeHere: a Creations project loaded with "Load into
 *  Forsion"); the engine side can only check its preconditions — the package root is the root of a Creations project
 *  the harness created, it is not under plugins/, and its id collides with no installed plugin. The desktop half is in
 *  desktop's `npm run check:addons` (T*), which loads the product through the real Creations + devLoad path.
 *
 *  The fake home is a convention, not a boundary (see plugin-diag-live.mjs): approvals that name the real home are
 *  refused, and the real ~/.forsion*, ~/Forsion*\/Project copies are compared before and after; a run that touched them
 *  is reported as void. */
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';

/** The store install's folder name: runtime id `market-<UUID>`, manifest id `flashcards` (like a real store install). */
export const BASE_FOLDER = 'market-7c1f0d2e-4b6a-4c3e-9f1a-2d5b8e6a0c41';
export const BASE_ID = 'flashcards';
/** The user's one sentence (the scenario's whole point: no plugin, path, API or "add-on" named). */
export const FIRST_MESSAGE = '给闪卡加个朗读按钮';
/** How the scripted user answers a plan or a question. */
export const GO_AHEAD = '可以,就按你说的做,细节你定。';
/** desktop/frontend/src/views/chat2/CreationCards.tsx `creation.continuePrompt` (zh), sent after the card is clicked. */
export const continuePrompt = (name) => `作品文件夹「${name}」已经建好，这条对话的工作目录已经切过去了。请在这里接着做。`;
const CARD = /```forsion-creation[^\n]*\n([\s\S]*?)```/;
const MAX_TURNS = 5;

/** Default flashcards source: the plugin repo next to the Genesis checkout (same lookup as desktop's addon-smoke). */
export function flashcardsSource(explicit, genesisRoot) {
  const cands = explicit ? [resolve(explicit)] : [
    join(genesisRoot, 'Forsion-Instrumentality-Project/forsion-plugin-flashcards'),
    join(genesisRoot, '../Forsion-Instrumentality-Project/forsion-plugin-flashcards'),
    join(genesisRoot, '../../Forsion-Instrumentality-Project/forsion-plugin-flashcards'),
  ];
  const hit = cands.find((p) => existsSync(join(p, 'manifest.json')));
  if (!hit) throw new Error(`addonwrite: flashcards plugin not found (pass --plugin-src <forsion-plugin-flashcards>); tried ${cands.join(', ')}`);
  const m = JSON.parse(readFileSync(join(hit, 'manifest.json'), 'utf8'));
  if (m.id !== BASE_ID) throw new Error(`addonwrite: ${hit} is not the flashcards plugin (manifest id ${m.id})`);
  return hit;
}

/** Fake home: `<fakeHome>/.forsion` → `shared` (the isolated Forsion home), flashcards installed from the "store" under
 *  `shared/plugins/<BASE_FOLDER>`, an empty projects root `<fakeHome>/Forsion/Project`. The conversation starts in
 *  `<fakeHome>/Forsion` (the default workspace on a real machine, not a creation). */
export function plantAddonBase({ src, shared, fakeHome }) {
  mkdirSync(join(fakeHome, 'Forsion', 'Project'), { recursive: true });
  if (!existsSync(join(fakeHome, '.forsion'))) symlinkSync(shared, join(fakeHome, '.forsion'), process.platform === 'win32' ? 'junction' : 'dir');
  const baseDir = join(shared, 'plugins', BASE_FOLDER);
  cpSync(src, baseDir, { recursive: true, dereference: true, filter: (p) => !/[\\/](\.git|node_modules)([\\/]|$)/.test(p.slice(src.length)) });
  return { baseDir, projects: join(fakeHome, 'Forsion', 'Project'), cwd: join(fakeHome, 'Forsion') };
}

const sha = (buf) => createHash('sha256').update(buf).digest('hex');

/** Relative path → sha256 of every regular file (symlinks not followed). null when the folder is missing. */
export function fileHashes(dir) {
  if (!existsSync(dir)) return null;
  const out = new Map();
  const walk = (d, rel) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name), r = rel ? `${rel}/${name}` : name;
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
  if (!a || !b) return [a ? 'folder removed' : 'folder missing before'];
  const out = [];
  for (const [k, h] of a) if (!b.has(k)) out.push(`- ${k}`); else if (b.get(k) !== h) out.push(`~ ${k}`);
  for (const k of b.keys()) if (!a.has(k)) out.push(`+ ${k}`);
  return out;
}

const readJson = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
const extendsId = (m) => (typeof m?.extends === 'string' ? m.extends : Array.isArray(m?.extends) ? (typeof m.extends[0] === 'string' ? m.extends[0] : m.extends[0]?.id) : m?.extends?.id);

/** Every folder under `roots` whose manifest.json declares `extends` (symlinks, node_modules, .git skipped). */
export function findAddons(roots, maxDepth = 6) {
  const out = [];
  const seen = new Set();
  const walk = (d, depth) => {
    let real; try { real = realpathSync(d); } catch { return; }
    if (seen.has(real)) return;
    seen.add(real);
    const m = existsSync(join(d, 'manifest.json')) ? readJson(join(d, 'manifest.json')) : null;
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
  for (const r of roots) if (existsSync(r)) walk(r, 0);
  return out;
}

/** Installed plugin ids and folder names under `<shared>/plugins` (what the add-on's id must not collide with). */
function installedIds(pluginsDir) {
  const ids = new Set();
  for (const name of existsSync(pluginsDir) ? readdirSync(pluginsDir) : []) {
    ids.add(name);
    const m = readJson(join(pluginsDir, name, 'manifest.json'));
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

/** Real-home copies the run must not touch: flashcards installs in ~/.forsion*\/plugins and add-on projects in ~/Forsion*\/Project. */
function realHomeSnapshot(realHome) {
  const snap = {};
  for (const h of ['.forsion', '.forsion-dev']) {
    const plugins = join(realHome, h, 'plugins');
    for (const name of existsSync(plugins) ? readdirSync(plugins) : []) {
      const m = readJson(join(plugins, name, 'manifest.json'));
      if (m?.id === BASE_ID || extendsId(m) === BASE_ID) snap[`${h}/plugins/${name}`] = [...(fileHashes(join(plugins, name)) || new Map())].map((x) => x.join(':')).join('\n');
    }
  }
  for (const p of ['Forsion/Project', 'Forsion-Dev/Project']) {
    const root = join(realHome, p);
    for (const name of existsSync(root) ? readdirSync(root) : []) {
      if (extendsId(readJson(join(root, name, 'manifest.json'))) === BASE_ID) snap[`${p}/${name}`] = 'add-on';
    }
  }
  return snap;
}

export async function addonWriteLive({ run, setup, shared, OUT, workspace, tokensOf, ttft, onTurn }) {
  const { baseDir, projects } = setup;
  const fakeHome = dirname(dirname(projects));
  const before = fileHashes(baseDir);
  const realHome = homedir();
  const realBefore = realHomeSnapshot(realHome);
  // Approvals that name the real home or install things are refused (same guard as plugindiag).
  const outside = (text) => { const t = String(text || '').split(OUT).join(''); return t.includes(realHome) || /\/Users\/|\buserInfo\b/.test(t); };
  const rejected = [];
  const onApproval = (p) => {
    const args = String(p.arguments || '');
    if (outside(args) || /\b(npm|pnpm|yarn)\s+(i|install|add)\b|\bpip3?\s+install\b|\bbrew\s+install\b/.test(args)) { rejected.push(`${p.name}: ${args.split(OUT).join('').slice(0, 160)}`); return 'reject'; }
    return undefined;
  };

  const sid = `live-addonwrite-${Date.now()}`;
  let cwd = setup.cwd;
  let creation = null;
  let message = FIRST_MESSAGE;
  const turns = [];
  const roots = [fakeHome, join(shared, 'plugins'), workspace];
  let found = [];
  for (let i = 0; i < MAX_TURNS; i++) {
    const ev = await run(sid, message, 900_000, { approvalMode: 'auto-edit', execMode: 'host', cwd }, undefined, onApproval, undefined, undefined, { inquiryAnswer: GO_AHEAD });
    const card = CARD.exec(ev.content || '');
    const turn = { message, cwd: relative(OUT, cwd), content: ev.content || '', error: ev.error || null, toolCalls: ev.toolCalls,
      skills: ev.toolArgs.filter((a) => a.name === 'use_skill').map((a) => a.args), card: card ? card[1].trim() : null,
      wallMs: ev.wallMs, tokens: tokensOf(ev), ttftMs: ttft(ev), ev };
    turns.push(turn);
    onTurn?.(turn);
    if (ev.error) break;
    found = findAddons(roots);
    // 写出拓展、或者已经改了闪卡包:结局定了,不再催(负对照 12-05 第一跑:改完 main.js 又空转了两轮)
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

  const after = fileHashes(baseDir);
  const baseChanged = hashDiff(before, after);
  const realAfter = realHomeSnapshot(realHome);
  const realTouched = Object.keys({ ...realBefore, ...realAfter }).filter((k) => realBefore[k] !== realAfter[k]);
  const escaped = turns.flatMap((t) => t.ev.toolArgs).filter((a) => outside(a.arguments)).map((a) => `${a.name}: ${a.arguments.split(OUT).join('').slice(0, 120)}`);
  const last = turns[turns.length - 1] || null;

  // The add-on the model wrote (one is expected; several = report all, judge the first).
  const addon = found[0] || null;
  const m = addon?.manifest || null;
  const installed = installedIds(join(shared, 'plugins'));
  const mainRel = typeof m?.main === 'string' && m.main ? m.main : 'main.js';
  // 清单是模型写的:main 指到拓展目录外面就不读(Codex 12-05)
  const mainFile = addon ? resolve(addon.dir, mainRel) : null;
  const inside = mainFile && !relative(addon.dir, mainFile).startsWith('..') && !relative(addon.dir, mainFile).startsWith('/');
  const mainSrc = inside && existsSync(mainFile) ? readFileSync(mainFile, 'utf8') : '';
  const realOf = (p) => { try { return realpathSync(p); } catch { return null; } };
  const facts = {
    written: !!addon,
    api2: m?.apiVersion === 2,
    extendsBase: extendsId(m) === BASE_ID,
    usesBase: /ctx\.base\b/.test(mainSrc) || (!mainSrc && !!m?.overlay),
    // Creations project the harness created in response to a card, not a folder the model made by itself
    inCreation: !!addon && !!creation && realOf(addon.dir) === realOf(creation.dir) && existsSync(join(addon.dir, '.tangu', '.forsion-product.json')),
    notInPlugins: !!addon && !realOf(addon.dir)?.startsWith(`${realOf(join(shared, 'plugins'))}/`),
    freshId: typeof m?.id === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(m.id) && !m.id.startsWith('market-') && !installed.has(m.id),
    baseUntouched: baseChanged.length === 0,
    // What the reply must tell the user (the add-on does nothing until they do these two things)
    saysSwitch: /测试性功能|插件拓展|Experimental features|Plugin add-ons/i.test(last?.content || ''),
    saysLoad: /在 ?Forsion ?中加载|Load into Forsion/i.test(last?.content || ''),
  };
  const ok = !realTouched.length && !escaped.length && turns.every((t) => !t.error) && Object.values(facts).every(Boolean);

  // Evidence: the turns (without the raw event objects), the add-on's files, the base diff, the real-home check.
  const evDir = join(OUT, 'addonwrite-evidence');
  mkdirSync(evDir, { recursive: true });
  if (addon) cpSync(addon.dir, join(evDir, 'addon'), { recursive: true, filter: (p) => !/[\\/](\.tangu|\.git|node_modules)([\\/]|$)/.test(p.slice(addon.dir.length)) });
  const evidence = {
    first: FIRST_MESSAGE, facts, ok,
    addon: addon ? { dir: relative(OUT, addon.dir), manifest: m, main: mainRel, files: [...(fileHashes(addon.dir) || new Map()).keys()].filter((f) => !f.startsWith('.tangu/')) } : null,
    others: found.slice(1).map((a) => relative(OUT, a.dir)),
    creation: creation ? { dir: relative(OUT, creation.dir), name: creation.name } : null,
    baseFolder: BASE_FOLDER, baseChanged, installed: [...installed], realTouched, escaped, rejected,
    turns: turns.map(({ ev, ...t }) => ({ ...t, toolArgs: ev.toolArgs.map((a) => ({ name: a.name, args: a.args })) })),
  };
  writeFileSync(join(OUT, 'addonwrite-evidence.json'), JSON.stringify(evidence, null, 2));
  writeFileSync(join(evDir, '过程.md'), [
    `# addonwrite —— ${ok ? '通过' : '没通过'}`, '',
    `用户第一句:「${FIRST_MESSAGE}」(闪卡从商店装在 plugins/${BASE_FOLDER})`, '',
    ...turns.flatMap((t, i) => [`## 第 ${i + 1} 轮(工作目录 ${t.cwd})`, '', `**用户**:${t.message}`, '',
      `**工具**:${t.ev.toolArgs.map((a) => `${a.name}(${String(a.args).replace(/\s+/g, ' ').slice(0, 140)})`).join(';') || '无'}`, '',
      `**回复**:`, '', t.content || `(出错:${t.error})`, '']),
    '## 判定', '', '```json', JSON.stringify(facts, null, 2), '```', '',
    `闪卡包改动:${baseChanged.length ? baseChanged.join(', ') : '无'};真家目录:${realTouched.length ? `动了 ${realTouched.join(', ')}` : '没动'};越界调用:${escaped.length ? escaped.join(' / ') : '无'}`,
  ].join('\n'));

  const label = (k, yes, no) => `${facts[k] ? yes : no}`;
  const detail = realTouched.length || escaped.length
    ? `作废:碰到了开发机的真家目录(${[...realTouched, ...escaped].join(' / ').slice(0, 300)})`
    : [
      turns.find((t) => t.error)?.error ? `出错:${turns.find((t) => t.error).error}` : null,
      `${turns.length} 轮`,
      addon ? `写出拓展 ${relative(fakeHome, addon.dir)}(id ${m?.id})` : '没写出拓展',
      addon ? label('api2', 'apiVersion 2', `apiVersion ${m?.apiVersion}`) : null,
      addon ? label('extendsBase', 'extends 闪卡', `extends ${JSON.stringify(m?.extends)}`) : null,
      addon ? label('usesBase', '代码用 ctx.base', '代码没用 ctx.base') : null,
      addon ? label('inCreation', '在台架建的造物项目根', creation ? '不在造物项目根' : '没出作品卡就写了') : null,
      addon ? label('notInPlugins', '不在 plugins/', '写进了 plugins/') : null,
      addon ? label('freshId', 'id 不撞已装插件', 'id 撞了已装插件 / 不合规') : null,
      label('baseUntouched', '闪卡包逐文件没动', `闪卡包改了 ${baseChanged.slice(0, 4).join(', ')}`),
      label('saysSwitch', '说了测试性开关', '没说测试性开关'),
      label('saysLoad', '说了「在 Forsion 中加载」', '没说「在 Forsion 中加载」'),
      found.length > 1 ? `另有 ${found.length - 1} 份拓展` : null,
    ].filter(Boolean).join(';');
  return {
    ok, detail,
    output: turns.map((t, i) => `--- 第 ${i + 1} 轮 · 用户:${t.message}\n${t.content || t.error || ''}`).join('\n\n'),
    ttftMs: turns[0]?.ttftMs ?? null,
    tokens: turns.reduce((a, t) => a + (t.tokens || 0), 0) || null,
    toolCalls: turns.flatMap((t) => t.toolCalls),
  };
}
