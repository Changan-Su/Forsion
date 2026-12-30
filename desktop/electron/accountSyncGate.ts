/**
 * 不参加账号同步的那份 Forsion(hostRole.ts 的 accountSyncAllowed() === false,现在只有组织的 Unit)交给内置包主进程半身的接缝。
 *
 * 关口放在宿主这一侧:Extend 自己从 npm 更新,版本和宿主不同步,靠它自觉就漏了老版本。做三件事:
 *   · 不给同步要用的接缝成员 —— Extend 缺哪个就整块不注册(笔记 / Agent / 资料的同步、云端笔记库、在线库、远程同步的 Forsion 云端后端);
 *   · 不注册会把账号里的内容摆到面前、或把本机内容传上去的通道(云盘浏览与传输、在线库代发、诊断上传);
 *   · 渲染层的通用云端请求 `cloud:fetch` 拒掉下面这些路径。
 * 引擎那一侧由环境变量 FORSION_ACCOUNT_SYNC=off 关(backendManager → tangu-agent cloudSyncAccount.ts)。
 *
 * 照旧放行:
 *   · 账号本身的事:登录、额度、会员、成就进度(只有次数)、官方消息收件箱、匿名遥测、商店浏览与安装、自己的合集与提议、组织接口;
 *   · 用户自己点一次才上传的事:发布造物(connect:publish)、投稿插件(cloud:marketSubmit)、发反馈(feedback:submit)。它们会把选中的本机内容传到登录的账号下。
 */
import type { CloudHost } from './cloudHost'
import type { RemoteBackendFactory } from './remotesync/backends'

/** 同步要用的接缝成员。新加同步用的接缝时加进来。 */
export const ACCOUNT_SYNC_SEAMS = [
  'contentSync', 'syncTargets', 'syncRecords', 'setAmadeusSyncFactory', 'openLibrary', 'canOpenOnline',
  'engineDiagnostics',
] as const satisfies readonly (keyof CloudHost)[]

const CHANNEL_PREFIXES = ['cloudvault:', 'penzor:', 'vaultsync:', 'contentsync:', 'diagnostics:']
export const isAccountSyncChannel = (channel: string): boolean => CHANNEL_PREFIXES.some((p) => channel.startsWith(p))

/** `/api` 之后的路径前缀:装着账号里的笔记、文件、Agent、记忆、插件数据、个人订阅的拓展和模型偏好。 */
export const ACCOUNT_SYNC_PATHS = [
  '/amadeus', '/remotesync', '/plugin-data', '/files', '/trash', '/exports', '/storage/source-files', '/storage/source-trash', '/storage/files-by-app',
  '/market/subscriptions', '/settings/model-preferences', '/brain/agents', '/brain/memory', '/brain/log', '/brain/storage',
] as const

/** 路径按服务端会看到的样子比:解掉 `.` / `..` 与百分号编码、并掉重复的斜杠、不分大小写。解不开 = 拒。 */
export function isAccountSyncPath(path: unknown): boolean {
  if (typeof path !== 'string') return true
  let p: string
  try {
    p = new URL(`http://host/${path.replace(/^[/\\]+/, '')}`).pathname
    // 一直解到不再变:服务端前面有几层代理、各解几次不知道。每解一层都会变短,20 层还没完的不是正常路径
    for (let i = 0; p.includes('%'); i++) {
      const next = new URL(`http://host${decodeURIComponent(p)}`).pathname
      if (next === p) break
      if (i >= 20) return true
      p = next
    }
  } catch { return true }
  p = p.replace(/\/{2,}/g, '/').toLowerCase()
  return ACCOUNT_SYNC_PATHS.some((d) => p === d || p.startsWith(`${d}/`)) || /^\/market\/items\/[^/]+\/subscription\/?$/.test(p)
}

export const ACCOUNT_SYNC_OFF = 'account_sync_off'

export function withoutAccountSync(host: CloudHost, log: (m: string) => void = () => {}): CloudHost {
  const gated: CloudHost = { ...host }
  for (const k of ACCOUNT_SYNC_SEAMS) delete (gated as Partial<CloudHost>)[k]
  // 远程同步:用户自己填的网盘照旧;Forsion 云端(penzor)按账号走,不收
  gated.registerRemoteSyncBackend = (name: string, factory: RemoteBackendFactory) => {
    if (name === 'penzor') { log('[account-sync] off for this Unit: penzor backend not registered'); return }
    host.registerRemoteSyncBackend(name, factory)
  }
  // 接缝还在但给 null:Extend 据此不取也不报。删掉的话它会当成桌面版太旧,报到账号名下
  if (host.museControl) gated.museControl = () => null
  gated.handle = (channel, fn) => {
    if (isAccountSyncChannel(channel)) return
    if (channel !== 'cloud:fetch') { host.handle(channel, fn); return }
    host.handle(channel, (event, ...args) => isAccountSyncPath((args[0] as { path?: unknown } | null | undefined)?.path)
      ? { status: 403, error: ACCOUNT_SYNC_OFF } : fn(event, ...args))
  }
  return gated
}
