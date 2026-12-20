import { Suspense, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { getView, subscribeViews, ViewErrorBoundary, type Leaf } from '@lcl/engine'
import type { FloatingPanelViewTarget } from '../../../shared/floatingPanel'

export function FloatingViewSurface({ target, onUnavailable, loading, keepTitle }: {
  target: FloatingPanelViewTarget
  onUnavailable?: () => void
  loading?: ReactNode
  keepTitle?: boolean
}) {
  const [params, setParams] = useState<Record<string, unknown>>(() => ({ ...(target.params ?? {}) }))
  const paramsRef = useRef(params)
  paramsRef.current = params
  const seen = useRef(false)
  const view = useSyncExternalStore(subscribeViews, () => getView(target.type))
  useEffect(() => setParams({ ...(target.params ?? {}) }), [target])
  if (view) seen.current = true
  useEffect(() => { if (seen.current && !view) onUnavailable?.() }, [view, onUnavailable])
  const leaf = useMemo<Leaf>(() => ({
    id: `floating:${target.type}`,
    type: target.type,
    loc: 'main',
    get params() { return paramsRef.current },
    setTitle: (title) => { if (!keepTitle) document.title = title },
    setParams: (next) => setParams({ ...next }),
    close: () => onUnavailable?.(),
  }), [target.type, onUnavailable, keepTitle])
  if (!view) return loading ?? <div className="floating-panel-empty">Loading panel…</div>
  const View = view.factory
  return <div className="floating-plugin-view" data-view={target.type}>
    <ViewErrorBoundary resetKey={target.type}><Suspense fallback={loading ?? null}><View leaf={leaf} params={params} /></Suspense></ViewErrorBoundary>
  </div>
}
