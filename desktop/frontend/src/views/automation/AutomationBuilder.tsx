/**
 * 画布式顺序工作流：节点位置只影响布局，步骤顺序决定执行顺序。
 * 选中节点在右侧配置；新规则默认暂停，嵌入笔记按钮时沿用手动启用语义。
 * 旧式 Muse 规则保留无动作链的行为；工具仍走既有白名单与参数契约。
 */
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Bell, Bot, CheckCircle2, Database, Send, Sparkles, Trash2, Workflow, Wrench, Zap } from 'lucide-react'
import { AUTOMATION_MESSAGE_LIMIT, AUTOMATION_MESSAGE_PROMPT_LIMIT } from '../../../../../tangu-agent/src/contracts/automationMessage'
import { useApp } from '../../stores/appStore'
import { track } from '../../achievements/store'
import { useHomeAgentDefs } from '../../stores/homeCatalog'
import { useAutomation, type TemplateDraftState } from '../../stores/automationStore'
import { refillMarketDraft } from './marketAutomation'
import { getTriggerSources, saveMuseTrigger } from '../../services/backendService'
import { currentLocale, useI18n } from '../../i18n'
import {
  BUILTIN_EVENTS, MAX_WHERE, WEEKDAYS, WEEKEND, WHERE_OPS, blankStep, canObserve, cooldownPayload, hasUnsupportedParts, initialCooldown, isParamCond,
  initialTimerDatetime, isFinishedTrigger, noticeText, onlyDraftFrom, onlyDraftValid, onlyToUpsert, parseLocalDatetime, stepsFrom, toSpec, triggerMenu, watchedColumnIds, whereDraftFrom, whereToUpsert,
  type OnlyDraft, type StepDraft, type TriggerMenuItem, type WhereDraft,
} from './lib'
import { listPluginAutomationEvents } from '../../amadeus/plugins/pluginStore'
import { useShallow } from 'zustand/react/shallow'
import { usePageStore } from '../../amadeus/store/pageStore'
import { useDbStore } from '../../amadeus/store/dbStore'
import { ensureAmadeusReady } from '../../amadeusPlugins'
import type { ExtendViewController } from '@lcl/engine'
import { ArrowLeft, HelpCircle, Plus } from 'lucide-react'
import { CapabilityMenu } from '../../components/CapabilityMenu'
import { SelectField } from '../../components/SelectField'
import { AutomationExtension } from './AutomationExtension'
import type { MuseAutomationSuggestion, MuseTriggerInfo, MuseTriggerUpsert, TriggerSourceInfo } from '../../types'
import { SuggestionNote } from './MuseSuggestions'
import { starterSteps, stepIssue, type Starter } from './experience'
import { WorkflowCanvas, type FlowNode } from './WorkflowCanvas'
import { TemplateField } from './TemplateField'
import './messages'
import { homeTarget } from '../../services/engine/targets'
import { agentName } from '../../agentName'

type TriggerKind = 'timer' | 'event_seen' | 'file_chars_gte' | 'manual' | 'db_changed' | 'param'
type TimerMode = 'daily_at' | 'at' | 'every'

/** 嵌入用法(Amadeus 按钮块的配置弹层):固定手动触发 + 保存后把规则交回调用方,不碰自动化 Space 的选中态。 */
export interface AutomationBuilderProps {
  editing?: MuseTriggerInfo
  /** Muse 建议的草稿(11-22 方案 A):只当初值填画布,不带 id —— 保存是新建,和模板同一约定。 */
  draft?: MuseTriggerInfo
  /** 草稿来自哪条 Muse 建议:标题下一行写依据与来源。 */
  suggestion?: MuseAutomationSuggestion
  /** 草稿来自插件随包模板(要过目的那种):标题写「来自 <插件> · <模板>」,保存时带 origin(「换成新版」的还带实例 id 与 expectedRev)。 */
  template?: TemplateDraftState
  extendView?: ExtendViewController
  starter?: Starter
  /** true=锁死「手动(按钮)」触发,隐藏触发类型选择器。 */
  fixedManual?: boolean
  /** 给了就用它取代默认的「关闭构建器 + 选中该规则」收尾。 */
  onSaved?: (trigger: MuseTriggerInfo) => void
  onCancel?: () => void
}

// StepDraft / stepsFrom / toSpec / hasUnsupportedParts 住 lib.ts(纯模块才进得了 vitest:往返不丢字段有仪器);
// 这里只留 React 与表单。hasUnsupportedParts 仍从本模块出口,老引用不断。
export { hasUnsupportedParts }

export const AutomationBuilder: React.FC<AutomationBuilderProps> = ({ editing, draft, suggestion, template, starter, fixedManual, onSaved, onCancel, extendView }) => {
  const { t } = useI18n()
  const agentDefs = useHomeAgentDefs() // 自动化是本端的(P1-K6)
  const st = useAutomation()
  const catalog = st.actionsCatalog

  // 初值的来源:编辑既有规则,或 Muse 建议的草稿。id / rev / 启用态只认 editing(草稿保存是新建、先暂停)。
  const seed = editing ?? draft
  const [desc, setDesc] = useState(seed?.desc || (starter ? t(`automation.ux.${starter}.name`) : ''))
  const [selected, setSelectedId] = useState('trigger')
  const [inspectorOpen, setInspectorOpen] = useState(false)
  const setSelected = (id: string): void => { setSelectedId(id); setInspectorOpen(true) }
  // 模板草稿:用户点「设置…」就是要打开它,照引擎给的启用态(「换成新版」的是实例原来的启停)
  const [enabled, setEnabled] = useState(editing?.enabled ?? (template ? template.draft.enabled !== false : !!fixedManual))
  const allowed = window.tangu?.automationActions
  const initCond = seed?.cond
  const [kind, setKind] = useState<TriggerKind>(
    !initCond ? (fixedManual || starter === 'button' ? 'manual' : !allowed && starter === 'table' ? 'db_changed' : 'timer')
    : initCond.type === 'event_seen' ? 'event_seen'
    : initCond.type === 'file_chars_gte' ? 'file_chars_gte'
    : initCond.type === 'manual' ? 'manual'
    : initCond.type === 'db_changed' ? 'db_changed'
    : isParamCond(initCond) ? 'param'
    : 'timer',
  )
  const [sources, setSources] = useState<TriggerSourceInfo[]>([])
  useEffect(() => {
    let alive = true
    void getTriggerSources(homeTarget()).then((s) => { if (alive) setSources(s) })
    return () => { alive = false }
  }, [])
  const [sourceId, setSourceId] = useState(initCond && isParamCond(initCond) ? initCond.type : '')
  const source = sources.find((s) => s.id === sourceId)
  const [paramValues, setParamValues] = useState<Record<string, string>>(() =>
    initCond && 'params' in initCond ? Object.fromEntries(Object.entries(initCond.params).map(([k, v]) => [k, String(v)])) : {})
  const [recentApps, setRecentApps] = useState<Array<{ name: string; bundleId: string }>>([])
  useEffect(() => {
    if (kind !== 'param' || recentApps.length) return
    void window.tangu?.computerHistory?.recentApps().then(setRecentApps).catch(() => {})
  }, [kind, recentApps.length])
  const [onlyDraft, setOnlyDraft] = useState<OnlyDraft>(() => onlyDraftFrom(seed))
  const [timerMode, setTimerMode] = useState<TimerMode>(
    initCond?.type === 'at' ? 'at' : initCond?.type === 'every' ? 'every' : 'daily_at',
  )
  const [time, setTime] = useState(initCond?.type === 'daily_at' ? initCond.time : '09:00')
  // 已结束的一次性规则重置为下一整点；是否启用由「保存与启用」节点显式选择。
  // 仅"时刻刚过但仍 enabled"(引擎 tick 未至,提醒还欠着)不算——那时重置时间会静默吞掉待补发的提醒。
  const [expiredAt] = useState(() => !!editing && isFinishedTrigger(editing))
  const [timerZone] = useState(() => initCond && 'timeZone' in initCond ? initCond.timeZone : undefined)
  const [datetime, setDatetime] = useState(() => initialTimerDatetime(initCond, expiredAt))
  const initIvl = initCond?.type === 'every' ? /^(\d+)([mhd])$/.exec(initCond.interval) : null
  const [ivlN, setIvlN] = useState(initIvl ? initIvl[1] : '1')
  const [ivlUnit, setIvlUnit] = useState<'m' | 'h' | 'd'>(initIvl ? (initIvl[2] as 'm' | 'h' | 'd') : 'h')
  const [match, setMatch] = useState(initCond?.type === 'event_seen' ? initCond.match : '')
  const [path, setPath] = useState(initCond?.type === 'file_chars_gte' ? initCond.path : '')
  const [n, setN] = useState(initCond?.type === 'file_chars_gte' ? String(initCond.n) : '100')
  // 多维表触发(db_changed):表路径 / 事件 / 监听列(cell_changed 必填)/ 可选等值条件。
  const [dbPath, setDbPath] = useState(initCond?.type === 'db_changed' ? initCond.path : '')
  const [dbEvent, setDbEvent] = useState<'row_added' | 'cell_changed'>(initCond?.type === 'db_changed' ? initCond.event : 'row_added')
  // 监听列可多选(任一列变化即命中);保存时 column_id=首列 + column_ids=全部(引擎归一排序,单列归回 columnId)。
  const [dbColumnIds, setDbColumnIds] = useState<string[]>(() => watchedColumnIds(initCond))
  const toggleDbColumn = (id: string, on: boolean): void =>
    setDbColumnIds((ids) => (on ? (ids.includes(id) ? ids : [...ids, id]) : ids.filter((x) => x !== id)))
  const [dbEquals, setDbEquals] = useState(initCond?.type === 'db_changed' ? initCond.equals || '' : '')
  // 附加条件 where(row_added / cell_changed 都可用;与 equals AND)。
  const [dbWhere, setDbWhere] = useState<WhereDraft[]>(() => whereDraftFrom(initCond))
  const patchWhere = (i: number, patch: Partial<WhereDraft>): void =>
    setDbWhere((ws) => ws.map((w, j) => (j === i ? { ...w, ...patch } : w)))
  // vault 里的 .db 清单 + 选中表的列(监听列下拉);Automation Space 可能先于 Amadeus 打开,先确保 vault 已恢复。
  useEffect(() => {
    ensureAmadeusReady()
  }, [])
  const vaultFiles = usePageStore((s) => s.files)
  const allDbFiles = useMemo(() => vaultFiles.filter((f) => /\.db$/i.test(f)), [vaultFiles])
  // 全部候选表都得加载:笔记视图库(source=folder)触发端永不命中、动作端引擎直接拒,
  // 下拉里就不该给(codex 抓的);没加载完之前先出现,保存时还有一道权威闸。
  useEffect(() => {
    for (const p of allDbFiles) void useDbStore.getState().load(p, p)
  }, [allDbFiles])
  const noteViewDbs = useDbStore(useShallow((s) => allDbFiles.filter((f) => s.entries[f]?.data?.source !== undefined)))
  const dbFiles = useMemo(() => allDbFiles.filter((f) => !noteViewDbs.includes(f)), [allDbFiles, noteViewDbs])
  const dbColsRaw = useDbStore((s) => (kind === 'db_changed' && dbPath ? s.entries[dbPath]?.data?.columns : undefined))
  // 计算列(公式/引用)不落盘,引擎游标比对永远看不见它变 —— 列出来 = 一条永不触发的规则。
  const dbCols = useMemo(() => dbColsRaw?.filter((c) => c.type !== 'formula' && c.type !== 'lookup'), [dbColsRaw])
  const [steps, setSteps] = useState<StepDraft[]>(() => seed ? stepsFrom(seed) : allowed ? [blankStep('notify')] : starterSteps(starter, t))
  const [musePrompt, setMusePrompt] = useState(seed && !seed.actions?.length && !seed.agentSlug ? seed.prompt || '' : '')
  // 「叫醒 Muse」是没有动作链的规则:和步骤互斥,选了就把步骤清掉。
  const [wakeMuse, setWakeMuse] = useState(!!seed && !seed.actions?.length && !seed.agentSlug)
  // 模板草稿没写冷却:留空 = 让引擎按触发类型取缺省(构建器自己的缺省和引擎的不一定一样,原样保存会被记成「改过」)
  const templateDefaultCooldown = !!template && seed?.cooldownHours === undefined
  const [cooldown, setCooldown] = useState(() => (templateDefaultCooldown ? '' : initialCooldown(seed, kind)))
  // 新建规则时切触发类型,冷却初值跟着换(db_changed → 0,新触发源按注册表);用户已亲手改过的值不动。
  const cooldownTouched = useRef(false)
  useEffect(() => {
    if (!seed && !cooldownTouched.current) setCooldown(initialCooldown(null, kind, kind === 'param' ? source?.defaultCooldownHours : undefined))
  }, [kind, seed, source?.defaultCooldownHours])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [conflict, setConflict] = useState(false)
  const [existing, setExisting] = useState<string | null>(null) // 商店草稿撞上已添加的那条:给「打开那条规则」,不给「仍然保存」
  // 打开时那份规则的版本:列表轮询会换掉 editing,比对必须用打开编辑器那一刻的(D28)
  const openedRev = useRef(editing?.rev)
  // 有没有没保存的修改:用户动手之前,挂载期副作用对状态的归一都算进基线;动手之后跟基线比
  const touched = useRef(false)
  const snapshot = JSON.stringify([desc, enabled, kind, sourceId, paramValues, onlyDraft, timerMode, time, datetime, ivlN, ivlUnit, match, path, n, dbPath, dbEvent, dbColumnIds, dbEquals, dbWhere, steps, musePrompt, wakeMuse, cooldown])
  const baseline = useRef(snapshot)
  if (!touched.current) baseline.current = snapshot
  const dirtyRef = useRef(false)
  dirtyRef.current = touched.current && snapshot !== baseline.current
  useEffect(() => {
    const { setLeaveGuard } = useAutomation.getState()
    setLeaveGuard(() => !dirtyRef.current || window.confirm(t('automation.builder.discardConfirm')))
    return () => setLeaveGuard(null)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const touch = (): void => { touched.current = true }
  /** 用户主动关掉构建器(取消 / 放弃修改):有没保存的修改先问,答应了才走。 */
  const leave = (ask = true): void => {
    if (ask && dirtyRef.current && !window.confirm(t('automation.builder.discardConfirm'))) return
    dirtyRef.current = false
    if (onCancel) onCancel(); else st.closeBuilder()
  }
  const lastMode = useRef<'observe' | undefined>(undefined)

  const addStep = (type: StepDraft['type']): void => {
    if (steps.length >= 24) return
    const step = blankStep(type)
    setSteps((ss) => [...ss, step])
    setWakeMuse(false)
    setSelected(String(step.key))
  }
  const chooseWakeMuse = (): void => {
    setSteps([])
    setWakeMuse(true)
    setSelected('muse')
  }
  const pickTrigger = (item: TriggerMenuItem): void => {
    setKind(item.kind)
    if (item.kind === 'param') { setSourceId(item.id); setParamValues({}) }
  }
  const hasAgentStep = steps.some((s) => s.type === 'agent_run' || s.type === 'send_message' && s.source === 'agent')
  const patchStep = (key: number, patch: Partial<StepDraft>): void =>
    setSteps((ss) => ss.map((s) => (s.key === key ? { ...s, ...patch } : s)))
  const moveStep = (i: number, dir: -1 | 1): void =>
    setSteps((ss) => {
      const j = i + dir
      if (j < 0 || j >= ss.length) return ss
      const next = [...ss]
      ;[next[i], next[j]] = [next[j], next[i]]
      return next
    })

  // 含未知字段的规则:表单表达不了它,保存时不能把那部分抹掉。
  // 明说 + 不给保存,比"看着能编辑其实会毁配置"强(codex 抓的)。
  if (hasUnsupportedParts(editing)) {
    return (
      <div className="auto-builder">
        <div className="auto-builder-title"><Workflow size={17} /> {t('automation.builder.editTitle')}</div>
        <div className="auto-node">
          <div className="auto-hint">{t('automation.builder.unsupported')}</div>
        </div>
        <div className="auto-builder-actions">
          <button className="btn ghost" onClick={() => leave()}>{t('common.cancel')}</button>
        </div>
      </div>
    )
  }

  const triggerValid = (() => {
    if (kind === 'timer') {
      if (timerMode === 'daily_at' && !/^\d{1,2}:\d{2}$/.test(time)) return false
      if (timerMode === 'at' && !datetime) return false
      if (timerMode === 'every' && (!Number.isInteger(Number(ivlN)) || Number(ivlN) < 1)) return false
    }
    if (kind === 'event_seen' && !match.trim()) return false
    if (kind === 'file_chars_gte' && (!path.trim() || !(Number(n) > 0))) return false
    if (!onlyDraftValid(onlyDraft)) return false
    if (kind === 'param') {
      for (const p of source?.params ?? []) {
        const v = (paramValues[p.key] ?? '').trim()
        if (p.required && !v) return false
        if (v && p.type === 'number' && !(Number(v) >= (p.min ?? -Infinity) && Number(v) <= (p.max ?? Infinity))) return false
      }
      // 目录还没回来 / 这个源已经没了:改不了参数,也不算填错(保存时引擎按现值校验)。
    }
    if (kind === 'db_changed') {
      if (!/\.db$/i.test(dbPath.trim())) return false
      if (dbEvent === 'cell_changed' && !dbColumnIds.length) return false
      // where 默认放行(可选),只挡明显坏行:超条数 / eq·ne 选了列却没给值(没选列的行保存时直接丢)。
      if (dbWhere.length > MAX_WHERE) return false
      if (dbWhere.some((w) => w.column.trim() && (w.op === 'eq' || w.op === 'ne') && !w.value.trim())) return false
    }
    return true
  })()
  const issues: { node: string; text: string }[] = []
  if (!desc.trim()) issues.push({ node: 'trigger', text: t('automation.ux.issue.name') })
  if (!triggerValid) issues.push({ node: 'trigger', text: t('automation.ux.issue.trigger') })
  if (!steps.length && !wakeMuse && (!editing || kind === 'manual')) issues.push({ node: 'review', text: t('automation.ux.issue.steps') })
  const stepProblem = (step: StepDraft): string | null => {
    const issue = stepIssue(step, kind, catalog)
    if (issue || step.type !== 'send_message' || step.source !== 'agent') return issue
    return agentDefs.find((d) => d.slug === step.agentSlug)?.engine?.trim() ? 'senderEngine' : null
  }
  steps.forEach((step, i) => {
    if (allowed && step.type === 'agent_run' && i !== steps.length - 1) {
      issues.push({ node: String(step.key), text: t('automation.builder.lastAgent') })
    }
    const issue = stepProblem(step)
    if (issue) issues.push({ node: String(step.key), text: `${i + 1}. ${t(`automation.ux.issue.${issue}`)}` })
  })
  const showCooldown = kind !== 'timer' && kind !== 'manual' && !source?.timed
  if (showCooldown && !(templateDefaultCooldown && !cooldown.trim()) && (!cooldown.trim() || !Number.isFinite(Number(cooldown)) || Number(cooldown) < 0)) {
    issues.push({ node: 'review', text: t('automation.ux.issue.cooldown') })
  }
  // 商店草稿:添加时没填的参数在草稿里留着 {{param.x}},填完才能存(引擎只认代入后的值)
  if (template?.market) {
    const left = new Set<string>()
    for (const m of JSON.stringify({ desc, path, dbPath, time, datetime, match, paramValues, steps, onlyDraft, dbWhere }).matchAll(/\{\{param\.([^{}"\\]*)\}\}/g)) left.add(m[1])
    if (left.size) {
      const names = [...left].map((k) => template.market!.params.find((p) => p.key === k)?.name || k)
      issues.push({ node: 'review', text: t('automation.market.unfilled', { n: names.length, names: names.join(t('automation.market.listSep')) }) })
    }
  }
  const canSave = issues.length === 0 && (!allowed || (steps.length > 0 && steps.every(s => allowed.includes(s.type))))
  const condType = (kind === 'timer' ? timerMode : kind === 'param' ? sourceId : kind) as MuseTriggerUpsert['cond_type']
  // 编辑观察中的规则:保存后还是观察,转成启用只走规则卡头的三段控件,不会被顺手转正。
  const keepsObserving = !!editing?.observe && enabled && canObserve(condType)

  const save = async (mode?: 'observe', force = false): Promise<void> => {
    if (!canSave || busy) return
    // 预检:编辑器开久了 at 时刻悄悄过期(mount 时的 expiredAt 不会重算)——引擎同口径(5min 容忍)本地先拒
    if (condType === 'at' && !timerZone && (parseLocalDatetime(datetime)?.getTime() ?? 0) < Date.now() - 5 * 60_000) {
      setError(t('automation.builder.atPast'))
      return
    }
    // 笔记视图库的权威闸(下拉过滤只是便利,直填路径/加载迟到都可能漏):保存前按已加载数据再拒一次。
    const isNoteViewDb = (p: string): boolean => useDbStore.getState().entries[p]?.data?.source !== undefined
    const dbTargets = [
      ...(condType === 'db_changed' ? [dbPath.trim()] : []),
      ...steps.filter((s) => s.type === 'db_row_add' || s.type === 'db_row_edit').map((s) => s.dbPath.trim()),
    ].filter(Boolean)
    if (dbTargets.some(isNoteViewDb)) {
      setError(t('automation.builder.dbNoteView'))
      return
    }
    setBusy(true)
    setError('')
    setConflict(false)
    const actions = toSpec(steps, catalog)
    // 商店草稿:对最终要提交的内容再扫一遍声明过的参数位(状态里切走的字段不算,真正提交的才算)
    if (template?.market) {
      const declared = new Set(template.market.params.map((p) => p.key))
      const finalText = JSON.stringify({ desc, actions, paramValues: kind === 'param' ? paramValues : undefined, only: onlyToUpsert(onlyDraft), time, datetime, match, path, dbPath, dbEquals, dbWhere: condType === 'db_changed' ? whereToUpsert(dbWhere) : undefined, musePrompt: steps.length ? '' : musePrompt })
      const left = [...finalText.matchAll(/\{\{param\.([^{}"\\]*)\}\}/g)].map((m) => m[1]).filter((k) => declared.has(k))
      if (left.length) { setBusy(false); setError(t('automation.market.unfilled', { n: left.length, names: [...new Set(left)].join(t('automation.market.listSep')) })); return }
    }
    try {
      const saved = await saveMuseTrigger(homeTarget(), {
        id: editing?.id ?? template?.draft.id,
        ...(editing?.id && openedRev.current && !force ? { expectedRev: openedRev.current } : {}),
        // 模板草稿:origin 只是出处(引擎核模板在、版本对得上);「换成新版」的草稿带实例的 expectedRev,期间被改过就 409
        ...(template ? { origin: template.draft.origin, ...(template.draft.expectedRev && !force ? { expectedRev: template.draft.expectedRev } : {}) } : {}),
        // actor='user':构建器保存是显式意图(与面板拨开关同档),可以把引擎自动停用的规则开回来。
        actor: 'user',
        desc: desc.trim(),
        cond_type: condType,
        params: kind === 'param' ? paramValues : undefined,
        ...onlyToUpsert(onlyDraft),
        time: condType === 'daily_at' ? time : undefined,
        ...((condType === 'at' || condType === 'daily_at') && timerZone && { time_zone: timerZone }),
        datetime: condType === 'at' ? datetime : undefined,
        interval: condType === 'every' ? `${Math.floor(Number(ivlN))}${ivlUnit}` : undefined,
        match: condType === 'event_seen' ? match.trim() : undefined,
        path: condType === 'file_chars_gte' ? path.trim() : condType === 'db_changed' ? dbPath.trim() : undefined,
        n: condType === 'file_chars_gte' ? Number(n) : undefined,
        event: condType === 'db_changed' ? dbEvent : undefined,
        column_id: condType === 'db_changed' && dbEvent === 'cell_changed' ? dbColumnIds[0] : undefined,
        // ≥2 列才发 column_ids(单列只发 column_id,存量规则形状不变 → 不被引擎当成 cond 变了重置游标)
        column_ids: condType === 'db_changed' && dbEvent === 'cell_changed' && dbColumnIds.length > 1 ? dbColumnIds : undefined,
        equals: condType === 'db_changed' && dbEvent === 'cell_changed' && dbEquals.trim() ? dbEquals.trim() : undefined,
        // where 对 row_added 也有效;空数组送 undefined(见 whereToUpsert 注释)。
        where: condType === 'db_changed' ? whereToUpsert(dbWhere) : undefined,
        // 编辑既有 db 规则:钉回建规则时的 vault(省略会被引擎重钉到**当前** vault,切库编辑会静默改靶)。
        // 商店新草稿不钉草稿时的库(期间切了库就由引擎按当前库重钉,不提交旧 vault);换新版沿用原绑定
        vault: condType === 'db_changed' && seed?.cond.type === 'db_changed' && !(template?.market && !template.draft.id) ? seed.cond.vault : undefined,
        prompt: steps.length ? undefined : musePrompt.trim() || undefined,
        cooldown_hours: cooldownPayload(showCooldown ? kind : 'timer', cooldown), // 0 放行(db_changed 纯动作链 = 不冷却)
        // 新 builder 不再产旧式单动作;0 步骤 = 显式清空(actions:null)回到唤醒 Muse 旧语义
        actions: steps.length ? actions : null,
        ...(mode === 'observe' ? { enabled: true, observe: true } : { enabled }),
      })
      if (!editing?.id) track('automation.create') // 只计新建,编辑保存不算
      if (onSaved) { st.bump(); onSaved(saved); return }
      st.acceptSaved(saved, suggestion?.id)
      useApp.getState().toast(t('automation.ux.saved'))
    } catch (e: any) {
      const code = typeof e?.body?.error === 'string' ? e.body.error : typeof e?.code === 'string' ? e.code : ''
      if (template?.market && code === 'instance-exists') { setExisting(e?.body?.trigger?.id ?? null); setError(t('automation.market.err.exists')) }
      else if (template?.market && code === 'vault-mismatch') setError(t('automation.market.err.vaultMismatch'))
      else if (e?.status === 409) { setConflict(true); setError(t('automation.builder.conflict')); lastMode.current = mode }
      else setError(String(e?.message || e))
    } finally {
      setBusy(false)
    }
  }

  const stepIcon = (ty: StepDraft['type']): React.ReactNode =>
    ty === 'notify' || ty === 'remind' ? <Bell size={14} /> : ty === 'agent_run' ? <Bot size={14} /> : ty === 'send_message' ? <Send size={14} />
    : ty === 'db_row_add' || ty === 'db_row_edit' ? <Database size={14} /> : <Wrench size={14} />

  const sourceName = (s: TriggerSourceInfo): string => s.name[currentLocale() === 'zh' ? 'zh' : 'en']
  const kindLabel = (k: TriggerKind): string => t(`automation.builder.${k === 'timer' ? 'condTimer' : k === 'manual' ? 'condManual' : k === 'db_changed' ? 'condDb' : k === 'event_seen' ? 'condEvent' : 'condFile'}`)
  const flowNodes: FlowNode[] = [
    { id: 'trigger', title: t('automation.builder.trigger'), subtitle: kind === 'param' ? (source ? sourceName(source) : sourceId) : kindLabel(kind), icon: <Zap size={17} />, ready: triggerValid && !!desc.trim() },
    ...steps.map((step, i) => ({
      id: String(step.key), title: `${i + 1}. ${t(`automation.step.${step.type}`)}`,
      subtitle: step.type === 'send_message' && step.agentSlug
        ? `${(agentName(agentDefs.find((d) => d.slug === step.agentSlug)) || step.agentSlug)} → ${t(`automation.send.${step.delivery}`)}`
        : step.title || step.prompt || step.dbPath || step.tool || t('automation.ux.setupHint'),
      icon: stepIcon(step.type), ready: !stepProblem(step),
    })),
    ...(!steps.length && wakeMuse && kind !== 'manual' ? [{ id: 'muse', title: t('automation.step.wake'), subtitle: musePrompt || t('automation.step.wakeHint'), icon: <Sparkles size={17} />, ready: true }] : []),
    { id: 'review', title: t('automation.ux.finish'), subtitle: canSave ? t('automation.ux.allReady') : t('automation.ux.finishHint'), icon: <CheckCircle2 size={17} />, ready: canSave },
  ]
  const additions = <>
    <CapabilityMenu label={t('automation.ux.addStep')} className="btn ghost sm" disabled={busy || steps.length >= 24}
      items={[
        ...(['remind', 'notify', 'send_message', 'agent_run', 'db_row_add', 'db_row_edit', 'tool_call'] as const).filter(type => !allowed || allowed.includes(type)).map((type) => ({
          id: type, label: t(`automation.step.${type}`), icon: stepIcon(type), disabled: type === 'tool_call' && !catalog.length,
          onSelect: () => addStep(type),
        })),
        ...(!allowed && kind !== 'manual' ? [{ id: 'wake', label: t('automation.step.wake'), icon: <Sparkles size={14} />, disabled: false, onSelect: chooseWakeMuse }] : []),
      ]}><Plus size={14} />{t('automation.ux.addStep')}</CapabilityMenu>
    <button className="icon-btn" title={t('automation.ux.help')} onClick={() => setSelected('help')}><HelpCircle size={15} /></button>
  </>

  return (
    <div className={`auto-builder auto-workflow-builder ${fixedManual ? 'auto-builder-embedded' : ''}`} onPointerDownCapture={touch} onKeyDownCapture={touch}>
      <div className="auto-builder-title">
        <Workflow size={17} />{template
          ? <span data-template-origin>{template.market
            ? <span className="auto-builder-from" data-market-origin={template.market.itemId}>{t('automation.market.fromStore')} · </span>
            : <span className="auto-builder-from">{t('automation.template.fromPlugin', { plugin: template.pluginName })} · </span>}{template.market ? template.market.itemName : template.templateName}</span>
          : <span>{editing ? t('automation.builder.editTitle') : t('automation.builder.title')}</span>}
        <button className="btn ghost sm" disabled={busy} onClick={() => leave()}>{t('common.cancel')}</button>
      </div>
      {!!template?.market?.missing?.length && <MarketSlots market={template.market} />}
      {suggestion && <SuggestionNote s={suggestion} />}
      <div className="auto-builder-workspace" hidden={!extendView && inspectorOpen}>
        <WorkflowCanvas nodes={flowNodes} selected={inspectorOpen ? selected : ''} onSelect={setSelected}>{additions}</WorkflowCanvas>
      </div>
      <AutomationExtension controller={extendView} open={inspectorOpen} title={t('automation.ux.setup')} onClose={() => setInspectorOpen(false)}>
        {!extendView && <button className="btn ghost sm auto-inline-back" onClick={() => setInspectorOpen(false)}><ArrowLeft size={14} />{t('automation.ux.flow')}</button>}
        <div className="auto-inspector" aria-label={t('automation.ux.setup')}>
      <div className="auto-node" hidden={selected !== 'trigger'}>

        <div className="auto-node-head"><span className="auto-ic"><Zap size={14} /></span>{t('automation.builder.trigger')}</div>
        <div className="field">
          <label>{t('automation.builder.desc')}</label>
          <input aria-label={t('automation.builder.desc')} type="text" value={desc} maxLength={200} placeholder={t('automation.builder.descPh')} onChange={(e) => setDesc(e.target.value)} />
        </div>
        {!fixedManual && (
          <div className="field">
            <label>{t('automation.builder.condType')}</label>
            {triggerMenu(sources).map(({ group, items: all }) => {
              const items = allowed ? all.filter(i => i.kind === 'timer' || i.kind === 'manual') : all
              if (!items.length) return null
              const off = items.every((i) => i.source && !i.source.available)
              return (
                <div className="auto-trigger-group" data-trigger-group={group} key={group}>
                  <span className="auto-group-label">{t(`automation.group.${group}`)}</span>
                  <div className="auto-seg" title={off ? t('automation.group.computerOff') : undefined}>
                    {items.map((item) => (
                      <button key={item.id} data-trigger={item.id} disabled={!!item.source && !item.source.available} title={item.source?.reason ? noticeText(t, item.source.reason) : undefined}
                        className={(item.kind === 'param' ? sourceId === item.id && kind === 'param' : kind === item.kind) ? 'active' : ''} onClick={() => pickTrigger(item)}>
                        {item.kind === 'param' && item.source ? sourceName(item.source) : kindLabel(item.kind)}
                      </button>
                    ))}
                  </div>
                </div>
              )
            })}
            {editing?.enabled && editing.notice && <div className="auto-hint auto-fact-warn">{noticeText(t, editing.notice)}</div>}
          </div>
        )}
        {kind === 'param' && source?.params.filter((p) => !p.hidden).map((p) => (
          <div className="field" key={p.key}>
            <label>{p.name[currentLocale() === 'zh' ? 'zh' : 'en']}</label>
            {p.type === 'app' ? (
              <>
                {/* 选到最近用过的 App 存它的 ID(改名不失效);手输的按名字认。 */}
                <input type="text" list="auto-recent-apps" aria-label={p.key} value={paramValues.appName ?? paramValues[p.key] ?? ''} placeholder={t('automation.param.pickApp')}
                  onChange={(e) => {
                    const name = e.target.value
                    const hit = recentApps.find((a) => a.name === name)
                    setParamValues((v) => ({ ...v, [p.key]: hit?.bundleId ?? name, appName: name }))
                  }} />
                <datalist id="auto-recent-apps">{recentApps.map((a) => <option key={a.bundleId} value={a.name} />)}</datalist>
              </>
            ) : (
              <input type={p.type === 'number' ? 'number' : 'text'} aria-label={p.key} min={p.min} max={p.max} value={paramValues[p.key] ?? ''} onChange={(e) => setParamValues((v) => ({ ...v, [p.key]: e.target.value }))} />
            )}
          </div>
        ))}
        {kind === 'db_changed' && (
          <>
            <div className="field">
              <label>{t('automation.builder.dbPath')}</label>
              <select value={dbPath} onChange={(e) => { setDbPath(e.target.value); setDbColumnIds([]) }}>
                <option value="">{t('automation.builder.dbPickDb')}</option>
                {dbFiles.map((f) => <option key={f} value={f}>{f}</option>)}
                {dbPath && !dbFiles.includes(dbPath) && <option value={dbPath}>{dbPath}</option>}
              </select>
            </div>
            <div className="field">
              <label>{t('automation.builder.dbEvent')}</label>
              <div className="auto-seg">
                <button className={dbEvent === 'row_added' ? 'active' : ''} onClick={() => setDbEvent('row_added')}>{t('automation.builder.dbEventRow')}</button>
                <button className={dbEvent === 'cell_changed' ? 'active' : ''} onClick={() => setDbEvent('cell_changed')}>{t('automation.builder.dbEventCell')}</button>
              </div>
            </div>
            {dbEvent === 'cell_changed' && (
              <>
                <div className="field">
                  <label>{t('automation.builder.dbColumn')}</label>
                  <div className="auto-checks">
                    {(dbCols ?? []).map((c) => (
                      <label className="auto-check" key={c.id}>
                        <input type="checkbox" checked={dbColumnIds.includes(c.id)} onChange={(e) => toggleDbColumn(c.id, e.target.checked)} />
                        {c.name}
                      </label>
                    ))}
                    {/* 规则里存着、当前表里已没有(或表还没加载)的列 id:照旧显示成 (id),可以取消勾选,别静默丢 */}
                    {dbColumnIds.filter((id) => !(dbCols ?? []).some((c) => c.id === id)).map((id) => (
                      <label className="auto-check" key={id}>
                        <input type="checkbox" checked onChange={() => toggleDbColumn(id, false)} />
                        ({id})
                      </label>
                    ))}
                    {!dbCols && <span className="auto-hint">{t('automation.builder.dbColsLoading')}</span>}
                  </div>
                  <div className="auto-hint">{t('automation.builder.dbColumnsHint')}</div>
                </div>
                <div className="field">
                  <label>{t('automation.builder.dbEquals')}</label>
                  <input type="text" value={dbEquals} maxLength={200} placeholder={t('automation.builder.dbEqualsPh')} onChange={(e) => setDbEquals(e.target.value)} />
                </div>
              </>
            )}
            {/* 附加条件放在 cell_changed 块**之外**:row_added 也能用(ERP「出库 row_added 且 配件 不为空」)。
                列下拉用 dbColsRaw 不用 dbCols:监听列要求落盘列(游标比得到),where 比的是物化后的值,公式/引用列也行。 */}
            <div className="field">
              <label>{t('automation.builder.dbWhere')}</label>
              {dbWhere.map((w, wi) => (
                <div className="auto-inline" key={wi}>
                  <select value={w.column} onChange={(e) => patchWhere(wi, { column: e.target.value })}>
                    <option value="">{dbColsRaw ? t('automation.builder.dbPickCol') : t('automation.builder.dbColsLoading')}</option>
                    {(dbColsRaw ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    {w.column && !(dbColsRaw ?? []).some((c) => c.id === w.column) && <option value={w.column}>({w.column})</option>}
                  </select>
                  <select value={w.op} onChange={(e) => patchWhere(wi, { op: e.target.value as WhereDraft['op'] })}>
                    {WHERE_OPS.map((op) => (
                      <option key={op} value={op}>
                        {op === 'eq' ? t('automation.builder.dbWhereOpEq') : op === 'ne' ? t('automation.builder.dbWhereOpNe')
                          : op === 'empty' ? t('automation.builder.dbWhereOpEmpty') : t('automation.builder.dbWhereOpNotEmpty')}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    value={w.value}
                    maxLength={200}
                    disabled={w.op === 'empty' || w.op === 'notempty'}
                    placeholder={t('automation.builder.dbWhereValPh')}
                    onChange={(e) => patchWhere(wi, { value: e.target.value })}
                  />
                  <button className="icon-btn" title={t('common.delete')} onClick={() => setDbWhere((ws) => ws.filter((_, j) => j !== wi))}><Trash2 size={12} /></button>
                </div>
              ))}
              <button
                className="icon-btn"
                title={t('automation.builder.dbWhereAdd')}
                disabled={dbWhere.length >= MAX_WHERE}
                onClick={() => setDbWhere((ws) => [...ws, { column: '', op: 'eq', value: '' }])}
              >＋</button>
              <div className="auto-hint">{t('automation.builder.dbWhereHint')}</div>
            </div>
            <div className="auto-hint">{t('automation.builder.dbHint')}</div>
          </>
        )}
        {kind === 'manual' && <div className="auto-hint">{t('automation.builder.manualHint')}</div>}
        {kind === 'timer' && (
          <>
            <div className="field">
              <label>{t('automation.builder.timerMode')}</label>
              <div className="auto-seg">
                <button className={timerMode === 'daily_at' ? 'active' : ''} onClick={() => setTimerMode('daily_at')}>{t('automation.builder.timerDaily')}</button>
                <button className={timerMode === 'at' ? 'active' : ''} onClick={() => setTimerMode('at')}>{t('automation.builder.timerOnce')}</button>
                <button className={timerMode === 'every' ? 'active' : ''} onClick={() => setTimerMode('every')}>{t('automation.builder.timerEvery')}</button>
              </div>
            </div>
            {timerMode === 'daily_at' && (
              <div className="field"><label>{t('automation.builder.time')} {timerZone}</label><input type="time" value={time} onChange={(e) => setTime(e.target.value)} /></div>
            )}
            {timerMode === 'at' && (
              <div className="field">
                <label>{t('automation.builder.datetime')} {timerZone}</label>
                <input type="datetime-local" value={datetime} onChange={(e) => setDatetime(e.target.value)} />
                <div className="auto-hint">{expiredAt ? t('automation.builder.expiredReset') : t('automation.builder.onceHint')}</div>
              </div>
            )}
            {timerMode === 'every' && (
              <div className="field">
                <label>{t('automation.builder.interval')}</label>
                <div className="auto-inline">
                  <input type="number" value={ivlN} min={1} style={{ width: 90 }} onChange={(e) => setIvlN(e.target.value)} />
                  <select value={ivlUnit} onChange={(e) => setIvlUnit(e.target.value as 'm' | 'h' | 'd')}>
                    <option value="m">{t('automation.builder.unitM')}</option>
                    <option value="h">{t('automation.builder.unitH')}</option>
                    <option value="d">{t('automation.builder.unitD')}</option>
                  </select>
                </div>
                <div className="auto-hint">{t('automation.builder.everyHint')}</div>
              </div>
            )}
          </>
        )}
        {kind === 'event_seen' && (
          <div className="field">
            <label>{t('automation.builder.match')}</label>
            <input type="text" list="auto-event-catalog" value={match} maxLength={120} placeholder={t('automation.builder.matchPh')} onChange={(e) => setMatch(e.target.value)} />
            <datalist id="auto-event-catalog">
              {BUILTIN_EVENTS.map((ev) => <option key={ev} value={ev} />)}
              {listPluginAutomationEvents().map((ev) => <option key={ev.name} value={ev.name} label={ev.label} />)}
            </datalist>
            <div className="auto-hint">{t('automation.builder.matchHint')}</div>
          </div>
        )}
        {kind === 'file_chars_gte' && (
          <>
            <div className="field">
              <label>{t('automation.builder.path')}</label>
              <input type="text" value={path} placeholder="~/Forsion/Notes/xxx.md" onChange={(e) => setPath(e.target.value)} />
            </div>
            <div className="field">
              <label>{t('automation.builder.chars')}</label>
              <input type="number" value={n} min={1} onChange={(e) => setN(e.target.value)} />
            </div>
          </>
        )}
        {!allowed && !fixedManual && kind !== 'manual' && (
          <div className="field" data-rule-only>
            <label>{t('automation.only.title')}</label>
            <div className="auto-seg">
              {([['everyday', []], ['workdays', WEEKDAYS], ['weekend', WEEKEND]] as const).map(([k, days]) => (
                <button key={k} className={onlyDraft.weekdays.join() === days.join() ? 'active' : ''} onClick={() => setOnlyDraft((d) => ({ ...d, weekdays: [...days] }))}>{t(`automation.only.${k}`)}</button>
              ))}
            </div>
            <div className="auto-only-hours">
              <input type="number" aria-label={t('automation.only.from')} placeholder={t('automation.only.from')} min={0} max={24} value={onlyDraft.start} onChange={(e) => setOnlyDraft((d) => ({ ...d, start: e.target.value }))} />
              <input type="number" aria-label={t('automation.only.to')} placeholder={t('automation.only.to')} min={0} max={24} value={onlyDraft.end} onChange={(e) => setOnlyDraft((d) => ({ ...d, end: e.target.value }))} />
              <input type="number" aria-label={t('automation.only.maxLabel')} placeholder={t('automation.only.maxLabel')} min={1} max={50} value={onlyDraft.maxPerDay} onChange={(e) => setOnlyDraft((d) => ({ ...d, maxPerDay: e.target.value }))} />
            </div>
          </div>
        )}
      </div>

      {steps.map((s, i) => {
        const cat = s.type === 'tool_call' ? catalog.find((c) => c.name === s.tool) : undefined
        return (
          <div className="auto-node" key={s.key} hidden={selected !== String(s.key)}>
            <div className="auto-node-head">
              <span className="auto-ic">{stepIcon(s.type)}</span>
              {t('automation.builder.stepN', { n: String(i + 1) })} · {t(`automation.step.${s.type}`)}
              <span className="auto-step-tools">
                <button className="icon-btn" disabled={i === 0} title={t('automation.builder.moveUp')} onClick={() => moveStep(i, -1)}><ArrowUp size={12} /></button>
                <button className="icon-btn" disabled={i === steps.length - 1} title={t('automation.builder.moveDown')} onClick={() => moveStep(i, 1)}><ArrowDown size={12} /></button>
                <button className="icon-btn" title={t('common.delete')} onClick={() => { setSteps((ss) => ss.filter((x) => x.key !== s.key)); setSelected('trigger') }}><Trash2 size={12} /></button>
              </span>
            </div>
            {(s.type === 'notify' || s.type === 'remind') && (
              <>
                {s.type === 'remind' && <div className="auto-hint">{t('automation.step.remindHint')}</div>}
                <TemplateField label={t('automation.builder.notifyTitle')} value={s.title} maxLength={200} placeholder={t('automation.builder.notifyTitlePh')} onChange={(title) => patchStep(s.key, { title })} columns={dbCols} hasRow={kind === 'db_changed'} />
                <TemplateField label={t('automation.builder.notifyBody')} value={s.body} multiline onChange={(body) => patchStep(s.key, { body })} columns={dbCols} hasRow={kind === 'db_changed'} />
                <div className="auto-hint">{t('automation.builder.notifyHint')}</div>
              </>
            )}
            {s.type === 'send_message' && (
              <>
                <div className="field">
                  <label>{t('automation.send.sender')}</label>
                  <SelectField size="sm" field="automation-sender" ariaLabel={t('automation.send.sender')} value={s.agentSlug}
                    onChange={(agentSlug) => patchStep(s.key, { agentSlug })}
                    options={[
                      { value: '', label: t('automation.send.pickSender') },
                      ...agentDefs.map((d) => ({ value: d.slug, label: agentName(d) })),
                      ...(s.agentSlug && !agentDefs.some((d) => d.slug === s.agentSlug) ? [{ value: s.agentSlug, label: s.agentSlug }] : []),
                    ]} />
                </div>
                <div className="field">
                  <label>{t('automation.send.delivery')}</label>
                  <SelectField size="sm" field="automation-delivery" ariaLabel={t('automation.send.delivery')} value={s.delivery}
                    onChange={(delivery) => patchStep(s.key, { delivery: delivery === 'solo' ? 'solo' : 'inbox' })}
                    options={(['inbox', 'solo'] as const).map((value) => ({ value, label: t(`automation.send.${value}`) }))} />
                </div>
                <div className="field">
                  <label>{t('automation.send.source')}</label>
                  <div className="auto-seg" role="group" aria-label={t('automation.send.source')}>
                    {(['fixed', 'agent'] as const).map((source) => (
                      <button key={source} type="button" className={s.source === source ? 'active' : ''} aria-pressed={s.source === source}
                        onClick={() => patchStep(s.key, { source })}>{t(`automation.send.${source}`)}</button>
                    ))}
                  </div>
                </div>
                {s.source === 'fixed' ? (
                  <TemplateField label={t('automation.send.body')} value={s.body} multiline maxLength={AUTOMATION_MESSAGE_LIMIT[s.delivery]}
                    onChange={(body) => patchStep(s.key, { body })} columns={dbCols} hasRow={kind === 'db_changed'} />
                ) : (
                  <div className="field">
                    <label htmlFor={`automation-send-prompt-${s.key}`}>{t('automation.send.prompt')}</label>
                    <textarea id={`automation-send-prompt-${s.key}`} value={s.prompt} rows={3} maxLength={AUTOMATION_MESSAGE_PROMPT_LIMIT}
                      onChange={(e) => patchStep(s.key, { prompt: e.target.value })} />
                  </div>
                )}
                {s.delivery === 'solo' && <div className="auto-hint">{t('automation.send.soloHint')}</div>}
              </>
            )}
            {s.type === 'agent_run' && (
              <>
                {allowed && <div className="auto-hint">{t('automation.builder.accountCost')}</div>}
                <div className="field">
                  <label>{t('automation.builder.runner')}</label>
                  <SelectField size="sm" field="automation-runner" ariaLabel={t('automation.builder.runner')} value={s.agentSlug} onChange={(agentSlug) => patchStep(s.key, { agentSlug })}
                    options={[{ value: '', label: t('automation.builder.runnerPick') }, ...agentDefs.filter((d) => d.slug !== 'muse' && (!allowed || !d.engine?.trim())).map((d) => ({ value: d.slug, label: agentName(d) }))]} />
                </div>
                <div className="field">
                  <label>{t('automation.builder.prompt')}</label>
                  <textarea value={s.prompt} maxLength={500} placeholder={t('automation.builder.promptPh')} onChange={(e) => patchStep(s.key, { prompt: e.target.value })} />
                </div>
              </>
            )}
            {(s.type === 'db_row_add' || s.type === 'db_row_edit') && (
              <>
                <div className="field">
                  <label>{t('automation.builder.dbPath')}</label>
                  <select value={s.dbPath} onChange={(e) => patchStep(s.key, { dbPath: e.target.value })}>
                    <option value="">{t('automation.builder.dbPickDb')}</option>
                    {dbFiles.map((f) => <option key={f} value={f}>{f}</option>)}
                    {s.dbPath && !dbFiles.includes(s.dbPath) && <option value={s.dbPath}>{s.dbPath}</option>}
                  </select>
                </div>
                {s.type === 'db_row_edit' && (
                  <div className="field">
                    <label>{t('automation.builder.dbRowId')}</label>
                    <input
                      type="text"
                      value={s.rowId}
                      placeholder={kind === 'db_changed' ? t('automation.builder.dbRowIdPh') : t('automation.builder.dbRowIdRequired')}
                      onChange={(e) => patchStep(s.key, { rowId: e.target.value })}
                    />
                  </div>
                )}
                {s.type === 'db_row_edit' && (
                  <>
                    {/* 自由文本不做下拉:rowFrom 的列属于触发表、match.column 属于目标表,两个列源各异且目标表没有响应式 selector。 */}
                    <div className="field">
                      <label>{t('automation.builder.dbRowFrom')}</label>
                      <input
                        type="text"
                        value={s.rowFrom}
                        maxLength={200}
                        placeholder={t('automation.builder.dbRowFromPh')}
                        onChange={(e) => patchStep(s.key, { rowFrom: e.target.value })}
                      />
                    </div>
                    <div className="field">
                      <label>{t('automation.builder.dbMatch')}</label>
                      <div className="auto-inline">
                        <input
                          type="text"
                          value={s.matchColumn}
                          maxLength={200}
                          placeholder={t('automation.builder.dbCellKey')}
                          style={{ width: 120 }}
                          onChange={(e) => patchStep(s.key, { matchColumn: e.target.value })}
                        />
                        <input
                          type="text"
                          value={s.matchValue}
                          maxLength={2000}
                          placeholder={t('automation.builder.dbMatchValPh')}
                          onChange={(e) => patchStep(s.key, { matchValue: e.target.value })}
                        />
                      </div>
                      <div className="auto-hint">{t('automation.builder.dbTargetHint')}</div>
                    </div>
                  </>
                )}
                <div className="field">
                  <label>{t('automation.builder.dbCells')}</label>
                  {s.cells.map((c, ci) => (
                    <div className="auto-inline" key={ci}>
                      <input
                        type="text"
                        value={c.k}
                        placeholder={t('automation.builder.dbCellKey')}
                        style={{ width: 120 }}
                        onChange={(e) => patchStep(s.key, { cells: s.cells.map((x, j) => (j === ci ? { ...x, k: e.target.value } : x)) })}
                      />
                      <input
                        type="text"
                        value={c.v}
                        placeholder={ci === 0 ? t('automation.builder.dbCellValPh') : t('automation.builder.dbCellVal')}
                        onChange={(e) => patchStep(s.key, { cells: s.cells.map((x, j) => (j === ci ? { ...x, v: e.target.value } : x)) })}
                      />
                      <button className="icon-btn" title={t('common.delete')} disabled={s.cells.length <= 1} onClick={() => patchStep(s.key, { cells: s.cells.filter((_, j) => j !== ci) })}><Trash2 size={12} /></button>
                    </div>
                  ))}
                  <button className="icon-btn" title={t('automation.builder.dbCellAdd')} onClick={() => patchStep(s.key, { cells: [...s.cells, { k: '', v: '' }] })}>＋</button>
                  <div className="auto-hint">{t('automation.builder.dbCellsHint')}</div>
                </div>
                {s.type === 'db_row_add' && (
                  <div className="field">
                    <label>{t('automation.builder.dbSkipIfEmpty')}</label>
                    <input
                      type="text"
                      value={s.skipIfEmpty}
                      maxLength={200}
                      placeholder={t('automation.builder.dbSkipIfEmptyPh')}
                      onChange={(e) => patchStep(s.key, { skipIfEmpty: e.target.value })}
                    />
                  </div>
                )}
              </>
            )}
            {s.type === 'tool_call' && (
              <>
                <div className="field">
                  <label>{t('automation.builder.tool')}</label>
                  <select value={s.tool} onChange={(e) => {
                    const tool = catalog.find((item) => item.name === e.target.value)
                    const argValues = Object.fromEntries((tool?.parameters.required || [])
                      .filter((key) => tool?.parameters.properties?.[key]?.type === 'boolean').map((key) => [key, 'false']))
                    patchStep(s.key, { tool: e.target.value, argValues })
                  }}>
                    <option value="">{t('automation.builder.toolPick')}</option>
                    {catalog.map((c) => (
                      <option key={c.name} value={c.name}>{c.name}{c.dangerous ? ' ⚠' : ''}</option>
                    ))}
                  </select>
                  {cat && <div className="auto-hint">{cat.description}{cat.dangerous ? ` · ${t('automation.builder.dangerous')}` : ''}</div>}
                </div>
                {cat && Object.entries(cat.parameters.properties || {}).map(([pname, p]) => {
                  const required = (cat.parameters.required || []).includes(pname)
                  const label = `${pname}${required ? ' *' : ''}`
                  const val = s.argValues[pname] || ''
                  const setVal = (v: string): void => patchStep(s.key, { argValues: { ...s.argValues, [pname]: v } })
                  return (
                    <div className="field" key={pname}>
                      <label title={p.description || ''}>{label}</label>
                      {p.enum?.length ? (
                        <select value={val} onChange={(e) => setVal(e.target.value)}>
                          <option value=""></option>
                          {p.enum.map((v) => <option key={v} value={v}>{v}</option>)}
                        </select>
                      ) : p.type === 'boolean' ? (
                        <label className="auto-check"><input type="checkbox" checked={val === 'true'} onChange={(e) => setVal(e.target.checked ? 'true' : 'false')} /> {p.description || ''}</label>
                      ) : p.type === 'number' ? (
                        <input type="number" value={val} onChange={(e) => setVal(e.target.value)} />
                      ) : p.type === 'string' ? (
                        <textarea rows={2} value={val} placeholder={p.description || ''} onChange={(e) => setVal(e.target.value)} />
                      ) : (
                        <textarea rows={2} value={val} placeholder={`JSON — ${p.description || ''}`} onChange={(e) => setVal(e.target.value)} />
                      )}
                    </div>
                  )
                })}
              </>
            )}
          </div>
        )
      })}

      {steps.length === 0 && wakeMuse && kind !== 'manual' && (
        <div className="auto-node auto-node-muse" hidden={selected !== 'muse'}>
          <div className="auto-node-head"><span className="auto-ic"><Sparkles size={14} /></span>{t('automation.step.wake')}</div>
          <div className="auto-hint">{t('automation.step.wakeHint')}</div>
          <div className="field">
            <label>{t('automation.builder.prompt')}</label>
            <textarea value={musePrompt} maxLength={500} placeholder={t('automation.builder.promptPh')} onChange={(e) => setMusePrompt(e.target.value)} />
          </div>
        </div>
      )}

      <div className="auto-node auto-review" hidden={selected !== 'review'}>
        <div className="auto-node-head"><CheckCircle2 size={16} />{t('automation.ux.review')}</div>
        <p className="auto-hint">{t('automation.ux.enableHint')}</p>
        <label className="auto-check"><input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />{t('automation.ux.enabledLabel')}</label>
        {issues.length ? <div className="auto-validation" role="status"><strong>{t('automation.ux.checklist')}</strong>{issues.map((issue, i) => <button key={i} onClick={() => setSelected(issue.node)}>{issue.text}</button>)}</div>
          : <p className="auto-ready"><CheckCircle2 size={14} />{t('automation.ux.allReady')}</p>}
      {showCooldown && (
        <div className="auto-guard">
          <label>{t('automation.builder.cooldown')}</label>
          {/* E6:多维表触发的纯动作链下限 0(链式规则要能不冷却);含 agent 步仍 1h。 */}
          <input type="number" value={cooldown} {...(templateDefaultCooldown ? { placeholder: t('automation.template.cooldownDefault') } : {})} min={hasAgentStep ? 1 : kind === 'db_changed' ? 0 : 0.25} step="1" onChange={(e) => { cooldownTouched.current = true; setCooldown(e.target.value) }} />
          <span className="auto-hint">
            {hasAgentStep ? t('automation.builder.cooldownAgentHint') : kind === 'db_changed' ? t('automation.builder.cooldownDbHint') : t('automation.builder.cooldownHint')}
          </span>
        </div>
      )}

      </div>
      <div className="auto-node" hidden={selected !== 'help'}>
        <h3>{t('automation.ux.flow')}</h3><p className="auto-hint">{t('automation.ux.canvasOrder')}</p>
        <p className="auto-hint">{t('automation.ux.nativeHint')}</p>
      </div>
      </div>
      </AutomationExtension>
      <div className="auto-builder-actions auto-builder-footer">
        <div className="auto-save-status" aria-live="polite">
          {error ? <span role="alert">{error}</span> : issues.length ? <button onClick={() => setSelected(issues[0].node)}>{issues[0].text}{issues.length > 1 ? ` (+${issues.length - 1})` : ''}</button> : <span>{t('automation.ux.allReady')}</span>}
        </div>
        {existing && <button className="btn sm" data-market-open-existing onClick={() => void useAutomation.getState().openRule(existing)}>{t('automation.market.openRule')}</button>}
        {conflict && <>
          <button className="btn ghost sm" disabled={busy} onClick={() => { st.bump(); leave(false) }}>{t('automation.builder.discardEdits')}</button>
          <button className="btn ghost sm" disabled={!canSave || busy} onClick={() => void save(lastMode.current, true)}>{t('automation.builder.saveAnyway')}</button>
        </>}
        <button className="btn ghost sm" onClick={() => setSelected('review')}>{t('automation.ux.review')}</button>
        {!allowed && canObserve(condType) && !keepsObserving && <button className="btn ghost sm" disabled={!canSave || busy} onClick={() => void save('observe')}>{t('automation.ux.saveObserve')}</button>}
        <button className="btn sm" data-auto-builder-save="" disabled={!canSave || busy} onClick={() => void save()}>{busy ? '…' : t(keepsObserving ? 'automation.ux.saveObserve' : enabled ? 'automation.ux.saveEnabled' : 'automation.ux.savePaused')}</button>
      </div>
    </div>
  )
}

/** 商店草稿「添加时要填」:按参数键一处填,填进去 = 代入草稿里这个参数的每一处后原地重开(还没填的照样挡保存)。 */
function MarketSlots({ market }: { market: NonNullable<TemplateDraftState['market']> }): React.ReactElement {
  const { t } = useI18n()
  const [vals, setVals] = useState<Record<string, string>>({})
  const name = (k: string): string => market.params.find((p) => p.key === k)?.name || k
  return (
    <div className="auto-market-slots" data-market-slots>
      <div className="auto-market-slots-head">{t('automation.market.slots')}</div>
      {(market.missing ?? []).map((k) => (
        <label key={k} className="auto-market-slot" data-market-slot={k}>
          <span>{name(k)}</span>
          <input className="dialog-input" value={vals[k] ?? ''} onChange={(e) => setVals((m) => ({ ...m, [k]: e.target.value }))} />
        </label>
      ))}
      <button className="btn sm" data-market-slots-apply disabled={!Object.values(vals).some((v) => v.trim())} onClick={() => refillMarketDraft(market, vals)}>{t('automation.market.slotsApply')}</button>
    </div>
  )
}
