/** 应用自己重启都走这里:`app.relaunch()` 不给参数就原样沿用这次的启动参数,连只对这次启动有意义的也带上。 */
import { app } from 'electron'
import { relaunchArgs } from './localUnits'

/** 登记重启;退出由调用方来(app.quit / app.exit)。 */
export function relaunchApp(): void {
  const args = relaunchArgs(process.argv.slice(1))
  if (args) app.relaunch({ args })
  else app.relaunch()
}
