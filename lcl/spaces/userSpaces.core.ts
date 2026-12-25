/** 用户自定义 Space 的纯逻辑层:space.json 解析/校验 + slug 工具。
 *  无任何引擎/React 依赖,vitest 直测。宿主注入 isViewRegistered/appVersion/reservedIds。
 *  schema 见 docs(L0 数据 Space):Space=纯数据布局配方;requires/minAppVersion 是 L1(Space App)的前向接缝。 */

export interface SpacePanelSpec {
  type: string
  params?: Record<string, unknown>
  /** Main area only: start a native Dockview split relative to the previous main item.
   *  Omitted keeps the legacy behaviour and opens the item as a tab in the current group. */
  split?: 'right' | 'down'
  /** Zero-based index of an earlier main item to split. Defaults to the previous item. */
  splitFrom?: number
  /** 固定 View(main / left / right):该区内始终至少留一个这种视图 —— 关不掉、拖不出本区、不被别的类型顶掉
   *  (见 engine/pinnedViews.ts)。底部面板不支持。老宿主不认这个键,照旧当普通条目。 */
  pinned?: boolean
  /** 默认主页(仅 main,至多一条):进这个 Space 先看到它,而不是上次离开时的前台视图(SpaceDefinition.mainPage)。
   *  通常和 pinned 一起写,否则切进来后的就地打开会把它换走。老宿主不认这个键。 */
  mainPage?: boolean
}

export type MainPanelOpenStep =
  | { panel: SpacePanelSpec; mode: 'first' }
  | { panel: SpacePanelSpec; mode: 'tab' }
  | { panel: SpacePanelSpec; mode: 'split'; direction: 'right' | 'down'; from: number }

const BOTTOM_SPANS = ['right', 'left', 'full', 'main'] as const

export interface SpaceSpec {
  id: string
  name: string | { zh?: string; en?: string }
  /** 图标库里的名字(宿主精选表;不认识 → 方块)。写了 `iconFile` 也照写:老宿主、图读不到时退到它。 */
  icon?: string
  /** 自绘图标:Space 目录里的一枚图片(裸文件名,`.png` / `.svg`)。插件 Space 自己目录里没有就取插件包根的
   *  同名文件,所以 `"iconFile": "icon.png"` = 直接用插件图标。PNG 原色显示(方形 64~512px、≤256KB);
   *  SVG 只取轮廓、颜色跟随主题(≤64KB)。宿主读图,本解析器只保留字段;老宿主不认这个键。 */
  iconFile?: string
  /** Opt a bundled plugin Space into one-time desktop shortcut creation. */
  autoDesktopShortcut?: boolean
  /** 配方版本(插件/市场包升级时递增)。宿主据此判断「这份配方换过了」→ 丢弃该 Space 的
   *  已保存布局,让新配方真正落地;否则 setActiveSpace 恒走 applyNamed(保存布局优先),
   *  改了 layout 的新版对**用过该 Space 的用户永远不生效**。 */
  version?: string
  minAppVersion?: string
  /** Explicit compact surface; distinct view type, with a full-panel destination. */
  mini?: { view: SpacePanelSpec; mainView: SpacePanelSpec; name?: string | { zh?: string; en?: string }; height?: number }
  /** `bottom` (optional) docks views into the native bottom panel and opens it, e.g. a video editor's timeline.
   *  Older hosts ignore it, so a main view that relies on it should feature-detect `ctx.viewLocations`.
   *  `bottomSpan` (optional) = which columns the bottom panel spans (SpaceDefinition.bottomSpan; default 'right'). */
  layout: { main: SpacePanelSpec[]; left: SpacePanelSpec[]; right: SpacePanelSpec[]; bottom?: SpacePanelSpec[]; bottomSpan?: (typeof BOTTOM_SPANS)[number] }
  requires?: { views?: string[]; plugin?: string | null }
  /** `after`: a Space id. A newly added icon sits right after that Space; a position the user already chose stays. */
  ribbon?: { after: string }
  /** `listFirst`: on a phone the left panel is the first level and picking an item opens the main view. Only for a
   *  left panel that really is such a list; by default the main view is the first level and the left panel a drawer. */
  mobile?: { listFirst: boolean }
}

export interface ParseOpts {
  isViewRegistered(type: string): boolean
  /** 当前应用版本;null = 未知(跳过 minAppVersion 检查)。 */
  appVersion: string | null
  reservedIds: readonly string[]
}

/** 失败分支:`error` 是给开发者看的中文日志串(控制台用,**不直接上界面**)。两种最常见、用户自己改不了配方的原因
 *  另给机器可读的 `code`,宿主据此在插件卡片上说清「这个 Space 为什么没出现」(其余一律当配方写坏了)。 */
export type ParseResult =
  | { ok: true; spec: SpaceSpec }
  | {
    ok: false; error: string
    code?: 'missing-views' | 'min-app-version'
    /** 两种带 code 的失败都发生在 id / name 校验之后,带出来给界面当称呼。 */
    id?: string; name?: SpaceSpec['name']
    /** missing-views:没注册的视图类型。 */
    views?: string[]
    /** min-app-version:配方要求的最低应用版本。 */
    need?: string
  }

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/

/** 版本比较,口径同 docs/reference/release-versions.md(contracts/releaseVersion.mjs)但宽松:数值逐段(缺段=0,非数字段按 0,
 *  前导 v 忽略);同号时预发布排在正式版之前,预发布段按 semver 比;+build.N 是修订号、最后比,其余元数据忽略:
 *  2.13.8-beta.1 < 2.13.8-beta.2 < 2.13.8 < 2.13.8+build.1。a<b → -1, a==b → 0, a>b → 1。desktop/shared/amadeus/ipc.ts 有一份拷贝,两处同改。 */
export function cmpVersion(a: string, b: string): number {
  // 数字段按字符串比长度再比字典序:合法 semver 的数字段可以超出 Number 精度
  const numCmp = (x: string, y: string) => {
    const [u, w] = [x.replace(/^0+(?=\d)/, ''), y.replace(/^0+(?=\d)/, '')]
    return u === w ? 0 : u.length !== w.length ? (u.length < w.length ? -1 : 1) : u < w ? -1 : 1
  }
  const parse = (v: string) => {
    const [main, meta = ''] = String(v).trim().replace(/^v/i, '').split(/\+(.*)/s)
    const [core, pre] = main.split(/-(.*)/s)
    // 元数据里只有 +build.N 有序(安装包修订号),其余不参与比较
    const rev = /^build\.(\d+)$/.exec(meta)?.[1] ?? '0'
    return { core: core.split('.').map((x) => parseInt(x, 10) || 0), pre: pre ? pre.split('.') : [], rev }
  }
  const pa = parse(a)
  const pb = parse(b)
  for (let i = 0; i < Math.max(pa.core.length, pb.core.length); i++) {
    const d = (pa.core[i] || 0) - (pb.core[i] || 0)
    if (d) return d < 0 ? -1 : 1
  }
  // 同号:带预发布的排在正式版之前(旧版只认数字段,把 2.13.8-beta.1 当成 2.13.8.1、排到 2.13.8 之上)
  if (!pa.pre.length !== !pb.pre.length) return pa.pre.length ? -1 : 1
  for (let i = 0; i < Math.max(pa.pre.length, pb.pre.length); i++) {
    const x = pa.pre[i]
    const y = pb.pre[i]
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1 // 前缀相同,段少的在前
    const nx = /^\d+$/.test(x)
    const ny = /^\d+$/.test(y)
    if (nx && ny) { if (numCmp(x, y)) return numCmp(x, y); continue }
    if (nx !== ny) return nx ? -1 : 1 // 纯数字段排在字母段之前
    if (x !== y) return x < y ? -1 : 1
  }
  return numCmp(pa.rev, pb.rev) // 2.13.7 < 2.13.7+build.1 < 2.13.7+build.10
}

function panelList(v: unknown, field: string): SpacePanelSpec[] | string {
  if (v === undefined) return []
  if (!Array.isArray(v)) return `layout.${field} 必须是数组`
  const out: SpacePanelSpec[] = []
  for (const it of v) {
    if (!it || typeof it !== 'object' || typeof (it as { type?: unknown }).type !== 'string' || !(it as { type: string }).type) {
      return `layout.${field} 的条目必须是 { type: string }`
    }
    const params = (it as { params?: unknown }).params
    if (params !== undefined && (typeof params !== 'object' || params === null || Array.isArray(params))) {
      return `layout.${field} 的 params 必须是对象`
    }
    const split = (it as { split?: unknown }).split
    const splitFrom = (it as { splitFrom?: unknown }).splitFrom
    if (split !== undefined && split !== 'right' && split !== 'down') {
      return `layout.${field} 的 split 必须是 right 或 down`
    }
    if (splitFrom !== undefined && (field !== 'main' || !split || !Number.isInteger(splitFrom) || (splitFrom as number) < 0 || (splitFrom as number) >= out.length)) {
      return `layout.${field} 的 splitFrom 必须指向此前的 main 条目(从 0 开始),且同时声明 split`
    }
    const pinned = (it as { pinned?: unknown }).pinned
    if (pinned !== undefined && (typeof pinned !== 'boolean' || (pinned && field === 'bottom'))) {
      return `layout.${field} 的 pinned 必须是布尔值,且底部面板不支持固定`
    }
    const mainPage = (it as { mainPage?: unknown }).mainPage
    if (mainPage !== undefined && (typeof mainPage !== 'boolean' || (mainPage && (field !== 'main' || out.some((p) => p.mainPage))))) {
      return `layout.${field} 的 mainPage 必须是布尔值,只能写在 main 里,且至多一条`
    }
    const raw = (it as { type: string }).type
    out.push({
      // 右栏的对话是侧栏身份 chat-panel(2026-10-20):老配方把主区对话 `chat` 写进了右栏 —— 右栏主视图规则不让主区实体进右栏,
      // 不改写的话它会被收走。chat-panel 同样跟随当前会话,只是侧栏版式(也不再和主区那个 chat 单例抢同一份)。
      type: field === 'right' && raw === 'chat' ? 'chat-panel' : raw,
      ...(params ? { params: params as Record<string, unknown> } : {}),
      ...(split ? { split } : {}),
      ...(splitFrom !== undefined ? { splitFrom: splitFrom as number } : {}),
      ...(pinned ? { pinned: true } : {}),
      ...(mainPage ? { mainPage: true } : {}),
    })
  }
  return out
}

/** Turn the declarative main list into the exact host operations used by userSpaces.tsx.
 *  Keeping this pure makes the backwards-compatibility rule executable in tests: old recipes remain tabs,
 *  while `split` opts a subsequent item into a native Dockview group. */
export function planMainPanels(list: SpacePanelSpec[]): MainPanelOpenStep[] {
  return list.map((panel, index) => index === 0
    ? { panel, mode: 'first' }
    : panel.split
      ? { panel, mode: 'split', direction: panel.split, from: panel.splitFrom ?? index - 1 }
      : { panel, mode: 'tab' })
}

export function parseSpaceJson(raw: string, opts: ParseOpts): ParseResult {
  let data: unknown
  try { data = JSON.parse(raw) } catch { return { ok: false, error: 'space.json 不是合法 JSON' } }
  if (!data || typeof data !== 'object') return { ok: false, error: 'space.json 必须是对象' }
  const d = data as Record<string, unknown>

  const id = d.id
  if (typeof id !== 'string' || !SLUG_RE.test(id)) return { ok: false, error: 'id 必须是 kebab-case(a-z0-9-)' }
  if (opts.reservedIds.includes(id)) return { ok: false, error: `id "${id}" 是内置 Space 保留名` }

  const name = d.name
  const nameOk = (typeof name === 'string' && name.trim()) ||
    (!!name && typeof name === 'object' && !Array.isArray(name) &&
      (typeof (name as { zh?: unknown }).zh === 'string' || typeof (name as { en?: unknown }).en === 'string'))
  if (!nameOk) return { ok: false, error: 'name 必须是非空字符串或 {zh?,en?}' }

  if (d.icon !== undefined && typeof d.icon !== 'string') return { ok: false, error: 'icon 必须是字符串' }
  if (d.minAppVersion !== undefined && typeof d.minAppVersion !== 'string') return { ok: false, error: 'minAppVersion 必须是字符串' }
  if (typeof d.minAppVersion === 'string' && opts.appVersion && cmpVersion(opts.appVersion, d.minAppVersion) < 0) {
    return { ok: false, error: `需要应用版本 ≥ ${d.minAppVersion}(当前 ${opts.appVersion})`, code: 'min-app-version', id, name: name as SpaceSpec['name'], need: d.minAppVersion }
  }

  if (!d.layout || typeof d.layout !== 'object') return { ok: false, error: '缺少 layout' }
  const lay = d.layout as Record<string, unknown>
  const main = panelList(lay.main, 'main')
  const left = panelList(lay.left, 'left')
  const right = panelList(lay.right, 'right')
  const bottom = panelList(lay.bottom, 'bottom')
  for (const r of [main, left, right, bottom]) if (typeof r === 'string') return { ok: false, error: r }
  if (!(main as SpacePanelSpec[]).length) return { ok: false, error: 'layout.main 至少要有一个视图' }
  if ((main as SpacePanelSpec[])[0].split) return { ok: false, error: 'layout.main 第一项不能声明 split' }
  if ([left, right, bottom].some((side) => (side as SpacePanelSpec[]).some((p) => p.split))) {
    return { ok: false, error: 'split 只适用于 layout.main' }
  }
  if (lay.bottomSpan !== undefined && !BOTTOM_SPANS.includes(lay.bottomSpan as never)) {
    return { ok: false, error: `layout.bottomSpan 必须是 ${BOTTOM_SPANS.join(' / ')} 之一` }
  }

  let mini: SpaceSpec['mini']
  if (d.mini !== undefined) {
    if (!d.mini || typeof d.mini !== 'object' || Array.isArray(d.mini)) return { ok: false, error: 'mini 必须是 {view, mainView} 对象' }
    const m = d.mini as Record<string, unknown>
    const view = panelList([m.view], 'mini.view')
    const mainView = panelList([m.mainView], 'mini.mainView')
    if (typeof view === 'string') return { ok: false, error: view }
    if (typeof mainView === 'string') return { ok: false, error: mainView }
    if (view[0].type === mainView[0].type) return { ok: false, error: 'mini.view 必须单独适配，不能复用 mainView 的视图类型' }
    if (m.name !== undefined && !(typeof m.name === 'string' && m.name.trim())
      && !(m.name && typeof m.name === 'object' && !Array.isArray(m.name)
        && Object.values(m.name).some((v) => typeof v === 'string' && v.trim()))) return { ok: false, error: 'mini.name 必须是名称或双语对象' }
    if (m.height !== undefined && !(typeof m.height === 'number' && m.height >= 160 && m.height <= 900)) return { ok: false, error: 'mini.height 必须是 160 到 900 之间的数字' }
    mini = { view: view[0], mainView: mainView[0], name: m.name as SpaceSpec['name'] | undefined, ...(m.height !== undefined ? { height: m.height } : {}) }
    // Optional adapter availability is checked dynamically; older/mobile hosts can still load the full Space.
  }

  let ribbon: SpaceSpec['ribbon']
  if (d.ribbon !== undefined) {
    const after = (d.ribbon as { after?: unknown } | null)?.after
    if (typeof after !== 'string' || !SLUG_RE.test(after)) return { ok: false, error: 'ribbon.after 必须是 Space id' }
    ribbon = { after }
  }
  let mobile: SpaceSpec['mobile']
  if (d.mobile !== undefined) {
    const listFirst = (d.mobile as { listFirst?: unknown } | null)?.listFirst
    if (typeof listFirst !== 'boolean') return { ok: false, error: 'mobile.listFirst 必须是布尔值' }
    mobile = { listFirst }
  }

  const req = d.requires as { views?: unknown } | undefined
  const reqViews = Array.isArray(req?.views) ? (req!.views as unknown[]).filter((v): v is string => typeof v === 'string') : []
  const allTypes = [main, left, right, bottom].flatMap((side) => side as SpacePanelSpec[]).map((p) => p.type).concat(reqViews)
  const missing = [...new Set(allTypes.filter((t) => !opts.isViewRegistered(t)))]
  if (missing.length) return { ok: false, error: `引用了未注册的视图: ${missing.join(', ')}(可能需要升级应用或安装对应 Space App)`, code: 'missing-views', id, name: name as SpaceSpec['name'], views: missing }

  return {
    ok: true,
    spec: {
      id,
      name: name as SpaceSpec['name'],
      icon: typeof d.icon === 'string' ? d.icon : undefined,
      iconFile: typeof d.iconFile === 'string' ? d.iconFile : undefined,
      ...(d.autoDesktopShortcut === true ? { autoDesktopShortcut: true } : {}),
      version: typeof d.version === 'string' ? d.version : undefined,
      mini,
      minAppVersion: typeof d.minAppVersion === 'string' ? d.minAppVersion : undefined,
      layout: {
        main: main as SpacePanelSpec[], left: left as SpacePanelSpec[], right: right as SpacePanelSpec[],
        ...((bottom as SpacePanelSpec[]).length ? { bottom: bottom as SpacePanelSpec[] } : {}),
        ...(lay.bottomSpan ? { bottomSpan: lay.bottomSpan as (typeof BOTTOM_SPANS)[number] } : {}),
      },
      requires: reqViews.length ? { views: reqViews } : undefined,
      ...(ribbon ? { ribbon } : {}),
      ...(mobile ? { mobile } : {}),
    },
  }
}

/** 名称 → kebab id(中文等非 ASCII 全部折叠;空 → 'space')。 */
export function slugifyId(name: string): string {
  const s = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48)
  return SLUG_RE.test(s) ? s : 'space'
}

/** base 已被占用则追加 -2/-3…(占用集合含内置与已注册用户 Space)。 */
export function uniqueId(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base
  for (let i = 2; ; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`
}

/** 一个 panel 的 `__loc` 该进配方的哪个桶;`null` = 不进配方。
 *
 * 单独成纯函数是因为它原本是一句**会骗过类型检查的断言**:`params.__loc as 'main'|'left'|'right'`。
 * 引擎加了第四个 loc `'bottom'` 之后,断言仍然编译通过,但 `layout['bottom']` 是 undefined —— 调用方的
 * `layout[loc].push(...)` 当场抛(开着底部面板点「另存为 Space」必崩)。断言不会报错,实判才会。
 *
 * 「另存为 Space」的底部**仍不进配方**:底部常放这次会话的工具(终端之类),存进去下次就是一个死终端。
 * 配方格式本身 2026-10-02 起有可选的 `layout.bottom`(由手写 / 插件的 space.json 声明,如视频时间线),
 * 缺省 = 旧行为,已存的 space.json 无需迁移。
 */
export function recipeBucketOf(rawLoc: unknown): 'main' | 'left' | 'right' | null {
  if (rawLoc === 'bottom') return null
  return rawLoc === 'left' || rawLoc === 'right' ? rawLoc : 'main'
}
