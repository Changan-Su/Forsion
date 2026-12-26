/** Automation contributes data and actions to the native Workspace View. It does not draw another sidebar. */
import { useWorkspace } from '@lcl/engine'
import { usePluginStore } from '../../amadeus/plugins/pluginStore'
import type { ListItem } from '../../amadeus/plugins/types'
import type { HostListSource } from '../../amadeus/plugins/pluginText'
import { translate as t } from '../../i18n'
import { useApp } from '../../stores/appStore'
import { homeAgentDefs, subscribeHomeAgents } from '../../stores/homeCatalog'
import { notifyApp } from '../../stores/notificationStore'
import { windowKind } from '../../windowKind'
import { automationScope, useAutomation, type AutomationSel } from '../../stores/automationStore'
import type { MuseTriggerInfo } from '../../types'
import { deleteMuseTrigger, saveMuseTrigger, saveSpecialConfig, deleteAgentScheduleEntry, saveAgentScheduleEntry } from '../../services/backendService'
import { museSettingTelemetry } from '../../telemetrySend'
import { actionsText, condText, isFinishedTrigger, ruleState, triggerToUpsert, type RuleState } from './lib'
import './messages'
import { homeTarget } from '../../services/engine/targets'
import { ruleSourceSearchText } from './pluginTemplates'

import { AUTOMATION_WORKSPACE_MODE } from '../workspaceMode'
export { AUTOMATION_WORKSPACE_MODE }
const keyOf = (sel: AutomationSel | null): string | null => sel ? JSON.stringify(sel) : null
const retryKey = 'retry-rules'
const openDetail = () => useWorkspace.getState().openView('automation-detail', {}, 'main')
/** 回首页:取消选中、关掉画布(setSel 自带离开闸:有没保存的修改先问,答「否」就留在画布)。 */
const goHome = (): void => { useAutomation.getState().setSel(null); openDetail() }
const mutate = async (run: () => Promise<unknown>): Promise<boolean> => {
  try { await run(); useAutomation.getState().bump(); return true }
  catch (error) { useApp.getState().toast(String(error instanceof Error ? error.message : error), true); return false }
}
/** Engine deletes are hard deletes, so nothing is sent at once: the row hides, the selection drops if it pointed
 *  there, and an "Deleted · Undo" receipt shows. The real delete runs when that receipt leaves the screen without
 *  Undo — so its UNDO_MS only starts once it is actually visible and pauses on hover (U-03 plan M). Quitting before
 *  then just keeps the row, which is the safe way to fail. A failed delete toasts and the row comes back.
 *  onDeleted runs after a successful delete, before the row leaves the pending set, so a caller holding its own
 *  copy of the list (MuseView) drops it without the row flashing back. */
const UNDO_MS = 5000
/** How long a successful delete keeps its row hidden. Covers views that poll on their own clock (MuseView, ~4s)
 *  without hiding for good: a rule restored from a backup or another backend with the same id shows up again. */
const TOMBSTONE_MS = 60_000
const pendingDeletes = new Set<string>()
const deletedAt = new Map<string, number>()
const hiddenKey = (key: string): boolean => pendingDeletes.has(key) || Date.now() - (deletedAt.get(key) ?? -Infinity) < TOMBSTONE_MS
export const isPendingDelete = (sel: AutomationSel): boolean => hiddenKey(keyOf(sel)!)
export function deleteWithUndo(sel: AutomationSel, name: string, run: () => Promise<unknown>, onDeleted?: () => void): void {
  const key = keyOf(sel)!
  if (hiddenKey(key)) return
  // Only the main window mounts the notification stack (Root's NotificationHost). Elsewhere (a detached or mini
  // window) the receipt would never be drawn, so there is no Undo to offer: ask first and delete at once instead.
  const withReceipt = windowKind() === 'main'
  if (!withReceipt && !window.confirm(t('automation.deleteConfirm', { name }))) return
  pendingDeletes.add(key)
  const store = useAutomation.getState()
  if (keyOf(store.sel) === key) store.setSel(null)
  store.bump()
  const settle = () => { pendingDeletes.delete(key); useAutomation.getState().bump() }
  let decided = false
  const commit = () => {
    if (decided) return
    decided = true
    void mutate(run).then((ok) => { if (ok) { deletedAt.set(key, Date.now()); onDeleted?.() } }).finally(settle)
  }
  if (!withReceipt) { commit(); return }
  const shown = notifyApp({ text: t('automation.deleted', { name }), level: 'info', dedupeKey: `automation.delete:${key}`,
    receipt: true, durationMs: UNDO_MS, onClose: commit,
    action: { label: t('automation.undo'), run() { if (!decided) { decided = true; settle() } } } })
  if (!shown) setTimeout(commit, UNDO_MS) // 没有通知栈可挂(不该发生):照旧给出撤销时长再删
}
/** Only user actions come here: `observe: false` is the one way an observing rule goes live. */
export const saveRuleState = (tr: MuseTriggerInfo, next: RuleState): Promise<boolean> => mutate(() => saveMuseTrigger(homeTarget(), {
  ...triggerToUpsert(tr), actor: 'user', ...(next === 'off' ? { enabled: false } : { enabled: true, observe: next === 'observe' }),
}))
const RULE_STATE_LABEL: Record<RuleState, string> = { off: 'automation.ux.off', observe: 'automation.ux.observing', on: 'automation.ux.on' }

let readers = 0
let stopPolling: (() => void) | undefined
/** Shared polling survives a hidden sidebar; each mounted consumer releases its subscription. */
export function subscribeAutomation(cb: () => void): () => void {
  const off = useAutomation.subscribe(cb)
  const offAgents = subscribeHomeAgents(cb) // 自动化是本端的:焦点在我的电脑时也按本端的 Agent 目录
  if (readers++ === 0) {
    const refresh = () => void useAutomation.getState().refresh(useApp.getState().cfg)
    const offState = useAutomation.subscribe((s, p) => { if (s.refreshNonce !== p.refreshNonce) refresh() })
    const offConfig = useApp.subscribe((s, p) => {
      if (s.cfg !== p.cfg || (s.authInfo !== p.authInfo && automationScope(s.cfg, s.authInfo) !== automationScope(p.cfg, p.authInfo))) refresh()
    })
    const timer = setInterval(refresh, 8000)
    stopPolling = () => { clearInterval(timer); offState(); offConfig() }
    refresh()
  }
  return () => { off(); offAgents(); if (--readers === 0) { stopPolling?.(); stopPolling = undefined } }
}

export const automationListSource: HostListSource = {
  id: 'rules', get title() { return t('space.automation') }, search: true,
  activeKey: () => useAutomation.getState().builder ? null : keyOf(useAutomation.getState().sel),
  subscribe: subscribeAutomation,
  items(filter) {
    const state = useAutomation.getState(), defs = homeAgentDefs()
    const q = filter?.query?.trim().toLowerCase()
    const rows: Array<ListItem & { category: string; searchText?: string }> = state.triggers.map((tr) => ({
      key: keyOf({ kind: 'trigger', triggerId: tr.id })!, title: tr.desc, icon: 'today',
      category: isFinishedTrigger(tr) ? 'finished' : tr.cond.type === 'manual' ? 'buttons' : 'rules',
      hint: t(isFinishedTrigger(tr) ? 'automation.finished' : RULE_STATE_LABEL[ruleState(tr)]),
      searchText: `${condText(t, tr.cond)} ${actionsText(t, defs, tr)}${ruleSourceSearchText(tr)}`,
    }))
    for (const schedule of state.schedules) for (const en of schedule.entries) {
      if (en.date && en.prompt) rows.push({ key: keyOf({ kind: 'schedule', slug: schedule.slug, rowId: en.id })!,
        title: en.name, icon: 'calendar', category: 'schedules', searchText: schedule.name,
        hint: t(en.auto ? 'automation.ux.on' : 'automation.ux.off') })
    }
    // 12-05 史官退场:「史官记忆维护」那一行并进卜算子(记忆补记归它,详情页里一起看);旧的 {kind:'historian'} 选中项落到同一张卡
    if (!globalThis.window?.tangu?.automationActions) rows.push({ key: keyOf({ kind: 'muse' })!, title: t('automation.muse.title'), icon: 'sparkles', category: 'system', hint: t(state.specialCfg?.muse.enabled ? 'automation.ux.on' : 'automation.ux.off') })
    const visible = rows.filter((row) => !hiddenKey(row.key) && (!filter?.group ? q || row.category !== 'finished' : row.category === filter.group)
      && (!q || `${row.title} ${row.searchText || ''}`.toLowerCase().includes(q)))
    if (state.rulesFailed && filter?.group !== 'system' && filter?.group !== 'schedules') {
      visible.unshift({ key: retryKey, category: 'rules', title: t('automation.ux.loadError'), hint: t('common.retry') })
    }
    return visible
  },
  groups: () => ['rules', 'buttons', 'schedules', 'system', 'finished'].map((key) => ({ key,
    title: t(key === 'rules' ? 'automation.ux.myWorkflows' : key === 'finished' ? 'automation.finished' : `automation.group.${key}`),
    count: automationListSource.items({ group: key }).filter((row) => row.key !== retryKey).length,
  })).filter((group) => group.count > 0 || group.key === 'rules')
    .map((group) => useAutomation.getState().rulesFailed && group.key !== 'system' && group.key !== 'schedules'
      ? { ...group, count: undefined } : group),
  open(item) {
    if (item.key === retryKey) return useAutomation.getState().refresh(useApp.getState().cfg)
    useAutomation.getState().setSel(JSON.parse(item.key)); openDetail()
  },
  actions: [
    // 11-22 方案 A:首页(Muse 建议 + 模板)就是「新建」页,像 ChatGPT 的「+ 新建任务」;从空白开始点页里的「自定义流程」
    { id: 'new', get label() { return t('automation.new') }, run() { goHome() } },
  ],
  itemMenu(item) {
    if (item.key === retryKey || globalThis.window?.tangu?.automationActions?.length === 0) return []
    const sel = JSON.parse(item.key) as AutomationSel, state = useAutomation.getState(), cfg = useApp.getState().cfg
    if (sel.kind === 'trigger') {
      const tr = state.triggers.find((r) => r.id === sel.triggerId)
      if (!tr) return []
      return [
        { id: 'edit', label: t('common.edit'), run() { state.openBuilder(tr.id); openDetail() } },
        { id: 'toggle', label: t(tr.enabled ? 'automation.ux.pause' : tr.observe ? 'automation.ux.observe' : 'automation.ux.enable'), run() { void saveRuleState(tr, tr.enabled ? 'off' : tr.observe ? 'observe' : 'on') } },
        ...(tr.observe ? [{ id: 'enable', label: t('automation.ux.enable'), run() { void saveRuleState(tr, 'on') } }] : []),
        { id: 'delete', label: t('common.delete'), danger: true, run() { deleteWithUndo(sel, tr.desc, () => deleteMuseTrigger(homeTarget(), tr.id)) } },
      ]
    }
    if (sel.kind === 'schedule') {
      const en = state.schedules.find((s) => s.slug === sel.slug)?.entries.find((e) => e.id === sel.rowId)
      if (!en) return []
      return [
        { id: 'toggle', label: t(en.auto ? 'automation.ux.pause' : 'automation.ux.enable'), run() { void mutate(() => saveAgentScheduleEntry(homeTarget(), sel.slug, { id: en.id, name: en.name, date: en.date, repeat: en.repeat, auto: !en.auto, prompt: en.prompt, description: en.description, todo: en.todo })) } },
        { id: 'delete', label: t('common.delete'), danger: true, run() { deleteWithUndo(sel, en.name, () => deleteAgentScheduleEntry(homeTarget(), sel.slug, en.id)) } },
      ]
    }
    // ⚠️ 只切卜算子:historian 的开关键会被引擎镜像成记忆补记 / 摘要 / 标题三样(那些在 设置 › 记忆)
    const config = sel.kind === 'muse' ? state.specialCfg?.muse : undefined
    return config ? [{ id: 'toggle', label: t(config.enabled ? 'automation.ux.pause' : 'automation.ux.enable'),
      run() { void mutate(() => saveSpecialConfig(homeTarget(), { muse: { ...config, enabled: !config.enabled } }).then((r) => { museSettingTelemetry({ enabled: !config.enabled }); return r })) } }] : []
  },
}

export function registerAutomationListSource(): void {
  usePluginStore.setState((s) => ({ listSources: [...s.listSources.filter((source) => !(source.pluginId === 'automation' && source.item.id === 'rules')),
    { pluginId: 'automation', item: automationListSource }] }))
}
