/**
 * forsion:// deep link 渲染层落地(P1):意图 → 现有门面(openNote/openSession/openView/setActiveSpace),
 * **不新建打开路径**。仅主窗(deep link 一律定向主窗,mini/detached 不是目标)。
 * 安全(方案 §4.3):只导航不执行;view 白名单 default-deny——注册表在场 = 已启用(插件禁用即反注册),
 * browser/terminal 明确拒(任意网页可唤起 = 现成钓鱼面);aux 类无独立打开意义,拒。
 */
import { FLOAT_ONLY_VIEWS } from './views/agentProfileNav'
import { getView, useWorkspace, openObject, spaceOpensElsewhere, useSpaceStore } from '@lcl/engine'
import type { ViewDefinition } from '@lcl/engine'
import { useApp } from './stores/appStore'
import { usePageStore } from '@amadeus/store/pageStore'
import { openNote } from './amadeusNav'
import { openSessionHome, openNewChat } from './sessionNav'
import { parseDeepLink, isSafeVaultPath, isSafeId, type DeepLinkIntent } from './deepLinkPlan'
import { fileMatchViewType } from './viewFileMatch'
import { windowKind } from './windowKind'
import { registerMessages, translate } from './i18n'
import { resolveSpaceLanding } from './spaceLanding'
import { findHomeCard } from './homeCardFind'

registerMessages({
  'deeplink.unrecognized': { zh: '无法识别的 Forsion 链接', en: 'Unrecognized Forsion link' },
  'deeplink.unavailable': { zh: '链接目标不可用（视图未启用或参数非法）', en: 'Link target unavailable (view disabled or bad params)' },
  'deeplink.noteDenied': { zh: '打不开这一页：它可能已移动，或没有共享给你', en: 'Could not open this page. It may have moved or may not be shared with you.' },
})

const VIEW_DENY = new Set(['browser', 'terminal'])

/** view 专属的 deep link 落地方式(缺省 = 主区 openView)。注册方只拿到**已过形态闸**的 params,
 *  且自己负责只取认识的键 —— deep link 是任意网页可达的输入,多余参数一律不往下传。
 *  先例:造物的 `product` 视图用它改成开独立窗口(builtins/artificial)。 */
type DeepLinkOpener = (params: Record<string, string>) => boolean | Promise<boolean>
const openers = new Map<string, DeepLinkOpener>()
export function registerDeepLinkOpener(viewType: string, open: DeepLinkOpener): () => void {
  openers.set(viewType, open)
  return () => { if (openers.get(viewType) === open) openers.delete(viewType) }
}

/**
 * 通用径 `open?view=…` 的身份参数安全闸(§4.3)。
 *
 * ⚠️「view 已注册」远不够格当放行凭据(Codex 评审实证两条):
 *  · `wsfile` 的身份参数是**主机绝对路径**(hostTargetFor → readHostFile 直读任意本机文件),
 *    它没有 fileMatch —— 若只在「有 fileMatch 时」才校验,等于给任意网页开了读盘口子;
 *  · 文件类 view 收到不归自己的后缀会**毁档**:`.excalidraw.md` 掉进笔记编辑器,compiler
 *    会把插件载荷改写成块。amadeusNav 的门面有这道防线,openView 直路没有。
 *
 * 故 entity 一律按 idParam 逐一判形:文件类要求「安全 vault 相对路径 **且后缀归属本 view**」,
 * 非文件类只收 id 形态(带斜杠的绝对路径在这里出局)。page/collection 不消费身份参数,放行。
 */
export function entityParamsSafe(def: ViewDefinition, params: Record<string, string>): boolean {
  if (def.kind !== 'entity' || !def.idParam) return true
  const v = params[def.idParam]
  if (v === undefined) return true // 不带身份 = 开一个空壳视图,无害
  if (typeof v !== 'string' || !v) return false
  if (def.fileMatch) return isSafeVaultPath(v) && fileMatchViewType(v) === def.type
  return isSafeId(v, 256)
}

/** 冷启动 drain 到的 URL 会先于 Dockview 就绪到达 → 等 api 上线再落地(封顶 8s,超时按当前状态硬试)。 */
export function whenWorkspaceReady(timeoutMs = 8000): Promise<void> {
  if (useWorkspace.getState().api) return Promise.resolve()
  return new Promise((resolve) => {
    const off = useWorkspace.subscribe((s) => {
      if (s.api) { clearTimeout(t); off(); resolve() }
    })
    const t = setTimeout(() => { off(); resolve() }, timeoutMs)
  })
}

/** 走对象层的打开(认 Space 窗口锁)。'here' = 本窗口已经换到它(同步换好);'elsewhere' = 本窗口锁在别的 Space 上,
 *  开到了它自己的窗口;null = 不认识 / 没打开。同 id no-op。 */
function switchSpace(id: string): 'here' | 'elsewhere' | null {
  const st = useSpaceStore.getState()
  // 已并进 Tangu 的旧 id(agents / automation / artificial):按落到的 Space 判在不在,原 id 照传给对象层去选页
  const owner = resolveSpaceLanding(id).id
  if (!st.spaces.some((s) => s.id === owner)) return null
  const elsewhere = spaceOpensElsewhere(owner)
  void openObject({ type: 'space', id }, 'here', { kind: 'deeplink' })
  if (elsewhere) return 'elsewhere'
  return useSpaceStore.getState().activeSpaceId === owner ? 'here' : null
}

/** 主页上把该小组件滚进视野并闪一下(复用编辑器的 amx-block-flash,不另配色)。主页布局是切 Space 后才挂上的 →
 *  逐帧找最多约 4 秒(仪表盘主页要先读文件);插件画的主页把卡收成图标条的,点开那张卡的浮层再闪。主页是仪表盘时按卡外壳的
 *  data-dash-home-id 找(homeCardFind.ts)。找不到(已删 / 没摆上主页)就停在主页,不报错。 */
function focusHomeWidget(id: string): void {
  const deadline = Date.now() + 4000
  const tick = (): void => {
    const hit = findHomeCard(document, id)
    if (!hit) { if (Date.now() < deadline) requestAnimationFrame(tick); return }
    const el = hit.el
    if (hit.strip && el.getAttribute('aria-expanded') !== 'true') el.click()
    el.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    el.classList.add('amx-block-flash')
    setTimeout(() => el.classList.remove('amx-block-flash'), 1300)
  }
  requestAnimationFrame(tick)
}

export async function resolveDeepLink(intent: DeepLinkIntent, expectedVaultRoot?: string): Promise<boolean> {
  switch (intent.kind) {
    case 'note': {
      // ⚠️ 必须先确认笔记**真的存在**:pageStore.loadPage 是「存在则解析、不存在则新建」语义,
      // 直接开等于让任意网页用一批唯一文件名往用户库里造文件 —— 违反「只导航不执行」(Codex 评审)。
      // 用现成的结构清单判,不做额外 IO;冷启动清单还空 → 刷一次再判。
      const opening = usePageStore.getState().onlineVaultOpening
      if (opening) {
        await opening
        if (!usePageStore.getState().vaultRoot) return false
      }
      const norm = (s: string): string => s.replace(/\\/g, '/')
      const want = norm(intent.ref!)
      const known = (): boolean => {
        const ps = usePageStore.getState()
        return [...ps.pages, ...ps.files].some((f) => norm(f) === want)
      }
      const isExpectedVault = (): boolean => expectedVaultRoot === undefined || usePageStore.getState().vaultRoot === expectedVaultRoot
      if (!isExpectedVault()) return false
      if (!known()) {
        await usePageStore.getState().refreshStructure().catch(() => {})
        if (!isExpectedVault() || !known()) return false
      }
      await openNote(intent.ref!) // openNote 自带后缀分派(白板/仪表盘/插件文件类型各回各家)
      return true
    }
    case 'session':
      // ponytail: 不预查会话存在性——冷启动时列表可能还没拉到,误拒比开出「加载失败」的会话更糟。
      openSessionHome(intent.ref!)
      return true
    case 'space':
      return switchSpace(intent.ref!) !== null
    case 'agent': {
      const app = useApp.getState()
      // 列表已加载且查无此 agent → 拒;列表未加载(冷启动竞态)放行,引擎侧有 defaultAgent 兜底。
      if (app.agentDefs.length && !app.agentDefs.some((a) => a.slug === intent.ref)) return false
      // ⚠️ 顺序:openNewChat 内部会清空 newChatCfg(sessionNav.ts:82)——先开再选,
      // 与 UI 实际次序一致(开新聊天 → 输入框里选 agent),选择才存活。
      openNewChat()
      useApp.getState().selectNewChatAgent(intent.ref!) // UI 同款 setter(带 model/thinkingLevel 联动)
      return true
    }
    case 'widget': {
      // 系统桌面小组件(macOS WidgetKit)的点按:回主页;带 id 再把那张小组件找出来。主页不在 / 打不开 → 拒
      const where = switchSpace('home')
      if (where === null) return false
      // 系统桌面的「今日待办」(builtin:tasks)落到主页日历的待办卡
      if (where === 'here' && intent.ref) {
        const opening = usePageStore.getState().onlineVaultOpening
        if (opening) await opening
        focusHomeWidget(intent.ref === 'builtin:tasks' ? 'plugin:forsion-calendar/todo' : intent.ref)
      }
      return true
    }
    case 'view': {
      const type = intent.view!
      if (VIEW_DENY.has(type) || FLOAT_ONLY_VIEWS.has(type)) return false
      const def = getView(type)
      if (!def || def.kind === 'aux') return false
      if (!entityParamsSafe(def, intent.params)) return false
      // 专属落地先于 space 切换:它不落在主区(造物开的是独立窗口),带 `&space=` 的链接不该顺手把用户的
      // 主窗拽去别的 Space —— deep link 是任意网页可达的输入,这种「附带位移」白给骚扰面。
      const custom = openers.get(type)
      if (custom) return custom(intent.params)
      // 后面的 view 开在本窗口:目标 Space 要么本窗口换过去,要么不开(锁在别的 Space 上的窗口不替别的窗口开 view)
      if (intent.space && (spaceOpensElsewhere(intent.space) || switchSpace(intent.space) !== 'here')) return false
      const go = (): void => { useWorkspace.getState().openView(type, intent.params, 'main') }
      // setActiveSpace 同步换整个布局(applyNamed/resetLayout);同 tick 开 view 会跟布局应用赛跑 → 推一帧。
      if (intent.space) requestAnimationFrame(go)
      else go()
      return true
    }
  }
}

/** 装载(bootstrapEngine 调,只认主窗):页内 forsion:// 点击三端都接;系统热推 + 冷启动积压只有桌面有。 */
export function installDeepLinks(): void {
  if (windowKind() !== 'main') return
  const w = window as unknown as {
    tangu?: { onDeepLink?: (cb: (u: string) => void) => () => void; drainDeepLinks?: () => Promise<string[]> }
  }
  // 应用内点到的 `forsion://` 链接(收件箱信、使用指南、笔记正文):就地走同一条 resolver,不绕系统 ——
  // 系统 handler 只有打包版注册,dev / 网页 / 手机上点了没反应;绕一圈系统也会把窗口抢到前台再回来。
  document.addEventListener('click', (e) => {
    const a = (e.target as Element | null)?.closest?.('a[href^="forsion:"]')
    if (!a || e.button !== 0) return
    // 正在编辑的正文里,单击是放光标:⌘/Ctrl+点击才跳(与编辑器里别的链接同一习惯)
    if (a.closest('[contenteditable="true"]') && !(e.metaKey || e.ctrlKey)) return
    e.preventDefault()
    handle(a.getAttribute('href') || '', false) // 点得到链接 = 界面早就起来了,不等 Dockview(手机单列壳的 api 恒 null,等就是白等 8s)
  }, true)
  if (!w.tangu?.onDeepLink || !w.tangu?.drainDeepLinks) return // web/mobile 有各自通道(https /open、tangu://)
  w.tangu.onDeepLink((u) => handle(u))
  void w.tangu.drainDeepLinks().then((urls) => { for (const u of urls) handle(u) })
}

function handle(url: string, coldStart = true): void {
  void (async () => {
    const toast = useApp.getState().toast
    const intent = parseDeepLink(url)
    if (!intent) { toast(translate('deeplink.unrecognized')); return }
    if (coldStart) await whenWorkspaceReady()
    const ok = await resolveDeepLink(intent).catch(() => false)
    if (!ok) toast(translate('deeplink.unavailable'))
  })()
}
