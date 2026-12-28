/** Amadeus 全局浮层(Root 级挂载):左栏折叠会卸载面板,浮层不能住在面板/侧栏里。
 *  复用 engine 命令面板的 cmd-* 外观;cmd-row/cmd-path 两个补充类在 amadeus-host.css。
 *  组件随 overlay 状态整体卸载 → 每次打开都是干净的输入态,无需重置。 */
import { useEffect, useMemo, useReducer, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { followLink } from './linkNavigation'
import type { LinkRequest } from '@amadeus/lib/linkRequest'
import { chatToastDock } from './lib/chatToastDock'
import { usePageStore } from '@amadeus/store/pageStore'
import { useUiStore } from '@amadeus/store/uiStore'
import { cloudNoticeOwner, cloudWriteWarning, watchCloudLibraryNotices, type CloudWriteWarning } from '@amadeus/lib/cloudLibraryNotice'
import { ConfirmDialog, ViewportLayer } from '@amadeus/components/Dialogs'
import { WikiHoverPreview } from '@amadeus/components/WikiHoverPreview'
import { AskStringHost } from '@amadeus/components/askString'
import { GitCloneHost } from './components/GitCloneDialog'
import { GitAddRemoteHost } from './components/GitAddRemoteDialog'
import { DeleteAssetsHost } from '@amadeus/components/askDeleteAssets'
import { NewDrawingHost } from '@amadeus/components/askNewDrawing'
import { NewNotebookHost } from '@amadeus/components/askNewNotebook'
import { ExportPdfHost } from '@amadeus/notebook/exportPdf'
import { CloudSyncDialogHost } from './components/CloudSyncDialog'
import { SyncRecordsDialogHost } from './sync/SyncRecordList'
import { AutomationBuilderHost } from './amadeusAutomation'
import { SpaceOrganizerHost } from './views/SpaceOrganizer'
import { fdDirOf } from '@amadeus/lib/fd'
import { resolveFileName } from '@amadeus/lib/vaultFiles'
import { parsePdfLinkInner } from '@amadeus-shared/pdfLink'
import { useUiOverlay, type TemplateCtx } from './amadeusOverlayStore'
import { linkTarget, pageKey, resolvePageName } from '@amadeus-shared/links'
import { fuzzyRank } from '@lcl/engine/fuzzy'
import { isImeKeyEvent } from '@lcl/engine/ime'
import { useExitGhost } from '@lcl/engine'
import { openDb, openDrawing, openFile, openNote } from './amadeusNav'
import { WikiLinkMenuHost } from './amadeusLinkMenu'
import { insertTemplate, listTemplates } from './amadeusTemplates'
import { templateFolders } from '@amadeus/plugins/templateHooks'
import { openTagView } from './amadeusPanels'
import { registerMessages, useI18n } from './i18n'
import { useIcsSaveToast } from './stores/icsCalendarStore'
import { useNotifications, type AppNotification } from './stores/notificationStore'
import { windowKind } from './windowKind'
import { saveFailureName, stoppedSaveText, type AmadeusToastDetail } from '@amadeus/unified/writeSafety'

// ⚠️ `amoverlay.noTemplates` 值里的 {{date}} 之类是**给用户看的模板变量**,不是 i18n 占位符 ——
//    这条永远不带 vars 调用(interpolate 无 vars 时原样返回);一旦给它传 vars,`{date}` 会被吃掉。
registerMessages({
  'amoverlay.newNote': { zh: '创建新笔记', en: 'New note' },
  'amoverlay.wikiCreateMsg': { zh: '“{name}” 尚不存在。要在 {dest} 创建吗？', en: '“{name}” does not exist yet. Create it at {dest}?' },
  'amoverlay.create': { zh: '创建', en: 'Create' },
  'amoverlay.templatePlaceholder': { zh: '选择模板…', en: 'Choose a template…' },
  'amoverlay.noTemplates': {
    zh: '还没有模板。把笔记放进智库的 templates/ 文件夹即可，支持 {{date}} {{time}} {{title}} 变量。',
    en: 'No templates yet. Put notes in the templates/ folder of your vault to use them here — the {{date}} {{time}} {{title}} variables are supported.',
  },
  'amoverlay.createTemplatesFolder': { zh: '创建 templates 文件夹', en: 'Create templates folder' },
  'amoverlay.templateCount': { zh: '{n} 个模板', en: '{n} templates' },
  'amoverlay.switcherPlaceholder': { zh: '跳转到笔记…', en: 'Jump to note…' },
  'amoverlay.createNamed': { zh: '新建 “{name}”', en: 'Create “{name}”' },
  'amoverlay.noMatch': { zh: '无匹配笔记', en: 'No matching notes' },
  'amoverlay.resultCount': { zh: '{n} 项', en: '{n} results' },
  'amoverlay.footSelect': { zh: '选择', en: 'Select' },
  'amoverlay.footInsert': { zh: '插入', en: 'Insert' },
  'amoverlay.footOpen': { zh: '打开', en: 'Open' },
  'amoverlay.footClose': { zh: '关闭', en: 'Close' },
})

const baseName = (p: string): string => (p.split(/[\\/]/).pop() ?? p).replace(/\.md$/i, '')

// 首次写失败后编辑器不会再发通知。只更新当前云桥的文字，保留通知编号、队列位置和到期时间。
function updateSaveWarnings(warning: CloudWriteWarning) {
  const owner = cloudNoticeOwner()
  if (!owner) return
  const matches = (n: AppNotification) => n.dedupeScope === owner
  const update = (n: AppNotification) => {
    const name = matches(n) ? saveFailureName(n.dedupeKey) : undefined
    return name == null ? n : { ...n, text: stoppedSaveText(name, warning).slice(0, 500) }
  }
  const { items, queue } = useNotifications.getState()
  if (items.some(matches) || queue.some(matches)) {
    useNotifications.setState({ items: items.map(update), queue: queue.map(update) })
  }
  const { toast, saveFailure } = useUiStore.getState()
  if (toast && saveFailure?.owner === owner) {
    useUiStore.setState({ toast: stoppedSaveText(saveFailure.name, warning) })
  }
}

export function AmadeusOverlays() {
  const vaultSurface = usePageStore((s) => s.vaultSurface)
  // 手机换云桥时，转发壳和 vaultSurface 都可能保持不变。
  const [bridgeVersion, refreshBridge] = useReducer((version: number) => version + 1, 0)
  const [vaultToast, setVaultToast] = useState<string | null>(null)
  useEffect(() => {
    if (vaultSurface !== 'local') return watchCloudLibraryNotices(refreshBridge, setVaultToast, updateSaveWarnings)
  }, [vaultSurface, bridgeVersion])
  const overlay = useUiOverlay((s) => s.overlay)
  const templateCtx = useUiOverlay((s) => s.templateCtx)
  // 停写原因和编辑器的未保存提示可能同时到达，各自到期或撤回。
  const message = useUiStore((s) => s.toast)
  const saveFailure = useUiStore((s) => s.saveFailure)
  const { t } = useI18n()
  const detail = vaultToast && saveFailure && saveFailure.owner === cloudNoticeOwner() && cloudWriteWarning(t)
    ? t('unisave.failed.note', { name: saveFailure.name }) : message
  const toast = vaultToast && message ? `${vaultToast} ${detail}` : vaultToast ?? message
  // 聊天列可见时挂到输入卡上方(走查续六 6.5,见 lib/chatToastDock);每条新吐司查一次落点
  const toastDock = useMemo(() => (toast ? chatToastDock() : null), [toast])
  // 斜杠菜单「模板」经 CustomEvent 解耦触发(vendored MarkdownBlock 不 import 桌面 store)。
  useEffect(() => {
    const onPick = (e: Event): void => {
      const d = (e as CustomEvent<TemplateCtx>).detail
      // 两条坐标制各认一个字段:v3 给 afterId,v4/unified 给 v4Path。只认 afterId 的话,
      // 统一实例发来的事件会被这道门静默丢掉(选择器根本不弹)。
      if (d?.afterId || d?.v4Path) useUiOverlay.getState().openTemplate(d)
    }
    window.addEventListener('amadeus:template-picker', onPick)
    return () => window.removeEventListener('amadeus:template-picker', onPick)
  }, [])
  // 同一解耦模式:编辑器层要给用户提示时发事件(目前用于插件斜杠项失败 —— 第三方代码静默失败会被当成「点了没反应」)。
  useEffect(() => {
    const onToast = (e: Event): void => {
      const d = (e as CustomEvent<Partial<AmadeusToastDetail>>).detail
      if (!d?.text) return
      const name = saveFailureName(d.dedupeKey)
      const owner = name == null ? undefined : cloudNoticeOwner()
      // 带级别 / 动作的(写盘冲突副本、写失败 —— 评审 D-03/D-04)走右上角通知栈:error 常驻到手动关、能挂
      // 「打开副本」。NotificationHost 只挂在主窗(Root / MobileRoot);独立窗 / Mini 卡没有它,退回底部吐司,
      // 文字照样看得见。用户在设置里关掉了通知(notify 回 null)时同样退回吐司 —— 写盘出事不能静默。
      if ((d.level || d.action) && windowKind() === 'main') {
        const id = useNotifications.getState().notify({
          text: d.text, level: d.level, action: d.action, dedupeKey: d.dedupeKey, dedupeScope: owner, inAppOnly: true,
        })
        if (id != null) return
      }
      useUiStore.getState().notify(d.text, owner && name != null ? { owner, name } : undefined)
    }
    window.addEventListener('amadeus:toast', onToast)
    return () => window.removeEventListener('amadeus:toast', onToast)
  }, [])
  // 正文 #标签 胶囊点击(编辑器 tagPill 发事件解耦,L-14)→ 左栏全文搜索按这个标签找。
  useEffect(() => {
    const onOpenTag = (e: Event): void => {
      const tag = (e as CustomEvent<{ tag?: string }>).detail?.tag
      if (typeof tag === 'string' && tag) openTagView(tag)
    }
    window.addEventListener('amadeus:open-tag', onOpenTag)
    return () => window.removeEventListener('amadeus:open-tag', onOpenTag)
  }, [])
  useEffect(() => {
    const onLink = (e: Event): void => {
      if (!e.defaultPrevented && followLink((e as CustomEvent<LinkRequest>).detail)) e.preventDefault()
    }
    window.addEventListener('amadeus:follow-link', onLink)
    return () => window.removeEventListener('amadeus:follow-link', onLink)
  }, [])
  // [[xxx.db]] 点击应用内开 db tab(pageStore 发事件解耦,同模板选择器模式)。
  useEffect(() => {
    const onOpenDb = (e: Event): void => {
      const d = (e as CustomEvent<{ path?: string; newTab?: boolean; split?: boolean }>).detail
      if (typeof d?.path === 'string' && d.path) openDb(d.path, { newTab: d.newTab, split: d.split })
    }
    window.addEventListener('amadeus:open-db', onOpenDb)
    return () => window.removeEventListener('amadeus:open-db', onOpenDb)
  }, [])
  // 引用块的「打开」按钮 ⌘/Ctrl+点击 → 新标签页打开被引用的内容(同 open-db 的事件解耦模式)。
  // ⚠️ 目标名先经 linkTarget() 剥掉 `|别名`/`|120` 与 `#锚点`:嵌入写法里 `![[pic.png|120]]`、
  //    `![[看板.db|宽表]]`、`![[笔记|别名]]` 都很常见,原样拿去解析一律 miss,还会掉进
  //    openWikiLink 的「创建笔记」兜底,弹出「要不要新建 pic.png|120」(Codex 评审实证)。
  // ⚠️ 按钮挂在**所有**嵌入块上(笔记/图片/PDF/DB/画板/插件文件),所以按目标类型分流,
  //    别一律走 openNote —— 否则 .db/.pdf 的 newTab 会被兜底路径静默丢掉,与按钮提示不符。
  useEffect(() => {
    const onOpenNote = (e: Event): void => {
      const d = (e as CustomEvent<{ name?: string; sourcePath?: string; newTab?: boolean }>).detail
      const inner = (d?.name || '').trim()
      const raw = linkTarget(inner)
      if (!raw) return
      const st = usePageStore.getState()
      const src = d?.sourcePath ?? st.activePage ?? undefined
      const newTab = !!d?.newTab
      if (followLink({ inner: inner.split('|')[0], src, newTab })) return
      const page = resolvePageName(raw, st.pages, src)
      if (page) { void openNote(page, { newTab }); return }
      const file = resolveFileName(raw, st.files, src)
      if (file && /\.db$/i.test(file)) { openDb(file, { newTab }); return }
      if (file && /\.pdf$/i.test(file)) {
        const loc = parsePdfLinkInner(inner)?.loc
        openFile(file, { newTab, page: loc?.page, quote: loc?.q })
        return
      }
      // 画板 / 插件文件类型 / 其余附件:openNote 内部按扩展名改道对应视图(newTab 跟着走)。
      if (file) { void openNote(file, { newTab }); return }
      st.openWikiLink(inner, d?.sourcePath) // 完全解析不到 → 老路径(含「要不要创建」确认)
    }
    window.addEventListener('amadeus:open-note', onOpenNote)
    return () => window.removeEventListener('amadeus:open-note', onOpenNote)
  }, [])
  // 新建笔记的导航落点(pageStore.navigateToNote 发事件解耦)。**必须走 openNote 门面**:
  // 直调 loadPage 装的是「活动 scope」,而活动 scope 只跟着编辑器面板走 —— 站在主页/聊天/新标签上
  // 新建时它指着一个后台编辑器 tab,笔记装进看不见的那份 store(当前 view 不跳)还被那个 tab 认领走。
  // preventDefault = 告诉发起方「已接管」,没挂本组件的宿主(台架/单测)自然退回就地装载。
  useEffect(() => {
    const onNav = (e: Event): void => {
      const p = (e as CustomEvent<{ path?: string }>).detail?.path
      if (typeof p !== 'string' || !p) return
      e.preventDefault()
      void openNote(p)
    }
    window.addEventListener('amadeus:navigate-note', onNav)
    return () => window.removeEventListener('amadeus:navigate-note', onNav)
  }, [])
  // [[xxx.pdf]] / [[xxx.pdf#page=N]] 点击应用内打开(pageStore 发事件解耦,同 open-db 模式);由谁打开听「默认打开方式」,落点跟着走。
  useEffect(() => {
    const onOpenPdf = (e: Event): void => {
      const d = (e as CustomEvent<{ path?: string; page?: number; q?: string; newTab?: boolean; split?: boolean }>).detail
      if (typeof d?.path === 'string' && d.path) openFile(d.path, { page: d.page, quote: d.q, newTab: d.newTab, split: d.split })
    }
    window.addEventListener('amadeus:open-pdf', onOpenPdf)
    return () => window.removeEventListener('amadeus:open-pdf', onOpenPdf)
  }, [])
  // [[X.excalidraw]] 点击应用内开白板 tab(pageStore 发事件解耦,同 open-db 模式)。
  useEffect(() => {
    const onOpenDrawing = (e: Event): void => {
      const d = (e as CustomEvent<{ path?: string; newTab?: boolean; split?: boolean }>).detail
      if (typeof d?.path === 'string' && d.path) openDrawing(d.path, { newTab: d.newTab, split: d.split })
    }
    window.addEventListener('amadeus:open-drawing', onOpenDrawing)
    return () => window.removeEventListener('amadeus:open-drawing', onOpenDrawing)
  }, [])
  // `[[图.mindmap.md]]` 之类:名字直接命中库里一份已存在的文件(插件声明的文件类型多为 `.<子类型>.md`,
  // 页面列表里永远查不到)。openFile 会按内置 → 插件 → 系统默认程序依次路由。
  useEffect(() => {
    const onOpenFile = (e: Event): void => {
      const d = (e as CustomEvent<{ path?: string; newTab?: boolean; split?: boolean; handled?: boolean }>).detail
      if (typeof d?.path !== 'string' || !d.path) return
      d.handled = true // 回执:pageStore 据此知道有宿主接了,不用自己回落系统程序
      openFile(d.path, { newTab: d.newTab, split: d.split })
    }
    window.addEventListener('amadeus:open-file', onOpenFile)
    return () => window.removeEventListener('amadeus:open-file', onOpenFile)
  }, [])
  return (
    <>
      {overlay === 'template' && templateCtx && <TemplatePicker ctx={templateCtx} />}
      <WikiCreateConfirm />
      <WikiHoverPreview />
      <WikiLinkMenuHost />
      <AskStringHost />
      <GitCloneHost />
      <GitAddRemoteHost />
      <DeleteAssetsHost />
      <NewDrawingHost />
      <NewNotebookHost />
      <ExportPdfHost />
      <CloudSyncDialogHost />
      <SyncRecordsDialogHost />
      <AutomationBuilderHost />
      {/* ⌘⇧O(命令「切换 Space」)在主页以外弹出的 Space 收纳;只在主窗口(独立窗 / Mini 卡不切 Space) */}
      {windowKind() === 'main' && <SpaceOrganizerHost />}
      {toast && (toastDock ? createPortal(<BottomToast key={toast} text={toast} />, toastDock) : <BottomToast key={toast} text={toast} />)}
    </>
  )
}

/** 未解析 [[链接]] 点击后的创建确认(pendingWikiCreate 驱动):裸名落源笔记 .fd,
 *  带路径按链接原路径,无源落 vault 根。.dialog-* 样式挂在 .am-app 下 → display:contents 载体;
 *  .tangu-lovable = 取色桥,少了它弹窗吃到 html 上钉死的 Origin 色(理由见 askString Host 注释)。 */
function WikiCreateConfirm() {
  const pending = usePageStore((s) => s.pendingWikiCreate)
  const { t } = useI18n()
  if (!pending) return null
  const dest = /[\\/]/.test(pending.name)
    ? `${pending.name.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').replace(/\.md$/i, '')}.md`
    : pending.sourcePath
      ? `${fdDirOf(pending.sourcePath)}/${pending.name}.md`
      : `${pending.name}.md`
  return (
    <div className="am-app tangu-lovable" style={{ display: 'contents' }}>
      <ConfirmDialog
        title={t('amoverlay.newNote')}
        message={t('amoverlay.wikiCreateMsg', { name: pending.name, dest })}
        confirmLabel={t('amoverlay.create')}
        danger={false}
        onConfirm={() => void usePageStore.getState().confirmWikiCreate()}
        onClose={() => usePageStore.getState().cancelWikiCreate()}
      />
    </div>
  )
}

/** 模板选择器:列出 templates/ 下的笔记,选中即插入(替换 {{date}}/{{time}}/{{title}})。 */
function TemplatePicker({ ctx }: { ctx: TemplateCtx }) {
  const pages = usePageStore((s) => s.pages)
  const close = useUiOverlay((s) => s.close)
  const { t } = useI18n()
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  void pages // 订阅 pages 让「创建模板文件夹」后列表随结构刷新
  // 插件声明的模板文件夹(ctx.registerTemplateProcessor 的 folders(),异步):先列宿主自己的,取到再补上。
  const [extraFolders, setExtraFolders] = useState<string[]>([])
  useEffect(() => {
    let live = true
    void templateFolders().then((f) => { if (live && f.length) setExtraFolders(f) })
    return () => { live = false }
  }, [])

  const templates = fuzzyRank(query, listTemplates(extraFolders), (p) => pageKey(p))
  const choose = (i: number): void => {
    const tpl = templates[i] // ⚠️ 别叫 `t`:会遮住上面 useI18n 的翻译函数
    close()
    // 模板可能在列表刷新前被删(readPage 只读、缺文件即抛)——吞掉即可,不留幽灵文件。
    if (tpl) insertTemplate(tpl, ctx).catch(() => { /* ignore */ })
  }
  const onKeyDown = (e: KeyboardEvent): void => {
    if (isImeKeyEvent(e)) return // 组字中的 Enter/↑↓/Esc 归输入法(G4-02)
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, templates.length - 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)) }
    else if (e.key === 'Enter') { e.preventDefault(); choose(active) }
    else if (e.key === 'Escape') { e.preventDefault(); close() }
  }

  return (
    <ViewportLayer className="cmd-overlay" onMouseDown={close}>
      <div className="cmd-panel" onMouseDown={(e) => e.stopPropagation()}>
        <input
          className="cmd-input"
          autoFocus
          placeholder={t('amoverlay.templatePlaceholder')}
          value={query}
          onChange={(e) => { setQuery(e.target.value); setActive(0) }}
          onKeyDown={onKeyDown}
        />
        <div className="cmd-list">
          {templates.map((p, i) => (
            <button key={p} className="cmd-item" data-active={i === active || undefined} onMouseEnter={() => setActive(i)} onClick={() => choose(i)}>
              <span className="cmd-row">
                <span className="cmd-title">{baseName(p)}</span>
                <span className="cmd-path">{p}</span>
              </span>
            </button>
          ))}
          {templates.length === 0 && (
            <div className="cmd-empty">
              {t('amoverlay.noTemplates')}
              <div style={{ marginTop: 10 }}>
                <button className="btn ghost sm" onClick={() => { void usePageStore.getState().createFolder('', 'templates'); close() }}>
                  {t('amoverlay.createTemplatesFolder')}
                </button>
              </div>
            </div>
          )}
        </div>
        <div className="cmd-foot">
          <span><kbd>↑↓</kbd> {t('amoverlay.footSelect')} <kbd>↵</kbd> {t('amoverlay.footInsert')} <kbd>esc</kbd> {t('amoverlay.footClose')}</span>
          <span className="cmd-foot-count">{t('amoverlay.templateCount', { n: templates.length })}</span>
        </div>
      </div>
    </ViewportLayer>
  )
}

/** 插件能在没有全局浮层的窗口导入日历。只接收本窗口未能通过通知栈显示的保存错误。 */
export function IcsSaveToast() {
  const text = useIcsSaveToast()
  return text ? <BottomToast key={text} text={text} /> : null
}

/** 底部居中的轻吐司:进退场是 base.css 的 data-motion="toast"(走查续八 8.5 A),卸载时留替身放完退场。 */
function BottomToast({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement>(null)
  useExitGhost(ref)
  return <div ref={ref} className="amx-toast" data-motion="toast">{text}</div>
}
