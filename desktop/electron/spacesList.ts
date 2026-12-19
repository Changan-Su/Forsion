/**
 * Space recipe list, moved out of main.ts so it can be tested: user Spaces under `<home>/spaces/` plus recipes bundled
 * in plugin folders (`plugins/<dir>/spaces/<slug>/space.json`) and in development copies.
 */
import { readFile, readdir } from 'fs/promises'
import { join } from 'path'
import { declaresExtends, gatePluginManifest } from '@amadeus-shared/ipc'
import { bindRecipeToPlugin, effectivePluginId } from '../shared/products'
import { MARKET_INSTALL_DIR } from '../shared/pluginAliases'
import { readSpaceIconDataUrl } from './spaceIcon'
import { supersededPluginDirs } from './supersededPlugins'

/** `dir`: the installed plugin folder a bundled recipe came from (absent for user Spaces and development copies). */
export type SpaceRecipeEntry = { slug: string; json: string; plugin?: string; iconUrl?: string; addon?: true; dir?: string }
export type SpaceRecipeDeps = {
  /** Forsion home (`~/.tangu`). */
  homeDir: string
  appVersion: string
  /** Development copies the loader accepted (refused ones excluded). `addon` = the copy declares `extends`. */
  devRoots?: () => Promise<Array<{ id: string; dir: string; addon?: boolean }>>
}

/** 用户/插件 Space 配方清单(spaces:list IPC 与 unitWeb /unit/spaces 共用的唯一真源):
 *  ~/.tangu/spaces/<slug>/space.json + 插件捆绑包内嵌 plugins/<id>/spaces/<slug>/space.json。
 *  设备页(B 端渲染)没有这份数据就装不出插件 Space → Ribbon 上一个插件图标都没有(2026-08-24 实测),
 *  而方案 §拍板口径是「A 看到 B 的完整 Forsion(含 Ribbon/Space)」。 */
export async function readSpaceRecipes(opts: { dev?: boolean; addons?: boolean }, deps: SpaceRecipeDeps): Promise<SpaceRecipeEntry[]> {
  const out: SpaceRecipeEntry[] = []
  // 自绘图标(space.json 的 iconFile)在这里读成 data URL 随清单带回去:设备页同源拿到,渲染层不必再开一条 IPC。
  // ponytail: 每枚 ≤256KB 的 base64 直接进清单;插件多到拖慢 loadUserSpaces 再改走 amadeus-asset: 协议按需取。
  const entry = async (slug: string, dir: string, plugin?: { id: string; dir: string; manifestId?: unknown; addon?: boolean; folder?: string }): Promise<void> => {
    const raw = await readFile(join(dir, 'space.json'), 'utf8')
    const json = plugin ? bindRecipeToPlugin(raw, plugin.manifestId, plugin.id) : raw
    const iconUrl = await readSpaceIconDataUrl(json, plugin ? [dir, plugin.dir] : [dir])
    out.push({ slug, json, ...(plugin ? { plugin: plugin.id } : {}), ...(iconUrl ? { iconUrl } : {}), ...(plugin?.addon ? { addon: true as const } : {}), ...(plugin?.folder ? { dir: plugin.folder } : {}) })
  }
  const bundled = async (id: string, pdir: string, manifestId?: unknown, addon?: boolean, folder?: string): Promise<void> => {
    try {
      const sroot = join(pdir, 'spaces')
      for (const e of (await readdir(sroot, { withFileTypes: true })).filter((x) => x.isDirectory())) {
        try { await entry(e.name, join(sroot, e.name), { id, dir: pdir, manifestId, addon, folder }) } catch { /* 无 space.json 跳过 */ }
      }
    } catch { /* 无 spaces/ 子目录 */ }
  }
  try {
    const base = join(deps.homeDir, 'spaces')
    for (const e of (await readdir(base, { withFileTypes: true })).filter((x) => x.isDirectory())) {
      try { await entry(e.name, join(base, e.name)) } catch { /* 无 manifest 跳过 */ }
    }
  } catch { /* 目录不存在 = 空 */ }
  // 开发副本(插件沙箱 / 开发态加载)排在安装版前面、遮住同 id 的安装版:与 readExternalPlugins 同一口径。
  // 以前这里只扫安装目录,沙箱里插件带的 Space 永远列不出来(11-03 反馈)。设备页(unitWeb)不带开发来源。
  const shadowed = new Set<string>()
  if (opts.dev && deps.devRoots) {
    for (const p of await deps.devRoots().catch(() => [])) { shadowed.add(p.id); await bundled(p.id, p.dir, undefined, p.addon === true) }
  }
  try {
    const proot = join(deps.homeDir, 'plugins')
    const dirs = (await readdir(proot, { withFileTypes: true })).filter((x) => x.isDirectory() && !x.name.startsWith('.'))
    // 同一个包的普通目录 + 商店安装:旧副本的 Space 不列(插件列表同一条规则)。以前两份都列、同 Space id 先到先得,
    // 普通目录排在前 —— 装了商店版,看到的还是旧副本的 Space。
    const replaced = await supersededPluginDirs(proot, dirs.map((x) => x.name))
    // Several plain folders can declare the same ID; the loader runs at most one of them. Each bundled recipe carries
    // its folder (`dir`) so the renderer lists only the copy the loader picked, instead of matching by the shared ID.
    for (const p of dirs.filter((x) => !replaced.has(x.name))) {
      let pid: string
      let manifestId: unknown
      let addon = false
      try {
        const m = JSON.parse(await readFile(join(proot, p.name, 'manifest.json'), 'utf8')) as { id?: unknown; apiVersion?: unknown; minAppVersion?: unknown; extends?: unknown }
        manifestId = m.id
        // 归属 id 与插件装载器(amadeus/ipc.ts pluginIdOf)同一条规则:商店目录 market-<uuid> 就是运行身份
        const cand = effectivePluginId(p.name, manifestId)
        if (!cand) continue // manifest id 与目录名皆非法 → 与拒载口径一致
        if (shadowed.has(cand) || (MARKET_INSTALL_DIR.test(p.name) && typeof manifestId === 'string' && shadowed.has(manifestId))) continue
        // 版本门禁挡住的插件(接口版本不符 / 应用太旧)不跑,它的 Space 也不列:只摆内置视图的配方照样过得了渲染层的校验,
        // 插件没在跑、Space 却冒出来(手机 listSpaces 同口径)。
        // Add-on packages pass only for the desktop's own list while the add-ons switch is on (the loader's rule). Their
        // recipes carry `addon`: the renderer lists them only while that add-on runs (a refused or disabled add-on shows
        // nothing). The device page (unitWeb) never runs add-ons, so it never lists their Spaces.
        if (gatePluginManifest(m, deps.appVersion, { addons: opts.addons === true })) continue
        addon = declaresExtends(m)
        pid = cand
      } catch { continue } // 无 manifest.json = 非插件目录,跳过
      await bundled(pid, join(proot, p.name), manifestId, addon, p.name)
    }
  } catch { /* plugins 目录不存在 = 无捆绑包 */ }
  return out
}
