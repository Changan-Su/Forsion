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
  o: { bridge: boolean; signedIn: boolean; directProviderIds: readonly string[] },
): boolean {
  if (!o.bridge || !cfg) return false
  if (cfg.asrBackend === 'local') return true
  const id = (cfg.asrModelId || '').trim()
  const i = id.indexOf('/')
  if (i > 0 && o.directProviderIds.includes(id.slice(0, i))) return /^qwen3-asr-flash-realtime(?:-\d{4}-\d{2}-\d{2})?$/.test(id.slice(i + 1))
  return o.signedIn
}
