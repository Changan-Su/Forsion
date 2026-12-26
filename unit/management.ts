/** Unit-owned jobs survive Server worker replacement. No arbitrary paths or commands over HTTP. */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createWriteStream } from 'node:fs'
import { mkdir, readFile, rm, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID, createPublicKey } from 'node:crypto'
import type { BackendAccount } from './backendTypes'
import { validId } from './packages'
import { OperationError } from './errors'
import { replaceWithSyncedFile, syncMemberEntry } from './memberDurability'
import { listReleases, resolveRelease, stageRelease, validReleaseId, releaseSignature, UNTRUSTED_RELEASE, type ReleaseSignature } from './releases'
import { extractPackageZip, PackageArchiveError } from '../desktop/electron/unitReleaseZip'

export const MANAGEMENT_PATH = '/api/admin/unit'
const actions = ['enable', 'disable', 'restart', 'update', 'migrate', 'install', 'uninstall'] as const
/** Remote install / update apply a staged release; both name it by releaseId. */
const releaseActions: readonly string[] = ['update', 'install']
interface PluginStatus { id: string; version?: string; state: string; requires: string[]; protected?: boolean }
export type ManagementCommand = { action: typeof actions[number]; id: string; path?: string; releaseDigest?: string }
interface Job {
  id: string; action: ManagementCommand['action']; pluginId: string; releaseId?: string
  actor: { userId: string; username: string }; createdAt: string; finishedAt?: string
  state: 'queued' | 'running' | 'succeeded' | 'failed' | 'interrupted'
  phase?: 'verifying-release' | 'applying'
  error?: string
}
class HttpError extends Error { constructor(readonly status: number, message: string) { super(message) } }
const json = (res: ServerResponse, status: number, value: unknown) => {
  if (res.destroyed || res.writableEnded) return
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
  res.end(JSON.stringify(value))
}
/** After refusing a body that was partly read: keep reading (and dropping) the rest so the sender gets the answer instead of
 *  a broken pipe, but at most `limit` more bytes and 30 seconds, then cut the connection. Node drains a body never read. */
const discardRest = (req: IncomingMessage, limit: number) => {
  let dropped = 0
  const timer = setTimeout(() => req.destroy(), 30_000)
  timer.unref?.()
  req.on('data', (chunk: Buffer) => { dropped += chunk.length; if (dropped > limit) { clearTimeout(timer); req.destroy() } })
  req.once('end', () => clearTimeout(timer)).once('close', () => clearTimeout(timer))
  req.resume()
}
/** Default size cap of an uploaded package ZIP (management.maxUploadMB). */
export const DEFAULT_MAX_UPLOAD_MB = 50
const UPLOADS = 'release-uploads'
/** Package errors worth showing the uploader. File system errors, and any message naming a path under the data folder (a
 *  signature check can quote one), get a plain message instead. */
const packageProblem = (error: unknown, folders: string[]) => error instanceof Error && !(error as NodeJS.ErrnoException).code
  && error.message.length <= 300 && !folders.some((folder) => error.message.includes(folder)) && !error.message.includes('release-uploads')
  ? error.message : 'The archive is not a valid plugin package'
export async function createManagement(options: {
  enabled: boolean; dataDir: string; version: string
  provider: () => { id: string; account: BackendAccount } | undefined
  status: () => { plugins: PluginStatus[] } & Record<string, unknown>
  /** Private unit.json management.trustedKeys: ed25519 public keys (PEM) accepted besides the pinned official ones. */
  trustedKeys?: unknown
  /** Private unit.json management.maxUploadMB: size cap of a package ZIP uploaded to POST /releases (default 50, at most 1024). */
  maxUploadMB?: unknown
  execute?: (command: ManagementCommand, authorize: () => Promise<void>) => Promise<unknown>
}) {
  const file = join(options.dataDir, 'management-jobs.json')
  let jobs: Job[] = [], saving = Promise.resolve(), busy = false, closing = false, pending: Promise<void> | undefined
  const requests = new Set<Promise<void>>()
  const trustedKeys: string[] = []
  if (options.enabled && options.trustedKeys !== undefined) {
    const keys = options.trustedKeys
    if (!Array.isArray(keys) || keys.length > 32 || !keys.every((key) => {
      try { return typeof key === 'string' && createPublicKey(key).asymmetricKeyType === 'ed25519' } catch { return false }
    })) throw new Error('management.trustedKeys must list ed25519 public keys in PEM')
    trustedKeys.push(...keys)
  }
  const maxUploadMB = options.maxUploadMB ?? DEFAULT_MAX_UPLOAD_MB
  if (options.enabled && (typeof maxUploadMB !== 'number' || !Number.isInteger(maxUploadMB) || maxUploadMB < 1 || maxUploadMB > 1024)) {
    throw new Error('management.maxUploadMB must be a whole number of megabytes from 1 to 1024')
  }
  const maxUploadBytes = (maxUploadMB as number) * 1024 * 1024
  let uploading = false
  // Keys only change with unit.json, which is read at startup; staged release directories are
  // append-only and every installation re-verifies, so a verdict per release digest stays valid.
  const verdicts = new Map<string, Promise<ReleaseSignature>>()
  const signatureOf = (releaseId: string, sha256: string, path: string) => {
    const key = `${releaseId}:${sha256}`
    let verdict = verdicts.get(key)
    if (!verdict) { verdict = releaseSignature(path, trustedKeys).catch(() => 'untrusted' as const); verdicts.set(key, verdict) }
    return verdict
  }
  if (options.enabled) {
    // Unpacked uploads are only ever in flight: what a stopped Unit left behind is never staged.
    await rm(join(options.dataDir, UPLOADS), { recursive: true, force: true })
    try { jobs = JSON.parse(await readFile(file, 'utf8')) } catch (e: any) { if (e.code !== 'ENOENT') throw e }
    if (!Array.isArray(jobs) || jobs.length > 100) throw new Error('Invalid Unit job journal')
    for (const job of jobs) if (job.state === 'queued' || job.state === 'running') {
      job.state = 'interrupted'; job.error = 'Unit stopped before completion; inspect current plugin state before retrying'
      job.finishedAt = new Date().toISOString()
    }
  }
  const save = () => {
    const payload = JSON.stringify(jobs)
    const next = saving.then(async () => {
      await mkdir(options.dataDir, { recursive: true, mode: 0o700 })
      const temporary = file + '.' + randomUUID()
      await replaceWithSyncedFile(temporary, file, payload)
      // Once the journal is visible, prepare must not revert the in-memory queue.
      await syncMemberEntry(file, options.dataDir).catch(() => {})
    })
    saving = next.catch(() => {})
    return next
  }
  if (options.enabled && jobs.length) await save()
  type Release = Awaited<ReturnType<typeof resolveRelease>>
  // The HTTP endpoint can wait until its response is flushed. In-process callers await the same job.
  const prepare = async (job: Job, release: Release | undefined, authorize: () => Promise<unknown>,
    commit: () => Promise<void>, propagate = false) => {
    const priorJobs = jobs
    jobs = [...jobs.slice(-99), job]
    try { await save() } catch (error) { jobs = priorJobs; throw error }
    const run = async () => {
      try {
        await authorize()
        job.state = 'running'; await save()
        if (release) {
          job.phase = 'verifying-release'; await save()
          const verified = await resolveRelease(options.dataDir, job.releaseId!, job.pluginId, options.version)
          if (verified.item.sha256 !== release.item.sha256) throw new Error('Staged release changed during installation')
          await authorize()
        }
        job.phase = 'applying'; await save()
        console.log(`[unit-management] ${job.id} ${job.action} ${job.pluginId} actor=${job.actor.userId}`)
        await options.execute!({ action: job.action, id: job.pluginId, ...(release ? { path: release.path, releaseDigest: release.item.sha256 } : {}) }, commit)
        job.state = 'succeeded'
      } catch (error) {
        job.state = 'failed'
        const reason = error instanceof Error ? error.message : ''
        job.error = error instanceof HttpError || error instanceof OperationError || ['Disable dependent plugins first', 'Disable the plugin before migrating',
          'Unit is stopping', 'Staged release changed during installation'].includes(reason)
          ? reason : 'Operation failed; inspect plugin status. Updates attempt to restore the previous package.'
        if (propagate) throw error
      } finally {
        job.finishedAt = new Date().toISOString()
        // Execution is finished. A client observing a terminal state may submit the next job;
        // journal writes remain serialized even if that request arrives during this save.
        busy = false
        try { await save() } catch { console.error(`[unit-management] Could not persist result for ${job.id}`) }
        console.log(`[unit-management] ${job.id} ${job.state}`)
      }
    }
    return run
  }
  const trustedRelease = async (id: string, plugin: string, verify: boolean) => {
    let release: Release
    try { release = await resolveRelease(options.dataDir, id, plugin, options.version, verify) }
    catch { throw new HttpError(400, 'Release is missing, incompatible, or its identity/content changed') }
    if (await signatureOf(id, release.item.sha256, release.path) !== 'trusted') throw new HttpError(400, UNTRUSTED_RELEASE)
    return release
  }
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const controller = new AbortController()
    const cancel = () => { if (!res.writableEnded) controller.abort() }
    res.once('close', cancel)
    try {
      if (!options.enabled || !options.execute) throw new HttpError(503, 'Unit management is disabled; enable management.enabled in private unit.json')
      if (closing) throw new HttpError(503, 'Unit is stopping')
      const provider = options.provider()
      if (!provider) throw new HttpError(503, 'Account authority is unavailable')
      const token = /^Bearer (\S+)$/i.exec(String(req.headers.authorization || ''))?.[1]
      if (!token || token.length > 16_384) throw new HttpError(401, 'Authentication required')
      let permission = 'unit.read'
      // fresh: ask the authority again instead of a cached answer (the last check before an upload is staged).
      const authorize = async (fresh = false) => {
        if (closing) throw new HttpError(503, 'Unit is stopping')
        const identity = await provider.account.resolve(token, { signal: controller.signal, purpose: 'administration', ...(fresh ? { fresh: true } : {}) })
        if (!identity) throw new HttpError(401, 'Invalid or expired account')
        // Staging also needs unit.read, which every management route requires: both from the same answer.
        const required = permission === 'unit.stage' ? ['unit.read', 'unit.stage'] : [permission]
        if (identity.role !== 'ADMIN' && !(identity.role === 'ADMIN_SCOPED' && (identity.adminPermissions?.includes('*') || required.every((p) => identity.adminPermissions?.includes(p))))) throw new HttpError(403, 'Administrator access required')
        if (options.provider()?.account !== provider.account) throw new HttpError(503, 'Account authority changed')
        return identity
      }
      const actor = await authorize()
      const path = new URL(req.url!, 'http://unit.invalid').pathname
      if (req.method === 'GET') {
        if (path === MANAGEMENT_PATH + '/status') json(res, 200, { ...options.status(), management: { enabled: true, actions, busy } })
        else if (path === MANAGEMENT_PATH + '/releases') {
          const releases = await listReleases(options.dataDir), installed = new Set(options.status().plugins.map((plugin) => plugin.id))
          const listed = new Set(releases.map((release) => `${release.releaseId}:${release.sha256}`))
          for (const key of verdicts.keys()) if (!listed.has(key)) verdicts.delete(key)
          const result = []
          // Sequential: a bundled Server plugin can hold many files; verdicts are cached per digest.
          for (const release of releases) result.push({ ...release, installed: installed.has(release.pluginId),
            signature: await signatureOf(release.releaseId, release.sha256, join(options.dataDir, 'releases', release.releaseId, 'package')) })
          json(res, 200, { releases: result })
        }
        else if (path === MANAGEMENT_PATH + '/operations') json(res, 200, { operations: [...jobs].reverse() })
        else if (path.startsWith(MANAGEMENT_PATH + '/operations/')) {
          const job = jobs.find((entry) => entry.id === path.slice((MANAGEMENT_PATH + '/operations/').length))
          if (!job) throw new HttpError(404, 'Operation not found')
          json(res, 200, job)
        } else throw new HttpError(404, 'Unknown Unit management route')
        return
      }
      if (req.method === 'POST' && path === MANAGEMENT_PATH + '/releases') {
        permission = 'unit.stage'
        // Answered once the work folder is gone: nothing of the upload outlives the request.
        json(res, 201, await upload(req, authorize, actor, controller.signal))
        return
      }
      if (req.method !== 'POST' || path !== MANAGEMENT_PATH + '/operations') throw new HttpError(405, 'Method not allowed')
      if (!/^application\/json(?:;|$)/i.test(String(req.headers['content-type'] || ''))) throw new HttpError(415, 'JSON body required')
      let size = 0
      const chunks: Buffer[] = []
      req.setTimeout(5_000, () => req.destroy())
      for await (const chunk of req) {
        size += Buffer.byteLength(chunk)
        if (size > 8192) throw new HttpError(413, 'Operation body exceeds 8 KB')
        chunks.push(Buffer.from(chunk))
      }
      req.setTimeout(0)
      let input: any
      try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw new HttpError(400, 'Invalid JSON') }
      if (!input || Array.isArray(input) || typeof input !== 'object'
        || Object.keys(input).some((key) => !['action', 'pluginId', 'releaseId', 'requestId', 'confirm'].includes(key))
        || !actions.includes(input.action) || !validId(input.pluginId) || !validReleaseId(input.requestId)
        || (releaseActions.includes(input.action) ? !validReleaseId(input.releaseId) : input.releaseId !== undefined)) throw new HttpError(400, 'Invalid operation arguments')
      if (input.confirm !== true) throw new HttpError(400, 'confirm:true is required for Unit operations')
      // Installing a staged, signed release is the same grant as updating to one; uninstalling keeps
      // data and versions on disk, like disabling. Existing MCP role ceilings therefore apply unchanged.
      permission = releaseActions.includes(input.action) ? 'unit.update' : input.action === 'migrate' ? 'unit.migrate' : 'unit.lifecycle'
      await authorize() // Bodies may arrive slowly; resolve current authority again before accepting work.
      const previous = jobs.find((job) => job.id === input.requestId)
      if (previous) {
        if (previous.actor.userId !== actor.userId || previous.action !== input.action || previous.pluginId !== input.pluginId
          || previous.releaseId !== input.releaseId) throw new HttpError(409, 'Request ID is already used for a different operation')
        json(res, 200, previous); return
      }
      if (busy) throw new HttpError(409, 'Another Unit operation is running')
      // Stopping the sole authority would prevent the same administrator from recovering over MCP.
      if (provider.id === input.pluginId && ['disable', 'migrate', 'uninstall'].includes(input.action)) throw new HttpError(409, 'Use local CLI for maintenance that stops the account authority')
      busy = true
      try {
        const plugins = options.status().plugins
        const installed = plugins.some((plugin) => plugin.id === input.pluginId)
        if (input.action === 'install' ? installed : !installed) {
          throw input.action === 'install' ? new HttpError(409, 'Plugin is already installed; use update') : new HttpError(404, 'Plugin is not installed')
        }
        if (input.action === 'uninstall') {
          // Disabled dependents still name it in requires and would fail the next Unit start.
          const dependents = plugins.filter((plugin) => plugin.requires.includes(input.pluginId)).map((plugin) => plugin.id)
          if (dependents.length) throw new HttpError(409, `Uninstall the plugins that require it first: ${dependents.join(', ')}`)
        }
        let release: Awaited<ReturnType<typeof resolveRelease>> | undefined
        if (releaseActions.includes(input.action)) {
          release = await trustedRelease(input.releaseId, input.pluginId, false)
          if (input.action === 'install') {
            const inactive = (release.manifest.requires || []).filter((id) => plugins.find((plugin) => plugin.id === id)?.state !== 'active')
            if (inactive.length) throw new HttpError(409, `Required plugins are not active: ${inactive.join(', ')}`)
          }
        }
        await authorize()
        const job: Job = { id: input.requestId, action: input.action, pluginId: input.pluginId,
          ...(release ? { releaseId: input.releaseId } : {}), actor: { userId: actor.userId, username: actor.username },
          createdAt: new Date().toISOString(), state: 'queued' }
        const run = await prepare(job, release, authorize, async () => { await authorize() })
        // Persist and flush the accepted response before replacing a worker hosting its MCP caller.
        let launched = false
        let done!: () => void
        pending = new Promise<void>((resolve) => { done = resolve })
        const launch = () => { if (launched) return; launched = true; setTimeout(() => { void run().finally(done) }, 100) }
        res.once('finish', launch); res.once('close', launch)
        if (res.destroyed || res.writableEnded) launch()
        else json(res, 202, job)
      } catch (error) { busy = false; throw error }
    } catch (error) {
      const message = error instanceof HttpError ? error.message : 'Unit management is temporarily unavailable'
      // detail is what the admin plugin's fetch reads; error stays for MCP and older callers.
      json(res, error instanceof HttpError ? error.status : 503, { error: message, detail: message })
    } finally { res.off('close', cancel) }
  }
  /**
   * POST /releases: a signed plugin package as a ZIP body (Content-Type: application/zip), staged like `main.mjs stage`.
   * Authorized with unit.stage before the body is read and again before staging; one upload at a time. The ZIP goes to
   * a private temporary file under the cap, is unpacked with extractPackageZip's checks, then staged; nothing is kept
   * when any step fails. 201 { releaseId, pluginId, version, sha256, signature }; installing it is a separate operation.
   */
  async function upload(req: IncomingMessage, authorize: (fresh?: boolean) => Promise<unknown>, actor: { userId: string }, signal: AbortSignal) {
    if (!/^application\/zip(?:;|$)/i.test(String(req.headers['content-type'] || ''))) throw new HttpError(415, 'ZIP body required (Content-Type: application/zip)')
    await authorize()
    const declared = req.headers['content-length'] === undefined ? undefined : Number(req.headers['content-length'])
    if (declared !== undefined && !(declared <= maxUploadBytes)) throw new HttpError(413, `Package exceeds ${maxUploadMB} MB`)
    if (uploading) throw new HttpError(409, 'Another package upload is running')
    uploading = true
    const work = join(options.dataDir, UPLOADS, randomUUID())
    try {
      await mkdir(work, { recursive: true, mode: 0o700 })
      const archive = join(work, 'package.zip'), unpacked = join(work, 'package')
      const out = createWriteStream(archive, { flags: 'wx', mode: 0o600 })
      // Listened to from the start: a failure to open or write must never go unhandled while the loop waits for the body.
      let writeError: unknown
      out.on('error', (error) => { writeError ??= error })
      const closed = new Promise<void>((done) => out.once('close', () => done()))
      let size = 0
      // A sender that stops sending is cut off; the cap is counted on what arrives, whatever Content-Length said.
      req.setTimeout(30_000, () => req.destroy(new Error('Upload stalled')))
      try {
        for await (const chunk of req.iterator({ destroyOnReturn: false })) {
          size += (chunk as Buffer).length
          if (size > maxUploadBytes) { discardRest(req, Math.max(maxUploadBytes, 64 * 1024 * 1024)); throw new HttpError(413, `Package exceeds ${maxUploadMB} MB`) }
          if (writeError) throw writeError
          if (!out.write(chunk)) await new Promise<void>((done) => {
            const settle = () => { out.off('drain', settle); out.off('close', settle); done() }
            out.on('drain', settle); out.on('close', settle)
          })
        }
        if (writeError) throw writeError
        out.end()
        await closed
        if (writeError) throw writeError
      } catch (error) {
        if (error instanceof HttpError) throw error
        throw new HttpError(400, 'The upload did not complete')
      } finally {
        req.setTimeout(0); out.destroy()
        await closed // the file is released before the work folder is removed
      }
      signal.throwIfAborted()
      if (!size) throw new HttpError(400, 'The upload is empty')
      try { await extractPackageZip(archive, unpacked) }
      catch (error) { throw new HttpError(400, error instanceof PackageArchiveError ? error.message : 'The archive could not be unpacked') }
      await authorize(true) // The upload may have taken a while: staging needs the grant as it stands now, not a cached one.
      let release: Awaited<ReturnType<typeof stageRelease>>
      try { release = await stageRelease(options.dataDir, unpacked, options.version) }
      catch (error) {
        const reason = packageProblem(error, [options.dataDir, await realpath(options.dataDir).catch(() => options.dataDir)])
        throw new HttpError(/storage is full/i.test(reason) ? 409 : 400, reason)
      }
      const signature = await signatureOf(release.releaseId, release.sha256, join(options.dataDir, 'releases', release.releaseId, 'package'))
      console.log(`[unit-management] staged ${release.releaseId} ${release.pluginId}@${release.version} signature=${signature} actor=${actor.userId}`)
      return { releaseId: release.releaseId, pluginId: release.pluginId, version: release.version, sha256: release.sha256, signature }
    } finally {
      uploading = false
      await rm(work, { recursive: true, force: true }).catch(() => console.error('[unit-management] Could not remove an upload work folder'))
    }
  }
  return {
    // A delegated caller may choose an approved release, never an arbitrary command or path.
    releases: {
      list: () => listReleases(options.dataDir),
      inspect: (id: string, plugin: string) => trustedRelease(id, plugin, true),
      apply: async (user: string, release: Release, previous: string | undefined, signal: AbortSignal, commit: () => Promise<void>) => {
        if (!options.enabled || !options.execute || closing || busy) throw Error('Operation pending or unavailable')
        const { pluginId, releaseId } = release.item
        const plugins = options.status().plugins
        const current = plugins.find(p => p.id === pluginId)
        if (current?.protected || (current ? !current.version || current.version !== previous : previous !== undefined) ||
            (release.manifest.requires ?? []).some(dep => !plugins.some(p => p.id === dep && p.state === 'active'))) throw Error('Stale release')
        const check = async () => {
          signal.throwIfAborted()
          if (closing) throw Error('Unit is stopping')
        }
        const job: Job = { id: randomUUID(), action: current ? 'update' : 'install', pluginId, releaseId,
          actor: { userId: user, username: user }, createdAt: new Date().toISOString(), state: 'queued' }
        busy = true
        const task = prepare(job, release, check, async () => { await check(); await commit() }, true)
          .then(run => run(), error => { busy = false; throw error })
        requests.add(task)
        try { await task } finally { requests.delete(task) }
      },
    },
    route(req: IncomingMessage, res: ServerResponse): boolean {
      const path = (req.url || '/').split('?')[0]
      if (path !== MANAGEMENT_PATH && !path.startsWith(MANAGEMENT_PATH + '/')) return false
      const task = handle(req, res)
      requests.add(task)
      void task.then(() => requests.delete(task), () => requests.delete(task))
      return true
    },
    async close() { closing = true; await Promise.allSettled([...requests]); await pending; await saving },
  }
}
