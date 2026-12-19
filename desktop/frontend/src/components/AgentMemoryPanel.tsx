import React, { useEffect, useRef, useState } from 'react'
import { pluginSourceTag } from './memoryProvenance'
import { usePluginStore } from '../amadeus/plugins/pluginStore'
import { pluginDisplayName } from '../amadeus/plugins/display'
import { useApp } from '../stores/appStore'
import { Eraser, Loader2, Pencil, Plus, RefreshCw, Search } from 'lucide-react'
import {
  forgetAgentMemorySource,
  getAgentMemorySnapshot, putAgentMemory, mutateAgentMemoryEntry, listAgentMemoryRevisions, restoreAgentMemory,
  getAgentMemoryDream, configureAgentMemoryDream, startAgentMemoryDream, cancelAgentMemoryDream,
  getAgentMemoryLayers, runAgentMemoryOrganize, undoAgentMemoryOrganize, pinAgentMemoryEntry,
  type AgentMemorySnapshot, type AgentMemoryRevision, type AgentMemoryDream, type AgentMemoryDreamConfig, type AgentMemoryLayers,
} from '../services/backendService'
import { stripMark } from '../../../../tangu-agent/src/contracts/entryMark'
import { DetailTopics, OrganizeBar, PinButton, organizeOutcomeText } from './MemoryLayers'
import { registerMessages, useI18n } from '../i18n'
import { formatDateTime } from '../format/time'
import type { TanguDesktopConfig } from '../types'
import { homeTarget, connectionKey } from '../services/engine/targets'
import { AppliesToSelect, deviceTagsOf, ScopedText, splitScoped } from './DeviceScope'
import type { AppliesTo } from '../../../../tangu-agent/src/contracts/deviceTags'
import { MEMORY_FORGET_REASONS, type MemoryForgetReason } from '../../../../tangu-agent/src/contracts/clientTypes'
import { ReasonPrompt, canShareOriginal, sendOriginal, type ShareConsent } from './FeedbackReasons'

registerMessages({
  'agentMemory.search': { zh: '搜索记忆', en: 'Search memory' },
  'agentMemory.noMatches': { zh: '没有匹配的记忆', en: 'No matching memories' },
  'agentMemory.entries': { zh: '{count} 条记忆', en: 'Memory entries: {count}' },
  'agentMemory.empty': { zh: '这个 Agent 还没有长期记忆。', en: 'This Agent has no long-term memory yet.' },
  'agentMemory.unavailable': { zh: '记忆暂不可用', en: 'Memory unavailable' },
  'agentMemory.loading': { zh: '正在读取记忆…', en: 'Loading memory…' },
  'agentMemory.reload': { zh: '刷新', en: 'Refresh' },
  'agentMemory.pluginSource': { zh: '插件「{name}」在这份记忆里记下的 {n} 条(含详情和归档)', en: '{n} entries the {name} plugin recorded in this memory (including details and archive)' },
  'agentMemory.pluginSourceUnknown': { zh: '一个已停用或卸载的插件({name})在这份记忆里记下的 {n} 条', en: '{n} entries a disabled or removed plugin ({name}) recorded in this memory' },
  'agentMemory.pluginSourceClear': { zh: '清掉这个插件记下的', en: 'Clear what this plugin recorded' },
  'agentMemory.pluginSourceCleared': { zh: '清掉了 {n} 条', en: 'Cleared {n} entries' },
  'agentMemory.pluginSourcePartial': { zh: '清掉了 {n} 条,{failed} 条没清掉,稍后再试', en: 'Cleared {n} entries; {failed} could not be cleared. Try again later.' },
  'agentMemory.pluginSourceShared': { zh: '这个 Agent 共用默认 Agent 的记忆,不在这里清', en: 'This agent shares the default agent’s memory, so nothing is cleared here' },
  'agentMemory.pluginSourceLocalOnly': { zh: '只能在这台电脑上清', en: 'This can only be cleared on this computer' },
  'agentMemory.version': { zh: '版本', en: 'Version' },
  'agentMemory.source.explicit': { zh: '明确记住', en: 'Explicit memory' },
  'agentMemory.source.historian': { zh: '对话提取', en: 'Conversation extraction' },
  'agentMemory.source.dream': { zh: '记忆整理', en: 'Memory maintenance' },
  'agentMemory.source.sync': { zh: '同步', en: 'Sync' },
  'agentMemory.source.manual': { zh: '手动编辑', en: 'Manual edit' },
  'agentMemory.source.restore': { zh: '版本恢复', en: 'Revision restore' },
  'agentMemory.source.migration': { zh: '旧版迁移', en: 'Legacy migration' },
  'agentMemory.source.external-edit': { zh: '文件编辑', en: 'File edit' },
  'agentMemory.source': { zh: '来源与证据', en: 'Source and evidence' },
  'agentMemory.forgetHint': { zh: '遗忘会移出活跃记忆，并阻止旧同步恢复；原文仍保留在版本历史中供审计，不是物理擦除。', en: 'Forget removes active memory and prevents old sync data from restoring it. Source text remains in revision history for auditing; it is not physically erased.' },
  'agentMemory.sharedHint': { zh: '此 Agent 已明确共享默认 Agent 的记忆与整理设置。编辑、整理、遗忘和恢复会影响共享记忆；历史搜索仍只限此 Agent。', en: 'This Agent explicitly shares the default Agent’s memory and maintenance settings. Editing, maintenance, forgetting and restoring affect shared memory. History search stays scoped to this Agent.' },
  'agentMemory.forget': { zh: '遗忘', en: 'Forget' },
  'agentMemory.edit': { zh: '编辑', en: 'Edit' },
  'agentMemory.add': { zh: '添加记忆', en: 'Add memory' },
  'agentMemory.fact': { zh: '要记住的事实', en: 'Fact to remember' },
  'agentMemory.saved': { zh: '记忆已更新', en: 'Memory updated' },
  'agentMemory.error': { zh: '操作失败，请刷新后重试。', en: 'The operation failed. Refresh and try again.' },
  'agentMemory.cloudHint': { zh: '这里的修改会同步回桌面；两边同时改时按条合并。', en: 'Changes here sync back to desktop. If both sides change, entries are merged one by one.' },
  'agentMemory.unsupported': { zh: '后端尚不支持版本化记忆，请更新后端后重试。', en: 'This backend does not support versioned memory. Update the backend and try again.' },
  'agentMemory.document': { zh: '记忆原文', en: 'Memory document' },
  'agentMemory.raw': { zh: '编辑原文', en: 'Edit source text' },
  'agentMemory.rawHint': { zh: '保存会检查读取时的版本；发生冲突时保留草稿，不覆盖新记忆。', en: 'Saving checks the version you opened. Conflicts preserve your draft and leave newer memory intact.' },
  'agentMemory.changed': { zh: '记忆已有新版本。请先保留所需草稿，再重新载入并合并修改。', en: 'A newer version is available. Keep any draft text you need, then reload and merge your changes.' },
  'agentMemory.discard': { zh: '放弃草稿并载入当前版本', en: 'Discard draft and load current version' },
  'agentMemory.revisions': { zh: '版本记录', en: 'Version history' },
  'agentMemory.noRevisions': { zh: '暂无版本记录。', en: 'No revisions yet.' },
  'agentMemory.restore': { zh: '恢复此版本', en: 'Restore this version' },
  'agentMemory.restoreHint': { zh: '恢复也会检查当前版本；已遗忘的条目不会恢复。', en: 'Restore also checks the current version. Forgotten entries stay forgotten.' },
  'agentMemory.dream': { zh: 'Dream · 记忆整理', en: 'Dream · Memory maintenance' },
  'agentMemory.dreamHint': { zh: '把对话里提取的候选整理进此 Agent 的记忆，后台运行，每次整理都留有版本记录。自动整理的开关在「设置 › 记忆」。', en: 'Consolidates candidates extracted from conversations into this Agent’s memory in the background, keeping a revision for every run. Automatic tidying is switched on or off in Settings › Memory.' },
  // 12-05:各 Agent 的「自动整理」开关撤掉(全局一个在 设置 › 记忆);以前单独关过的 Agent 照旧不自动整理,这里给一条恢复的路,不悄悄改回
  'agentMemory.autoOffNote': { zh: '这个 Agent 的自动整理以前被单独关掉了，现在只能手动整理。', en: 'Automatic tidying was turned off for this agent earlier, so it only tidies when you run it.' },
  'agentMemory.autoResume': { zh: '恢复自动整理', en: 'Resume automatic tidying' },
  'agentMemory.run': { zh: '立即整理', en: 'Run now' },
  'agentMemory.stop': { zh: '取消整理', en: 'Cancel maintenance' },
  'agentMemory.pending': { zh: '{count} 条待审核候选', en: '{count} pending candidates' },
  'agentMemory.pendingShort': { zh: '{count} 条待整理', en: 'Awaiting maintenance: {count}' },
  'agentMemory.autoOn': { zh: '自动', en: 'Auto' },
  'agentMemory.autoOff': { zh: '手动', en: 'Manual' },
  'agentMemory.settings': { zh: '整理设置', en: 'Maintenance settings' },
  'agentMemory.model': { zh: '模型 ID（留空使用后台模型）', en: 'Model ID (blank uses the background model)' },
  'agentMemory.interval': { zh: '最小间隔（小时）', en: 'Minimum interval (hours)' },
  'agentMemory.timeout': { zh: '总时限（秒）', en: 'Total time limit (seconds)' },
  'agentMemory.tokens': { zh: '最大输出 tokens', en: 'Maximum output tokens' },
  'agentMemory.idle': { zh: '待命', en: 'Idle' },
  'agentMemory.running': { zh: '整理中', en: 'Running' },
  'agentMemory.cancelling': { zh: '正在取消', en: 'Cancelling' },
  'agentMemory.completed': { zh: '整理完成', en: 'Completed' },
  'agentMemory.skipped': { zh: '无需整理', en: 'Skipped' },
  'agentMemory.failed': { zh: '整理失败', en: 'Failed' },
  'agentMemory.cancelled': { zh: '已取消', en: 'Cancelled' },
})

type Props = { cfg: TanguDesktopConfig; slug: string; shareDefaultMemory?: boolean; organized?: boolean }
const row: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }
const hint: React.CSSProperties = { color: 'var(--text-muted)', fontSize: 12, lineHeight: 1.5, overflowWrap: 'anywhere' }
const section: React.CSSProperties = { borderTop: 'var(--border-width) solid var(--border)', paddingTop: 12, marginTop: 12 }
const sourceText = (source: AgentMemoryRevision['source'], label: string) => [label, source.sessionId, source.messageId, source.runId].filter(Boolean).join(' · ')
/** 附原文的反馈单里只写 Agent 的角色:内置的原样,用户自建的一律 custom(名字和 slug 是用户起的,不在「这条原文」的同意范围里)。 */
const BUILTIN_AGENTS = new Set(['xyra', 'aria', 'recita', 'coding', 'muse'])
const agentRole = (slug: string): string => (BUILTIN_AGENTS.has(slug) ? slug : 'custom')

/** Changing backend, account, or Agent remounts all state; an old request can never paint into a new identity. */
const validDream = (d: AgentMemoryDream | null | undefined): AgentMemoryDream | null => (d?.status && d.config ? d : null)

export const AgentMemoryPanel: React.FC<Props> = (props) => <AgentMemoryPanelBody key={JSON.stringify([connectionKey(props.cfg), props.slug, props.shareDefaultMemory])} {...props} />

const NO_MODES: never[] = []
const AgentMemoryPanelBody: React.FC<Props> = ({ cfg, slug, shareDefaultMemory, organized = false }) => {
  const { t, locale } = useI18n()
  const [query, setQuery] = useState('')
  // 插件模式记下的条目:来源值(p.<哈希>)认回插件(同一插件的几个模式共用一个来源),认不出就显示来源值
  // 标题用插件的显示名(插件 store 里有就用,没有就用插件 id),不用某个模式的名字
  const pluginModes = useApp((st) => st.pluginModes) ?? NO_MODES
  const installed = usePluginStore((st) => st.plugins)
  const [sourceNames, setSourceNames] = useState<Record<string, string>>({})
  useEffect(() => { void useApp.getState().refreshPluginModes?.() }, [])
  useEffect(() => {
    let live = true
    const nameOf = (id: string): string => { const p = installed?.find((x) => x.id === id); return p ? pluginDisplayName(p, locale) : id }
    void Promise.all([...new Set(pluginModes.map((m) => m.plugin))].map(async (plugin) => [await pluginSourceTag(plugin), nameOf(plugin)] as const))
      .then((pairs) => { if (live) setSourceNames(Object.fromEntries(pairs)) }).catch(() => {})
    return () => { live = false }
  }, [pluginModes, installed, locale])
  const [snapshot, setSnapshot] = useState<AgentMemorySnapshot | null>(null)
  const [dream, setDream] = useState<AgentMemoryDream | null>(null)
  const [configDraft, setConfigDraft] = useState<AgentMemoryDreamConfig | null>(null)
  const [revisions, setRevisions] = useState<AgentMemoryRevision[] | null>(null)
  const [draft, setDraft] = useState('')
  const [editorBase, setEditorBase] = useState({ version: '', content: '' })
  const [newFact, setNewFact] = useState('')
  const [newScope, setNewScope] = useState<AppliesTo>('all')
  const [editing, setEditing] = useState<{ id: string; text: string; version: string } | null>(null)
  // 点了「遗忘」的那一条:动作行原地换成理由行(帮助改进 P3),选了理由或「直接遗忘」才真的遗忘
  const [forgetting, setForgetting] = useState<string | null>(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  // 记忆分层(11-09 第二步):常驻 / 详情、整理记录、图钉。只在本机引擎有;云端那份 / 旧引擎 = null,照原样画
  const [layers, setLayers] = useState<AgentMemoryLayers | null>(null)
  const [organizing, setOrganizing] = useState(false)
  const alive = useRef(true)
  const lock = useRef(false)
  const dirty = draft !== editorBase.content
  const dirtyRef = useRef(dirty); dirtyRef.current = dirty
  const revisionRequest = useRef(0)

  const applySnapshot = (next: AgentMemorySnapshot, resetDraft = false) => {
    if (typeof next.version !== 'string' || !Array.isArray(next.entries)) throw new Error(t('agentMemory.unsupported'))
    if (!alive.current) return
    setSnapshot(next)
    if (resetDraft || !dirtyRef.current) { setDraft(next.content); setEditorBase({ version: next.version, content: next.content }) }
  }
  // 409 = 别处(桌面同步 / 另一个窗口)刚改过:给本地化的那句,别把引擎的英文原文贴上屏
  const fail = (e: unknown) => {
    if (!alive.current) return
    const { status, code } = e as { status?: number; code?: string }
    // 409 按 code 分:共用记忆 / 只在本机 / 别处刚改过
    setError(status === 409 ? t(code === 'SHARED_MEMORY' ? 'agentMemory.pluginSourceShared' : code === 'LOCAL_ONLY' ? 'agentMemory.pluginSourceLocalOnly' : 'agentMemory.changed') : e instanceof Error ? e.message : t('agentMemory.error'))
  }
  const load = async () => {
    const results = await Promise.allSettled([getAgentMemorySnapshot(homeTarget(), slug), getAgentMemoryDream(homeTarget(), slug)])
    if (!alive.current) return
    if (results[0].status === 'fulfilled') { try { applySnapshot(results[0].value) } catch (e) { fail(e) } } else fail(results[0].reason)
    if (organized && results[0].status === 'fulfilled' && !results[0].value.cloud) await loadLayers()
    else setLayers(null)
    // 云端那份:Dream 在云端没有(404),不算错
    if (results[0].status === 'fulfilled' && results[0].value.cloud) { setDream(null); return }
    // 老引擎 / 外部后端可能回一个不带 status / config 的壳:当作不支持 Dream,整块不画,别让下面的 dream.status.running 崩掉整页。
    if (results[1].status === 'fulfilled') { const d = validDream(results[1].value); setDream(d); if (d) setConfigDraft(d.config) } else fail(results[1].reason)
  }
  const loadLayers = async () => {
    try { const l = await getAgentMemoryLayers(homeTarget(), slug); if (alive.current) setLayers(l && Array.isArray(l.resident) ? l : null) }
    catch { if (alive.current) setLayers(null) }
  }
  const action = async (fn: () => Promise<void>) => {
    if (lock.current || !alive.current) return
    lock.current = true; setBusy(true); setError(''); setNotice('')
    try { await fn() } catch (e) { fail(e) }
    finally { lock.current = false; if (alive.current) setBusy(false) }
  }
  useEffect(() => {
    alive.current = true
    void action(load)
    return () => { alive.current = false }
    // Identity changes are handled by the wrapper key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => {
    if (!dream?.status.running) return
    let cancelled = false
    const timer = setTimeout(async () => {
      try {
        const next = await getAgentMemoryDream(homeTarget(), slug)
        if (cancelled || !alive.current) return
        setDream(validDream(next))
        if (!next?.status?.running) { applySnapshot(await getAgentMemorySnapshot(homeTarget(), slug)); setRevisions(null) }
      } catch (e) { if (!cancelled) fail(e) }
    }, 2000)
    return () => { cancelled = true; clearTimeout(timer) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dream])
  const update = async (fn: () => Promise<AgentMemorySnapshot>) => {
    const next = await fn()
    if (!alive.current) return
    applySnapshot(next, true); ++revisionRequest.current; setRevisions(null); setEditing(null); setForgetting(null); setNewFact(''); setNewScope('all'); setNotice(t('agentMemory.saved'))
    if (organized) void loadLayers()
  }
  /** 遗忘一条:理由跟着这一次写走;勾了「附上原文」,遗忘成功之后再随账号发这条的正文(不带设备标记)。 */
  const forget = (entry: AgentMemorySnapshot['entries'][number], version: string, reason: MemoryForgetReason | null, share: ShareConsent | null) => void action(async () => {
    await update(() => mutateAgentMemoryEntry(homeTarget(), slug, { action: 'forget', id: entry.id, expectedVersion: version, ...(reason ? { reason } : {}) }))
    if (share) void sendOriginal({ title: t('reason.ticketMemory'), reasonLabel: reason ? t(`reason.memory.${reason}`) : null,
      tag: `memory:${agentRole(slug)}:${entry.source.kind}`, body: splitScoped(entry.content, deviceTagsOf(snapshot)).body, consent: share })
  })
  const forgetPrompt = (entry: AgentMemorySnapshot['entries'][number], version: string) => (
    <ReasonPrompt question={t('reason.memoryQuestion')} reasons={MEMORY_FORGET_REASONS.map((id) => ({ id, label: t(`reason.memory.${id}`) }))}
      skipLabel={t('reason.memorySkip')} busy={busy} shareable={canShareOriginal()} onPick={(r, s) => forget(entry, version, r, s)} onCancel={() => setForgetting(null)} />
  )
  const num = (n: number) => new Intl.NumberFormat(locale === 'zh' ? 'zh-CN' : 'en-US').format(n)
  const runOrganize = () => { if (organizing) return; setOrganizing(true); setError(''); setNotice('')
    void runAgentMemoryOrganize(homeTarget(), slug).then((o) => { if (alive.current) setNotice(organizeOutcomeText(t, o, num)) }).catch(fail)
      .finally(() => { if (alive.current) { setOrganizing(false); void action(load) } }) }
  const undoOrganize = (id: string) => void action(async () => {
    const r = await undoAgentMemoryOrganize(homeTarget(), slug, id)
    if (alive.current) setNotice(r.changed.length ? t('memoryLayers.undoChanged', { n: r.changed.length }) : t('memoryLayers.undoneNotice'))
    await load(); setRevisions(null)
  })
  const pin = (id: string, pinned: boolean) => void action(async () => {
    await pinAgentMemoryEntry(homeTarget(), slug, { id, pinned, ...(snapshot ? { expectedVersion: snapshot.version } : {}) })
    await load(); setRevisions(null)
  })
  const loadRevisions = () => {
    const request = ++revisionRequest.current
    void listAgentMemoryRevisions(homeTarget(), slug).then((items) => {
      if (alive.current && request === revisionRequest.current) setRevisions(items)
    }).catch(fail)
  }
  const cloud = !!snapshot?.cloud
  const tagCtx = deviceTagsOf(snapshot)
  const writeDisabled = busy || Boolean(dream?.status.running) || !snapshot || dirty || Boolean(editing)
  // 理由行开着时,原文草稿改动了 / Dream 开跑了:收起理由行(遗忘成功会用新快照冲掉草稿;原来的遗忘按钮这时本就是禁用的)
  useEffect(() => { if (dirty || dream?.status.running) setForgetting(null) }, [dirty, dream?.status.running])
  // organized = Agent 详情「成长 › 记忆」:条目是主角,整理 / 原文 / 版本记录收成底部三个折叠块(09-19 前是四个二级标签 —— 窄栏里两排药丸叠在一起,正文被挤到半屏以下)。
  // 另一种(设置里的 Agent 大脑弹窗)保持原样:那边有自己的仪器(agent-memory.check)按现有 DOM 取元素。
  const dreamBody = dream && <>
    <p style={hint}>{t(shareDefaultMemory && slug !== 'xyra' ? 'agentMemory.sharedHint' : 'agentMemory.dreamHint')}</p>
    <div style={row}>
      <button className="btn sm" disabled={busy || (!dream.status.running && (dirty || Boolean(editing)))} onClick={() => void action(async () => {
        const status = await (dream.status.running ? cancelAgentMemoryDream(homeTarget(), slug) : startAgentMemoryDream(homeTarget(), slug))
        if (alive.current) setDream((previous) => previous ? { ...previous, status } : previous)
      })}>{t(dream.status.running ? 'agentMemory.stop' : 'agentMemory.run')}</button>
      <span style={hint}>{t('agentMemory.pending', { count: dream.candidates })}</span>
    </div>
    {dream.config.enabled === false && <div style={row} data-dream-auto-off="">
      <span style={hint}>{t('agentMemory.autoOffNote')}</span>
      <button type="button" className="btn ghost sm" disabled={busy || dream.status.running} onClick={() => void action(async () => {
        const next = await configureAgentMemoryDream(homeTarget(), slug, { enabled: true })
        if (alive.current) { setDream(next); setConfigDraft(next.config) }
      })}>{t('agentMemory.autoResume')}</button>
    </div>}
    {dream.status.detail && <p style={hint}>{dream.status.detail}</p>}
    {(dream.status.finishedAt || dream.status.startedAt) && <div style={hint}>{formatDateTime(dream.status.finishedAt || dream.status.startedAt)}</div>}
    {configDraft && <details style={{ marginTop: 8 }}><summary>{t('agentMemory.settings')}</summary>
      <div className="field" style={{ marginTop: 10 }}><label htmlFor="memory-dream-model">{t('agentMemory.model')}</label>
        <input id="memory-dream-model" value={configDraft.modelId} disabled={busy || dream.status.running} onChange={(e) => setConfigDraft({ ...configDraft, modelId: e.target.value })} /></div>
      <div style={{ ...row, alignItems: 'start' }}>
        {([{ key: 'intervalHours', label: 'agentMemory.interval', min: 1, max: 168, scale: 1 },
          { key: 'timeoutMs', label: 'agentMemory.timeout', min: 5, max: 120, scale: 1000 },
          { key: 'maxOutputTokens', label: 'agentMemory.tokens', min: 1024, max: 8192, scale: 1 }] as const).map((field) => <div className="field" key={field.key} style={{ flex: '1 1 150px' }}>
            <label htmlFor={`memory-dream-${field.key}`}>{t(field.label)}</label><input type="number" id={`memory-dream-${field.key}`} min={field.min} max={field.max}
              value={configDraft[field.key] / field.scale} disabled={busy || dream.status.running}
              onChange={(e) => setConfigDraft({ ...configDraft, [field.key]: Number(e.target.value) * field.scale })} /></div>)}
      </div>
      <button className="btn sm" disabled={busy || dream.status.running} onClick={() => void action(async () => {
        const next = await configureAgentMemoryDream(homeTarget(), slug, configDraft)
        if (alive.current) { setDream(next); setConfigDraft(next.config); setNotice(t('settings.agents.memSaved')) }
      })}>{t('common.save')}</button>
    </details>}
  </>
  const dreamState = dream && <span role="status" style={hint}>{dream.status.running && <Loader2 size={12} className="spin" />} {t(`agentMemory.${dream.status.state}`)}</span>
  // 分层视图:被详情盖过的那份(挪走后又被并集带回来的)不算常驻,不在这里画;图钉看记号
  const layerOf = new Map((layers?.resident ?? []).map((r) => [r.id, r]))
  const hidden = (id: string) => !!layerOf.get(id)?.shadowed
  const shown = snapshot ? snapshot.entries.filter((entry) => !hidden(entry.id) && (!organized || entry.content.toLowerCase().includes(query.trim().toLowerCase()) || editing?.id === entry.id)) : []
  const residentCount = snapshot ? snapshot.entries.filter((e) => !hidden(e.id)).length : 0
  const detailTopics = (layers?.topics ?? []).map((tp) => ({ ...tp, entries: tp.entries.map((e) => ({ id: e.id, text: e.text, by: e.by })) }))
  const archiveTopic = layers?.archive ? { key: layers.archive.key, title: layers.archive.title, about: '', path: layers.archive.path, entries: layers.archive.entries.map((e) => ({ id: e.id, text: e.text, by: e.by })) } : null
  return <div className={organized ? 'profile-memory' : undefined} data-testid="agent-memory-panel" data-agent-slug={slug} style={{ minWidth: 0 }}>
    {organized ? <div className="harness-summary">
      <span>{snapshot ? (layers ? t('memoryLayers.residentEntries', { count: residentCount, chars: num(layers.residentChars), limit: num(layers.limit) }) : t('agentMemory.entries', { count: snapshot.entries.length })) : t(busy ? 'agentMemory.loading' : 'agentMemory.unavailable')}
        {layers && detailTopics.length > 0 && <> · {t('memoryLayers.detailCount', { n: detailTopics.length })}</>}{dream && dream.candidates > 0 && <> · {t('agentMemory.pendingShort', { count: dream.candidates })}</>}</span>
      <button type="button" className="profile-text-action" disabled={busy} onClick={() => void action(load)}><RefreshCw size={12} />{t('agentMemory.reload')}</button>
    </div> : <>
      <div style={{ ...row, justifyContent: 'space-between' }}>
        <strong>{snapshot ? t('agentMemory.entries', { count: snapshot.entries.length }) : t(busy ? 'agentMemory.loading' : 'agentMemory.unavailable')}</strong>
        <button className="btn sm" disabled={busy} onClick={() => void action(load)}><RefreshCw size={13} />{t('agentMemory.reload')}</button>
      </div>
      {snapshot && <div style={hint}>{t('agentMemory.version')}: <code title={snapshot.version}>{snapshot.version.slice(0, 8)}</code></div>}
    </>}
    {/* 插件模式记下的条目按插件分组(引擎数的常驻 + 详情 + 归档),按插件清本机这份;云端快照不给 */}
    {snapshot && !cloud && Object.entries(snapshot.pluginSources ?? {}).filter(([, n]) => n > 0).map(([source, n]) => (
      <div key={source} className="mem-plugin-source" data-plugin-source={source} style={{ ...row, justifyContent: 'space-between' }}>
        <span style={hint}>{sourceNames[source] ? t('agentMemory.pluginSource', { name: sourceNames[source], n }) : t('agentMemory.pluginSourceUnknown', { name: source, n })}</span>
        <button type="button" className="profile-text-action" disabled={writeDisabled} onClick={() => void action(async () => {
          const r = await forgetAgentMemorySource(homeTarget(), slug, source)
          await update(async () => r)
          if (alive.current) setNotice(r.failed > 0 ? t('agentMemory.pluginSourcePartial', { n: r.removed, failed: r.failed }) : t('agentMemory.pluginSourceCleared', { n: r.removed }))
        })}>{t('agentMemory.pluginSourceClear')}</button>
      </div>
    ))}
    {cloud && <p style={hint}>{t('agentMemory.cloudHint')}</p>}
    {error && <div role="alert" style={{ ...hint, color: 'var(--danger)', marginTop: 8 }}>{error}</div>}
    {notice && <div role="status" style={{ ...hint, color: 'var(--accent-ink)', marginTop: 8 }}>{notice}</div>}

    {dream && !organized && <div style={section}>
      <div style={{ ...row, justifyContent: 'space-between' }}><strong>{t('agentMemory.dream')}</strong>{dreamState}</div>
      {dreamBody}
    </div>}
    {snapshot && <>
      <div className={organized ? 'memory-list' : undefined}>
      {organized && layers && <OrganizeBar view={layers.organize} busy={busy} running={organizing || layers.organize.running} onOrganize={runOrganize} onUndo={undoOrganize}
        summary={layers.organize.history[0] && !layers.organize.history[0].undoneAt ? t('memoryLayers.lastMoved', { moved: layers.organize.history[0].moved }) : t('memoryLayers.organizeHint')} />}
      {organized && <label className="profile-search"><Search size={14} /><input aria-label={t('agentMemory.search')} placeholder={t('agentMemory.search')} value={query} onChange={(e) => setQuery(e.target.value)} /></label>}
      {!organized && <p style={{ ...hint, marginTop: 12 }}>{t('agentMemory.forgetHint')}</p>}
      <details className={organized ? 'memory-add' : undefined} style={organized ? undefined : section}><summary>{organized && <Plus size={13} />}{t('agentMemory.add')}</summary><div className="field" style={{ marginTop: 8 }}>
        <textarea aria-label={t('agentMemory.fact')} rows={2} value={newFact} disabled={writeDisabled} onChange={(e) => setNewFact(e.target.value)} />
        <div style={row}><AppliesToSelect value={newScope} onChange={setNewScope} ctx={tagCtx} disabled={writeDisabled} />
        <button className="btn sm" disabled={writeDisabled || !newFact.trim()} onClick={() => void action(() => update(() => mutateAgentMemoryEntry(homeTarget(), slug,
          { action: 'add', fact: newFact, expectedVersion: snapshot.version, ...(newScope !== 'all' ? { appliesTo: newScope } : {}) }))) }>{t('agentMemory.add')}</button></div></div></details>
      {organized && layers && detailTopics.length > 0 && <h4 className="memory-layer-head">{t('memoryLayers.resident')}</h4>}
      <ul className={organized ? 'harness-entries' : undefined} style={organized ? undefined : { listStyle: 'none', padding: 0, margin: 0 }}>
        {shown.map((entry) => <li key={entry.id} data-memory-entry-id={entry.id} className={organized ? 'harness-entry memory-entry' : undefined} style={organized ? undefined : section}>
          {editing?.id === entry.id ? <div className="field"><textarea aria-label={t('agentMemory.fact')} value={editing.text} disabled={busy} rows={3}
            onChange={(e) => setEditing({ ...editing, text: e.target.value })} />
            <div style={row}><button className="btn primary sm" disabled={busy || !editing.text.trim()} onClick={() => void action(() => update(() => mutateAgentMemoryEntry(homeTarget(), slug,
              { action: 'update', id: entry.id, fact: editing.text, expectedVersion: editing.version }))) }>{t('common.save')}</button>
              <button className="btn sm" disabled={busy} onClick={() => setEditing(null)}>{t('common.cancel')}</button></div></div>
            : <p style={organized ? undefined : { margin: '0 0 8px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}><ScopedText content={stripMark(entry.content)} ctx={tagCtx} /></p>}
          {forgetting === entry.id ? forgetPrompt(entry, snapshot.version) : organized ? <div className="memory-entry-meta">
            {/* 来源直接写在折叠标题上(对话提取 / 明确记住 / 记忆整理…),展开才是会话与证据 id —— 一眼要看的是「这条怎么来的」,不是「来源与证据」四个字 */}
            <details><summary>{t(`agentMemory.source.${entry.source.kind}`)}</summary>
              <div>{sourceText(entry.source, '')}</div><code>{entry.id}</code>
              {entry.evidenceIds.length > 0 && <div>{entry.evidenceIds.join(' · ')}</div>}</details>
            <button type="button" className="harness-undo" disabled={writeDisabled} title={t('agentMemory.edit')} aria-label={t('agentMemory.edit')} onClick={() => { setForgetting(null); setEditing({ id: entry.id, text: splitScoped(stripMark(entry.content), tagCtx).body, version: snapshot.version }) }}><Pencil size={13} /></button>
            {layers && layerOf.has(entry.id) && <PinButton pinned={!!layerOf.get(entry.id)!.pinned} disabled={writeDisabled} onClick={() => pin(entry.id, !layerOf.get(entry.id)!.pinned)} />}
            <button type="button" className="harness-undo" disabled={writeDisabled} title={t('agentMemory.forget')} aria-label={t('agentMemory.forget')} onClick={() => setForgetting(entry.id)}><Eraser size={13} /></button>
          </div> : <div style={{ ...row, justifyContent: 'space-between' }}>
            <details style={{ ...hint, flex: 1 }}><summary>{t('agentMemory.source')}</summary>
              <div>{sourceText(entry.source, t(`agentMemory.source.${entry.source.kind}`))}</div><code>{entry.id}</code>
              {entry.evidenceIds.length > 0 && <div>{entry.evidenceIds.join(' · ')}</div>}</details>
            <button className="btn sm" disabled={writeDisabled} onClick={() => { setForgetting(null); setEditing({ id: entry.id, text: splitScoped(stripMark(entry.content), tagCtx).body, version: snapshot.version }) }}>{t('agentMemory.edit')}</button>
            <button className="btn danger sm" disabled={writeDisabled} onClick={() => setForgetting(entry.id)}>{t('agentMemory.forget')}</button>
          </div>}
        </li>)}
      </ul>
      {organized && layers && <DetailTopics topics={detailTopics} archive={archiveTopic} busy={busy} onPinBack={(it) => pin(it.id, true)} />}
      {organized && query && snapshot.entries.length > 0 && !shown.length && <p style={hint}>{t('agentMemory.noMatches')}</p>}
      {!snapshot.entries.length && <p className={organized ? 'profile-empty' : undefined} style={organized ? undefined : hint}>{t('agentMemory.empty')}</p>}
      {organized && snapshot.entries.length > 0 && <p className="memory-footnote">{t('agentMemory.forgetHint')}</p>}
      </div>
      {organized && dream && <details className="profile-disclosure"><summary>{t('agentMemory.dream')}<small>{t(dream.config.enabled ? 'agentMemory.autoOn' : 'agentMemory.autoOff')} · {t(`agentMemory.${dream.status.state}`)}</small></summary>{dreamBody}</details>}
      <details className={organized ? 'profile-disclosure' : undefined} style={organized ? undefined : section}><summary>{t('agentMemory.raw')}</summary><div className="field" style={{ marginTop: 8 }}>
        <p style={hint}>{t('agentMemory.rawHint')}</p>
        {dirty && editorBase.version !== snapshot.version && <p role="alert" style={{ ...hint, color: 'var(--danger)' }}>{t('agentMemory.changed')}</p>}
        <textarea aria-label={t('agentMemory.document')} rows={10} value={draft} disabled={busy || dream?.status.running || Boolean(editing)} onChange={(e) => { setDraft(e.target.value); setNotice('') }} />
        <div style={row}><button className="btn primary sm" disabled={busy || !dirty || dream?.status.running || Boolean(editing)}
          onClick={() => void action(() => update(() => putAgentMemory(homeTarget(), slug, draft, editorBase.version)))}>{t('common.save')}</button>
          {dirty && <button className="btn sm" disabled={busy} onClick={() => { setDraft(snapshot.content); setEditorBase({ version: snapshot.version, content: snapshot.content }) }}>{t('agentMemory.discard')}</button>}</div>
      </div></details>
      {!cloud && <details className={organized ? 'profile-disclosure' : undefined} style={organized ? undefined : section} onToggle={(e) => { if (e.currentTarget.open && revisions === null) loadRevisions() }}><summary>{t('agentMemory.revisions')}{organized && <small><code title={snapshot.version}>{snapshot.version.slice(0, 8)}</code></small>}</summary>
        <p style={hint}>{t('agentMemory.restoreHint')}</p>
        <button className="btn sm" disabled={busy} onClick={loadRevisions}>{t('agentMemory.reload')}</button>
        {revisions?.length === 0 && <p style={hint}>{t('agentMemory.noRevisions')}</p>}
        {revisions?.map((revision) => <details key={revision.version} style={{ marginTop: 8 }}><summary style={hint} title={revision.version}>
          {formatDateTime(revision.createdAt)} · {revision.version.slice(0, 8)} · {t(`agentMemory.source.${revision.source.kind}`)}</summary>
          <pre style={{ ...hint, whiteSpace: 'pre-wrap', maxHeight: 220, overflow: 'auto' }}>{revision.content}</pre>
          <button className="btn sm" disabled={writeDisabled || revision.version === snapshot.version} onClick={() => void action(() => update(() => restoreAgentMemory(homeTarget(), slug, revision.version, snapshot.version)))}>{t('agentMemory.restore')}</button>
        </details>)}
      </details>}
    </>}
  </div>
}
