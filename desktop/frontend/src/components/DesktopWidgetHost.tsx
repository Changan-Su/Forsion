/** macOS 系统桌面小组件的快照发布挂载点:只在 mac 桌面主窗、包里有写入桥、日历功能在时,启动 5 秒后再挂(不挤启动)。 */
import { Suspense, useEffect, useState } from 'react'
import { getView } from '@lcl/engine'
import { lazyRetry } from '../lazyRetry'
import { windowKind } from '../windowKind'

const Publisher = lazyRetry(() => import('../views/desktopWidgetPublisher'))

export function DesktopWidgetHost(): React.JSX.Element | null {
  const [on, setOn] = useState(false)
  useEffect(() => {
    const w = window.tangu
    if (windowKind() !== 'main' || w?.platform !== 'darwin' || !w.writeDesktopWidget || w.sandbox) return
    const id = setTimeout(() => setOn(true), 5000)
    return () => clearTimeout(id)
  }, [])
  if (!on || !getView('home-tasks')) return null
  return <Suspense fallback={null}><Publisher /></Suspense>
}
