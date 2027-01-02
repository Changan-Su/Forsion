#!/usr/bin/env node
// Forsion desktop plugin checker. Loads a plugin's main.js the way the desktop host does
// (`new Function('ctx', src)(ctx)`), records what it registers while loading, and checks every bundled
// Space against that. Answers "why is my Space / view / command not there?" without the app running.
//
//   node check-plugin.mjs <plugin folder> [--app-version 2.13.1] [--locale en]
//   node check-plugin.mjs <plugin folder> --style   also check its CSS against tools/plugin-contract.json, and list UI it
//                                                   draws itself where the host has a part (tools/ui-reinvent.mjs; report only)
//   node check-plugin.mjs <plugin folder> --style --all   the same, without the cap: every style note (not the first 300)
//                                                   and every location of each UI note (not the first 3)
//   node check-plugin.mjs                      every plugin installed in ~/.forsion/plugins (or pass any folder of plugins)
//
// No `node` on PATH? The Forsion app binary runs it too:
//   macOS    ELECTRON_RUN_AS_NODE=1 "/Applications/Forsion.app/Contents/MacOS/Forsion" check-plugin.mjs <plugin folder>
//   Windows  set ELECTRON_RUN_AS_NODE=1 && "%LOCALAPPDATA%\Programs\Forsion\Forsion.exe" check-plugin.mjs <plugin folder>
//
// Exit code: 0 = nothing wrong found, 1 = at least one problem, 2 = could not run, 3 = undecided (see the "?" lines).
// The report ends with a line starting "RESULT:", also through a pipe (`… --style --all | grep -c border-radius`).
//
// What "loads" means here: main.js IS EXECUTED — in a separate process that is killed if it hangs, inside a bare vm
// context whose every object is created inside that context (no `process`, no `require`, no real DOM, timers never
// fire), and under Node's permission model where the runtime has it (no file writes, no child processes; the app's own
// runtime has it). That keeps a plugin away from the user's notes and files. It is a dry run with stand-in host APIs and
// no saved plugin data, and Node's vm is not a hardened sandbox: do not point it at a plugin you would not install.
import { readFileSync, existsSync, readdirSync, statSync, lstatSync, realpathSync } from 'node:fs';
import { join, resolve, basename } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { randomBytes } from 'node:crypto';
import vm from 'node:vm';

const argv = process.argv.slice(2);
const FILE = 'forsion-plugin-main.js';
// How long a plugin may take to load before the probe is killed (ms). The env knob is for slow machines and for tests.
const HARD_MS = Number(process.env.FORSION_PLUGIN_CHECK_TIMEOUT_MS) || 20_000;
const PREFIX = '__probeRun(function(ctx){\n';
/** Write `text`, then exit with `code` once it is flushed; never resolves, so `await` stops the script here. On a pipe
 *  (macOS) a large write goes out in pieces, and process.exit() before the last piece cuts the report short: piped into
 *  `grep -c` it used to count half the notes. A reader that stops early (`| head`) is not an error. */
const printAndExit = (stream, text, code) => new Promise(() => {
  process.exitCode = code;
  stream.on('error', () => process.exit(code));
  stream.write(text, () => process.exit(code));
});

// ── the load probe (child process): run main.js, print one JSON line ───────────────────────────────────────────────
// Everything the plugin can reach is built by this bootstrap INSIDE the vm context. Handing it any object from this
// process (a function, `URL`, `console`) would hand it this process: `fn.constructor('return process')()`.
const BOOT = String.raw`(function () {
  'use strict';
  var state = { error: null, returned: 'undefined', registered: [], timers: 0, settled: false };
  var stringify = JSON.stringify;
  var noop = function () {};
  var text = function (v) { try { return String(v); } catch (e) { return '?'; } };
  // Only record registrations. The checker has no host page or lifecycle to render into.
  var mounted = new Set();
  var nonempty = function (v) { return typeof v === 'string' && v.trim().length > 0; };
  // The desktop also calls Element.matches(). This VM has no DOM or external CSS parser.
  // Consume the static subset in references/builtin-ui.md, including quoted attribute values.
  function staticSelector(query) {
    let i = 0;
    const take = (token) => {
      token.lastIndex = i;
      if (!token.test(query)) return false;
      i = token.lastIndex;
      return true;
    };
    const space = () => take(/[\t\n\f\r ]+/y);
    const ident = () => take(/(?:--|-?[a-zA-Z_\u0080-\uFFFF])[\w\u0080-\uFFFF-]*/y);
    function attribute() {
      space();
      take(/\*?\|/y);
      if (!ident()) return false;
      space();
      if (take(/\]/y)) return true;
      if (!take(/[~|^$*]?=/y)) return false;
      space();
      if (!ident() && !take(/"(?:[^"\\\n\r\f]|\\(?:\r\n|[\s\S]))*"|'(?:[^'\\\n\r\f]|\\(?:\r\n|[\s\S]))*'/y)) return false;
      space();
      if (take(/[iIsS]/y)) space();
      return take(/\]/y);
    }
    space();
    for (;;) {
      const start = i;
      const namespace = take(/\*?\|/y);
      if (!take(/\*/y) && !ident() && namespace) return false;
      while (i < query.length) {
        if (take(/[.#]/y)) {
          if (!ident()) return false;
        } else if (take(/\[/y)) {
          if (!attribute()) return false;
        } else break;
      }
      if (i === start) return false;
      const descendant = space();
      if (i === query.length) return true;
      if (take(/[,>]/y)) space();
      else if (!descendant) return false;
    }
  }
  var mount = function (rule) {
    var { id, selector, render, position, each, guard, keyAttribute } = rule || {};
    if (!nonempty(id) || id.length > 128 || mounted.has(id)) throw new TypeError('ctx.base.ui.mount requires a unique rule ID of 1 to 128 characters');
    if (!nonempty(selector) || typeof render !== 'function' ||
        !['before', 'after', 'start', 'end', 'replace'].includes(position) ||
        (each !== undefined && typeof each !== 'boolean') ||
        (guard !== undefined && !nonempty(guard))) {
      throw new TypeError('Invalid ctx.base.ui.mount target, position or render function');
    }
    if (keyAttribute !== undefined && (typeof keyAttribute !== 'string' || !/^[a-zA-Z_][\w.-]*$/.test(keyAttribute))) {
      throw new TypeError('Invalid ctx.base.ui.mount keyAttribute. Use an attribute name such as data-row.');
    }
    for (var query of [selector, guard]) {
      if (!query) continue;
      var syntax = query.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '');
      if (!syntax.trim() || /[:+\\]|~(?!=)|\/\*/.test(syntax) || /data-forsion-(?:builtin-addon|replaced)/i.test(syntax) || !staticSelector(query)) {
        throw new TypeError('ctx.base.ui.mount needs a static selector or guard');
      }
    }
    mounted.add(id);
    state.registered.push({ kind: 'ctx.base.ui.mount', id: id });
    var active = true;
    return function () { if (active) mounted.delete(id); active = false; };
  };
  var anything = function (path) {
    if (path === 'ctx.base.ui.mount') return mount;
    return new Proxy(function () {}, {
      get: function (_, k) { return k === 'then' ? undefined : k === Symbol.toPrimitive ? function () { return ''; } : anything(path + '.' + text(k)); },
      set: function () { return true; },
      apply: function (_, __, args) {
        var name = path.split('.').pop();
        if (/^register[A-Z]/.test(name)) {
          var id = null;
          try { var a = args[0]; id = a && (a.id != null ? a.id : a.key != null ? a.key : a.type != null ? a.type : null); } catch (e) { /* a throwing getter is the plugin's business */ }
          state.registered.push({ kind: name, id: id == null ? null : text(id).slice(0, 120) });
        }
        return /^(register|subscribe|watch|on[A-Z]|add)/.test(name) ? noop : anything(path + '()');
      },
    });
  };
  // Simulate a host without an open note or vault. A failed mutation never calls the updater.
  var app = new Proxy({}, { get: function (_, k) {
    k = text(k);
    if (k === 'insertMarkdownAt') return function () { return { ok: false, reason: 'no-note' }; };
    if (k === 'mutateDb') return function () { return Promise.resolve({ ok: false, error: 'file missing or no vault is open' }); };
    return /^(watch|subscribe|on[A-Z])/.test(k) ? function () { return noop; } : function () { return Promise.resolve(null); };
  } });
  var ctx = new Proxy({}, { get: function (_, k) {
    if (typeof k !== 'string') return undefined;
    if (k === 'app') return app;
    if (k === 'getLocale') return function () { return __LOCALE__; };
    if (k === 'loadData' || k === 'saveData') return function () { return Promise.resolve(null); };
    return anything('ctx.' + k);
  } });
  var element = function () { return anything('element'); };
  var timer = function () { state.timers += 1; return 0; };
  var storage = function () { return { getItem: function () { return null; }, setItem: noop, removeItem: noop }; };
  var Observer = function () {}; Observer.prototype = { observe: noop, disconnect: noop, unobserve: noop };
  var g = globalThis;
  var globals = {
    document: { createElement: element, createElementNS: element, createTextNode: element, head: element(), body: element(), documentElement: element(),
      querySelector: function () { return null; }, querySelectorAll: function () { return []; }, getElementById: function () { return null; }, addEventListener: noop, removeEventListener: noop },
    console: { log: noop, info: noop, warn: noop, error: noop, debug: noop },
    setTimeout: timer, setInterval: timer, clearTimeout: noop, clearInterval: noop, requestAnimationFrame: timer, cancelAnimationFrame: noop,
    queueMicrotask: function (f) { Promise.resolve().then(f); },
    navigator: { userAgent: 'forsion-plugin-check', language: 'zh-CN', platform: '' },
    localStorage: storage(), sessionStorage: storage(),
    location: { href: 'app://forsion/', protocol: 'app:', search: '', hash: '' },
    matchMedia: function () { return { matches: false, addEventListener: noop, removeEventListener: noop, addListener: noop, removeListener: noop }; },
    getComputedStyle: function () { return anything('style'); }, addEventListener: noop, removeEventListener: noop, dispatchEvent: noop,
    performance: { now: function () { return 0; } },
    structuredClone: function (v) { return v === undefined ? v : JSON.parse(stringify(v)); },
    URL: anything('URL'), URLSearchParams: anything('URLSearchParams'), TextEncoder: anything('TextEncoder'), TextDecoder: anything('TextDecoder'),
    AbortController: anything('AbortController'), atob: function () { return ''; }, btoa: function () { return ''; },
    MutationObserver: Observer, ResizeObserver: Observer, IntersectionObserver: Observer, CustomEvent: function () {}, Event: function () {},
  };
  for (var name in globals) g[name] = globals[name];
  g.window = g; g.self = g;
  var describe = function (e) {
    var at = null;
    try { at = /forsion-plugin-main\.js:(\d+)/.exec(text(e && e.stack)); } catch (x) { /* no line then */ }
    var head = '';
    try { head = (e && e.name ? text(e.name) : 'Error') + ': ' + text(e && e.message != null ? e.message : e); } catch (x) { head = 'Error'; }
    return head.slice(0, 600) + (at ? ' (line ' + (Number(at[1]) - 1) + ')' : '');
  };
  Object.defineProperty(g, '__probeRun', { value: function (body) {
    try {
      var r = body(ctx);
      state.returned = typeof r;
      if (r && typeof r.then === 'function') {
        Promise.resolve(r).then(function (v) { state.returned = typeof v; state.settled = true; }, function (e) { state.error = describe(e); state.settled = true; });
      } else state.settled = true;
    } catch (e) { state.error = describe(e); state.settled = true; }
  } });
  Object.defineProperty(g, '__probeRead', { value: function () { return stringify(state); } });
})()`;

async function probe(mainFile, nonce, locale) {
  const src = readFileSync(mainFile, 'utf8');
  const out = { loadError: null, returned: 'undefined', registered: [], pending: false, unhandled: false, timers: 0, dead: null };
  // Precise coverage says which parts of the file ran. Optional: without the inspector the "why" is skipped.
  let post = null;
  try {
    const inspector = await import('node:inspector');
    const session = new inspector.Session();
    session.connect();
    post = (method, params) => new Promise((res, rej) => session.post(method, params, (e, r) => (e ? rej(e) : res(r))));
    await post('Profiler.enable');
    await post('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
  } catch { post = null; }

  const context = vm.createContext(Object.create(null));
  vm.runInContext(BOOT.replace('__LOCALE__', JSON.stringify(locale === 'en' ? 'en' : 'zh')), context, { filename: 'forsion-check-boot.js' });
  // Read the probe's state as a string made inside the context. Values that come out of the context are never
  // inspected, logged or called from here: that would pass this process's functions into plugin code.
  const read = () => {
    try { const t = vm.runInContext('__probeRead()', context, { timeout: 1000 }); return typeof t === 'string' ? JSON.parse(t) : null; } catch { return null; }
  };
  // Never inspect a detached rejection's value outside the VM.
  process.on('unhandledRejection', () => { out.unhandled = true; });

  let script = null;
  // Our own sourceURL goes last, so a `//# sourceURL=` inside the plugin cannot rename the script coverage is looked up by.
  try { script = new vm.Script(`${PREFIX}${src}\n})\n//# sourceURL=${FILE}`, { filename: FILE }); }
  catch (e) { // a SyntaxError raised by this process's compiler, not a plugin object: safe to read
    const at = /forsion-plugin-main\.js:(\d+)/.exec(String(e.stack));
    out.loadError = `${e.name}: ${e.message}${at ? ` (line ${Number(at[1]) - 1})` : ''}`;
    if (/import statement|Unexpected token 'export'|import\.meta/.test(e.message)) out.loadError += '. The file is evaluated as a function body, so a top-level import / export is a syntax error for the host';
  }
  if (script) {
    let threw = false;
    try { script.runInContext(context, { timeout: 5000 }); } catch { threw = true; }
    const deadline = Date.now() + 3000; // an async setup gets 3 s; the host awaits it too
    for (;;) {
      await new Promise((r) => setImmediate(r));
      const s = read();
      if (!s || s.settled || Date.now() > deadline) break;
    }
    const s = read();
    if (s) {
      out.loadError = typeof s.error === 'string' ? s.error : null;
      out.returned = String(s.returned);
      out.registered = Array.isArray(s.registered) ? s.registered.filter((r) => r && typeof r.kind === 'string').map((r) => ({ kind: r.kind, id: r.id == null ? null : String(r.id) })) : [];
      out.pending = !s.settled;
      out.timers = Number(s.timers) || 0;
    }
    if ((threw || !s) && !out.loadError) out.loadError = 'main.js did not finish its synchronous part within 5 s (an endless loop at load?), or it broke the stand-in globals this checker gives it';
  }
  if (post) {
    try {
      const { result } = await post('Profiler.takePreciseCoverage');
      const functions = result.find((s) => s.url === FILE)?.functions;
      // Only the pieces that never ran go back: [start, end, is it a whole function, its name]. A big plugin has
      // thousands of ranges, and the whole list would not fit through the pipe in one write.
      if (functions) out.dead = functions.flatMap((fn) => fn.ranges.flatMap((r, i) => (r.count === 0 ? [[r.startOffset, r.endOffset, i === 0 ? 1 : 0, i === 0 ? String(fn.functionName || '') : '']] : [])));
    } catch { /* coverage is best-effort */ }
  }
  // Exit only once the line is flushed: a pipe takes a large write in pieces, and exiting first cuts it short.
  await new Promise((done) => process.stdout.write(`\n@@${nonce}@@${JSON.stringify(out)}\n`, done));
}

if (argv[0] === '--probe') {
  await probe(argv[1], argv[2], argv[3]);
  process.exit(0);
}

// ── the checker ────────────────────────────────────────────────────────────────────────────────────────────────────
const opt = (name) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
const dir = argv.find((a, i) => !a.startsWith('--') && !(argv[i - 1] || '').startsWith('--')) || join(homedir(), '.forsion', 'plugins');
if (!existsSync(dir) || !statSync(dir).isDirectory()) {
  await printAndExit(process.stderr, `not a folder: ${dir}\nusage: node check-plugin.mjs [<plugin folder>] [--app-version x.y.z] [--locale zh|en] [--style [--all]]\n`, 2);
}
const root = resolve(dir);
const SELF = fileURLToPath(import.meta.url);

// A folder of plugins (the install folder itself): check each one in its own process and report them together.
if (!existsSync(join(root, 'manifest.json'))) {
  const kids = readdirSync(root).filter((n) => !n.startsWith('.') && existsSync(join(root, n, 'manifest.json'))).sort();
  if (kids.length) {
    const rest = argv.filter((a) => a !== dir);
    const bad = [], unsure = [], styled = [];
    console.log(`Forsion plugin check: ${kids.length} plugin(s) in ${root}\n`);
    for (const kid of kids) {
      const r = spawnSync(process.execPath, [SELF, join(root, kid), ...rest], { encoding: 'utf8', timeout: 90_000, maxBuffer: 64 * 1024 * 1024 });
      if (r.status === 0) { console.log(`  ✓ ${kid}`); if (/ (?:style|UI) note\(s\)/.test(r.stdout)) styled.push({ kid, text: r.stdout.trim() }); continue; }
      const text = (r.stdout || r.stderr || String(r.error || 'no output')).trim();
      if (r.status === 3) { console.log(`  ? ${kid}: undecided from the files alone, details below`); unsure.push({ kid, text }); }
      else { console.log(`  ✗ ${kid}: details below`); bad.push({ kid, text }); }
    }
    for (const b of [...bad, ...unsure, ...styled]) console.log(`\n──────── ${b.kid} ────────\n${b.text}`);
    const tail = unsure.length ? ` Undecided (ask the running app): ${unsure.map((b) => b.kid).join(', ')}.` : '';
    await printAndExit(process.stdout, `\nRESULT: ${bad.length ? `${bad.length} of ${kids.length} plugin(s) have problems: ${bad.map((b) => b.kid).join(', ')}.` : `nothing wrong found in ${kids.length - unsure.length} of ${kids.length} plugin(s).`}${tail}\n`, bad.length ? 1 : unsure.length ? 3 : 0);
  }
}
const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;
const ASK_APP = 'Ask the running app: its `plugin-status` command (run_ui_command), or the plugin\'s card in Settings → Plugins.';
const out = [];
const problems = [];
const unsure = [];
const say = (line = '') => out.push(line);
const problem = (line) => { problems.push(line); say(`  ✗ ${line}`); };
const undecided = (line) => { unsure.push(line); say(`  ? ${line}`); };
const ok = (line) => say(`  ✓ ${line}`);
/** Print the report and exit. Callers `await finish()`: the script stops there. */
const finish = () => {
  say();
  if (problems.length) say(`RESULT: ${problems.length} problem(s) found.`);
  else if (unsure.length) say(`RESULT: undecided. Nothing is provably wrong in the files, but ${unsure.length} thing(s) depend on what only the running app knows. ${ASK_APP}`);
  else say('RESULT: nothing wrong found in what this checker covers: how main.js loads, what it registers, and the views each bundled Space needs. Whether the plugin is switched on, blocked or failing inside the app is the app\'s to say.');
  return printAndExit(process.stdout, `${out.join('\n')}\n`, problems.length ? 1 : unsure.length ? 3 : 0);
};

// ── 1. manifest ────────────────────────────────────────────────────────────────────────────────────────────────────
say(`Forsion plugin check: ${root}`);
say();
say('manifest.json');
let manifest;
try { manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8')); }
catch (e) { problem(`cannot read manifest.json (${e.message}). Without it the host does not treat this folder as a plugin.`); await finish(); }
if (typeof manifest.id !== 'string' || !SLUG.test(manifest.id)) problem(`"id" must be kebab-case (a-z, 0-9, -): got ${JSON.stringify(manifest.id)}`);
else ok(`id ${manifest.id}, version ${manifest.version ?? '(none)'}${basename(root) !== manifest.id ? ` (folder is "${basename(root)}"; views and Spaces go by the id, not the folder name)` : ''}`);
const bases = Array.isArray(manifest.extends) ? manifest.extends : [manifest.extends];
const builtin = bases.find(b => typeof b?.id === 'string' && b.id.trim() === 'forsion');
if (manifest.id === 'forsion' || manifest.packageId === 'forsion') problem('The ID "forsion" is reserved for the app. Give your add-on a different ID.');
if (builtin) {
  const { builtinManifestProblems } = await import('./builtin-ui.mjs');
  for (const issue of builtinManifestProblems(manifest, readdirSync(root))) problem(issue);
  say('  · Local desktop only. Setup check only. The checker does not render UI, verify a target or check the installed app version.');
}
const mainName = typeof manifest.main === 'string' && manifest.main ? manifest.main : 'main.js';
const mainFile = join(root, mainName);
// The host lets a bundle (engine plugins / agents / skills / Spaces only) omit main.js, but only when "main" is not declared.
const bundleOnly = !existsSync(mainFile) && !manifest.main && ['tangu-plugins', 'agents', 'skills', 'spaces'].some((d) => existsSync(join(root, d)));
if (!existsSync(mainFile) && !bundleOnly) { problem(`"main" points at ${mainName}, which does not exist`); await finish(); }
const src = bundleOnly ? '' : readFileSync(mainFile, 'utf8');
const lineOf = (offset) => src.slice(0, Math.max(0, offset)).split('\n').length;

// ── 1a. demo stage (ctx.stage, 2026-11-20+): declared before used; no direct calls to the host's internal channels ──
{
  const caps = Array.isArray(manifest.capabilities) ? manifest.capabilities : [];
  const usesStage = /\bctx\s*\??\.\s*stage\b/.test(src);
  const direct = /\bwindow\s*\.\s*tangu\s*\??\.\s*(pluginSandbox|pluginStage)\b/.exec(src);
  if (usesStage || caps.includes('stage') || direct) {
    say();
    say('demo stage (ctx.stage)');
    if (usesStage && !caps.includes('stage')) problem(`${mainName} uses ctx.stage but "capabilities" does not declare "stage": the host only injects it when declared, so it is undefined here.`);
    if (direct) problem(`${mainName} calls window.tangu.${direct[1]} directly. That is an internal host channel: use ctx.stage (declare "stage"). Plugins that call it directly do not pass store review.`);
    if (caps.includes('stage')) ok('declares "stage": desktop only, check `ctx.stage` before use; the first open asks the user, and the official store installs it only after review');
    // fixture 的个人日历(human/CALENDAR.db):只有 engine 'scripted' 读它,所以同一个 fixture 里得有 engine.json;格式同引擎家目录里那份
    const fixturesDir = join(root, 'fixtures');
    const isDir = (p) => { try { return lstatSync(p).isDirectory(); } catch { return false; } };
    const fixtures = isDir(fixturesDir) ? readdirSync(fixturesDir).filter((n) => !n.startsWith('.') && isDir(join(fixturesDir, n))) : [];
    for (const name of fixtures) {
      const humanDir = join(fixturesDir, name, 'human');
      const cal = join(humanDir, 'CALENDAR.db');
      let hst = null;
      try { hst = lstatSync(humanDir); } catch { continue; }
      let cst = null;
      if (hst.isDirectory()) { try { cst = lstatSync(cal); } catch { continue; } }
      if (!hst.isDirectory() || !cst.isFile()) { problem(`fixtures/${name}/human must be a real folder and human/CALENDAR.db a regular file in the plugin, not links. The stage refuses links with fixture-invalid.`); continue; }
      let data = null;
      try { data = cst.size <= 8 * 1024 * 1024 ? JSON.parse(readFileSync(cal, 'utf8').replace(/^\uFEFF/, '')) : null; } catch { data = null; }
      const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
      const shapeOk = isObj(data) && typeof data.version === 'number' && typeof data.name === 'string'
        && Array.isArray(data.columns) && Array.isArray(data.rows) && data.source === undefined
        && data.columns.every((c) => isObj(c) && typeof c.id === 'string' && typeof c.name === 'string' && typeof c.type === 'string')
        && data.rows.every((r) => isObj(r) && typeof r.id === 'string' && isObj(r.cells));
      if (!shapeOk) problem(`fixtures/${name}/human/CALENDAR.db must be a database file up to 8 MB: { "version", "name", "columns": [{ id, name, type }], "rows": [{ id, cells }] } without "source". The stage refuses it with fixture-invalid.`);
      else if (!existsSync(join(fixturesDir, name, 'engine.json'))) problem(`fixtures/${name}/human/CALENDAR.db is only served by the replay engine: add fixtures/${name}/engine.json (\`{ "runs": [] }\` is enough) and open the stage with engine: 'scripted'.`);
      else ok(`fixtures/${name}/human/CALENDAR.db: personal calendar for the stage (open it with engine: 'scripted')`);
    }
  }
}

// ── 1b. internal APIs (ctx.internals, 2026-11-16+): declared before used; no reaching around the host ──────────
// Static, on the source text: a mention in a comment or a string counts too.
{
  const caps = Array.isArray(manifest.capabilities) ? manifest.capabilities : [];
  const reads = caps.includes('internals');
  const raw = caps.includes('internals-raw');
  const usesInternals = /\bctx\s*\??\.\s*internals\b|\binternals\s*[,}][^=]*=\s*ctx\b/.test(src);
  const rawCalls = [...src.matchAll(/\braw\s*\??\.\s*import\s*\(\s*(?:(['"`])([^'"`$]+)\1\s*\))?/g)];
  const fiber = /__reactFiber\$|__reactProps\$|__reactContainer\$|_reactRootContainer|__reactInternalInstance/.exec(src);
  if (reads || raw || usesInternals || rawCalls.length || fiber) {
    say();
    say('internal APIs (ctx.internals)');
    if (raw && !reads) problem('"capabilities" has "internals-raw" without "internals": the host gives the second level only together with the first, so ctx.internals stays undefined. Add "internals".');
    if (usesInternals && !reads) problem(`${mainName} uses ctx.internals but "capabilities" does not declare "internals": the host only injects it when declared, so it is undefined here.`);
    if (rawCalls.length && !raw) problem(`${mainName} calls ctx.internals.raw.import but "capabilities" does not declare "internals-raw": raw is undefined without it.`);
    if (fiber && !raw) problem(`${mainName} reaches into the host's React internals (${fiber[0]}…) without declaring "internals-raw". Read host state through ctx.internals.read, or declare "internals-raw" and take the module with ctx.internals.raw.import. Plugins that reach around the host this way do not pass store review.`);
    else if (fiber) say(`  ! ${mainName} reaches into the host's React internals (${fiber[0]}…). Even with "internals-raw" that is not supported: take host modules with ctx.internals.raw.import.`);
    if (reads) ok(`declares "internals"${raw ? ' and "internals-raw"' : ''}: desktop only, and the plugin must check \`if (!ctx.internals)\` before use (web, phone and older hosts do not have it)`);
    if (raw) {
      const ids = [...new Set(rawCalls.map((m) => m[2]).filter(Boolean))].sort();
      const computed = rawCalls.some((m) => !m[2]);
      say(`  · second-level modules it asks for: ${ids.length ? ids.join(', ') : '(none written out)'}${computed ? '; also ids computed at run time' : ''}`);
      say('    The store reviews "internals-raw" plugins per version: say in the submission which of these it needs and why the public APIs are not enough.');
    }
    if (reads && !(Array.isArray(manifest.internalsVerified) ? manifest.internalsVerified.length : typeof manifest.internalsVerified === 'string')) {
      say('  · no "internalsVerified": Settings → Plugins will say it was not checked on the running Forsion version. List the versions you checked, e.g. "internalsVerified": ["2.14"].');
    }
  }
}

// ── 2. load main.js like the host does ─────────────────────────────────────────────────────────────────────────────
say();
let run = { loadError: null, returned: 'undefined', registered: [], pending: false, unhandled: false, timers: 0, dead: null };
if (bundleOnly) say(`no ${mainName}: a bundle-only plugin (the host loads it with no desktop code, so it registers no views)`);
else {
  say(`${mainName} (${src.split('\n').length} lines), loaded the way the desktop host loads it: new Function('ctx', source)(ctx)`);
  const nonce = randomBytes(8).toString('hex');
  // Node's permission model where this runtime has it (Node ≥ 24, the app's own runtime): no file writes, no child
  // processes, reads limited to this script and the plugin. Decided up front: never retried without it after a failure.
  const flags = process.allowedNodeEnvironmentFlags;
  const real = (p) => { try { return realpathSync(p); } catch { return p; } };
  const confine = flags.has('--permission') && flags.has('--allow-inspector')
    ? ['--permission', '--allow-inspector', `--allow-fs-read=${real(SELF)}`, `--allow-fs-read=${real(root)}`] : [];
  const r = spawnSync(process.execPath, ['--max-old-space-size=512', ...confine, real(SELF), '--probe', real(mainFile), nonce, opt('locale') || 'zh'],
    { encoding: 'utf8', timeout: HARD_MS, killSignal: 'SIGKILL', maxBuffer: 64 * 1024 * 1024 });
  const line = String(r.stdout || '').split('\n').find((l) => l.startsWith(`@@${nonce}@@`));
  let parsed = null;
  try { parsed = line ? JSON.parse(line.slice(nonce.length + 4)) : null; } catch { /* treated as no result */ }
  if (parsed) run = parsed;
  else {
    const hung = r.signal === 'SIGKILL' || (r.error && r.error.code === 'ETIMEDOUT');
    problem(hung
      ? `${mainName} did not finish loading within ${HARD_MS / 1000} s and was stopped: it blocks the thread while loading (an endless loop or a busy wait, possibly in a promise callback). In the app that freezes the window.`
      : `the load probe gave no result (exit ${r.status ?? r.signal ?? '?'}): ${String(r.stderr || r.error || '').trim().split('\n').pop().slice(0, 200) || 'no output'}`);
    await finish();
  }
}
const { loadError } = run;
const functions = Array.isArray(run.dead) ? run.dead : null; // the never-run pieces; null = no coverage: which lines ran is unknown
/** The largest piece of the file that never ran and contains `offset` (offsets are into main.js itself). */
const deadRegionAt = (offset) => {
  let best = null;
  for (const [from, to, whole, name] of functions || []) {
    const start = from - PREFIX.length, end = to - PREFIX.length;
    if (offset < start || offset >= end || start < 0) continue; // start < 0 = the wrapper itself
    if (!best || end - start > best.end - best.start) best = { start, end, name: whole ? String(name || '') : '', isFunction: !!whole };
  }
  return best;
};

if (!bundleOnly) {
  if (loadError) {
    problem(`loading threw: ${loadError}`);
    say('    The host reports this as "failed to load" and rolls back everything the plugin registered. If the line above is a');
    say('    browser or host API this checker does not imitate, it may not happen in the app; read the code at that line to tell.');
  } else if (run.pending) {
    undecided('setup did not settle within 3 s. Timers do not run in this check.');
  } else {
    ok(`loaded without throwing; returned ${run.returned === 'function' ? 'a cleanup function' : run.returned}`);
  }
}
const byKind = {};
for (const r of run.registered) (byKind[r.kind] ||= []).push(r.id ?? '?');
if (byKind['ctx.base.ui.mount'] && !builtin) problem('ctx.base.ui.mount requires "extends": {"id":"forsion"}.');
const kinds = Object.keys(byKind);
if (kinds.length) for (const k of kinds) ok(`${k} × ${byKind[k].length}: ${byKind[k].join(', ')}`);
else if (!bundleOnly) say('  · registered nothing while loading (no views, commands, settings, status items …)');
if (run.unhandled) undecided('an unhandled rejection occurred outside the returned setup promise. Check background work in the app.');
const views = new Set((byKind.registerView || []).map(String));

// ── 3. bundled Spaces (worked out before printing: which views are missing decides what is worth explaining) ─────────
const cmp = (a, b) => { const x = String(a).replace(/^v/i, '').split('.'), y = String(b).replace(/^v/i, '').split('.'); for (let i = 0; i < Math.max(x.length, y.length); i++) { const p = parseInt(x[i] ?? '0', 10) || 0, q = parseInt(y[i] ?? '0', 10) || 0; if (p !== q) return p < q ? -1 : 1; } return 0; };
const spacesDir = join(root, 'spaces');
const slugs = existsSync(spacesDir) ? readdirSync(spacesDir).filter((s) => existsSync(join(spacesDir, s, 'space.json'))) : [];
const own = `plugin:${manifest.id}:`;
const spaces = []; // { label, reasons[] (the recipe itself is wrong), missing[] (own views not registered), notes[] }
const missingViews = new Set();
for (const slug of slugs) {
  let spec;
  try { spec = JSON.parse(readFileSync(join(spacesDir, slug, 'space.json'), 'utf8')); }
  catch (e) { spaces.push({ label: `spaces/${slug}/space.json`, reasons: [`not valid JSON (${e.message})`], missing: [], notes: [] }); continue; }
  const reasons = [], notes = [];
  if (!spec || typeof spec !== 'object') { spaces.push({ label: `spaces/${slug}/space.json`, reasons: ['must be a JSON object'], missing: [], notes: [] }); continue; }
  // The recipe rules a plugin author trips over most. Not the host's whole validator: the app has the final word.
  if (typeof spec.id !== 'string' || !SLUG.test(spec.id)) reasons.push(`"id" must be kebab-case, got ${JSON.stringify(spec.id)}`);
  const nameOk = (typeof spec.name === 'string' && spec.name.trim()) || (spec.name && typeof spec.name === 'object' && !Array.isArray(spec.name) && (typeof spec.name.zh === 'string' || typeof spec.name.en === 'string'));
  if (!nameOk) reasons.push('"name" must be a non-empty string or { zh?, en? }');
  const lay = spec.layout && typeof spec.layout === 'object' ? spec.layout : null;
  if (!lay || !Array.isArray(lay.main) || !lay.main.length) reasons.push('layout.main must list at least one view');
  const types = new Set();
  for (const side of ['main', 'left', 'right', 'bottom']) {
    if (lay?.[side] !== undefined && !Array.isArray(lay[side])) { reasons.push(`layout.${side} must be an array`); continue; }
    for (const p of lay?.[side] ?? []) {
      if (!p || typeof p !== 'object' || typeof p.type !== 'string' || !p.type) { reasons.push(`every entry of layout.${side} must be { type: string }`); continue; }
      if (p.params !== undefined && (typeof p.params !== 'object' || p.params === null || Array.isArray(p.params))) reasons.push(`layout.${side}: "params" of ${p.type} must be an object`);
      types.add(p.type);
    }
  }
  for (const v of Array.isArray(spec.requires?.views) ? spec.requires.views : []) if (typeof v === 'string') types.add(v);
  const missing = [...types].filter((t) => t.startsWith(own) && !views.has(t.slice(own.length)));
  for (const t of missing) missingViews.add(t.slice(own.length));
  const appVersion = opt('app-version');
  if (typeof spec.minAppVersion === 'string' && appVersion && cmp(appVersion, spec.minAppVersion) < 0) reasons.push(`needs app ≥ ${spec.minAppVersion}, the app is ${appVersion}`);
  else if (typeof spec.minAppVersion === 'string' && !appVersion) notes.push(`needs app ≥ ${spec.minAppVersion}; pass --app-version to check`);
  const foreign = [...types].filter((t) => t.startsWith('plugin:') && !t.startsWith(own));
  if (foreign.length) notes.push(`also names views of other plugins (${foreign.join(', ')}): the Space shows only while those plugins are installed and running`);
  const lookalike = foreign.filter((t) => views.has(t.split(':').pop()));
  if (lookalike.length) notes.push(`this plugin registers ${lookalike.map((t) => `"${t.split(':').pop()}"`).join(', ')} itself: if you meant your own view, the type is ${lookalike.map((t) => own + t.split(':').pop()).join(', ')} (this plugin's id is "${manifest.id}")`);
  spaces.push({ label: `Space "${typeof spec.id === 'string' ? spec.id : slug}"`, reasons, missing, notes });
}

// ── 4. registration code that exists but did not run ───────────────────────────────────────────────────────────────
// Reported only when it explains something: a Space is missing one of this plugin's views, or nothing was registered at
// all. A registration that is skipped on purpose (platform check, optional host API) is normal and stays unmentioned.
const HOST_REGISTER = /\.\s*(register(?:View|Command|Setting|SettingsView|StatusItem|SlashItem|Panel|Theme|FileType|EmbedRenderer|FileCreator|ListSource|PropertyType|SelectionAction|Readiness|StoreView|Appearance|Font|EditorExtension|Companion|Series|TemplateProcessor|NoteBirth))\s*(?:\?\.)?\s*\(/g;
const sites = [...src.matchAll(HOST_REGISTER)].map((m) => ({ kind: m[1], offset: m.index, line: lineOf(m.index), after: src.slice(m.index, m.index + 400), dead: deadRegionAt(m.index) }));
const total = src.split('\n').length;
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const reachesEnd = (dead) => lineOf(dead.end) >= total - 2 && lineOf(dead.end) - lineOf(dead.start) > 40;
/** A never-run function is PROOF only when nothing could have called it: it swallowed the rest of the file, or its name
 *  is used nowhere outside its own body (bar `return name`: the host calls a returned function on unload, not on load).
 *  Otherwise something may call it under a condition this dry run could not satisfy (saved data, a host feature, an event). */
const provable = (dead) => {
  if (!dead.isFunction) return false;
  if (reachesEnd(dead)) return true;
  if (!dead.name) return false; // a callback: runs when its event fires
  const outside = src.slice(0, dead.start) + ' '.repeat(dead.end - dead.start) + src.slice(dead.end);
  return !outside.replace(new RegExp(`\\breturn\\s+${esc(dead.name)}\\b`, 'g'), '').match(new RegExp(`(?<![.\\w$])${esc(dead.name)}\\b`));
};
let explain = [];   // provably unreached
let maybe = [];     // unreached in this dry run only
let viewsVerdict = missingViews.size ? 'problem' : 'fine'; // how sure we are that the missing views are missing in the app too
if (run.pending && !loadError) {
  // Setup can register more views after the probe deadline, including via destructured methods.
  viewsVerdict = 'undecided';
} else if (!loadError && missingViews.size) {
  const viewSites = sites.filter((x) => x.kind === 'registerView');
  const named = viewSites.filter((x) => [...missingViews].some((id) => new RegExp(`\\bid\\s*:\\s*['"\`]${esc(id)}['"\`]`).test(x.after)));
  const relevant = named.length ? named : viewSites;
  explain = relevant.filter((x) => x.dead && provable(x.dead));
  maybe = explain.length ? [] : relevant.filter((x) => x.dead && !provable(x.dead));
  const list = [...missingViews].join(', ');
  say();
  if (bundleOnly) problem(`this plugin has no ${mainName}, so ${list} can never be registered.`);
  else if (!viewSites.length) problem(`${mainName} has no ctx.registerView(...) call at all, so ${list} can never exist.`);
  else if (explain.length) { /* explained below */ }
  else if (maybe.length) viewsVerdict = 'undecided';
  else if (!functions) { viewsVerdict = 'undecided'; undecided(`${list} was not registered in this dry run, and this runtime gave no coverage data, so which lines of ${mainName} ran is unknown. ${ASK_APP}`); }
  else if (named.length) problem(`${mainName} ran its ctx.registerView call at line ${named.map((x) => x.line).join(', ')}, but ${list} was not registered: check the id spelling${views.size ? ` (registered: ${[...views].join(', ')})` : ''}.`);
  else problem(`No ctx.registerView call in ${mainName} uses the id ${list}${views.size ? ` (registered: ${[...views].join(', ')})` : ''}. The Space and the view id must match exactly.`);
} else if (!loadError && !kinds.length && !bundleOnly) {
  // Nothing registered and no Space to hold it against: only a function nothing could have called is worth calling a
  // problem. Code behind a condition usually waits for a host feature this checker does not imitate.
  explain = sites.filter((x) => x.dead && provable(x.dead));
  const gated = sites.filter((x) => x.dead && !provable(x.dead));
  if (!explain.length && gated.length) say(`  · its registration code (line ${[...new Set(gated.map((x) => x.line))].slice(0, 5).join(', ')}) did not run in this dry run: it sits behind a condition, or in code that runs later; it may depend on a host feature or saved data this checker does not have.`);
  if (explain.length) say();
}
const regionsOf = (list) => {
  const regions = new Map();
  for (const x of list) {
    const key = `${x.dead.start}-${x.dead.end}`;
    if (!regions.has(key)) regions.set(key, { dead: x.dead, calls: [] });
    regions.get(key).calls.push(`${x.kind} (line ${x.line})`);
  }
  return [...regions.values()].map(({ dead, calls }) => {
    const from = lineOf(dead.start), to = lineOf(dead.end);
    return { dead, from, to,
      calls: `${calls.slice(0, 6).join(', ')}${calls.length > 6 ? ` … +${calls.length - 6} more` : ''} ${calls.length > 1 ? 'sit' : 'sits'}`,
      what: dead.isFunction ? `function ${dead.name || '(anonymous)'}` : 'a block',
      where: from === to ? `line ${from}` : `lines ${from}–${to}`,
      starts: JSON.stringify(src.slice(dead.start, dead.start + 70).split('\n')[0]) };
  });
};
if (explain.length) {
  say(`Why: registration code exists in ${mainName} but did NOT run while loading`);
  for (const r of regionsOf(explain)) {
    problem(`${r.calls} inside ${r.what}, ${r.where}, which never ran. It starts: ${r.starts}`);
    if (reachesEnd(r.dead)) {
      say('    That function runs to the last line of the file. It was almost certainly meant to end much earlier: look for a missing');
      say(`    closing brace where ${r.dead.name || 'it'} should end (shortly after line ${r.from}), and for a stray "}" at the very end of the file.`);
    } else {
      say('    The host only evaluates the file body; nothing calls that function during load. Registration has to happen at the top');
      say('    level of the file (or in a function the top level calls). A file wrapped as `function setup(ctx) { … }` is the usual case.');
    }
  }
}
if (maybe.length) {
  say(`Not decided: registration code exists in ${mainName} but did not run in this dry run`);
  for (const r of regionsOf(maybe)) {
    undecided(`${r.calls} inside ${r.what}, ${r.where}, which did not run here. It starts: ${r.starts}`);
    say(r.dead.isFunction
      ? '    Something else in the file refers to that function, so it may be called under a condition, or later from an event.'
      : '    A condition above it was false here, or an early return came first.');
  }
  say('    This checker has no saved plugin data or settings and only stands in for host APIs, so that condition can differ in');
  say(`    the app. ${ASK_APP}`);
}
if (!kinds.length && !explain.length && !maybe.length && !loadError && run.timers) say(`  · ${run.timers} timer(s) were scheduled during load; anything registered from a timer or an event is not counted here.`);

say();
say(slugs.length ? 'Bundled Spaces (the host shows a Space only if every view it names is registered once the plugin has loaded)' : 'Bundled Spaces: none (no spaces/<slug>/space.json)');
let hidden = 0;
for (const sp of spaces) {
  const need = sp.missing.length ? `needs ${sp.missing.join(', ')}, which ${bundleOnly ? 'nothing registers' : `${mainName} did not register ${viewsVerdict === 'undecided' ? 'in this dry run' : 'while loading'}`}` : '';
  if (sp.reasons.length || (need && viewsVerdict !== 'undecided')) { hidden += 1; problem(`${sp.label} will be HIDDEN: ${[...sp.reasons, need].filter(Boolean).join('; ')}`); }
  else if (need) undecided(`${sp.label} may be hidden: ${need}`);
  else ok(`${sp.label}: every view it needs from this plugin is registered`);
  for (const n of sp.notes) say(`    ${n}`);
}

// ── 5. what it means ───────────────────────────────────────────────────────────────────────────────────────────────
if (hidden && !loadError && explain.length) {
  say();
  say(`What this means: the Space is missing because of a bug in this plugin's own ${mainName}, not because the app or its plugin`);
  say('API changed. The host loads the file the same way: it runs without an error, so the host shows no "failed to load"');
  say('badge, but nothing calls the code that registers the view, in this checker or in any app version, so the view does');
  say('not exist and the host quietly skips every Space that needs it. Fix the structure pointed out above, then run this');
  say('check again until the views are listed. No reinstall or app downgrade will help.');
} else if (hidden && !loadError && missingViews.size && viewsVerdict === 'problem') {
  say();
  say(`What this means: ${mainName} loads without an error but the view the Space needs is not registered, so the host quietly skips`);
  say('the Space. That is decided by this plugin\'s own files (view id, registration code), not by the app version.');
}

// ── 6. style (only with --style): host classes and tokens against the published contract ──────────────────────────
// Report only: it never changes the exit code. Scans main.js and every .css file in the plugin folder.
// Capped at 300 notes and 3 locations per UI note unless --all: an author confirming a count is down to zero needs them all.
if (argv.includes('--style')) {
  const listAll = argv.includes('--all');
  // The restricted load probe needs no style scanner (and cannot read this sibling module).
  const { scanUi, scanMotion, formatUiNotes } = await import('./ui-reinvent.mjs');
  const contract = JSON.parse(readFileSync(new URL('./plugin-contract.json', import.meta.url), 'utf8'));
  const pub = new Set(Object.values(contract.tokens).flatMap(Object.keys));
  const fallbackOk = new Set(contract.fallbackAllowed || []);
  const files = bundleOnly ? [] : [[mainName, src]];
  const walk = (rel) => {
    for (const n of readdirSync(join(root, rel)).sort()) {
      if (n.startsWith('.') || n === 'node_modules') continue;
      const r = rel ? `${rel}/${n}` : n;
      let st; try { st = statSync(join(root, r)); } catch { continue; } // a dangling link: nothing to read
      if (st.isDirectory()) walk(r);
      else if (n.endsWith('.css')) files.push([r, readFileSync(join(root, r), 'utf8')]);
    }
  };
  walk('');
  const all = files.map(([, t]) => t).join('\n');
  // The plugin's own custom properties and classes are its business; only host names it relies on are checked.
  const ownTokens = new Set([...all.matchAll(/(?<![\w-])(--[\w-]+)['"`]?\s*:|setProperty\(\s*['"`](--[\w-]+)/g)].map((m) => m[1] || m[2]));
  const ownClass = (name) => new RegExp(`\\.${esc(name)}(?![\\w-])[^{};'"\`]*\\{`).test(all);
  const priv = new RegExp(`(?<![\\w$-])\\.?((?:${contract.privateClassPrefixes.map(esc).join('|')})[a-z][\\w-]*)`, 'g');
  const DECL = /(?<![\w-])(color|background(?:-color)?|border(?:-(?:top|right|bottom|left))?(?:-color)?|outline(?:-color)?|box-shadow|fill|stroke|border-radius|--[\w-]+)\s*:\s*([^;{}`'"]+)/g;
  const COLOR = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\(/i;
  /** The value with every var(…) (fallback included) cut out: what is left is written by hand. */
  const stripVars = (v) => {
    let outv = '';
    for (let i = 0; i < v.length; i++) {
      if (v.startsWith('var(', i)) { let depth = 0; for (; i < v.length; i++) { if (v[i] === '(') depth++; else if (v[i] === ')' && --depth === 0) break; } continue; }
      outv += v[i];
    }
    return outv;
  };
  const notes = [];
  const note = (at, msg) => notes.push(`${at}  ${msg}`);
  for (const [file, text] of files) text.split('\n').forEach((raw, i) => {
    // Comment lines, and lines marked as CSS for another document (an iframe page, an exported file: no host tokens there).
    if (/^\s*(\/\/|\/\*|\*\/|\*(?=\s|$)(?![^{]*\{))/.test(raw) || /forsion-style:\s*off/.test(raw)) return;
    const line = raw.replace(/\/\*.*?\*\//g, '');
    const at = `${file}:${i + 1}`;
    for (const m of line.matchAll(/var\(\s*(--[\w-]+)\s*(,)?/g)) {
      const [, t, fb] = m;
      if (contract.deprecated[t]) note(at, `${t} is deprecated: use ${contract.deprecated[t]}`);
      else if (pub.has(t)) {
        // A fallback stays useful only for apps older than the token, and only if this plugin still supports them.
        const since = contract.since[t];
        const older = since && (typeof manifest.minAppVersion !== 'string' || cmp(manifest.minAppVersion, since) < 0);
        if (fb && !fallbackOk.has(t) && !older) note(at, `var(${t}, …): every app this plugin supports defines ${t} and its value follows the theme, so drop the fallback`);
      }
      else if (!ownTokens.has(t)) {
        const near = [...pub].filter((p) => p.startsWith(`--${t.slice(2).split('-')[0]}-`));
        note(at, `${t} is not a public host token${near.length ? ` (meant ${near.slice(0, 4).join(' / ')}?)` : ''}; this plugin does not define it either`);
      }
    }
    for (const m of line.matchAll(priv)) if (!ownClass(m[1])) note(at, `.${m[1]} is a private host class: it can be renamed in any release`);
    for (const m of line.matchAll(DECL)) {
      const [, prop, raw] = m;
      const v = stripVars(raw);
      if (prop === 'box-shadow' && COLOR.test(v)) note(at, `box-shadow with a hard-coded color: use ctx.ui.mountSurface or --card-shadow-low / --card-shadow for content, host menus for overlays`);
      else if (COLOR.test(v)) note(at, `${prop}: hard-coded color ${(v.match(/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\([^)]*\)?/i) || [''])[0]}: use a color token (a wash: color-mix(in srgb, var(--danger) 14%, transparent))`);
      // calc(var(--radius-md) - 4px): an offset paired with a token (inner radius of a framed box) is not a hand-written radius
      else if (prop === 'border-radius' && /(?<![\w.])(?:[4-9]|[1-9]\d+)(?:\.\d+)?px\b/.test(/calc\(/.test(raw) ? v.replace(/[-+*/]\s*\d*\.?\d+px/g, ' ') : v)) note(at, `border-radius written by hand: use --radius-xs … --radius-pill`);
    }
  });
  say();
  say(`Style: host classes and tokens checked against plugin-contract.json (apiVersion ${contract.apiVersion}) in ${files.map(([f]) => f).join(', ') || 'no files'}. Report only: does not change the result.`);
  if (!notes.length) ok('nothing to report');
  const shown = listAll ? notes : notes.slice(0, 300);
  for (const n of shown) say(`  · ${n}`);
  if (notes.length > shown.length) say(`  … +${notes.length - shown.length} more (add --all to list every one)`);
  if (notes.length) say(`  ${notes.length} style note(s). Public classes and tokens: tools/plugin-contract.json in the forsion-plugin skill.`);
  const parts = scanUi(files, listAll ? Infinity : 20);
  say();
  say('UI parts: what this plugin draws itself although the host has a part for it. Report only: does not change the result.');
  if (!parts.length) ok('nothing to report');
  for (const n of formatUiNotes(parts, parts.length, listAll ? Infinity : 3)) say(`  ${n}`);
  if (parts.length) say(`  ${parts.length} UI note(s). How to use the parts: references/host-ui-mounts.md, section "Host parts", in the forsion-plugin skill.`);
  const still = scanMotion(files);
  say();
  say('Motion: whether the views this plugin draws show what just changed. Report only: does not change the result.');
  if (still) say(`  - ${still.what} (${still.at}) → ${still.use}`);
  else say('  no note. This only looks for any motion at all: whether every change moves is yours to check (references/motion.md, "Before handing over").');
}
await finish();
