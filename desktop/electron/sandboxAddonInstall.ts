/**
 * 插件沙箱「安装到我的 Forsion」对拓展的那道闸(插件二次拓展第 5 期第 5 步,12-18)。
 *
 * 拓展的界面那一半靠「在 Forsion 中加载」(开发副本,原地跑);带的工具和技能(tangu-plugins/、skills/)只认共享 plugins/ 下的
 * 目录名,所以要装进去才进引擎。安装按钮只对这种拓展放开,而且要这次启动开着「拓展的工具和技能」(pluginAddonEngineEnabled)。
 * 开关和点名是宿主的策略,不是安全边界,和现有的装插件、开关插件接口同级。
 *
 * - 源(安装时判拷到旁边的那一份,判的就是要换上去的字节):不是拓展 → 不管;开关关着 → 拒;不带 tangu-plugins/、skills/ → 拒
 *   (改去「加载」);门禁(gateInstalledPlugin,addonEngine + strict:agents/ 照拒、minAppVersion 不够拒)不过 → 拒;读不出 → 拒。
 * - 目标(<plugins>/<id>):不在 → 行;读不出 → 拒;装着一份普通插件(清单没写 extends)→ 拒(不把普通插件原地改成拓展,先卸再装);
 *   清单读不出 → 拒;目录在、不是空的却没有清单 → 拒(不知道里面是什么,不整个换掉)。和商店安装的 assertAddonInstallTarget 不同:这里是整目录替换,不留上一版的文件,所以装着的那份
 *   已经带工具 / 技能也照换(商店解包不删旧文件,那边才拒原地覆盖)。
 */
import { lstat, readdir, readFile } from 'fs/promises'
import { join } from 'path'
import { ADDON_ENGINE_ALLOWED_DIRS, declaresExtends } from '../shared/amadeus/ipc'
import { effectivePluginId } from '../shared/products'
import { engineHalfDirsIn, gateInstalledPlugin } from './marketInstall'

/** 开关关着(或这一版没有这个功能)时,沙箱安装拒拓展的原因。 */
export const SANDBOX_ADDON_INSTALL_OFF = 'add-ons are not installed from the sandbox: load the add-on into Forsion from its Creations project instead (installing one is only for add-ons that bring tools or skills, with "Add-on tools and skills" turned on)'
/** 开关开着、但拓展不带工具和技能:不用装,去加载。 */
export const SANDBOX_ADDON_INSTALL_NO_ENGINE = 'this add-on brings no tools or skills (tangu-plugins/ or skills/), so there is nothing to install: load it into Forsion from its Creations project instead'
export const SANDBOX_ADDON_INSTALL_OVER_PLUGIN = 'an installed plugin cannot be turned into an add-on in place; uninstall it first'
export const SANDBOX_ADDON_INSTALL_TARGET_UNREADABLE = 'the installed copy could not be read, so it was left as it is'

export type SandboxAddonVerdict = { ok: true; addon: boolean } | { ok: false; error: string }

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/** 判一个要装的目录(拷到旁边的那一份,或确认前的源目录)。 */
export async function checkSandboxAddonSource(dir: string, opts: { engineOn: boolean; appVersion: string | null; selfId?: string }): Promise<SandboxAddonVerdict> {
  let m: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false, error: 'manifest.json must be a JSON object' }
    m = parsed as Record<string, unknown>
  } catch (e) {
    return { ok: false, error: `manifest.json could not be read: ${errText(e)}` }
  }
  if (!declaresExtends(m)) return { ok: true, addon: false }
  if (!opts.engineOn) return { ok: false, error: SANDBOX_ADDON_INSTALL_OFF }
  let dirs: string[] | null
  try { dirs = await engineHalfDirsIn(dir, { strict: true }) } catch (e) { return { ok: false, error: `the add-on folder could not be read: ${errText(e)}` } }
  if (!dirs?.some((d) => ADDON_ENGINE_ALLOWED_DIRS.includes(d))) return { ok: false, error: SANDBOX_ADDON_INSTALL_NO_ENGINE }
  // 判拷到旁边的那一份时目录名是临时的:身份由调用方按要装进去的那个目录给(没给才按这个目录名算)
  const selfId = opts.selfId ?? effectivePluginId(dir.split(/[\\/]/).filter(Boolean).pop() || '', m.id) ?? undefined
  try {
    const gate = await gateInstalledPlugin(dir, m, opts.appVersion, { addons: true, selfId, strict: true, addonEngine: true })
    if (gate.blocked || gate.reason) return { ok: false, error: gate.reason ?? `this add-on is not supported by this Forsion (${gate.blocked})` }
  } catch (e) {
    return { ok: false, error: `the add-on folder could not be read: ${errText(e)}` }
  }
  return { ok: true, addon: true }
}

/** 判装到哪里(<plugins>/<id>):只在要装的是拓展时调。 */
export async function checkSandboxAddonTarget(dest: string): Promise<SandboxAddonVerdict> {
  // 「不在」只认 lstat 的 ENOENT(悬空的软链也算在,不当空位)
  try { await lstat(dest) } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return { ok: true, addon: true }
    return { ok: false, error: SANDBOX_ADDON_INSTALL_TARGET_UNREADABLE }
  }
  // 清单按装载器的路径读(大小写不敏感的盘上 Manifest.json 也读得到,不会当成没有)
  let raw: string
  try {
    raw = await readFile(join(dest, 'manifest.json'), 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code !== 'ENOENT') return { ok: false, error: SANDBOX_ADDON_INSTALL_TARGET_UNREADABLE }
    // 没有清单:空目录当空位;有东西就不知道是什么,不整个换掉
    try { return (await readdir(dest)).length === 0 ? { ok: true, addon: true } : { ok: false, error: SANDBOX_ADDON_INSTALL_TARGET_UNREADABLE } } catch { return { ok: false, error: SANDBOX_ADDON_INSTALL_TARGET_UNREADABLE } }
  }
  let current: unknown
  try { current = JSON.parse(raw) } catch { return { ok: false, error: SANDBOX_ADDON_INSTALL_TARGET_UNREADABLE } }
  if (!current || typeof current !== 'object' || !declaresExtends(current as { extends?: unknown })) return { ok: false, error: SANDBOX_ADDON_INSTALL_OVER_PLUGIN }
  return { ok: true, addon: true }
}
