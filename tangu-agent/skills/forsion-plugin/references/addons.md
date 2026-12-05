# Plugin add-ons: `extends` and `ctx.base` (2026-12-05+, experimental)

An add-on is an ordinary Forsion plugin that sits on top of another installed plugin (its **base**) without changing
the base's files. Phase 1 is still in progress: an add-on can be installed, starts / stops with its base, can hook the base's
**commands**, add to its **views, menus and styles**, **listen** to what the base tells the host and **read** its
data (sections below); the user sees, switches, reorders and pauses add-ons in Settings (last section). Don't build a
user-facing feature on it yet.

## Where it runs

- Desktop app only, and only while Settings › Advanced › Experimental features › **Plugin add-ons** is on (off by
  default; the switch takes effect after restarting Forsion). Everywhere else — switch off, Android, the device page,
  web, older Forsion versions, store updates — an add-on package is listed as incompatible (`blocked: 'api'`) and its
  code is never read.
- No engine half yet: an add-on must not contain a top-level `tangu-plugins/`, `skills/` or `agents/` folder (any
  case, anything inside). The desktop host refuses such a package (`blocked: 'invalid'`), the store install refuses it
  before unpacking, and the engine skips every package whose manifest has `extends`.
- The store won't turn an installed ordinary plugin into an add-on in place (old files would survive the unpack):
  publish the add-on under a new id, or have users uninstall the old plugin first. The phone store refuses add-ons.

## Manifest

```json
{
  "id": "flashcards-anki",
  "name": "导出到 Anki", "nameEn": "Export to Anki",
  "version": "0.1.0",
  "apiVersion": 2,
  "main": "main.js",
  "extends": { "id": "flashcards", "market": "market-…", "minVersion": "1.3.0" }
}
```

- `apiVersion` **must be 2** with `extends`. Old hosts gate apiVersion 2 as incompatible and never run it; an
  `extends` with apiVersion 1 is refused everywhere (old hosts would run it as an ordinary plugin).
- `extends.id` is the base's manifest id (package name). The host resolves it to the runtime id, so a base installed
  from the store (`market-<UUID>`) matches too. `market` (store slug) and `minVersion` are optional.
- One base only for now. A two-item array parses but is refused ("add-ons on two plugins are not supported yet").
- An add-on cannot extend another add-on (refused, `blocked: 'invalid'`).
- `main` may be omitted when there is no `main.js` (a data-only add-on): it loads with empty code.

## Lifecycle

`extends` counts as a prerequisite (`requiresPlugins`): the base starts first; stopping, uninstalling or replacing the
base stops the add-on first and brings it back afterwards. Turning the add-on on or off, or its setup failing, never
re-runs the base's setup and never closes the base's open tabs.

## The add-on's ctx

- `ctx.base`: `{ id, packageId, version }` of the base (runtime id, package id, installed version) plus the hook
  members `commands` (`before` / `after` / `overlay`), `on(signal, fn)`, `files(glob)`, `data.read()`,
  `storage.readText` / `storage.list`, `view(viewId)` (`insert` / `on` / `text`), `style(css)`, `menu(match).add(item)`.
  All of them work now (sections below). `ctx.base` is `undefined` on a non-add-on plugin.
- `ctx.account` has **no `request`** in an add-on (status, login / logout, subscribe and entitlements stay). An add-on
  cannot call the Forsion backend with the user's account.
- Everything else is the add-on's own: its own data (`loadData` / `saveData`, `ctx.storage`), its own `network`
  list, its own working folder `Plugins/<add-on id>`. It never inherits the base's capabilities.

## Commands: `ctx.base.commands` (step 2)

Name a command by the base's own short id (the `id` it passed to `registerCommand`, e.g. `flashcards-open`), never the
`amadeus:<plugin>:<id>` engine id. Read the base's `main.js` for its `registerCommand` calls. Every call returns an
undo function; the host undoes everything when the add-on stops. The host composes at dispatch time, so the same rules
hold for every entry: command palette, shortcuts, Ribbon, phone "⋯", the plugin's settings page, Agent calls, Coding
Studio's Publish, the sandbox.

```js
const base = ctx.base
base.commands.before('export', () => ctx.ui.confirm({ title: { zh: '导出前先备份？', en: 'Back up before exporting?' } }))
base.commands.after('export', async (args, receipt) => { /* back up */ })
base.commands.overlay('export', { title: { zh: '导出卡组', en: 'Export deck' }, hotkey: 'Mod+Shift+E' })
```

- `before(id, step, opts?)`: only an explicit `false` (or a promise of `false`) cancels the run; the base's action and
  every `after` step are skipped. Human run → ends quietly (resolves `undefined`); Agent run → the Agent gets an error
  `command "<id>" was cancelled by add-on "<add-on id>"`. Anything else lets the action run. Throwing, or not answering
  within **5 seconds**, counts as "not installed": the action runs once and a fault is booked to the add-on. While the
  add-on has `ctx.ui.confirm` open the clock stops; 5 seconds start again when the dialog closes. Need the user's
  answer? Use `ctx.ui.confirm`, never a hand-made dialog (that one is timed).
- `after(id, step, opts?)`: runs only after the action succeeded; `receipt` is what the action returned (the Agent
  receipt on an Agent call). The caller does not wait for it; a throw is booked, the action's result is unchanged.
  After 5 seconds the host moves on to the next add-on's step (slow is not a fault). Not run when the action failed.
- Order: add-ons run in the order they registered (started). The action runs at most once and is never replayed. `args` and `receipt` are
  frozen copies: you can't change what the action receives. No "replace the action" in this phase.
- Agent: your steps do **not** inherit the base's Agent opt-in. Default = only when a person starts the command.
  `{ agent: true }` also runs it on Agent calls. `{ optional: true }` = if a later base version drops this command,
  skip just this hook instead of pausing the add-on.
- `overlay(id, { title?, hotkey?, hidden? })`: `title` = string, `{ zh, en }` or `() => string`; `hotkey` = new default
  key in `registerCommand`'s spelling and must include `Mod` (`Mod+Shift+E`; a bad key throws `TypeError` in code, is
  dropped with a console warning in the manifest), `null` removes the base's default, and a key the user bound
  always wins; `hidden: true` keeps the command out of the palette, shortcuts, Ribbon, phone "⋯" and the Agent's
  command list (the base's own buttons still call it). Same field twice → the later overlay wins. Undo restores the
  original exactly.
- Code-free: the same overlay in the manifest, no `main.js` needed (leave out `main`). Invalid entries are dropped one
  by one; `hidden` counts only as `true`; `{ zh }` alone is used for both languages.

```json
"overlay": { "commands": {
  "export": { "title": { "zh": "导出卡组", "en": "Export deck" }, "hotkey": "Mod+Shift+E" },
  "start-review": { "hidden": true }
} }
```

## UI: view anchors, styles, menus (step 4; these members work now)

`ctx.base.view`, `ctx.base.style` and `ctx.base.menu` no longer throw `addon-not-implemented`.

```js
const review = ctx.base.view('review')            // the base's registerView id
review.insert('.fc-hdr', el, { id: 'speak', position: 'end' })   // start | end | before | after; returns undo
review.on('.fc-flip .fc-btn', 'click', (e, match) => { /* listen only */ }, { id: 'flip' })
review.text('.fc-card .fc-face')                  // visible text, add-on nodes excluded; null if closed / absent
ctx.base.style('.fc-hdr [data-x] { margin-left: 4px }')          // scoped to the base's view root; returns undo
ctx.base.menu({ has: { zh: '导出卡组', en: 'Export deck' } })     // or an array: all must be present
  .add({ id: 'anki', label: { zh: '导出到 Anki', en: 'Export to Anki' }, run() {} })
```

How to pick anchors: read the base's source (or, for a bundled `main.js`, the class names and strings in it) and anchor
on the base's own stable classes (`.fc-hdr`, `.lb-view`), not on positions or generated names. `:scope` is the view root.

Rules the host enforces (don't fight them):
- Selectors only match inside the base's view root; the host re-attaches after every redraw, so each anchor exists once.
  First match only (document order), for `on()` too. Elements are wrapped in a `display: contents` container with
  `data-forsion-addon`. Several add-ons at one place follow the add-on order in Settings (fixed while the view is open).
- `insert` takes a new element you created (not one already on the page), with no `<style>` / `<link>` / `<script>`
  inside; use `ctx.base.style()` for CSS. A guard against mistakes, not a sandbox.
- `on()` listens in the capture phase on the view root; `stopPropagation` / `preventDefault` are ignored (listen, don't
  block). Callback errors are charged to the add-on, never thrown into the base.
- "Not shown yet" is normal (blocks that appear after a click). Mismatch = 3 opens of the view in a row without the
  block and never seen under the base's current version; an open where the base drew nothing doesn't count.
- Same view open twice in one window: `insert` goes into the first one only; `on()` works in both.
- Loop guard: more than 200 re-attachments of one anchor in one task stops that anchor (the base redraws whenever it
  sees a foreign node). Re-register with a different anchor to retry.
- Styles: plain rules plus `@media` / `@supports` / `@container` only; `url()` only `data:`; no `image-set()`, `@import`,
  `@font-face`, `@keyframes`; backslash escapes only inside strings. Violations throw `addon-style-rejected`.
- Menus: matched by the **whole text** of an existing item or section title (trimmed, case-insensitive, trailing "…"
  ignored), `{ zh, en }` compared language by language. Added (at the end, after a separator) only when every text in
  `has` matches exactly one entry and the menu has exactly the entries of the one first matched (a menu whose entries
  change, e.g. one listing deck names, stops getting the item); otherwise nothing is added and the hook is marked mismatch. After a UI language switch it is still added to the right menu or skipped, never elsewhere.
- Views the add-on registers itself are grouped under the base on the New tab page.

## Listening: `ctx.base.on(signal, fn)` (step 3+)

Four routes; **name the route** (`'<route>'` or `'<route>:<name>'`). There is no catch-all: `'*'`, an empty name,
an unknown route or `'data:<x>'` throws `TypeError`. Returns an unsubscribe function.

- `'activity'` / `'activity:<event>'`: the host accepted the base's `ctx.activity.log(event, detail)`. Event: `name`,
  `detail` (sanitised copy, same rules as the activity log: valid keys, string values ≤ 80 chars, `text` ≤ 40).
- `'achievement'` / `'achievement:<id>'`: the base's `ctx.achievements.track(id, n)` raised the counter. Event: `name`,
  `count` (the increase).
- `'data'`: the base's `ctx.saveData` reached disk. No value: read it with `ctx.base.data.read()`.
- `'file'` / `'file:<vault path or glob>'`: the base's `ctx.app.writeFile` reached disk. Event: `name` (vault path).

Only calls that went through the host **and succeeded** are reported (no failed / dropped / no-op calls; an activity
detail that isn't plain data — getters, functions, `Date` — is not reported). Not visible from this side: the activity
log turned off in Settings or failing to write (still reported). Things the
base does without the host (its own event bus, functions its buttons call) are invisible. Flashcards logs `review` once
per round but tracks an achievement per card: listen to `'activity:review'` for "a round ended". Delivery is in a later
task, after the base's call settled; a throwing or slow listener never affects the base, and its error is recorded
against the add-on. While a route has a listener, the base's `saveData` / `writeFile` promise is a different object
that settles one microtask later (same value / reason).

## Reading the base's data: read-only snapshots (step 3+)

- `ctx.base.files(glob)` → vault-relative paths (notes + other files in the file tree; dot files skipped). Glob:
  `**`, `*`, `?`, `{a,b}`. Read contents with `ctx.app.readFile`. Everyone can read vault files. The listing rejects
  when it can't be read at all; a vault folder that can't be read is missing from it (as in the file tree).
- `ctx.base.data.read()` → the base's `saveData` JSON as stored on disk, **not** through the base's `loadData` (no cloud
  reconciliation for `syncData` blobs). `null` = never saved; unreadable / broken JSON rejects
  (`code: 'plugin-data-unreadable'`). Never treat a rejection as empty.
- `ctx.base.storage.readText(path)` (missing file → `null`) and `ctx.base.storage.list(path?)` (missing folder → `[]`;
  entries like `ctx.storage.list` plus `isDir`): the base's data folder, app layer only (no `vault()` layer yet).
- No writes. To change the base's data, edit its vault files or run its commands.
- Saved JSON and the data folder: only **add-ons made on this device** can read them in phase 1 — a project in the
  Creations folder run with "Load into Forsion" (development copy) that doesn't shadow an installed plugin, and no store
  install of the same package on this device. Others reject with `code: 'addon-data-denied'`, `reason: 'not-local'`. Bases that keep tokens in their JSON
  (`server-admin`, `forsion-health`, `forsion-plugin-obsidian-bridge`, `forsion-extend`, `forsion-business`) reject
  with `reason: 'sealed'`. `ctx.secrets` and host-held account channels are never available.
- `data.read()` returns a recording view: the host keeps a local note of which fields you read (path + type, no
  values), for detecting format changes after base updates later (recorded only in this version). It is not structured-cloneable: `JSON.parse(JSON.stringify(x))` before
  `postMessage` / IndexedDB.

## Where the user sees an add-on, and how it gets stopped

- **Settings › Plugins › <base plugin>** has an **Add-ons** section (only while the experimental switch is on): one row
  per add-on with its name, source (Mine / Subscribed), what it touches, a switch, and a status label only when
  something is wrong. "What it touches" is read straight from the hook table: it lists what you registered through
  `ctx.base`, nothing you do around it. The user can drag rows to reorder; when several add-ons hook the same place,
  their steps run in that order. The base's card in the plugin list says "N add-ons"; your own detail page says which
  plugin you extend.
- **Original only** (one switch per base): pauses every add-on on that plugin without touching their own switches, so
  the user can tell whether a problem comes from the base or an add-on. Turning it off restores each add-on as it was.
- **Failure cut-off**: errors the host can pin on your add-on count — a step it runs for you through `ctx.base` that
  throws or rejects. 3 within 60 seconds pause your add-on only (the base and other add-ons keep running). The row says
  "Paused · kept failing" with the last errors and a "Turn back on" button; the user's switch stays on. The pause is
  tied to your version, so publishing a fixed version lifts it; so does "Turn back on", or the user switching it off
  and on again anywhere. Errors in the base itself and in timers you start
  yourself are not counted. Development copies are never paused (as with `ctx.internals`): errors go to the console, and a pause left by
  the installed copy of the same id and version does not apply to them.
- **Checkup after the base restarts or changes version**: the host checks each hook again ("is this command / view /
  menu still there?"). Only a definite "gone" counts; "not registered yet" and "can't tell yet" don't. A hook that's
  gone is marked "no longer matches". If it's a required hook, your add-on's other hooks on the base pause too (your
  add-on keeps running; its own commands and data are unaffected). Pass `{ optional: true }` for a hook your add-on can
  live without: then only that hook is skipped ("1 not matched"). Nothing is saved: when the base comes back to a
  version that matches (for example, the user rolls it back), the hooks resume. The user gets one inbox message per
  base version. An `'activity:<event>'` hook counts as gone only when the base's current version neither declares the
  event in manifest `events` nor has logged it on this device, while an earlier version was seen declaring it; an event
  the base never declared is never treated as gone and is still delivered.
- Pausing can't undo what the add-on already did (files written, requests sent).
