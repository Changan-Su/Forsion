/**
 * 设置 › AI › 记忆(12-04 记忆体系方案 B 第 2 步,docs/ToBeImproved/记忆体系与后台整理方案_2026-12-04 第三节 B、第五节、第八节)。
 * 原来散在四处的记忆开关收到这一页:对话里(记住你 / 过去的对话)、你的记忆(三行「管理」跳现有页面)、卜算子补记、会话标题与摘要。
 *
 * - 照设置页规范 v1 写成 `<SettingsPage host>`:即时生效(引擎配置,不重启),不弹「已保存」;失败时开关自己弹回,另显示一行错误。
 * - 数据 = 引擎 `GET/POST /agent/special/config` 的 `memory` 段(本机 config.json;云端每用户一份)。只发改动的键 ——
 *   ⚠️ 这页绝不发 `historian` 的开关键:引擎的 mirrorLegacyHistorian 会把它们镜像成 memory 段、盖掉这里的值。
 * - 连云端引擎(网页 / 手机):云端 worker 读不到每用户的「记住你 / 过去的对话」,也没有摘要、随对话改标题和自动整理 —— 这几行不画
 *   (能画的才画:开关画出来却不管用比没有更糟)。云端的补记模型就是这一页的模型格(云端没有卜算子)。
 * - 设备页(远程来源)引擎只回开关摘要(remote:true):整页一句「只能在那台电脑上改」,不扩投影。
 * - 「用的模型」本机只读、跳卜算子页改(一项设置只在一处);每几轮看一次是补记和摘要共用的,只补记关着不灰。
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { BookUser, ChevronRight, Captions, MessagesSquare, Sparkles } from 'lucide-react'
import { registerMessages, useI18n } from '../i18n'
import { getSpecialConfig, listModels, saveSpecialConfig } from '../services/backendService'
import { homeTarget } from '../services/engine/targets'
import { useAccountQuota } from '../services/useAccountQuota'
import { useApp } from '../stores/appStore'
import type { MemoryUpkeepConfig, ModelInfo, SessionRecord, SpecialAgentsConfig, TanguDesktopConfig } from '../types'
import { BackgroundQuotaTag } from './BackgroundQuotaTag'
import { ModelSelect } from './ModelSelect'
import { catalogStatusOf, type CatalogStatus } from './modelDisplayName'
import { SettingsPage, type HostSettingsGroup, type HostSettingsItem } from './SettingsPage'
import { SettingsRow } from './SettingsPrimitives'
import './memorySettings.css'

registerMessages({
  'memoryUi.chat.title': { zh: '对话里', en: 'In conversations' },
  'memoryUi.remember': { zh: '让 Agent 记住你', en: 'Let agents remember you' },
  'memoryUi.rememberHint': {
    zh: 'Agent 把以后还用得上的事记进记忆，新对话里会带上。关掉后已有记忆保留，但不再读也不再写。',
    en: 'Agents save what will still matter later and bring it into new conversations. When off, existing memory stays but is no longer read or written.',
  },
  'memoryUi.pastSessions': { zh: '搜索和引用过去的对话', en: 'Search and cite past conversations' },
  'memoryUi.pastSessionsHint': {
    zh: 'Agent 需要时会翻你以前的对话，回答里附上出处，可以点开。',
    en: 'Agents look through your earlier conversations when needed and link the source in their reply.',
  },
  'memoryUi.yours.title': { zh: '你的记忆', en: 'Your memory' },
  'memoryUi.portrait': { zh: '画像', en: 'Portrait' },
  'memoryUi.portraitHint': { zh: 'Agent 们对你的认识，所有 Agent 都读。', en: 'What agents know about you. Every agent reads it.' },
  'memoryUi.agents': { zh: '各 Agent 的记忆', en: 'Each agent’s memory' },
  'memoryUi.agentsHint': { zh: '每个 Agent 各记各的，在它的详情 › 成长 › 记忆里。', en: 'Each agent keeps its own, under its profile › Growth › Memory.' },
  'memoryUi.projects': { zh: '项目记忆', en: 'Project memory' },
  'memoryUi.projectsHint': {
    zh: '只在一个项目里成立的事，项目里的 Agent 共用。在项目详情 › 设置里管理。',
    en: 'Facts that hold in one project, shared by the agents working there. Manage it in the project’s details › Settings.',
  },
  'memoryUi.manage': { zh: '管理', en: 'Manage' },
  'memoryUi.manageProject': { zh: '打开当前项目', en: 'Open current project' },
  'memoryUi.fill.title': { zh: '卜算子补记', en: 'Muse fill-in' },
  'memoryUi.fill.titleCloud': { zh: '记忆补记', en: 'Memory fill-in' },
  'memoryUi.fill.desc': {
    zh: '补记、摘要和整理用卜算子的模型。模型标着「后台额度」时计入后台额度，用完会暂停，除非你在「额度与积分」里开了「用完后改用 AI 额度继续」。',
    en: 'Fill-in, summaries and tidying use Muse’s model. When it is marked Background quota they count against the background quota and pause when it runs out, unless you chose to continue on your AI quota under Quota & points.',
  },
  // 上面那句给还没有「额度用完时，改用对话的模型」的旧引擎
  'memoryUi.fill.descFallback': {
    zh: '补记、摘要和整理用卜算子的模型。模型标着「后台额度」时计入后台额度。',
    en: 'Fill-in, summaries and tidying use Muse’s model. When it is marked Background quota they count against the background quota.',
  },
  'memoryUi.fallback': { zh: '额度用完时，改用对话的模型', en: 'Use the conversation’s model when quota runs out' },
  'memoryUi.fallbackHint': {
    zh: '补记和摘要改用你正在聊的那个模型，计入那个模型的额度。自动整理等额度恢复再做。关掉后，额度用完就暂停。',
    en: 'Fill-in and summaries switch to the model you are chatting with and count against its quota. Tidying waits until the quota is back. When off, they pause once the quota runs out.',
  },
  'memoryUi.modelOut.chat': { zh: '额度用完了，补记和摘要现在用对话的模型', en: 'Out of quota. Fill-in and summaries now use the conversation’s model' },
  'memoryUi.modelOut.paused': { zh: '额度用完了，补记和摘要停着，恢复后继续', en: 'Out of quota. Fill-in and summaries are paused until it is back' },
  'memoryUi.fill.descCloud': {
    zh: '在云端运行，按实际用量计入你的 AI 额度；额度用完的那一轮会跳过。',
    en: 'Runs in the cloud and counts against your AI quota at actual usage. Rounds are skipped once your quota runs out.',
  },
  'memoryUi.fillIn': { zh: 'Agent 没记时帮它补', en: 'Fill in when an agent forgets' },
  'memoryUi.fillInHint': {
    zh: '每隔几轮看一次最近的对话；这几轮里 Agent 自己记过，就从头数。你纠正它或说「以后都…」时马上看。补的先进候选，整理时核对过来源再写进记忆。',
    en: 'Every few rounds Muse reads the recent conversation. If the agent saved something itself in those rounds, the count starts over. When you correct it or say “from now on…”, Muse looks right away. What it finds waits as a candidate until tidying checks the source and writes it to memory.',
  },
  'memoryUi.fillInHintCloud': {
    zh: '每隔几轮看一次最近的对话；这几轮里 Agent 自己记过，就从头数。补的直接追加进记忆，不改已有的。',
    en: 'Every few rounds it reads the recent conversation. If the agent saved something itself in those rounds, the count starts over. What it finds is added to memory; existing entries are never changed.',
  },
  'memoryUi.museOff': { zh: '卜算子关着也照跑。', en: 'Runs even while Muse is off.' },
  'memoryUi.needRemember': { zh: '要先打开「让 Agent 记住你」。', en: 'Turn on “Let agents remember you” first.' },
  'memoryUi.needFillIn': { zh: '要先打开「Agent 没记时帮它补」。', en: 'Turn on “Fill in when an agent forgets” first.' },
  'memoryUi.needTitle': { zh: '要先打开「第一轮起标题」。', en: 'Turn on “Title from the first message” first.' },
  'memoryUi.needSummary': { zh: '要先打开「写会话摘要」。', en: 'Turn on “Write session summaries” first.' },
  'memoryUi.harness': { zh: '顺带提名工作方法', en: 'Also suggest working methods' },
  'memoryUi.harnessHint': {
    zh: '补记时把 Agent 摸索出的做法记进它的进化记录；带网址、命令或权限字眼的先留作候选，等你在详情「进化」里采纳。',
    en: 'While filling in, methods the agent worked out go into its evolution record. Ones with a URL, a command or permission wording wait as candidates until you adopt them on the Evolution tab.',
  },
  'memoryUi.rounds': { zh: '每几轮看一次', en: 'Rounds between checks' },
  'memoryUi.roundsHint': {
    zh: '补记数 Agent 没记的轮数，摘要数总轮数，各数各的。',
    en: 'Fill-in counts rounds since the agent last saved something; summaries count every round. Each keeps its own count.',
  },
  'memoryUi.roundsHintCloud': { zh: '数 Agent 没记的轮数。', en: 'Counts rounds since the agent last saved something.' },
  'memoryUi.tidy': { zh: '自动整理', en: 'Tidy automatically' },
  'memoryUi.tidyHint': {
    zh: '补记攒下的候选够多或放久了，就核对过来源写进记忆，顺带合并重复的条目。各 Agent 详情里的「立即整理」随时可点。',
    en: 'Once enough candidates pile up or they get old, they are checked against their sources, written to memory and merged with duplicates. “Run now” on each agent’s memory works any time.',
  },
  'memoryUi.model': { zh: '用的模型', en: 'Model' },
  'memoryUi.modelFollow': { zh: '跟随卜算子 · {model}', en: 'Same as Muse · {model}' },
  'memoryUi.modelFollowNone': { zh: '跟随卜算子', en: 'Same as Muse' },
  'memoryUi.modelHint': { zh: '在卜算子的设置里换。', en: 'Change it in Muse’s settings.' },
  'memoryUi.modelEdit': { zh: '去卜算子设置', en: 'Open Muse settings' },
  'memoryUi.titles.title': { zh: '会话标题与摘要', en: 'Session titles and summaries' },
  'memoryUi.titles.desc': {
    zh: '起标题每个会话一次，计入 AI 额度，后台额度用完也照样起。',
    en: 'A title is written once per session on your AI quota, so titles keep coming even when the background quota runs out.',
  },
  'memoryUi.titles.descCloud': { zh: '起标题每个会话一次，按实际用量计入 AI 额度。', en: 'A title is written once per session and counts against your AI quota at actual usage.' },
  'memoryUi.autoTitle': { zh: '第一轮起标题', en: 'Title from the first message' },
  'memoryUi.autoTitleHint': {
    zh: '只看你发的话，不读 Agent 的回复；第一句太短就等下一句。手改过的标题不动。',
    en: 'Uses only what you wrote, never the agent’s replies, and waits for your next message if the first is too short. Titles you edited stay as they are.',
  },
  'memoryUi.autoEmoji': { zh: '顺带选会话图标', en: 'Also pick a session icon' },
  'memoryUi.autoEmojiHint': { zh: '给还没有图标的会话选一个；你选过的不动。', en: 'Only for sessions without an icon. Icons you picked stay.' },
  'memoryUi.summary': { zh: '写会话摘要', en: 'Write session summaries' },
  'memoryUi.summaryHint': { zh: '每 {n} 轮更新一次，侧栏预览和搜索会用到。', en: 'Updated every {n} rounds. Sidebar previews and search use it.' },
  'memoryUi.titleFollows': { zh: '随对话更新标题', en: 'Update the title as you go' },
  'memoryUi.titleFollowsHint': { zh: '每次写摘要时顺带改标题，会读 Agent 的回复。', en: 'Rewrites the title with each summary, reading the agent’s replies too.' },
  'memoryUi.remoteOnly': {
    zh: '记忆设置只能在运行 Agent 的那台电脑上改。',
    en: 'Memory settings can only be changed on the computer the agents run on.',
  },
  'memoryUi.loading': { zh: '正在读取记忆设置', en: 'Loading memory settings' },
  'memoryUi.loadFailed': { zh: '暂时读不到记忆设置。', en: 'Memory settings could not be loaded.' },
  'memoryUi.retry': { zh: '重新加载', en: 'Try again' },
  'memoryUi.saveFailed': { zh: '没保存上：{e}', en: 'Not saved: {e}' },
})

/** 引擎还没升级(没有 memory 段)时的读法:跟引擎 normalizeConfig 同一套缺省,新加的三项缺省开。 */
const DEFAULT_MEMORY: MemoryUpkeepConfig = {
  remember: true, pastSessions: true, dailyTidy: true, chatModelFallback: true,
  fillIn: false, everyRounds: 3, summary: false, autoTitle: false, titleFollows: false, autoEmoji: true, harnessCandidates: true,
}
export const memoryOf = (config: Partial<SpecialAgentsConfig> | null | undefined): MemoryUpkeepConfig => ({ ...DEFAULT_MEMORY, ...(config?.memory || {}) })

/** 云端网关还没升到第 2 步(cloud 回的 memory 段里没有 `remember`,是静态缺省的全关):按旧的每用户史官设置读 ——
 *  一个开关管标题和补记、轮数、图标。新网关回的是按用户算好的 memory 段,原样用。 */
export function cloudMemoryOf(config: SpecialAgentsConfig): MemoryUpkeepConfig {
  if (config.memory && 'remember' in config.memory) return memoryOf(config)
  const h = config.historian
  return { ...memoryOf(config), fillIn: !!h?.enabled, autoTitle: !!h?.enabled, everyRounds: Math.min(100, Math.max(1, Number(h?.everyRounds) || 3)), autoEmoji: h?.autoEmoji !== false,
    summary: false, titleFollows: false, dailyTidy: false, harnessCandidates: false }
}

/** 旧云端网关认的 historian 键(旧网关只收 historian 的五个键)。⚠️ 只给还没升级的云端网关:本机引擎收到 historian 开关键会
 *  镜像成 memory 段、盖掉这里的值;新网关把 enabled 同时镜像到补记和标题,会顺手翻开没点的那一项。
 *  旧网关一个 enabled 管补记和标题两样:点哪一个就按点的值写 enabled(不能写「两样有一样开着」—— 另一样还开着时就关不掉)。 */
export function cloudLegacyPatch(patch: Partial<MemoryUpkeepConfig>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const coupled = patch.fillIn ?? patch.autoTitle
  if (coupled !== undefined) out.enabled = coupled
  if ('everyRounds' in patch) out.everyRounds = patch.everyRounds
  if ('autoEmoji' in patch) out.autoEmoji = patch.autoEmoji
  return out
}

/** legacy:还没升级的云端网关(读到时 memory 段里没有 remember;按读到时定,别拿乐观改过的值重判)。
 *  has:本机引擎认得的 memory 键(老引擎不认的开关不画:发过去会被丢掉、开关弹回)。 */
type Loaded = { kind: 'local' | 'cloud'; config: SpecialAgentsConfig; legacy: boolean; has: ReadonlySet<string>; /** 补记和摘要的模型此刻用完了额度(引擎判)。 */ modelOut?: boolean } | { kind: 'remote' } | { kind: 'loading' } | { kind: 'error' }
/** 还在路上的改动(按键记),叠在引擎确认过的值上显示;每个键记着最后一次改它的保存序号,只有那一次能撤它。 */
type Draft = { mem: Partial<MemoryUpkeepConfig>; modelId?: string }

/** 页面要的导航(由 SettingsModal 按端给:桌面浮窗经主窗代办,网页 / 手机直接跳)。 */
export interface MemorySettingsNav {
  /** 「我」资料页 › 画像。没有(云端)就不画那一行。 */
  openPortrait?: () => void
  /** 默认 Agent 的详情 › 成长 › 记忆(名册就在旁边,换别的 Agent 一点就到)。 */
  openAgentMemory: () => void
  /** 项目详情 › 设置(项目记忆)。没有(云端)就不画那一行。 */
  openProjectMemory?: (path: string) => void
  /** 设置 › Agent › 卜算子。 */
  openMuse?: () => void
}

export function MemorySettings({ cfg, nav, activeSession }: { cfg: TanguDesktopConfig; nav: MemorySettingsNav; activeSession?: SessionRecord | null }) {
  const { t } = useI18n()
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' })
  const [retry, setRetry] = useState(0)
  const [error, setError] = useState('')
  const [draft, setDraft] = useState<Draft>({ mem: {} })
  // 保存一个接一个发:两次叠着发时,后一次的结果才是引擎最后的样子;失败也只撤自己那几个键(不拿整份旧快照盖回去)
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  const seq = useRef(0)
  const keySeq = useRef<Record<string, number>>({})
  const [models, setModels] = useState<ModelInfo[]>([])
  const [catalogStatus, setCatalogStatus] = useState<CatalogStatus>('loading')
  const [slotDefault, setSlotDefault] = useState('')
  // 本机「设置 → 模型 → 后台任务」槽:卜算子跟随时先落到它(和卜算子页、引擎 resolveBackgroundModelId 同一顺序)
  const [localBg, setLocalBg] = useState('')
  const quota = useAccountQuota()
  useEffect(() => {
    let alive = true
    setLoaded({ kind: 'loading' }); setError(''); setDraft({ mem: {} }); setCatalogStatus('loading')
    getSpecialConfig(homeTarget()).then((r) => {
      if (!alive) return
      if (r.remote) setLoaded({ kind: 'remote' })
      else {
        const memKeys = new Set(Object.keys(r.config?.memory || {}))
        setLoaded({ kind: r.cloud ? 'cloud' : 'local', config: r.config, legacy: !!r.cloud && !memKeys.has('remember'), has: memKeys, modelOut: r.memoryModelOut === true })
      }
    }).catch(() => { if (alive) setLoaded({ kind: 'error' }) })
    listModels(homeTarget()).then((r) => { if (alive) { setModels(r.models); setCatalogStatus(catalogStatusOf(r)); setSlotDefault(r.backgroundModelId || r.defaultModelId || '') } }).catch(() => { if (alive) setCatalogStatus('failed') })
    void window.tangu?.getConfig?.().then((c) => { if (alive) setLocalBg(String((c as { backgroundModelId?: string } | null)?.backgroundModelId || '')) }).catch(() => {})
    return () => { alive = false }
  }, [cfg, retry])

  const conf = loaded.kind === 'local' || loaded.kind === 'cloud' ? loaded.config : null
  const cloud = loaded.kind === 'cloud'
  const legacy = (loaded.kind === 'local' || loaded.kind === 'cloud') && loaded.legacy
  // 本机老引擎(第 1 步)不认的三项:不画(云端这三行本来就不画)
  const knows = (key: keyof MemoryUpkeepConfig): boolean => loaded.kind !== 'local' || loaded.has.has(key)
  const mem: MemoryUpkeepConfig = { ...(conf && cloud ? cloudMemoryOf(conf) : memoryOf(conf)), ...draft.mem }

  /** 改一项:先在界面上翻过去(草稿),排队发给引擎;成功以引擎回的为准,失败只撤这一次改的键、抛出去让开关弹回。 */
  const save = async (input: Partial<MemoryUpkeepConfig>, historian?: { modelId: string }): Promise<void> => {
    if (!conf) return
    // 旧网关一个 enabled 管补记和标题:两样一起翻,界面和网关回来的样子一致
    const coupled = input.fillIn ?? input.autoTitle
    const patch: Partial<MemoryUpkeepConfig> = legacy && coupled !== undefined ? { ...input, fillIn: coupled, autoTitle: coupled } : input
    const id = ++seq.current
    const keys = [...Object.keys(patch), ...(historian ? ['modelId'] : [])]
    for (const key of keys) keySeq.current[key] = id
    setError('')
    setDraft((d) => ({ mem: { ...d.mem, ...patch }, modelId: historian ? historian.modelId : d.modelId }))
    const settle = () => setDraft((d) => {
      const nextMem = { ...d.mem } as Record<string, unknown>
      let modelId = d.modelId
      for (const key of keys) {
        if (keySeq.current[key] !== id) continue // 之后又改过这个键:留给那一次
        delete keySeq.current[key]
        if (key === 'modelId') modelId = undefined
        else delete nextMem[key]
      }
      return { mem: nextMem as Partial<MemoryUpkeepConfig>, modelId }
    })
    const hPatch = { ...(legacy ? cloudLegacyPatch(input) : {}), ...(historian || {}) }
    const run = queue.current.then(() => saveSpecialConfig(homeTarget(), { ...(Object.keys(patch).length ? { memory: patch } : {}), ...(Object.keys(hPatch).length ? { historian: hPatch } : {}) }))
    queue.current = run.catch(() => {})
    try {
      const saved = await run
      setLoaded((cur) => cur.kind === 'local' || cur.kind === 'cloud' ? { ...cur, config: saved } : cur)
      settle()
      void useApp.getState().refreshSpecialEnabled(cfg)
    } catch (e) {
      settle()
      setError(t('memoryUi.saveFailed', { e: (e as Error)?.message || String(e) }))
      throw e
    }
  }
  const toggle = (key: keyof MemoryUpkeepConfig) => (value: boolean) => save({ [key]: value })

  // 本机:卜算子那一格(显式选的 → 本机后台任务槽 → 云端后台模型);云端:这一页自己的模型格(historian.modelId,'' = 跟随)
  const localPick = localBg && models.some((m) => m.id === localBg) ? localBg : ''
  const followTarget = localPick || slotDefault
  const museModel = conf?.muse?.modelId || ''
  const cloudModel = draft.modelId ?? conf?.historian?.modelId ?? ''
  const effectiveModel = cloud ? (cloudModel || followTarget) : (museModel || followTarget)
  const bgModel = quota?.background?.modelId || ''
  const modelName = (id: string): string => models.find((m) => m.id === id)?.name || id
  const bgTagged = !!bgModel && effectiveModel === bgModel && models.find((m) => m.id === effectiveModel)?.source !== 'direct'
  const modelOut = loaded.kind === 'local' && !!loaded.modelOut && ((mem.fillIn && mem.remember) || mem.summary)
  const projectPath = activeSession?.project_path || ''

  const schema = useMemo((): { groups: HostSettingsGroup[] } | null => {
    if (!conf) return null
    const rememberOff = knows('remember') && !mem.remember
    const fillOff = rememberOff || !mem.fillIn
    const withNote = (hint: string, ...notes: Array<string | false>): string => [hint, ...notes.filter(Boolean)].join(' ')
    // 锚点写成 `{ anchor: '…' }` 字面量:settingsSearchIndex.test 按字面量核每个搜索落点
    const sw = ({ anchor }: { anchor: string }, key: keyof MemoryUpkeepConfig, title: string, desc: string, extra: { disabled?: boolean; child?: boolean } = {}): HostSettingsItem => ({
      type: 'switch', id: anchor, anchor, title, desc, value: mem[key] as boolean, onChange: toggle(key), ...extra,
    })
    const manage = ({ anchor }: { anchor: string }, title: string, desc: string, onClick: () => void, label = t('memoryUi.manage')): HostSettingsItem => ({
      type: 'button', id: anchor, anchor, title, desc, buttons: [{ label, onClick }],
    })
    const modelRow: ReactNode = cloud
      ? <SettingsRow anchor="memory-model" fit="inline" label={t('memoryUi.model')} control={
        <ModelSelect models={models} value={cloudModel} onChange={(modelId) => { void save({}, { modelId }).catch(() => {}) }}
          cloudDefaultId={followTarget || null} catalogStatus={catalogStatus} />} />
      : <SettingsRow anchor="memory-model" fit="inline" label={t('memoryUi.model')}
        description={<>{effectiveModel ? t('memoryUi.modelFollow', { model: modelName(effectiveModel) }) : t('memoryUi.modelFollowNone')}{bgTagged && <> <BackgroundQuotaTag /></>}
          {modelOut && <span className="memory-model-out" role="status" data-memory-model-out={mem.chatModelFallback ? 'chat' : 'paused'}>{t(mem.chatModelFallback ? 'memoryUi.modelOut.chat' : 'memoryUi.modelOut.paused')}</span>}</>}
        control={nav.openMuse ? <button type="button" className="btn ghost sm" onClick={nav.openMuse}>{t('memoryUi.modelEdit')} <ChevronRight size={12} aria-hidden="true" /></button> : undefined} />

    const groups: HostSettingsGroup[] = []
    const chat: HostSettingsItem[] = []
    if (knows('remember')) chat.push(sw({ anchor: 'memory-remember' }, 'remember', t('memoryUi.remember'), t('memoryUi.rememberHint')))
    if (knows('pastSessions')) chat.push(sw({ anchor: 'memory-past-sessions' }, 'pastSessions', t('memoryUi.pastSessions'), t('memoryUi.pastSessionsHint')))
    if (!cloud && chat.length) groups.push({
      id: 'memory-chat', anchor: 'memory-chat', icon: <MessagesSquare size={16} />, title: t('memoryUi.chat.title'),
      items: chat,
    })
    const yours: HostSettingsItem[] = []
    if (nav.openPortrait && !cloud) yours.push(manage({ anchor: 'memory-portrait' }, t('memoryUi.portrait'), t('memoryUi.portraitHint'), nav.openPortrait))
    yours.push(manage({ anchor: 'memory-agents' }, t('memoryUi.agents'), t('memoryUi.agentsHint'), () => nav.openAgentMemory()))
    if (nav.openProjectMemory && !cloud) {
      const open = nav.openProjectMemory
      yours.push(projectPath
        ? manage({ anchor: 'memory-projects' }, t('memoryUi.projects'), t('memoryUi.projectsHint'), () => open(projectPath), t('memoryUi.manageProject'))
        : { type: 'value', id: 'memory-projects', anchor: 'memory-projects', title: t('memoryUi.projects'), desc: t('memoryUi.projectsHint'), value: '' })
    }
    groups.push({ id: 'memory-yours', anchor: 'memory-yours', icon: <BookUser size={16} />, title: t('memoryUi.yours.title'), items: yours })

    const museOff = !cloud && conf.muse?.enabled === false
    const fill: HostSettingsItem[] = [
      sw({ anchor: 'memory-fillin' }, 'fillIn', t('memoryUi.fillIn'), withNote(t(cloud ? 'memoryUi.fillInHintCloud' : 'memoryUi.fillInHint'), museOff && t('memoryUi.museOff'), rememberOff && t('memoryUi.needRemember')), { disabled: rememberOff }),
    ]
    if (!cloud) fill.push(sw({ anchor: 'memory-harness' }, 'harnessCandidates', t('memoryUi.harness'), withNote(t('memoryUi.harnessHint'), fillOff && !rememberOff && t('memoryUi.needFillIn')), { disabled: fillOff, child: true }))
    fill.push({ type: 'stepper', id: 'memory-rounds', anchor: 'memory-rounds', title: t('memoryUi.rounds'), desc: t(cloud ? 'memoryUi.roundsHintCloud' : 'memoryUi.roundsHint'),
      value: mem.everyRounds, min: 1, max: 20, step: 1, onChange: (everyRounds) => { void save({ everyRounds }).catch(() => {}) } })
    if (!cloud && knows('dailyTidy')) fill.push(sw({ anchor: 'memory-tidy' }, 'dailyTidy', t('memoryUi.tidy'), withNote(t('memoryUi.tidyHint'), rememberOff && t('memoryUi.needRemember')), { disabled: rememberOff }))
    fill.push({ type: 'block', id: 'memory-model', node: <div className="settings-control-list settings-parts-list">{modelRow}</div> })
    const fallback = !cloud && knows('chatModelFallback')
    if (fallback) fill.push(sw({ anchor: 'memory-fallback' }, 'chatModelFallback', t('memoryUi.fallback'), t('memoryUi.fallbackHint')))
    groups.push({ id: 'memory-fill', anchor: 'memory-fill', icon: <Sparkles size={16} />, title: t(cloud ? 'memoryUi.fill.titleCloud' : 'memoryUi.fill.title'), desc: t(cloud ? 'memoryUi.fill.descCloud' : fallback ? 'memoryUi.fill.descFallback' : 'memoryUi.fill.desc'), items: fill })

    const titles: HostSettingsItem[] = [
      sw({ anchor: 'memory-title' }, 'autoTitle', t('memoryUi.autoTitle'), t('memoryUi.autoTitleHint')),
      sw({ anchor: 'memory-emoji' }, 'autoEmoji', t('memoryUi.autoEmoji'), withNote(t('memoryUi.autoEmojiHint'), !mem.autoTitle && t('memoryUi.needTitle')), { disabled: !mem.autoTitle, child: true }),
    ]
    if (!cloud) titles.push(
      sw({ anchor: 'memory-summary' }, 'summary', t('memoryUi.summary'), t('memoryUi.summaryHint', { n: mem.everyRounds })),
      sw({ anchor: 'memory-title-follows' }, 'titleFollows', t('memoryUi.titleFollows'), withNote(t('memoryUi.titleFollowsHint'), !mem.summary && t('memoryUi.needSummary')), { disabled: !mem.summary, child: true }),
    )
    groups.push({ id: 'memory-titles', anchor: 'memory-titles', icon: <Captions size={16} />, title: t('memoryUi.titles.title'), desc: t(cloud ? 'memoryUi.titles.descCloud' : 'memoryUi.titles.desc'), items: titles })
    return { groups }
  }, [conf, cloud, draft, models, catalogStatus, followTarget, effectiveModel, bgTagged, modelOut, projectPath, nav, t, loaded]) // eslint-disable-line react-hooks/exhaustive-deps

  if (loaded.kind === 'loading') return <SettingsPage host schema={{ state: { kind: 'loading', title: t('memoryUi.loading') } }} />
  if (loaded.kind === 'remote') return <SettingsPage host schema={{ state: { kind: 'empty', title: t('memoryUi.remoteOnly') } }} />
  if (loaded.kind === 'error' || !schema) {
    return <SettingsPage host schema={{ state: { kind: 'error', title: t('memoryUi.loadFailed'), action: { label: t('memoryUi.retry'), onClick: () => setRetry((n) => n + 1) } } }} />
  }
  return <div className="memory-settings" data-memory-settings={cloud ? 'cloud' : 'local'}>
    {error && <p className="memory-settings-error" role="alert">{error}</p>}
    <SettingsPage host schema={schema} />
  </div>
}
