import type { LocalZipInstall } from '../../../shared/localPluginZip'
import { usePluginStore, windowPluginStatus } from '../amadeus/plugins/pluginStore'
import { announceExtensionsChanged, reloadInstalledPlugin } from '../amadeusPlugins'
import { loadUserSpaces } from '../userSpaces'
import { rescanPlugins } from './backendService'
import { readPluginRuntime } from './engine/pluginRuntime'
import { homeTarget, hostDesktopMode } from './engine/targets'

type Installed = Extract<LocalZipInstall, { ok: true }>

async function desktopState(pkg: Installed) {
  const inventory = await window.amadeus?.inspectLocalPlugins?.()
  const matches = inventory?.filter(s => s.id === pkg.id)
  if (!matches || matches.length !== 1 || inventory?.some(s => s.inventoryIncomplete)) return 'unknown'
  const [source] = matches
  if (source.dev || (source.dir ?? source.id) !== pkg.id || source.version !== pkg.version) return 'different'
  if (source.blocked) return 'blocked'
  if (usePluginStore.getState().disabledIds.includes(pkg.id)) return 'disabled'
  const end = Date.now() + 3000
  let result = windowPluginStatus(pkg.id, source)
  while (result.status === 'starting' && Date.now() < end) {
    await new Promise(resolve => setTimeout(resolve, 100))
    result = windowPluginStatus(pkg.id, source)
  }
  return result.status === 'same' ? 'running' : result.status
}

async function engineState(id: string, slug: string) {
  const runtime = await readPluginRuntime(id, slug, 'bundle', AbortSignal.timeout(4000))
  if (!runtime) return 'unknown'
  if (runtime.needsRestart) return 'needs-restart'
  if (runtime.state !== 'active') return runtime.state
  return runtime.comparison === 'same' ? 'active' : runtime.comparison
}

/** A completed disk write is not proof either runtime picked up this copy. */
export async function activateLocalZip(pkg: Installed, deadline: number) {
  const { id, version, reused, enginePlugins, hasAgents } = pkg
  const summary = { id, version, reused }
  const unknown = { ...summary, desktop: 'unknown', engine: enginePlugins.map(id => ({ id, state: 'unknown' })) }
  const remaining = deadline - Date.now() - 1000
  if (remaining <= 0) return unknown
  const current = () => window.tangu?.pluginSandbox?.matchesZip?.(id, pkg.digest)
  const check = async () => {
    if (!await current()) return unknown
    await reloadInstalledPlugin(id)
    const desktop = await desktopState(pkg)
    let engine = unknown.engine
    if ((enginePlugins.length || hasAgents) && desktop === 'running' && Date.now() < deadline
      && hostDesktopMode() === 'managed' && homeTarget().via === 'local') {
      if (!await current()) return unknown
      await rescanPlugins(homeTarget()).catch(() => undefined)
      announceExtensionsChanged('plugin-runtime')
      engine = await Promise.all(enginePlugins.map(async engineId => ({ id: engineId, state: await engineState(engineId, id) })))
    }
    await loadUserSpaces().catch(() => {})
    return await current() ? { ...summary, desktop, engine } : unknown
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([check(), new Promise<typeof unknown>(resolve => { timer = setTimeout(() => resolve(unknown), remaining) })])
  } finally { clearTimeout(timer) }
}
