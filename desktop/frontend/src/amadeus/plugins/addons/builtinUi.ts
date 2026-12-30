import { FORSION_BASE_ID } from '../../../../../shared/builtinAddon'
import { compareReleaseVersions, parseReleaseVersion } from '../../../../../shared/releaseVersion.mjs'
import { coreTanguInfo } from '../../../coreTangu/load'
import { recordAddonFault } from './attribution'
import { mountBuiltinSurface, type BuiltinSurfaceSpec, type BuiltinSurfaceState } from './builtinSurfaces'
import { observeBuiltinUi, updateBuiltinUiStatus } from './builtinUiStatus'
import { addonHooks } from './hookTable'
import type { AddonFacadeEnv } from './types'

export { builtinUiAttached, builtinUiIssues } from './builtinUiStatus'

export interface BuiltinUiRule extends Omit<BuiltinSurfaceSpec, 'error' | 'status'> {
  id: string
  /** Inclusive lower bounds and exclusive upper bounds. */
  minVersion?: string
  maxVersion?: string
  minTanguVersion?: string
  maxTanguVersion?: string
}

export interface BuiltinUi {
  readonly tanguVersion: string
  mount(rule: BuiltinUiRule): () => void
}

function within(version: string, min?: string, max?: string): boolean {
  return !!parseReleaseVersion(version)
    && (min === undefined || (!!parseReleaseVersion(min) && compareReleaseVersions(version, min) >= 0))
    && (max === undefined || (!!parseReleaseVersion(max) && compareReleaseVersions(version, max) < 0))
}

export function createBuiltinUi({ addonId, base, scope }: AddonFacadeEnv): BuiltinUi {
  scope.own('builtin-ui-status', observeBuiltinUi())
  const ids = new Set<string>()
  const tanguVersion = coreTanguInfo()?.version ?? base.version
  return Object.freeze({
    tanguVersion,
    mount(rule: BuiltinUiRule) {
      if (!scope.alive()) return () => {}
      const { id, selector, render, position, each, guard, keyAttribute } = rule
      if (typeof id !== 'string' || !id.trim() || id.length > 128 || ids.has(id)) {
        throw new TypeError('ctx.base.ui.mount requires a unique rule ID of 1 to 128 characters')
      }
      if (typeof selector !== 'string' || !selector.trim() || typeof render !== 'function' ||
          !['before', 'after', 'start', 'end', 'replace'].includes(position) ||
          (each !== undefined && typeof each !== 'boolean') ||
          (keyAttribute !== undefined && (typeof keyAttribute !== 'string' || !keyAttribute.trim())) ||
          (guard !== undefined && (typeof guard !== 'string' || !guard.trim()))) {
        throw new TypeError('Invalid ctx.base.ui.mount target, position or render function')
      }
      ids.add(id)
      // Rules are independent. A missing target must not pause other pages or prevent conflict resolution.
      const { hook, revoke } = addonHooks.register({
        addonId, baseId: FORSION_BASE_ID, kind: 'view-insert', target: { name: id, selector }, label: id, optional: true,
      }, scope)
      const alive = () => scope.alive() && addonHooks.get(hook.id) === hook
      const status = (state: BuiltinSurfaceState) => {
        if (!alive()) return
        updateBuiltinUiStatus(hook.id, { addonId, id, state })
        addonHooks.setStatus(hook.id, state === 'attached' ? 'ok' : state === 'pending' ? 'not-shown' : 'mismatch')
      }
      const error = (cause: unknown) => {
        // Initial renders can fail inside setup, just before the store marks the add-on active.
        queueMicrotask(() => {
          if (alive()) recordAddonFault({ addonId, hookId: hook.id }, cause)
        })
      }
      let detach: (() => void) | undefined
      const dispose = scope.own('builtin-ui', () => {
        ids.delete(id)
        revoke()
        updateBuiltinUiStatus(hook.id)
        detach?.()
      }, id)
      if (!alive()) return dispose
      if (!within(base.version, rule.minVersion, rule.maxVersion) ||
          !within(tanguVersion, rule.minTanguVersion, rule.maxTanguVersion)) {
        status('incompatible')
        return dispose
      }
      status('pending')
      try {
        detach = mountBuiltinSurface({ selector, render, position, each, guard, keyAttribute, status, error })
        // A synchronous render may unload its own add-on.
        if (!alive()) detach()
      } catch (e) {
        status('faulted')
        error(e)
      }
      return dispose
    },
  })
}
