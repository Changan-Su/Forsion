/**
 * 卸载确认框(10-28 手动卸载规范 A + D):确认之前逐项写清每样东西去哪(回收站 / 归档 / 删除 / 保留 / 暂停),
 * 勾选项挂在对应那行下面、缺省不勾;删了之后 6 秒内能撤销,30 天内能在「设置 › 系统 › 回收站」恢复。
 * Agent / 技能 / 插件三类、名册 / 设置 / 商店三个入口都开这一个框。手机(原生外壳)贴底成半屏。
 */
import { useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Bot, Box, Clock, Cloud, FolderClosed, Loader2, MessageCircle, Package, Pause, SlidersHorizontal, Sparkles, Users, Wrench } from 'lucide-react'
import { DialogFrame } from '@amadeus/components/DialogFrame'
import { registerMessages, translate, useI18n } from '../i18n'
import { useApp } from '../stores/appStore'
import { panelToast } from './PanelNotice'
import { ipcErrorText } from '../ipcError'
import { fmtBytes } from './SyncSetupCard'
import { homeKind, homeTarget, homeVia } from '../services/engine/targets'
import { automationScope } from '../stores/automationStore'
import { isDelegatedAdmin } from '../services/delegatedAdmin'
import { UninstallReasonChips, type LifecycleReason } from './PluginReasons'
import {
  agentUninstallPreview, deleteSkillCatalogEntry, restoreTrashEntry, skillUninstallPreview,
  type AgentUninstallPreview, type SkillUninstallPreview, type TrashEntry,
} from '../services/backendService'

registerMessages({
  'uninstall.trash30': { zh: '回收站 · 30 天', en: 'Trash · 30 days' },
  'uninstall.note': { zh: '30 天内可在「设置 › 回收站」恢复', en: 'Restore within 30 days in Settings › Trash' },
  'uninstall.loading': { zh: '正在清点它留下的东西…', en: 'Checking what it leaves behind…' },
  'uninstall.undo': { zh: '撤销', en: 'Undo' },
  'uninstall.restored': { zh: '已恢复「{name}」', en: 'Restored “{name}”' },
  'uninstall.restoredAs': { zh: '已恢复为「{name}」（原名已被占用）', en: 'Restored as “{name}” (the original name is taken)' },
  'uninstall.restoreFail': { zh: '恢复失败：{e}', en: 'Could not restore: {e}' },
  'uninstall.engineDown': { zh: '本机引擎还没就绪，稍后再卸载。', en: 'The engine on this device is not ready yet. Try uninstalling again in a moment.' },
  'uninstall.reinstalled': { zh: '这个插件又装上了。先卸载新装的那份，再从回收站恢复。', en: 'This plugin is installed again. Uninstall that copy first, then restore it from the Trash.' },
  'uninstall.targetMoved': { zh: '原来的文件夹现在指向别处了，没有恢复进去。', en: 'The original folder now points somewhere else, so nothing was restored into it.' },
  'uninstall.agent.teamBusy': { zh: '它所在的两人团队还有会话在运行，先停掉再删。', en: 'Its two-member team still has a session running. Stop it before deleting.' },
  'uninstall.close': { zh: '关闭', en: 'Close' },
  'uninstall.delete': { zh: '删除', en: 'Delete' },
  'uninstall.keep': { zh: '保留', en: 'Keep' },
  // Agent
  'uninstall.agent.title': { zh: '删除 Agent「{name}」？', en: 'Delete agent “{name}”?' },
  'uninstall.agent.previewFailed': { zh: '无法读取删除清单。请重试后再确认。', en: 'Could not load the deletion details. Retry before confirming.' },
  'uninstall.agent.rulesFailed': { zh: '无法读取自动化规则，未删除 Agent。', en: 'Could not read automation rules. The agent was not deleted.' },
  'uninstall.agent.msg': { zh: '它会从名册和侧栏消失。它留下的东西各自去哪：', en: 'It leaves the roster and the sidebar. Here is where everything it leaves behind goes:' },
  'uninstall.agent.remoteNoUndo': { zh: '远程管理时删除后在这里撤销不了；要恢复，请到那台设备本机的回收站。', en: 'Remote admins can’t undo this here. To restore it, use the trash on that device.' },
  'uninstall.agent.msgCloud': { zh: '会从 Agent 名册移除，历史会话保留（只读）。', en: 'It is removed from the agent roster; past sessions are kept (read-only).' },
  'uninstall.agent.default': { zh: '这是默认 Agent，不能删除。先在名册里把别的 Agent 设为默认。', en: 'This is the default agent, so it cannot be deleted. Make another agent the default in the roster first.' },
  'uninstall.agent.muse': { zh: 'Muse 正在启用，先在「设置 › 后台 Agent」关闭 Muse 再删除。', en: 'Muse is on. Turn it off in Settings › Background agents before deleting it.' },
  'uninstall.agent.files': { zh: '定义、记忆与 Library', en: 'Definition, memory and Library' },
  'uninstall.agent.chats': { zh: '历史私聊 · {n} 条', en: 'Past direct chats · {n}' },
  'uninstall.agent.archived': { zh: '归档（只读）', en: 'Archived (read-only)' },
  'uninstall.agent.deleteChats': { zh: '一并删除这些私聊', en: 'Delete these chats too' },
  'uninstall.agent.cloud': { zh: '云端副本', en: 'Cloud copy' },
  'uninstall.agent.cloudSub': { zh: '其他设备下次同步时移除', en: 'Other devices remove it on their next sync' },
  'uninstall.agent.seat': { zh: '团队「{team}」里的成员位', en: 'Member slot in team “{team}”' },
  'uninstall.agent.leave': { zh: '移出团队', en: 'Leave team' },
  'uninstall.agent.dissolve': { zh: '团队「{team}」', en: 'Team “{team}”' },
  'uninstall.agent.dissolveSub': { zh: '只剩一位成员，团队一起放进回收站', en: 'Only one member would be left, so the team goes to the Trash too' },
  'uninstall.agent.automations': { zh: '用它的自动化 · {n} 个', en: 'Automations using it · {n}' },
  'uninstall.agent.pause': { zh: '暂停', en: 'Pause' },
  'uninstall.agent.done': { zh: '已删除 Agent「{name}」', en: 'Agent “{name}” deleted' },
  // 技能
  'uninstall.skill.title': { zh: '删除技能「{name}」？', en: 'Delete skill “{name}”?' },
  'uninstall.skill.revertTitle': { zh: '把「{name}」还原为内置版本？', en: 'Revert “{name}” to the built-in version?' },
  'uninstall.skill.revertMsg': { zh: '这是你改过的内置技能。删掉改过的这一份，内置版本立刻装回来。', en: 'You edited this built-in skill. Your edited copy is removed and the built-in version comes right back.' },
  'uninstall.skill.revert': { zh: '还原为内置版本', en: 'Revert to built-in' },
  'uninstall.skill.edited': { zh: '你改过的这一份', en: 'Your edited copy' },
  'uninstall.skill.builtin': { zh: '内置版本', en: 'Built-in version' },
  'uninstall.skill.reinstall': { zh: '装回', en: 'Reinstalled' },
  'uninstall.skill.pauseOnly': { zh: '这是随 App 或插件带来的技能，不能删除，可以停用。', en: 'This skill ships with the app or a plugin. It cannot be deleted, but you can pause it.' },
  'uninstall.skill.legacy': { zh: '旧名字的技能是只读的。复制成新名字后再管理。', en: 'Skills with old-style names are read-only. Copy it under a new name to manage it.' },
  'uninstall.skill.folder': { zh: '技能文件夹', en: 'Skill folder' },
  'uninstall.skill.picks': { zh: '选了它的 Agent · {names}', en: 'Agents that picked it · {names}' },
  'uninstall.skill.unpick': { zh: '从清单移除', en: 'Unpick' },
  'uninstall.skill.paused': { zh: '停用名单里的记录', en: 'Its entry in the paused list' },
  'uninstall.skill.pausedSub': { zh: '不然以后同名的新技能一装上就是停用的', en: 'Otherwise a new skill with this name starts paused' },
  'uninstall.skill.clear': { zh: '清掉', en: 'Clear' },
  'uninstall.skill.done': { zh: '已删除技能「{name}」', en: 'Skill “{name}” deleted' },
  'uninstall.skill.reverted': { zh: '「{name}」已还原为内置版本', en: '“{name}” is back to the built-in version' },
  // 插件
  'uninstall.plugin.title': { zh: '卸载插件「{name}」？', en: 'Uninstall plugin “{name}”?' },
  'uninstall.plugin.msg': { zh: '插件会停下、从 Space 和设置里消失。它留下的东西各自去哪：', en: 'The plugin stops and leaves your Spaces and Settings. Here is where everything it leaves behind goes:' },
  'uninstall.plugin.confirm': { zh: '卸载', en: 'Uninstall' },
  'uninstall.plugin.files': { zh: '插件文件', en: 'Plugin files' },
  'uninstall.plugin.settings': { zh: '插件的设置与偏好', en: 'Plugin settings and preferences' },
  'uninstall.plugin.keepSettings': { zh: '保留设置，重装后接着用', en: 'Keep settings for a reinstall' },
  'uninstall.plugin.settingsCloud': { zh: '含同步到账号的那份', en: 'Including the copy synced to your account' },
  'uninstall.plugin.vault': { zh: '智库里的 {folder}/', en: '{folder}/ in your vault' },
  'uninstall.plugin.vaultSub': { zh: '插件替你存的笔记', en: 'Notes this plugin saved for you' },
  'uninstall.plugin.settingsData': { zh: '插件的设置、偏好与数据（{size}）', en: 'Plugin settings, preferences and data ({size})' },
  'uninstall.plugin.dataSub': { zh: '数据是插件自己的草稿和缓存，不在智库里', en: 'The data is the plugin’s own drafts and caches, not in your vault' },
  'uninstall.plugin.settingsDataNoSize': { zh: '插件的设置、偏好与数据', en: 'Plugin settings, preferences and data' },
  'uninstall.plugin.keepSettingsData': { zh: '保留设置和数据，重装后接着用', en: 'Keep settings and data for a reinstall' },
  'uninstall.plugin.moveVault': { zh: '一并移到回收站', en: 'Move to Trash too' },
  'uninstall.plugin.skills': { zh: '它带的技能 · {n} 个', en: 'Skills it ships · {n}' },
  'uninstall.plugin.skillsGo': { zh: '随插件进回收站', en: 'Go with the plugin' },
  'uninstall.plugin.tools': { zh: '它带的引擎插件 · {n} 个', en: 'Engine plugins it ships · {n}' },
  'uninstall.plugin.toolsSub': { zh: '{names}：卸载后 Tangu 不再能用它们的工具', en: '{names}: Tangu can no longer use their tools' },
  'uninstall.plugin.agent': { zh: '它带来的 Agent「{name}」', en: 'Agent it added: “{name}”' },
  'uninstall.plugin.agentSub': { zh: '你和它的私聊还在', en: 'Your chats with it are still there' },
  'uninstall.plugin.done': { zh: '已卸载插件「{name}」', en: 'Plugin “{name}” uninstalled' },
  // 商店版取代了同一个包的旧普通目录:卸商店版时那一行 / 单独清理旧副本的对话框
  'uninstall.plugin.superseded': { zh: '本机旧的本地安装 v{version}', en: 'Older local install v{version} on this device' },
  // 第 2 期第 5 步:叠在两个插件上的拓展(适配拓展)。两个都卸了才跟着进回收站;还剩一个就留着,等它装回来
  'uninstall.plugin.adapterGoes': { zh: '适配拓展「{name}」', en: 'Adapter add-on “{name}”' },
  'uninstall.plugin.adapterGoesSub': { zh: '它叠的两个插件都不在了，跟着一起走', en: 'Neither plugin it sits on is left, so it goes too' },
  'uninstall.plugin.adapterStays': { zh: '适配拓展「{name}」', en: 'Adapter add-on “{name}”' },
  'uninstall.plugin.adapterStaysSub': { zh: '它还叠在「{other}」上：先留着，再装回来就照常用', en: 'It still sits on “{other}”, so it stays and works again once you reinstall' },
  'uninstall.plugin.supersededSub': { zh: '已停用。不一起移走的话，卸掉商店版后它会重新运行', en: 'Turned off. If you keep it, it starts running again once you uninstall the store version' },
  'uninstall.plugin.keepOld': { zh: '保留旧副本', en: 'Keep the old copy' },
  'uninstall.superseded.title': { zh: '把旧的本地安装「{name} v{version}」移到回收站？', en: 'Move the older local install of “{name}” (v{version}) to the Trash?' },
  'uninstall.superseded.msg': { zh: '它现在已停用，商店安装的 v{storeVersion} 不受影响。它留下的东西各自去哪：', en: "It's already turned off, and the store install (v{storeVersion}) isn't affected. Here is where everything it leaves behind goes:" },
  'uninstall.superseded.files': { zh: '插件文件（v{version}）', en: 'Plugin files (v{version})' },
  'uninstall.superseded.settings': { zh: '旧副本的设置与偏好', en: 'Settings and preferences of the old copy' },
  'uninstall.superseded.keepSettings': { zh: '保留设置，留在原处', en: 'Keep its settings where they are' },
  'uninstall.superseded.vaultSub': { zh: '旧副本存的资料', en: 'Files the old copy saved' },
  'uninstall.superseded.confirm': { zh: '移到回收站', en: 'Move to Trash' },
})

export const fmtSize = (b: number): string => (b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(1)} KB` : `${(b / 1048576).toFixed(1)} MB`)

export interface UninstallRow {
  icon: ReactNode
  title: string
  sub?: string
  dest: string
  tone?: 'del' | 'keep'
  /** 挂在这行下面的勾选项;勾上后这行的去向换成 checkedDest。 */
  check?: { key: string; label: string; checkedDest?: string; checkedTone?: 'del' | 'keep' }
}

export function UninstallDialog({ title, message, rows, confirmLabel, note, blocked, loading, reasons, onConfirm, onClose }: {
  title: string
  message?: ReactNode
  rows: UninstallRow[]
  confirmLabel: string
  note?: string
  /** 删不了(默认 Agent、内置技能…):只给关闭。 */
  blocked?: boolean
  loading?: boolean
  /** 画「为什么卸载」那一行可选理由(插件;遥测 v3 plugin_lifecycle.reason),选的随 onConfirm 第二个参数回来。 */
  reasons?: boolean
  onConfirm: (checks: Record<string, boolean>, reason: LifecycleReason | null) => void
  onClose: () => void
}) {
  const { t } = useI18n()
  const [checks, setChecks] = useState<Record<string, boolean>>({})
  const [reason, setReason] = useState<LifecycleReason | null>(null)
  const ic = { size: 15, strokeWidth: 1.8 }
  return createPortal(
    <div className="am-app tangu-lovable" style={{ display: 'contents' }} data-uninstall-dialog>
      <DialogFrame title={title} sheet={!!window.tangu?.mobile} panelClass="un-dlg" onClose={onClose}
        footer={
          <div className="un-foot">
            <span className="un-note">{!blocked && note}</span>
            <div className="dialog-actions">
              <button className="dialog-btn" onClick={onClose}>{t(blocked ? 'uninstall.close' : 'common.cancel')}</button>
              {!blocked && <button className="dialog-btn" data-danger disabled={loading} onClick={() => { onConfirm(checks, reason); onClose() }}>{confirmLabel}</button>}
            </div>
          </div>
        }>
        {message && <div className="dialog-msg">{message}</div>}
        {loading
          ? <div className="un-list"><div className="un-row"><Loader2 {...ic} className="spin" /><div className="un-tx"><small>{t('uninstall.loading')}</small></div></div></div>
          : rows.length > 0 && <div className="un-list">{rows.map((r) => {
            const on = !!(r.check && checks[r.check.key])
            return <div className="un-row" key={r.title} data-un-row={r.check?.key}>
              {r.icon}
              <div className="un-tx">{r.title}{r.sub && <small>{r.sub}</small>}
                {r.check && <label className="dialog-check"><input type="checkbox" checked={on} onChange={(e) => setChecks({ ...checks, [r.check!.key]: e.target.checked })} /><span>{r.check.label}</span></label>}
              </div>
              <span className="un-pill" data-tone={(on ? r.check?.checkedTone : r.tone) || undefined}>{on && r.check?.checkedDest ? r.check.checkedDest : r.dest}</span>
            </div>
          })}</div>}
        {reasons && !blocked && !loading && <UninstallReasonChips value={reason} onChange={setReason} />}
      </DialogFrame>
    </div>,
    document.body,
  )
}

/** 从回收站恢复一条后的刷新:各类接回各自的界面(撤销提示与回收站页共用)。 */
export async function afterRestore(kind: TrashEntry['kind'], desktopExtra?: Record<string, unknown>): Promise<void> {
  const app = useApp.getState()
  if (kind === 'agent') {
    app.refreshAgents()
    void app.refreshSessions(app.cfg).catch(() => {})
    window.dispatchEvent(new Event('forsion:agents-changed'))
    window.tangu?.requestMainAction?.('agents-changed')
  } else if (kind === 'skill') {
    window.tangu?.requestMainAction?.('skills-changed')
  } else if (kind === 'file') {
    // Agent 删掉的文件(delete_path):放回原处就完了,没有要重扫 / 接回的东西
  } else if (desktopExtra?.engine) {
    // 引擎插件(引擎不在时主进程挪的那份):文件夹回来了,让引擎重扫。
    const { rescanPlugins } = await import('../services/backendService')
    await rescanPlugins(homeTarget()).catch(() => {})
  } else {
    // Forsion 插件(主进程恢复):localStorage 偏好由渲染层写回,再重载插件、撤下 / 接回内嵌 Space。
    const prefs = desktopExtra?.prefs
    if (prefs && typeof prefs === 'object') for (const [k, v] of Object.entries(prefs)) { try { if (typeof v === 'string') localStorage.setItem(k, v) } catch { /* 存不下就算了 */ } }
    if (window.amadeus) {
      const [{ reloadPluginsAndAnnounce }, { loadUserSpaces }] = await Promise.all([import('../amadeusPlugins'), import('../userSpaces')])
      await reloadPluginsAndAnnounce().catch(() => {})
      void loadUserSpaces()
    }
    // 内嵌引擎插件:设置先放回、再重扫激活(先激活的话它建的空目录会占住原位,数据落到 -2)。放不回的条目留在回收站里,用户能手动恢复。
    // engineEnabled 是 10-30 之前的条目(卸载时把它们关了),按原样开回来。
    const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
    const { rescanPlugins, setPluginEnabled } = await import('../services/backendService')
    for (const id of strings(desktopExtra?.engineTrash)) await restoreTrashEntry(homeTarget(), id, { rescan: false }).catch(() => {})
    await rescanPlugins(homeTarget()).catch(() => {})
    for (const id of strings(desktopExtra?.engineEnabled)) await setPluginEnabled(homeTarget(), id, true).catch(() => {})
  }
}

/** 恢复一条:Forsion 插件走主进程(它知道笔记库在哪、要重扫插件),其余走引擎。返回恢复后的名字(改名落位时是新名字)。 */
export async function restoreFromTrash(entry: Pick<TrashEntry, 'id' | 'kind' | 'restorer'>): Promise<{ renamedTo?: string }> {
  if (entry.restorer === 'desktop') {
    const r = await window.amadeus!.trashRestore!(entry.id)
    await afterRestore(entry.kind, r.extra)
    return {}
  }
  const r = await restoreTrashEntry(homeTarget(), entry.id)
  await afterRestore(entry.kind)
  // 文件(Agent 删掉的)按落回的完整路径报,看得出放到了哪
  const renamedTo = r.renamed ? (r.slug ?? r.path) : undefined
  return renamedTo ? { renamedTo } : {}
}

/** 恢复失败说人话:重装过的插件、原处上级被换成软链各有一句,其余带原因。 */
export function restoreErrorText(e: unknown): string {
  const m = ipcErrorText(e)
  if (/plugin[-_]reinstalled|installed again/.test(m)) return translate('uninstall.reinstalled')
  if (/restore-target-moved|points somewhere else/.test(m)) return translate('uninstall.targetMoved')
  return translate('uninstall.restoreFail', { e: m })
}

/** 删完的回执:6 秒内点「撤销」原样放回去。设置浮窗里画在面板提示条上,别处走全局通知(panelToast 自己回落)。
 *  没有 trashId(云端 Agent 等)就只报一句。 */
export function notifyUninstalled(text: string, name: string, entry: Pick<TrashEntry, 'id' | 'kind' | 'restorer'> | null): void {
  if (!entry) { panelToast(text); return }
  panelToast(text, false, {
    durationMs: 6000,
    action: {
      label: translate('uninstall.undo'),
      run: () => void restoreFromTrash(entry)
        .then((r) => panelToast(r.renamedTo ? translate('uninstall.restoredAs', { name: r.renamedTo }) : translate('uninstall.restored', { name })))
        .catch((e: unknown) => panelToast(restoreErrorText(e), true)),
    },
  })
}

function validPreview(p: AgentUninstallPreview, slug: string): boolean {
  return p?.slug === slug && typeof p.name === 'string' && (p.blocked === null || ['invalid', 'default', 'muse'].includes(p.blocked))
    && Number.isFinite(p.size) && p.size >= 0 && Number.isInteger(p.chats) && p.chats >= 0 && typeof p.cloud === 'boolean'
    && Array.isArray(p.teams) && p.teams.every((team) => typeof team?.slug === 'string' && typeof team.name === 'string' && typeof team.dissolve === 'boolean')
    && Array.isArray(p.automations) && p.automations.every((rule) => typeof rule?.id === 'string' && typeof rule.desc === 'string')
}

/** 删除 Agent(侧栏 Agent 行、Agents 名册、商店卸载共用)。只要 slug:商店那头只有目录名,名字由预览带回来。 */
export function AgentUninstallDialog({ slug, name: fallbackName, onDone, onClose }: { slug: string; name?: string; onDone?: () => void; onClose: () => void }) {
  const { t } = useI18n()
  const scope = useApp((s) => automationScope(s.cfg, s.authInfo))
  const simple = isDelegatedAdmin() || (homeVia() !== 'unitPage' && homeKind() === 'cloud')
  const [attempt, retry] = useState(0)
  const key = JSON.stringify([scope, slug, simple, attempt])
  const [result, setResult] = useState<{ key: string; preview: AgentUninstallPreview | null }>()
  const pv = result?.key === key ? result.preview : undefined
  const failed = pv === null
  useEffect(() => {
    setResult(undefined)
    if (simple) return
    let live = true
    agentUninstallPreview(homeTarget(), slug).then(
      (r) => { if (live) setResult({ key, preview: validPreview(r, slug) ? r : null }) },
      () => { if (live) setResult({ key, preview: null }) },
    )
    return () => { live = false }
  }, [key, simple, slug])
  const name = pv?.name || fallbackName || slug
  const ic = { size: 15, strokeWidth: 1.8 }
  const rows: UninstallRow[] = !pv || pv.blocked ? [] : [
    { icon: <FolderClosed {...ic} />, title: t('uninstall.agent.files'), sub: fmtSize(pv.size), dest: t('uninstall.trash30') },
    ...(pv.chats ? [{ icon: <MessageCircle {...ic} />, title: t('uninstall.agent.chats', { n: pv.chats }), dest: t('uninstall.agent.archived'), check: { key: 'deleteChats', label: t('uninstall.agent.deleteChats'), checkedDest: t('uninstall.delete'), checkedTone: 'del' as const } }] : []),
    ...(pv.cloud ? [{ icon: <Cloud {...ic} />, title: t('uninstall.agent.cloud'), sub: t('uninstall.agent.cloudSub'), dest: t('uninstall.delete'), tone: 'del' as const }] : []),
    ...pv.teams.map((tm) => tm.dissolve
      ? { icon: <Users {...ic} />, title: t('uninstall.agent.dissolve', { team: tm.name }), sub: t('uninstall.agent.dissolveSub'), dest: t('uninstall.trash30') }
      : { icon: <Users {...ic} />, title: t('uninstall.agent.seat', { team: tm.name }), dest: t('uninstall.agent.leave') }),
    ...(pv.automations.length ? [{ icon: <Clock {...ic} />, title: t('uninstall.agent.automations', { n: pv.automations.length }), sub: pv.automations.map((a) => a.desc).join(t('common.listSep')), dest: t('uninstall.agent.pause') }] : []),
  ]
  const blocked = pv?.blocked
  return <UninstallDialog key={key}
    title={t('uninstall.agent.title', { name })}
    message={failed ? <>{t('uninstall.agent.previewFailed')} <button className="dialog-btn" onClick={() => retry((n) => n + 1)}>{t('common.retry')}</button></>
      : simple ? t('uninstall.agent.msgCloud') : blocked === 'default' ? t('uninstall.agent.default') : blocked === 'muse' ? t('uninstall.agent.muse') : t('uninstall.agent.msg')}
    rows={rows} loading={!simple && pv === undefined} blocked={failed || !!blocked}
    confirmLabel={t('uninstall.delete')} note={isDelegatedAdmin() ? t('uninstall.agent.remoteNoUndo') : simple ? undefined : t('uninstall.note')}
    onConfirm={(checks) => {
      const app = useApp.getState()
      if ((!simple && !pv) || blocked || automationScope(app.cfg, app.authInfo) !== scope) return
      void app.removeAgent(slug, { deleteChats: !!checks.deleteChats })
        // 委托管理员:回收站恢复在那台设备的白名单外 —— 不给「撤销」(删了要恢复,在那台设备本机的回收站里)
        .then((r) => { notifyUninstalled(t('uninstall.agent.done', { name }), name, r.trashId && !isDelegatedAdmin() ? { id: r.trashId, kind: 'agent', restorer: 'engine' } : null); onDone?.() })
        .catch((e: any) => panelToast(e?.message === 'Automation rules file is unreadable' ? t('uninstall.agent.rulesFailed')
          : /run_active/.test(String(e?.message || e)) ? t('uninstall.agent.teamBusy') : String(e?.message || e), true))
    }}
    onClose={onClose}
  />
}

/** 删除技能(设置 › 技能、Agent 的技能页、商店卸载共用)。onDone 在删完之后调(刷新所在列表)。 */
export function SkillUninstallDialog({ skillKey, agentSlug, name: fallbackName, onDone, onClose }: { skillKey: string; agentSlug?: string; name?: string; onDone?: () => void; onClose: () => void }) {
  const { t } = useI18n()
  const [pv, setPv] = useState<SkillUninstallPreview | null>(null)
  const [err, setErr] = useState('')
  useEffect(() => {
    let live = true
    skillUninstallPreview(homeTarget(), skillKey, agentSlug).then((r) => { if (live) setPv(r) }, (e: any) => { if (live) setErr(String(e?.message || e)) })
    return () => { live = false }
  }, [skillKey, agentSlug])
  const name = pv?.name || fallbackName || ''
  const ic = { size: 15, strokeWidth: 1.8 }
  const revert = pv?.mode === 'restore-builtin'
  const rows: UninstallRow[] = !pv || pv.mode === 'pause' || pv.mode === 'none' ? [] : revert ? [
    { icon: <FolderClosed {...ic} />, title: t('uninstall.skill.edited'), sub: fmtSize(pv.size), dest: t('uninstall.trash30') },
    { icon: <Sparkles {...ic} />, title: t('uninstall.skill.builtin'), dest: t('uninstall.skill.reinstall'), tone: 'keep' },
  ] : [
    { icon: <FolderClosed {...ic} />, title: t('uninstall.skill.folder'), sub: fmtSize(pv.size), dest: t('uninstall.trash30') },
    ...(pv.picks.length ? [{ icon: <Bot {...ic} />, title: t('uninstall.skill.picks', { names: pv.picks.map((p) => p.name).join(t('common.listSep')) }), dest: t('uninstall.skill.unpick') }] : []),
    ...(pv.disabled ? [{ icon: <Pause {...ic} />, title: t('uninstall.skill.paused'), sub: t('uninstall.skill.pausedSub'), dest: t('uninstall.skill.clear') }] : []),
  ]
  const blocked = !!err || pv?.mode === 'pause' || pv?.mode === 'none'
  return <UninstallDialog
    title={t(revert ? 'uninstall.skill.revertTitle' : 'uninstall.skill.title', { name })}
    message={err || (pv?.mode === 'pause' ? t('uninstall.skill.pauseOnly') : pv?.mode === 'none' ? t('uninstall.skill.legacy') : revert ? t('uninstall.skill.revertMsg') : undefined)}
    rows={rows} loading={!pv && !err} blocked={blocked}
    confirmLabel={t(revert ? 'uninstall.skill.revert' : 'uninstall.delete')} note={t('uninstall.note')}
    onConfirm={() => {
      const app = useApp.getState()
      void deleteSkillCatalogEntry(homeTarget(), skillKey, agentSlug)
        .then((r) => {
          notifyUninstalled(t(revert ? 'uninstall.skill.reverted' : 'uninstall.skill.done', { name }), name, r.trashId ? { id: r.trashId, kind: 'skill', restorer: 'engine' } : null)
          window.tangu?.requestMainAction?.('skills-changed')
          onDone?.()
        })
        .catch((e: any) => panelToast(String(e?.message || e), true))
    }}
    onClose={onClose}
  />
}

/** 卸载插件(Forsion 插件与引擎插件;设置页与商店共用)。框只收集选择,真正的卸载(停内嵌引擎插件、重载、重扫)由调用方做。
 *  vaultFolder:库里的工作文件夹(pluginStore.pluginVaultFolder 算出,库里没有就不传);skills / agents:捆绑包里带的。 */
export function PluginUninstallDialog({ name, warning, vaultFolder, cloudData, dataBytes, skills = 0, tools = [], agents = [], superseded, adapters = [], onConfirm, onClose }: {
  name: string
  /** 还有别的插件依赖它时的提醒,排在正文前面。 */
  warning?: string
  vaultFolder?: string | null
  /** 这个插件的数据正随账号同步(pluginDataSyncOn):不留设置时云端那份也清。 */
  cloudData?: boolean
  /** 插件数据文件夹(ctx.storage)的字节数:>0 时设置那一行连数据一起说(带大小),保留 / 进回收站跟设置同一个勾。
   *  null = 这次卸载会连数据一起挪、但大小还没量出来(照样说「与数据」,不带大小);undefined / 0 = 不提数据。 */
  dataBytes?: number | null
  skills?: number
  /** 带工具和技能的拓展(装载器报了 addonEngineHalf)带的引擎插件(tangu-plugins/ 下):跟着插件文件进回收站、引擎随即不再点它的名。
   *  只给这种拓展列:普通捆绑包的引擎插件由引擎自己管启停,这一行的说法对它不成立。 */
  tools?: string[]
  agents?: string[]
  /** 这份商店安装取代的旧普通目录(AmadeusPlugin.supersedes):缺省一起进回收站,勾「保留旧副本」才留下(留下就是重新运行它)。 */
  superseded?: { version: string } | null
  /** 叠在它上面的适配拓展(第 2 期第 5 步,control.ts adapterUninstallPlan):goes = 两个原插件都不在了,跟着进回收站;
   *  否则留着(写它还叠在哪一个上)。调用方按同一份计划把 goes 的那几个交给 uninstallForsionPlugin。 */
  adapters?: { name: string; goes: boolean; other?: string }[]
  /** reason:用户在框里选的卸载理由(可不选 = 不带);调用方原样交给 pluginUninstall,随 plugin_lifecycle 报。 */
  onConfirm: (opts: { keepSettings: boolean; moveVault: boolean; keepOld: boolean; reason?: LifecycleReason }) => void
  onClose: () => void
}) {
  const hasData = dataBytes === null || (typeof dataBytes === 'number' && dataBytes > 0)
  const { t } = useI18n()
  const ic = { size: 15, strokeWidth: 1.8 }
  const rows: UninstallRow[] = [
    { icon: <Box {...ic} />, title: t('uninstall.plugin.files'), dest: t('uninstall.trash30') },
    { icon: <SlidersHorizontal {...ic} />, title: hasData ? (dataBytes ? t('uninstall.plugin.settingsData', { size: fmtBytes(dataBytes) }) : t('uninstall.plugin.settingsDataNoSize')) : t('uninstall.plugin.settings'),
      ...(cloudData ? { sub: t('uninstall.plugin.settingsCloud') } : hasData ? { sub: t('uninstall.plugin.dataSub') } : {}),
      dest: t('uninstall.trash30'), check: { key: 'keepSettings', label: t(hasData ? 'uninstall.plugin.keepSettingsData' : 'uninstall.plugin.keepSettings'), checkedDest: t('uninstall.keep'), checkedTone: 'keep' } },
    ...(vaultFolder ? [{ icon: <FolderClosed {...ic} />, title: t('uninstall.plugin.vault', { folder: vaultFolder }), sub: t('uninstall.plugin.vaultSub'), dest: t('uninstall.keep'), tone: 'keep' as const, check: { key: 'moveVault', label: t('uninstall.plugin.moveVault'), checkedDest: t('uninstall.trash30') } }] : []),
    ...(tools.length ? [{ icon: <Wrench {...ic} />, title: t('uninstall.plugin.tools', { n: tools.length }), sub: t('uninstall.plugin.toolsSub', { names: tools.join(t('common.listSep')) }), dest: t('uninstall.plugin.skillsGo') }] : []),
    ...(skills ? [{ icon: <Sparkles {...ic} />, title: t('uninstall.plugin.skills', { n: skills }), dest: t('uninstall.plugin.skillsGo') }] : []),
    ...agents.map((a) => ({ icon: <Bot {...ic} />, title: t('uninstall.plugin.agent', { name: a }), sub: t('uninstall.plugin.agentSub'), dest: t('uninstall.keep'), tone: 'keep' as const })),
    ...(superseded ? [{ icon: <Package {...ic} />, title: t('uninstall.plugin.superseded', { version: superseded.version }), sub: t('uninstall.plugin.supersededSub'), dest: t('uninstall.trash30'), check: { key: 'keepOld', label: t('uninstall.plugin.keepOld'), checkedDest: t('uninstall.keep'), checkedTone: 'keep' as const } }] : []),
    ...adapters.map((a) => (a.goes
      ? { icon: <Package {...ic} />, title: t('uninstall.plugin.adapterGoes', { name: a.name }), sub: t('uninstall.plugin.adapterGoesSub'), dest: t('uninstall.trash30') }
      : { icon: <Package {...ic} />, title: t('uninstall.plugin.adapterStays', { name: a.name }), sub: t('uninstall.plugin.adapterStaysSub', { other: a.other ?? '' }), dest: t('uninstall.keep'), tone: 'keep' as const })),
  ]
  return <UninstallDialog
    title={t('uninstall.plugin.title', { name })} message={warning ? `${warning} ${t('uninstall.plugin.msg')}` : t('uninstall.plugin.msg')} rows={rows}
    confirmLabel={t('uninstall.plugin.confirm')} note={t('uninstall.note')} reasons
    onConfirm={(checks, reason) => onConfirm({ keepSettings: !!checks.keepSettings, moveVault: !!checks.moveVault, keepOld: !!checks.keepOld, ...(reason ? { reason } : {}) })}
    onClose={onClose}
  />
}

/** 把被商店安装取代的旧普通目录(已停用)移到回收站:设置页「旧的本地安装」一节。去向同卸载插件(10-28 规范),
 *  只是标题 / 正文说清这是旧副本、商店那份不受影响。框只收集选择,真正去挪的是 pluginUninstall.cleanupSupersededCopy。 */
export function SupersededCleanupDialog({ name, version, storeVersion, vaultFolder, onConfirm, onClose }: {
  name: string
  version: string
  storeVersion: string
  vaultFolder?: string | null
  onConfirm: (opts: { keepSettings: boolean; moveVault: boolean }) => void
  onClose: () => void
}) {
  const { t } = useI18n()
  const ic = { size: 15, strokeWidth: 1.8 }
  const rows: UninstallRow[] = [
    { icon: <Box {...ic} />, title: t('uninstall.superseded.files', { version }), dest: t('uninstall.trash30') },
    { icon: <SlidersHorizontal {...ic} />, title: t('uninstall.superseded.settings'), dest: t('uninstall.trash30'), check: { key: 'keepSettings', label: t('uninstall.superseded.keepSettings'), checkedDest: t('uninstall.keep'), checkedTone: 'keep' } },
    ...(vaultFolder ? [{ icon: <FolderClosed {...ic} />, title: t('uninstall.plugin.vault', { folder: vaultFolder }), sub: t('uninstall.superseded.vaultSub'), dest: t('uninstall.keep'), tone: 'keep' as const, check: { key: 'moveVault', label: t('uninstall.plugin.moveVault'), checkedDest: t('uninstall.trash30') } }] : []),
  ]
  return <UninstallDialog
    title={t('uninstall.superseded.title', { name, version })} message={t('uninstall.superseded.msg', { storeVersion })} rows={rows}
    confirmLabel={t('uninstall.superseded.confirm')} note={t('uninstall.note')}
    onConfirm={(checks) => onConfirm({ keepSettings: !!checks.keepSettings, moveVault: !!checks.moveVault })}
    onClose={onClose}
  />
}
