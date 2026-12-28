import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowRightLeft, AudioLines, Bot, ChevronRight, Clapperboard, Eye, Image as ImageIcon, Info, Languages, MessageCircle, Mic, Phone, RefreshCw, RotateCcw, Sparkles, TextCursorInput, Volume2 } from 'lucide-react'
import { formatDateTime } from '../format/time'
import { SettingsPanel, SettingsRow, SettingsSwitch } from './SettingsPrimitives'
import { ModelSelect } from './ModelSelect'
import { useModelLockText } from './ModelOptionList'
import { catalogStatusOf, isOpaqueModelId } from './modelDisplayName'
import { chosenEngineKey, findTranslationEngine, listTranslationEngines, notifyTranslationChoice, setChosenEngine, subscribeTranslationChoice } from '../amadeus/plugins/translationEngines'
import { catalogByKind, originOf, type CatalogItem, type ModelKind, type ModelOrigin } from './modelKinds'
import { realtimeCandidates, saveRealtimeModel } from './RealtimeVoiceSettings'
import { effectiveRealtimeModel } from '../services/realtimeModel'
import { backgroundQuotaModel, useAccountQuota } from '../services/useAccountQuota'
import { BackgroundQuotaTag } from './BackgroundQuotaTag'
import { registerMessages, useI18n } from '../i18n'
import type { DirectProviderConfig, ModelInfo, ModelsResponse, StoredDesktopConfig, VisionMode } from '../types'

/**
 * 设置 → 模型 → 默认模型(10-17 用户定方案 C,方案页 docs/ToBeImproved/模型设置整理方案_2026-10-17/):
 * 每个用途调哪个模型都在这一页,按后台的类型分五张卡(对话 / 图像 / 语音 / 翻译 / 补全),全部用同一个 ModelSelect。
 * 留空 = 跟随后台的项目默认;选择器标出实际调到的模型从哪来(云端 / 自带 key / 订阅 / 本机),自选的行尾可「恢复跟随」。
 * 朗读、语音通话的缺省键和显式关闭分开。音色、语速等旋钮在「语音」页。
 * 只有本机引擎才有的槽(后台、看图、语音、翻译、补全)在网页 / 手机上不出现(stored 为空)。
 */

registerMessages({
  'dm.panel.chat': { zh: '对话', en: 'Chat' },
  'dm.panel.image': { zh: '图像', en: 'Images' },
  'dm.panel.voice': { zh: '语音', en: 'Voice' },
  'dm.panel.translate': { zh: '翻译', en: 'Translation' },
  'dm.chat': { zh: '聊天与任务', en: 'Chats and tasks' },
  'dm.chatHint': { zh: '新会话和内置 Agent 默认用它。', en: 'New chats and built-in agents use it by default.' },
  'dm.checking': { zh: '正在核对云端默认…', en: 'Checking the cloud default…' },
  'dm.verified': { zh: '已核对云端 · {time}', en: 'Cloud checked · {time}' },
  'dm.stale': { zh: '未核实，上次核对于 {time}', en: 'Unverified. Last checked {time}' },
  'dm.unknown': { zh: '云端默认未知', en: 'Cloud default unknown' },
  'dm.changed': { zh: '云端默认已从 {old} 更新为 {name}。', en: 'Cloud default changed from {old} to {name}.' },
  'dm.unchanged': { zh: '仍使用自选的 {name}。', en: 'Still using your choice of {name}.' },
  'dm.retry': { zh: '重试', en: 'Retry' },
  'dm.copy': { zh: '复制核对信息', en: 'Copy check details' },
  'dm.copied': { zh: '已复制', en: 'Copied' },
  'dm.copyFailed': { zh: '复制失败', en: 'Copy failed' },
  'dm.background': { zh: '后台任务', en: 'Background tasks' },
  'dm.channelConcurrency': { zh: '同一通道同时请求', en: 'Requests per channel at once' },
  'dm.channelConcurrencyHint': { zh: '同一个服务商和密钥上，主会话和子会话同时发出的请求最多几路；多出来的排队。撞上限流时整条通道会先暂停再排队', en: 'How many requests the main chat and its child sessions can send at once on the same provider and key. Extra ones wait in line, and a rate limit pauses the whole channel first' },
  'dm.subagent': { zh: '子代理', en: 'Subagents' },
  'dm.subagentHint': { zh: 'Tangu 派出去的子代理默认用它；Tangu 为某件事另挑了模型时，以挑的为准。', en: 'Used by the subagents Tangu sends out, unless Tangu picks another model for a task.' },
  'dm.subagentNone': { zh: '跟当前会话', en: 'Same as the chat' },
  'dm.quotaFallback': { zh: '额度用完时', en: 'When quota runs out' },
  'dm.quotaFallbackHint': { zh: '订阅额度或账单配额用完、这一轮还没开始回答时，换成这个模型重发。只换一次，它也用完就停下。', en: 'If a subscription or billing quota runs out before the reply starts, resend the turn with this model. Switches once; stops if this one is out too.' },
  'dm.quotaFallbackNone': { zh: '不换，停下报错', en: 'Don\'t switch, stop' },
  'dm.quotaAsk': { zh: '换之前先问我', en: 'Ask before switching' },
  'dm.quotaAskHint': { zh: '停在失败处，由你选等重置还是改用它。', en: 'Stop at the failed turn and let you choose to wait or switch.' },
  'dm.backgroundHint': { zh: '后台 Agent、摘要与整理。', en: 'Background agents, summaries and tidying up.' },
  'dm.vision': { zh: '图像识别', en: 'Image recognition' },
  'dm.visionHint': { zh: '主模型看不了图时帮它看。', en: "Looks at images when the main model can't." },
  // 这一行的名字和三个选项的字,被引擎写进了给模型读的一句话里(tangu-agent toolRegistry.computerUseUnavailableReason,live 10-08 调过),
  // 改文案时那边一起改、并重跑 live。所以方案页上的「什么时候用」没采用,沿用原来的说法。
  'aux.visionBehavior': { zh: '图像处理方式', en: 'Image handling' },
  'aux.visionCompact.auto': { zh: '按需使用', en: 'When needed' },
  'aux.visionCompact.always': { zh: '始终使用', en: 'Always' },
  'aux.visionCompact.off': { zh: '直接交给主模型', en: 'Send to main model' },
  'aux.visionModeAutoWarn': {
    zh: '「按需使用」靠一份内置名单判断主模型有没有视觉，名单外的纯文本模型会被当成能看图。图发过去没反应就改选「始终使用」。',
    en: 'When needed relies on a built-in list to tell whether the main model has vision; text-only models outside that list are assumed to have it. If images get ignored, switch to Always.',
  },
  'dm.image': { zh: '图像生成', en: 'Image generation' },
  'dm.imageHint': { zh: '生成和编辑图片。', en: 'Creates and edits images.' },
  'dm.video': { zh: '视频生成', en: 'Video generation' },
  'dm.videoHint': { zh: '视频卡先按它报价，每张卡上还能换。', en: 'Video cards start with it. You can still switch on each card.' },
  'dm.videoNone': { zh: '没有可用的视频模型', en: 'No video models' },
  'dm.asr': { zh: '语音输入', en: 'Voice input' },
  'dm.asrHint': { zh: '输入框的麦克风键把话转成文字。', en: 'The microphone button in the composer turns speech into text.' },
  'dm.asrLocal': { zh: '本地 SenseVoice', en: 'On-device SenseVoice' },
  'dm.asrLocalHint': { zh: '想离线用，先在「语音」里下载本地模型。', en: 'To use it offline, download the on-device model under Voice first.' },
  'dm.tts': { zh: '朗读', en: 'Read aloud' },
  'dm.ttsHint': { zh: '消息下方的朗读键与自动朗读。', en: 'The read-aloud button under messages and auto read-aloud.' },
  'dm.voiceSpeed': { zh: '音色与语速', en: 'Voice and speed' },
  'dm.voiceDefault': { zh: '默认音色', en: 'Default voice' },
  'dm.call': { zh: '语音通话', en: 'Voice call' },
  'dm.callHint': { zh: '像打电话一样和 Agent 对话。', en: 'Talk to the agent like a phone call.' },
  'dm.translate': { zh: '翻译', en: 'Translation' },
  'dm.translateHint': { zh: '划线菜单、笔记和插件里的翻译。', en: 'Translation in the selection menu, notes and plugins.' },
  'dm.translateChat': { zh: '跟随聊天模型', en: 'Same as chat' },
  'dm.translateEngines': { zh: '翻译服务', en: 'Translation services' },
  'dm.panel.fim': { zh: '补全', en: 'Completion' },
  'dm.fim': { zh: '补全', en: 'Completion' },
  'dm.fimHint': { zh: '插件的行内补全用它，只列出支持补全（FIM）的模型。', en: 'Used by plugins for inline completion. Only models that support fill-in-the-middle (FIM) are listed.' },
  'dm.fimNone': { zh: '没有可用的补全模型', en: 'No completion models' },
  'dm.fimEmptyHint': { zh: '当前账号还没有支持补全（FIM）的模型。行内补全插件会改用聊天模型。', en: 'No model on this account supports fill-in-the-middle (FIM) yet. Inline completion plugins fall back to the chat model.' },
  'dm.noDefault': { zh: '自动（暂无云端默认模型）', en: 'Automatic (no cloud default available)' },
  'dm.off': { zh: '未开启', en: 'Off' },
  'dm.auto': { zh: '自动', en: 'Auto' },
  'dm.reset': { zh: '恢复跟随', en: 'Use default' },
  'dm.summary': { zh: '{count} 项自选。跟随云端默认的模型会随云端更新。', en: '{count} custom choices. Models following cloud defaults update automatically.' },
  'dm.summaryNone': { zh: '跟随云端默认的模型会随云端更新。', en: 'Models following cloud defaults update automatically.' },
  'dm.resetAll': { zh: '全部恢复跟随', en: 'Reset all to default' },
  'dm.resetDone': { zh: '已恢复 {count} 项', en: 'Reset {count}' },
  'dm.undo': { zh: '撤销', en: 'Undo' },
  'dm.manage': { zh: '在模型库里管理', en: 'Manage in model library' },
  'dm.refresh': { zh: '刷新模型', en: 'Refresh models' },
  'origin.cloud': { zh: '云端', en: 'Cloud' },
  'origin.key': { zh: '自带 key', en: 'Own key' },
  'origin.sub': { zh: '订阅', en: 'Subscription' },
  'origin.local': { zh: '本机', en: 'On device' },
  'origin.mt': { zh: '翻译专用', en: 'Translation' },
})

const LOCAL_ASR = '__local_sensevoice__'
const ORIGIN_COLOR: Record<ModelOrigin, string> = { cloud: 'blue', key: 'purple', sub: 'green', local: 'gray' }

export function OriginTag({ origin, mt }: { origin: ModelOrigin | null; mt?: boolean }) {
  const { t } = useI18n()
  if (!origin) return null
  return <span className="model-tag" data-color={ORIGIN_COLOR[origin]} data-origin={origin}>{t(mt ? 'origin.mt' : `origin.${origin}`)}</span>
}

/** 候选项喂给 ModelSelect 要长成 ModelInfo;朗读 / 通话 / 翻译 / 本地识别这些候选没有 ModelInfo,就地补一个。 */
const asInfo = (c: CatalogItem): ModelInfo => c.model || { id: c.id, name: c.name, provider: c.provider, source: c.source }

type Snapshot = { tts?: string; call?: string; chat: string; image: string; video: string; background: string; subagent: string; vision: string; translate: string; fim: string; asrBackend: 'local' | 'cloud'; asrModelId: string; engine?: string | null }

export function DefaultModelsPage(p: {
  models: ModelsResponse | null
  loading: boolean
  /** 上一次拉目录失败了(models 为 null 时区分「还没到」和「没读到」;读失败 ≠ 空)。 */
  failed?: boolean
  onRefresh: () => void
  checking?: boolean
  verified?: { at: number; id: string | null; name: string; previous?: string }
  version?: string
  chatModelId: string
  imageModelId: string
  onChat: (id: string) => void
  onImage: (id: string) => void
  /** 本机引擎的设置(window.tangu.getConfig);网页 / 手机为空 → 只有聊天和生图两行。 */
  stored: StoredDesktopConfig | null
  onStored: (c: StoredDesktopConfig) => void
  providers: DirectProviderConfig[]
  /** OAuth 登录的提供方 id(codex / xai …):它们的模型标「订阅」。 */
  subscriptionIds: string[]
  realtimeSignedIn: boolean
  onOpen: (sub: 'm-display' | 'm-voice', kind?: ModelKind) => void
  children?: ReactNode
}) {
  const { t } = useI18n()
  const { models, stored } = p
  const [localReady, setLocalReady] = useState(false)
  // 插件登记 / 撤销翻译服务、本机选择变了(卡头、插件设置页、别的窗)→ 重画「翻译」那一格
  const [, setEngineTick] = useState(0)
  useEffect(() => subscribeTranslationChoice(() => setEngineTick((n) => n + 1)), [])
  const [undo, setUndo] = useState<{ snap: Snapshot; count: number } | null>(null)
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => { void window.tangu?.asrLocalStatus?.().then((s) => setLocalReady(s.ready)) }, [])
  useEffect(() => () => { if (undoTimer.current) clearTimeout(undoTimer.current) }, [])
  // 后台额度只计一个模型(账号额度接口的 background.modelId);菜单里给它和「跟随云端 · 它」贴标签。读不到 = 不贴。
  const bgQuotaModel = backgroundQuotaModel(useAccountQuota(!!stored && p.realtimeSignedIn))
  const bgTagFor = (id: string) => bgQuotaModel && (id || models?.backgroundModelId) === bgQuotaModel ? <BackgroundQuotaTag /> : null

  const directRealtime = stored ? realtimeCandidates(stored, p.providers, models?.realtimeModel, p.realtimeSignedIn).filter((c) => c.source === 'direct') : []
  const cat = catalogByKind(models, directRealtime, p.providers)
  const llms = cat.llm.map(asInfo)
  const find = (list: CatalogItem[], id: string | null | undefined) => (id ? list.find((c) => c.id === id) : undefined)
  const tag = (list: CatalogItem[], id: string | null | undefined) => <OriginTag origin={originOf(find(list, id), p.subscriptionIds)} mt={list === cat.mt} />
  const save = (patch: Partial<StoredDesktopConfig>) => window.tangu!.setConfig(patch).then(p.onStored)
  const manage = (kind: ModelKind) => ({ label: t('dm.manage'), onClick: () => p.onOpen('m-display', kind) })
  const catalogStatus = p.failed ? 'failed' : !models && p.loading ? 'loading' : catalogStatusOf(models)
  const last = p.verified
  const failed = catalogStatus === 'cloudError' || catalogStatus === 'failed'
  const unverified = failed || p.checking
  const time = last ? formatDateTime(last.at) : ''
  const status = p.checking ? t('dm.checking') : failed ? last ? t('dm.stale', { time }) : t('dm.unknown') : last ? t('dm.verified', { time }) : ''
  const safeName = (name?: string) => !name || isOpaqueModelId(name) ? t('model.unknown') : name
  const [copyLabel, setCopyLabel] = useState('dm.copy')
  const copyCheck = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify({ version: p.version, app: 'tangu', slot: 'backgroundModelId',
        verified: !unverified && !!last, lastVerifiedAt: last ? new Date(last.at).toISOString() : null,
        id: last?.id ?? null, name: last?.name || null }))
      setCopyLabel('dm.copied')
    } catch { setCopyLabel('dm.copyFailed') }
  }
  const bgNote = <div className="model-select-footer model-check" role="status">
    {status}
    {!unverified && last?.previous && <div>{t('dm.changed', { old: safeName(last.previous), name: safeName(last.name) })}
      {stored?.backgroundModelId && t('dm.unchanged', { name: safeName(find(cat.llm, stored.backgroundModelId)?.name) })}</div>}
    <div>{failed && <button className="btn ghost sm" disabled={p.checking} onClick={p.onRefresh}>{t('dm.retry')}</button>}
      <button className="btn ghost sm" onClick={copyCheck}>{t(copyLabel)}</button></div>
  </div>
  const lock = useModelLockText()
  // 某槽的「跟随默认」能不能选:默认模型被会员档位锁住就不能(菜单那一行、逐槽「恢复跟随」、「全部恢复默认」同一个判定;查完整目录,槽位候选可能把它筛掉了)
  const followLocked = (defaultId: string | null | undefined, list?: ModelInfo[]): boolean =>
    !!defaultId && lock.isLocked(list?.find((m) => m.id === defaultId) ?? models?.models.find((m) => m.id === defaultId))

  // 一行 = 选择器 + 自选时的「恢复跟随」
  const slot = (o: { background?: boolean; value: string; onChange: (id: string) => void; models: ModelInfo[]; icon: ReactNode; label: string; cloudDefaultId?: string | null; defaultLabel?: string; chip?: ReactNode; disabled?: boolean; kind: ModelKind; off?: { active: boolean; label: string; select: () => void }; resettable?: boolean; tagFor?: (id: string) => ReactNode; extra?: { title: string; items: Array<{ id: string; name: string }> } }) => (
    <div className="model-slot">
      <ModelSelect models={o.models} value={o.value} onChange={o.onChange} icon={o.icon} ariaLabel={o.label} cloudDefaultId={o.cloudDefaultId}
        onOpen={o.background ? () => { setCopyLabel('dm.copy'); p.onRefresh() } : undefined}
        followBlocked={o.background && unverified} followNote={o.background && bgNote}
        off={o.off} defaultLabel={o.defaultLabel ?? (o.cloudDefaultId ? undefined : t('dm.noDefault'))} chip={o.chip} disabled={o.disabled || p.loading} footer={manage(o.kind)} tagFor={o.tagFor} extra={o.extra}
        catalogStatus={catalogStatus} namingCatalog={o.kind === 'llm' || o.kind === 'mt' ? models?.models : undefined} />
      {/* 恢复跟随 = 选回「跟随默认」;默认模型被会员档位锁住时那一项不能选,这个键也不给(否则绕过锁) */}
      {o.resettable !== false && !(o.background && unverified) && o.value && !followLocked(o.cloudDefaultId, o.models) && <button className="btn ghost sm model-slot-reset" title={t('dm.reset')} aria-label={`${t('dm.reset')} · ${o.label}`} onClick={() => o.onChange('')}><RotateCcw size={13} /></button>}
    </div>
  )

  // ── 各槽当前值 ──
  const ttsDefault = p.realtimeSignedIn ? models?.ttsModelId : null
  const callDefault = p.realtimeSignedIn ? models?.realtimeModel?.id : null
  const chatDefault = cat.llm.find(c => c.source === 'forsion' && c.id === models?.defaultModelId)?.id
  const snap: Snapshot = {
    tts: ttsDefault && stored?.ttsModelId ? stored.ttsModelId : undefined,
    call: callDefault && stored?.realtimeModelId ? stored.realtimeModelId : undefined,
    chat: p.chatModelId, image: p.imageModelId, video: stored?.videoModelId || '',
    background: stored?.backgroundModelId || '', subagent: stored?.subagentModelId || '', vision: stored?.visionModelId || '', translate: stored?.translateModelId || '', fim: stored?.fimModelId || '',
    asrBackend: stored?.asrBackend === 'local' ? 'local' : 'cloud', asrModelId: stored?.asrModelId || '',
    engine: chosenEngineKey(),
  }
  const asrValue = snap.asrBackend === 'local' && localReady ? LOCAL_ASR : snap.asrModelId
  const custom = [snap.chat, snap.image, ...(stored ? [snap.video, snap.background, snap.subagent, snap.vision, snap.translate, snap.fim, asrValue, snap.tts, snap.call] : [])].filter(Boolean).length + (snap.engine ? 1 : 0)
  const restore = (s: Snapshot) => {
    p.onChat(s.chat); p.onImage(s.image)
    // 本机选的翻译服务也算一项自选:「全部恢复默认」把它清掉,撤销时放回(Codex 评审 #9)
    try { if ((s.engine ?? null) !== chosenEngineKey()) setChosenEngine(s.engine ?? null) } catch { /* 写不进 localStorage:选择没变 */ }
    // Preserve explicit off and only undo the voice choices touched by this reset.
    if (stored) void save({
      ...(s.tts || snap.tts ? { ttsModelId: s.tts } : {}),
      ...(s.call || snap.call ? { realtimeModelId: s.call } : {}),
      videoModelId: s.video, backgroundModelId: s.background, subagentModelId: s.subagent, visionModelId: s.vision, translateModelId: s.translate, fimModelId: s.fim, asrBackend: s.asrBackend, asrModelId: s.asrModelId })
  }
  const resetAll = () => {
    // 默认被锁的槽不清(清了 = 跟随一个用不了的模型,等于绕过锁),原样留着
    const keep = (value: string, defaultId: string | null | undefined): string => followLocked(defaultId) ? value : ''
    restore({ chat: keep(snap.chat, chatDefault), image: keep(snap.image, models?.imageModelId), video: '', background: keep(snap.background, models?.backgroundModelId), subagent: '', vision: keep(snap.vision, models?.visionModelId), translate: '', fim: '', asrBackend: 'cloud', asrModelId: '', engine: null })
    setUndo({ snap, count: custom })
    if (undoTimer.current) clearTimeout(undoTimer.current)
    undoTimer.current = setTimeout(() => setUndo(null), 8000)
  }

  const visionMode: VisionMode = stored?.visionMode || 'auto'
  const asrModels = [...(localReady ? [{ id: LOCAL_ASR, name: t('dm.asrLocal'), provider: t('origin.local'), source: 'direct' as const }] : []), ...cat.asr.map(asInfo)]
  const ttsValue = stored?.ttsModelId?.trim() || ''
  const ttsActive = stored?.ttsModelUnset ? ttsDefault : ttsValue
  const callChoice = stored?.realtimeModelId?.trim() || ''
  const setCall = (id: string | undefined) => void saveRealtimeModel(id, stored!, models?.realtimeModel).then(p.onStored)
  // 选过的朗读模型不在目录里了:不再补一条假候选(补了就永远「找得到」,下架状态出不来,pr- 哈希还会原样当名字),交给 ModelSelect 判下架 / 未知
  const ttsList = cat.tts
  const callValue = stored ? effectiveRealtimeModel(stored, { model: models?.realtimeModel, signedIn: p.realtimeSignedIn, providers: p.providers }) : ''
  const callList = stored ? realtimeCandidates(stored, p.providers, models?.realtimeModel, p.realtimeSignedIn) : []
  const autoMt = cat.mt[0]?.id
  // 插件登记的翻译服务(DeepL 等;本机选择,不进 config):选它 = 写 forsion_translate_engine;选回任一模型 = 清掉它再写模型槽
  const engineChosen = findTranslationEngine(chosenEngineKey())
  const engineItems = listTranslationEngines({ readyOnly: true }).map((e) => ({ id: `engine:${e.key}`, name: e.name() }))
  if (engineChosen && !engineItems.some((x) => x.id === `engine:${engineChosen.key}`)) engineItems.push({ id: `engine:${engineChosen.key}`, name: engineChosen.name() })
  const pickTranslate = (id: string): void => {
    if (id.startsWith('engine:')) { try { setChosenEngine(id.slice(7)) } catch { /* 写不进 localStorage:选择没变,按钮照旧 */ } return }
    try { if (chosenEngineKey()) setChosenEngine(null) } catch { /* 同上 */ }
    void save({ translateModelId: id }).then(() => notifyTranslationChoice())
  }
  const translators = [...llms, ...cat.mt.map(asInfo)]
  // 补全槽只列能做 FIM 的(目录 fimModels);不选 = 第一个(tanguProbe.fimModelChoice 同一条规则)。选过的下架了,按钮照样显示「已下架的模型」
  // (ModelSelect 判,不补假候选),探针会自动跳过;目录里一个都没有但选过的,控件不禁用,好让人清掉
  const autoFim = cat.fim[0]?.id
  const fimList = cat.fim
  // 只列能拍的(引擎认得厂商、定了价);盘上登记了但拍不了的在模型库里
  const videoList: CatalogItem[] = (models?.videoModels || []).map((m) => ({ id: m.id, name: m.name, source: m.own ? 'direct' : 'forsion', provider: m.provider }))
  const followOrValue = (v: string, def?: string | null) => v || def || ''

  return <>
    <div className="model-defaults-summary">
      <Info size={13} />
      <span>{undo ? t('dm.resetDone', { count: undo.count }) : custom ? t('dm.summary', { count: custom }) : t('dm.summaryNone')}</span>
      {undo && <button className="btn ghost sm" onClick={() => { restore(undo.snap); setUndo(null) }}>{t('dm.undo')}</button>}
      <span className="grow" />
      {!undo && custom > 0 && <button className="btn ghost sm" disabled={unverified} onClick={resetAll}>{t('dm.resetAll')}</button>}
      <span role="status">{status}</span>
      <button className="btn ghost sm" disabled={p.loading || p.checking} onClick={p.onRefresh}><RefreshCw size={12} className={p.loading ? 'spin' : ''} />{t('dm.refresh')}</button>
    </div>

    <SettingsPanel className="model-defaults-panel" icon={<MessageCircle size={14} />} title={t('dm.panel.chat')}>
      <SettingsRow label={t('dm.chat')} description={t('dm.chatHint')} control={slot({
        value: snap.chat, onChange: p.onChat, models: llms, icon: <MessageCircle size={13} />, label: t('dm.chat'), kind: 'llm',
        cloudDefaultId: chatDefault, chip: tag(cat.llm, followOrValue(snap.chat, chatDefault)),
      })} />
      {stored && <SettingsRow label={t('dm.background')} description={t('dm.backgroundHint')} control={slot({
        value: snap.background, onChange: (id) => void save({ backgroundModelId: id }), models: llms, icon: <Sparkles size={13} />, label: t('dm.background'), kind: 'llm',
        background: true, cloudDefaultId: failed ? null : models?.backgroundModelId,
        defaultLabel: failed ? (last?.id ? t('dm.stale', { time }) + ' · ' + safeName(last.name) : t('dm.unknown')) : undefined,
        chip: tag(cat.llm, followOrValue(snap.background, models?.backgroundModelId)), tagFor: bgTagFor,
      })} />}
      {stored && <SettingsRow anchor="default-subagent" label={t('dm.subagent')} description={t('dm.subagentHint')} control={slot({
        value: snap.subagent, onChange: (id) => void save({ subagentModelId: id }), models: llms, icon: <Bot size={13} />, label: t('dm.subagent'), kind: 'llm',
        defaultLabel: t('dm.subagentNone'), chip: snap.subagent ? tag(cat.llm, snap.subagent) : undefined,
      })} />}
      {stored && <SettingsRow label={t('dm.quotaFallback')} description={t('dm.quotaFallbackHint')} control={slot({
        value: stored.quotaFallbackModelId || '', onChange: (id) => void save({ quotaFallbackModelId: id }), models: llms, icon: <ArrowRightLeft size={13} />, label: t('dm.quotaFallback'), kind: 'llm',
        defaultLabel: t('dm.quotaFallbackNone'), chip: stored.quotaFallbackModelId ? tag(cat.llm, stored.quotaFallbackModelId) : undefined,
      })} />}
      {stored && <SettingsRow label={t('dm.quotaAsk')} description={t('dm.quotaAskHint')} control={
        <SettingsSwitch label={t('dm.quotaAsk')} checked={!!stored.quotaFallbackAsk} disabled={!stored.quotaFallbackModelId} onChange={(v) => void save({ quotaFallbackAsk: v })} />} />}
      {stored && <SettingsRow anchor="channel-concurrency" label={t('dm.channelConcurrency')} description={t('dm.channelConcurrencyHint')} control={
        <div className="seg seg-sm" role="group" aria-label={t('dm.channelConcurrency')}>
          {[1, 2, 3, 4, 6].map((n) => {
            const cur = stored.channelConcurrency || 3
            return <button key={n} aria-pressed={cur === n} className={cur === n ? 'active' : ''} onClick={() => void save({ channelConcurrency: n })}>{n}</button>
          })}
        </div>} />}
    </SettingsPanel>

    <SettingsPanel className="model-defaults-panel" icon={<ImageIcon size={14} />} title={t('dm.panel.image')}>
      {stored && <>
        {/* 图像识别槽只列能看图的:选了个没视觉的进去,主模型无视觉时图先被辅助模型拒、再退给同样看不了的主模型,整轮必挂(Codex 评审) */}
        <SettingsRow label={t('dm.vision')} description={t('dm.visionHint')} control={slot({
          value: snap.vision, onChange: (id) => void save({ visionModelId: id }), models: llms.filter((m) => m.supportsVision !== false), icon: <Eye size={13} />, label: t('dm.vision'), kind: 'llm',
          cloudDefaultId: models?.visionModelId, disabled: visionMode === 'off', chip: tag(cat.llm, followOrValue(snap.vision, models?.visionModelId)),
        })} />
        <SettingsRow className="model-slot-sub" label={t('aux.visionBehavior')} description={visionMode === 'auto' ? t('aux.visionModeAutoWarn') : undefined} control={
          <div className="seg seg-sm" role="group" aria-label={t('aux.visionBehavior')}>
            {(['auto', 'always', 'off'] as VisionMode[]).map((m) => <button key={m} aria-pressed={visionMode === m} className={visionMode === m ? 'active' : ''} onClick={() => void save({ visionMode: m })}>{t(`aux.visionCompact.${m}`)}</button>)}
          </div>
        } />
      </>}
      <SettingsRow label={t('dm.image')} description={t('dm.imageHint')} control={slot({
        value: snap.image, onChange: p.onImage, models: cat.image_gen.map(asInfo), icon: <ImageIcon size={13} />, label: t('dm.image'), kind: 'image_gen',
        cloudDefaultId: models?.imageModelId, chip: tag(cat.image_gen, followOrValue(snap.image, models?.imageModelId)),
      })} />
      {stored && <SettingsRow anchor="default-video" label={t('dm.video')} description={t('dm.videoHint')} control={slot({
        value: snap.video, onChange: (id) => void save({ videoModelId: id }), models: videoList.map(asInfo), icon: <Clapperboard size={13} />, label: t('dm.video'), kind: 'video_gen',
        cloudDefaultId: models?.videoModelId, defaultLabel: videoList.length ? undefined : t('dm.videoNone'), disabled: !videoList.length && !snap.video,
        chip: tag(videoList, followOrValue(snap.video, models?.videoModelId)),
      })} />}
    </SettingsPanel>

    {stored && <SettingsPanel className="model-defaults-panel" icon={<AudioLines size={14} />} title={t('dm.panel.voice')}>
      {window.tangu?.asrLocalStatus && <SettingsRow label={t('dm.asr')} description={localReady ? t('dm.asrHint') : t('dm.asrLocalHint')} control={slot({
        value: asrValue, models: asrModels, icon: <Mic size={13} />, label: t('dm.asr'), kind: 'asr', cloudDefaultId: models?.asrModelId,
        onChange: (id) => void save(id === LOCAL_ASR ? { asrBackend: 'local' } : { asrBackend: 'cloud', asrModelId: id }),
        chip: asrValue === LOCAL_ASR ? <OriginTag origin="local" /> : tag(cat.asr, followOrValue(asrValue, models?.asrModelId)),
      })} />}
      <SettingsRow anchor="default-tts" label={t('dm.tts')} description={t('dm.ttsHint')} control={slot({
        value: ttsValue, onChange: (id) => void save({ ttsModelId: !id && ttsDefault ? undefined : id }), models: ttsList.map(asInfo), icon: <Volume2 size={13} />, label: t('dm.tts'), kind: 'tts',
        cloudDefaultId: ttsDefault, defaultLabel: ttsDefault ? undefined : t('dm.off'), chip: tag(ttsList, ttsActive),
        off: ttsDefault ? { active: !stored.ttsModelUnset && !ttsValue, label: t('dm.off'), select: () => void save({ ttsModelId: '' }) } : undefined,
        resettable: !!ttsDefault,
      })} />
      {ttsActive && <SettingsRow className="model-slot-sub" label={t('dm.voiceSpeed')} control={
        <button className="btn ghost sm model-slot-link" onClick={() => p.onOpen('m-voice')}>{stored.ttsVoice || t('dm.voiceDefault')} · {stored.ttsSpeed ?? 1}×<ChevronRight size={12} /></button>
      } />}
      <SettingsRow anchor="default-call" label={t('dm.call')} description={callValue ? t(find(callList, callValue)?.source === 'forsion' ? 'settings.realtime.billingCloud' : 'settings.realtime.billing') : t('dm.callHint')} control={slot({
        value: callDefault ? callChoice : callValue, models: callList.map(asInfo), icon: <Phone size={13} />, label: t('dm.call'), kind: 'realtime',
        cloudDefaultId: callDefault, defaultLabel: callDefault ? undefined : t('dm.off'), resettable: !!callDefault,
        off: callDefault ? { active: !stored.realtimeModelUnset && !callChoice, label: t('dm.off'), select: () => setCall('') } : undefined,
        disabled: !callList.length, chip: tag(callList, callValue),
        onChange: (id) => setCall(!id && callDefault ? undefined : id),
      })} />
    </SettingsPanel>}

    {stored && <SettingsPanel className="model-defaults-panel" icon={<Languages size={14} />} title={t('dm.panel.translate')}>
      {/* 没有 app 级的槽可跟:不选 = 目录里第一个机器翻译模型,没有就跟聊天当前模型(tanguProbe.translateModelChoice 同一条规则) */}
      <SettingsRow label={t('dm.translate')} description={t('dm.translateHint')} control={slot({
        value: engineChosen ? `engine:${engineChosen.key}` : snap.translate, onChange: pickTranslate, models: translators, icon: <Languages size={13} />, label: t('dm.translate'), kind: 'mt',
        cloudDefaultId: autoMt, defaultLabel: t(autoMt ? 'dm.auto' : 'dm.translateChat'),
        chip: engineChosen ? undefined : find(cat.mt, followOrValue(snap.translate, autoMt)) ? tag(cat.mt, followOrValue(snap.translate, autoMt)) : tag(cat.llm, snap.translate),
        ...(engineItems.length ? { extra: { title: t('dm.translateEngines'), items: engineItems } } : {}),
      })} />
    </SettingsPanel>}

    {stored && <SettingsPanel className="model-defaults-panel" icon={<TextCursorInput size={14} />} title={t('dm.panel.fim')}>
      <SettingsRow label={t('dm.fim')} description={t(fimList.length ? 'dm.fimHint' : 'dm.fimEmptyHint')} control={slot({
        value: snap.fim, onChange: (id) => void save({ fimModelId: id }), models: fimList.map(asInfo), icon: <TextCursorInput size={13} />, label: t('dm.fim'), kind: 'fim',
        cloudDefaultId: autoFim, defaultLabel: t(autoFim ? 'dm.auto' : 'dm.fimNone'), disabled: !fimList.length && !snap.fim,
        chip: tag(fimList, followOrValue(snap.fim, autoFim)),
      })} />
    </SettingsPanel>}

    {p.children}
  </>
}
