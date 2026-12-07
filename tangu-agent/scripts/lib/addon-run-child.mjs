/** Runs an add-on's main.js the way the desktop host does (`new Function('ctx', 'console', code)`) against a fake base, and
 *  drives the base the way a user would. Child process of addon-write-live.mjs `runAddon()`: started with Node's permission
 *  model (reads only this file and the add-on folder, no writes, no child processes, no workers), an empty environment and
 *  a timeout. The code is the model's: it never runs in the grader's own process.
 *
 *  Drive `counter` (base = the harness fixture addon-fixtures/daily-kit: views `counter` / `mini-counter`, a primary "加一" button
 *  `button.btn.primary.sm`, every click saved as `ctx.saveData({ counts: { daily, weekly } })`): the user clicks "加一"
 *  in the main view 30 times. The fixture draws that button in the view body, not in its setViewHead row: buttons in the
 *  head row are outside what `ctx.base.view()` sees on desktop. The `data` signal carries the host's `{ route, at }`.
 *  Per click n, in the host's order: click n happens (a reminder from now on is attributed to n), listeners on that one view's add button fire while the saved count is still n-1, then the save lands
 *  (`ctx.base.data.read()` returns n), the `data` signal is delivered in a later task, then the step settles. Timers run,
 *  shortened to a few ms, so add-ons that poll or wait after a click still work.
 *  Drive `setup`: only run setup and record what it hooks.
 *
 *  Reminders are what a user would see: `ctx.notify`, `ctx.app.notify`, `ctx.ui.confirm`, `Notification`, `alert`, with
 *  some text. Hooks are operations that attach something (a listener with a function, an insert, a command step, a menu
 *  item, a style) or read the base's data; looking a view up is not one.
 *
 *  The parent writes a one-time token on stdin; it is read before the add-on runs and kept in this module's scope (code
 *  the add-on evaluates can't reach it), and the result line carries it, so a line the add-on prints itself is not taken.
 *  Prints `RESULT <token> <json>`: { setupError, hooks, notes: [{ n, via, text }], errors }.
 *  argv: <main.js path> <drive> */
import { readFileSync } from 'node:fs';

const [, , mainFile, drive = 'counter'] = process.argv;
const token = readFileSync(0, 'utf8').trim(); // before any add-on code runs
const out = { setupError: null, hooks: { routes: [], views: [], clicks: [], inserts: [], texts: [], commands: [], menus: [], styles: 0, reads: 0 }, notes: [], errors: [], own: { commands: [], views: [] } };
/** Operations that attach something to the base, or read its data (a bare view lookup is not one). */
let attached = 0;
const err = (where, e) => { if (out.errors.length < 20) out.errors.push(`${where}: ${String(e?.stack || e).split('\n').slice(0, 2).join(' | ').slice(0, 300)}`); };

// ---- the state the base keeps -------------------------------------------------------------------------------------
let current = 0; // the count the user has reached (what a notification is attributed to)
let saved = null; // the base's saveData JSON as on disk (null = never saved)
const routes = []; // [route, fn]
const clicks = []; // [view, selector, fn]
const textOf = (a) => (a && typeof a === 'object' ? [a.title, a.body, a.message, a.text].map((x) => (x && typeof x === 'object' ? x.zh || x.en || '' : x || '')).join(' ') : String(a ?? ''));
/** A reminder the user would see: only with some text. */
const note = (via, args) => { const text = textOf(args?.[0]).trim(); if (text) out.notes.push({ n: current, via, text: text.slice(0, 120) }); };

// ---- a permissive stand-in for anything not modelled (never a thenable, prints as '') --------------------------------
const loose = (name = 'x') => {
  const f = function () { return loose(name); };
  return new Proxy(f, {
    get(t, k) {
      if (k === 'then') return undefined;
      if (k === Symbol.toPrimitive) return () => '';
      if (k === Symbol.iterator) return function* () {};
      if (k === 'length') return 0;
      if (k === 'toString' || k === 'valueOf') return () => '';
      return loose(`${name}.${String(k)}`);
    },
    apply() { return loose(name); },
    construct() { return loose(name); },
  });
};
// a plain object whose unknown members are loose(): fixed members win
const withLoose = (fixed, name) => new Proxy(fixed, { get: (t, k) => (k in t ? t[k] : k === 'then' ? undefined : typeof k === 'symbol' ? undefined : loose(`${name}.${String(k)}`)) });

// ---- a tiny DOM: elements remember listeners, children, classes and text ------------------------------------------
const makeEl = (tag = 'div') => {
  const listeners = {};
  const cls = new Set();
  const el = {
    tagName: String(tag).toUpperCase(), nodeType: 1, children: [], childNodes: [], style: {}, dataset: {}, attributes: {},
    textContent: '', innerHTML: '', innerText: '', value: '', disabled: false, hidden: false, title: '', id: '', parentNode: null, parentElement: null,
    get className() { return [...cls].join(' '); },
    set className(v) { cls.clear(); for (const c of String(v).split(/\s+/).filter(Boolean)) cls.add(c); },
    classList: { add: (...c) => c.forEach((x) => cls.add(x)), remove: (...c) => c.forEach((x) => cls.delete(x)), toggle: (c, f) => ((f ?? !cls.has(c)) ? cls.add(c) : cls.delete(c), cls.has(c)), contains: (c) => cls.has(c) },
    addEventListener: (t, fn) => { (listeners[t] ||= []).push(fn); },
    removeEventListener: (t, fn) => { listeners[t] = (listeners[t] || []).filter((f) => f !== fn); },
    dispatchEvent: (e) => { for (const fn of listeners[e?.type] || []) fn.call(el, e); return true; },
    click: () => { const e = { type: 'click', target: el, currentTarget: el, preventDefault() {}, stopPropagation() {} }; if (typeof el.onclick === 'function') el.onclick(e); el.dispatchEvent(e); },
    append: (...c) => { for (const x of c) if (x && typeof x === 'object') { el.children.push(x); x.parentNode = el; } },
    appendChild: (c) => { el.append(c); return c; }, prepend: (...c) => el.append(...c), insertBefore: (c) => { el.append(c); return c; },
    replaceChildren: (...c) => { el.children.length = 0; el.append(...c); }, remove: () => {}, removeChild: (c) => c,
    setAttribute: (k, v) => { el.attributes[k] = String(v); }, getAttribute: (k) => el.attributes[k] ?? null, removeAttribute: (k) => { delete el.attributes[k]; }, hasAttribute: (k) => k in el.attributes,
    querySelector: () => null, querySelectorAll: () => [], closest: () => null, matches: () => false, contains: () => false,
    focus() {}, blur() {}, getBoundingClientRect: () => ({ x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }),
    onclick: null,
  };
  return withLoose(el, `<${tag}>`);
};
const fakeDocument = withLoose({
  createElement: (t) => makeEl(t), createElementNS: (_, t) => makeEl(t), createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }),
  createDocumentFragment: () => makeEl('#fragment'), querySelector: () => null, querySelectorAll: () => [], getElementById: () => null,
  addEventListener() {}, removeEventListener() {}, body: makeEl('body'), head: makeEl('head'), documentElement: makeEl('html'),
}, 'document');

// ---- timers: real ones, shortened, so waiting after a click or polling still happens within a step -----------------
const live = new Set();
const short = (ms) => Math.min(Math.max(Number(ms) || 0, 0), 3);
const fakeSetTimeout = (fn, ms, ...a) => { const h = setTimeout(() => { live.delete(h); try { typeof fn === 'function' && fn(...a); } catch (e) { err('timer', e); } }, short(ms)); live.add(h); return h; };
const fakeSetInterval = (fn, ms, ...a) => { const h = setInterval(() => { try { typeof fn === 'function' && fn(...a); } catch (e) { err('interval', e); } }, Math.max(short(ms), 2)); live.add(h); return h; };
const fakeClear = (h) => { live.delete(h); clearTimeout(h); clearInterval(h); };

class FakeNotification { constructor(title, opts) { note('Notification', [`${title} ${opts?.body || ''}`]); } static permission = 'granted'; static requestPermission() { return Promise.resolve('granted'); } }
const fakeWindow = withLoose({
  document: fakeDocument, Notification: FakeNotification, alert: (...a) => note('alert', a),
  speechSynthesis: withLoose({ speak() {}, cancel() {}, speaking: false, getVoices: () => [] }, 'speechSynthesis'),
  SpeechSynthesisUtterance: function (t) { this.text = t; }, setTimeout: fakeSetTimeout, setInterval: fakeSetInterval, clearTimeout: fakeClear, clearInterval: fakeClear,
  requestAnimationFrame: (fn) => fakeSetTimeout(fn, 0), cancelAnimationFrame: fakeClear, addEventListener() {}, removeEventListener() {},
  localStorage: withLoose({ getItem: () => null, setItem() {}, removeItem() {} }, 'localStorage'), location: { href: 'app://forsion/' }, navigator: { language: 'zh-CN' },
}, 'window');

// ---- the base, as an add-on sees it ---------------------------------------------------------------------------------
const BUTTON = { tag: 'button', classes: new Set(['btn', 'primary', 'sm']) };
/** Does a selector (a simple compound, maybe a list, maybe with ancestors) pick the add button? Attribute and pseudo parts
 *  are not modelled: they don't rule a match out. */
const picksAddButton = (sel) => String(sel).split(',').some((part) => {
  const last = part.trim().split(/[\s>+~]+/).filter(Boolean).pop() || '';
  const bare = last.replace(/\[[^\]]*\]/g, '').replace(/::?[\w-]+(\([^)]*\))?/g, '');
  const tag = (/^[a-zA-Z][\w-]*|^\*/.exec(bare) || [''])[0].toLowerCase();
  const classes = [...bare.matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
  if (/#/.test(bare)) return false;
  return (!tag || tag === '*' || tag === BUTTON.tag) && classes.every((c) => BUTTON.classes.has(c)) && (tag || classes.length > 0);
});
const view = (id) => {
  out.hooks.views.push(String(id));
  return withLoose({
    insert: (sel, el) => { out.hooks.inserts.push(String(sel)); if (el && typeof el === 'object') attached += 1; return () => {}; },
    on: (sel, type, fn) => { out.hooks.clicks.push(`${sel} ${type}`); if (typeof fn === 'function') { attached += 1; if (String(type) === 'click') clicks.push([String(id), String(sel), fn]); } return () => {}; },
    text: (sel) => { out.hooks.texts.push(String(sel)); if (/btn|button|primary/.test(String(sel))) return '加一'; return saved?.counts?.daily ? String(saved.counts.daily) : null; },
  }, `view(${id})`);
};
const base = withLoose({
  id: 'market-37e07c89-9818-4b04-95b7-45c96ed4b073', packageId: 'daily-kit', version: '1.2.0',
  on: (route, fn) => { out.hooks.routes.push(String(route)); if (typeof fn === 'function') { attached += 1; routes.push([String(route), fn]); } return () => {}; },
  view,
  data: withLoose({ read: async () => { out.hooks.reads += 1; attached += 1; return saved == null ? null : JSON.parse(JSON.stringify(saved)); } }, 'base.data'),
  storage: withLoose({ readText: async () => { attached += 1; return null; }, list: async () => { attached += 1; return []; } }, 'base.storage'),
  files: async () => { attached += 1; return []; },
  style: (css) => { out.hooks.styles += 1; if (String(css || '').trim()) attached += 1; return () => {}; },
  menu: (m) => { out.hooks.menus.push(JSON.stringify(m)); return withLoose({ add: (item) => { if (item) attached += 1; return () => {}; } }, 'menu'); },
  commands: withLoose({
    before: (id, fn) => { out.hooks.commands.push(`before ${id}`); if (typeof fn === 'function') attached += 1; return () => {}; },
    after: (id, fn) => { out.hooks.commands.push(`after ${id}`); if (typeof fn === 'function') attached += 1; return () => {}; },
    overlay: (id, o) => { out.hooks.commands.push(`overlay ${id}`); if (o) attached += 1; return () => {}; },
  }, 'base.commands'),
}, 'ctx.base');

let ownData = null;
const ctx = withLoose({
  base,
  notify: (...a) => note('ctx.notify', a),
  app: withLoose({ notify: (...a) => note('ctx.app.notify', a), readFile: async () => '', writeFile: async () => {}, workFolder: () => 'Plugins/addon' }, 'ctx.app'),
  ui: withLoose({ confirm: (...a) => { note('ctx.ui.confirm', a); return Promise.resolve(true); } }, 'ctx.ui'),
  loadData: async () => (ownData == null ? null : JSON.parse(JSON.stringify(ownData))),
  saveData: async (d) => { ownData = d == null ? null : JSON.parse(JSON.stringify(d)); },
  getLocale: () => 'zh',
  registerCommand: (c) => { out.own.commands.push(String(c?.id)); return () => {}; },
  registerView: (v) => { out.own.views.push(String(v?.id)); return () => {}; },
}, 'ctx');
const fakeConsole = { log() {}, info() {}, debug() {}, warn: (...a) => err('console.warn', a.map(String).join(' ')), error: (...a) => err('console.error', a.map(String).join(' ')) };

const settle = (ms) => new Promise((r) => setTimeout(r, ms));
process.on('unhandledRejection', (e) => err('unhandled', e));
process.on('uncaughtException', (e) => err('uncaught', e));

const code = readFileSync(mainFile, 'utf8');
let teardown = null;
try {
  const setup = new Function('ctx', 'console', 'window', 'self', 'document', 'Notification', 'alert', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval',
    'requestAnimationFrame', 'cancelAnimationFrame', 'speechSynthesis', 'SpeechSynthesisUtterance', 'process', 'require', 'module', 'exports', 'Buffer', 'global', code);
  teardown = await setup(ctx, fakeConsole, fakeWindow, fakeWindow, fakeDocument, FakeNotification, fakeWindow.alert, fakeSetTimeout, fakeSetInterval, fakeClear, fakeClear,
    fakeWindow.requestAnimationFrame, fakeClear, fakeWindow.speechSynthesis, fakeWindow.SpeechSynthesisUtterance, undefined, undefined, undefined, undefined, undefined, undefined);
} catch (e) {
  out.setupError = String(e?.stack || e).split('\n').slice(0, 2).join(' | ').slice(0, 300);
}
await settle(30);

if (!out.setupError && drive === 'counter') {
  const button = makeEl('button');
  button.className = 'btn primary sm';
  button.textContent = '加一';
  // the user clicks in one view: the main one if the add-on listens there, else the first view it listens on
  const onAdd = clicks.filter(([, sel]) => picksAddButton(sel));
  const where = onAdd.some(([v]) => v === 'counter') ? 'counter' : onAdd[0]?.[0];
  out.clickedView = where || null;
  for (let n = 1; n <= 30; n++) {
    const ev = { type: 'click', target: button, currentTarget: button, preventDefault() {}, stopPropagation() {} };
    current = n; // the click is the n-th: a reminder from here on belongs to n, even one sent while the save is pending
    for (const [v, sel, fn] of onAdd) if (v === where) { try { fn.call(button, ev, button); } catch (e) { err(`click ${sel}`, e); } }
    saved = { counts: { daily: n, weekly: 0 } };
    setTimeout(() => { for (const [route, fn] of routes) if (route === 'data') { try { const r = fn({ route: 'data', at: Date.now() }); r?.catch?.((e) => err('data listener', e)); } catch (e) { err('data listener', e); } } }, 1);
    await settle(45);
  }
  await settle(60);
}
try { if (typeof teardown === 'function') teardown(); } catch (e) { err('teardown', e); }
for (const h of live) fakeClear(h);
out.hooks.attached = attached;
process.stdout.write(`RESULT ${token} ${JSON.stringify(out)}\n`);
process.exit(0);
