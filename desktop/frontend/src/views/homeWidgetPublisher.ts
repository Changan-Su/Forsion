import { getView } from '@lcl/engine'
import { amadeus } from '@amadeus/api'
import { usePageStore } from '@amadeus/store/pageStore'
import { vaultScopeKey } from '@amadeus/store/vaultKind'
import { useApp } from '../stores/appStore'
import { engineFetch, homeTarget } from '../services/engine/targets'
import { projectOf, type WidgetOriginal } from '../services/widgetClient'
import { textFingerprint } from '@amadeus-shared/writeConflict'
import { serializeWidget, sourceOf, publishWidget, type Binding } from './homeWidgetSync'

const prefix = 'forsion.home.publish.v1.'
const changed = 'forsion-widget-sync'
export function publisherScope() {
  const app = useApp.getState()
  const store = usePageStore.getState()
  if (
    !getView('homepage') ||
    !store.vaultRoot ||
    !app.cfgLoaded ||
    app.authInfo === null ||
    !window.tangu?.platform ||
    homeTarget().via !== 'local'
  )
    return ''
  return prefix + JSON.stringify([app.authInfo?.accountId ?? '', vaultScopeKey(store)]) + '.'
}
function binding(scope: string, id: string): Binding | undefined {
  if (!scope || !/^w_[a-z0-9_-]+$/.test(id)) return
  const raw = localStorage.getItem(scope + id)
  if (raw === null) return
  const value = JSON.parse(raw)
  if (!value?.key || !value.source || !value.base || !Number.isSafeInteger(value.rev)) throw Error('Unreadable link')
  return value
}
export async function stopPublishing(scope: string, id: string) {
  await navigator.locks.request(scope + id, () => {
    if (scope && scope === publisherScope()) {
      localStorage.removeItem(scope + id)
      window.dispatchEvent(new Event(changed))
    }
  })
}
export function linkedSource(scope: string, id: string) {
  try {
    return binding(scope, id)?.key
  } catch {
    return undefined
  }
}
async function original(scope: string, id: string, last?: Binding) {
  if (!scope || scope !== publisherScope() || !/^w_[a-z0-9_-]+$/.test(id)) throw Error('Invalid context')
  const dir = projectOf(id)
  const valid = () =>
    scope === publisherScope() && projectOf(id) === dir && JSON.stringify(binding(scope, id)) === JSON.stringify(last)
  const response = await engineFetch(
    homeTarget(),
    '/agent/widgets/' + encodeURIComponent(id) + (dir ? '?project=' + encodeURIComponent(dir) : ''),
    { method: 'GET' },
    { timeoutMs: 10000 },
  )
  if (!response.ok || !valid()) throw Error('Unavailable')
  const { widget: w } = (await response.json()) as { widget: WidgetOriginal }
  if (w.id !== id || !w.createdAt || !valid() || (last && (sourceOf(w) !== last.source || w.rev < last.rev)))
    throw Error('Source changed')
  return { w, valid }
}
// Validation is read-only until the user has a saved dashboard.
export async function preparePublication(scope: string, id: string, initial: WidgetOriginal) {
  const last = binding(scope, id)
  const { w } = await original(scope, id, last)
  if (sourceOf(initial) !== sourceOf(w) || initial.content !== w.content || initial.rev !== w.rev)
    throw Error('Stale preview')
  const key = last?.key ?? crypto.randomUUID().replaceAll('-', '')
  const base = textFingerprint(serializeWidget(w, key))
  return last ?? { key, rev: 0, base, source: sourceOf(w) }
}
async function publish(scope: string, id: string, prepared?: Binding) {
  return navigator.locks.request(scope + id, async () => {
    if (!scope || scope !== publisherScope()) throw Error('Changed')
    const key = scope + id
    let last = binding(scope, id)
    if (prepared && !prepared.rev && !last) {
      localStorage.setItem(key, JSON.stringify(prepared))
      last = prepared
    }
    if (!last || (prepared && last.key !== prepared.key)) throw Error('Sync stopped')
    const root = usePageStore.getState().vaultRoot!
    const { w, valid } = await original(scope, id, last)
    if (last.rev === w.rev && !w.deletedAt) return
    const result = await publishWidget(amadeus, root, w, last, valid)
    if (!valid()) throw Error('Changed')
    localStorage.setItem(key, JSON.stringify(result))
    window.dispatchEvent(new Event(changed))
  })
}
export function startPublishing(scope: string, id: string, value: Binding) {
  return publish(scope, id, value)
}
export function installPublisher() {
  let running = false
  let disposed = false
  const failed = new Set<string>()
  const run = async () => {
    if (disposed || running) return
    running = true
    try {
      const scope = publisherScope()
      if (!scope) return
      for (const key of Object.keys(localStorage)) {
        if (disposed || scope !== publisherScope()) return
        if (!key.startsWith(scope)) continue
        try {
          await publish(scope, key.slice(scope.length))
          failed.delete(key)
        } catch {
          if (!disposed && scope === publisherScope() && !failed.has(key)) {
            failed.add(key)
            const { panelToast } = await import('../components/PanelNotice')
            if (!disposed && scope === publisherScope()) panelToast(useApp.getState().tr('homeSync.paused'), true)
          }
        }
      }
    } catch {
      /* A temporarily inaccessible store is not empty. */
    } finally {
      running = false
    }
  }
  const timer = setInterval(run, 30000)
  window.addEventListener('forsion-widget-change', run)
  void run()
  return () => {
    disposed = true
    clearInterval(timer)
    window.removeEventListener('forsion-widget-change', run)
  }
}
