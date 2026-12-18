/**
 * Space 这类对象的宿主那半(LCL 对象层,正典:仓根 docs/ToBeImproved/LCL对象动作统一方案_2026-11-07)。
 *
 * 一处定义:它是谁(id 校验、名字图标)、点一下去哪(窗口锁写在这里一次)、能对它做什么(打开 / 在新窗口中打开 /
 * 添加到桌面 / 删除)。Ribbon、主位槽、收纳面板、主页、新标签页、手机底栏右键出的都是这一份;
 * 各界面只另给「本处」那几项(移出收纳夹、主位放哪个 Space…)。
 *
 * 打开 Space 的入口(收纳面板、主页、插件 ctx.app.openSpace / ctx.spaces.open、Agent 命令、小组件、forsion:// 深链)
 * 一律走 `openObject({ type: 'space', id })` → 这里的 `open`,于是都认「Space 窗口只开自己」。
 */
import { AppWindow, ArrowUpRight, MonitorDown, Pin, PinOff, Trash2 } from 'lucide-react'
import {
  getDetachApi, isRibbonEditable, label, useRibbonStore, type ObjectContext, openObject, pinSpaceToHome, spaceOpensElsewhere, registerObjectAction, registerObjectType, setActiveSpace, switchSpace, useSpaceStore, WINDOW_SPACE_ID,
  OBJECT_REASON, type ActionResult, type ObjectRef, type OpenMode,
} from '@lcl/engine'
import { SPACE_ID_RE } from '../../../shared/spaceAppearance'
import { deleteUserSpace, isUserSpace } from '../userSpaces'
import { homeSlotRequest, resolveSpaceLanding } from '../spaceLanding'
import { openLandingPage } from '../views/tanguPageNav'
import { registerMessages, translate } from '../i18n'

registerMessages({
  'objects.space.label': { zh: 'Space', en: 'Space' },
  'objects.space.open': { zh: '打开', en: 'Open' },
  'objects.space.openInNewWindow': { zh: '在新窗口中打开', en: 'Open in new window' },
  'objects.space.addToDesktop': { zh: '添加到桌面', en: 'Add to desktop' },
  'objects.space.pinTop': { zh: '置顶', en: 'Pin to top' },
  'objects.space.unpinTop': { zh: '取消置顶', en: 'Unpin' },
  'objects.space.addToHome': { zh: '添加到主屏幕', en: 'Add to Home screen' },
  'objects.space.delete': { zh: '删除 Space…', en: 'Delete Space…' },
  'objects.space.deleteOk': { zh: '删除', en: 'Delete' },
  'objects.space.gone': { zh: '这个 Space 已经不在了', en: 'This Space no longer exists' },
  'objects.space.changed': { zh: '这个 Space 刚刚变过，请重新打开菜单再试', en: 'This Space just changed. Open the menu again and retry.' },
})

export const SPACE = 'space'
export const spaceRef = (id: string): ObjectRef => ({ type: SPACE, id })
export const isSpaceId = (id: string): boolean => SPACE_ID_RE.test(id)

const spaceDef = (id: string) => useSpaceStore.getState().spaces.find((s) => s.id === id)

/** 这个 Space 点一下会开到它自己的窗口去(判据在引擎 detachSeam,深链等不引本模块的入口也用它)。主页据此决定要不要先放离场动效。 */
export { spaceOpensElsewhere }

/** 点一下 = 进这个 Space;Space 窗口锁在自己的 Space 上切不走,改成把它开到它自己的窗口(原 launchSpace 的口径)。
 *  `animate`:人在菜单里点的「打开」走带推移动效的 switchSpace;程序入口(openObject:插件、Agent、深链、主页磁贴)
 *  保持同步的 setActiveSpace —— 切完要接着在新 Space 里开东西(见 spaceTransition.ts 顶注)。 */
export function openSpace(requested: string, how: OpenMode, animate = false): void {
  const { id, page } = resolveSpaceLanding(requested)
  const api = getDetachApi()
  if (how === 'newWindow' || spaceOpensElsewhere(id)) {
    if (!api?.openSpace) throw new Error(OBJECT_REASON.unavailable)
    api.openSpace(requested)
    return
  }
  if (WINDOW_SPACE_ID && WINDOW_SPACE_ID !== id) throw new Error(OBJECT_REASON.unavailable) // 锁着又开不了窗:不悄悄切走
  if (animate) switchSpace(id, page ? () => openLandingPage(page) : undefined)
  else if (page) openLandingPage(page)
  else setActiveSpace(id)
}

/** 进一个 Space(调用方不关心结果时用)。 */
export function launchSpace(id: string): void { void openObject(spaceRef(id)) }

let installed = false
export function installSpaceObject(): void {
  if (installed) return
  installed = true

  registerObjectType({
    type: SPACE,
    label: () => translate('objects.space.label'),
    isValidId: isSpaceId,
    info: (ref) => {
      const def = spaceDef(ref.id)
      return def ? { title: label(def.name), icon: def.icon } : undefined
    },
    subscribe: (cb) => useSpaceStore.subscribe((s, p) => { if (s.spaces !== p.spaces) cb() }),
    openModes: ['here', 'newWindow'],
    open: (ref, how) => openSpace(ref.id, how),
    // 定义对象本身当版本:同 id 重新注册(配方更新、删了又建一个同名的)就不是弹菜单时那个了
    // 旧 id 落到 Tangu 的对应页:按落点判这个对象还在不在
    snapshot: (ref) => spaceDef(resolveSpaceLanding(ref.id).id),
    verify: (ref, snap) => {
      const def = spaceDef(resolveSpaceLanding(ref.id).id)
      if (!def) return translate('objects.space.gone')
      return snap !== undefined && snap !== def ? translate('objects.space.changed') : null
    },
    uri: (ref) => `forsion://space/${encodeURIComponent(ref.id)}`,
  })

  registerObjectAction({
    id: 'space.open',
    types: [SPACE],
    group: 'open',
    order: 0,
    icon: ArrowUpRight,
    title: () => translate('objects.space.open'),
    // 只在「就地切过去」有意义时列:当前就在它里面不列;Space 窗口里点它会开新窗口,和下一项重复,也不列
    when: ([r]) => !WINDOW_SPACE_ID && r.id !== useSpaceStore.getState().activeSpaceId,
    run: ([r], { place }) => openSpace(place.kind === 'home-slot' ? homeSlotRequest(r.id) : r.id, 'here', true),
  })

  registerObjectAction({
    id: 'space.openInNewWindow',
    types: [SPACE],
    group: 'open',
    order: 1,
    icon: AppWindow,
    title: () => translate('objects.space.openInNewWindow'),
    when: (_refs, cx) => cx.caps.openWindow,
    run: ([r], { place }) => openSpace(place.kind === 'home-slot' ? homeSlotRequest(r.id) : r.id, 'newWindow'),
  })

  // Ribbon 置顶(12-18 方案 C):只在 Ribbon 上右键出现(条上、「+N」浮层、最近使用;place.kind === 'ribbon')。
  // 不出现:主位槽('home-slot',那个 Space 不在上区)、收纳夹里(place.container:夹里的成员不置顶,先移出)、
  // 只读条(委托管理员)、此刻在主位槽的那个 Space 从最近使用里右键(置顶了也看不见)。
  const pinnable = ([r]: ObjectRef[], cx: ObjectContext): boolean => {
    if (cx.place.kind !== 'ribbon' || cx.place.container || !isRibbonEditable()) return false
    const st = useRibbonStore.getState()
    if (st.pinReadFailed) return false // 置顶键读失败:改不了,不给项
    const key = `space:${r.id}`
    if (st.folders.some((f) => f.items.includes(key))) return false // 收纳夹成员(从「最近」右键时 place 没带夹 id)
    const it = st.items.find((i) => i.id === key)
    return !!it && (it.side ?? 'top') === 'top'
  }
  const pinnedNow = (id: string): boolean => useRibbonStore.getState().pinnedTop.includes(`space:${id}`)
  registerObjectAction({
    id: 'space.pinTop',
    types: [SPACE],
    group: 'organize',
    order: 0,
    icon: Pin,
    title: () => translate('objects.space.pinTop'),
    when: (refs, cx) => pinnable(refs, cx) && !pinnedNow(refs[0].id),
    run: ([r]) => useRibbonStore.getState().pinTop(`space:${r.id}`),
  })
  registerObjectAction({
    id: 'space.unpinTop',
    types: [SPACE],
    group: 'organize',
    order: 0,
    icon: PinOff,
    title: () => translate('objects.space.unpinTop'),
    when: (refs, cx) => pinnable(refs, cx) && pinnedNow(refs[0].id),
    run: ([r]) => useRibbonStore.getState().unpinTop(`space:${r.id}`),
  })

  // 同一件事两种执行:电脑上放桌面快捷方式,手机上钉到主屏(原来是两个接缝、两处菜单)
  registerObjectAction({
    id: 'space.addToDesktop',
    types: [SPACE],
    group: 'share',
    icon: MonitorDown,
    title: (_refs, cx) => translate(cx.caps.desktopShortcut ? 'objects.space.addToDesktop' : 'objects.space.addToHome'),
    when: (_refs, cx) => cx.caps.desktopShortcut || cx.caps.pinHome,
    run: ([r], cx) => {
      const add = getDetachApi()?.addSpaceToDesktop
      if (cx.caps.desktopShortcut && add) { add(r.id); return }
      const def = spaceDef(r.id)
      if (!def || !pinSpaceToHome(r.id, label(def.name))) throw new Error(OBJECT_REASON.unavailable)
    },
  })

  registerObjectAction({
    id: 'space.delete',
    types: [SPACE],
    group: 'danger',
    icon: Trash2,
    title: () => translate('objects.space.delete'),
    // 只有用户自己建的 Space 能删;插件带来的 Space 跟着插件走
    when: ([r]) => isUserSpace(r.id),
    confirm: ([r]) => ({
      title: translate('spaces.deleteConfirm', { name: label(spaceDef(r.id)?.name ?? r.id) }),
      confirm: translate('objects.space.deleteOk'),
      danger: true,
    }),
    // deleteUserSpace 失败时自己 toast 过了(ipcErrorText),这里不再报一次
    run: async ([r]): Promise<ActionResult[]> => [(await deleteUserSpace(r.id)) ? { ref: r, ok: true } : { ref: r, ok: false, reason: OBJECT_REASON.reported }],
  })
}
