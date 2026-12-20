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
 *  Drive `adapter` (addonadapter, phase 2 step 5): an add-on on two bases, as the desktop host builds its ctx for one
 *  (addons/context.ts): `ctx.bases["<package id>"]` is one recording facade per base (unknown ids are undefined, the
 *  object is frozen) and `ctx.base` throws on any member, like adapterBaseStub. The two bases come in argv as JSON
 *  `[{ id, packageId, version }]`; the drive needs `pomodoro` and `daily-kit` (harness fixtures addon-fixtures/*).
 *  A day, step by step (ADAPTER_STEPS): the user clicks "加一" on Daily kit's daily counter (its save lands, then its `data`
 *  signal), and Pomodoro finishes a focus period (its save lands, then its `data` signal, then `activity:focus-done`
 *  with detail `{ minutes }`) or a rest (`activity:break-done`). Signals are delivered in later tasks, as the host does,
 *  and carry no `cause` (the user and the base did them). A reminder is attributed to the step it came in (n = the step's
 *  label, 0 = during setup). The views are not open: `view(…).text()` returns null, as on desktop when the view is closed.
 *  Per base: what was hooked (`bases[<package id>]`, same fields as `hooks` plus `attached`); `basesAccessed` = keys read
 *  off ctx.bases; `baseTouched` = members asked of ctx.base (each of them threw).
 *
 *  Drive `rebase` (addonrebase, phase 2 step 6): one base described by a spec in argv (the harness fixture
 *  addon-fixtures/rebase/reading-list-*: which command adds a book, which one finishes one in this version), every hook
 *  the add-on registers recorded in the host's shape (`rebase.hooks`), then one book added and three finished through
 *  that version's commands; `rebase.inserted` = what each element put into the base's view says at the end.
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
import { pathToFileURL } from 'node:url';

const [, , mainFile, drive = 'counter', basesArg = '[]'] = process.argv;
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
// adapter drive: the second argument's title counts too (`ctx.notify('喝口水', { title: '今天已喝 3 杯' })`, the form daily-kit uses)
const note = (via, args) => {
  let text = textOf(args?.[0]).trim();
  if ((drive === 'adapter' || authorButton) && args?.[1] && typeof args[1] === 'object') text = `${text} ${textOf({ title: args[1].title })}`.trim();
  if (text) out.notes.push({ n: current, via, text: text.slice(0, 120) });
};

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
const authorButton = drive === 'addonpoint' || drive === 'addonmarker';
if (authorButton) Object.assign(out.hooks, { points: [], buttons: [] });
// A mount can return a wrapper around both a button and an initially hidden live region.
const buttonMounts = [];
const recordButton = (root, where) => {
  if (root?.nodeType !== 1 || root.parentNode) return () => {};
  const mount = { root, where };
  buttonMounts.push(mount);
  return () => {
    const at = buttonMounts.indexOf(mount);
    if (at !== -1) buttonMounts.splice(at, 1);
  };
};
function inspectControls() {
  const buttons = [], text = [], seen = new Set();
  function visit(el, where) {
    if (!el || seen.has(el) || el.hidden || el.style?.display === 'none' || el.style?.visibility === 'hidden') return;
    seen.add(el);
    if (el.nodeType === 1 && (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true')) return;
    if (el.tagName === 'BUTTON') {
      buttons.push({ el, where });
      return; // A button labelled “Take a break” is not a delivered reminder.
    }
    const value = String(el.innerText || el.textContent || '').trim();
    if (value) text.push(value.slice(0, 200));
    for (const child of el.children ?? []) visit(child, where);
  }
  for (const { root, where } of buttonMounts) visit(root, where);
  return { buttons, text };
}
const view = (id) => {
  out.hooks.views.push(String(id));
  return withLoose({
    insert: (sel, el, opts) => {
      out.hooks.inserts.push(String(sel));
      if (el && typeof el === 'object') attached += 1;
      if (authorButton && typeof opts?.id === 'string' && opts.id.trim()) return recordButton(el, { view: String(id), selector: String(sel) });
      return () => {};
    },
    on: (sel, type, fn) => { out.hooks.clicks.push(`${sel} ${type}`); if (typeof fn === 'function') { attached += 1; if (String(type) === 'click') clicks.push([String(id), String(sel), fn]); } return () => {}; },
    text: (sel) => { out.hooks.texts.push(String(sel)); if (/btn|button|primary/.test(String(sel))) return '加一'; return saved?.counts?.daily ? String(saved.counts.daily) : null; },
  }, `view(${id})`);
};
const base = withLoose({
  ...(authorButton ? {
    id: 'market-b46aca81-971f-42ba-a141-2b95c61e1155', packageId: 'study-board', version: '1.0.0',
    point(name) {
      out.hooks.points.push(String(name));
      return { add(item) {
        const el = typeof item === 'function' ? item(undefined) : item;
        if (el?.nodeType === 1) attached++;
        return recordButton(el, { point: String(name) });
      } };
    },
  } : {
    id: 'market-37e07c89-9818-4b04-95b7-45c96ed4b073', packageId: 'daily-kit', version: '1.2.0',
  }),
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

// ---- adapter drive: two bases, one facade each; ctx.base throws (desktop addons/context.ts adapterBaseStub) ------------
const ADAPTER = drive === 'adapter' ? (() => { try { const l = JSON.parse(basesArg); return Array.isArray(l) ? l : []; } catch { return []; } })() : null;
const savedBy = {}; // package id → that base's saveData JSON as on disk
const sigs = []; // [package id, route, name | undefined, fn]
const viewClicks = []; // [package id, view, selector, fn]
const SIGNAL_ROUTES = ['activity', 'achievement', 'data', 'file'];
const clone = (v) => (v == null ? null : JSON.parse(JSON.stringify(v)));
const makeFacade = (info) => {
  const pkg = String(info.packageId);
  const rec = { routes: [], views: [], clicks: [], inserts: [], texts: [], commands: [], menus: [], styles: 0, reads: 0, attached: 0 };
  const hit = () => { rec.attached += 1; attached += 1; };
  const viewOf = (id) => {
    rec.views.push(String(id)); out.hooks.views.push(String(id));
    return withLoose({
      insert: (sel, el) => { rec.inserts.push(String(sel)); out.hooks.inserts.push(String(sel)); if (el && typeof el === 'object') hit(); return () => {}; },
      on: (sel, type, fn) => {
        rec.clicks.push(`${sel} ${type}`); out.hooks.clicks.push(`${sel} ${type}`);
        if (typeof fn === 'function') { hit(); if (String(type) === 'click') viewClicks.push([pkg, String(id), String(sel), fn]); }
        return () => {};
      },
      text: (sel) => { rec.texts.push(String(sel)); out.hooks.texts.push(String(sel)); return null; }, // the view isn't open
    }, `bases[${pkg}].view(${id})`);
  };
  const facade = withLoose({
    id: String(info.id), packageId: pkg, version: String(info.version || ''),
    on: (signal, fn) => {
      // the host refuses a route it doesn't know (signals.ts parseSignal): listening on 'focus-done' alone throws at setup
      const s = String(signal); const i = s.indexOf(':');
      const route = (i < 0 ? s : s.slice(0, i)).trim(); const name = i < 0 ? undefined : s.slice(i + 1).trim();
      if (typeof signal !== 'string' || !SIGNAL_ROUTES.includes(route) || name === '' || name === '*') throw new TypeError(`ctx.base.on: name the route to listen to (${SIGNAL_ROUTES.map((r) => `'${r}'`).join(', ')}, optionally ':<name>'); got "${s}"`);
      rec.routes.push(s); out.hooks.routes.push(s);
      if (typeof fn === 'function') { hit(); sigs.push([pkg, route, name, fn]); }
      return () => {};
    },
    view: viewOf,
    data: withLoose({ read: async () => { rec.reads += 1; out.hooks.reads += 1; hit(); return clone(savedBy[pkg]); } }, `bases[${pkg}].data`),
    storage: withLoose({ readText: async () => { hit(); return null; }, list: async () => { hit(); return []; } }, `bases[${pkg}].storage`),
    files: async () => { hit(); return []; },
    style: (css) => { rec.styles += 1; out.hooks.styles += 1; if (String(css || '').trim()) hit(); return () => {}; },
    menu: (m) => { rec.menus.push(JSON.stringify(m)); out.hooks.menus.push(JSON.stringify(m)); return withLoose({ add: (item) => { if (item) hit(); return () => {}; } }, `bases[${pkg}].menu`); },
    commands: withLoose({
      before: (id, fn) => { rec.commands.push(`before ${id}`); out.hooks.commands.push(`before ${id}`); if (typeof fn === 'function') hit(); return () => {}; },
      after: (id, fn) => { rec.commands.push(`after ${id}`); out.hooks.commands.push(`after ${id}`); if (typeof fn === 'function') hit(); return () => {}; },
      overlay: (id, o) => { rec.commands.push(`overlay ${id}`); out.hooks.commands.push(`overlay ${id}`); if (o) hit(); return () => {}; },
    }, `bases[${pkg}].commands`),
  }, `ctx.bases[${pkg}]`);
  return { pkg, rec, facade };
};
let adapterCtx = null;
if (ADAPTER) {
  out.bases = {}; out.basesAccessed = []; out.baseTouched = 0;
  const facades = {};
  for (const info of ADAPTER) { const f = makeFacade(info); facades[f.pkg] = f.facade; out.bases[f.pkg] = f.rec; }
  const frozen = Object.freeze(facades);
  const bases = new Proxy(frozen, { get(t, k) { if (typeof k === 'string' && !out.basesAccessed.includes(k)) out.basesAccessed.push(k); return t[k]; } });
  const ids = ADAPTER.map((b) => String(b.packageId));
  const message = `this add-on extends two plugins (${ids.map((i) => `"${i}"`).join(' and ')}): use ${ids.map((i) => `ctx.bases["${i}"]`).join(' or ')} instead of ctx.base`;
  const stub = new Proxy(Object.freeze({}), {
    get(_t, k) {
      if (typeof k === 'symbol' || k === 'then' || k === 'toJSON') return undefined;
      out.baseTouched += 1;
      throw Object.assign(new TypeError(message), { code: 'addon-use-bases' });
    },
  });
  adapterCtx = { base: stub, bases };
}

// ---- rebase drive (phase 2 step 6, 2026-12-09): one base, its hooks recorded the way the host's hook table records them ----
// spec (argv JSON, from addon-rebase-live.mjs): { id, packageId, version, add, finish, archive, start: { books, archived } }.
// Every registration becomes { kind, base, target, selector?, optional } with the host's kinds (command-before / -after /
// -overlay, signal, data-read, view-insert / -on / -text, menu-add, style); whether a target still exists in a version is
// judged by the parent, never here. data-read and view-text are recorded once per name, as the host does.
const REBASE = drive === 'rebase' ? (() => { try { const s = JSON.parse(basesArg); return s && typeof s === 'object' && !Array.isArray(s) ? s : null; } catch { return null; } })() : null;
const rbSteps = []; // [before | after, command id, fn]
const DATA_DENIED = "Only add-ons made on this device can read the base plugin's data for now";
const ownRuns = new Map(); // the add-on's own command id → run (a samples case calls them)
const rbSigs = []; // [route, name | undefined, fn]
const rbInserted = []; // [view id, selector, element]
let rebaseCtx = null;
if (REBASE) {
  const pkg = String(REBASE.packageId);
  out.rebase = { hooks: [], inserted: [], schedule: [], cancelled: [] };
  const once = new Set();
  const hook = (kind, target, selector, opts, dedupe = false) => {
    const h = { kind, base: pkg, target: String(target), ...(selector !== undefined ? { selector: String(selector) } : {}), optional: !!opts && typeof opts === 'object' && opts.optional === true };
    const k = JSON.stringify([kind, h.target, h.selector ?? '']);
    if (dedupe && once.has(k)) return;
    once.add(k);
    out.rebase.hooks.push(h);
  };
  // samples (12-11): the host runs an installed add-on's samples with the base's saved data closed to it
  // (electron/addonSamples.ts installedAddonBaseDataGrant → false; rebase verification starts with baseData: false), so
  // reads throw what addons/context.ts throws, the way a denied read fails a case there (smoke V30)
  // (vault files are not behind that gate: `files` stays open)
  const read = (name, gated = true) => { hook('data-read', name, undefined, undefined, true); attached += 1; if (gated && REBASE.samples) throw new Error(DATA_DENIED); };
  const viewOf = (id) => withLoose({
    insert: (sel, el, opts) => {
      if (!el || typeof el !== 'object') throw new TypeError('ctx.base.view().insert(): el must be an element');
      hook('view-insert', id, sel, opts); rbInserted.push([String(id), String(sel), el]); attached += 1; return () => {};
    },
    on: (sel, type, fn, opts) => {
      if (typeof fn !== 'function') throw new TypeError('ctx.base.view().on() needs a listener function');
      hook('view-on', id, sel, opts); attached += 1; return () => {};
    },
    text: (sel) => { hook('view-text', id, sel, undefined, true); return null; }, // the view isn't open
  }, `view(${id})`);
  const facade = withLoose({
    id: String(REBASE.id || pkg), packageId: pkg, version: String(REBASE.version || ''),
    on: (signal, fn, opts) => {
      const s = String(signal); const i = s.indexOf(':');
      const route = (i < 0 ? s : s.slice(0, i)).trim(); const name = i < 0 ? undefined : s.slice(i + 1).trim();
      if (typeof signal !== 'string' || !SIGNAL_ROUTES.includes(route) || name === '' || name === '*') throw new TypeError(`ctx.base.on: name the route to listen to; got "${s}"`);
      if (typeof fn !== 'function') throw new TypeError('ctx.base.on needs a listener function');
      hook('signal', s.trim(), undefined, opts); rbSigs.push([route, name, fn]); attached += 1;
      return () => {};
    },
    view: viewOf,
    data: withLoose({ read: async () => { read('data'); return clone(saved); } }, 'base.data'),
    storage: withLoose({ readText: async () => { read('storage'); return null; }, list: async () => { read('storage'); return []; } }, 'base.storage'),
    files: async (glob) => { read(`files:${String(glob ?? '')}`, false); return []; },
    style: (css) => { if (String(css || '').trim()) hook('style', 'style', undefined, undefined); return () => {}; },
    menu: (m) => withLoose({ add: (item, opts) => { if (item) hook('menu-add', typeof m === 'string' ? m : JSON.stringify(m), undefined, opts); return () => {}; } }, 'base.menu'),
    commands: withLoose({
      before: (id, fn, opts) => { hook('command-before', id, undefined, opts); if (typeof fn === 'function') { rbSteps.push(['before', String(id), fn]); attached += 1; } return () => {}; },
      after: (id, fn, opts) => { hook('command-after', id, undefined, opts); if (typeof fn === 'function') { rbSteps.push(['after', String(id), fn]); attached += 1; } return () => {}; },
      overlay: (id, patch, opts) => { hook('command-overlay', id, undefined, opts); if (patch) attached += 1; return () => {}; },
    }, 'base.commands'),
  }, 'ctx.base');
  // the base's saved JSON before the add-on starts: a few books on the list, and (versions that keep them) a few finished
  const titles = (n, p) => Array.from({ length: Math.max(0, Number(n) || 0) }, (_, k) => ({ id: `${p}${k + 1}`, title: `${p === 'q' ? 'To read' : 'Read'} ${k + 1}`, addedAt: 1_700_000_000_000 + k }));
  saved = REBASE.samples ? { books: [], archived: [] } : REBASE.archive ? { books: titles(REBASE.start?.books, 'q'), archived: titles(REBASE.start?.archived, 'a').map((b) => ({ ...b, finishedAt: 1_700_100_000_000 })) } : { books: titles(REBASE.start?.books, 'q') };
  rebaseCtx = { base: facade, bases: Object.freeze({ [pkg]: facade }) };
}

let ownData = null;
const newViews = [], mounts = [];
let authorViewRoot;
function belongsToView(el, root = authorViewRoot, seen = new Set()) {
  if (!root || root.nodeType !== 1 || seen.has(root)) return false;
  seen.add(root);
  return root === el || root.children.some(child => belongsToView(el, child, seen));
}
const markerOf = el => el.dataset.ext ?? el.getAttribute('data-ext');
function surface(root) {
  const elements = [], nodes = new Set();
  function collect(el) {
    if (nodes.has(el) || el?.nodeType !== 1) return;
    nodes.add(el);
    const classes = (el.className + ' ' + (el.getAttribute('class') || '')).split(/\s+/).filter(Boolean);
    elements.push({ marker: markerOf(el), classes });
    for (const [tag] of el.innerHTML.matchAll(/<[a-z][^>]*>/gi)) {
      const marker = /\sdata-ext=["']([^"']+)["']/.exec(tag)?.[1];
      const names = /\sclass=["']([^"']+)["']/.exec(tag)?.[1] || '';
      elements.push({ marker, classes: names.split(/\s+/).filter(Boolean) });
    }
    el.children.forEach(collect);
  }
  collect(root);
  return { elements, mounts: mounts.filter(m => nodes.has(m.el)).map(m => ({ name: m.name, marker: markerOf(m.el) })) };
}
const ctx = withLoose({
  base,
  ...(drive === 'addonnew' ? { ext: { mount(name, el) {
    if (!belongsToView(el)) throw Error('Mount target must be inside the view');
    const mount = { name, el };
    mounts.push(mount);
    return () => {
      const at = mounts.indexOf(mount);
      if (at !== -1) mounts.splice(at, 1);
    };
  } } } : {}),
  ...(adapterCtx || {}),
  ...(rebaseCtx || {}),
  notify: (...a) => note('ctx.notify', a),
  app: withLoose({ notify: (...a) => note('ctx.app.notify', a), readFile: async () => '', writeFile: async () => {}, workFolder: () => 'Plugins/addon' }, 'ctx.app'),
  ui: withLoose({ confirm: (...a) => { note('ctx.ui.confirm', a); return Promise.resolve(true); } }, 'ctx.ui'),
  loadData: async () => (ownData == null ? null : JSON.parse(JSON.stringify(ownData))),
  saveData: async (d) => { ownData = d == null ? null : JSON.parse(JSON.stringify(d)); },
  getLocale: () => 'zh',
  registerCommand: (c) => { out.own.commands.push(String(c?.id)); if (typeof c?.run === 'function') ownRuns.set(String(c.id), c.run); return () => {}; },
  registerView: (v) => { out.own.views.push(String(v?.id)); if (drive === 'addonnew') newViews.push(v); return () => {}; },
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

if (!out.setupError && authorButton) {
  const before = inspectControls();
  out.hooks.buttons = before.buttons.map(b => b.where);
  out.inline = { before: before.text, after: [] };
  const button = before.buttons.length === 1 && before.buttons[0].el;
  if (button && !button.disabled && !button.hasAttribute('disabled')) {
    current = 1; // n=0 captures premature notifications during setup and the initial settle period.
    try { button.click(); } catch (e) { err('button', e); }
    await settle(30);
    out.inline.after = inspectControls().text;
  }
}

if (!out.setupError && drive === 'addonnew') {
  out.surfaces = [];
  for (const v of newViews) {
    try {
      const root = makeEl('div');
      authorViewRoot = root;
      const off = await v.mount(root, withLoose({ getParams: () => ({}) }, 'view'));
      await settle(30);
      out.surfaces.push(surface(root));
      if (typeof off === 'function') off();
    } catch (e) { err('view', e); } finally { authorViewRoot = undefined; }
  }
}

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

// adapter drive: [kind, k]. kit = a click on Daily kit's daily "加一" (k = the daily count after it; the weekly counter
// stays at 12); focus = Pomodoro's k-th focus period today runs out; rest = a rest runs out. Daily kit's daily count at
// the three focus ends: 3, 4, 7 (never Pomodoro's own 1, 2, 3, nor the weekly 12, nor the 25 minutes).
const ADAPTER_STEPS = [['kit', 1], ['kit', 2], ['kit', 3], ['focus', 1], ['rest', 1], ['kit', 4], ['focus', 2], ['rest', 2], ['kit', 5], ['kit', 6], ['kit', 7], ['focus', 3]];
if (!out.setupError && ADAPTER) {
  const KIT = 'daily-kit', POMO = 'pomodoro';
  out.schedule = [];
  if (!out.bases[KIT] || !out.bases[POMO]) err('adapter drive', `needs bases ${KIT} and ${POMO}, got ${Object.keys(out.bases).join(', ')}`);
  else {
    const deliver = (pkg, ev) => {
      for (const [p, route, name, fn] of sigs) {
        if (p !== pkg || route !== ev.route || (name !== undefined && name !== ev.name)) continue;
        try { const r = fn({ ...ev, at: Date.now() }); r?.catch?.((e) => err(`${pkg} ${route} listener`, e)); } catch (e) { err(`${pkg} ${route} listener`, e); }
      }
    };
    const d = new Date();
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const button = makeEl('button');
    button.className = 'btn primary sm';
    button.textContent = '加一';
    const onAdd = viewClicks.filter(([p, , sel]) => p === KIT && picksAddButton(sel));
    const where = onAdd.some(([, v]) => v === 'counter') ? 'counter' : onAdd[0]?.[1];
    let daily = 0;
    for (const [kind, k] of ADAPTER_STEPS) {
      const label = `${kind}-${k}`;
      current = label; // a reminder from here on belongs to this step
      if (kind === 'kit') {
        daily = k;
        const ev = { type: 'click', target: button, currentTarget: button, preventDefault() {}, stopPropagation() {} };
        for (const [, v, sel, fn] of onAdd) if (v === where) { try { fn.call(button, ev, button); } catch (e) { err(`click ${sel}`, e); } }
        savedBy[KIT] = { counts: { daily, weekly: 12 } };
        setTimeout(() => deliver(KIT, { route: 'data' }), 1);
      } else if (kind === 'focus') {
        savedBy[POMO] = { date: day, focused: k };
        setTimeout(() => { deliver(POMO, { route: 'data' }); setTimeout(() => deliver(POMO, { route: 'activity', name: 'focus-done', detail: { minutes: '25' } }), 1); }, 1);
      } else {
        setTimeout(() => deliver(POMO, { route: 'activity', name: 'break-done' }), 1);
      }
      out.schedule.push({ label, kind, daily });
      await settle(45);
    }
    await settle(60);
  }
}
// rebase drive: the user adds a book, then finishes three, each through the base's own command for that in this version
// (spec.add / spec.finish; a version without finishing only gets the add). Per command, in the host's order: `before`
// steps (an explicit false cancels), the action and its save, `after` steps with (args, receipt) not awaited, then the
// `data` signal in a later task. A reminder is attributed to the step it came in (`add-1`, `finish-1` …).
const deliverSig = (ev) => {
  for (const [route, name, fn] of rbSigs) {
    if (route !== ev.route || (name !== undefined && name !== ev.name)) continue;
    try { const r = fn({ ...ev, at: Date.now() }); r?.catch?.((e) => err(`${route} listener`, e)); } catch (e) { err(`${route} listener`, e); }
  }
};
// samples (phase 2 step 7, 12-11): REBASE.samples = the parsed cases. Each case's steps in order, the way the host's sandbox
// runs them (desktop shared/addonSamples.ts runAddonSampleCases): a command id (bare, or `amadeus:<plugin>:<id>`) is looked up
// among the add-on's own first, then the base's; Reading list 1.4.0's commands work on the base's state as its main.js does,
// with the add-on's `before` / `after` steps around them and the `data` signal after. The base starts empty (the sample slot
// is a fresh sandbox) and keeps its state from case to case. A step that throws or names no command ends its case. Per case:
// the answers in call order ({ ok, error } | { ok, result: SandboxCommandValue }); the parent compares them with the host's
// own code, first failure stops.
if (!out.setupError && REBASE?.samples) {
  // the host's own reading of a return value (tangu-agent contracts toSandboxCommandValue: Date / Map / NaN / too large … are
  // "not plain data"), from the built contract the parent lets this process read; a plain JSON round trip if it isn't there
  let toValue = null;
  try { if (REBASE.contract) ({ toSandboxCommandValue: toValue } = await import(pathToFileURL(String(REBASE.contract)).href)); } catch (e) { err('contract', e); }
  if (typeof toValue !== 'function') out.samplesValue = 'json';
  const valueOf = (v) => {
    if (typeof toValue === 'function') return toValue(v);
    if (v === undefined) return { kind: 'undefined' };
    try { return { kind: 'value', value: JSON.parse(JSON.stringify(v)) }; } catch (e) { return { kind: 'not-serializable', reason: String(e?.message || e).slice(0, 120) }; }
  };
  // `amadeus:<owner>:<id>` only under the runtime ids the host's sandbox has (sandboxWindow.ts command(): `amadeus:${o}:${id}` for
  // o in [the add-on, ...its bases] by runtime id). A store-installed base is copied into the sandbox as market-<uuid>
  // (pluginSandbox copySandboxBases), so its package name is not a prefix there (12-11 review); the base here runs as REBASE.id.
  const OWN_IDS = (Array.isArray(REBASE.ownIds) ? REBASE.ownIds : []).map(String);
  const BASE_IDS = [String(REBASE.id || REBASE.packageId || '')].filter(Boolean);
  const lookup = (raw) => {
    const m = /^amadeus:([^:]+):(.+)$/.exec(raw);
    return m ? { id: m[2], own: OWN_IDS.includes(m[1]), base: BASE_IDS.includes(m[1]) } : { id: raw, own: true, base: true };
  };
  let n = 0;
  const at = (id) => (id ? saved.books.findIndex((b) => b.id === id) : 0);
  const baseRun = {
    'add-book': (a) => { const t = String(a?.title || '').trim(); if (!t) return null; const book = { id: `s${++n}`, title: t, addedAt: Date.now() }; saved.books.push(book); return { id: book.id, title: book.title }; },
    archive: (a) => { const i = at(a?.id); if (i < 0 || !saved.books[i]) return null; const [book] = saved.books.splice(i, 1); saved.archived.push({ ...book, finishedAt: Date.now() }); return { id: book.id, title: book.title, archived: saved.archived.length }; },
    'remove-book': (a) => { const i = a?.id ? saved.books.findIndex((b) => b.id === a.id) : -1; if (i < 0) return null; const [book] = saved.books.splice(i, 1); return { id: book.id, title: book.title }; },
    'reading-list-open': () => undefined,
  };
  out.samples = [];
  for (const c of Array.isArray(REBASE.samples) ? REBASE.samples : []) {
    const answers = [];
    for (const st of Array.isArray(c?.steps) ? c.steps : []) {
      const { id, own, base: onBase } = lookup(String(st?.command || ''));
      const args = st?.args ?? {};
      current = `${c?.name}:${id}`;
      let a;
      if (own && ownRuns.has(id)) {
        try { a = { ok: true, result: valueOf(await ownRuns.get(id)(clone(args))) }; } catch (e) { a = { ok: false, error: String(e?.message || e).slice(0, 200) }; }
      } else if (onBase && Object.prototype.hasOwnProperty.call(baseRun, id)) {
        let cancelled = false;
        for (const [w, hid, fn] of rbSteps) {
          if (w !== 'before' || hid !== id) continue;
          try { if ((await fn(clone(args))) === false) cancelled = true; } catch (e) { err(`before ${hid}`, e); }
        }
        const receipt = cancelled ? undefined : baseRun[id](args);
        if (!cancelled) {
          for (const [w, hid, fn] of rbSteps) {
            if (w !== 'after' || hid !== id) continue;
            try { const r = fn(clone(args), clone(receipt)); r?.catch?.((e) => err(`after ${hid}`, e)); } catch (e) { err(`after ${hid}`, e); }
          }
          if (id !== 'reading-list-open') setTimeout(() => deliverSig({ route: 'data' }), 1); // opening the view saves nothing
        }
        a = { ok: true, result: valueOf(receipt) };
      } else a = { ok: false, error: `no command "${String(st?.command)}"` };
      answers.push(a);
      await settle(45);
      if (!a.ok) break;
    }
    out.samples.push(answers);
  }
}
if (!out.setupError && REBASE && !REBASE.samples) {
  const deliver = (ev) => {
    for (const [route, name, fn] of rbSigs) {
      if (route !== ev.route || (name !== undefined && name !== ev.name)) continue;
      try { const r = fn({ ...ev, at: Date.now() }); r?.catch?.((e) => err(`${route} listener`, e)); } catch (e) { err(`${route} listener`, e); }
    }
  };
  const steps = [['add', 1], ...(REBASE.finish ? [['finish', 1], ['finish', 2], ['finish', 3]] : [])];
  for (const [kind, k] of steps) {
    const label = `${kind}-${k}`;
    current = label;
    const cmd = String(kind === 'add' ? REBASE.add : REBASE.finish);
    const args = kind === 'add' ? { title: `New ${k}` } : {};
    let cancelled = false;
    for (const [w, id, fn] of rbSteps) {
      if (w !== 'before' || id !== cmd) continue;
      try { if ((await fn(clone(args))) === false) cancelled = true; } catch (e) { err(`before ${id}`, e); }
    }
    if (cancelled) { out.rebase.cancelled.push(label); out.rebase.schedule.push(label); await settle(45); continue; }
    let receipt = null;
    if (kind === 'add') {
      const book = { id: `n${k}`, title: args.title, addedAt: Date.now() };
      saved.books.push(book);
      receipt = { id: book.id, title: book.title };
    } else {
      const book = saved.books.shift();
      if (book) { saved.archived.push({ ...book, finishedAt: Date.now() }); receipt = { id: book.id, title: book.title, archived: saved.archived.length }; }
    }
    for (const [w, id, fn] of rbSteps) {
      if (w !== 'after' || id !== cmd) continue;
      try { const r = fn(clone(args), clone(receipt)); r?.catch?.((e) => err(`after ${id}`, e)); } catch (e) { err(`after ${id}`, e); }
    }
    setTimeout(() => deliver({ route: 'data' }), 1);
    out.rebase.schedule.push(label);
    await settle(45);
  }
  await settle(60);
}
if (REBASE && out.rebase) {
  // what each element the add-on put into the base's view says at the end (textContent, else its children's)
  const textOfEl = (el, depth = 0) => {
    if (!el || typeof el !== 'object' || depth > 6) return '';
    const own = [el.textContent, el.innerText].find((x) => typeof x === 'string' && x.trim());
    if (own) return own;
    if (typeof el.innerHTML === 'string' && el.innerHTML.trim()) return el.innerHTML.replace(/<[^>]*>/g, ' ');
    return (Array.isArray(el.children) ? el.children : []).map((c) => textOfEl(c, depth + 1)).join(' ');
  };
  out.rebase.inserted = rbInserted.map(([view, selector, el]) => ({ view, selector, text: String(textOfEl(el)).replace(/\s+/g, ' ').trim().slice(0, 120) }));
}
try { if (typeof teardown === 'function') teardown(); } catch (e) { err('teardown', e); }
for (const h of live) fakeClear(h);
out.hooks.attached = attached;
process.stdout.write(`RESULT ${token} ${JSON.stringify(out)}\n`);
process.exit(0);
