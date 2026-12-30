/** 通用「插件文件类型」视图:树上点某个插件声明的文件(如 `.mindmap.md`)在应用内打开。
 *  一个引擎视图类型(amadeus-plugin-file)服务所有插件文件类型 —— 挂载时按 params.filePath 反查已
 *  注册的 FileTypeContribution,调它的 mount(el, { filePath }) 把编辑器画进容器。插件晚于 boot 加载
 *  也没关系(挂载/重渲即查表;fileTypes 变化会触发重挂)。与 AmadeusDrawingView 同一套契约域包裹。 */
import { motionSurface } from '@amadeus/plugins/pluginMotion'
import { useEffect, useRef, useState } from 'react'
import { amadeus } from '../amadeus/api'
import { scopeFileExtension } from '../amadeus/plugins/fileExtension'
import { externalPdfSurface } from '../amadeus/plugins/externalPdfSurface'
import { externalOfficeSurface, releaseExternalSurface } from '../amadeus/plugins/externalOfficeSurface'
import { fileOpenWithSystem, isExternalPluginPath, systemOpener } from '../amadeus/plugins/fileOpenWithSystem'
import { vaultKindOf } from '../amadeus/store/vaultKind'
import { useWorkspace, type ViewProps } from '@lcl/engine'
import { useVisualTheme as useTheme } from '../stores/themeStore'
import { usePageStore, pageStoreFor } from '../amadeus/store/pageStore'
import { usePluginStore, findFileType, fileTypeBaseName, addPluginViewTeardown } from '../amadeus/plugins/pluginStore'
import type { FileGotoTarget, FileTypeContribution } from '../amadeus/plugins/types'
import { createPluginViewSurface } from '../amadeus/plugins/viewSurface'
import { isBuiltinFileType, isOverridableBuiltinType, pluginTakeoverSuffix } from '@amadeus-shared/builtinTypes'
import { openFile } from '../amadeusNav'
import { FILE_VIEW_PARAM, fileMatchViewType } from '../viewFileMatch'
import { registerMessages, useI18n } from '../i18n'
import { useVaultRelParam } from './vaultRelParam'

/** 视图参数 / amadeus:pdf-goto 事件里的落点 → 交给插件的形状(没有合法页码 = 没有落点)。 */
const gotoTarget = (page: unknown, q: unknown): FileGotoTarget | null =>
  typeof page === 'number' && page >= 1 ? { page, ...(typeof q === 'string' && q ? { quote: q } : {}) } : null

registerMessages({
  'pluginfile.noFile': { zh: '未指定文件。', en: 'No file specified.' },
  'pluginfile.noPlugin': { zh: '没有已启用的插件能打开「{file}」。', en: 'No enabled plugin can open "{file}".' },
  'pluginfile.openBuiltin': { zh: '用内置阅读器打开', en: 'Open with the built-in reader' },
  'pluginfile.openSystem': { zh: '用系统程序打开', en: 'Open with the system app' },
  'pluginfile.openPreview': { zh: '用内置预览打开', en: 'Open in the built-in preview' },
  'pluginfile.openSystemFailed': { zh: '系统没能打开这个文件。', en: 'The system could not open this file.' },
})

export function AmadeusPluginFileView({ leaf, extendView }: ViewProps) {
  const { t } = useI18n()
  const filePath = useVaultRelParam(leaf, 'filePath')
  const isExternal = isExternalPluginPath(filePath)
  const mode = useTheme((s) => s.mode)
  // 订阅 fileTypes:插件加载后新注册的类型会触发重渲染 → 从「无人能开」变为正常挂载。
  const fileTypes = usePluginStore((s) => s.fileTypes)
  const resolved = findFileType(fileTypes, filePath) // 引用稳定(=注册时存入的同一对象),effect 不会空转
  // 已经挂着的那份贡献只要还注册着就接着用:「默认打开方式」只管**之后**的打开动作。偏好一改就按新结果换,
  // 会把开着的插件视图当场卸掉,而它可能有没存的改动(Codex 评审 P1)。那份贡献不在表里了(插件停用 /
  // 卸载 / 热换)才重新解析。仪器:e2e:ftoverride 的 T9d。
  const held = useRef<{ path: string; ft: FileTypeContribution } | null>(null)
  const prev = held.current
  const ft = prev && prev.path === filePath && fileTypes.some((o) => o.item === prev.ft) ? prev.ft : resolved
  held.current = ft ? { path: filePath, ft } : null
  // 订阅 vaultRoot:切库(filePath 是 vault 相对路径,换库后同名会指向另一个库)或库首次就绪时重挂 →
  // 插件按新库重读(不存在则显示错误态,不会用旧内容写坏新库);也自愈「库未就绪时先挂 → 读到 null」的启动态(Codex #1)。
  const vaultRoot = usePageStore((s) => s.vaultRoot)
  const hostRef = useRef<HTMLDivElement | null>(null)
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    if (filePath && ft) leaf.setTitle(fileTypeBaseName(filePath, ft.extensions) || ft.title || filePath)
  }, [filePath, ft]) // eslint-disable-line react-hooks/exhaustive-deps

  // 迁移旧标签页:某个文件类型被宿主收编成内置后(如 `.mindmap.md`),布局里存着的
  // `{amadeus-plugin-file, filePath}` 标签页会因 findFileType 被内置闸拒绝而变成「没有已启用的插件能打开」。
  // 认出内置类型就地导航到它自己的视图 —— 用户不该为一次内置化去手动关标签页(Codex)。
  // 可覆盖的内置类型(.pdf)不在此列:它的标签页本来就可以归插件,ft 缺席可能只是插件还没装载完 / 正在热换,
  // 自动换走会把用户开着的插件视图踢成内置的 —— 改在下面的空态里给一个「用内置阅读器打开」。
  useEffect(() => {
    if (filePath && isBuiltinFileType(filePath) && !isOverridableBuiltinType(filePath)) openFile(filePath)
  }, [filePath])

  useEffect(() => {
    const host = hostRef.current
    if (!host || !filePath || !ft) return
    // 每次挂载发一个**新的子容器**:插件普遍裸 createRoot(el) + 微任务延迟 unmount,同一 el 复用会
    // 撞出「重挂建第二个 root + 旧 root 延迟卸载对已摘除节点抛错」(评审 P2)。子容器一次一个,
    // 旧容器随旧 root 的延迟卸载自清自摘,互不相干。
    host.textContent = ''
    const el = document.createElement('div')
    el.className = 'amx-pluginfile-mount'
    el.style.height = '100%' // 插件根(amx-pane)按父高铺满,中间容器不能塌成 auto
    host.appendChild(el)
    // per-view 页表面(scope 化,2026-08-14):这个 tab 拿自己的 pageStore 作用域,与编辑器面板
    // 并存编辑。scope 用 leaf.id 前缀化 —— 与编辑器面板的 scope(裸 leaf.id)同一命名空间但不撞。
    // 吊销双保险:视图卸载走本 effect 的 cleanup;插件禁用走 pluginStore.teardown 的同步吊销
    // (fileTypes 一变 ft 就换 → 本 effect 也会重跑,但那是下一拍,空窗期不能留)。
    const pluginId = usePluginStore.getState().fileTypes.find((o) => o.item === ft)?.pluginId ?? 'unknown'
    const vs = createPluginViewSurface(pluginId, `plug:${leaf.id}`, ft.extensions ?? [])
    // 库外文件按后缀分桥:PDF(源只读 + 批注旁挂文件 + 另存)或 Office 三种(只读,什么都不写)。
    // 其他后缀到不了这里(findFileType 对库外只放行桥服务得了的后缀),兜底给 null,读也读不到。
    const external = isExternal && amadeus
      ? /\.pdf$/i.test(filePath) ? externalPdfSurface(filePath, amadeus)
        : pluginTakeoverSuffix(filePath) ? externalOfficeSurface(filePath, amadeus) : null
      : null
    // file.openWithSystem:只认这一份文件,只在桌面本机库提供。库内库外都走主进程:realpath 后的目标再核后缀
    // (只放 pdf/docx/xlsx/pptx),库内还核目标仍在库根里;系统接受打开才 true。
    const system = fileOpenWithSystem(filePath, isExternal, amadeus ?? {}, vaultKindOf(usePageStore.getState()) === 'local')
    const extension = extendView ? scopeFileExtension(extendView) : null
    const disposeSurface = (): void => { extension?.dispose(); external?.dispose(); system.dispose(); vs.dispose() }
    const dereg = addPluginViewTeardown(pluginId, disposeSurface)
    // 视图内跟车:插件经 surface.loadPage 在本视图里换到另一个同类型文件(或标题栏 renamePage 改名),本 scope
    // 的 activePage 一变,leaf 参数跟着换 —— 否则布局 / 重启还指着旧文件,插件拿 file.filePath 写的也是旧文件。
    // 与工作区 store 层的路径跟随(views/followPathGone.ts)对改名是重叠的,两边写同一个值,幂等。订阅住在主 effect 里与 surface 同源同灭 ——
    // 单独 effect 无条件 pageStoreFor 会在 ft 缺席时凭空造出无人回收的 scope store(评审 P2)。
    const unsub = pageStoreFor(`plug:${leaf.id}`).subscribe((s, prev) => {
      if (prev.activePage === filePath && s.activePage && s.activePage !== filePath) {
        leaf.setParams({ ...leaf.params, filePath: s.activePage })
      }
    })
    // 带落点的打开(`[[x.pdf#page=3]]`、聊天引用,见 amadeusNav.openFile):冷挂载的落点在视图参数里,已开着时
    // 由 amadeus:pdf-goto 送到 —— 两路合成一个 file.onGoto。参数不进本 effect 的依赖:跳一页不该重挂阅读器。
    // 事件从挂载起就听着:插件还没订阅时到的落点先存着(只留最后一个),订阅时补发 —— 阅读器加载中连点两条引用,
    // 后点的那条不能丢(内置阅读器的 pendingGoto 同理,e2e:pdfcite 的 C5)。补发放到微任务里:插件多半在 mount
    // 里先订阅、后建阅读器,当场回调会打在还没建好的东西上。
    let initialGoto = gotoTarget(leaf.params.page, leaf.params.q)
    let pendingGoto = initialGoto
    const gotoSubs = new Set<(target: FileGotoTarget) => void>()
    const deliverGoto = (): void => {
      const target = pendingGoto
      if (!target || !gotoSubs.size) return
      pendingGoto = null
      if (initialGoto) {
        initialGoto = null
        // The link has been handed to the plugin. Space snapshots should restore its tab without replaying it.
        if (!leaf.preview) leaf.setParams({ ...leaf.params, page: undefined, q: undefined })
      }
      for (const cb of [...gotoSubs]) {
        try { cb(target) } catch (e) { console.error('[amadeus] 插件 onGoto 回调抛错', e) }
      }
    }
    const onGotoEvent = (e: Event): void => {
      const d = (e as CustomEvent<{ pdfPath?: string; page?: number; q?: string }>).detail
      const target = d?.pdfPath === filePath ? gotoTarget(d.page, d.q) : null
      if (target) { pendingGoto = target; deliverGoto() }
    }
    window.addEventListener('amadeus:pdf-goto', onGotoEvent)
    const onGoto = (cb: (target: FileGotoTarget) => void): (() => void) => {
      gotoSubs.add(cb)
      queueMicrotask(deliverGoto)
      return () => { gotoSubs.delete(cb) }
    }
    let cleanup: (() => void | Promise<void>) | void
    try {
      motionSurface(el)
      cleanup = ft.mount(el, { filePath, ...(external ? { io: external.io } : {}), surface: vs.surface, onGoto, ...(extension ? { extendView: extension.controller } : {}), ...(system.open ? { openWithSystem: system.open } : {}) })
    } catch (e) {
      console.error('[amadeus] 插件文件视图挂载失败', e)
    }
    const preview = leaf.preview
    // File contributions are allowed to finish their save in async cleanup. Wait while
    // their surface is still live. Do not call a successful cleanup twice on unmount.
    if (preview) preview.beforeLeave = async () => {
      await pageStoreFor(`plug:${leaf.id}`).getState().flushSave(true)
      const finish = cleanup
      if (!finish) return
      await finish()
      cleanup = undefined
      // A successful cleanup can dismantle the view. Remount if the destination fails.
      return () => setRetry(n => n + 1)
    }
    return () => {
      if (preview) delete preview.beforeLeave
      extension?.dispose()
      system.dispose() // 系统打开先于插件清理吊销:清理期间与之后都打不开
      let saving: void | Promise<void> = undefined
      try { saving = cleanup?.() } catch { /* ignore */ }
      window.removeEventListener('amadeus:pdf-goto', onGotoEvent)
      gotoSubs.clear()
      unsub()
      // A file plugin may flush pending edits before returning its mount.
      // Disable still revokes synchronously through addPluginViewTeardown.
      vs.dispose() // Page surfaces still revoke synchronously on every close.
      // 只有库外 PDF 等插件最后一次批注保存再吊销读写口;Office 只读口与系统打开一样关页即吊销(没有要保存的)。
      releaseExternalSurface(filePath, external, saving, dereg)
      // 微任务后再摘容器:插件的延迟 unmount 还要在它身上跑一拍(直接 remove 会让 React 卸到
      // 已摘除的节点上,历史上会抛 removeChild 错)。
      queueMicrotask(() => queueMicrotask(() => el.remove()))
    }
  }, [filePath, isExternal, ft, vaultRoot, retry]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!filePath) return <div className="amx-draw-state">{t('pluginfile.noFile')}</div>
  if (!ft) {
    // 兜底:插件停用 / 卸载后留下的标签页,就地换成内置视图(同一个标签,不另开)。
    const builtinType = isOverridableBuiltinType(filePath) ? fileMatchViewType(filePath) : null
    const param = builtinType ? FILE_VIEW_PARAM[builtinType] : undefined
    return (
      <div className="amx-draw-state">
        {t('pluginfile.noPlugin', { file: filePath })}
        {builtinType && param && (
          <button className="btn ghost sm" onClick={() => { useWorkspace.getState().navigateLeaf(leaf.id, builtinType, { [param]: filePath }) }}>
            {t('pluginfile.openBuiltin')}
          </button>
        )}
        {/* Office 三种没有内置视图:库外就地换成 wsfile 内置预览,库里交系统程序(同「默认打开方式」选「不用插件」的两种退路) */}
        {pluginTakeoverSuffix(filePath) && (isExternal ? (
          <button className="btn ghost sm" onClick={() => { useWorkspace.getState().navigateLeaf(leaf.id, 'wsfile', { path: filePath, name: filePath.split(/[\\/]/).pop() || filePath }) }}>
            {t('pluginfile.openPreview')}
          </button>
        ) : (
          <OpenWithSystemButton filePath={filePath} />
        ))}
      </div>
    )
  }
  return (
    <div
      className="am-app tangu-lovable amx-pane amx-pluginfile"
      data-mode={mode}
      ref={hostRef}
    />
  )
}

/** 插件停用后 Office 空态的「用系统程序打开」:与插件拿到的 file.openWithSystem 同一条主进程口(只在桌面本机库有);
 *  系统没接受就在原地说出来,不吞。 */
function OpenWithSystemButton({ filePath }: { filePath: string }) {
  const { t } = useI18n()
  const [failed, setFailed] = useState(false)
  const open = systemOpener(filePath, false, amadeus ?? {}, vaultKindOf(usePageStore.getState()) === 'local')
  if (!open) return null
  return (
    <>
      <button className="btn ghost sm" onClick={() => { setFailed(false); void open().then((ok) => setFailed(!ok)) }}>
        {t('pluginfile.openSystem')}
      </button>
      {failed && <div role="alert">{t('pluginfile.openSystemFailed')}</div>}
    </>
  )
}
