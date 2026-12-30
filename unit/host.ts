import { memberCore } from '../desktop/shared/memberCores'
import { accountJsonRoute, accountWorkspaceRoute } from '../tangu-agent/src/contracts/accountRoutes'
import { sendNoRoute } from './noRoute'
import { dispatchTask, taskPath, validTaskRequest, visitorTasks } from './accountTasks'
import { selectPackages } from './packageProjection'
/** Basic Unit owns the listener, packages, and backend plugin lifecycle. */
import { readFile, mkdir } from 'node:fs/promises'
import { relative, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { startUnitWeb } from '../desktop/electron/unitWeb'
import { fetchSocialCard, type SocialCard } from '../desktop/shared/amadeus/socialCard'
import { seatServices } from '../desktop/shared/nativeFeatures'
import { unitProduct } from '../desktop/shared/unitProduct'
import { resolveProduct } from '../desktop/shared/product'
import basic from '../desktop/products/basic.json'
import { readPackage, type InstalledPackage, type CloudServices } from './packages'
import { startBackend, migrateBackend } from './backendRunner'
import { createAccountHttp } from './accountHttp'
import { createLocalWorkspace } from './localWorkspace'
import type { LocalRuntime, RuntimeFactory } from './runtimeTypes'
import type { BackendAccount } from './backendTypes'
import { createManagement, MANAGEMENT_PATH, type ManagementCommand } from './management'
import { OperationError, RollbackIncomplete } from './errors'
import { validateWebEntries, type WebEntry } from './webEntries'
import { cloudBundle, createCloudRuntime, DELEGATED_ADMIN_FEATURE } from './cloudHost'
import { relayedSessions } from './relayedSessions'
import { vaultConnectOf } from './notesLink'
import { memberData } from './memberData'
import { memberSpaces, type MemberSpaceProvider } from './memberSpaces'
import { memberUi } from './memberUi'
import { memberMarket } from './memberMarket'
import { accountScheduler } from './accountScheduler'
import { remoteScheduleGrant, createMemberResolver, MEMBER_ACCESS_FEATURE, type MemberAuthority, accessRefusal, createRemoteAccount, validateRemoteAccount, type RemoteAccountConfig } from './remoteAccount'
import { assertInstallDir, assertMemberWorkspace } from './config'
import { createModelTickets, deviceCredentialPath, readDeviceCredential, type ModelTickets } from './modelTickets'
import { openEnginePathToScripts } from './scriptAccess'
import { backupSettings, createVisitorBackups, type VisitorBackups } from './visitorBackups'
import { accountSandboxSettings, createAccountSandboxRelay } from './accountSandboxRelay'
export { loadPackages } from './packages'

export interface PluginInstallation { path: string; enabled?: boolean; publish?: boolean; config?: Record<string, unknown>; env?: Record<string, string> }
export interface UnitConfig {
  instanceId: string; name: string; version: string; port: number; bindHost?: string
  basePath: string; webDist: string; plugins: Array<string | PluginInstallation>
  defaultSpace?: string; dataDir?: string; workerFile?: string
  workspace?: { mode: 'local'; path?: string }
  /** relay defaults on once signed in; syncVault also publishes an existing, non-empty vault to the first account.
   *  delegatedAdmin (default off): relayed requests that carry a hub-signed operator claim with role admin get the delegated admin tier
   *  (Agent management only, everything else denied), and the Unit declares 'delegated-admin' in its relay caps.
   *  relayedSessions (default off): the signed-in account may start and continue Agent sessions through the relay. Desktops ask on
   *  their own screen before allowing that; this is for a Unit that has no screen and is only ever reached through the relay.
   *  vaultConnect 'ask': signing in does not touch the account's cloud notes; the owner connects them from the page, once, through
   *  the relay. Any other value counts as 'ask'. Absent = the vault binds at sign-in. */
  cloud?: { relay?: boolean; syncVault?: boolean; vaultConnect?: 'ask'; delegatedAdmin?: boolean; relayedSessions?: boolean }
  /** trustedKeys: ed25519 public keys (PEM) whose signed releases remote install / update accept.
   *  installDir: where install and update copy packages, relative to unit.json (default `plugins/` next to it); it must not
   *  overlap `<dataDir>/plugins` or `<dataDir>/accounts`. maxUploadMB: size cap of a package ZIP uploaded to
   *  POST /api/admin/unit/releases (default 50). */
  management?: { enabled: boolean; memberUi?: Record<string, { plugin: string; digests: Record<string, string> }>; memberPlugins?: Record<string, { plugin: string; digests: Record<string, string> }>; trustedKeys?: string[]; installDir?: string; maxUploadMB?: number }
  webEntries?: WebEntry[]
  /** Public Units only: verify Forsion logins with a Forsion server over HTTPS instead of a backend plugin authority. */
  remoteAccount?: RemoteAccountConfig
  /** Public Units only: run this package's engine runtime in multi-account mode. Signed-in visitors reach it at
   *  <base>/engine as their own account (the account id is their server user id); nobody is its owner.
   *  deviceCredential: path, relative to the data directory, of the hosted unit device credential the host writes there
   *  (`{ unitId, unitSecret, gen }`). Set, the Unit gets each visitor a model ticket from the remoteAccount server and the
   *  engine runs plugin scripts isolated from it (see modelTickets.ts). Requires remoteAccount.
   *  backup: back each visitor's account up through the account server's backup service and bring it back when they return
   *  (visitorBackups.ts: { intervalMinutes?: 15, idleMinutes?: 2, coldAfterDays?: 90 }). Requires deviceCredential.
   *  accountSandbox: {} lets the engine ask the account server for a remote sandbox for the accounts that have one there
   *  (accountSandboxRelay.ts). Requires deviceCredential. */
  visitorEngine?: { plugin: string; deviceCredential?: string; backup?: Record<string, unknown>; accountSandbox?: Record<string, unknown> }
}

/** Same rule as the engine's multi-account mode. No case folding: ids that differ only in case are refused, not merged. */
const VISITOR_ACCOUNT_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/
type Backend = Awaited<ReturnType<typeof startBackend>>
type State = 'disabled' | 'starting' | 'active' | 'stopping' | 'failed'
interface RecordState { package: InstalledPackage; installation: PluginInstallation; state: State; backend?: Backend; runtime?: LocalRuntime; mounts: string[]; unclean?: boolean }
const matches = (path: string, prefix: string) => prefix === '/' || path === prefix || path.startsWith(prefix + '/')
const pathname = (url: string | undefined) => (url || '/').split('?')[0]

export async function startBasicUnit(config: UnitConfig, managementOptions: {
  memberAuthority?: MemberAuthority
  memberSpaces?: MemberSpaceProvider
  memberScheduler?: boolean
  memberModelAutomation?: boolean
  /** Separate multi-account runtime supplied by the host. Never use the local engine as fallback. */
  memberEngine?: (user: string, path: string, signal: AbortSignal, body?: unknown, modelTicket?: string, method?: string) => Promise<Response>
  execute?: (command: ManagementCommand, authorize: () => Promise<void>) => Promise<unknown>
} = {}) {
  if (!config.instanceId || !config.name || !config.version) throw new Error('Unit identity is required')
  await readFile(resolve(config.webDist, 'index.html'))
  const dataDir = resolve(config.dataDir || resolve(homedir(), '.forsion', 'units', config.instanceId))
  await mkdir(dataDir, { recursive: true, mode: 0o700 })
  const workerFile = config.workerFile || fileURLToPath(new URL('./backendWorker.mjs', import.meta.url))
  if (config.workspace && config.workspace.mode !== 'local') throw new Error('Invalid workspace mode')
  const local = config.workspace?.mode === 'local'
  if (local && (config.remoteAccount || config.visitorEngine)) throw new Error('remoteAccount and visitorEngine require a public Unit')
  // Packages copied by install / update land here; refuse a folder that overlaps plugin or visitor data before anything starts.
  if (config.management?.installDir !== undefined) await assertInstallDir(config.management.installDir, dataDir)
  // Host-only opt-in. Neither the owner engine nor the public account provider can resolve member requests.
  if (managementOptions.memberAuthority && !local) throw new Error('Member authority requires a local Unit')
  const vaultConnect = vaultConnectOf(config.cloud)
  const members = managementOptions.memberAuthority ? createMemberResolver(managementOptions.memberAuthority) : undefined
  const remoteAccountConfig = config.remoteAccount ? validateRemoteAccount(config.remoteAccount) : undefined
  const visitorEnginePlugin = config.visitorEngine?.plugin
  if (config.visitorEngine && (typeof visitorEnginePlugin !== 'string' || !visitorEnginePlugin)) throw new Error('visitorEngine.plugin must name an installed plugin')
  // A hosted public Unit names the device credential its host writes into the data directory (modelTickets.ts). Only the Unit
  // process reads it, again before every ticket request (the host replaces it on rotation, and it may be missing for a while
  // after a restore). Declaring it turns plugin script isolation on for the engine whether or not the file is there yet; the
  // engine gets the server origin and that switch, never the credential.
  const deviceCredentialFile = config.visitorEngine?.deviceCredential === undefined ? undefined
    : deviceCredentialPath(dataDir, config.visitorEngine.deviceCredential)
  if (deviceCredentialFile && !remoteAccountConfig) throw new Error('visitorEngine.deviceCredential requires remoteAccount (the server that issues model tickets)')
  const scriptIsolation = !!deviceCredentialFile
  // Plugin scripts pass through <data>/plugins to reach their account folders: the credential must not sit under it.
  if (deviceCredentialFile && !relative(resolve(dataDir, 'plugins'), deviceCredentialFile).startsWith('..')) {
    throw new Error('visitorEngine.deviceCredential must stay outside the plugins folder, which plugin scripts pass through')
  }
  const modelTickets: ModelTickets | undefined = deviceCredentialFile && remoteAccountConfig ? await (async () => {
    const initial = await readDeviceCredential(deviceCredentialFile)
    if (initial.state === 'ok') console.log('[unit] Hosted unit device credential loaded')
    else if (initial.state === 'unreadable') console.error(`[unit] Hosted unit device credential is unreadable (${initial.reason}); visitors get no model tickets until it is repaired`)
    else console.log('[unit] Hosted unit device credential is not there yet; visitors get model tickets once it is')
    return createModelTickets({ origin: remoteAccountConfig.origin, credentialFile: deviceCredentialFile, initial })
  })() : undefined
  // With a device credential, identity lookups also say which Unit asks (the account service may stop a visitor on this Unit).
  const remoteAccount = remoteAccountConfig ? createRemoteAccount({ ...remoteAccountConfig,
    ...(modelTickets ? { deviceCredential: (options?: { reload?: boolean }) => modelTickets.credential(options) } : {}) }) : undefined
  // Per-account backups: the Unit signs and moves the bytes (it holds the credential), the engine snapshots and restores
  // behind its own host-only credential. Declared = the engine no longer creates accounts by itself.
  const backup = config.visitorEngine?.backup === undefined ? undefined : backupSettings(config.visitorEngine.backup)
  if (backup && !deviceCredentialFile) throw new Error('visitorEngine.backup requires visitorEngine.deviceCredential')
  let visitorBackups: VisitorBackups | undefined
  // Remote sandboxes for the accounts the account server allows one: the engine asks through this relay.
  const accountSandbox = config.visitorEngine?.accountSandbox === undefined ? undefined : accountSandboxSettings(config.visitorEngine.accountSandbox)
  if (accountSandbox && (!deviceCredentialFile || !remoteAccountConfig || !modelTickets)) throw new Error('visitorEngine.accountSandbox requires visitorEngine.deviceCredential')
  const sandboxRelay = accountSandbox ? await createAccountSandboxRelay({ origin: remoteAccountConfig!.origin, credential: () => modelTickets!.credential() }) : undefined
  const workspaceDir = resolve(config.workspace?.path || resolve(dataDir, 'workspace'))
  const records = new Map<string, RecordState>()
  const runtimeVault = () => [...records.values()].find((r) => usable(r) && r.runtime?.vault)?.runtime?.vault || null
  const runtimeEngine = () => [...records.values()].find((r) => usable(r) && r.runtime?.engine)?.runtime?.engine
  if (managementOptions.memberAuthority && managementOptions.memberSpaces) await assertMemberWorkspace(dataDir, workspaceDir)
  const localWorkspace = local ? await createLocalWorkspace(dataDir, workspaceDir, () => runtimeVault()?.root() || null) : null
  const prefix = config.basePath.replace(/\/$/, '') || '/'
  const protectedPaths = ['unit', 'vault', 'engine'].map((name) => (prefix === '/' ? '' : prefix) + '/' + name)
  protectedPaths.push(MANAGEMENT_PATH)
  for (const entry of config.plugins) {
    const installation = typeof entry === 'string' ? { path: entry } : { ...entry }
    const pack = await readPackage(installation.path, config.version)
    if (records.has(pack.manifest.id)) throw new Error('Duplicate plugin id')
    records.set(pack.manifest.id, { package: pack, installation, state: 'disabled', mounts: [] })
  }
  const ordered: string[] = [], spaceOwners = new Set<string>()
  const mustGet = (id: string) => {
    const r = records.get(id)
    if (!r) throw new Error(`Plugin is not installed: ${id}`)
    return r
  }
  const dependencyOrder = (replacement?: { id: string; package: InstalledPackage }) => {
    const order: string[] = [], visiting = new Set<string>()
    const visit = (id: string) => {
      if (order.includes(id)) return
      if (visiting.has(id)) throw new Error('Cyclic plugin dependency')
      visiting.add(id)
      const pack = replacement?.id === id ? replacement.package : mustGet(id).package
      for (const dep of pack.manifest.requires || []) visit(dep)
      visiting.delete(id); order.push(id)
    }
    for (const id of records.keys()) visit(id)
    return order
  }
  ordered.push(...dependencyOrder())
  const webEntries = validateWebEntries(config.webEntries, config.basePath, !!local, new Map([...records].map(([id, r]) => [id, { requires: r.package.manifest.requires, spaces: r.package.spaceIds }])))
  for (const entry of webEntries) for (const name of ['unit', 'vault', 'engine']) protectedPaths.push(entry.basePath + name)
  for (const record of records.values()) for (const id of record.package.spaceIds) {
    if (spaceOwners.has(id)) throw new Error('Duplicate Space id')
    spaceOwners.add(id)
  }
  if (config.defaultSpace && !spaceOwners.has(config.defaultSpace)) throw new Error('The default Space must be supplied by an installed plugin')
  if (visitorEnginePlugin && !records.get(visitorEnginePlugin)?.package.runtimeEntry) throw new Error('visitorEngine.plugin must name an installed plugin with a local runtime')
  // Native features belong to installed packages, never to the Basic profile.
  const validateFeatures = (replacement?: { id: string; package: InstalledPackage }) => {
    const packs = [...records.entries()].map(([id, rec]) => replacement?.id === id ? replacement.package : rec.package)
    const features = new Set(packs.flatMap((p) => p.manifest.frontend?.features || []))
    if (features.has('calendar') && !features.has('amadeus')) throw new Error('Calendar requires the Amadeus frontend')
    if (features.has('automation') && !features.has('tangu')) throw new Error('Automation requires the Tangu frontend')
    for (const pack of packs) {
      const owns = pack.manifest.frontend?.features || []
      for (const [feature, dependency] of [['calendar', 'amadeus'], ['automation', 'tangu']] as const) {
        if (!owns.includes(feature) || owns.includes(dependency)) continue
        const owner = packs.find((p) => p.manifest.frontend?.features.includes(dependency))!
        if (!pack.manifest.requires?.includes(owner.manifest.id)) throw new Error(`${feature} must require the ${dependency} package`)
      }
    }
  }
  validateFeatures()
  const usable = (rec: RecordState): boolean => rec.state === 'active'
    && (rec.package.manifest.requires || []).every((id) => usable(mustGet(id)))
  // On a local Unit the account bundle is a host service: its pages need account channels the owner's page does not have.
  const published = () => selectPackages([...records.values()].map(r => r.package), pack => {
    const record = mustGet(pack.manifest.id)
    return usable(record) && record.installation.publish !== false && !(local && cloudBundle(pack.manifest.id))
  }, pack => (pack.manifest.requires ?? []).filter(id => mustGet(id).package.manifest.frontend))
    .map(pack => mustGet(pack.manifest.id))
  const product = resolveProduct(undefined, { ...basic, market: false, onboarding: false, nativeFeatures: [] })
  // Read once from unit.json at start; there is no runtime path that changes it, so the relay caps never need capsChanged().
  const delegatedAdmin = () => local && config.cloud?.delegatedAdmin === true
  const capabilities = (visible = published()): CloudServices => {
    const services: CloudServices = {}
    if (local) return services
    for (const rec of visible) Object.assign(services, rec.package.manifest.frontend?.services)
    // A cloud adapter is only usable with an active authority on this Unit.
    const account = accountProvider()?.account
    if (!account?.metadata) return {}
    for (const [id, service] of Object.entries(services)) {
      const base = account.metadata.apiBase.replace(/\/$/, '')
      if (service.apiBase !== base && !service.apiBase.startsWith(base + '/')) delete services[id as keyof CloudServices]
    }
    return services
  }
  const entryRecords = (entry: WebEntry) => [...records.entries()].filter(([id, r]) => entry.plugins.includes(id) && usable(r)).map(([, r]) => r)
  const entryProducts = new Map(webEntries.map((entry) => [entry, resolveProduct(undefined, { ...basic, market: false, onboarding: false, nativeFeatures: [] })]))
  const refreshOneProduct = (product: ReturnType<typeof resolveProduct>, visible: RecordState[], defaultSpace?: string) => {
    Object.assign(product, unitProduct(visible.map(({ package: pack }) => ({
      ids: [...pack.spaceIds], features: pack.manifest.frontend?.features, locked: pack.ui?.locked === true,
    })), defaultSpace))
  }
  const refreshProduct = () => {
    refreshOneProduct(product, published(), config.defaultSpace)
    for (const entry of webEntries) refreshOneProduct(entryProducts.get(entry)!, entryRecords(entry), entry.defaultSpace)
  }
  let chain = Promise.resolve(), closing = false, started = false
  const syncRuntimes = async () => {
    const roots = [...records.values()].filter(usable).map((r) => r.package.root)
    // Every runtime gets its turn: one refusing must not leave a later one waiting for packages forever.
    let failure: { error: unknown } | undefined
    for (const rec of records.values()) if (usable(rec)) {
      try { await rec.runtime?.setPackages?.(roots, [...records.values()].map((r) => r.package.root)) }
      catch (error) { failure ??= { error } }
    }
    if (failure) throw failure.error
  }
  const serialize = <T>(action: () => Promise<T>): Promise<T> => {
    const job = chain.then(action)
    chain = job.then(() => {}, () => {})
    return job
  }
  const bindAddress = config.bindHost === '::' ? '::1' : config.bindHost === '0.0.0.0' || !config.bindHost ? '127.0.0.1' : config.bindHost
  const localHost = bindAddress.includes(':') ? `[${bindAddress}]` : bindAddress
  const options = (id: string, rec: RecordState) => ({ id, entry: rec.package.backendEntry!,
    packageDir: rec.package.root, dataDir: resolve(dataDir, 'plugins', id), config: rec.installation.config || {},
    env: { ...(rec.installation.config?.env as Record<string, string> || {}), ...rec.installation.env,
      UNIT_DATA_DIR: dataDir, PORT: String(web.port), UNIT_HTTP_ORIGIN: `http://${localHost}:${web.port}` }, workerFile, startTimeoutMs: 120_000,
    onLog: (message: string) => console.log(`[plugin:${id}] ${message}`),
    onRestart: () => { if (!closing) void serialize(() => restart(id)).catch(() => console.error(`[unit] Plugin ${id} restart failed`)) },
    onFailure: (error: Error) => { console.error(`[unit] Plugin ${id}: ${error.message}`); rec.state = 'failed'; rec.backend = undefined; refreshProduct() },
  })
  async function activate(id: string, sync = true) {
    if (closing) throw new Error('Unit is stopping')
    const rec = mustGet(id)
    if (rec.state === 'active') return
    for (const dep of rec.package.manifest.requires || []) if (mustGet(dep).state !== 'active') throw new Error(`Plugin dependency is not active: ${dep}`)
    rec.state = 'starting'
    let backend: Backend | undefined, runtime: LocalRuntime | undefined
    try {
      // A public Unit hosts exactly one runtime: the visitor engine it names. Vaults, accounts and every other
      // single-owner runtime stay off, because a public Unit has no owner.
      const visitorEngineHost = !local && id === visitorEnginePlugin
      if ((local || visitorEngineHost) && rec.package.runtimeEntry) {
        const module = await import(pathToFileURL(rec.package.runtimeEntry).href + '?generation=' + randomUUID())
        const factory: RuntimeFactory = module.createRuntime || module.default
        if (typeof factory !== 'function') throw new Error('Local runtime has no factory')
        await mkdir(resolve(dataDir, 'plugins', id), { recursive: true, mode: 0o700 })
        // Scripts run as a separate user that has to reach its account folder below this engine's folder.
        if (visitorEngineHost && scriptIsolation) await openEnginePathToScripts(dataDir, id, (m) => console.error(m))
        runtime = await factory({ packageDir: rec.package.root, dataDir: resolve(dataDir, 'plugins', id), workspaceDir, config: rec.installation.config || {},
          ...(visitorEngineHost ? { multiAccount: true, ...(remoteAccountConfig ? { cloudUrl: remoteAccountConfig.origin } : {}), ...(scriptIsolation ? { scriptIsolation: 'required' as const } : {}), ...(backup ? { hostControl: true } : {}),
            ...(sandboxRelay ? { accountSandbox: { url: sandboxRelay.url, token: sandboxRelay.token } } : {}) } : {}),
          log: (m) => console.log(`[plugin:${id}] ${m}`) })
        if (!runtime || typeof runtime.close !== 'function') throw new Error('Invalid local runtime')
        if (visitorEngineHost && (!runtime.engine || runtime.vault || runtime.account)) throw new Error('A visitor engine runtime must provide an engine and nothing else')
        // An engine that ignored hostControl would create every returning visitor an empty account: refuse it.
        if (visitorEngineHost && backup && typeof runtime.engine?.control !== 'function') throw new Error('The visitor engine runtime does not support account backups')
        if ((runtime.vault && runtimeVault()) || (runtime.engine && runtimeEngine())) throw new Error('Local capability already has a provider')
      }
      if (local && cloudBundle(id)) {
        runtime = await createCloudRuntime({ packageDir: rec.package.root, dataDir, workspaceDir, version: config.version,
          relay: config.cloud?.relay !== false, syncVault: config.cloud?.syncVault === true, vaultConnect, vault: () => runtimeVault(), engine: () => runtimeEngine(),
          capsFeatures: () => [
            ...(delegatedAdmin() ? [DELEGATED_ADMIN_FEATURE] : []),
            ...(members ? [MEMBER_ACCESS_FEATURE] : []),
            ...(members && config.management?.enabled && config.management.memberUi ? ['member-ui-v1'] : []),
            ...(members && managementOptions.memberSpaces ? ['member-catalog-v1'] : []),
          ],
          web: () => ({ url: `http://${localHost}:${web.port}`, internalSecret: web.internalSecret, proxyCallerKey: web.proxyCallerKey }),
          log: (m) => console.log(`[plugin:${id}] ${m}`) })
      }
      if (rec.package.backendEntry) {
        await mkdir(resolve(dataDir, 'plugins', id), { recursive: true, mode: 0o700 })
        backend = await startBackend(options(id, rec))
        if (backend.account && (remoteAccount || [...records.values()].some((r) => r !== rec && usable(r) && r.backend?.account))) {
          throw new Error('A Unit can activate only one account authority')
        }
        if (rec.state as State === 'failed') throw new Error('Plugin stopped during startup')
        const mounts = backend.mounts.map((p) => p === '/' ? p : p.replace(/\/$/, ''))
        for (const mount of mounts) {
          if (!/^\/(?:[A-Za-z0-9._~-]+\/?)*$/.test(mount) || mount.split('/').includes('..') || mount === prefix
            || protectedPaths.some((p) => matches(mount, p))) throw new Error('Plugin claims an invalid or reserved route')
          if ([...records.values()].some((r) => r !== rec && r.state === 'active' && r.mounts.includes(mount))) throw new Error('Plugin route conflict')
        }
        rec.mounts = [...new Set(mounts)]
      }
      rec.backend = backend; rec.runtime = runtime; rec.state = 'active'; rec.installation.enabled = true
      if (started && sync) await syncRuntimes()
    } catch (error) {
      rec.state = 'failed'; rec.backend = undefined; rec.runtime = undefined
      try { try { if (typeof runtime?.close === 'function') await runtime.close() } finally { await backend?.stop() } }
      catch (cleanup) { rec.unclean = true; throw cleanup }
      throw error
    } finally { refreshProduct() }
  }
  async function deactivate(id: string, force = false, preserveIntent = false, sync = true) {
    const rec = mustGet(id)
    if (!force && [...records.values()].some((r) => r.state === 'active' && r.package.manifest.requires?.includes(id))) throw new Error('Disable dependent plugins first')
    const backend = rec.backend, runtime = rec.runtime
    rec.backend = undefined; rec.runtime = undefined; rec.state = 'stopping'; refreshProduct()
    try { try { await runtime?.close() } finally { await backend?.stop() } } finally { rec.state = 'disabled'; if (!preserveIntent) rec.installation.enabled = false; refreshProduct(); if (started && !closing && sync) await syncRuntimes() }
  }
  const activeTree = (id: string) => {
    const affected = new Set([id])
    for (const candidate of ordered) if (mustGet(candidate).package.manifest.requires?.some((dep) => affected.has(dep))) affected.add(candidate)
    return ordered.filter((candidate) => affected.has(candidate) && (mustGet(candidate).state === 'active' || mustGet(candidate).installation.enabled !== false))
  }
  async function restart(id: string) {
    mustGet(id)
    const active = activeTree(id)
    for (const candidate of [...active].reverse()) await deactivate(candidate, false, true)
    for (const candidate of ordered.filter((candidate) => candidate === id || active.includes(candidate))) await activate(candidate)
  }
  /** Always removes the record and its order; RollbackIncomplete reports what could not be confirmed. */
  const discard = async (id: string) => {
    const rec = mustGet(id)
    let confirmed = !rec.unclean
    await deactivate(id, true, true, false).catch(() => { confirmed = false })
    records.delete(id); ordered.splice(0, ordered.length, ...ordered.filter((candidate) => candidate !== id)); refreshProduct()
    if (started && !closing) await syncRuntimes().catch(() => { confirmed = false })
    if (!confirmed) throw new RollbackIncomplete(`Install was rolled back, but ${id} may still be running or referenced; its version directory was kept. Restart the Unit to clear it.`)
  }
  const select = (path: string) => {
    if (protectedPaths.some((p) => matches(path, p))) return undefined
    const candidates = [...records.values()].filter((r) => usable(r) && r.backend)
      .flatMap((r) => r.mounts.filter((m) => matches(path, m)).map((m) => ({ rec: r, length: m.length })))
      .sort((a, b) => b.length - a.length)
    const winner = candidates[0]
    return winner && (!matches(path, prefix) || winner.length > prefix.length) ? winner.rec.backend : undefined
  }
  refreshProduct()
  const accountProvider = () => {
    const record = [...records.entries()].find(([, r]) => usable(r) && r.backend?.account)
    if (record) return { id: record[0], account: record[1].backend!.account! }
    return remoteAccount ? { id: 'remote-account', account: remoteAccount as BackendAccount } : undefined
  }
  const accountMetadata = () => {
    const provider = accountProvider()
    if (!provider?.account.metadata) return undefined
    return provider.account === remoteAccount && remoteAccount.loginVia
      ? { ...provider.account.metadata, loginVia: remoteAccount.loginVia } : provider.account.metadata
  }
  const accountHttp = createAccountHttp({ dataDir, provider: accountProvider,
    pluginActive: (id) => { const rec = records.get(id); return !!rec && usable(rec) } })
  const management = await createManagement({ enabled: config.management?.enabled === true, dataDir, version: config.version,
    provider: accountProvider, execute: managementOptions.execute, trustedKeys: config.management?.trustedKeys, maxUploadMB: config.management?.maxUploadMB,
    status: () => {
      // The account authority hosts this administration surface; remote disable / uninstall of it is refused.
      const authority = accountProvider()?.id
      return { instanceId: config.instanceId, version: config.version, pid: process.pid,
        plugins: [...records.values()].map((r) => ({ id: r.package.manifest.id, version: r.package.manifest.version, state: r.state,
          requires: r.package.manifest.requires || [], protected: r.package.manifest.id === authority })) }
    } })
  // Resolve only a published cloud adapter on this listener. Never derive the destination from the visitor's Host header.
  const previewFor = (services: () => CloudServices) => async (token: string, language: string): Promise<SocialCard | null> => {
    const api = services().amadeus?.apiBase
    if (!api || local || !select(`${api}/amadeus/public/shares/${token}/card`)?.account) return null
    return fetchSocialCard(`http://${localHost}:${web.port}${api}`, token, AbortSignal.timeout(1500),
      (url, init) => fetch(url, { ...init, headers: { 'Accept-Language': language } }),
      process.env.AMADEUS_WEB_ORIGIN?.trim() || 'https://ai.forsion.net')
  }
  const mountedEntries = await Promise.all(webEntries.map(async (entry) => ({ entry, web: await startUnitWeb({
    publicShareCard: previewFor(() => capabilities(entryRecords(entry))),
    account: { metadata: () => {
      const metadata = accountMetadata()
      return metadata && entry.handoffTargets?.length ? { ...metadata, handoffTargets: [...entry.handoffTargets] } : metadata
    }, handle: (path, req, res) => {
      if (path.startsWith('/unit/plugin-data/') && !entry.plugins.includes(path.slice('/unit/plugin-data/'.length))) {
        res.writeHead(404, { 'Content-Type': 'application/json' }); res.end('{"error":"Plugin is not published"}'); return Promise.resolve(true)
      }
      return accountHttp(path, req, res)
    } },
    meta: { instanceId: config.instanceId, name: config.name, version: config.version },
    projection: { mode: 'public', basePath: entry.basePath, product: entryProducts.get(entry)!,
      browserTitle: entry.basePath === '/web/' && entry.inheritWebAccount ? 'Forsion' : undefined,
      inheritWebAccount: entry.inheritWebAccount, capabilities: () => capabilities(entryRecords(entry)) },
    getEngine: () => ({ url: null, token: '' }), confirmPair: async () => false,
    pairedDevices: { list: () => [], add: async () => { throw new Error('Pairing is disabled') } },
    readPlugins: async () => entryRecords(entry).flatMap((r) => r.package.ui ? [r.package.ui] : []),
    readSpaces: async () => entryRecords(entry).flatMap((r) => r.package.spaces),
    readConfig: async () => ({}), writeConfig: async () => { throw new Error('Host configuration is not published') },
    readProviders: async () => [], readHostFile: async () => null, readHostDir: async () => null, readHostStat: async () => null,
    webDistDir: () => config.webDist, vault: () => null, log: (message) => console.log(message),
  }, { port: 0, mountOnly: true }) })))
  // The Server Admin package owns this workspace. Its browser branding is independent of the Unit's device name.
  const adminPanel = config.defaultSpace === 'server-admin' && records.get('server-admin')?.package.spaceIds.has('server-admin')
  const memberLifetime = new AbortController()
  const resolveMember = members ? (ticket: string, expectedUser: string, access: 'read' | 'write', signal?: AbortSignal, onModel?: (ticket: string) => void) =>
    members(ticket, expectedUser, access, signal ? AbortSignal.any([memberLifetime.signal, signal]) : memberLifetime.signal, onModel) : undefined
  const spaceProvider = managementOptions.memberSpaces
  const unitId = managementOptions.memberAuthority?.unitId
  const catalogFor = (user: string, scheduled: boolean, requested?: string) => {
    const policy = unitId && spaceProvider?.(unitId, user)
    if (!policy) return null
    const memberNotesAvailable = !!memberNotes()?.memberNotes
    const engine = !!managementOptions.memberEngine
    const clock = engine && managementOptions.memberScheduler === true && scheduled
    const services = seatServices(memberNotesAvailable, engine, clock)
    return { ...memberSpaces(published().map(r => r.package), policy, requested, services),
      memberNotes: memberNotesAvailable, memberEngine: engine, memberScheduler: clock, ...(clock && managementOptions.memberModelAutomation && { modelAutomation: true }) }
  }
  const scheduler = managementOptions.memberScheduler && managementOptions.memberEngine && managementOptions.memberAuthority && spaceProvider
    ? accountScheduler(dataDir, managementOptions.memberAuthority.unitId, memberLifetime.signal,
      remoteScheduleGrant(managementOptions.memberAuthority), user => {
      const spaces = catalogFor(user, true)?.spaces
      if (!spaces) return false
      return ['automation', 'tangu'].every(id => spaces.some(s => s.id === id && s.plugin === id))
    }, (user, stamp, signal, ticket) => managementOptions.memberEngine!(user, '/agent/special/automation/kick', signal, { stamp }, ticket))
    : undefined
  const ui = config.management?.enabled && config.management.memberUi && members && unitId && spaceProvider
    ? memberUi({ dir: dataDir, unit: unitId, version: config.version, items: config.management.memberUi,
      releases: management.releases,
      workFilesAvailable: () => published().some(r => r.package.manifest.id === 'amadeus' && r.runtime?.memberWorkFiles === true),
      available: plugin => ![...records.values()].some(r => r.package.manifest.id === plugin || r.package.spaceIds.has(plugin)) &&
        !Object.values(config.management?.memberPlugins ?? {}).some(entry => entry.plugin === plugin),
      authorize: async (ticket, user, write, signal) => {
        if (!delegatedAdmin() || spaceProvider(unitId, user)?.packages !== 'published') return
        const identity = await members(ticket, user, write ? 'write' : 'read', signal, undefined, undefined, true)
        return identity?.operator ? identity.uiGrants : undefined
      } }) : undefined
  const market = config.management?.enabled && config.management.memberPlugins && delegatedAdmin() && managementOptions.execute && members
    ? memberMarket({ releases: management.releases, items: config.management.memberPlugins,
      installed: id => records.get(id)?.package.manifest.version,
      available: id => id !== accountProvider()?.id && (!records.has(id) || records.get(id)?.state === 'active'),
      authorize: async (proof, user, signal, selection) => {
        const identity = await members(proof, user, selection ? 'write' : 'read', signal, undefined, selection)
        return !!identity?.operator && !!spaceProvider?.(unitId!, user)
      } })
    : undefined
  const readMemberSpaces = resolveMember && spaceProvider && unitId
      ? async (ticket: string, expectedUser: string, requested?: string, signal?: AbortSignal, access: 'read' | 'write' = 'read', onModel?: (ticket: string) => void, onSchedule?: (stamp: string, paid: boolean) => void) => {
        const identity = await resolveMember(ticket, expectedUser, access, signal, onModel)
        if (!identity) return null
        if (identity.schedule) onSchedule?.(identity.schedule, identity.paid === true)
        signal?.throwIfAborted()
        memberLifetime.signal.throwIfAborted()
        const catalog = catalogFor(identity.userId, !!identity.schedule, requested)
        if (!catalog) throw new Error('Member space policy unavailable')
        if (ui && identity.uiGrants) {
          const policy = spaceProvider(unitId, identity.userId)
          if (!policy) return null
          const files = memberNotes()?.memberWorkFiles && catalog.spaces.some(row => row.plugin === 'amadeus' && row.id === 'amadeus')
          const visible = (await ui.catalog(identity.uiGrants, policy)).filter(row => (!row.profile?.workFolder && !memberCore(row)) || files)
          for (const row of visible) for (const id of row.profile?.spaces ?? [row.plugin]) {
            catalog.spaces.push({ id, plugin: row.plugin, version: row.version })
          }
          const desired = requested ?? (policy.preferredSpace === undefined ? policy.defaultSpace : policy.preferredSpace)
          if (desired && visible.some(row => (row.profile?.spaces ?? [row.plugin]).includes(desired))) {
            catalog.activeSpace = desired!
            catalog.unavailable = false
          }
          return { version: config.version, unitId, userId: identity.userId, memberData: true, ...catalog,
            memberRecovery: true, memberUi: visible, memberUiAdmin: !!identity.operator && policy.packages === 'published' && !!delegatedAdmin(),
            memberMarket: !!market && !!identity.operator }
        }
        return { version: config.version, unitId, userId: identity.userId, memberData: true,
          memberMarket: !!market && !!identity.operator, ...catalog }
      } : undefined
  const memberNotes = () => {
    const record = records.get('amadeus')
    return record && usable(record) ? record.runtime : undefined
  }
  // The visitor authority and the member authority supply different proofs to one account runtime.
  const visitorClocks = visitorEnginePlugin && remoteAccountConfig && modelTickets && remoteAccount
    ? visitorTasks(dataDir, remoteAccountConfig.origin, () => modelTickets.credential({ reload: true }), memberLifetime.signal, () => {
      const engine = runtimeEngine()?.endpoint()
      if (!engine?.multiAccount || !engine.url || !engine.token || accountProvider()?.account !== remoteAccount) return null
      const features = published().flatMap(r => r.package.manifest.frontend?.features ?? [])
      return features.includes('automation') && features.includes('tangu') ? { url: engine.url, token: engine.token } : null
    }, user => visitorBackups?.changed(user)) : undefined
  const web = await startUnitWeb({
    publicShareCard: previewFor(capabilities),
    memberData: readMemberSpaces && unitId ? memberData(dataDir, unitId, readMemberSpaces, memberNotes, memberLifetime.signal, market, ui) : undefined,
    memberCatalog: readMemberSpaces,
    memberEngine: readMemberSpaces && managementOptions.memberEngine ? async (ticket, user, path, signal, body, verb) => {
      if (verb === 'DELETE' && body === undefined) body = {}
      const write = body !== undefined
      const [route, query] = path.split('?')
      if (path.length > 8192 || path.split('?').length > 2) return null
      const method = verb ?? (write ? 'POST' : 'GET')
      if ((method !== 'GET') !== write || (write && (!body || typeof body !== 'object' || Array.isArray(body) || query !== undefined))) return null
      const automation = taskPath(route)
      if (automation) {
        if (verb !== undefined || !scheduler || !validTaskRequest(path, body)) return null
      } else {
        const workspace = accountWorkspaceRoute(method, route)
        if (!workspace && !accountJsonRoute(method, route)) return null
        const params = new URLSearchParams(query)
        const allowed = workspace ? ['sessionId', 'path', 'appId', 'project'] : ['app_id', 'archived', 'session_id', 'fromSeq', 'limit', 'before', 'view', 'before_id', 'after_id', 'around_id', 'known', 'slug', 'date', 'kind', 'rev']
        for (const key of params.keys()) if (!allowed.includes(key)) return null
        path = route + (params.size ? '?' + params : '')
      }
      let stamp = ''
      let approved = false
      let modelTicket: string | undefined
      const catalog = await readMemberSpaces(ticket, user, automation ? 'automation' : 'tangu', signal, write ? 'write' : 'read',
        (write && route === '/agent/runs') || (!write && route === '/agent/models') ? value => { modelTicket = value } : undefined, (value, paid) => { stamp = value; approved = paid })
      if (!catalog?.spaces.some(row => row.id === 'tangu' && row.plugin === 'tangu')) return null
      if (automation && !catalog.spaces.some(row => row.id === 'automation' && row.plugin === 'automation')) return null
      const dispatch = (payload: unknown, grant = modelTicket) => managementOptions.memberEngine!(catalog.userId, path,
        AbortSignal.any([memberLifetime.signal, signal]), payload, grant, automation ? undefined : method)
      if (automation && scheduler) return dispatchTask(scheduler, user, path, body, stamp, dispatch, signal, approved)
      return dispatch(body)
    } : undefined,
    delegatedAdmin,
    account: local ? undefined : { metadata: accountMetadata, handle: accountHttp },
    visitorEngine: visitorEnginePlugin ? { tasks: visitorClocks, identify: async (bearer, signal, fresh) => {
      const provider = accountProvider()
      if (!provider) throw new Error('No account authority is active')
      const identity = await provider.account.resolve(bearer, { signal, fresh })
      // The account service stopped this visitor's access to this Unit: a refusal of its own, not "signed out".
      if (!identity) return accessRefusal(provider.account, bearer) === 'ACCESS_STOPPED' ? { stopped: true as const } : null
      if (accountProvider()?.account !== provider.account) throw new Error('Account provider changed')
      // MCP-style scoped administrator tokens and ids the engine would refuse never reach it.
      if (identity.role === 'ADMIN_SCOPED' || !VISITOR_ACCOUNT_ID.test(identity.userId)) return { forbidden: true as const }
      return { account: identity.userId }
    },
    // Only for logins the remote authority verified: that server issues the tickets.
    ...(modelTickets ? { modelTicket: async (bearer: string, account: string, signal: AbortSignal) =>
      accountProvider()?.account === remoteAccount ? modelTickets.ticketFor(account, bearer, signal) : null } : {}),
    // Before the request reaches the engine: an account that is not there is restored (or admitted when it never had a backup).
    ...(backup || sandboxRelay ? { prepare: async (bearer: string, account: string, signal: AbortSignal) => {
      if (accountProvider()?.account !== remoteAccount) return { status: 503, code: 'ACCOUNT_UNAVAILABLE', detail: 'Account service unavailable' }
      sandboxRelay?.seen(account, bearer)
      if (!backup) return null
      return visitorBackups ? visitorBackups.prepare(account, bearer, signal) : { status: 503, code: 'ENGINE_STARTING', detail: 'Starting; try again in a moment' }
    } } : {}) } : undefined,
    meta: { instanceId: config.instanceId, name: config.name, version: config.version },
    projection: { mode: local ? 'local' : 'public', basePath: config.basePath, product,
      ...(adminPanel ? { browserTitle: 'Forsion Admin Panel', faviconPath: '/shared/ForsionLOFO3-Inverse.svg' } : {}),
      capabilities: () => capabilities(), localCapabilities: () => ({ vault: !!runtimeVault(), engine: !!runtimeEngine()?.endpoint().url, host: !!runtimeEngine()?.endpoint().url }) },
    routeRequest: (req, res) => {
      if (management.route(req, res)) return true
      const entry = mountedEntries.find(({ entry }) => matches(pathname(req.url), entry.basePath.slice(0, -1)))
      if (entry) return entry.web.handleRequest(req, res).then(() => true)
      const path = pathname(req.url), backend = select(path)
      if (backend) { backend.handle(req, res); return true }
      // Preserve UI-only gateways. Composed Units project under their declared prefix.
      if ([...records.values()].some((r) => r.package.backendEntry) && !matches(path, prefix)) {
        sendNoRoute(req, res); return true
      }
      return false
    },
    routeUpgrade: (req, socket, head) => { const backend = select(pathname(req.url)); if (!backend?.upgrade) return false; backend.upgrade(req, socket, head); return true },
    getEngine: () => {
      const endpoint = runtimeEngine()?.endpoint()
      // A visitor engine is reachable only after it confirmed multi-account mode itself. A package whose runtime
      // predates that mode ignores the request and would serve every visitor from one database.
      if (!endpoint || (visitorEnginePlugin && endpoint.multiAccount !== true)) return { url: null, token: '' }
      return endpoint
    },
    ...(local && config.cloud?.relayedSessions === true ? { remoteAccess: relayedSessions } : {}),
    // A Unit that serves members has more than one person behind the relay, so it never offers this.
    ...(local && vaultConnect && !managementOptions.memberAuthority ? { notesLink: () => [...records.values()].find((r) => usable(r) && r.runtime?.notes)?.runtime?.notes ?? null } : {}),
    pairedDevices: { list: () => localWorkspace ? [localWorkspace.device] : [], add: async () => { throw new Error('Pairing is disabled') } },
    confirmPair: async () => false,
    readPlugins: async () => published().flatMap((r) => r.package.ui ? [r.package.ui] : []),
    readSpaces: async () => published().flatMap((r) => r.package.spaces),
    readConfig: localWorkspace?.readConfig || (async () => ({})), writeConfig: localWorkspace?.writeConfig || (async () => { throw new Error('Host configuration is not published') }),
    readProviders: async () => { const rec = [...records.values()].find((r) => usable(r) && r.runtime?.readProviders); return await rec?.runtime?.readProviders?.() || [] },
    readHostFile: localWorkspace?.readHostFile || (async () => null), readHostDir: localWorkspace?.readHostDir || (async () => null), readHostStat: localWorkspace?.readHostStat || (async () => null),
    webDistDir: () => config.webDist, vault: runtimeVault, log: (message) => console.log(message),
  }, { port: config.port, bindHost: config.bindHost ?? '127.0.0.1' })
  for (const id of ordered) if (mustGet(id).installation.enabled !== false) {
    try { await activate(id) } catch { console.error(`[unit] Plugin ${id} failed to activate; Unit remains available`) }
  }
  started = true
  if (backup && deviceCredentialFile && remoteAccountConfig) {
    const engineRec = () => (visitorEnginePlugin ? records.get(visitorEnginePlugin) : undefined)
    visitorBackups = await createVisitorBackups({
      origin: remoteAccountConfig.origin, credentialFile: deviceCredentialFile, stateFile: resolve(dataDir, 'visitor-backups.json'), settings: backup,
      engine: () => { const r = engineRec(); return r && usable(r) ? r.runtime?.engine?.control?.() ?? null : null },
    })
  }
  try { await syncRuntimes() } catch (error) {
    await web.close()
    await Promise.allSettled([...records.values()].map(async (rec) => { try { await rec.runtime?.close() } finally { await rec.backend?.stop() } }))
    throw error
  }
  await visitorClocks?.refresh()
  return { ...web, resolveMember, readMemberSpaces, tickSchedules: scheduler?.tick ?? visitorClocks?.tick,
    closeManagement: management.close,
    status: () => [...records.values()].map((r) => ({ id: r.package.manifest.id, version: r.package.manifest.version, state: r.state })),
    account: () => {
      const account = [...records.values()].find((r) => usable(r) && r.runtime?.account)?.runtime?.account
      if (!account) throw new Error('Install and enable the Forsion account bundle first')
      return account
    },
    enable: (id: string) => serialize(() => activate(id)), disable: (id: string) => serialize(() => deactivate(id)),
    restart: (id: string) => serialize(() => restart(id)),
    update: (id: string, path: string) => serialize(async () => {
      const rec = mustGet(id), next = await readPackage(path, config.version)
      if ([...next.spaceIds].some(space => ui?.owns(space))) throw Error('Reserved Space id')
      if (next.manifest.id !== id) throw new Error('Update changes plugin identity')
      for (const dep of next.manifest.requires || []) if (mustGet(dep).state !== 'active') throw new Error('New dependency is not active')
      for (const other of records.values()) if (other !== rec) for (const space of next.spaceIds) if (other.package.spaceIds.has(space)) throw new Error('Duplicate Space id')
      const nextOrder = dependencyOrder({ id, package: next })
      validateFeatures({ id, package: next })
      validateWebEntries(config.webEntries, config.basePath, !!local, new Map([...records].map(([candidate, r]) => {
        const pack = candidate === id ? next : r.package
        return [candidate, { requires: pack.manifest.requires, spaces: pack.spaceIds }]
      })))
      if (config.defaultSpace && rec.package.spaceIds.has(config.defaultSpace) && !next.spaceIds.has(config.defaultSpace)) throw new Error('Update removes the Unit default Space')
      if (id === visitorEnginePlugin && !next.runtimeEntry) throw new Error('Update removes the visitor engine runtime')
      const previous = rec.package, active = activeTree(id)
      for (const candidate of [...active].reverse()) await deactivate(candidate, false, true)
      rec.package = next
      try {
        for (const candidate of nextOrder.filter((candidate) => active.includes(candidate))) await activate(candidate)
        rec.installation.path = next.root; ordered.splice(0, ordered.length, ...nextOrder)
      } catch (error) {
        for (const candidate of [...nextOrder].reverse().filter((candidate) => active.includes(candidate))) await deactivate(candidate, true, true)
        rec.package = previous
        for (const candidate of active) await activate(candidate)
        throw error
      }
      finally { refreshProduct() }
    }),
    /**
     * Adds a new plugin from an installed version directory and activates it in dependency order.
     * Any failure takes it out again, so the running Unit matches unit.json. The caller gets remove()
     * for when persisting the entry fails; it and a failed activation both end in discard().
     */
    install: (path: string) => serialize(async () => {
      if (closing) throw new Error('Unit is stopping')
      const next = await readPackage(path, config.version), id = next.manifest.id
      if (ui?.owns(id) || [...next.spaceIds].some(space => ui?.owns(space))) throw new OperationError('Reserved member UI id')
      if (records.has(id)) throw new OperationError('Plugin is already installed; use update')
      for (const dep of next.manifest.requires || []) {
        if (!records.has(dep)) throw new OperationError(`Required plugin is not installed: ${dep}`)
        if (mustGet(dep).state !== 'active') throw new OperationError(`Required plugin is not active: ${dep}`)
      }
      for (const other of records.values()) for (const space of next.spaceIds) if (other.package.spaceIds.has(space)) throw new OperationError('Duplicate Space id')
      records.set(id, { package: next, installation: { path: next.root, enabled: true }, state: 'disabled', mounts: [] })
      try {
        const nextOrder = dependencyOrder()
        validateFeatures()
        validateWebEntries(config.webEntries, config.basePath, !!local, new Map([...records].map(([candidate, r]) => [candidate, { requires: r.package.manifest.requires, spaces: r.package.spaceIds }])))
        ordered.splice(0, ordered.length, ...nextOrder)
      } catch (error) {
        records.delete(id)
        throw new OperationError(error instanceof Error ? error.message : 'Invalid plugin set')
      }
      try { await activate(id) }
      catch (error) { console.error(`[unit] Plugin ${id} failed to activate during install:`, error); await discard(id); throw error }
      return { id, remove: () => serialize(() => discard(id)) }
    }),
    /**
     * Stops (if needed) and removes a plugin record. Files stay: the version directory and dataDir/plugins/<id>.
     * Refuses while any installed plugin requires it, or while unit.json still names it, because the
     * next Unit start would fail. All or nothing: a failed stop or resync puts the record, its order and
     * its running state back. The returned function does the same if the caller cannot persist the removal.
     */
    uninstall: (id: string) => serialize(async () => {
      const rec = mustGet(id)
      const dependents = [...records.entries()].filter(([candidate, r]) => candidate !== id && r.package.manifest.requires?.includes(id)).map(([candidate]) => candidate)
      if (dependents.length) throw new OperationError(`Uninstall the plugins that require it first: ${dependents.join(', ')}`)
      if (config.webEntries?.some((entry) => entry.plugins.includes(id))) throw new OperationError('A web entry in unit.json publishes this plugin; remove it there first')
      if (config.defaultSpace && rec.package.spaceIds.has(config.defaultSpace)) throw new OperationError('This plugin supplies the Unit default Space; change defaultSpace in unit.json first')
      if (id === visitorEnginePlugin) throw new OperationError('This plugin is the visitor engine; change visitorEngine in unit.json first')
      const before = { records: [...records], order: [...ordered], state: rec.state, enabled: rec.installation.enabled }
      const restore = async () => {
        records.clear()
        for (const [candidate, record] of before.records) records.set(candidate, record)
        ordered.splice(0, ordered.length, ...before.order)
        rec.installation.enabled = before.enabled
        let running = true
        // Without its own resync: a runtime that just refused one must not fail the plugin being restored.
        if (before.state === 'active') await activate(id, false).catch((error) => { running = false; console.error(`[unit] Plugin ${id} did not restart after an undone uninstall:`, error) })
        else rec.state = before.state
        refreshProduct()
        if (started && !closing) await syncRuntimes().catch(() => console.error(`[unit] Plugin runtimes did not resync after ${id} was restored`))
        if (!running) throw new OperationError(`Uninstall was undone, but ${id} did not restart; inspect plugin status`)
      }
      try {
        await deactivate(id, false, false, false)
        records.delete(id); ordered.splice(ordered.indexOf(id), 1); refreshProduct()
        if (started && !closing) await syncRuntimes()
      } catch (error) { await restore(); throw error }
      return () => serialize(restore)
    }),
    migrate: (id: string) => serialize(async () => {
      const rec = mustGet(id)
      if (rec.state === 'active') throw new Error('Disable the plugin before migrating')
      if (!rec.package.backendEntry) throw new Error('Plugin has no backend migration')
      await migrateBackend(options(id, rec))
    }),
    close: async () => { memberLifetime.abort(); await management.close(); return serialize(async () => {
      if (closing) return
      closing = true
      await web.close()
      await visitorBackups?.close().catch(() => {})
      await sandboxRelay?.close().catch(() => {})
      await Promise.all(mountedEntries.map(({ web }) => web.close()))
      const errors: unknown[] = []
      for (const id of [...ordered].reverse()) { try { await deactivate(id, true) } catch (error) { errors.push(error) } }
      if (errors.length) throw new AggregateError(errors, 'Some plugins failed to stop cleanly')
    }) },
  }
}
