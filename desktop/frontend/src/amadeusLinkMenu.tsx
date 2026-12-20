/**
 * 笔记里渲染出来的双链的右键菜单(2026-10-13 用户定:双链是一个文件,右键出这份文件的操作,不是文字编辑菜单)。
 *
 * 双链部件(amadeus/blocks/markdown/wikilink.ts)在 contextmenu 时向上派 `amadeus:wikilink-menu`;这里在 window 上接:
 * 认得出目标就 preventDefault(部件据此不出系统菜单)并弹菜单,外链不接(照旧系统菜单)。嵌入层(unified/embedLayer)右键一块嵌入
 * 也派这一枚(detail.embed):文件嵌入同双链的菜单,网页嵌入给「浏览器 / 复制链接 / 编辑链接」。来源页读链接所在那个编辑器
 * 钉在根上的 `data-amx-src`(与点击、悬停预览同一个源:嵌在别的笔记里的内容按它自己的所有者解析),没钉的宿主退回当前活动页。
 * 另管一件:按下双链时把它所在的那一栏设成活动栏(见 activatePaneOf),点击的「开在旁边」和菜单里的两项才有准头。
 *
 * 重命名与文件树共用 lib/entryRename 的按类型分派。
 * 移动 / 删除仍只在文件树上。
 */
import { useEffect, useState, type ReactElement } from 'react'
import { createPortal } from 'react-dom'
import { Columns2, Unlink, FileText, Copy, Expand, Eye, ExternalLink, FilePlus, FolderOpen, Link2, LocateFixed, PanelTopOpen, Pencil, Plus, SquareArrowOutUpRight, TextCursorInput } from 'lucide-react'
import { canPreview, buildObjectMenu, MenuSurface, useNativeSheetMenu, type SheetMenu, type SheetMenuItem, useWorkspace, viewCopyable, workspace } from '@lcl/engine'
import { amadeus } from '@amadeus/api'
import { usePageStore } from '@amadeus/store/pageStore'
import { canOpenAttachment, canRevealInFileManager } from '@amadeus/lib/hostCaps'
import { resolveWikiTarget, unambiguousWikiFileEmbed, type WikiTarget } from '@amadeus/lib/wikiTarget'
import { isPdfLinkInner, parseMediaLinkInner, type MediaLoc } from '@amadeus-shared/pdfLink'
import { followView, linkView } from './linkNavigation'
import { openNote, opensAsTab, revealNoteSubpath } from './amadeusNav'
import { extHit } from './viewFileMatch'
import { registerMessages, useI18n } from './i18n'
import { vaultClipboardPath } from './lib/vaultClipboardPath'
import { renameDraft, renameVaultEntry } from '@amadeus/lib/entryRename'
import { askString } from '@amadeus/components/askString'
import { sidebarHasNoteTree } from './amadeusLocate'
import { revealInTree } from './services/marketContent'
import { noteRef } from './objects/note'
import { clearNoteClip } from './noteClipboard'
import { wikilinkText } from './wikilinkCopy'
import { openMiniWindow } from './mini/openMiniWindow'
import { miniFeatureAvailable } from './features/runtime'
import { windowKind } from './windowKind'

registerMessages({
  'linkmenu.openAs': { zh: '打开方式', en: 'Open with' },
  'linkmenu.files': { zh: '文件操作', en: 'File actions' },
  'linkmenu.links': { zh: '复制链接与路径', en: 'Copy link or path' },
  'linkmenu.unlink': { zh: '移除链接', en: 'Remove link' },
  'linkmenu.aria': { zh: '链接菜单', en: 'Link menu' },
  'linkmenu.preview': { zh: '预览', en: 'Preview' },
  'linkmenu.current': { zh: '在当前页打开', en: 'Open in current tab' },
  'linkmenu.newTab': { zh: '在新标签页打开', en: 'Open in new tab' },
  'linkmenu.split': { zh: '在分屏中打开', en: 'Open in split' },
  'linkmenu.openWindow': { zh: '在新窗口中打开', en: 'Open in new window' },
  'linkmenu.system': { zh: '用系统程序打开', en: 'Open with the system app' },
  'linkmenu.reveal': { zh: '在文件管理器中显示', en: 'Show in file manager' },
  'linkmenu.copyPath': { zh: '复制相对路径', en: 'Copy relative path' },
  'linkmenu.copyAbsolutePath': { zh: '复制绝对路径', en: 'Copy absolute path' },
  'linkmenu.edit': { zh: '编辑链接', en: 'Edit link' },
  'linkmenu.create': { zh: '创建笔记', en: 'Create note' },
  'linkmenu.browser': { zh: '在浏览器中打开', en: 'Open in browser' },
  'linkmenu.copyLink': { zh: '复制链接', en: 'Copy link' },
  'linkmenu.rename': { zh: '重命名…', en: 'Rename…' },
  'linkmenu.renameTitle': { zh: '重命名「{name}」', en: 'Rename “{name}”' },
  'linkmenu.renameConfirm': { zh: '重命名', en: 'Rename' },
  'linkmenu.mini': { zh: '在 Mini Panel 中打开', en: 'Open in Mini Panel' },
  'linkmenu.locate': { zh: '在文件中显示', en: 'Show in files' },
  'linkmenu.copyWikilink': { zh: '复制为双链', en: 'Copy as wikilink' },
})

/** 把 el 所在的那一栏设成活动栏。双链部件吃掉了 mousedown(不落光标),焦点进不了这一栏,Dockview 就不知道用户在这儿:
 *  随后的「开在旁边」会拿上一次的活动栏当参照 —— 旁边已经开着一份 PDF 时,再点一条双链反而开进笔记自己这一栏。 */
function activatePaneOf(el: Element): void {
  const api = useWorkspace.getState().api
  const group = api?.groups.find((g) => g.element.contains(el))
  const front = group?.activePanel
  // 只管主区:侧栏(对话里的引用条等)里的双链不该把侧栏变成「当前栏」。
  if (front && (front.params as { __loc?: string } | undefined)?.__loc === 'main' && group.id !== api?.activeGroup?.id) front.api.setActive()
}

/** embed = 右键的是一块嵌入(embedLayer 派的):网页嵌入也接,给「浏览器 / 复制链接 / 编辑」;正文里的外链照旧交系统菜单。 */
interface MenuDetail { inner?: string; x?: number; y?: number; edit?: () => void; unlink?: () => void; embed?: boolean; attachment?: boolean; mediaLocation?: MediaLoc | null }
interface LinkMenu { x: number; y: number; inner: string; src?: string; target: WikiTarget; edit?: () => void; unlink?: () => void; host: HTMLElement; attachment?: boolean; embed?: boolean; mediaLocation?: MediaLoc | null; vaultRoot: string | null }

export function WikiLinkMenuHost(): ReactElement | null {
  const { t } = useI18n()
  const [menu, setMenu] = useState<LinkMenu | null>(null)

  useEffect(() => {
    const onMenu = (e: Event): void => {
      const d = (e as CustomEvent<MenuDetail>).detail
      const inner = (d?.inner ?? '').trim()
      if (!inner || typeof d?.x !== 'number' || typeof d?.y !== 'number') return
      const st = usePageStore.getState()
      const el = e.target as HTMLElement | null
      const src = el?.closest?.<HTMLElement>('[data-amx-src]')?.dataset.amxSrc || st.activePage || undefined
      const target = resolveWikiTarget(inner, st.pages, st.files, src)
      if (target.kind === 'external' && !d.embed) return
      // 找不到的 PDF / 媒体链接没有「创建笔记」可言(openWikiLink 对它们直接返回);连「编辑链接」也没有(只读)就不接。
      // 嵌入层标明的非笔记嵌入(附件 / 多维表 / 画板 / 插件文件):丢了也没「创建」可言(按类别判,不猜扩展名)
      const attachment = !!d.embed && !!d.attachment
      if (target.kind === 'missing' && !d.edit && (isPdfLinkInner(inner) || !!parseMediaLinkInner(inner) || attachment)) return
      e.preventDefault()
      // 挂到链接所在的 .am-app 下:菜单的主题作用域与编辑器自己的块菜单一致(同 OverlayPortal 的做法)。
      setMenu({ x: d.x, y: d.y, inner, src, target, edit: d.edit, unlink: d.unlink, attachment, embed: !!d.embed, mediaLocation: d.mediaLocation, vaultRoot: st.vaultRoot, host: el?.closest?.<HTMLElement>('.am-app') ?? document.body })
    }
    // 捕获阶段:赶在部件自己的 mousedown(当场就开)之前,左键 / 中键 / 右键都算。
    const onDown = (e: MouseEvent): void => {
      const link = (e.target as Element | null)?.closest?.('.ProseMirror .wikilink[data-wiki]')
      if (link) activatePaneOf(link)
    }
    window.addEventListener('amadeus:wikilink-menu', onMenu)
    window.addEventListener('mousedown', onDown, true)
    return () => {
      window.removeEventListener('amadeus:wikilink-menu', onMenu)
      window.removeEventListener('mousedown', onDown, true)
    }
  }, [])

  if (!menu) return null
  const { target, inner, src } = menu
  const open = (opts?: { newTab?: boolean; split?: boolean }): void => usePageStore.getState().openWikiLink(inner, src, opts)
  // 笔记的「在分屏中打开」:openWikiLink 的 split 只认文件(点击的默认,笔记要留在原地),这里是显式要分屏 → 直接走 openNote。
  const noteBeside = async (path: string, subpath?: string): Promise<void> => {
    await openNote(path, { split: true })
    if (subpath) await revealNoteSubpath(path, subpath)
  }
  // 「新标签页 / 分屏」只给应用里开得成标签的目标:交系统程序的文件给了也是空话。单列壳(手机)没有分屏;图片不分屏(用户定)。
  const asTab = target.kind === 'note' || (target.kind === 'file' && opensAsTab(target.path))
  const canSplit = asTab && !!useWorkspace.getState().api && !(target.kind === 'file' && extHit(target.path, 'amadeus-image'))
  const safeTarget = target.kind === 'note' || (target.kind === 'file'
    && (!menu.attachment || unambiguousWikiFileEmbed(inner, target.path, usePageStore.getState().files, src)))
  const view = asTab && safeTarget ? linkView(target, inner, menu.mediaLocation ?? undefined) : null
  const preview = view && canPreview(view.type)
  const windowView = view && viewCopyable(view.type).window ? view : null
  const openWindow = (): void => {
    if (windowView) void workspace.open(windowView, { mode: 'newWindow' })
  }
  const draft = safeTarget ? renameDraft(target.path) : null
  const rename = async (path: string, from: string): Promise<void> => {
    const name = await askString(t('linkmenu.renameTitle', { name: from }), from, { confirmLabel: t('linkmenu.renameConfirm') })
    if (name != null && usePageStore.getState().vaultRoot === menu.vaultRoot) await renameVaultEntry(path, name)
  }
  // 在 Mini Panel 中打开(12-04):只给笔记(Mini 的笔记那一格只开 .md);有 Mini 的桌面端才给,Mini / 浮窗里不给(那里直接点就是就地跳)。
  // 与 Mini 笔记视图注册同一个判断(miniFeatureAvailable('amadeus'))。同一篇已开着 Mini 时主进程按实体复用那一扇。
  const kind = windowKind()
  const canMini = target.kind === 'note' && !!window.tangu?.openMini && miniFeatureAvailable('amadeus') && (kind === 'main' || kind === 'detached')
  // 在左栏中定位:只在主窗、且当前 Space 的左栏钉着笔记树时给(别的 Space 左栏是会话 / 文件,档位写死不替人切)。
  const canLocate = (target.kind === 'note' || target.kind === 'file') && kind === 'main' && sidebarHasNoteTree()
  // 复制为双链:按目标重新生成(见 wikilinkCopy),贴到库里哪一篇都指向同一个文件。
  const copyWiki = (): void => {
    const st = usePageStore.getState()
    const text = wikilinkText(target, st.pages, st.files, menu.embed, inner)
    if (text) void navigator.clipboard?.writeText(text).then(clearNoteClip).catch(() => {})
  }
  // 嵌入的附件丢了(`![[设计稿.zip]]` 文件被删):不给「创建笔记」—— 那会建出一篇叫 `设计稿.zip` 的笔记。只剩「编辑链接」。
  const creatable = target.kind === 'missing' && !isPdfLinkInner(inner) && !parseMediaLinkInner(inner) && !menu.attachment

  const primary: SheetMenuItem[] = [], files: SheetMenuItem[] = [], edit: SheetMenuItem[] = []
  const row = (id: string, key: string, icon: ReactElement, run: () => void): SheetMenuItem => ({
    id, act: id, label: t(key), icon, run: () => {
      if (usePageStore.getState().vaultRoot === menu.vaultRoot) return run()
    },
  })
  const branch = (id: string, key: string, icon: ReactElement, items: SheetMenuItem[]): SheetMenuItem =>
    ({ id, act: id, label: t(key), icon, children: [{ items }] })
  if (target.kind === 'external') {
    primary.push(row('browser', 'linkmenu.browser', <ExternalLink size={13} />, () => {
      if (window.tangu?.openExternal) void window.tangu.openExternal(inner)
      else window.open(inner, '_blank', 'noopener')
    }), row('copylink', 'linkmenu.copyLink', <Copy size={13} />, () => navigator.clipboard.writeText(inner).then(clearNoteClip)))
  } else if (target.kind === 'missing') {
    if (creatable) primary.push(row('create', 'linkmenu.create', <FilePlus size={13} />, () => open()),
      row('copywikilink', 'linkmenu.copyWikilink', <Link2 size={13} />, copyWiki))
  } else {
    if (preview) primary.push(row('preview', 'linkmenu.preview', <Eye size={13} />, () => followView(view, 'preview')),
      row('current', 'linkmenu.current', <Expand size={13} />, () => followView(view, 'current')))
    if (asTab) primary.push(row('newtab', 'linkmenu.newTab', <Plus size={13} />, () => {
      if (!followView(view, 'newTab')) open({ newTab: true })
    }))
    const modes: SheetMenuItem[] = []
    if (canSplit) modes.push(row('split', 'linkmenu.split', <Columns2 size={13} />, () => {
      if (followView(view, 'split')) return
      if (target.kind === 'note') void noteBeside(target.path, target.subpath)
      else open({ split: true })
    }))
    if (windowView) modes.push(row('open-window', 'linkmenu.openWindow', <SquareArrowOutUpRight size={13} />, openWindow))
    if (canMini) modes.push(row('mini', 'linkmenu.mini', <PanelTopOpen size={13} />, () => openMiniWindow({ spaceId: 'amadeus', params: { notePath: target.path } })))
    if (target.kind === 'file' && canOpenAttachment()) modes.push(row('system', 'linkmenu.system', <ExternalLink size={13} />, () => amadeus.openVaultFile(target.path)))
    if (modes.length) primary.push(branch('open-as', 'linkmenu.openAs', <ExternalLink size={13} />, modes))
    if (canLocate) files.push(row('locate', 'linkmenu.locate', <LocateFixed size={13} />, () => revealInTree(target.path)))
    if (canRevealInFileManager()) files.push(row('reveal', 'linkmenu.reveal', <FolderOpen size={13} />, () => {
      if (canRevealInFileManager()) return amadeus.revealInFileManager(target.path)
    }))
    const links = [row('copywikilink', 'linkmenu.copyWikilink', <Link2 size={13} />, copyWiki),
      row('copypath', 'linkmenu.copyPath', <Copy size={13} />, () => navigator.clipboard.writeText(target.path).then(clearNoteClip))]
    const absolute = vaultClipboardPath(menu.vaultRoot, target.path)
    if (absolute) links.push(row('copyabsolutepath', 'linkmenu.copyAbsolutePath', <Copy size={13} />, () => navigator.clipboard.writeText(absolute).then(clearNoteClip)))
    files.push(branch('links', 'linkmenu.links', <Link2 size={13} />, links))
    const actions = safeTarget && usePageStore.getState().vaultRoot === menu.vaultRoot
      ? buildObjectMenu({ refs: [noteRef(target.path)], place: { kind: 'link' } }).sections.flatMap(s => s.items)
        .filter(item => ['note.cutFile', 'note.copyFile', 'note.duplicate'].includes(item.id)) : []
    if (draft != null) actions.push(row('rename', 'linkmenu.rename', <TextCursorInput size={13} />, () => rename(target.path, draft)))
    if (actions.length) files.push(branch('file-actions', 'linkmenu.files', <FileText size={13} />, actions))
  }
  if (menu.edit) edit.push(row('edit', 'linkmenu.edit', <Pencil size={13} />, menu.edit))
  if (menu.unlink && target.kind !== 'missing') edit.push({ ...row('unlink', 'linkmenu.unlink', <Unlink size={13} />, menu.unlink), danger: true })
  return <LinkSurface subject={menu} close={() => setMenu(null)}
    menu={{ title: t('linkmenu.aria'), sections: [primary, files, edit].map(items => ({ items })) }} />
}

function LinkSurface({ subject, menu, close }: { subject: LinkMenu; menu: SheetMenu; close: () => void }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.ctrlKey || e.metaKey || e.altKey || e.key === 'Tab') close() }
    const scroll = (e: Event) => { if (!(e.target instanceof Element && e.target.closest('.ctx-menu'))) close() }
    const off = usePageStore.subscribe((next, prev) => {
      if (next.vaultRoot !== prev.vaultRoot || next.activePage !== prev.activePage) close()
    })
    window.addEventListener('keydown', key, true)
    window.addEventListener('scroll', scroll, true)
    return () => {
      off()
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('scroll', scroll, true)
    }
  }, [subject])
  const web = useNativeSheetMenu(subject, () => menu, close)
  return web ? createPortal(<MenuSurface className="amx-link-menu" menu={menu} x={subject.x} y={subject.y} onClose={close} />, subject.host) : null
}
