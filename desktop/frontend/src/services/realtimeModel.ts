/**
 * 语音通话实际用哪个模型、哪个音色 —— 输入框的通话键(Composer2)和设置页「语音通话」(RealtimeVoiceSettings)共用这一处,
 * 两边说法才对得上。
 *
 * 通话模型有两种来源:
 *   - `<providerId>/<model>`:用户自己的阿里云百炼 / 火山引擎豆包语音提供方,引擎带他的 key 直连;
 *   - Forsion 云端的实时模型(引擎目录里的 realtimeModel,id 不带提供方前缀):经 Forsion 服务端中转,按通话时长从额度里扣。
 *
 * 缺省:用户从没动过这个开关(realtimeModelUnset)时默认开 —— 已登录且云端有通话模型 → 用云端那个;否则有百炼连接 → 用连接自己的。
 * 动过(选过模型,或关掉 = 存了 '')就听他的 —— 关掉之后不会因为登录又自己开回来。
 */
import type { ModelsResponse, StoredDesktopConfig } from '../types'
import { AUDIO_VOICES, OMNI_VOICES } from './voiceCatalog'

export type CloudCallModel = NonNullable<ModelsResponse['realtimeModel']>

export interface RealtimeCloud {
  /** 引擎目录给的云端通话模型;没有 = 云端没开 / 老引擎。 */
  model?: CloudCallModel | null
  /** 装了 Forsion Extend(有登录入口)且当前登录有效。 */
  signedIn: boolean
  /** 用户自己的百炼连接(目录的 directProviders);没登录时默认开用它。 */
  providers?: Array<{ providerId: string; baseUrl?: string }>
}

/** 自带百炼连接时缺省的通话模型:反应最快的一档(10-04 实测中位 1.7 秒)。 */
const DEFAULT_DIRECT_MODEL = 'qwen3.8-omni-flash-realtime'
export const isDashScope = (p: { baseUrl?: string }): boolean => /dashscope|aliyuncs\.com/i.test(p.baseUrl || '')
/** 火山引擎「豆包语音」开放平台(openspeech.bytedance.com,与引擎 multiBrain.isVolcVoiceBase 同一条):端到端实时语音 Seeduplex。 */
export const isVolcVoice = (p: { baseUrl?: string }): boolean => {
  try { const h = new URL(p.baseUrl || '').hostname.toLowerCase(); return h === 'openspeech.bytedance.com' || h.endsWith('.openspeech.bytedance.com') } catch { return false }
}
/** 能直连打语音电话的提供方:百炼或豆包语音。 */
export const isRealtimeProvider = (p: { baseUrl?: string }): boolean => isDashScope(p) || isVolcVoice(p)
/** 豆包通话模型在设置里的 id(引擎映射成上游 session.model 1.2.6.1)。 */
export const DOUBAO_REALTIME_MODEL = 'seeduplex'
/** 豆包没选音色时的缺省(与引擎 realtimeDoubao.ts 的 DOUBAO_DEFAULT_VOICE 同一个)。 */
export const DOUBAO_DEFAULT_VOICE = 'zh_female_vv_jupiter_bigtts'

// 两个家族:Qwen-Omni 与 Qwen-Audio。会话协议通用,差在音色 —— 系统音色各一套、互不相认。
const isAudioFamilyName = (name: string): boolean => /(^|\/)qwen-audio-/i.test(name)
/** 豆包家族:seeduplex 或直接写的版本号(1.2.6.1)。只认自带连接(云端模型 id 不会是这个样子)。 */
export const isDoubaoFamily = (model: string): boolean => /(^|\/)(seeduplex|\d+\.\d+\.\d+\.\d+)$/i.test(model)

/** 按音色家族分时该看的名字:云端模型看上游模型名(它的 id 可能是导入出来的 pr-<hash>,看不出家族),自带的看 id。 */
export function realtimeFamilyName(model: string, cloud?: CloudCallModel | null): string {
  return cloud && model === cloud.id ? cloud.apiModelId || cloud.id : model
}
export const isAudioFamily = (model: string, cloud?: CloudCallModel | null): boolean => isAudioFamilyName(realtimeFamilyName(model, cloud))
/** 没选音色时用的那个(与引擎 realtimeVoice.ts 的 defaultRealtimeVoice 同表)。 */
export const defaultVoiceFor = (model: string, cloud?: CloudCallModel | null): string => (isDoubaoFamily(realtimeFamilyName(model, cloud)) ? DOUBAO_DEFAULT_VOICE : isAudioFamily(model, cloud) ? 'longanqian' : 'Tina')

/** 云端模型的缺省音色:后台定了就用后台的。 */
export const cloudDefaultVoice = (model: string, cloud: CloudCallModel): string => cloud.defaultVoice || defaultVoiceFor(model, cloud)

/** 通话实际用的模型;'' = 通话没开(输入框不出通话键)。 */
export function effectiveRealtimeModel(cfg: Pick<StoredDesktopConfig, 'realtimeModelId' | 'realtimeModelUnset'>, cloud: RealtimeCloud): string {
  const chosen = cfg.realtimeModelId?.trim() || ''
  if (chosen || !cfg.realtimeModelUnset) return chosen
  if (cloud.signedIn && cloud.model?.id) return cloud.model.id
  const direct = cloud.providers?.find(isDashScope)
  if (direct) return `${direct.providerId}/${DEFAULT_DIRECT_MODEL}`
  const volc = cloud.providers?.find(isVolcVoice)
  return volc ? `${volc.providerId}/${DOUBAO_REALTIME_MODEL}` : ''
}

/** 拨出去时交给引擎的 { model, voice }。云端模型没选音色时把缺省音色明说出来:引擎只看得到模型 id,看不出它是哪个家族。 */
export function resolveRealtimeCall(cfg: Pick<StoredDesktopConfig, 'realtimeModelId' | 'realtimeModelUnset' | 'realtimeVoice'>, cloud: RealtimeCloud): { model: string; voice: string } {
  const model = effectiveRealtimeModel(cfg, cloud)
  let voice = cfg.realtimeVoice?.trim() || ''
  // 没选模型时生效的模型会自己变(加了百炼连接 / 登录了):存着的音色明显是另一家的就不带,交给引擎按家族挑缺省。
  // 豆包系统音色以 _bigtts 结尾;千问的看系统音色表。手填 / 复刻的认不出来,照带(和以前一样)。
  const doubao = isDoubaoFamily(realtimeFamilyName(model, cloud.model))
  if (voice && (doubao ? [...OMNI_VOICES, ...AUDIO_VOICES].includes(voice) : /_bigtts$/i.test(voice))) voice = ''
  return { model, voice: voice || (model && cloud.model && model === cloud.model.id ? cloudDefaultVoice(model, cloud.model) : '') }
}

// ── 语音通话「谁来说话」选主模型时的可用判断(输入框电话键与通话小窗共用)──

/** 通话小窗「谁来说话」选主模型时要带的东西(输入框电话键算好,经 openMini 的 view.params.chat 交过来)。 */
export interface ChatCallParams {
  /** 朗读:设置 → 语音朗读 生效的模型 / 音色 / 语速;null = 没配朗读。 */
  tts: { model: string; voice?: string; speed?: number } | null
  /** 这台电脑能不能流式听写(有直连实时听写模型、本机 SenseVoice 或登录了 Forsion 的云端听写)。 */
  asr: boolean
  /** 输入框药丸上的模型名(状态行里写「正在听 · <模型>」)。 */
  modelName: string
}

/** 主模型语音开得了:听写和朗读都配好了。 */
export function chatCallReady(p: ChatCallParams | null | undefined): p is ChatCallParams & { tts: NonNullable<ChatCallParams['tts']> } {
  return !!p && p.asr && !!p.tts?.model
}

/**
 * 这台电脑能不能流式听写,照主进程 asr:streamStart 选端点的规则(electron/main.ts registerVoiceInputStream):
 * 本机 SenseVoice;直连的百炼 qwen3-asr-flash-realtime;其余走 Forsion 云端听写(要登录)。
 * directProviderIds = 本机直连提供方的 id(模型 id 的前缀落在里面才算直连)。
 */
export function dictationStreamable(
  cfg: { asrBackend?: string; asrModelId?: string } | null | undefined,
  o: { bridge: boolean; localReady?: boolean; signedIn: boolean; directProviderIds: readonly string[] },
): boolean {
  if (!o.bridge || !cfg) return false
  if (cfg.asrBackend === 'local') return !!o.localReady
  const id = (cfg.asrModelId || '').trim()
  const i = id.indexOf('/')
  if (i > 0 && o.directProviderIds.includes(id.slice(0, i))) return /^qwen3-asr-flash-realtime(?:-\d{4}-\d{2}-\d{2})?$/.test(id.slice(i + 1))
  return o.signedIn
}
