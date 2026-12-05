# Plugin add-ons: `extends` and `ctx.base` (2026-12-05+, experimental)

An add-on is an ordinary Forsion plugin that sits on top of another installed plugin (its **base**) without changing
the base's files. Phase 1, step 1 only: an add-on can be installed and starts / stops with its base, but **cannot do
anything to the base yet** — every `ctx.base` member throws `addon-not-implemented`. The full chapter (commands,
signals, data, view anchors, menus, styles) lands with the later steps. Don't build a user-facing feature on it yet.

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
  Members not yet implemented throw `addon-not-implemented` (`on`, `files`, `data`, `storage` work from step 3). `ctx.base` is `undefined` on a non-add-on plugin.
- `ctx.account` has **no `request`** in an add-on (status, login / logout, subscribe and entitlements stay). An add-on
  cannot call the Forsion backend with the user's account.
- Everything else is the add-on's own: its own data (`loadData` / `saveData`, `ctx.storage`), its own `network`
  list, its own working folder `Plugins/<add-on id>`. It never inherits the base's capabilities.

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
