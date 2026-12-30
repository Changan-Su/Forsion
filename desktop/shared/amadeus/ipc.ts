import type { OnlineLandingCommit, OnlineLandingDownload, OnlineLandingPrepare, OnlineLandingSeal, OnlineLandingSealOptions, OnlineLandingWait } from './onlineLanding'
// The IPC contract shared by main (handlers), preload (bridge), and renderer (consumer).
import type { PluginStorageRequest } from './pluginStorage'
import type { AddonDeep, DeepReason } from '../addonDeep'
import { cmpVersion } from '../../../tangu-agent/src/contracts/lenientVersion'
import { FORSION_ADDON_PROBLEMS, FORSION_BASE_ID, forsionAddonProblem, type ForsionAddonManifest } from '../builtinAddon'
import type { LoadedPage, PageManifest } from './compiler/types'
import type { DbFile } from './db/schema'
import type { TrashPolicy } from './trashPolicy'
import type { MdMark } from './mdMarks'
import { isDesktopPermissionId, type DesktopPermissionId } from '../desktopPermissions'

export const IPC = {
  openVault: 'vault:open',
  restoreVault: 'vault:restore',
  // 本机多智库(第 1 步):清单 / 切换 / 新建 / 移出清单 / 在访达中显示
  listVaults: 'vaults:list',
  listVaultsForMenu: 'vaults:list-for-menu',
  switchVault: 'vaults:switch',
  createVault: 'vaults:create',
  forgetVault: 'vaults:forget',
  revealVault: 'vaults:reveal',
  // 插件 ctx.app.vaults(2026-11-27+):含当前开着的云端镜像库;配置读失败 reject。不走 vault 面派发表(设备页拿不到)
  pluginVaults: 'vaults:plugin-list',
  listPages: 'vault:list',
  listFiles: 'vault:files',
  loadPage: 'page:load',
  readPage: 'page:read',
  newPage: 'page:new',
  savePage: 'page:save',
  renamePage: 'page:rename',
  reconcilePage: 'page:reconcile',
  saveAsset: 'asset:save',
  saveVaultBytes: 'vault:save-bytes',
  readVaultBytes: 'vault:read-bytes',
  statPath: 'vault:stat',
  docCommit: 'doc:commit',
  docRead: 'doc:read',
  docId: 'doc:id',
  docVersions: 'doc:versions',
  docReadVersion: 'doc:read-version',
  readExternalPdf: 'pdf:external-read',
  readExternalOffice: 'office:external-read',
  openExternalWithSystem: 'file:external-open-system',
  openVaultFileWithSystem: 'file:vault-open-system',
  exportExternalPdf: 'pdf:external-export',
  writeExternalPdfAnnotations: 'pdf:external-annotations',
  saveAttachment: 'attachment:save',
  openAttachment: 'attachment:open',
  copyAttachment: 'attachment:copy',
  openVaultFile: 'vault:open-file',
  exportPdf: 'page:export-pdf',
  exportCsv: 'db:export-csv',
  externalChange: 'page:external-change',
  search: 'vault:search',
  backlinks: 'vault:backlinks',
  exclusiveAssets: 'vault:exclusive-assets',
  reindex: 'vault:reindex',
  listTags: 'vault:tags',
  listMarks: 'vault:marks',
  patchMark: 'vault:patch-mark',
  pagesByTag: 'vault:tag-pages',
  deletePage: 'page:delete',
  transferEntry: 'page:transfer-entry',
  movePage: 'page:move',
  resolveEmbed: 'embed:resolve',
  blockBacklinks: 'embed:backlinks',
  listFolders: 'vault:folders',
  createFolder: 'folder:create',
  renameFolder: 'folder:rename',
  deleteFolder: 'folder:delete',
  moveFolder: 'folder:move',
  trashEntry: 'trash:put',
  /** 主进程专用(内容拓展退订,C7):每个文件还是给的摘要才进回收站;不进渲染层的桥,也不给远端。 */
  trashIfSame: 'trash:putIfSame',
  listTrash: 'trash:list',
  restoreTrash: 'trash:restore',
  deleteTrashEntry: 'trash:delete',
  emptyTrash: 'trash:empty',
  trashPolicy: 'trash:policy',
  setTrashDays: 'trash:set-days',
  pageIcons: 'vault:page-icons',
  pageAliases: 'vault:page-aliases',
  unresolvedLinks: 'vault:unresolved-links',
  unlinkedMentions: 'vault:unlinked-mentions',
  linkMention: 'vault:link-mention',
  fetchLinkMeta: 'web:link-meta',
  searchImages: 'web:search-images',
  structureChange: 'vault:structure-change',
  /** 渲染层的路径广播(改名 / 挪走 / 删除)跨窗口转发:渲染层 invoke 进主进程,主进程转给**其它**窗口。 */
  pathGone: 'vault:path-gone',
  listPlugins: 'plugins:list',
  pluginFileExtensions: 'plugins:file-extensions',
  pluginFileExtensionsChanged: 'plugins:file-extensions-changed',
  switchLegacyMirror: 'vaults:switch-legacy-mirror',
  calendarLegacyMirrorRoot: 'vaults:calendar-legacy-mirror-root',
  openPluginsFolder: 'plugins:open-folder',
  scaffoldPlugin: 'plugins:scaffold',
  uninstallPlugin: 'plugins:uninstall-forsion',
  trashRestore: 'trash:restore-desktop',
  bundleAgentOwned: 'plugins:bundle-agent-owned',
  /** ctx.net.request 的主进程代请求(2026-11-16+;electron/pluginNet.ts)。白名单由主进程按插件 id 读磁盘上的 manifest。 */
  pluginNetRequest: 'plugins:net-request',
  /** ctx.net.download(electron/pluginNetDownload.ts):边下边写进当前本机智库。进度走单独一条推送,按下载 id 对上;取消也单独一条。 */
  pluginNetDownload: 'plugins:net-download',
  pluginNetDownloadProgress: 'plugins:net-download-progress',
  pluginNetDownloadCancel: 'plugins:net-download-cancel',
  /** Websites the user allows at run time, and video from them (electron/pluginSites/). Signed by the calling plugin's activation. */
  pluginSites: 'plugins:sites',
  pluginSitesAdmin: 'plugins:sites-admin',
  pluginSitesChanged: 'plugins:sites-changed',
  /** ctx.handoff 的主进程半边(electron/pluginHandoff.ts)。一条通道,第一个参数是操作名。不在下面的桥上:只有宿主自己发得出(pluginHostPreload.ts)。 */
  pluginHandoff: 'plugins:handoff',
  /** ctx.secrets 的主进程半边(2026-11-24+;electron/pluginSecrets.ts)。一条通道,第一个参数是操作名。 */
  pluginSecrets: 'plugins:secrets',
  revealInFileManager: 'shell:reveal',
  dbRead: 'db:read',
  dbWrite: 'db:write',
  dbWriteCas: 'db:write-cas',
  /** Find the table that carries a DbFile.tableId (read only; desktop only, not in the Unit RPC allow list). */
  dbFindByTableId: 'db:find-by-table-id',
  dbChange: 'db:external-change',
  drawingRead: 'drawing:read',
  drawingWrite: 'drawing:write',
  // 通用 vault 文本文件读写(供插件文件类型 ctx.app.readFile/writeFile;写走自写账本防 watcher 回弹)。
  readTextFile: 'file:read-text',
  writeTextFile: 'file:write-text',
  migrateWorkFolder: 'file:migrate-work-folder',
  /** 外部改动了 vault 里的**非 .md / 非 .db** 文件(附件、片段 .js…)→ ctx.app.watchFile 的数据源。 */
  fileChange: 'file:external-change',
  /** 每插件一份 JSON blob(~/.forsion/plugins-data/<id>.json);ctx.loadData/saveData 的落点。 */
  pluginDataRead: 'plugins:data-read',
  pluginDataWrite: 'plugins:data-write',
  /** 插件拓展只读原插件那份 JSON(2026-12-05,addons/data.ts):同 pluginDataRead,但不记「读不出来」,不影响原插件下一次保存。只在本机桌面。 */
  pluginDataPeek: 'plugins:data-peek',
  /** 插件数据文件夹(ctx.storage,2026-11-26):<tanguDataDir>/plugin-data/<id>/ 的读写、列目录、占用、复制进来。一条通道按 op 分。 */
  pluginStorage: 'plugins:storage',
  setPageFrontmatter: 'page:set-frontmatter',
  listPageProps: 'vault:page-props',
  renamePageFile: 'page:rename-file',
  renameAttachmentFile: 'vault:rename-attachment',
  renameDbFile: 'db:rename-file',
  /** 页面版本历史(评审 C-20):快照存在库外(主进程 tanguDataDir()/amadeus-history),只有桌面主进程实现。 */
  listPageHistory: 'page:history-list',
  readPageHistory: 'page:history-read',
  restorePageHistory: 'page:history-restore',
} as const

/** Plugin API version the host implements. Manifests without apiVersion are treated as 1 (back-compat). */
export const AMADEUS_PLUGIN_API = 1

/** One informational step in a plugin's onboarding card. */
export interface PluginOnboardingStep {
  title: string
  description?: string
}

/** A market item the plugin recommends installing during onboarding (matched by installSlug). */
export interface PluginOnboardingRecommend {
  type: 'skill' | 'agent' | 'plugin' | 'space' | 'theme' | 'amadeus-plugin'
  slug: string
  /** Display name fallback when the item isn't found in the market. */
  name?: string
  /** One-line reason shown next to the item. */
  reason?: string
}

/**
 * A precondition the host can **measure** (2026-09-21+). Only these three kinds exist, on purpose:
 *  - `setting`    — the plugin setting `key` holds a user value (≠ its declared default, not blank).
 *                   Defaults are often placeholders (「示例大日子」「每日习惯」), so "non-empty" would always pass.
 *  - `permission` — an OS grant the host already tracks (see shared/desktopPermissions).
 *  - `check`      — the plugin registers `ctx.registerReadiness({ id, label, check })` and the host calls it.
 *                   Anything the host can't see by itself (a remote server's config, a helper's hardware
 *                   support, a Python module inside the engine's interpreter) goes here — the plugin knows
 *                   its own dependency shape; the host does not learn every plugin's topology.
 * No user-visible text lives here: labels come from the setting's own label, the host's permission
 * names, or the readiness registration — so there is no zh/en pairing to get wrong.
 */
export type PluginRequirement =
  | { kind: 'setting'; key: string }
  | { kind: 'permission'; id: DesktopPermissionId }
  | { kind: 'check'; id: string }

/** Declarative onboarding a plugin ships in its manifest (`onboarding` key).
 *  With `requires`, it is a **gate**: the host measures each requirement, pops the setup card while any
 *  is unmet, badges the plugin, and nudges once via inbox. Without `requires` it is only a **guide**:
 *  shown quietly on the plugin's detail page — no popup, no badge, no nudge (2026-09-21: cards that
 *  gated nothing were read as decoration). */
export interface PluginOnboardingSpec {
  /** One-liner shown at the top of the setup card. */
  intro?: string
  steps?: PluginOnboardingStep[]
  /** true = embed all of the plugin's registered settings in the card; or a list of setting keys. */
  settings?: boolean | string[]
  recommends?: PluginOnboardingRecommend[]
  /** Measurable preconditions; present ⇒ this onboarding is a gate (see PluginRequirement). */
  requires?: PluginRequirement[]
  /** English mirror of the translatable half (2026-08-14+). Chinese stays canonical: anything missing
   *  or malformed here falls back to it field by field, and `steps` is index-aligned with `steps` above
   *  (sanitised in lockstep) so a missing translation can never shift the wrong text onto a step.
   *  `settings`/`recommends` are structural — no English mirror. */
  en?: { intro?: string; steps?: (PluginOnboardingStep | null)[] }
}

const REC_TYPES = new Set(['skill', 'agent', 'plugin', 'space', 'theme', 'amadeus-plugin'])
/** Setting keys and readiness ids share the plugin-id alphabet; anything else is dropped, not coerced. */
const REQ_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/

/** Stable key for one requirement (results map / React key). */
export const requirementKey = (req: PluginRequirement): string =>
  `${req.kind}:${req.kind === 'setting' ? req.key : req.id}`

function sanitizeRequirement(raw: unknown): PluginRequirement | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const r = raw as Record<string, unknown>
  if (r.kind === 'setting' && typeof r.key === 'string' && REQ_ID.test(r.key)) return { kind: 'setting', key: r.key }
  if (r.kind === 'permission' && isDesktopPermissionId(r.id)) return { kind: 'permission', id: r.id }
  if (r.kind === 'check' && typeof r.id === 'string' && REQ_ID.test(r.id)) return { kind: 'check', id: r.id }
  return undefined
}
const str = (v: unknown, cap: number): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, cap) : undefined

/** Validate + cap a raw manifest `onboarding` value (main process runs this before shipping to the renderer).
 *  Returns undefined when there is nothing renderable — malformed shapes degrade silently, never block the plugin. */
export function sanitizeOnboarding(raw: unknown): PluginOnboardingSpec | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const r = raw as Record<string, unknown>
  const out: PluginOnboardingSpec = {}
  const intro = str(r.intro, 500)
  if (intro) out.intro = intro
  // 英文镜像与中文**同一趟**消毒:按原始下标配对,中文那步被丢弃时英文那步一并丢弃 ——
  // 各消各的会因为压缩数组让翻译错位到别的步骤上(codex 评审 2026-08-14)。
  const rawEn = (r.en && typeof r.en === 'object' ? (r.en as Record<string, unknown>) : null)
  const rawEnSteps = rawEn && Array.isArray(rawEn.steps) ? rawEn.steps : null
  if (Array.isArray(r.steps)) {
    const steps: PluginOnboardingStep[] = []
    const enSteps: (PluginOnboardingStep | null)[] = []
    r.steps.slice(0, 8).forEach((s, i) => {
      const title = str((s as Record<string, unknown>)?.title, 120)
      if (!title) return
      const description = str((s as Record<string, unknown>)?.description, 500)
      steps.push(description ? { title, description } : { title })
      const e = rawEnSteps ? (rawEnSteps[i] as Record<string, unknown> | undefined) : undefined
      const eTitle = str(e?.title, 120)
      const eDesc = str(e?.description, 500)
      enSteps.push(eTitle ? (eDesc ? { title: eTitle, description: eDesc } : { title: eTitle }) : null)
    })
    if (steps.length) out.steps = steps
    if (steps.length && enSteps.some(Boolean)) out.en = { ...(out.en ?? {}), steps: enSteps }
  }
  const enIntro = str(rawEn?.intro, 500)
  if (enIntro) out.en = { ...(out.en ?? {}), intro: enIntro }
  if (r.settings === true) out.settings = true
  else if (Array.isArray(r.settings)) {
    const keys = r.settings.filter((k): k is string => typeof k === 'string' && !!k).slice(0, 16)
    if (keys.length) out.settings = keys
  }
  if (Array.isArray(r.recommends)) {
    const recs: PluginOnboardingRecommend[] = []
    for (const it of r.recommends.slice(0, 6)) {
      const o = it as Record<string, unknown>
      const type = typeof o?.type === 'string' && REC_TYPES.has(o.type) ? (o.type as PluginOnboardingRecommend['type']) : null
      const slug = str(o?.slug, 64)
      if (!type || !slug || !/^[a-z0-9][a-z0-9-]*$/.test(slug)) continue
      const rec: PluginOnboardingRecommend = { type, slug }
      const name = str(o?.name, 80)
      const reason = str(o?.reason, 200)
      if (name) rec.name = name
      if (reason) rec.reason = reason
      recs.push(rec)
    }
    if (recs.length) out.recommends = recs
  }
  if (Array.isArray(r.requires)) {
    const seen = new Set<string>()
    const reqs: PluginRequirement[] = []
    // ⚠ 数到 8 条**合法且不重复**的为止,不是「先砍前 8 条再挑」—— 前面塞了重复或坏条目时,
    //   后面真正的前置条件会被静默吃掉,甚至 8 条坏的就把一道闸降级成使用说明。扫描本身有上限,
    //   免得一个超大数组在这里空转。
    for (const it of r.requires.slice(0, 64)) {
      if (reqs.length >= 8) break
      const req = sanitizeRequirement(it)
      if (!req) continue
      const key = requirementKey(req)
      if (seen.has(key)) continue
      seen.add(key)
      reqs.push(req)
    }
    if (reqs.length) out.requires = reqs
  }
  // ⚠ 这里不因「没有 requires」丢弃整条 —— 没有闸的 onboarding 仍是一份使用说明,由渲染层降级成详情页里的
  //   安静区块。判「是不是闸」只看 requires,且只在渲染层看(Unit 设备页的清单是对端消毒的,老对端永远没有
  //   requires,在这里丢会让跨版本设备页整片失去说明)。
  return out.intro || out.steps || out.settings || out.recommends || out.requires ? out : undefined
}

/** One first-use tip a plugin declares (manifest `guide.tips`, 2026-11-02+). The host decides when it shows:
 *  its anchor (`data-guide-anchor` inside the plugin's own view) is on screen, `when` holds, the user hasn't done
 *  the thing yet (`done`), hasn't dismissed it, and the host's pacing allows. Plain hint, never a gate. */
export interface PluginGuideTip {
  id: string
  /** `data-guide-anchor` name inside the plugin's own views. */
  at: string
  /** `line` = one quiet line on the anchor's top edge; `ring` = ring around it + a small card (needs `title`). */
  style: 'line' | 'ring'
  /** Only one of these; absent = shows only when the plugin calls `ctx.guide.show(id)`. */
  when?: { open: string; times: number } | { count: string; atLeast: number } | { visible: string[] }
  /** Any of these counters ≥ 1 = learned, never shows again. Bare = the plugin's own `achievements.track()` name;
   *  `app:` prefix = an official host event. */
  done?: string[]
  platform?: 'desktop' | 'mobile'
  title?: string
  text: string
  en?: { title?: string; text?: string }
}
export interface PluginGuideSpec { tips: PluginGuideTip[] }

const TIP_ID = /^[a-z0-9][a-z0-9-]{0,47}$/
const EVENT_NAME = /^(app:)?[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/

/** Validate + cap a raw manifest `guide` value. A malformed tip drops on its own; the rest of the plugin is untouched.
 *  Counts up to 12 valid, distinct tips (same rule as `requires`: junk early in the list can't eat real tips). */
export function sanitizeGuide(raw: unknown): PluginGuideSpec | undefined {
  const list = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).tips : undefined
  if (!Array.isArray(list)) return undefined
  const tips: PluginGuideTip[] = []
  const seen = new Set<string>()
  for (const it of list.slice(0, 64)) {
    if (tips.length >= 12) break
    const o = it as Record<string, unknown>
    if (!o || typeof o !== 'object' || typeof o.id !== 'string' || !TIP_ID.test(o.id) || seen.has(o.id)) continue
    if (typeof o.at !== 'string' || !REQ_ID.test(o.at)) continue
    const style = o.style === 'ring' ? 'ring' : o.style === 'line' ? 'line' : null
    const text = str(o.text, 160)
    const title = str(o.title, 60)
    if (!style || !text || (style === 'ring' && !title)) continue
    const w = o.when as Record<string, unknown> | undefined
    let when: PluginGuideTip['when']
    if (w && typeof w === 'object') {
      if (typeof w.open === 'string' && REQ_ID.test(w.open)) when = { open: w.open, times: Math.max(1, Math.min(99, Math.floor(Number(w.times) || 1))) }
      else if (typeof w.count === 'string' && EVENT_NAME.test(w.count)) when = { count: w.count, atLeast: Math.max(1, Math.min(9999, Math.floor(Number(w.atLeast) || 1))) }
      else if (Array.isArray(w.visible)) {
        const names = w.visible.filter((n): n is string => typeof n === 'string' && REQ_ID.test(n)).slice(0, 4)
        if (names.length) when = { visible: names }
      }
      if (!when) continue // 写了 when 但一样都认不出:丢这条,别把它降级成「只能手动叫」
    }
    const tip: PluginGuideTip = { id: o.id, at: o.at, style, text }
    if (when) tip.when = when
    if (title) tip.title = title
    if (Array.isArray(o.done)) {
      const done = o.done.filter((e): e is string => typeof e === 'string' && EVENT_NAME.test(e)).slice(0, 4)
      if (done.length) tip.done = done
    }
    if (o.platform === 'desktop' || o.platform === 'mobile') tip.platform = o.platform
    const en = o.en as Record<string, unknown> | undefined
    const enText = str(en?.text, 160)
    const enTitle = str(en?.title, 60)
    if (enText) tip.en = enTitle ? { title: enTitle, text: enText } : { text: enText }
    seen.add(o.id)
    tips.push(tip)
  }
  return tips.length ? { tips } : undefined
}

/** An activity event a plugin declares it emits (manifest `events`), for the automation builder's
 *  event catalog. Names are relative — the host prefixes `plugin:<id>:` everywhere they surface. */
export interface PluginEventDecl {
  name: string
  label?: string
}

/** 插件声明的一张主页小组件(manifest `widgets`,2026-11-07+)。和 Agent 做的小组件同一种目录,这一版只开「列表」型:
 *  `<目录>/manifest.json` 写 `layout: "list"`,数据由插件经只读的 `ctx.widgets.provide(id, fn)` 喂行,宿主照主页卡的样子画。不开 DOM 挂载。 */
export interface PluginWidgetSpec {
  /** 插件内唯一;主页摆放里存成 `plugin:<插件 id>/<这个 id>`。 */
  id: string
  title: string
  titleEn?: string
  summary?: string
  summaryEn?: string
  /** 版式:`list` 行;2026-12-19+ 还有 `stat`(大数字)/ `progress`(进度)/ `item`(图文条目),provide 返回同名 `layout` 的对象。
   *  不认识的值整张卡丢掉(老宿主同样丢:要兼容老版本的插件只写 list,或写 minAppVersion)。 */
  layout: PluginWidgetLayout
  /** 系统桌面小组件上只显示标题和「N 条」(2026-12-19+,缺省 false);App 里照常显示。 */
  private?: boolean
  /** 卡头 / 收起成条时的图标:插件图标词表里的名字(同 `registerView` 的 icon,如 `date` / `todo`);缺省用插件的 icon.png。 */
  icon?: string
  /** 点卡头 / 点行打开的 Space id(缺省 = 不跳)。 */
  space?: string
  /** 这张卡支持的档(2026-12-19+,小 / 中 / 大)。只在 manifest 写了时有:写了 = 插件按 `provide` 收到的 size 自己出行,
   *  宿主不再截;没写 = 三档都给,宿主按档截行(老插件不改也能用)。 */
  sizes?: WidgetTier[]
  /** 新放上去时的档。不写 / 写的不在 sizes 里 = m;m 也不在 sizes 里 = sizes 的第一档。 */
  defaultSize?: WidgetTier
}
/** manifest 小组件的版式(2026-12-19+ 加了 stat / progress / item)。 */
export type PluginWidgetLayout = 'list' | 'stat' | 'progress' | 'item'
export const PLUGIN_WIDGET_LAYOUTS: readonly PluginWidgetLayout[] = ['list', 'stat', 'progress', 'item']
/** 小组件的三档:小 / 中 / 大。仪表盘上 s = sm、m = md / wide、l = lg / full(见 widgetTierOf)。 */
export type WidgetTier = 's' | 'm' | 'l'
export const WIDGET_TIERS: readonly WidgetTier[] = ['s', 'm', 'l']
const isTier = (v: unknown): v is WidgetTier => v === 's' || v === 'm' || v === 'l'
/** 一张卡实际支持的档:写了按写的(三档里的顺序),没写 = 三档。 */
export const widgetTiers = (spec: Pick<PluginWidgetSpec, 'sizes'>): WidgetTier[] => (spec.sizes?.length ? [...spec.sizes] : [...WIDGET_TIERS])
/** 一张卡新放上去时的档。 */
export function widgetDefaultTier(spec: Pick<PluginWidgetSpec, 'sizes' | 'defaultSize'>): WidgetTier {
  const tiers = widgetTiers(spec)
  return spec.defaultSize && tiers.includes(spec.defaultSize) ? spec.defaultSize : tiers.includes('m') ? 'm' : tiers[0]
}
export const PLUGIN_WIDGET_ID = /^[a-z0-9][a-z0-9-]{0,47}$/
export const PLUGIN_WIDGETS_MAX = 8

/** manifest `widgets` → 要读的目录(相对插件根)。只认插件根里的相对路径;最多 8 个,重复的只留一个。 */
export function pluginWidgetDirs(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const v of raw.slice(0, 32)) {
    if (out.length >= PLUGIN_WIDGETS_MAX) break
    if (typeof v !== 'string') continue
    const rel = v.trim().replace(/\\/g, '/').replace(/\/+$/, '')
    if (!rel || rel.length > 120 || rel.startsWith('/') || /^[A-Za-z]:/.test(rel) || rel.split('/').some((seg) => !seg || seg === '.' || seg === '..' || seg.startsWith('.'))) continue
    if (!out.includes(rel)) out.push(rel)
  }
  return out
}

/** 一张小组件目录里的 manifest.json → 宿主认的那份;不合格回 null(只丢这一张,插件别的照常)。 */
export function sanitizePluginWidget(manifest: unknown): PluginWidgetSpec | null {
  const m = manifest && typeof manifest === 'object' && !Array.isArray(manifest) ? (manifest as Record<string, unknown>) : null
  if (!m || typeof m.id !== 'string' || !PLUGIN_WIDGET_ID.test(m.id) || !PLUGIN_WIDGET_LAYOUTS.includes(m.layout as PluginWidgetLayout)) return null
  const title = str(m.title, 60)
  if (!title) return null
  const space = typeof m.space === 'string' && REQ_ID.test(m.space) ? m.space : undefined
  const icon = typeof m.icon === 'string' && /^[a-z0-9][a-z0-9-]{0,39}$/.test(m.icon) ? m.icon : undefined
  // 档:不认识的值丢掉(只丢那一项,卡照常);全丢光 = 当没写(三档、宿主截行)
  const declared = Array.isArray(m.sizes) ? m.sizes.slice(0, 8).filter(isTier) : []
  const sizes = WIDGET_TIERS.filter((t) => declared.includes(t))
  const defaultSize = isTier(m.defaultSize) && (!sizes.length || sizes.includes(m.defaultSize)) ? m.defaultSize : undefined
  return {
    id: m.id,
    title,
    titleEn: str(m.titleEn, 60),
    summary: str(m.summary, 200),
    summaryEn: str(m.summaryEn, 200),
    layout: m.layout as PluginWidgetLayout,
    ...(m.private === true ? { private: true } : {}),
    ...(icon ? { icon } : {}),
    ...(space ? { space } : {}),
    ...(sizes.length ? { sizes } : {}),
    ...(defaultSize ? { defaultSize } : {}),
  }
}

/** Validate + cap a raw manifest `events` value. Malformed entries drop silently, never block the plugin. */
export function sanitizeEvents(raw: unknown): PluginEventDecl[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: PluginEventDecl[] = []
  for (const it of raw.slice(0, 16)) {
    const o = it as Record<string, unknown>
    const name = str(o?.name, 64)
    // 与引擎活动行事件名正则同口径(允许 . _ - 与数字;冒号留给宿主前缀)
    if (!name || !/^[a-z][a-z0-9._-]*$/.test(name)) continue
    const label = str(o?.label, 80)
    out.push(label ? { name, label } : { name })
  }
  return out.length ? out : undefined
}

/** A Forsion plugin this plugin cannot run without (manifest `requiresPlugins`, 2026-10-02+).
 *  Satisfied only while the prerequisite is installed, not blocked, new enough **and running** —
 *  a plugin whose prerequisites are missing stays installed but never activates; when a prerequisite
 *  goes away its dependents pause and resume on their own once it is back (see pluginDeps.ts). */
export interface PluginDependency {
  /** The prerequisite's plugin id (its manifest id, not the market slug). */
  id: string
  /** Lowest acceptable version, compared with cmpVersion (e.g. "1.2.0"). */
  minVersion?: string
  /** Market install slug (install_slug ≠ id). The store's one-click install matches listings by this, then by `id`,
   *  never by display name. New listings' slug is `market-<ID>`: without this field they can't be matched. */
  market?: string
  /** Display-name fallback while the prerequisite isn't installed (the host only knows its id then). */
  name?: string
}

/** Validate + cap a raw manifest `requiresPlugins` value. Accepts `"id"` shorthands and objects;
 *  malformed entries drop silently (a broken dependency list must not block the plugin from being listed).
 *  A plugin can't require itself; duplicate ids keep the first entry. */
export function sanitizeRequiresPlugins(raw: unknown, selfId?: string): PluginDependency[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: PluginDependency[] = []
  const seen = new Set<string>()
  for (const it of raw.slice(0, 32)) {
    if (out.length >= 8) break
    const o = typeof it === 'string' ? { id: it } : it && typeof it === 'object' ? (it as Record<string, unknown>) : null
    const id = typeof o?.id === 'string' ? o.id.trim() : ''
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id) || id === selfId || seen.has(id)) continue
    seen.add(id)
    const dep: PluginDependency = { id }
    const minVersion = str(o?.minVersion, 32)
    // 可带预发布号与 +build.N(2.13.8-beta.3 / 2.13.8+build.1;比较用 cmpVersion,引擎 loader 同口径)。以前只认点分数字,带后缀的最低版本被悄悄丢掉
    if (minVersion && /^v?\d+(\.\d+){0,3}(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/.test(minVersion)) dep.minVersion = minVersion
    const market = str(o?.market, 64)
    if (market && /^[a-z0-9][a-z0-9-]*$/.test(market)) dep.market = market
    const name = str(o?.name, 80)
    if (name) dep.name = name
    out.push(dep)
  }
  return out.length ? out : undefined
}

/** Plugin API version an add-on package declares (manifest `extends`, 2026-12-05+, plugin add-ons phase 1).
 *  Hosts that don't know add-ons gate it as `'api'` and never run its code; the desktop host accepts it only while
 *  the "Plugin add-ons" switch is on (see `gatePluginManifest`). */
export const AMADEUS_ADDON_API = 2

export type PluginExtensionPoint =
  | { name: string; kind: 'menu' | 'mount' | 'collection' }
  | { name: string; kind: 'data'; version: number }

export type PluginExtensible = false | { data?: false; deep?: false }
export interface PluginExtensionFields {
  /** Host observations only. A failed package read must not reuse a previous digest. */
  addonDigest?: string | null
  entryHash?: string
  /** Trial metadata only. Neither field authorizes changing the base at load time. */
  deep?: AddonDeep
  deepProblem?: DeepReason
  /** Static manifest.views IDs only. Runtime view registration is not a public declaration. */
  declaredViewIds?: string[]
  /** Absence means unknown. A partial declaration carries its diagnostics alongside the valid entries. */
  extensionPoints?: PluginExtensionPoint[]
  extensionPointProblems?: string[]
  extensible?: PluginExtensible
}

const POINT_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/

export function isExtensionPointName(name: unknown): name is string {
  return typeof name === 'string' && POINT_NAME.test(name)
}

export function sanitizeExtensionPoints(raw: unknown): Pick<PluginExtensionFields, 'extensionPoints' | 'extensionPointProblems'> {
  if (raw === undefined) return {}
  if (!Array.isArray(raw)) return { extensionPoints: [], extensionPointProblems: ['extensionPoints must be an array'] }
  const extensionPoints: PluginExtensionPoint[] = []
  const problems: string[] = []
  const seen = new Set<string>()
  for (const [i, item] of raw.entries()) {
    const path = `extensionPoints[${i}]`
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      problems.push(`${path} must be an object with a name and kind`)
      continue
    }
    const { name, kind, version } = item
    if (!isExtensionPointName(name)) {
      problems.push(`${path}.name must match [a-z0-9][a-z0-9._-]{0,63}`)
    } else if (seen.has(name)) {
      problems.push(`${path}.name duplicates "${name}"`)
    } else if (kind === 'data') {
      if (version !== undefined && (!Number.isSafeInteger(version) || version < 1)) {
        problems.push(`${path}.version must be a positive integer`)
        continue
      }
      extensionPoints.push({ name, kind, version: version ?? 1 })
      seen.add(name)
    } else if (kind === 'menu' || kind === 'mount' || kind === 'collection') {
      extensionPoints.push({ name, kind })
      seen.add(name)
    } else {
      problems.push(`${path}.kind must be menu, mount, collection or data`)
    }
  }
  return { extensionPoints, ...(problems.length ? { extensionPointProblems: problems } : {}) }
}

export function sanitizeExtensible(raw: unknown): PluginExtensible | undefined {
  if (raw === false) return false
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const { data, deep } = raw as Record<string, unknown>
  if (data !== false && deep !== false) return undefined
  return { ...(data === false && { data: false as const }), ...(deep === false && { deep: false as const }) }
}

export function authorAllowsAddonData(policy: PluginExtensible | undefined): boolean {
  return policy !== false && policy?.data !== false
}

/** One plugin an add-on sits on (manifest `extends`). The host treats it as a prerequisite (`requiresPlugins`):
 *  the base starts first, and stopping / uninstalling / replacing the base stops the add-on with it. */
export interface PluginExtendsBase {
  /** The base plugin's manifest id (its package name, not the market slug). The host resolves it to the runtime id
   *  (`market-<UUID>` for a store install) through the same alias index as `requiresPlugins`. */
  id: string
  /** Market install slug of the base, when the author knows it (one-click install of the base from the store). */
  market?: string
  /** Lowest acceptable base version, compared with cmpVersion. */
  minVersion?: string
  /** The base's display name, written by the author (2026-12-09+; same as `requiresPlugins[].name`). Only shown while the
   *  base is not installed ("Waiting for <name>" on an add-on that extends two plugins). */
  name?: string
  /** Dependencies on this base, deduplicated per list. Missing tools are reported at upgrade time
   *  only when add-on tools are enabled. They do not pause the add-on. Points and replacements require minAppVersion. */
  uses?: { tools?: string[]; points?: string[]; replace?: string[] }
}
/** Each list in `extends[].uses` has its own limit. */
export const ADDON_USES_TOOLS_MAX = 32
const ADDON_TOOL_NAME_RE = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,63}$/

export function sanitizeAddonUses(raw: unknown): PluginExtendsBase['uses'] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const obj = raw as Record<string, unknown>
  const uses: NonNullable<PluginExtendsBase['uses']> = {}
  for (const [key, pattern] of [['tools', ADDON_TOOL_NAME_RE], ['points', POINT_NAME], ['replace', ADDON_OVERLAY_COMMAND_ID]] as const) {
    const list = obj[key]
    if (!Array.isArray(list)) continue
    const names = new Set<string>()
    for (const name of list) {
      if (typeof name === 'string' && pattern.test(name)) names.add(name)
      if (names.size === ADDON_USES_TOOLS_MAX) break
    }
    if (names.size) uses[key] = [...names]
  }
  return Object.keys(uses).length ? uses : undefined
}

/** manifest 写了 `extends` 吗(null / undefined 当没写)。门禁、桌面装载器、引擎扫包、商店安装都按它认「这是拓展包」。 */
export function declaresExtends(m: { extends?: unknown } | null | undefined): boolean {
  return !!m && typeof m === 'object' && m.extends !== undefined && m.extends !== null
}

/** 拓展最多叠几个原插件:manifest 与挂接表按两个设计(「适配拓展」,方案 11.3),第 1 期只收一个;第 2 期第 5 步(12-09)起收两个。 */
export const ADDON_MAX_BASES = 2
export const ADDON_ACCEPTED_BASES = 2

/** Parse manifest `extends`: one object `{ id, market?, minVersion? }`, or an array of up to two of them.
 *  `bases` = what parsed (also returned for a package that is then refused, so the settings page can still file it
 *  under its base); `problem` = why the host can't accept it as written (English: shown to developers and to Tangu as
 *  `blockedReason`). Two bases parse but are refused in phase 1. */
export function sanitizeExtends(raw: unknown, selfId?: string): { bases: PluginExtendsBase[]; problem?: string } {
  const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? [raw] : null
  if (!list) return { bases: [], problem: 'extends must be { "id": "<plugin id>" } or an array of them' }
  if (!list.length) return { bases: [], problem: 'extends lists no plugin' }
  if (list.length > ADDON_MAX_BASES) return { bases: [], problem: `extends lists more than ${ADDON_MAX_BASES} plugins` }
  const bases: PluginExtendsBase[] = []
  for (let i = 0; i < list.length; i++) {
    const o = list[i] && typeof list[i] === 'object' && !Array.isArray(list[i]) ? (list[i] as Record<string, unknown>) : null
    const id = typeof o?.id === 'string' ? o.id.trim() : ''
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) return { bases, problem: `extends${Array.isArray(raw) ? `[${i}]` : ''}.id must be a plugin id (lowercase letters, digits and dashes)` }
    if (id === selfId) return { bases, problem: 'an add-on cannot extend itself' }
    if (bases.some((b) => b.id === id)) return { bases, problem: `extends lists "${id}" twice` }
    const base: PluginExtendsBase = { id }
    const market = str(o?.market, 64)
    if (market && /^[a-z0-9][a-z0-9-]*$/.test(market)) base.market = market
    const minVersion = str(o?.minVersion, 32)
    if (minVersion && /^v?\d+(\.\d+){0,3}(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/.test(minVersion)) base.minVersion = minVersion
    const name = str(o?.name, 80)
    if (name) base.name = name
    const uses = sanitizeAddonUses(o?.uses)
    if (uses) base.uses = uses
    bases.push(base)
  }
  if (bases.length > ADDON_ACCEPTED_BASES) return { bases, problem: `an add-on extends at most ${ADDON_ACCEPTED_BASES} plugins: list one or two in "extends"` }
  return { bases }
}

/** How an add-on changes one of its base's commands without code (manifest `overlay.commands`, 2026-12-05+, plugin
 *  add-ons step 2). Same shape as `ctx.base.commands.overlay(id, patch)` in an add-on's main.js. */
export interface AddonCommandOverlaySpec {
  /** New title: a string, or `{ zh, en }` (follows the interface language). */
  title?: string | { zh: string; en: string }
  /** New default key (same spelling as a command's `hotkey`); `null` removes the base's default. A key the user set for
   *  this command always wins: this only changes the default. */
  hotkey?: string | null
  /** Take the command out of the command palette, its keys, the Ribbon, the phone "⋯" and the Agent's command list. */
  hidden?: boolean
  /** Optional hook (2026-12-08, plugin add-ons phase 2 step 2): if a later base version drops this command, only this
   *  overlay is skipped ("1 not matched") instead of pausing the whole add-on. Literal `true` only; on its own (no
   *  title / hotkey / hidden) the entry still changes nothing and is dropped. */
  optional?: boolean
}
/** What an add-on changes without code (manifest `overlay`). Step 2 reads `commands`; the plan's `style` file belongs in
 *  this same object when it lands (don't add a second top-level field). */
export interface AddonManifestOverlay {
  commands?: Record<string, AddonCommandOverlaySpec>
}
const ADDON_OVERLAY_MAX_COMMANDS = 64
const ADDON_OVERLAY_COMMAND_ID = /^[A-Za-z0-9][\w.:-]{0,127}$/

/** Validate + cap manifest `overlay` (add-ons only; the caller checks that). Malformed entries are dropped one by one,
 *  never the whole add-on: nothing renderable → undefined. `hidden` counts only as literal `true`. */
export function sanitizeAddonOverlay(raw: unknown): AddonManifestOverlay | undefined {
  const cmds = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as { commands?: unknown }).commands : undefined
  if (!cmds || typeof cmds !== 'object' || Array.isArray(cmds)) return undefined
  const out: Record<string, AddonCommandOverlaySpec> = {}
  let n = 0
  for (const [id, v] of Object.entries(cmds as Record<string, unknown>)) {
    if (n >= ADDON_OVERLAY_MAX_COMMANDS) break
    if (!ADDON_OVERLAY_COMMAND_ID.test(id) || !v || typeof v !== 'object' || Array.isArray(v)) continue
    const o = v as Record<string, unknown>
    const spec: AddonCommandOverlaySpec = {}
    const plain = str(o.title, 120)
    if (plain) spec.title = plain
    else if (o.title && typeof o.title === 'object') {
      const zh = str((o.title as Record<string, unknown>).zh, 120), en = str((o.title as Record<string, unknown>).en, 120)
      if (zh || en) spec.title = { zh: zh ?? en!, en: en ?? zh! }
    }
    if (o.hotkey === null) spec.hotkey = null
    else { const hk = str(o.hotkey, 64); if (hk) spec.hotkey = hk }
    if (o.hidden === true) spec.hidden = true
    if (!Object.keys(spec).length) continue
    if (o.optional === true) spec.optional = true
    out[id] = spec
    n++
  }
  return n ? { commands: out } : undefined
}

/** overlay 的内容键:和书写顺序无关(manifest 里只是换了键的顺序,不算改了,不重起拓展、不改它和别的拓展谁后登记)。 */
export function addonOverlayKey(o: AddonManifestOverlay | undefined): string {
  const norm = (v: unknown): unknown => (v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, norm((v as Record<string, unknown>)[k])]))
    : v)
  return JSON.stringify(norm(o ?? null))
}

/** 引擎那一半的标志(引擎扫包认的就是这三样,见 tangu-agent src/plugins/bundles.ts)。spaces/ 由主进程读,不算。 */
/** 引擎那一半落在插件包的这三个顶层文件夹里(引擎原地加载 tangu-plugins/ 与 skills/、播种 agents/)。 */
export const ENGINE_HALF_DIRS: readonly string[] = ['tangu-plugins', 'skills', 'agents']
/** 包内相对路径里有没有引擎那一半。拓展第 1 期从严:这三个顶层文件夹下**有任何文件**就算,名字不分大小写
 *  (大小写不敏感的盘上 `Skills/s/skill.md` 引擎照样认)、不看里面摆成什么样(引擎认点开头的技能目录、跟符号链接)。
 *  商店安装在解包前用它拒收带引擎半身的拓展;装好的拓展主进程按目录顶层名判(electron/amadeus/ipc.ts engineHalfIn)。 */
export function hasEngineHalf(relPaths: readonly string[]): boolean {
  return relPaths.some((rel) => {
    const parts = rel.replace(/\\/g, '/').split('/').filter(Boolean)
    return parts.length >= 2 && ENGINE_HALF_DIRS.includes(parts[0].toLowerCase())
  })
}
/** 拓展包第 1 期不带引擎那一半:已发布的旧引擎扫包不看 extends,装上就会跑它的引擎代码(方案 4.10、检查第 9 条)。 */
export const ADDON_ENGINE_HALF_REASON = 'add-ons cannot carry engine content (tangu-plugins/, skills/, agents/) yet'

// ── 拓展带自己的工具和技能(插件二次拓展第 5 期,宿主侧开关 pluginAddonEngineEnabled,缺省关) ──────────────
/** 开关开着时拓展包可以带的引擎那一半:引擎只在宿主点名后才装这两样。`agents/` 任何时候都不收(引擎会播种,点名管不住)。 */
export const ADDON_ENGINE_ALLOWED_DIRS: readonly string[] = ['tangu-plugins', 'skills']
/** 带引擎那一半的拓展必须在清单里写 `minAppVersion`,且不低于这个版本:第一个会按拓展状态点名的桌面版本。
 *  更早的桌面一律拒收这种包(ADDON_ENGINE_HALF_REASON);写上它,商店和旧桌面在装之前就能按版本挡下。 */
export const ADDON_ENGINE_MIN_APP_VERSION = '2.15.3'
export const ADDON_AGENTS_REASON = 'add-ons cannot carry agents/'
export const ADDON_ENGINE_MIN_APP_REASON = `add-ons that carry tangu-plugins/ or skills/ must declare "minAppVersion" of at least ${ADDON_ENGINE_MIN_APP_VERSION}`

export const ADDON_USES_MIN_APP_REASON = 'add-ons declaring "uses.points" or "uses.replace" must declare a valid "minAppVersion" (major.minor.patch)'
const ADDON_MIN_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/

/** The zip installer and the desktop loader must reject the same missing version before reading add-on code. */
export function addonUsesVersionProblem(m: { extends?: unknown; minAppVersion?: unknown }): string | undefined {
  if (!declaresExtends(m)) return undefined
  const list = Array.isArray(m.extends) ? m.extends : [m.extends]
  const needsVersion = list.some((base) => {
    const uses = (base as { uses?: { points?: unknown; replace?: unknown } } | null)?.uses
    return [uses?.points, uses?.replace].some((names) => Array.isArray(names) && names.length > 0)
  })
  if (needsVersion && !(typeof m.minAppVersion === 'string' && ADDON_MIN_VERSION.test(m.minAppVersion.trim()))) {
    return ADDON_USES_MIN_APP_REASON
  }
}

/** 包内相对路径里出现了哪几个引擎那一半的顶层文件夹(小写、去重;口径同 hasEngineHalf)。 */
export function engineHalfDirs(relPaths: readonly string[]): string[] {
  const out = new Set<string>()
  for (const rel of relPaths) {
    const parts = rel.replace(/\\/g, '/').split('/').filter(Boolean)
    if (parts.length >= 2 && ENGINE_HALF_DIRS.includes(parts[0].toLowerCase())) out.add(parts[0].toLowerCase())
  }
  return [...out]
}

/** 拓展包带的引擎那一半宿主收不收(null = 收)。`dirs` = 顶层引擎目录名(小写);null = 读不出来 = 不知道,照旧拒。
 *  `allowed` = 本次启动「拓展的工具和技能」开着:关着时原因和以前逐字相同。 */
export function addonEngineHalfProblem(m: { minAppVersion?: unknown }, dirs: readonly string[] | null, allowed: boolean): string | null {
  if (dirs && !dirs.length) return null
  if (!allowed || !dirs) return ADDON_ENGINE_HALF_REASON
  if (dirs.some((d) => !ADDON_ENGINE_ALLOWED_DIRS.includes(d.toLowerCase()))) return ADDON_AGENTS_REASON
  const min = typeof m.minAppVersion === 'string' ? m.minAppVersion.trim() : ''
  if (!ADDON_MIN_VERSION.test(min) || cmpVersion(min, ADDON_ENGINE_MIN_APP_VERSION) < 0) return ADDON_ENGINE_MIN_APP_REASON
  return null
}
/** 适配拓展(extends 两项,12-09)不收 manifest `overlay`:那里的命令 id 不带原插件,两边都可能有同名命令。改命令样子写在代码里:
 *  `ctx.bases["<包名>"].commands.overlay(…)`。 */
export const ADDON_ADAPTER_OVERLAY_REASON = 'add-ons on two plugins cannot use manifest "overlay": call ctx.bases["<plugin id>"].commands.overlay(...) in code instead'

/** 门禁挡下的拓展包说一句为什么(blocked 'api' 时;界面那行仍是「接口版本不兼容」,这句给开发者、沙箱和 Tangu 看)。 */
export function addonGateReason(m: { apiVersion?: unknown }, addonsOn: boolean): string {
  return m.apiVersion !== AMADEUS_ADDON_API
    ? `add-ons must declare "apiVersion": ${AMADEUS_ADDON_API}`
    : addonsOn ? 'add-ons are not supported on this host' : 'plugin add-ons are turned off on this computer'
}

/** Engine-side / cross-domain content embedded in a Forsion plugin folder (捆绑包 bundle)。
 *  识别全靠标志文件(tangu-plugin.json / config.toml / SKILL.md / space.json),manifest 无新增字段。
 *  引擎原地加载 tangu-plugins/ 与 skills/、播种 agents/(见 tangu-agent src/plugins/bundles.ts);
 *  spaces/ 由主进程 spaces:list 汇入、渲染层随插件启停显隐。 */
export interface PluginBundleInfo {
  /** 这个包的安装目录名(`plugins/<dir>/`)。可以和插件 id 不同:商店按 install_slug 落目录,插件 id 取清单里的。
   *  引擎把包内引擎插件的路由挂在 `/extensions/<dir>/<引擎插件 id>` 下(目录名由宿主扫出来,不听插件自报),
   *  所以 `ctx.tangu.request` 要拿它拼路由,不能拿插件 id。旧主进程 / 旧的远端宿主不报这一项。 */
  dir?: string
  /** 内嵌引擎插件的 manifest id(tangu-plugins/<dir>/tangu-plugin.json;启停级联/引擎列表去重用)。 */
  enginePlugins: string[]
  /** 内嵌 agent slug(agents/<slug>/config.toml;引擎播种一次,卸载插件后保留)。 */
  agents: string[]
  /** 内嵌全局技能 slug(skills/<slug>/SKILL.md;引擎原地扫描)。 */
  skills: string[]
  /** 内嵌 Space slug(spaces/<slug>/space.json;随插件启停显隐,只读不可单独删)。 */
  spaces: string[]
}

/** 需要插件在 manifest 里显式声明才注入的宿主敏感能力(default-deny 白名单)。
 *  `internals` / `internals-raw`(2026-11-16+):明说不稳定的内部口子 `ctx.internals`(只读一级 / 真对象二级),只在本机桌面注入;
 *  二级要和一级一起声明才生效。见 amadeus/plugins/pluginInternals.ts。
 *  `agentImport`(2026-11-16+):ctx.tangu.createAgent / importSessions —— 新建 Agent、把外部聊天记录写成会话。
 *  `stage`(2026-11-20+,实验):`ctx.stage` 演示舞台 —— 起一份装着演示库的隔离 Forsion 来截图、录像;只在桌面版注入,第一次用时问用户,
 *  官方商店里要过审核才装(electron/marketInternals.ts)。
 *  `clipboard`(2026-12-24+):`ctx.clipboard` 收到用户复制的内容,第一次还要用户点允许;`pasteToApp`:把内容粘到用户刚才在用的应用。只在桌面版。
 */
export type PluginCapability = 'activeWindow' | 'databases' | 'noteTasks' | 'calendar' | 'spaces' | 'agentImport' | 'internals' | 'internals-raw' | 'stage' | 'desktopWindow' | 'clipboard' | 'pasteToApp'
export const PLUGIN_CAPABILITIES: readonly PluginCapability[] = ['activeWindow', 'databases', 'noteTasks', 'calendar', 'spaces', 'agentImport', 'internals', 'internals-raw', 'stage', 'desktopWindow', 'clipboard', 'pasteToApp']

/** manifest `internalsVerified`(2026-11-16+):作者在哪几版 Forsion 上验过内部接口,只用于插件页标注,不拦。
 *  收字符串或字符串数组,每项是 `主.次` 或 `主.次.补丁`(只比到次版本),最多 8 项;不认识的静默丢。 */
export function sanitizeInternalsVerified(raw: unknown): string[] | undefined {
  const list = typeof raw === 'string' ? [raw] : Array.isArray(raw) ? raw : []
  const out: string[] = []
  for (const v of list) {
    if (typeof v !== 'string') continue
    const m = /^\s*(\d{1,4})\.(\d{1,4})(?:\.\d{1,6})?\s*$/.exec(v)
    if (!m) continue
    const minor = `${Number(m[1])}.${Number(m[2])}`
    if (!out.includes(minor)) out.push(minor)
    if (out.length >= 8) break
  }
  return out.length ? out : undefined
}

/** ctx.net.request 的 init 过 IPC 的样子(主进程再按不可信输入校验一遍)。 */
export interface PluginNetRequestInit { method?: string; headers?: Record<string, string>; body?: string | Uint8Array; timeoutMs?: number }
/** 主进程代请求的结果;code 见 electron/pluginNet.ts 的 PluginNetErrorCode。 */
export type PluginNetIpcResult =
  | { ok: true; status: number; headers: Record<string, string>; bytes: Uint8Array; url: string }
  | { ok: false; code: string; message: string; host?: string }
/** ctx.net.download 的结果;aborted = 因为取消而没下完。code 同上。 */
export type PluginNetDownloadIpcResult =
  | { ok: true; path: string; bytes: number; contentType: string | null }
  | { ok: false; code: string; message: string; status?: number; aborted?: true }
export interface PluginNetDownloadProgress { bytes: number; total: number | null }
/** ctx.secrets 的 IPC 回包(electron/pluginSecrets.ts 的 PluginSecretsResult 同形)。 */
export type PluginSecretsIpcResult = { ok: true; value: string | null | boolean | string[] } | { ok: false; code: string; message: string }

/** A scan with no usable sources and at least one read failure. There is no result row to carry the flag. */
export const EMPTY_INCOMPLETE_PLUGIN_INVENTORY = 'EMPTY_INCOMPLETE_PLUGIN_INVENTORY'

/** A user (Forsion) plugin discovered under ~/.forsion/plugins/. */
export interface ExternalPluginSource extends PluginExtensionFields {
  /** Desktop list metadata. If set on a source, the scan skipped an installed plugin and absence proves nothing. */
  inventoryIncomplete?: true
  id: string
  /** 安装目录名(`plugins/<dir>/`)。商店老条目按 install_slug 落目录,可以和插件 id 不同;匿名遥测靠它把已装插件认回商店条目。
   *  只有本机装好的来源带(开发副本 / 远端宿主 / 旧主进程不带)。 */
  dir?: string
  packageId?: string
  /** Canonical display name. Used to reconnect historical display-name folders only;
   *  new default folders use the effective ASCII plugin ID. English display text goes in `nameEn`. */
  name: string
  version: string
  description?: string
  /** English display name (manifest `nameEn`, 2026-08-14+). Shown when the UI is English; missing → `name`. */
  nameEn?: string
  /** English description (manifest `descriptionEn`); missing → `description`. */
  descriptionEn?: string
  /** 包根 icon.png（主进程校验后编码为 data URL）；缺失/坏图时省略，UI 回落默认字形。 */
  iconUrl?: string
  /** The plugin's main JS source; evaluated in the renderer with a `ctx` argument. '' when blocked (never evaluated). */
  code: string
  /** Manifest apiVersion (missing → 1). */
  apiVersion: number
  minAppVersion?: string
  /** Companion app this plugin needs (manifest.requiresApp); only ids in the host KNOWN_APPS table get install UI. */
  requiresApp?: string
  /** Prerequisite Forsion plugins (manifest `requiresPlugins`, sanitized by the main process). */
  requiresPlugins?: PluginDependency[]
  /** This package is an add-on on these plugins (manifest `extends` with `apiVersion: 2`, 2026-12-05+; `sanitizeExtends`).
   *  The renderer folds them into `requiresPlugins`. Present on refused add-ons too (blocked 'api' / 'invalid'). */
  extends?: PluginExtendsBase[]
  /** An add-on's code-free changes to its base (manifest `overlay`, add-ons only; `sanitizeAddonOverlay`). */
  overlay?: AddonManifestOverlay
  /** An add-on's own samples file (manifest `samples`, a relative path inside the package; add-ons only, 2026-12-09+).
   *  Only its presence matters here: the main process reads and runs it (shared/addonSamples.ts). */
  samples?: string
  /** Account entitlement this plugin declares (manifest `requires.entitlement`). Informational: the plugin still activates. */
  entitlement?: string
  /** 插件声明要用的宿主敏感能力(manifest `capabilities`,白名单外的一律丢)。宿主只给声明过的
   *  插件注入对应的 ctx 接缝——没声明 = 拿不到,不是「拿到了但没用」。目前只有 'activeWindow'。 */
  capabilities?: PluginCapability[]
  /** Forsion minor versions the author verified `ctx.internals` against (manifest `internalsVerified`, 2026-11-16+;
   *  `sanitizeInternalsVerified`). Label only: a mismatch shows a hint on the detail page, it never blocks. */
  internalsVerified?: string[]
  /** README.md content from the plugin folder (capped), for the settings detail page. */
  readme?: string
  /** CHANGELOG.md content from the plugin folder (capped), shown as the "更新日志" section on the detail page.
   *  Ecosystem convention: every versioned plugin ships one so users can see what each version changed. */
  changelog?: string
  /** Declarative first-run setup card (manifest `onboarding`, sanitized by the main process). */
  onboarding?: PluginOnboardingSpec
  /** First-use tips (manifest `guide`, 2026-11-02+; sanitized by `sanitizeGuide`). */
  guide?: PluginGuideSpec
  /** Store sources this plugin adds to the store's left column (manifest `storeSources`, 2026-11-08+; `declaredSourcesOf`). */
  storeSources?: import('../storeSources').DeclaredStoreSource[]
  /** Host patterns the plugin may reach through `ctx.net` (manifest `network`, 2026-11-16+; `sanitizeNetworkPatterns`).
   *  Display only on this side: the main process re-reads the manifest on disk for every request. */
  network?: string[]
  /** Manifest `userSites: true`: the plugin may ask for websites the user adds, one host at a time (`ctx.sites`). */
  userSites?: boolean
  /** Home widgets (manifest `widgets`, 2026-11-07+): read from each widget folder by the main process (`pluginWidgetDirs` + `sanitizePluginWidget`). */
  widgets?: PluginWidgetSpec[]
  /** Activity events the plugin declares it emits (manifest `events`, sanitized) — automation builder catalog. */
  events?: PluginEventDecl[]
  /** File suffixes this plugin claims as a custom file type (manifest `fileExtensions`, e.g. ['.mindmap.md']).
   *  The main process excludes these from the page list (listPages) so its compiler never rewrites them
   *  (= corruption); the renderer's registerFileType supplies the matching icon/view/embed behaviour. */
  fileExtensions?: string[]
  /** Present → listed but not loadable: 'api' = apiVersion mismatch, 'minApp' = app too old,
   *  'invalid' = manifest.json missing/broken or main unreadable (agent Space / dev source; reason in `blockedReason`),
   *  'dev-fileext' = dev source declaring `fileExtensions` (see `dev` — the vault's protection only covers the
   *  installed plugins dir, so a dev copy must never mint files the compiler would later rewrite),
   *  'desktopOnly' = manifest `isDesktopOnly: true` on a host that is not the desktop app (Android),
   *  'signature' = a bundle whose signing key is declared in builtinBundles.json, but the installed copy's manifest / entry bytes
   *  do not match its official SIGNATURE (2026-12-19; reason in `blockedReason`, code is not handed out),
   *  'identity' = the folder's manifest id does not match the package the host recorded when it installed this folder, or a Store
   *  folder has no usable install record (2026-12-19, electron/pluginInstallRecord.ts; reason in `blockedReason`, code is not handed out). */
  blocked?: 'api' | 'minApp' | 'invalid' | 'dev-fileext' | 'desktopOnly' | 'signature' | 'identity'
  blockedReason?: string
  /** `blocked: 'invalid'` because manifest.json itself could not be parsed (dev source; 2026-12-08). Add-ons on such a base
   *  show "Can't read" instead of "base isn't running" (plugin add-ons phase 2 step 2): its declaration is unknown, not absent. */
  manifestUnreadable?: boolean
  /** Manifest `isDesktopOnly` (Obsidian-style platform flag, 2026-10-02): the plugin relies on desktop-only host
   *  APIs (Electron bridges, local engine, OS shell). Desktop lists and runs it as usual (informational only);
   *  mobile hosts list it as `blocked: 'desktopOnly'`, never evaluate its code and refuse to install it. */
  isDesktopOnly?: boolean
  /** Manifest `syncData: true` (2026-10-17): the plugin's ctx.saveData blob syncs across devices with the Forsion account. */
  syncData?: boolean
  /** 捆绑包内嵌内容清单(缺省 = 纯 UI 插件)。 */
  bundle?: PluginBundleInfo
  /** 包里带随包自动化模板(`automations/*.json`;只看有没有,内容由引擎读)。设置左栏据此给没有别的设置的插件也列一项。 */
  automations?: true
  /** 随 App 内置(主进程 builtinPlugins.ts 播种的捆绑包):设置页标「内置」、不给卸载按钮(只能停用)。
   *  ⚠️ 名字不叫 builtin:渲染层 pluginStore 用 `builtin` 区分「代码里注册的内置插件」与外置来源(reload 时按它筛),
   *  播种来的仍是外置来源,只是不可卸载。 */
  preinstalled?: boolean
  /** Host-resolved asset root for a verified, independently updated Xuan core package. */
  xuanAssetBase?: string
  /** 包内资产根(electron/pluginAssetProtocol.ts):只给包根 SIGNATURE 用钉死公钥验过的插件,`forsion-plugin://<id>/<版本>/`。
   *  渲染层 ctx.assets.url 只做拼接和相对路径校验,不自己猜目录。 */
  assetBase?: string
  /** 签名清单里能经资产根取到的包内相对路径(不在里面的 ctx.assets.url 返回 null)。 */
  assetFiles?: string[]
  /** 内置且带主进程半身(Forsion Extend):主进程半身开机前装载、不能热卸,设置页的开关改的是下次开机装不装(bundleOff)。 */
  locked?: boolean
  /** locked 包下次开机不装主进程半身(桌面配置 disabledBundles)。 */
  bundleOff?: boolean
  /** locked 包的开关自本次开机以来改过 → 重启才生效。 */
  restartPending?: boolean
  /** Agent 自建 Space 插件(2026-09-11):来源 `<tangu>/agents/<slug>/Space/`,id 固定 `agent-<slug>`;不可卸载(关开关即可),
   *  capabilities / fileExtensions / requiresApp / onboarding / bundle 一律不带(没有「用户点安装」这一步授权)。值 = agent slug。 */
  agent?: string
  /** Forsion Sandbox 的**开发态来源**(2026-09-21):托管根 `~/Forsion/Project/<项目>` 里一个开了 `devLoad` 的插件项目。
   *  ⚠️不是隔离沙箱 —— 与已安装插件同权限、同一份真实笔记库,只是「不用装就能跑」;UI 必须如实说明。
   *  只有桌面 IPC 的 listPlugins 带(`opts.dev`):unit 设备页那条自服面绝不能把开发机上的代码发给远端渲染器。 */
  dev?: boolean
  /** dev 来源的项目根(产物 root):Studio 面板显示 / 打开目录用。 */
  devRoot?: string
  /** dev 来源的产物 id(`p_<12hex>`):设置页「卸载开发副本」经 productsUpdate(id, { devLoad: false }) 撤下。 */
  devProductId?: string
  /** dev 来源正遮蔽全局 plugins 目录里的同 id 安装版(撤下开发副本后安装版会回来)。 */
  shadowsInstalled?: boolean
  /** 拓展包带了引擎那一半(顶层 tangu-plugins/ 或 skills/),且本次启动「拓展的工具和技能」开着、门禁放行了它。
   *  只有桌面主进程的装载器报;渲染层按拓展状态决定点不点它的目录名(`dir`)给引擎。开发副本也报(它点不了名:不在共享 plugins/ 下)。 */
  addonEngineHalf?: boolean
  /** 宿主的安装记录写着这个目录是从商店装的(pluginInstallRecord.ts,source 'store')。记录没有或读不出就不报。设置页据此标「商店」。 */
  installedFrom?: 'store'
  /** 拓展包的顶层目录这一轮读不出来(带没带引擎那一半不知道),只在「拓展的工具和技能」开着时报。
   *  这一行照样列着,但点名不拿它的目录做增减(读失败 ≠ 没带)。 */
  addonEngineHalfUnknown?: true
  /** 开发副本遮住的安装版目录名(共享 plugins/ 下的一层),只在「拓展的工具和技能」开着时报。
   *  开发副本不点名,也不替它点被遮住的那份;之前点过的,点名据此撤掉。 */
  shadowedDirs?: string[]
  /** 只在商店安装(market-<uuid>)上:同一个包另有一份普通目录的旧安装,被这份取代、已停用(supersededPlainInstalls)。
   *  设置页据此给一行注记 + 「旧的本地安装」一节;卸载商店版时对话框带上它(uninstallPlugin 的 withSuperseded)。 */
  supersedes?: SupersededInstall
}

/** 被商店安装取代的那份普通目录(旧的本地安装)。id = 它的生效 id(= manifest id),按它卸载只会动普通目录。 */
export interface SupersededInstall {
  id: string
  dir: string
  version: string
  name: string
  nameEn?: string
}

/** 宽松的版本序(预发布排在正式版之前、+build.N 有序):本体在引擎契约 contracts/lenientVersion.ts,引擎的插件依赖检查用同一份。 */
export { cmpVersion }

/** Gate a plugin manifest: apiVersion mismatch → 'api'; app older than minAppVersion → 'minApp'; ok → null.
 *  Add-on packages (manifest `extends`, 2026-12-05+) pass only with `apiVersion: 2` **and** `opts.addons` — which only
 *  the desktop main process's plugin readers pass, while the "Plugin add-ons" switch is on. Every other caller (Android,
 *  the device page, store updates, built-in seeding, callers that hand in only `{ apiVersion, minAppVersion }`) gets
 *  'api' for them: code never read, never run. An `extends` with apiVersion ≠ 2 is refused everywhere: old hosts would
 *  run it as an ordinary plugin, so the host doesn't give that spelling a second meaning. */
export function gatePluginManifest(
  m: { apiVersion?: unknown; minAppVersion?: unknown; extends?: unknown },
  appVersion: string | null,
  opts?: { addons?: boolean },
): 'api' | 'minApp' | null {
  const api = m.apiVersion === undefined ? 1 : m.apiVersion
  if (declaresExtends(m)) {
    if (api !== AMADEUS_ADDON_API || opts?.addons !== true) return 'api'
  } else if (api !== AMADEUS_PLUGIN_API) return 'api'
  if (typeof m.minAppVersion === 'string' && m.minAppVersion && appVersion && cmpVersion(appVersion, m.minAppVersion) < 0) return 'minApp'
  return null
}

/** 桌面主进程插件装载器(已安装 + 开发副本)对一份 manifest 的门禁结论:`gatePluginManifest` 之外再判拓展包那几条 ——
 *  extends 写得对、最多叠两个原插件(第 1 期只收一个,12-09 起收两个)、不带引擎那一半(`engineHalf` 由调用方按包里的标志文件判)、
 *  叠两个的不写 manifest `overlay`。
 *  被拒的拓展都带一句英文原因(blockedReason)。`addons` = 「插件拓展」开关(本次启动的值)。
 *  `engine` = 「拓展的工具和技能」开着(本次启动的值)时调用方按包顶层判出的引擎目录(小写;null = 读不出来):
 *  只收 tangu-plugins/ 与 skills/,且清单 minAppVersion 不低于门槛(addonEngineHalfProblem)。不传 = 和以前逐字相同。 */
export function gateDesktopPlugin(
  m: ForsionAddonManifest,
  appVersion: string | null,
  opts: { addons: boolean; selfId?: string; engineHalf?: boolean; engine?: { dirs: readonly string[] | null }; local?: boolean; rescue?: boolean },
): { blocked: 'api' | 'minApp' | 'invalid' | null; reason?: string } {
  const gate = gatePluginManifest(m, appVersion, { addons: opts.addons })
  if (opts.selfId === FORSION_BASE_ID || m.id === FORSION_BASE_ID || m.packageId === FORSION_BASE_ID) return { blocked: 'invalid', reason: FORSION_ADDON_PROBLEMS.reserved }
  if (!declaresExtends(m)) return { blocked: gate }
  if (gate === 'api') return { blocked: 'api', reason: addonGateReason(m, opts.addons) }
  const ext = sanitizeExtends(m.extends, typeof m.id === 'string' ? m.id : opts.selfId)
  const problem = ext.problem
    ?? forsionAddonProblem(m, {
      appVersion, local: opts.local, rescue: opts.rescue,
      engineHalf: opts.engine ? opts.engine.dirs?.length !== 0 : opts.engineHalf,
    })
    ?? addonUsesVersionProblem(m)
    ?? (opts.engine ? addonEngineHalfProblem(m, opts.engine.dirs, true) ?? undefined : opts.engineHalf ? ADDON_ENGINE_HALF_REASON : undefined)
    ?? (ext.bases.length > 1 && sanitizeAddonOverlay(m.overlay) ? ADDON_ADAPTER_OVERLAY_REASON : undefined)
  return problem ? { blocked: 'invalid', reason: problem } : { blocked: gate }
}

/** A full-text search hit (computed by the main-process vault index). */
export interface SearchHit {
  path: string
  title: string
  /** A short context window around the match, marker/frontmatter stripped. */
  snippet: string
  /** 1-based line number of the match within the cleaned text. */
  line: number
  score: number
  /** Only for queries with a `tag:` condition: each line of this file carrying a target tag, in document order
   *  (line-0 first). At most TAG_LINE_HITS_MAX (100, shared/amadeus/tagQuery) per file. Absent on plain queries
   *  and on `-tag:`-only queries, which have no target tag. */
  hits?: SearchHitLine[]
}

/** One line of SearchHit.hits. line = 1-based line in the cleaned text (same as BacklinkHit), 0 = the tag is in
 *  frontmatter. text = the line with markdown syntax removed, clipped around the tag on very long lines. Tags inside
 *  code do not count (maskCode). */
export interface SearchHitLine {
  line: number
  text: string
  /** How many times this line's first target tag appears earlier in the note, counted over the whole note even when the
   *  list was narrowed. Absent = 0. Lets the UI locate the line by tag when its text can't be found in the editor. */
  tagIndex?: number
}

/** 反链 / 提及的一处命中(L-16)。line = 清洗文本(剥 fm 与注释)里的 1-based 行号,0 = 属性区;
 *  text = 该行去掉 md 语法后的摘录(links.plainSnippet)。 */
export interface BacklinkHit {
  line: number
  text: string
}

/** A note that links to the active page via a [[wikilink]]. */
export interface BacklinkRef {
  path: string
  title: string
  /** The sentence/line containing the [[link]]. */
  snippet: string
  /** 逐处命中(每行一条,属性区的链接 line=0)。缺 = 旧宿主(云端 / Unit 旧版)只给 snippet。 */
  hits?: BacklinkHit[]
}

/** 未链接提及的一处:raw / occ / col / match 齐全才可一键链接(linkMention 按内容定位,同 patchMark);
 *  缺 = 只展示(该行含字符引用,解码副本与原文列位对不上)。 */
export interface MentionHit extends BacklinkHit {
  /** 清洗文本里的原文整行(未解字符引用)。 */
  raw?: string
  /** 同文行序号(第几条内容等于 raw 的行,口径同 mdMarks.findMarkLine)。 */
  occ?: number
  /** 提及在 raw 里的起始列(UTF-16)。 */
  col?: number
  /** raw 里 [col, col+match.length) 的原文(大小写照原样)。 */
  match?: string
}

/** 提到了本页标题 / 别名、却没加 [[ ]] 的笔记(L-16)。 */
export interface UnlinkedMention {
  path: string
  title: string
  hits: MentionHit[]
}

/** Where a dragged-in attachment is stored (from Tangu notes settings). */
export interface AttachmentOpts {
  /** attachments=<笔记目录>/attachments/;same=与笔记同目录;vault=vault 内固定文件夹(见 folder)。 */
  mode: 'attachments' | 'same' | 'vault'
  /** mode==='vault' 时的 vault 相对文件夹(如 "assets")。 */
  folder: string
}

/** A resolved `![[ ]]` block embed: its owning note + the block's content. */
export interface EmbedResolved {
  /** owning note path, vault-relative (for "edit at source") */
  owner: string
  /** the block's raw markdown content */
  content: string
  /** the block's registered type (default "markdown") */
  type: string
}

/** `db:read` 的结果:错误是数据不是异常(前端按 status 分支渲染,不用 try/catch 猜原因)。 */
/** 写回票据:文件内容的短哈希。渲染端把它随 dbWriteCas 带回,主进程比对不上就拒写 ——
 *  防的是「渲染端 500ms 防抖里握着旧快照,期间引擎/自动化改了同一张表,防抖一落盘把人家整行抹掉」。
 *  手机本机库用所读原文的 textFingerprint，云端库用 seq。旧宿主未提供 version 时保留兼容写入路径。 */
export type DbReadResult =
  | { status: 'ok'; path: string; data: DbFile; version?: string } // path = 解析后的 vault 相对路径,后续写回用它
  /** reason 为 unknown 表示读取失败，无法确定文件是否存在。保留已有内容，不据此新建或覆盖。 */
  | { status: 'missing'; reason?: 'unknown' }
  | { status: 'corrupt'; path: string; message: string }

/** 4th argument of `db:write-cas`. With `table`, the write only goes to the file at that exact path while it is still that
 *  table (DbFile.tableId), checked in the same critical section as renames, moves and deletes; the file is never created.
 *  `claim`: the file may also carry no tableId yet (the write tags it). The data written must carry `tableId === table`. */
export interface DbWriteCasOptions { table?: string; claim?: boolean }
/** `table` = refused on identity, nothing written: missing (no file at the path), mismatch (another table or no id there),
 *  unreadable (the file could not be read or parsed). Without `table`, ok:false asks the caller to re-read and replay
 *  pending edits. A failed read under the lock returns an empty version and leaves the file untouched. */
export interface DbWriteCasResult { ok: boolean; version: string; table?: 'missing' | 'mismatch' | 'unreadable' }
/** `db:find-by-table-id`. none = every .db read and none carries the id; unknown = some could not be read (or no vault);
 *  ambiguous = more than one carries it (a copy) and the hint is not one of them. */
export type DbFindResult = { status: 'found'; path: string } | { status: 'none' } | { status: 'ambiguous' } | { status: 'unknown' }

/** `writeTextFile(…, { base })` 的比对交换结果(仅支持 CAS 的宿主、且调用方传了 base 时才有)。
 *  ok:false = 盘上已不是调用方的基线(别的实例 / 窗口 / 外部写者刚写过),本次**没写**;current 是盘上现文。
 *  current:null = 文件已经不在了(写发出之后被别处删除 / 挪走):宿主绝不按旧路径重建,由调用方另存 / 提示。
 *  只带 base 的写才会有它;真新建不带 base。 */
export interface TextWriteOptions {
  create?: boolean
  base?: string
  expectedRoot?: string
  /** Update only the reviewed path and vault. Never follow moves, recreate, or save a recovery copy. */
  strictExisting?: boolean
  /** Stable cloud file row captured at preview, when advertised by the host. */
  expectedFileId?: string
}

export type TextWriteResult = { ok: true } | { ok: false; current: string | null }

/** `drawing:read` 的结果:同 DbReadResult 的「错误是数据」约定,但只回原文——
 *  解析/序列化是纯函数(shared/amadeus/excalidraw),放渲染端与编辑器同侧,主进程只管字节进出。 */
export type DrawingReadResult =
  | { status: 'ok'; path: string; source: string } // path = 解析后的 vault 相对路径,后续写回用它
  | { status: 'missing' }

/** 「笔记视图」一行的原料:笔记路径 + 标题(= Page Name) + 解析后的 frontmatter 对象。 */
export interface PageProps {
  path: string
  title: string
  fm: Record<string, unknown>
}

/** A tag and how many notes use it. */
/** 书签卡的链接元数据(og 优先;主进程抓取解析,渲染端只消费)。 */
export interface LinkMeta {
  title?: string
  description?: string
  image?: string
  /** 'photo' = og:image/twitter:image 那种真配图;'icon' = apple-touch-icon 这种**方形 logo**
   *  —— 拉进照片位会变形,渲染端必须 contain 居中。缺省(旧数据/无图)按 photo 处理。 */
  imageKind?: 'photo' | 'icon'
  favicon?: string
  siteName?: string
}

/** 库里某路径(kind='prefix' 时含子树)被挪走 / 改名(to=新路径)或删除(to=null)。root = 发起窗口的库根。 */
export interface PathGoneEvent {
  from: string
  kind: 'file' | 'prefix'
  to: string | null
  root: string
}

/** 页面版本历史的一份快照(评审 C-20)。id 不透明(只拿来读 / 恢复);at = 快照时刻(毫秒);size = UTF-8 字节数。 */
export interface PageHistoryEntry {
  id: string
  at: number
  size: number
}

/** 回收站条目:name = .trash 内扁平文件名;original = 删除前的 vault 相对路径。 */
/** Conditional document write (`ctx.app.commitBytes`). `expected` = sha256 hex of the bytes you last read, or null when you
 *  expect no file there (create). `root` = the vault root you read from (optional; a different open vault is refused). */
export interface DocCommitOptions {
  expected: string | null
  root?: string
  /** The `docId` readVersioned gave you. When present, the file must still be that document, not merely the same bytes. */
  docId?: string
}

/** Why a conditional write was refused. Nothing was written, except `verify-failed` (`written: true`):
 *  - `version-mismatch`: the file is not the version you read (`current` = its sha256, null = gone);
 *  - `not-same-document`: same bytes but a different document (another vault, a copy put in its place);
 *  - `open-elsewhere`: another program (Word, Excel, LibreOffice) has it open (`lockFile` = its lock file);
 *  - `vault-changed`: a different vault is open now;
 *  - `verify-failed`: your bytes were written, but right after the write the file already read differently (another writer
 *    got in); `current` = what is there now. The host does not write the old bytes back; the replaced version is in the backups. */
export type DocCommitResult =
  | { ok: true; version: string; docId?: string; unchanged?: true; created?: true }
  | { ok: false; reason: 'version-mismatch' | 'not-same-document' | 'vault-changed'; current: string | null }
  | { ok: false; reason: 'open-elsewhere'; current: string | null; lockFile: string }
  | { ok: false; reason: 'verify-failed'; current: string | null; written: true }

/** Bytes plus their version (and the document's id). Missing and unreadable are different answers; neither is an empty file. */
export type DocReadResult =
  | { ok: true; bytes: Uint8Array; version: string; docId?: string }
  | { ok: false; reason: 'missing' | 'no-vault' | 'unreadable' | 'unsupported'; error?: string }

/** A backup the host took before overwriting a document. */
export interface DocVersionEntry {
  id: string
  /** sha256 hex of the stored bytes. */
  version: string
  size: number
  at: number
  path: string
}

/** `statPath` result: `size` is 0 for folders; times are ms since epoch. */
export interface VaultStat {
  kind: 'file' | 'folder'
  size: number
  mtime: number
  ctime: number | null
}

export interface TrashEntry {
  name: string
  original: string
  deletedAt: number
  dir: boolean
  /** 多维表的编号。同一个原位置可以先后是两张表,认表看它,不看路径。 */
  tableId?: string
}

export interface TagCount {
  tag: string
  /** Files carrying exactly this tag. 0 = the tag exists only as a parent prefix (`work` of `#work/urgent`). */
  count: number
  /** Files carrying this tag or a nested one, deduplicated per file. Absent from older sources (cloud `/tags`,
   *  older hosts): buildTagTree falls back to self + children. */
  total?: number
}

/** An online library opened in place of a local vault (desktop only; vault sync step 3).
 *  `account` = sha256 of the Forsion account id (the host's cloudAccountNamespace). */
export interface OnlineVaultRef {
  kind: 'online'
  account: string
  libraryId: string
  vaultId: string
  /** Content prefix: 'Amadeus/' or 'Amadeus/<name>/'. */
  prefix: string
  name: string
}
/** `ref` null = open the local vault. `fallback` = an online library was saved for another (or no) account. */
export interface ActiveVaultRead { ref: OnlineVaultRef | null; fallback: null | { reason: 'account'; name: string }; selectionVersion?: number }
export interface ActiveVaultSelection { ref: OnlineVaultRef; selectionVersion: number }
/** Shared root for the cloud bridge and the desktop plugin storage gate.
 *  Preserve the existing identity of default and independent vaults. */
export function onlineVaultRoot({ vaultId, libraryId }: Pick<OnlineVaultRef, 'vaultId' | 'libraryId'>): string {
  const root = `cloud://${vaultId}`
  return libraryId === vaultId ? root : `${root}/${libraryId}`
}

/** 插件 ctx.app.vaults 的一行。root = 绝对路径,name = 文件夹名,current = 主进程当前挂着的库,cloud = 应用管理的云端镜像库。 */
export interface PluginVaultRow {
  root: string
  name: string
  current: boolean
  cloud: boolean
}

/** One row of the bottom vault menu. `current` = open on the local side. */
export interface LocalVaultRow {
  root: string
  name: string
  /** root with the home folder shown as ~ */
  display: string
  current: boolean
  /** Content sync is on and bound to this vault (shown as 云同步). */
  sync: boolean
  /** The vault sync stays bound to, on or off; it can't be removed from the list. */
  pinned: boolean
  /** False when the folder was moved or deleted outside Forsion (row stays, greyed out). */
  exists: boolean
}

export interface VaultInfo {
  /** Advertised by a Unit host when its write handler supports strict existing-file CAS. */
  strictExistingWrites?: true
  root: string
  /** Page paths relative to the vault root, e.g. "main.md", "Notes/ideas.md". */
  pages: string[]
  /** Sub-folder paths relative to the vault root (includes empty folders). */
  folders: string[]
  /** The page that was open last time (if it still exists). */
  lastPage?: string
}

/** The surface exposed on `window.amadeus` by the preload bridge. */
/** 见 AmadeusApi.hostCaps。false = 这个宿主做不了。 */
export interface AmadeusHostCaps {
  /** Remote Units expose this only after negotiating the original-path write contract. */
  batchReplace?: boolean
  /** 多维表按视图取:readDatabase 的 ref 带视图段(`x.db|视图`),宿主只回那个视图的内容(公开分享页)。 */
  dbViewRefs?: boolean
  /** 在系统文件管理器里显示(桌面才有文件管理器)。 */
  revealInFileManager?: boolean
  /** 导出 PDF(桌面走主进程 printToPDF;网页走浏览器打印)。 */
  exportPdf?: boolean
  /** 用系统程序打开附件(PDF 卡走应用内阅读器,不受此限)。 */
  openAttachment?: boolean
  /** 插件页「打开插件文件夹」与「创建示例插件」(桌面才有能打开的插件目录;Android App 的插件住在应用私有目录)。 */
  pluginsFolder?: boolean
}

/** A local, non-destructive upgrade. Paths in edits are relative to source/target.
 * The plugin validates its schema; the host verifies snapshots, exclusive copies and index CAS.
 * Omit plan to query/recover the durable per-vault completion journal. */
export interface WorkFolderMigration {
  id: string
  expectedRoot: string
  source: string
  target: string
  plan?: {
    index: { path: string; before: string | null; after: string }
    requiredFiles?: string[]
    edits: Array<{ path: string; before: string; after: string }>
  }
}
export interface WorkFolderMigrationResult { status: 'needed' | 'complete'; backup?: string }

/** Optional renderer-only read controls used by the cloud bridge. */
export interface CloudReadOptions {
  signal?: AbortSignal
  onProgress?(received: number, total: number | null): void
}

export interface AmadeusApi {
  openVault(): Promise<VaultInfo | null>
  /** Re-open the last vault (persisted across launches), or null if none/unavailable. */
  restoreVault(reuseActive?: boolean): Promise<VaultInfo | null>
  /** Local vault list (optional: web / mobile hosts have one vault). */
  listVaults?(): Promise<LocalVaultRow[]>
  /** Open a listed local vault; throws when the folder is gone. */
  switchVault?(root: string, landing?: OnlineLandingCommit): Promise<VaultInfo>
  /** Create `<workspace>/Vaults/<name>` and open it; throws on a bad name or an existing folder. */
  createVault?(name: string): Promise<VaultInfo>
  /** Drop a row from the list (files stay). False for the open vault or the sync vault. */
  listVaultsForMenu?(): Promise<{ rows: LocalVaultRow[]; degraded: boolean }>
  vaultCreate?(args: import('./vaultCreate').VaultCreateArgs): Promise<import('./vaultCreate').VaultCreated>
  vaultSyncActions?(): { download: boolean; create: boolean; unbind: boolean }
  vaultDefaultParent?(): Promise<import('./vaultCreate').VaultDefaultLocation>
  vaultEnsureDefaultParent?(): Promise<string>
  vaultRollback?(operationId: string): Promise<import('./vaultCreate').VaultRollbackResult>
  vaultFileHashes?(root: string, paths: string[]): Promise<string[]>
  moveSyncVaultPin?(root: string, check?: import('./vaultCreate').VaultPinCheck): Promise<import('./vaultCreate').MoveVaultPinResult>
  forgetVault?(root: string): Promise<boolean>
  onlineLandingTrack?(download: OnlineLandingDownload): Promise<void>
  onOnlineLandingTracked?(callback: (download: OnlineLandingDownload & { ref: OnlineVaultRef }) => void): () => void
  onlineLandingMounted?(ref: OnlineVaultRef | null): Promise<OnlineLandingWait | void>
  onlineLandingWait?(id: string): Promise<void>
  holdLocalVaultForStop?(root: string): Promise<string | null>
  onlineLandingSeal?(ref: OnlineVaultRef, options?: OnlineLandingSealOptions): Promise<OnlineLandingSeal | null>
  onlineLandingRelease?(id: string): Promise<void>
  onlineLandingPrepared?(id: string, ok: boolean): Promise<void>
  onOnlineLandingPrepare?(callback: (request: OnlineLandingPrepare) => void): () => void
  onOnlineLandingReleased?(callback: (id: string) => void): () => void
  revealVault?(root: string): Promise<void>
  /** Vault list for plugins (desktop): the local list plus the mounted root (cloud mirror included). Rejects when the config can't be read. */
  pluginVaults?(): Promise<PluginVaultRow[]>
  /** Online library (desktop host only). Read throws when the config can't be read; open `lastVault` then. */
  activeVaultGet?(forRestore?: true): Promise<ActiveVaultRead>
  /** Call after the bridge switched; throws `account_changed` for another account's ref. null = back to local.
   *  Pass the `requestId` from onOpenOnline when this set answers that request (only then does openLibrary resolve). */
  activeVaultSet?(ref: OnlineVaultRef | null, requestId?: string): Promise<void>
  onActiveVaultChanged?(cb: (e: { ref: OnlineVaultRef | null; legacyMirrorRoot?: string }) => void): () => void
  /** Main window only: the host asks to open this library (CloudHost.openLibrary). */
  onOpenOnline?(cb: (req: { ref: OnlineVaultRef; requestId: string }) => void): () => void
  /** Report a failed open-online request; success is the matching activeVaultSet. */
  openOnlineResult?(r: { requestId: string; ok: boolean; code?: string }): void
  /** Main window: the forwarding bridge is installed, so the host may ask for online opens. */
  onlineCapable?(): void
  /** Main window: which library the forwarding bridge actually has open (null = the local vault). The host gates
   *  plugin storage on this report, never on the saved activeVault (a fallback keeps that on disk). */
  onlineOpened?(ref: OnlineVaultRef | null, selectionVersion?: number): Promise<void>
  /** Main window: migrate a legacy mirror config into activeVault on demand. Resolves the migrated ref, or null when
   *  there was nothing to migrate; throws when the config can't be read (nothing written). */
  activeVaultMigrate?: {
    (): Promise<OnlineVaultRef | null>
    (forRestore: true): Promise<ActiveVaultSelection | null>
  }
  /** Switch to the existing on-disk mirror only. Never creates or opens a cloud library. */
  switchLegacyMirror?(): Promise<VaultInfo>
  /** Legacy calendar preference key only. Computes the managed root without opening the mirror. */
  calendarLegacyMirrorRoot?(expectedAccountId: string): Promise<string | null>
  listPages(): Promise<string[]>
  /** All non-page files (attachments/.db/…), vault-relative — for the vault tree. */
  listFiles(): Promise<string[]>
  loadPage(pagePath: string): Promise<LoadedPage>
  /** 只读加载(模板读取等):不写 lastPage,不算「打开」。 */
  readPage(pagePath: string): Promise<LoadedPage>
  newPage(pagePath: string): Promise<LoadedPage>
  savePage(pagePath: string, manifest: PageManifest, contents: Record<string, string>): Promise<void>
  /** Rename a page (same folder); rewrites manifest + all block sidecars + main.md. */
  renamePage(
    oldPath: string,
    newName: string,
    manifest: PageManifest,
    contents: Record<string, string>,
  ): Promise<{ newPath: string; page: LoadedPage }>
  /** Re-derive the model after an external main.md edit; main reads the new file from disk. */
  reconcilePage(
    pagePath: string,
    prevManifest: PageManifest,
    prevContents: Record<string, string>,
  ): Promise<LoadedPage>
  /** Save a pasted/dropped binary asset under the page's .amadeus/ folder.
   *  Returns the page-folder-relative path, e.g. ".amadeus/img-xyz.png".
   *  onProgress: upload progress (cloud HTTP only; local-disk bridges ignore it — it is an
   *  extra trailing arg their explicit param lists drop, so it never crosses IPC). */
  saveAsset(
    pagePath: string,
    fileName: string,
    bytes: Uint8Array,
    onProgress?: (sent: number, total: number) => void,
  ): Promise<string>
  /** Overwrite an existing vault file in place by its vault-relative path (PDF 批注写回等)。 */
  saveVaultBytes(path: string, bytes: Uint8Array): Promise<void>
  /** Read a vault file's raw bytes by vault-relative path (PDF 阅读器 getDocument({data}) 等;避免自定义
   *  scheme 的跨源 XHR 限制——dev 渲染器是 http://localhost 源,XHR 到 amadeus-asset:// 会被 Chromium 拦)。 */
  readVaultBytes(path: string, options?: CloudReadOptions): Promise<Uint8Array>
  /** Kind, size and times of a vault-relative path (2026-11-16+, `ctx.app.stat`). null = missing (ENOENT / ENOTDIR) or
   *  no vault; escaping the vault and other IO errors reject. `ctime` = creation time (birthtime), null when the file
   *  system does not record it. Optional: hosts whose listing has no times (cloud / Unit RPC / share) leave it out. */
  statPath?(path: string): Promise<VaultStat | null>
  /** Desktop only (2026-12-19+): conditional document write, versioned read, document id and pre-write backups.
   *  Absent on hosts that can't hold the per-path lock (web, mobile, Unit RPC) — never emulated with a blind write. */
  docCommit?(path: string, bytes: Uint8Array, options: DocCommitOptions): Promise<DocCommitResult>
  docRead?(path: string): Promise<DocReadResult>
  docId?(path: string): Promise<string | null>
  docVersions?(path: string): Promise<DocVersionEntry[]>
  docReadVersion?(path: string, versionId: string): Promise<Uint8Array | null>
  /** Desktop file-view access; external PDFs are read-only, only their annotation sidecar is writable. */
  readExternalPdf?(path: string, annotations?: boolean): Promise<Uint8Array | null>
  exportExternalPdf?(path: string, name: string, bytes: Uint8Array): Promise<string | null>
  writeExternalPdfAnnotations?(path: string, bytes: Uint8Array, backup?: number): Promise<void>
  /** Desktop file-view access to an external .docx / .xlsx / .pptx. Read-only: there is no write, sidecar or save-as
   *  counterpart. Rejects relative paths, other suffixes, symlinks and files over the host's size cap. */
  readExternalOffice?(path: string): Promise<Uint8Array>
  /** Desktop file-view access: open an external .pdf / .docx / .xlsx / .pptx with the system's default app (backs
   *  `file.openWithSystem` in plugin file views). Same path checks as the read bridges, suffix re-checked on the
   *  realpath'd target; true only when the OS accepted the request. */
  openExternalWithSystem?(path: string): Promise<boolean>
  /** Desktop local vault only: open a vault .pdf / .docx / .xlsx / .pptx with the system's default app (backs
   *  `file.openWithSystem` for vault file views). The main process checks the realpath'd target is still inside the
   *  vault and still one of those suffixes; true only when the OS accepted the request. */
  openVaultFileWithSystem?(vaultRel: string): Promise<boolean>
  /** Cloud bridge only. Returns the live attachment limit if it would reject this file. */
  attachmentUploadLimit?(fileName: string, size: number): Promise<number | null>
  /** Import a dragged-in file to the configured attachment location (keeps its name, de-duped).
   *  Returns the page-relative path (for `[name](rel)` links) + final basename (for `![[base]]`). */
  saveAttachment(
    pagePath: string,
    fileName: string,
    bytes: Uint8Array,
    opts: AttachmentOpts,
    onProgress?: (sent: number, total: number) => void,
  ): Promise<{ pageRel: string; base: string }>
  /** Open an attachment (ref = page-relative path or bare basename) with the OS default app. */
  openAttachment(pagePath: string, ref: string): Promise<void>
  /** Copy an attachment with two clipboard flavours: Forsion gets `reference` markdown back, while
   *  other apps receive the native image/file payload when the desktop platform supports it. */
  copyAttachment?(pagePath: string, ref: string, reference: string): Promise<boolean>
  /** Open an EXACT vault-relative path with the OS default app(树/侧栏用:不做 URL 解码、不做 basename 兜底搜索). */
  openVaultFile(vaultRel: string): Promise<void>
  /** 把当前窗口按 @media print 样式打成 PDF(渲染端先挂好 #amx-print-root 克隆);
   *  弹保存对话框,成功返回保存路径并在文件管理器中显示,取消返回 null。 */
  exportPdf(defaultName: string): Promise<string | null>
  /** 多维表「导出 CSV」:弹保存对话框把 `csv` 文本写盘,成功返回保存路径并在文件管理器中显示,取消返回 null。
   *  **可选**:只有 Electron 桌面端有;web / 移动端的桥没有这一项,渲染层据此降级成浏览器下载或隐藏按钮
   *  (门控与降级口径在 blocks/database/csvExport.ts,已登记进 check:parity)。 */
  exportCsv?(defaultName: string, csv: string): Promise<string | null>
  /** Subscribe to external main.md changes. Returns an unsubscribe function. */
  onExternalChange(cb: (pagePath: string) => void): () => void
  /** Full-text search across the vault (main-process index). */
  search(query: string): Promise<SearchHit[]>
  /** All literal body candidates from the local vault index, without the search panel’s result cap. */
  noteReplaceCandidates?(query: string): Promise<string[]>
  /** Notes that link to `pagePath` via a [[wikilink]]. */
  backlinks(pagePath: string): Promise<BacklinkRef[]>
  /** 只被 `pagePath` 引用的附件(vault 相对路径),删除笔记时可一并清理;缺 = 该端不支持(云端/旧 preload)。 */
  exclusiveAssets?(pagePath: string): Promise<string[]>
  /** Force a full rebuild of the vault index. */
  reindex(): Promise<void>
  /** All tags in the vault with their note counts. */
  listTags(): Promise<TagCount[]>

  /** 全库正文里带 `@` 时间标记的行(只读投影;主进程索引已持有全文,随 watcher 增量)。 */
  listMarks?(): Promise<MdMark[]>
  /** 按内容定位改写标记行(`raw`+`occ` 见 mdMarks.findMarkLine);找不到 = false,**绝不模糊匹配**。
   *  成功后主进程更索引并广播 externalChange,打开着的编辑器由既有回灌机制接住。 */
  patchMark?(pagePath: string, raw: string, occ: number, next: string): Promise<boolean>
  /** Page paths that carry the given tag. */
  pagesByTag(tag: string): Promise<string[]>
  /** Delete a page and all its sidecar files. */
  deletePage(pagePath: string): Promise<void>
  /** Inspect, copy or move an entry and report committed paths. */
  transferEntry?(request: EntryTransfer): Promise<EntryReceipt>
  /** Move a page into another folder ('' = vault root); returns its new path. */
  movePage(pagePath: string, destFolder: string): Promise<string>
  /** Resolve a `![[ ]]` block embed target (by basename) to its content + owning note.
   *  sourcePath = 嵌入所在的笔记(评审 L-15):被嵌笔记按它就近解析(同目录 → .fd 子笔记 → 全库,同 `[[链接]]`),
   *  `![[#标题]]` 的空笔记名也指它。可选:旧宿主 / 旧调用方不传 = 全库第一篇(历史行为)。 */
  resolveEmbed(target: string, sourcePath?: string): Promise<EmbedResolved | null>
  /** Notes that embed the given block basename (for safe-delete warnings). */
  blockBacklinks(target: string): Promise<BacklinkRef[]>
  /** All sub-folders (incl. empty), vault-relative. */
  listFolders(): Promise<string[]>
  /** Create a folder under `parentFolder` ('' = root); returns its vault-relative path. */
  createFolder(parentFolder: string, name: string): Promise<string>
  /** Rename a folder in place; returns its new vault-relative path. */
  renameFolder(folderPath: string, newName: string): Promise<string>
  /** Delete a folder and everything inside it. */
  deleteFolder(folderPath: string): Promise<void>
  /** Move a folder (with its subtree) into another folder ('' = vault root); returns its new vault-relative path. */
  moveFolder(folderPath: string, destFolder: string): Promise<string>
  /** 回收站(可选:桌面实现;缺位的端删除保持不可逆,UI 自适应)。移入 .trash 并记录原位。 */
  trashEntry?(rel: string): Promise<void>
  /** 回收站条目(新→旧)。 */
  listTrash?(): Promise<TrashEntry[]>
  /** 恢复到原位(父目录补建,占位加 " (N)");返回恢复后的相对路径。 */
  restoreTrash?(name: string): Promise<string>
  /** 彻底删除单条。 */
  deleteTrashEntry?(name: string): Promise<void>
  /** 清空回收站。 */
  emptyTrash?(): Promise<void>
  /** 自动清理的设置;null = 当前库不自动清(云镜像),或存着的天数认不出。读不出就抛。缺位的端不显示这一项。 */
  getTrashPolicy?(): Promise<TrashPolicy | null>
  /** 改自动清理的天数(TRASH_DAY_CHOICES 之一,0 = 从不)。这台设备上的所有本机库共用。 */
  setTrashDays?(days: number): Promise<TrashPolicy | null>
  /** 页面版本历史(评审 C-20,可选:只有桌面主进程实现;缺位端 ⋯ 菜单不出「版本历史」,判据单源 amadeus/lib/hostCaps)。
   *  快照由主进程在笔记的比对交换写里用手里的旧文顺手留(同一篇按时间窗最多一份),存在库外,不往智库里写任何东西。
   *  列出 = 新 → 旧。 */
  listPageHistory?(pagePath: string): Promise<PageHistoryEntry[]>
  /** 读一份快照的原文;不在(已被淘汰)→ null。 */
  readPageHistory?(pagePath: string, id: string): Promise<string | null>
  /** 把笔记恢复成某份快照:base = 调用方读到的现文 `textFingerprint`。主进程在同篇写锁内比对 → 先给现文补一份快照
   *  (补不成就不恢复)→ 原子写回;语义同带 base 的 writeTextFile(对不上 / 文件不在 = 不写,回 ok:false)。 */
  restorePageHistory?(pagePath: string, id: string, base: string): Promise<TextWriteResult>
  /** 页面 emoji 图标表(fm icon: 键;可选:桌面索引提供,其余端优雅缺位)。 */
  pageIcons?(): Promise<Record<string, string>>
  /** fm `aliases:` 表(path → 别名;只含设置了的)。`[[` 补全用(L-13);可选:缺位端补全不含别名。 */
  pageAliases?(): Promise<Record<string, string[]>>
  /** 全库指向还没建的笔记的双链名(`[[` 补全把它们列成「未创建」候选,Obsidian 同款);可选:缺位端补全不含它们。 */
  unresolvedLinks?(): Promise<import('./linkIndex').UnresolvedLink[]>
  /** 提到 pagePath 的标题 / 别名、却没加 [[ ]] 的笔记(L-16);可选:缺位端反链面板不出这一区。 */
  unlinkedMentions?(pagePath: string): Promise<UnlinkedMention[]>
  /** 把一处未链接提及改写成 `[[inner]]`(按 raw+occ 定位行、再核 col/match,对不上 = false 不写;同 patchMark 的
   *  行级写盘 + externalChange 广播)。可选:缺位端不出「链接」按钮。 */
  linkMention?(pagePath: string, hit: { raw: string; occ: number; col: number; match: string }, inner: string): Promise<boolean>
  /** 抓取链接 og 元数据(书签卡;可选:桌面主进程实现,缺位端卡片降级纯链接)。 */
  fetchLinkMeta?(url: string): Promise<LinkMeta | null>
  /** 封面图搜索(Openverse 免 key;可选:桌面主进程实现,缺位端只留 URL/上传两来源)。 */
  searchImages?(query: string): Promise<Array<{ thumb: string; full: string; author?: string }>>
  /** A replay gap means cached file contents may also have changed while disconnected. */
  onStructureChange(cb: (reason?: 'replay-gap') => void): () => void
  /** 把本窗的路径广播转给其它窗口(可选:只有多窗口的桌面宿主有)。 */
  broadcastPathGone?(event: PathGoneEvent): void
  /** 订阅其它窗口转来的路径广播。 */
  onPathGone?(cb: (event: PathGoneEvent) => void): () => void
  /** Subscribe to external `.db` content changes (e.g. the agent editing calendars on disk). Returns unsubscribe. */
  onDbExternalChange(cb: (dbPath: string) => void): () => void
  /** 订阅**非 .md / .db** 文件的外部内容改动(vault 相对路径)。`ctx.app.watchFile` 的底座 ——
   *  插件把片段库写成 `.js` 放在库里,外部编辑器改完要能热重载。可选:非桌面宿主缺位。 */
  onFileExternalChange?(cb: (filePath: string) => void): () => void
  /** 读某插件的私有 JSON blob(不存在 → null)。可选:非桌面宿主缺位,ctx.loadData 降级 null。 */
  readPluginData?(pluginId: string): Promise<string | null>
  /** 只读快照(插件拓展读原插件那份,2026-12-05):不存在 → null,读错误照实抛;和 readPluginData 不同,读到坏文件不记账
   *  (那份记账会让原插件下一次 saveData 先另存原件、另存不成就拒写)。可选:只有本机桌面。 */
  peekPluginData?(pluginId: string, addonId?: string): Promise<string | null>
  /** 原子写某插件的私有 JSON blob。可选:非桌面宿主缺位,ctx.saveData 静默 no-op。
   *  opts.backup:写之前先把现有那份另存成 <id>.json.replaced-<时间>(拷不出来就不写、抛出去);
   *  同步拉云端那份盖「读失败后按默认值存下的」本机数据时用。 */
  writePluginData?(pluginId: string, text: string, opts?: { backup?: boolean }): Promise<void>
  /** 插件数据文件夹(ctx.storage,2026-11-26)。可选:桌面主进程 / 手机宿主实现,网页 / 分享页缺位 → ctx.storage 不挂。
   *  请求与返回形状见 pluginStorage.ts 的 PluginStorageRequest。 */
  pluginStorage?(req: PluginStorageRequest): Promise<unknown>
  /** ctx.storage.url 的地址(同步);相对插件数据根的路径(库那一层已带 vaults/<key>/ 前缀)。缺位 → url() 回 null。 */
  pluginStorageUrl?(pluginId: string, rootRel: string): string | null
  /** Discover user plugins under the vault's .amadeus/plugins/ folder. */
  listPlugins(): Promise<ExternalPluginSource[]>
  inspectLocalPlugins?(): Promise<ExternalPluginSource[]>
  pluginFileExtensions?(): Promise<string[]>
  onPluginFileExtensionsChanged?(cb: (extensions: string[]) => void): () => void
  /** Open the plugins folder in the OS file manager (creating it if needed). dir = one plugin's directory name:
   *  select that folder instead (ignored unless it is a plain child directory of the plugins folder). */
  openPluginsFolder(dir?: string): Promise<void>
  /** Write a runnable sample plugin into the plugins folder. */
  scaffoldSamplePlugin(): Promise<void>
  /** 卸载 ~/.forsion/plugins 下的一个 Forsion 插件(按 manifest id 定位目录),挪进回收站(30 天可恢复;可选:桌面实现)。
   *  keepSettings:插件设置原地留着;vaultFolder:库里的工作文件夹(相对库根)一起进回收站;prefs:渲染层摘下的 localStorage 偏好,
   *  恢复时原样交回。旧调用只传 id = 文件 + 设置进回收站。
   *  withSuperseded:目标是商店安装时,被它取代的旧普通目录(主进程自己判定,渲染层不递目录名)一起进同一条回收站条目,
   *  否则卸掉商店版后旧副本立刻重新运行。旧副本的设置跟着 keepSettings 走。
   *  dir:同一个 id 有多份目录时指名卸哪一份(清理旧副本按界面显示的那份);生效 id 对不上就是没找到。 */
  uninstallPlugin?(id: string, opts?: { keepSettings?: boolean; vaultFolder?: string; prefs?: Record<string, string>; engineTrash?: string[]; withSuperseded?: boolean; dir?: string }): Promise<{ trashId?: string; dirName?: string; superseded?: string[]; secretsLeft?: boolean } | void>
  /** 恢复主进程写的回收站条目(Forsion 插件);extra.prefs 由渲染层写回 localStorage。 */
  trashRestore?(id: string): Promise<{ kind: string; ref: string; extra?: Record<string, unknown> }>
  /** 该 Agent 是不是**这个插件的捆绑包播种的**(引擎新播种时写 agents/<slug>/.bundle-origin = bundle 目录名)。
   *  ctx.tangu.startChat 的 send:true 只认它;可选:只有本机桌面实现,缺席(web / 移动 / Unit / 台架)= 一律降级为预填。 */
  bundleAgentOwned?(pluginId: string, slug: string): Promise<boolean>
  /** ctx.net 的底座(2026-11-16+):主进程按 pluginId 读**磁盘上**那份 manifest 的 `network` 白名单,只代请求声明过的 https 域名。
   *  失败不抛,回 `{ ok:false, code }`(invoke 抛出的错误会被包一层,码就丢了)。可选:只有本机桌面实现,缺席 = 插件拿不到 ctx.net。 */
  pluginNetRequest?(pluginId: string, url: string, init?: PluginNetRequestInit): Promise<PluginNetIpcResult>
  /** ctx.net.download 的底座:id 由调用方生成(本窗口内不重复),取消时凭它。结果回来时,没下成的已经清理干净。
   *  可选:只有本机桌面实现,缺席 = 插件拿不到 ctx.net.download。 */
  pluginNetDownload?(id: string, pluginId: string, url: string, path: string, init: { maxBytes?: number }, onProgress?: (p: PluginNetDownloadProgress) => void): Promise<PluginNetDownloadIpcResult>
  /** 停掉一个下载;下载那次调用随后按失败返回。vaultSwitch = 因为要换智库(不是插件自己取消的)。 */
  pluginNetDownloadCancel?(id: string, vaultSwitch?: boolean): Promise<void>
  /** ctx.secrets 的底座(2026-11-24+):系统钥匙串加密存小段机密,按插件 id 分开、不同步。失败不抛,回 `{ ok:false, code }`。
   *  可选:只有本机桌面实现,缺席 = 插件拿不到 ctx.secrets。 */
  pluginSecrets?(op: 'get' | 'set' | 'delete' | 'has' | 'keys', pluginId: string, key?: string, value?: string): Promise<PluginSecretsIpcResult>
  /** Reveal a vault-relative file/folder in the OS file manager (Finder/Explorer), selecting it. */
  revealInFileManager(targetPath: string): Promise<void>
  /** 宿主做不了的 OS 动作(评审 G2-13):对应键**不渲染**(留一个点了没反应的按钮比没有更糟,见 platform-parity)。
   *  可选、向后兼容:缺省 / 缺某键 = 能做(桌面主进程桥全能做,不必声明)。判据单源在渲染层 amadeus/lib/hostCaps.ts。 */
  hostCaps?: AmadeusHostCaps
  /** 解析 `![[xxx.db]]` 目标(basename 或页相对路径,与附件同一解析语义)并读取数据库。 */
  readDatabase(pagePath: string, ref: string): Promise<DbReadResult>
  /** 按 `db:read` 返回的确切库内相对路径写回，不比对版本，可能覆盖并发改动。
   *  桌面和手机本机库校验数据并读取原文件，校验或读取失败时拒写。文件确实不存在时可新建。 */
  writeDatabase(dbPath: string, data: DbFile): Promise<void>
  /** 比对交换写。版本冲突时不写，返回 ok:false。桌面和手机本机库返回当前版本，云端库返回传入的 baseVersion。
   *  普通写入被拒后必须重读，再用重读取得的票据重放待写改动。
   *  拒写时 version 为空表示没有可用的版本号（如锁内读取失败或未取得锁），不能据此认定文件缺失。
   *  桌面和手机本机库的普通写入有两种例外。文件确认缺失时即使票据非空也可新建，零字节文件可直接写入。
   *  手机本机库在 renameDbFile 改名后拒绝用非空票据重建仍缺失的旧路径，也拒绝带 table 的绑定写入。
   *  绑定写入须先确认宿主提供 findDatabaseByTableId，并检查返回的 table。旧宿主缺少比对写口时渲染端使用 writeDatabase。 */
  writeDatabaseCas?(dbPath: string, data: DbFile, baseVersion: string, opts?: DbWriteCasOptions): Promise<DbWriteCasResult>
  /** Desktop only: which .db now carries this DbFile.tableId (after a rename or move). Its presence also says this bridge
   *  honours `opts.table` on writeDatabaseCas; bridges that forward only three arguments must not define it. */
  findDatabaseByTableId?(tableId: string, hintPath?: string): Promise<DbFindResult>
  /** Excalidraw 画板(`.excalidraw.md` / 裸 `.excalidraw`)读原文;ref 与附件同一 basename 语义。 */
  readDrawing(pagePath: string, ref: string): Promise<DrawingReadResult>
  /** 按 `drawing:read` 返回的确切 vault 相对路径原子写回(记自写账本,watcher 不把自己的写当外部改动)。 */
  writeDrawing(drawingPath: string, source: string, base?: string): Promise<void | TextWriteResult>
  /** 读取 vault 内确切相对路径的 UTF-8 文本(供插件文件类型);越界/不存在返回 null。 */
  readTextFile(path: string, options?: CloudReadOptions & {
    /** Web editor only. Other readers such as templates must not change the last page. */
    rememberOpened?(): boolean
  }): Promise<string | null>
  /** Authorized cloud preview snapshots, in groups of up to 24 paths. */
  readNoteReplaceSources?(paths: string[]): Promise<Array<{ path: string; source: string; fileId: string }>>
  readNoteReplaceSource?(path: string): Promise<{ source: string; fileId?: string } | null>
  /** 原子写回 vault 内确切相对路径的 UTF-8 文本(供插件文件类型;记自写账本,同 writeDrawing)。
   *  `create: true` = 新建意图(素文件出生等):云桥据此绕过「本会话见过、现 404 = 别处删了」的重建禁令;
   *  桌面/移动端本地写盘无此区分,忽略。
   *  `base` = 比对交换写(G1-01,同 dbWriteCas 的思路):调用方认为盘上现在的内容的 `textFingerprint`。
   *  支持的宿主(桌面主进程 / 经它的 Unit RPC / web 与移动端的云桥)比对不上就**不写**,回 `{ ok:false, current }`
   *  交调用方回灌或另存冲突副本;文件不在 = 无冲突照写(云桥例外:本会话见过、现已被别处删掉 → 照旧另存 recovered 副本)。
   *  不支持的宿主(分享页)忽略它、照旧无条件写,返回 void —— 调用方一律把 void 当「写成了」。
   *  移动端本地库自 G2-04 复核起支持(按路径串行锁内 读 → 比对 → 写)。
   *  不传 `base` 时所有宿主行为与从前逐字一致。 */
  /** create:true = **仅新建**(原子;优先于 base):已存在 → 不写,{ ok:false, current:<现文> };现文取不到 → current:null
   *  (调用方按「没建成」处理,绝不当成已存在)。建成 → ok:true。桌面 / Unit 主进程 `wx`,移动桥锁内判存在,云桥 seq 0 的 PUT。 */
  migrateWorkFolder?(request: WorkFolderMigration): Promise<WorkFolderMigrationResult>
  memberCalendar?: {
    read(): Promise<{ status: 'empty' } | { status: 'ok'; data: DbFile; version: string }>
    write(data: DbFile, version: string): Promise<{ ok: true; version: string } | { ok: false }>
  }
  /** Member Web only. The host binds this handle to the current package activation. */
  memberPluginFiles?(plugin: string, onRecovery?: (completed: boolean) => void): {
    read(path: string): Promise<string | null>
    write(path: string, text: string, create: boolean): Promise<boolean>
  } | undefined
  scopedTextWrites?: true
  writeTextFile(path: string, text: string, opts?: TextWriteOptions): Promise<void | TextWriteResult>
  /** 「笔记视图」:列出 folder 直属子级笔记的 path/title/frontmatter(行的实时数据源)。 */
  listPageProps(folder: string): Promise<PageProps[]>
  /** 外科式写笔记 frontmatter(值 = undefined 删该键):保留 amadeus_* 与正文,原子写。 */
  setPageFrontmatter(pagePath: string, patch: Record<string, unknown>, strict?: boolean): Promise<void>
  /** 同目录纯重命名笔记文件(不加载/不落 v3,外来 .md 不被收编);返回新 vault 相对路径。 */
  renamePageFile(oldPath: string, newBaseName: string, rememberOpened?: boolean): Promise<string>
  /** Rename a non-note, non-database file in place, preserving its extension. */
  renameAttachmentFile?(oldPath: string, newName: string): Promise<{ newPath: string; rewriteError?: string }>
  /** 同目录重命名 .db 文件:同步回写内部 name(=新 basename)并重写全 vault 的 [[/![[ 引用。
   *  rewrittenPages = 被改写的笔记(主进程已逐页发 externalChange,渲染端对 activePage 仍须显式 reconcile)。 */
  renameDbFile(oldPath: string, newBaseName: string): Promise<{ newPath: string; rewrittenPages: string[] }>
}

declare global {
  interface Window {
    amadeus: AmadeusApi
    /** Desktop preload's local-vault bridge; window.amadeus forwards to it (frontend amadeus/bridgeShell.ts). */
    amadeusLocal?: AmadeusApi
  }
}

export interface EntryTransfer {
  root: string
  source: string
  mode: 'inspect' | 'copy' | 'cut'
  dest?: string
  stamp?: string
  skip?: boolean
}
export interface EntryReceipt {
  stamp: string
  folder: boolean
  children: boolean
  paths: Array<[string, string]>
  warning?: string
}
