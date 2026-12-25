import { moveMenuFocus, useMenuSession } from '@lcl/engine/menuController'
/**
 * 账号面板上半的「Unit」段:
 *   这台电脑 → 我的设备(在线在前、离线折成「离线 N 台」、正在看的那台掉线了也不折)
 *   → 我的岛(自己的云端 Unit,cloudUnit.ts:开通 / 进去 / 暂停 / 恢复)→ 别人共享给当前账号的 Unit(按组分,组标题 + 行尾灰字;不折进「离线」;没有新窗口 / 桌面 / 改名 / 改图标 / 通路)
 *   → 公共 Unit(入口在系统浏览器打开;自己开的那台走设备通路)→ 管理 Unit…
 * 数据来自账号的 Unit 目录(unitRoster → shared/unitDirectory.ts);某来源这次没读到,组标题旁写「可能不是最新」。
 * 一台设备一行;点下去走哪条路只由 pickUnitRoute 决定(unitPanelModel.ts:记住的通路 → 中转 → 只剩直连通时走直连),切换复用 runUnitRoute。
 * 「这台电脑」组里除了默认那一行,还列本机多 Unit 的文件夹 Unit(shared/localUnits.ts):行尾 ↗ 常驻(它只在自己的窗口里开),
 * 找不到 / 对不上的整行变灰、只能从列表移除;名册读不出就写一行「读不出」。底部「添加 Unit…」开对话框(LocalUnitDialogs)。
 * 只在真桌面的主窗出现(unitPanelAvailable):网页、手机壳、Android 原生半屏、独立窗都不画。
 */
import { cloudApiBaseOf } from '../services/engine/cloudBase'
import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AppWindow, ArrowUpRight, Building2, Check, ChevronDown, ChevronRight, FolderSearch, Globe, Laptop, MonitorDown, Pause, Pencil, Plus, Settings2, SmilePlus, Trash2, TreePalm, Users } from 'lucide-react'
import { OverlayAt, UI_MODE, nativeSheetPresenter, switchSpace, useSpaceStore } from '@lcl/engine'
import { registerMessages, useI18n, translate } from '../i18n'
import { windowKind } from '../windowKind'
import { useApp } from '../stores/appStore'
import { askString } from '../amadeus/components/askString'
import { deviceIcon, dropCloudUnit, leaveUnitRemote, openCloudUnit, openSharedUnit, runUnitRoute, sayUnit, useUnitRemote } from './UnitSwitcher'
import { cloudUnitPanelRow, readRememberedVia, resolvePluginSpace, unitPanelModel, type CloudUnitPanelRow, type LocalFolderPanelRow, type PublicPanelRow, type SharedPanelRow, type UnitPanelRow } from './unitPanelModel'
import { blockedText } from './unitDirectoryText'
import { cloudUnitControls, cloudUnitFailText, useCloudUnit } from './cloudUnit'
import { usePluginStore } from '../amadeus/plugins/pluginStore'
import { pluginSpaceOwner } from '../stores/spaceProgress'
import { useUnitRoster } from './unitRoster'
import { workspaceHref } from '../../../shared/unitDirectory'
import type { UnitInfo } from '../types'
import { addUnitToDesktop } from '../unitShortcut'
import { localUnitsAvailable } from '../features/runtime'
import { LocalUnitIcon, OrgMark, currentUnitLook, switchToUnit, addLocalUnitToDesktop, localUnitCall, localUnitErrorText, revealLabelKey, useLocalUnits } from './localUnits'
import type { LocalUnitRow, LocalUnitsResult, UnitUnread } from '../../../shared/localUnits'
import { useLocalUnitDialog } from './LocalUnitDialogs'

registerMessages({
  'unit.panel.thisComputer': { zh: '这台电脑', en: 'This computer' },
  'unit.panel.myDevices': { zh: '我的设备', en: 'My devices' },
  'unit.panel.manage': { zh: '管理 Unit…', en: 'Manage Units…' },
  'unit.panel.online': { zh: '在线 · {via}', en: 'Online · {via}' },
  'unit.panel.offlineCount': { zh: '离线 {n} 台', en: '{n} offline' },
  'unit.panel.offlineNote': { zh: '那台没开 Forsion', en: "That device isn't running Forsion" },
  'unit.panel.switchTo': { zh: '切换到这台', en: 'Switch to this device' },
  'unit.panel.rename': { zh: '改名字', en: 'Rename' },
  'unit.panel.changeIcon': { zh: '改图标', en: 'Change icon' },
  'unit.panel.renameAsk': { zh: '设备名字', en: 'Device name' },
  'unit.panel.editFailed': { zh: '没改成：{error}', en: "Couldn't save: {error}" },
  'unit.panel.workspace': { zh: '在浏览器打开工作区', en: 'Open workspace in browser' },
  'unit.panel.workspaceFailed': { zh: '无法打开工作区，请重试', en: 'Could not open the workspace. Try again.' },
  'unit.panel.openWindow': { zh: '在新窗口打开', en: 'Open in new window' },
  'unit.panel.addToDesktop': { zh: '添加到桌面', en: 'Add to desktop' },
  'unit.panel.sleeping': { zh: '休眠中', en: 'Asleep' },
})

/** 账号面板里出不出 Unit 段。判别式照 bootstrapEngine 注册 rb-unit 那套(有设备桥、不是单列壳),
 *  再加:只在主窗(windowKind)、不在设备页 / 网页主入口(unitPage / unitPublicEntry)、不在 Android 原生半屏宿主。
 *  有本机多 Unit(localUnits)就够了 —— 不看 Extend、不看登录:新建的文件夹 Unit 还没登录,面板不出来就回不到这台电脑。 */
export function unitPanelAvailable(): boolean {
  if (windowKind() !== 'main') return false
  const t = window.tangu
  if (!t || t.mobile || t.unitPage || t.unitPublicEntry) return false
  if (!t.unitsList && !t.unitHostStatus && !localUnitsAvailable()) return false
  return UI_MODE !== 'mobile' && !nativeSheetPresenter()
}

/** 点头像一定开面板(不直接去登录):面板里有本机多 Unit 的时候。没登录的文件夹 Unit 得从这里回到默认那台。 */
export function unitPanelForcesMenu(): boolean {
  return localUnitsAvailable() && unitPanelAvailable()
}

const VIA_KEY = { lan: 'unit.viaLan', p2p: 'unit.viaP2p', tunnel: 'unit.viaTunnel' } as const

/** 右键菜单挂在哪种行上:设备行、我的岛、共享过来的行、本机的文件夹 Unit 行。 */
type CtxRow = Extract<UnitPanelRow, { kind: 'unit' }> | CloudUnitPanelRow | SharedPanelRow | LocalFolderPanelRow
/** 本机行有没有菜单:能用的行都有;自己那一行要是找不到 / 对不上,既不能开也不能移除自己 → 没有可做的,不开菜单。 */
const localMenuOpens = (row: LocalFolderPanelRow): boolean => row.usable || !row.self

export function AccountUnitSection({ onClose, onToast, me }: {
  /** 关面板(切换成功、去设置、改名前)。 */
  onClose: () => void
  onToast?: (text: string, error?: boolean) => void
  /** 登录的人:「个人」那一行的头像和名字。没登录 = 不给。 */
  me?: { name: string; initial: string; picture?: string }
}): React.ReactElement {
  const { t, locale } = useI18n()
  const units = useUnitRoster((s) => s.units)
  const shared = useUnitRoster((s) => s.shared)
  const publicRows = useUnitRoster((s) => s.publicRows)
  const stale = useUnitRoster((s) => s.directory?.stale)
  const cloudRow = useUnitRoster((s) => s.cloudRow)
  const cloudOffered = useUnitRoster((s) => s.directory?.sources.personal === 'ok')
  const cloudStatus = useCloudUnit((s) => s.status)
  const cloudPhase = useCloudUnit((s) => s.phase)
  // enter = none 的共享行要找插件的主 Space:插件 / Space 晚到时行跟着变成可点
  const plugins = usePluginStore((s) => s.plugins)
  const spaces = useSpaceStore((s) => s.spaces)
  const hostUnitId = useUnitRoster((s) => s.hostUnitId)
  const lanOk = useUnitRoster((s) => s.lanOk)
  const target = useUnitRemote((s) => s.target)
  const active = useUnitRemote((s) => s.active)
  const localSnap = useLocalUnits((s) => s.snapshot)
  const localFailed = useLocalUnits((s) => s.failed)
  const hasLocal = localUnitsAvailable()
  const [offlineOpen, setOfflineOpen] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  // 右键菜单只记是哪一行(kind + key;本机行再记打开那一刻能不能用),画的时候按最新的模型取那一行 —— 见下面 ctxRow
  const [ctx, setCtx] = useState<{ kind: CtxRow['kind']; key: string; x: number; y: number; usable?: boolean } | null>(null)
  const ctxReturn = useRef<HTMLElement | null>(null) // 键盘打开的:收起时焦点回到那一行
  const ctxEl = useRef<HTMLDivElement | null>(null)
  const toast = (text: string, error?: boolean): void => { if (onToast) onToast(text, error); else useApp.getState().toast(text, error) }

  // 先画缓存,同时后台刷新(内容变高后 OverlayAt 的 ResizeObserver 会重新夹位置)
  useEffect(() => {
    void useUnitRoster.getState().refresh()
    if (localUnitsAvailable()) void useLocalUnits.getState().refresh()
  }, [])

  // 右键菜单开着:点它外面只收它(捕获阶段,赶在账号面板的「点别处关面板」之前);Esc 也只收它。
  useEffect(() => {
    if (!ctx) return
    const onDown = (e: PointerEvent): void => {
      if (!(e.target instanceof Element && e.target.closest('.ap-unit-ctx'))) setCtx(null)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      setCtx(null)
      ctxReturn.current?.focus()
    }
    window.addEventListener('pointerdown', onDown, true)
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [ctx])

  const model = unitPanelModel({
    ...(hasLocal ? { local: { snapshot: localSnap, failed: localFailed } } : {}),
    units, hostUnitId, lanOk,
    p2p: !!window.tangu?.unitsP2pOpen,
    remote: { active, key: target?.key ?? null, name: target?.name },
    remembered: readRememberedVia,
    shared,
    publicRows,
    stale,
    lang: locale === 'en' ? 'en' : 'zh',
    pluginSpace: (manifestId) => resolvePluginSpace(manifestId, plugins, spaces.map((x) => x.id), (sid) => pluginSpaceOwner.get(sid)),
  })

  const cloud = cloudUnitPanelRow({ row: cloudRow, offered: cloudOffered, status: cloudStatus, phase: cloudPhase, controls: cloudUnitControls(), viewingKey: active ? target?.key ?? null : null })

  // 菜单开着时名册变了:那一行没了、本机行变得找不到 / 对不上(或反过来)、名册读不出、共享行不能进了 → 收起菜单,
  // 不拿打开那一刻的旧行去改名 / 移除。
  const ctxRow = ((): CtxRow | null => {
    if (!ctx) return null
    if (ctx.kind === 'local') {
      if (model.local.unreadable) return null
      const r = model.local.rows.find((x) => x.key === ctx.key)
      return r && r.usable === ctx.usable && localMenuOpens(r) ? r : null
    }
    if (ctx.kind === 'cloud') return cloud?.canPause ? cloud : null
    if (ctx.kind === 'shared') {
      const r = model.shared.flatMap((g) => g.rows).find((x) => x.key === ctx.key)
      return r?.action?.kind === 'frame' ? r : null
    }
    const r = [...model.rows, ...model.offline].find((x) => x.kind === 'unit' && x.key === ctx.key)
    return r?.kind === 'unit' ? r : null
  })()
  const ctxStale = !!ctx && !ctxRow
  useEffect(() => {
    if (!ctxStale) return
    setCtx(null)
    if (ctxReturn.current?.isConnected) ctxReturn.current.focus() // 键盘开的:焦点别掉回页面最外层
  }, [ctxStale])
  const openCtx = (row: CtxRow, x: number, y: number, from?: HTMLElement): void => {
    ctxReturn.current = from ?? null
    setCtx({ kind: row.kind, key: row.kind === 'cloud' ? 'cloud' : row.key, x, y, ...(row.kind === 'local' ? { usable: row.usable } : {}) })
  }
  /** 键盘开菜单:Shift+F10 / 菜单键(行是不能点开的灰行时,Enter / 空格也开)。菜单贴在那一行下面,焦点进第一项。 */
  const keyMenu = (e: React.KeyboardEvent<HTMLElement>, row: CtxRow, enterOpens: boolean): void => {
    const hit = e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10') || (enterOpens && (e.key === 'Enter' || e.key === ' '))
    if (!hit) return
    e.preventDefault()
    e.stopPropagation()
    const r = e.currentTarget.getBoundingClientRect()
    openCtx(row, r.left + 24, r.bottom, e.currentTarget)
  }
  const ctxOpenKey = ctx ? `${ctx.kind}:${ctx.key}` : null
  useEffect(() => {
    if (!ctxOpenKey || !ctxReturn.current) return
    const first = (): void => { ctxEl.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus() }
    first()
    const raf = requestAnimationFrame(first) // OverlayAt 第一帧量位置时可能还没显示出来
    return () => cancelAnimationFrame(raf)
  }, [ctxOpenKey])
  useMenuSession(!!ctxRow, () => setCtx(null))

  const backHome = (): void => {
    leaveUnitRemote() // 只收远程面(并作废还没落地的切换),不动智库的「本地 / 云端」
    onClose()
  }
  const openRow = (row: UnitPanelRow): void => {
    if (row.current) { onClose(); return }
    if (row.kind !== 'unit') return
    if (!row.via) { setNote(t('unit.panel.offlineNote')); return }
    const u = row.unit
    if (row.downgraded) sayUnit(translate('unit.frame.lanDown', { name: u.name })) // 记住的是直连,这次探不通
    runUnitRoute({ kind: 'unit', id: u.id, name: u.name, icon: u.icon, platform: u.platform, via: row.via, lanUrl: u.lanUrl })
    onClose()
  }
  /** 共享过来的那一行:能进 = 整窗切过去(不选路);不能进但能开插件的主 Space = 回到这台电脑并切到那个 Space。 */
  const openShared = (row: SharedPanelRow): void => {
    if (row.current) { onClose(); return }
    const a = row.action
    if (!a) return
    if (a.kind === 'device') {
      // registered to this account: the device route, as in 我的设备
      const u = a.unit
      if (a.downgraded) sayUnit(translate('unit.frame.lanDown', { name: u.name }))
      runUnitRoute({ kind: 'unit', id: u.id, name: u.name, icon: u.icon, platform: u.platform, via: a.via, lanUrl: u.lanUrl })
    } else if (a.kind === 'workspace') {
      const base = cloudApiBaseOf(useApp.getState().desktopConfig)
      if (!base) { sayUnit(t('unit.panel.workspaceFailed')); return }
      // carries this account (as=): the browser may keep another account's login on the account site
      openInBrowser(workspaceHref(base, a.url, useUnitRoster.getState().directory?.accountHint))
    } else if (a.kind === 'frame') openSharedUnit(row.unit)
    else {
      if (useUnitRemote.getState().active) leaveUnitRemote() // 正看着别的设备:先回来,不然 Space 在远程面底下悄悄换了
      switchSpace(a.spaceId)
    }
    onClose()
  }
  /** 我的岛那一行:能进就整窗进去;没开通 / 暂停着 = 开通 / 恢复,面板不收,行上写着进行到哪一步。 */
  const openCloud = (row: CloudUnitPanelRow): void => {
    if (row.current) { onClose(); return }
    if (row.action === 'enter' && row.row && row.webUrl) { openCloudUnit({ id: row.row.id, webUrl: row.webUrl }); onClose(); return }
    if (row.action !== 'open' && row.action !== 'resume') return
    const opening = row.action === 'open'
    void useCloudUnit.getState().start(opening ? 'opening' : 'resuming').then((r) => {
      if (!r) return
      toast(r.ok ? translate(opening ? 'unit.cloud.opened' : 'unit.cloud.resumed') : cloudUnitFailText(r.reason), !r.ok)
      void useUnitRoster.getState().refresh()
    })
  }
  const pauseCloud = (): void => {
    dropCloudUnit() // 正看着它:先回到这台电脑
    void useCloudUnit.getState().pause().then((r) => {
      if (!r) return
      // 目录这次要是没读到,也不再画成能进
      if (r.ok) useUnitRoster.setState((s) => (s.cloudRow ? { cloudRow: { ...s.cloudRow, paused: true, enter: [] } } : {}))
      toast(r.ok ? translate('unit.cloud.pausedNow') : cloudUnitFailText(r.reason), !r.ok)
      void useUnitRoster.getState().refresh()
    })
  }
  /** 系统浏览器打开云端相对路径(成员网页)或绝对地址(公共入口)。 */
  const openInBrowser = (target: string): void => {
    if (window.tangu?.openExternal) void window.tangu.openExternal(target).catch(() => sayUnit(t('unit.panel.workspaceFailed')))
    else window.open(target, '_blank', 'noopener,noreferrer')
  }
  /** 公共 Unit 那一行:按目录给的进法(unitPanelModel 已挑好第一个桌面能用的)。 */
  const openPublic = (row: PublicPanelRow): void => {
    if (row.current) { onClose(); return }
    const a = row.action
    if (!a) return
    if (a.kind === 'device') {
      const u = a.unit
      if (a.downgraded) sayUnit(translate('unit.frame.lanDown', { name: u.name }))
      runUnitRoute({ kind: 'unit', id: u.id, name: u.name, icon: u.icon, platform: u.platform, via: a.via, lanUrl: u.lanUrl })
    } else if (a.kind === 'workspace') {
      const base = cloudApiBaseOf(useApp.getState().desktopConfig)
      if (!base) { sayUnit(t('unit.panel.workspaceFailed')); return }
      // carries this account (as=): the browser may keep another account's login on the account site
      openInBrowser(workspaceHref(base, a.url, useUnitRoster.getState().directory?.accountHint))
    } else if (a.kind === 'entry') openInBrowser(a.url)
    else {
      if (useUnitRemote.getState().active) leaveUnitRemote()
      switchSpace(a.spaceId)
    }
    onClose()
  }
  /** 在新窗口打开(一台设备一扇,主进程去重);离线的也开,窗里自己画「不在线」。 */
  const canWindow = !!window.tangu?.unitsOpenWindow
  const canDesktop = !!window.tangu?.unitsAddToDesktop
  const openWindow = (u: UnitInfo): void => {
    onClose()
    void window.tangu?.unitsOpenWindow?.(u.id).catch(() => {})
  }
  /** 改名字 / 改图标各弹各的输入框,只带改了的那一个字段。 */
  const editUnit = async (u: UnitInfo, field: 'name' | 'icon'): Promise<void> => {
    onClose()
    const patch: { name?: string; icon?: string } = {}
    if (field === 'name') {
      const name = (await askString(t('unit.panel.renameAsk'), u.name))?.trim()
      if (!name || name === u.name) return
      patch.name = name
    } else {
      const icon = (await askString(t('unit.setEmoji'), u.icon || ''))?.trim().slice(0, 8)
      if (icon == null || icon === (u.icon || '')) return
      patch.icon = icon
    }
    const r = await window.tangu?.unitsUpdate?.(u.id, patch)
      .catch((e: unknown) => ({ status: 0, json: { detail: String((e as Error)?.message || e) } }))
    if (!r || r.status !== 200) {
      onToast?.(translate('unit.panel.editFailed', { error: String(r?.json?.detail || r?.json?.error || r?.status || '') }), true)
    } else {
      // 正看着的就是它:胶囊上的名字 / 图标跟着换
      const cur = useUnitRemote.getState().target
      if (cur && cur.key.startsWith(`${u.id}:`)) useUnitRemote.setState({ target: { ...cur, name: patch.name ?? cur.name, icon: patch.icon ?? cur.icon } })
    }
    void useUnitRoster.getState().refresh()
  }

  // ── 本机多 Unit ──
  /** 打开一台本机 Unit(文件夹 Unit 起自己的进程;'default' = 叫出默认那台)。面板先收,打不开再说一句。 */
  const openLocalUnit = async (id: string, name: string): Promise<void> => {
    onClose()
    const r = await localUnitCall((api) => (paired ? api.open(id, currentUnitLook()) : api.open(id)))
    if (!r.ok) {
      const text = localUnitErrorText(r.code, r.message)
      if (text) toast(translate('unit.local.openFailed', { name, error: text }), true)
    }
  }
  // 有组织的 Unit:最上面是「个人」和各组织,点行 = 原地切换整个窗口,行尾箭头 = 另开窗口
  const orgs = model.local.orgs
  const paired = orgs.length > 0 && !!window.tangu?.localUnits?.switchTo
  /** 原地切换:对方的窗口出来后这边才收起,这段时间说一句「正在打开」;没切成就留在这里说原因。 */
  const switchUnit = async (id: string, name: string): Promise<void> => {
    onClose()
    const slow = setTimeout(() => toast(translate('unit.org.opening', { name })), 600)
    const error = await switchToUnit(id)
    clearTimeout(slow)
    if (error) toast(translate('unit.local.openFailed', { name, error }), true)
  }
  const rebuildOrg = async (u: LocalUnitRow): Promise<void> => {
    onClose()
    const r = await localUnitCall((api) => api.rebuildOrg(u.id))
    if (r.ok) { toast(translate('unit.org.rebuilt', { name: u.name })); return }
    const text = localUnitErrorText(r.code, r.message)
    if (text) toast(translate('unit.local.actionFailed', { error: text }), true)
  }
  /** 「这台电脑」那一行:在默认那台 = 回到本机(收远程面);在文件夹 Unit 里 = 叫出默认那台(它在自己的窗口里)。 */
  const clickDefault = (): void => {
    if (model.local.inFolder) void openLocalUnit('default', t('unit.panel.thisComputer'))
    else backHome()
  }
  /** 文件夹 Unit 那一行:自己 = 回到这台(收远程面);别的 = 在它自己的窗口里打开;找不到 / 对不上的点不动。 */
  const clickLocal = (row: LocalFolderPanelRow): void => {
    if (row.self) { backHome(); return }
    if (!row.usable) return
    void openLocalUnit(row.unit.id, row.unit.name)
  }
  /** 右键里那几样不开窗的动作(显示文件夹、添加到桌面):做不成说一句。开发版不生成桌面快捷方式(主进程回 io、detail = unpackaged),照设备那条说。
   *  detail 只拿来认这一种情形,从不显示。 */
  const localAct = async (result: Promise<LocalUnitsResult>, ok?: string): Promise<void> => {
    const r = await result
    if (r.ok) { if (ok) toast(ok); return }
    if (r.detail === 'unpackaged') { toast(translate('unitShortcut.toast.unpackaged'), true); return }
    const text = localUnitErrorText(r.code, r.message)
    if (text) toast(translate('unit.local.actionFailed', { error: text }), true)
  }
  const openDialog = useLocalUnitDialog((s) => s.open)
  const localState = (row: LocalFolderPanelRow): string =>
    row.unit.state === 'missing' ? t('unit.local.missing') : row.unit.state === 'mismatch' ? t('unit.local.mismatch') : row.unit.displayPath

  /** 「个人」和组织的行:行按钮 + 行尾常驻的「另开窗口」(两者是兄弟,按钮不能套按钮)。 */
  const switchRowEl = (o: {
    id: string; name: string; mark: React.ReactNode; note?: string; checked: boolean; self: boolean; row?: LocalFolderPanelRow; unread?: UnitUnread
  }): React.ReactElement => (
    <div key={`switch:${o.id}`} className="ap-unit-wrap">
      <button
        className={`ap-item ap-unit ap-unit--switch${o.checked ? ' ap-unit--current' : ''}`}
        data-switch-unit={o.id}
        aria-current={o.checked || undefined}
        onClick={() => { if (o.self) backHome(); else void switchUnit(o.id, o.name) }}
        {...(o.row ? {
          onContextMenu: (e: React.MouseEvent) => { e.preventDefault(); e.stopPropagation(); openCtx(o.row!, e.clientX, e.clientY) },
          onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => keyMenu(e, o.row!, false),
        } : {})}
      >
        <span className="ap-unit-ic">{o.mark}</span>
        <span className="ap-unit-name">{o.name}</span>
        {o.note && <span className="ap-dim ap-unit-who">{o.note}</span>}
        <span className="grow" />
        {!o.checked && !!o.unread && (
          <span className={`rb-badge ap-unit-unread${o.unread === true ? ' rb-dot' : ''}`} role="img" aria-label={o.unread === true ? t('unit.org.unreadSome') : t('unit.org.unread', { n: o.unread })}>
            {o.unread === true ? null : o.unread > 99 ? '99+' : o.unread}
          </span>
        )}
        {o.checked && <Check size={14} className="ap-unit-check" />}
      </button>
      {!o.self && (
        <button
          type="button"
          className="ap-unit-newwin ap-unit-newwin--stay"
          title={t('unit.local.openOwn')}
          aria-label={`${t('unit.local.openOwn')} · ${o.name}`}
          onClick={(e) => { e.stopPropagation(); void openLocalUnit(o.id, o.name) }}
        >
          <ArrowUpRight size={13} />
        </button>
      )}
    </div>
  )

  const localRowEl = (row: LocalFolderPanelRow): React.ReactElement => {
    const u = row.unit
    const inner = (
      <>
        <span className="ap-unit-ic">{u.org ? <OrgMark name={u.name} /> : <LocalUnitIcon icon={u.icon} size={14} />}</span>
        <span className="ap-unit-name">{u.name}</span>
        <span className="grow" />
        <span className="ap-dim ap-unit-path" title={row.usable ? u.displayPath : undefined}>{localState(row)}</span>
        {row.checked
          ? <Check size={14} className="ap-unit-check" />
          : row.usable && !row.self && <ArrowUpRight size={13} className="ap-unit-go" aria-hidden="true" />}
      </>
    )
    // 名册读不出时只画自己那一行、不给菜单(不出「添加」以外的写操作)
    const opensMenu = !model.local.unreadable && localMenuOpens(row)
    const menu = (e: React.MouseEvent): void => { e.preventDefault(); e.stopPropagation(); if (opensMenu) openCtx(row, e.clientX, e.clientY) }
    if (!row.usable) {
      // 找不到 / 对不上:整行变灰、点不开;右键只有「从列表移除…」。键盘也到得了:Tab 停在这一行,Enter / 空格 / Shift+F10 / 菜单键开菜单
      // —— 这时它就是一枚菜单钮(灰字已经写明找不到 / 对不上),不标 aria-disabled;没有菜单可开的(自己那一行)才标
      return (
        <div
          key={row.key}
          className="ap-item ap-unit ap-unit--inert"
          data-local-unit={u.id}
          data-local-state={u.state}
          {...(opensMenu
            ? { role: 'button', tabIndex: 0, 'aria-haspopup': 'menu' as const, onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => keyMenu(e, row, true) }
            : { 'aria-disabled': true })}
          onContextMenu={menu}
        >
          {inner}
        </div>
      )
    }
    return (
      <button
        key={row.key}
        className={`ap-item ap-unit ap-unit--local${row.checked ? ' ap-unit--current' : ''}`}
        data-local-unit={u.id}
        data-local-state={u.state}
        aria-current={row.checked || undefined}
        title={row.self ? undefined : t('unit.local.openOwn')}
        onClick={() => clickLocal(row)}
        onContextMenu={menu}
        onKeyDown={(e) => { if (opensMenu) keyMenu(e, row, false) }}
      >
        {inner}
      </button>
    )
  }

  const rowEl = (row: UnitPanelRow): React.ReactElement => {
    if (row.kind === 'addr') {
      return (
        <button key={row.key} className="ap-item ap-unit ap-unit--current" aria-current="true" onClick={() => openRow(row)}>
          <span className="ap-unit-ic"><Globe size={14} /></span>
          <span className="ap-unit-name">{row.name}</span>
          <span className="grow" />
          <Check size={14} className="ap-unit-check" />
        </button>
      )
    }
    const u = row.unit
    const off = !row.via && !row.current
    const btn = (
      <button
        className={`ap-item ap-unit${off ? ' ap-unit--off' : ''}${row.current ? ' ap-unit--current' : ''}`}
        data-unit-id={u.id}
        aria-current={row.current || undefined}
        onClick={() => openRow(row)}
        onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); openCtx(row, e.clientX, e.clientY) }}
        onKeyDown={(e) => keyMenu(e, row, false)}
      >
        <span className="ap-unit-ic">{deviceIcon(u, 14)}</span>
        <span className="ap-unit-name">{u.name}</span>
        <span className="grow" />
        {row.current
          ? <Check size={14} className="ap-unit-check" />
          : <span className="ap-dim ap-unit-state">{row.via ? t('unit.panel.online', { via: t(VIA_KEY[row.via]) }) : t('unit.offline')}</span>}
      </button>
    )
    // 在线行:悬停 / 键盘聚焦时行尾冒出「在新窗口打开」(不常驻;按钮不能套在行按钮里,两者是兄弟)
    if (!row.via || !canWindow) return <React.Fragment key={row.key}>{btn}</React.Fragment>
    return (
      <div key={row.key} className="ap-unit-wrap">
        {btn}
        <button
          type="button"
          className="ap-unit-newwin"
          title={t('unit.panel.openWindow')}
          aria-label={`${t('unit.panel.openWindow')} · ${u.name}`}
          onClick={(e) => { e.stopPropagation(); openWindow(u) }}
        >
          <AppWindow size={13} />
        </button>
      </div>
    )
  }

  const cloudRowEl = (row: CloudUnitPanelRow): React.ReactElement => {
    const state = row.phase ? t(`unit.cloud.${row.phase}`)
      : row.state === 'online' ? t('unit.entries.onlineBare')
      : row.state === 'asleep' ? t('unit.panel.sleeping')
      : row.state === 'offline' ? t('unit.offline')
      : row.state === 'paused' || row.state === 'closed' ? t(`unit.cloud.${row.state}`) : null
    const act = row.action === 'open' || row.action === 'resume' ? t(`unit.cloud.${row.action}`) : null
    const inner = (
      <>
        <span className="ap-unit-ic"><TreePalm size={14} /></span>
        <span className="ap-unit-name">{t('unit.cloud.name')}</span>
        <span className="grow" />
        {row.current
          ? <Check size={14} className="ap-unit-check" />
          : <span className="ap-dim ap-unit-state" role={row.phase ? 'status' : undefined}>{[state, model.stale.personal ? t('unit.directory.stale') : null].filter(Boolean).join(' · ')}</span>}
        {act && <span className="ap-unit-act">{act}</span>}
      </>
    )
    if (!row.action && !row.current) {
      return <div className="ap-item ap-unit ap-unit--inert" data-cloud-unit={row.phase ?? row.state ?? ''} aria-disabled="true" onContextMenu={(e) => { e.preventDefault(); e.stopPropagation() }}>{inner}</div>
    }
    return (
      <div className="ap-unit-wrap">
        <button
          className={`ap-item ap-unit${row.current ? ' ap-unit--current' : ''}`}
          data-cloud-unit={row.action ?? ''}
          aria-current={row.current || undefined}
          onClick={() => openCloud(row)}
          onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); if (row.canPause) openCtx(row, e.clientX, e.clientY) }}
          onKeyDown={(e) => { if (row.canPause) keyMenu(e, row, false) }}
        >
          {inner}
        </button>
        {row.canPause && (
          <button
            type="button"
            className="ap-unit-newwin"
            data-cloud-pause=""
            title={t('unit.cloud.pauseHint')}
            aria-label={`${t('unit.cloud.pause')} · ${t('unit.cloud.name')}`}
            onClick={(e) => { e.stopPropagation(); pauseCloud() }}
          >
            <Pause size={13} />
          </button>
        )}
      </div>
    )
  }

  const sharedRowEl = (row: SharedPanelRow): React.ReactElement => {
    const u = row.unit
    const note = blockedText(row.blocked)
    const state = [row.role, note, row.sleeping && !row.statusUnknown ? t('unit.panel.sleeping') : null].filter(Boolean).join(' · ')
    const inner = (
      <>
        <span className="ap-unit-ic"><Users size={14} /></span>
        <span className="ap-unit-name">{u.name}</span>
        <span className="grow" />
        {row.current
          ? <Check size={14} className="ap-unit-check" />
          : <span className="ap-dim ap-unit-state">{state}</span>}
      </>
    )
    // 点不动的(不能进、也没有能打开的 Space):只显示名字和灰字,不是按钮、没有菜单
    if (!row.action && !row.current) {
      return <div key={row.key} className="ap-item ap-unit ap-unit--inert" data-unit-id={u.id} data-unit-shared="" aria-disabled="true" onContextMenu={(e) => { e.preventDefault(); e.stopPropagation() }}>{inner}</div>
    }
    return (
      <button
        key={row.key}
        className={`ap-item ap-unit${row.current ? ' ap-unit--current' : ''}`}
        data-unit-id={u.id}
        data-unit-shared=""
        title={row.action?.kind === 'workspace' ? t('unit.panel.workspace') : undefined}
        aria-current={row.current || undefined}
        onClick={() => openShared(row)}
        // 右键只有「切换到这台」(能进的行);打开 Space 的行没有菜单
        onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); if (row.action?.kind === 'frame') openCtx(row, e.clientX, e.clientY) }}
        onKeyDown={(e) => { if (row.action?.kind === 'frame') keyMenu(e, row, false) }}
      >
        {inner}
      </button>
    )
  }

  const publicRowEl = (row: PublicPanelRow): React.ReactElement => {
    const r = row.row
    // 一律「状态 · 地点」(同网页公共入口),限制原因殿后;状态读不到只写地点
    const status = r.status === 'online' ? t('unit.entries.onlineBare')
      : row.sleeping ? t('unit.panel.sleeping') : row.offline ? t('unit.offline') : null
    const state = [status, row.place || null, blockedText(row.blocked)].filter(Boolean).join(' · ')
    const inner = (
      <>
        <span className="ap-unit-ic"><Globe size={14} /></span>
        <span className="ap-unit-name">{row.name}</span>
        <span className="grow" />
        {row.current
          ? <Check size={14} className="ap-unit-check" />
          : state && <span className="ap-dim ap-unit-state">{state}</span>}
      </>
    )
    if (!row.action && !row.current) {
      return <div key={row.key} className="ap-item ap-unit ap-unit--inert" data-unit-id={r.id} data-unit-public="" aria-disabled="true" onContextMenu={(e) => { e.preventDefault(); e.stopPropagation() }}>{inner}</div>
    }
    const browser = row.action?.kind === 'entry' || row.action?.kind === 'workspace'
    return (
      <button
        key={row.key}
        className={`ap-item ap-unit${row.current ? ' ap-unit--current' : ''}`}
        data-unit-id={r.id}
        data-unit-public=""
        title={browser ? t('unit.panel.workspace') : undefined}
        aria-current={row.current || undefined}
        onClick={() => openPublic(row)}
        onContextMenu={(e) => { e.preventDefault(); e.stopPropagation() }}
      >
        {inner}
        {browser && <ArrowUpRight size={13} className="ap-unit-go" aria-hidden="true" />}
      </button>
    )
  }
  const staleMark = (on: boolean | undefined): React.ReactNode =>
    on ? <span data-directory-stale="">{` · ${t('unit.directory.stale')}`}</span> : null

  const hasDevices = model.rows.length > 0 || model.offline.length > 0
  return (
    <div className="ap-units" data-testid="account-units">
      <div className="ap-units-list">
        {paired && switchRowEl({
          id: 'default', name: t('unit.org.personal'), note: me?.name, checked: model.localCurrent, self: !model.local.inFolder,
          mark: me?.picture ? <img className="ap-me" src={me.picture} alt="" /> : me ? <span className="ap-me">{me.initial}</span> : <Laptop size={14} />,
        })}
        {paired && orgs.map((row) => (row.usable
          ? switchRowEl({ id: row.unit.id, name: row.unit.name, mark: <OrgMark name={row.unit.name} />, checked: row.checked, self: row.self, row, unread: row.unit.unread,
            note: row.unit.locked ? t('unit.org.locked') : row.unit.backgroundFailed && row.unit.state !== 'running' ? t('unit.org.noBackground') : undefined })
          : localRowEl(row)))}
        {(!paired || model.local.rows.length > orgs.length) && <div className="ap-sec">{t('unit.panel.thisComputer')}</div>}
        {!paired && <button
          className={`ap-item ap-unit${model.localCurrent ? ' ap-unit--current' : ''}`}
          data-unit-local=""
          aria-current={model.localCurrent || undefined}
          title={model.local.inFolder ? t('unit.local.openOwn') : undefined}
          onClick={clickDefault}
        >
          <span className="ap-unit-ic"><Laptop size={14} /></span>
          <span className="ap-unit-name">{t('unit.panel.thisComputer')}</span>
          <span className="grow" />
          {model.localCurrent && <Check size={14} className="ap-unit-check" />}
          {/* 在文件夹 Unit 里,默认那台也是「在它自己的窗口里开」 */}
          {model.local.inFolder && <ArrowUpRight size={13} className="ap-unit-go" aria-hidden="true" />}
        </button>}
        {model.local.rows.filter((r) => !paired || !r.unit.org).map(localRowEl)}
        {model.local.unreadable && <div className="ap-unit-note" role="status" data-local-unreadable="">{t('unit.local.unreadable')}</div>}
        {hasDevices && <div className="ap-sec">{t('unit.panel.myDevices')}{staleMark(model.stale.devices)}</div>}
        {model.rows.map(rowEl)}
        {model.offline.length > 0 && (
          <button className="ap-item ap-unit ap-unit-fold" aria-expanded={offlineOpen} onClick={() => setOfflineOpen((v) => !v)}>
            <span className="ap-unit-ic" aria-hidden="true" />
            <span className="ap-unit-name">{t('unit.panel.offlineCount', { n: String(model.offline.length) })}</span>
            <span className="grow" />
            {offlineOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          </button>
        )}
        {offlineOpen && model.offline.map(rowEl)}
        {cloud && cloudRowEl(cloud)}
        {model.shared.map((g) => (
          <React.Fragment key={`shared:${g.id}`}>
            <div className="ap-sec" data-shared-group={g.id}>{g.title}{staleMark(model.stale.orgs)}</div>
            {g.rows.map(sharedRowEl)}
          </React.Fragment>
        ))}
        {model.public.length > 0 && <div className="ap-sec" data-public-group="">{t('unit.entries.title')}{staleMark(model.stale.public)}</div>}
        {model.public.map(publicRowEl)}
      </div>
      {note !== null && <div className="ap-unit-note" role="status">{note}</div>}
      {hasLocal && me && window.tangu?.cloudFetch && (
        <button className="ap-item ap-unit-add" data-org-join="" onClick={() => { onClose(); openDialog({ kind: 'org' }) }}>
          <span className="ap-unit-ic"><Building2 size={14} /></span>
          <span>{t('org.join.row')}</span>
        </button>
      )}
      {hasLocal && (
        <button className="ap-item ap-unit-add" data-local-add="" onClick={() => { onClose(); openDialog({ kind: 'add' }) }}>
          <span className="ap-unit-ic"><Plus size={14} /></span>
          <span>{t('unit.local.add')}</span>
        </button>
      )}
      <button className="ap-item ap-unit-manage" onClick={() => { onClose(); useApp.getState().openSettings('units') }}>
        <span className="ap-unit-ic"><Settings2 size={14} /></span>
        <span>{t('unit.panel.manage')}</span>
      </button>
      {ctx && ctxRow && createPortal(
        <OverlayAt className="ctx-menu ap-unit-ctx" role="menu" x={ctx.x} y={ctx.y} innerRef={(el) => { ctxEl.current = el }} onPointerDown={(e) => e.stopPropagation()} onKeyDown={moveMenuFocus}>
          {ctxRow.kind === 'cloud' ? (
            <>
              <button role="menuitem" data-unit-act="switch" onClick={() => { setCtx(null); openCloud(ctxRow) }}><ArrowUpRight size={14} />{t('unit.panel.switchTo')}</button>
              <button role="menuitem" data-unit-act="pause" title={t('unit.cloud.pauseHint')} onClick={() => { setCtx(null); pauseCloud() }}><Pause size={14} />{t('unit.cloud.pause')}</button>
            </>
          ) : ctxRow.kind === 'shared' ? (() => {
            // 共享过来的:只有「切换到这台」(没有新窗口 / 桌面 / 改名 / 改图标)
            const row = ctxRow
            return <button role="menuitem" data-unit-act="switch" onClick={() => { setCtx(null); openShared(row) }}><ArrowUpRight size={14} />{t('unit.panel.switchTo')}</button>
          })() : ctxRow.kind === 'local' ? (() => {
            // 本机的文件夹 Unit:在自己的窗口打开 / 添加到桌面 / 改名字和图标… / 在访达中显示 / 从列表移除…
            // 自己那一行:不开自己、不移除自己;找不到 / 对不上:只剩「从列表移除…」
            const row = ctxRow
            const u = row.unit
            const done = (): void => { setCtx(null); onClose() }
            return (
              <>
                {row.usable && !row.self && <button role="menuitem" data-unit-act="open" onClick={() => { setCtx(null); void openLocalUnit(u.id, u.name) }}><AppWindow size={14} />{t('unit.local.openOwn')}</button>}
                {row.usable && <button role="menuitem" data-unit-act="desktop" onClick={() => { done(); void localAct(addLocalUnitToDesktop(u), translate('unitShortcut.toast.ok', { name: u.name })) }}><MonitorDown size={14} />{t('unit.panel.addToDesktop')}</button>}
                {row.usable && <button role="menuitem" data-unit-act="edit" onClick={() => { done(); openDialog({ kind: 'edit', unit: u }) }}><Pencil size={14} />{t('unit.local.edit')}</button>}
                {row.usable && <button role="menuitem" data-unit-act="reveal" onClick={() => { done(); void localAct(localUnitCall((api) => api.reveal(u.id))) }}><FolderSearch size={14} />{t(revealLabelKey())}</button>}
                {!row.self && row.usable && <div className="ctx-separator" role="separator" />}
                {u.org && u.state === 'missing' && !model.local.inFolder && <button role="menuitem" data-unit-act="rebuild" onClick={() => { setCtx(null); void rebuildOrg(u) }}><Plus size={14} />{t('unit.org.rebuild')}</button>}
                {!row.self && <button role="menuitem" className="danger" data-unit-act="remove" onClick={() => { done(); openDialog({ kind: 'remove', unit: u }) }}><Trash2 size={14} />{t('unit.local.remove')}</button>}
              </>
            )
          })() : (() => {
            const row = ctxRow
            return (
              <>
                <button role="menuitem" data-unit-act="switch" onClick={() => { setCtx(null); openRow(row) }}><ArrowUpRight size={14} />{t('unit.panel.switchTo')}</button>
                {canWindow && <button role="menuitem" data-unit-act="window" onClick={() => { setCtx(null); openWindow(row.unit) }}><AppWindow size={14} />{t('unit.panel.openWindow')}</button>}
                {canDesktop && <button role="menuitem" data-unit-act="desktop" onClick={() => { setCtx(null); onClose(); void addUnitToDesktop(row.unit) }}><MonitorDown size={14} />{t('unit.panel.addToDesktop')}</button>}
                <div className="ctx-separator" role="separator" />
                <button role="menuitem" onClick={() => { setCtx(null); void editUnit(row.unit, 'name') }}><Pencil size={14} />{t('unit.panel.rename')}</button>
                <button role="menuitem" onClick={() => { setCtx(null); void editUnit(row.unit, 'icon') }}><SmilePlus size={14} />{t('unit.panel.changeIcon')}</button>
              </>
            )
          })()}
        </OverlayAt>,
        document.body,
      )}
    </div>
  )
}
