import { useEffect, useId, useState, type ReactNode } from 'react'

import { Check, ChevronDown, ChevronRight, FolderPlus, Loader2, Sparkles, X } from 'lucide-react'
import { useApp } from '../stores/appStore'
import { getMuseStatus, getSpecialConfig, saveSpecialConfig, listModels, listAgents, getSuperCenter, onSuperChange } from '../services/backendService'
import { museSettingTelemetry, quotaPromptTelemetry } from '../telemetrySend'
import type { MuseStatusInfo, ModelInfo, MuseConfig, MuseControlView, NormalAgentDef, SpecialAgentsConfig, SpecialAgentsSummary, TanguDesktopConfig } from '../types'
import { registerMessages, useI18n } from '../i18n'
import { track } from '../achievements/store'
import { CapabilityMenu } from './CapabilityMenu'
import type { AccountQuotaView } from '../services/accountQuota'
import { useAccountQuota } from '../services/useAccountQuota'
import { MuseRuntimeLog } from './MuseRuntimeLog'
import { MuseManagedNote, MuseManagedRow } from './MuseManaged'
import './specialAgents.css'
import { homeTarget, connectionKey } from '../services/engine/targets'
import { agentName } from '../agentName'
import { formatDateTime } from '../format/time'

registerMessages({
  'musePref.every': { zh: '每 {n} 分钟一次', en: 'Every {n} min' },
  'musePref.hourly': { zh: '每小时一次', en: 'Hourly' },
  'musePref.hours': { zh: '每 {n} 小时一次', en: 'Every {n} hours' },
  'musePref.disabledAgent':{zh:'已关闭 Super Agent，以下偏好会保留。',en:'Super Agent is off. These preferences are saved for later.'},
  'musePref.heart': {"zh": "心跳与缓存", "en": "Heartbeats and cache"},
  'musePref.activity': {"zh": "自主活动", "en": "Autonomous activity"},
  'musePref.permissions': {"zh": "权限与通知", "en": "Permissions and alerts"},
  'musePref.records': {"zh": "记录", "en": "History"},
  'musePref.scheduled': {"zh": "定时心跳", "en": "Scheduled heartbeat"},
  'musePref.frequency': {"zh": "心跳频率", "en": "Frequency"},
  'musePref.interval': {"zh": "间隔（分钟）", "en": "Interval (minutes)"},
  'musePref.cloud': {"zh": "跟随云端", "en": "Cloud"},
  'musePref.fixed': {"zh": "固定间隔", "en": "Fixed"},
  'musePref.manual': {"zh": "手动", "en": "Manual"},
  'musePref.off': {"zh": "关闭", "en": "Off"},
  'musePref.paused': {"zh": "暂缓心跳", "en": "Heartbeat paused"},
  'musePref.why': { zh: '调整依据', en: 'How it works' },
  'musePref.quota': { zh: '后台周额度', en: 'Weekly background quota' },
  'musePref.points': { zh: '{used} / {limit} 点', en: '{used} / {limit} pts' },
  'musePref.used': { zh: '本周已用 {pct}', en: '{pct} used this week' },
  'musePref.guard': { zh: '预留 {pct}', en: '{pct} reserved' },
  'musePref.twoWeeksAgo': { zh: '上上周', en: 'Two weeks ago' },
  'musePref.lastWeek': { zh: '上周', en: 'Last week' },
  'musePref.projectedWeek': { zh: '本周预计', en: 'Projected this week' },
  'musePref.after': { zh: '提速后预计', en: 'If sped up' },
  'musePref.checked': { zh: '{at} 已检查，执行前会再次确认额度。', en: 'Checked {at}. Quota is checked again before each run.' },
  'musePref.onlyBg': { zh: '心跳只用后台额度，间隔随用量调整。日程和规则独立运行。', en: 'Heartbeats use only background quota. The interval adapts to usage. Schedules and rules run separately.' },
  'musePref.scheduleKept': {"zh": "仍可手动叫醒，日程和规则继续运行。", "en": "Manual wake, schedules and rules remain available."},
  'musePref.cache': {"zh": "缓存续期", "en": "Refresh"},
  'musePref.needsCloud': {"zh": "心跳跟随云端时才能参与缓存试用。", "en": "Set the heartbeat to Cloud to participate in the cache trial."},
  'musePref.trial': {"zh": "已加入云端试用，每 {n} 分钟续期一次。只使用后台额度。", "en": "In the cloud trial. Refresh every {n} minutes using background quota only."},
  'musePref.noTrial': {"zh": "当前没有可用的云端续期计划。", "en": "Cloud refresh is currently unavailable."},
  'musePref.bind': {"zh": "使用当前账号", "en": "Use current account"},
  'musePref.account': {"zh": "请登录或确认当前账号", "en": "Sign in or confirm the current account"},
  'musePref.model': {"zh": "请使用云端后台模型", "en": "Requires the cloud background model"},
  'musePref.disabled': {"zh": "云端尚未开放", "en": "Cloud rollout unavailable"},
  'musePref.offline': {"zh": "等待最新额度", "en": "Waiting for updated quota"},
  'musePref.learning': {"zh": "正在积累用量记录", "en": "Collecting usage history"},
  'musePref.reserve': {"zh": "为其他任务预留额度", "en": "Saving quota for other work"},
  'musePref.projected': {"zh": "预计用量较高", "en": "High projected usage"},
  'musePref.slow': {"zh": "预计用量较高，已降频", "en": "Slowed due to projected usage"},
  'musePref.recovering': {"zh": "等待用量稳定", "en": "Waiting for usage to stabilize"},
  'musePref.cooldown': {"zh": "观察上次调整的影响", "en": "Monitoring the last change"},
  'musePref.faster': {"zh": "连续两周用量较低", "en": "Low usage over two weeks"},
  'musePref.cost': {"zh": "提速后预留不足", "en": "Faster runs would leave too little quota"},
  'musePref.reset': {"zh": "本周额度或计价有变化", "en": "Quota or pricing changed this week"},
  'musePref.steady': {"zh": "维持当前频率", "en": "Keeping the current interval"},
  'musePref.resumed': {"zh": "已恢复定时心跳", "en": "Scheduled heartbeat resumed"},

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
    zh: 'AI 额度之外额外的一份，只计所有 Super Agent（含卜算子的补记、摘要、整理）和自动化使用云端默认后台模型（{model}）时的用量。剩余多少、用完后是否改用 AI 额度继续、从 AI 额度转入，都在「Forsion 云端 → 额度与积分」里。',
    en: 'An extra allowance on top of your AI quota, used only by Super Agents (including Muse’s memory fill-in, summaries and tidying) and automations on the cloud default background model ({model}). What is left, whether to continue on your AI quota when it runs out, and moving quota in are all under Forsion Cloud → Quota & points.',
  },
  'bgQuota.otherModel': {
    zh: '{agent} 当前用的是 {model}，不计入后台额度，会消耗 AI 额度。',
    en: '{agent} is set to {model}, which does not count toward the background quota and uses your AI quota instead.',
  },
  'bgQuota.otherModels': {
    zh: '这些 Super Agent 当前用的模型不计入后台额度，会消耗 AI 额度：{list}。',
    en: 'These Super Agents use models that do not count toward the background quota and use your AI quota instead: {list}.',
  },
  'bgQuota.otherItem': { zh: '{agent}（{model}）', en: '{agent} ({model})' },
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
 * 只在宿主有额度接口、且服务端配了计入模型(background.modelId)时出现。museModelId = 卜算子实际用的云端模型('' = 跟随云端,或自己接的模型)。
 */
/** 后台额度:剩余量与操作(用完改用 AI 额度继续 / 从 AI 额度转入)2026-09-28 起都在「Forsion 云端 → 额度与积分」(Extend 画的页),
 *  这里只留说明、「哪些 Super Agent 当前的模型不计入后台额度」的提示和一个跳转 —— 同一组开关原来在这、网页、提醒条三处各有一份。 */
function BackgroundQuotaSection({ quota, museModelId, modelLabel, agents }: { quota: AccountQuotaView | null; museModelId: string; modelLabel: (id: string) => string; agents: NormalAgentDef[] }) {
  const { t, locale } = useI18n()
  const bg = quota?.background
  const visible = !!window.tangu?.accountQuota && !!bg?.modelId
  // 匿名遥测 v3:Muse 设置里的后台额度说明露出一次(挂上 / 从没有变成有;重渲染不算)
  useEffect(() => { if (visible) quotaPromptTelemetry('muse-settings', 'shown') }, [visible])
  // 其他 Super Agent 的实际模型和扣哪个桶由引擎算(总览同一份):只有 main = 会扣 AI 额度的云端模型;自接的是 direct,读不到的是 unknown,都不提示;单独暂停的不会花额度,也不提示。
  // 卜算子不看这份:它关着时补记仍用这个模型,而总览只列开着的。
  const [others, setOthers] = useState<Array<{ slug: string; model: string }>>([])
  useEffect(() => {
    if (!visible) return
    let latest = 0
    const load = () => {
      const current = ++latest
      void getSuperCenter(homeTarget()).then((c) => {
        if (current === latest) setOthers((c.agents ?? []).flatMap((a) => a.slug !== 'muse' && !a.paused && a.source === 'main' && a.model ? [{ slug: a.slug, model: a.model }] : []))
      }).catch(() => { if (current === latest) setOthers([]) })
    }
    load()
    const off = onSuperChange(load)
    window.addEventListener('focus', load) // 资料页可能开在另一个窗口,那边的改动通知不到这里
    return () => { latest = -1; off(); window.removeEventListener('focus', load) }
  }, [visible, bg?.modelId])
  if (!visible || !bg?.modelId) return null
  const nameOf = (slug: string) => { const a = agents.find((item) => item.slug === slug); return a ? agentName(a) : slug === 'muse' ? t('settings.special.muse') : slug }
  const outside = [...(museModelId ? [{ slug: 'muse', model: museModelId }] : []), ...others]
    .filter((a) => a.model !== bg.modelId).map((a) => ({ agent: nameOf(a.slug), model: modelLabel(a.model) }))
  return <>
    <div className="special-section-title">{t('bgQuota.title')}</div>
    <div className="special-bgquota">
      <p className="special-bgquota-lead">{t('bgQuota.lead', { model: modelLabel(bg.modelId) })}</p>
      {/* museModelId = 卜算子实际用的:显式选的,或跟随时本机「设置 → 模型 → 后台任务」槽(config.json models.background)选的那个 */}
      {outside.length > 0 && <p className="special-bgquota-warn">{outside.length === 1 ? t('bgQuota.otherModel', outside[0])
        : t('bgQuota.otherModels', { list: outside.map((a) => t('bgQuota.otherItem', a)).join(locale === 'zh' ? '、' : ', ') })}</p>}
      {!!window.tangu?.cloudInvoke && (
        <button type="button" className="btn ghost sm" onClick={() => { quotaPromptTelemetry('muse-settings', 'bgSettings'); useApp.getState().openSettings('forsion/fx:forsion-extend:quota' as Parameters<ReturnType<typeof useApp.getState>['openSettings']>[0]) }}>
          {t('bgQuota.manage')} <ChevronRight size={12} aria-hidden="true" />
        </button>
      )}
    </div>
  </>
}

const percent = (n: number) => Number(n.toFixed(1)) + '%'

function HeartbeatAdvice({ advice, minutes, busy, onBind }: {
  advice?: MuseStatusInfo['heartbeatAdvice']
  minutes: number
  busy: boolean
  onBind: () => void
}) {
  const { t } = useI18n()
  const reason = advice?.reason ?? 'offline'
  const showReason = ['account','model','disabled','offline','learning','reserve','projected','slow','recovering','cooldown','faster','cost','reset','steady','resumed'].includes(reason) ? reason : 'offline'

  const frequency = !minutes ? t('musePref.paused') : minutes === 60 ? t('musePref.hourly')
    : minutes % 60 === 0 ? t('musePref.hours', { n: minutes / 60 }) : t('musePref.every', { n: minutes })
  const status = <span className="muse-cadence" role="status">
    <strong>{frequency}</strong><span>{t(`musePref.${showReason}`)}</span>
  </span>
  if (!advice) return status
  const { used, limit, reserve, history, forecast, candidatePct, tier } = advice
  const usage = typeof used === 'number' && Number.isFinite(used) && used >= 0 &&
    typeof limit === 'number' && Number.isFinite(limit) && limit > 0
    ? { used, limit, pct: used / limit * 100 } : null
  const plan = tier && tier.charAt(0).toUpperCase() + tier.slice(1).toLowerCase()
  // A single sample has no week label. Only show historical comparisons for a complete pair.
  const metric = (label: string, value?: number | null) => typeof value === 'number' && Number.isFinite(value)
    ? <div><dt>{label}</dt><dd>{percent(value)}</dd></div> : null
  const guard = typeof reserve === 'number' && Number.isFinite(reserve) && reserve >= 0 && reserve <= 100
    ? <span>{t('musePref.guard', { pct: percent(reserve) })}</span> : null
  const quota = <strong>{plan && plan + ' '}{t('musePref.quota')}</strong>
  return <>
    <details className="muse-advice">
      <summary>{status}<span className="muse-why">{t('musePref.why')}<ChevronDown size={14} aria-hidden="true" /></span></summary>
      <div className="muse-evidence">
        {usage ? <div className="muse-week">
          <div>{quota}<span>{t('musePref.points', { used: Number(usage.used.toFixed(2)), limit: usage.limit })}</span></div>
          <div className="muse-meter" aria-hidden="true">
            <span style={{ width: Math.min(100, usage.pct) + '%' }} />
            {guard && reserve && reserve > 0 ? <i style={{ width: reserve + '%' }} /> : null}
          </div>
          <div className="muse-meter-labels"><span>{t('musePref.used', { pct: percent(usage.pct) })}</span>{guard}</div>
        </div> : guard && <div className="muse-week"><div>{quota}{guard}</div></div>}
        <dl className="muse-metrics">
          {history?.length === 2 && <>
            {metric(t('musePref.twoWeeksAgo'), history[0])}
            {metric(t('musePref.lastWeek'), history[1])}
          </>}
          {metric(t('musePref.projectedWeek'), forecast)}
          {metric(t('musePref.after'), candidatePct)}
        </dl>
        <div className="muse-check">
          {t('musePref.onlyBg')}
          <div>{t('musePref.checked', { at: formatDateTime(advice.checkedAt) })}</div>
        </div>
      </div>
    </details>
    {showReason === 'account' && <div className="muse-pref-row">
      <button className="agent-profile-link" type="button" disabled={busy} onClick={onBind}>{t('musePref.bind')}</button>
    </div>}
  </>
}

type SpecialDraft = { conf: SpecialAgentsConfig; baseline: SpecialAgentsConfig; folders: string }
const specialDrafts = new Map<string, SpecialDraft>()

export type MuseGroup = 'heart'|'activity'|'permissions'|'records'
export function MusePreferences({ cfg, group, modelId, enabled, localHost = false, onOpenMemory }: {
  cfg:TanguDesktopConfig; group:MuseGroup; modelId:string; enabled?:boolean; localHost?:boolean; onOpenMemory?:()=>void
}) {
  const [status,setStatus]=useState<MuseStatusInfo>()
  const { t } = useI18n()
  const draftKey = connectionKey(cfg)
  const [conf, setConf] = useState<SpecialAgentsConfig | null>(null)
  const [baseline, setBaseline] = useState<SpecialAgentsConfig | null>(null)
  // 由后台管理的几项。conf / baseline 里一直是用户自己的值
  const [control, setControl] = useState<MuseControlView>()
  const [logOpen, setLogOpen] = useState(false)
  const [folders, setFolders] = useState('')
  const [models, setModels] = useState<ModelInfo[]>([])
  const [agents, setAgents] = useState<NormalAgentDef[]>([])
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
  useEffect(()=>{
    if(!notice)return
    const timer=setTimeout(()=>setNotice(''),1800)
    return ()=>clearTimeout(timer)
  },[notice,group])
  const [retry, setRetry] = useState(0)
  useEffect(()=>{
    let alive=true
    if(group!=='heart'||busy||loading||cloud||remoteView)return
    const check=()=>void getMuseStatus(homeTarget()).then(async s=>{
      if(!alive)return
      setStatus(s)
      const r=await getSpecialConfig(homeTarget())
      if(!alive||r.remote)return
      setControl(cur=>JSON.stringify(cur)===JSON.stringify(r.museControl)?cur:r.museControl)
      if(baseline?.muse.heartbeatMode==='cloud'||r.config.muse.heartbeatMode!=='cloud')return
      const {heartbeatMode,heartbeatMinutes,heartbeatFirstRun,cacheMode,cacheKeepalive,cacheKeepaliveMinutes}=r.config.muse
      const refresh=(v:SpecialAgentsConfig|null)=>v&&({...v,muse:{...v.muse,heartbeatMode,heartbeatMinutes,heartbeatFirstRun,cacheMode,cacheKeepalive,cacheKeepaliveMinutes}})
      setBaseline(refresh)
      setConf(refresh)
    }).catch(()=>{if(alive)setStatus(undefined)})
    check()
    const timer=setInterval(check,60000)
    return ()=>{alive=false;clearInterval(timer)}
  },[group,busy,loading,cloud,remoteView,draftKey,modelId,baseline?.muse.heartbeatMode])
  useEffect(() => {
    let alive = true
    setLoading(true); setError('')
    getSpecialConfig(homeTarget()).then((r) => { if (!alive) return; if (r.remote) { setRemoteView(r.config); return } setRemoteView(null); setCloud(!!r.cloud); setControl(r.museControl); const cached = specialDrafts.get(draftKey); setConf(cached?.conf || r.config); setBaseline(cached?.baseline || r.config); setFolders(cached?.folders ?? r.config.muse.allowedFolders.join('\n')) }).catch(() => { if (alive) setError(t('specialUi.loadFailed')) }).finally(() => { if (alive) setLoading(false) })
    listModels(homeTarget()).then((r) => { if (alive) { setModels(r.models) } }).catch(() => { if (alive) setModels([]) })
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
      if (control?.fields.includes('activeHours')) delete museDiff.activeHours // locked after it was edited here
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
  const localPick = localBg && models.some((item) => item.id === localBg) ? localBg : ''
  // 目录里找不到(没读到 / 已下架,引擎会换下一档)就不判:说不准会不会扣 AI 额度
  const musePicked = models.find((item) => item.id === (modelId || localPick))
  const locked = (field: MuseControlView['fields'][number]) => !!control?.fields.includes(field)
  const museQuotaModel = !locked('model') && musePicked && musePicked.source !== 'direct' ? musePicked.id : ''
  const toggleRow = (label: string, value: boolean, onChange: (v: boolean) => void, hint?: string) => <div className="special-toggle-row"><div><strong>{label}</strong>{hint && <p>{hint}</p>}</div><Toggle label={label} value={value} onChange={onChange} /></div>
  const escalation = agents.filter((a) => a.slug !== 'muse').map((a) => ({ id: a.slug, label: agentName(a) }))
  if (m.escalateTo && !escalation.some((a) => a.id === m.escalateTo)) escalation.push({ id: m.escalateTo, label: m.escalateTo })
  const managed=control?.settings
  const mode=managed?.heartbeat?.mode??m.heartbeatMode??(heartbeat===0?'off':'fixed')
  const cache=m.cacheMode??(m.cacheKeepalive?'manual':'off')
  const a=status?.heartbeatAdvice
  const actual=enabled===false?0:mode==='cloud'?(a?.active?a.minutes:0):mode==='off'?0:managed?.heartbeat?.mode==='fixed'?managed.heartbeat.minutes:heartbeat
  const paceText=(n:number)=>!n?t('musePref.paused'):n===60?t('musePref.hourly'):n%60===0?t('musePref.hours',{n:n/60}):t('musePref.every',{n})
  const managedHours=managed?.activeHours
  const unknown=t('museManaged.unknown')
  const saveNow=async(patch:Partial<MuseConfig>)=>{
    if(!conf||!baseline||busy)return
    setBusy(true);setError('');setNotice('')
    try {
      const saved=await saveSpecialConfig(homeTarget(),{muse:patch})
      if(Object.entries(patch).some(([k,v])=>saved.muse[k as keyof MuseConfig]!==v)){
        setError(t('specialUi.cacheUnsupported'));return
      }
      const edits=Object.fromEntries(Object.entries(conf.muse).filter(([k,v])=>JSON.stringify(v)!==JSON.stringify(baseline.muse[k as keyof MuseConfig])))
      if(folders===baseline.muse.allowedFolders.join('\n'))setFolders(saved.muse.allowedFolders.join('\n'))
      setConf({...saved,muse:{...saved.muse,...edits}})
      setBaseline(saved);setNotice(t('specialUi.saved'));setStatus(undefined)
      museSettingTelemetry(patch)
    } catch(e:any){setError(t('settings.special.saveFail',{e:e?.message||e}))}
    finally{setBusy(false)}
  }
  const selected=(label:string,value:string,options:string[],change:(key:string)=>void)=>
    <div className="muse-options" role="group" aria-label={label}>{options.map(key=>
      <button key={key} type="button" data-choice={key} aria-pressed={value===key} disabled={busy}
        onClick={()=>{if(value!==key||m.heartbeatFirstRun)change(key)}} onKeyDown={e=>{
          if(e.key==='ArrowLeft'||e.key==='ArrowRight'){
            e.preventDefault()
            const i=(options.indexOf(key)+(e.key==='ArrowRight'?1:-1)+options.length)%options.length
            ;(e.currentTarget.parentElement?.children[i] as HTMLButtonElement)?.focus()
          }
        }}>{t(`musePref.${key}`)}</button>)}</div>
  const cadence=<>
    {enabled===false&&<p className="agent-profile-muted">{t('musePref.disabledAgent')}</p>}
    {control&&<MuseManagedNote control={control}/>}
    <section className="profile-config-group" data-muse-heartbeat>
      <h2>{t('musePref.scheduled')}</h2>
      <div className="agent-config-fields">
        {locked('heartbeat')?<MuseManagedRow field="heartbeat" label={t('musePref.frequency')}>
          {!managed?.heartbeat?unknown:managed.heartbeat.mode==='fixed'?paceText(managed.heartbeat.minutes):managed.heartbeat.mode==='off'?t('musePref.off'):a?t('museManaged.cloudEvery',{pace:paceText(actual)}):t('musePref.cloud')}
        </MuseManagedRow>:<>
        <div className="muse-pref-row"><span>{t('musePref.frequency')}</span>
          {selected(t('musePref.frequency'),mode,['cloud','fixed','off'],key=>void saveNow({heartbeatMode:key as MuseConfig['heartbeatMode']}))}
        </div>
        {mode==='fixed'&&<div className="muse-pref-row"><span>{t('musePref.interval')}</span>
          <NumberInput label={t('musePref.interval')} min={1} max={10080} value={heartbeat}
            onChange={n=>{if(n!==heartbeat)void saveNow({heartbeatMinutes:n,heartbeatMode:'fixed'})}}/></div>}
        {mode==='cloud' && <HeartbeatAdvice advice={a} minutes={actual} busy={busy}
          onBind={() => void saveNow({heartbeatMode:'cloud'})} />}
        {mode==='off'&&<p className="agent-profile-muted">{t('musePref.scheduleKept')}</p>}
        </>}
        {locked('activeHours')?<MuseManagedRow field="activeHours" label={t('settings.special.m.activeHours')}>
          {!managedHours?unknown:managedHours==='all'?t('settings.special.m.activeAllDay'):t('museManaged.hours',managedHours)}
        </MuseManagedRow>:
                  <Field label={t('settings.special.m.activeHours')}>{choice(t('settings.special.m.activeHours'), m.activeHours ? 'custom' : 'all', [{ id: 'all', label: t('settings.special.m.activeAllDay') }, { id: 'custom', label: t('settings.special.custom') }], (id) => changeMuse({ activeHours: id === 'custom' ? { start: 9, end: 22 } : null }))}
            {m.activeHours && <div className="special-hours"><NumberField label={t('specialUi.startHour')} value={m.activeHours.start} min={0} max={23} onChange={(start) => changeMuse({ activeHours: { ...m.activeHours!, start } })} /><NumberField label={t('specialUi.endHour')} value={m.activeHours.end} min={0} max={23} onChange={(end) => changeMuse({ activeHours: { ...m.activeHours!, end } })} /></div>}
          </Field>}
      </div>
    </section>
    <section className="profile-config-group" data-setting-anchor="muse-cache-keepalive">
      <h2>{t('specialUi.cacheKeepalive')}</h2>
      <div className="agent-config-fields">
        {locked('cache')?<MuseManagedRow field="cache" label={t('musePref.cache')}>
          {!managed?.cache?unknown:managed.cache.mode==='manual'?t('museManaged.minutes',{n:managed.cache.minutes}):managed.cache.mode==='cloud'&&a&&!(a.active&&a.cacheMinutes)?t('museManaged.cloudEvery',{pace:t('musePref.paused')}):t(`musePref.${managed.cache.mode}`)}
        </MuseManagedRow>:<>
        <div className="muse-pref-row"><span>{t('musePref.cache')}</span>
          {selected(t('musePref.cache'),cache,['cloud','manual','off'],key=>void saveNow({cacheMode:key as MuseConfig['cacheMode']}))}
        </div>
        {cache==='manual'&&<div className="muse-pref-row"><span>{t('specialUi.cacheInterval')}</span>
          <NumberInput label={t('specialUi.cacheInterval')} min={1} max={10080} value={cacheMinutes}
            onChange={n=>{if(n!==cacheMinutes)void saveNow({cacheKeepaliveMinutes:n,cacheMode:'manual'})}}/></div>}
        <p className="agent-profile-muted">{cache==='cloud'?(mode!=='cloud'?t('musePref.needsCloud'):a?.cacheMinutes&&actual?
          t('musePref.trial',{n:a.cacheMinutes}):t('musePref.noTrial')):cache==='manual'&&cacheMinutes>=actual?t('specialUi.cachePaused'):t('specialUi.cacheHint')}</p>
        </>}
      </div>
    </section>
            <BackgroundQuotaSection quota={quota} agents={agents} museModelId={museQuotaModel} modelLabel={(id) => models.find((item) => item.id === id)?.name || id} />
  </>
  return <div className="special-agents">
    <fieldset className="special-editor" disabled={busy}>
      <section id="special-muse" className="special-agent-content">
        {group==='heart'&&cadence}
        {group==='permissions'&&<>
        <Field label={t('settings.special.m.mode')} hint={`${t('settings.special.m.modeDesc')} ${t(museMode === 'auto' ? 'settings.special.m.modeHintAuto' : museMode === 'agent' ? 'settings.special.m.modeHintAgent' : 'settings.special.m.modeHintAsk')}`}>{choice(t('settings.special.m.mode'), museMode, [
          { id: 'ask', label: t('settings.special.m.modeAsk') }, { id: 'agent', label: t('settings.special.m.modeAgent') }, { id: 'auto', label: t('settings.special.m.modeAuto') },
        ], (mode) => changeMuse({ mode: mode as MuseConfig['mode'] }))}</Field>
        <Field label={t('settings.special.m.folders')} hint={t(museMode === 'auto' ? 'settings.special.m.foldersHintAuto' : 'settings.special.m.foldersHintAsk')}>
          <textarea aria-label={t('settings.special.m.folders')} rows={3} value={folders} onChange={(e) => { setFolders(e.target.value); setNotice('') }} />
          {localHost && window.tangu?.pickDirectory && <button type="button" className="special-text-action" onClick={() => void window.tangu!.pickDirectory!().then((path) => { if (path) setFolders((text) => text.trim() ? `${text.trim()}\n${path}` : path) })}><FolderPlus size={14} />{t('specialUi.addFolder')}</button>}
        </Field>
        </>}
        {group==='records'&&        <details className="special-disclosure" data-muse-log onToggle={(e) => setLogOpen(e.currentTarget.open)}>
          <summary>{t('museLog.title')}</summary>
          {logOpen && <MuseRuntimeLog />}
        </details>}
        {group==='activity'&&<>
        {fillInRow(!(enabled??m.enabled))}
        {toggleRow(t('settings.special.m.chatStarters'), m.chatStarters !== false, (chatStarters) => changeMuse({ chatStarters }), t('settings.special.m.chatStartersHint'))}
        {toggleRow(t('settings.special.m.autoSuggestions'), m.automationSuggestions !== false, (automationSuggestions) => changeMuse({ automationSuggestions }), t('settings.special.m.autoSuggestionsHint'))}

        </>}
        {group==='permissions'&&<details className="special-disclosure"><summary>{t('settings.special.m.notify')}</summary><div className="special-field-grid"><Field label={t('settings.special.m.notifyMode')}>{choice(t('settings.special.m.notifyMode'), m.notify || 'immediate', [{ id: 'digest', label: t('settings.special.m.notifyDigest') }, { id: 'immediate', label: t('settings.special.m.notifyImmediate') }], (notify) => changeMuse({ notify: notify as MuseConfig['notify'] }))}</Field><Field label={t('settings.special.m.escalateTo')}>{choice(t('settings.special.m.escalateTo'), m.escalateTo || '', [{ id: '', label: t('settings.special.m.escalateNone') }, ...escalation], (escalateTo) => changeMuse({ escalateTo }))}</Field><NumberField label={t('specialUi.maxDm')} value={m.maxDmPerDay ?? 0} min={0} max={24} onChange={(maxDmPerDay) => changeMuse({ maxDmPerDay })} /></div>{!!m.inboxAutoRead?.length && <Field label={t('specialUi.inboxAuto')} hint={t('specialUi.inboxAutoHint')}><div className="special-inbox-auto">{m.inboxAutoRead.map((c) => <button type="button" key={c} data-inbox-auto={c} onClick={() => changeMuse({ inboxAutoRead: m.inboxAutoRead!.filter((x) => x !== c) })}>{t(`specialUi.inboxCat.${c}`)}<X size={12} aria-hidden="true" /></button>)}</div></Field>}</details>
        }
        {group==='activity'&&<><details className="special-disclosure"><summary>{t('settings.special.m.budget')}</summary><div className="special-field-grid">
          <NumberField label={t('settings.special.m.budgetWindow')} value={m.restartWindowHours} min={1} max={24} onChange={(restartWindowHours) => changeMuse({ restartWindowHours })} />
          <NumberField label={t('settings.special.m.maxCycles')} value={m.maxRestartsPerWindow} min={0} max={100} onChange={(maxRestartsPerWindow) => changeMuse({ maxRestartsPerWindow })} />
          <NumberField label={t('settings.special.m.maxTodos')} value={m.maxTodosPerWindow} min={0} max={100} onChange={(maxTodosPerWindow) => changeMuse({ maxTodosPerWindow })} />
          <NumberField label={t('settings.special.m.maxIter')} value={m.maxIterationsPerCycle} min={1} max={500} onChange={(maxIterationsPerCycle) => changeMuse({ maxIterationsPerCycle })} />
        </div></details><p className="special-footnote">{t('settings.special.m.persona')}</p></>}
      </section>
    </fieldset>
    {notice&&!dirty&&!error&&<span role="status" className="agent-profile-muted">{notice}</span>}
    {(dirty||error)&&<footer className="special-save"><div role="status">{error ? <p className="special-error" role="alert">{error}</p> : notice ? <span><Check size={14} />{notice}</span> : <span>{t(dirty ? 'specialUi.draft' : 'specialUi.saveHint')}</span>}</div>{dirty && <><button type="button" className="btn" disabled={busy} onClick={() => { setConf(baseline); setFolders(baseline.muse.allowedFolders.join('\n')); setError(''); setNotice('') }}>{t('specialUi.discard')}</button><button type="button" className="btn primary" disabled={busy} onClick={() => void save()}>{busy ? <Loader2 size={14} className="spin" /> : <Check size={14} />}{t('specialUi.save')}</button></>}</footer>}
  </div>
}
