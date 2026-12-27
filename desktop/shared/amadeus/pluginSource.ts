/**
 * 已安装 Forsion 插件:manifest.json → ExternalPluginSource 的**纯映射**(无 I/O)。
 * 桌面主进程扫 ~/.forsion/plugins(electron/amadeus/ipc.ts 的 readExternalPlugins)与 Android App 扫
 * 应用私有目录 plugins/(mobile/src/plugins/pluginHost.ts)共用这一份 —— 两端列出来的插件长同一个样,
 * 新加 manifest 字段只改这里。I/O(读 main / README / 图标、bundle 清点、门禁所需的宿主版本)各端自理。
 */
import { AMADEUS_ADDON_API, PLUGIN_CAPABILITIES, declaresExtends, sanitizeAddonOverlay, sanitizeEvents, sanitizeExtends, sanitizeExtensible, sanitizeExtensionPoints, sanitizeGuide, sanitizeInternalsVerified, sanitizeOnboarding, sanitizeRequiresPlugins, type ExternalPluginSource, type PluginExtensionFields } from './ipc'
import { parseManifestRequires } from './manifestRequires'
import { declaredSourcesOf } from '../storeSources'
import { sanitizeNetworkPatterns } from '../pluginNetwork'
import { sanitizeAddonSamplesPath } from '../addonSamples'
import { parseAddonDeep } from '../addonDeep'
import { publicViewId } from '../../../tangu-agent/src/contracts/addonPointSuggestion'

const storeSourcesOf = (pluginId: string, raw: unknown) => { const list = declaredSourcesOf(pluginId, raw); return list.length ? list : undefined }
/** 列表展示用;主进程每次代请求时另从磁盘重读,不信这份。 */
export const networkOf = (raw: unknown): string[] | undefined => { const { patterns } = sanitizeNetworkPatterns(raw); return patterns.length ? patterns : undefined }

/** manifest.json 里宿主会读的字段(全按 unknown 收:第三方写什么都可能)。 */
export interface InstalledPluginManifest {
  id?: unknown
  name?: unknown
  nameEn?: unknown
  version?: unknown
  description?: unknown
  descriptionEn?: unknown
  main?: unknown
  apiVersion?: unknown
  minAppVersion?: unknown
  requiresApp?: unknown
  requiresPlugins?: unknown
  /** 拓展包(2026-12-05+):叠在哪个原插件上。只和 apiVersion 2 一起才算数,见 ipc.ts 的 sanitizeExtends / gatePluginManifest。 */
  extends?: unknown
  deep?: unknown
  /** 拓展包不写代码就能做的改动(2026-12-05+,第 2 步:`commands` 改标题 / 默认键 / 隐藏),见 ipc.ts 的 sanitizeAddonOverlay。 */
  overlay?: unknown
  /** 拓展自带的样例文件(2026-12-09+,第 2 期第 4 步):包里的相对路径,见 shared/addonSamples.ts。 */
  samples?: unknown
  /** 数组或 { plugins?, entitlement? }。这里只取 entitlement;plugins 是 Unit 的包 id,见 manifestRequires.ts。 */
  requires?: unknown
  capabilities?: unknown
  onboarding?: unknown
  guide?: unknown
  fileExtensions?: unknown
  events?: unknown
  views?: unknown
  extensionPoints?: unknown
  extensible?: unknown
  /** Obsidian 式平台旗标:true = 只能在桌面端运行(Android 列出但不装载、市场拒装)。 */
  isDesktopOnly?: unknown
  /** true = ctx.saveData 的数据随 Forsion 账号跨设备同步(用户可在设置里逐个关)。 */
  syncData?: unknown
  /** 商店来源(2026-11-08+):插件往商店左栏加的第三方目录,见 shared/storeSources.ts。 */
  storeSources?: unknown
  /** ctx.net 能访问的主机名模式(2026-11-16+),见 shared/pluginNetwork.ts。 */
  network?: unknown
  /** Only a literal `true` counts. */
  userSites?: unknown
  /** 作者验过内部接口的 Forsion 次版本(2026-11-16+),见 ipc.ts 的 sanitizeInternalsVerified。只用于标注。 */
  internalsVerified?: unknown
}

/** manifest 推导出的展示 / 门禁字段(id、code、文档、图标、blocked 由调用方补)。
 *  ⚠️ name / version / description 沿用桌面原有的宽松取值(`m.name || 目录名`),别在这里顺手收紧 —— 两端同时变。 */
export type InstalledPluginFields = PluginExtensionFields & Pick<ExternalPluginSource,
  'name' | 'version' | 'description' | 'nameEn' | 'descriptionEn' | 'apiVersion' | 'minAppVersion' | 'requiresApp' | 'packageId'
  | 'requiresPlugins' | 'extends' | 'overlay' | 'samples' | 'entitlement' | 'capabilities' | 'internalsVerified' | 'onboarding' | 'guide' | 'events' | 'fileExtensions' | 'isDesktopOnly' | 'syncData' | 'storeSources' | 'network' | 'userSites'>

/** manifest 的 extends → 原插件清单(只认 apiVersion 2;写成 1 的拓展由门禁拒,不当拓展)。解析不出任何一个 → undefined。 */
export function extendsOf(m: { id?: unknown; apiVersion?: unknown; extends?: unknown }, id?: string): ExternalPluginSource['extends'] {
  if (!declaresExtends(m) || m.apiVersion !== AMADEUS_ADDON_API) return undefined
  const { bases } = sanitizeExtends(m.extends, typeof m.id === 'string' ? m.id : id)
  return bases.length ? bases : undefined
}

/** manifest 的 overlay(拓展不写代码的那扇门)。只有拓展包(apiVersion 2 + extends)才读;普通插件写了也不认。 */
export function addonOverlayOf(m: { apiVersion?: unknown; extends?: unknown; overlay?: unknown }): ExternalPluginSource['overlay'] {
  return declaresExtends(m) && m.apiVersion === AMADEUS_ADDON_API ? sanitizeAddonOverlay(m.overlay) : undefined
}

/** manifest 的 samples(拓展自带的样例文件,包里的相对路径)。只有拓展包才认;路径不合规当没写(主进程跑的时候会再核一遍)。 */
export function addonSamplesOf(m: { apiVersion?: unknown; extends?: unknown; samples?: unknown }): ExternalPluginSource['samples'] {
  return declaresExtends(m) && m.apiVersion === AMADEUS_ADDON_API ? sanitizeAddonSamplesPath(m.samples) : undefined
}

export function extensionFieldsOf(m: InstalledPluginManifest): PluginExtensionFields {
  const extensible = sanitizeExtensible(m.extensible)
  const declaredViewIds = Array.isArray(m.views)
    ? [...new Set(m.views.map(entry => typeof entry === 'string' ? entry : entry?.id).filter(publicViewId))]
    : undefined
  const fields: PluginExtensionFields = {
    ...sanitizeExtensionPoints(m.extensionPoints),
    ...(extensible !== undefined && { extensible }),
    ...(declaredViewIds && { declaredViewIds }),
  }
  if (m.deep !== undefined && declaresExtends(m) && m.apiVersion === AMADEUS_ADDON_API) {
    const parsed = parseAddonDeep(m)
    if (parsed.ok) fields.deep = parsed.deep
    else fields.deepProblem = parsed.reason
  }
  return fields
}

/** Forward only sanitized fields. Keep manifests without declarations unchanged. */
export function pluginExtensionFields(src: PluginExtensionFields): PluginExtensionFields {
  const { declaredViewIds, extensionPoints, extensionPointProblems, extensible, deep, deepProblem } = src
  return {
    ...(declaredViewIds && { declaredViewIds }),
    ...(deep && { deep }),
    ...(deepProblem && { deepProblem }),
    ...(extensionPoints && { extensionPoints }),
    ...(extensionPointProblems && { extensionPointProblems }),
    ...(extensible !== undefined && { extensible }),
  }
}

export function installedPluginFields(m: InstalledPluginManifest, dirName: string, id?: string): InstalledPluginFields {
  return {
    ...(/^market-[0-9a-f-]{36}$/.test(dirName) && typeof (m as any).id === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test((m as any).id) && (m as any).id !== id ? { packageId: (m as any).id } : {}),
    name: (m.name as string) || dirName,
    version: (m.version as string) || '0.0.0',
    description: m.description as string | undefined,
    // 英文镜像:纯展示用,坏了就当没有(中文 canonical 永远兜底)。
    nameEn: typeof m.nameEn === 'string' && m.nameEn.trim() ? m.nameEn.trim().slice(0, 120) : undefined,
    descriptionEn: typeof m.descriptionEn === 'string' && m.descriptionEn.trim() ? m.descriptionEn.trim().slice(0, 2000) : undefined,
    apiVersion: typeof m.apiVersion === 'number' ? m.apiVersion : 1,
    minAppVersion: typeof m.minAppVersion === 'string' ? m.minAppVersion : undefined,
    requiresApp: typeof m.requiresApp === 'string' ? m.requiresApp : undefined,
    requiresPlugins: sanitizeRequiresPlugins(m.requiresPlugins, id)?.filter(dep => dep.id !== (m as any).id), // id = 自己(依赖自己的条目丢掉)
    // 拓展包:解析出来的原插件照样带上(被拒的也带,设置页要把它列在原插件名下);能不能装由各端的门禁定。
    extends: extendsOf(m, id),
    overlay: addonOverlayOf(m),
    samples: addonSamplesOf(m),
    entitlement: parseManifestRequires(m.requires)?.entitlement,
    // 敏感能力:只认白名单里的字符串,别的静默丢(插件写什么都不能凭空造出接缝)。
    capabilities: Array.isArray(m.capabilities)
      ? PLUGIN_CAPABILITIES.filter((c) => (m.capabilities as unknown[]).includes(c))
      : undefined,
    internalsVerified: sanitizeInternalsVerified(m.internalsVerified),
    onboarding: sanitizeOnboarding(m.onboarding),
    guide: sanitizeGuide(m.guide),
    events: sanitizeEvents(m.events),
    ...extensionFieldsOf(m),
    fileExtensions: Array.isArray(m.fileExtensions)
      ? m.fileExtensions.filter((x): x is string => typeof x === 'string' && !!x).slice(0, 8)
      : undefined,
    // 只认字面量 true:`"true"` / 1 之类不算声明(与 Obsidian 同口径;漏标的插件在手机上照常装载,用到桌面专属接口时由插件自己的可选链 / 报错兜住)。
    isDesktopOnly: m.isDesktopOnly === true ? true : undefined,
    syncData: m.syncData === true ? true : undefined,
    storeSources: storeSourcesOf(id ?? ((m as any).id as string | undefined) ?? dirName, m.storeSources),
    network: networkOf(m.network),
    ...(m.userSites === true ? { userSites: true } : {}),
  }
}
