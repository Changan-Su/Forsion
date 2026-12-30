import { Skeleton } from '@lcl/engine'
import { TopBar } from '../views/TopBar'

/** 组织的 Unit 启动时在等商业版的 Space:先画左栏和主区的骨架,不挂工作区(见 userSpaces.landOnStartup)。 */
export function StartupHold() {
  return (
    <div className="shell" role="status" aria-busy="true">
      <TopBar />
      <div className="shell-top">
        <div style={{ flex: '0 0 280px' }}><Skeleton variant="list" /></div>
        <div className="shell-work"><Skeleton variant="chat" /></div>
      </div>
    </div>
  )
}
