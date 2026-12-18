import { useEffect, useId, useState, type ReactNode } from 'react'
import { tooltipProps } from '@lcl/components'
import { Check, ChevronRight, CircleAlert, FolderPlus, Loader2, Sparkles, X } from 'lucide-react'
import { useApp } from '../stores/appStore'
import { getSpecialConfig, saveSpecialConfig, listModels, listAgents } from '../services/backendService'
import { museSettingTelemetry, quotaPromptTelemetry } from '../telemetrySend'
import type { ModelInfo, MuseConfig, NormalAgentDef, SpecialAgentsConfig, SpecialAgentsSummary, TanguDesktopConfig } from '../types'
import { registerMessages, useI18n } from '../i18n'
import { track } from '../achievements/store'
import { CapabilityMenu } from './CapabilityMenu'
import type { AccountQuotaView } from '../services/accountQuota'
import { useAccountQuota } from '../services/useAccountQuota'
import { MuseRuntimeLog } from './MuseRuntimeLog'
import { ModelSelect } from './ModelSelect'
import { catalogStatusOf, type CatalogStatus } from './modelDisplayName'
import { BackgroundQuotaTag } from './BackgroundQuotaTag'
import './specialAgents.css'
import { homeTarget, connectionKey } from '../services/engine/targets'
import { agentName } from '../agentName'

registerMessages({
  'specialUi.followLocal': { zh: '跟随本机后台任务', en: 'Follow local background tasks' },
  'specialUi.museSummary': { zh: '按节奏主动工作', en: 'Works proactively on a schedule' },
  // 12-05 史官退场第 2 步:记忆补记归卜算子,开关和轮数在 设置 › 记忆(一项设置只在一处,这里只放链接行)
  'specialUi.fillIn': { zh: '也负责记忆补记', en: 'Also fills in memory' },
  'specialUi.fillInHint': { zh: 'Agent 没记时每隔几轮帮它补，开关和轮数在「设置 › 记忆」。', en: 'When an agent forgets to save something, Muse fills it in every few rounds. The switch and round count are in Settings › Memory.' },
  'specialUi.fillInMuseOff': { zh: '卜算子关着也照跑。', en: 'This keeps running even while Muse is off.' },
  'specialUi.fillInOpen': { zh: '去设置', en: 'Open settings' },
  'specialUi.cloudNone': { zh: '云端没有卜算子。记忆补记和会话标题在「设置 › 记忆」里。', en: 'Muse does not run in the cloud. Memory fill-in and session titles are in Settings › Memory.' },
  'specialUi.saved': { zh: '更改已保存', en: 'Changes saved' },
  'specialUi.draft': { zh: '有未保存的更改', en: 'Unsaved changes' },
  'specialUi.save': { zh: '保存更改', en: 'Save changes' },
  'specialUi.discard': { zh: '放弃修改', en: 'Discard changes' },
  'specialUi.saveHint': { zh: '修改后保存，新的设置才会生效。', en: 'Save your changes to apply the new settings.' },
  'specialUi.retry': { zh: '重新加载', en: 'Try again' },
  'specialUi.loadFailed': { zh: '暂时无法读取卜算子设置。', en: 'Muse settings could not be loaded.' },
  // P1-K10b:设备页的引擎是那台电脑,GET /agent/special/config 对远程来源只回开关与两个节奏值(提示词、授权文件夹、模型、时段、预算不回)。
  // Muse 的权限档 / 心跳经 muse/status 仍对远端可读(MuseView 与 Muse Space 要用;P1-M1A 起那条也投影、/agent/agents 不再回人格)—— 这句文案只说「这页显示什么」,不宣称别处也藏了
  'specialUi.remoteOnly': { zh: '卜算子只能在运行它的那台电脑上设置。这里只显示它是否开启。', en: 'Muse can only be set up on the computer it runs on. This page only shows whether it is on.' },
  'specialUi.maxDm': { zh: '每天最多主动找你几次（0 = 不限）', en: 'Daily message limit (0 = no limit)' },
  'specialUi.inboxAuto': { zh: 'Muse 替你标已读', en: 'Muse marks as read' },
  'specialUi.inboxAutoHint': { zh: '点一下就不再替你标。', en: 'Click one to stop.' },
  'specialUi.inboxCat.muse': { zh: 'Muse 自己发的信', en: 'Mail from Muse' },
  'specialUi.inboxCat.update': { zh: '版本更新', en: 'Updates' },
  'specialUi.inboxCat.store': { zh: '商店上新', en: 'Store news' },
  'specialUi.inboxCat.maintenance': { zh: '维护通知', en: 'Maintenance' },
  'specialUi.addFolder': { zh: '添加文件夹', en: 'Add folder' },
  'specialUi.cacheKeepalive': { zh: '延续提示词缓存（实验性）', en: 'Keep prompt cache warm (experimental)' },
  'specialUi.cacheHint': {
    zh: '从下一轮开始，定期向同一模型重发上轮请求的固定前缀，不执行任务。间隔应短于缓存有效期。请求可能计费，不保证命中。',
    en: 'Between cycles, Muse resends the stable prefix of its last request to the same model without running tasks. Choose an interval shorter than the cache lifetime. Requests may cost money even on a miss.',
  },
  'specialUi.cacheUnsupported': { zh: '当前引擎不支持延续提示词缓存，请先更新引擎。', en: 'Update the engine to use prompt cache refresh.' },
  'specialUi.cacheInterval': { zh: '续缓存间隔（分钟）', en: 'Cache refresh interval (minutes)' },
  'specialUi.cacheEvery': { zh: '每', en: 'Every' },
  'specialUi.cacheMinutes': { zh: '分钟', en: 'min' },
  'specialUi.cachePaused': { zh: '已暂停。开启心跳并将续缓存间隔设得比心跳短即可生效。', en: 'Paused. Enable heartbeats and choose a shorter interval than the heartbeat.' },
  'specialUi.startHour': { zh: '开始时间（小时）', en: 'Start time (hour)' },
  'specialUi.endHour': { zh: '结束时间（小时）', en: 'End time (hour)' },
  'bgQuota.title': { zh: '后台额度', en: 'Background quota' },
  'bgQuota.lead': {
    zh: 'AI 额度之外额外的一份，只计卜算子（含补记、摘要、整理）和自动化用云端默认后台模型（{model}）的用量。剩余多少、用完后是否改用 AI 额度继续、从 AI 额度转入，都在「Forsion 云端 → 额度与积分」里。',
    en: 'An extra allowance on top of your AI quota, used only by Muse (including memory fill-in, summaries and tidying) and automations on the cloud default background model ({model}). What is left, whether to continue on your AI quota when it runs out, and moving quota in are all under Forsion Cloud → Quota & points.',
  },
  'bgQuota.otherModel': {
    zh: 'Muse 当前用的是 {model}，不计入后台额度，会消耗 AI 额度。',
    en: 'Muse is set to {model}, which does not count toward the background quota and uses your AI quota instead.',
  },
  'bgQuota.manage': { zh: '打开额度与积分', en: 'Open Quota & points' },
})

function Toggle({ value, onChange, label, disabled = false }: { value: boolean; onChange: (value: boolean) => void; label: string; disabled?: boolean }) {
  return <button type="button" className="special-toggle" role="switch" aria-checked={value} aria-label={label} disabled={disabled} onClick={() => onChange(!value)}><span /></button>
}
function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  const id = useId()
  return <div className="special-field" role="group" aria-labelledby={id}><span id={id}>{label}</span>{children}{hint && <p>{hint}</p>}</div>
}
type NumberProps = { label: string; value: number; onChange: (n: number) => void; min: number; max: number; disabled?: boolean }
function NumberInput({ label, value, onChange, min, max, disabled }: NumberProps) {
  const [text, setText] = useState(String(value))
  useEffect(() => setText(String(value)), [value])
  const commit = () => { const next = text.trim() && Number.isFinite(Number(text)) ? Math.min(max, Math.max(min, Math.floor(Number(text)))) : value; setText(String(next)); onChange(next) }
  return <input aria-label={label} disabled={disabled} type="number" min={min} max={max} value={text} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit() } }} />
}
function NumberField({ hint, ...props }: NumberProps & { hint?: string }) {
  return <Field label={props.label} hint={hint}><NumberInput {...props} /></Field>
}

/**
 * Forsion 后台额度(账号级,服务端真源;不走本页的草稿 / 保存流程,点了就生效)。
 * 只在宿主有额度接口、且服务端配了计入模型(background.modelId)时出现。museModelId = Muse 显式选的模型('' = 跟随云端)。
 */
/** 后台额度:剩余量与操作(用完改用 AI 额度继续 / 从 AI 额度转入)2026-09-28 起都在「Forsion 云端 → 额度与积分」(Extend 画的页),
 *  这里只留说明、Muse 专属的「当前模型不计入后台额度」提示和一个跳转 —— 同一组开关原来在这、网页、提醒条三处各有一份。 */
function BackgroundQuotaSection({ quota, museModelId, modelLabel }: { quota: AccountQuotaView | null; museModelId: string; modelLabel: (id: string) => string }) {
  const { t } = useI18n()
  const bg = quota?.background
  const visible = !!window.tangu?.accountQuota && !!bg?.modelId
  // 匿名遥测 v3:Muse 设置里的后台额度说明露出一次(挂上 / 从没有变成有;重渲染不算)
  useEffect(() => { if (visible) quotaPromptTelemetry('muse-settings', 'shown') }, [visible])
  if (!visible || !bg?.modelId) return null
  return <>
    <div className="special-section-title">{t('bgQuota.title')}</div>
    <div className="special-bgquota">
      <p className="special-bgquota-lead">{t('bgQuota.lead', { model: modelLabel(bg.modelId) })}</p>
      {/* museModelId = Muse 实际用的:显式选的,或跟随时本机「设置 → 模型 → 后台任务」槽(config.json models.background)选的那个 */}
      {!!museModelId && museModelId !== bg.modelId && <p className="special-bgquota-warn">{t('bgQuota.otherModel', { model: modelLabel(museModelId) })}</p>}
      {!!window.tangu?.cloudInvoke && (
        <button type="button" className="btn ghost sm" onClick={() => { quotaPromptTelemetry('muse-settings', 'bgSettings'); useApp.getState().openSettings('forsion/fx:forsion-extend:quota' as Parameters<ReturnType<typeof useApp.getState>['openSettings']>[0]) }}>
          {t('bgQuota.manage')} <ChevronRight size={12} aria-hidden="true" />
        </button>
      )}
    </div>
  </>
}

type SpecialDraft = { conf: SpecialAgentsConfig; baseline: SpecialAgentsConfig; folders: string }
const specialDrafts = new Map<string, SpecialDraft>()

/**
 * 设置 › Agent › 卜算子(原「后台 Agent」子页,12-05 史官退场第 2 步):只剩卜算子一张卡,子页 id `ag-special` 不改(深链、搜索照旧)。
 * 记忆补记归卜算子,但开关和轮数在「设置 › 记忆」—— 这里标题下只放一行链接(一项设置只在一处);卜算子关着时那行写明补记照跑。
 * ⚠️ 保存只发 muse 段:引擎收到 historian 的开关键会镜像成 memory 段(mirrorLegacyHistorian),盖掉「记忆」页的值。
 * Explicit, field-level saves keep text editing stable and preserve unrelated backend changes.
 */
export function SpecialAgentsTab({ cfg, localHost = false, onOpenMemory }: { cfg: TanguDesktopConfig; localHost?: boolean; onOpenMemory?: () => void }) {
  const { t } = useI18n()
  const draftKey = connectionKey(cfg)
  const [conf, setConf] = useState<SpecialAgentsConfig | null>(null)
  const [baseline, setBaseline] = useState<SpecialAgentsConfig | null>(null)
  const [logOpen, setLogOpen] = useState(false)
  const [folders, setFolders] = useState('')
  const [models, setModels] = useState<ModelInfo[]>([])
  const [catalogStatus, setCatalogStatus] = useState<CatalogStatus>('loading')
  const [agents, setAgents] = useState<NormalAgentDef[]>([])
  const [slotDefault, setSlotDefault] = useState('')
  // 本机「设置 → 模型 → 后台任务」槽:Muse 跟随时先落到它,再落到云端的后台模型(引擎同一顺序)
  const [localBg, setLocalBg] = useState('')
  const quota = useAccountQuota()
  useEffect(() => { void window.tangu?.getConfig?.().then((c) => setLocalBg(String((c as { backgroundModelId?: string } | null)?.backgroundModelId || ''))).catch(() => {}) }, [])
  // 云端(web/安卓)没有卜算子:按轮补记与标题在「设置 › 记忆」里
  const [cloud, setCloud] = useState(false)
  // 远程来源(设备页)只拿到开关摘要:不渲染编辑器(远端本就写不进去),只读显示开关状态(P1-K10b)
  const [remoteView, setRemoteView] = useState<SpecialAgentsSummary | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    let alive = true
    setLoading(true); setError(''); setCatalogStatus('loading')
    getSpecialConfig(homeTarget()).then((r) => { if (!alive) return; if (r.remote) { setRemoteView(r.config); return } setRemoteView(null); setCloud(!!r.cloud); const cached = specialDrafts.get(draftKey); setConf(cached?.conf || r.config); setBaseline(cached?.baseline || r.config); setFolders(cached?.folders ?? r.config.muse.allowedFolders.join('\n')) }).catch(() => { if (alive) setError(t('specialUi.loadFailed')) }).finally(() => { if (alive) setLoading(false) })
    listModels(homeTarget()).then((r) => { if (alive) { setModels(r.models); setCatalogStatus(catalogStatusOf(r)); setSlotDefault(r.backgroundModelId || r.defaultModelId || '') } }).catch(() => { if (alive) setCatalogStatus('failed') })
    listAgents(homeTarget()).then((r) => { if (alive) setAgents(r) }).catch(() => {})
    return () => { alive = false }
  }, [cfg, retry]) // Locale changes must not replace unsaved text.
  const changeMuse = (patch: Partial<MuseConfig>) => { setConf((c) => c && ({ ...c, muse: { ...c.muse, ...patch } })); setNotice('') }
  const dirty = !!conf && !!baseline && (JSON.stringify(conf.muse) !== JSON.stringify(baseline.muse) || folders !== baseline.muse.allowedFolders.join('\n'))
  useEffect(() => {
    if (!conf || !baseline || loading) return
    if (dirty) specialDrafts.set(draftKey, { conf, baseline, folders })
    else specialDrafts.delete(draftKey)
  }, [conf, baseline, folders, dirty, draftKey, loading])
  const save = async () => {
    if (!conf || !baseline || busy) return
    setBusy(true); setError(''); setNotice('')
    const next = { ...conf.muse, allowedFolders: [...new Set(folders.split('\n').map((s) => s.trim()).filter(Boolean))] }
    const diff = <T extends object>(a: T, b: T): Partial<T> => Object.fromEntries(Object.entries(a).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(b[key as keyof T]))) as Partial<T>
    try {
      const museDiff = diff(next, baseline.muse)
      const saved = await saveSpecialConfig(homeTarget(), { muse: museDiff })
      if ((museDiff.cacheKeepalive !== undefined && saved.muse.cacheKeepalive !== museDiff.cacheKeepalive) ||
          (museDiff.cacheKeepaliveMinutes !== undefined && saved.muse.cacheKeepaliveMinutes !== museDiff.cacheKeepaliveMinutes)) {
        setError(t('specialUi.cacheUnsupported'))
        return
      }
      museSettingTelemetry(museDiff)
      if (!baseline.muse.enabled && saved.muse.enabled) track('special.enable')
      setConf(saved); setBaseline(saved); setFolders(saved.muse.allowedFolders.join('\n')); setNotice(t('specialUi.saved'))
      void useApp.getState().refreshSpecialEnabled(cfg)
    } catch (e: any) { setError(t('settings.special.saveFail', { e: e?.message || e })) } finally { setBusy(false) }
  }
  const fillInRow = (museOff: boolean) => <div className="special-toggle-row special-fillin-link" data-special-fillin="">
    <div><strong>{t('specialUi.fillIn')}</strong><p>{t('specialUi.fillInHint')}{museOff && ` ${t('specialUi.fillInMuseOff')}`}</p></div>
    {onOpenMemory && <button type="button" className="btn ghost sm" onClick={onOpenMemory}>{t('specialUi.fillInOpen')} <ChevronRight size={12} aria-hidden="true" /></button>}
  </div>
  if (loading) return <div className="special-loading" role="status"><Loader2 size={15} className="spin" />{t('common.loading')}</div>
  if (remoteView) return <div className="special-agents">
    <p className="special-intro">{t('specialUi.remoteOnly')}</p>
    <div className="special-agent-nav special-agent-nav--single">
      {(() => { const on = !!remoteView.muse?.enabled; return <div className="special-agent-status"><Sparkles size={18} /><span><strong>{t('settings.special.muse')}</strong><small>{t('specialUi.museSummary')}</small></span><i className={on ? 'on' : ''}>{t(on ? 'settings.special.on' : 'settings.special.off')}</i></div> })()}
    </div>
  </div>
  if (!conf || !baseline) return <div className="special-loading" role="alert">{error}<button className="btn" onClick={() => setRetry((n) => n + 1)}>{t('specialUi.retry')}</button></div>
  if (cloud) return <div className="special-agents"><p className="special-intro">{t('specialUi.cloudNone')}</p>{onOpenMemory && <button type="button" className="btn ghost sm" onClick={onOpenMemory}>{t('specialUi.fillInOpen')} <ChevronRight size={12} aria-hidden="true" /></button>}</div>
  const m = conf.muse
  const heartbeat = m.heartbeatMinutes ?? ((m.heartbeatHours ?? 2) * 60)
  const cacheMinutes = m.cacheKeepaliveMinutes ?? 20
  const museMode = m.mode || 'ask'
  const choice = (label: string, value: string, options: { id: string; label: string }[], onChange: (v: string) => void, searchLabel?: string) => <CapabilityMenu label={label} selection searchLabel={searchLabel} items={options.map((o) => ({ ...o, selected: o.id === value, onSelect: () => onChange(o.id) }))}><span>{options.find((o) => o.id === value)?.label || value}</span><ChevronRight size={13} /></CapabilityMenu>
  // 和引导、「设置 → 模型」同一个分组选择器(11-09 方案 A);计入后台额度的模型贴标签,读不到额度 = 不贴
  // 不选 = 跟随:引擎 resolveBackgroundModelId —— 本机后台任务那格 → 云端后台模型 → 默认模型。显示、标签、下面的说明用同一个
  const bgQuotaModel = quota?.background?.modelId || ''
  const localPick = localBg && models.some((item) => item.id === localBg) ? localBg : ''
  const followTarget = localPick || slotDefault
  const museTag = (id: string) => bgQuotaModel && (id || followTarget) === bgQuotaModel ? <BackgroundQuotaTag /> : null
  // 不传 ariaLabel:按钮的可读名就是当前模型,「模型」二字由外面 Field 的 group 标签给
  const model = (value: string, onChange: (v: string) => void, tagFor?: (id: string) => ReactNode) => <ModelSelect models={models} value={value} onChange={onChange} catalogStatus={catalogStatus}
    cloudDefaultId={followTarget || null} defaultLabel={localPick ? t('specialUi.followLocal') : slotDefault ? undefined : t('agentProfile.default')} tagFor={tagFor} />
  // 「当前模型不计入后台额度」只对 Forsion 的模型说;自己接的 Key 费用算在那家,不扣 AI 额度
  const museEffective = m.modelId || localPick
  const museQuotaModel = museEffective && models.find((item) => item.id === museEffective)?.source !== 'direct' ? museEffective : ''
  const toggleRow = (label: string, value: boolean, onChange: (v: boolean) => void, hint?: string) => <div className="special-toggle-row"><div><strong>{label}</strong>{hint && <p>{hint}</p>}</div><Toggle label={label} value={value} onChange={onChange} /></div>
  const escalation = agents.filter((a) => a.slug !== 'muse').map((a) => ({ id: a.slug, label: agentName(a) }))
  if (m.escalateTo && !escalation.some((a) => a.id === m.escalateTo)) escalation.push({ id: m.escalateTo, label: m.escalateTo })
  return <div className="special-agents">
    <fieldset className="special-editor" disabled={busy}>
      <section id="special-muse" className="special-agent-content">
        <header className="special-agent-heading"><div><h3>{t('settings.special.muse')}</h3><p>{t('settings.special.museDesc')}</p></div><Toggle label={t('settings.special.muse')} value={m.enabled} onChange={(enabled) => changeMuse({ enabled })} /></header>
        {fillInRow(!m.enabled)}
        <Field label={t('settings.special.model')}>{model(m.modelId, (modelId) => changeMuse({ modelId }), museTag)}</Field>
        <Field label={t('settings.special.m.mode')} hint={`${t('settings.special.m.modeDesc')} ${t(museMode === 'auto' ? 'settings.special.m.modeHintAuto' : museMode === 'agent' ? 'settings.special.m.modeHintAgent' : 'settings.special.m.modeHintAsk')}`}>{choice(t('settings.special.m.mode'), museMode, [
          { id: 'ask', label: t('settings.special.m.modeAsk') }, { id: 'agent', label: t('settings.special.m.modeAgent') }, { id: 'auto', label: t('settings.special.m.modeAuto') },
        ], (mode) => changeMuse({ mode: mode as MuseConfig['mode'] }))}</Field>
        <Field label={t('settings.special.m.folders')} hint={t(museMode === 'auto' ? 'settings.special.m.foldersHintAuto' : 'settings.special.m.foldersHintAsk')}>
          <textarea aria-label={t('settings.special.m.folders')} rows={3} value={folders} onChange={(e) => { setFolders(e.target.value); setNotice('') }} />
          {localHost && window.tangu?.pickDirectory && <button type="button" className="special-text-action" onClick={() => void window.tangu!.pickDirectory!().then((path) => { if (path) setFolders((text) => text.trim() ? `${text.trim()}\n${path}` : path) })}><FolderPlus size={14} />{t('specialUi.addFolder')}</button>}
        </Field>
        <div className="special-section-title">{t('settings.special.m.secRhythm')}</div>
        <div className="special-field-grid"><NumberField label={t('settings.special.m.heartbeat')} value={heartbeat} min={0} max={10080} onChange={(heartbeatMinutes) => changeMuse({ heartbeatMinutes })} hint={t('settings.special.m.heartbeatHint')} />
          <Field label={t('settings.special.m.activeHours')}>{choice(t('settings.special.m.activeHours'), m.activeHours ? 'custom' : 'all', [{ id: 'all', label: t('settings.special.m.activeAllDay') }, { id: 'custom', label: t('settings.special.custom') }], (id) => changeMuse({ activeHours: id === 'custom' ? { start: 9, end: 22 } : null }))}
            {m.activeHours && <div className="special-hours"><NumberField label={t('specialUi.startHour')} value={m.activeHours.start} min={0} max={23} onChange={(start) => changeMuse({ activeHours: { ...m.activeHours!, start } })} /><NumberField label={t('specialUi.endHour')} value={m.activeHours.end} min={0} max={23} onChange={(end) => changeMuse({ activeHours: { ...m.activeHours!, end } })} /></div>}
          </Field></div>
        <div className="special-toggle-row special-cache" data-setting-anchor="muse-cache-keepalive">
          <div>
            <strong>{t('specialUi.cacheKeepalive')}</strong>
            <button type="button" className="special-cache-help" aria-label={t('specialUi.cacheHint')} {...tooltipProps(t('specialUi.cacheHint'), { className: 'special-cache-tip' })}><CircleAlert size={15} aria-hidden="true" /></button>
            {m.cacheKeepalive && cacheMinutes >= heartbeat && <p>{t('specialUi.cachePaused')}</p>}
          </div>
          <span className="special-cache-interval">
            {t('specialUi.cacheEvery')}
            <NumberInput label={t('specialUi.cacheInterval')} value={cacheMinutes} min={1} max={10080} disabled={!m.cacheKeepalive} onChange={(cacheKeepaliveMinutes) => changeMuse({ cacheKeepaliveMinutes })} />
            {t('specialUi.cacheMinutes')}
          </span>
          <Toggle label={t('specialUi.cacheKeepalive')} value={!!m.cacheKeepalive} onChange={(cacheKeepalive) => changeMuse({ cacheKeepalive })} />
        </div>
        <details className="special-disclosure" data-muse-log onToggle={(e) => setLogOpen(e.currentTarget.open)}>
          <summary>{t('museLog.title')}</summary>
          {logOpen && <MuseRuntimeLog />}
        </details>
        {toggleRow(t('settings.special.m.chatStarters'), m.chatStarters !== false, (chatStarters) => changeMuse({ chatStarters }), t('settings.special.m.chatStartersHint'))}
        {toggleRow(t('settings.special.m.autoSuggestions'), m.automationSuggestions !== false, (automationSuggestions) => changeMuse({ automationSuggestions }), t('settings.special.m.autoSuggestionsHint'))}
        <BackgroundQuotaSection quota={quota} museModelId={museQuotaModel} modelLabel={(id) => models.find((item) => item.id === id)?.name || id} />
        <details className="special-disclosure"><summary>{t('settings.special.m.notify')}</summary><div className="special-field-grid"><Field label={t('settings.special.m.notifyMode')}>{choice(t('settings.special.m.notifyMode'), m.notify || 'immediate', [{ id: 'digest', label: t('settings.special.m.notifyDigest') }, { id: 'immediate', label: t('settings.special.m.notifyImmediate') }], (notify) => changeMuse({ notify: notify as MuseConfig['notify'] }))}</Field><Field label={t('settings.special.m.escalateTo')}>{choice(t('settings.special.m.escalateTo'), m.escalateTo || '', [{ id: '', label: t('settings.special.m.escalateNone') }, ...escalation], (escalateTo) => changeMuse({ escalateTo }))}</Field><NumberField label={t('specialUi.maxDm')} value={m.maxDmPerDay ?? 0} min={0} max={24} onChange={(maxDmPerDay) => changeMuse({ maxDmPerDay })} /></div>{!!m.inboxAutoRead?.length && <Field label={t('specialUi.inboxAuto')} hint={t('specialUi.inboxAutoHint')}><div className="special-inbox-auto">{m.inboxAutoRead.map((c) => <button type="button" key={c} data-inbox-auto={c} onClick={() => changeMuse({ inboxAutoRead: m.inboxAutoRead!.filter((x) => x !== c) })}>{t(`specialUi.inboxCat.${c}`)}<X size={12} aria-hidden="true" /></button>)}</div></Field>}</details>
        <details className="special-disclosure"><summary>{t('settings.special.m.budget')}</summary><div className="special-field-grid">
          <NumberField label={t('settings.special.m.budgetWindow')} value={m.restartWindowHours} min={1} max={24} onChange={(restartWindowHours) => changeMuse({ restartWindowHours })} />
          <NumberField label={t('settings.special.m.maxCycles')} value={m.maxRestartsPerWindow} min={0} max={100} onChange={(maxRestartsPerWindow) => changeMuse({ maxRestartsPerWindow })} />
          <NumberField label={t('settings.special.m.maxTodos')} value={m.maxTodosPerWindow} min={0} max={100} onChange={(maxTodosPerWindow) => changeMuse({ maxTodosPerWindow })} />
          <NumberField label={t('settings.special.m.maxIter')} value={m.maxIterationsPerCycle} min={1} max={500} onChange={(maxIterationsPerCycle) => changeMuse({ maxIterationsPerCycle })} />
        </div></details><p className="special-footnote">{t('settings.special.m.persona')}</p>
      </section>
    </fieldset>
    <footer className="special-save"><div role="status">{error ? <p className="special-error" role="alert">{error}</p> : notice ? <span><Check size={14} />{notice}</span> : <span>{t(dirty ? 'specialUi.draft' : 'specialUi.saveHint')}</span>}</div>{dirty && <><button type="button" className="btn" disabled={busy} onClick={() => { setConf(baseline); setFolders(baseline.muse.allowedFolders.join('\n')); setError(''); setNotice('') }}>{t('specialUi.discard')}</button><button type="button" className="btn primary" disabled={busy} onClick={() => void save()}>{busy ? <Loader2 size={14} className="spin" /> : <Check size={14} />}{t('specialUi.save')}</button></>}</footer>
  </div>
}
