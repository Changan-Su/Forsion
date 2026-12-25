/**
 * 桌面连哪个引擎:managed = 本机内置引擎,external = 用户自己部署的后端。
 *
 * 盘上没有 `mode` = 用户没选过 → 用内置引擎。写 `mode` 的只有首启引导里的几种接入和设置页的切换;跳过引导、之后从
 * 账号卡等处登录的人盘上一直没有它,缺省若是 external,界面显示已登录、引擎却从不启动。
 * 下面几种算选过外部,或者不能替用户拿主意,一律不起内置引擎:
 *   - 配置读不出来(传 undefined):不知道用户选过什么;
 *   - 盘上有 `backendUrl` 这个键(值为空也算):只有保存外部连接会写它,而缺省还是 external 时那次保存不写 `mode`;
 *   - 环境变量 TANGU_BACKEND_URL 给了外部地址;
 *   - 产品不带引擎,或在插件沙箱里。
 */
export type EngineMode = 'managed' | 'external'

export interface EngineModeContext {
  /** 产品带内置引擎,且不在插件沙箱里。 */
  engineAvailable: boolean
  /** 环境变量 TANGU_BACKEND_URL。 */
  envBackendUrl?: string
}

export function resolveEngineMode(shell: { mode?: unknown; backendUrl?: unknown } | undefined, ctx: EngineModeContext): EngineMode {
  if (!shell) return 'external'
  if (shell.mode === 'managed' || shell.mode === 'unit') return 'managed' // 'unit' 是已废除的旧值
  if (shell.mode !== undefined) return 'external'
  if (!ctx.engineAvailable || ctx.envBackendUrl?.trim()) return 'external'
  return shell.backendUrl === undefined ? 'managed' : 'external'
}
