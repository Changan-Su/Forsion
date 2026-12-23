import { modeChanges } from './modeDisclosure'
import { assertMarketplaceRequirements, type MarketplaceRequirements } from '../shared/marketplace'
/**
 * Marketplace plugin updates and the local version store.
 *
 * - Updates download off the live plugin roots and activate before any host starts (init).
 * - Auto-update is on by default (11-06): a plugin without its own choice follows the global switch; an explicit
 *   per-plugin `autoUpdate: false` (older builds wrote it when the box was unticked) is kept.
 * - Rolling back, or installing an older store version, pins the plugin: no automatic update until the user turns
 *   auto-update back on. The global switch never clears a pin.
 * - Every replaced package is kept under <home>/.plugin-versions/<type>/<slug>/<version>/ (2 newest per plugin),
 *   so a rollback is a local directory swap. Plugin folders copied in by hand get a copy of each version they show.
 * - Core packages (protectedIds), development links and folders without a valid manifest are never touched.
 * - "Hold updates when an add-on won't match" (plugin add-ons phase 2 step 3, 2026-12-09): per plugin, off unless the user
 *   turns it on (`holdOnAddonMismatch`). The swap happens before any window exists, so the main process never judges add-ons
 *   itself: the main window checks the staged manifest and records `addonHold` for that `pendingVersion`; `init()` keeps a
 *   held version staged (the same path as a paused store source) only while the switch is on, the hold names the staged
 *   version and the user has not clicked "Update anyway" (`addonHoldWaived`). A newer staged version voids the hold; a
 *   rollback is never held. Manual store installs overwrite in place and are not affected.
 * - Add-on packages (manifest `extends`) while "Plugin add-ons" is on (fixes after review, 2026-12-12): staging, swapping in and
 *   rolling back pass the desktop loader's whole gate (`gateInstalledPlugin`, same entry rule); staging also passes the manual
 *   install's kind gate ("a Store item marked as content is never installed as code", `assertAddonKind`) and records that this
 *   version passed it (`kindChecked`), so init swaps in only a version that passed. With the switch off at a launch, a staged
 *   add-on package (one that passes with the switch on) is deferred, not discarded: package, rollback intent and pin are kept.
 *   A later check whose kind gate refuses (content, or the kind unreadable, `{ kind: null }` included) voids the approval of the
 *   version staged before too. What counts as a bundle comes from the loader (`readPluginBundle`).
 * - Read failure ≠ empty (rounds 2–3): a read error on the staged package (EIO, EACCES…, not "missing", not a bad file) keeps the
 *   package, a rollback's intent, the pin and the holds for the next launch — for a rollback or an add-on item only; an ordinary
 *   automatic update is cleared as before. Old copies: a code-less add-on (it fails the full check with the switch off) is filed by
 *   the version its raw manifest names, into a free slot only. Versions are kept as the version check reads them (trimmed).
 * - Follow-up G (12-12): a version is trimmed once, when its manifest is read; storing, listing and rolling back use that one key, and a
 *   copy whose version needed trimming never replaces a good copy already kept under it. An automatic update with add-ons off
 *   can move a conflicting `.previous` out of the way without registering it for cleanup.
 *   An unreadable slot or copy defers recovery. A `.previous` that fails the install / update gate never replaces a kept copy.
 *   Only unusable copies are registered when set aside (device + inode + time, `.market-updates/.aside/`) and removed
 *   only when registered, still the same folder and 30 days on; nothing is ever removed by its name. While "Plugin add-ons" is on, each
 *   check that reads the Store's kind for the item voids the staged version's approval when it is not a code kind (`addonKindOf`).
 */
import { cp, lstat, mkdir, readFile, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { join, isAbsolute } from 'node:path'
import { randomUUID } from 'node:crypto'
import { ADDON_ENGINE_ALLOWED_DIRS, ADDON_USES_MIN_APP_REASON, declaresExtends, gatePluginManifest } from '@amadeus-shared/ipc'
import { createSerialQueue, writePrivateJson } from './configWrite'
import { readStoreDeep, type StoreDeepReceipt } from './marketDeepApproval'
import { addonFolderDigest } from './addonDigest'
import { invalidateStoreDeep, writePluginInstallRecord, recordedPackageId } from './pluginInstallRecord'
import { checkHealthStoreDirectory, detectMarketType, engineHalfDirsIn, extractZipToDir, gateInstalledPlugin, isSafeSlug, marketItemDir, MARKET_MANIFEST, MARKET_SUBDIR, pluginEntryOptional, pluginReadFailed, readPluginBundle } from './marketInstall'
import {
  compareMarketVersions, marketItemAddonHeld, parseMarketAddonHold, type KeptPluginVersion, type LocalPluginVersions, type MarketPluginType, type MarketPluginUpdate,
  type MarketPluginUpdates, type PluginRollbackResult, type StagedPluginInfo,
} from '../shared/marketPluginUpdates'
import { installedPluginFields, pluginExtensionFields } from '../shared/amadeus/pluginSource'

export interface MarketUpdateItem {
  id: string; name: string; type: string; installSlug: string; latestVersion?: string | null
  /** The Store item detail's add-on block (its `kind`), as `/api/market/items/:id` answers it; absent on older servers and store sources. */
  addon?: { kind?: unknown } | null
}
const pluginType = (type: unknown): type is MarketPluginType => type === 'plugin' || type === 'amadeus-plugin'
const trimV = (v: unknown): string | undefined => (typeof v === 'string' ? v.trim() : undefined)
/** A hold recorded by an older build for a version written with stray spaces: trimmed like the staged version it names. */
const trimHold = <H extends { version: string }>(h: H | undefined): H | undefined => (h ? { ...h, version: h.version.trim() } : h)
const PLUGIN_TYPES: MarketPluginType[] = ['amadeus-plugin', 'plugin']
const errorText = (e: unknown) => e instanceof Error ? e.message : String(e)
/** A filesystem read error (EIO, EACCES, EBUSY…) = "don't know right now", unlike "not there" (ENOENT / ENOTDIR), a bad file
 *  (a parse / validation error, no errno code) or a bad path (ENAMETOOLONG, ELOOP…). Read failure ≠ empty. */
// ENOMEM: open(2) on Linux can fail with it for a moment (kernel memory); it is not "not there" either (follow-up G ③)
const READ_FAILURES = new Set(['EIO', 'EACCES', 'EPERM', 'EBUSY', 'EAGAIN', 'EMFILE', 'ENFILE', 'ETIMEDOUT', 'ESTALE', 'EINTR', 'ENOTCONN', 'EDEADLK', 'ENOMEM'])
const readFailure = (e: unknown): boolean => {
  const code = (e as NodeJS.ErrnoException | null)?.code
  return typeof code === 'string' && READ_FAILURES.has(code)
}
/** A version slot (or any one path) is 'free' only when it is not there (ENOENT, or ENOTDIR: a part of the path is not a folder);
 *  another error = 'unknown' (a one-shot EIO taken for "free" let a rename file a copy over the good one, follow-up G ②). */
const slotOf = (p: string): Promise<'free' | 'taken' | 'unknown'> =>
  lstat(p).then(() => 'taken' as const, (e: NodeJS.ErrnoException) => (e?.code === 'ENOENT' || e?.code === 'ENOTDIR' ? 'free' as const : 'unknown' as const))
/** How long a registered set-aside copy (`.previous.unreadable-*`) stays before the next launch removes it. */
export const ASIDE_KEEP_MS = 30 * 24 * 3600_000
const ASIDE_NAME = /^\.[^./\\][^/\\]*\.previous\.unreadable-\d+-[0-9a-f]{8}$/
/** Old versions kept per plugin, besides a copy of the installed version (hand-copied plugins). */
export const KEPT_VERSIONS = 2
/** Hand-copied plugins larger than this are not copied into the version store. */
const LOCAL_COPY_CAP = 200 * 1024 * 1024
/** Retries before attempting a non-replacing copy into an unreadable slot. */
const SLOT_RETRIES = 3
/** What `keepBeforeInstall` did with the installed copy. `too-big` / `version` are the two rules under which a copy is never
 *  kept (over LOCAL_COPY_CAP, or a version string that can't name a store folder); the rest are "nothing to keep" or a failure. */
export type KeepBeforeResult =
  | { kept: true }
  | { kept: false; why: 'not-installed' | 'same-version' | 'exists' | 'too-big' | 'version' | 'unreadable' | 'failed' }
/** A version string doubles as a directory name in the store. */
export const isKeepableVersion = (v: unknown): v is string => typeof v === 'string' && v.length <= 64 && /^[0-9A-Za-z.+-]+$/.test(v) && compareMarketVersions(v, v) === 0

/** Persisted entry. `autoUpdate` is the explicit per-plugin choice (absent = follow the global switch). */
type Entry = Omit<MarketPluginUpdate, 'autoUpdate' | 'autoUpdateChoice' | 'keptVersions'> & {
  autoUpdate?: boolean
  /** The staged version (`pendingVersion`) passed `assertAddonKind` when it was staged. Main process only (not in the snapshot). */
  kindChecked?: string
  pendingDeep?: StoreDeepReceipt
}
/** Preferences of an uninstalled plugin, so restoring it from the trash does not reset the user's choice. */
type Removed = { id: string; type: MarketPluginType; slug: string; autoUpdate?: boolean; pinnedVersion?: string; holdOnAddonMismatch?: boolean; at: number }
const REMOVED_TTL = 31 * 24 * 3600_000
type Manifest = { id: string; version: string; apiVersion?: unknown; minAppVersion?: unknown } & MarketplaceRequirements
type VersionConflict = { conflictVersion: string }

export function createMarketPluginUpdater(o: {
  home: string
  appVersion: string
  protectedIds: () => ReadonlySet<string>
  lookup: (id: string) => Promise<MarketUpdateItem>
  /** Approved store items, used to recognise store installs that predate this state file. */
  catalog?: () => Promise<MarketUpdateItem[]>
  download: (item: MarketUpdateItem) => Promise<Buffer | { buf: Buffer; deep?: StoreDeepReceipt }>
  broadcast: (state: MarketPluginUpdates) => void
  platform?: string
  /** Items not to update now (a store source that was removed or switched off). */
  paused?: (id: string) => boolean
  /** Is the "Plugin add-ons" switch on for this launch? Off (or unreadable) → recorded add-on holds are ignored at init
   *  (nothing on the add-on side runs, and the settings page that offers "Update anyway" is hidden). Absent = on. */
  addonsOn?: () => boolean | Promise<boolean>
  /** Is "Add-on tools and skills" on for this launch (read once in init, with `addonsOn`)? On → an add-on package that carries
   *  `tangu-plugins/` or `skills/` passes the loader's gate the way the loader judges it with the switch on (`addonEngine`), so it can be
   *  staged and swapped in (the swap replaces the whole folder, before the engine starts). Off, unreadable or absent → such a package is
   *  refused as before; one already staged waits for a launch with the switch on. */
  addonEngineOn?: () => boolean | Promise<boolean>
  /** The manual install's kind gate (main.ts: marketContentIpc.ts `assertNotContentAddon`): throws when the Store marks the item
   *  as content, or its kind can't be read. Called for Forsion plugin packages only while the switch is on (as a manual install).
   *  Absent = no kind gate (and init does not ask for `kindChecked`). */
  assertAddonKind?: (id: string, buf: Buffer) => Promise<void>
  /** The Store's kind for an item, from the update check's own lookup (main.ts: the item detail's `addon.kind`): 'code' = feature /
   *  adapter, 'not-code' = content, none, or one not known; undefined = not asked of this item (store sources, as the manual install's
   *  kind gate). Called while the switch is on, for an item whose staged version holds an approval; 'not-code' voids it (⑨). */
  addonKindOf?: (item: MarketUpdateItem) => 'code' | 'not-code' | undefined
  /** Clock (tests). */
  now?: () => number
}) {
  const root = join(o.home, '.market-updates'), stateFile = join(root, 'state.json')
  const now = () => (o.now ? o.now() : Date.now())
  /** Registrations of the copies set aside (`.aside/<type>/<name>`: device + inode + when). */
  const asideRoot = join(root, '.aside')
  /** Manifests whose version text had stray spaces (trimmed by `manifest`). */
  const spacedVersion = new WeakSet<object>()
  const versionsRoot = join(o.home, '.plugin-versions')
  const platform = o.platform ?? (process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux')
  const disk = createSerialQueue(), exclusive = createSerialQueue()
  let items: Entry[] = [], removed: Removed[] = [], autoUpdateAll = true, checking = false, running: Promise<void> | undefined
  // A state file that exists but cannot be read is "unknown", not "empty": never rewrite it from defaults.
  let stateReadable = true
  let recheck = false
  let local: Array<Omit<LocalPluginVersions, 'keptVersions'>> = []
  const kept = new Map<string, KeptPluginVersion[]>()
  const key = (type: string, slug: string) => `${type}/${slug}`
  const effective = (x: Entry) => !x.pinnedVersion && (x.autoUpdate ?? autoUpdateAll)
  const snapshot = (): MarketPluginUpdates => ({
    checking, autoUpdateAll,
    items: items.map(({ autoUpdate, kindChecked: _kindChecked, pendingDeep: _pendingDeep, ...x }) => ({ ...x, autoUpdate: effective({ ...x, autoUpdate }), ...(autoUpdate !== undefined ? { autoUpdateChoice: autoUpdate } : {}), keptVersions: kept.get(key(x.type, x.slug)) ?? [] })),
    local: local.map((x) => ({ ...x, keptVersions: kept.get(key(x.type, x.slug)) ?? [] })),
  })
  const emit = () => o.broadcast(snapshot())
  const pending = (x: { type: MarketPluginType; slug: string }) => join(root, x.type, x.slug)
  const dest = (x: { type: MarketPluginType; slug: string }) => marketItemDir(o.home, x.type, x.slug)!
  const storeDir = (type: MarketPluginType, slug: string) => join(versionsRoot, type, slug)
  /** Strict reads propagate I/O failures before deciding whether to replace or remove a copy. */
  const manifest = async (type: MarketPluginType, dir: string, strict = false): Promise<Manifest> => {
    // A symlink at the installation root is a development load, not an update target.
    if (!(await lstat(dir)).isDirectory()) throw new Error('install: linked or missing plugin')
    const m = JSON.parse(await readFile(join(dir, MARKET_MANIFEST[type][0]), 'utf8'))
    if (!isSafeSlug(m.id) || typeof m.version !== 'string' || compareMarketVersions(m.version, m.version) !== 0) throw new Error('install: invalid manifest')
    if (o.protectedIds().has(m.id)) throw new Error('install: builtin')
    // Trimmed once here (the version check trims too): storing, listing and rolling back all use this key (A5)
    if (m.version.trim() !== m.version) { m.version = m.version.trim(); spacedVersion.add(m) }
    const entry = type === 'plugin' ? m.entry : m.main || 'main.js'
    if (typeof entry !== 'string' || !entry || isAbsolute(entry) || entry.split(/[\\/]/).some((p) => p === '..')) throw new Error('install: invalid plugin entry')
    const entryStat = await lstat(join(dir, entry)).catch((e: NodeJS.ErrnoException) => e)
    const hasEntry = !(entryStat instanceof Error) && entryStat.isFile()
    // Same message as ever; a read error on the entry (not "missing") carries its errno code, so init can tell "don't know" (round 3)
    const entryMissing = () => Object.assign(new Error('install: plugin entry missing'), entryStat instanceof Error && readFailure(entryStat) ? { code: (entryStat as NodeJS.ErrnoException).code } : {})
    if (!hasEntry) {
      if (strict && pluginReadFailed(entryStat)) throw entryStat
      // An add-on package while the switch is on: the desktop loader's own rule, word for word — what counts as a bundle
      // (`readPluginBundle`: no dot folders) and when the entry may be absent (`pluginEntryOptional`: no `main`, and a bundle or an
      // add-on whose main.js does not exist). A7: the updater's own bundle rule let through what the loader then refused.
      if (type === 'amadeus-plugin' && addonsRead && addonsOn && declaresExtends(m)) {
        const missing = entryStat instanceof Error && (entryStat as NodeJS.ErrnoException).code === 'ENOENT'
        if (!pluginEntryOptional(m, { bundle: !!(await readPluginBundle(dir, { strict })), missing })) throw entryMissing()
      } else {
        // The host also accepts a contribution-only bundle without a renderer entry. (Not an add-on, or the switch off: as before.)
        let bundle = false
        if (type === 'amadeus-plugin' && !m.main) {
          const checkRead = (e: unknown) => { if (strict && pluginReadFailed(e)) throw e }
          for (const [sub, marker] of Object.entries({ spaces: 'space.json', agents: 'config.toml', skills: 'SKILL.md', 'tangu-plugins': 'tangu-plugin.json' })) {
            const children = await readdir(join(dir, sub), { withFileTypes: true }).catch((e) => { checkRead(e); return [] })
            for (const child of children) {
              if (!child.isDirectory()) continue
              const st = await lstat(join(dir, sub, child.name, marker)).catch(checkRead)
              if (st?.isFile()) bundle = true
            }
          }
        }
        if (!bundle) throw entryMissing()
      }
    }
    if (type === 'plugin' && m.apiVersion !== 1) throw new Error('install: incompatible plugin API')
    return m as Manifest
  }
  // An add-on package (manifest `extends`, add-on API) is compatible only while "Plugin add-ons" is on for this launch
  // (read once in init, like the holds); off or not read yet = the same check as before add-ons existed.
  // While on, an add-on package also passes the desktop loader's whole gate on its folder `dir` (extends written right, at most two
  // bases, an engine half only with "Add-on tools and skills" on…): a version the loader would refuse is never swapped in.
  // Recovery checks add-ons as if enabled: switching them off cannot make a copy disposable.
  const assertCompatible = async (type: MarketPluginType, m: Manifest, dir: string, recovering = false) => {
    const on = recovering || (addonsRead && addonsOn)
    if (type === 'amadeus-plugin' && gatePluginManifest(m, o.appVersion, on ? { addons: true } : undefined)) throw new Error('install: incompatible plugin')
    if (type === 'amadeus-plugin' && on && declaresExtends(m as { extends?: unknown })) {
      const gate = await gateInstalledPlugin(dir, m, o.appVersion, { addons: true, selfId: m.id, strict: recovering, ...(recovering || engineOn ? { addonEngine: true } : {}) })
      if (gate.blocked) throw new Error(gate.reason === ADDON_USES_MIN_APP_REASON ? `install: ${gate.reason}` : 'install: incompatible plugin')
    }
    assertMarketplaceRequirements(m, o.appVersion, platform)
  }
  // The package this folder was installed as: the host's install record (pluginInstallRecord.ts) when there is one, else the
  // installed manifest's id. A copy whose manifest id was edited is compared with the record, so an update can still replace it.
  const installedAs = async (type: MarketPluginType, slug: string, old: Manifest): Promise<string | null> => {
    const rec = type === 'amadeus-plugin' ? await recordedPackageId(o.home, slug) : undefined
    return rec ? rec.id : old.id
  }
  const validate = async (x: Entry, old: Manifest, next: Manifest, dir: string, downgrade = false) => {
    if (o.protectedIds().has(x.slug) || next.id !== await installedAs(x.type, x.slug, old)) throw new Error('install: plugin identity changed')
    if (!downgrade && (compareMarketVersions(next.version, old.version) ?? 0) <= 0) throw new Error('install: version is not newer')
    // An installed add-on that carries tools or skills never becomes an ordinary plugin by an update: its tangu-plugins/ / skills/
    // would then load as an ordinary bundle, without the host naming them (the manual install refuses the same). Unreadable = refused.
    if (x.type === 'amadeus-plugin' && declaresExtends(old as { extends?: unknown }) && !declaresExtends(next as { extends?: unknown })) {
      const dirs = await engineHalfDirsIn(dest(x))
      if (dirs === null || dirs.some((d) => ADDON_ENGINE_ALLOWED_DIRS.includes(d))) throw new Error('install: an add-on that carries tools or skills cannot be updated in place by a release that is no longer an add-on; uninstall it first')
    }
    if (!downgrade && (await modeChanges(dir, dest(x), x.type === 'amadeus-plugin')).length) throw new Error('install: mode changes require manual confirmation')
    await assertCompatible(x.type, next, dir)
  }
  /** A staged add-on package that passes with the switch on (it could only be staged while on): with the switch off at this launch
   *  it waits, it is not "incompatible" (R1 P1-3). 'unknown' = its manifest could not be read this time (a read error, not "missing"):
   *  it waits too, judged again at the next launch. Anything else ('no': not an add-on, a bad file, refused even when on) goes on as
   *  before add-ons existed. Never throws (a bad file must not change the off path: 12-12 fix E, round 2). */
  const addonWaitsForSwitch = async (x: Entry): Promise<'wait' | { unknown: unknown } | 'no'> => {
    try {
      if (x.type !== 'amadeus-plugin') return 'no'
      const dir = pending(x)
      const st = await lstat(dir).catch((e: unknown) => e as Error)
      if (st instanceof Error) return readFailure(st) ? { unknown: st } : 'no'
      if (!st.isDirectory()) return 'no'
      let text: string
      try { text = await readFile(join(dir, MARKET_MANIFEST[x.type][0]), 'utf8') } catch (e) { return readFailure(e) ? { unknown: e } : 'no' }
      let raw: unknown
      try { raw = JSON.parse(text) } catch { return 'no' }
      if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !declaresExtends(raw as { extends?: unknown })) return 'no'
      const m = raw as Record<string, unknown>
      // "Plugin add-ons" on, only "Add-on tools and skills" off: only a package that carries tools or skills waits (it is the only kind
      // the switch decides)
      if (addonsOn) {
        const dirs = await engineHalfDirsIn(dir)
        if (dirs === null) return 'wait' // the staged folder can't be listed right now: keep it for the next launch, don't judge it
        if (!dirs.some((d) => ADDON_ENGINE_ALLOWED_DIRS.includes(d))) return 'no'
      }
      return (await gateInstalledPlugin(dir, m, o.appVersion, { addons: true, selfId: typeof m.id === 'string' ? m.id : undefined, addonEngine: true })).blocked ? 'no' : 'wait'
    } catch { return 'no' }
  }
  /** A Forsion plugin add-on package that has no code at all (manifest `extends`, no `main`, no main.js): the only kind of copy that
   *  may be filed by the version its raw manifest names when the full check fails (with the switch off, or before init reads it, the
   *  full check refuses a missing entry). Anything else = undefined: never filed from its raw manifest (round 3).
   *  A read error on the way (EIO…) throws: "don't know" is not "not a code-less add-on" (follow-up G, Codex round 1). */
  const codeLessAddonVersion = async (type: MarketPluginType, dir: string): Promise<{ version: string; spaced: boolean } | undefined> => {
    if (type !== 'amadeus-plugin') return undefined
    let text: string
    try { text = await readFile(join(dir, MARKET_MANIFEST[type][0]), 'utf8') } catch (e) { if (pluginReadFailed(e)) throw e; return undefined }
    try {
      const v: unknown = JSON.parse(text)
      if (!v || typeof v !== 'object' || Array.isArray(v) || !declaresExtends(v as { extends?: unknown })) return undefined
      const m = v as { id?: unknown; main?: unknown; version?: unknown }
      if (m.main || !isSafeSlug(m.id) || o.protectedIds().has(m.id as string)) return undefined
      const entry = await lstat(join(dir, 'main.js')).catch((e: NodeJS.ErrnoException) => e)
      if (entry instanceof Error && pluginReadFailed(entry)) throw entry
      if (!(entry instanceof Error) || (entry as NodeJS.ErrnoException).code !== 'ENOENT') return undefined
      const version = typeof m.version === 'string' ? m.version.trim() : ''
      return isKeepableVersion(version) ? { version, spaced: version !== m.version } : undefined
    } catch (e) { if (pluginReadFailed(e)) throw e; return undefined }
  }
  /** Inspect a copy before recovery or disposal. An I/O failure propagates to the caller, including on a bundle marker.
   *  Only a confirmed validation failure permits looking for a code-less add-on by its raw manifest. */
  const inspectCopy = async (type: MarketPluginType, dir: string) => {
    const m = await manifest(type, dir, true).catch((e) => { if (pluginReadFailed(e)) throw e; return null })
    if (m) return { m, version: m.version, spaced: spacedVersion.has(m) }
    const raw = await codeLessAddonVersion(type, dir)
    return { m, version: raw?.version, spaced: raw?.spaced }
  }
  /** A valid copy displaced by a swap is kept indefinitely. Only confirmed unusable copies enter the 30-day sweep. */
  const setAside = async (type: MarketPluginType, slug: string, dir: string, disposition: 'keep' | 'expire'): Promise<void> => {
    const name = `.${slug}.previous.unreadable-${now()}-${randomUUID().slice(0, 8)}`
    const to = join(root, type, name)
    // Registered the moment it is renamed (follow-up G ⑤): which folder it is (device + inode, kept by a same-disk rename) and when.
    // Can't register = it is set aside unregistered and never removed (an unregistered folder is never deleted).
    const marker = join(asideRoot, type, name)
    let registered = false
    if (disposition === 'expire') {
      try {
        const st = await lstat(dir, { bigint: true })
        await mkdir(join(asideRoot, type), { recursive: true })
        await writeFile(marker, JSON.stringify({ dev: String(st.dev), ino: String(st.ino), at: now() }))
        registered = true
      } catch (e) { console.warn('[market-updates] a copy set aside could not be registered (it is kept):', errorText(e)) }
    }
    try { await rename(dir, to) } catch (e) { if (registered) await rm(marker, { force: true }).catch(() => {}); throw e }
    console.warn('[market-updates] an old copy that could not be filed was set aside:', to)
  }
  /** Removes the copies set aside that are registered, still the very folder registered (device + inode) and 30 days on, then drops
   *  their registration. Not there = the registration is dropped; another folder at that name, or a registration that can't be read
   *  as one = the registration is dropped and the folder left alone; the folder can't be checked (an error other than "not there") or
   *  the registration can't be read = both stay for the next launch. Nothing is ever removed by its name (follow-up G ⑤). */
  async function sweepAside(): Promise<void> {
    for (const type of PLUGIN_TYPES) {
      const names = await readdir(join(asideRoot, type)).catch(() => [] as string[])
      for (const n of names) {
        if (!ASIDE_NAME.test(n)) continue
        const marker = join(asideRoot, type, n)
        const text = await readFile(marker, 'utf8').catch(() => null)
        if (text === null) continue
        let id: { dev: string; ino: string; at: number } | null = null
        try {
          const v = JSON.parse(text) as { dev?: unknown; ino?: unknown; at?: unknown }
          if (v && typeof v.dev === 'string' && /^\d+$/.test(v.dev) && typeof v.ino === 'string' && /^[1-9]\d*$/.test(v.ino) && typeof v.at === 'number' && Number.isFinite(v.at)) id = { dev: v.dev, ino: v.ino, at: v.at }
        } catch { /* not a registration we can read as one */ }
        const at = join(root, type, n)
        const st = await lstat(at, { bigint: true }).catch((e: NodeJS.ErrnoException) => (e?.code === 'ENOENT' ? null : undefined))
        if (st === undefined) continue
        const same = (s: { dev: bigint; ino: bigint; isDirectory(): boolean } | null) => !!s && !!id && s.isDirectory() && String(s.dev) === id.dev && String(s.ino) === id.ino
        if (same(st)) {
          if (now() - id!.at < ASIDE_KEEP_MS) continue
          // Codex round 1 (P2): a folder put at that name between the check above and the removal would have gone in its place. Move what
          // is there now into a private place first, check that one, remove only it; not it → moved back; can't move back = left there.
          const bin = join(asideRoot, '.sweeping')
          const moved = join(bin, `${type}-${randomUUID().slice(0, 8)}-${n}`)
          if (!await mkdir(bin, { recursive: true }).then(() => rename(at, moved)).then(() => true, () => false)) continue
          const got = await lstat(moved, { bigint: true }).catch(() => undefined)
          if (got === undefined || !same(got)) {
            // The original name may already have been restored. Only ENOENT permits a move back.
            const free = await lstat(at).then(() => false, (e: NodeJS.ErrnoException) => e?.code === 'ENOENT')
            const back = free && await rename(moved, at).then(() => true, () => false)
            if (!back) console.warn('[market-updates] a folder found at a set-aside name could not be put back; it is kept at', moved)
            if (got === undefined) continue
          } else if (!await rm(moved, { recursive: true, force: true }).then(() => true, () => false)) continue
        }
        await rm(marker, { force: true }).catch(() => {})
      }
    }
  }
  /** "Read failure ≠ empty" keeps a staged package only for a rollback's intent (and its pin) or an add-on item (the installed copy
   *  declares `extends`). An ordinary automatic update goes on as before add-ons existed: its pointer is cleared and the next check
   *  downloads it again (round 3: keeping it could swap in an old download without a fresh check). */
  const keepOnReadFailure = async (x: Entry): Promise<boolean> => {
    if (x.pendingRollback) return true
    if (x.type !== 'amadeus-plugin') return false
    const v: unknown = await readFile(join(dest(x), MARKET_MANIFEST[x.type][0]), 'utf8').then((t) => JSON.parse(t)).catch(() => null)
    return !!v && typeof v === 'object' && !Array.isArray(v) && declaresExtends(v as { extends?: unknown })
  }
  const write = (next: Entry[]) => {
    if (!stateReadable) throw new Error('install: update state unreadable')
    removed = removed.filter((r) => Date.now() - r.at < REMOVED_TTL)
    return writePrivateJson(stateFile, { autoUpdateAll, items: next, ...(removed.length ? { removed } : {}) })
  }
  const patch = (id: string, value: Partial<Entry>) => disk(async () => {
    const next = items.map((x) => x.id === id ? { ...x, ...value } : x)
    await write(next); items = next; emit()
  })
  const active = (id: string) => { const x = items.find((it) => it.id === id); return !!x && effective(x) }
  /** The staged version stays staged at this launch: the switch is on, the hold names exactly this version, not waived. */
  let addonsOn = true
  /** "Add-on tools and skills" for this launch (`addonEngineOn`); read in init with `addonsOn`, off until then. */
  let engineOn = false
  /** init has read the switch (before that, add-on packages are checked as with the switch off). */
  let addonsRead = false
  const addonHeld = (x: Entry) => marketItemAddonHeld(x, addonsOn)
  /** Fields that only mean something for the version that is staged now. */
  const NO_HOLD = { addonHold: undefined, addonHoldWaived: undefined, kindChecked: undefined, pendingDeep: undefined } as const

  /** Installed plugin folders in both plugin roots (real directories with a valid, non-core manifest). */
  async function scanInstalled(): Promise<Array<{ type: MarketPluginType; slug: string; id: string; version: string }>> {
    const out: Array<{ type: MarketPluginType; slug: string; id: string; version: string }> = []
    for (const type of PLUGIN_TYPES) {
      const base = join(o.home, MARKET_SUBDIR[type])
      const ents = await readdir(base, { withFileTypes: true }).catch(() => [])
      for (const e of ents) {
        if (!e.isDirectory() || !isSafeSlug(e.name)) continue // symlinks (development loads) are not directories here
        try { const m = await manifest(type, join(base, e.name)); out.push({ type, slug: e.name, id: m.id, version: m.version }) } catch { /* core, broken or foreign */ }
      }
    }
    return out
  }

  // ── Version store ──
  async function prune(type: MarketPluginType, slug: string): Promise<void> {
    const store = storeDir(type, slug)
    // Without the current version or the ordering, we cannot tell which copies exceed the cap.
    const current = await manifest(type, dest({ type, slug }), true).then((m) => m.version, (e) => pluginReadFailed(e) ? null : undefined)
    if (current === null) return
    const ents = await readdir(store, { withFileTypes: true }).catch(() => [])
    const versions = await Promise.all(ents.filter((e) => e.isDirectory() && isKeepableVersion(e.name))
      .map(async (e) => ({ version: e.name, at: (await stat(join(store, e.name))).mtimeMs }))).catch(() => null)
    if (!versions) return
    const older = versions.filter((v) => !current || compareMarketVersions(v.version, current) !== 0).sort((a, b) => b.at - a.at)
    for (const v of older.slice(KEPT_VERSIONS)) await rm(join(store, v.version), { recursive: true, force: true })
  }
  /** Move a complete package directory into the store as `version` (newest copy wins). `spaced`: the copy's manifest wrote its version
   *  with stray spaces. Report a confirmed collision during recovery, leaving both copies in place until a swap needs the path. */
  async function stash(type: MarketPluginType, slug: string, dir: string, version: string, opts: { spaced?: boolean; recovering?: boolean } = {}): Promise<void | 'deferred' | VersionConflict> {
    // The same reading as the version check (compareMarketVersions trims): "1.0.0 " passed it, so it is kept as 1.0.0, not deleted (round 3)
    version = typeof version === 'string' ? version.trim() : version
    if (!isKeepableVersion(version)) { await rm(dir, { recursive: true, force: true }); return }
    const store = storeDir(type, slug), at = join(store, version), was = join(store, `.old-${randomUUID()}`)
    if (opts.spaced) {
      const slot = await slotOf(at)
      if (slot === 'unknown') return 'deferred'
      if (slot === 'taken' && (await inspectCopy(type, at)).version === version) {
        if (opts.recovering) return { conflictVersion: version }
        await setAside(type, slug, dir, 'keep')
        return
      }
    }
    await mkdir(store, { recursive: true })
    // Keep the existing copy until the replacement is in place; a failure leaves `dir` for the next startup.
    let had = false
    try { await rename(at, was); had = true } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e }
    try { await rename(dir, at) } catch (e) { if (had) await rename(was, at).catch(() => {}); throw e }
    if (had) await rm(was, { recursive: true, force: true }).catch(() => {})
    const now = new Date(); await utimes(at, now, now).catch(() => {})
    await prune(type, slug)
  }
  /** A rollback interrupted between its two renames leaves `.swap-*` in the store: put the live folder back. */
  async function recoverSwaps(): Promise<void> {
    for (const type of PLUGIN_TYPES) {
      const slugs = await readdir(join(versionsRoot, type), { withFileTypes: true }).catch(() => [])
      for (const s of slugs) {
        if (!s.isDirectory() || !isSafeSlug(s.name)) continue
        const store = storeDir(type, s.name), target = dest({ type, slug: s.name })
        for (const e of await readdir(store, { withFileTypes: true }).catch(() => [])) {
          if (!e.isDirectory() || !/^\.(swap|old|copy)-/.test(e.name)) continue
          const dir = join(store, e.name)
          try {
            if (e.name.startsWith('.swap-')) {
              const live = await slotOf(target)
              if (live === 'unknown') continue
              if (live === 'free') { await rename(dir, target); continue }
              const m = await manifest(type, dir, true)
              await stash(type, s.name, dir, m.version, { spaced: spacedVersion.has(m), recovering: true })
              continue
            }
            // `.old-*` is a kept copy whose replacement never landed; `.copy-*` an unfinished copy.
            // A code-less add-on fails manifest() here (before the switch is read): it is filed by the version its raw manifest names.
            // (a read error = don't know: the copy waits for the next launch, it used to be removed as unreadable — Codex round 1)
            const was = e.name.startsWith('.old-') ? (await inspectCopy(type, dir)).version : undefined
            // Only a slot that is not there is free; can't check it this time = the copy waits for the next launch (follow-up G ②)
            const slot = was ? await slotOf(join(store, was)) : 'taken'
            if (slot === 'unknown') continue
            if (was && slot === 'free') await rename(dir, join(store, was))
            else await rm(dir, { recursive: true, force: true })
          } catch (err) { console.warn('[market-updates] recover version store:', errorText(err)) }
        }
      }
    }
  }
  /** 'within' / 'over' the cap; a folder that can't be walked throws (callers decide whether that is "skip" or "stop"). */
  async function sizeWithin(dir: string, cap: number): Promise<'within' | 'over'> {
    let total = 0
    const walk = async (d: string): Promise<boolean> => {
      for (const e of await readdir(d, { withFileTypes: true })) {
        const p = join(d, e.name)
        if (e.isDirectory()) { if (!await walk(p)) return false }
        else if (e.isFile()) { total += (await stat(p)).size; if (total > cap) return false }
      }
      return true
    }
    return (await walk(dir)) ? 'within' : 'over'
  }
  /** Copy the live package into the store (the live folder stays). Skips a version already kept, unless `replace`
   *  (a locally adapted add-on: its copy wins over the one kept under the same version number, like `stash`).
   *  With `replace` a folder that can't be walked throws instead of being skipped. */
  async function copyIntoStore(type: MarketPluginType, slug: string, dir: string, version: string, replace = false): Promise<'kept' | 'exists' | 'too-big' | 'version' | 'unreadable'> {
    if (!isKeepableVersion(version)) return 'version'
    const store = storeDir(type, slug), at = join(store, version)
    // Still unknown after retrying: try the ordinary rename below. It cannot replace a non-empty directory.
    if (!replace) {
      let slot = await slotOf(at)
      for (let i = 0; slot === 'unknown' && i < SLOT_RETRIES; i++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
        slot = await slotOf(at)
      }
      if (slot === 'taken') return 'exists'
    }
    const size = await sizeWithin(dir, LOCAL_COPY_CAP).catch((e) => { if (replace) throw e; return 'unreadable' as const })
    if (size !== 'within') return size === 'over' ? 'too-big' : 'unreadable'
    const tmp = join(store, `.copy-${randomUUID()}`)
    await mkdir(store, { recursive: true })
    try {
      await cp(dir, tmp, { recursive: true, verbatimSymlinks: true })
      if (replace) await stash(type, slug, tmp, version)
      else {
        await rename(tmp, at)
        const now = new Date(); await utimes(at, now, now).catch(() => {})
      }
    } finally { await rm(tmp, { recursive: true, force: true }).catch(() => {}) }
    await prune(type, slug)
    return 'kept'
  }
  async function readKept(type: MarketPluginType, slug: string): Promise<KeptPluginVersion[]> {
    const store = storeDir(type, slug)
    const current = await manifest(type, dest({ type, slug })).then((m) => m.version, () => undefined)
    const ents = await readdir(store, { withFileTypes: true }).catch(() => [])
    const out: Array<KeptPluginVersion & { at: number }> = []
    for (const e of ents) {
      if (!e.isDirectory() || !isKeepableVersion(e.name) || (current && compareMarketVersions(e.name, current) === 0)) continue
      try {
        const m = await manifest(type, join(store, e.name))
        if (m.version !== e.name) continue
        let compatible = true
        try { await assertCompatible(type, m, join(store, e.name)) } catch { compatible = false }
        out.push({ version: e.name, compatible, at: (await stat(join(store, e.name))).mtimeMs })
      } catch { /* incomplete copy */ }
    }
    return out.sort((a, b) => b.at - a.at).map(({ at, ...v }) => ({ ...v, keptAt: Math.round(at) }))
  }
  async function refresh(): Promise<void> {
    const installed = await scanInstalled()
    local = installed.filter((x) => !items.some((it) => it.type === x.type && it.slug === x.slug))
      .map((x) => ({ ...x }))
    kept.clear()
    for (const x of [...items, ...local]) kept.set(key(x.type, x.slug), await readKept(x.type, x.slug))
  }

  /** Recovery must finish before activation can reuse the .previous name. Keep the pending update on any uncertain read. */
  async function recoverPrevious(x: Entry, backup: string, target: string): Promise<'ready' | 'deferred' | VersionConflict> {
    const previous = await slotOf(backup)
    if (previous === 'free') return 'ready'
    if (previous === 'unknown') return 'deferred'
    const live = await slotOf(target)
    if (live === 'unknown') return 'deferred'
    if (live === 'free') { await rename(backup, target); return 'ready' }

    const { m, version, spaced } = await inspectCopy(x.type, backup)
    const slot = version && isKeepableVersion(version) ? await slotOf(join(storeDir(x.type, x.slug), version)) : 'free'
    if (slot === 'unknown') return 'deferred'
    // The gate reads the existing root. Any filesystem error here means the engine-half check is inconclusive.
    const gate = m && await assertCompatible(x.type, m, backup, true).then(
      () => 'pass', (e: NodeJS.ErrnoException) => e?.code ? 'unknown' : 'blocked',
    )
    if (gate === 'unknown') return 'deferred'
    if (m && gate === 'pass') {
      const result = await stash(x.type, x.slug, backup, m.version, { spaced, recovering: true })
      if (result === 'deferred') return result
      if (result) return !addonsOn && x.pendingVersion && !x.pendingRollback ? result : 'deferred'
    } else if (version && slot === 'free') {
      await stash(x.type, x.slug, backup, version)
    } else if (!m && version) {
      if (spaced) return 'deferred'
      // Preserve the normal swap path for an exact version match. The code-less copy stays outside the sweep.
      await setAside(x.type, x.slug, backup, 'keep')
    } else {
      await setAside(x.type, x.slug, backup, 'expire')
    }
    return 'ready'
  }

  async function init(): Promise<void> {
    try {
      const data = JSON.parse(await readFile(stateFile, 'utf8'))
      if (!Array.isArray(data.items)) throw new Error('Invalid market update state')
      autoUpdateAll = data.autoUpdateAll !== false
      removed = (Array.isArray(data.removed) ? data.removed : []).filter((r: Removed) => r && typeof r.id === 'string' && pluginType(r.type) && isSafeSlug(r.slug) && typeof r.at === 'number')
        .map((r: Removed): Removed => ({ id: r.id, type: r.type, slug: r.slug, at: r.at, ...(typeof r.autoUpdate === 'boolean' ? { autoUpdate: r.autoUpdate } : {}), ...(isKeepableVersion(trimV(r.pinnedVersion)) ? { pinnedVersion: trimV(r.pinnedVersion) } : {}), ...(typeof r.holdOnAddonMismatch === 'boolean' ? { holdOnAddonMismatch: r.holdOnAddonMismatch } : {}) }))
      items = data.items.filter((x: Entry) => x && typeof x.id === 'string' && typeof x.name === 'string' && pluginType(x.type) && isSafeSlug(x.slug))
        .map((x: Entry): Entry => ({
          ...x,
          // versions written by an older build with stray spaces read as the manifest check reads them now (trimmed)
          ...(typeof x.pendingVersion === 'string' ? { pendingVersion: x.pendingVersion.trim() } : {}),
          autoUpdate: typeof x.autoUpdate === 'boolean' ? x.autoUpdate : undefined,
          pinnedVersion: isKeepableVersion(trimV(x.pinnedVersion)) ? trimV(x.pinnedVersion) : undefined,
          pendingRollback: x.pendingRollback === true ? true : undefined,
          // Unknown shapes are "no choice / no hold" (an older build may also have written neither).
          holdOnAddonMismatch: typeof x.holdOnAddonMismatch === 'boolean' ? x.holdOnAddonMismatch : undefined,
          addonHold: trimHold(parseMarketAddonHold(x.addonHold)),
          addonHoldWaived: isKeepableVersion(trimV(x.addonHoldWaived)) ? trimV(x.addonHoldWaived) : undefined,
          kindChecked: isKeepableVersion(trimV(x.kindChecked)) ? trimV(x.kindChecked) : undefined,
          phase: 'idle',
        }))
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') { stateReadable = false; throw e }
    }
    await recoverSwaps()
    // Read the desktop startup value once. An unavailable value leaves add-on holds inactive.
    try { addonsOn = o.addonsOn ? (await o.addonsOn()) === true : true } catch { addonsOn = false }
    try { engineOn = addonsOn && !!o.addonEngineOn && (await o.addonEngineOn()) === true } catch { engineOn = false }
    addonsRead = true
    // Activation happens before engine/renderer discovery. Keep a recoverable old directory until commit.
    for (const x of items) {
      const target = dest(x), backup = join(root, x.type, `.${x.slug}.previous`)
      try {
        const recovery = await recoverPrevious(x, backup, target).catch((e) => {
          if (!pluginReadFailed(e)) throw e
          console.warn('[market-updates] recover previous:', errorText(e))
          return 'deferred' as const
        })
        if (recovery === 'deferred') { x.phase = x.pendingVersion ? 'staged' : 'idle'; continue }
        // "Plugin add-ons" is off at this launch and the staged package is an add-on that passes with it on: defer, don't discard —
        // the package, its version, a rollback's intent and the pin all stay; the next launch with the switch on goes on (R1 P1-3).
        // Its manifest unreadable this time (a read error) waits the same way, but only for a rollback or an add-on item; an ordinary
        // automatic update and a bad file go on exactly as before add-ons existed.
        // A2 (follow-up G): the probe's read error is this pass's read of the staged package — it is not read again further down (a
        // one-shot error used to fail the probe and then pass the second read: the update went in without a fresh check). It stands where
        // the code before add-ons first read the package, so a pin, a paused source or a hold still come first, exactly as before.
        let probeFailed: unknown
        if (x.pendingVersion && !addonsOn) {
          const probe = await addonWaitsForSwitch(x)
          if (probe === 'wait') { x.phase = 'staged'; continue }
          if (typeof probe === 'object') {
            if (await keepOnReadFailure(x)) { x.phase = 'staged'; continue }
            probeFailed = probe.unknown
          }
        }
        // "Plugin add-ons" on, "Add-on tools and skills" off: a staged add-on that carries tools or skills waits the same way (only a clear
        // 'wait'; a read error here goes on to the read below, exactly as before the switch existed)
        else if (x.pendingVersion && !engineOn && (await addonWaitsForSwitch(x)) === 'wait') { x.phase = 'staged'; continue }
        const old = await manifest(x.type, target)
        x.installedVersion = old.version
        // A hold / waiver only ever applies to the version that is staged now (a newer download voided it).
        if (x.addonHold && x.addonHold.version !== x.pendingVersion) x.addonHold = undefined
        if (x.addonHoldWaived && x.addonHoldWaived !== x.pendingVersion) x.addonHoldWaived = undefined
        // A pin outranks an update downloaded before it was set.
        if (x.pendingVersion && x.pinnedVersion && !x.pendingRollback) {
          await rm(pending(x), { recursive: true, force: true }); x.pendingVersion = undefined; Object.assign(x, NO_HOLD); x.phase = 'current'; continue
        }
        // Its store source was removed or switched off after the download, or the source table can't be read
        // ("don't know" is not "gone"): don't swap it in, and don't delete it either. An explicit rollback still goes through.
        // Same path for "Hold updates when an add-on won't match": the main window recorded, last run, that add-ons stop on
        // this version. Not re-judged here (no window exists yet); only the recorded version counts.
        if (x.pendingVersion && !x.pendingRollback && (o.paused?.(x.id) || addonHeld(x))) { x.phase = 'staged'; continue }
        if (!x.pendingVersion) continue
        if (probeFailed) throw probeFailed
        await checkHealthStoreDirectory(x.slug, pending(x))
        const next = await manifest(x.type, pending(x))
        if (compareMarketVersions(next.version, old.version) === 0) {
          await rm(pending(x), { recursive: true, force: true }); x.pendingVersion = undefined; x.pendingRollback = undefined; Object.assign(x, NO_HOLD); x.phase = 'current'; continue
        }
        await validate(x, old, next, pending(x), x.pendingRollback)
        if (next.version !== x.pendingVersion) throw new Error('install: pending version mismatch')
        // An add-on version swaps in only if it passed the manual install's kind gate when it was staged (R1 P0-4; init runs before
        // any window, it does not ask the Store). Staged without it (an older build): keep the installed version, drop the staged
        // package; the next check downloads it again through the gate. A rollback is the user's pick of a kept version: not asked.
        if (o.assertAddonKind && x.type === 'amadeus-plugin' && addonsOn && !x.pendingRollback && declaresExtends(next as { extends?: unknown }) && x.kindChecked !== x.pendingVersion) {
          await rm(pending(x), { recursive: true, force: true }); x.pendingVersion = undefined; Object.assign(x, NO_HOLD); x.phase = 'idle'; continue
        }
        // Same home/filesystem, atomic names. Plugin settings/data live outside these package roots.
        await mkdir(join(root, x.type), { recursive: true })
        try {
          if (recovery !== 'ready') await setAside(x.type, x.slug, backup, 'keep')
          const record = x.type === 'amadeus-plugin' ? await invalidateStoreDeep(o.home, x.slug) : undefined
          const receipt = !x.pendingRollback && record?.id === next.id ? readStoreDeep(x.pendingDeep, x.slug, next.id) : undefined
          await rename(target, backup)
          try { await rename(pending(x), target) }
          catch (e) { await rename(backup, target); throw e }
          if (receipt && receipt.itemId === x.id && receipt.approval.addonVersion === next.version &&
              receipt.approval.packageDigest === await addonFolderDigest(target)) {
            await writePluginInstallRecord(o.home, { dir: x.slug, id: next.id, source: 'store', deep: receipt })
              .catch(e => console.warn('[market-updates] deep review unavailable:', errorText(e)))
          }
        } catch (e) {
          // A busy folder is worth retrying at the next launch; keep the staged package and its intent.
          x.phase = 'error'; x.error = errorText(e); continue
        }
        x.installedVersion = next.version; x.pendingVersion = undefined; x.pendingRollback = undefined; Object.assign(x, NO_HOLD); x.phase = 'current'; x.error = undefined
        // The displaced live copy may also match the slot we just protected. Keep it outside the sweep too.
        const keepOld = recovery !== 'ready' && recovery.conflictVersion === old.version
          ? setAside(x.type, x.slug, backup, 'keep')
          : stash(x.type, x.slug, backup, old.version, { spaced: spacedVersion.has(old) })
        await keepOld.catch((e) => console.warn('[market-updates] keep old version:', errorText(e)))
      } catch (e) {
        // A read error (EIO, EACCES…: not "missing", not a bad file), in the manifest or the entry check, = don't know: for a rollback
        // (its intent and pin) or an add-on item, the staged package, intent, pin and holds all stay for the next launch (they used to
        // be cleared, leaving a pin without its rollback). An ordinary automatic update is cleared as before. 12-12 fix E, rounds 2–3
        if (x.pendingVersion && readFailure(e) && await keepOnReadFailure(x)) { x.phase = 'error'; x.error = errorText(e); continue }
        x.phase = 'error'; x.error = errorText(e); x.pendingVersion = undefined; x.pendingRollback = undefined; Object.assign(x, NO_HOLD)
      }
    }
    if (items.length) await write(items)
    await sweepAside().catch((e) => console.warn('[market-updates] set-aside copies:', errorText(e)))
    await refresh().catch((e) => console.warn('[market-updates] version store:', e))
    emit()
  }

  async function setAutoUpdate(id: string, on: boolean): Promise<MarketPluginUpdates> {
    if (typeof id !== 'string' || !id || typeof on !== 'boolean') throw new Error('invalid market update option')
    const known = items.find((x) => x.id === id)
    if (known) {
      if (on && known.pendingRollback) await rm(pending(known), { recursive: true, force: true })
      // Turning auto-update on is how a pin is released ("Resume auto-update").
      await patch(id, on ? { autoUpdate: true, pinnedVersion: undefined, ...(known.pendingRollback ? { pendingRollback: undefined, pendingVersion: undefined, phase: 'idle' as const } : {}) } : { autoUpdate: false })
      if (on && running) recheck = true
      return snapshot()
    }
    const item = await o.lookup(id)
    if (item.id !== id || !pluginType(item.type) || !isSafeSlug(item.installSlug)) throw new Error('install: not a market plugin')
    const entry = await locate(item)
    await disk(async () => {
      // Registered meanwhile (discovery, a rollback): change only the choice, never drop its pin or staged rollback.
      const now = items.find((x) => x.id === id)
      if (now) {
        const next = items.map((x) => x.id === id ? { ...x, autoUpdate: on, ...(on && !x.pendingRollback ? { pinnedVersion: undefined } : {}) } : x)
        await write(next); items = next; return
      }
      // One installed directory belongs to one marketplace identity; never auto-replace an ambiguous collision.
      if (items.some((x) => x.id !== id && x.type === entry.type && x.slug === entry.slug)) throw new Error('install: ambiguous market identity')
      const next = [...items.filter((x) => x.id !== id), { ...entry, autoUpdate: on }]
      await write(next); items = next
    })
    await refresh().catch(() => {}); emit()
    if (on && running) recheck = true
    return snapshot()
  }
  /** Find the installed folder of a store item (its category may be historically mislabeled). */
  async function locate(item: MarketUpdateItem): Promise<Entry> {
    const types: MarketPluginType[] = item.type === 'plugin' ? ['plugin', 'amadeus-plugin'] : ['amadeus-plugin', 'plugin']
    for (const type of types) {
      try {
        const x: Entry = { id: item.id, name: item.name, type, slug: item.installSlug, phase: 'idle' }
        const m = await manifest(type, dest(x))
        if (o.protectedIds().has(x.slug)) throw new Error('install: builtin')
        return { ...x, installedVersion: m.version }
      } catch { /* try the other plugin root */ }
    }
    throw new Error('install: plugin is not installed or is protected')
  }

  async function setAutoUpdateAll(on: boolean): Promise<MarketPluginUpdates> {
    if (typeof on !== 'boolean') throw new Error('invalid market update option')
    await disk(async () => { const was = autoUpdateAll; autoUpdateAll = on; try { await write(items) } catch (e) { autoUpdateAll = was; throw e } })
    emit()
    if (on && running) recheck = true
    return snapshot()
  }

  /** The remembered preferences of a plugin that was uninstalled and is now back (restored or reinstalled). */
  const takeRemoved = (id: string, type: MarketPluginType, slug: string): Removed | undefined => {
    const r = removed.find((x) => x.id === id || (x.type === type && x.slug === slug))
    if (r) removed = removed.filter((x) => x !== r)
    return r
  }

  /** Register store installs that predate this state (default on means every store plugin is a candidate). */
  async function discover(): Promise<void> {
    if (!o.catalog) return
    const unregistered = (await scanInstalled()).filter((x) => !items.some((it) => it.type === x.type && it.slug === x.slug))
    if (!unregistered.length) return
    const catalog = await o.catalog()
    const found: Entry[] = []
    for (const u of unregistered) {
      // Install folders are only unique per store item since uuid-v1 (market-<id>); older names can collide.
      const hits = catalog.filter((c) => pluginType(c.type) && c.installSlug === u.slug && typeof c.id === 'string' && c.id)
      if (hits.length !== 1 || items.some((it) => it.id === hits[0].id) || found.some((f) => f.id === hits[0].id)) continue
      found.push({ id: hits[0].id, name: hits[0].name || u.slug, type: u.type, slug: u.slug, phase: 'idle', installedVersion: u.version })
    }
    if (!found.length) return
    await disk(async () => {
      const add = found.filter((f) => !items.some((x) => x.id === f.id || (x.type === f.type && x.slug === f.slug))).map((f) => {
        // Back from the trash: keep the user's choice, and the pin when it is still the installed version.
        const r = takeRemoved(f.id, f.type, f.slug)
        return { ...f, ...(r?.autoUpdate !== undefined ? { autoUpdate: r.autoUpdate } : {}), ...(r?.holdOnAddonMismatch !== undefined ? { holdOnAddonMismatch: r.holdOnAddonMismatch } : {}), ...(r?.pinnedVersion && compareMarketVersions(r.pinnedVersion, f.installedVersion) === 0 ? { pinnedVersion: r.pinnedVersion } : {}) }
      })
      const next = [...items, ...add]
      await write(next); items = next
    })
    await refresh().catch(() => {})
  }

  function check(): Promise<void> {
    if (running) return running
    if (!stateReadable) return Promise.resolve()
    checking = true; emit()
    running = exclusive(async () => {
      await discover().catch((e) => console.warn('[market-updates] discover:', errorText(e)))
      do {
        recheck = false
        for (const remembered of [...items]) {
          if (!active(remembered.id) || o.paused?.(remembered.id)) continue
          const x = items.find((it) => it.id === remembered.id)!
          const staging = join(root, x.type, `.${x.slug}.staging-${randomUUID()}`)
          // The kind gate refused (content, or the kind can't be read): the version staged before loses its approval too
          let kindRefused = false
          try {
            await patch(x.id, { phase: 'checking', error: undefined })
            const old = await manifest(x.type, dest(x))
            const item = await o.lookup(x.id)
            if (item.id !== x.id || item.installSlug !== x.slug || !pluginType(item.type)) throw new Error('resolve: market identity changed')
            // ⑨ (follow-up G): the Store's answer is about the item, not one version: whenever this check reads its kind and it is not a
            // code kind, the version staged before loses its approval too, newer version or not (init then keeps the installed version)
            if (x.kindChecked && x.type === 'amadeus-plugin' && addonsRead && addonsOn && o.addonKindOf?.(item) === 'not-code') await patch(x.id, { kindChecked: undefined })
            const baseline = x.pendingVersion && (compareMarketVersions(x.pendingVersion, old.version) ?? 0) > 0 ? x.pendingVersion : old.version
            if ((compareMarketVersions(item.latestVersion, baseline) ?? 0) <= 0) {
              await patch(x.id, { installedVersion: old.version, phase: x.pendingVersion ? 'staged' : 'current' }); continue
            }
            if (!active(x.id)) { await patch(x.id, { phase: x.pendingVersion ? 'staged' : 'idle' }); continue }
            await patch(x.id, { phase: 'downloading', installedVersion: old.version })
            const download = await o.download(item)
            const buf = Buffer.isBuffer(download) ? download : download.buf
            const pendingDeep = Buffer.isBuffer(download) ? undefined : download.deep
            if (await detectMarketType(buf, item.type) !== x.type) throw new Error('install: plugin type changed')
            await extractZipToDir(buf, staging, MARKET_MANIFEST[x.type])
            await checkHealthStoreDirectory(x.slug, staging)
            const next = await manifest(x.type, staging)
            await validate(x, old, next, staging)
            if (compareMarketVersions(next.version, item.latestVersion) !== 0) throw new Error('install: advertised version mismatch')
            // The manual install's kind gate, under the same condition (a Forsion plugin package, "Plugin add-ons" on): a Store item
            // marked as content is never staged as code; its kind unreadable = not staged either (the installed version stays). R1 P0-4
            // The answer is about the item, not this version: a refusal also voids the approval of the version staged before, so it
            // is not swapped in at the next launch either (init drops it). Only the kind gate's own refusal does that (12-12 fix E, round 2).
            let kindChecked: string | undefined
            if (x.type === 'amadeus-plugin' && addonsRead && addonsOn && o.assertAddonKind) {
              try { await o.assertAddonKind(x.id, buf) } catch (e) { kindRefused = true; throw e }
              kindChecked = next.version
            }
            if (!active(x.id) || o.paused?.(x.id)) { await patch(x.id, { phase: x.pendingVersion ? 'staged' : 'idle' }); continue }
            // Save a complete package under a fresh directory, then publish the state pointer atomically.
            const previous = `${pending(x)}.old-${randomUUID()}`
            let had = false
            try { await rename(pending(x), previous); had = true } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e }
            try {
              await rename(staging, pending(x))
              // A hold / waiver was for the version staged before: void (the main window re-checks the new one).
              await patch(x.id, { phase: 'staged', pendingVersion: next.version, ...NO_HOLD, pendingDeep, ...(kindChecked ? { kindChecked } : {}) })
            } catch (e) {
              await rm(pending(x), { recursive: true, force: true }).catch(() => {})
              if (had) await rename(previous, pending(x))
              throw e
            }
            if (had) await rm(previous, { recursive: true, force: true })
          } catch (e) { await patch(x.id, { phase: 'error', error: errorText(e), ...(kindRefused ? { kindChecked: undefined } : {}) }) }
          finally { await rm(staging, { recursive: true, force: true }).catch(() => {}) }
        }
      } while (recheck)
    }).finally(() => { checking = false; running = undefined; emit() })
    return running
  }

  // ── Calls below run inside `exclusive` (the caller holds it), like manual installation. ──

  /** Before a manual install overwrites the folder in place, keep the version that is there now.
   *  `replace`: the installed copy was adapted on this device (plugin add-ons) — it replaces a copy already kept under the
   *  same version number (otherwise the adapted one would be lost to the Store original). With `replace` the copy is kept
   *  or the install stops (nothing has been overwritten yet), except under the two rules that never keep a copy (over
   *  LOCAL_COPY_CAP, or a version that can't name a store folder): those go on as before and say so (the adapted copy is
   *  still in its adaptation job's `copy` folder). Without `replace`, the installer checks the returned reason before extraction. */
  async function keepBeforeInstall(type: string, slug: string, incoming?: string | null, replace = false): Promise<KeepBeforeResult> {
    const stop = (why: string): never => { throw new Error(`install: the adapted copy could not be kept: ${why}`) }
    if (!pluginType(type) || !isSafeSlug(slug)) return replace ? stop('not a Store plugin folder') : { kept: false, why: 'not-installed' }
    const dir = dest({ type, slug })
    let m: Manifest | null
    if (replace) {
      try { m = await manifest(type, dir) } catch (e) {
        // the manifest reads but its version can't name a store folder: a rule, not a failure
        const raw: unknown = await readFile(join(dir, MARKET_MANIFEST[type][0]), 'utf8').then((t) => JSON.parse(t)).catch(() => null)
        if (raw && typeof raw === 'object' && !isKeepableVersion((raw as { version?: unknown }).version)) m = null
        else return stop(errorText(e))
      }
      if (!m) { console.warn(`[market-updates] the adapted copy of ${slug} is not kept (its version can't be kept); it is still in its adaptation job`); return { kept: false, why: 'version' } }
    } else {
      try { m = await manifest(type, dir, true) } catch (e) {
        return { kept: false, why: pluginReadFailed(e) ? 'unreadable' : 'not-installed' }
      }
    }
    if (incoming && compareMarketVersions(m.version, incoming) === 0) return replace ? stop('it has the same version as the package') : { kept: false, why: 'same-version' }
    let r: Awaited<ReturnType<typeof copyIntoStore>>
    try { r = await copyIntoStore(type, slug, dir, m.version, replace) } catch (e) {
      if (replace) return stop(errorText(e))
      console.warn('[market-updates] keep before install:', errorText(e))
      return { kept: false, why: 'failed' }
    }
    if (r === 'kept') return { kept: true }
    if (replace && r !== 'too-big' && r !== 'version') return stop(r)
    if (replace) console.warn(`[market-updates] the adapted copy of ${slug} is not kept (${r === 'too-big' ? 'larger than the version store keeps' : 'its version can\'t be kept'}); it is still in its adaptation job`)
    return { kept: false, why: r }
  }

  /** A manual install from the store: remember the identity; installing an older version pins it. */
  async function recordInstall(r: { id: string; name?: string; type: string; slug: string; pinned: boolean }): Promise<void> {
    if (!pluginType(r.type) || !isSafeSlug(r.slug)) return
    const type = r.type
    const m = await manifest(type, dest({ type, slug: r.slug })).catch(() => null)
    for (const x of items.filter((it) => it.type === type && it.slug === r.slug)) await rm(pending(x), { recursive: true, force: true })
    if (stateReadable) await disk(async () => {
      const others = items.filter((x) => x.type === type && x.slug === r.slug && x.id !== r.id)
      const reset = (x: Entry): Entry => ({ ...x, pendingVersion: undefined, pendingRollback: undefined, ...NO_HOLD, phase: 'idle', error: undefined })
      let next = items.map((x) => others.includes(x) ? reset(x) : x)
      if (m && !others.length) {
        const before = next.find((x) => x.id === r.id)
        const back = before ? undefined : takeRemoved(r.id, type, r.slug)
        const entry: Entry = {
          ...(back?.autoUpdate !== undefined ? { autoUpdate: back.autoUpdate } : {}),
          ...(back?.holdOnAddonMismatch !== undefined ? { holdOnAddonMismatch: back.holdOnAddonMismatch } : {}),
          ...before, id: r.id, name: r.name || before?.name || r.slug, type, slug: r.slug, installedVersion: m.version, phase: 'current',
          pendingVersion: undefined, pendingRollback: undefined, ...NO_HOLD, error: undefined,
          // Still pinned after a manual install: the pin follows what is installed until auto-update is resumed.
          pinnedVersion: r.pinned || before?.pinnedVersion ? m.version : undefined,
        }
        next = [...next.filter((x) => x.id !== r.id), entry]
      }
      await write(next); items = next
    })
    // The copy made before the install was spared as "current"; now that the new version is live, trim to 2.
    await prune(type, r.slug).catch(() => {})
    await refresh().catch(() => {}); emit()
  }

  /** Swap the installed package with a kept version. Market plugins become pinned at that version. */
  async function rollback(type: string, slug: string, version: string, market?: { id: string; name?: string }): Promise<PluginRollbackResult> {
    if (!pluginType(type) || !isSafeSlug(slug) || !isKeepableVersion(version)) throw new Error('rollback: invalid target')
    const target = dest({ type, slug }), store = storeDir(type, slug), stored = join(store, version)
    // A store plugin the catalog has not matched yet (offline, ambiguous name): register the identity the store page
    // knows, so the pin is persisted and a later discovery does not update it back.
    if (market && typeof market.id === 'string' && market.id && !items.some((it) => it.type === type && it.slug === slug) && stateReadable) {
      const m = await manifest(type, target)
      await disk(async () => {
        if (items.some((it) => it.id === market.id || (it.type === type && it.slug === slug))) return
        const next = [...items, { id: market.id, name: market.name || slug, type, slug, phase: 'idle' as const, installedVersion: m.version }]
        await write(next); items = next
      })
    }
    const x = items.find((it) => it.type === type && it.slug === slug)
    const old = await manifest(type, target)
    if (compareMarketVersions(old.version, version) === 0) throw new Error('rollback: already installed')
    await checkHealthStoreDirectory(slug, stored)
    const next = await manifest(type, stored).catch(() => { throw new Error('rollback: version not kept') })
    if (next.version !== version || next.id !== await installedAs(type, slug, old)) throw new Error('install: plugin identity changed') // both trimmed by manifest()
    await assertCompatible(type, next, stored)
    // Persist the pin (and drop any staged update) before touching the live folder, so no later check undoes it.
    const before = x ? { pinnedVersion: x.pinnedVersion } : null
    if (x) {
      if (!x.pendingRollback) await rm(pending(x), { recursive: true, force: true })
      await patch(x.id, { pinnedVersion: version, ...(x.pendingRollback ? {} : { pendingVersion: undefined, ...NO_HOLD, phase: 'current' as const }), error: undefined })
    }
    const aside = join(store, `.swap-${randomUUID()}`)
    let deferred = false
    try {
      if (type === 'amadeus-plugin') await invalidateStoreDeep(o.home, slug)
      try { await rename(target, aside) } catch (e) {
        // Windows: a loaded native module keeps the folder busy. Stage it and swap at the next launch.
        if (!x || !['EPERM', 'EBUSY', 'EACCES'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e
        deferred = true
      }
      if (!deferred) {
        try { await rename(stored, target) } catch (e) { await rename(aside, target); throw e }
      } else {
        // Publish a complete copy under the pending name; the previous staged package stays until then.
        const tmp = `${pending(x!)}.rb-${randomUUID()}`, prev = `${pending(x!)}.old-${randomUUID()}`
        await mkdir(join(root, type), { recursive: true })
        try {
          await cp(stored, tmp, { recursive: true, verbatimSymlinks: true })
          let had = false
          try { await rename(pending(x!), prev); had = true } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e }
          try {
            await rename(tmp, pending(x!))
            await patch(x!.id, { pendingVersion: version, pendingRollback: true, ...NO_HOLD, phase: 'staged' })
          } catch (e) {
            await rm(pending(x!), { recursive: true, force: true }).catch(() => {})
            if (had) await rename(prev, pending(x!)).catch(() => {})
            throw e
          }
          if (had) await rm(prev, { recursive: true, force: true }).catch(() => {})
        } finally { await rm(tmp, { recursive: true, force: true }).catch(() => {}) }
      }
    } catch (e) {
      if (x && before) await patch(x.id, { pinnedVersion: before.pinnedVersion }).catch(() => {})
      throw e
    }
    if (!deferred) {
      if (x) await patch(x.id, { installedVersion: version, pendingVersion: undefined, pendingRollback: undefined, ...NO_HOLD, phase: 'current' })
      // A failed move leaves `.swap-*` in the store; startup files it as a kept version.
      await stash(type, slug, aside, old.version, { spaced: spacedVersion.has(old) }).catch((e) => console.warn('[market-updates] keep replaced version:', errorText(e)))
      if (x?.pendingRollback) await rm(pending(x), { recursive: true, force: true }).catch(() => {})
    }
    await refresh().catch(() => {}); emit()
    return { ok: true, type, slug, version, ...(deferred ? { deferred } : {}) }
  }

  /** Hand-copied plugins: keep a copy of each version that shows up, so a later replacement can be undone. */
  async function keepLocalVersions(): Promise<void> {
    // Store installs from before this state file are not "hand-copied": recognise them first so they are not copied.
    if (stateReadable) await discover().catch((e) => console.warn('[market-updates] discover:', errorText(e)))
    await refresh()
    for (const x of local) await copyIntoStore(x.type, x.slug, dest(x), x.version).catch((e) => console.warn('[market-updates] keep local version:', errorText(e)))
    await refresh(); emit()
  }

  /** Manual installation/uninstallation shares the same package mutation queue as automatic downloads. */
  async function forget(type: string, slug: string, remove = true): Promise<void> {
    const hits = items.filter((x) => x.type === type && x.slug === slug)
    for (const x of hits) await rm(pending(x), { recursive: true, force: true })
    if (remove && pluginType(type) && isSafeSlug(slug)) await rm(storeDir(type, slug), { recursive: true, force: true })
    if (hits.length && stateReadable) await disk(async () => {
      if (remove) for (const h of hits) if (h.autoUpdate !== undefined || h.pinnedVersion || h.holdOnAddonMismatch !== undefined) {
        removed = [...removed.filter((r) => r.id !== h.id), { id: h.id, type: h.type, slug: h.slug, at: Date.now(), ...(h.autoUpdate !== undefined ? { autoUpdate: h.autoUpdate } : {}), ...(h.pinnedVersion ? { pinnedVersion: h.pinnedVersion } : {}), ...(h.holdOnAddonMismatch !== undefined ? { holdOnAddonMismatch: h.holdOnAddonMismatch } : {}) }]
      }
      const next = remove ? items.filter((x) => !hits.some((h) => h.id === x.id)) : items.map((x) => hits.some((h) => h.id === x.id) ? { ...x, pendingVersion: undefined, pendingRollback: undefined, ...NO_HOLD, phase: 'idle' as const, error: undefined } : x)
      await write(next); items = next
    })
    await refresh().catch(() => {}); emit()
  }
  // ── Plugin add-ons phase 2 step 3: hold a staged version when add-ons will stop on it (see the file header) ──

  /** Change one known item inside the disk queue, deciding from its state at that moment (`change` returns null = leave it). */
  async function patchKnown(id: string, change: (x: Entry) => Partial<Entry> | null): Promise<MarketPluginUpdates> {
    if (typeof id !== 'string' || !id) throw new Error('invalid market update option')
    if (!items.some((x) => x.id === id)) throw new Error('install: not a market plugin')
    let wrote = false
    await disk(async () => {
      const x = items.find((it) => it.id === id)
      const value = x ? change(x) : null
      if (!x || !value) return
      const next = items.map((it) => it.id === id ? { ...it, ...value } : it)
      await write(next); items = next; wrote = true
    })
    if (wrote) emit()
    return snapshot()
  }
  /** The user's switch. Turning it off drops a hold at once (no version is held while it is off). */
  async function setHoldOnAddonMismatch(id: string, on: boolean): Promise<MarketPluginUpdates> {
    if (typeof on !== 'boolean') throw new Error('invalid market update option')
    return patchKnown(id, (x) => x.holdOnAddonMismatch === on && (on || !x.addonHold) ? null : on ? { holdOnAddonMismatch: true } : { holdOnAddonMismatch: false, addonHold: undefined })
  }
  /** The main window's conclusion for the staged version. Kept only while it still matches what is staged and allowed;
   *  otherwise refused quietly (the snapshot shows nothing was held). `null` = no add-on will stop any more: release. */
  async function setAddonHold(id: string, raw: unknown): Promise<MarketPluginUpdates> {
    const hold = raw === null ? null : parseMarketAddonHold(raw)
    if (raw !== null && !hold) throw new Error('invalid add-on hold')
    return patchKnown(id, (x) => {
      if (!hold) return x.addonHold ? { addonHold: undefined } : null
      if (x.holdOnAddonMismatch !== true || !x.pendingVersion || x.pendingRollback || hold.version !== x.pendingVersion || x.addonHoldWaived === hold.version) return null
      if (x.addonHold && JSON.stringify(x.addonHold.addons) === JSON.stringify(hold.addons) && x.addonHold.version === hold.version) return null
      return { addonHold: hold }
    })
  }
  /** "Update anyway": forget the hold for this staged version; it swaps in at the next launch. */
  async function updateAnyway(id: string, version: string): Promise<MarketPluginUpdates> {
    if (!isKeepableVersion(version)) throw new Error('invalid market update option')
    return patchKnown(id, (x) => x.pendingVersion === version && !x.pendingRollback && (x.addonHold || x.addonHoldWaived !== version) ? { addonHold: undefined, addonHoldWaived: version } : null)
  }
  /** The staged Forsion plugin of one store item, read-only: manifest (installed-plugin sanitizer), app gate, CHANGELOG head.
   *  Only the package at this item's staging path; never a path from the caller. null = nothing staged / can't tell. */
  async function stagedPlugin(id: string): Promise<StagedPluginInfo | null> {
    const x = typeof id === 'string' ? items.find((it) => it.id === id) : undefined
    if (!x || x.type !== 'amadeus-plugin' || !x.pendingVersion) return null
    const dir = pending(x), version = x.pendingVersion
    try {
      // a link anywhere on the way (staging root, type folder, package) is not a staged package: read nothing outside it
      for (const d of [root, join(root, x.type), dir]) if (!(await lstat(d)).isDirectory()) return null
      const file = join(dir, MARKET_MANIFEST[x.type][0])
      if (!(await lstat(file)).isFile()) return null
      const m = JSON.parse(await readFile(file, 'utf8'))
      if (!m || typeof m !== 'object' || Array.isArray(m) || typeof m.version !== 'string' || m.version.trim() !== version) return null // mid-swap or replaced: unknown
      let gate: StagedPluginInfo['gate'] = gatePluginManifest(m, o.appVersion)
      if (!gate) { try { assertMarketplaceRequirements(m, o.appVersion, platform) } catch { gate = 'requirements' } }
      const f = installedPluginFields(m, x.slug)
      const log = join(dir, 'CHANGELOG.md')
      // optional: an unreadable changelog never makes the manifest unknown
      const changelog = await lstat(log).then((st) => st.isFile() && st.size <= 512 * 1024 ? readFile(log, 'utf8') : undefined).catch(() => undefined)
      return {
        id: x.id, slug: x.slug, version, rollback: x.pendingRollback === true,
        ...(typeof m.id === 'string' && isSafeSlug(m.id) ? { manifestId: m.id } : {}),
        gate,
        manifest: { ...pluginExtensionFields(f), apiVersion: f.apiVersion, minAppVersion: f.minAppVersion, requiresPlugins: f.requiresPlugins, events: f.events, fileExtensions: f.fileExtensions, capabilities: f.capabilities },
        ...(changelog ? { changelog: changelog.slice(0, 8000) } : {}),
      }
    } catch { return null }
  }

  return { init, snapshot, setAutoUpdate, setAutoUpdateAll, check, exclusive, forget, keepBeforeInstall, recordInstall, rollback, keepLocalVersions, refresh: () => refresh().then(emit), setHoldOnAddonMismatch, setAddonHold, updateAnyway, stagedPlugin }
}
