/**
 * 主进程抛给界面的错误 → 当前语言的文案。
 *
 * 主进程只给语言中立的原因码:`code` 或 `code: <细节>`(细节是路径 / 底层报错,原样带出);文案在这里套,
 * 切语言跟着走。不认识的原样透传 —— 网络 / 引擎 / 系统报错本来就不是我们的句子,不去猜。
 * 顺带剥掉 ipcRenderer.invoke 拒绝时 Electron 包的 "Error invoking remote method '…': Error: " 前缀
 * (同 marketService 的 unwrapIpcError;那边是另一会话未提交的改动,不互相 import)。
 */
import { translate } from './i18n'

// 字面量 key:i18nCoverage 按字面量扫「用到的 key 都在字典里」,别改成拼接。
const KEYS: Record<string, string> = {
  'not-logged-in': 'ipcerr.notLoggedIn',
  'login-expired': 'ipcerr.loginExpired',
  'vault-missing': 'ipcerr.vaultMissing',
  // 智库设置文件(amadeus-config)读不了 / 解析不了 / 形状不对(electron/amadeus/settings.ts):宿主不拿默认值盖它,原样留着。
  // 读不了(I/O)让人查权限;内容坏的两种别引到权限上
  'amadeus-config-unreadable': 'ipcerr.amadeusConfigUnreadable',
  'amadeus-config-unparseable': 'ipcerr.amadeusConfigCorrupt',
  'amadeus-config-malformed': 'ipcerr.amadeusConfigCorrupt',
  // 旧 remotesync 那一轮(electron/remotesyncIpc.ts runNow):条目同步的名单算不出来(设置读不了 / 名单读不懂 / 条目库根打不开),不跑
  'entry-ignores-unknown': 'ipcerr.entryIgnoresUnknown',
  'mirror-missing': 'ipcerr.mirrorMissing',
  'scan-failed': 'ipcerr.scanFailed',
  'invalid-space-id': 'ipcerr.invalidSpaceId',
  'invalid-plugin-id': 'ipcerr.invalidPluginId',
  'not-user-plugin': 'ipcerr.notUserPlugin',
  'plugin-not-found': 'ipcerr.pluginNotFound',
  'mcp-name-reserved': 'ipcerr.mcpNameReserved',
  // 从其他 AI 导入 MCP(electron/discovery/importer.ts):原有的 MCP 配置读不了 / 内容坏了,没写盘;细节 = 文件路径
  'mcp-config-unreadable': 'ipcerr.mcpConfigUnreadable',
  'mcp-config-corrupt': 'ipcerr.mcpConfigCorrupt',
  // 电脑历史:有记录用这会儿取不到的密钥加密(词条在 components/computerHistoryMessages.ts)
  'ch-records-locked': 'computerHistory.recordsLocked',
}

const unwrap = (e: unknown): string => {
  const raw = typeof e === 'string' ? e : (e as Error)?.message || String(e)
  return raw.replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '')
}

/** 主进程给的原因码(`code` / `code: <细节>` 里的 code);不是这种形状就 null。 */
export function ipcErrorCode(e: unknown): string | null {
  return /^([a-z-]+)(?:: [\s\S]*)?$/.exec(unwrap(e))?.[1] ?? null
}

export function ipcErrorText(e: unknown): string {
  const msg = unwrap(e)
  const m = /^([a-z-]+)(?:: ([\s\S]*))?$/.exec(msg)
  const key = m && KEYS[m[1]]
  return key ? translate(key, { detail: m![2] ?? '' }) : msg
}
