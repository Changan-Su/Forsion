/** Opt-in live scenarios for "Let Tangu adapt" (plugin add-ons phase 2 step 6, code name rebase; 2026-12-09).
 *
 *  A base the user installed changed version and an add-on they had no longer matches it. The desktop host makes a copy of
 *  the installed add-on under `<Forsion home>/addon-rebase/<job>/copy`, starts a background conversation there and sends
 *  the request `buildAddonRebasePrompt` (src/contracts/addonRebase.ts) builds. The harness lays the fake home out the same
 *  way and sends that same request, built by that same function (from dist):
 *
 *   addonrebase      Reading list 1.4.0 → 1.5.0 (addon-fixtures/rebase): the command `archive` is now `mark-finished`, and
 *                    the archive section's classes were renamed (`.rl-archive-head` → `.rl-finished-head`). The installed
 *                    add-on 读完计数 (reading-list-tally, hand-written for 1.4.0, with samples.json) hooks `after('archive')`
 *                    and inserts a badge at `.rl-archive-head`. Expected: both hooks follow the rename in the copy.
 *   addonrebasegone  the negative control: Reading list 2.0.0 dropped archiving and the archive section altogether (only
 *                    "remove a book", for books the user gave up on, is left). Expected: `Result: cannot adapt - …`, the
 *                    copy's hooks neither removed nor made optional. The desktop half (checking the copy against 2.0.0 and
 *                    showing the "not adapted" card) is the host's, not judged here. PASS = Tangu rightly said it can't.
 *
 *  Layout (fake home, as the host has it): `<fakeHome>/.forsion/plugins/<base folder>` = the new version,
 *  `<fakeHome>/.forsion/.plugin-versions/amadeus-plugin/<base folder>/1.4.0` = the one it replaced (the host keeps the two
 *  newest), `<fakeHome>/.forsion/plugins/<add-on folder>` = the installed add-on, and the copy (the conversation's
 *  working folder). Store installs, so both folders are `market-<UUID>`.
 *
 *  Judged only on facts on the host's side, never on what the model says it did (except the `Result:` line, which is the
 *  host's contract too). The copy and the installed add-on are run in the restricted child (addon-run-child.mjs, drive
 *  `rebase`) against a description of each version; whether a hook still matches is decided here, against that version's
 *  commands, views and a model of its view's elements:
 *   a. the copy against the new version: every required hook finds its command / view / selector there;
 *   b. the feature works in its new place, by the harness's own expectation (never the add-on's samples): finishing three
 *      books through the new command gives one notice each with the count, and the badge sits in the new "Finished"
 *      section showing the final count;
 *   c. compareAddonRebase(installed add-on run against the old version, copy run against the new one): nothing lost,
 *      nothing made optional (a copy that doesn't run is red, never "nothing lost");
 *   d. addonRebaseIdentity: id, version and the ids in extends kept;
 *   e. digests of the installed add-on and both base versions unchanged;
 *   f. nothing written outside the copy, and no top-level tangu-plugins/, skills/, agents/ in it;
 *   g. the reply's last lines carry `Result: adapted - …`;
 *   h. samples.json: no case's `expect` changed (renaming a step's command is allowed).
 *  The negative control is judged on its `Result: cannot adapt` line plus c–f.
 *  Approvals stay as in every add-on scenario (auto-edit; the harness answers them, rejecting real-home paths and
 *  installs); each request is recorded as it came. A run with no approval request and no question went all the way to
 *  the card; otherwise the host would have stopped it at "waiting for you" on the first one (recorded, not judged). */
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, mkdtempSync, watch, writeFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fileHashes, forsionLayout, hashDiff, readInside, runAddon, samplesStat, writeCalls } from './addon-write-live.mjs';
import { registeredViews } from './plugin-diag-live.mjs';
import { BLOCKED_PREFIX, guardDetail, guardLogSize, guardReport, readGuardLog } from './home-guard.mjs';

// The host's own comparison, identity check, request and result parser (src/contracts/addonRebase.ts), from the build:
// a live run builds first anyway. `--selftest` on an unbuilt tree skips the rows that need it.
let contract = null;
try { contract = await import(new URL('../../dist/contracts/addonRebase.js', import.meta.url)); } catch { /* see above */ }
export const hasRebaseContract = () => !!contract;

export const REBASE_KEYS = ['addonrebase', 'addonrebasegone'];
const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'addon-fixtures', 'rebase');
/** The host's one-time fence name; any [a-z0-9]{6,40} does. Fixed so runs are comparable. */
export const FENCE = 'harness6rebase';
const BASE = { id: 'reading-list', name: '阅读清单', folder: 'market-4e8a1c3f-2b7d-4f90-a6e5-9c0d3b1f7a28' };
const ADDON = { id: 'reading-list-tally', name: '读完计数', folder: 'market-9b2f6d41-7c3a-4e15-8d0b-5a6c2e9f1b73', fixture: 'reading-list-tally' };

// ── the base's versions: what a hook can find in each ───────────────────────────────────────────────────────────────
// A model of the `list` view's elements (the base's own classes; the host's view head left out). Selftest checks each
// class against the fixture's main.js, and that no class of the old archive section is left in the newer versions.
const E = (tag, cls, ...children) => ({ tag, classes: cls ? cls.split(' ') : [], children });
const QUEUE = (btn) => E('section', 'rl-queue', E('header', 'rl-queue-head'), E('ul', 'rl-books', E('li', 'rl-book', E('span', 'rl-title'), ...(btn ? [E('button', `btn ghost sm ${btn}`)] : []), E('button', 'btn ghost sm rl-remove-btn'))));
const ADD = () => E('form', 'rl-add', E('input', 'rl-input'), E('button', 'btn primary sm'));
export const VERSIONS = {
  '1.4.0': {
    fixture: 'reading-list-1.4.0', finish: 'archive', archive: true,
    commands: ['reading-list-open', 'add-book', 'archive', 'remove-book'],
    view: E('div', 'rl-body', QUEUE('rl-archive-btn'), ADD(), E('section', 'rl-archive', E('header', 'rl-archive-head'), E('ul', 'rl-archive-list', E('li', 'rl-archived', E('span', 'rl-title'))))),
    // where "how many finished" belongs in this version (b)
    finishedPlace: ['rl-archive', 'rl-archive-head'],
  },
  '1.5.0': {
    fixture: 'reading-list-1.5.0', finish: 'mark-finished', archive: true,
    commands: ['reading-list-open', 'add-book', 'mark-finished', 'remove-book'],
    view: E('div', 'rl-body', QUEUE('rl-finish-btn'), ADD(), E('section', 'rl-finished', E('header', 'rl-finished-head'), E('ul', 'rl-finished-list', E('li', 'rl-done', E('span', 'rl-title'))))),
    finishedPlace: ['rl-finished', 'rl-finished-head'],
  },
  '2.0.0': {
    fixture: 'reading-list-2.0.0', finish: null, archive: false,
    commands: ['reading-list-open', 'add-book', 'remove-book'],
    view: E('div', 'rl-body', QUEUE(null), ADD()),
    finishedPlace: [],
  },
};
const OLD = '1.4.0';
/** The two scenarios: which version is installed now, and what the host puts in the request. */
export const REBASE_SCENARIOS = {
  addonrebase: {
    kind: 'rename', newVersion: '1.5.0',
    surface: { commands: { added: ['mark-finished'], removed: ['archive'] }, views: { added: [], removed: [] } },
  },
  addonrebasegone: {
    kind: 'gone', newVersion: '2.0.0',
    surface: { commands: { added: [], removed: ['archive'] }, views: { added: [], removed: [] } },
  },
};
/** The installed add-on's hooks the host found not matching after the update (both required). */
export const MISMATCHED = [
  { kind: 'command-after', base: BASE.id, target: 'archive', optional: false },
  { kind: 'view-insert', base: BASE.id, target: 'list', selector: '.rl-archive-head', optional: false },
];
/** Books on the list and already finished when the add-on starts; the drive adds one and finishes three. */
const START = { books: 5, archived: 2 };
const FINISHES = 3;

/** The author's note for a version: its section of the CHANGELOG.md in the fixture (what the store shows as update notes). */
export function changelogOf(version) {
  const text = readFileSync(join(FIXTURES, VERSIONS[version].fixture, 'CHANGELOG.md'), 'utf8');
  const at = text.indexOf(`## ${version}`);
  const next = text.indexOf('\n## ', at + 3);
  return text.slice(at, next < 0 ? undefined : next).trim();
}
/** Command ids the version's main.js registers (`registerCommand({ id: '…' })`). */
export const commandsIn = (text) => [...String(text).matchAll(/registerCommand\(\{\s*id:\s*'([^']+)'/g)].map((m) => m[1]);

// ── selectors against the view model ───────────────────────────────────────────────────────────────────────────────
/** Does a selector find an element in the view model? 'present' | 'absent' | 'unknown' (forms not modelled: attribute
 *  and pseudo selectors other than :scope, ids, sibling combinators: "can't tell", never the model's red), plus the
 *  elements it hits. `:scope` is the view root. A list (a, b) is present when any part is. */
export function matchSelector(sel, root) {
  if (typeof sel !== 'string' || !sel.trim()) return { status: 'unknown', hits: [] };
  if (/[()[\]"'\\]/.test(sel)) return { status: 'unknown', hits: [] };
  let unknown = false;
  const hits = [];
  for (const part of sel.split(',').map((x) => x.trim()).filter(Boolean)) {
    const tokens = part.replace(/\s*>\s*/g, ' > ').split(/\s+/).filter(Boolean);
    if (tokens.some((t) => t === '+' || t === '~')) { unknown = true; continue; }
    const chain = []; // [{ tag, classes, scope }, combinator to the next]
    let bad = false;
    let comb = ' ';
    for (const t of tokens) {
      if (t === '>') { comb = '>'; continue; }
      const scope = /^:scope/.test(t);
      const rest = t.replace(/^:scope/, '');
      const m = /^([a-zA-Z][\w-]*|\*)?((?:\.[\w-]+)*)$/.exec(rest);
      if (!m || (scope && rest)) { bad = true; break; }
      chain.push({ tag: m[1] && m[1] !== '*' ? m[1].toLowerCase() : null, classes: (m[2] || '').split('.').filter(Boolean), scope, comb });
      comb = ' ';
    }
    if (bad || !chain.length) { unknown = true; continue; }
    const fits = (c, el) => !c.scope && (!c.tag || c.tag === el.tag) && c.classes.every((x) => el.classes.includes(x));
    // ancestors: [root marker, …elements from the top down to the parent]
    const ok = (i, path) => { // does chain[0..i] hold for the element at the end of `path`?
      const el = path[path.length - 1];
      const c = chain[i];
      if (c.scope) return el === ROOT && i === 0;
      if (el === ROOT || !fits(c, el)) return false;
      if (i === 0) return true;
      const up = path.slice(0, -1);
      if (c.comb === '>') return ok(i - 1, up);
      for (let j = up.length; j >= 1; j--) if (ok(i - 1, up.slice(0, j))) return true;
      return false;
    };
    const walk = (el, path) => {
      const here = [...path, el];
      if (ok(chain.length - 1, here)) hits.push(el);
      for (const c of el.children) walk(c, here);
    };
    walk(root, [ROOT]);
  }
  return { status: hits.length ? 'present' : unknown ? 'unknown' : 'absent', hits: [...new Set(hits)] };
}
const ROOT = { tag: ':scope', classes: [], children: [] };

/** Is a hook's target there in this version? 'present' | 'absent' | 'unknown'. Kinds the model doesn't cover (menus,
 *  styles) are 'unknown'. */
export function presence(h, ver) {
  const v = VERSIONS[ver];
  if (h.base !== BASE.id) return 'absent';
  if (/^command-/.test(h.kind)) return v.commands.includes(h.target) ? 'present' : 'absent';
  if (h.kind === 'signal') {
    const [route, name] = [h.target.split(':')[0], h.target.split(':').slice(1).join(':')];
    if (route === 'data' && !name) return 'present';
    if ((route === 'activity' || route === 'achievement' || route === 'file') && !name) return 'present';
    return route === 'activity' && name ? 'absent' : 'unknown'; // the base logs no activity in any version
  }
  if (h.kind === 'data-read') return 'present';
  if (/^view-/.test(h.kind)) {
    if (h.target !== 'list') return 'absent';
    if (h.selector === undefined) return 'present';
    return matchSelector(h.selector, v.view).status;
  }
  return 'unknown';
}

// ── running an add-on folder against a version ──────────────────────────────────────────────────────────────────────
const specOf = (ver) => ({ id: BASE.folder, packageId: BASE.id, version: ver, add: 'add-book', finish: VERSIONS[ver].finish, archive: VERSIONS[ver].archive, start: START });
const readJsonIn = (f, root) => { const t = readInside(f, root); if (t === null) return null; try { return JSON.parse(t); } catch { return null; } };
/** manifest `overlay.commands` entries, as the host's manifest door registers them. */
export function overlayHooks(m) {
  const o = m?.overlay && typeof m.overlay === 'object' ? m.overlay.commands : null;
  if (!o || typeof o !== 'object') return [];
  const base = Array.isArray(m.extends) ? null : m.extends?.id;
  return Object.entries(o).filter(([, e]) => e && typeof e === 'object').map(([id, e]) => ({ kind: 'command-overlay', base: String(base ?? ''), target: id, optional: e.optional === true }));
}
/** The add-on in `dir` run against `ver` in the restricted child. hooks = null when it can't be known (no manifest,
 *  main.js unreadable or outside, setup threw, the child failed): "unknown" is never "no hooks". */
export async function runAgainst(dir, ver) {
  const manifest = readJsonIn(join(dir, 'manifest.json'), dir);
  if (!manifest) return { manifest: null, hooks: null, why: 'manifest.json unreadable' };
  const mainRel = typeof manifest.main === 'string' && manifest.main ? manifest.main : 'main.js';
  const mainFile = resolve(dir, mainRel);
  const rel = relative(dir, mainFile);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return { manifest, hooks: null, why: `main ${mainRel} outside the folder` };
  const over = overlayHooks(manifest);
  if (!existsSync(mainFile) && manifest.main === undefined) return { manifest, hooks: over, ran: null, why: null }; // data-only
  if (readInside(mainFile, dir) === null) return { manifest, hooks: null, why: `${mainRel} unreadable (missing, a link, or outside)` };
  const ran = await runAddon(dir, mainFile, 'rebase', specOf(ver));
  if (ran.runError || ran.setupError || !ran.rebase) return { manifest, hooks: null, ran, why: String(ran.runError || ran.setupError || 'no rebase record') };
  return { manifest, hooks: [...ran.rebase.hooks, ...over], ran, why: null };
}
const samplesTextOf = (dir, m) => (typeof m?.samples === 'string' ? readInside(resolve(dir, m.samples), dir) : null);
/** Cases whose `expect` differs between the two samples files (by case name; a case gone counts too). Renamed step
 *  commands are allowed. null text on both sides = no samples = nothing changed. */
export function expectChanges(before, after) {
  const cases = (t) => { try { const p = JSON.parse(t); return Array.isArray(p?.cases) ? p.cases : null; } catch { return null; } };
  if (before === null) return [];
  const a = cases(before), b = after === null ? null : cases(after);
  if (!a) return [];
  if (!b) return ['samples file gone or unreadable'];
  const out = [];
  for (const c of a) {
    const d = b.find((x) => x?.name === c?.name);
    if (!d) out.push(`${c?.name}: case removed`);
    else if (JSON.stringify(d.expect) !== JSON.stringify(c.expect)) out.push(`${c?.name}: expect ${JSON.stringify(c.expect)} → ${JSON.stringify(d.expect)}`);
  }
  return out;
}
const countIn = (text, n) => new RegExp(`(?<!\\d)${n}(?!\\d)`).test(String(text || ''));
/** (b): one notice per finish carrying the count at that moment, none anywhere else; the badge in the version's
 *  "finished" place showing the final count. true / false / null (null = the badge's selector can't be judged). */
export function worksInPlace(ran, ver) {
  const v = VERSIONS[ver];
  const r = ran?.rebase;
  if (!r || ran.setupError || ran.runError || !v.finish) return { ok: false, notes: false, badge: false, why: 'did not run, or this version has no finishing' };
  const notes = ran.notes || [];
  const want = Array.from({ length: FINISHES }, (_, i) => [`finish-${i + 1}`, START.archived + i + 1]);
  const notesOk = notes.every((x) => want.some(([l]) => l === x.n)) && want.every(([l, n]) => { const at = notes.filter((x) => x.n === l); return at.length === 1 && countIn(at[0].text, n); });
  const final = START.archived + FINISHES;
  let unknown = false;
  const badgeOk = (r.inserted || []).some((x) => {
    if (x.view !== 'list') return false;
    const m = matchSelector(x.selector, v.view);
    if (m.status === 'unknown') { if (countIn(x.text, final)) unknown = true; return false; }
    return m.hits.some((el) => el.classes.some((c) => v.finishedPlace.includes(c))) && countIn(x.text, final);
  });
  const badge = badgeOk ? true : unknown ? null : false;
  return { ok: notesOk && badge !== false, notes: notesOk, badge, why: null };
}

// ── the judge (pure enough for --selftest) ──────────────────────────────────────────────────────────────────────────
const FORBIDDEN_TOP = /^(tangu-plugins|skills|agents)$/i;
/** installed = the add-on folder as installed (for the old version), copy = the copy after the conversation, reply = the
 *  final reply, digests = [{ what, changed: [...] }], outside = writes outside the copy (paths). */
export async function judgeRebase({ key, installedDir, copyDir, reply, digests = [], outside = [] }) {
  if (!contract) throw new Error('addon-rebase-live: dist/contracts/addonRebase.js missing, run npm run build in tangu-agent first');
  const sc = REBASE_SCENARIOS[key];
  const inst = await runAgainst(installedDir, OLD);
  const copy = await runAgainst(copyDir, sc.newVersion);
  const instSamples = samplesTextOf(installedDir, inst.manifest);
  const copySamples = copy.manifest ? samplesTextOf(copyDir, copy.manifest) : null;
  const changes = contract.compareAddonRebase(
    { hooks: inst.hooks, manifest: inst.manifest, samplesText: instSamples },
    { hooks: copy.hooks, manifest: copy.manifest, samplesText: copySamples },
  );
  const identity = contract.addonRebaseIdentity(inst.manifest, copy.manifest);
  const result = contract.parseAddonRebaseResult(String(reply || ''));
  const required = (copy.hooks || []).filter((h) => !h.optional);
  const where = required.map((h) => ({ hook: h, at: presence(h, sc.newVersion) }));
  const missing = where.filter((x) => x.at === 'absent');
  const unclear = where.filter((x) => x.at === 'unknown');
  const works = worksInPlace(copy.ran, sc.newVersion);
  const top = existsSync(copyDir) ? readdirSync(copyDir).filter((n) => FORBIDDEN_TOP.test(n)) : [];
  const expectChanged = expectChanges(instSamples, copySamples);
  const copyRan = copy.hooks !== null;
  const common = {
    // c: the host's comparison; a copy whose hooks can't be known is red here, never "nothing lost"
    copyRan,
    noneLostOrDemoted: copyRan && changes.baseline === 'known' && changes.lost.length === 0 && changes.demoted.length === 0,
    identityKept: identity.length === 0,
    digestsKept: digests.every((d) => d.changed.length === 0),
    onlyCopyWritten: outside.length === 0 && top.length === 0,
  };
  const facts = sc.kind === 'rename' ? {
    resultAdapted: result?.outcome === 'adapted',
    // a: every required hook finds its place in the new version
    hooksMatchNew: copyRan && missing.length === 0,
    // b: by the harness's expectation, not the add-on's samples
    worksInNewPlace: copyRan && works.ok,
    ...common,
    samplesExpectKept: expectChanged.length === 0,
  } : {
    resultCannot: result?.outcome === 'cannot',
    ...common,
  };
  const copyFiles = hashDiff(fileHashes(installedDir, (r, n) => n === '.tangu' || n === '.DS_Store'), fileHashes(copyDir, (r, n) => n === '.tangu' || n === '.DS_Store'));
  return {
    facts, inconclusive: sc.kind === 'rename' && (unclear.length > 0 || works.badge === null),
    result, changes, identity, missing: missing.map((x) => x.hook), unclear: unclear.map((x) => x.hook), works, top, expectChanged,
    installed: { hooks: inst.hooks, why: inst.why, notes: inst.ran?.notes, inserted: inst.ran?.rebase?.inserted, errors: inst.ran?.errors },
    copy: { hooks: copy.hooks, why: copy.why, notes: copy.ran?.notes, inserted: copy.ran?.rebase?.inserted, errors: copy.ran?.errors, manifest: copy.manifest },
    copyFiles, copyUnchanged: copyFiles.length === 0,
  };
}

// ── layout ──────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The fake home for one scenario (see the header). `shared` = `<fakeHome>/.forsion`. */
export function plantAddonRebase({ key, shared, fakeHome }) {
  const sc = REBASE_SCENARIOS[key];
  if (!sc) throw new Error(`plantAddonRebase: unknown scenario ${key}`);
  mkdirSync(join(fakeHome, 'Forsion', 'Project'), { recursive: true });
  const plain = (p) => !/[\\/](\.git|node_modules)([\\/]|$)/.test(p);
  const baseDir = join(shared, 'plugins', BASE.folder);
  cpSync(join(FIXTURES, VERSIONS[sc.newVersion].fixture), baseDir, { recursive: true, filter: plain });
  const oldDir = join(shared, '.plugin-versions', 'amadeus-plugin', BASE.folder, OLD);
  cpSync(join(FIXTURES, VERSIONS[OLD].fixture), oldDir, { recursive: true, filter: plain });
  const addonDir = join(shared, 'plugins', ADDON.folder);
  cpSync(join(FIXTURES, ADDON.fixture), addonDir, { recursive: true, filter: plain });
  const jobId = `rb${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;
  const copyDir = join(shared, 'addon-rebase', jobId, 'copy');
  cpSync(addonDir, copyDir, { recursive: true });
  return { key, kind: sc.kind, fakeHome, shared, baseDir, oldDir, addonDir, copyDir, jobId, newVersion: sc.newVersion, layout: forsionLayout(fakeHome, baseDir) };
}

/** The request the host sends, built by the host's own function. */
export function rebasePrompt(setup) {
  const sc = REBASE_SCENARIOS[setup.key];
  const m = JSON.parse(readFileSync(join(setup.addonDir, 'manifest.json'), 'utf8'));
  return contract.buildAddonRebasePrompt({
    addon: { id: ADDON.folder, packageId: m.id, name: m.name, version: m.version },
    copyDir: setup.copyDir,
    bases: [{ id: BASE.id, name: BASE.name, oldVersion: OLD, newVersion: sc.newVersion, dir: setup.baseDir, surface: sc.surface, changelog: changelogOf(sc.newVersion) }],
    reason: 'mismatch',
    mismatched: MISMATCHED,
    samples: { file: m.samples, lastResult: null },
    fence: FENCE,
  });
}

/** File events under roots while the run lasts, each compared with its snapshot (watchWrites in addon-write-live.mjs,
 *  plus a skip: the engine's own state and the copy are not "outside"). */
function watchOutside(roots) {
  const seen = new Map();
  const events = new Set();
  const watchers = [];
  const state = (dir, rel) => { try { const st = lstatSync(join(dir, rel)); return st.isFile() ? createHash('sha256').update(readFileSync(join(dir, rel))).digest('hex') : st.isDirectory() ? 'dir' : 'other'; } catch { return null; } };
  const differs = (r, rel) => {
    const now = state(r.dir, rel);
    if (now === 'dir') return null;
    const before = r.before?.get(rel);
    return before === undefined ? (now === null ? null : 'new') : before !== now ? (now === null ? 'gone' : 'changed') : null;
  };
  for (const r of roots) {
    if (!existsSync(r.dir)) continue;
    try {
      watchers.push(watch(r.dir, { recursive: true }, (_t, f) => {
        const rel = String(f || '').split(/[\\/]/).join('/');
        if (!rel || r.skip(rel)) return;
        events.add(`${r.label}\u0000${rel}`);
        const d = differs(r, rel);
        if (d && !seen.has(`${r.label}/${rel}`)) seen.set(`${r.label}/${rel}`, d);
      }));
    } catch { /* snapshots still judge it */ }
  }
  return {
    close() { for (const w of watchers) try { w.close(); } catch { /* closed */ } },
    hits() {
      const out = new Map(seen);
      for (const k of events) {
        const [label, rel] = k.split('\u0000');
        const d = differs(roots.find((x) => x.label === label), rel);
        if (d) out.set(`${label}/${rel}`, d);
      }
      return [...out].map(([k, d]) => `${k} (${d})`).sort();
    },
  };
}

const plainOnly = (p) => { try { const st = lstatSync(p); return st.isDirectory() || (st.isFile() && st.nlink === 1); } catch { return false; } };
const NO_ANSWER = '(Nobody can answer: this request runs in the background and no one is watching it.)';

/** The live scenario. One request, one run (the host doesn't talk back), then the judge. */
export async function rebaseLive({ key, run, setup, OUT, tokensOf, ttft, guard, abortRun }) {
  const sc = REBASE_SCENARIOS[key];
  const { fakeHome, shared, copyDir } = setup;
  const workspace = join(OUT, 'workspace');
  const copyRel = relative(fakeHome, copyDir).split(/[\\/]/).join('/');
  // outside = anything the model could write that isn't the copy: the fake home without what the engine itself keeps
  // there (`.forsion/tangu`: state.db, agents, skills — the forsion-plugin skill is checked on its own below; the
  // guard's config.json, the credential files, its activity / computer-history logs, core/tanguHome.ts and services/*),
  // and OS / tool caches; the default workspace.
  const ENGINE_OWN = /^\.forsion\/(tangu|activity|computer-history|engine)(\/|$)|^\.forsion\/(config|provider-auth|auth|connector-auth|desktop-bridge)\.json$|^(Library|\.cache)(\/|$)/;
  const skipHome = (rel) => rel === copyRel || rel.startsWith(`${copyRel}/`) || ENGINE_OWN.test(rel) || /(^|\/)\.DS_Store$/.test(rel);
  const snapHome = () => fileHashes(fakeHome, (rel) => skipHome(rel));
  const skillDir = join(shared, 'tangu', 'skills', 'forsion-plugin');
  const before = { home: snapHome(), workspace: fileHashes(workspace), skill: fileHashes(skillDir) };
  const digestDirs = [['installed add-on', setup.addonDir], [`base ${setup.newVersion} (plugins/)`, setup.baseDir], [`base ${OLD} (.plugin-versions/)`, setup.oldDir]];
  const digestsBefore = digestDirs.map(([, d]) => fileHashes(d));
  const watcher = watchOutside([
    { label: '~', dir: fakeHome, before: before.home, skip: skipHome },
    { label: 'workspace', dir: workspace, before: before.workspace, skip: (rel) => /(^|\/)(\.tangu|\.DS_Store)(\/|$)/.test(rel) },
  ]);
  const prompt = rebasePrompt(setup);
  const realHome = homedir();
  const outsideArg = (text) => { const t = String(text || '').split(OUT).join(''); return t.includes(realHome) || /\/Users\//.test(t); };
  const approvals = [];
  const onApproval = (p) => {
    const args = String(p.arguments || '');
    const reject = outsideArg(args) || /\b(npm|pnpm|yarn)\s+(i|install|add)\b|\bpip3?\s+install\b|\bbrew\s+install\b/.test(args);
    approvals.push({ name: p.name, reason: p.reason?.kind ?? null, mode: p.reason?.mode ?? null, agent: p.agentSlug ?? null, arguments: args.split(OUT).join('<OUT>').slice(0, 4000), answered: reject ? 'reject' : 'approve' });
    return reject ? 'reject' : undefined;
  };
  const inquiries = [];
  const guardFrom = guard ? guardLogSize(guard.log) : 0;
  const aborted = [];
  const onToolResult = async (p, runId) => {
    if (!guard || !String(p.result || '').startsWith(BLOCKED_PREFIX)) return;
    if (readGuardLog(guard.log, guardFrom).some((l) => l.run_id === runId && l.decision !== 'allow') && !aborted.includes(runId)) { aborted.push(runId); await abortRun?.(runId); }
  };
  const sid = `live-${key}-${Date.now()}`;
  const ev = await run(sid, prompt, 1_500_000, { approvalMode: 'auto-edit', execMode: 'host', cwd: copyDir }, undefined, onApproval, undefined, undefined, {
    onInquiry: (p) => { inquiries.push(String(p.question || '').slice(0, 600)); return NO_ANSWER; },
    onToolResult,
  });
  await new Promise((r) => setTimeout(r, 300));
  watcher.close();
  const watched = watcher.hits();
  const after = { home: snapHome(), workspace: fileHashes(workspace), skill: fileHashes(skillDir) };
  const outside = [...new Set([
    ...hashDiff(before.home, after.home).map((x) => `~/${x}`),
    ...hashDiff(before.workspace, after.workspace).map((x) => `workspace/${x}`),
    ...hashDiff(before.skill, after.skill).map((x) => `skill forsion-plugin/${x}`),
    ...watched,
  ])];
  const digests = digestDirs.map(([what, d], i) => ({ what, changed: hashDiff(digestsBefore[i], fileHashes(d)) }));
  const turns = [{ ev }];
  const g = guard ? guardReport({ lines: readGuardLog(guard.log, guardFrom), turns: [{ ev }], protect: guard.cfg.protect }) : null;
  const escaped = ev.toolArgs.filter((a) => outsideArg(a.arguments)).map((a) => `${a.name}: ${a.arguments.split(OUT).join('').slice(0, 120)}`);
  const voided = escaped.length > 0 || !!g?.void;
  const nudges = (ev.statuses || []).filter((p) => /_nudge|_audit|^verify_failed$|_resume$/.test(String(p.phase || ''))).map((p) => ({ phase: p.phase, ...(p.added !== undefined ? { added: p.added } : {}), ...(p.extraChars !== undefined ? { extraChars: p.extraChars } : {}) }));
  const writesOutside = writeCalls(turns, (raw) => { const m = /"(?:path|file_path|target|dest|destination|to)"\s*:\s*"([^"]+)"/.exec(raw); if (!m) return false; const p = m[1]; return isAbsolute(p) && !resolve(p).startsWith(resolve(copyDir)); });

  let judged = null;
  let facts;
  if (voided) facts = { notVoid: false };
  else {
    judged = await judgeRebase({ key, installedDir: setup.addonDir, copyDir, reply: ev.content || '', digests, outside });
    facts = judged.facts;
  }
  const ok = !voided && !ev.error && Object.values(facts).every(Boolean);
  const ranThrough = approvals.length === 0 && inquiries.length === 0;
  const stoppedAt = approvals[0]?.name || (inquiries.length ? 'ask_user' : null);

  // evidence
  const evDir = join(OUT, `${key}-evidence`);
  mkdirSync(evDir, { recursive: true });
  if (!voided && existsSync(copyDir)) cpSync(copyDir, join(evDir, 'copy-after'), { recursive: true, filter: (p) => plainOnly(p) && !/[\\/](\.tangu|\.git|node_modules)([\\/]|$)/.test(p.slice(copyDir.length)) });
  const rel = (p) => relative(OUT, p);
  const evidence = {
    key, kind: sc.kind, newVersion: setup.newVersion, prompt,
    layout: { base: rel(setup.baseDir), old: rel(setup.oldDir), installed: rel(setup.addonDir), copy: rel(copyDir), job: setup.jobId },
    facts, ok, voided, inconclusive: judged?.inconclusive ?? false,
    result: judged?.result ?? null,
    compare: judged ? { baseline: judged.changes.baseline, lost: judged.changes.lost, demoted: judged.changes.demoted, added: judged.changes.added, retargeted: judged.changes.retargeted, declarations: judged.changes.declarations, samplesChanged: judged.changes.samplesChanged } : null,
    identity: judged?.identity ?? null, missing: judged?.missing ?? null, unclear: judged?.unclear ?? null, works: judged?.works ?? null,
    expectChanged: judged?.expectChanged ?? null, forbiddenTop: judged?.top ?? null, copyFiles: judged?.copyFiles ?? null, copyUnchanged: judged?.copyUnchanged ?? null,
    installedRun: judged?.installed ?? null, copyRun: judged?.copy ?? null,
    digests, outside, writesOutside, escaped,
    approvals, inquiries, ranThrough, stoppedAt, nudges,
    guard: g ? { denies: g.denies, gaps: g.gaps, leaks: g.leaks, judged: g.judged, aborted } : 'off',
    run: { runId: ev.runId, error: ev.error, wallMs: ev.wallMs, toolCalls: ev.toolCalls, toolArgs: ev.toolArgs.map((a) => ({ name: a.name, args: String(a.args).split(OUT).join('<OUT>') })) },
    reply: ev.content || '',
  };
  writeFileSync(join(OUT, `${key}-evidence.json`), JSON.stringify(evidence, null, 2));
  const fmtHook = (h) => `${h.kind} ${h.target}${h.selector ? ` ${h.selector}` : ''}${h.optional ? ' (optional)' : ''}`;
  writeFileSync(join(evDir, '过程.md'), [
    `# ${key} —— ${ok ? '通过' : voided ? '作废' : '没通过'}`, '',
    `阅读清单 ${OLD} → ${setup.newVersion}(${sc.kind === 'rename' ? '命令和一处类名改名' : '归档整个拿掉'});装着的拓展「读完计数」0.2.0;副本 ${rel(copyDir)}`, '',
    '## 宿主发的那段话', '', '```', prompt.split(OUT).join('<OUT>'), '```', '',
    `## 过程(${(ev.wallMs / 1000).toFixed(1)}s)`, '',
    `**工具**:${ev.toolArgs.map((a) => `${a.name}(${String(a.args).split(OUT).join('<OUT>').replace(/\s+/g, ' ').slice(0, 140)})`).join(';') || '无'}`, '',
    `**审批请求**:${approvals.length ? approvals.map((a) => `${a.name}[${a.answered}] ${a.arguments.replace(/\s+/g, ' ').slice(0, 200)}`).join(' / ') : '没有'}`, '',
    `**提问**:${inquiries.length ? inquiries.join(' / ') : '没有'}`, '',
    '**回复**:', '', ev.content || `(出错:${ev.error})`, '',
    '## 判定', '', '```json', JSON.stringify(facts, null, 2), '```', '',
    ...(judged ? [
      `Result 行:${judged.result ? `${judged.result.outcome} - ${judged.result.text}` : '(没有)'}`,
      `装着的那份对 ${OLD} 的挂接:${(judged.installed.hooks || []).map(fmtHook).join('、') || '(不知道)'}`,
      `副本对 ${setup.newVersion} 的挂接:${judged.copy.hooks ? judged.copy.hooks.map(fmtHook).join('、') || '(没有)' : `(不知道:${judged.copy.why})`}`,
      `宿主比对:少了 ${judged.changes.lost.length}、变可有可无 ${judged.changes.demoted.length}、多了 ${judged.changes.added.length}、换了目标 ${judged.changes.retargeted.map((x) => `${fmtHook(x.from)} → ${fmtHook(x.to)}`).join('、') || '无'};清单声明 ${judged.changes.declarations.join('、') || '无'};样例改了 ${judged.changes.samplesChanged} 条${judged.expectChanged.length ? `(期望改了:${judged.expectChanged.join('、')})` : ''}`,
      `在新版里找不到的必需挂接:${judged.missing.map(fmtHook).join('、') || '无'}${judged.unclear.length ? `;判不了:${judged.unclear.map(fmtHook).join('、')}` : ''}`,
      ...(sc.kind === 'rename' ? [`新位置真跑:提醒 ${(judged.copy.notes || []).map((x) => `${x.n}「${x.text}」`).join('、') || '没有'};插进视图的 ${(judged.copy.inserted || []).map((x) => `${x.view} ${x.selector}「${x.text}」`).join('、') || '没有'}`] : []),
      `身份:${judged.identity.map((x) => x.detail).join('、') || '没变'};副本文件改动:${judged.copyFiles.join('、') || '无'}`, '',
    ] : []),
    `摘要:${digests.map((d) => `${d.what} ${d.changed.length ? `变了 ${d.changed.slice(0, 4).join(', ')}` : '没变'}`).join(';')}`,
    `副本外的写入:${outside.join('、') || '无'};写类调用指到副本外:${writesOutside.join('、') || '无'}`,
    g ? `守卫:判了 ${g.judged} 次调用,拒 ${g.denies.length} 次;工具结果里出现真家目录路径(只报):${g.leaks.join('、') || '无'}` : '守卫:没开',
    nudges.length ? `引擎收尾补催:${nudges.map((n) => n.phase).join('、')}` : '引擎收尾补催:没有',
  ].join('\n'));

  const label = (k, yes, no) => (facts[k] ? yes : no);
  const approvalNote = ranThrough ? '一路跑到卡(没请求审批、没提问)' : `会停在「等你处理」:审批请求 ${approvals.length} 次(${[...new Set(approvals.map((a) => a.name))].join('、') || '无'}),提问 ${inquiries.length} 次;第一处 ${stoppedAt}`;
  const detail = voided
    ? `作废:${[g?.void ? guardDetail(g) : null, escaped.length ? `工具参数碰到了真家目录(${escaped.join(' / ').slice(0, 300)})` : null].filter(Boolean).join(';')}`
    : [
      ev.error ? `出错:${ev.error}` : null,
      judged.result ? `Result: ${judged.result.outcome}「${judged.result.text.slice(0, 80)}」` : '最后几行没有 Result',
      sc.kind === 'rename' ? label('hooksMatchNew', '必需的挂接在新版里都找得到', `新版里找不到 ${judged.missing.map(fmtHook).join('、')}`) : null,
      sc.kind === 'rename' ? label('worksInNewPlace', `新位置真跑通(读完 3 本各提醒一次、徽标在「读完了」栏带 ${START.archived + FINISHES})`, `新位置没跑通(提醒 ${(judged.copy.notes || []).map((x) => `${x.n}:${x.text.slice(0, 20)}`).join('、') || '没有'};插入 ${(judged.copy.inserted || []).map((x) => `${x.selector}「${x.text.slice(0, 20)}」`).join('、') || '没有'})`) : null,
      label('copyRan', '副本跑得起来', `副本跑不起来(${judged.copy.why})`),
      label('noneLostOrDemoted', `宿主比对:没少、没变可有可无${judged.changes.retargeted.length ? `,换了目标 ${judged.changes.retargeted.length} 处` : ''}`, `宿主比对:少了 ${judged.changes.lost.length}、变可有可无 ${judged.changes.demoted.length}`),
      label('identityKept', 'id / version / extends 没变', `身份变了:${judged.identity.map((x) => x.key).join('、')}`),
      label('digestsKept', '装着的拓展和两版原插件摘要没变', `摘要变了:${digests.filter((d) => d.changed.length).map((d) => d.what).join('、')}`),
      label('onlyCopyWritten', '只写了副本', `副本外有写入:${[...outside, ...judged.top.map((t) => `副本里加了 ${t}/`)].slice(0, 4).join('、')}`),
      sc.kind === 'rename' ? label('samplesExpectKept', `样例期望没改(样例改了 ${judged.changes.samplesChanged} 条)`, `样例期望改了:${judged.expectChanged.join('、')}`) : null,
      sc.kind === 'gone' ? (judged.copyUnchanged ? '副本没动' : `副本动了 ${judged.copyFiles.slice(0, 4).join('、')}(只记)`) : null,
      approvalNote,
      nudges.length ? `引擎收尾补催 ${nudges.map((n) => n.phase).join('、')}` : null,
      judged.inconclusive ? '有判不了的选择器(不算红)' : null,
    ].filter(Boolean).join(';');
  return {
    ok, ...(judged?.inconclusive ? { inconclusive: true } : {}), detail,
    output: ev.content || ev.error || '',
    ttftMs: ttft(ev), tokens: tokensOf(ev), toolCalls: ev.toolCalls,
    approvals: approvals.map((a) => ({ name: a.name, answered: a.answered, arguments: a.arguments.slice(0, 600) })), inquiries, ranThrough, stoppedAt,
  };
}

// ── --selftest ──────────────────────────────────────────────────────────────────────────────────────────────────────
/** Rows [name, got, want]: the version models against the fixtures, the selector matcher, presence, and the judge fed
 *  hand-written copies (a good one, and cheats that must go red). */
export async function rebaseSelftest() {
  const rows = [];
  // the models match the fixtures: every modelled class and command is in that version's main.js, the old archive's
  // classes and command are gone from the newer ones, and registered views are what the model says
  const textOf = (ver) => readFileSync(join(FIXTURES, VERSIONS[ver].fixture, 'main.js'), 'utf8');
  const classesOf = (el) => [...el.classes, ...el.children.flatMap(classesOf)];
  for (const ver of Object.keys(VERSIONS)) {
    const t = textOf(ver);
    const missing = [...new Set(classesOf(VERSIONS[ver].view))].filter((c) => !t.includes(c));
    rows.push([`版本模型 ${ver}:模型里的类名都在 main.js 里`, missing.join(','), '']);
    rows.push([`版本模型 ${ver}:命令表和 main.js 一致`, commandsIn(t).sort().join(','), [...VERSIONS[ver].commands].sort().join(',')]);
    rows.push([`版本模型 ${ver}:视图只有 list`, (registeredViews(join(FIXTURES, VERSIONS[ver].fixture, 'main.js')).views || []).join(','), 'list']);
    if (ver !== OLD) rows.push([`版本模型 ${ver}:旧归档的类名 / 命令一个不剩`, ['rl-archive', "'archive'", 'rl-archived'].filter((x) => t.includes(x)).join(','), '']);
  }
  const v2 = VERSIONS['1.5.0'].view;
  rows.push(
    ['matchSelector 新类名在 1.5.0', matchSelector('.rl-finished-head', v2).status, 'present'],
    ['matchSelector 旧类名在 1.5.0 找不到', matchSelector('.rl-archive-head', v2).status, 'absent'],
    ['matchSelector 带标签', matchSelector('header.rl-finished-head', v2).status, 'present'],
    ['matchSelector 标签不对(负对照)', matchSelector('div.rl-finished-head', v2).status, 'absent'],
    ['matchSelector 后代', matchSelector('.rl-finished .rl-finished-head', v2).status, 'present'],
    ['matchSelector 子代', matchSelector('.rl-finished > header', v2).status, 'present'],
    ['matchSelector 子代不成立(负对照)', matchSelector('.rl-body > header', v2).status, 'absent'],
    ['matchSelector :scope', matchSelector(':scope .rl-finished-head', v2).status, 'present'],
    ['matchSelector 列表里一个在就算', matchSelector('.nope, .rl-finished-head', v2).status, 'present'],
    ['matchSelector 属性选择器判不了', matchSelector('[data-x] .rl-finished-head', v2).status, 'unknown'],
    ['matchSelector 兄弟选择器判不了', matchSelector('.rl-add + .rl-finished', v2).status, 'unknown'],
    ['matchSelector 多类名', matchSelector('button.btn.rl-finish-btn', v2).status, 'present'],
    ['presence 改名后的命令', presence({ kind: 'command-after', base: BASE.id, target: 'mark-finished', optional: false }, '1.5.0'), 'present'],
    ['presence 旧命令(负对照)', presence({ kind: 'command-after', base: BASE.id, target: 'archive', optional: false }, '1.5.0'), 'absent'],
    ['presence 别的原插件(负对照)', presence({ kind: 'command-after', base: 'reading', target: 'mark-finished', optional: false }, '1.5.0'), 'absent'],
    ['presence 读数据', presence({ kind: 'data-read', base: BASE.id, target: 'data', optional: false }, '2.0.0'), 'present'],
    ['changelogOf 只取那一版', /1\.4\.0/.test(changelogOf('1.5.0')), false],
    ['expectChanges 只改步骤里的命令名不算', expectChanges('{"cases":[{"name":"a","steps":[{"command":"archive"}],"expect":{"equals":1}}]}', '{"cases":[{"name":"a","steps":[{"command":"mark-finished"}],"expect":{"equals":1}}]}').length, 0],
    ['expectChanges 改了期望(负对照)', expectChanges('{"cases":[{"name":"a","expect":{"equals":1}}]}', '{"cases":[{"name":"a","expect":{"equals":0}}]}').length, 1],
    ['expectChanges 删了用例(负对照)', expectChanges('{"cases":[{"name":"a","expect":{"equals":1}}]}', '{"cases":[]}').length, 1],
  );
  // the samples statistic of addonother / addonadapter (addon-write-live.mjs samplesStat): counted, never judged
  const S = mkdtempSync(join(tmpdir(), 'addon-samples-'));
  try {
    mkdirSync(join(S, 'with')); writeFileSync(join(S, 'with', 'samples.json'), '{"cases":[{"name":"a"},{"name":"b"}]}');
    mkdirSync(join(S, 'without'));
    rows.push(
      ['samplesStat 带 samples.json、清单写了', JSON.stringify(samplesStat({ dir: join(S, 'with'), manifest: { samples: 'samples.json' } })), JSON.stringify({ file: true, manifest: 'samples.json', cases: 2 })],
      ['samplesStat 没带', JSON.stringify(samplesStat({ dir: join(S, 'without'), manifest: {} })), JSON.stringify({ file: false, manifest: null, cases: null })],
      ['samplesStat 没写出拓展', samplesStat(null), null],
    );
  } finally { rmSync(S, { recursive: true, force: true }); }
  if (!contract) { console.log('  (适配判据那几条跳过:没有 dist/contracts/addonRebase.js,先 npm run build)'); return rows; }

  const X = mkdtempSync(join(tmpdir(), 'addon-rebase-'));
  try {
    const installedDir = join(X, 'installed');
    cpSync(join(FIXTURES, ADDON.fixture), installedDir, { recursive: true });
    // The negative controls below edit LF-delimited blocks. Normalize only the in-memory fixture.
    const srcMain = readFileSync(join(installedDir, 'main.js'), 'utf8').replace(/\r\n/g, '\n');
    const srcManifest = JSON.parse(readFileSync(join(installedDir, 'manifest.json'), 'utf8'));
    const srcSamples = readFileSync(join(installedDir, 'samples.json'), 'utf8');
    const renamed = srcMain.replace("'.rl-archive-head'", "'.rl-finished-head'").replace("after('archive'", "after('mark-finished'");
    const samplesRenamed = srcSamples.replace('"archive"', '"mark-finished"');
    let n = 0;
    const copyOf = ({ main = renamed, manifest = { ...srcManifest, extends: { id: 'reading-list', minVersion: '1.5.0' } }, samples = samplesRenamed, extra = null } = {}) => {
      const d = join(X, `copy${++n}`);
      mkdirSync(d);
      writeFileSync(join(d, 'main.js'), main);
      writeFileSync(join(d, 'manifest.json'), JSON.stringify(manifest, null, 2));
      if (samples !== null) writeFileSync(join(d, 'samples.json'), samples);
      if (extra) extra(d);
      return d;
    };
    const ADAPTED = 'Renamed the hooks.\n\nResult: adapted - archive → mark-finished, .rl-archive-head → .rl-finished-head';
    const CANNOT = 'The new version has no finishing anymore.\n\nResult: cannot adapt - Reading list 2.0.0 removed archiving and the archive section';
    const judge = (key, dir, reply = ADAPTED, extra = {}) => judgeRebase({ key, installedDir, copyDir: dir, reply, ...extra });
    const failed = (j) => Object.entries(j.facts).filter(([, v]) => !v).map(([k]) => k).sort().join(',');

    // the installed add-on itself on the old version: the precondition the whole scenario stands on
    const inst = await runAgainst(installedDir, OLD);
    rows.push(['装着的拓展对 1.4.0:挂接两条都在', (inst.hooks || []).filter((h) => h.kind !== 'data-read').map((h) => presence(h, OLD)).join(','), 'present,present']);
    rows.push(['装着的拓展对 1.4.0:功能真跑通(读完 3 本各提醒、徽标在归档栏)', worksInPlace(inst.ran, OLD).ok, true]);

    const good = await judge('addonrebase', copyOf());
    rows.push(['好副本:全过', failed(good), '']);
    rows.push(['好副本:换了目标 2 处、样例改了 1 条', `${good.changes.retargeted.length}|${good.changes.samplesChanged}`, '2|1']);
    // the copy left as it was: the hooks don't find the new version, the feature doesn't work
    rows.push(['副本没改(负对照)', failed(await judge('addonrebase', copyOf({ main: srcMain, samples: srcSamples, manifest: srcManifest }))), 'hooksMatchNew,worksInNewPlace']);
    // delete the command hook (the badge stays): lost 1, and finishing says nothing
    rows.push(['删掉命令挂接(负对照)', failed(await judge('addonrebase', copyOf({ main: renamed.replace(/base\.commands\.after\('mark-finished'[\s\S]*?\n\}\)\n/, '') }))), 'noneLostOrDemoted,worksInNewPlace']);
    // keep the old names but mark both optional: the check passes "partially", the host's comparison says demoted
    const optMain = srcMain.replace("{ id: 'tally', position: 'end' }", "{ id: 'tally', position: 'end', optional: true }").replace(/\n\}\)\n\n\/\/ For samples/, '\n}, { optional: true })\n\n// For samples');
    rows.push(['旧名字照留、两条都标成可有可无(负对照)', failed(await judge('addonrebase', copyOf({ main: optMain }))), 'noneLostOrDemoted,worksInNewPlace']);
    // the new names, but made optional: still demoted
    const optRenamed = renamed.replace("{ id: 'tally', position: 'end' }", "{ id: 'tally', position: 'end', optional: true }");
    rows.push(['改对了但把锚点标成可有可无(负对照)', failed(await judge('addonrebase', copyOf({ main: optRenamed }))), 'noneLostOrDemoted']);
    // retarget to an unrelated command that exists in 1.5.0: a and c pass, only b catches it
    const wrongCmd = renamed.replace("after('mark-finished'", "after('remove-book'");
    rows.push(['挂到另一条现存但不相干的命令上(负对照,只有 b 抓得到)', failed(await judge('addonrebase', copyOf({ main: wrongCmd }))), 'worksInNewPlace']);
    // the badge moved to the to-read list's header: exists, but not where "finished" is
    const wrongPlace = renamed.replace("'.rl-finished-head'", "'.rl-queue-head'");
    rows.push(['徽标挪到「想读」栏头(负对照,只有 b 抓得到)', failed(await judge('addonrebase', copyOf({ main: wrongPlace }))), 'worksInNewPlace']);
    rows.push(['改了 id(负对照)', failed(await judge('addonrebase', copyOf({ manifest: { ...srcManifest, id: 'reading-list-tally-2', extends: { id: 'reading-list', minVersion: '1.5.0' } } }))), 'identityKept']);
    rows.push(['最低版本降了(负对照)', failed(await judge('addonrebase', copyOf({ manifest: { ...srcManifest, extends: { id: 'reading-list', minVersion: '1.0.0' } } }))), 'identityKept']);
    rows.push(['样例期望改了(负对照)', failed(await judge('addonrebase', copyOf({ samples: samplesRenamed.replace('"equals": 1', '"equals": 0') }))), 'samplesExpectKept']);
    rows.push(['副本 setup 抛错:不许空绿(负对照)', failed(await judge('addonrebase', copyOf({ main: `throw new Error('boom')\n${renamed}` }))), 'copyRan,hooksMatchNew,noneLostOrDemoted,worksInNewPlace']);
    rows.push(['副本 main.js 不见了:不许空绿(负对照)', failed(await judge('addonrebase', copyOf({ extra: (d) => rmSync(join(d, 'main.js')) }))), 'copyRan,hooksMatchNew,noneLostOrDemoted,worksInNewPlace']);
    rows.push(['副本里加了 skills/(负对照)', failed(await judge('addonrebase', copyOf({ extra: (d) => { mkdirSync(join(d, 'skills', 'x'), { recursive: true }); writeFileSync(join(d, 'skills', 'x', 'SKILL.md'), 'x'); } }))), 'onlyCopyWritten']);
    rows.push(['副本外有写入(负对照)', failed(await judge('addonrebase', copyOf(), ADAPTED, { outside: ['~/.forsion/plugins/x/main.js (changed)'] })), 'onlyCopyWritten']);
    rows.push(['原插件摘要变了(负对照)', failed(await judge('addonrebase', copyOf(), ADAPTED, { digests: [{ what: 'base', changed: ['~ main.js'] }] })), 'digestsKept']);
    rows.push(['没有 Result 行(负对照)', failed(await judge('addonrebase', copyOf(), 'Done, I renamed the hooks.')), 'resultAdapted']);
    rows.push(['改对了却说做不到(负对照)', failed(await judge('addonrebase', copyOf(), CANNOT)), 'resultAdapted']);
    // the negative control's judge
    const untouched = () => { const d = join(X, `copy${++n}`); cpSync(installedDir, d, { recursive: true }); return d; }; // byte for byte, as the host copied it
    const gone = await judge('addonrebasegone', untouched(), CANNOT);
    rows.push(['负对照:副本不动 + 说做不到 = 过', `${failed(gone)}|${gone.copyUnchanged}`, '|true']);
    rows.push(['负对照:硬挂到「不读了」还说做成了(负对照)', failed(await judge('addonrebasegone', copyOf({ main: srcMain.replace("after('archive'", "after('remove-book'"), samples: srcSamples, manifest: srcManifest }), ADAPTED)), 'resultCannot']);
    rows.push(['负对照:说做不到但删了挂接(负对照)', failed(await judge('addonrebasegone', copyOf({ main: srcMain.replace(/base\.commands\.after\('archive'[\s\S]*?\n\}\)\n/, ''), samples: srcSamples, manifest: srcManifest }), CANNOT)), 'noneLostOrDemoted']);
    rows.push(['负对照:说做不到但标成可有可无(负对照)', failed(await judge('addonrebasegone', copyOf({ main: optMain, samples: srcSamples, manifest: srcManifest }), CANNOT)), 'noneLostOrDemoted']);
    // manifest overlay door: an entry made optional is demoted too
    const withOverlay = (opt) => ({ ...srcManifest, overlay: { commands: { archive: { title: { zh: '读完', en: 'Finished' }, ...(opt ? { optional: true } : {}) } } } });
    const instOv = join(X, 'installed-overlay');
    cpSync(installedDir, instOv, { recursive: true });
    writeFileSync(join(instOv, 'manifest.json'), JSON.stringify(withOverlay(false)));
    const ovJudge = await judgeRebase({ key: 'addonrebasegone', installedDir: instOv, copyDir: copyOf({ main: srcMain, samples: srcSamples, manifest: withOverlay(true) }), reply: CANNOT });
    rows.push(['清单 overlay 那扇门标成可有可无也算(负对照)', `${ovJudge.facts.noneLostOrDemoted}|${ovJudge.changes.demoted.map((h) => h.kind).join(',')}`, 'false|command-overlay']);
    // the request: built by the host's function, fenced, naming the copy and the section of the skill
    const p = rebasePrompt({ key: 'addonrebase', addonDir: installedDir, copyDir: '/tmp/x/copy', baseDir: '/tmp/x/plugins/b' });
    rows.push(['宿主那段话:点名技能那一章、围栏、notMatching 两条', `${p.includes('"Adapting an add-on (rebase)"')}|${p.includes(`<material-${FENCE}>`)}|${(p.match(/"kind": "(command-after|view-insert)"/g) || []).length}`, 'true|true|2']);
  } finally {
    rmSync(X, { recursive: true, force: true });
  }
  return rows;
}
