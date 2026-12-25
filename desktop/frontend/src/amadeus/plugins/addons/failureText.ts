/**
 * 拓展那几条路上主进程的失败 → 界面上的人话(G-ui ⑦,12-12)。
 *
 * 主进程在这几条路上只给英文原文(`code` 过不了 IPC,渲染层只拿得到 message;rebase 的回包另带 `code`):
 *  · 商店同版本重装留不了底(marketInstall.ts `ADDON_KEEP_FAILED`)、挪开了没挪回(addonRebase.ts RebaseError 'moved',不带 `install:`)、
 *    装着的那份读不出(`install: the installed copy could not be read`)、本机适配过的那份存不进旧版(`install: the adapted copy could not be kept:`)、
 *    留底槽写不进('slot')、摘要算不出('digest')、装着的普通插件不能原地改成拓展;
 *  · 「让 Tangu 适配」换上 / 换回(rebase.ts、AddonRebaseCard)回包里的 `code`。
 * 认得的按机器码换成中英成对的一句:发生了什么、装着的那份动没动、用户能做什么;认不出的给一句通用的,原文只进开发日志。
 * 普通插件更新留底失败不分开关。其余只在拓展开着且是拓展时换词。
 * 英文是接在「Couldn’t install X: 」这类冒号后面的半句,首字母小写。
 */
import { registerMessages, translate } from '../../../i18n'
import { ipcErrorText } from '../../../ipcError'
import { addonsEnabled } from './flag'

registerMessages({
  'addonFail.pluginKeepFailed': {
    zh: '没能备份旧版本，所以这次没有更新。装着的那份没动，可以稍后再试。',
    en: 'couldn’t back up the previous version, so the update was skipped. The installed copy is unchanged. Try again later.',
  },
  'addonFail.keepFailed': {
    zh: '没能先给装着的那份留一份底，所以没有重装。装着的那份原样没动，可以稍后再试。',
    en: 'couldn’t keep a backup of the installed copy first, so nothing was reinstalled. The installed copy is unchanged; try again later.',
  },
  'addonFail.moved': {
    zh: '装着的那份挪到一边后，没能确认放回原处。它留在本机，下次启动 Forsion 时会自动放回；在那之前这个拓展可能用不了。',
    en: 'the installed copy was moved aside and couldn’t be confirmed back in place. It’s kept on this device and is put back the next time Forsion starts; until then this add-on may not work.',
  },
  'addonFail.installedUnreadable': {
    zh: '读不出装着的那份，所以没有安装。装着的那份原样没动，可以稍后再试。',
    en: 'the installed copy couldn’t be read, so nothing was installed. It’s unchanged; try again later.',
  },
  'addonFail.adaptedKeepFailed': {
    zh: '没能先把本机适配过的那份存进旧版本，所以没有更新。装着的那份原样没动，可以稍后再试。',
    en: 'couldn’t keep the copy adapted on this device as an older version first, so nothing was updated. The installed copy is unchanged; try again later.',
  },
  'addonFail.fingerprint': {
    zh: '有文件读不出来，核对不了，所以什么都没换。装着的那份原样没动，可以稍后再试。',
    en: 'some files couldn’t be read to check them, so nothing was changed. The installed copy is unchanged; try again later.',
  },
  'addonFail.notAddonInPlace': {
    zh: '这里装着的是普通插件，不能直接换成拓展。先在设置 › 插件里卸载它，再装。',
    en: 'a regular plugin is installed here and can’t be turned into an add-on in place. Uninstall it in Settings › Plugins first, then install.',
  },
  'addonFail.noBackup': {
    zh: '换上前留的那份已经不在了或不完整，没法换回。装着的那份原样没动。',
    en: 'the copy kept before the swap is gone or incomplete, so it can’t be put back. The installed copy is unchanged.',
  },
  'addonFail.changedSince': {
    zh: '这个拓展的文件在这期间被改过，为了不盖掉那些改动，什么都没换。装着的那份原样没动。',
    en: 'this add-on’s files changed in the meantime, so nothing was put over those changes. The installed copy is unchanged.',
  },
  'addonFail.sourceGone': {
    zh: '这个拓展已经不在原来的位置了，什么都没动。',
    en: 'this add-on is no longer where it was. Nothing was changed.',
  },
  'addonFail.nothingToRestore': {
    zh: '现在没有可以换回的那份，什么都没动。',
    en: 'there’s nothing to put back right now. Nothing was changed.',
  },
  'addonFail.notReady': {
    zh: '这份还没核对通过，没有换上。装着的那份原样没动。',
    en: 'this copy hasn’t passed the checks, so it wasn’t swapped in. The installed copy is unchanged.',
  },
  'addonFail.switchedOff': {
    zh: '插件拓展已关闭，什么都没动。',
    en: 'plugin add-ons are turned off. Nothing was changed.',
  },
  // 拓展带自己的工具和技能(第 5 期第 7 步):商店装 / 更新这种拓展时主进程拒的几种(原文见 shared/amadeus/ipc.ts、marketInstall.ts)
  'addonFail.engineOff': {
    zh: '这个拓展带给 Tangu 的工具或技能，这台 Forsion 还没打开「拓展的工具和技能」，所以没有安装。什么都没动。',
    en: 'this add-on brings tools or skills for Tangu, and this Forsion doesn’t have add-on tools and skills turned on, so nothing was installed.',
  },
  'addonFail.engineAgents': {
    zh: '这个拓展带了 agents/（Agent 定义），拓展不能带，所以没有安装。请联系作者。',
    en: 'this add-on carries agents/ (agent definitions), which add-ons can’t, so nothing was installed. Contact its author.',
  },
  'addonFail.engineMinApp': {
    zh: '这个拓展带工具或技能，却没写够高的最低 Forsion 版本，所以没有安装。请联系作者。',
    en: 'this add-on brings tools or skills but doesn’t declare a high enough minimum Forsion version, so nothing was installed. Contact its author.',
  },
  'addonFail.engineInPlace': {
    zh: '装着的这份带工具或技能，新版已经不是拓展，不能直接更新。先在设置 › 插件里卸载它，再装新版。',
    en: 'the installed copy brings tools or skills and the new release is no longer an add-on, so it can’t be updated in place. Uninstall it in Settings › Plugins first, then install the new version.',
  },
  'addonFail.generic': {
    zh: '没有完成，详细原因记在开发日志里。可以稍后再试。',
    en: 'it didn’t finish; the details are in the developer log. Try again later.',
  },
})

/** 主进程报错的原文(剥掉 ipcRenderer.invoke 包的 "Error invoking remote method '…': Error: " 前缀;marketService 另存在 raw 上)。 */
function rawOf(e: unknown): string {
  if (typeof e === 'string') return e
  const x = e as { raw?: unknown; message?: unknown; error?: unknown } | null | undefined
  const s = typeof x?.raw === 'string' ? x.raw : typeof x?.message === 'string' ? x.message : typeof x?.error === 'string' ? x.error : String(e ?? '')
  return s.replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '')
}

// 主进程原文里稳定的那几段(marketInstall.ts / addonRebase.ts / marketPluginUpdates.ts),按出现的先后认:
// ADDON_KEEP_FAILED 后面接着 storeReinstall 自己的原文(可能是 'slot' / 'digest' 那几句),所以它排最前。
export const pluginKeepFailed = (e: unknown): boolean =>
  (e as { code?: unknown } | null)?.code === 'PLUGIN_KEEP_FAILED' ||
  rawOf(e).startsWith('install: the installed version could not be kept, so nothing was replaced')
const MESSAGES: Array<[RegExp, string]> = [
  [/install: the installed copy could not be kept, so nothing was replaced/, 'addonFail.keepFailed'],
  [/the installed copy was moved aside and could not be put back yet/, 'addonFail.moved'],
  [/install: the installed copy could not be read/, 'addonFail.installedUnreadable'],
  [/install: the adapted copy could not be kept/, 'addonFail.adaptedKeepFailed'],
  [/the copy that is installed can't be kept \(the backup folder can't be written\), so nothing was replaced/, 'addonFail.keepFailed'],
  [/can't be fingerprinted[\s\S]*nothing was replaced/, 'addonFail.fingerprint'],
  [/install: an installed plugin cannot be turned into an add-on in place/, 'addonFail.notAddonInPlace'],
  [/add-ons cannot carry engine content \(tangu-plugins\/, skills\/, agents\/\) yet/, 'addonFail.engineOff'],
  [/add-ons cannot carry agents\//, 'addonFail.engineAgents'],
  [/add-ons that carry tangu-plugins\/ or skills\/ must declare "minAppVersion"/, 'addonFail.engineMinApp'],
  [/an add-on that carries tools or skills cannot be updated in place/, 'addonFail.engineInPlace'],
]
// rebase 回包的 code(addonRebase.ts start / swap / restore;同一个码可能来自不同动作,那几句不写死是哪个动作:
// digest = 开始适配 / 重装时有文件读不出,changed = 换上 / 换回时文件刚被改过;slot / not-ready / no-backup / not-swapped 各只出在一个动作上)
const CODES: Record<string, string> = {
  moved: 'addonFail.moved',
  slot: 'addonFail.keepFailed',
  digest: 'addonFail.fingerprint',
  'no-backup': 'addonFail.noBackup',
  changed: 'addonFail.changedSince',
  source: 'addonFail.sourceGone',
  'not-swapped': 'addonFail.nothingToRestore',
  'not-ready': 'addonFail.notReady',
  off: 'addonFail.switchedOff',
}

/** 认得的失败 → 那一句(当前语言);认不出 = null。`e` = 抛出来的错,或 rebase 的回包 `{ code, error }`。 */
export function knownAddonFailure(e: unknown): string | null {
  if (pluginKeepFailed(e)) return translate('addonFail.pluginKeepFailed')
  const msg = rawOf(e)
  for (const [re, key] of MESSAGES) if (re.test(msg)) return translate(key)
  const code = (e as { code?: unknown } | null | undefined)?.code
  if (typeof code === 'string' && Object.prototype.hasOwnProperty.call(CODES, code)) return translate(CODES[code])
  return null
}

/** 拓展那几条路上的失败 → 界面上那一句:认得的说清楚 > 原来就有中英文案的原因码(`localized`,如 ipcLocalized / sourceErrorText)>
 *  通用的一句,原文只进开发日志(`where` 写进日志,说是哪一步)。 */
export function addonFailureText(e: unknown, where: string, localized?: (e: unknown) => string | null): string {
  const known = knownAddonFailure(e) ?? localized?.(e) ?? null
  if (known) return known
  console.warn(`[amadeus] add-on ${where} failed:`, rawOf(e) || e)
  return translate('addonFail.generic')
}

/** ipcError.ts 认得的原因码(没登录、插件找不到……)→ 它那一句;认不出(原样透传的)= null。 */
export function ipcLocalized(e: unknown): string | null {
  const text = ipcErrorText(e)
  return text === rawOf(e) ? null : text
}

/** 商店那两处(MarketModal 装 / 退回)取词:插件拓展开着、这一项是拓展 → 认得的人话 > 原来就有中英文案的原因码(`localized`,
 *  如 sourceErrorText)> 通用的一句(原文进开发日志);否则 `fallback(e)` —— 原来那一句,逐字不变(关态 / 商店别的条目)。 */
export function marketAddonFailText(e: unknown, addon: boolean, fallback: (e: unknown) => string, localized?: (e: unknown) => string | null): string {
  if (!addon || !addonsEnabled()) return pluginKeepFailed(e) ? translate('addonFail.pluginKeepFailed') : fallback(e)
  return addonFailureText(e, 'store', localized)
}
