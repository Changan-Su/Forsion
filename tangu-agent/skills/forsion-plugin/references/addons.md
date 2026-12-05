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
  All of them throw `addon-not-implemented` in this version. `ctx.base` is `undefined` on a non-add-on plugin.
- `ctx.account` has **no `request`** in an add-on (status, login / logout, subscribe and entitlements stay). An add-on
  cannot call the Forsion backend with the user's account.
- Everything else is the add-on's own: its own data (`loadData` / `saveData`, `ctx.storage`), its own `network`
  list, its own working folder `Plugins/<add-on id>`. It never inherits the base's capabilities.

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
  base version.
- Pausing can't undo what the add-on already did (files written, requests sent).
