// Public contract for Amadeus plugins. A plugin's setup(ctx) registers contributions
// (slash items, commands, accent themes, sidebar panels, status-bar items) and may return
// a disposer. The host enables built-in plugins on startup; enable/disable is persisted.
// This is the seam that lets the markdown block, themes, slash menu, command palette,
// sidebar, and status bar all be extended uniformly.

import type { SyncSnapshot } from '../../services/syncSetup'
import type { InboxChannel } from '../../services/inboxChannel'
import type { ComponentType } from 'react'
import type { PropertyTypeDef } from '../blocks/database/propertyTypes'
import type { PluginExtensionFields, PluginOnboardingSpec } from '@amadeus-shared/ipc'
import type { ExtendViewController } from '@lcl/engine/extendView'
import type { CommandInvoke } from '@lcl/engine/types'
import type { FloatingTocOptions } from '@lcl/engine/FloatingToc'
import type { AddonBase, AddonBases } from './addons/types'

/** A custom multi-dimensional-table (Database) property/column type a plugin can register.
 *  Provides render+edit + a primitive baseType for storage; see blocks/database/propertyTypes. */
export type PropertyTypeContribution = PropertyTypeDef

/** A slash-menu entry a plugin can contribute. */
export interface SlashContribution {
  id: string
  /** 菜单里的名字。**传函数则每次渲染求值**(`() => t('…')`):切语言即时跟上 —— 字符串在注册那一刻就定格了
   *  (宿主首次启动时按 IP 校正语言,就发生在插件 setup 之后)。老插件传字符串照旧可用。 */
  label: string | (() => string)
  hint?: string
  /**
   * 图标。**首选写宿主图标词表里的名字**(`'template'` / `'callout-warning'` / `'pin'` …,
   * 全表见 components/icons 的 PLUGIN_ICONS 与 docs/Function/生态内容制作指南.md)——
   * 宿主会画出和内置项完全同一套 SVG,你的插件项在 slash 菜单里不再是一枚孤零零的 emoji。
   * emoji / `✎` 这类**不是词表键形状**的字符串按字面当字形画,老插件因此零改动照跑,但视觉不统一。
   * 写了个本宿主还不认识的**键名**(形如 `[a-z0-9-]`)则退到该处的兜底图标 —— 不会把键名当文案画出来。
   */
  icon?: string
  /** Section label; defaults to "插件". Same as `label`: pass a function to follow the UI language. */
  group?: string | (() => string)
  /** Static markdown scaffold inserted on pick. Omit when using `run`. */
  scaffold?: string
  /**
   * Dynamic pick handler — for entries that must *create something* before inserting, the way the
   * built-in 数据库 / 画板 entries make a new file and then embed it. Do the work, return the markdown
   * to insert (e.g. `![[<folder>/x.mindmap.md]]`); return '' to insert nothing.
   *
   * `folder` is the note's own attachment folder — the same place the built-in entries put their
   * files — so plugin-created files land beside the note instead of the vault root. Prefer embedding
   * by the vault-relative path returned here rather than a bare basename: it resolves regardless of
   * where the note lives. The host awaits this and toasts on failure, so rejections are never silent.
   */
  run?(cx: { pagePath: string; folder: string }): string | Promise<string>
  /** Extra search keywords (zh/en). */
  keywords?: string
}

/** A command surfaced in the command palette (Cmd/Ctrl+K).
 *
 * Navigation only (open a view, switch a panel). Real *actions* — parameterized, headless-able work
 * like "analyze this link" — must NOT be registered as commands: `run(): void` has no parameter slot,
 * and the command table lives in the renderer where the chat agent and automation cannot reach it.
 * Ship such capabilities as engine-side bundle assets instead (`agents/<slug>/` + `skills/`) — the
 * agent invokes them via `delegate(agentSlug)`, automation via the `agent_run` action.
 * (2026-08-24 引擎原生路拍板; pattern: the bluebird workbench UI stays renderer-side while its
 * analysis pipeline is the bundled `bluebird` agent.) */
export interface CommandContribution {
  id: string
  /** A function is re-read at render time, so the title follows the interface language
   *  (`() => ctx.getLocale?.() === 'en' ? 'Do X' : '做 X'`). Hosts before 2026-10-02 only accept a string. */
  title: string | (() => string)
  run(args?: Record<string, unknown>): void | Promise<void>
  keywords?: string
  /**
   * Default key binding (2026-11-16+; older hosts ignore it). Modifiers and one key joined with `+`, where `Mod` is
   * ⌘ on macOS and Ctrl elsewhere — e.g. `'Mod+Shift+Y'`, `'Mod+Alt+K'`, `'Mod+Shift+ArrowUp'`. It must include `Mod`
   * (a bare or Alt-only key would fire while the user types). With `Shift`, use a letter, `[`, `]` or a named key
   * (ArrowUp, F5, Enter …): Shift + digit / punctuation produces another character and never matches; `Space` is not
   * supported. Anything else is ignored with a console warning. Many keys are already taken (Settings → Shortcuts
   * lists them), so expect a common choice to stay inactive.
   *
   * It is only a suggestion. A binding the user sets for this command always wins. The default takes effect only
   * while nothing else uses the key — a built-in command, a system or note-editor shortcut, the user's binding for
   * any other command, or another plugin's default for the same key (then neither plugin gets it). A conflicting
   * default stays inactive: Settings → Shortcuts lists the command as unbound with a note naming the conflict, and
   * the default switches on by itself once the key is free. The user can always bind a key there manually.
   */
  hotkey?: string
  /**
   * Toggle state, for on/off commands only. When declared, a copy of this command pinned to the
   * Ribbon command zone renders as a toggle (`aria-pressed` + highlighted while on). Evaluated at
   * render time — keep it cheap and side-effect free; the Ribbon re-reads it after a click and on
   * hover. Leave it out for anything that is not a switch (screen readers would announce "not pressed").
   */
  checked?: () => boolean
  /**
   * Agent opt-in. Declaring it puts this command in the model's `list_ui_commands` catalog and
   * lets `run_ui_command` dispatch it; without it the command stays human-only.
   *
   * `description` MUST be English (the model reads it) and MUST be written here rather than
   * reusing `title`, which is rendered in the user's current interface language.
   *
   * Prefer `invoke.run(args)` with an explicit value over a toggle: the agent cannot see current
   * UI state, and the dispatch event is replayed on reconnect, so a toggle can fire twice.
   *
   * Nothing dangerous may opt in — deleting or overwriting user data, credentials and security
   * settings, outbound send/publish/purchase, install/upgrade/restart/quit, or irreversible bulk
   * operations. On web and mobile there is no approval gate at all, so this allowlist IS the
   * safety boundary.
   */
  invoke?: CommandInvoke
}

/** An accent theme a plugin can contribute (CSS is injected into a <style> when enabled). */
/** A font a plugin ships with itself. Appears in 设置 → 外观 → 字体 alongside the built-in
 *  presets, under a separate "from plugins" group.
 *
 *  `stack` is what actually lands in `font-family`, so give a **full stack**, not one family —
 *  a bare Latin family leaves every CJK glyph falling back to whatever the machine has, which is
 *  exactly what the built-in presets exist to avoid. End it with a CJK face you ship (or the
 *  host's `'Noto Sans SC'`) plus a generic keyword.
 *
 *  `files` are loaded via the FontFace API. Point them at assets inside your own plugin folder;
 *  remote URLs are rejected (the app runs under `default-src 'self'` and must work offline). */
export interface FontContribution {
  /** Stable slug, unique within your plugin. Host namespaces it as `plugin:<pluginId>:<id>`. */
  id: string
  /** Shown in the dropdown. */
  label: string
  /** Which of the three slots (界面/正文/等宽) may use it. Defaults to sans slots. */
  slots?: Array<'ui' | 'body' | 'mono'>
  /** Full `font-family` stack. */
  stack: string
  files?: Array<{ url: string; weight?: string; style?: string }>
}

export interface ThemeContribution {
  id: string
  label: string
  swatch: string
  /** CSS defining [data-theme='<id>'][data-mode='light'|'dark'] variable blocks. */
  css: string
}

/** App actions exposed to plugins (no direct store access). */
/**
 * ⚠️ 库依赖契约(2026-09-02 立规,起因:服务器总览误依赖笔记库,用户实报「太奇怪了」):
 * 下面**凡走库内路径**的方法都要求一个**已打开**的笔记库 —— `readFile / writeFile / watchFile /
 * openFile / loadPage / createPage / listPages / listFiles / searchVault / reveal / trash / createFolder / stat / renamePath /
 * movePath / workFolder(的落点)`。
 * 没有活动库时:写类方法 reject、只读查询给空数组、`vaultRoot()` 给 null(**用它探测**)。在线的根身份是云端 URI，路径仍是库相对路径。
 * 而且库是**惰性恢复**的:用户这一程没进过 Amadeus 之前 `vaultRoot()` 就是 null,哪怕他有库。插件视图挂载时宿主会
 * 唤醒它(2026-10-02 起),但恢复是异步的:视图刚挂上那一下仍可能是 null,读库前先等 `vaultRoot()` 有值。
 * 结论:与笔记无关的插件功能(仪表盘/远程系统面板/工具面)**不得**建立在这些方法上 ——
 * 用不依赖库的面(`ctx.dashboard.mount` / `ctx.loadData` / `ctx.saveData` / `ctx.storage` / 自己的视图 DOM)。
 * 插件自己的文件(草稿、缓存、索引、渲染图、快照)一律进 `ctx.storage`(库外),库里只放替用户存的笔记(2026-11-26)。
 * 新增方法时把「需库 / 无需库」写进它的注释,别让下一个人再踩。
 */
/** showResetCardCeremony 的额度快照(服务端 /token-quota/my 字段;-1 = 不限)。 */
export interface ResetCardQuota {
  dailyLimit?: number
  dailyRemaining?: number
  weeklyLimit?: number
  weeklyRemaining?: number
}

/** One library file event (see `PluginAppApi.onVaultEvent`). */
export type PluginVaultEvent =
  | { kind: 'create' | 'delete' | 'modify'; path: string }
  | { kind: 'rename'; path: string; from: string; folder?: boolean }
  | { kind: 'vault' }

/** ctx.app.platformAccounts 的账号状态。`invalid` 只出现在 pasteCookie:粘贴的内容里没有登录项。 */
export interface PlatformAccountStatus {
  platform: string
  state: 'connected' | 'expired' | 'none' | 'invalid'
  /** Account display name, when the platform tells us. */
  name?: string
  /** When the sign-in cookie expires (ms epoch), when known. */
  expiresAt?: number
}

/** Sign-ins kept in the host's built-in browser, for content that needs an account (2.13.8+, desktop only). */
export interface PlatformAccountsApi {
  /** Platforms this host supports. Today: `['bilibili']`. */
  platforms(): string[]
  status(platform: string): Promise<PlatformAccountStatus>
  /** Already signed in → returns at once. Otherwise opens the platform's own sign-in page (QR code) in a
   *  host window and resolves when it closes. Calling it from your plugin counts as the user allowing
   *  your plugin to use that sign-in. Call it only from a user click. */
  connect(platform: string): Promise<PlatformAccountStatus>
  /** Advanced fallback: the user pastes a `Cookie` header. Stored in the built-in browser, nowhere else. */
  pasteCookie(platform: string, text: string): Promise<PlatformAccountStatus>
  /** Signs the platform out of the built-in browser and withdraws every plugin's permission for it. */
  disconnect(platform: string): Promise<PlatformAccountStatus>
  /** The `Cookie` header value, or null (not signed in, or the user declined). If your plugin was not
   *  allowed yet, the host asks the user first. Never write it to the vault, logs or a prompt: pass it to
   *  a script through `secret_env` on `POST /agent/runs`, which only that run's run_bash can read. */
  cookie(platform: string): Promise<string | null>
}

/** `ctx.app.vaults()` 的一行(2026-11-27+)。root = 绝对路径;name = 文件夹名;current = 当前打开的库;cloud = 云端镜像库。
 *  EN: One row of `ctx.app.vaults()`: absolute `root`, folder `name`, `current` = the open vault, `cloud` = the cloud mirror. */
export interface PluginVaultInfo {
  root: string
  name: string
  current: boolean
  cloud: boolean
}

export interface PluginAppApi extends BlockSurfaceApi {
  /** Kind of vault actually mounted in this window. Older hosts omit this field; treat them as local. */
  readonly vaultKind?: 'local' | 'online'
  /** Vault-relative path of the note the active panel is showing (both carriers), or null. */
  getActivePage(): string | null
  /** The active note's whole body as markdown — same value (and same staleness) as `getPage().text`. */
  getActivePageText(): string
  /** Load a note into the active editor. Only `.md` notes enter the note pipeline: any other path
   *  (a PDF, an image, a `.excalidraw.md` whiteboard) is refused with a console warning — loading one
   *  would let the next save rewrite it as markdown. Use `openFile` to open such files. */
  loadPage(path: string): void
  createPage(): void
  toggleMode(): void
  setTheme(theme: string): void
  openSearch(): void
  /** 2026-09-28+:打开设置到某一页或某个子页,口径同宿主深链(如 'model/m-providers'、'forsion/fx:forsion-extend:quota')。
   *  旧宿主 / 没有设置页的宿主没有:`ctx.app.openSettings?.(…)`。 */
  openSettings?(target: string): void
  /** Open this plugin's settings using its active installation id, including marketplace installations. */
  openPluginSettings?(): void
  /** 2026-09-29+:用完一张额度重置卡后弹宿主那张用卡动画(与左下角账号菜单同一张)。只对首方内置包(locked)生效,
   *  别的插件调了是 no-op —— 这张卡说的是「你的额度已恢复」,不能让任意插件拿假数字弹。字段 = 服务端 /token-quota/my 原样。
   *  旧宿主没有:`ctx.app.showResetCardCeremony?.(…)`,没有就自己画结果。
   *  cardType(2026-12 分档重置卡起,可选):服务端用卡回执里的卡型(reset_card / reset_card_plus|pro|max|ultra),动画据此写明用掉的是哪张。 */
  showResetCardCeremony?(result: { before: ResetCardQuota; after: ResetCardQuota; remainingCards?: number; cardType?: string }): void
  /** 2026-12+:插件这边用了卡 / 改了额度后告诉宿主「额度变了」,宿主重读一次 /token-quota/my,头像菜单和聊天里的额度提醒跟着更新。
   *  不带参数:插件不能直接写宿主的额度状态。只对首方内置包(locked)生效。旧宿主没有:`ctx.app.accountQuotaChanged?.()`。 */
  accountQuotaChanged?(): void
  openSwitcher(): void
  /** Show a transient toast. */
  notify(message: string): void
  /** Read a vault file's UTF-8 text by its exact vault-relative path; null if missing/out-of-vault.
   *  For plugin file types (registerFileType) to load their file.
   *  ⚠️需要活动库。**没有活动库时静默返回 `null`,不抛异常** —— 与「文件不存在」同形,
   *  try/catch 照不到;别拿它当可用性探针(用 `vaultRoot()`)。 */
  readFile(path: string): Promise<string | null>
  /** Browser-safe vault asset URL. Requires an active vault. */
  assetUrl?(path: string): string
  /** Absolute output path for a vault sharing the host engine filesystem. Returns null for online vaults. */
  hostPath?(path: string): string | null
  /** Atomically write a vault file's UTF-8 text by its exact vault-relative path (self-write ledger →
   *  the app's own saves don't bounce back as external changes). Creates the file if absent.
   *  ⚠️需要活动库。没有活动库时**reject**(主进程 `vaultManager` 抛 `Error('No vault is open')`)——
   *  与只读侧的静默 null 不同形,启动期的写一律 try/catch。 */
  writeFile(path: string, text: string): Promise<void>
  /** Local hosts supporting scopedTextWrites: reject a stale vault at the filesystem lock.
   *  create:true never overwrites an existing file (returns false). Older hosts lack this method. */
  /** One-time local upgrade: original folder is retained as backup; never overwrites
   * copied files, rejects index conflicts, and resumes an interrupted copy. */
  migrateWorkFolder?(request: import('@amadeus-shared/ipc').WorkFolderMigration): Promise<import('@amadeus-shared/ipc').WorkFolderMigrationResult>
  writeFileScoped?(path: string, text: string, expectedRoot: string, options?: { create?: boolean }): Promise<boolean>
  /** 二进制版 writeFile(2026-09-19+):把字节原子写进库内路径(自动建父目录,已存在即覆盖)。
   *  用途:导入用户从磁盘选来的模型 / 图片 / 音频(`<input type=file>` 的 `File.arrayBuffer()`),
   *  或把插件自己渲染的截图落盘给 Agent 看。
   *  ⚠️需要活动库。没有活动库时**reject**('No vault is open'),同 writeFile。
   *  ⚠️**不走自写账本**:同一路径上的 `watchFile` 会把这次写当成外部改动回调一次 —— watch 着自己写的文件时,
   *  回调里先比一下内容再决定要不要重载(否则每次保存都把自己刷一遍)。
   *  旧宿主 / 桥缺席:方法整个不存在 → `ctx.app.writeBytes?.(…)`。 */
  writeBytes?(path: string, bytes: Uint8Array | ArrayBuffer): Promise<void>
  /** 读库内文件的原始字节(2026-09-19+)。不存在 / 越界 / 没有活动库 → null(不抛,同 readFile 口径)。
   *  旧宿主没有:`ctx.app.readBytes?.(…)`。 */
  readBytes?(path: string): Promise<Uint8Array | null>
  /** Write back an original document only if it is still the version you read (2026-12-19+, desktop local vault).
   *  `expected` = the `version` from `readVersioned` (sha256 hex), or `null` when you are creating a file that must not exist.
   *  Pass `docId` from `readVersioned` too: then the same bytes in another vault, or a copy put in its place, are refused.
   *  Inside the same per-path lock cloud sync takes, the host re-reads the file, compares, keeps a backup of the bytes being
   *  replaced (see `listVersions`), checks again, writes atomically, keeps the file's permissions and reads back.
   *  `ok: false` means nothing was written, except `verify-failed` (`written: true`):
   *   - `version-mismatch`: someone changed it since you read (`current` = its version now, null = it's gone). Re-read and
   *     re-apply, or ask the user; never retry the same bytes blindly.
   *   - `not-same-document`: same bytes, different document.
   *   - `open-elsewhere`: Word / Excel / PowerPoint / LibreOffice has it open (`lockFile`). Keep a draft or save a copy.
   *   - `vault-changed`: another vault is open now.
   *   - `verify-failed`: your bytes were written, but right after the write the file already read differently (another
   *     writer got in); `current` = what is there now. The host does not put the old bytes back; they are in `listVersions`.
   *  Rejects (nothing written) when the plugin is disabled, there is no vault, the vault is an online vault, the path is a
   *  symbolic link, the file or its folder can't be read, or the backup couldn't be stored. A rejection after the write (the
   *  read-back itself failed) is possible but rare; re-read with `readVersioned` before deciding anything.
   *  Absent on hosts that can't guarantee this (web, mobile, Unit remote, older desktop): `if (!ctx.app.commitBytes) …read-only`.
   *  Don't fall back to `writeBytes` for originals; once a document has an id, `writeBytes` / `writeFile` on it are refused.
   *  `watchFile` fires at least once for your own commit, possibly before this resolves; compare `version` to skip the reload. */
  commitBytes?(path: string, bytes: Uint8Array | ArrayBuffer, options: import('@amadeus-shared/ipc').DocCommitOptions): Promise<import('@amadeus-shared/ipc').DocCommitResult>
  /** Bytes plus `version` (sha256 hex) and `docId` for `commitBytes` (2026-12-19+, desktop). Unlike `readBytes`, a missing file
   *  and an unreadable one are different answers (`reason: 'missing' | 'unreadable' | 'no-vault'`; `'unsupported'` on an online
   *  vault); treat unreadable as read-only, never as empty. */
  readVersioned?(path: string): Promise<import('@amadeus-shared/ipc').DocReadResult>
  /** A stable id for the document at `path` (2026-12-19+, desktop): follows renames and moves made in Forsion, and external
   *  renames when the content is unchanged; copies get their own id; a different file later created under the same name does
   *  not inherit it (except within 3 seconds of the delete, which is how some programs save). Key proposals / review state by
   *  this, not by the path. Issued on first ask; null = no such file. Local to this device (not synced). Rejects on an online
   *  vault. */
  documentId?(path: string): Promise<string | null>
  /** Backups the host kept before each `commitBytes` overwrite, newest first (2026-12-19+, desktop). Up to 20 per document,
   *  kept by document id (they follow renames). `path` is where the document was when the backup was taken, not where to
   *  restore. Restore = `readVersion` then `commitBytes` with the current version. */
  listVersions?(path: string): Promise<import('@amadeus-shared/ipc').DocVersionEntry[]>
  readVersion?(path: string, versionId: string): Promise<Uint8Array | null>
  /** 按版本修改一张多维表（2026-09-02+）。桌面、手机本机库和云端库都支持。
   *  纯函数 `fn` 接收宿主校验过的 DbFile 副本，返回新对象即写，返回 `null` 跳过写入。
   *  冲突后最多重试三次，每次重读再调用 `fn`，连首次最多调用四次。损坏的文件不传给 `fn`，返回 `{ ok:false, corrupt:true }`。
   *  修改库内表时，没有活动库、缺少 CAS 写口或版本票据、切库或切换在线账号都会返回 `{ ok:false, error }`。
   *  首次读到的 `tableId` 在重读时改变或消失也返回 `ok:false`。首次读取没有标识的旧表仍按路径重试。
   *  库内表写入抛错时返回 `{ ok:false, error }`，写入结果未知，不自动重试。用 `writeFile` 覆盖可能丢掉并发新增的行。
   *  要包含界面尚未保存的编辑，声明 `databases` 后对已载入且可写的经典表用 `ctx.databases.mutate`。
   *  兼容缺少此方法的旧宿主时用 `ctx.app.mutateDb?.(…)`。 */
  mutateDb?(path: string, fn: (db: import('../../../../shared/amadeus/db/schema').DbFile) => import('../../../../shared/amadeus/db/schema').DbFile | null): Promise<{ ok: boolean; conflict?: boolean; corrupt?: boolean; error?: string }>
  /** 订阅某个 vault 文件的**外部**内容改动(2026-08-15+),返回退订。用途:插件把配置/片段库写成
   *  库里的一个文件,用户拿别的编辑器改完要能热重载。
   *  ⚠️只报「内容变了」这一类事件 —— 新建/删除/改名不报(那是文件树的事);例外:.docx / .xlsx / .pptx 出现或消失在这个路径上也报
   *  (有的平台把「改名替换」式存盘报成删除 + 新建),回调里重读,读到 missing 就是没了。
   *  ⚠️只盯文本配置类文件(js / json / yaml / csv / txt …,≤2MB)、PDF(2026-10-05+)和 .docx / .xlsx / .pptx(2026-12-19+,
   *  含 Word / Excel「临时文件 + 改名替换」式存盘);别的二进制(图片、音视频)不报。
   *  PDF 与 Office 文件的事件不比内容:你自己 `writeBytes` / `commitBytes` 的那次、只改了修改时间的那次也会来 ——
   *  用 `readVersioned` 的 version 和你刚写的比,相同就不必重载。
   *  ⚠️自写不回声:经 `writeFile` 落的盘走自写账本,不会把自己的保存当外部改动弹回来。
   *  ⚠️路径必须与 `readFile` 用的是同一个字符串(vault 相对、`/` 分隔);大小写按平台。
   *  旧宿主 / 非桌面宿主没有:`const off = ctx.app.watchFile?.(p, cb)`,缺位时自己退化成轮询。 */
  watchFile?(path: string, cb: () => void): () => void
  /** Library-wide file events (2026-10-17+): files created, deleted, renamed or changed outside the editor, delivered in
   *  batches (about 200 ms). Returns an unsubscribe; the host also drops it when the plugin is disabled or reloaded.
   *  - `create` / `delete`: any note or file appearing in / leaving the library listing, whoever did it (the user in
   *    Forsion, another program, sync). Folders alone are not reported.
   *  - `rename`: a rename or move done in Forsion (any window): `{ path: new, from: old }`; a whole folder moved =
   *    one event with `folder: true`. That same move does **not** also arrive as a delete + create. A rename done by
   *    another program cannot be told apart from a delete + create, so it arrives as those two.
   *  - `modify`: content changed outside this window's editor (another program, Tangu, another window, sync). Typing in
   *    the open note is not reported here; use `subscribePage` for the active note.
   *  - `vault`: the open library was switched or closed. Re-read whatever you cached (`listFiles` etc.).
   *  Paths are vault-relative with `/`, the same strings `readFile` takes. With no library open nothing arrives.
   *  Older hosts lack it: `ctx.app.onVaultEvent?.(cb)`, and fall back to `listFiles` polling. */
  onVaultEvent?(cb: (events: PluginVaultEvent[]) => void): () => void
  /** The plugin's work folder in the vault, vault-relative without leading/trailing slash: where the plugin saves
   *  **notes for the user** (things opened from the file tree, and files those notes embed). The plugin's own drafts,
   *  caches, indexes, snapshots and renders belong in `ctx.storage` (outside the vault), not here (2026-11-26).
   *  Every plugin automatically gets a "工作文件夹" setting (key `workFolder`) on its detail page;
   *  this returns that value, defaulting to `Plugins/<plugin ID>` (stable ASCII, independent of display name or locale).
   *  Existing `Plugins/<display name>` folders remain in use for compatibility. A plugin implementing
   *  schema-aware migration can request `{ preferId: true }` to obtain the new default before migrating.
   *  This option still respects a manual folder preference; await migration before any read or write. Never write to the vault root or invent other top-level folders: the root
   *  belongs to the user's notes. Use it as the base for
   *  readFile/writeFile paths (`${ctx.app.workFolder()}/note.md`) — folders spring into existence
   *  on first write. Older hosts lack this method: feature-check `ctx.app.workFolder` first. */
  workFolder(options?: { preferId?: boolean }): string
  /** Platform sign-ins (see PlatformAccountsApi). Undefined on web, mobile and older hosts: hide your
   *  account UI when it is missing. */
  platformAccounts?: PlatformAccountsApi
  /** Open a file into the view registered for its file type (post-create / cross-navigation). Refreshes
   *  the tree first if the path is newly created; falls back to the OS default app for non-plugin files. */
  openFile(path: string): void
  /** Open a plain Markdown note in the native Amadeus editor. `reuseKey` addresses a dedicated editor
   *  declared by a Space (for example a document companion beside a plugin view); `activate:false`
   *  updates that pane without stealing focus from the source view. Older hosts lack this seam.
   *  A path that is not a `.md` note (PDF, image, whiteboard) never reaches the note editor: it is
   *  handed to `openFile` instead (2026-10-05+).
   *  `heading` (2026-10-17+): after opening, scroll to the first heading with that text and focus it (the same jump
   *  as `[[note#heading]]` and chat citations; `PluginNoteTask.heading` fits as is). No such heading: the note just
   *  opens. Ignored with `activate: false` (the jump would take focus). Older hosts ignore it and only open the note. To open a database in its table view, pass the `.db`
   *  path to `openFile`.
   *  `preview` (2026-12-19+): open the note in the link preview card first, the same card as a `[[note#heading]]` click
   *  (its header has Expand, plus New tab / Split where the device offers them), and jump to `heading` there. It follows the person's link preview
   *  setting, on phones too (where links open the same card): when that is off, or the card is not available (Mini
   *  windows), or with `reuseKey`, `newTab` or `activate: false`, the note opens as usual. Older hosts ignore it and open the note as usual. For Cmd/Ctrl+click,
   *  pass `newTab: true` instead. */
  openNote?(path: string, options?: { reuseKey?: string; activate?: boolean; newTab?: boolean; heading?: string; preview?: boolean }): void

  // ── 只读 vault 查询面(2026-08-14+)。纯透传主进程既有能力,**没有任何写口**。
  //    定位(codex 2026-08-14 评审的措辞,别写成「读写自然包含枚举」):这是把外置插件**本来就有的**
  //    renderer ambient authority(它跑在主世界,`window.amadeus` 上的 listPages/listFiles/search 一直够得着)
  //    正式收进受支持的 `ctx.app` 契约 —— 而不是新开一档权限。当前信任模型是「只装可信插件」,
  //    不是严格的 capability sandbox。
  //    全部可选:旧宿主没有 → 一律 `ctx.app.listPages?.()`,缺席时降级而不是抛错。
  //    统一语义:**没有活动库 / 桥缺席 → 三条 list/search 一律给空数组(不 reject)**,vaultRoot 给 null。
  //    路径一律 `/` 分隔(Windows 上主进程会返回 `\`,这层已归一)。

  /** 页面(笔记)清单,vault 相对路径。插件声明为自定义文件类型的后缀已被主进程排除在外。**不截断**。 */
  listPages?(): Promise<string[]>
  /** 全库笔记里的 `#标签` 及其出现篇数(2026-11-02+),按篇数从多到少;层级标签 `工作/设计` 原样给出。
   *  口径同编辑器 `#` 补全与标签树。旧宿主没有:`ctx.app.listTags?.()`。 */
  listTags?(): Promise<Array<{ tag: string; count: number }>>
  /** **文件树可见的**非页面文件(附件 / 图片 / .db / PDF…),vault 相对路径。**不截断**。
   *  ⚠️范围有洞,别声称「库里所有图片」:主进程的遍历跳过一切**点目录 / 点文件 / node_modules**,
   *  所以经 `saveAsset()` 落进 `.amadeus/` 的页面附件**枚举不到**(codex 评审指出)。 */
  listFiles?(): Promise<string[]>
  /** **全库笔记**全文检索(主进程既有索引)。只索引 `listPages()` 那批笔记 —— 不搜附件、`.db`、
   *  插件自定义文件类型。**最多 50 条且可能截断**,要穷举别靠它。
   *  `line` 是剥掉 frontmatter/标记后的行号,**不是磁盘编辑坐标**;`score` 是不透明排序值,跨版本不保证稳定。 */
  searchVault?(query: string): Promise<PluginSearchHit[]>
  /** 在系统文件管理器里定位一个库内路径(2026-08-29+):打开它所在的目录并高亮该项。
   *  用途:插件把用户素材放在自己的工作文件夹里(`.glb` / 配置 json …),设置页给一颗
   *  「打开文件夹」——用户得先找得到那个目录,才谈得上往里放东西。
   *  ⚠️**目标不存在时系统什么都不会发生**(showItemInFolder 对不存在的路径是静默 no-op)。
   *  文件夹是首次写入才诞生的,所以正确姿势是先 `writeFile('<workFolder>/README.md', …)`
   *  再 reveal 这个文件 —— 一步同时把目录建出来并在文件管理器里选中它。
   *  旧宿主 / 桥缺席(web / 移动端 / 台架)时**方法整个不存在**:`ctx.app.reveal?.(p)`。 */
  reveal?(path: string): void
  /** 把库内的一个文件或文件夹移进回收站(2026-10-05+),效果等同用户在文件树里删它:在途的写先落盘,开着它的
   *  编辑器与标签收掉,宿主提示「已移入回收站」(插件不必再提示一遍),之后能在回收站恢复到原位。
   *  用途:插件让用户管理它自己产出的东西(一个工程和它的素材文件夹、一份生成的图)。
   *  ⚠️**文件夹连同里面的一切一起移走,宿主不替你确认、也不看里面有没有别人的文件** —— 删哪一层由插件判断:
   *  只在确认那个文件夹里全是自己的东西时才传文件夹,否则传文件。
   *  ⚠️**先让你自己的编辑器停笔**:宿主只收它自己的编辑器,你的视图若还握着这份文件的待存内容,下一次自动保存
   *  会把它原样写回来。
   *  ⚠️需要活动库。路径按宿主的清单**逐字**找(只归一分隔符与首尾斜杠,名字里的空白不动)。路径不存在(含点目录
   *  里的东西:宿主的清单看不见)/ 没有活动库 / 调用途中换了库 / 移动失败 → reject。
   *  只在有回收站的宿主上存在(本机桌面)。web / 移动端 / 旧宿主**方法整个不存在**:`ctx.app.trash` 没有就别画
   *  删除按钮 —— 没有回收站的端删除不可恢复,宿主不替插件做这件事。 */
  trash?(path: string): Promise<void>
  /** Create a folder (2026-11-16+): vault-relative, nested segments are created as needed; a folder that already exists
   *  resolves. Rejects with no vault open ('No vault is open'), a path escaping the vault (`..`, a drive letter), a
   *  segment starting with `.` or with surrounding spaces, or a file in the way. Paths take `/` (leading/trailing
   *  slashes are dropped). Folders you create here count as yours for `renamePath` / `movePath` this session, except
   *  your work folder and its parent folders (those are never recorded). Older hosts lack it: `ctx.app.createFolder?.(…)`, and fall back to `writeFile` (which creates parent folders). */
  createFolder?(path: string): Promise<void>
  /** Kind, size and times of a vault path (2026-11-16+). `mtime` = last modified, `ctime` = created (null when the file
   *  system doesn't record it), both ms since epoch; `size` is bytes (0 for folders). `''` = the vault root.
   *  Missing path or no vault open → null (same shape as `readFile`); a path escaping the vault and real IO errors reject.
   *  Desktop and mobile only: web hosts list files without times, so the method is absent there. Older hosts lack it:
   *  `ctx.app.stat?.(…)`. */
  stat?(path: string): Promise<{ kind: 'file' | 'folder'; size: number; mtime: number; ctime: number | null } | null>
  /** Rename a note, `.db`, folder or plugin file type in place (2026-11-16+), the same way the file tree does it: links to
   *  it across the vault are rewritten and editors that have it open follow. `newName` is the new name without a folder;
   *  a missing `.md` / `.db` / compound suffix (`.canvas.md`, `.excalidraw.md`) is added back, and the file kind can't
   *  change. Resolves with the new vault-relative path (unchanged name → the same path).
   *  ⚠️ Boundary: paths inside your `workFolder()` and paths your plugin created this session (`writeFile` / `writeBytes`
   *  to a path that didn't exist, `createFolder`) are renamed directly — a created folder, or a created note with
   *  subnotes, only while every file inside is also yours. Anything else asks the user first (one dialog at a time,
   *  Cancel focused); Cancel rejects with `Error('user_declined')`. Call it from a user action, not in a loop over the vault.
   *  A note's subnote folder (`*.fd`) moves with its note and can't be renamed on its own; a folder can't be renamed to `*.fd`.
   *  Rejects: no vault open, missing path, target exists, invalid name (slashes, leading `.`, surrounding spaces),
   *  file kinds the tree can't rename (images, PDFs, …), a folder that contains `.db` files, plugin disabled. If the
   *  file was moved but the host couldn't finish updating (links, `.fd` subnotes), it rejects with a message naming
   *  the new path. Calls are queued host-wide, one at a time. Older hosts lack it: `ctx.app.renamePath?.(…)`. */
  renamePath?(path: string, newName: string): Promise<string>
  /** Move a file or folder into another existing folder (2026-11-16+; `''` = vault root), the same way dragging it in the
   *  file tree does: links to moved notes are rewritten, a note's `.fd` subnotes move with it, open editors follow.
   *  Resolves with the new vault-relative path. Same boundary and rejections as `renamePath` (the dialog names the
   *  destination); also rejects a missing destination folder, a folder into itself or into a `*.fd` subnote folder
   *  (a note may move into one: it becomes a subnote), a `*.fd` folder on its own, and `.db` files, folders that contain
   *  them or notes whose subnotes do (relation columns in other tables would lose them). Relative Markdown links to a moved attachment are not rewritten (wikilinks resolve
   *  by name and keep working), as in the tree. Older hosts lack it: `ctx.app.movePath?.(…)`. */
  movePath?(path: string, destFolder: string): Promise<string>
  /** 当前库的根身份(没打开库时 null)。本机库回绝对路径；在线库回 `cloud://<vaultId>`，
   *  原位置库回 `cloud://<vaultId>/<libraryId>`。交给 Agent 的真实路径要用 hostPath。读的是渲染进程已有的
   *  pageStore 状态,**不会重开库、无副作用**。
   *  ⚠️**敏感信息**:里面可能有用户名、组织目录、Dropbox/iCloud 路径。插件**不得默认持久化、上报或写进遥测**;
   *  这是「可信插件」契约的一部分,不是最小权限接口。
   *  ⚠️**切库竞态**:本值来自渲染进程 store,而 list/search 来自主进程 —— 切换本地/云端库的那一瞬间
   *  主进程先换根、渲染进程后更新,两边可能短暂不同源。拿它拼绝对路径前后都要复核,别缓存过夜。 */
  vaultRoot?(): string | null
  /** 弹系统「选择文件夹」框(可新建文件夹),回用户选的**绝对路径**;取消 → `null`(2026-11-27+,只桌面)。
   *  `title` 只当显示用(macOS 显示在面板里,过长截断);`defaultPath` 是绝对路径才用,否则忽略。
   *  选了一个文件夹**不授予任何权限**:不登记成本机项目根、不放行设备页浏览,`ctx.app` 的库内路径方法也不会因此能写那里。
   *  只在用户点击时调。插件已停用(含对话框开着时被停用)→ reject `Error('plugin-disposed')`。
   *  web / 手机 / 旧宿主**方法整个不存在**:`ctx.app.pickFolder?.()`,没有就别画按钮。
   *  EN: Opens the system "choose folder" dialog (new folders allowed) and resolves with the picked **absolute path**, or
   *  `null` on cancel (2026-11-27+, desktop only). `title` is display-only (shown in the macOS panel, truncated when long);
   *  `defaultPath` is used only when absolute. Picking a folder grants nothing: it is not registered as a project root
   *  and does not open it to the device page. Call it from a user action. A disposed plugin (including one disposed
   *  while the dialog is open) gets `Error('plugin-disposed')`. Absent on web / mobile / older hosts:
   *  `ctx.app.pickFolder?.()`. */
  pickFolder?(opts?: { title?: string; defaultPath?: string }): Promise<string | null>
  /** 本机智库清单(2026-11-27+,只桌面):菜单里那份本地库清单,外加当前开着的库(云端模式下就是云端镜像库)。
   *  `current` = 当前打开的那个(没开库时都是 false);`cloud` = 应用管理的云端镜像库(Penzor 云端模式),备份类插件据此分辨。
   *  文件夹被挪走 / 在没插上的移动硬盘上的库**照样列出**,按路径读写前自己处理失败,别把「读不到」当成「库被删了」。
   *  ⚠️**读失败 ≠ 空**:宿主读不出库配置(损坏 / 无权限)时 **reject**,不回空数组;真的一个库都没有才回 `[]`。
   *  插件已停用 → reject `Error('plugin-disposed')`。`root` 是绝对路径,同 `vaultRoot()` 一样**敏感**,别默认持久化或上报。
   *  web / 手机 / 旧宿主**方法整个不存在**:`ctx.app.vaults?.()`。
   *  EN: Local vault list (2026-11-27+, desktop only): the host's local vault list plus the vault that is open (the cloud
   *  mirror in cloud mode). `current` marks the open one (all false when none is open); `cloud` marks the app-managed
   *  cloud mirror. Vaults whose folder is missing stay listed. A read failure is not an empty list: when the host can't
   *  read its vault config the promise **rejects**; `[]` means there really are no vaults. Disposed plugin →
   *  `Error('plugin-disposed')`. `root` is as sensitive as `vaultRoot()`. Absent on web / mobile / older hosts:
   *  `ctx.app.vaults?.()`. */
  vaults?(): Promise<PluginVaultInfo[]>
  /** 切到某个 Space(2026-10-17+),口径同 Ribbon 上点它:id 是 Space 的 id(内置的 `tangu` / `amadeus` / `calendar` …,
   *  或插件 / 用户 Space 的 `space.json` id)。resolve 在新 Space 的布局建好之后 —— 接着 `ctx.openView(…, { location: 'right' })`
   *  就落在新 Space 里。不认识的 id → false,不切。没有工作台的宿主 / 旧宿主没有:`ctx.app.openSpace?.(…)`。 */
  openSpace?(id: string, opts?: { target?: string }): Promise<boolean>
  /** EN (2026-12-19+): receive the `target` you passed to `openSpace(id, { target })`, in the window that ends up
   *  showing that Space — this window, or the Space's own window when the Space is locked to one. Only your own targets
   *  arrive here; a target older than 15 seconds is dropped. Returns an unsubscribe; the host also unsubscribes when the
   *  plugin is disabled. Absent on older hosts: `ctx.app.onOpenTarget?.(…)`; without it, open and position yourself. */
  onOpenTarget?(cb: (e: { space: string; target: string }) => void): () => void
  /** 当前登录的名字(有昵称用昵称;2026-10-18+,主页的问候用它):先回调一次当前值,换账号 / 登出时再回调;没登录 = 空串。
   *  只给名字,不给令牌和账号 id。返回退订;插件停用时宿主也会退订。旧宿主没有:`ctx.app.watchAccountName?.(…)`。 */
  watchAccountName?(cb: (name: string) => void): () => void
  /** 动效偏好(2026-11-09+):`reduce` = 系统「减少动态效果」或设置里「只淡入淡出」任一开着 —— 这时别做位移 / 缩放,只留淡入淡出;
   *  `fadeOnly` = 用户在设置里选了只淡入淡出。和宿主自己的界面同一个判据。旧宿主没有:`ctx.app.motion?.()`,缺席时只看系统的
   *  `prefers-reduced-motion`。 */
  motion?(): { reduce: boolean; fadeOnly: boolean }
  /** 动效偏好变了就回调(本窗口、别的窗口、系统设置改的都算)。返回退订;插件停用时宿主也会退订。 */
  subscribeMotion?(cb: () => void): () => void
  /** 跑一条命令面板里现成的命令(2026-10-17+),按 id(如 `amadeus-new-note`、`open-market`)。只对首方内置包生效,
   *  别的插件调了恒为 false —— 命令里有删除、改设置这类动作,不能让任意插件替用户按。命令不存在 / 停用 → false。 */
  runCommand?(id: string): boolean
  /** 在应用内打开一条 `forsion://` 链接(2026-10-17+):笔记 / 会话 / Space / `open?view=…`,口径同系统唤起的深链 ——
   *  只导航不执行,白名单外的一律 false。插件页里画的 `<a href="forsion://…">` 宿主本来就会在应用内接住,这条给按钮用。 */
  openLink?(url: string): Promise<boolean>
  /** Ribbon 上**你自己带的** Space(包里的 `spaces/<x>/space.json`)图标挂一个进度环(2026-10-18+,蓬洲云传文件用):
   *  `progress` 0–1,`null` = 收起。只按整百分比画,高频调用没关系;别的插件的 Space / 内置 Space → false。
   *  插件停用时宿主自己收掉。旧宿主没有:`ctx.app.setSpaceProgress?.(…)`。 */
  setSpaceProgress?(spaceId: string, progress: number | null): boolean
  /** 在真界面上圈出一处(2026-10-19+,使用指南的「带我去」):宿主在 `[data-guide-anchor="<anchor>"]` 上画圈 + 一张小卡
   *  (`step` 小字 / `title` / `body` / 「不再提示」「知道了」),不压暗、不拦点击,同一时刻只有一处。只对首方内置包生效。
   *  锚点名是宿主定的一张表(ribbon-spaces / chat-composer / note-new / note-body / note-canvas / agent-new);目标在收着的
   *  侧栏里会先替用户展开那一栏。resolve:`ok`(知道了 / Esc)、`mute`(不再提示 —— 插件自己记下别再圈)、`gone`(目标消失,
   *  多半是用户点它走了)、`missing`(不认识的锚点 / 等 2 秒仍不在屏幕上 / 非首方)、`replaced`(被下一次圈注顶掉)、
   *  `closed`(传 `null` 收起)。旧宿主没有:`ctx.app.spotlight?.(…)`,没有就照老做法。 */
  spotlight?(opts: { anchor: string; title: string; body?: string; step?: string } | null): Promise<'ok' | 'mute' | 'gone' | 'missing' | 'replaced' | 'closed'>
  /** Ribbon 上**你自己带的** Space 图标挂一个提示红点(2026-10-19+,服务器管理:有没看过的反馈):`true` 挂、`false` 收。
   *  也可以传等着看的条数(2026-12-24+,0 = 收):Ribbon 上照样只画圆点;条数用在组织的 Unit 里,「个人」那边的头像面板会写出来。旧宿主把条数当 `true`。
   *  和收件箱未读角标同一种红;和进度环同时有时只画红点。别的插件的 Space / 内置 Space → false。
   *  插件停用时宿主自己收掉。旧宿主没有:`ctx.app.setSpaceDot?.(…)`。 */
  setSpaceDot?(spaceId: string, on: boolean | number): boolean
  /** Ribbon 下区加一格(2026-10-31+,活动中心):落在「商店」下面(2026-11-02 起,明暗原来的位置),主页入口排同时显示;手机在「⋯」底单里。只对首方内置包生效,
   *  别的插件调了什么都不发生。`id` 拼成 `rb-plugin-<id>`;`icon` 只认宿主给这个接缝的词(`gift` / `bot` / `tent`,2026-12-18 起有 `tent`;不认识的画成礼物)。返回反注册,
   *  插件停用时宿主也收。下区只常驻 5 格,这一格在时「反馈」会收进「更多」。旧宿主没有:`ctx.app.registerRibbonAction?.(…)`。 */
  registerRibbonAction?(opts: {
    id: string
    icon: string
    title: string | (() => string)
    run(): void
    dot?: { get(): boolean; subscribe(cb: () => void): () => void; label?: () => string }
  }): () => void
  /** 页内反馈通道(2026-11-09+):把「随当前账号提交一条反馈」交给宿主,宿主据此露出反馈入口(Ribbon 下区的反馈图标、
   *  命令面板的「反馈」、输入框的 /feedback)并挂成 `window.tangu.submitFeedback`。给没有主进程的宿主用(网页主入口 / 手机);
   *  桌面自己有通道,调了回 false。只对首方内置包生效,别的插件调了什么都不发生。传 `null` 撤回自己交的那一份;
   *  插件停用时宿主也收。通道认不出账号时,带 `expectedAccountId` 的调用必须回 `account-changed`、不发。
   *  旧宿主没有:`ctx.app.provideFeedbackChannel?.(…)`。 */
  provideFeedbackChannel?(submit: ((input: import('../../../../shared/feedbackSubmission').FeedbackSubmission) => Promise<{ ok: boolean; id?: string | null; error?: string; attachmentSkipped?: boolean }>) | null): boolean
  /** Agent 起草反馈的附件(2026-11-15+,Forsion Extend 的 feedback_draft 结果卡用):按那次工具调用的 id 找到所在会话,
   *  打一份和反馈窗同口径的附件 JSON(已过凭据过滤);`result` = 那次调用的结果原文(调用 id 撞了时靠它认准;认不准回 null);`errors` = 带上同一条回复里失败的工具调用(参数与结果原文)。
   *  只对首方内置包生效,别的插件拿到 null;找不到这次调用所在的会话也回 null。旧宿主没有:`ctx.app.buildFeedbackReport?.(…)`。 */
  buildFeedbackReport?(opts: { callId: string; result?: string; diagnostics?: boolean; conversation?: boolean; errors?: boolean }): Promise<{ json: string; filename: string; bytes: number; missing: string[]; truncated: boolean; errorCount: number } | null>
  /** Official account inbox provider (first-party Forsion Extend only). Cloud IDs use
   * `cloud:`; read/archive/delete and rewards remain server-authoritative. Null revokes
   * this plugin's channel; the host also revokes it on disable/reload. Older hosts omit it. */
  provideInboxChannel?(channel: InboxChannel | null): boolean
  /** 同步总开关(2026-10-20+,蓬洲云「同步」页):笔记库 / Agents 与记忆 / 插件数据三样的开关与状态,宿主
   *  services/syncSetup.ts 是真身。只给首方内置包、只在有本地库远程同步的桌面挂;别的插件 get() 恒 null、set 恒失败。
   *  2026-11-27 起快照带 `sealed: { agents, plugins }`(先封住、暂不同步的那几类;`agents.on` / `plugins.on` 仍是存着的值):
   *  封着的那类 set 回 ok 但什么都不写,界面该锁住它、写「暂不同步」。旧宿主没有 sealed = 没封。
   *  旧宿主没有:`ctx.app.sync?.get()`。 */
  sync?: {
    get(): SyncSnapshot | null
    subscribe(cb: () => void): () => void
    refresh(): Promise<void>
    set(kind: 'notes' | 'agents' | 'plugins', on: boolean): Promise<{ ok: boolean; error?: string }>
    resolveNotes(choice: 'merge' | 'cloud' | 'skip'): Promise<{ ok: boolean; error?: string }>
    runNow(): Promise<void>
  }
  /** 自己弹出来的弹窗排队(2026-10-19+,Extend 的公告用):应用里同一时间只露一个弹窗 —— 协议更新、What's new 在前,
   *  插件的排在后面,同级按先来后到;全屏引导开着时谁都不出。用户点了才打开的面板不用排。
   *  用法:`const turn = ctx.app.queuePopup?.()`,`await turn.ready` 之后再把弹窗挂出来,关掉时 `turn.done()`;
   *  决定不弹了(换账号、数据过期)也调 `done()` 撤销,这时 `ready` 永远不会 resolve。
   *  不调 `done()` 会一直占着队列,后面的弹窗都出不来;插件停用时宿主会替你收掉。旧宿主没有:直接弹,照旧。 */
  queuePopup?(): { ready: Promise<void>; done(): void }
}

/** 插件契约自己的检索结果 DTO(**刻意不复用宿主内部的 SearchHit**:内部结构以后要改,不该牵动插件 API)。 */
export interface PluginSearchHit {
  /** vault 相对路径(`/` 分隔)。 */
  path: string
  title: string
  /** 命中处的上下文片段(已剥 frontmatter/标记)。 */
  snippet: string
  /** 剥离后文本里的 1-based 行号 —— 展示用,**不是磁盘行号**。 */
  line: number
  /** 不透明排序值,只用来比大小,别当分数显示。 */
  score: number
}

type PluginCellValue = import('../../../../shared/amadeus/db/schema').CellValue

/** ctx.databases 的一列。`type` = 原样的列类型(含插件注册的自定义类型);`base` = 它落盘的基础类型
 *  (`text` / `number` / `checkbox` / `date` / `select` …)—— 找日期列看 `base === 'date' || type === 'calendarDate'`,
 *  找勾选列看 `base === 'checkbox'`。 */
export interface PluginDbColumn { id: string; name: string; type: string; base: string }
/** ctx.databases 的一行。`kind: 'notes'` 的表里 `id` 就是那篇笔记的库相对路径。`name` = 首列文本(空就是空)。 */
export interface PluginDbRow {
  id: string; name: string; cells: Record<string, PluginCellValue>
  /** 经典表记录有非空正文(2026-10-24+):给列表画「有备注」标记用;正文本身经 ctx.ui.mountRecord({ body: true }) 编辑。旧宿主没有这个字段。 */
  hasBody?: boolean
}
/** 库里的一张多维表。`table` = 经典 .db(行在文件里);`notes` = 笔记视图(一行 = 文件夹里的一篇笔记,属性在 frontmatter)。 */
export interface PluginDatabase {
  /** Vault-relative .db path; calendar-capable plugins also receive the exact human://CALENDAR.db reference on local hosts. */
  path: string
  name: string
  kind: 'table' | 'notes'
  /** This source is read only or a projection. A missing flag does not guarantee write access. Absent on older hosts. */
  readonly?: boolean
  columns: PluginDbColumn[]
  rows: PluginDbRow[]
}
/** ctx.ui.mountRecord 的参数。 */
export interface PluginRecordOptions {
  /** Exact path from ctx.databases; human://CALENDAR.db additionally requires the calendar capability. */
  path: string
  rowId: string
  /** 当作时间显示的日期列(给日历成员的 dateCol);不给 = 日期列和别的属性一样列在下面 */
  dateCol?: string
  readOnly?: boolean
  /** 2026-10-24+:在字段下面挂记录正文编辑器(与表格「打开记录」同一份 Markdown 正文、同一条写口)。
   *  只对经典表生效;笔记视图(正文就是笔记文件)、只读源和 `readOnly` 时不画编辑器。旧宿主忽略。
   *  2026-12+:正文里的页面链接能补全、能点开(笔记开在旁边半屏);更早的宿主只画成文字。 */
  body?: boolean
  /** 2026-10-24+:不列出的属性列 id(例如插件自己已经画了勾选框的完成列)。旧宿主忽略。 */
  hideColumns?: string[]
}
/** ctx.calendar 的一个只读叠加源(2026-10-17+):不在库里、改不了的日历 —— Agent 日程、.ics 订阅、
 *  Local↔Cloud 另一侧库里的表。行和列的形状同 ctx.databases(`kind` 恒 `'table'`);**没有写口**,
 *  拿它的 path 去调 ctx.databases 的写口一律 false。 */
export interface PluginCalendarOverlay extends PluginDatabase {
  /** `agent` = 某个 Agent 的日程表;`ics` = 用户加的 .ics 订阅 / 导入;`otherVault` = 另一侧库里带日期列的经典表 */
  origin: 'agent' | 'ics' | 'otherVault'
  /** otherVault:另一侧那个库的名字(图例里淡显) */
  vaultLabel?: string
}
/** ctx.calendar.subscribe 的一份快照。成员只给路径和列映射,行去 ctx.databases 拿(两份订阅,各管各的)。 */
export interface PluginCalendarEvents {
  scope(): string
  clipboard(): { scope: string; cut: boolean; path: string; rowId: string; colId: string; raw: string; title: string } | null
  subscribe(cb: () => void): () => void
  clearClipboard(): void
  copy(path: string, rowId: string, colId: string, before: string, cut?: boolean): boolean | Promise<boolean>
  clone(path: string, rowId: string, colId: string, before: string, after?: string): Promise<string | null>
  paste(path?: string, stamp?: string): Promise<{ path: string; rowId: string } | null>
  remove(path: string, rowId: string, colId: string): boolean
  reschedule(path: string, rowId: string, colId: string, before: string, after: string): boolean
  rescheduleNote(id: string, before: string, after: string): boolean
  canUndo(): boolean
  canRedo(): boolean
  undo(): boolean
  redo(): boolean
}
/** `ctx.calendar.registerSourceOpener` 收到的请求(2026-12-19+)。`label` = 句子里那个链接的字(通常是日程 / 待办的标题,
 *  可能是简写);`date` = 'YYYY-MM-DD'(日程来源才可能有;待办来源通常没有);`id` 留给将来能给出条目 id 的来源(现在不给)。
 *  EN: what `registerSourceOpener` receives. `label` is the linked words (usually the title, maybe shortened); `date` is
 *  'YYYY-MM-DD' (calendar sources may have it, to-do sources usually don't); `id` is reserved for sources that can name the item. */
export type PluginCalendarSourceRequest = {
  kind: 'calendar' | 'todo'
  label: string
  date?: string
  id?: string
} & ({ mode: 'peek'; anchor: HTMLElement } | { mode: 'page'; anchor?: undefined })
export type PluginCalendarSourceOpener = (req: PluginCalendarSourceRequest) => boolean | Promise<boolean>
export interface PluginCalendarSnapshot {
  /** 同 ctx.databases:false = 库里的表还没读完,这时 members 可能不全。叠加源各自尽力而为,不计入 ready */
  ready: boolean
  /** 当前库里「在日历中」的表:日期列与(可选的)完成勾选列已按宿主日历的规则解析好 */
  members: Array<{ path: string; dateCol: string; checkboxCol?: string }>
  overlays: PluginCalendarOverlay[]
  /** 每个成员与叠加源的颜色(`#rrggbb`),与宿主日历图例一致:用户改过的优先,否则是这个来源第一次出现时定下的调色板色
   *  (定了就不变,不跟来源的顺序走;setColor(path, null) 清掉手选色后回到它) */
  colors: Record<string, string>
  /** 用户在日历里藏起来的源(路径) */
  hidden: string[]
  /** 新建事件默认落进的表;null = 没设过(宿主日历这时用第一个可写成员) */
  defaultPath: string | null
  /** 用户的 .ics 订阅(含导入的文件):`path` = 它在 overlays 里那张表的路径;`url` 为空 = 导入的快照(刷不了);
   *  `error` = 上次拉取失败的原因(给用户看的文案)。 */
  icsSubscriptions: Array<{ id: string; path: string; name: string; url: string; error?: string }>
  /** 「我的日历」(`human://CALENDAR.db`)读得怎样(2026-11-10;老宿主没有这个字段):
   *  · `'ok'`      —— 读到了(文件还没建也算:第一次写会新建)。它有日期列时就在 `members` 里。
   *  · `'absent'`  —— 宿主确认这里没有它(老引擎 / 老 server 没这条接口、设备页的远端访客)。按没有「我的日历」的老规矩走。
   *  · `'unknown'` —— 没读到:引擎没起、网络错、服务端报错、文件解析不了。**读失败 ≠ 没有**:别因此新建别的表顶替它,稍后再试。
   *  · `'loading'` —— 还在读。
   *  以后可能加新值:不认识的值一律当 `'unknown'`。 */
  myCalendar?: 'ok' | 'absent' | 'unknown' | 'loading'
}
/** 笔记正文里一条带 `@` 时间标记的行(`- [ ] 交周报 @2026-10-20T15:00`)。 */
export interface PluginNoteTask {
  /** `路径:行号`。同一份文本两次加载之间稳定;笔记里行挪动了就会变 —— 别长期保存,每次以最新回调为准。 */
  id: string
  /** 所在笔记的库相对路径 / 笔记名 / 最近的上级标题(`''` = 在任何标题之前) */
  path: string
  title: string
  heading: string
  /** 行文本,已去掉 `@` 标记与行首的 `-` / `>` / `#` */
  text: string
  /** 是不是勾选项(`- [ ]`);false = 普通行,`checked` 恒 false 且不能勾 */
  isTask: boolean
  checked: boolean
  /** 日期,与多维表日期列同一种写法:`YYYY-MM-DD` / `YYYY-MM-DDTHH:mm` / 区间 `a/b`。
   *  子任务(有 `parentId`)没写 `@` 时是 `''`。2026-11-15+:没有 `parentId`、`due` 为 `''` 的任务 = 笔记里写的 `- [ ] … @todo`
   *  (要进待办清单、还没排日期);`update(id, { due })` 设日期时宿主把 `@todo` 换成那个日期;
   *  任务行传 `due: ''` = 清日期,日期换回 `@todo`(旧宿主拒空串、返回 false)。旧宿主不给这种任务。 */
  due: string
  remind?: string
  /** 2026-11-02+:这一行缩进在某条带 `@` 的任务下面(`- [ ]`,最多两层)→ 父任务的 `id`。没写 `@` 的子任务也在列表里,
   *  它不是独立的待办,画在父任务里;勾选照样走 `update(id, { checked })`。旧宿主没有这个字段,也不给没写 `@` 的子任务。 */
  parentId?: string
  /** 2026-11-02+:行文本里的 `#标签`(不含 `#`,口径同编辑器标签),没有就是空数组;`text` 里原样保留。旧宿主没有这个字段。 */
  tags?: string[]
}

/** A read-only view of the ACTIVE NOTE. Amadeus is single-active-page (one page per panel, shared by
 *  the note editor and any file-type view) — plugins ride that same model rather than getting a second
 *  page state that would save over the first.
 *
 *  ⚠️ Two note carriers exist (2026-08-20). Branch on `model`, never assume blocks:
 *  - `'blocks'` — the v3 marker-based page. `blocks`/`order` are the real thing.
 *  - `'text'`   — the v4/unified note (the default carrier for ordinary notes). There are **no block
 *                 ids at all**; `blocks`/`order` are permanently empty and `text` is the content.
 *  `path` / `token` / `status` / `text` / `fmExtra` are true under both. */
export interface PageSnapshot {
  /** Opaque identity of "the note this snapshot came from". Pass it back to every mutator — block ids
   *  are PER PAGE (both pages have a `b1`), so acting on a stale snapshot after the user switched notes
   *  would insert into, or delete from, the wrong file. Mismatched token = the call is refused. */
  token: string
  /** Vault-relative path of the active note, or null when none is open. */
  path: string | null
  status: string
  /** The whole note body as markdown. v3 = blocks joined in `order`; v4 = the unified instance's body.
   *  ⚠️ On v4 this is the snapshot **as of the last save** (≤800ms stale — the same beat as the
   *  backlink / outline / word-count panels), not a per-keystroke value.
   *  ⚠️ Read-only. To change content use `insertMarkdown` — never read-modify-write the whole text:
   *  the staleness window means you would erase whatever the user typed in the meantime. */
  text: string
  /** Which carrier this note uses; the branch predicate for everything below.
   *  Absent (`undefined`) on hosts older than 2026-08-20 → treat as `'blocks'`, which is what they were. */
  model: 'blocks' | 'text'
  /** blockId → markdown source. **v3 only; always empty when `model === 'text'`.** Identity-stable
   *  between edits (compare by reference to skip work). Frozen and shared between plugins — never mutate it. */
  blocks: Readonly<Record<string, string>>
  /** Block ids in document order (columns flattened). **v3 only; always empty when `model === 'text'`.** */
  order: readonly string[]
  /** Foreign frontmatter keys the page compiler round-trips verbatim — where a plugin stores its own
   *  per-page data (the built-in mindmap keeps parent/position/relations here).
   *  Readable under both carriers; `setFmExtra` is v3-only for now. */
  fmExtra: string
}

export interface MountBlockOptions {
  /** The `token` from the PageSnapshot these ids came from (see PageSnapshot.token). */
  token: string
  /** Which block to render. Must exist in the active page. */
  blockId: string
  /** Providing this declares "I own block structure": the note-shaped structural keys inside the block
   *  (backspace-at-start merge, arrow-out, move up/down) are neutralised, and anything that would create
   *  a following block (a `/database` scaffold, Shift+Enter in a non-empty block) is routed here instead.
   *  Omit it and the block behaves exactly like one in the note editor. */
  onInsertAfter?(blockId: string, content: string): void
}

/** Result of `insertMarkdownAt` (2026-11-16+). A refusal says why, so a plugin can tell the user something useful:
 *  - `'stale-token'` — the token is not the current note's (the user switched notes), or your plugin was disabled / reloaded.
 *  - `'no-note'` — no note is open.
 *  - `'empty'` — the markdown parses to nothing.
 *  - `'read-only'` — the note is open but cannot be edited: reading mode, or a locked / read-only view. Nothing is inserted.
 *  - `'no-editor'` — the note has no live editor that can take it right now: still loading, source mode, or just closed. */
export type PluginInsertResult =
  | { ok: true }
  | { ok: false; reason: 'stale-token' | 'no-note' | 'empty' | 'read-only' | 'no-editor' }

/** The block surface: real Amadeus blocks, rendered by the host into DOM the plugin owns.
 *  Exists so an external plugin can build a "nodes are real blocks" UI (the mindmap) without the host
 *  having to ship it — built-in and external plugins get the same capabilities, the only difference
 *  being that built-ins come pre-installed. */
export interface BlockSurfaceApi {
  /** Frozen snapshot — mutating it does nothing (it is shared between plugins). */
  getPage(): Readonly<PageSnapshot>
  /** Fires when the active page's blocks / order / foreign frontmatter change. Returns an unsubscribe. */
  subscribePage(cb: (page: PageSnapshot) => void): () => void
  /** Replace the foreign-frontmatter text wholesale (patch it surgically yourself — other plugins and
   *  the user's own keys live in there too). Goes through the page's undo stack. */
  setFmExtra(token: string, text: string): void
  /** Insert a block after `afterId` (null = at the very start) and return its new id, or null if the
   *  token was stale, no note is loaded, or the note is v4 (`model === 'text'` — no block model to
   *  address; use `insertMarkdown`). Refusals are logged, never silent. */
  insertBlockAfter(token: string, afterId: string | null, content: string): string | null
  /** Insert a chunk of markdown into the active note. **Works under both carriers** — this is the
   *  write path to reach for unless you genuinely need block ids.
   *  `where`: `'cursor'` (default) = after the top-level block holding the caret, replacing it when
   *  empty; `'start'` / `'end'` = the very start / end of the note, leaving the caret and focus alone.
   *  ⚠️ v3 has no caret source of truth, so `'cursor'` degrades to `'end'` there (logged).
   *  ⚠️ What you insert must round-trip through markdown unchanged (runs of spaces get collapsed →
   *  the host reloads the document → any editor state your plugin holds is gone).
   *  Returns false when refused (stale token / no note / nothing to insert / no live editor).
   *  Older hosts lack it: `ctx.app.insertMarkdown?.(…)`. */
  insertMarkdown(token: string, md: string, where?: 'cursor' | 'start' | 'end'): boolean
  /** `insertMarkdown` with two more abilities and a reason when it refuses (2026-11-16+). Same parse and same single
   *  transaction; the old method keeps its boolean result and behaviour.
   *  `opts.where`: `'cursor'` (default), `'start'` and `'end'` mean exactly what they mean for `insertMarkdown`. New
   *  `'caret'`: when the markdown is a single paragraph, its inline content goes in AT the caret, inside the current line,
   *  replacing a non-empty selection like typing would (`Hello {{name}}` → `Hello Ada`). Anything else (several
   *  paragraphs, a heading, a list), or a caret where that content can't go (a selected card, bold text into a code
   *  block), behaves exactly like `'cursor'`.
   *  `opts.cursorMarker`: a string you put in `md` where the caret should land (Templater's `tp.file.cursor()`). The host
   *  removes it and puts the caret there, focusing the note — the insert is one undo step and the marker is never saved.
   *  Later copies of the same marker are removed too. Any text works, markdown syntax included. If `md` doesn't contain it,
   *  or it ends up somewhere the caret can't go (inside a link address), it is removed and the caret lands as without it.
   *  ⚠️ v3 notes (`model === 'blocks'`) have no caret: `'caret'` and `'cursor'` degrade to `'end'` (logged), and
   *  `cursorMarker` is only removed.
   *  Older hosts lack it: `ctx.app.insertMarkdownAt?.(…)`, else fall back to `insertMarkdown`. */
  insertMarkdownAt?(token: string, md: string, opts?: { where?: 'caret' | 'cursor' | 'start' | 'end'; cursorMarker?: string }): PluginInsertResult
  /** v3 only — refused (and logged) on a v4 note. */
  deleteBlock(token: string, id: string): Promise<void>
  /** v3 only — refused (and logged) on a v4 note. */
  requestFocus(id: string, place?: 'start' | 'end'): void
  /** v3 only — refused (and logged) on a v4 note. */
  consumeFocus(id: string): void
  /** v3 only — v4 keeps its own unified undo timeline, which is not exposed here yet. */
  undo(token: string): void
  /** v3 only — see `undo`. */
  redo(token: string): void
  /** Modal text input. Electron has no `window.prompt` — use this, never the DOM one. */
  prompt(title: string, initial?: string, opts?: { label?: string }): Promise<string | null>
  /** Render a real, editable block into `el`. Returns a dispose function; call it when you drop the node.
   *  After dispose `el` is yours again at once: the host renders inside a layer of its own (a `display:contents`
   *  div it adds to `el`) and takes it out synchronously, so clearing `el` or mounting on it again right away is
   *  fine. Don't reach host nodes with `el > …` or `el.firstElementChild`. Dispose + mount again is a fresh editor
   *  (focus and selection are lost) — keep the mount stable while the user types.
   *  **v3 only** — a v4 note has no blocks to mount, so this is refused (and logged) there. In practice
   *  this is the surface plugin FILE TYPES use (`file.surface`), and those are pinned to v3 by design. */
  mountBlocks(el: HTMLElement, opts: MountBlockOptions): () => void
}

/** Per-view page surface (2026-08-14): handed to FileTypeContribution.mount as `file.surface`.
 *  Same shape as BlockSurfaceApi but bound to the view's OWN pageStore scope — the file-type view and
 *  the note editor panels edit different files at the same time, no "one page at a time" contention.
 *  Feature-detect it (`file.surface?.mountNoteView`); on older hosts fall back to ctx.app + the
 *  active-page model.
 *
 *  ⚠️ v3-marker pages only. Plugin file types are pinned to the v3 format (the v4 upgrader refuses
 *  them by extension and by foreign fm key), and loadPage imports plain files into v3 on first open —
 *  that is the intended lifecycle. Feeding a NORMAL v4/plain note through this loadPage would rewrite
 *  it into v3 on the first debounced save (= data corruption), so loadPage refuses any path outside
 *  the file type's registered extensions. */
export interface PluginPageSurface extends BlockSurfaceApi {
  /** Load a file of THIS file type into the view's scope. Paths outside the registered extensions are
   *  refused (see the invariant above). Nonexistent paths spring a blank page into existence — check
   *  with readFile first if "may have been deleted" is a real state for you. */
  loadPage(path: string): void
  /** The path currently loaded in this view's scope (null before the first loadPage resolves). */
  getActivePage(): string | null
  /** Render the native note editor (the same body a normal note gets: block list, ⠿ drag handles,
   *  enter/backspace semantics, slash menu, click-below-to-append) into `el`, bound to this view's
   *  scope. Title bar / cover / properties are deliberately not included (renaming compound suffixes
   *  and exposing plugin fm keys are both corruption paths). Returns a dispose function; after it `el` is
   *  yours again at once (same contract as `mountBlocks`). */
  mountNoteView(el: HTMLElement): () => void
}

/** One achievement inside a plugin-registered series. Titles/descriptions are literal strings
 *  (plugins don't go through app i18n). `event` is the counter key the plugin bumps via
 *  ctx.achievements.track(); the host prefixes ids/events with `plugin:<pluginId>:` automatically. */
export interface AchievementContribution {
  id: string
  title: string
  desc: string
  event: string
  goal: number
  points: number
}

/** An achievement series a plugin can contribute (shows up in the Achievements panel).
 *  medals = claimed-points thresholds for bronze/silver/gold; omit to auto-derive from total points. */
export interface AchievementSeriesContribution {
  id: string
  title: string
  medals?: { bronze: number; silver: number; gold: number }
  achievements: AchievementContribution[]
}

/** A collapsible panel a plugin contributes to the sidebar. (React component; built-in plugins.)
 *  @deprecated Dead since the LCL shell — panels only ever rendered in the retired VaultSidebar.
 *  Contribute a workbench view via `registerView` instead. */
export interface PanelContribution {
  id: string
  title: string
  component: ComponentType
}

/** An item a plugin contributes to the global bottom status bar.
 *  (Revived 2026-07-23: the LCL shell now renders a global status bar — deprecation lifted.)
 *  Two forms: `component` (React; built-in plugins) or data-driven `text`/`title`/`onClick`
 *  (external plugins — no React needed; mutate via the handle returned by registerStatusItem).
 *  The host namespaces the id as `plugin:<pluginId>:<id>` and lists it in
 *  设置 → 通知与状态栏, where users can hide/reorder it. Cleared on plugin disable. */
export interface StatusItemContribution {
  id: string
  /** React form (built-ins). Takes precedence over the data-driven fields. */
  component?: ComponentType
  /** Data-driven form: the text shown in the bar. Update via handle.update(). */
  text?: string
  /** Hover tooltip. */
  title?: string
  /** Ordering segment — the bar renders right-aligned as one row; 'left' items come before
   *  'right' items. Default 'right'. */
  side?: 'left' | 'right'
  /** Makes the item clickable (hover highlight). */
  onClick?(): void
}

/** Returned by registerStatusItem — lets the plugin update its item in place. */
export interface StatusItemHandle {
  update(patch: { text?: string; title?: string }): void
  dispose(): void
}

/** A workbench area a plugin view can be docked into. */
export type PluginViewLocation = 'main' | 'left' | 'right' | 'bottom'

/** A workbench view a plugin can contribute (plain DOM mount — no React needed in the plugin).
 *  The host registers it into the engine view registry as `plugin:<pluginId>:<viewId>`, so custom
 *  Spaces can compose it (and declare it under `requires.views`), and the plugin's own commands
 *  can open it via `ctx.openView(viewId)`. Unregistered again when the plugin is disabled
 *  (open instances are closed first). */
/** Bound to this mounted instance, revoked on close/navigation/plugin disable.
 *  Main Views open it beside themselves; side-panel Views get it too, covering themselves behind Back (older hosts:
 *  side Views have none). Feature-detect view?.extendView. Rules and opt-in agent commands can call open().
 *  onClose(reason): `dismiss` = the person closed that panel itself; `layout` = the workbench took it with its place
 *  (side folded, layout reset or replaced, another view's extension) — hosts up to 2.12.2 report those as `dismiss`. */
export interface PluginViewLayout {
  width: number; height: number; visible: boolean; compact: boolean; phase: 'transition' | 'settled'
}
export interface PluginViewContext {
  /** Current View dimensions in logical CSS pixels. Layout changes retain this mount. */
  getLayout?(): Readonly<PluginViewLayout>
  /** Immediate snapshot, then geometry/visibility/phase changes. Unsubscribe on cleanup. */
  onLayout?(listener: (layout: Readonly<PluginViewLayout>) => void): () => void
  /** Mount location. Mini/Floating receive no extendView/full workspace chrome. Feature-detect on older hosts.
   *  A view that `ctx.workspace.open` floats inside the window (2.13.8+) reports 'mini' for the Mini look and 'floating' otherwise.
   *  'pip' (2026-11-13+): the host's small always-on-top picture-in-picture window (desktop only). Only the host opens
   *  it, only on an explicit user action, and only for views it knows (today: the Computer Use live view); draw a
   *  compact card there (no workspace chrome, no extendView, no showInMainPanel; `close?.()` closes the window).
   *  Older hosts never report it, and a plugin must not assume the value set is closed: treat unknown values like 'floating'.
   *  'desktop' (2026-11-26+): a desktop window opened with `ctx.workspace.open(view, { layer: { float: 'desktop' }, form: 'bare' })` —
   *  transparent, no host chrome, above other apps; `desktop` below is its controller. */
  surface?: 'main' | 'mini' | 'floating' | 'pip' | 'desktop'
  /** Only in a desktop window (`surface === 'desktop'`, 2026-11-26+): move it, let clicks pass through its empty parts, drag it,
   *  draw frames. Absent everywhere else, including the in-window fallback. See PluginDesktopWindowController. */
  desktop?: PluginDesktopWindowController
  /** Current entity/filter params, live for this mount. Keep entity keys identical in mini/main views. */
  getParams?(): Readonly<Record<string, unknown>>
  /** Merge entity/filter changes into this leaf; also updates the host's main-panel target. */
  setParams?(patch: Record<string, unknown>): void
  /** Show/hide the declared main companions without destroying their native views. Desktop folds
   *  them into this view's tab group and restores their split sizes; mobile keeps native tabs.
   *  Only this contribution's keyed companions are affected. Revoked after unmount. */
  setCompanionsVisible?(visible: boolean): void
  /** Subscribe without remounting the DOM or losing in-progress input. Returns unsubscribe. */
  onParamsChanged?(listener: (params: Readonly<Record<string, unknown>>) => void): () => void
  /** Mini/Floating: opens the corresponding full view in the main panel. Revoked after unmount. */
  showInMainPanel?(): void
  /** Rename this view's own tab (2026-12-28+), for example after the conversation it shows. A function or `{ zh, en }`
   *  follows a language switch; null or empty text brings back the registered `title`. The name is not saved: call it on every
   *  mount. The host resets it when the view closes or its mount fails. Cards inside the window keep the registered title. */
  setTitle?(title: PluginText | null): void
  /** Close this mounted view (including Web/native Floating Panels). Revoked after unmount. */
  close?(): void
  extendView?: ExtendViewController
}

export interface ViewContribution {
  /** Optional workspace constraints; old plugins inherit LCL's defaults. */
  layout?: { minWidth?: number; minHeight?: number; preferredWidth?: number; preferredHeight?: number }
  /** View id, unique within the plugin (kebab-case recommended). */
  id: string
  /** Tab title shown in the workbench. A function or `{ zh, en }` (2026-10-26+) follows a language switch. */
  title: PluginText
  /** Tab icon (2026-10-03+): a name from the plugin icon vocabulary (the names `ListItem.icon` takes). Tabs in the
   *  side panels show the icon only, so set one on every view that can share a side panel with another (a
   *  navigation and a media bin, say) or the two tabs look the same. Absent or unknown name: the host's generic
   *  plugin icon. Older hosts ignore it, and show no icon at all. */
  icon?: string
  /** Build the view's DOM into the host-provided element; called once per opened instance.
   *  Return a cleanup to run when the instance closes (clear timers/observers here).
   *  May be async (2026-09-27+): the resolved function is the cleanup (run at once if the view already
   *  closed); a rejection counts as a mount failure, like a synchronous throw. Older hosts ignore the promise. */
  mount(el: HTMLElement, view?: PluginViewContext): (() => void) | void | Promise<(() => void) | void>
  /** Default true: at most one instance app-wide (re-opening focuses the existing one). */
  singleton?: boolean
  /** Id of one of THIS plugin's list sources (2026-08-25+): while this view is the active main
   *  view, the unified workspace sidebar auto-switches to that list. Old hosts ignore it. */
  workspaceSource?: string
  /** Native main-area companions, created on demand by view.setCompanionsVisible(true).
   *  Keys must start with this plugin id plus '-'; at most 3. Old hosts ignore this field.
   *  Hiding keeps the native views as tabs, preserving unsent drafts and editor state. */
  mainCompanions?: Array<{ type: 'amadeus-editor' | 'chat-panel'; key: string; split: 'right' | 'down'; params?: Record<string, unknown> }>
  /** Right-panel views this view brings along when it is the front main view (2026-10-20+; older hosts ignore it).
   *  Full view types, as in space.json: your own views as `plugin:<pid>:<viewId>`, host side views by name
   *  (`chat-panel`, `outline`, `tangu-details`, `workspace`…). First entry comes to the front when the person switches to
   *  this view. The host keeps the right panel in step with the front main view: switching away retires these again,
   *  views the person opened themselves stay, and so do the Space's pinned ones. Main-area views (`chat`, the note editor,
   *  PDF…) are dropped; at most 4 are used, 3 or fewer recommended (side tabs are icon-only). Leave it out to use the
   *  Space's `layout.right`. Details / forms opened from one row or event belong in `view.extendView`, not here. */
  rightCompanions?: string[]
  /** Which looks this view supports (2.13.8+; older hosts ignore it). Leave it out and every look works, as before.
   *  Declare it and anything left out is unsupported: `ctx.workspace.open` (and openView / openMiniPanel / openFloatingPanel,
   *  which go through it) then falls back by the rules in PluginOpenOptions. `mini: { view }` names a compact view of THIS
   *  plugin (relative id) shown whenever this view is opened in the Mini look; `mini: true` shows the view itself. */
  forms?: PluginViewForms
}

/** The look a view takes (2.13.8+). Left / right are places, not looks: docked in either side panel is 'side'.
 *  'bare' (2026-11-26+): no card, no title row — the view draws everything. With `{ float: 'desktop' }` it is a desktop window
 *  (manifest capability `desktopWindow`); otherwise, or when the host cannot, a bare card floating in the window. Check
 *  `ctx.workspace.forms?.includes('bare')` before using it: older hosts do not know it. */
export type PluginViewForm = 'main' | 'side' | 'bottom' | 'mini' | 'bare'

/** A screen rectangle in logical pixels (the same units as CSS px at zoom 1). */
export interface PluginDesktopRect { x: number; y: number; width: number; height: number }
/** One display: `bounds` is the whole screen, `workArea` leaves out the Dock / taskbar / menu bar. */
export interface PluginDesktopScreen { id: number; bounds: PluginDesktopRect; workArea: PluginDesktopRect; scaleFactor: number }

/** The controller a view gets in a desktop window (`view.desktop`, 2026-11-26+). Every call after the window closed throws.
 *  The host keeps the window at least 32 px on a screen and no larger than half the screen's work area; moves and resizes
 *  outside that are clamped (read the result back with `bounds()`). */
export interface PluginDesktopWindowController {
  /** Where the window is now, in screen coordinates. */
  bounds(): PluginDesktopRect
  /** The work area of the screen the window is on (where a pet "stands": `workArea().y + workArea().height`). */
  workArea(): PluginDesktopRect
  screens(): PluginDesktopScreen[]
  moveTo(x: number, y: number): void
  moveBy(dx: number, dy: number): void
  resize(width: number, height: number): void
  /** Call from a `pointerdown` handler: the window follows the pointer until it is released. */
  drag(event: PointerEvent | MouseEvent): void
  /** 'shape' (default): clicks on the empty parts of the window fall through to the app underneath; the pointer over any
   *  element you drew is caught. 'none': the whole window catches clicks. 'all': nothing is caught (look, don't touch).
   *  `clickThrough` is false where the host cannot do this (Linux): the window then always catches clicks — keep it tight. */
  setClickThrough(mode: 'shape' | 'none' | 'all'): void
  readonly clickThrough: boolean
  /** For views drawn on a canvas: decide yourself whether the point (window CSS pixels) is on your drawing. null = by elements. */
  setHitTest(fn: ((x: number, y: number) => boolean) | null): void
  /** Animation frames of the desktop window itself. Use this, not the global requestAnimationFrame: the global one belongs to the
   *  main window and slows down when it is hidden. */
  requestFrame(cb: (time: number) => void): number
  cancelFrame(handle: number): void
  /** The window moved or resized (your calls, dragging, a screen change). Returns unsubscribe. */
  onBounds(fn: (bounds: Readonly<PluginDesktopRect>) => void): () => void
  close(): void
}

/** See ViewContribution.forms. */
export interface PluginViewForms {
  main?: boolean
  side?: boolean
  bottom?: boolean
  mini?: boolean | { view: string; params?: Record<string, unknown> }
  /** 'bare' (2026-11-26+): desktop window / bare floating card. */
  bare?: boolean
}

/** Where `ctx.workspace.open` puts a view (2.13.8+).
 *  - `{ dock }`: docked in the workbench, the same as `openView`'s location.
 *  - `{ float: 'desktop', pin? }`: its own small system window — the Mini look is the Mini Panel (on top unless `pin: false`;
 *    an unpinned Mini does not fold away at the screen edge), the main look is the Floating Panel (on top only with `pin: true`).
 *    Web has no Mini window and phones have neither: there the view floats in the window instead (a half-height sheet on
 *    phones), and the main look docks in the main area on phones.
 *  - `{ float: 'view', host }` / `{ float: 'space' }` / `{ float: 'window' }`: a card floating inside the window, in the same
 *    three scopes as `ctx.ui.float` (inside one element of your view / over the current Space, hidden while another Space is
 *    shown / over the whole window). `anchor` defaults to 'bottom-end'; the person can drag the card to another corner.
 *    Space cards are saved with that Space's layout (view, current params, look, key, anchor) and come back after a restart;
 *    window and view cards do not (a view card is reopened by your view when it mounts). */
export type PluginOpenLayer =
  | { dock: PluginViewLocation }
  | { float: 'desktop'; pin?: boolean }
  | { float: 'view'; host: HTMLElement; anchor?: PluginFloatAnchor }
  | { float: 'space' | 'window'; anchor?: PluginFloatAnchor }

/** Options for `ctx.workspace.open` (2.13.8+). Fallback rules when the view's `forms` leave the asked-for look out:
 *  1. Docked: the place decides the look (left / right = 'side'); `form` is ignored. Unsupported → the next place on the ladder
 *     (main → right → bottom; left / right → main → bottom; bottom → right → main); a host without a bottom panel uses right.
 *     A view that supports only 'mini' floats over the current Space instead.
 *  2. Floating: `form` defaults to 'mini' ('side' / 'bottom' count as 'main'). 'mini' unsupported → 'main'; 'main' (the view
 *     itself) unsupported → 'mini'. The Mini look shows `forms.mini.view` when set, otherwise the view itself. */
export interface PluginOpenOptions {
  /** Alternative to layer/form. Omit both for the user's default link behavior. */
  mode?: 'preview' | 'current' | 'newTab' | 'split' | 'newWindow'
  /** Pass the click so Cmd/Ctrl+click overrides the requested placement. */
  event?: { metaKey?: boolean; ctrlKey?: boolean }
  layer?: PluginOpenLayer
  form?: PluginViewForm
  /** Which one of this view (Mini windows and floating cards): the same view + key opens the one already there and gives it
   *  the new params; another key opens another. Params never count as identity. */
  key?: string
  /** Title of the Mini / Floating Panel / floating card; defaults to the view's title. */
  title?: string
  /** Size in logical pixels. 'bare' (2026-11-26+): the window / card size; default 160 × 160. A desktop window is clamped to half
   *  the screen's work area. 'main': the Floating Panel window size; in the in-window float layer (2026-12-18+) the card size,
   *  default 640 × 480, kept inside the layer's free area when the window is smaller. Older hosts ignore it there. */
  size?: { width?: number; height?: number }
}

/** What `ctx.workspace.open` resolves to. `layer` / `form` say where it actually went after the fallback rules.
 *  `close` is there for docked views and floating cards (not for the desktop windows). */
export type PluginOpenResult =
  | { ok: true; layer: { dock: PluginViewLocation } | { float: 'desktop' | 'view' | 'space' | 'window' }; form: PluginViewForm; close?(): void }
  | { ok: false; reason: 'unknown-view' | 'unsupported' | 'unavailable' | 'limit' | 'disabled'; limit?: number }
/* Desktop windows ('bare' + { float: 'desktop' }, 2026-11-26+): `{ ok: true, layer: { float: 'desktop' }, form: 'bare', close }`.
 * Falls back to `{ float: 'window' }` (a bare card in the window) on Web / phones, without the `desktopWindow` capability, or when
 * the person said no. 'limit' = this plugin already has 3 desktop windows. The same key already open = nothing happens (no focus,
 * no flicker; new params are handed to the view). Only the main window opens them: called from a Mini or a detached window it
 * resolves ok if the window is open, 'unavailable' if not. */

export interface PluginFloatingPanelOptions {
  title?: string
  params?: Record<string, unknown>
  width?: number
  height?: number
  minWidth?: number
  minHeight?: number
}

export interface PluginMiniPanelOptions {
  title?: string
  params?: Record<string, unknown>
  /** Relative id of this plugin's full-size destination; defaults to viewId. */
  mainViewId?: string
  mainViewParams?: Record<string, unknown>
  /** Identity of the thing shown (2.13.8+). Several Mini windows can be open at once: calling again with the
   *  same viewId and key focuses the open window and updates its params; a different key opens another window.
   *  Without key there is one window per viewId (what older hosts did with every call). Older hosts ignore it. */
  key?: string
}

/** One row in a plugin list source. The list stays a flat array; hierarchy is optional and expressed
 *  with `parent` (2026-10-10+, feature-detect with `ctx.listCapabilities?.includes('tree')`). */
export interface ListItem {
  /** Stable key within the source (dedupe / React key). */
  key: string
  title: string
  /** Optional static section header; items sharing a group render under one collapsible section.
   *  Ignored when the source declares `groups()` — those are selectable filters, not sections. */
  group?: string
  /** Optional dim text on the right (count, date, status). */
  hint?: string
  /** Optional second line under the title (2026-10-13+): one dim line, cut with an ellipsis — who it is
   *  from, a first sentence, a status. Rows without it stay one line high. Plain text only. Folder rows
   *  ignore it. Older hosts ignore the field and draw the one-line row, so nothing needs feature-detecting. */
  subtitle?: string
  /** Leading icon, by name from the host icon vocabulary (same table as manifest icons —
   *  keys are [a-z0-9-]; unknown names fall back to the generic row icon). Use it to keep
   *  per-item recognisability (e.g. one icon per source platform) inside the shared row UI. */
  icon?: string
  /** Optional image URL for the leading icon (e.g. a platform favicon) — wins over `icon`,
   *  and the host falls back to `icon` if it fails to load. Older hosts ignore the field
   *  and just render `icon`, so always set both. */
  iconUrl?: string
  /** Show the shared unread dot on the leading icon — the same marker unread chat sessions get
   *  (2026-09-11+, added when the built-in inbox moved into the workspace sidebar). Older hosts ignore it. */
  unread?: boolean
  /** Key of the row this one sits under (2026-10-10+). The host nests it, in array order, beneath that
   *  row and draws the same folder tree as the notes sidebar. A parent that is missing, points at itself
   *  or forms a cycle puts the row back at the top level. Search results are shown flat. Older hosts
   *  ignore the field and render every row at one level, folders included — only emit `parent` and
   *  folder rows when `ctx.listCapabilities?.includes('tree')`. */
  parent?: string
  /** 'folder' = a container row (2026-10-10+): clicking it folds or unfolds its children instead of
   *  calling `open()`, and it may be empty. The host remembers which folders are open; folders start
   *  closed and the one holding `activeKey()` is opened for you. `icon` overrides the folder glyph.
   *  A `primary` action from `itemMenu(folder)` is drawn as the `+` button on the row. */
  kind?: 'folder'
  /** Folder rows only (2026-10-31+, feature-detect with `ctx.listCapabilities?.includes('folderOpen')`):
   *  clicking the name calls `open()` and unfolds the row, and only the leading arrow folds it. The row
   *  highlights when it is `activeKey`. Use it when a folder is also a thing to select, like a parent tag.
   *  Older hosts ignore the field and the click only folds, so keep a child row for them. */
  opensOnClick?: boolean
  /** Folder rows only (2026-10-14+): 'group' draws a top-level folder as a group head — the taller
   *  first-level row the Tangu sidebar uses for agents and projects: a 30px lead (`iconUrl` as a round
   *  avatar, else `icon` in a tile, else the first letter of the title), the title with a fold arrow, and
   *  `hint` as a count pill. Rows inside it give up their own icon (the head already says whose they are;
   *  only the unread dot stays), and the host lists five at a time behind "View more". Use it when the
   *  folders are *who or what the rows belong to* (senders, accounts) rather than a file tree. On a phone
   *  a source whose only folders are group heads keeps the full-screen list layout (swipe, main button).
   *  Its fold state lasts until the app restarts, see `defaultOpen`. Nested folders draw the plain folder
   *  row, and so do hosts without `ctx.listCapabilities?.includes('group')` (folded, rows with their icons). */
  folderStyle?: 'group'
  /** Group heads only (2026-10-14+): unfold this group without the user asking, e.g. while it holds
   *  something unread. The host opens the group each time the flag turns on, including after the user
   *  folded it; while the flag stays on, the user's own fold wins. Without it a group starts folded. */
  defaultOpen?: boolean
  /** Let the user drag this row onto other rows of the same list (2026-10-10+). Needs
   *  `drop.accepts` to include 'items'; the drop arrives in `drop.onDrop` as `{ items }`. */
  draggable?: boolean
  /** Let the user rename this row in place (2026-10-10+). Needs the source to declare `rename`; the
   *  host adds the menu entry, draws the input and hands the new title to `rename()`. */
  renamable?: boolean
}

/** A selectable filter row (≈ a folder). The host owns which one is active and passes the
 *  selection back through `items()` — the plugin stays stateless about the UI. */
export interface ListGroup {
  key: string
  title: string
  /** Leading icon by vocabulary name (same as ListItem.icon); defaults to a folder glyph. */
  icon?: string
  /** Shown right-aligned; the plugin computes it (the host does not count for you). */
  count?: number
}

/** A button the host renders for a list source (top bar, group header, or context menu). */
export interface ListAction {
  id: string
  /** String, function or `{ zh, en }` (2026-10-26+; see PluginText) — the latter two follow a language switch. */
  label: PluginText
  /** Keep this action in the compact toolbar; remaining actions live in its menu.
   *  When omitted by every action, the host keeps the first action visible. Older hosts ignore it. */
  primary?: boolean
  /** Irreversible action (delete, remove…): the host paints it in the danger color in every menu it
   *  lands in (2026-09-25+). Presentation only — confirming stays the plugin's job inside `run()`.
   *  Older hosts ignore it. */
  danger?: boolean
  /** A name from the icon vocabulary (same names as `ListItem.icon`; 2026-10-13+). The host needs it wherever an
   *  action is drawn as an icon-only button: on a phone, a row's actions sit behind a left swipe as round icon
   *  buttons, and the source's primary action is the list's main button; on a desktop the same row actions show
   *  as icon buttons at the end of the row while the pointer is over it (2026-10-14+), next to the "more" menu
   *  that lists every action by name. An action without an icon is left out of both (it stays in the row's
   *  menu); a primary action without one gets a plus sign.
   *  Give paired actions (read / unread, archive / unarchive) each their own icon. Older hosts ignore the field. */
  icon?: string
  run(): void
}

/** A list source a plugin can contribute to the unified workspace sidebar (View 基座 P2).
 *  The host renders it with the same UI as the built-in session/note lists and wires it into
 *  the sidebar's auto mode: a view registered with `workspaceSource` pointing at this source
 *  makes the sidebar switch to this list whenever that view is the active main view.
 *  Registered as `plugin:<pluginId>:<sourceId>`; disappears when the plugin is disabled. */
export interface ListSourceContribution {
  /** Opt in to Intelligent UI (2026-10-09+). Host renders items/subscribe/open using
   * its native list surface; no model-generated DOM or actions. Relative viewId opens
   * this plugin's full view. English description is discovery metadata, max 400 chars.
   * Data stays live in the client; no records are sent to the model by this declaration. */
  intelligent?: { description: string; viewId: string }
  /** Source id, unique within the plugin (kebab-case recommended). */
  id: string
  /** Source name shown in the workspace selector and search label. A function or `{ zh, en }` (2026-10-26+) follows
   *  a language switch; a string is frozen when you register (older hosts take strings only). */
  title: PluginText
  /** What the list says when it has no rows (2026-10-26+). On a desktop the sidebar then writes nothing while one of
   *  your own Spaces is open — your main view explains the empty state (draw the same one with
   *  `ctx.ui.mountEmptyState`); on a phone, where the list is the whole page, the host draws this empty state in it.
   *  Without it the list says "Nothing here yet". Older hosts ignore it. */
  empty?: PluginEmptyState
  /** Current items snapshot, already filtered by the host-owned search text and selected group.
   *  Called on every render — keep it cheap (cache inside the plugin). */
  items(filter?: { query?: string; group?: string }): ListItem[]
  /** Notify the host when items() changed. Return an unsubscribe. */
  subscribe(cb: () => void): () => void
  /** Stable key of the item currently open in the main view. The host applies its shared `active`
   *  row state; notify the subscriber when this value changes. Keep this synchronous and cheap. */
  activeKey?(): string | null
  /** Open one item (the plugin decides what that means — usually ctx.openView / ctx.app.openFile). */
  open(item: ListItem, opts?: { newTab?: boolean }): void
  /** Render the shared search box above the list; the text arrives via `items({ query })`. */
  search?: boolean
  /** Selectable categories/folders. The host collects them in a menu with an "all" option, tracks the
   *  selection, and passes it back via `items({ group })`. */
  groups?(): ListGroup[]
  /** List actions; one primary action stays visible and the rest are collected in a menu. */
  actions?: ListAction[]
  /** Group-management actions (e.g. "New folder"), collected in the shared actions menu. */
  groupActions?: ListAction[]
  /** Right-click menu for one row (e.g. "Move to…", "Delete"). */
  itemMenu?(item: ListItem): ListAction[]
  /** Drop target support. **The plugin decides**: omit and the list takes no drops at all (today's
   *  behaviour). The host owns hit-testing and the highlight, and hands over the resolved target —
   *  a group row, an item row, or the list background (neither field set = the selected group).
   *  `accepts` gates which payloads light up: 'files' = OS files (given as File[]), 'paths' = in-app
   *  path drags such as rows from the file tree (given as absolute host paths).
   *
   *  'items' (2026-10-10+, feature-detect with `ctx.listCapabilities?.includes('items')`) = rows of
   *  this same list marked `draggable`, given as their keys. Such a drop always lands on a row and
   *  carries `target.position`: 'before' / 'after' that row (reordering) or 'into' a folder. The host
   *  never moves anything itself — apply the move and notify the subscriber. `canDrop` is asked while
   *  the pointer moves (keep it synchronous and cheap); return false to refuse a spot, and the host
   *  tries the next sensible one (e.g. 'before' when 'into' is refused) before showing no target.
   *  A row is never offered itself or its own descendants. */
  drop?: {
    accepts: Array<'files' | 'paths' | 'items'>
    onDrop(payload: { files?: File[]; paths?: string[]; items?: string[] }, target: ListDropTarget): void | Promise<void>
    canDrop?(payload: { items: string[] }, target: ListDropTarget): boolean
  }
  /** Rename a row marked `renamable` (2026-10-10+, feature-detect with
   *  `ctx.listCapabilities?.includes('rename')`). The host owns the menu entry, the input and the
   *  keys (Enter commits, Escape cancels, F2 starts); you get the trimmed, changed, non-empty title.
   *  Apply it and notify the subscriber — the row keeps its old title until `items()` says otherwise. */
  rename?(item: ListItem, title: string): void | Promise<void>
}

/** Where a drop landed in a plugin list. `position` is set for 'items' drops only. */
export interface ListDropTarget {
  group?: string
  item?: ListItem
  position?: 'before' | 'after' | 'into'
}

/** A custom file type a plugin owns end-to-end (like the built-in Excalidraw whiteboard): its own tree
 *  icon, a dedicated editor view opened when the file is clicked, and — paired with registerEmbedRenderer —
 *  an inline `![[file.ext]]` block. Declare the SAME suffixes in manifest `fileExtensions`, so the main
 *  process keeps these files out of the note/page list (its compiler would otherwise rewrite = corrupt them).
 *  The host opens one shared engine view (`amadeus-plugin-file`) that re-derives the type from the file path
 *  at mount time — so a plugin loading after boot still works. */
/** Per-mounted-file access. External PDFs permit reads of the source and reads/writes
 * of .<filename>.annot.json (plus timestamped .broken-* recovery copies) only. */
export interface PluginFileIO {
  /** Native Save As for an annotated copy; cancel returns null. Never overwrites the source. */
  saveCopy?(name: string, bytes: Uint8Array): Promise<string | null>
  readBytes(path: string): Promise<Uint8Array | null>
  writeBytes(path: string, bytes: Uint8Array): Promise<void>
}

export interface FileTypeContribution {
  /** Type id, unique within the plugin (kebab-case recommended). */
  id: string
  /** File suffixes this type claims, e.g. ['.mindmap.md']. Case-insensitive suffix match; keep in sync
   *  with the plugin's manifest `fileExtensions`. */
  extensions: string[]
  /** 文件树上的图标。同 SlashContribution.icon:优先写图标词表里的名字(画 SVG),
   *  没命中就当字形(emoji,渲染方式同 frontmatter 的 `icon:`)。 */
  icon?: string
  /** Optional display label for the type. The file view titles its tab by the file's basename; this is a
   *  fallback (used when the basename is empty). */
  title?: string
  /** frontmatter keys this type OWNS on its files (e.g. ['canvas'] for the canvas geometry key).
   *  The host hides them from the note properties panel on matching files — they're plugin data,
   *  hand-editing corrupts the view and a plain note has no such keys. Hidden ≠ droppable: the
   *  panel still round-trips them verbatim on every properties edit. (2026-08-14) */
  fmKeys?: string[]
  /** Take over a built-in file type (2026-10-05+). Only meaningful for the overridable built-in
   *  suffixes — currently just `.pdf`. With `override: true`, opening such a file (tree click,
   *  `ctx.app.openFile`, recent items) mounts this view; the built-in reader stays as the fallback
   *  (plugin disabled or uninstalled → built-in again, and the tree's context menu always offers
   *  "Open with the built-in reader"). Without it the suffix is refused as before.
   *  The user picks who opens the type in Settings → Plugins → Default openers (Automatic / built-in
   *  reader / a specific plugin); Automatic gives it to the first enabled plugin that overrides it.
   *  The built-in reader is read-only and reloads when the file changes, so what you write with
   *  `ctx.app.writeBytes` shows up in an already-open built-in tab.
   *  Jumps that carry a page or quote (`[[x.pdf#page=3]]`, chat citations) open your view too and hand
   *  you the location through `file.onGoto` (see `mount`) — subscribe, or the file just opens where your
   *  view opens it. Hosts up to 2.13.2 sent such jumps (and plain `[[x.pdf]]` note links) to the built-in
   *  reader instead. Not taken over: `![[x.pdf]]` embeds, and the explicit "Open with the built-in
   *  reader" entries.
   *  ⚠️ Binary types get no page surface: `file.surface.loadPage` refuses non-`.md` paths. Read the
   *  file with `ctx.app.readBytes?.()` and save with `ctx.app.writeBytes?.()`.
   *  Other built-in suffixes (`.excalidraw.md`, `.db`, images) cannot be overridden. Older hosts
   *  ignore this field and return `false` from registerFileType — stand down as documented there. */
  override?: boolean
  /** Opt in to files outside the vault on desktop. Use file.io for the source; ctx.app remains vault-scoped.
   * Only suffixes the host can bridge are opened outside the vault: `.pdf` (read the source, write only its
   * annotation sidecar, save a copy with `saveCopy`) and `.docx` / `.xlsx` / `.pptx` (read-only: `writeBytes`
   * rejects, no `saveCopy`; reads over the host's size cap reject). Any other suffix outside the vault opens in
   * the host's built-in preview. Older hosts ignore this field. */
  external?: boolean
  /** Build the editor for one file into the host element; called once per opened instance. Return a
   *  cleanup (flush/save-on-close, clear timers here). Read/write the file via ctx.app.readFile/writeFile.
   *  `file.surface` (2026-08-14, when present): a per-view page surface scoped to this tab — prefer it
   *  over ctx.app's active-page model so the view coexists with the note editor.
   *  `file.extendView` (when present): owner-scoped temporary panel, including detached file windows.
   *  Feature-detect; revoked on navigation, close or plugin disable. Use it for contextual chat/details.
   *  `file.onGoto` (2026-10-11, when present): subscribe to "land here" requests — a link or chat
   *  citation that points at a place inside the file. If the open that created this view carried a
   *  location, the callback gets it once right after you subscribe (asynchronously, never inside the
   *  `onGoto()` call); later requests for the already-open view arrive the same way, without a remount.
   *  The file may still be loading when it fires — hold the target until you can scroll. Returns an
   *  unsubscribe; the host also drops the subscription when the view closes. */
  mount(
    el: HTMLElement,
    file: {
      filePath: string; io?: PluginFileIO; surface?: PluginPageSurface; extendView?: ExtendViewController; onGoto?: (cb: (target: FileGotoTarget) => void) => () => void
      /** Open **this** file with the operating system's default app (2026-12-19+, desktop). Use it for a fallback button
       *  when your view cannot show the file (damaged, macro-enabled, encrypted). Bound to this file: it takes no path.
       *  Only `.pdf` / `.docx` / `.xlsx` / `.pptx` are handed to the system (checked by the host on the real target, so
       *  claiming another suffix does not make it openable); vault files must resolve inside the vault. Resolves true
       *  only when the system accepted the request, false otherwise and after the view closed. Offered only for a
       *  desktop local vault: absent on web, mobile, a desktop online vault and older hosts — hide the button then. */
      openWithSystem?: () => Promise<boolean>
    },
  ): (() => void | Promise<void>) | void
}

/** A place inside a file that a link or citation points at (`[[x.pdf#page=3]]`). Only PDFs carry one today. */
export interface FileGotoTarget {
  /** 1-based page number. */
  page: number
  /** Text to find and highlight on that page (chat citations quote the passage they cite). */
  quote?: string
}

/** A "New …" file-creation entry a plugin contributes to the file tree's right-click menu (root + folder
 *  submenus), sitting alongside the built-in 新建笔记 / 新建多维表 / 新建白板. The host renders `icon`+`label`;
 *  on click it calls `run(parentFolder)` where parentFolder is the clicked folder's vault-relative path
 *  ('' = vault root). The plugin creates its file there (ctx.app.writeFile) and opens it (ctx.app.openFile).
 *  Pairs naturally with registerFileType so the new file gets its own icon + dedicated view. */
export interface FileCreatorContribution {
  /** Creator id, unique within the plugin. */
  id: string
  /** Menu label, e.g. '新建思维导图'. */
  label: string
  /** 标签前的图标。同 SlashContribution.icon:优先写图标词表里的名字,没命中就当字形。 */
  icon?: string
  /** Create the file inside `parentFolder` (vault-relative, '' = root) and open it. Invoked on menu click.
   *  Return the promise when the work is async — the host awaits it and toasts on failure; a bare `void`
   *  return means a rejected creation would fail silently after the menu closes. */
  run(parentFolder: string): void | Promise<void>
}

/** Which host template flow is running (TemplateProcessorContribution.process, 2026-11-16+).
 *  - `'insert'`: the user picked a template in the host template picker; it goes in at the cursor of `targetPath`.
 *  - `'daily'`: today's daily note was just created and gets the daily-note template.
 *  - `'new-note'`: reserved for a "new note from template" flow; this host does not emit it yet. */
export type TemplateFlowKind = 'insert' | 'daily' | 'new-note'

/** Hook into the host's own templates (ctx.registerTemplateProcessor, 2026-11-16+) instead of shipping a second
 *  template picker. Older hosts lack it: `ctx.registerTemplateProcessor?.(…)`. */
export interface TemplateProcessorContribution {
  /** Unique within the plugin. Registering the same id again replaces the earlier processor. */
  id: string
  /** Shown to the user, e.g. "Templater". */
  name: string | (() => string)
  /** Extra vault-relative template folders listed in the host template picker, next to `templates/`.
   *  Duplicates are merged; absolute paths and paths that leave the vault (`..`) are ignored. Asked each time the
   *  picker opens; a call that throws or takes longer than 2 seconds adds nothing. */
  folders?(): string[] | Promise<string[]>
  /** Runs before the host's own `{{date}}` / `{{time}}` / `{{title}}` substitution, on the template file's raw text
   *  (frontmatter included). Processors run in registration order, each getting the previous one's output. Return the
   *  processed text, or null to leave it unchanged. May prompt the user (no time limit). Throwing aborts that insert
   *  with a host toast naming the plugin; nothing is written. If your plugin is disabled or reloaded while this is
   *  pending, the host stops waiting and treats it as unchanged. If the library, pane or note changed meanwhile, nothing
   *  is inserted. */
  process(source: string, info: { templatePath: string; targetPath: string; kind: TemplateFlowKind }): string | null | Promise<string | null>
}

/** Fill a brand-new empty note before it is written (ctx.registerNoteBirth, 2026-11-16+). Older hosts lack it:
 *  `ctx.registerNoteBirth?.(…)`; there, fall back to `ctx.app.onVaultEvent` + `writeFile` and expect the open editor
 *  not to see your write (its next save keeps the user's text and moves yours into a conflict copy). */
export interface NoteBirthContribution {
  /** Unique within the plugin. Registering the same id again replaces the earlier provider. */
  id: string
  /** Asked before the host writes a new empty note created by the user: "New note" (sidebar, command, ⌘N, new-tab
   *  page), "New note" in a folder, a child note, creating a note from the quick switcher, confirming an unresolved
   *  [[link]], and today's daily note when no daily-note template is set. `ctx.app.createPage()` is the same "New note"
   *  command, so it is asked too (including your own provider). Not asked for files plugins write themselves
   *  (`writeFile`, `writeBytes`, file creators), rows added to a notes database, or files arriving via sync.
   *  Return the note's initial Markdown, or null to pass. Providers are asked one at a time in registration order;
   *  the first non-null answer is written as the note's content in the same write that creates it, so the editor
   *  opens on it. May prompt the user: after a moment the host shows "<plugin> is preparing this note…" with
   *  Cancel. Cancel, or no answer within 10 minutes, creates the note empty as before; a provider that throws is
   *  skipped (with a toast naming the plugin). Switching library while waiting stops the ask and the note is not
   *  created (with a toast). `signal` aborts once the host stops waiting for you (Cancel, time-out, library switch, your
   *  plugin disabled, or the note was created): close your prompt then; a late answer is ignored. The note itself is
   *  never lost or blocked. While one ask is pending, another new note (including one your `initial` creates) is born
   *  empty. If the person moved to another pane or note while waiting, the note is created but not opened (for "New
   *  note" a notice offers Open; a child note's link is still inserted). */
  initial(info: { path: string; folder: string; signal?: AbortSignal }): string | null | Promise<string | null>
}

/** An inline renderer for a `![[target]]` transclusion whose target this plugin recognises (typically its
 *  own file type). Consulted before the built-in file-card fallback, so `![[x.mindmap.md]]` renders as a
 *  live preview instead of a generic "open file" card. */
export interface EmbedRendererContribution {
  /** Renderer id, unique within the plugin. */
  id: string
  /** True if this renderer handles the embed target (the inside of `![[…]]`; pipe/anchor already split off). */
  match(target: string): boolean
  /** Render the embed (read-only preview) into the host element; return a cleanup.
   *  `showSource()` flips this block into its raw `![[…]]` source line for editing; it re-renders
   *  once the caret leaves. The host already draws a hover `</>` button for every embed block —
   *  call this only if you want a second entry point inside your own UI (a menu item, a hotkey).
   *  Optional: older hosts don't pass it, so always call as `embed.showSource?.()`. */
  mount(
    el: HTMLElement,
    embed: { target: string; pagePath: string; showSource?: () => void },
  ): (() => void) | void
}

/** Where a tool result card shows: `inline` = a card in the chat, under the reply; `desk` = straight into the Agent Desk
 *  (half width), leaving a placeholder card in the chat. */
export type ToolResultSurface = 'inline' | 'desk'

/** What a tool result card gets for one finished call (second argument of ToolResultRendererContribution.mount).
 *  Read-only data plus two narrow actions. There is no way to write files or send a message from here: changes go
 *  through your own commands or engine tools. */
export interface ToolResultCall {
  /** Tool call id (stable across reloads; the host keys `state` by it). */
  id: string
  /** Tool name as the model called it. */
  tool: string
  /** Parsed JSON arguments (the raw string when they are not valid JSON). */
  args: unknown
  /** The tool's result text, as the model saw it. */
  result: string
  /** Where this mount lives. The same renderer is mounted again when the person moves the card (chat ↔ Desk). */
  surface: ToolResultSurface
  /** View state that should survive a move (scroll, zoom, selection): `set` it as it changes, `get` it on mount.
   *  In memory only (gone after an app restart). */
  state: { get(): unknown; set(value: unknown): void }
  /** Attach `text` as a quote card above the chat input, the same as selecting text in a reply and pressing Quote.
   *  It is not sent; the person decides. */
  quote(text: string): void
}

/** A native result card for a tool **your own engine half registered** (ctx.registerToolResultRenderer, 2026-10-19+).
 *  Finished, successful calls of that tool show your card instead of the generic one-line tool record; while the call
 *  runs, when it fails, when `mount` throws, or while your plugin is disabled or reloading, the generic record shows.
 *  A tool your bundle's engine plugins did not register (a core tool, another plugin's tool) is never handed to you —
 *  except that signed official Forsion plugins may draw two core tools (2026-10-28+): `publish_web_page` and
 *  `forsion_account`. The host keeps that list; it cannot be extended from a plugin. */
export interface ToolResultRendererContribution {
  /** The engine tool name, exactly as your engine half registered it. */
  tool: string
  /** Narrow which calls get your card (2026-10-28+): return false and that call keeps the generic record, as if you
   *  had not registered. Gets the parsed arguments. Throwing counts as false. Older hosts ignore it. */
  match?(call: { tool: string; args: unknown }): boolean
  /** Default `inline`. `desk` = straight into the Agent Desk; falls back to `inline` where there is no Desk (phone, Web
   *  without Desk, Desk turned off). The person can move the card either way afterwards. */
  surface?: ToolResultSurface
  /** Card name in the chat, the placeholder and the Desk capsule. Default: the tool name. Pass a function to follow
   *  the interface language. */
  title?: string | (() => string)
  /** Render into the host element (themed, no frame of its own needed); return a cleanup. Called again on every move
   *  (the old mount is cleaned up first) — restore view state from `call.state`. */
  mount(el: HTMLElement, call: ToolResultCall): (() => void) | void
}

/** Where a widget is showing (2026-12-19+). `chat` = under a reply, `desk` = in the Agent Desk, `cards` = the chat's card
 *  rail, `dashboard` = a dashboard card, `home` = a Home column or the Home row. */
export type WidgetSurface = 'chat' | 'desk' | 'cards' | 'dashboard' | 'home'

/** One tool call as a widget's `tools[]` entry sees it. */
export interface WidgetToolCall {
  /** The engine tool name. */
  tool: string
  /** Parsed JSON arguments (the raw string when they are not valid JSON). */
  args: unknown
  /** The tool's result text, as the model saw it. */
  result: string
}

/** "A successful call of this tool shows this widget" (WidgetContribution.tools). Like result cards, only tools your own
 *  bundle's engine half registered count; while the plugin list is not loaded the call keeps the generic record. */
export interface WidgetToolBinding {
  /** The engine tool name, exactly as your engine half registered it. */
  tool: string
  /** Narrow which calls show the widget. Throwing counts as false. */
  match?(call: WidgetToolCall): boolean
  /** The widget's params for this call: plain JSON (strings, numbers, booleans, null, arrays, objects; 4 levels deep,
   *  1 KB as JSON). Put ids in here, not content: params are what a pin stores, and pins must follow the object, not
   *  copy it. Return null (or throw) and the call keeps the generic record. The same params in one reply show one widget
   *  (the last call). */
  params(call: WidgetToolCall): Record<string, unknown> | null | undefined
}

/** What a widget face gets each time it is mounted (second argument of WidgetContribution.mount). */
export interface WidgetMountContext {
  /** The params this widget instance was made with (a frozen copy). They may come from a synced dashboard file:
   *  validate them before you use them (id format and so on). */
  params: Readonly<Record<string, unknown>>
  /** Where this mount lives. The host mounts again on every move; clean up in the returned function. */
  surface: WidgetSurface
  /** The card size where the place has named sizes (`sm` … `full` on dashboards; `md` on a Home drawn by
   *  a home plugin, 2026-12-19+); `auto` everywhere else. Lay out
   *  with CSS (container queries), not with this value alone. */
  size: 'auto' | 'sm' | 'md' | 'wide' | 'lg' | 'full'
  /** The tool call this widget came from, only on `chat` and `desk`. Pinned copies have none: read the object again. */
  call?: ToolResultCall
  /** View state that survives a move (in memory only). Keyed by the widget instance. */
  state: { get(): unknown; set(value: unknown): void }
  /** Tell the host the object behind this widget was deleted: the host marks the card "Deleted" and, where it is
   *  pinned, offers to remove it. Call it only when your own read answered "this is gone" — never for a failed or
   *  slow read (that is "can't read it right now", which keeps the card as it is). */
  markDeleted(): void
}

/** A widget a plugin draws itself (ctx.registerWidget, 2026-12-19+). One registration, many places: it joins the host's
 *  widget catalog, shows under a reply when one of its `tools` calls succeeds, and can be pinned from there to the
 *  chat's card rail, a dashboard or Home. A pin stores a reference (plugin id + widget id + params), not a snapshot.
 *  While your plugin is disabled, reloading or not installed, the chat shows the generic tool record and pinned copies
 *  keep their place with a placeholder. Removed automatically when your plugin is disabled or reloaded. */
export interface WidgetContribution {
  /** Unique within your plugin: lowercase letters, digits and `-`, up to 48 characters. Changing it orphans pins. */
  id: string
  /** Name in the widget library and card heads. Give `{ zh, en }` or a function to follow the interface language. */
  title: string | { zh: string; en?: string } | (() => string)
  /** Sizes a dashboard may give the card (default `md`, `wide`, `lg`, `full`). */
  sizes?: ReadonlyArray<'sm' | 'md' | 'wide' | 'lg' | 'full'>
  /** Tool calls that show this widget in chat. */
  tools?: readonly WidgetToolBinding[]
  /** List the widget in the dashboard and Home libraries, placed with these params. Leave it out for widgets that only
   *  make sense for one object (they are pinned from chat instead). */
  library?: { params?: Record<string, unknown> }
  /** The drawn face: draw into the host element (themed, framed by the host) and return a cleanup. Throwing in chat keeps
   *  the generic record; elsewhere the host shows a placeholder. Optional since 2026-12-19: give `mount`, `data` or both.
   *  Hosts before 2026-12-19 only know `mount` — to support them, give `mount` too or set `minAppVersion`. */
  mount?(el: HTMLElement, ctx: WidgetMountContext): (() => void) | void
  /** The data face (2026-12-19+): return plain JSON in one of the host's layouts (`WidgetData`) and the host draws it —
   *  no DOM. Used where a drawn face does not fit: small dashboard cards and the phone app prefer it, chat and larger
   *  cards fall back to it when there is no `mount`, and system desktop widgets use only this. May return a Promise.
   *  Called when the card is mounted, on `ctx.widgets.invalidate(id)`, and when the window comes back after 30 s or more;
   *  one call in flight per instance, size and place. Throwing, an invalid value or no answer within 10 s shows
   *  "Can't read it right now" and keeps the last good value — it never counts as empty. Return `{ deleted: true }` only
   *  when your own read answered "this is gone" (same as `markDeleted()`). */
  data?(p: WidgetDataParams, opts: { signal: AbortSignal }): unknown
  /** System desktop widgets show only the title and "N items" for this widget (default false). In the app it shows as
   *  usual. */
  private?: boolean
}

/** What WidgetContribution.data gets (2026-12-19+). */
export interface WidgetDataParams {
  /** The same frozen copy `mount` gets. Validate before use. */
  params: Readonly<Record<string, unknown>>
  /** Small / medium / large. Dashboard `sm` = s, `md` / `wide` = m, `lg` / `full` = l; chat and the card rail ask for m. */
  size: 's' | 'm' | 'l'
  /** Where it will be drawn; `system` = a system desktop widget (macOS first). */
  surface: WidgetSurface | 'system'
}

/** Fields every data-face layout may carry. All text is plain (never parsed as Markdown). */
export interface WidgetDataCommon {
  /** Bump only when a later host documents a new version of this layout; hosts draw "Update Forsion to show this" for
   *  versions they do not know. Default 1. */
  layoutVersion?: number
  /** Where a click goes. Only `forsion://` links; anything else is dropped. Without one, a click does nothing (a
   *  manifest card opens its `space`). */
  url?: string
}
/** `list`: the same rows as a manifest list card (`ctx.widgets.provide`), cut to the size the same way. */
export interface WidgetDataList extends WidgetDataCommon {
  layout: 'list'
  rows: Array<{ id?: string; title: string; time?: string; meta?: string; tone?: 'accent' | 'warn' | 'muted'; done?: boolean; now?: boolean; group?: string; url?: string }>
  footer?: string
  empty?: string
}
/** `stat`: one big number and a line. `value` is a string — format it yourself (`'1,204'`, `'3.5'`). */
export interface WidgetDataStat extends WidgetDataCommon {
  layout: 'stat'
  value: string
  unit?: string
  label: string
  /** A short change line (`'+3 vs last week'`), drawn in the signal color; `tone: 'warn'` draws it in the warning red
   *  (same as list rows). */
  delta?: string
  tone?: 'accent' | 'warn' | 'muted'
}
/** `progress`: a bar (a ring on the small size). */
export interface WidgetDataProgress extends WidgetDataCommon {
  layout: 'progress'
  done: number
  total: number
  label: string
  /** One more line on the large size. */
  meta?: string
}
/** `item`: the summary of one thing (a post, a note, a file). */
export interface WidgetDataItem extends WidgetDataCommon {
  layout: 'item'
  title: string
  text?: string
  source?: string
  time?: string
  /** A picture under your package's `assets/` (full relative path such as `assets/cover.png`, as for `ctx.assets.url`)
   *  or a `data:image/png|jpeg|webp` URL of at most 64 KB. No
   *  external links (they would track the user). Not drawn on the small size or on system desktop widgets. */
  thumb?: string
}
/** The object behind this widget is gone (same as WidgetMountContext.markDeleted). */
export interface WidgetDataDeleted { deleted: true }
export type WidgetData = WidgetDataList | WidgetDataStat | WidgetDataProgress | WidgetDataItem | WidgetDataDeleted

/** One call handed to ToolLabelContribution.describe (2026-11-13+). */
export interface ToolLabelCall {
  /** The engine tool name. */
  tool: string
  /** Parsed JSON arguments (the raw string when they are not valid JSON). */
  args: unknown
  /** The tool result text, when there is one. */
  result?: string
  /** `running` while the call runs, `done` once it finished, `error` when it failed or was cut off. */
  phase: 'running' | 'done' | 'error'
  /** The interface language right now. The host calls `describe` again when it changes. */
  locale: 'zh' | 'en'
  /** Earlier calls of **your own** tools in the same reply, oldest first, at most the 40 closest ones. Use them to
   *  recover names that only an earlier result carried (an app name, a control name). */
  earlier: ReadonlyArray<{ tool: string; args: unknown; result?: string }>
}

/** What a ToolLabelContribution returns for one call. */
export interface ToolLabel {
  /** The whole line, as a sentence in `call.locale` (for example "Clicking “Send” in Chatter"). The host shows it as is:
   *  no plugin name in front, no argument text after it. Keep it short; the host cuts it at 200 characters. */
  text: string
  /** `appBundleId`: show that app's icon in front of the line where the host can resolve it (desktop on macOS);
   *  elsewhere, and while it loads, the usual tool icon shows. */
  icon?: { appBundleId?: string }
}

/** Plain-language lines for your engine half's tools in the chat's process rows (ctx.registerToolLabel, 2026-11-13+).
 *  Claiming works like ToolResultRendererContribution: only tools your bundle's engine plugins registered are handed to
 *  you, and nothing is claimed until the host has the engine's tool list. While a call runs, the folded process row
 *  rolls through each step's `running` sentence; once everything finished the folded row keeps the host's summary and
 *  the expanded list shows each call's `done` (or `error`) sentence. The host works a line out when it first needs
 *  it and again after a reload of the history or a language switch, and keeps the answer in between: `describe` is
 *  called again only when the call itself, its phase, the locale or the earlier calls change. Treat it as a pure
 *  function of `call` — synchronous, cheap, no side effects. If a line also depends on something outside `call`
 *  (a table you fill in later, say), provide `revision`.
 *  Throwing, or returning nothing / an empty `text`, keeps the host's generic line for that call. Contributions are
 *  removed when your plugin is disabled or reloaded. Older hosts do not have it: call `ctx.registerToolLabel?.(…)`. */
export interface ToolLabelContribution {
  /** One engine tool name, or several, exactly as your engine half registered them. */
  tool: string | string[]
  describe(call: ToolLabelCall): ToolLabel | null | undefined | void
  /** Optional. Return a number or string that changes whenever something `describe` reads **outside** `call` changes
   *  (for example a table of app icons you learn later). The host compares it each time it draws a line and calls
   *  `describe` again when it differs; lines already on screen pick the change up on their next render. Keep it
   *  trivial (read a counter). Throwing, or returning anything else, counts as "no revision". */
  revision?(): number | string
}

/** A user-tunable setting a plugin declares. The host draws it on the plugin's settings page
 *  (Settings › Plugin settings › your plugin, 2026-11-18+), in a group named "General", with its own parts: a switch
 *  for `boolean`, a stepper for a `number` with a small `min`–`max` range (otherwise a text field), a text field for `text`.
 *  Values persist to localStorage `plugin.<pluginId>.<key>` — the plugin reads the
 *  same key at use time (poll-loop reads pick changes up next round; no change notification). */
export interface SettingContribution {
  /** Storage key suffix (localStorage `plugin.<pluginId>.<key>`). */
  key: string
  label: string
  type: 'number' | 'boolean' | 'text'
  default: string | number | boolean
  min?: number
  max?: number
  description?: string
}

/** 就绪检查的结果。`unknown` = 这一刻判断不了(离线、未登录、本端没有这个能力)——宿主**不会**把它当成
 *  「没配好」去催用户,只显示灰色的「暂时无法检查」。拿不准就回 unknown,别回 unmet。 */
export type ReadinessState = 'ok' | 'unmet' | 'unknown'

/**
 * 插件自报的就绪检查(2026-09-21+),对应 manifest `onboarding.requires` 里的 `{ kind: 'check', id }`。
 * 宿主看不见的前置条件放这里:远端服务器配没配好、helper 支不支持这台机器的硬件、引擎解释器里有没有某个模块。
 *
 * 宿主只在「用户注意力在场」时调:打开引导卡、点「重新检查」、手动启用插件。**启动期不调** —— 检查可能
 * 打远端(消耗频控配额)或拉起进程。超时(8 秒)按 unknown 处理。
 */
export interface ReadinessContribution {
  /** 与 manifest requires 里的 check id 对应;同 id 重注册即覆盖。 */
  id: string
  /** 引导卡上这一行的文案(插件自己按 ctx.getLocale() 选语言;传函数则每次渲染求值,切语言即时跟上)。 */
  label: string | (() => string)
  /** 返回状态;可附一句 detail 解释为什么(如「服务端未配置 LIVEKIT_URL」)。抛错按 unknown 处理。 */
  check(): Promise<ReadinessState | { state: ReadinessState; detail?: string }>
}

/** 插件自绘的设置面板(2026-08-15,Obsidian `PluginSettingTab` 的对位)。
 *  `registerSetting` 那套「一行一个 number/boolean/text」只够调旋钮;需要列表编辑、多标签页、
 *  内嵌代码编辑器的插件(片段库、规则表)装不下 —— 这里直接给一个裸 DOM 容器,插件自己画。
 *
 *  2026-11-18 起画在插件的设置页(设置 › 插件设置 › 你的插件)里,是「通用」组之后的一个自定义块(宿主给一块空 div,
 *  每个面板一组);插件详情页不再画设置。新写的设置页请用 `ctx.registerSettingsPage`(描述成数据、宿主来画),
 *  这里只留给零件清单外的内容(列表编辑、内嵌代码编辑器)。
 *  ⚠️宿主主题的 CSS 变量在容器上照常可用,但**没有任何样式重置** —— 自己带样式;不许仿 `.settings-*` 宿主类名去冒充宿主设置
 *  (要宿主的样子就在块里用 `ctx.ui.mountSettingsItem`)。 */
export interface SettingsViewContribution {
  /** 本插件内唯一(同 id 重注册即覆盖)。 */
  id: string
  /** 可选小标题;省略则不画标题行。传函数则每次渲染求值(切语言即时跟上,按 ctx.getLocale() 选文案)。 */
  title?: string | (() => string)
  /** 2026-09-28+:挂进设置里的宿主一级页当子页(左栏子项 + 整页正文),不画在插件详情页。
   *  目前只有 'forsion'(「Forsion 云端」,随 Forsion Extend 的主进程半身出现)。只认带主进程半身的首方内置包(locked),
   *  别的插件写了照旧画在详情页;给了 category 就要给 title(左栏子项的文字)。多个子页按注册顺序排,宿主自己的子页在前。 */
  category?: 'forsion'
  /** Optional one-level grouping within the same plugin/category. The parent is the default tab. */
  parent?: string
  /** Parent page's own tab label; defaults to title. Evaluated again after a locale change. */
  tabTitle?: string | (() => string)
  /** Old page IDs that should open this page. Exact registered IDs take priority. */
  aliases?: readonly string[]
  /** Search aliases, in either language. */
  keywords?: string
  /** 详情页打开时调用。返回的函数在面板关闭 / 插件禁用时执行(定时器、订阅、第三方编辑器实例在此收)。
   *  ⚠️同一插件的面板可能被反复挂载卸载(用户来回进出详情页),别把状态放在闭包外的模块级单例里。 */
  mount(el: HTMLElement, context?: { anchor?: string }): void | (() => void)
}

/** The handle `SettingsPageContribution.mount` receives. `update(schema)` replaces the whole description
 *  (same shapes and rules as `ctx.ui.mountSettingsPage`); call it again whenever a value or the language changes. */
export interface PluginSettingsPageSurface {
  update(schema: import('../../../../shared/settingsPage').PluginSettingsPageSchema): void
}

/** Your plugin's settings page, described as data (`ctx.registerSettingsPage`, 2026-11-18+).
 *
 *  Every installed plugin with settings appears under Settings › Plugin settings in the sidebar. Its page is an identity
 *  card the host draws (icon, name, version, source, "Open plugin" when you have a Space, the on/off switch), then your
 *  page: the host mounts it when the page opens and calls the returned cleanup when the page closes, when your plugin is
 *  disabled or reloaded. Inside `mount` call `page.update({ groups })` (or `{ state }`) with the host settings parts —
 *  groups, switch, input, select, segmented, stepper, buttons, meters, states, `custom` blocks. All text comes from you;
 *  pass functions or re-call `update` from `ctx.subscribeLocale` so the page follows the language.
 *
 *  Feature-detect: `ctx.registerSettingsPage?.(…)`; on older hosts keep `registerSettingsView` + `ctx.ui.mountSettingsPage`.
 *  Don't draw imitations of the host's `.settings-*` styles — the parts are the host's. */
export interface SettingsPageContribution {
  /** Unique within your plugin (re-registering the same id replaces it). Default `'main'`. A plugin normally has one. */
  id?: string
  /** Shown as the page section's name where the host lists your pages (search results). Functions re-evaluate on locale change. */
  title: string | (() => string)
  /** Search aliases in either language, space-separated (Settings search finds your page by them). */
  keywords?: string
  /** Called when the page is shown. Return a cleanup: it runs when the page closes, or when your plugin is disabled /
   *  reloaded (the host also drops the page then). Callbacks you gave in `update` are not called after that. */
  mount(page: PluginSettingsPageSurface): void | (() => void)
}

/** 商店左栏里由插件提供的一页(2026-10-05):左栏多一个入口,点开后整页正文归插件画(版式、数据都归插件)。
 *
 *  只认首方内置包(locked)—— 商店左栏不对第三方插件开放,别的插件注册了不显示。
 *  设备页(Unit 页)不显示。挂载 / 卸载的纪律同 SettingsViewContribution.mount。 */
export interface StoreViewContribution {
  /** 本插件内唯一(同 id 重注册即覆盖)。 */
  id: string
  /** 左栏入口的文字,也是页面标题。传函数则每次渲染求值(切语言即时跟上)。 */
  title: string | (() => string)
  /** 页面标题下面那行说明。 */
  description?: string | (() => string)
  /** 左栏分组的小标题;同名的页排进同一组(组与页都按注册顺序),排在「分类」与「管理」之间。省略 → 宿主的缺省组。 */
  group?: string | (() => string)
  /** 入口图标名:'crown' | 'coins' | 'package' | 'sparkles' | 'globe' | 'palette' | 'wrench' | 'bot'。认不出 → 缺省图标,不会把名字当文字画出来。 */
  icon?: string
  mount(el: HTMLElement): void | (() => void)
}

/** 宿主交给编辑器扩展的 ProseMirror 工具箱(2026-08-15)。
 *
 *  外置插件是 `new Function('ctx', code)` 求值的裸 setup 体 —— **没有 import**,自己造不出
 *  `new Plugin({...})`。所以宿主把编辑器底层库递进去,和 Obsidian 把 CodeMirror 递给插件是同一招。
 *  这些就是宿主编辑器自己在用的那一份实例(不是副本),`instanceof` 与 PluginKey 查找都对得上。 */
export interface PmToolkit {
  Plugin: typeof import('@milkdown/kit/prose/state').Plugin
  PluginKey: typeof import('@milkdown/kit/prose/state').PluginKey
  Selection: typeof import('@milkdown/kit/prose/state').Selection
  TextSelection: typeof import('@milkdown/kit/prose/state').TextSelection
  NodeSelection: typeof import('@milkdown/kit/prose/state').NodeSelection
  Decoration: typeof import('@milkdown/kit/prose/view').Decoration
  DecorationSet: typeof import('@milkdown/kit/prose/view').DecorationSet
  Slice: typeof import('@milkdown/kit/prose/model').Slice
  Fragment: typeof import('@milkdown/kit/prose/model').Fragment
  keymap: typeof import('@milkdown/kit/prose/keymap').keymap
  InputRule: typeof import('@milkdown/kit/prose/inputrules').InputRule
  inputRules: typeof import('@milkdown/kit/prose/inputrules').inputRules
}

/** 当前编辑器的来源,不是工作台里最后聚焦的页面。getter 随该实例的 props 更新。 */
export interface EditorExtensionContext {
  pagePath(): string | undefined
}

/** 每个编辑器实例调一次,返回要挂上去的 ProseMirror 插件。旧宿主没有第二参数,插件需 feature-detect。 */
export type EditorExtensionFactory = (
  pm: PmToolkit,
  context: EditorExtensionContext,
) => import('@milkdown/kit/prose/state').Plugin[]

export interface EditorExtensionOptions {
  /** `'high'` = 排在宿主全部插件**之前**,能抢在内置行为前处理按键。
   *
   *  什么时候需要:插件要接管一个宿主已经占用的键(最典型的是 `Tab` —— 宿主用它做列表缩进)。
   *  ⚠️代价与义务:高优先级插件坐在每一次按键的最前面,**不该自己处理的必须返回 false**,
   *  否则整个编辑器的内置行为在它手里静默消失。缺省 `'normal'`(排在宿主之后,只捡没人处理的)。 */
  priority?: 'high' | 'normal'
}

/** DOM-facing options for the host-native floating TOC. The plugin supplies the two surfaces;
 *  the host owns scanning, active-section tracking, navigation, theme, and accessibility. */
export interface PluginFloatingTocOptions extends FloatingTocOptions {
  /** The element that actually scrolls. */
  scrollContainer: HTMLElement
  /** Where headings/items live; defaults to scrollContainer. */
  contentRoot?: HTMLElement
}

/** Tools of the host whiteboard a board layer can be put in. */
export type PluginBoardTool = 'selection' | 'freedraw' | 'eraser' | 'text' | 'rectangle' | 'ellipse' | 'arrow' | 'line'
/** The whiteboard's seven pen presets, by the ids its own pen row uses. Only meaningful with `tool: 'freedraw'`. */
export type PluginBoardPen = 'default' | 'finetip' | 'fountain' | 'marker' | 'highlighter' | 'thick-thin' | 'thin-thick-thin'
/** Whiteboard content. `elements` are the engine's own element objects: store them verbatim (JSON) and
 *  hand them back unchanged — the same objects paste into a `.excalidraw.md` board and back. */
export interface PluginBoardScene {
  elements: readonly unknown[]
  files?: Record<string, unknown>
}
/** Where the scene sits under the layer: a scene point lands at `(point + scroll) * zoom` CSS pixels
 *  from the top-left corner of `el`. */
export interface PluginBoardViewport {
  scrollX: number
  scrollY: number
  zoom: number
}
export interface PluginBoardOptions {
  /** Initial content. Later external changes go through `handle.update({ scene })`. */
  scene: PluginBoardScene
  /** The layer never pans or zooms by itself — you own the viewport and push it in (here and through
   *  `handle.update({ viewport })`), typically from your own scroll container and zoom control. */
  viewport: PluginBoardViewport
  /** Defaults to 'freedraw'. The layer has no toolbar: switch tools through `handle.update({ tool })`. */
  tool?: PluginBoardTool
  /** Defaults to the board's 'default' pen. */
  pen?: PluginBoardPen
  /** Overrides the pen's own colour / width (the engine's stroke width, e.g. 0.5, 1, 2, 4). */
  strokeColor?: string
  strokeWidth?: number
  /** Geometry for newly created shapes only. Omit to preserve the engine default; existing scene elements are unchanged. */
  roundness?: 'sharp' | 'round'
  /** Which theme the strokes are drawn for. Defaults to the host's current mode; pass 'light' when the
   *  surface underneath stays light in dark mode (a PDF page), or the engine recolours the ink. */
  theme?: 'light' | 'dark'
  /** Elements changed (a stroke finished, something erased, an undo). Not called for viewport changes
   *  or for what you pushed in yourself. Debounce your own saving. */
  onChange?(scene: PluginBoardScene): void
  /** The layer takes pointer input but leaves the wheel to you: every wheel / pinch event over it is
   *  handed here untouched (scroll your container, apply your zoom). Without it they are dropped. */
  onWheel?(event: WheelEvent): void
  /** The engine finished loading and the layer accepts input. */
  onReady?(): void
}
export interface PluginBoardHandle {
  /** `scene` replaces the content without going through undo (a reload from disk); the rest are live settings. */
  update(patch: Partial<Pick<PluginBoardOptions, 'scene' | 'viewport' | 'tool' | 'pen' | 'strokeColor' | 'strokeWidth' | 'roundness' | 'theme'>>): void
  /** The current content (deleted elements left out). Before the engine is ready: what you last passed in. */
  getScene(): PluginBoardScene
  undo(): void
  redo(): void
  dispose(): void
}
export interface PluginBoardSvg {
  svg: SVGSVGElement
  x: number
  y: number
  width: number
  height: number
}

/** The text a selection-bar callback is about. `markdown` is only there when the view supplied one. */
export interface PluginSelectionBarSelection { text: string; markdown?: string }

/** One of your view's own tools on the selection bar: an icon button, or a round colour swatch when `color`
 *  is set (highlight colours). The host only draws it — what it does is up to `run`. */
export interface PluginSelectionBarTool {
  id: string
  /** Tooltip and accessible name (already in the user's language). */
  title: string
  /** A name from the plugin icon vocabulary. Ignored when `color` is set. */
  icon?: string
  /** Any CSS colour: draws a swatch instead of an icon. */
  color?: string
  /** Draw it as pressed / current. */
  on?: boolean
  /** Optional separate menu trigger. The host passes the actual button anchor; run() remains the primary action. */
  menu?: { title: string; open(sel: PluginSelectionBarSelection, anchor: HTMLElement): void }
  run(sel: PluginSelectionBarSelection): void
}

/** Options of `ctx.ui.mountSelectionBar`. All optional. */
export interface PluginSelectionBarOptions {
  /** Your view's id, letters / digits / `. _ -`. Selection actions see `'<pluginId>:<view>'` as their `view`
   *  (what `scope` lists and `when` receives). Default `'view'`. */
  view?: string
  /** Your view's own tools. They sit on the bar next to the shared actions; which block comes first is a user
   *  setting. Clear the selection (or call `hide()`) in `run` when the tool consumed it. */
  tools?: PluginSelectionBarTool[]
  /** Replace what "Ask Tangu" does (to add a page number, say). `false` removes the button. By default the host
   *  hands the text — plus `source`, if any — to its side chat; hosts without a side chat draw no button. */
  ask?: ((sel: PluginSelectionBarSelection) => void) | false
  /** Where the text comes from: shown as the quote's origin and passed to selection actions as `cx.source`.
   *  `path` is a vault-relative path when the content is a vault file. */
  source?(sel: PluginSelectionBarSelection): { title?: string; path?: string; page?: number } | undefined
  /** Default `true`: the host watches the DOM selection inside the element you passed (bar on mouse-up; gone when
   *  the selection collapses or the user clicks elsewhere; it follows the text when the element scrolls or resizes).
   *  Set `false` when the text lives where the host cannot see it (an iframe, a canvas) and drive the bar with
   *  `show()` / `hide()`.
   *  Watched reading surfaces share the host's continuous line selection paint; native Selection/copy are preserved.
   *  Custom PDF/code-editor layers and coarse pointers retain native paint. `watch:false` keeps custom paint. */
  watch?: boolean
}

export interface PluginSelectionBarHandle {
  /** Show the bar for this text. `rect` is the selection's bounding box in viewport pixels (a `DOMRect` works):
   *  the bar sits centred above it, or below when there is no room.
   *
   *  `getRect` (optional) lets the bar follow the text: the host calls it on every frame something may have moved
   *  (scroll, resize, zoom, your view's own size or content) and places the bar — and a result card opened from
   *  it — against what it returns. Return the selection's current box in viewport pixels, or `null` while the
   *  text is not on screen (scrolled away, page not rendered): the bar fades out and comes back when you return a
   *  box again. Keep it cheap and side-effect free; a throw counts as `null`. Without `getRect` the bar only knows
   *  `rect`, so hide it yourself when the view scrolls or resizes. */
  show(sel: { text: string; markdown?: string; rect: { left: number; right: number; top: number; bottom: number }; getRect?: () => { left: number; right: number; top: number; bottom: number } | null }): void
  /** Hide the bar (an open result card closes too when the host was watching the selection itself). */
  hide(): void
  update(opts: Partial<PluginSelectionBarOptions>): void
  dispose(): void
}

/** One tool on `ctx.ui.mountToolIsland`. */
export interface PluginToolIslandTool {
  id: string
  /** A name from the plugin icon vocabulary (`hand`, `mouse-pointer-2`, `highlighter`, `underline`, `sticky-note`,
   *  `type`, `shapes`, `pen-line`, `eraser`, …). */
  icon: string
  /** Tooltip and accessible name (already in the user's language). */
  title: string
  /** Shortcut letter drawn in the button's corner. Display only: bind the key yourself. */
  key?: string
}

/** Options of `ctx.ui.mountToolIsland`. */
export interface PluginToolIslandOptions {
  /** The tools in order; `'separator'` draws a thin divider between groups. */
  tools: Array<PluginToolIslandTool | 'separator'>
  /** The current tool (its button gets the sliding highlight). */
  active?: string
  /** A button was clicked (or pressed with Enter / Space). The host does not change `active` by itself:
   *  call `setActive(id)` when you switch. */
  onPick(id: string): void
  /** Your own elements for the four corners (12 px from the edges). The host wraps each in the same capsule
   *  and positions it; what is inside stays yours. */
  slots?: { topLeft?: HTMLElement; topRight?: HTMLElement; bottomLeft?: HTMLElement; bottomRight?: HTMLElement }
}

/** Where a `ctx.ui.float` sits inside its scope: four corners, plus top / bottom centre. */
export type PluginFloatAnchor = 'top-start' | 'top-center' | 'top-end' | 'bottom-start' | 'bottom-center' | 'bottom-end'

/** Options of `ctx.ui.float` (2026-11-07+). */
export interface PluginFloatOptions {
  /** What it floats over and hides with. `'view'`: inside `host` (your own view's element) — gone when the view is.
   *  `'space'`: over the whole Space (all three columns, above the splitters); hidden while the user is in another
   *  Space, back as it was when they return. `'window'`: over the whole window, kept across Space switches.
   *  A window without a Space area (Mini, floating panels, view windows) shows `'space'` floats at window level. */
  scope: 'view' | 'space' | 'window'
  /** Required for `'view'`: the element to float in (normally your view root). Set to `position: relative` if static. */
  host?: HTMLElement
  /** `'space'` only: the Space it belongs to (default: the Space open when you call `float`). */
  space?: string
  /** Default `'bottom-end'`. When `id` is set and the user has dragged it elsewhere, their choice wins. */
  anchor?: PluginFloatAnchor
  /** `'panel'` (default) stays at its anchor; later panels cover earlier ones. `'notice'` stacks with the other
   *  notices at the same anchor (8px apart, the first one nearest the corner) and is announced (`role="status"`). */
  role?: 'panel' | 'notice'
  /** Stable id: the anchor the user drags it to is remembered on this device. Namespaced by your plugin id. */
  id?: string
  /** Accessible name (panels). */
  label?: string
  /** `true` = no card skin (background, radius, border, shadow); you draw it. Default: the host card. */
  bare?: boolean
  /** The user dragged it to another anchor. */
  onAnchorChange?(anchor: PluginFloatAnchor): void
}

export interface PluginFloatHandle {
  /** Put your content here. Any descendant with `data-float-drag` is a drag handle (not on buttons / inputs):
   *  dragging it and letting go snaps the float to the nearest anchor. */
  readonly el: HTMLElement
  readonly anchor: PluginFloatAnchor
  readonly closed: boolean
  move(anchor: PluginFloatAnchor): void
  /** Fades out and removes it. The host also closes every float of yours on disable / reload. */
  close(): void
}

export interface PluginToolIslandHandle {
  /** The row under the island (above it while docked at the bottom), for what the current tool needs: colour
   *  dots, pen types, widths. Usable at once; fill it with your own elements, don't replace its class. */
  row: HTMLElement
  /** Show / hide `row` (in 180 ms, out 80 ms; no slide under reduced motion). */
  showRow(open: boolean): void
  setActive(id: string): void
  /** Swap any options; keyboard focus stays on the same button. */
  update(opts: Partial<PluginToolIslandOptions>): void
  /** Idempotent. Takes the host's layer out of `root` synchronously (your slot elements and `row` go with it). */
  dispose(): void
}

export interface PluginFloatingTocHandle {
  /** Force a rescan after a DOM change that MutationObserver cannot see. Observed changes rescan on their own: the first
   *  after a quiet spell on the next frame, then at most every 500 ms while content keeps changing (2026-10-16+);
   *  changes inside `[data-lcl-toc-ignore]` subtrees (lazily mounted code highlighting, embeds) never trigger one.
   *  While the column is too narrow to show the outline, both automatic scans and refresh() pause. The outline
   *  reads the latest DOM when the column widens again. */
  refresh(): void
  /** Idempotent. Takes the host's overlay layer out of `shell` synchronously; your content is untouched.
   *  The host also disposes every mount when the plugin is disabled/reloaded. */
  dispose(): void
}

export interface PluginBingWallpaper { id: string; url: string; thumbnailUrl: string; title?: string; copyright?: string; startDate?: string }
export interface PluginSpaceInfo { id: string; name: string }
export interface PluginSpaceAction { id: string; name: string; run(): void }
export type PluginShelfItem =
  | { kind: 'space'; id: string; spaceId: string; name: string }
  | { kind: 'folder'; id: string; name: string; spaceIds: string[] }

export interface PluginAccountStatus {
  loggedIn: boolean
  /** Account API base; no credentials. */
  cloudUrl?: string
  userId?: string
  username?: string | null
  role?: string
  tenantId?: string
  workspaceId?: string
}

/** Error codes `ctx.net.request` and `ctx.net.download` reject with (on `err.code`). */
export type PluginNetErrorCode =
  /** The URL's host is not covered by the manifest `network` list or by what the user allowed through `ctx.sites`.
   *  `err.host` names it when it is known. */
  | 'net_domain_not_declared'
  /** The host is an IP address, or resolves (at connect time, every redirect hop included) to a loopback,
   *  private, link-local, CGNAT, multicast or reserved address. */
  | 'net_blocked_address'
  /** request: the whole request — every redirect hop and the response body — took longer than `timeoutMs`.
   *  download: no new data for 60 seconds. */
  | 'net_timeout'
  /** request: the response body (after decompression) or the request body is larger than 10 MB.
   *  download: the file is larger than `maxBytes`. */
  | 'net_too_large'
  /** Not an absolute `https:` URL on the default port, or it carries user:password@. */
  | 'net_bad_url'
  /** Bad `init`: unsupported method, a body on GET/HEAD, a header the host sets itself (Host, Content-Length,
   *  Connection, Transfer-Encoding, Proxy-*, Sec-* …), or a malformed header. download: `path` is not a file path
   *  inside the vault or cannot be a file name here (too long, forbidden characters), or `maxBytes` is not a positive
   *  number. */
  | 'net_bad_request'
  /** Anything else: DNS failure, TLS error, connection reset, more than 5 redirects, too many requests at once.
   *  `err.message` says which. download: also any answer that is not a whole file (4xx, 5xx, 204, 206 …); then
   *  `err.status` holds the HTTP status — 403 usually means a signed link has expired and needs fetching again. */
  | 'net_failed'
  /** download only: something already exists at `path`. It was not touched. */
  | 'net_exists'
  /** download only: the network was fine but the file could not be saved — disk full, no permission, or the vault was
   *  closed or switched meanwhile. Trying the same link again will not help. */
  | 'net_write_failed'

/** What `ctx.net.request` resolves with — any HTTP status, including 4xx / 5xx (only transport problems reject). */
export interface PluginNetResponse {
  status: number
  /** Lower-case header names; repeated headers joined with ', '. */
  headers: Record<string, string>
  /** The body, already decompressed. */
  bytes: Uint8Array
  /** The final URL after redirects. */
  url: string
  /** `bytes` decoded as UTF-8. */
  text(): string
  /** `text()` parsed as JSON; throws on invalid JSON. */
  json<T = unknown>(): T
}

/**
 * Network requests made by the host on the plugin's behalf (2026-11-16+, desktop only; absent on web and mobile,
 * and older hosts lack it — check `if (ctx.net)`). Use it for third-party APIs that send no CORS headers, where a
 * plain `fetch` from plugin code fails.
 *
 * Only hosts listed in the manifest's `network` array are reachable, and the user sees that list on the plugin's
 * page ("Accesses: …"). Entries are host names only — `"api.example.com"` exactly, or `"*.example.com"` for any
 * subdomain at any depth (not `example.com` itself; list both if you need both). No scheme, port or path.
 *
 * The rules, enforced by the host for every redirect hop: `https:` on the default port only; IP-address hosts and
 * names that resolve to local/private addresses are refused; at most 5 redirects, each re-checked against your list
 * (Authorization and Cookie are dropped when a redirect changes host); no app cookies, proxy credentials or client
 * certificates are ever attached — send your own `Authorization` header if the API needs one; response body ≤ 10 MB;
 * `timeoutMs` defaults to 30 000 and is capped at 60 000. Failures reject with an `Error` whose `code` is a
 * {@link PluginNetErrorCode}. Requests still in flight when the plugin is disabled reject.
 */
export interface PluginNetApi {
  request(url: string, init?: {
    /** GET (default), HEAD, POST, PUT, PATCH, DELETE or OPTIONS. */
    method?: string
    headers?: Record<string, string>
    /** A string is sent as UTF-8 (Content-Type defaults to text/plain). Not allowed on GET / HEAD. */
    body?: string | Uint8Array
    timeoutMs?: number
  }): Promise<PluginNetResponse>

  /**
   * GET a file and stream it into the current vault, for files too large for `request`. Desktop with a local vault only:
   * the method is absent on online vaults, on web and mobile, and on older hosts, so check `if (ctx.net?.download)`
   * right before using it (opening another vault changes the answer).
   *
   * Same network rules as `request` (manifest `network`, https, every redirect re-checked). `path` is vault-relative;
   * missing folders are created. An existing file is never overwritten: `net_exists`, checked before anything is
   * downloaded and again when the file is put in place. The file appears at `path` only once it is complete; when the
   * promise rejects, nothing is left behind.
   *
   * There is no limit on the total time; it fails with `net_timeout` after 60 seconds without new data. At most 3
   * downloads per plugin run at once (6 for all plugins together); one more rejects with `net_failed`.
   * Disabling the plugin or opening another vault stops its downloads.
   */
  download?(url: string, path: string, opts?: {
    /** Called about five times a second. `total` is null when the server does not say how large the file is. */
    onProgress?: (p: { bytes: number; total: number | null }) => void
    /** Aborting rejects with an `AbortError`, once the partial file is gone. An abort that comes while the finished file
     *  is being put in place is too late: the promise resolves. */
    signal?: AbortSignal
    /** Largest file to accept, in bytes. Default 1 GiB (1 073 741 824); anything above 5 GiB counts as 5 GiB. */
    maxBytes?: number
  }): Promise<{
    /** Where it was saved, vault-relative with `/`. */
    path: string
    /** Size on disk. */
    bytes: number
    /** The server's Content-Type as sent, e.g. `image/png`; null when it sent none. */
    contentType: string | null
  }>
}

// ── Websites the user allows at run time, and video from them ────────────────────────────────────────────────────

/** Error codes the promises of `ctx.sites` reject with (on `err.code`). */
export type PluginSitesErrorCode =
  /** A host the user has not allowed. `err.hosts` names it: it can be one a redirect led to, not the one you asked for. */
  | 'sites_not_allowed'
  /** The saved answers cannot be read or written, so nothing is allowed. Nothing was overwritten. */
  | 'sites_unreadable'
  | 'sites_bad_request'
  /** Too many pages at once (2 per plugin, 4 for all), or a check window is already open. */
  | 'sites_busy'
  /** The page did not load in time. */
  | 'sites_timeout'
  /** The page loaded but asked for no video. */
  | 'sites_no_video'
  /** The website refused the page (`err.status`: 401, 403, 429 or 503). Offer the user `openCheck`. */
  | 'sites_check_needed'
  /** Anything else: no connection, the page crashed, the plugin was disabled. */
  | 'sites_failed'

export interface PluginSite {
  /** One exact host name; `www.` and other subdomains are separate. */
  host: string
  state: 'allowed' | 'refused'
  /** The user also allowed the video hosts that pages on this site load from. */
  videos: boolean
}
export interface PluginFoundVideo {
  /** Pass it to `mountVideoPlayer` as `source: { found: id }`. Good until the plugin stops. */
  id: string
  url: string
  /** The page address the website's own player sent along. */
  referer: string
  /** `hls` = an m3u8 playlist, `file` = one file such as mp4 or webm. */
  kind: 'hls' | 'file'
}

/**
 * Websites the user adds while using the plugin (desktop only; absent on web, mobile and older hosts, so check
 * `if (ctx.sites)`). For hosts you know in advance use the manifest's `network` list instead.
 *
 * The manifest must say `"userSites": true`. Each host is then allowed by the user in a window of Forsion's own that no
 * plugin code can reach, and can be taken back any time in Settings → Plugins; that takes effect on the next request and
 * cuts video that is playing. Once allowed, `ctx.net.request` reaches the host under its usual rules (https on the
 * default port, no private addresses, every redirect checked). When something leads to a host that was not allowed,
 * `ctx.net.request` rejects with `net_domain_not_declared` and `err.host` names it.
 *
 * Permission belongs to this plugin on this computer. It is not synced and is removed when the plugin is uninstalled.
 */
export interface PluginSitesApi {
  /**
   * Ask for up to 20 hosts in one dialog. `reason` is one short line shown under the host as written by you. Resolves
   * once the user answered. Hosts already allowed or refused are not asked about again, so it is safe to call before
   * every use; after three dialogs in a row without a yes no more open until the plugin restarts.
   *
   * `videosFrom`: a site already allowed whose page led to these video hosts, as reported by `findVideo` or by the
   * player's `not-allowed`; other hosts reject with `sites_bad_request`. The dialog then offers to allow video hosts
   * that this site uses later as well. A host the user refused stays refused.
   */
  request(sites: ReadonlyArray<string | { host: string; reason?: string }>, opts?: { videosFrom?: string }): Promise<{ allowed: string[]; refused: string[] }>
  list(): Promise<PluginSite[]>
  /** Give up sites that are no longer needed, for example when the user removes one from your plugin. Refused ones stay refused. */
  forget(hosts: readonly string[]): Promise<void>
  /** Called when the user's answers for this plugin change. Read them with `list()`. */
  subscribe(cb: () => void): () => void
  /**
   * Open a page of an allowed site in a hidden, separate browser session and report the video it loads, playlists first.
   * For websites whose video address only appears after their scripts ran. You get addresses, never page content or
   * cookies. The page starts signed out, except that it uses what an earlier `openCheck` on that site left behind. It
   * cannot open windows, download or ask for permissions, and is destroyed afterwards. Like in a browser, it may load
   * scripts and frames from other public hosts. Top pages require HTTPS on port 443. Embedded HTTPS and WSS requests
   * may also use ports 1024–65535. Default limit 25 seconds, at most 45. DRM-protected video is not supported.
   */
  findVideo(page: string, opts?: { timeoutMs?: number; signal?: AbortSignal }): Promise<PluginFoundVideo[]>
  /**
   * Show the page in a window so the user can complete the website's own check (a captcha, an age question). Resolves when
   * the user closes it. What the check left behind is used by this plugin's later `ctx.net.request`, `findVideo` and
   * video reads on that site until the plugin stops; you never see it. Nothing fills the check in for the user.
   */
  openCheck(page: string): Promise<void>
}

export type PluginVideoSource =
  /** A `ctx.sites.findVideo` result. Found videos, HLS resources and media redirects may use HTTPS on 443 or 1024–65535. */
  | { found: string }
  /** An HTTPS URL on port 443. Each host needs permission, regardless of port. */
  | { url: string; referer?: string }
export interface PluginVideoState {
  phase: 'opening' | 'playing' | 'paused' | 'buffering' | 'ended'
  /** Seconds. */
  position: number
  /** Seconds; null while unknown, and for live video. */
  duration: number | null
}
/** `position`: where playback stopped, in seconds. Pass it as `startAt` to go on from there. */
export type PluginVideoError =
  /** Ask for `hosts` with `ctx.sites.request`. */
  | { reason: 'not-allowed'; hosts: string[]; position: number }
  /** `expired`: the website no longer serves the address (`status` 401, 403, 404 or 410), find it again. `unsupported`: the
   *  format or its protection. `network`: a connection or server issue, or a fifth player stopping the oldest one. */
  | { reason: 'expired' | 'unsupported' | 'network'; status?: number; position: number }
export interface PluginVideoPlayerOptions {
  source: PluginVideoSource
  /** Seconds. Ignored within the last 3 seconds of the video. */
  startAt?: number
  /** Default true. */
  autoplay?: boolean
  /** Adds a button next to the controls. */
  next?: { label: string; run(): void } | null
  /** On every change of phase, and about once a second while the position moves. */
  onState?(state: PluginVideoState): void
  /** Without it the player shows the message itself. */
  onError?(error: PluginVideoError): void
}
export interface PluginVideoPlayerHandle {
  /** Naming `source` starts it from `startAt` (0 if left out), also when it is the one that just failed. */
  update(patch: Partial<PluginVideoPlayerOptions>): void
  play(): void
  pause(): void
  seek(seconds: number): void
  state(): PluginVideoState
  /** Video pixels only, including black frames. The result contains no address or read handle.
   * `position` is the playback time in seconds at capture. The width limit defaults to 1280 px.
   * Waits up to 3 seconds for a seek. A timeout, missing frame, playback error, loss of permission,
   * source change, retry or unmount rejects with `player_no_frame`. Unreadable pixels or a failed
   * JPEG encode reject with `player_capture_failed`. */
  capture?(opts?: { maxWidth?: number }): Promise<{ bytes: Uint8Array; mime: 'image/jpeg'; width: number; height: number; position: number }>
  dispose(): void
}

/** Error codes `ctx.secrets` rejects with (on `err.code`). */
export type PluginSecretsErrorCode =
  /** Key isn't `^[a-z0-9][a-z0-9._-]{0,63}$`, or the value isn't a string. */
  | 'secrets_bad_key'
  /** Value longer than 8192 characters. */
  | 'secrets_too_large'
  /** More than 64 keys for this plugin. */
  | 'secrets_too_many'
  /** This device has no system encryption for secrets right now (no keychain, Linux basic_text). Nothing was stored —
   *  the host never writes a secret in plain text. */
  | 'secrets_unavailable'
  /** The key exists but can't be decrypted right now (keychain locked, different OS account). It is NOT the same as
   *  "never set": don't treat it as empty and don't overwrite it. */
  | 'secrets_locked'
  /** Anything else (the store file is unreadable, a write failed). */
  | 'secrets_failed'

/**
 * Secrets kept per plugin in this computer's system keychain (2026-11-24+, desktop only; `if (ctx.secrets)`).
 * For third-party API keys and the like — not synced, not in plugin data, not in diagnostics. Removed when the plugin is
 * uninstalled without "keep settings". Plugins share the app's renderer, so "per plugin" keeps them tidy, it is not a
 * security boundary between plugins. Rejections carry a {@link PluginSecretsErrorCode} on `err.code`.
 */
export interface PluginSecretsApi {
  /** `null` = never set. A stored key that can't be decrypted rejects with `secrets_locked` (never `null`). */
  get(key: string): Promise<string | null>
  set(key: string, value: string): Promise<void>
  delete(key: string): Promise<void>
  /** Doesn't decrypt. */
  has(key: string): Promise<boolean>
  /** Doesn't decrypt. Sorted. */
  keys(): Promise<string[]>
}

/**
 * A translation service your plugin offers to the whole app (2026-11-24+). Once registered and `ready()`, users can pick it
 * on the result card (`card.service`), in Settings → Models → Default models → Translate, or from your own settings page
 * through `ctx.translation.use(id)`. Then the editor's Translate, the selection bar and every plugin's
 * `ctx.tangu.translate` (without `modelId`) go through it.
 *
 * The host wraps every call: formulas, code and link targets are swapped for opaque markers before `translate` sees the
 * text, and checked and restored afterwards (one retry with your engine if markers go missing, then
 * `translation_format_lost`). If your `translate` rejects, the user sees your `message` — write it for people
 * ("DeepL didn't translate: the key was rejected (HTTP 403)"). The host never quietly switches to another service.
 */
export interface TranslationEngineContribution {
  /** Unique within your plugin: `^[a-z0-9][a-z0-9-]{0,31}$`. Registering the same id again replaces it. */
  id: string
  /** Shown in menus and settings. */
  name: PluginText
  /** `false` = can't translate right now (no key yet, failed check): left out of the lists. If the user had picked it,
   *  translation reports `translation_engine_unavailable` instead of switching. Called often — keep it cheap and
   *  synchronous. Default: always ready. */
  ready?(): boolean
  /** Translate `text` into `to` and resolve with the translation only. */
  translate(req: {
    /** Contains opaque markers like `ZXQ1a2b3c4d_0QXZ` where formulas, code and links were. Leave them exactly as they are. */
    text: string
    /** Target language as an English name: 'Chinese (Simplified)', 'English', 'Japanese', 'Korean', 'French', 'German',
     *  'Spanish', 'Russian' (more may come). */
    to: string
    /** The passage just before the selection, for disambiguation only (e.g. DeepL's `context`). Don't translate it. */
    before?: string
    signal: AbortSignal
  }): Promise<string>
}

/** What translation uses on this device (2026-11-24+). The choice is per device (keys are too) and not synced. */
export interface PluginTranslationApi {
  /** `engine: null` = Forsion models (Settings → Models → Default models → Translate); `model` is what that slot resolves to now. */
  current(): Promise<{ engine: { pluginId: string; id: string; name: string } | null; model: { id?: string; name: string } }>
  /** Switch to one of **your own** registered engines by id, or `null` for Forsion models. Rejects for anything else. */
  use(id: string | null): Promise<void>
  /** Called when the choice or the set of engines changes (any window, the settings page, the card head). */
  subscribe(cb: () => void): () => void
}

/** Host-owned account; credentials never form part of this plugin API. */
export interface PluginAccount {
  status(): Promise<PluginAccountStatus>
  login(): Promise<unknown>
  logout(): Promise<unknown>
  request(path: string, init?: RequestInit): Promise<Response>
  /** Save through the native Downloads provider when available. On iOS the user picks the place and may close the
   *  sheet instead: then `ok` is false and `cancelled` is true, which is not an error to report. */
  saveDownload?(blob: Blob, name: string): Promise<{ ok: boolean; cancelled?: boolean; error?: string }>
  subscribe(listener: (status: PluginAccountStatus) => void): () => void
  /** Does this account hold the entitlement the plugin declares in manifest `requires`? `null` = unknown (offline,
   *  signed out, unreadable reply), which is not `false`. `true` when the plugin declares none. Older hosts lack it. */
  entitlements?(): Promise<{ granted: boolean | null }>
}

/** An action in the selection bar — the strip that appears over selected text (2026-09-28+, review G3-07;
 *  scopes beyond notes 2026-10-13+).
 *
 * Where it shows (2026-11-21+): behind the bar's "⋯" button under a "Plugins" heading by default; `placement: 'bar'`
 * asks for a spot on the bar itself. The user decides in the end (pin in ⋯, right-click "Move to ⋯", Settings →
 * Appearance → Selection menu) and the host remembers it. Before 2026-11-21 every plugin action sat behind ⋯.
 * By default (no `scope`) it only appears in v4 notes, exactly as before; set `scope` to reach other views. `run` receives the selection and returns the markdown to
 * show; the host puts it in the **same preview card** as the built-in AI actions. In an editable note the card
 * offers Replace / Insert below / Copy / Discard — nothing is written until the user confirms, so a plugin can never
 * silently rewrite a note. Everywhere else the card is read-only (Copy / Close). Return '' to propose nothing.
 * Typical body: `return (await ctx.tangu.complete({ prompt: 'Turn this into a checklist', selection: cx.markdown })).text`.
 * The host validates the return value like slash `run` (string, no control characters). */
export interface SelectionActionContribution {
  id: string
  /** Button / menu label. String, function or `{ zh, en }` (see PluginText, 2026-11-21+ here): the latter two follow a
   *  language switch. Hosts before 2026-11-21 take a string only and drop the whole action (console warning) when
   *  `title` is anything else — set `minAppVersion` when you pass a function or `{ zh, en }`. */
  title: PluginText
  /** A name from the plugin icon vocabulary (same names as commands and panels). Unknown names fall back to none. */
  icon?: string
  /** Default spot (2026-11-21+). 'bar' = on the bar itself; 'more' (default) = behind ⋯.
   *  The user's choice (pin in ⋯ / right-click "Move to ⋯" / Settings table) always wins and is remembered.
   *  At most 3 plugin actions sit on the bar; the rest overflow into ⋯ by install order.
   *  Core plugins (CORE_BUNDLE_IDS) sit with the host's shared actions and don't use up those 3 slots. */
  placement?: 'bar' | 'more'
  /** The action supports running by itself right after the user selects text (2026-11-21+).
   *  This only declares support. The switch belongs to the user: per action, off by default, flipped in the
   *  result card head ("Run on select") or the Settings table. Don't flip it yourself: it is a user-facing UI setting,
   *  not a security boundary (plugins run in the same renderer as the host, and could watch selections on their own
   *  anyway). Needs output 'preview' and a `scope` that reaches a non-note view: notes never run actions automatically.
   *  When it runs automatically, `run` gets `auto: true`. Only the first action (in the user's order) with the switch
   *  on runs; phones don't run actions automatically yet. */
  auto?: boolean
  /** Controls the host draws on the result card (2026-11-21+, output 'preview' only). */
  card?: {
    /** Target-language picker in the card head. Its value reaches `run` as `cx.language`
     *  (an English language name such as 'English' / 'Chinese (Simplified)', same list as the built-in translate
     *  card). Initial value = the host's guess from the selection (into the UI language, or out of it when the
     *  selection already is in it); the user's last pick for this action is remembered. */
    language?: boolean
    /** Show the original selection above the result (collapsed to 3 lines, click to expand). */
    source?: boolean
    /** Speaker buttons next to the original and the result. Hidden where read-aloud isn't available (see `ctx.tts`). */
    speak?: boolean
    /** (2026-11-24+) A translation-service button in the card head, showing what translation uses on this device
     *  (an engine from `ctx.registerTranslationEngine`, or "Forsion models"). Its menu lists every ready engine,
     *  "Forsion models" and — when your plugin has a settings page — "Translation settings…". Picking one switches the
     *  device's choice and runs the action again. When `run` fails, the card also offers "Retry with Forsion models"
     *  (just this once: `ctx.tangu.translate` calls carrying this run's `cx.signal` skip the engine) and the settings link.
     *  Only useful when `run` translates through `ctx.tangu.translate`. */
    service?: boolean
  }
  /** Where the action is listed. Default `'note'`.
   *  - `'note'` — v4 notes only.
   *  - `'all'` — every view that shows the selection bar (notes, chat, plugin views that mounted one).
   *  - `'own'` — only this plugin's own views (those that called `ctx.ui.mountSelectionBar`).
   *  - a list of view ids — `'note'`, `'chat'` (main chat, side chat, Mini), or `'<pluginId>:<viewId>'`;
   *    a bare `'<pluginId>'` matches all of that plugin's views. */
  scope?: 'note' | 'all' | 'own' | string[]
  /** Return false to leave the action out for this selection. It gets the view, whether the text can be replaced
   *  and the selection length — not the text itself, which only reaches the plugin through `run` after the user
   *  picks the action. Keep it synchronous and cheap; a throw counts as false. */
  when?(cx: { view: string; editable: boolean; length: number }): boolean
  /** `'preview'` (default): the returned markdown is shown in the result card. `'none'`: the plugin handles the
   *  result itself (opens a view, saves a card…) — the host shows no card and ignores the return value. */
  output?: 'preview' | 'none'
  /** Desktop, output 'none' only. Adds a second button in the same slot, including in the overflow menu.
   * With this option the bar stays open for both buttons. Older hosts only run the primary action. */
  secondaryTitle?: PluginText
  run(cx: {
    /** Present for split buttons. Anchor a ui.popover here, close it on signal.abort.
     * confirm(label, tooltip?) acknowledges completion in this selection's primary button. */
    trigger?: import('@lcl/components').SelectionBarTrigger
    /** Plain text of the selection. */
    text: string
    /** The selection serialized as markdown (keeps bold, links, list markers…). Outside notes it equals `text`. */
    markdown: string
    /** Vault-relative path of the note. Always set in notes; absent in other views (only actions that opted into
     *  them with `scope` ever see that). */
    pagePath?: string
    /** Which view the selection is in: `'note'`, `'chat'` or `'<pluginId>:<viewId>'`. Old hosts omit it. */
    view?: string
    /** True when the card will offer to replace the selection (an editable note). */
    editable?: boolean
    /** Where the text came from, when the view knows (note path, chat session, PDF page…). */
    source?: { title?: string; path?: string; sessionId?: string; page?: number }
    /** Aborted when the user closes the card or picks another language / retries, or (automatic runs) selects
     *  other text. */
    signal?: AbortSignal
    /** Stream partial text into the card while working (the returned string still wins at the end). */
    onDelta?(chunk: string): void
    /** Picked target language when `card.language` is set (2026-11-21+). */
    language?: string
    /** True when the host ran this action automatically after a selection (the user turned on "Run on select";
     *  2026-11-21+). */
    auto?: boolean
    /** True when the user pressed "Retry with Forsion models" on a failed `card.service` card (2026-11-24+): this run's
     *  `ctx.tangu.translate` calls skip the chosen translation engine. Don't serve this run from a cache keyed by the
     *  chosen engine, and don't cache its result under that engine. */
    noEngine?: boolean
  }): string | void | Promise<string | void>
}

/** Text the host draws for you (2026-10-26+): a plain string, a function the host calls every time it draws
 *  (`() => t('key')`), or both languages (`{ zh: '清单', en: 'Items' }`). The function and `{ zh, en }` forms follow a
 *  language switch at once; a string stays as it was when you passed it. Accepted by list-source titles and action
 *  names, view titles, menus, dialogs, toolbar controls, empty states and view heads. Older hosts take strings only. */
export type PluginText = string | (() => string) | { zh: string; en: string }

/** The icon vocabulary (2026-10-26+: one list for Space icons, list rows, actions, menus, settings, view tabs,
 *  toolbar controls, empty states and `ctx.ui.icon`). Names are only ever added, never renamed. An unknown name falls
 *  back where it is used (list rows: a file, Spaces: a stack of boxes) and is reported once in the console. */
export type PluginIconName =
  | 'text' | 'heading-1' | 'heading-2' | 'heading-3' | 'heading-4' | 'heading-5' | 'heading-6' | 'bulleted-list'
  | 'numbered-list' | 'todo' | 'todo-done' | 'quote' | 'fold' | 'code' | 'table' | 'divider' | 'math' | 'link-page'
  | 'image' | 'pen' | 'mindmap' | 'layout' | 'new-page' | 'page' | 'database' | 'kanban' | 'list-view' | 'template'
  | 'embed' | 'number' | 'date' | 'single-select' | 'multi-select' | 'link' | 'today' | 'folder' | 'plus' | 'more'
  | 'attachment' | 'filter' | 'bookmark' | 'edit' | 'callout-note' | 'info' | 'callout-info' | 'warning'
  | 'callout-warning' | 'pin' | 'cursor' | 'button' | 'cloud' | 'workflow' | 'agent' | 'mail' | 'mail-open'
  | 'archive' | 'unarchive' | 'trash' | 'refresh' | 'highlight' | 'underline' | 'strikethrough' | 'annotate' | 'copy'
  | 'cite' | 'circle' | 'circle-check' | 'lock' | 'hard-drive' | 'penzor' | 'audio-lines' | 'notebook-pen' | 'bell'
  | 'gauge' | 'coins' | 'clock' | 'gift' | 'graduation-cap' | 'tent' | 'user' | 'shield' | 'package' | 'activity' | 'message' | 'plug'
  | 'list-checks' | 'bot' | 'inbox' | 'notebook-text' | 'book-open' | 'briefcase' | 'calendar-days'
  | 'message-circle' | 'folder-open' | 'file-text' | 'star' | 'heart' | 'home' | 'target' | 'zap' | 'globe' | 'music'
  | 'video' | 'terminal' | 'layout-grid' | 'sparkles' | 'boxes' | 'list-tree' | 'list-todo' | 'server' | 'server-cog'
  | 'pencil' | 'trash-2' | 'download' | 'upload' | 'search' | 'check' | 'x' | 'settings' | 'external-link'
  | 'eraser' | 'hand' | 'highlighter' | 'mouse-pointer-2' | 'pen-line' | 'shapes' | 'sticky-note' | 'type'
  | 'languages' | 'volume' | 'clipboard' | 'clipboard-paste' | 'smartphone' | 'tablet' | 'laptop' | 'monitor' | 'layers'
  | 'palette' | 'play' | 'pause' | 'scissors' | 'hash' | 'users' | 'at-sign' | 'square-user' | 'reply' | 'ellipsis'

/** One row of `ctx.ui.contextMenu`. Before 2026-10-26 the host kept only `label` / `run` / `checked` / `disabled` /
 *  `danger` and silently dropped every other field. */
export interface PluginContextMenuItem {
  label: PluginText
  run(): void
  /** A vocabulary name (13px, muted). Once any row has an icon, rows without one keep the same gap so labels line up. */
  icon?: PluginIconName | (string & {})
  /** Key hint shown at the right end ('F2', '⌘D'). Display only — bind the key yourself. */
  shortcut?: string
  checked?: boolean
  disabled?: boolean
  danger?: boolean
}
/** A menu entry: a row, a divider line, or a small section heading above the rows that follow it. */
export type PluginContextMenuEntry = PluginContextMenuItem | { separator: true } | { section: PluginText }

export interface PluginContextMenuOptions {
  keepOpen?: boolean
  onClose?(): void
  point?: string
  subject?: unknown
}

export interface PluginCollectionEntry {
  readonly addonId: string
  readonly id: string
  readonly value: unknown
}

/** Calling the handle unregisters the collection. With points disabled only the disposer is present. */
export type PluginCollection = (() => void) & { items?(): readonly PluginCollectionEntry[] }

/** Optional on older hosts. Each registration lasts until disposed or the plugin unloads. */
export interface PluginExtensionApi {
  mount(name: string, element: HTMLElement, subject?: unknown): () => void
  collection(name: string): PluginCollection
  /** Return only local, read-only snapshots. Do not start a sync or write from the provider. */
  data(name: string, read: () => unknown): () => void
}
/** Open a menu (or popover) under a button instead of at a point: the host measures the element, keeps the menu on
 *  screen and accounts for UI zoom. `align: 'end'` lines the menu's right edge up with the element's; `side: 'top'`
 *  opens above it (flips when there is no room). */
export interface PluginAnchor { anchor: HTMLElement; align?: 'start' | 'end'; side?: 'bottom' | 'top' }
export type PluginMenuHandle = (() => void) & { update?(items: PluginContextMenuEntry[]): void }

/** `ctx.ui.confirm` (2026-10-26+). */
export interface PluginConfirmOptions {
  title: PluginText
  body?: PluginText
  /** Main button. Default "OK" ("Delete" when `danger`). */
  ok?: PluginText
  cancel?: PluginText
  /** Destructive: the main button is red and focus starts on Cancel. */
  danger?: boolean
}
export interface PluginDialogAction {
  label: PluginText
  /** The main button (rightmost, filled). Enter presses it. */
  primary?: boolean
  danger?: boolean
  disabled?: boolean
  /** Return `false` (or a promise of it) to keep the dialog open, e.g. after a validation message. No `run` = just close. */
  run?(): void | boolean | Promise<void | boolean>
}
/** `ctx.ui.openDialog` (2026-10-26+): the host's dialog frame — title, optional line of text, your content, buttons. */
export interface PluginDialogOptions {
  title: PluginText
  body?: PluginText
  /** Draw your content into `el` (between the text and the buttons). Return a cleanup; it runs when the dialog closes. */
  mount?(el: HTMLElement): void | (() => void)
  /** Buttons, left to right. Default: one "OK". Escape and a click on the backdrop close without running any. */
  actions?: PluginDialogAction[]
  /** 'sm' = 420px (default), 'md' = 560px. */
  width?: 'sm' | 'md'
  /** Runs once when the dialog closes, however it closed. */
  onClose?(): void
}
export interface PluginDialogHandle {
  update(patch: Partial<Pick<PluginDialogOptions, 'title' | 'body' | 'actions'>>): void
  /** Close it (same as dispose). */
  close(): void
  dispose(): void
}

export interface PluginControlOption { value: string; label: PluginText; icon?: PluginIconName | (string & {}) }
export interface PluginSurfaceOptions {
  type: 'card' | 'list' | 'group'
  elevation?: 'flat' | 'low' | 'raised'
  /** A plugin-owned, detached wrapper. A group treats its children as rows. */
  content: HTMLElement
}
export interface PluginSurfaceHandle {
  update(patch: Partial<PluginSurfaceOptions>): void
  dispose(): void
}

/** `ctx.ui.mountControl` (2026-10-26+): a control sized for a toolbar or a view head (28px), not a settings row. */
export type PluginToolbarControl = {
  /** 'segmented' = the same switch as view modes (2–5 options); 'select' = a text button + ▾ that opens a list in the
   *  host menu style (the current option ticked, arrow keys move, a search field from 6 options on). On Android both
   *  menus open as the native bottom sheet. */
  type: 'segmented' | 'select'
  /** Only 'toolbar' so far (the default). */
  size?: 'toolbar'
  value: string
  options: PluginControlOption[]
  onChange(value: string): void
  /** Accessible name (the visible label is the current option). */
  label?: PluginText
  disabled?: boolean
}
export interface PluginControlHandle { update(patch: Partial<Omit<PluginToolbarControl, 'type'>>): void; dispose(): void }

/** One row your plugin adds to the Harness card (`ctx.registerEngineHarness`, 2026-11-15+). Give `text`, or `select`;
 *  `actions` are small buttons after the text. Texts take PluginText. */
export interface PluginHarnessRow {
  /** Stable within your plugin (the host keys and tests by it). */
  id: string
  label: PluginText
  text?: PluginText
  /** `danger` = red text (the runtime no longer matches your plugin, a check failed). */
  tone?: 'neutral' | 'ok' | 'danger'
  select?: { value: string; options: Array<{ value: string; label: PluginText }>; disabled?: boolean; onChange(value: string): void }
  /** A muted line under the row. */
  hint?: PluginText
  /** Up to three. `primary` = the filled button (one per row at most). */
  actions?: Array<{ id: string; label: PluginText; run(): void; primary?: boolean; disabled?: boolean }>
}
/** An item in the right-click menu of a conversation that runs on your engine. */
export interface PluginEngineSessionAction {
  id: string
  label: PluginText
  icon?: PluginIconName | (string & {})
  run(target: { sessionId: string; agentSlug?: string }): void
}
/** `ctx.registerEngineHarness` (2026-11-15+, desktop). */
export interface PluginEngineHarness {
  /** The engine id as the engine list names it (`'dsh'`). */
  engineId: string
  /** Rows under "Runs on" on the Harness card of an agent that runs on this engine. Called when the card draws and
   *  after `refresh()`; up to 8 rows, 5 s at most. */
  rows?(target: { agentSlug: string }): PluginHarnessRow[] | Promise<PluginHarnessRow[]>
  /** Items in the right-click menu of conversations that run on this engine (up to 4). */
  sessionActions?: PluginEngineSessionAction[]
  /** 2026-11-16+: the id of a view your plugin registers (`ctx.registerView`). While the conversation in front runs on
   *  this engine, the host adds this view to the right sidebar after its own pages (Details, Files, Outline); it does not
   *  take the front tab, and it closes when the user moves to a conversation that runs elsewhere. Your view follows the
   *  active conversation itself (`ctx.tangu.subscribeAgentStatus`), so a main tab pinned to another conversation does not
   *  get it. Desktop only; older hosts ignore it. */
  railView?: string
}

/** `ctx.ui.mountWebSurface` (2026-11-15+). */
export interface PluginWebSurfaceOptions {
  /** http(s) on 127.0.0.1, localhost or [::1] — the page of a service your plugin runs on this computer. */
  url: string
  /** Names the storage partition inside your plugin's own space (the host prefixes your plugin id). Optional. */
  partition?: string
  /** The page failed to load (the service stopped, its port changed). Not called when you navigate away mid-load. */
  onLoadFail?(info: { url: string; code: number; description: string }): void
}
export interface PluginWebSurfaceHandle {
  /** Load another loopback http(s) address in the same surface. Throws for any other address.
   *  A bare `#fragment` only changes the fragment of the page's current address (same page, no reload). */
  navigate(url: string): void
  reload(): void
  focus(): void
  dispose(): void
}

/** A button on `ctx.ui.mountWebCard`. */
export interface PluginWebCardAction {
  label: PluginText
  icon?: PluginIconName | (string & {})
  /** `danger` = the host's red outline button (take down, delete). Default: the plain small button. */
  variant?: 'default' | 'primary' | 'danger'
  disabled?: boolean
  run(): void
}
/** `ctx.ui.mountWebCard` (2026-10-28+). Every text accepts `{ zh, en }` or a function, like the other parts. */
export interface PluginWebCard {
  /** `card` (default): large thumbnail on the left, a row of buttons. `row`: a compact list row — small thumbnail,
   *  name, status and address, plus the ⋯ menu; no note and no buttons. */
  layout?: 'card' | 'row'
  name: PluginText
  /** The pill at the right of the name. `dot` adds the host's process dot (running = still green, as in Background). */
  status?: { label: PluginText; tone?: 'neutral' | 'ok' | 'muted' | 'danger'; dot?: 'running' | 'stopped' | 'failed' }
  /** The address line: a URL or a file path. `struck` crosses it out (taken down, stopped); `muted` greys it. */
  address?: { text: string; icon?: 'globe' | 'file'; struck?: boolean; muted?: boolean }
  /** One line under the address (size, time, who can open it). Layout `card` only. */
  note?: PluginText
  /** An http(s) page the host screenshots for the thumbnail — desktop only, cached per url + `version`; elsewhere, while
   *  loading and when it fails, a placeholder shows. Omit or null = placeholder. */
  thumbnail?: { url: string; version?: string } | null
  /** Placeholder icon from the vocabulary. Default `globe`. */
  placeholderIcon?: PluginIconName | (string & {})
  /** Buttons at the left of the button row (layout `card`). */
  actions?: PluginWebCardAction[]
  /** Buttons at the right end of the button row (layout `card`). */
  trailing?: PluginWebCardAction[]
  /** Rows of the ⋯ menu (both layouts). Omit for no ⋯ button. */
  menu?: PluginContextMenuEntry[]
}

/** `ctx.ui.mountEmptyState` and `ListSourceContribution.empty` (2026-10-26+): the host's empty state — icon, one title,
 *  one line saying what will show up here, at most one main button and one secondary link. */
export interface PluginEmptyState {
  icon?: PluginIconName | (string & {})
  title: PluginText
  line?: PluginText
  action?: { label: PluginText; icon?: PluginIconName | (string & {}); run(): void }
  secondary?: { label: PluginText; run(): void }
  /** Up to 3 example lines under the title (2026-11-02+, first-use guide): show what the user could type here.
   *  `run` usually fills your input (`box.insertText(…)`) rather than creating anything; `note` is a short grey
   *  hint on the right. Older hosts ignore it, so the empty state must read fine without them. */
  examples?: { label: PluginText; note?: PluginText; run(): void }[]
}

/** One face: a person, a group, an agent (2026-12-28+). Without `avatar` the host draws `icon`; without either, the
 *  first letter of the name on grey. Shared by every chat part below. */
export interface PluginChatFace {
  name: PluginText
  /** Image address: `blob:`, a bitmap `data:image/` (png, jpeg, gif, webp, avif, bmp) or `https:`. Anything else counts
   *  as no picture. An `https:` picture is fetched by the viewer's computer, so its host learns their network address.
   *  Update it with a new address to change the picture. */
  avatar?: string | null
  /** Drawn instead of the first letter when there is no picture, for example 'hash' for a group. */
  icon?: PluginIconName | (string & {})
  /** Small badge at the bottom right corner, for example 'bot'. */
  badge?: PluginIconName | (string & {})
}
/** A button on a message. Clicks arrive at `onAction` with its id — no function here, so a list you rebuild from
 *  scratch still compares as unchanged. */
export interface PluginChatAction { id: string; icon: PluginIconName | (string & {}); label: PluginText; disabled?: boolean; danger?: boolean }

/** `ctx.ui.openProfileCard` (2026-12-28+): the card the host opens when you click an avatar in its own chats. */
export interface PluginProfileCard extends PluginChatFace {
  /** Small tag after the name ("Agent", "You"). */
  tag?: PluginText
  /** One line under the name. */
  subtitle?: PluginText
  /** Status line with a dot. */
  status?: { label: PluginText; tone?: 'idle' | 'active' | 'warning' }
  /** Label and value; a value takes two lines at most. */
  rows?: { id: string; label: PluginText; value: PluginText }[]
  /** One grey paragraph. */
  note?: PluginText
  /** Up to 4 buttons. The card closes after `run`; return false to keep it open. */
  actions?: { id: string; icon: PluginIconName | (string & {}); label: PluginText; disabled?: boolean; title?: PluginText; run(): void | boolean }[]
  /** Which side of an avatar it opens on. Default 'right'; pass 'left' for your own avatar at the right edge. */
  side?: 'right' | 'left'
  /** What was clicked: an avatar (the card opens beside it, default) or a name (the card opens below it). */
  from?: 'avatar' | 'name'
  /** Runs once when the card is off the page, whoever closed it (its anchor leaving the page closes it too). */
  onClose?(): void
}

/** `ctx.ui.mountContactBar` (2026-12-28+): the bar on top of a conversation. */
export interface PluginContactBar extends PluginChatFace {
  status?: { label: PluginText; tone?: 'idle' | 'warning' }
  /** Back button at the left, for a narrow single-column layout. */
  back?: { label: PluginText; run(): void }
  /** The quiet button at the right. `dot` = something is waiting; `pressed` = the panel it opens is open. */
  action?: { label: PluginText; icon?: PluginIconName | (string & {}); dot?: boolean; pressed?: boolean; run(anchor: HTMLElement): void }
  /** Click on the avatar or the name. Without it they are not buttons. */
  onProfile?(anchor: HTMLElement, from: 'avatar' | 'name'): void
}

/** `ctx.ui.mountContactHero` and `PluginMessageList.hero` (2026-12-28+): large avatar, name and one line about it. */
export interface PluginContactHero extends PluginChatFace { about?: PluginText }

/** One bubble of a message: plain text, your element, or both (text first). */
export interface PluginChatBubble { text?: PluginText; content?: HTMLElement }

export interface PluginChatMessage {
  /** Unique in the list; the host recognizes the message by it. */
  id: string
  kind?: 'message'
  /** 'right' = the user's own message. */
  side: 'left' | 'right'
  /** Milliseconds. Time lines and grouping are worked out from it. */
  at: number
  /** Consecutive messages group only when `id` is the same. `tag` = small tag after the name. */
  author: PluginChatFace & { id: string; tag?: PluginText }
  /** Plain text in the bubble; line breaks are kept. Never parsed as HTML. */
  text?: PluginText
  /** One message drawn as several bubbles, top to bottom: `before` goes into the first, `actions` sit beside the last, and
   *  `below`, `foot`, the picture and the time still belong to the message. When this has entries, `text` and `content` of the message
   *  are not drawn. `ctx.ui.splitChatText(text)` splits the way the host's own chats do. */
  bubbles?: PluginChatBubble[]
  /** Your element in the bubble, above the text (a quote). */
  before?: HTMLElement
  /** Your element in the bubble, below the text (formatted text, pictures). */
  content?: HTMLElement
  /** Your element under the bubble, without a background (files, cards, a retry row). */
  below?: HTMLElement
  /** Small text at the very bottom ("Read", "Edited"). */
  foot?: PluginText
  /** Being sent, or not sent: the bubble goes one step paler. */
  faded?: boolean
  /** Shown beside the bubble on hover and keyboard focus; on touch screens always visible, under `below` and `foot`.
   *  Drawn only when the list has `onAction`. */
  actions?: PluginChatAction[]
}
/** A centred grey line. */
export interface PluginChatNote { id: string; kind: 'note'; text: PluginText; at?: number }
/** A full row of your own. */
export interface PluginChatBlock { id: string; kind: 'block'; content: HTMLElement; at?: number }
export type PluginChatItem = PluginChatMessage | PluginChatNote | PluginChatBlock

/** `ctx.ui.mountMessageList` (2026-12-28+). */
export interface PluginMessageList {
  /** Oldest first. Rebuilding the whole array is fine: the host compares by id and value and redraws only what changed.
   *  `before` / `content` / `below` compare by element, so keep passing the same element while nothing changed; one element has one
   *  place in the list. Texts written as functions are read again on every update. */
  items: PluginChatItem[]
  /** Write the name and tag above the first message of each group on the left (group chats). */
  names?: boolean
  /** Drawn above the first message; pass it once the oldest page is loaded. */
  hero?: PluginContactHero
  onProfile?(message: PluginChatMessage, anchor: HTMLElement, from: 'avatar' | 'name'): void
  onAction?(message: PluginChatMessage, actionId: string, anchor: HTMLElement): void
  /** Right click, or a long press on a touch screen, on a bubble. */
  onContextMenu?(message: PluginChatMessage, at: { x: number; y: number }): void
  /** Runs once, after the first draw; the handle already works in it. */
  onReady?(): void
}
export interface PluginMessageListHandle {
  /** The scroll container, there from the moment you mount. The host never scrolls it for you. */
  readonly scroller: HTMLElement
  /** After `onReady`, the DOM is already up to date when this returns. */
  update(patch: Partial<PluginMessageList>): void
  /** Change one item. An unknown id does nothing. */
  patchItem(id: string, patch: Partial<Omit<PluginChatMessage, 'id' | 'kind'>> | Partial<Omit<PluginChatNote, 'id' | 'kind'>> | Partial<Omit<PluginChatBlock, 'id' | 'kind'>>): void
  /** The row of one item (to scroll to it or flash it), or null. */
  element(id: string): HTMLElement | null
  dispose(): void
}

export interface PluginConversation extends PluginChatFace {
  id: string
  /** The last thing said. */
  preview?: PluginText
  /** Milliseconds; 0 or nothing = no time. */
  at?: number
  unread?: number
  /** Unread count in grey, name not in bold. */
  muted?: boolean
  /** A running dot on the avatar. */
  working?: boolean
}
/** `ctx.ui.mountConversationList` (2026-12-28+): chat rows for your own list, in the order you give. */
export interface PluginConversationList {
  items: PluginConversation[]
  selected?: string | null
  /** Name of the list for screen readers. */
  label?: PluginText
  onOpen(id: string): void
  /** The pointer moved onto a row, or keyboard focus reached it: a good moment to load it. */
  onPeek?(id: string): void
  /** Right click or the "more" button at the end of a row; the button is there only when you pass this. */
  onContextMenu?(id: string, at: { x: number; y: number }, anchor: HTMLElement): void
}
export interface PluginConversationListHandle {
  update(patch: Partial<PluginConversationList>): void
  patchItem(id: string, patch: Partial<Omit<PluginConversation, 'id'>>): void
  element(id: string): HTMLElement | null
  dispose(): void
}

export interface PluginPopoverOptions {
  /** Draw the popover's content into `el`. Return a cleanup; it runs when the popover closes. */
  mount(el: HTMLElement): void | (() => void)
  side?: 'bottom' | 'top'
  align?: 'start' | 'end'
  /** Accessible name of the panel. */
  label?: PluginText
  /** Runs once when it closes (Escape, a click outside, the window losing focus, or dispose). */
  onClose?(): void
}
export interface PluginViewHeadOptions {
  /** Shown at the left of the head row (after the view-mode switch, if any). */
  title?: PluginText
  /** Your buttons for the right end of the row. You can also append to the handle's `actions` element. */
  actions?: HTMLElement | HTMLElement[]
}
export interface PluginViewHeadHandle { update(patch: PluginViewHeadOptions): void; readonly actions: HTMLElement; dispose(): void }

/** The parts `ctx.ui.mount(name, el, props)` knows (2026-10-26+; 8.22 A). One entry point with typed props, for
 *  plugins that render with their own framework (React, Vue, Svelte): mount the host part on an element from a ref
 *  and pass data — you never get the host's components themselves, so don't bundle copies of them. */
export interface PluginUiParts {
  /** A menu anchored at `el` (or `anchor`), open while mounted; `onClose` when it closes itself. */
  menu: { items: PluginContextMenuEntry[]; anchor?: HTMLElement; align?: 'start' | 'end'; side?: 'bottom' | 'top'; keepOpen?: boolean; onClose?(): void }
  /** A popover anchored at `el` (or `anchor`), open while mounted. */
  popover: PluginPopoverOptions & { anchor?: HTMLElement }
  /** A dialog, open while mounted (`el` is not used — dialogs sit above the whole window). */
  dialog: PluginDialogOptions
  segmented: Omit<PluginToolbarControl, 'type'>
  select: Omit<PluginToolbarControl, 'type'>
  emptyState: PluginEmptyState
  webCard: PluginWebCard
  icon: { name: PluginIconName | (string & {}); size?: number }
}
export interface PluginUiPartHandle<P> { update(patch: Partial<P>): void; dispose(): void }



/** Why `ctx.ui.capture` / `ctx.ui.record` refused (2026-11-19+). The rejection is an `Error` named `PluginCaptureError`
 *  with one of these in `code`; `message` says the same in English.
 *  - `not-owned`: the element is not inside a surface the host handed to your plugin (your views, `ctx.ui.float`,
 *    your `openDialog` / `confirm` / `popover` / `contextMenu`). Tool result cards, settings pages and embed renderers don't count yet.
 *  - `detached`: not in the document (or not in this window).
 *  - `empty`: zero width or height (`display: none`, collapsed).
 *  - `clipped`: part of it is outside what is on screen — scrolled out of its scroll container, cut by a panel
 *    edge, or larger than the window. Scroll it into view, or capture a smaller element.
 *  - `covered`: something that isn't yours lies on top of it (a host toast, another panel, a menu someone else
 *    opened). Your own floats, dialogs, popovers and `ctx.ui.contextMenu` menus on top are fine.
 *  - `window-hidden`: the window is minimized or hidden — there are no pixels to read.
 *  - `busy`: (record) this window is already recording.
 *  - `unsupported`: (record) the asked `mimeType` can't be recorded here.
 *  - `unavailable`: the host has no capture bridge (not the desktop app).
 *  - `disposed`: your plugin was disabled or reloaded meanwhile.
 *  - `failed`: anything else (the screenshot came back empty, timed out). */
export type PluginCaptureErrorCode =
  | 'not-owned' | 'detached' | 'empty' | 'clipped' | 'covered' | 'window-hidden'
  | 'busy' | 'unsupported' | 'unavailable' | 'disposed' | 'failed'

/** Options of `ctx.ui.capture`. */
export interface PluginCaptureOptions {
  /** At most this many image pixels per CSS pixel. Default = the screen's own density (2 on Retina / 200% Windows
   *  scaling, 1 on a standard display). Only lowers: asking for 2 on a 1× display gives 1× (the result's `scale` says). */
  scale?: number
}

/** A picture from `ctx.ui.capture`: the real composited pixels of the element's box on screen. */
export interface PluginCaptureResult {
  /** PNG file bytes. */
  bytes: Uint8Array
  mime: 'image/png'
  /** Pixel size of the PNG. */
  width: number
  height: number
  /** Pixels per CSS pixel actually delivered (`width / element width`). */
  scale: number
}

/** Options of `ctx.ui.record`. */
export interface PluginVideoOptions {
  /** Frames per second, 1–60 (default 30). Real rate depends on the machine: the frame count is in the result. */
  fps?: number
  /** Stops by itself this long after the first frame, 1–300 (default 60). `stop()` afterwards still returns the video. */
  maxSeconds?: number
  /** Pixels per CSS pixel, only lowers (default = screen density). The frame is also fitted into 3840 × 2160. */
  scale?: number
  /** Container / codec, e.g. `'video/webm;codecs=vp9'`. Default: MP4 / H.264 where the host can, else WebM. */
  mimeType?: string
  /** Encoder bitrate (default: from frame size and fps, 2–16 Mbps). */
  videoBitsPerSecond?: number
}

/** What a recording hands back. */
export interface PluginVideoResult {
  bytes: Uint8Array
  /** What the file is, e.g. `'video/mp4;codecs=avc1'` or `'video/webm;codecs=vp9'`. */
  mime: string
  width: number
  height: number
  durationMs: number
  /** Frames actually captured (lower than fps × seconds on a slow machine or while nothing could be read). */
  frames: number
  /** Why it ended: your `stop()`, `maxSeconds`, the element left the document (`detached`). */
  stoppedBy: 'stop' | 'maxSeconds' | 'detached'
}

/** A running recording from `ctx.ui.record`. The first frame is already in when you get it. */
export interface PluginVideoRecording {
  readonly mime: string
  /** Video frame size in pixels (even numbers; fixed for the whole recording). */
  readonly width: number
  readonly height: number
  /** Finish and get the video. Calling it again, or after `maxSeconds` / `detached` ended it, returns the same result. */
  stop(): Promise<PluginVideoResult | null>
  /** Throw the recording away (`done` / `stop()` resolve `null`). */
  cancel(): void
  /** Settles once the recording ends, however it ended: the result, or `null` (cancelled, plugin disabled, the encoder failed). */
  readonly done: Promise<PluginVideoResult | null>
}

/** One entry of `ctx.storage.list()`. `path` is relative to the layer, `/`-separated. Folders report size 0. */
export interface PluginStorageEntry { name: string; path: string; kind: 'file' | 'folder'; size: number; mtime: number }

/** `ctx.storage.importFromVault` options. */
export interface PluginStorageImportOptions {
  /** Migration ID, `[a-z0-9][a-z0-9._-]{0,63}`. Done once per library: a second call returns `already-done`. */
  id: string
  /** Vault-relative file or folder to copy. Must be inside your working folder, `Plugins/<plugin ID>` or the
   *  folder named after your display name (`Plugins/<name>`, pre-2026-10-21 default); anything else rejects. */
  from: string
  /** Target inside this layer (file path when `from` is a file; folder otherwise). Default: the layer root. */
  to?: string
}

/** Plugin data folder (`ctx.storage`, 2026-11-26+). Paths are relative to the layer and `/`-separated; `..`,
 *  absolute paths (a leading `/`) and drive letters reject with a TypeError. Reserved names (any letter case): the
 *  top-level `vaults/` on the app layer, the top-level `.forsion-imports/` on a vault layer. After your plugin is turned
 *  off the read / write methods reject (`Error('plugin-disposed')`) and `url()` / `vault()` return null. Missing file → `null` / `[]`; any other read failure **rejects** — never treat it
 *  as "empty" and overwrite (a failed read is not missing data). */
export interface PluginStorage {
  /** UTF-8 text, or null when the file does not exist. */
  readText(path: string): Promise<string | null>
  /** Raw bytes, or null when the file does not exist. */
  readBytes(path: string): Promise<Uint8Array | null>
  /** Atomic write (temp file + rename), creating parent folders; replaces an existing file. Strings are stored as UTF-8.
   *  All of a plugin's write-type calls (write / append / remove / move / importFromVault) share one queue in call
   *  order, so a long import holds back later writes. */
  write(path: string, data: string | Uint8Array | ArrayBuffer): Promise<void>
  /** Append to a file (created when missing). Use it to stream large output (recordings) in chunks instead of
   *  holding the whole thing in memory. Not atomic: a crash can leave a partial tail. */
  append(path: string, data: string | Uint8Array | ArrayBuffer): Promise<void>
  /** Direct children of a folder ('' or omitted = the layer root), sorted by name. Missing folder → []. */
  list(folder?: string): Promise<PluginStorageEntry[]>
  /** Kind, size and modification time, or null when missing. */
  stat(path: string): Promise<{ kind: 'file' | 'folder'; size: number; mtime: number } | null>
  /** Delete a file or a whole folder, permanently (it is your own data: no trash). Missing → resolves. */
  remove(path: string): Promise<void>
  /** Rename / move inside the same layer. Rejects when the target exists. */
  move(from: string, to: string): Promise<void>
  /** Size of your whole data folder (both layers) and of its `cache/` folders, in bytes. */
  usage(): Promise<{ bytes: number; cacheBytes: number }>
  /** Synchronous address for `<img src>` / `<video src>` / `fetch`, streamed with byte ranges (videos can seek), the
   *  same way vault images are served. null where the host cannot serve files (then read bytes and use a Blob URL).
   *  Throws on an invalid path. Does not check that the file exists. */
  url(path: string): string | null
  /** The layer for the library open right now (`vaults/<library key>/` in the same folder), or null with none open —
   *  including while the library is still being restored at startup, so call it when you need it.
   *  The key comes from the library folder's path: a library moved outside Forsion gets a fresh, empty layer; the
   *  old one stays and still counts in usage(). On a vault layer, returns itself. Operations on a vault layer reject
   *  once the user switches libraries — call `vault()` again. */
  vault(): PluginStorage | null
  /** Copy (never move) old data you wrote into the vault into this layer, once per library. Each file is verified
   *  against its source; the originals stay in the vault for the user to delete. An existing target file with
   *  different content is left alone and listed in `skipped`. `missing` = the source is not there (nothing recorded,
   *  so a later call can still copy it, e.g. after sync delivers it). A completion record that cannot be read or recognised rejects.
   *  Needs an open local library. Online vaults reject with “Plugin storage import needs a local vault”. */
  importFromVault(opts: PluginStorageImportOptions): Promise<{ status: 'complete' | 'already-done' | 'missing'; copied: number; skipped: string[] }>
  /** Absolute path of a file or folder in this layer (`''` or omitted = the layer root) on the computer the engine runs
   *  on — for handing tools or job folders to the Agent / a script (e.g. a `cwd`, a script path). null unless the engine
   *  runs on this computer (the same gate as `ctx.app.hostPath`). Returns null on mobile, after disable, and for an online vault layer.
   *  Rejects on an invalid path. Only computes the path: it does not create the folder or check that it exists, so
   *  write into it first. 2026-11-26+; older hosts lack it: `await ctx.storage?.hostPath?.('tools')`. */
  hostPath?(path?: string): Promise<string | null>
}

/** `ctx.clipboard` (2026-12-24+). Declare `"capabilities": ["clipboard"]`; add `"pasteToApp"` for `pasteToLastApp`.
 *
 *  The clipboard holds private things. Start listening from a button the user presses, keep what you store on this
 *  computer and encrypted, and give people a way to pause and to leave apps out. */
export interface PluginClipboardApi {
  status(): Promise<import('../../../../shared/pluginClipboard').ClipboardStatus>
  /** Get every later copy, made in any app. What is on the clipboard already is not reported, nor is what you `write`.
   *  The first time, Forsion asks the user — only when you pass `ask: true`, which belongs in a click handler; without
   *  it the call resolves `{ ok: false, reason: 'needs-permission' }` and shows nothing, so it is safe at startup.
   *  - Copies an app marks as private (password managers), as temporary or as generated are never read; for private ones
   *    you get `{ type: 'skipped', reason: 'concealed' }` with no contents.
   *  - `excludeApps`: app ids (`event.app.id`) whose copies must not reach you. Change it with `setExcludedApps`.
   *    The source is inferred: Forsion looks at the app in front about every 0.4 s, and `event.app` is the earliest one
   *    seen around the copy. When any of those is on the list, or can't be told while the list isn't empty, the copy is
   *    left out (`reason: 'excluded'`). An app visited and left between two looks is not seen.
   *    All windows share the latest list; without `excludeApps` the one in effect stays. It ends when the last window
   *    stops watching.
   *  - `event.app` is null when the app can't be told, and for a copy that came from another device (macOS), which the
   *    list does not cover. On Windows such a copy counts as made in the app in front.
   *  - Every Forsion window runs your plugin. Each copy goes to **one** of them (the main window when it is open), so
   *    call `watch` in all of them and share what you store.
   *  - Text arrives as plain text; images as PNG, at most 20 MB; copied files as paths.
   *  Listening stops with `stop()`, and when the plugin is disabled. */
  watch(cb: (event: import('../../../../shared/pluginClipboard').ClipboardEvent) => void, opts?: { ask?: boolean; excludeApps?: readonly string[] }): Promise<{ ok: true; stop(): void } | { ok: false; reason: import('../../../../shared/pluginClipboard').ClipboardWatchFailure }>
  /** Replace the excluded apps of the running watch. False = not watching, or not a list of strings (nothing changed).
   *  While `watch` still waits for the user, the list counts once it succeeds. */
  setExcludedApps(apps: readonly string[]): Promise<boolean>
  /** Put something on the clipboard. `files` are absolute paths, pasted by Finder / Explorer as the files themselves. */
  write(item: import('../../../../shared/pluginClipboard').ClipboardItem): Promise<boolean>
  /** Copy, bring back the app the user was in before this Forsion window, and paste there. When it cannot paste, the item
   *  is still on the clipboard (`copied: true`) — say so instead of reporting a failure. `target-changed`: the window
   *  order leads to another app than the one last seen in front (minimized or closed), or the front changed meanwhile.
   *  That comparison needs a plugin that is watching; without one only the window order is used. macOS needs Accessibility
   *  permission (`reason: 'no-permission'`). Call it from a click. Present only with the `pasteToApp` capability. */
  pasteToLastApp?(item: import('../../../../shared/pluginClipboard').ClipboardItem): Promise<import('../../../../shared/pluginClipboard').ClipboardPasteReply>
  /** macOS: open the system's Accessibility prompt / settings. Does nothing on Windows. */
  requestPastePermission?(): void
}

/** `ctx.files` (2026-12-24+, local desktop only): files from the user's computer, outside the vault. */
export interface PluginFilesApi {
  /** Absolute path of a file or folder dropped on your view (an item of `event.dataTransfer.files`), or null when it has
   *  none — a picture dragged from a web page. Call it inside the drop handler. */
  pathOf(file: File): string | null
  /** Up to 200 absolute paths. `missing` = nothing is there; `unknown` = it could not be looked at (permissions, a drive
   *  error) — don't treat that as deleted. */
  stat(paths: readonly string[]): Promise<import('../../../../shared/pluginFiles').HostFileInfo[]>
  /** Preview picture (or the file's icon) as a data URL, `size` 16–512 px, default 96. Null when there is none. */
  thumbnail(path: string, size?: number): Promise<string | null>
  /** Start a system drag that carries real files, as if dragged from Finder / Explorer. Call it from `dragstart`, after
   *  `event.preventDefault()`. Several paths make one drag; paths that are gone are left out and returned in `missing`.
   *  `data`: bytes that have no file yet — Forsion writes temporary files for the drag and deletes them later.
   *  `released: true` = the user let go before the drag could begin, so nothing was dragged; stay quiet.
   *  The originals are never moved. The system does not say whether the user dropped them anywhere. */
  startDrag(what: { paths: readonly string[] } | { data: ReadonlyArray<{ name: string; bytes: Uint8Array }> }): Promise<import('../../../../shared/pluginFiles').DragReply>
  /** Show it in Finder / Explorer. */
  reveal(path: string): Promise<boolean>
}

type HostKeys = typeof import('./hostContext').hostMembers
type HostGroup<K extends keyof HostKeys> = Readonly<Pick<PluginContext, HostKeys[K][number]>>
type HostSurface = NonNullable<PluginContext['ui']>

/** The same functions and objects as the final context, grouped by purpose.
 * Groups are shallowly frozen. Availability and permissions follow the original members. */
export interface PluginHost {
  /** Register commands and processors, or run a command where supported. */
  readonly commands: HostGroup<'commands'> & Readonly<Pick<PluginAppApi, 'runCommand'>>
  /** Subscribe to host changes and publish plugin events. */
  readonly signals: HostGroup<'signals'> & Readonly<Pick<PluginAppApi, typeof import('./hostContext').appSignals[number]>>
  /** Access this plugin's data and services. Add-ons receive an account without request. */
  readonly data: Omit<HostGroup<'data'>, 'account'> & {
    readonly account?: Omit<PluginAccount, 'request'> & { readonly request?: PluginAccount['request'] }
  }
  /** Register views and mount UI. The original UI object is available as surface. */
  readonly ui: HostGroup<'ui'> & Readonly<Partial<HostSurface>> & { readonly surface?: HostSurface }
  /** Contribute menu items and open menus with their original overloads. */
  readonly menu: HostGroup<'menu'> & {
    readonly contextMenu?: HostSurface['contextMenu']
    readonly spaceContextMenu?: NonNullable<PluginContext['spaces']>['contextMenu']
  }
}

/**
 * On-demand access to files under `assets/` in your own package (2026-12-18+). Keep `main.js` small and load big
 * parts — code chunks, wasm, fonts — the first time they are needed. `main.js` is not a module, so there is no
 * top-level `await`: do the loading inside an async function, and catch failures:
 *
 * ```js
 * async function loadEngine() {
 *   const url = ctx.assets?.url('assets/engine.js')
 *   if (!url) return null                        // older host, unsupported platform, unsigned package → degrade
 *   try { return await import(url) } catch { return null }   // a URL is not a promise that the load succeeds
 * }
 * ```
 *
 * Only packages whose root `SIGNATURE` verifies against a key pinned in the app get URLs (for now: official packages).
 * Only signed files under `assets/` are served — never `manifest.json`, `SIGNATURE` or your entry file — and each
 * response is checked against its signed sha256. URLs carry the installed version: after an update, old URLs stop
 * resolving instead of mixing versions — call `url()` again.
 *
 * Workers must be same-origin: `fetch` the script and start it from a `blob:` URL. Inside such a worker, relative
 * `import` / `fetch` no longer resolve against your package; pass it absolute URLs from `ctx.assets.url()`.
 * Assets are not secret: other plugins in the same window can read them too. Never put credentials in your package.
 */
export interface PluginAssetsApi {
  /** URL of `relPath` — the full posix path inside your package, `assets/` prefix included (`assets/engine.js`) —
   *  from the host's last verified listing of your package, or `null` when it can't be served here (not the local
   *  desktop app, unsigned, not listed, outside `assets/`, plugin disabled). Never throws; the load itself can still
   *  fail (the package changed on disk, an update replaced it), so callers must handle that. */
  url(relPath: string): string | null
}

export interface PluginContext {
  /** Non-enumerable host capabilities for this activation. Older hosts omit this member. */
  readonly host?: PluginHost
  /** Explicit read-only Agent fields; never export a raw settings blob. Revoked on disable/reload. */
  registerAgentSettings?(def: import('../../../../../tangu-agent/src/contracts/agentSettings').AgentSettingsContribution): void
  /** Replace the read-only note surface (API v1). The host retains document ownership, saving and undo.
   * Mount into the staging element and return a disposer. Failed/late mounts never replace a working surface.
   * The latest active registration wins; disable removes it. Schema/serializer updates are not supported. */
  registerNoteRenderer?(def: import('./noteRenderers').NoteRendererContribution): { dispose(): void }
  account?: PluginAccount
  /** Host-made HTTPS requests to the domains in manifest `network` (2026-11-16+, desktop only; see {@link PluginNetApi}).
   *  Absent on web, mobile and older hosts. */
  net?: PluginNetApi
  /** Websites the user allows one by one, for plugins whose manifest says `userSites` (desktop only; {@link PluginSitesApi}).
   *  `if (ctx.sites)`. */
  sites?: PluginSitesApi
  /** Small secrets (third-party API keys) kept in this computer's system keychain (2026-11-24+, desktop only;
   *  see {@link PluginSecretsApi}). Absent on web, mobile and older hosts. */
  secrets?: PluginSecretsApi
  /** What the user copies, writing back, and pasting into the app they were in (2026-12-24+, macOS and Windows desktop;
   *  see {@link PluginClipboardApi}). Present only when the manifest declares the `clipboard` capability. */
  clipboard?: PluginClipboardApi
  /** Files dropped on your view and dragging real files out of it (2026-12-24+, local desktop only; see
   *  {@link PluginFilesApi}). Absent on web, mobile, the device page and older hosts. */
  files?: PluginFilesApi
  /** Files shipped inside your own package, loaded only when you need them (2026-12-18+, desktop only;
   *  see {@link PluginAssetsApi}). Absent on older hosts; returns `null` on web, mobile and the device page. */
  assets?: PluginAssetsApi
  /** Offer a translation service (DeepL, your own API…) to the whole app (2026-11-24+; same gate as
   *  `ctx.tangu.translate`). See {@link TranslationEngineContribution}. Returns an unregister function; disabling or
   *  reloading the plugin unregisters too. */
  registerTranslationEngine?(def: TranslationEngineContribution): () => void
  /** What translation uses on this device, and switching it to one of your engines (2026-11-24+; same gate). */
  translation?: PluginTranslationApi
  app: PluginAppApi
  registerSlashItem(item: SlashContribution): void
  /** Add an action to the selection bar's "⋯" menu (see SelectionActionContribution). The result goes
   *  through the host's preview + confirm, never straight into the note. Revoked on disable / reload. */
  registerSelectionAction(action: SelectionActionContribution): void
  /** Add a command to the command palette and Settings → Shortcuts (and, with `invoke`, the agent's catalog).
   *  Returns a disposer that removes exactly this registration (2026-11-16+). Registering the same `id` again from
   *  the same plugin replaces the earlier entry in place — one row, updated title / run / hotkey — so a plugin can
   *  add and remove commands at runtime (one per enabled template, say) without being reloaded. All of them still
   *  go away when the plugin is disabled. Older hosts return `undefined` and append a duplicate on re-registration:
   *  call the result as `off?.()` and register each id once there. */
  registerCommand(command: CommandContribution): () => void
  registerTheme(theme: ThemeContribution): void
  /** Adds an image-only preset to Appearance settings; never changes the user's selection. */
  registerAppearance?(preset: import('../../../../shared/startupAppearance').AppearancePreset): () => void
  /** Contribute a font to 设置 → 外观 → 字体. Returns a disposer; the host also revokes it on
   *  disable/reload, so plugins may ignore the return value.
   *  Old hosts (< 2026-08-28) lack it — call as `ctx.registerFont?.(…)`. */
  registerFont?(font: FontContribution): (() => void) | void
  /** @deprecated No live render surface — use registerView. */
  registerPanel(panel: PanelContribution): void
  /** Contribute an item to the global bottom status bar (host-namespaced `plugin:<pluginId>:<id>`;
   *  user-manageable in 设置 → 通知与状态栏). Returns a handle for in-place updates.
   *  Old hosts (< 2026-07-23) return void — call as `const h = ctx.registerStatusItem?.(…)`
   *  and guard `h?.update(…)`. */
  registerStatusItem(item: StatusItemContribution): StatusItemHandle | void
  /** Contribute a workbench view (registered as engine view type `plugin:<pluginId>:<id>`). */
  registerView(view: ViewContribution): void
  /** Contribute a custom file type: tree icon + dedicated editor view + click-to-open. Declare the same
   *  suffixes in manifest `fileExtensions`. See FileTypeContribution. */
  /** Returns false when EVERY declared suffix is already owned by a built-in file type — the host
   *  refuses the registration (built-ins win, except an overridable one claimed with
   *  `override: true`; see FileTypeContribution.override) and the plugin should stand down entirely
   *  (skip its file creator / slash item too, or the user sees duplicate "New X" entries).
   *  Older hosts return undefined, so test with `=== false`. */
  registerFileType(def: FileTypeContribution): boolean | void
  /** Contribute an inline renderer for `![[…]]` embeds this plugin recognises (e.g. its own file type). */
  registerEmbedRenderer(def: EmbedRendererContribution): void
  /** Contribute a native result card for one of your engine half's tools (2026-10-19+). Absent on older hosts: call as
   *  `ctx.registerToolResultRenderer?.(…)`. See ToolResultRendererContribution. */
  registerToolResultRenderer?(def: ToolResultRendererContribution): void
  /** Register a widget you draw yourself (2026-12-19+): it can show under a reply for your tools' calls and be pinned
   *  to the card rail, dashboards and Home. A plugin that has both should register the widget and skip the matching
   *  result renderer. Absent on older hosts: call as `ctx.registerWidget?.(…)`. See WidgetContribution. */
  registerWidget?(def: WidgetContribution): void
  /** Describe your engine half's tool calls in plain language in the chat's process rows (2026-11-13+). Absent on older
   *  hosts: call as `ctx.registerToolLabel?.(…)`. See ToolLabelContribution. */
  registerToolLabel?(def: ToolLabelContribution): void
  /** Contribute a "新建 …" entry into the file tree's right-click menu (root + folder). See FileCreatorContribution. */
  registerFileCreator(def: FileCreatorContribution): void
  /** Hook into the host's template flows (2026-11-16+): run `process` on a template before the host's own variable
   *  substitution (template picker insert, daily note), and list extra template folders in the host picker. Returns a
   *  disposer; the host also removes it on disable / reload. Older hosts lack it: `ctx.registerTemplateProcessor?.(…)`.
   *  See TemplateProcessorContribution. */
  registerTemplateProcessor?(def: TemplateProcessorContribution): () => void
  /** Give a brand-new empty note its initial content before the host writes it (2026-11-16+), e.g. folder templates.
   *  Returns a disposer; the host also removes it on disable / reload. Older hosts lack it: `ctx.registerNoteBirth?.(…)`.
   *  See NoteBirthContribution. */
  registerNoteBirth?(def: NoteBirthContribution): () => void
  /** Open (or focus) one of this plugin's own registered views. Defaults to the main area;
   *  pass { location: 'left' | 'right' } to dock it into a sidebar (2026-08-25+, older hosts
   *  ignore the option and open in main), or 'bottom' for the native bottom panel (2026-10-02+).
   *  ⚠️ Older desktop hosts open an unknown location in main, which navigates the active main view away:
   *  check `viewLocations` before asking for 'bottom'. No-op on hosts without a workbench. */
  openView(viewId: string, opts?: { location?: PluginViewLocation; params?: Record<string, unknown> }): void
  /** Where `openView` (and a Space's `layout`) can dock this plugin's views on this host (2026-10-02+).
   *  Desktop/Web: main, left, right, bottom; mobile has no bottom panel. Undefined on older hosts and on hosts
   *  without a workbench: feature-detect with `ctx.viewLocations?.includes('bottom')`. */
  readonly viewLocations?: readonly PluginViewLocation[]
  /** Close every open instance of one of this plugin's own views, wherever it is docked (2026-10-02+). A side
   *  panel that loses its last view shows the host's empty placeholder; the bottom panel collapses — as when the
   *  person closes the tab. A collapsed panel keeps its stash. No-op without a workbench; absent on older hosts.
   *  A view the Space pins (`"pinned": true` in the recipe) keeps its last instance in that panel.
   *  `{ collapse: true }` (2026-10-18+): when a side panel holds nothing but this view, fold the panel away instead
   *  (the view waits in the stash and comes back when the person reopens the panel, or on your next `openView`).
   *  A panel that was folded until your `openView` unfolded it is folded again, unless the person has moved on to another
   *  view in it (hosts after 2.15.15). Otherwise it closes as usual. Older hosts ignore the option and leave the placeholder. */
  closeView?(viewId: string, opts?: { collapse?: boolean }): void
  /** Swap this plugin's view `fromViewId` for `toViewId` where it stands (2026-10-02+): open tabs change in place
   *  (same panel and size, the layout is not rebuilt, the active tab stays where it was), a collapsed panel keeps the
   *  new view in its stash and stays collapsed, and the Space's panel defaults follow. This is the "launch layout →
   *  project layout" move (a list in the left panel becomes the project's media). Returns how many instances were
   *  replaced; 0 when `fromViewId` is open nowhere — then decide yourself whether to `openView` (that one expands a
   *  collapsed panel). Absent on older hosts: fall back to `openView`.
   *  When the Space pins `fromViewId` (`"pinned": true` in the recipe) it is not replaced: `toViewId` opens as a tab
   *  beside it (in the stash for a collapsed panel) and comes to the front if `fromViewId` was in front; the count is
   *  then the tabs newly opened, 0 if `toViewId` was already there. Swapping back removes only `toViewId`. */
  replaceView?(fromViewId: string, toViewId: string, opts?: { params?: Record<string, unknown> }): number
  /** Open one of this plugin's registered views in a host-owned Floating Panel.
   *  Desktop uses a native window; Web uses an overlay. Feature-detect on older hosts/mobile. */
  openFloatingPanel?(viewId: string, opts?: PluginFloatingPanelOptions): void
  /** Open one of this plugin's registered views in the compact native Mini Panel.
   *  Desktop-only; feature-detect on older hosts and Web/mobile. 2.13.8+: Mini windows can be open side by side —
   *  the same viewId (+ `key`) reuses its window, other views / keys open their own, up to the host's limit
   *  (the host tells the user when it is reached; the call never throws). */
  openMiniPanel?(viewId: string, opts?: PluginMiniPanelOptions): void
  /** One way to open your views, with where (`layer`) and what it looks like (`form`) written apart (2.13.8+; older hosts lack
   *  it — feature-detect `ctx.workspace?.open`). openView / openMiniPanel / openFloatingPanel are this with fixed options and
   *  keep working. `target` is one of your own view ids, or `{ view, params }`. Bad options throw a TypeError at once; a view
   *  that cannot be opened resolves `{ ok: false, reason }` ('limit' = too many Mini windows, the host already told the person).
   *  Floating cards close with your plugin (disable / reload), and when you call `close()` or the person closes them. */
  workspace?: {
    open(target: string | { view: string; params?: Record<string, unknown> }, opts?: PluginOpenOptions): Promise<PluginOpenResult>
    /** The looks this host knows (2026-11-26+; older hosts lack it). Check `forms?.includes('bare')` before opening a desktop window. */
    readonly forms?: readonly PluginViewForm[]
  }
  /** Contribute a list source to the unified workspace sidebar (2026-08-25+). Old hosts lack it:
   *  always call as `ctx.registerListSource?.(…)`. See ListSourceContribution. */
  registerListSource?(src: ListSourceContribution): void
  /** Offer a read-only feed in combined database views. Called only when selected. */
  registerDatabaseSource?(source: DatabaseSourceContribution): void
  /** What this host's list can do beyond flat rows (2026-10-10+): 'tree' = `ListItem.parent` and
   *  folder rows, 'items' = dragging rows onto rows, 'rename' = in-place rename, 'group' = group heads
   *  (`folderStyle: 'group'`, `defaultOpen`; 2026-10-14+). Older hosts lack the field — treat a missing
   *  entry as "not supported" and keep emitting flat rows there. */
  readonly listCapabilities?: readonly ('tree' | 'items' | 'rename' | 'group' | 'folderOpen')[]
  /** Show a top-right notification card (2026-07-23+). Source is auto-labelled with the plugin
   *  name and users can mute per plugin in 设置 → 通知与状态栏 — treat it as a mutable hint, not a
   *  data channel. error level is sticky (manual close) by default. Old hosts lack this API:
   *  always call as `ctx.notify?.(…)`. For persistent state prefer registerStatusItem.
   *  `action` (2026-10-17+): one button on the card, e.g. Undo after a delete — the card then stays about 8 seconds;
   *  `run` is not called once the plugin is disabled. `key` (2026-10-17+): a later card with the same key replaces the
   *  earlier one instead of stacking (keys are per plugin). Older hosts ignore both: keep the action reachable elsewhere.
   *  On a phone (narrow window) the card is a one-line banner under the status bar, one at a time, for 5 seconds; a later
   *  card with the same key swaps the words and button in place without restarting that time, and after a card from your
   *  plugin leaves, new ones are held back for a while (30 s, 2 min if the person swiped it away) — the call still succeeds.
   *  `undo: true` (2026-11-15+): this card is the way back from something the person just did (Undo after a delete): it
   *  stays 8 seconds on a phone and is never held back. `urgent: true` (2026-11-15+): someone (a person or an agent) is
   *  stopped and waiting for the person; never held back on a phone, but not sticky either. Older hosts ignore both. */
  notify?(message: string, opts?: { level?: 'info' | 'success' | 'warning' | 'error'; title?: string; sticky?: boolean; action?: { label: string; run(): void }; key?: string; undo?: boolean; urgent?: boolean }): void
  /** The host UI's current language (2026-08-14+). Plugins ship bilingual strings and pick with this.
   *  Optional in the type only because API v1 hosts predate it — every current host injects it, so
   *  always call as `ctx.getLocale?.() ?? 'zh'` (Chinese is the canonical fallback). */
  getLocale?(): 'zh' | 'en'
  /** Fires when the user switches language — re-render your DOM here (only *changes* are reported;
   *  read the initial value from getLocale()). Returns an unsubscribe. The host also drops every
   *  subscription a plugin made when it is disabled/reloaded/its setup throws, so a forgotten
   *  unsubscribe can't leak — but dispose yours anyway. Old hosts lack it: `ctx.subscribeLocale?.(…)`. */
  subscribeLocale?(cb: (locale: 'zh' | 'en') => void): () => void
  /** Your messages in both languages (2026-10-26+) → `t(key, vars)`: the current language, then Chinese, then the key
   *  itself (the host's own fallback); `{name}` placeholders are filled from `vars`. Keys present in `zh` but missing
   *  in `en` are reported once in the console. Read `t()` where you draw, or pass `() => t('key')` as a PluginText.
   *  Feature-detect: `ctx.i18n?.define`. */
  i18n?: { define(messages: { zh: Record<string, string>; en: Record<string, string> }): (key: string, vars?: Record<string, string | number>) => string }
  /** Add a stylesheet (2026-10-26+) instead of `document.head.append(style)`: the host removes it on disable / reload.
   *  `update(css)` replaces the text. Feature-detect: `ctx.addStyle?.(css)`. */
  addStyle?(css: string): { update(css: string): void; dispose(): void }
  /** Declare a tunable setting (drawn in the "General" group of your plugin's settings page; localStorage-backed). */
  registerSetting(def: SettingContribution): void
  /** 自绘设置面板(2026-08-15+)。声明式旋钮装不下的复杂设置走这里。见 SettingsViewContribution。
   *  2026-11-18 起画在插件设置页上(自定义块),不再画在插件详情页。旧宿主没有:`ctx.registerSettingsView?.(…)`。 */
  registerSettingsView?(def: SettingsViewContribution): void
  /** Your settings page as data (2026-11-18+): the host lists your plugin under Settings › Plugin settings and draws the
   *  page with its own settings parts — see SettingsPageContribution. Feature-detect: `ctx.registerSettingsPage?.(…)`;
   *  older hosts: `registerSettingsView` + `ctx.ui.mountSettingsPage`. */
  registerSettingsPage?(def: SettingsPageContribution): void
  /** 往商店左栏加一页(2026-10-05+,只认首方内置包,见 StoreViewContribution)。
   *  旧宿主没有,而且**不能**拿 registerSettingsView 顶替(那会把页面画进插件详情页):`ctx.registerStoreView?.(…)`,没有就不注册。 */
  registerStoreView?(def: StoreViewContribution): void
  /** 就绪检查(2026-09-21+),对应 manifest `onboarding.requires` 的 `{ kind: 'check', id }`。见 ReadinessContribution。
   *  旧宿主没有:`ctx.registerReadiness?.(…)`。 */
  registerReadiness?(def: ReadinessContribution): void
  /** Rows on the Harness card and items in the conversation menu for agents that run on an external engine
   *  (2026-11-15+, desktop; the DSH fusion plugin uses it). Forsion itself draws only "Runs on"; the rest belongs to the
   *  plugin that runs that engine and goes away when it is disabled. Call `refresh()` when your rows change.
   *  Feature-detect: `ctx.registerEngineHarness?.(…)`. */
  registerEngineHarness?(def: PluginEngineHarness): { refresh(): void; dispose(): void }
  /** 往笔记编辑器里注 ProseMirror 插件(2026-08-15+)。片段展开、按键拦截、行内装饰这类
   *  「必须住在编辑器里」的能力靠它 —— v3 块编辑器与 v4 统一编辑器共用同一个编辑器工厂,注一次两端到位。
   *
   *  factory 在**每个编辑器实例**创建时调用一次(一篇笔记在 v3 下是很多个小编辑器),返回的插件
   *  归那一个实例所有。宿主把返回插件的 `props.*` 处理器包了 try/catch:第三方代码在按键热路径上
   *  抛错不会连坐整个编辑器(state.apply 不包 —— 那里吞异常等于放任状态损坏)。
   *
   *  ⚠️能力边界:拿到 EditorView 就能读写当前打开笔记的全文。这是把外置插件**本来就有的**
   *  renderer ambient authority 收进受支持契约,不是新开权限档(同只读 vault 查询面的口径)。
   *  ⚠️插件禁用后已建好的编辑器不会当场摘掉扩展 —— 宿主会让编辑器重建,但那是下一拍的事。
   *
   *  旧宿主没有:`ctx.registerEditorExtension?.(…)`。 */
  registerEditorExtension?(factory: EditorExtensionFactory, opts?: EditorExtensionOptions): void
  /** 读本插件的私有 JSON blob(`~/.forsion/plugins-data/<id>.json`)。没写过 / 宿主缺位 → null(存的就是 `null` 时也读回 null)。
   *  **存过却读不出来**(读错误、零字节、写到一半、被手改坏)→ reject,`err.code === 'plugin-data-unreadable'`,
   *  `err.reason` 为 `'read-failed' | 'invalid-json'`(2026-11-17 起;之前宿主把这些也当没写过回 null)。
   *  接到它别按默认值往下走再 saveData —— 那会把用户原来那份整个盖掉;停用相关功能、提示用户、等下次重试。
   *  原件宿主不动;插件接住错误后仍然 saveData 时,桌面 / 手机宿主先把原件另存一份(`<id>.json.unreadable-<时间>`),
   *  拷不出原件就拒绝这次写(saveData reject)。`syncData` 插件:本机内容坏了而云端有一份时,loadData 直接用云端那份恢复;
   *  读失败后插件仍存的数据,在和云端对上之前都不推、也不在冲突里盖掉云端那份(之后读成功了、重启了也一样;
   *  插件这次运行里读失败过一次,到重新加载之前它的保存都这样处理);下次连上云端:云端有一份就换成云端那份,
   *  被换掉的本机数据宿主先另存(`<id>.json.replaced-<时间>`),云端没有才推本机这份(推的时候别的设备刚建了一份就让给它)。
   *  registerSetting 是「一键一个字符串」,存不下片段库这类大块数据,也没有原子性。
   *  旧宿主没有:`await ctx.loadData?.() ?? 默认值`(旧宿主读不出来时仍回 null)。 */
  loadData?<T = unknown>(): Promise<T | null>
  /** 原子写本插件的私有 JSON blob(整体覆盖)。宿主缺位时静默 no-op。转成 JSON 什么都没有的值(函数、`toJSON` 回
   *  undefined)→ reject,什么都不写(2026-11-18 起;之前会写进空内容,下次读就成了读不出来)。BigInt、循环引用本来就会 reject。
   *  manifest 写 `"syncData": true` → 登录后这份随账号跨设备同步(本地优先,整份取较新的;单份 ≤512KB)。
   *  网页设备页(Unit)上整份按发出去的 UTF-8 JSON 计,上限 1 MB:超了 reject,`err.code === 'plugin-data-too-large'`、
   *  `err.limitBytes` / `err.bytes` 是上限和这次的大小,什么都不传(2026-12-08 起;之前上传完才被拒,只报 `Plugin data HTTP 413`)。
   *  会一直长的东西(运行日志、历史)自己封顶,收到这个错误就缩小再存,别拿同一份重试。 */
  saveData?(value: unknown): Promise<void>
  /** Plugin data folder (2026-11-26+): files that belong to the plugin itself — drafts, renders, caches, indexes,
   *  snapshots, logs, bundled tools — kept **outside the user's vault**, binary or text, any size. Use it for
   *  everything the user would not open from the file tree; keep only notes (and files notes embed) in the vault via
   *  `ctx.app.workFolder()`. Self-check: "after uninstalling this plugin, would the user still want this in the vault?"
   *
   *  Location: desktop `~/.forsion/tangu/plugin-data/<plugin ID>/` (dev: `~/.forsion-dev/…`) — the same folder as an
   *  engine plugin with the same ID (`paths.dataDir`); an engine plugin shipped inside your bundle reaches it through
   *  `paths.bundleDataDir`. Mobile: the app's private data folder. Not synced with the account, not in the vault, no
   *  library needed. Web and shared pages: absent (`ctx.storage?.…`), as are older hosts — fall back to your old way.
   *
   *  Two layers: `ctx.storage` follows the app (survives switching vaults); `ctx.storage.vault()` is a separate folder
   *  per library (indexes / caches derived from one vault's notes), `null` with no library open. `cache/` in either
   *  layer is yours to regenerate: the plugin page's "Clear cache" empties it. Reserved: top-level `vaults/` (app layer), `.forsion-imports/` (vault layer).
   *  See `PluginStorage` for every method. */
  storage?: PluginStorage
  /** Host-native UI primitives (2026-09-07+). A plugin keeps ownership of its content DOM and gives
   *  the host a shell to overlay plus its scroll/content roots. Old hosts omit the whole member.
   *  Every mount here renders inside a host-owned layer added to the element you pass (`display:contents`, so
   *  your element's height / flex still apply). `dispose()` removes that layer synchronously: the element is
   *  yours again at once — clear it, or mount on it again. Change a live mount through the handle's `update()`;
   *  dispose + mount is a fresh instance. One element holds one host mount at a time: mounting on an element
   *  whose previous mount was not disposed retires that mount first — fully, as if you had disposed it — and
   *  its handle goes inert (the same holds for `ctx.app.mountBlocks`, `ctx.table.mount`, `ctx.dashboard.mount`
   *  and `ctx.tangu.mountChat`; the call order decides, not which one finishes loading first).
   *  `mountFloatingToc` is the exception: it overlays `shell` without taking it over, so it neither retires nor
   *  is retired by other mounts on the same element. Don't select host nodes with `el > …`. */
  ui?: {
    /** Temporary native mobile header for a view's overlay. Dispose when the overlay closes.
     *  The system back gesture and the header arrow both call `onBack`. `toList`: the header belongs to a page under
     *  the Space's phone list rather than an overlay, so back slides the list in (following the finger on an edge
     *  swipe) and `onBack` runs once the list is showing, whichever way the user got there. A cancelled swipe calls nothing.
     *  Present only with native chrome; callbacks stop on plugin disable. */
    claimHeader?(opts: { title: string; back: string; onBack(): void; toList?: boolean }): { dispose(): void }
    /** Native touch feedback. Present only on a capable platform host; system preferences apply.
     *  Call once for an accepted user gesture. No-op after the plugin is disabled. */
    haptic?(kind: 'tick'): void
    /** The native model menu. Selection stays local; never writes global defaults. Feature-detect on older hosts. */
    mountModelPicker?(el: HTMLElement, opts: import("../../../../shared/pluginModelPicker").PluginModelPickerOptions): import("../../../../shared/pluginModelPicker").PluginModelPickerHandle
    /** Native Amadeus editor for Markdown owned by the caller (API drafts, etc.). No active-vault access unless you
     *  pass `vault: true` (2.13.8+; older hosts ignore it — `ctx.ui.mountMarkdown` arrived in the same version).
     *  By default a row of buttons switches between the visual editor, Markdown source and the published preview;
     *  `modes: false` draws no row and keeps the visual editor only (an editor inside your own card or cell).
     *  Hosts up to 2.13.2 ignore `modes` and always draw the row. */
    mountMarkdownEditor?(
      el: HTMLElement,
      opts: import('../../../../shared/markdownEditor').PluginMarkdownEditorOptions,
    ): import('../../../../shared/markdownEditor').PluginMarkdownEditorHandle
    /** Read-only Markdown, drawn like a chat answer (2.13.8+): GFM, `$math$` / `$$math$$`, and `[[links]]` that open the
     *  note from the open vault beside the view (unresolved ones read dimmed). A single newline is a line break, as the editor writes it. Code blocks get a copy button but never a run button;
     *  `![[embeds]]` stay links. Cheap enough for one per list row. Change it with `update({ markdown })`. */
    mountMarkdown?(
      el: HTMLElement,
      opts: import('../../../../shared/markdownEditor').PluginMarkdownOptions,
    ): import('../../../../shared/markdownEditor').PluginMarkdownHandle
    /** 在视口坐标 (x, y) 开一个宿主样式的右键菜单(2026-10-18+),和内置主页、Ribbon 的右键菜单一个样子;放不下自己翻面。
     *  `items`:`{ label, run(), checked?, disabled?, danger? }`(给了 `checked` 的那一组前面画勾)。同一时刻只开一个,
     *  点菜单外 / Esc / 窗口失焦 / 点了某一项都会关;返回关闭函数。旧宿主没有:`ctx.ui?.contextMenu?.(…)`。
     *  菜单限高,项多 / 窗口矮时自己滚(最多 200 项)。`opts.keepOpen`:点了某一项不关(勾选清单连勾);插件改完状态调
     *  返回句柄的 `update(items)` 换一份行(勾和 run 都换成新的;空列表 = 关)。早于这一版的宿主不认 opts、点了照关,
     *  返回的也没有 `update` —— 拿 `typeof close.update === 'function'` 判。
     *
     *  2026-10-26+: rows take `icon` (vocabulary name), `shortcut` (key hint), and the list takes `{ separator: true }`
     *  and `{ section: 'Heading' }` entries; labels take PluginText. Instead of (x, y) pass `{ anchor: button, align }`
     *  to open under a button (the host measures it and handles UI zoom). Android uses a native sheet for single
     *  picks, with menu sections as sheet groups. `keepOpen` uses a web menu and `update` switches an open sheet to a web menu. `opts.onClose` runs
     *  once when the menu closes, however it closed. Older hosts drop the new fields — feature-detect with
     *  `ctx.ui.icon`, which arrived in the same version. */
    contextMenu?(x: number, y: number, items: PluginContextMenuEntry[], opts?: PluginContextMenuOptions): PluginMenuHandle
    contextMenu?(at: PluginAnchor, items: PluginContextMenuEntry[], opts?: PluginContextMenuOptions): PluginMenuHandle
    /** Shared prompt input + live model catalog. Local draft; the plugin owns submission.
     *  Feature-detect on older hosts. The host disposes mounts on disable/reload/setup failure.
     *  `modelPicker` / `toolbar` / `suggest` / `insertText` arrived together: older hosts ignore the options, so check
     *  `typeof box.insertText === 'function'` on the returned handle. Later additions that a handle can't reveal
     *  (an array of `suggest` triggers, the menu opening upward, the host's `@` panel via `mentions` / `onMention`) are listed in
     *  `chatBoxCapabilities`. */
    mountChatBox?(
      el: HTMLElement,
      opts: import('../../../../shared/chatBox').PluginChatBoxOptions,
    ): import('../../../../shared/chatBox').PluginChatBoxHandle
    /** What this host's Chat Box does beyond the options it has always taken (2026-11-04+), see `CHAT_BOX_CAPABILITIES`.
     *  Missing field = none of them: e.g. pass `suggest` as an array only when this includes `'suggestMany'`. */
    readonly chatBoxCapabilities?: readonly import('../../../../shared/chatBox').ChatBoxCapability[]
    /** 2026-11-21+ (with `chatBoxCapabilities` `'format'`): read a `format: 'inline'` value — e.g. a task title written by that
     *  Chat Box — as runs of text with their marks, in the same grammar the box writes. Synchronous, never throws.
     *  `[[wiki]]` runs carry `wiki`; join every `text` for the plain reading (labels, tooltips, notifications, sorting). */
    parseInlineMarkdown?(markdown: string): import('../../../../shared/chatBox').ChatBoxInlineToken[]
    mountFloatingToc(
      shell: HTMLElement,
      opts: PluginFloatingTocOptions,
    ): PluginFloatingTocHandle
    /** The host's selection bar for your own view (2026-10-13+): the strip that appears over selected text, with
     *  the same shared actions as in chat and notes (Ask Tangu, Translate, selection actions from any plugin behind
     *  "⋯") plus the tools you declare. Unlike the other mounts it adds nothing to `root` and takes nothing over —
     *  the bar floats above the page — so it neither retires nor is retired by other mounts on that element.
     *  A view that never calls this gets no bar. Feature-detect on older hosts (`ctx.ui?.mountSelectionBar`) and
     *  keep drawing your own menu there. The host disposes it on disable / reload. */
    mountSelectionBar?(root: HTMLElement, opts?: PluginSelectionBarOptions): PluginSelectionBarHandle
    /** The host's tool island for your own view (2026-11-04+): a capsule of tool buttons centred at the top of
     *  `root`, docked at the bottom when `root` is narrower than 520 px; the current tool gets a highlight that
     *  slides over. Same skin as the Mini window's top bar. Like `mountFloatingToc` it overlays `root` without
     *  taking it over (`root` becomes `position: relative` while mounted if it was static). Clicking a button
     *  doesn't take focus from your view; a keyboard user's focus stays on the same button across `update` /
     *  `setActive`. Leave about 56 px at the top of your content for it. Pass the frame that doesn't scroll (the island
     *  is a layer inside `root`, so a scrolling `root` takes it along). Pointer events on the island and slots bubble to
     *  `root`: skip `e.target.closest('.lcl-isle-layer')` in your own pan / draw handlers. Feature-detect on older hosts
     *  (`ctx.ui?.mountToolIsland`) and draw your own bar there. The host disposes it on disable / reload. */
    mountToolIsland?(root: HTMLElement, opts: PluginToolIslandOptions): PluginToolIslandHandle
    /** The host's settings parts as one page description (2026-10-17+): groups of rows (switch, value, buttons,
     *  input, segmented, select, pick-to-run choice, stepper, code + copy), usage meters, empty / loading / error
     *  states, and `custom` blocks for anything else. You give data and callbacks; the host draws them with its own
     *  panels and lays them out per device (compact controls stay at the right on phones, wide ones wrap; a choice
     *  becomes one button + a half sheet). All text comes from you. `update(schema)` replaces the whole description;
     *  rows are keyed by `id`. Feature-detect on older hosts (`ctx.ui?.mountSettingsPage`) and keep your own page there.
     *  The host disposes it on disable / reload. See `shared/settingsPage.ts`. */
    mountSettingsPage?(
      el: HTMLElement,
      schema: import('../../../../shared/settingsPage').PluginSettingsPageSchema,
    ): import('../../../../shared/settingsPage').PluginSettingsPageHandle
    /** One settings part on its own (2026-10-17+): the same item shapes as in `mountSettingsPage`, placed wherever you
     *  want — e.g. inside a `custom` block. Feature-detect: `ctx.ui?.mountSettingsItem`. */
    mountSettingsItem?(
      el: HTMLElement,
      item: import('../../../../shared/settingsPage').PluginSettingsItem,
    ): import('../../../../shared/settingsPage').PluginSettingsItemHandle
    /** Your view's view modes (2026-10-19+): two to four ways to look at the same thing ("Transcript / Notes / Summary").
     *  The host draws the switch at the left end of the view's 32px head row and owns everything around it: ⌥⌘V
     *  (Ctrl+Alt+V) to the next mode, one "View: X" entry per mode in the command palette, icons only under 480px of view
     *  width and a "Current ▾" menu under 320px, the phone top bar. `el` is the element `mount()` received (or one
     *  inside it). `onChange` runs when the user switches; your own `set()` doesn't call it. Put the buttons of your own
     *  toolbar into `handle.actions` (the right end of the same row) so the view keeps a single head row. Calling it
     *  again on the same view replaces the previous one; the host removes it on disable / reload / view close.
     *  Remember the mode per thing you show (a record, a file) yourself — the host stores nothing. Throws for fewer
     *  than 2 or more than 4 modes. Feature-detect on older hosts (`ctx.ui?.setViewModes`) and keep your own tabs there. */
    setViewModes?(el: HTMLElement, spec: import('./pluginViewModes').PluginViewModesSpec): import('./pluginViewModes').PluginViewModesHandle
    /** A yes / no question in the host's dialog (2026-10-26+), instead of `window.confirm` or a hand-made `<dialog>`.
     *  Resolves true for the main button, false for Cancel / Escape / a click on the backdrop / the plugin being
     *  disabled. Enter = main button; focus starts on it (on Cancel when `danger`). On Android it is the native
     *  confirm sheet. Feature-detect: `ctx.ui?.confirm`. */
    confirm?(opts: PluginConfirmOptions): Promise<boolean>
    /** The host's dialog frame (2026-10-26+): 420px (or 560px), the card surface, title, a line of text, your content
     *  in `mount(el)`, buttons at the bottom right with the main one rightmost. The host owns centering, the backdrop,
     *  Escape, the focus trap, and the open / close motion. Closed on disable / reload. Feature-detect: `ctx.ui?.openDialog`. */
    openDialog?(opts: PluginDialogOptions): PluginDialogHandle
    /** Theme-aware container. The host disposes it on disable or reload. */
    mountSurface?(el: HTMLElement, options: PluginSurfaceOptions): PluginSurfaceHandle
    /** A segmented switch or a select sized for a toolbar / view head (2026-10-26+) — the settings parts are rows (56px)
     *  and don't belong in a toolbar. See PluginToolbarControl. Feature-detect: `ctx.ui?.mountControl`. */
    mountControl?(el: HTMLElement, control: PluginToolbarControl): PluginControlHandle
    /** A small panel anchored to one of your elements (2026-10-26+): the host's popover surface (same material as its
     *  menus), placed under (or above) `anchor`, kept on screen, UI zoom handled; Escape, a click outside and the window
     *  losing focus close it. What goes inside is yours (`mount(el)`; settings parts fit well). One open at a time per
     *  plugin. Closed on disable / reload. Feature-detect: `ctx.ui?.popover`. */
    popover?(anchor: HTMLElement, opts: PluginPopoverOptions): { update(): void; dispose(): void }
    /** A vocabulary icon as a fresh `<svg>` element (2026-10-26+) for your own buttons — no more copied lucide paths.
     *  Follows `currentColor`; `size` in px (default 16). An unknown name returns null and is reported once in the
     *  console. The first call for a given name returns the element already sized but still empty; its paths are
     *  filled in a microtask, before the next paint (2026-11-15+). Append it as it is, and call `icon` again for each
     *  copy instead of cloning or serializing it in the same tick. Feature-detect: `ctx.ui?.icon`. */
    icon?(name: PluginIconName | (string & {}), opts?: { size?: number }): SVGSVGElement | null
    /** The host's empty state in your own view (2026-10-26+) — the same one the built-in views and your list source's
     *  `empty` use. See PluginEmptyState. Feature-detect: `ctx.ui?.mountEmptyState`. */
    mountEmptyState?(el: HTMLElement, opts: PluginEmptyState): { update(patch: Partial<PluginEmptyState>): void; dispose(): void }
    /** Chat parts (2026-12-28+): the pieces the host's own chats are made of. Data in, callbacks out; every text is
     *  drawn as text, and language and theme changes redraw in place. A part is disposed for you when the view, dialog,
     *  popover or float around it closes. Each method may be missing (older hosts,
     *  hosts without the chat interface), so check them one by one.
     *
     *  The card behind an avatar. One at a time: opening another closes it, and opening it again on the same anchor
     *  while it is open closes it. The host keeps `aria-expanded` on the anchor. On a phone it is a bottom sheet. */
    openProfileCard?(anchor: HTMLElement, card: PluginProfileCard): { update(patch: Partial<PluginProfileCard>): void; dispose(): void }
    /** The bar on top of a conversation: avatar, name, status, one button. */
    mountContactBar?(el: HTMLElement, bar: PluginContactBar): { update(patch: Partial<PluginContactBar>): void; dispose(): void }
    /** The conversation itself: bubbles, time lines, grouping and hover actions. `el` needs a definite height. */
    mountMessageList?(el: HTMLElement, list: PluginMessageList): PluginMessageListHandle
    /** Split one message into the bubbles the host's own chats would draw (blank line = new bubble), for `PluginChatMessage.bubbles`.
     *  Only plain prose is split; text with code, a table, a heading, a quote or a formula comes back whole, and list items stay with
     *  the paragraph before them. */
    splitChatText?(text: string): string[]
    /** Two-line conversation rows with time and unread count. */
    mountConversationList?(el: HTMLElement, list: PluginConversationList): PluginConversationListHandle
    /** The large avatar, name and line at the start of a conversation. */
    mountContactHero?(el: HTMLElement, hero: PluginContactHero): { update(patch: Partial<PluginContactHero>): void; dispose(): void }
    /** The host's web page card (2026-10-28+): thumbnail, name with a status, one address line, one note line and
     *  buttons — the card the host itself draws for HTML files and running dev servers in chat, so a page you draw
     *  reads as the same family. Use it inside a tool result card, a view or a list. Feature-detect on older hosts. */
    mountWebCard?(el: HTMLElement, card: PluginWebCard): { update(patch: Partial<PluginWebCard>): void; dispose(): void }
    /** The web page of a service your plugin runs on this computer, filling `el` (2026-11-15+; desktop only, `undefined`
     *  on web and mobile). It is a top-level page in a guest Forsion owns rather than an iframe, so the service's own
     *  cookies work (SameSite=Strict too). `url` must be http(s) on 127.0.0.1, localhost or [::1]. Cookies and storage
     *  live in a partition of your plugin's own, never the built-in browser's. The page moves only within its own
     *  origin; other links open the way chat links do. It gets no Forsion API and no microphone, camera, location or
     *  notifications — only clipboard writes. Keyboard focus inside it stays with the page (as in the built-in browser).
     *  The host removes it on disable / reload. */
    mountWebSurface?(el: HTMLElement, opts: PluginWebSurfaceOptions): PluginWebSurfaceHandle
    /** Forsion's video player with its own controls, for video on websites the user allowed. Present together with
     *  `ctx.sites`. It fills `el`, which needs a height of its own. Not related to `ctx.media`, which makes videos. */
    mountVideoPlayer?(el: HTMLElement, opts: PluginVideoPlayerOptions): PluginVideoPlayerHandle
    /** Your view's head row (2026-10-26+): the same 32px row `setViewModes` draws, without needing view modes — a title
     *  at the left and your buttons at the right (`handle.actions`). Works together with `setViewModes`: the switch comes
     *  first, then the title, then the buttons of both. `el` = the element `mount()` received. Calling it again on the
     *  same view replaces the previous one; removed on disable / reload / view close. Feature-detect: `ctx.ui?.setViewHead`. */
    setViewHead?(el: HTMLElement, opts?: PluginViewHeadOptions): PluginViewHeadHandle
    /** One typed entry point for the host parts (2026-10-26+): `ctx.ui.mount('menu' | 'popover' | 'dialog' | 'segmented' |
     *  'select' | 'emptyState' | 'webCard' | 'icon', el, props)` → `{ update, dispose }`. Same parts as the calls above; meant for
     *  React / Vue plugins, which mount on a ref and dispose in their effect cleanup. Feature-detect: `ctx.ui?.mount`. */
    mount?<K extends keyof PluginUiParts>(name: K, el: HTMLElement, props: PluginUiParts[K]): PluginUiPartHandle<PluginUiParts[K]>
    /** (2026-12-26+) The same thing changed place: slide `el` from where it was to where it is now (250ms).
     *  `from` = the `getBoundingClientRect()` you took before the redraw; `el` = its element after the redraw, the same
     *  node or a new one. The host handles interface zoom and reduced motion. Nothing happens when `from` or `el` is
     *  missing or it did not move; an inline element (`<span>`) needs `display: inline-block` to move. Calling it again
     *  replaces a slide that is still running. Feature-detect on older hosts (`ctx.ui?.slideFrom?.(…)`): there it is simply in place. */
    slideFrom?(el: Element | null | undefined, from: { left: number; top: number } | null | undefined): void
    /** The host tooltip on one of your own elements (2026-10-23+), instead of a native `title` or a hand-made one:
     *  the same tooltip as the host's own buttons and sidebar rows. It appears after 300ms of hovering; moving to a
     *  neighbouring element that also has one hands the open tooltip over without replaying its animation; keyboard
     *  focus (:focus-visible) shows it at once without animation; pressing the element or scrolling hides it.
     *  `content` is one line, or several (the first is the title, the rest secondary text). `opts.side` is the
     *  preferred side (default `'top'`); it flips when there is no room. The tooltip does not name the element —
     *  keep an `aria-label` on icon buttons, and drop their `title` so two tooltips don't stack.
     *  `update(content)` changes the text (in place if it is showing). Call `dispose()` when the element goes away;
     *  the host also disposes every tooltip on disable / reload. Feature-detect on older hosts (`ctx.ui?.attachTooltip`)
     *  and fall back to `title` there. */
    attachTooltip?(el: HTMLElement, content: string | string[], opts?: { side?: 'top' | 'bottom' | 'left' | 'right' }): { update(content: string | string[]): void; dispose(): void }
    /** The host drop indicator (2026-10-24+) for drag-to-reorder and drag-into in your own view, instead of drawing
     *  your own line: the same line / outline as the host's editor, sidebar and tab bar, in the theme's colour.
     *  Moving to another drop point fades the old one out and the new one in where it is; the same drop point
     *  moving with a scroll just follows. All coordinates are viewport px (clientX/Y, getBoundingClientRect):
     *  `line({ x, y, w })` is a horizontal line whose top edge is at `y`; `line({ x, y, h }, { axis: 'v' })` a vertical
     *  one; `zone({ x, y, w, h })` the outline for "drop into this". Pass `key` (your row / slot id) so a scroll is
     *  not mistaken for a new drop point. `hide()` on dragleave / drop / dragend; `dispose()` when your view goes
     *  away — the host also disposes it on disable / reload. `opts.host` defaults to `document.body`.
     *  Feature-detect on older hosts: `ctx.ui?.dropIndicator`.
     *
     *  `land(target, from)` (2026-10-25+, feature-detect `drop.land`) is the release half: after a drop moves a row, the
     *  moved row glides from where it was let go into its new place (160ms, decelerating, its lift shadow fading out)
     *  instead of appearing there; neighbours don't move. `from` is the viewport top-left the row should start from —
     *  normally where the drag image was: at dragstart keep `grab = { x: e.clientX - r.left, y: e.clientY - r.top }`
     *  (r = the row's getBoundingClientRect()), at drop `from = { x: e.clientX - grab.x, y: e.clientY - grab.y }`.
     *  Pass the row element if you have already re-rendered it in its new place; pass a function that finds it
     *  (`() => list.querySelector('[data-id="…"]')`) if your re-render comes later — the host then waits up to ~1.2s
     *  for that element to be re-mounted or to change its parent / previous sibling, and lands it before it is painted
     *  there. It writes only the row's inline `transform` / `transition` / `box-shadow` for the flight and restores them.
     *  With reduced motion the row simply appears in place. */
    dropIndicator?(opts?: { host?: HTMLElement }): {
      line(rect: { x: number; y: number; w?: number; h?: number }, opts?: { key?: string; axis?: 'h' | 'v' }): void
      zone(rect: { x: number; y: number; w: number; h: number }, opts?: { key?: string }): void
      hide(): void
      land?(target: HTMLElement | (() => HTMLElement | null | undefined), from: { x: number; y: number }): void
      dispose(): void
    }
    /** A transparent layer of the host whiteboard over your own content (2026-10-10+): the same engine,
     *  pens and stroke feel as a `.excalidraw.md` board, without its chrome. See PluginBoardOptions.
     *  Feature-detect on older hosts: `ctx.ui?.mountBoard`. */
    mountBoard?(el: HTMLElement, opts: PluginBoardOptions): PluginBoardHandle
    /** A PNG of one of your own elements (2026-11-19+, desktop app only — `undefined` on web, mobile and older hosts:
     *  call `ctx.ui.capture?.(el)`). The host reads the real pixels on screen, so host parts you mounted inside (Chat
     *  Box, editor, table, chat), canvases and web surfaces all come out as drawn; a DOM-to-image copy can't do that.
     *  - Only elements inside a surface the host gave your plugin: your views, `ctx.ui.float` floats, your `openDialog` /
     *    `popover` / `contextMenu` (`not-owned` otherwise).
     *  - Only what is on screen right now: the whole element must be visible — not scrolled out, not cut by a panel
     *    edge, not under someone else's menu. For a picture bigger than a panel, stage it in a window-scope
     *    `ctx.ui.float` or shrink it with a CSS transform. It waits two frames for your last DOM change to paint;
     *    wait for your own fonts / images first (`document.fonts.ready`, `img.decode()`).
     *  - Pixel density = the screen's (2× on Retina). `opts.scale` only lowers it.
     *  - The mouse cursor is never in it. A minimized / hidden window can't be captured (`window-hidden`).
     *  Rejects with a `PluginCaptureError` (see PluginCaptureErrorCode for `code`); a non-element throws a TypeError. */
    capture?(el: Element, opts?: PluginCaptureOptions): Promise<PluginCaptureResult>
    /** A video of one of your own elements (2026-11-19+, desktop app only — `ctx.ui.record?.(el)`). Same rules as
     *  `capture` for which elements and what must be visible at the start. Resolves once the first frame is in.
     *  - The frame size is fixed at the start; the recording follows the element when it has moved (a frame taken while
     *    it is moving is dropped, so a dragged or scrolling element holds its last frame until it settles). While it is
     *    (partly) off screen, smaller than that frame, or the window is minimized, the last frame is held too —
     *    nothing else is recorded instead.
     *  - Whatever appears over the element later (menus you open, a host toast) is in the video: only the start is
     *    checked. The mouse cursor is not in it — draw your own pointer for a demo.
     *  - One recording per window at a time (`busy`). No audio.
     *  - MP4 / H.264 by default where available, else WebM; the result's `mime` says which. WebM from the recorder
     *    has no duration in its header (players still play it; remux if you need seeking).
     *  - The video stays in memory until `stop()`: keep `maxSeconds` honest (≤ 300). Plugin disable / reload cancels. */
    record?(el: Element, opts?: PluginVideoOptions): Promise<PluginVideoRecording>
    /** A floating card or notice over one of three scopes (2026-11-07+), instead of absolutely positioning your own:
     *  a view (`host`), the current Space, or the whole window — see PluginFloatOptions. The host owns the layers, the
     *  stacking order (Space floats sit above the splitters and below menus; window floats below tooltips and menus),
     *  the six anchors, notice stacking, dragging between anchors, hiding on Space switch and the enter / exit motion;
     *  you put your content in `el` and call `close()`. It never takes focus by itself. Menus you open from inside it
     *  still go through `ctx.ui.contextMenu` / `popover`, which sit above it. For "the user should look here once" use
     *  `ctx.guide`, not a float. Feature-detect on older hosts: `ctx.ui?.float`. */
    float?(opts: PluginFloatOptions): PluginFloatHandle
    /** Render whiteboard elements to a static SVG (2026-10-10+) — for showing ink where no live layer
     *  is mounted. Resolves `null` for an empty scene. `x` / `y` / `width` / `height` are the drawing's
     *  bounds in scene units, padding included: place the SVG at `(x + scrollX) * zoom`, sized
     *  `width * zoom`. Feature-detect: `ctx.ui?.boardToSvg`. */
    boardToSvg?(scene: PluginBoardScene, opts?: { theme?: 'light' | 'dark'; padding?: number }): Promise<PluginBoardSvg | null>
    /** The host's record editor for one row of a vault database (2026-10-17+): the fields the built-in calendar's event
     *  card shows — the title, `dateCol` as a time summary that opens the native date / time picker, and every other
     *  property with the editor its column type gets in the database (read-only for relations, lookups, formulas and
     *  files). Edits go the same way as `ctx.databases.setCell`, so open tables update at once. Your card owns the frame,
     *  close button and actions (delete with `ctx.databases.deleteRow`, open with `ctx.app.openFile`).
     *  **Only with the `databases` capability** (absent otherwise). `path` must be a table in the vault right now, else it
     *  throws synchronously; a row deleted while mounted renders nothing. `readOnly` shows values without editors.
     *  Same handle contract as the other mounts (`update` in place, `dispose` hands `el` back); feature-detect older hosts. */
    mountRecord?(el: HTMLElement, opts: PluginRecordOptions): { update(patch: Partial<PluginRecordOptions>): void; dispose(): void }
  }
  /** Dashboard 配方编译(2026-09-01+):声明式配方 → 一份真 `.dashboard.md` 字节。
   *  插件自己经 `ctx.app.writeFile` 落进 workFolder、`ctx.app.openFile` 打开 —— 宿主的
   *  amadeusNav 会把 `.dashboard.md` 路由到原生 Dashboard tab(网格/卡片/排版台全套)。
   *  围栏与 frontmatter 词表**留在宿主**(格式无版本契约,手抄=将来破兼容);再生成时把
   *  现有文件字节传 `existingFileText`,用户手排的布局(dashboard3/3x)与页面筛选会存活,
   *  读不懂的现有布局会拒编译(ok:false)——绝不拿默认值覆盖用户布局。
   *  旧宿主没有:`ctx.dashboard?.source(…)`。 */
  dashboard?: {
    source(
      recipe: import('../../../../shared/amadeus/dashboardRecipe').DashboardRecipe,
      opts?: { existingFileText?: string },
    ): import('../../../../shared/amadeus/dashboardRecipe').RecipeResult
    /** 在插件自己的容器里渲染一页**原生** Dashboard(真 dashboard3 网格/卡片/排版台),
     *  **不依赖笔记库**(库开没开、有没有库都能用 —— 与 source+writeFile 那条「住在库里」的路线
     *  刻意区分)。`el` 通常就是 registerView 的 mount(el) 给的容器。返回卸载函数;调用之后 `el` 立刻还给你
     *  (宿主只动自己挂进去的那一层,清空 `el`、在它上面再挂都行);插件禁用时宿主也会统一卸掉。
     *  布局持久化归插件:用户在排版台手排后 `onLayout(text)` 交出整页文本,存进 `ctx.saveData`
     *  之类;下次挂载把它作 `layoutText` 传回,手排的卡按卡 id 保留、数据照常刷新。
     *  旧宿主没有:`ctx.dashboard?.mount?.(…)`。 */
    mount?(
      el: HTMLElement,
      opts: {
        recipe: import('../../../../shared/amadeus/dashboardRecipe').DashboardRecipe
        layoutText?: string | null
        onLayout?: (text: string) => void
        locked?: boolean
      },
    ): () => void
  }
  /** Register a custom Database property/column type (Obsidian-style open extension point). */
  registerPropertyType(def: PropertyTypeContribution): void
  /** Achievements: register a series and bump its counters. Series/achievement ids and events
   *  are auto-prefixed `plugin:<pluginId>:` (can't collide with or forge official ones). */
  achievements: {
    registerSeries(def: AchievementSeriesContribution): void
    track(event: string, n?: number): void
    /** 读计数(2026-10-17+):缺省读**官方**事件(`chat.send`、`note.create` …,只读、伪造不了);`{ own: true }` 读你自己
     *  `track()` 过的那个名字。从没发生过 = 0。旧宿主没有:`ctx.achievements.count?.(…)`。 */
    count?(event: string, opts?: { own?: boolean }): number
    /** 计数或领取状态变了就回调(本窗口与别的窗口写的都算),返回退订;停用时宿主统一收掉。 */
    subscribe?(cb: () => void): () => void
    /** 你自己系列里的某条成就:已领取?/ 替用户领取(达成了才领得了,同成就面板的「领取」)。id 不带前缀。 */
    isClaimed?(id: string): boolean
    claim?(id: string): void
  }
  /** 上手提示(2026-11-02+):提示本身声明在 manifest `guide.tips`,宿主决定什么时候出(锚点在屏幕上 + `when` 成立 +
   *  还没会 + 没被关 + 宿主的节奏允许:同一时刻全应用一处、一天最多 3 条、打开后 2 秒、停手 1.5 秒、有弹窗时等着)。
   *  锚点 = 你自己 View 里的 `data-guide-anchor="<名字>"`,只在你的 View 里找;「会了」= `done` 里任一计数 ≥ 1,
   *  计数就是 `ctx.achievements.track()`。旧宿主没有:`ctx.guide?.show(…)`。 */
  guide?: {
    /** 请宿主出这一条(manifest 里没写 `when` 的提示只能这样出;写了的也能提前叫)。仍走锚点、节奏和记账:已会 / 看过 /
     *  关掉的不出,条件暂时不满足就等到满足(本次运行内有效)。不认识的 id 什么都不做。 */
    show(id: string): void
    /** `waiting` 还没出 / `seen` 用户点过知道了 / `learned` 做过那件事 / `muted` 用户关了这个插件的提示 /
     *  `off` 用户在设置里关了上手提示,或这台设备读不了记账。 */
    state(id: string): 'waiting' | 'seen' | 'learned' | 'muted' | 'off'
  }
  /** 主页小组件(2026-11-07+):卡声明在 manifest `widgets`(每张一个目录,里面 `manifest.json` 写 `id` / `title` / `titleEn` /
   *  `layout: "list"` / 可选 `icon`(插件图标词表的名字)/ 可选 `space`),宿主照主页卡的样子画;这里只喂行 —— 只读,不开 DOM 挂载。
   *  `provide(id, fn)`:卡挂在主页上时宿主调 `fn({}, { signal })`,返回行的数组或 `{ rows, footer?, empty? }`。一行 =
   *  `{ id?, title, time?, meta?, tone?: 'accent' | 'warn' | 'muted', done?, now?, group? }`:`time` 画在左列,`meta` 右边小字,
   *  有 `done` 就画勾选框(只读),`now` 实心点,`group` 变了画小标题(如「明天」)。文字按 `ctx.getLocale()` 给好(切语言时宿主会重拿),最多 50 行。
   *  卡挂上、`invalidate()`、窗口回到前台(距上次 ≥30 秒)时调;同一张同一时刻只有一次在飞,10 秒没回 / 抛错 = 画「读不到」,
   *  不当成空。`id` 必须是 manifest 里声明过的。停用 / 重载宿主统一收。
   *  `invalidate(id?)`:数据变了,请宿主重拿(不给 id = 你的全部卡)。旧宿主没有:`ctx.widgets?.provide(…)`。
   *  **三档(2026-12-19+)**:fn 的第一个参数是 `{ size: 's' | 'm' | 'l', surface }`(小 / 中 / 大;放在哪:`home` / `dashboard`)。
   *  卡能摆进仪表盘(组件库「内容」组),仪表盘的 sm = 小、md / wide = 中、lg / full = 大;插件画的主页按中档取数、整份画。
   *  manifest 里可写 `sizes`(这张卡支持哪几档,缺省三档)和 `defaultSize`(新放上去的档,缺省 m)。**写了 `sizes`** = 你按
   *  size 自己出行,宿主原样画;**没写** = 宿主按档截:小 = 第一行放大 + 「还有 N 条」、中 = 前 4 行不画分组、大 = 最多 12 行 + 分组 + 底栏。
   *  同一张卡不同档 / 位置各调一次 fn、各存一份。仪表盘上列表卡优先:别给 `ctx.registerWidget` 的组件用和列表卡相同的 id。
   *  卡不在主页、也不在打开着的仪表盘上,宿主就不来要。
   *  **版式(2026-12-19+)**:manifest `layout` 还可写 `stat` / `progress` / `item`;这时 fn 返回那种版式的对象
   *  (`{ layout: 'stat', value, label, … }`,字段见 `WidgetData`),写的是哪种就返回哪种,对不上画「读不到」。`list` 照旧返回行。 */
  widgets?: {
    provide(id: string, fn: (params: PluginWidgetListParams, opts: { signal: AbortSignal }) => unknown): { dispose(): void }
    invalidate(id?: string): void
  }
  /** 主页宿主件(2026-11-09+,主页插件化 B)。⚠️**只给接管宿主主页视图的那个核心插件**(shared/corePlugins 的 `HOST_VIEW_CLAIMS.homepage`),
   *  别的插件没有这一截 —— 不经 manifest 申请,也申请不到。插件管主页长什么样、东西怎么摆;卡里的内容、摆放的存储、首启再问那张卡
   *  留在宿主,由这里交给插件。细节见 `PluginHomeApi`。旧宿主没有:`ctx.home?.mount(…)`。 */
  home?: PluginHomeApi
  /** Tangu 侧的只读探针(2026-08-29+):**当前主区聊天要用的模型** + **模型目录** + **当前 Space id**。
   *  聊天状态住在 Tangu 的 store 里,`ctx.app` 是 Amadeus 的页面/库面 —— 两者不通,所以单开这一截。
   *
   *  ⚠️**整个 `ctx.tangu` 在非 Tangu 宿主上不存在**(纯 Amadeus 壳 / unit 设备页 / 云端):
   *  一律 `ctx.tangu?.activeModel()`。这是能力探测,不是权限闸 —— 模型名不敏感,不用在 manifest
   *  `capabilities` 里声明(那道双闸留给 `system.activeWindow` 那类敏感能力)。
   *
   *  `activeModel()` = 输入栏药丸显示的那个(会话已选 → 会话的;空白新对话 → 记忆/后端默认),
   *  一个都没有时 null。`models()` 给全部对话模型(只含 llm;目录未就绪时空数组),供插件设置页做
   *  逐模型绑定。`activeSpace()` 给 Space id(`'tangu'` / `'home'` / 用户 Space …)。
   *  `subscribe()` **只在这两个值真的变了**时回调 —— 不是每次 store 变更(流式回答期间每个 SSE
   *  增量都会动 store)。退订宿主也会在插件禁用/重载时统一收掉,但自己也 dispose。 */
  tangu?: {
    /** Local authenticated JSON request to an engine plugin bundled by this plugin. */
    request?(engineId: string, path: string, opts?: import('./engineRequest').PluginRequestOptions): Promise<unknown>
    /** Fill in and connect a channel registered by an engine plugin in this bundle, so the plugin's own UI can replace
     *  the settings card. Desktop with a local engine only. Any other kind is refused, and only the credential keys the
     *  channel declares are accepted; both checks run in the host. `options.modelId` is the channel's default model when
     *  it has none yet; a model chosen in the channel's settings stays. Show the six-digit pairing code locally
     *  until expiresAt (Unix milliseconds). Older hosts, older engines and multi-peer channels omit pairing. Returns `{ ok: false, error }` instead of throwing. */
    connectChannel?(kind: string, fields: Partial<Record<'appId' | 'appSecret' | 'botToken', string>>, options?: { modelId?: string }): Promise<
      { ok: true; accountId: string; label: string; sessionId: string; pairing?: { code: string; expiresAt: number } } | { ok: false; error: string }>
    /** Create an agent on this device's engine (2026-11-16+). Declared `"agentImport"` only; desktop writes to the local
     *  engine, phone and web to the cloud — nothing crosses devices. A Chinese-only `name` needs `slug` or `nameEn`.
     *  A clashing derived id gets a suffix; an existing agent is never overwritten. Returns `{ ok: false, error }`, never throws. */
    createAgent?(input: import('./tanguSeam').TanguCreateAgentInput): Promise<import('./tanguSeam').TanguCreateAgentResult>
    /** Write chats from elsewhere (an export file) as sessions the person can open and continue, under `agent`
     *  (2026-11-16+). Declared `"agentImport"` only; same device rule as `createAgent`. Append-only: the same `source` +
     *  conversation `id` again comes back `exists` and the session is left as it is. Original times are kept (no jump to
     *  the top, no unread dot), titles stay as given, and no background job (titles, memory) runs on them. Batches
     *  itself; `onProgress` fires per batch. Times are milliseconds. */
    importSessions?(input: import('./tanguSeam').TanguImportSessionsInput): Promise<import('./tanguSeam').TanguImportSessionsResult>
    /** Open an existing session in a native chat tab, or switch to the main-area tab already showing it. Does not start a run. */
    openSession?(sessionId: string): Promise<void> | void
    activeModel(): import('./tanguSeam').TanguModelInfo | null
    models(): import('./tanguSeam').TanguModelInfo[]
    modelCatalog?(kind: import("../../../../shared/pluginModelPicker").PluginModelKind): Promise<import("../../../../shared/pluginModelPicker").PluginModelCatalog>
    /** 用户的 Agent 名册(2026-09-20+):给「把某个东西绑给某个 Agent」的选择器用(Live3D 的「这个 Agent 用哪个形象」)。
     *  含系统 Agent(Muse 之类),与主区「选择 Agent」条同口径;旧宿主 / 非 Tangu 宿主 → 空数组。 */
    agents?(): import('./tanguSeam').TanguAgentInfo[]
    activeSpace(): string | null
    subscribe(cb: () => void): () => void
    /** 主区聊天的用量/档位快照:上下文窗口、已用 tokens、生效思考档(2026-08-29+,旧宿主没有 →
     *  `ctx.tangu.session?.()`,缺席时把这几行整段不画,别显示 0)。
     *  ⚠️**拉取式**:这些值在流式回答里每个 SSE 增量都在动,故意不进 `subscribe` 的变更键。
     *  要跟着动就自己 setInterval 拉,别指望订阅回调。 */
    session?(): import('./tanguSeam').TanguSessionInfo | null // 宿主装了探针但探针不给值时返回 null
    /** Agent 此刻在干什么(2026-09-19+):idle / thinking / speaking / tool / waiting / error / done。
     *  sessionId 省略 = 主区活动会话;null = 新对话草稿(恒 idle)。拉取式;要口型包络就按帧拉 textChars。
     *  2026-09-20 起还带 `agentSlug` / `agentName`(这会话归哪个 Agent;外部引擎会话没有)。
     *  2026-10-04 起会话在语音通话时带 `speechLevel`(模型出声的真实电平):有它就按它做口型,别用 textChars。
     *  旧宿主没有 → `ctx.tangu?.agentStatus?.()`,缺席按 idle 处理。
     *
     *  Since 2026-11-13 the argument may also be `{ sessionId?, runId? }`. With a `runId` key the host
     *  reports the session that is **currently running that run**; when no session is running it, the result
     *  is idle with `runId: null` (the host never falls back to the active session). Older hosts only accept
     *  a string / null, so feature-detect before relying on the object form. */
    agentStatus?(sessionId?: import('./tanguSeam').TanguSessionTarget): import('./tanguSeam').TanguAgentStatus
    /** 变更过滤订阅:只在 phase / tool / toolStage / waitingFor / sessionId / agentSlug 变了时回调
     *  (每个 token 不回调,改 Agent 展示名也不回调),done/error 余韵到期时再回调一次(回 idle)。
     *  返回退订;禁用/重载时宿主统一收掉。
     *
     *  Since 2026-11-13 the session argument accepts `{ sessionId?, runId? }` like `agentStatus`. With a
     *  `runId`, the subscription follows whichever session runs it and fires once more (idle, `runId: null`)
     *  when that run ends. */
    subscribeAgentStatus?(cb: (s: import('./tanguSeam').TanguAgentStatus) => void, sessionId?: import('./tanguSeam').TanguSessionTarget): () => void
    /** The view half of a Chat mode your plugin adds (2026-12-19+, off unless the host enables plugin modes).
     *  The engine half lives in `tangu-plugin.json` → `modes` and is what decides tools, rules and memory; this call
     *  only picks how the chat is drawn, from what the host offers: `process` ('inline' | 'folded'), `prose`
     *  (host blocks 'steps' | 'hint' | 'terms' | 'cite'), `composer.placeholder` / `composer.quick` (up to four
     *  buttons that only put text in the input box; they never send), `composer.ticket` (`'above'`: video cards waiting to
     *  be filmed sit above the input box instead of at the end of the chat; `'view'`: the chat leaves them out while your own view
     *  shows one, and has them at its end again when the view is closed or hidden), `composer.make` (an array of `'picture'` and/or `'video'`:
     *  the host draws a settings row above the input box for them, the first one being the default; what the user picks is sent with each
     *  message and fills the parameters the model leaves out of `generate_image`, `edit_image` and `generate_video`, for the kinds whose
     *  tool your mode lists; the row never starts a video), `surround.side` ({ view: '<your view id>' }:
     *  entering a chat of this mode opens that view on the right with `params.sessionId`; once the user closes it, this
     *  chat no longer opens it by itself; switching to a chat of another mode takes it away again), `surround.desk` ({ canvas?: true, storyboard?: '<your view id>' }, since 2.15.17:
     *  the works of a chat of this mode go on Agent Desk. `canvas` puts this chat's canvas ("Works") there, collects the images made and
     *  the videos finished in the chat into it (videos play on it), and opens an image of the chat on it when it is clicked; `storyboard` is your view that draws this chat's
     *  storyboard, put on the Desk with `params.sessionId` when the chat has one; while the storyboard can be read, video cards that
     *  are in it are one line at the end of the chat. With `composer.make`, an image clicked in Works goes into the
     *  input box and, for `'video'`, has "Make video" beside it; with `storyboard` it has "Add to storyboard". They never send or film.
     *  When `surround.desk` is given, `surround.side` is ignored), `surround.head` ({ kind: 'subject', card })
     *  and `surround.rail.cards`, `empty.card`. Cards are your own summary cards, named `plugin:<your id>:<card id>`; the host rewrites the prefix to the id your cards were registered under (a store install uses `market-…`), so writing your package id works and a reference can only reach your own cards.
     *  Every card the declaration names (head, empty and rail cards) is drawn only for that mode: while plugin modes are
     *  off on this computer, or before the host has confirmed they are on, these cards do not appear in any summary rail.
     *  Head and empty cards never appear in a summary rail. Cards you do not name in any mode show as usual.
     *  `terms(sessionId)` returns the glossary the host underlines in replies. Data only: you get no messages and
     *  no session handle. Hosts before 2.15.4 do not have this method; hosts up to 2.15.15 ignore `composer.ticket`
     *  and `surround.side`; hosts before 2.15.17 ignore `composer.make` and `surround.desk` (they still read `surround.side`, so give both to support them). */
    registerChatMode?(def: import('../../views/chatModes').ChatModeRender): void
    /** Open a new chat in one of your own modes on this computer (2026-12-19+). `modeId` is the short mode id
     *  from your `tangu-plugin.json` (`study`, not `plugin:…/study`); only modes declared by the engine plugin in
     *  your own package can be opened. `draft` is put in the input box and is never sent; the user presses Enter.
     *  Never throws: when the mode is not available (plugin modes are off, or the engine has not loaded it) you get
     *  `{ ok: false, error }`. Hosts without Tangu chat do not have this method; feature-detect it. */
    startChatMode?(modeId: string, opts?: { draft?: string }): Promise<{ ok: boolean; error?: string; sessionId?: string }>
    /** Stop a running agent run (2026-11-13+). Same path as the stop button in the chat input.
     *  - string / `null` / omitted: a session id, same meaning as `agentStatus(sessionId?)` (omitted = the
     *    active session in the main area).
     *  - `{ runId }`: stop the session that is **currently running that run id**. If none is, nothing is
     *    stopped and the promise resolves to `false`; another session is never stopped instead.
     *  Resolves `true` only when a running run was actually asked to stop and the engine confirmed it.
     *  Older hosts and profiles without chat do not have it: call `ctx.tangu?.stop?.({ runId })` and hide
     *  your stop button when it is missing. */
    stop?(target?: import('./tanguSeam').TanguSessionTarget): Promise<boolean>
    /** 用指定 Agent 开一个**可见的**新对话(2026-09-19+):离开主页 Space → 新对话 → 选 Agent → 预填或送出。
     *  - `send:true` **只对本插件捆绑包真正播种出来的 Agent 生效**(`agents/<slug>/` 且引擎播种时写下了本插件的
     *    `.bundle-origin` 来源标记;同名 slug 早已存在 = 不是你播的,一样降级);别家 Agent 一律降级为预填,
     *    由用户按回车 —— 插件不能替用户花别人的 token、开别人的 host 工具。
     *  - `folder`:新会话的工作目录,**库相对路径**(通常就是 `ctx.app.workFolder()`)。宿主解析成绝对路径并
     *    钳在库内;库外 / 无库 / 非本机执行 → 忽略(用默认工作区)。设成工作文件夹后,Agent 往里写文件不会触发
     *    「工作区外写入」的升级审批(仍按用户自己的审批档走)。
     *  - 返回 `{ ok:false, error }` 而不抛:Agent 不存在、后端没连上、送出失败。
     *  旧宿主没有:`ctx.tangu?.startChat?.(…)`,缺席时插件自己退化(把提示词复制到剪贴板之类)。 */
    /** True when startChat accepts explicit modelId / thinkingLevel from the native Chat Box. */
    chatSelection?: true
    startChat?(o: { agent?: string; prompt: string; send?: boolean; folder?: string; modelId?: string; thinkingLevel?: import('../../../../shared/chatBox').ChatBoxSelection['thinkingLevel']
      /** Pictures to attach (2026-12-24+, check `chatImages`): PNG / JPEG / WebP / GIF, up to 8, 20 MB each. They land in the
       *  input box next to the prompt, which may then be empty. Always a draft: `send` is ignored when there are images. */
      images?: ReadonlyArray<{ bytes: Uint8Array; name?: string; mime?: string }> }): Promise<import('./tanguSeam').TanguStartChatResult>
    /** `startChat` takes `images`, and called from a Mini window it opens the draft in the main window. */
    chatImages?: true
    /** 把一段引用交给**原生侧栏对话**(2026-11-15+):和笔记划线「问 Tangu」同一个面板 —— 挂成输入框上方的引用卡,
     *  揭开右侧栏的对话,不发送、不动草稿。`text` 是引文本身,出处自己拼在末尾(库里的文件写成 `[[路径]]`,可带 `#page=N`)。
     *  回 `true` = 已送达;回 `false` = 这里没有侧栏对话(独立窗 / Mini / 浮窗、没有对话能力的宿主),插件自己退回
     *  `file.extendView` + `mountChat` 或复制到剪贴板。旧宿主没有:`ctx.tangu?.askInChat?.(text)`。 */
    askInChat?(text: string): boolean
    /** 把**原生对话**挂进你自己的视图(2026-10-04+):同一个输入框、消息流、审批与工具展示,固定在一条会话上
     *  (不跟随主区)。典型用法:注册一个开在右栏的 `chat` 视图,它的 `mount(el)` 里调本方法。
     *  - 会话:一个(插件, `folder`)一条,宿主记在本机;下次挂载接回同一条(历史照常在),用户把它删了 / 归档了就新开。
     *    `title` 只在新建时用。它是一条普通会话,主区的会话列表里也看得到。
     *  - `folder`:会话的工作目录,**库相对路径**(同 `startChat`:宿主解析并钳在库内)。给了它,Agent 的相对路径都落在
     *    这个文件夹里 —— 例如 `generate_image` 写进 `<folder>/generated/`。不给 `folder` = 不带工作目录的沙箱对话;
     *    给了却落不到本机路径(库外 / 无库 / 非本机执行)→ `ready` 给 `ok:false`,不悄悄退成沙箱对话。
     *  - `agent`:名册里有就行(不要求是你捆绑的)—— 本接口**永不替用户送出**。
     *  - 句柄:`ready`(接上后 `{ ok, sessionId }`;失败 `{ ok:false, error }`,不抛,界面上有重试)、
     *    `quote(text)`(挂成输入框上方的引用条,不发送、不动草稿)、`prefill(text)`(接在输入框草稿后面并聚焦,回车由用户按)、
     *    `dispose()`(之后 `el` 立刻还给你:宿主只动自己挂进去的那一层,清空 `el` 或在它上面再挂都行)。`quote` / `prefill` 在对话还没接上时调用也不丢;`prefill` 在视图还在后台标签里时也落进输入框,连调几次按先后都接上。
     *    禁用 / 重载时宿主统一收掉。`el` 要有确定的高度(对话撑满它)。
     *  旧宿主 / 没有对话能力的宿主没有:`ctx.tangu?.mountChat`,缺席时退回 `startChat`。
     *
     *  2026-12-27+ (check `chatModeLock`): `mode` pins the chat to one of your own modes — the short id from your
     *  `tangu-plugin.json`, as in `startChatMode`. The input box then shows the mode's name and offers no way to leave it. When
     *  the mode is not available you get `ok: false` and an error in the view, never an ordinary chat with every tool. The mode is
     *  part of what the chat is remembered by, next to `folder`. `onSession(sessionId)` runs each time a chat is attached
     *  (first time, retry, a new one); the handle's `renew()` starts a new chat in place, with the old one left in the session
     *  list, and resolves `ok: false` with the old chat still showing when that fails. After your plugin is updated an old chat
     *  in your mode can be read but not continued; the mode button then reads "Mode updated · New chat" and does the same as
     *  `renew()` (a plugin signed by Forsion gets "Continue with the new version" instead, in the same chat). **Older hosts ignore `mode` and mount an ordinary chat**: without `chatModeLock`, use `startChatMode`. */
    mountChat?(el: HTMLElement, o?: { agent?: string; folder?: string; title?: string; mode?: string; onSession?: (sessionId: string) => void }): import('./tanguSeam').TanguChatMount
    /** `mountChat` takes `mode` and `onSession`, and its handle has `renew()`. */
    chatModeLock?: true
    /** 把「新对话」输入区整块挂进 `el`(2026-10-18+):就是主页那一套 —— Agent 条、项目栏、运行位置、额外文件夹、
     *  模型 / 模式 / 附件 / 引用 / 语音 / 技能。用户按发送 → 宿主建新会话、切到 Tangu、发出去;插件改不了要发的内容(`draft()` 只读)。
     *  和 `ui.mountChatBox` 的分工:那个是插件自己的草稿、提交归插件;这个提交归宿主。
     *  - `onFocusChange(focused)`:输入区(连同它的菜单)获得 / 失去焦点。
     *  - `beforeSend()`:宿主发送前先等它(放退场动效,最多 2 秒);明确回 `false` = 这次不发,抛错 / 超时 / 视图被卸照样发。发送和开通话共用一把锁。
     *  - `call: true`:要通话按钮;只在挂载时所在的 Space 是当前 Space 时画。
     *  - 句柄:`focus()`、`startVoice()`(在点击处理里同步调)、`draft()`(只读)、`dispose()`(之后 `el` 立刻还给你)。
     *  没有 Tangu 对话能力的宿主 / 旧宿主没有:`ctx.tangu?.mountComposer`;没有 Tangu Space 时发送不出去(按钮按了不动)。 */
    mountComposer?(el: HTMLElement, o?: import('./tanguSeam').TanguComposerOptions): import('./tanguSeam').TanguComposerMount
    /** 一次性文本补全(2026-09-28+,评审 G3-07):引擎 `POST /agent/inline`,无工具、不落库、不进任何会话。
     *  **收编插件直连 `/agent/runs` 的做法** —— 那条是 Agent 的 run(带工具、落会话、8192 字符上限),拿来做
     *  「改写这段」既重又危险。`prompt` 是给模型的指令;`selection` / `before` / `after` 是正文上下文(按数据对待,
     *  不当指令)。`onDelta` 流式回调;`signal` 可取消。`modelId` 指定本次调用模型，缺省 = 主区聊天当前模型。返回的是**待插入的 markdown**,
     *  写进笔记请走 `registerSelectionAction`(宿主预览确认)或 slash `run`,别绕过用户直接写盘。
     *  插件被停用时在飞的请求会被中止并 reject。旧宿主 / 非 Tangu 宿主没有:`ctx.tangu?.complete?.(…)`。 */
    complete?(req: { prompt: string; selection?: string; before?: string; after?: string; signal?: AbortSignal; modelId?: string; onDelta?: (delta: string) => void }): Promise<{ text: string; model?: { id: string; name: string; mt?: boolean } }>
    /** 翻译一段文本(2026-10-13+):同样是引擎 `POST /agent/inline` 的一次性调用(无工具、不落库),但**模型取用户在
     *  「设置 → 模型 → 翻译」里选的那个**，也可用 `modelId` 指定本次调用；未指定时走宿主翻译槽及自动选择逻辑。
     *  `text` 是要翻的原文(按数据对待,保留 Markdown);`language` 是目标语言,自由文本,写给模型看(`'English'`、
     *  `'Simplified Chinese'`);`before` 是原文前面的一段上下文(只供消歧,不翻)。返回 `text` = 译文本身，另可带实际模型回执 `model`。
     *  只做翻译:要模型顺带改错字、按你的格式回话,请用 `complete` 自己写指令。引擎每个用户同时最多 3 个这类请求
     *  (与 `complete` 合计),超出回 429 → 自己排队。停用时在飞的请求被中止并 reject。
     *  旧宿主没有:`ctx.tangu?.translate ?? 退回 complete`。
     *  In a selection action's `run` (2026-11-22+): pass `cx.signal` through as `signal` and the result card names the model
     *  that answered (the first call in that run), like the built-in translate; same for `complete`. Only the host's core
     *  translation plugin also gets the selection's surroundings (note text before / after, page instructions) added to its
     *  `translate` request; other plugins never do. */
    translate?(req: { text: string; language: string; before?: string; signal?: AbortSignal; modelId?: string; onDelta?: (delta: string) => void }): Promise<{ text: string; model?: { id: string; name: string; mt?: boolean } }>
    /** 行内补全 / Inline completion (FIM, fill-in-the-middle; 2026-10-26+). 光标前后文原样交给**补全模型**,没有提示词、没有指令:
     *  `before` = 光标前的正文(引擎留最后 16k 字符),`after` = 光标后的正文(留前 8k);两者至少一个非空。返回 `text` = 模型原文
     *  (不 trim、不剥围栏,空白与换行照原样),另带实际模型 `model`。`maxTokens` 夹到 1..512(缺省 64);`stop` 最多 4 个、每个 ≤32 字符。
     *  The text before / after the cursor goes to a completion model verbatim — no prompt, no instruction. Returns the raw model text.
     *  模型 / Model:`modelId` → 用户在「设置 → 模型 → 补全」选的那个 → 账号里第一个补全模型。都没有、或模型 / 引擎 / 云端做不了 FIM →
     *  reject `Error('fim_unavailable')`:这时退回 `complete` 自己写指令,并在本次会话里记住别再试;云端目录没拉到 → `Error('fim_catalog_unreachable')`,临时错误,下次照常试。
     *  When no FIM model is available it rejects with `Error('fim_unavailable')`; fall back to `complete` and remember that for the session. `Error('fim_catalog_unreachable')` (cloud catalog fetch failed) is transient: try `fim` again next time.
     *  与 `complete` / `translate` 合计每用户同时最多 3 个请求(超出 429);每次按键前请先 abort 上一次(`signal`)。
     *  插件被停用时在飞的请求被中止并 reject。旧宿主 / 非 Tangu 宿主没有:`ctx.tangu?.fim`。 */
    fim?(req: { before: string; after?: string; maxTokens?: number; stop?: string[]; modelId?: string; signal?: AbortSignal; onDelta?: (delta: string) => void }): Promise<{ text: string; model?: { id: string; name: string } }>
    /** 按文字在网上搜图(2026-12-25+)。返回 0–8 张(`count` 缺省 4,夹到 1..8),按相关度排;图已由引擎取回并核过格式,`dataUrl` 可直接当
     *  `<img src>`,要留下来就自己存字节。`pageUrl` 是来源网页,展示时要标出来;图归原作者,别替用户说能随便用。
     *  Find pictures on the web by text. Returns 0–8 images as bytes (`dataUrl`), best match first; store the bytes if you need to keep them.
     *  Show `pageUrl` next to a picture you display: the pictures belong to their owners.
     *  搜索按次计费(用户自己的 DeepSeek 搜索 Key,或 Forsion 云端的);没有能搜图的源 → reject `Error('image_search_unavailable')`。
     *  Rejects with `Error('image_search_unavailable')` when no picture search is configured. 每用户同时最多 2 个(超出 429)。
     *  插件被停用时在飞的请求被中止并 reject。旧宿主 / 非 Tangu 宿主没有:`ctx.tangu?.searchImages`。 */
    searchImages?(req: { query: string; count?: number; signal?: AbortSignal }): Promise<import('./tanguSeam').TanguFoundImage[]>
  }
  /** Read aloud with the user's read-aloud model (Settings → Models → Voice; 2026-11-21+). Same gate as `ctx.tangu`:
   *  only on Tangu hosts, absent elsewhere and on older hosts (`ctx.tts?.speak`). Synthesis runs through the host's
   *  model and quota; the plugin never sees a key. There is one player for the whole app (chat read-aloud included):
   *  a new `speak` stops whatever was playing. Disabling the plugin stops its playback and aborts its requests. */
  tts?: {
    /** Read text aloud with the user's read-aloud model. Resolves when playback ends or is stopped.
     *  Rejects Error('tts_no_model') when none is set (the host shows the "pick a model" prompt itself),
     *  Error('tts_unavailable') on hosts without read-aloud. Markdown is stripped; capped at 4000 characters. */
    speak(text: string, o?: { signal?: AbortSignal }): Promise<void>
    /** Stop playback this plugin started (someone else's playback is left alone). */
    stop(): void
    /** Whether a read-aloud model is set right now. */
    available(): boolean
  }
  /** Agent Desk 伴随面(2026-09-19+,**只在有 Agent Desk 的宿主上存在** —— 桌面 Tangu;web / 移动端 / 纯 Amadeus 壳
   *  整个没有 `ctx.desk`)。往聊天右侧的 Agent Desk 挂一块自绘区域,典型用法是跟着 agent 状态做反应的形象。
   *  模式:'idle' = Desk 没有任何展示条目时出现在卡片里(有条目时让位,卡片头出现「清空 Desk」);
   *  'always' = 卡片与展开侧板都只显示伴随面,**Desk 的文件展示整体停用**(引用/概览入口走新标签页)。
   *  同时只有最后注册的一个生效。返回 handle:`update({mode})` 就地切模式,`dispose()` 撤下;禁用/重载宿主统一收。
   *  用户在设置里关掉了 Agent Desk 时伴随面也不出现(注册照常成功)。旧宿主:`ctx.desk?.registerCompanion(…)`。 */
  desk?: {
    registerCompanion(def: import('./deskCompanion').DeskCompanionContribution): import('./deskCompanion').DeskCompanionHandle
  }
  /** 摘要栏插件卡(2026-10-25+,**只在桌面 Tangu 上存在**,同 `ctx.desk`)。往聊天右侧的摘要栏加一张卡,与内置卡
   *  (进度 / 后台 / 产物 / 来源 / 工作范围 / Agent Desk)同一个栈:开合跟着内容走(2026-10-29 起)—— `count` 变大就自动展开;
   *  用户手动开 / 收只管到这一轮对话结束,不落盘;车道放不下时宿主先收掉最久没来新东西的卡、或缩短最后一张的正文。
   *  顺序由宿主按卡记住(用户拖动 / 右键排序),插件卡按注册顺序排在 Agent Desk 前面。`title` 给 `{ zh, en }` 跟随界面语言;
   *  `defaultCollapsed` = 没有新内容时收不收(切到一个会话、或卡片在 Agent 没跑的时候出现),缺省 false。
   *  `mount(el, host)` 每个会话的摘要栏各挂一份(换会话 = 卸载重挂,`host.sessionId` 恒定;同屏两个聊天面板挂两份),
   *  返回卸载函数;正文高度上限 240px,超出宿主内滚。`host.update({ count, hidden })` 只改这一份:卡头计数(null = 不显示)、
   *  先不画这张卡(仍挂着,之后可再亮出)。返回 handle 的 `dispose()` 撤卡;禁用 / 重载宿主统一收。
   *  旧宿主:`ctx.summary?.registerCard(…)`。 */
  summary?: {
    registerCard(def: import('./summaryCards').SummaryCardContribution): import('./summaryCards').SummaryCardHandle
  }
  /** agent 自建 Space 读写自家数据(2026-09-27+)。**只在 agent 自建的 Space 插件上存在** —— `<tangu>/agents/<slug>/Space/`
   *  装成的 `agent-<slug>`,只能碰它自己这个 agent;别的插件、以及没有数据源的 agent(今天只有 Muse 有),整个没有 `ctx.agent`。
   *  - 拉取式:`status()` / `todos()` / `schedule()` / `library.list()` / `library.read(path)`(Library 内文本文件,
   *    相对路径,≤1MB;越界 / 隐藏文件 / 不存在 → reject)。后端没就绪也 reject,自己兜空态。
   *  - `subscribe(cb)`:周期结束、睡醒、待批数变化、`updateTodo` 之后回调(宿主约 20 秒查一次);禁用/重载宿主统一收。
   *  - `updateTodo(id, 'done' | 'dismissed')`:**只在用户手势里生效**(点击等瞬时激活),否则 reject —— 效果与 Muse 面板的
   *    按钮相同,会以「用户处理了」的 [feedback] 回到 agent 日志;只改仍是 pending 的,别处已处理过的 reject。 */
  agent?: {
    slug: string
    status(): Promise<import('./tanguSeam').TanguAgentSelfStatus | null>
    todos(status?: import('./tanguSeam').TanguAgentTodoStatus): Promise<import('./tanguSeam').TanguAgentTodo[]>
    updateTodo(id: string, status: 'done' | 'dismissed'): Promise<void>
    schedule(): Promise<import('./tanguSeam').TanguAgentScheduleEntry[]>
    library: { list(): Promise<import('./tanguSeam').TanguAgentLibraryEntry[]>; read(path: string): Promise<string> }
    subscribe(cb: () => void): () => void
  }
  /** 前台窗口采样(host-only 接缝)——「现在焦点在哪个 app」。**两道闸都过了才有值**:
   *  ① 插件在 manifest `capabilities` 里声明了 'activeWindow'(没声明 → `ctx.system` 整个不存在);
   *  ② 用户在 设置 → 开发者选项 打开了「前台窗口采样」(主进程配置,默认关)。
   *  任一条不满足 → 恒 null,不抛。⚠️darwin 拿不到窗口标题(title 恒 ''),Wayland 恒 null。
   *  ⚠️`idleSeconds` 不是装饰:采样式数据里人离开后前台 app 不变,不据此丢挂机时段的话,
   *  挂机时长会整段记到最后那个 app 头上。永远 `ctx.system?.activeWindow?.()`。 */
  system?: {
    activeWindow(): Promise<import('../../../../shared/activeWindow').ActiveWindowSample | null>
  }
  /** Activity log: report user actions inside the plugin's UI to the local activity journal
   *  (feeds background agents like Muse). Events are auto-prefixed `plugin:<pluginId>:`;
   *  `detail` values are sanitized/truncated by the host (`text` key = trailing snippet). */
  activity?: {
    log(event: string, detail?: Record<string, unknown>): void
  }
  /** 自动化规则播种(2026-09-02+,Tangu 宿主 only)。插件给一批**多维表触发**规则,宿主幂等 upsert
   *  到引擎(`POST /agent/special/muse/triggers`),每次 setup 都可以重放:
   *  - 规则 id 由**宿主**拼 `plugin:<pluginId>:<key>`(插件只给 key,`[a-z0-9-]+`;伪造不了别家的规则);
   *  - `vault` 由宿主绑当前库;`path` 是库相对路径(插件自己拼 `${ctx.app.workFolder()}/x.db`,宿主**不**替你前缀),
   *    归一口径与引擎同(反斜杠→正斜杠、去首尾斜杠与空段);
   *  - actions 只许 notify / db_row_add / db_row_edit —— `agent_run` / `tool_call` 该条被拒(引擎路由同样兜底);
   *  - **异步等待**:后端就绪(cfg 已加载且连通)且库已恢复才发,最多等 60s;超时 / 没开库 → 整批不发,
   *    errors 里 `No vault is open`;单条坏规则(key 形态 / path / where / actions)只拒那一条,其余照发;
   *  - 恒传 `enabled:true`:用户在自动化面板里单独关掉的插件规则,下次插件重载会被开回来;
   *  - 插件被用户**禁用或卸载** → 本插件全部规则 `enabled=false`(不删,引擎不在时下次启动补上);再启用 / 恢复 / 重装时
   *    setup 里的 ensure 把规则开回来,引擎重新播种游标(停用期间的行不爆发)。所以 ensure 要放在 setup 里,别只放在一次性操作里。
   *  ⚠️**非 Tangu 宿主上整个 `ctx.automation` 不存在**(纯 Amadeus 壳 / unit 设备页 / 云端 / 台架)——一律
   *  `void ctx.automation?.ensure(rules)`(别 await 阻塞 setup)。
   *
   *  `registerTrigger` / `emit`(2026-10-30+)= 给「当…」加一种插件自己的事件,用户在自动化画布的「外部 · 插件」组里用,
   *  规则怎么写由用户定(和 ensure 种规则是两回事):
   *  - `id` 只是 key(`[a-z0-9-]+`),宿主拼成 `plugin:<pluginId>:<id>`,碰不到别家;`name` 中英都要有;
   *  - `params` 是规则要填的参数表;规则填了的参数要和事件 payload 同名字段相等才算命中,payload 没这个字段不比;
   *  - `emit(id, payload)`:payload 只留字符串 / 数字 / 布尔(至多 20 个字段),动作模板里用 `{{row.字段}}`;
   *    事件只在内存里,引擎重启丢掉还没被规则看到的;Muse 能提醒用户,但不能建「叫醒自己」的插件规则;
   *  - 插件停用 / 卸载 = 注销,相关规则不删,暂停并写明原因,装回来自动恢复。 */
  automation?: {
    ensure(rules: PluginAutomationRule[]): Promise<{ ok: boolean; errors: string[] }>
    registerTrigger(trigger: PluginAutomationTrigger): Promise<{ ok: boolean; error?: string }>
    emit(id: string, payload?: Record<string, unknown>): void
  }
  /** 日历成员登记(2026-09-02+)。Calendar Space 是显式成员制 —— 插件种下的任务表不会自动进日历,
   *  用这条把 `dbPath`(库相对路径)以 `dateColId` 为日期锚(可选 `checkboxColId` 为完成勾选)登记进去。
   *  已是成员 → no-op(不覆盖用户改过的列映射);库还没恢复 → 等库恢复后再登记(最多 60s),
   *  同步返回 void。旧宿主没有:`ctx.calendar?.ensureMember(…)`。
   *
   *  ⚠️**两档**:`ensureMember` 每个插件都有(09-02 起就这样,不变);其余成员(2026-10-17+)**只有 manifest
   *  `capabilities` 里声明了 `'calendar'` 才有** —— 没声明时它们不存在(不是空壳),`ctx.calendar` 只剩 `ensureMember`。
   *  一律 `if (ctx.calendar?.subscribe) …`。这一档读到的是日历自己的东西:叠加源(Agent 日程、.ics 订阅、另一侧库)
   *  和日历设置(成员、颜色、显隐、默认表);库里表的行在 ctx.databases(另一个能力,一起声明)。
   *
   *  · `subscribe(cb)`:立刻回调一次,之后成员 / 设置 / 叠加源 / 库里的表有变化就再回调;返回退订,插件停用时宿主统一退订。
   *    **订阅期间宿主替你刷新叠加源**:Agent 日程每分钟拉一次、.ics 订阅每半小时联网拉一次、换库时重读另一侧 ——
   *    和打开着的日历共用同一个计时器(不会多拉),最后一个订阅者退订就停。用不着叠加源就别订阅。
   *  · 写口改的是用户的日历设置(和日历左栏「日历」列表里改是同一处,当前库生效),都返回是否改了:
   *    `setColor(path, '#rrggbb' | null)`(null = 回到调色板色)、`setHidden(path, bool)` 只认当前的成员或叠加源;
   *    `setDefault(path)` 只认可写的成员表;`setMember(path, dateCol, checkboxCol?)` 把库里一张表加进日历或改它的列映射
   *    (日期列必须是日期类列、勾选列必须是勾选类列;**会覆盖**用户改过的映射 —— 只想「没有就加」用 `ensureMember`);
   *    `removeMember(path)` 只撤成员,不删表;日历还没做过首次整理时(从没打开过日历、也没订阅到 ready)返回 false ——
   *    订阅会在库读完后替你做这一步(和打开宿主日历一样,成员不变)。叠加源不能当成员、不能设默认。
   *  · `ics`:管理 .ics 订阅(和宿主日历设置里「添加订阅 / 导入」同一处,全局、不分库)。`add(url)` 只收 http(s) / webcal
   *    地址,返回订阅 id(同一个地址已订过就返回那一个);拉取在宿主主进程做(订阅地址都不发 CORS 头),回环 / 私网地址
   *    一律被拒,结果看快照里的 `icsSubscriptions[].error`。`importText(name, text)` 导入一份 .ics 文件内容(≤ 8MB、
   *    得像日历),返回 id 或 null;内容更新用 `replaceText(id, text)`,别每次导入新的再删旧的(编号一变,颜色和显隐就丢了)。`rename` / `remove` 返回是否改了。
   *    `refresh(id)` 只在本次拉取结果已应用并保存时返回 true。导入的快照没有地址，返回 false。 */
  calendar?: {
    /** Shared record clipboard and conditional undo/redo (2026-10-21+). Requires calendar capability.
     *  Paths refer to the current vault; copy/clone/reschedule reject a changed date value.
     *  Records retain all cells/body/references; note copies retain the full document.
     *  subscribe notifies clipboard changes; callbacks and async work stop on plugin disable. */
    events?: PluginCalendarEvents
    ensureMember(dbPath: string, dateColId: string, checkboxColId?: string): void
    subscribe?(cb: (snapshot: PluginCalendarSnapshot) => void): () => void
    setColor?(path: string, color: string | null): boolean
    setHidden?(path: string, hidden: boolean): boolean
    setDefault?(path: string): boolean
    setMember?(path: string, dateCol: string, checkboxCol?: string): boolean
    removeMember?(path: string): boolean
    ics?: {
      add(url: string): string | null
      /** 导入和原地替换在内容生效后同步调用可选的 onSaved。保存失败仍返回编号或 true，新日程只保证在当前窗口可用。
       *  Both import and replacement call onSaved synchronously after applying the content. If saving fails, the id or true
       *  still indicates that the events are available in this window. Older hosts ignore the callback. */
      importText(name: string, text: string, onSaved?: (saved: boolean) => void): string | null
      /** 原地换掉一份导入件的内容(2026-12-24+):编号、名字、颜色、显隐都不变。`id` 必须是 `importText` 加的那种(`url` 为空),
       *  `text` 的限制同 `importText`;返回是否换了。旧宿主没有,先判再用:`ctx.calendar?.ics?.replaceText?.(…)`。
       *  EN (2026-12-24+): replace the content of an imported calendar in place. Its id, name, color and visibility stay the same.
       *  `id` must belong to an imported calendar (empty `url`); `text` has the same limits as in `importText`. Returns whether the
       *  content was replaced. Absent on older hosts, so check first: `ctx.calendar?.ics?.replaceText?.(…)`. */
      replaceText?(id: string, text: string, onSaved?: (saved: boolean) => void): boolean
      rename(id: string, name: string): boolean
      remove(id: string): boolean
      /** 保存失败时本窗口仍有更新，快照的 error 只表示拉取错误。
       *  True only if this request was applied and saved. A failed save leaves updates in this window without a fetch error. */
      refresh(id: string): Promise<boolean>
    }
    /** 按来源打开一条日程 / 待办(2026-12-19+;需 calendar 能力):Muse 起手卡、Muse 建议、主页建议卡里的日历 / 待办来源
     *  点了先交给这里。`mode: 'peek'` = 在 `anchor`(点的那个链接)旁弹那一条的小卡;`'page'` = 切到日历,定位到那一天 / 那一条
     *  (⌘ / Ctrl 点、主页建议卡这类没有锚点的入口)。认不准是哪一条时自己退到整页定位那一天,返回 true;返回 false、抛错或
     *  5 秒没回 = 不接,宿主问下一个登记的插件,都不接就照旧只切到日历 Space。多个插件登记时后登记的先问;返回撤销,插件停用时
     *  宿主也会撤(停用发生在处理半路时,回的 true 也作废)。旧宿主没有:`ctx.calendar?.registerSourceOpener?.(…)`。
     *  EN (2026-12-19+, calendar capability): open one event / to-do that a Muse starter, Muse suggestion or home suggestion card
     *  names as its source. `peek` = show a small card for it next to `anchor` (the link that was clicked); `page` = switch to the
     *  calendar and position it on that day / item (⌘ / Ctrl-click, or an entry with no anchor such as the home suggestion card).
     *  If you can't tell which item it is, fall back to the page on that day yourself and return true. Returning false, throwing,
     *  or not answering within 5 seconds passes the click to the next registered plugin; if none takes it the host only switches
     *  to the Calendar Space, as before. The latest registration is asked first. Returns an unregister, also run when the plugin is
     *  disabled (a true returned after disabling doesn't count). Absent on older hosts: `ctx.calendar?.registerSourceOpener?.(…)`. */
    registerSourceOpener?(open: PluginCalendarSourceOpener): () => void
  }
  /** 全库多维表的实时聚合 + 行级读写(2026-10-16+;日历 / 待办 / 习惯这类插件的数据来源)。
   *  **只有 manifest `capabilities` 里声明了 `'databases'` 才注入**(没声明 → `ctx.databases` 整个不存在)。
   *
   *  · `subscribe(cb)`:立刻回调一次,之后库里任何一张表变了(含用户在表格里改、切库)就再回调;返回退订,
   *    插件停用时宿主也会统一退订。`ready: false` = 还在加载(库没打开 / 表没读完),这时的空列表不代表库里没有表;
   *    `ready: true` 且空 = 真没有表。每次回调给的是整份新快照,别原地改它。
   *  · 写口按「表格里改一格」的同一条路走:经典表与编辑器 / 表格视图实时一致,笔记视图写进那篇笔记的 frontmatter
   *    (防抖落盘)。与 `ctx.app.mutateDb` 的分工:mutateDb 是**单张 .db 的整文件比对交换**(升级列结构、批量改);
   *    这里是**按行按格**、和打开着的界面一致的路径,而且覆盖笔记视图。
   *  · `setCell`:返回是否写了(表 / 行 / 列不存在,或那列是自动编号、创建时间这种建行即定的列 → false)。
   *    `undefined` = 清空该格。笔记视图的标题列(`type: 'page'`)= 笔记名:改它就是给笔记改名(只收非空字符串)。
   *    可选 `expected: { value }` 仅支持经典表,在当前快照和落盘重放时比对原值;冲突或笔记视图返回 false。
   *  · `addRow(path, cells?, name?)`:新建一行,返回新行 id(笔记视图 = 新笔记路径;`name` 当笔记标题),表不存在 → null。
   *  · `duplicateRow`:复制一行(自动编号 / 创建时间重新盖),返回新行 id。
   *  · `deleteRow`:只删经典表的行,返回一个**撤销函数**(只生效一次;换了库再调不做事)。笔记视图的行是一篇笔记,
   *    这里不删(返回 null)——要删就 `ctx.app.trash(rowId)`(行 id 就是笔记路径,进回收站可恢复)。
   *  · `addColumn(path, { name, type })`(2026-11-02+):给经典表加一列,返回新列 id(之后马上能 `setCell`);笔记视图、只读源、
   *    不认识的类型 → null。`type` 只收基础类型(`text` / `number` / `checkbox` / `date` / `select` / `multiselect` / `url`)。
   *    和行的写入走同一条路,不会冲掉还没落盘的行 —— 改列结构别拿 `ctx.app.mutateDb` 去抢同一张活表。
   *  · `readBody(path, rowId)`(2026-11-02+):经典表一行的记录正文(Markdown,与表格「打开记录」、`mountRecord({ body })`
   *    同一份);没写过 = `''`。笔记视图 / 找不到 → null。正文里的 `- [ ]` 就是这一行的子任务(待办插件这么用)。
   *  · `setBody(path, rowId, body, expected?)`(2026-11-02+):整份替换那一行的正文,返回是否写了。只写可写的经典表;
   *    给 `expected: { body }` 时当前正文对不上就不写(返回 false),落盘重放时再比一次 —— 勾一条子任务这种「读-改-写」
   *    一律带上它,别盖掉用户刚在编辑器里打的字。打开着的 `mountRecord` 正文编辑器会换成新内容。
   *  · `mutate(path, fn)`(2026-11-04+):**和表格界面同一个写口** —— 用户在表格里能做的(改列名 / 类型 / 选项、删列、
   *    挪行挪列、建视图、改筛选排序分组……)插件都能做,不用再等宿主一项一项开。`fn` 拿到这张表的 DbFile 拷贝
   *    (格式同 `ctx.app.mutateDb`)，返回新 DbFile 提交修改，返回 `null` 不写。只改已载入且可写的经典表。
   *    `true` 只表示修改已进入保存队列，落盘可能尚未完成。
   *    ⚠️`fn` 必须是**纯函数**:写盘前撞上别人的新版本时,宿主会重读再把它重放一遍;新行 / 新列的 id 在 `fn`
   *    **外面**先生成好(否则每次重放 id 都不同)。宿主不收的结果(抛错、结构不对、换掉首列、id 重复、把经典表
   *    改成笔记视图)当场回 false;盖章列(编号 / 创建时间 / 修改时间)的值由宿主定,插件写了也不算。
   *    删行时指回本行的关联不会自动摘(表格界面的删除会),要摘自己在同一个 `fn` 里摘。
   *  ⚠️日期值的写法:`YYYY-MM-DD`、`YYYY-MM-DDTHH:mm`,区间用 `/` 连两头。
   *  旧宿主没有:`if (ctx.databases) …`。 */
  databases?: {
    subscribe(cb: (snapshot: { ready: boolean; databases: PluginDatabase[] }) => void, paths?: readonly string[]): () => void
    setCell(path: string, rowId: string, colId: string, value: PluginCellValue | undefined, expected?: { value: PluginCellValue | undefined }): boolean
    addRow(path: string, cells?: Record<string, PluginCellValue>, name?: string): Promise<string | null>
    duplicateRow(path: string, rowId: string): Promise<string | null>
    deleteRow(path: string, rowId: string): (() => void) | null
    /** 2026-11-02+;旧宿主没有:`ctx.databases.addColumn?.(…)`。 */
    addColumn?(path: string, spec: { name: string; type: string }): string | null
    /** 2026-11-02+;旧宿主没有:`ctx.databases.readBody?.(…)`。 */
    readBody?(path: string, rowId: string): string | null
    /** 2026-11-02+;旧宿主没有:`ctx.databases.setBody?.(…)`。 */
    setBody?(path: string, rowId: string, body: string, expected?: { body: string }): boolean
    /** 2026-11-04+;旧宿主没有:`ctx.databases.mutate?.(…)`。 */
    mutate?(path: string, fn: (db: import('../../../../shared/amadeus/db/schema').DbFile) => import('../../../../shared/amadeus/db/schema').DbFile | null): boolean
  }
  /** 笔记正文里的 `@` 时间任务(2026-10-16+;待办视图里「笔记」那一组的来源)。
   *  **只有 manifest `capabilities` 里声明了 `'noteTasks'` 才注入**。
   *  · `subscribe(cb)`:同 ctx.databases —— 立刻回调、之后有变化再回调;`ready: false` = 还没拉过**当前这个库**
   *    (库还没恢复、或刚换库)—— 这时的空列表 ≠ 笔记里没有任务。
   *    笔记里刚打的标记要等编辑器落盘后才出现(宿主拉取前会先落盘)。
   *  · `update(id, { checked?, due? })`:就地改笔记里那一行(勾选 / 改日期),先立即反映在下一次回调里,稍后写回
   *    markdown;那一行已经被改得对不上时宿主提示用户去笔记里改。返回 false = 宿主不能回写(网页 / 手机)、
   *    `id` 找不到、给普通行勾选、或日期写法不对 —— 这时让用户去笔记里改(`ctx.app.openNote(task.path)`)。
   *  旧宿主没有:`if (ctx.noteTasks) …`。 */
  noteTasks?: {
    subscribe(cb: (snapshot: { ready: boolean; tasks: PluginNoteTask[] }) => void): () => void
    update(id: string, patch: { checked?: boolean; due?: string }): boolean
  }
  /** 在插件自己的容器里渲染一张**原生多维表**(只读、内存行,2026-09-05 起)。**不依赖笔记库** ——
   *  与 `ctx.dashboard.mount` 同一路线:远程系统面板(服务器管理台之流)的表格终于能拿到筛选 / 搜索 /
   *  隐藏列 / 排序 / 统计这套原生表能力,而不必各自手搓 `<table>`。
   *
   *  `mount(el, spec)` 同步返回 `{ update(spec), dispose() }`:
   *  · 数据刷新调 `update(spec)` —— **原地重渲染**,用户的排序/筛选/列宽存活,别 dispose 了重挂;
   *  · `dispose()` 幂等,之后 `el` 立刻还给你(宿主只动自己挂进去的那一层,清空 `el`、在它上面再挂都行;
   *    再挂的是一张新表);插件禁用/重载时宿主也会统一卸掉。
   *  · **规格非法(没列 / 行缺 id / 单元格文案不是基元)当场同步抛** —— 调用方按「抛 = 宿主不收」
   *    降级到自己的经典表格(panel-lib 的 `L.table` 就是这么写的)。别把它当 no-op。
   *
   *  ⚠️**老宿主没有这个成员**(整个 `ctx.table` 不存在,不是空壳)—— 一律
   *  `if (ctx.table && ctx.table.mount) { … } else { 画自己的表 }`。宿主给不了就整条省略、绝不留哑桩,
   *  留了哑桩插件会走进原生分支然后什么都不画(与 `ctx.app.watchFile` / `reveal` 同一条纪律)。 */
  table?: {
    mount(el: HTMLElement, spec: TableSpec): { update(spec: TableSpec): void; dispose(): void }
    /** 本宿主的原生表认得的**可选**规格能力(2026-09-21 起;更老的宿主整个成员缺席)。规格里不认识的字段宿主一律静默忽略,
     *  所以「不折叠就没法看」的表先查 `ctx.table.caps?.fold`,没有就走自己的降级(panel-lib 的 `L.table` 已内置这条)。 */
    caps?: { fold?: boolean }
  }
  /** 收件箱(2026-10-17+,只给首方内置包;别的插件整个成员缺席)。信是本机的系统消息,发件人记成 `plugin:<id>`。
   *  - `post` 返回新信的 id(后端不在 → null,不抛)。不排队、不去重:同类信只留一封由插件自己 `archive` 上一封。
   *  - `registerCard`:你发的信在阅读面板里正文下面挂一块你自己画的卡(`mount(el, { id })`,返回清理函数),
   *    `sender` 是发件人显示名(列表与阅读面板头部)。重复调用 = 替换;停用时宿主收掉。 */
  /** Space 列表、打开、图标、近况、Ribbon 收纳架(2026-10-18+,主页插件化)。manifest 声明 `spaces` 才有(收纳架改的是用户的 Ribbon)。
   *  - `list()` 全部已注册的 Space(`{ id, name }`,名字按当前语言求值,含主页自己);`subscribe(cb)` Space / Ribbon 变了就回调,返回退订。
   *  - `open(id)` 口径同 Ribbon 上点它(本窗口是 Space 窗口时开到它自己的窗口);不认识的 id → false。
   *  - `mountIcon(el, id, { size })` / `mountStatus(el, id)`:宿主把 Space(或 `actions()` 里那两格)的图标、近况那一行画进 `el`,
   *    跟着数据自己更新;返回卸载函数,之后 `el` 立刻还给你。近况拿不到就是空的(别靠它判断 Space 在不在)。
   *  - `actions()` 商店、成就两格:`{ id, name, run() }`。
   *  - `shelf`:Ribbon 上区的顶层顺序与收纳夹 —— 写的就是 Ribbon 那一份,拖一下 Ribbon 上跟着变。`items()` 按用户的顺序给
   *    `{ kind: 'space', id, spaceId, name }` / `{ kind: 'folder', id, name, spaceIds }`;`move(id, targetId)` 落到 target 那一格,
   *    `moveIntoFolder` / `moveOutOfFolder` / `reorderFolder(folderId, id, targetId)` / `addFolder` / `renameFolder` / `removeFolder`。 */
  spaces?: {
    list(): PluginSpaceInfo[]
    subscribe(cb: () => void): () => void
    open(id: string): Promise<boolean>
    mountIcon(el: HTMLElement, id: string, opts?: { size?: number }): () => void
    mountStatus(el: HTMLElement, id: string): () => void
    /** 坞上 Space 之外的那几格:商店、成就,以及首方 Ribbon 动作(活动中心等;2026-11-09 起一起回,之前只有商店、成就)。 */
    actions(): PluginSpaceAction[]
    /** 右键一个 Space(2026-11-09+):弹宿主的对象菜单 —— 和 Ribbon、主页、收纳面板上右键同一份(打开、在新窗口打开…),
     *  `extra` 是你这一处特有的几项,画在最后一节(形状同 `ctx.ui.contextMenu` 的行)。传触发右键的那个事件(原生的或 React 的都行):
     *  用它的坐标,弹出后宿主替你 `preventDefault` + `stopPropagation`。返回弹没弹出来(Space 不认识 / 没有可列的项 / 事件不像事件 = false)。
     *  旧宿主没有:`ctx.spaces.contextMenu?.(…)`,缺席时退回 `ctx.ui.contextMenu` 画你自己的。 */
    contextMenu?(event: PluginSpaceMenuEvent, id: string, extra?: PluginContextMenuItem[]): boolean
    /** 点这个 Space 会开到它自己的窗口去(Space 单独开了窗口,或本窗口锁在别的 Space 上),而不是在本窗口里切过去(2026-11-09+)。
     *  在本窗口切的才值得先放离场动效。旧宿主没有:缺席时当 false。 */
    opensElsewhere?(id: string): boolean
    shelf: {
      items(): PluginShelfItem[]
      move(id: string, targetId: string): void
      moveIntoFolder(folderId: string, id: string): void
      moveOutOfFolder(id: string): void
      reorderFolder(folderId: string, id: string, targetId: string): void
      addFolder(name: string): void
      renameFolder(id: string, name: string): void
      removeFolder(id: string): void
    }
  }
  /** 必应每日壁纸(2026-10-18+):最近 8 张,`{ id, url, thumbnailUrl, title?, copyright?, startDate? }`。宿主代拉(桌面经主进程;
   *  必应接口不回 CORS 头,插件直接 fetch 会被 CORS 拦,不是 CSP)。拿不到 → reject;插件停用后给空数组。 */
  wallpaper?: {
    bing(locale?: 'zh' | 'en'): Promise<PluginBingWallpaper[]>
  }
  inbox?: {
    /** Resolve once and retain the opaque key for retries. A reused slug is a different recipient. */
    agentRecipients?(): Promise<{ slug:string; key:string }[]>
    post(msg: { title: string; body?: string; agentRecipient?: string; idempotencyKey?: string }): Promise<string | null>
    archive(id: string): Promise<void>
    registerCard(card: { sender?: () => string; mount?(el: HTMLElement, msg: { id: string }): (() => void) | void }): void
  }
  /** 明说不稳定的内部口子(2026-11-16+,`pluginInternals.ts`)。manifest `capabilities` 声明了 `internals` 才有,
   *  而且只在本机桌面(网页、手机、设备页、旧宿主上是 undefined —— 先判断再用)。里面的东西跟着宿主内部走,
   *  宿主更新时可能改名、改形状或消失,不算破坏性变更。 */
  internals?: PluginInternals
  /** Video in chats of a mode your own plugin adds (2026-12-24+). See PluginMediaApi. Only on the desktop app with its local
   *  engine, where plugin modes run; absent elsewhere and on older hosts, so feature-detect: `ctx.media?.…`. */
  media?: PluginMediaApi
  /** Hand files to another plugin, or take them (after 2.15.15). See PluginHandoffApi. Only on the desktop app; absent on web,
   *  mobile and older hosts, so feature-detect: `ctx.handoff?.…`. */
  handoff?: PluginHandoffApi
  /** 演示舞台(2026-11-20+,实验):manifest `capabilities` 声明了 `stage`、且在桌面版里才有(先判断再用)。
   *  起一份装着演示库的隔离 Forsion,按步骤操作它、拍全分辨率截图、录视频;不碰用户的笔记库和插件数据。
   *  每个插件第一次 open 时宿主问用户一次。官方商店里声明了 `stage` 的插件要过审核才装。 */
  stage?: PluginStageApi
  /** Named positions on the base plugin. Check for `ctx.ext` before use. */
  ext?: PluginExtensionApi
  /** Present on an add-on's ctx (manifest `extends` + `apiVersion: 2`) on the
   *  desktop app with Settings › Labs › "Plugin add-ons" on. The plugin it extends, and the hooks it can register on it.
   *  Members whose step hasn't landed yet throw `addon-not-implemented`. An add-on's `ctx.account` has no `request`.
   *  Types and files live in `./addons/` (see addons/types.ts).
   *  On an add-on that extends two plugins (an adapter, 2026-12-09+) `ctx.base` throws on any member and names `ctx.bases`. */
  base?: AddonBase
  /** Plugin add-ons (2026-12-09+): one `ctx.base`-shaped object per plugin in manifest `extends`, keyed by the id written
   *  there (its package id). An adapter (`extends` with two plugins) uses `ctx.bases["<id>"]` for each side; on a
   *  one-plugin add-on `ctx.bases["<id>"]` is `ctx.base`. Same availability as `base`. */
  bases?: AddonBases
}

/** One file to hand over: a finished clip of `offer.sessionId` (that chat must be in a mode your plugin adds), or a file of the
 *  open library. `title` is what the user reads when it could not be copied, and what the receiver sees. */
export type PluginHandoffFile = ({ video: string; clip: number } | { path: string }) & { title?: string }
export interface PluginHandoffOffer {
  /** The plugin that takes the files, as in manifest `requiresPlugins`. `market`: its install slug in the store. */
  to: { id: string; name: string; minVersion?: string; market?: string }
  /** Which of its receivers. */
  receiver: string
  /** The chat the clips are from. */
  sessionId?: string
  /** In order. Empty = the button is there but cannot be pressed. */
  files: PluginHandoffFile[]
  /** Suggested name of what is made from them. Left out = the title of the chat `sessionId`. */
  title?: string
  /** Anything else the receiver documents (JSON, up to 64 KB). */
  data?: unknown
  /** On the button: a verb, `Edit`. */
  label: PluginText
  icon?: PluginIconName
  /** One line beside the button: what goes along and what is left out. The user reads it before pressing. */
  note?: PluginText
  /** 'main' = the filled button, for the one thing to do next. Default 'plain'. */
  look?: 'main' | 'plain'
}
export interface PluginHandoffDelivery {
  readonly from: { readonly id: string; readonly name: string }
  readonly title: string
  readonly data?: unknown
  /** `name` has the file's extension and can be used as a file name as it is; two files may have the same one. Where a file comes from is not told. */
  readonly files: ReadonlyArray<{ readonly title: string; readonly name: string }>
  /** Make a new folder for this delivery (library path; `parent` cannot be the library root). Characters a file system refuses are dropped. When `<parent>/<name>` is taken it becomes `<name> 2`, `<name> 3` …; use the
   *  returned `name`. Once per delivery. */
  newFolder(parent: string, name: string): Promise<{ path: string; name: string }>
  /** Copy file number `index` to `path` inside the new folder (`media/clip.mp4`). The original stays as it is. Never overwrites. */
  save(index: number, path: string): Promise<{ path: string; bytes: number }>
  /** The last step: write the document that uses the files, as `<new folder>/<name>`. Refused unless every file was saved and is
   *  still there, so there is never a document with files missing. Returns its library path. */
  finish(name: string, text: string): Promise<string>
}
export interface PluginHandoffReceiver {
  /** Lower-case, e.g. `video-project`. */
  id: string
  /** Runs after the user pressed the button. Make the folder, save every file, finish, then open what you made. If this throws, or
   *  returns without `finish`, the host removes what the delivery wrote and tells the user. */
  open(delivery: PluginHandoffDelivery): void | Promise<void>
}
/**
 * Files one plugin hands to another. The user starts it by pressing a button the host draws; no script and no agent can. The host
 * copies the files into a new folder of the open library, the receiver writes the document that uses them.
 */
export interface PluginHandoffApi {
  /** Put the button into `el`. It is drawn in two parts: `[data-part="send"]` (your `note` and the button) and `[data-part="said"]`
   *  (what could not be copied and why, when there is something to say). While the receiving plugin is not installed, switched off
   *  or too old, the note says so and the button takes the user to where that is solved. */
  mountButton(el: HTMLElement, offer: PluginHandoffOffer): { update(offer: PluginHandoffOffer): void; dispose(): void }
  /** Take files from other plugins. Returns an unregister; unloading the plugin also unregisters. */
  receive(receiver: PluginHandoffReceiver): () => void
}

/** A picture for the first or last frame: PNG, JPEG or WebP as a data URL, up to 6 MB. */
export interface PluginVideoFrame { data: string; name?: string }
export interface PluginVideoParams { model: string; duration: number; ratio: string; resolution: string; count: number; audio: boolean }
/** What a model can do. Only choices the user can really use are listed. */
export interface PluginVideoModel {
  id: string; name: string
  duration: { min: number; max: number; default: number }
  ratios: string[]; defaultRatio: string
  resolutions: string[]; defaultResolution: string
  maxCount: number; firstFrame: boolean; lastFrame: boolean
  /** Whether the soundtrack can be turned off. */
  audio: boolean
}
/** One video card. There is no price, payment source or refusal reason in it: the host shows those on the card it draws. */
export interface PluginVideo {
  id: string
  /** The chat the card belongs to. */
  sessionId: string
  /** Takes made from one another ("another take", "film the next part") share it: the id of the first card. */
  groupId: string
  state: 'draft' | 'shooting' | 'done' | 'failed' | 'dismissed'
  prompt: string
  /** With a first frame `ratio` is `adaptive`: the clip takes the picture's shape. */
  params: PluginVideoParams
  modelName: string
  /** `version` changes with the picture. */
  frames: { first?: { name: string; version: string }; last?: { name: string; version: string } }
  clips: Array<{
    index: number
    state: 'queued' | 'running' | 'saving' | 'ready' | 'failed' | 'cancelled'
    startedAt?: string
    /** Once the clip is saved on this computer; `path` is absolute. */
    file?: { name: string; path: string; bytes: number }
  }>
  createdAt: number
}
/** One request to draw: everything the agent made with one `generate_image` / `edit_image` call. */
export interface PluginPictureBatch {
  /** Stays the same for as long as the chat exists. */
  id: string
  createdAt: number
  /** What was asked for; empty when the chat no longer says. */
  prompt: string
  ratio?: string
  /** Only when a model was named for this request. */
  model?: string
  /** Made from an existing picture. */
  edited: boolean
  /** `path` is absolute; pictures of a chat without a folder have none. */
  pictures: Array<{ id: string; name: string; mime: string; path?: string }>
}
export interface PluginPictureForm { sessionId: string; references?: PluginVideoFrame[]; onSent?(ask: { prompt: string; ratio: string; count: number }): void }
/** `hold: true` keeps Film off while you are still putting something on the card, such as a frame that is being uploaded.
 *  `open` is for `look: 'shot'`: the description and settings can be edited. */
export interface PluginVideoPlace { sessionId: string; id: string; hold?: boolean; open?: boolean }
/** What the shots of a storyboard use unless a card has settings of its own. `ratio` is absent while the shape comes from first frames. */
export interface PluginStoryboardFilm { model?: string; ratio?: string; resolution?: string }
export interface PluginStoryboardShot {
  id: string
  /** Empty when nobody named it. */
  name: string
  /** Ids of its video cards, oldest first. Every clip of every card is a take. Some may be missing from `listVideos`. */
  cards: string[]
  /** The take the user chose: `video:<card id>/<clip index>`. */
  pick?: string
}
/** The storyboard of a chat: shots in order. Descriptions, settings and clips are on the cards. */
export interface PluginStoryboard { rev: number; film: PluginStoryboardFilm; shots: PluginStoryboardShot[] }
/** One change to a storyboard. `was` / `cards` are what you were showing; when someone else has changed that part since, the
 *  call rejects with `changed` and nothing is written. */
export type PluginStoryboardChange =
  /** Without `card` or `cards`, a new empty card. `cards`: every card of the shot, to put back one that was removed.
   *  `after`: a shot id, null = first, absent = last. `pick` needs `card` or `cards`. */
  | { do: 'add'; name?: string; card?: string; cards?: string[]; pick?: string; after?: string | null }
  | { do: 'rename'; shot: string; name: string; was: string }
  | { do: 'move'; shot: string; after: string | null }
  /** Every shot id in its new place. */
  | { do: 'order'; order: string[]; was: string[] }
  /** Its unfilmed cards are put aside; clips stay in the chat. Adding one of the cards again brings it back. */
  | { do: 'remove'; shot: string; cards: string[] }
  | { do: 'pick'; shot: string; clip: string }
  /** Unfilmed shots that used the old settings follow. */
  | { do: 'film'; set: PluginStoryboardFilm; was: PluginStoryboardFilm }
/** `ctx.media` (2026-12-24+, hosts after 2.15.15): make video cards, follow them, list finished clips and drawn pictures.
 *
 *  **You never film.** Filming spends the user's quota, points or own API key, so it only happens when the user presses
 *  Film on a card the host draws; clicks made by a script do not count. Creating or changing a card films nothing, and
 *  there is no call that does. Prices never reach you either; `mountVideo` shows the user what a card would cost.
 *
 *  **Only your own mode.** `sessionId` must be a chat in a mode declared by the engine plugin in your package. Any other
 *  chat, and cards in other chats, are refused with `code: 'not_your_mode'`.
 *
 *  Calls reject with an Error that carries a `code`: `not_your_mode`, `not_draft` (already filmed or put aside),
 *  `bad_frame`, `prompt_too_long`, `no_model`, `ticket_not_found`, `file_missing`, `unavailable` (no local engine),
 *  `closed` (your plugin was stopped).
 *
 *  **Storyboards** (hosts after 2.15.15; check that `changeStoryboard` is there). A chat has at most one. The engine keeps it in a file
 *  of its own and is the only one that writes it, so your view, the agent and other windows change the same one. Read it
 *  from `subscribeVideos`; change it one step at a time with `changeStoryboard`.
 *
 *  **You never draw either.** The agent in your mode makes pictures (`generate_image` / `edit_image`). `mountPicture` puts a
 *  picture form drawn by the host into your view; when the user presses Draw on it, the host sends what the form says to the
 *  chat as the user's message. As with Film, only a real press counts. */
export interface PluginMediaApi {
  /** Models the user can film with right now. */
  videoModels(): Promise<{ models: PluginVideoModel[]; defaultModelId: string | null }>
  /** All cards of a chat, oldest first, finished clips included. */
  listVideos(sessionId: string): Promise<PluginVideo[]>
  /** Write a card the user can film. Settings you leave out use the model's defaults; values the model cannot do move to
   *  the nearest one it can, so read `params` of the result. An empty prompt is allowed: the user fills it in. */
  createVideo(sessionId: string, draft: { prompt?: string; params?: Partial<PluginVideoParams>; firstFrame?: PluginVideoFrame; lastFrame?: PluginVideoFrame }): Promise<PluginVideo>
  /** Change a card that has not been filmed. What you leave out stays; a frame set to `null` is removed.
   *  A last frame needs a first frame, so removing the first removes both. */
  updateVideo(sessionId: string, id: string, patch: { prompt?: string; params?: Partial<PluginVideoParams>; firstFrame?: PluginVideoFrame | null; lastFrame?: PluginVideoFrame | null }): Promise<PluginVideo>
  /** Put a card that has not been filmed aside. The user can bring it back. */
  dismissVideo(sessionId: string, id: string): Promise<void>
  /** The bytes of a finished clip or of a card's first / last frame. */
  videoFile(id: string, what: { clip: number } | { frame: 'first' | 'last' }): Promise<Blob>
  /** Calls back with the chat's cards once they are read and again whenever one changes. Returns a function that stops it;
   *  the host also stops it when your plugin is disabled or reloaded.
   *  `storyboard` (hosts with `changeStoryboard`) is null when the chat has none. `trouble` says why it cannot be shown: the chat's
   *  working folder is not there (`no_folder`), or the file is gone (`missing`), cannot be understood (`damaged`), comes from a later
   *  version (`too_new`), or is older than the last one written here, such as a copy of the folder (`older`). None of them means
   *  "no shots": say so and offer what can be done. The host keeps reading it, so it comes back by itself. */
  subscribeVideos(sessionId: string, cb: (videos: PluginVideo[], storyboard?: PluginStoryboard | { trouble: 'no_folder' | 'missing' | 'damaged' | 'too_new' | 'older' } | null) => void): () => void
  /** Make one change to the chat's storyboard and get the result; the first `add` makes one. Films nothing. Rejects with
   *  `changed` when it no longer fits (`error.storyboard` is the newest one: draw it and let the user try again),
   *  `already_in` (the card is in a shot already), `storyboard_full` (100 shots), or `storyboard_` and the `trouble`
   *  above (`storyboard_missing`, …). */
  changeStoryboard(sessionId: string, change: PluginStoryboardChange): Promise<PluginStoryboard>
  /** When the user has decided: after `missing`, start over (the next `add` makes a new storyboard); after `damaged`, the same, and
   *  the file that cannot be read is kept next to it under another name (if an older good copy turns up, the trouble becomes
   *  `older`); after `older`, go on with the older one. `no_folder` and `too_new` reject: only the user can fix those. */
  settleStoryboard(sessionId: string): Promise<void>
  /** Put a card into your own view. The host draws all of it — description, settings, cost, Film, progress, the finished
   *  clip — and keeps it in step with the same card in the chat. You choose where it goes; give it a container of its own.
   *  Nothing is drawn for a card that is not in one of your chats.
   *  `look: 'form'` is for the input area of your own view: no card background, no first-frame thumbnail, no Not now button; the
   *  description is always editable and saved while typing. If the agent changes the description of the card the user has
   *  written on, its text is offered next to the user's own. What the user writes is kept while your view is closed or shows another card. Draw the frames yourself (`updateVideo`, `videoFile`). An empty card
   *  (`createVideo(sessionId, {})`) gives a blank form; until something is written on it, it appears nowhere else.
   *  `look: 'shot'` (hosts with `changeStoryboard`) is one shot of a storyboard. The host draws two parts, `[data-part="text"]` (the
   *  description) and `[data-part="foot"]` (settings, cost, the button that films this shot, progress, another take). Give it
   *  a container with `display: contents` inside your own grid and place the parts with `grid-area`; you draw the title,
   *  the picture and the takes. With `open: true` the description and settings can be edited. */
  mountVideo(el: HTMLElement, at: PluginVideoPlace, opts?: { look?: 'card' | 'form' | 'shot' }): { update(at: PluginVideoPlace): void; dispose(): void }
  /** The row above a storyboard (hosts with `changeStoryboard`), drawn by the host in three parts: `[data-part="film"]` (model, shape and
   *  resolution of the film), `[data-part="pay"]` (what all shots left would cost, and the button that films the first shot,
   *  then the others) and `[data-part="note"]` (what could not be filmed and why, when there is something to say). Place them
   *  as in `look: 'shot'`. The host takes the shots from the storyboard itself. The button only works while every shot it
   *  would film is laid out on your page as a `look: 'shot'` card. The host does not check whether something covers a card or
   *  whether it is scrolled out of view, so keep the shots readable: they are what the user pays for. */
  mountStoryboardBar(el: HTMLElement, at: { sessionId: string }): { update(at: { sessionId: string }): void; dispose(): void }
  /** Pictures the agent drew in a chat, oldest first, one batch per request. */
  listPictures(sessionId: string): Promise<PluginPictureBatch[]>
  /** The bytes of one picture (`id` from `listPictures`). Rejects with `file_missing` when the file is gone or was changed. */
  pictureFile(sessionId: string, id: string): Promise<Blob>
  /** Put a picture form into your own view: description, model, shape, number and Draw, all drawn by the host. You give it up to
   *  four reference pictures, which are attached to the message; show them next to the form. `onSent` tells you the message
   *  went out, also when the form has moved to another chat by then, so tie it to the chat you gave it for; the pictures appear in `listPictures` once the agent has drawn them. */
  mountPicture(el: HTMLElement, at: PluginPictureForm): { update(at: PluginPictureForm): void; dispose(): void }
}

/** `ctx.stage`(2026-11-20+)。失败一律 reject 带 `code` 的 Error:`unsupported` / `invalid` / `denied` / `busy` /
 *  `fixture-invalid` / `plugin-missing` / `timeout` / `closed` / `error`。 */
export interface PluginStageApi {
  /** 起舞台(同一时间整机只有一个舞台;自己已开着的会先关掉再按新参数起)。插件停用 / 重载时宿主替它关;闲置 5 分钟自停。 */
  open(options?: PluginStageOptions): Promise<PluginStageHandle>
}
export interface PluginStageOptions {
  /** 插件包里的目录(相对插件根):`vault/` 拷进舞台的智库,`engine.json` 给脚本回放。不给 = 空库。 */
  fixture?: string
  /** 一起装进舞台的**已安装**插件 id(只拷插件包,不带插件数据)。随包的内置插件也要点名才有。 */
  plugins?: string[]
  /** 调用方插件自己也进舞台(缺省 false:演示插件是导演,不是被拍的)。 */
  includeSelf?: boolean
  /** 缺省亮色。可选语言 / 主题色 / 背景色的 id;玻璃在舞台里一律关。 */
  theme?: 'light' | 'dark' | { mode: 'light' | 'dark'; lang?: string; skin?: string; bg?: string }
  /** 缺省跟当前界面语言。 */
  locale?: 'zh' | 'en'
  /** 内容区尺寸(CSS 像素)与像素密度,缺省 1440×900 @2;宽 640–3840、高 480–2400、密度 1–3。可以比屏幕大。 */
  window?: { width: number; height: number; scale?: number } | [number, number, number?]
  /** 舞台里「现在」的起点,本地时间 `YYYY-MM-DDTHH:mm[:ss]`;之后照常往前走。 */
  clock?: string
  /** `scripted`:按 fixture 里的 engine.json 回放对话(不花额度、每次一样);缺省 `none`(没有引擎,对话页连不上)。 */
  engine?: 'none' | 'scripted'
}
/** 动手之后:做了什么、点到了谁(元素名是舞台里的字);read 还带页面大纲。 */
export interface PluginStageAction { did: string; target: string; outline?: string }
export interface PluginStageImage { bytes: Uint8Array; width: number; height: number; mime: 'image/png' }
export interface PluginStageVideo { bytes: Uint8Array; mime: string; width: number; height: number; durationMs: number }
export interface PluginStageHandle {
  readonly window: { width: number; height: number; scale: number }
  /** 实际装进舞台的插件 id。 */
  readonly plugins: string[]
  readonly engine: 'none' | 'scripted'
  /** 切到某个 Space(id 或看得见的名字)。 */
  space(space: string): Promise<PluginStageAction>
  /** 跑一条命令(命令面板里的 id)。 */
  command(id: string, args?: unknown): Promise<PluginStageAction>
  /** target:`read` 给的引用(`e12`)、`css:<选择器>`,或控件上看得见的字。 */
  click(target: string): Promise<PluginStageAction>
  /** 缺省替换输入框里原有的字;append 接在后面。字是一下子出来的(录像里不逐字打)。 */
  type(text: string, opts?: { target?: string; append?: boolean }): Promise<PluginStageAction>
  /** 键名:Enter、Escape、Tab、ArrowDown、Meta+K、Mod+Enter…;空格隔开按多个。 */
  press(key: string, opts?: { target?: string }): Promise<PluginStageAction>
  scroll(target?: string, amount?: number): Promise<PluginStageAction>
  /** 页面大纲:看得见的控件一行一个、带引用。 */
  read(target?: string): Promise<{ outline: string }>
  /** 全分辨率 PNG(像素 = CSS 尺寸 × 密度)。rect 是 CSS 像素;selector 截那个元素所在的矩形。 */
  capture(opts?: { rect?: { x: number; y: number; width: number; height: number }; selector?: string }): Promise<PluginStageImage>
  /** 录本窗口(不录屏幕、不要系统录屏权限)。cursor 缺省开:点击前画一个指针挪过去;maxMs 缺省 / 上限 120 秒,到点自己停。
   *  宽度上限 3840 像素。format 缺省 mp4(H.264),可选 webm。
   *  pause / resume(2026-11-26+,旧宿主没有,先判断再用):把等待、准备动作剪出成片;暂停的时间不算进 durationMs,也不算进 maxMs。
   *  已经暂停再 pause、没暂停就 resume、stop 之后再调,都 reject(stop 之后是 `closed`)。 */
  record(opts?: { fps?: number; cursor?: boolean; maxMs?: number; format?: 'mp4' | 'webm' }): Promise<{ stop(): Promise<PluginStageVideo>; pause?(): Promise<void>; resume?(): Promise<void> }>
  close(): Promise<void>
}

/** `ctx.internals`(2026-11-16+)。 */
export interface PluginInternals {
  host: {
    /** 宿主版本(安装包的);拿不到时 null。 */
    version(): Promise<string | null>
    /** 正在跑的 Tangu 界面包:随安装包的(bundled)还是热更新下来的(overlay),以及它的版本;还没装载时 null。 */
    ui(): { source: 'overlay' | 'bundled'; version: string } | null
    /** 这扇窗口是哪种:主窗 / 拖出的独立窗 / Mini / 浮动面板 / 画中画。每扇窗口各跑一份插件。 */
    window: 'main' | 'detached' | 'mini' | 'floating' | 'pip'
    /** 是不是主窗。插件自己发起的写库动作(定时同步之类)只在主窗做,否则每扇窗口各做一遍。 */
    mainWindow: boolean
  }
  /** 能读的状态库短名(`page`、`app`、`workspace`、`spaces`、`commands`、`ui`……)。 */
  stores(): string[]
  /** 读一份冻结的数据副本:函数、类实例略去,Date → 毫秒数,Map → [键, 值] 对的数组,Set → 数组。
   *  `selector` 拿到的也是副本,不是宿主的对象。库名不认识或插件已停用 → undefined。`page` 指向当前活动面板。 */
  read<T = unknown>(store: string, selector?: (state: unknown) => T): T | undefined
  /** 订阅:宿主的状态变了,重算 `selector`(同样拿副本),结果和上次不是同样的数据才调 `listener`。同一轮里的多次变化并成一次。
   *  返回退订;插件停用时宿主替你退。 */
  subscribe<T = unknown>(store: string, selector: (state: unknown) => T, listener: (now: T, prev: T) => void): () => void
  /** 第二级:manifest 同时声明了 `internals` 和 `internals-raw` 才有。 */
  raw?: PluginInternalsRaw
}

/** `ctx.internals.raw`(2026-11-16+):宿主共享模块表里的真模块对象。读写都行、不保证、停用后收不回。 */
export interface PluginInternalsRaw {
  /** 按共享表里的键取一个模块(比如 `'host:desktop/frontend/src/amadeus/store/pageStore.ts'`、`'react'`、`'zustand'`)。
   *  导出是活的(`export let` 照旧跟着变)。不在表里 → reject。 */
  import(id: string): Promise<Record<string, unknown>>
  /** 共享表里有哪些键。 */
  modules(): Promise<string[]>
}

/** 一张只读表的完整描述(**纯数据**,除注明外不放函数;任何位置都不许放 HTML 字符串)。 */
export interface TableSpec {
  /** 槽位键,同一面板里每张表稳定唯一(如 'models' / 'usage')——同 id 再来即「更新」而非重挂。 */
  id: string
  /** 行只是分页 / 截断后的一片(服务端分页的订单、按页切的用量):原生表隐藏筛选·搜索·统计·导出整条工具栏,
   *  它们只会作用于本页并给出错误的数据视图;表头排序照留(本页内排序)。降级路径无此概念。 */
  partial?: boolean
  columns: TableColumn[]
  rows: TableRow[]
  /** 空状态文案(插件自己本地化好)。 */
  empty?: string
  /** 表级错误文案(整表替换成它)。 */
  error?: string
  /** 高亮行 id。 */
  selectedId?: string | null
  /** 逐行操作按钮；默认尾列，actionsAfter 可指定插入位置。 */
  actions?: (row: TableRow) => TableAction[]
  actionsLabel?: string
  /** Insert the actions column after this data-column key. The identity column stays first. */
  actionsAfter?: string
  /** 挂到行元素上的附加属性(如 `{ 'data-act': 'open-user' }`),让插件既有的事件委托继续生效。 */
  rowAttrs?: (row: TableRow) => Record<string, string>
  /** 行点击 / Enter(点在按钮、链接、输入控件上时不触发)。用事件委托的面板可以不给。 */
  onRowOpen?: (row: TableRow) => void
  /** 每次 DOM 提交后回调(两条路径都有),用来挂懒加载观察器一类**只读**逻辑。
   *  ⚠️原生表是 React 自己的树:**绝不许**在这里往里塞/删节点,下一次 `update()` 会把它对账掉。 */
  onRender?: (root: HTMLElement) => void
  /** 初始排序(仅首次生效;之后用户在表头改的排序由表自己记,`update()` 不会把它冲掉)。 */
  sort?: { key: string; dir: 'asc' | 'desc' } | null
  /** Initial table grouping. `order` contains property values, not display labels.
   * User view changes survive update(); grouping never edits the plugin's rows. */
  groupBy?: { key: string; sort?: 'manual' | 'asc' | 'desc'; order?: string[]; hideEmpty?: boolean }
  /** 规则行折叠(需要 `ctx.table.caps.fold`):`by` 各列值全等 + 落在同一个 `minutes` 分钟本地时钟窗口(`time` 列)的行
   *  收成一条**汇总行**,点开展开成员行。通用汇总 = 数字求和 / 日期「最早 – 最晚」/ 其余列出包含的值与次数;
   *  `summary(rows)` 可按成员行给部分列的汇总格(`text` 原样显示,不再按列类型格式化),没给的列走通用汇总。
   *  排序作用在汇总值上;与 `update()` 的关系同 sort 相反:**宿主改了 fold 就跟宿主走**(面板的时间窗控件靠它)。
   *  ⚠️`partial` 的表要自己按折叠单元分页(把整单元的成员行一起给),否则一个单元会被页边切成两半。 */
  fold?: { by?: string[]; time?: string; minutes?: number; summary?: (rows: TableRow[]) => Record<string, TableCell> }
  /** 用户改排序时回调 —— 面板把它存进自己的状态,重渲染时姿态一致。 */
  onSort?: (s: { key: string; dir: 'asc' | 'desc' } | null) => void
}

export interface TableColumn {
  key: string
  /** 表头文案(插件自己本地化好)。 */
  label: string
  kind: 'text' | 'number' | 'date' | 'select' | 'check' | 'url'
  /** 整列等宽字体(代码 / id)。 */
  mono?: boolean
  /** kind='select':徽章词表(color = green|red|yellow|gray|blue|amber|accent)。 */
  options?: Array<{ value: string; label?: string; color?: string }>
  /** kind='date' 的显示档;缺省 'datetime'。 */
  format?: 'datetime' | 'day'
  align?: 'left' | 'right'
  /** 列宽 px(建议值)。 */
  width?: number
  nowrap?: boolean
  /** 降级路径:表头可点 + ▲/▼;原生路径恒可排序。 */
  sortable?: boolean
}

/** 一格:基元即文案;要装饰(两行 / 色调 / 状态点 / 头像 / 链接 / 排序键)就给对象。 */
export type TableCell = string | number | boolean | null | undefined | {
  /** 主文案(check 列用 `checked`)。 */
  text?: string | number | null
  checked?: boolean
  /** 第二行(弱化)。 */
  sub?: string
  tone?: 'muted' | 'green' | 'red' | 'amber' | 'blue' | 'accent'
  /** 文案前的状态点。 */
  dot?: 'green' | 'red' | 'yellow' | 'gray'
  mono?: boolean
  title?: string
  /** 文案前的头像;`src` 取不到时退回 `letter`。 */
  avatar?: { src?: string | null; letter?: string; attrs?: Record<string, string> }
  /** kind='select':选项值(缺省取 text)。 */
  value?: string
  /** kind='url'。 */
  href?: string
  /** 排序键覆盖(复合文案的真值;给了它显示仍走 text)。 */
  sortValue?: string | number
  /** 挂到单元格元素上的附加属性(测试钩子)。 */
  attrs?: Record<string, string>
}

export interface TableRow {
  id: string
  cells: Record<string, TableCell>
  /** 挂到行元素上的附加属性(与 `spec.rowAttrs` 合并,后者优先)。 */
  attrs?: Record<string, string>
  /** 两条路径都认:降级路径写进 `<tr class>`,原生路径经 rowAttrs 的 `class` 键并进行的 className。 */
  className?: string
}

/** 行内操作按钮:`data-act="<act>"` + `attrs` 原样落到按钮上,面板既有的委托点击不用改。 */
export interface TableAction {
  act: string
  label: string
  tone?: 'muted' | 'red' | 'primary'
  attrs?: Record<string, string>
  disabled?: boolean
  title?: string
}

/** `ctx.automation.registerTrigger` 的入参。 */
export interface PluginAutomationTrigger {
  id: string
  name: { zh: string; en: string }
  params?: Array<{
    key: string
    /** `app` = 选 App;`number` / `text` = 输入框。 */
    type: 'app' | 'number' | 'text'
    name: { zh: string; en: string }
    required?: boolean
    min?: number
    max?: number
    default?: string | number
  }>
  /** `computer_history` = 电脑历史关着时这个触发源灰掉、已有规则暂停。 */
  requires?: Array<'computer_history'>
}

/** `ctx.automation.ensure` 的一条规则 = 引擎 upsert 入参的**子集**(只有 db_changed 触发;id / vault /
 *  agent_slug / prompt 由宿主定或不开放)。字段含义见 `MuseTriggerUpsert` / `AutomationActionSpec`。 */
export interface PluginAutomationRule {
  /** 规则键,`[a-z0-9-]+`;宿主拼成 `plugin:<pluginId>:<key>`。同 key 重放 = 幂等更新。 */
  key: string
  desc: string
  cond_type: 'db_changed'
  /** 触发表,库相对路径,须以 .db 结尾。 */
  path: string
  event: 'row_added' | 'cell_changed'
  /** cell_changed 必填:被盯那列的 id。 */
  column_id?: string
  /** cell_changed 可选:只有变成这个值才算数。 */
  equals?: string
  /** 附加条件(与 equals AND;≤10 条)。 */
  where?: import('../../types').AutomationWhere[]
  /** 动作链(1–24 步),只许 notify / db_row_add / db_row_edit。 */
  actions: Array<Extract<import('../../types').AutomationActionSpec, { type: 'notify' | 'db_row_add' | 'db_row_edit' }>>
  /** 冷却小时;纯动作链缺省 0(链式规则需要),可显式给 0。 */
  cooldown_hours?: number
}

/** `ctx.widgets.provide` 的 fn 收到的第一个参数(2026-12-19+):这张卡现在多大、放在哪。老宿主传 `{}`,两个字段都可能缺:按中档处理。
 *  fn 返回什么跟着 manifest 的 `layout`:`list` 返回行的数组或 `{ rows, … }`,`stat` / `progress` / `item` 返回带同名 `layout` 的对象(`WidgetData`)。
 *  `surface` 只有 `home`(插件画的主页:按中档取数、整份画,别按中档截)和 `dashboard`(按档画)。 */
export interface PluginWidgetListParams {
  size?: 's' | 'm' | 'l'
  surface?: 'home' | 'dashboard'
}

/** `ctx.home.layout` 的摆放(主页第四轮):中间是主页组件的上下顺序,下排 4 格(一张卡占 1 / 2 格,近况卡 `builtin:status` 占满 4 格),
 *  左右栏各最多 3 张。卡 id:`builtin:<种类>` / `plugin:<插件 id>/<卡 id>` / Agent 做的 `w_…`。格式只加字段不改字段。 */
/** `ctx.spaces.contextMenu` 收的事件:原生 MouseEvent 或 React 合成事件都满足。 */
export interface PluginSpaceMenuEvent {
  clientX: number
  clientY: number
  preventDefault(): void
  stopPropagation(): void
  currentTarget?: EventTarget | null
  target?: EventTarget | null
}

export interface PluginHomeLayout {
  left: string[]
  center: Array<'clock' | 'composer' | 'row' | 'dock'>
  row: Array<{ id: string; w: 1 | 2 | 4 }>
  right: string[]
}
/** `ctx.home.widget(id)` / `library()` 的一项。 */
export interface PluginHomeWidgetInfo {
  id: string
  /** builtin = 宿主内置(卜算子·建议 / 收件箱 / 最近笔记 / 最近对话);plugin = 某个插件 manifest `widgets` 声明的;agent = Agent 做的。 */
  kind: 'builtin' | 'plugin' | 'agent'
  /** false = 此刻画不出来(插件没装 / 被拦 / 没声明这张):栏里跳过、不占位;编辑态可以画成占位,好让用户拿掉。 */
  show: boolean
  /** 按当前语言给好;Agent 做的卡在 `widget()` 里是空串(要问引擎),画卡头请用 `mount(…, { part: 'head' })`。 */
  title: string
  /** 来源(插件的显示名);内置卡是空串。 */
  owner: string
  /** 卡头标题能点、点了打开所在 Space。 */
  canOpen: boolean
}
/** `ctx.home.mount` 的选项。 */
export interface PluginHomeMountOptions {
  /** 'head' = 卡头(图标 + 标题 + 来源;标题能点就是打开所在 Space)/ 'body' = 卡里的内容(缺省)/ 'icon' = 只有图标(收起的栏、库瓷砖)。 */
  part?: 'head' | 'body' | 'icon'
  /** 卡占下排 2 格(卜算子·建议宽的时候多放一行)。 */
  wide?: boolean
  /** 只给 'icon':边长,缺省 18、最大 64。 */
  size?: number
  /** 编辑态:卡头标题不当按钮(按下去是你的拖动)。 */
  editing?: boolean
  /** 卡里请求拿掉自己(Agent 做的卡在卡里被删了)。 */
  onRemove?(): void
  /** 卡里要把光标放进新对话输入区(卜算子·建议填好一句之后):你把焦点交给自己挂的那份 `mountComposer`。 */
  onComposer?(): void
}
/** `ctx.home`(2026-11-09+,只给接管宿主主页的那个核心插件)。 */
export interface PluginHomeApi {
  /** 一张卡此刻的头信息。非 React 读法;变了经 `subscribe` 通知。 */
  widget(id: string): PluginHomeWidgetInfo
  /** 收纳面板「小组件」那一页能放的全部卡:内置四张 + 插件声明的 + Agent 做的(引擎没连上就只少 Agent 那几张)。 */
  library(): Promise<PluginHomeWidgetInfo[]>
  /** 卡的头信息可能变了(插件装上 / 停用、切语言、宿主的卡头词条载入)。返回退订。 */
  subscribe(cb: () => void): () => void
  /** 宿主把卡画进 `el`。卜算子·建议没内容时这一格改画最近对话(宿主算)。同一个 `el` 再挂会顶掉上一份。
   *  返回卸载函数,带 `update(opts)`:换选项(进出编辑态、宽窄)不重挂,卡里的状态留着。 */
  mount(el: HTMLElement, id: string, opts?: PluginHomeMountOptions): (() => void) & { update?(opts?: PluginHomeMountOptions): void }
  /** 宿主自己的小件画进 `el`。现在只有 `'computer-history-ask'`(首启跳过「电脑历史」后主页再问一次那张卡;不需要问时它什么都不画)。
   *  不认识的名字什么都不画。返回卸载函数。 */
  mountPart(el: HTMLElement, name: 'computer-history-ask' | (string & {})): () => void
  layout: {
    /** 存着的摆放;从没摆过、或这台设备读不了存储 = null —— 缺省摆法由你定,别把缺省写回去(读不了存储时宿主也不会存)。 */
    read(): PluginHomeLayout | null
    /** 写整份新摆法。宿主按格式校验(去重、限量、输入区必在、认不得的 id 丢掉)后存,返回校验后的那份;匿名遥测的加 / 删 / 挪计数宿主记。 */
    write(next: PluginHomeLayout): PluginHomeLayout
    /** 摆放变了(别的窗口、聊天里「放到主页」、你自己写的)。返回退订。 */
    subscribe(cb: () => void): () => void
  }
  /** 命令「编辑主页」(命令面板 / 快捷键)来了。主页还没挂上时宿主先记着,你登记的那一刻补发一次;同一时刻只认最后登记的那个。返回退订。 */
  onEditRequest(cb: () => void): () => void
  /** 官方计数(不带 `plugin:` 前缀)。只收 `'home.edit'`(进了编辑态;主页小组件那条上手提示据此算「会了」),别的名字忽略。 */
  track(event: 'home.edit' | (string & {})): void
}

export interface AmadeusPlugin extends PluginExtensionFields {
  id: string
  /** 安装目录名(外置插件,主进程扫出来的;见 ExternalPluginSource.dir)。 */
  dir?: string
  packageId?: string
  /** Canonical display name, retained to recognize historical folders. New default folders use the ID.
   *  For display, go through `pluginDisplayName(p, locale)`. */
  name: string
  version: string
  description?: string
  /** English display name / description (manifest `nameEn` / `descriptionEn`). External plugins only. */
  nameEn?: string
  descriptionEn?: string
  /** Package-root icon.png, exposed by the host as a validated data URL. */
  iconUrl?: string
  /** Built-in plugins ship with the app and can't be uninstalled (only disabled). */
  builtin?: boolean
  /** In-code built-ins only: switched off the first time a device sees the plugin (the user turns it on in Settings → Plugins);
   *  after that the user's own on / off choice stands. For built-ins that claim something system-wide (a global shortcut). */
  defaultOff?: boolean
  /** External source that the app seeds itself (electron/builtinPlugins.ts): shown as 「内置」, no uninstall,
   *  but still an external source for load/reload purposes (never set `builtin` for these). */
  /** Host-issued package asset root and the signed files reachable under it (desktop, official packages only). */
  assetBase?: string
  assetFiles?: string[]
  preinstalled?: boolean
  /** Preinstalled bundle with a main-process half (Forsion Extend): that half loads before any window and can't be unloaded,
   *  so its settings toggle decides whether it loads on the next launch (`bundleOff`), and flipping it needs a restart. */
  locked?: boolean
  /** Locked bundle: the main-process half is off for the next launch. */
  bundleOff?: boolean
  /** Locked bundle: the toggle changed since this launch, so a restart is needed. */
  restartPending?: boolean
  /** Manifest apiVersion (missing → 1). */
  apiVersion?: number
  minAppVersion?: string
  /** Companion app id (manifest.requiresApp); detail page renders install/probe UI when whitelisted in KNOWN_APPS. */
  requiresApp?: string
  /** 前置插件(manifest `requiresPlugins`,宿主已消毒):缺任何一个,本插件装着但不运行;前置没了自动暂停、回来自动恢复。
   *  判定与原因见 pluginDeps.ts;代码内注册的内置插件也可以直接写这个字段。 */
  requiresPlugins?: import('@amadeus-shared/ipc').PluginDependency[]
  /** 插件拓展(manifest `extends`,apiVersion 2,2026-12-05+):叠在哪个原插件上。宿主已并进 `requiresPlugins`(原插件先起、
   *  原插件停 / 卸 / 换代拓展跟着),这里留原样给设置页归组、给 ctx.base 认原插件。被拒的拓展也带。 */
  extends?: import('@amadeus-shared/ipc').PluginExtendsBase[]
  /** 拓展不写代码就做的改动(manifest `overlay`,2026-12-05+ 第 2 步;只有拓展带)。宿主在拓展起来时把它登记进挂接表。 */
  overlay?: import('@amadeus-shared/ipc').AddonManifestOverlay
  /** 拓展自带的样例文件(manifest `samples`,2026-12-09+ 第 4 步;只有拓展带):带了,原插件换版后宿主先跑样例再启用它。 */
  samples?: string
  /** 声明的账号权益(manifest `requires.entitlement`)。不挡激活:插件自己画引导页,真正的闸在服务端。 */
  entitlement?: string
  /** 声明要用的宿主敏感能力(manifest `capabilities`,主进程已按白名单过滤)。没声明的能力宿主不注入。 */
  capabilities?: import('@amadeus-shared/ipc').PluginCapability[]
  /** 作者验过内部接口的 Forsion 次版本(manifest `internalsVerified`,2026-11-16+):只给插件页标注,不拦。 */
  internalsVerified?: string[]
  /** ctx.net 能访问的主机名模式(manifest `network`,2026-11-16+):只给详情页 / 商店展示;主进程每次请求都从磁盘重读。 */
  network?: string[]
  /** Manifest `userSites`: may ask for websites the user adds. The main process re-reads the manifest on every call. */
  userSites?: boolean
  /** README.md content for the detail page (external plugins only). */
  readme?: string
  /** CHANGELOG.md content — rendered as the "更新日志" section on the detail page (external plugins only). */
  changelog?: string
  /** Declarative first-run setup card (manifest `onboarding`; sanitized by the host). */
  onboarding?: PluginOnboardingSpec
  /** First-use tips (manifest `guide`, 2026-11-02+; sanitized by the host). See `PluginGuideApi`. */
  guide?: import('@amadeus-shared/ipc').PluginGuideSpec
  /** Store sources declared in the manifest (`storeSources`): shown in the store's left column while the plugin is on. */
  storeSources?: import('../../../../shared/storeSources').DeclaredStoreSource[]
  /** Home widgets (manifest `widgets`, 2026-11-07+; read and sanitized by the host). Data comes from `ctx.widgets.provide`. */
  widgets?: import('@amadeus-shared/ipc').PluginWidgetSpec[]
  /** Present → gated out by the host: 'api' = apiVersion mismatch, 'minApp' = app too old,
   *  'invalid' = missing/broken manifest or unreadable main (agent Space / dev source, see `blockedReason`),
   *  'dev-fileext' = dev source declaring `fileExtensions` (unprotected outside the installed plugins dir),
   *  'desktopOnly' = manifest `isDesktopOnly: true` on a non-desktop host (Android),
   *  'signature' = signed bundle whose installed manifest / entry does not match its official SIGNATURE. Never activated.
   *  'identity' = the folder's manifest id is not the package the host installed there (or a Store folder has no install record). Never activated. */
  blocked?: 'api' | 'minApp' | 'invalid' | 'dev-fileext' | 'desktopOnly' | 'signature' | 'identity'
  blockedReason?: string
  /** 'invalid' 是因为 manifest.json 本身解析不了(开发副本那一路,主进程给)。叠在它上面的拓展标「读不到」而不是「原插件没在跑」。 */
  manifestUnreadable?: boolean
  /** Manifest `isDesktopOnly` (Obsidian-style): the plugin needs desktop-only host APIs. Informational on desktop;
   *  mobile hosts list it as `blocked: 'desktopOnly'` and never evaluate it. External plugins only. */
  isDesktopOnly?: boolean
  /** Manifest `syncData: true`: ctx.saveData syncs across devices with the Forsion account (desktop / mobile; each
   *  device can turn it off per plugin in Settings). Local-first; whole-blob newest wins. External plugins only. */
  syncData?: boolean
  /** Agent 自建 Space 插件的 agent slug(external only;设置页标「<slug> 的 Space」、不给卸载)。 */
  agent?: string
  /** 捆绑包内嵌内容清单(引擎插件 id / agent / 技能 / Space;缺省 = 纯 UI 插件)。External plugins only. */
  bundle?: import('@amadeus-shared/ipc').PluginBundleInfo
  /** 包里带随包自动化模板(主进程只看 `automations/*.json` 有没有)。External plugins only. */
  automations?: true
  /** 插件声明会发的活动事件(manifest `events`,宿主已消毒)——自动化构建器事件目录用。External plugins only. */
  events?: import('@amadeus-shared/ipc').PluginEventDecl[]
  /** Forsion Sandbox 的开发态来源(托管项目 + devLoad):**不是隔离沙箱**,与已安装插件同权限、同一份真实库。
   *  设置页按它标 DEV 徽章、把「卸载」换成「卸载开发副本」;devSandbox.ts 的 Studio 面按它取状态。 */
  dev?: boolean
  /** 开发态来源的项目根。 */
  devRoot?: string
  /** 开发态来源的产物 id(撤下开发副本 = productsUpdate(devProductId, { devLoad: false }))。 */
  devProductId?: string
  /** 开发副本正遮蔽同 id 的安装版(撤下后安装版会回来)。 */
  shadowsInstalled?: boolean
  /** 商店安装取代了同一个包的旧普通目录(已停用):设置页的注记与「旧的本地安装」一节。 */
  supersedes?: import('@amadeus-shared/ipc').SupersededInstall
  /** 拓展包带了引擎那一半(tangu-plugins/ 或 skills/),本次启动「拓展的工具和技能」开着、门禁放行(主进程装载器报)。
   *  主窗口按拓展状态决定点不点它的目录名(`dir`)给引擎(addons/engineHalf.ts)。External plugins only. */
  addonEngineHalf?: boolean
  /** 宿主的安装记录写着从商店装的(主进程装载器报;没记录 / 读不出不报)。设置页的来源标。 */
  installedFrom?: 'store'
  /** 拓展包的顶层目录这一轮读不出来:带没带引擎那一半不知道(清单不完整时,点名不拿它的目录做增减)。只在「拓展的工具和技能」开着时报。 */
  addonEngineHalfUnknown?: boolean
  /** 开发副本遮住的安装版目录名(共享 plugins/ 下)。只在「拓展的工具和技能」开着时报;点名据此撤掉之前点过的那份。 */
  shadowedDirs?: readonly string[]
  /** Wire up contributions; optionally return a disposer for teardown on disable.
   *  May be async: the plugin counts as active once the synchronous part returns; a disposer the promise
   *  resolves to is installed then (or run at once if the plugin was stopped meanwhile), and a rejection
   *  rolls the whole activation back exactly like a synchronous throw. */
  setup(ctx: PluginContext): void | (() => void) | Promise<void | (() => void)>
}

/** IDs are stable within the providing plugin. null signals unavailable, [] means empty. */
export type DatabaseSourceChange = { done: boolean } | { date: string }
export interface DatabaseSourceContribution {
  id: string
  title: string
  /** Optional. Compare revision atomically, return false on conflict, and publish a new snapshot after success.
   * The host only offers fields that are present on the published record and explicitly enabled here. */
  writable?: readonly ('done' | 'date')[]
  update?(id: string, revision: string, change: DatabaseSourceChange): boolean | Promise<boolean>
  subscribe(publish: (rows: readonly DatabaseSourceRecord[] | null) => void): () => void
}
export interface DatabaseSourceRecord {
  revision?: string
  id: string
  title: string
  date?: string
  done?: boolean
}
