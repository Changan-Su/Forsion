import { memberCore } from '../desktop/shared/memberCores'
import { randomUUID } from 'node:crypto'
import { mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { compareMarketVersions } from '../desktop/shared/marketPluginUpdates'
import { CALENDAR_READ, CALENDAR_WRITE, WORK_READ, WORK_WRITE } from '../desktop/shared/memberData'
import { IPC } from '../desktop/shared/amadeus/ipc'
import { externalId, memberId, memberPackageDigests, packageMemberUi, validProfile, type MemberProfile } from './memberPackage'
import { readPackage } from './packages'
import type { createManagement } from './management'
import type { MemberSpacePolicy } from './memberSpaces'

export type Grant = {
  item: string; plugin: string; version: string; unitDigest: string; webDigest: string
  packageDigest?: string
  profile?: MemberProfile
  format: string; rollback: boolean; latest: boolean
}
type Action = 'install' | 'update' | 'rollback' | 'disable' | 'enable'
type Pin = Pick<Grant, 'version' | 'unitDigest' | 'webDigest' | 'format' | 'profile'>
type Receipt = { user: string; request: string; choice: string; action: Action; at: string; generation: number }
type State = {
  plugin: string; unit: string; generation: number; enabled: boolean; current: Pin; previous?: Pin
  history: Receipt[]
}
type Options = {
  dir: string; unit: string; version: string
  items: Record<string, { plugin: string; digests: Record<string, string> }>
  releases: Awaited<ReturnType<typeof createManagement>>['releases']
  available: (plugin: string) => boolean
  workFilesAvailable?: () => boolean
  authorize: (ticket: string, user: string, write: boolean, signal: AbortSignal) => Promise<Grant[] | undefined>
}
const hex = (s: string) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)
const legacyId = (s: string) => typeof s === 'string' && /^member-[a-z0-9-]{1,56}$/.test(s)
const valid = (p: Pin, plugin: string) => p && (externalId(plugin) || !!memberCore({ ...p, plugin })) &&
  (p.profile === undefined || validProfile(p.profile, plugin)) && hex(p.unitDigest) && hex(p.webDigest) && typeof p.version === 'string' &&
  /^\d+\.\d+\.\d+$/.test(p.version) && typeof p.format === 'string' && /^[\w.-]{1,64}$/.test(p.format)
const same = (a: Pin, b: Pin) => a.unitDigest === b.unitDigest && a.webDigest === b.webDigest && a.version === b.version && a.format === b.format && JSON.stringify(a.profile) === JSON.stringify(b.profile)
const pin = ({ version, unitDigest, webDigest, format, profile }: Pin): Pin => ({ version, unitDigest, webDigest, format, profile })
const failed = (status: number) => ({ status, body: { error: 'Member UI unavailable' } })

// Only UI contributions are activated here. The platform serves the compiled module. Nothing from
// the staged directory is imported, mounted as a host service or copied into a member's workspace.
export function memberUi(o: Options) {
  const dir = join(o.dir, 'member-ui')
  const entries = Object.entries(o.items)
  const ids = new Set(entries.map(([, v]) => v.plugin))
  if (entries.length > 16 || ids.size !== entries.length || entries.some(([, v]) => !memberId(v.plugin) || !o.available(v.plugin)))
    throw Error('Invalid member UI allowlist')
  const file = (plugin: string) => join(dir, plugin + '.json')
  const read = async (plugin: string): Promise<State | undefined> => {
    let raw: string
    try { raw = await readFile(file(plugin), 'utf8') }
    catch (e: any) { if (e.code === 'ENOENT') return; throw e }
    const s: State = JSON.parse(raw)
    if (s?.plugin !== plugin || s.unit !== o.unit || !Number.isSafeInteger(s.generation) || s.generation < 1 ||
        typeof s.enabled !== 'boolean' || !valid(s.current, plugin) || (s.previous !== undefined && !valid(s.previous, plugin)) ||
        !Array.isArray(s.history) || s.history[0]?.generation !== s.generation || s.history.length > 100 ||
        s.history.some((r, i) => typeof r.request !== 'string' || typeof r.choice !== 'string' || typeof r.user !== 'string' ||
          !r.at || r.generation !== s.generation - i || !['install', 'update', 'enable', 'disable', 'rollback'].includes(r.action))) throw Error('Invalid member UI state')
    return s
  }
  const compatible = (g: Grant, grants: Grant[]) => g.profile
    ? (!(g.profile.workFolder || memberCore(g)) || o.workFilesAvailable?.() === true) && g.profile.spaces.every(space => o.available(space) && (space === g.plugin || !ids.has(space)) &&
      !grants.some(other => other.plugin !== g.plugin && other.profile?.spaces?.includes(space)))
    : legacyId(g.plugin)
  const approved = (grants: Grant[], item: string) => {
    const entry = o.items[item]
    return grants.filter(g => g.item === item && g.plugin === entry.plugin && valid(g, g.plugin) &&
      entry.digests[g.version] === g.unitDigest && o.available(g.plugin) && compatible(g, grants))
  }
  const queue = new Map<string, Promise<unknown>>()
  function locked<T>(plugin: string, task: () => Promise<T>) {
    const job = (queue.get(plugin) ?? Promise.resolve()).catch(() => {}).then(task)
    queue.set(plugin, job)
    return job.finally(() => { if (queue.get(plugin) === job) queue.delete(plugin) })
  }
  const plan = async (grants: Grant[], only?: string) => {
    const staged = await o.releases.list().catch(() => [])
    const result = []
    for (const [item, { plugin }] of entries) {
      if (only && only !== plugin) continue
      let state: State | undefined
      try { state = await read(plugin) } catch { if (only) throw Error('Invalid member UI state'); continue }
      const rows = approved(grants, item)
      const choices: Array<{ action: Action; target: Pin }> = []
      const current = state && rows.find(g => same(g, state.current))
      const latest = rows.find(g => g.latest)
      if (!state && latest) choices.push({ action: 'install', target: latest })
      if (state) {
        if (state.enabled) choices.push({ action: 'disable', target: state.current })
        if (!state.enabled && current) choices.push({ action: 'enable', target: current })
        // A revoked version can be replaced by a compatible approved fix, but must not be offered for rollback.
        if (latest && state.current.format === latest.format &&
            compareMarketVersions(latest.version, state.current.version) === 1) choices.push({ action: 'update', target: latest })
        const back = state.previous
        if (back && back.format === state.current.format && rows.some(g => g.rollback && same(g, back)))
          choices.push({ action: 'rollback', target: back })
      }
      for (const { action, target } of choices) {
        if (action !== 'disable') {
          const found = staged.find(r => r.pluginId === plugin && r.version === target.version && r.sha256 === target.unitDigest)
          if (!found) continue
          try {
            const release = await o.releases.inspect(found.releaseId, plugin)
            const pack = await readPackage(release.path, o.version)
            if (release.item.sha256 !== target.unitDigest || pack.manifest.id !== plugin || pack.manifest.version !== target.version) continue
            if (target.profile) {
              const grant = rows.find(g => same(g, target))
              if (!grant) continue
              if (grant.packageDigest !== undefined || action === 'install' || action === 'update') {
                if (!grant.packageDigest || !(await memberPackageDigests(release.path)).includes(grant.packageDigest)) continue
              }
              const built = packageMemberUi(pack, target.profile.workFolder)
              if (built.webDigest !== target.webDigest || JSON.stringify(built.profile.spaces) !== JSON.stringify(target.profile.spaces)) continue
            } else if (pack.manifest.backend || pack.manifest.runtime ||
                pack.manifest.frontend || pack.manifest.requires?.length || pack.entitlement || !pack.ui ||
                pack.spaceIds.size !== 1 || !pack.spaceIds.has(plugin)) continue
          } catch { continue }
        }
        result.push({ item, plugin, version: target.version, action, previous: state?.current.version ?? null,
          releaseId: [action, state?.generation ?? 0, target.unitDigest, target.webDigest].join('.'), target: pin(target) })
      }
    }
    return result
  }
  return {
    owns: (plugin: string) => ids.has(plugin),
    async catalog(grants: Grant[], policy: MemberSpacePolicy) {
      const result: Array<{ plugin: string; version: string; digest: string; webDigest: string; generation: number; profile?: MemberProfile }> = []
      if (policy.packages !== 'published') return result
      for (const [item, { plugin }] of entries) {
        const state = await read(plugin).catch(() => undefined)
        if (state?.enabled && approved(grants, item).some(g => same(g, state.current))) result.push({
          plugin, version: state.current.version, digest: state.current.unitDigest, webDigest: state.current.webDigest, generation: state.generation, ...(state.current.profile && { profile: state.current.profile }) })
      }
      return result
    },
    guard<T>(channel: string, args: unknown[], run: () => Promise<T>) {
      const plugin = args[0]
      if ((channel !== IPC.pluginDataWrite && channel !== IPC.pluginDataRead && channel !== WORK_READ && channel !== WORK_WRITE && channel !== CALENDAR_READ && channel !== CALENDAR_WRITE) || typeof plugin !== 'string' || !ids.has(plugin)) return run()
      return locked(plugin, async () => {
        const state = await read(plugin)
        if (!state?.enabled || args[channel === IPC.pluginDataWrite ? 2 : 1] !== state.generation) return failed(409)
        return run()
      })
    },
    async handle(channel: string, args: unknown[], user: string, ticket: string, commit: string | undefined, signal: AbortSignal) {
      const write = channel === 'market.change'
      const grants = await o.authorize(ticket, user, write, signal)
      if (!grants) return failed(403)
      if (channel === 'market.plan') return { status: 200, body: { result: (await plan(grants)).map(({target, ...r}) => r) } }
      const [plugin, request, choice] = args
      if (typeof plugin !== 'string' || !ids.has(plugin) || typeof request !== 'string' || !/^[a-f0-9-]{36}$/.test(request)) return failed(400)
      return locked(plugin, async () => {
        const state = await read(plugin)
        const done = state?.history.find(r => r.user === user && r.request === request)
        if (channel === 'market.operation') return { status: 200, body: { result: { ok: !!done, generation: done?.generation } } }
        if (!write || !commit || typeof choice !== 'string') return failed(400)
        if (done) return done.choice === choice ? { status: 200, body: { result: { ok: true } } } : failed(409)
        const next = (await plan(grants, plugin)).find(r => r.plugin === plugin && r.releaseId === choice)
        if (!next) return failed(409)
        const { action, target } = next
        const updated: State = { unit: o.unit, plugin, generation: (state?.generation ?? 0) + 1,
          enabled: action === 'install' || action === 'enable' || (action !== 'disable' && state?.enabled === true), current: target,
          previous: action === 'update' ? state?.current : action === 'rollback' ? undefined : state?.previous,
          history: [{ user, request, choice, action, generation: (state?.generation ?? 0) + 1, at: new Date().toISOString() },
            ...(state?.history.slice(0, 99) ?? [])] }
        if (!Number.isSafeInteger(updated.generation)) return failed(409)
        await mkdir(dir, { recursive: true, mode: 0o700 })
        const temp = join(dir, randomUUID() + '.tmp')
        try {
          await writeFile(temp, JSON.stringify(updated), { mode: 0o600, flag: 'wx', flush: true })
          const fresh = await o.authorize(commit, user, true, signal)
          if (!fresh || !o.available(plugin)) return failed(403)
          const before = approved(grants, next.item), after = approved(fresh, next.item)
          if (action !== 'disable' && JSON.stringify(before) !== JSON.stringify(after)) return failed(409)
          signal.throwIfAborted()
          await rename(temp, file(plugin))
          if (process.platform !== 'win32') {
            const parent = await open(dir, 'r')
            try { await parent.sync() } finally { await parent.close() }
          }
          return { status: 200, body: { result: { ok: true } } }
        } finally { await rm(temp, { force: true }) }
      })
    },
  }
}
