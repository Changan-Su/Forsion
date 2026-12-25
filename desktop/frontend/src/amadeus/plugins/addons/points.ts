import { isExtensionPointName, type PluginExtensionPoint } from '@amadeus-shared/ipc'
import type { EffectScope } from '../effectScope'
import type { AmadeusPlugin, PluginCollectionEntry, PluginContextMenuOptions, PluginExtensionApi } from '../types'
import type { PluginMenuAt, PluginMenuEntry } from '../contextMenuSurface'
import { pluginViewHeadOf, pluginViewModesOf, subscribePluginViewModes } from '../pluginViewModes'
import { pluginSurfaceOwner } from '../pluginSurfaces'
import { callAddonStep } from './attribution'
import { ADDON_STEP_TIMEOUT_MS } from './commands'
import { AddonDataError, pointReadGuard } from './data'
import { addonPointsEnabled } from './flag'
import { pointChange } from './surface'
import { addonHooks } from './hookTable'
import { AddonNotImplementedError, type AddonFacadeEnv, type AddonHookRecord, type AddonPointContribution, type AddonPointMembers, type AddonPointMenuItem } from './types'
import { addonPassFinished, checkInsertElement, liveAnchorTargets, onPointError, pointViewOf } from './view'
import { createViewAnchors, type ViewAnchors } from './viewAnchors'

type Kind = PluginExtensionPoint['kind']
type MountItem = Element | ((subject: unknown) => Element)
type Contribution =
  | { kind: 'mount'; item: MountItem }
  | { kind: 'menu'; item: AddonPointMenuItem }
  | { kind: 'collection'; item: PluginCollectionEntry }
interface Registration {
  hook: AddonHookRecord
  scope: EffectScope
  contribution: Contribution
}
interface Mount {
  name: string
  root: HTMLElement
  viewId: string
  target: HTMLElement
  engine: ViewAnchors
  subject: unknown
  attached: Map<string, () => void>
  dispose(): void
}
interface Owner {
  scope: EffectScope
  kinds: Map<string, Kind>
  declared?: PluginExtensionPoint[]
  seen: Set<string>
  mounts: Set<Mount>
  collections: Map<string, () => void>
  data: Map<string, { read(): unknown; dispose(): void; hits: WeakSet<AddonHookRecord> }>
}

// Each renderer owns its registry. Runtime names never change the manifest used by the update checker.
const owners = new Map<string, Owner>()
const listeners = new Set<() => void>()
export function subscribePointRuntime(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
function observed(owner: Owner, name: string, kind: Kind): void {
  if (owner.seen.has(name) && (kind === 'mount' || kind === 'menu')) return
  owner.kinds.set(name, kind)
  owner.seen.add(name)
  for (const listener of listeners) listener()
}
export function runtimePoints(baseId: string) {
  const owner = owners.get(baseId)
  if (!owner || !live(owner)) return []
  return [...owner.seen].map(name => ({ name, kind: owner.kinds.get(name)! }))
}
export function pointRegistered(baseId: string, name: string, kind: Kind): boolean {
  const owner = owners.get(baseId)
  if (!owner || !live(owner)) return false
  if (kind === 'data') return owner.data.has(name)
  if (kind === 'collection') return owner.collections.has(name)
  return owner.kinds.get(name) === kind && owner.seen.has(name)
}

/** Keep an existing contribution in the hook table when the author changes its target. */
function incompatible(owner: Owner, env: AddonFacadeEnv, name: string, kind: Kind): boolean {
  const before = env.base.previousPoints?.find(p => p.name === name && p.kind === kind)
  return !!before && !!owner.declared && !!pointChange(before, owner.declared.find(p => p.name === name))
}
const registrations = new Map<string, Registration>()
const elements = new WeakMap<Element, string>()
const noop = (): void => {}
const live = (o: Owner): boolean => o.scope.alive() && owners.get(o.scope.pluginId) === o
const active = (hook: AddonHookRecord): boolean =>
  addonHooks.get(hook.id) === hook && (hook.status === 'ok' || hook.status === 'waiting' || hook.status === 'not-shown')

function validateName(name: string): void {
  if (!isExtensionPointName(name)) throw new TypeError('Extension point names must match [a-z0-9][a-z0-9._-]{0,63}')
}

function checkKind(owner: Owner, name: string, kind: Kind): void {
  validateName(name)
  const known = owner.kinds.get(name)
  if (known && known !== kind) throw Object.assign(new TypeError(`Extension point "${name}" is ${known}, expected ${kind}`), { code: 'addon-point-kind' })
}

/** Copy plain data only. Freezing a Map, a DOM node or an accessor would still expose live state. */
function snapshot(value: unknown, seen = new Map<object, unknown>()): unknown {
  if (typeof value === 'function' || typeof value === 'symbol') throw new TypeError('Extension points accept plain data only')
  if (!value || typeof value !== 'object') return value
  if (seen.has(value)) return seen.get(value)
  const array = Array.isArray(value)
  const proto = Object.getPrototypeOf(value)
  if (!array && proto !== null && proto !== Object.prototype) throw new TypeError('Extension points accept plain data only')
  const out = array ? new Array(value.length) : {}
  seen.set(value, out)
  for (const [key, d] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
    if (!d.enumerable) continue
    if (!('value' in d)) throw new TypeError('Extension point data cannot contain getters or setters')
    Object.defineProperty(out, key, { value: snapshot(d.value, seen), enumerable: true })
  }
  return Object.freeze(out)
}

function entries(owner: Owner, name: string, kind: Kind): Registration[] {
  if (!live(owner)) return []
  return addonHooks.byBase(owner.scope.pluginId, 'point').flatMap((hook) => {
    const reg = registrations.get(hook.id)
    return reg && reg.scope.alive() && hook.target.name === name && hook.target.pointKind === kind && active(hook) ? [reg] : []
  })
}

function checkNewElement(el: Element, hookId?: string): void {
  if (!(el instanceof Element) || el.ownerDocument !== document || pluginSurfaceOwner(el) || (elements.has(el) && elements.get(el) !== hookId)) {
    throw new TypeError('point().add() needs a new element owned by this add-on')
  }
  checkInsertElement(el, 'point().add()', true)
}

function attach(owner: Owner, mount: Mount, reg: Registration): void {
  const { hook, contribution } = reg
  if (contribution.kind !== 'mount' || mount.attached.has(hook.id)) return
  const item = contribution.item
  if (typeof item !== 'function' && item.parentNode) return // A single element can occupy only one open view.
  const alive = () => live(owner) && owner.mounts.has(mount) && reg.scope.alive() && active(hook)
  const result = callAddonStep({ addonId: hook.addonId, hookId: hook.id, alive }, () => {
    const el = typeof item === 'function' ? item(mount.subject) : item
    checkNewElement(el, hook.id)
    return el
  })
  if (!result.ok || !alive()) return
  const el = result.value
  elements.set(el, hook.id)
  const scope = mount.engine.scope(hook.addonId, { order: addonHooks.byBase(hook.baseId).indexOf(hook) })
  const undo = scope.insert('', el, { target: mount.target, id: hook.id })
  const detach = (): void => {
    mount.attached.delete(hook.id)
    undo()
    el.remove()
    if (typeof item === 'function') elements.delete(el)
  }
  if (!alive()) detach()
  else mount.attached.set(hook.id, detach)
}

function fill(owner: Owner, mount: Mount): void {
  for (const reg of entries(owner, mount.name, 'mount')) attach(owner, mount, reg)
}

function bindMount(owner: Owner, name: string, root: HTMLElement, viewId: string, target: HTMLElement, subject: unknown, engine?: ViewAnchors): () => void {
  checkKind(owner, name, 'mount')
  observed(owner, name, 'mount')
  for (const old of owner.mounts) if (old.name === name && old.root === root) old.dispose()
  const mount: Mount = {
    name, root, viewId, target, subject, attached: new Map(), dispose: noop,
    engine: engine ?? createViewAnchors(target, { onError: onPointError, onPass: () => addonPassFinished(owner.scope.pluginId) }),
  }
  owner.mounts.add(mount)
  addonPassFinished(owner.scope.pluginId)
  mount.dispose = owner.scope.own('point-mount', () => {
    owner.mounts.delete(mount)
    for (const detach of mount.attached.values()) detach()
    if (!engine) mount.engine.close({ countOpen: false })
    for (const other of owner.mounts) if (other.name === name) fill(owner, other)
  }, name)
  fill(owner, mount)
  return () => mount.dispose()
}

export const viewActionsPoint = (viewId: string): string => `view.${viewId}.actions`

/** Both header APIs may be present. Use the title row's actions when available, otherwise the mode row's. */
export function pointViewMounted(baseId: string, viewId: string, root: HTMLElement): () => void {
  const owner = owners.get(baseId)
  if (!owner || !live(owner)) return noop
  const name = viewActionsPoint(viewId)
  let current: HTMLElement | undefined
  let remove = noop
  const update = (): void => {
    const target = (pluginViewHeadOf(root) ?? pluginViewModesOf(root))?.actions
    if (current === target || !live(owner)) return
    remove()
    current = target
    if (target && isExtensionPointName(name) && (owner.kinds.get(name) ?? 'mount') === 'mount') {
      remove = bindMount(owner, name, root, viewId, target, undefined)
    }
  }
  const unsubscribe = subscribePluginViewModes(update)
  update()
  return owner.scope.own('point-view', () => {
    unsubscribe()
    for (const mount of owner.mounts) if (mount.root === root) mount.dispose()
  }, viewId)
}

export function createExtensionApi(plugin: AmadeusPlugin, scope: EffectScope): PluginExtensionApi {
  const owner: Owner = {
    scope, seen: new Set(), declared: plugin.extensionPointProblems?.length ? undefined : plugin.extensionPoints, kinds: new Map(plugin.extensionPoints?.map(p => [p.name, p.kind])),
    mounts: new Set(), collections: new Map(), data: new Map(),
  }
  owners.set(plugin.id, owner)
  scope.own('extension-points', () => {
    if (owners.get(plugin.id) === owner) owners.delete(plugin.id)
  })
  const api: PluginExtensionApi = {
    mount(name, element, subject) {
      if (!live(owner)) return noop
      const view = pointViewOf(plugin.id, element)
      if (!view || (pluginSurfaceOwner(element) ?? plugin.id) !== plugin.id) throw new TypeError('ctx.ext.mount() needs an element inside your own mounted view')
      return bindMount(owner, name, view.root, view.viewId, element, snapshot(subject), view.engine())
    },
    collection(name) {
      if (!live(owner)) return noop
      checkKind(owner, name, 'collection')
      observed(owner, name, 'collection')
      owner.collections.get(name)?.()
      const dispose = scope.own('point-collection', () => owner.collections.delete(name), name)
      owner.collections.set(name, dispose)
      return Object.assign(() => dispose(), {
        items: () => Object.freeze(owner.collections.get(name) !== dispose ? [] : entries(owner, name, 'collection').flatMap(({ contribution: c }) =>
          c.kind === 'collection' ? [c.item] : [])),
      })
    },
    data(name, read) {
      if (!live(owner)) return noop
      checkKind(owner, name, 'data')
      if (typeof read !== 'function') throw new TypeError('ctx.ext.data() needs a provider')
      observed(owner, name, 'data')
      owner.data.get(name)?.dispose()
      const dispose = scope.own('point-data', () => owner.data.delete(name), name)
      owner.data.set(name, { read, dispose, hits: new WeakSet() })
      return () => dispose()
    },
  }
  return Object.freeze(api)
}

function contributionOf(addonId: string, item: AddonPointContribution): Contribution {
  if (typeof item === 'function') return { kind: 'mount', item }
  if (item instanceof Element) {
    checkNewElement(item)
    return { kind: 'mount', item }
  }
  if (!item || typeof item.id !== 'string' || !item.id.trim()) throw new TypeError('point().add() needs an item id')
  if ('value' in item) {
    if ('run' in item) throw new TypeError('A collection entry cannot include a menu action')
    return { kind: 'collection', item: Object.freeze({ addonId, id: item.id, value: snapshot(item.value) }) }
  }
  if (typeof item.run === 'function' && item.label != null) return { kind: 'menu', item: { ...item } }
  throw new TypeError('point().add() needs a new element, a factory, { id, label, run } or { id, value }')
}

function refresh(reg: Registration): void {
  const { hook, contribution } = reg
  const owner = owners.get(hook.baseId)
  if (!owner) return
  if (contribution.kind === 'mount') {
    for (const mount of owner.mounts) {
      if (mount.name !== hook.target.name) continue
      if (active(hook)) attach(owner, mount, reg)
      else mount.attached.get(hook.id)?.()
    }
  }
  if (contribution.kind === 'menu' && openMenu?.owner === owner && openMenu.name === hook.target.name) openMenu.repaint()
}

let subscribed = false
function register(env: AddonFacadeEnv, name: string, contribution: Contribution, id: string, optional?: boolean): () => void {
  const { scope, addonId, base } = env
  if (!subscribed) {
    subscribed = true
    addonHooks.subscribe(({ hook, type }) => {
      const reg = registrations.get(hook.id)
      if (!reg) return
      if (type === 'remove') {
        registrations.delete(hook.id)
        const c = reg.contribution
        if (c.kind === 'mount' && typeof c.item !== 'function') elements.delete(c.item)
        refresh(reg)
      } else if (type === 'status') queueMicrotask(() => { if (registrations.has(hook.id)) refresh(reg) })
    })
  }
  const { hook, revoke } = addonHooks.register({
    addonId, baseId: base.id, kind: 'point', target: { name, pointKind: contribution.kind }, label: id,
    ...(optional ? { optional: true } : {}),
  }, scope)
  if (!scope.alive() || addonHooks.get(hook.id) !== hook) return noop
  const reg = { scope, hook, contribution }
  registrations.set(hook.id, reg)
  if (contribution.kind === 'mount' && typeof contribution.item !== 'function') elements.set(contribution.item, hook.id)
  refresh(reg)
  return revoke
}

async function readPoint<T>(env: AddonFacadeEnv, name: string): Promise<Readonly<{ version: number; data: T }>> {
  const { base, addonId, scope } = env
  if (!scope.alive()) throw new AddonDataError('disposed', 'The add-on was turned off')
  const owner = owners.get(base.id)
  const mismatch = owner && incompatible(owner, env, name, 'data')
  if (owner && !mismatch) checkKind(owner, name, 'data')
  const provider = owner?.data.get(name)
  const paused = addonHooks.byAddon(addonId, 'point').some(h =>
    h.baseId === base.id && h.target.name === name && h.target.pointKind === 'data' && !active(h))
  if (paused) throw new AddonDataError('paused', `Reading "${name}" is paused`)
  const { hook } = addonHooks.register({ addonId, baseId: base.id, kind: 'point', target: { name, pointKind: 'data' } }, scope)
  if (mismatch && provider) throw new AddonDataError('paused', `Reading "${name}" is paused`)
  if (!owner || !live(owner) || !provider) throw new AddonDataError('unavailable', `No provider for "${name}"`)
  const guard = await pointReadGuard(env)
  const check = (): number => {
    if (!live(owner) || owner.data.get(name) !== provider || !scope.alive()) throw new AddonDataError('disposed', 'The provider or add-on was unloaded')
    if (!active(hook)) throw new AddonDataError('paused', `Reading "${name}" is paused`)
    const declared = guard().extensionPoints?.find(p => p.name === name)
    if (declared && declared.kind !== 'data') throw new AddonDataError('unavailable', `"${name}" is not a data point`)
    return declared?.version ?? 1
  }
  const version = check()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const read = provider.read
    const result = await Promise.race([
      read(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error(`Reading "${name}" timed out`), { code: 'addon-point-timeout' })), ADDON_STEP_TIMEOUT_MS)
      }),
    ])
    if (check() !== version) throw new AddonDataError('unavailable', `The version of "${name}" changed`)
    const data = snapshot(result) as T
    provider.hits.add(hook)
    return Object.freeze({ version, data })
  } finally {
    clearTimeout(timer)
  }
}

export function createPointMembers(env: AddonFacadeEnv): AddonPointMembers {
  return {
    point(name) {
      if (!addonPointsEnabled()) throw new AddonNotImplementedError('point')
      validateName(name)
      return Object.freeze({
        add(item: AddonPointContribution, opts?: { id?: string; optional?: boolean }) {
          if (!env.scope.alive()) return noop
          const owner = owners.get(env.base.id)
          if (!owner || !live(owner)) throw new Error('The base plugin is unavailable')
          const c = contributionOf(env.addonId, item)
          if (!incompatible(owner, env, name, c.kind)) checkKind(owner, name, c.kind)
          const id = c.kind === 'mount' ? opts?.id ?? name : c.item.id
          if (typeof id !== 'string' || !id.trim()) throw new TypeError('point().add() needs a non-empty id')
          const duplicate = addonHooks.byAddon(env.addonId, 'point').some(h =>
            h.baseId === env.base.id && h.target.name === name && h.label === id && h.generation === env.scope.generation)
          if (duplicate) throw new TypeError(`Duplicate contribution "${id}" at "${name}"`)
          return register(env, name, c, id, opts?.optional)
        },
        read: <T>() => readPoint<T>(env, name),
      })
    },
  }
}

export interface PointMenu {
  owner: Owner
  name: string
  subject: unknown
  viewId?: string
  valid(): boolean
  repaint(): void
  release(): void
  close(): void
}
let openMenu: PointMenu | undefined

/** Capture before the lazy menu import. A bad subject must not prevent the base menu from opening. */
export function capturePointMenu(scope: EffectScope, at: PluginMenuAt, opts?: PluginContextMenuOptions): PointMenu | undefined {
  if (!addonPointsEnabled()) return
  const name = opts?.point
  if (name === undefined) return
  const owner = owners.get(scope.pluginId)
  if (!owner || owner.scope !== scope || !live(owner)) return
  checkKind(owner, name, 'menu')
  observed(owner, name, 'menu')
  const anchor = 'anchor' in at ? at.anchor : document.elementFromPoint?.(at.x, at.y)
  const view = anchor ? pointViewOf(scope.pluginId, anchor) : undefined
  let subject: unknown
  try { subject = snapshot(opts?.subject) } catch { return }
  const menu: PointMenu = {
    owner, name, subject, viewId: view?.viewId, repaint: noop, release: noop,
    valid: () => !view || !!anchor && anchor.isConnected && pointViewOf(scope.pluginId, anchor)?.root === view.root,
    close() {
      if (openMenu === menu) openMenu = undefined
      menu.release()
      menu.release = noop
      menu.repaint = noop
      menu.subject = undefined
    },
  }
  return menu
}

export function bindPointMenu(menu: PointMenu, repaint: () => void, release: () => void): void {
  openMenu?.close()
  openMenu = menu
  menu.repaint = repaint
  menu.release = release
}

export function pointMenuRows(menu: PointMenu): Map<string, PluginMenuEntry> {
  const rows = new Map<string, PluginMenuEntry>()
  for (const { hook, contribution, scope } of entries(menu.owner, menu.name, 'menu')) {
    if (contribution.kind !== 'menu') continue
    const item = contribution.item
    const ref = { addonId: hook.addonId, hookId: hook.id, alive: () => scope.alive() && live(menu.owner) && active(hook) }
    const label = item.label
    const prepare = () => {
      if (openMenu !== menu || !menu.valid()) return noop
      const subject = menu.subject
      return () => { if (menu.valid()) callAddonStep(ref, () => item.run(subject)) }
    }
    rows.set(hook.id, {
      kind: 'item',
      label: typeof label === 'function' ? () => {
        const result = callAddonStep(ref, label)
        return result.ok ? result.value : ''
      } : label,
      icon: item.icon,
      prepare,
      run: () => prepare()(),
    })
  }
  return rows
}

export function addonPointInfo(addonId: string) {
  return addonHooks.byAddon(addonId, 'point').map(h => ({
    hookId: h.id, baseId: h.baseId, name: h.target.name, kind: h.target.pointKind,
  }))
}

// An author may have registered a mount without listing it in the manifest, or under a different name.
export function hasAuthorMount(baseId: string, name: string, target?: Element): boolean {
  const owner = owners.get(baseId)
  if (!owner || !live(owner)) return true
  for (const m of owner.mounts) {
    if (m.name !== name && m.target !== target) continue
    if (m.name !== viewActionsPoint(m.viewId) || m.target !== (pluginViewHeadOf(m.root) ?? pluginViewModesOf(m.root))?.actions) return true
  }
  return false
}

export interface AddonHit {
  hookId: string
  addonId: string
  baseId: string
  viewId?: string
  source: 'point' | 'anchor'
  name: string
  target?: Element
}

/** Host-only, per-window evidence. Compare element identities in memory. Never serialize DOM nodes or subjects. */
export function actualAddonHits(addonId: string): AddonHit[] {
  if (!addonPointsEnabled()) return []
  const hits: AddonHit[] = []
  for (const hook of addonHooks.byAddon(addonId)) {
    if (!active(hook)) continue
    const common = { hookId: hook.id, addonId, baseId: hook.baseId }
    if (hook.kind.startsWith('view-')) {
      for (const target of liveAnchorTargets(hook)) {
        hits.push({ ...common, source: 'anchor', viewId: hook.target.name, name: hook.target.selector!, target })
      }
    }
    const owner = owners.get(hook.baseId)
    if (hook.kind !== 'point' || !owner || !live(owner)) continue
    const point = { ...common, source: 'point' as const, name: hook.target.name }
    for (const m of owner.mounts) {
      if (!m.attached.has(hook.id)) continue
      const target = m.engine.hit(addonId, hook.id, true)
      if (target) hits.push({ ...point, viewId: m.viewId, target })
    }
    if (hook.target.pointKind === 'menu' && openMenu?.owner === owner && openMenu.name === point.name) {
      hits.push({ ...point, viewId: openMenu.viewId })
    }
    if (hook.target.pointKind === 'collection' && owner.collections.has(point.name)) hits.push(point)
    if (hook.target.pointKind === 'data' && owner.data.get(point.name)?.hits.has(hook)) hits.push(point)
  }
  return hits
}
