/**
 * 实时语音通话(对标 GPT Live)的渲染端:麦克风 16k PCM → 本机引擎 ws /agent/realtime → 百炼 Qwen-Omni-Realtime,
 * 模型语音 24k PCM 回来直接排进 WebAudio 播放。轮次、端点检测、打断判定都在服务端(server VAD);
 * 这边只管:用户一开口(speech_started)立刻清空播放队列,以及把「Tangu 正在处理」之类的状态给界面。
 *
 * 模块级单例(不是组件状态):通话要跨视图活着 —— 主页开打会建会话、切到会话视图,输入框实例会换。
 * 双方的话、代跑的 Tangu run 都由引擎写进会话;onActivity 让调用方当场拉一次(否则等常规轮询)。
 */
import { createInputBrake } from './inputBrake'
import { createLocalBrakeGate } from './localBrakeGate'
import { useSyncExternalStore } from 'react'
import type { EngineTarget } from './engine/target'
import type { StoredDesktopConfig } from '../types'
import { realtimeSocket } from './backendService'
import { AGENT_APP_ID } from './agentRunService'
import { CALL_VOICE_BEAT_MS, CALL_VOICE_TICK_MS, postCallVoice } from './callVoice'

/** 设置浮窗(另一个 renderer)存完实时通话配置后 bump 这个 key:storage 事件跨 renderer 送达,主窗当场重读。 */
export const REALTIME_CFG_BUMP_KEY = 'forsion_realtime_cfg_rev'
export type RealtimeStoredConfig = Pick<StoredDesktopConfig, 'realtimeModelId' | 'realtimeModelUnset' | 'realtimeVoice'>
let rtCfg: RealtimeStoredConfig = { realtimeModelId: '', realtimeModelUnset: false, realtimeVoice: '' }
let rtCfgWired = false
const rtCfgListeners = new Set<() => void>()
function readRealtimeConfig(): void {
  void window.tangu?.getConfig?.().then((c) => {
    const next = { realtimeModelId: c.realtimeModelId?.trim() || '', realtimeModelUnset: !!c.realtimeModelUnset, realtimeVoice: c.realtimeVoice?.trim() || '' }
    if (next.realtimeModelId === rtCfg.realtimeModelId && next.realtimeModelUnset === rtCfg.realtimeModelUnset && next.realtimeVoice === rtCfg.realtimeVoice) return
    rtCfg = next
    rtCfgListeners.forEach((l) => l())
  }).catch(() => {})
}
/** 输入框读的实时通话配置(存盘原样;实际用哪个模型 / 出不出通话键由 services/realtimeModel.ts 结合登录态与云端目录定)。
 *  desktopConfig 只在本窗关设置时重读,设置浮窗改的它看不见,所以单独一条线。 */
export function useRealtimeConfig(): RealtimeStoredConfig {
  return useSyncExternalStore((fn) => {
    if (!rtCfgWired) {
      rtCfgWired = true
      readRealtimeConfig()
      window.addEventListener('storage', (e) => { if (e.key === REALTIME_CFG_BUMP_KEY) readRealtimeConfig() })
      window.addEventListener('focus', readRealtimeConfig) // 兜底:投递时机错过的那次
    }
    rtCfgListeners.add(fn)
    return () => { rtCfgListeners.delete(fn) }
  }, () => rtCfg)
}

export type CallPhase = 'connecting' | 'reconnecting' | 'listening' | 'hearing' | 'thinking' | 'speaking'

export interface CallState {
  sessionId: string
  phase: CallPhase
  muted: boolean
  /** Tangu 正在代办的任务(模型转述的那句);null = 没有在途委派。 */
  working: string | null
  /** 头像光环读的电平源:说话时是模型输出,其余是麦克风。 */
  analyser: AnalyserNode | null
  /** 接通(ready)的时刻;通话计时从这里起。 */
  connectedAt: number | null
  /** 实时操控(只有本机引擎报)。 */
  live: CallLive
  /** 谁来说话:realtime = 实时语音模型(本文件);chat = 主模型语音(cascadeCall.ts)。缺省 realtime。 */
  mode?: CallMode
  /** 主模型语音:正在念的那句,或干活时的进度句;null = 没在念。 */
  line?: string | null
  /** 主模型语音:有工具在跑(状态写「正在做」)。 */
  acting?: boolean
  /** 主模型语音:有一步在等用户在屏幕上确认(状态写「等你确认」)。 */
  waiting?: boolean
}
export type CallMode = 'realtime' | 'chat'

/** 引擎报的此刻能不能开:ready = 能;companion-off = 电脑操作插件在、但 Freefall 的桌面助手没开;unavailable = 没装 / 没启用;
 *  null = 引擎没报(老引擎 / 手机网关)= 不能开。 */
export type LiveAvailability = 'ready' | 'companion-off' | 'unavailable'
export interface CallLive {
  availability: LiveAvailability | null
  on: boolean
  /** 正在操作电脑(通话小窗收起,状态在 Freefall 的原生浮条上)。 */
  acting: boolean
  /** 刚做完一件(开关旁写「刚做完」),下一件开始时清掉。 */
  justDone: boolean
}
const LIVE_OFF: CallLive = { availability: null, on: false, acting: false, justDone: false }
/** 用户在原生浮条上挂断:引擎以这个原因正常收线(与 tangu-agent realtimeVoice 的 LIVE_HANG_UP 同值)。 */
export const CALL_HUNG_UP_ON_BAR = 'hung up'

export interface StartCallOptions {
  target: EngineTarget
  sessionId: string
  /** <providerId>/<model>(自带百炼)或 Forsion 云端的实时模型 id(设置 → 语音 → 语音通话;缺省见 services/realtimeModel.ts)。 */
  model: string
  voice?: string
  /** 会话由引擎补建时的标题(正常路径会话已存在)。 */
  title: string
  run: { model_id: string; agent_config: object }
  /** 麦克风 / 扬声器的 deviceId;空 = 系统默认。设备拔了就退回默认(不用 exact,免得整通打不起来)。 */
  micId?: string
  speakerId?: string
  onActivity?: () => void
  /** 引擎改正了某行语音转写(实时模型听对、旁路识别听错时)。 */
  onTranscriptFix?: (messageId: string, text: string) => void
  /** 界面语言:实时操控的进度句、原生浮条跟它走。 */
  locale?: 'zh' | 'en'
  /** 通话中换「谁来说话」:接着上一种连接的计时,不从零算。 */
  connectedAt?: number | null
  /** 通话中换「谁来说话」:静音跟着走。 */
  muted?: boolean
}

/** 跨窗口事件(通话跑在 Mini 窗,聊天区在主窗):localStorage 的 storage 事件只投给**别的**窗口。 */
export const CALL_EVENT_KEY = 'forsion_voice_call_evt'
export type CallEvent = { kind: 'activity'; sessionId: string } | { kind: 'effort'; sessionId: string; level: string }
  /** 主窗输入框 → Mini:通话中打的字;Mini 转进电话后回 text-ack(同 id)。 */
  | { kind: 'text'; sessionId: string; text: string; id: string; at: number } | { kind: 'text-ack'; id: string }
  /** Mini → 主窗:引擎用实时模型听到的原话改正了一行语音转写(轮询不刷已显示的消息,得点名替换)。 */
  | { kind: 'transcript'; sessionId: string; messageId: string; text: string }
  /** 主窗 → Mini:这个会话的模型 / 配置变了,之后起的 run 按这份参数(通话中在主窗换药丸,下一轮起生效)。 */
  | { kind: 'run'; sessionId: string; run: StartCallOptions['run'] }
  /** 主窗 → Mini:主窗刚起了这个会话的一轮(打的字);主模型语音通话据此接上并念出回复。 */
  | { kind: 'run-started'; sessionId: string; runId: string }
const callEventListeners = new Set<(e: CallEvent) => void>()
export function postCallEvent(e: CallEvent): void {
  try { localStorage.setItem(CALL_EVENT_KEY, JSON.stringify({ ...e, n: `${Date.now()}-${Math.random()}` })) } catch { /* ignore */ }
  // storage 事件到不了发它的那个窗口。手机上通话条与聊天区在同一个页面里,本窗的监听当场直送;
  // 桌面上直送到的是发件窗口自己的监听 —— 它们各按 kind 只认对面发来的那几种,多听到一份自己发的不碍事。
  callEventListeners.forEach((l) => { try { l(e) } catch { /* 一个监听坏了不拖累别的 */ } })
}
/** 手机上没有 Mini 窗:通话卡是页面顶上的一条(mini/VoiceCallView 的 VoiceCallBar,由 MobileRoot 挂)。
 *  这里放它该显示的那通电话的参数(同桌面交给 openMini 的 view.params);null = 没有。 */
let callLayer: Record<string, unknown> | null = null
let callLayerDial = 0
const callLayerListeners = new Set<() => void>()
export function openCallLayer(params: Record<string, unknown> | null): void {
  // 没有在打的电话时再按电话键 = 拨一通新的(dial 换号,通话条整条重挂):上一通报错 / 切到后台被挂断后,那一条还留着说明原因。
  // 正在打时再按 = 不动(dial 不变,不重挂、不重拨)。
  if (params && !state) callLayerDial++
  callLayer = params ? { ...params, dial: callLayerDial } : null
  callLayerListeners.forEach((l) => l())
}
export const getCallLayer = (): Record<string, unknown> | null => callLayer
export function subscribeCallLayer(fn: () => void): () => void {
  callLayerListeners.add(fn)
  return () => { callLayerListeners.delete(fn) }
}
/** 正在通话的会话(Mini 接通时写、收线时删)。主窗据此把打的字送进电话;跨窗靠 storage 事件,本窗改动直接通知。 */
const ACTIVE_KEY = 'forsion_voice_call_active'
const presenceListeners = new Set<() => void>()
let presenceWired = false
/** 正在通话的是哪种连接;chat(主模型语音)时主窗打的字照常发,不送进电话。 */
const ACTIVE_MODE_KEY = 'forsion_voice_call_active_mode'
export function setCallPresence(sessionId: string | null, mode: CallMode = 'realtime'): void {
  try {
    if (sessionId) { localStorage.setItem(ACTIVE_MODE_KEY, mode); localStorage.setItem(ACTIVE_KEY, sessionId) }
    else { localStorage.removeItem(ACTIVE_KEY); localStorage.removeItem(ACTIVE_MODE_KEY) }
  } catch { /* ignore */ }
  presenceListeners.forEach((l) => l())
}
export function getCallPresenceMode(): CallMode {
  try { return localStorage.getItem(ACTIVE_MODE_KEY) === 'chat' ? 'chat' : 'realtime' } catch { return 'realtime' }
}
export function getCallPresence(): string | null {
  try { return localStorage.getItem(ACTIVE_KEY) } catch { return null }
}
export function subscribeCallPresence(fn: () => void): () => void {
  if (!presenceWired) {
    presenceWired = true
    window.addEventListener('storage', (e) => { if (e.key === ACTIVE_KEY || e.key === ACTIVE_MODE_KEY || e.key === null) presenceListeners.forEach((l) => l()) })
  }
  presenceListeners.add(fn)
  return () => { presenceListeners.delete(fn) }
}

/** 通话里打字的长度上限(引擎同口径截断);更长的照常交给 Tangu,别被截了还当送到了。 */
export const CALL_TEXT_MAX = 4000
/** Mini 只认这么新的 text 事件:比主窗超时(2s)短,超时改发 Tangu 之后晚到的那条不会再进电话(否则一句话办两遍)。 */
export const CALL_TEXT_FRESH_MS = 1500

/** 主窗:把打的字交给 Mini 里的通话。Mini 没在 2s 内确认(崩了 / 已挂、登记没来得及删)就清掉登记、返回 false,
 *  调用方改走普通发送 —— 打的字绝不能悄悄丢掉。 */
export function sendTextToCall(sessionId: string, text: string, timeoutMs = 2000): Promise<boolean> {
  const id = `${Date.now()}-${Math.random()}`
  return new Promise((resolve) => {
    const off = onCallEvent((e) => { if (e.kind === 'text-ack' && e.id === id) { off(); clearTimeout(timer); resolve(true) } })
    const timer = setTimeout(() => {
      off()
      if (getCallPresence() === sessionId) setCallPresence(null)
      resolve(false)
    }, timeoutMs)
    postCallEvent({ kind: 'text', sessionId, text, id, at: Date.now() })
  })
}

export function onCallEvent(fn: (e: CallEvent) => void): () => void {
  const h = (ev: StorageEvent): void => {
    if (ev.key !== CALL_EVENT_KEY || !ev.newValue) return
    try { fn(JSON.parse(ev.newValue)) } catch { /* ignore */ }
  }
  window.addEventListener('storage', h)
  callEventListeners.add(fn)
  return () => { window.removeEventListener('storage', h); callEventListeners.delete(fn) }
}

/** 半双工兜底:放音期间,低于这个 RMS 的麦克风帧换成静音再上传。
 *  Chromium 回声消除对 WebAudio 外放不一定兜得住;回声漏进去会被服务端 VAD 当成插话,模型就自己掐断自己。
 *  ponytail: 固定阈值,外放环境吵 / 麦克风灵敏度差得多时要调(真人外放实测后定)。 */
export const BARGE_IN_RMS = 0.04
/** 通话因为离开前台被挂断时的结束原因(界面按它说人话,见 mini/VoiceCallView 的 callEndText)。 */
export const CALL_ENDED_BACKGROUND = 'backgrounded'
const OUT_RATE = 24000

let state: CallState | null = null
let lastError: string | null = null
const listeners = new Set<() => void>()
let teardown: ((reason?: string) => void) | null = null
/** 手机宿主:通话期间的系统保活(安卓 microphone 前台服务 + 「通话中」通知),装上了切后台就不挂断。
 *  start 必须在前台、拿到麦克风之后调(Android 14+ 的硬条件);返回 false = 没起成,照旧离开前台即挂断。 */
export interface CallKeepHost { start(): Promise<boolean>; stop(): void }
let callKeep: CallKeepHost | null = null
/** 保活是全局一份:谁最后要的归谁。晚到的回执只在没有更新的通话要过保活时才撤(Codex 11-02)。 */
let keepSeq = 0
export const setCallKeepHost = (h: CallKeepHost | null): void => { callKeep = h }

/** 通话中的控制(两种连接各给一份,见 claimCall)。 */
export interface CallControls { mic(id: string): Promise<void>; speaker(id: string): Promise<void>; run(run: StartCallOptions['run']): void; text(text: string): boolean; live(on: boolean): void; liveCheck(): void }
let controls: CallControls | null = null

const emit = (): void => listeners.forEach((l) => l())
const patch = (p: Partial<CallState>): void => { if (state) { state = { ...state, ...p }; emit() } }

export function subscribeCall(fn: () => void): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}
export const getCall = (): CallState | null => state
export const getCallError = (): string | null => lastError

export function endCall(error?: string): void {
  teardown?.(error)
}

export function toggleMute(): void {
  if (state) patch({ muted: !state.muted })
}

/** 通话中换麦克风 / 扬声器;没在通话就是空操作(下次开打从参数读)。 */
export const setCallMic = (id: string): Promise<void> => controls?.mic(id) ?? Promise.resolve()
export const setCallSpeaker = (id: string): Promise<void> => controls?.speaker(id) ?? Promise.resolve()
/** 通话中换委派参数(如 Effort):之后 ask_tangu 起的 run 按新参数跑。 */
export const updateCallRun = (run: StartCallOptions['run']): void => controls?.run(run)
/** 通话中打的字:模型的话当场停(同插话),文字送进电话,模型用语音回。没接通返回 false。 */
export const sendCallText = (text: string): boolean => controls?.text(text) ?? false
/** 实时操控开 / 关(每通电话缺省关,不落盘);引擎回 live.state 才算数。 */
export const setCallLive = (on: boolean): void => controls?.live(on)
/** 再问一次引擎此刻能不能开(插件 / 桌面助手可能刚开)。 */
export const checkCallLive = (): void => controls?.liveCheck()

/**
 * 另一种通话连接(主模型语音,cascadeCall.ts)接管同一份通话状态:界面、计时、主窗登记、口型都认这一份。
 * 先挂掉正在打的那通,再登记新的收线函数和控制。两步在同一段同步代码里:订阅者会依次收到「没有通话」和新通话两次通知,
 * React 渲染时只读到后者(通话卡据此不会因为换连接被关掉)。
 * 返回的 own 只在这通还是当前通话时才改状态;release 收线(error 给了就留着让界面显示)。
 */
export function claimCall(init: CallState, finish: (error?: string) => void, ctl: CallControls): { own(p: Partial<CallState>): void; release(error?: string): void; current(): boolean } {
  if (state) endCall()
  lastError = null
  state = init
  teardown = finish
  controls = ctl
  emit()
  const current = (): boolean => teardown === finish
  return {
    current,
    own: (p) => { if (current()) patch(p) },
    release: (error) => {
      if (!current()) return
      teardown = null
      controls = null
      lastError = error || null
      state = null
      emit()
    },
  }
}

export async function startCall(o: StartCallOptions): Promise<void> {
  if (state) endCall()
  lastError = null
  state = { sessionId: o.sessionId, phase: 'connecting', muted: !!o.muted, working: null, analyser: null, connectedAt: o.connectedAt ?? null, live: LIVE_OFF, mode: 'realtime' }
  emit()

  let stream: MediaStream | null = null
  let ws: WebSocket | null = null
  const inCtx = new AudioContext({ sampleRate: 16000 }) // Chromium 自己把麦克风重采样到 16k
  const outCtx = new AudioContext({ sampleRate: OUT_RATE })
  const micAnalyser = inCtx.createAnalyser()
  const outAnalyser = outCtx.createAnalyser()
  const input = createInputBrake(outCtx, outAnalyser)
  const localBrake = createLocalBrakeGate()
  const sources = new Set<AudioBufferSourceNode>()
  let playHead = 0
  let ended = false
  let micSrc: MediaStreamAudioSourceNode | null = null
  let proc: ScriptProcessorNode | null = null
  const micConstraints = (id?: string): MediaTrackConstraints => ({
    echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1, ...(id ? { deviceId: id } : {}),
  })
  // 麦克风源接到电平表 + 上传节点;换麦时整个换掉,proc 与 analyser 不动。
  const attachMic = (): void => {
    input.reset()
    micSrc = inCtx.createMediaStreamSource(stream!)
    micSrc.connect(micAnalyser)
    if (proc) micSrc.connect(proc)
  }
  const setSink = (id: string): Promise<void> =>
    // AudioContext.setSinkId:Chromium 110+(Electron 40 有),TS lib 还没收
    ((outCtx as unknown as { setSinkId?: (id: string) => Promise<void> }).setSinkId?.(id) ?? Promise.resolve())
      .catch((e: unknown) => console.warn('[realtime] setSinkId failed:', e))
  // 只动自己这通:挂断 / 新通话之后,旧调用残留的回调(建连、onclose、播放结束)不许碰全局状态(Codex 10-01)。
  const own = (p: Partial<CallState>): void => { if (!ended) patch(p) }
  const ping = (delay = 500): void => { if (o.onActivity) window.setTimeout(o.onActivity, delay) }

  const flush = (): void => {
    localBrake.cancel()
    sources.forEach((s) => { try { s.stop() } catch { /* 已停 */ } })
    sources.clear()
    playHead = 0
  }
  const play = (data: ArrayBuffer): void => {
    const pcm = new Int16Array(data, 0, data.byteLength >> 1)
    if (!pcm.length) return
    const buf = outCtx.createBuffer(1, pcm.length, OUT_RATE)
    const ch = buf.getChannelData(0)
    for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 32768
    const src = outCtx.createBufferSource()
    src.buffer = buf
    src.connect(outAnalyser)
    const at = Math.max(outCtx.currentTime + 0.05, playHead) // 50ms 抖动缓冲;网络帧比实时快,排在队尾
    src.start(at)
    playHead = at + buf.duration
    sources.add(src)
    src.onended = () => {
      sources.delete(src)
      if (!sources.size && state?.phase === 'speaking') own({ phase: 'listening', analyser: micAnalyser })
    }
    if (state?.phase !== 'speaking') own({ phase: 'speaking', analyser: outAnalyser })
  }

  // 把「模型此刻的声音」报给别的窗口:主窗 Desk 上的伴随形象按它做口型(见 callVoice.ts)。
  // 定时器而不是 rAF:卡片被别的窗口盖住时 rAF 会停,放着音的页面定时器不降频。
  const lvl = new Uint8Array(outAnalyser.fftSize)
  let saidPhase = ''
  let saidAt = 0
  const voiceTimer = window.setInterval(() => {
    if (ended || !state) return
    // 按「真在放音」报,不看界面相位:上游重连时相位是 reconnecting,但已生成完的回答照常放完 —— 嘴不能先闭上(Codex 10-04)。
    const speaking = sources.size > 0
    const phase = speaking ? 'speaking' : state.phase
    const now = Date.now()
    if (!speaking && phase === saidPhase && now - saidAt < CALL_VOICE_BEAT_MS) return
    let level = 0
    if (speaking) {
      outAnalyser.getByteTimeDomainData(lvl)
      const from = lvl.length >> 1 // 后半窗 ≈ 最近 43ms,与上报节拍相当;整窗(85ms)会把音节抹平
      let sum = 0
      for (let i = from; i < lvl.length; i++) { const v = (lvl[i] - 128) / 128; sum += v * v }
      level = Math.min(1, Math.sqrt(sum / (lvl.length - from)) * 4)
    }
    saidPhase = phase
    saidAt = now
    postCallVoice({ sessionId: o.sessionId, phase, level })
  }, CALL_VOICE_TICK_MS)
  // 关窗即挂断:渲染进程直接没了,finish 不一定跑得到 —— 走之前撤掉,主窗的形象当场收声(没撤也有心跳超时兜底)。
  const voiceBye = (): void => postCallVoice(null)
  window.addEventListener('pagehide', voiceBye)
  // 手机:离开前台(切到别的 App / 锁屏)时,系统会把后台应用的麦克风静音,电话却还按时长计费。宿主起好了保活(callKeep,
  // 安卓 microphone 前台服务)就接着打;没起成 / 没有宿主就挂断。通话期间请系统别熄屏。
  // ponytail: 熄屏靠 Screen Wake Lock,系统 WebView 不支持时照旧会熄(有保活时熄屏也不断)。
  const phone = !!window.tangu?.mobile
  let kept = false
  const onHidden = (): void => { if (document.hidden && !kept) finish(CALL_ENDED_BACKGROUND) }
  let wake: WakeLockSentinel | null = null
  if (phone) {
    document.addEventListener('visibilitychange', onHidden)
    void navigator.wakeLock?.request('screen').then((w) => { if (ended) void w.release().catch(() => {}); else wake = w }).catch(() => { /* 不支持 / 被拒:照旧 */ })
  }

  const finish = (error?: string): void => {
    if (ended) return
    ended = true
    const current = teardown === finish
    if (current) teardown = null
    window.clearInterval(voiceTimer)
    localBrake.cancel()
    window.removeEventListener('pagehide', voiceBye)
    document.removeEventListener('visibilitychange', onHidden)
    void wake?.release().catch(() => {})
    if (kept) { kept = false; callKeep?.stop() }
    if (current) voiceBye() // 被新通话顶掉的旧通话不许撤:那个 key 已经归新通话
    flush()
    try { ws?.close() } catch { /* ignore */ }
    stream?.getTracks().forEach((t) => t.stop())
    void inCtx.close().catch(() => {})
    void outCtx.close().catch(() => {})
    if (current) { controls = null; lastError = error || null; state = null; emit() }
    ping(300)
  }
  teardown = finish
  controls = {
    mic: async (id) => {
      const next = await navigator.mediaDevices.getUserMedia({ audio: micConstraints(id) })
      if (ended) { next.getTracks().forEach((t) => t.stop()); return }
      micSrc?.disconnect()
      stream?.getTracks().forEach((t) => t.stop())
      stream = next
      if (micSrc) attachMic() // 还没 ready 就只换流,ready 时再接
    },
    speaker: setSink,
    run: (run) => {
      o.run = run // 还没发 start 的话,start 直接带新值
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'run', run }))
    },
    text: (text) => {
      if (ended || !state?.connectedAt || state.phase === 'reconnecting' || ws?.readyState !== WebSocket.OPEN) return false // 重连中引擎收不下,让主窗改发 Tangu
      flush()
      own({ phase: 'thinking', analyser: micAnalyser })
      ws.send(JSON.stringify({ type: 'text', text }))
      ping() // 引擎落库那行,叫主窗拉
      return true
    },
    live: (on) => { if (!ended && ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'live', on })) },
    liveCheck: () => { if (!ended && ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'live.check' })) },
  }

  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: micConstraints(o.micId) })
    if (ended) { stream.getTracks().forEach((t) => t.stop()); return }
    // 拿到麦克风、人还在前台(刚点的通话):起保活。起成之前就切走了照旧挂断;起成时已挂断而且没有更新的通话要过保活,就地撤掉。
    if (phone && callKeep && !document.hidden) {
      const keep = callKeep
      const seq = ++keepSeq
      void keep.start().then((ok) => { if (!ok) return; if (!ended) kept = true; else if (seq === keepSeq) keep.stop() }, () => {})
    }
    if (o.speakerId) await setSink(o.speakerId)
    const to = await realtimeSocket(o.target)
    if (ended) return // 等鉴权头期间被挂断 / 被新通话顶掉
    ws = to.protocols ? new WebSocket(to.url, to.protocols) : new WebSocket(to.url)
    ws.binaryType = 'arraybuffer'
  } catch (e: any) {
    finish(e?.message || String(e))
    return
  }

  const sock = ws
  // app_id 与输入框发出的 run 同源、显式带:云网关的缺省应用不是 tangu(本机引擎本来就是,带上不变);通话中换参数时引擎沿用这一个。
  sock.onopen = () => sock.send(JSON.stringify({ type: 'start', session_id: o.sessionId, model: o.model, voice: o.voice || undefined, title: o.title, run: { ...o.run, app_id: AGENT_APP_ID }, ...(o.locale ? { locale: o.locale } : {}) }))
  sock.onclose = (ev) => finish(ev.reason || (ev.code === 1000 ? undefined : `connection closed (${ev.code})`))
  sock.onmessage = (ev) => {
    if (ended) return
    if (ev.data instanceof ArrayBuffer) { play(ev.data); return }
    let m: any
    try { m = JSON.parse(String(ev.data)) } catch { return }
    switch (m.type) {
      case 'ready': {
        // 引擎换了一条上游重连好了:麦克风那一套原样接着用(再建一个上传节点 = 每帧发两遍),计时不清零。
        if (proc) { own(sources.size ? { phase: 'speaking', analyser: outAnalyser } : { phase: 'listening', analyser: micAnalyser }); break }
        // ponytail: ScriptProcessorNode 已废弃但 Electron 仍支持;换 AudioWorklet 要单独的 worklet 模块文件。
        proc = inCtx.createScriptProcessor(1024, 1, 1)
        proc.connect(inCtx.destination) // 不接到 destination 就不回调;输出缓冲不写 = 静音
        proc.onaudioprocess = (e) => {
          if (ended || !state || sock.readyState !== WebSocket.OPEN) return
          if (state.muted) { localBrake.cancel(); input.reset(); return }
          const f = e.inputBuffer.getChannelData(0)
          const { pcm, onset } = input.read(f, sources.size > 0, BARGE_IN_RMS)
          if (onset && state.live.on) localBrake.arm(() => {
            if (!ended && state?.live.on && sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify({ type: 'live.interrupt' }))
          })
          sock.send(pcm.buffer)
        }
        attachMic()
        own({ phase: 'listening', analyser: micAnalyser, connectedAt: state?.connectedAt ?? Date.now() })
        break
      }
      case 'input_audio_buffer.committed':
        input.reset()
        break
      case 'input_audio_buffer.speech_started':
        // Provider VAD is the stronger corroboration. Cancel the renderer's
        // delayed acoustic hint so this utterance interrupts exactly once.
        localBrake.cancel()
        flush() // 打断:模型的话立刻停,不等服务端
        own({ phase: 'hearing', analyser: micAnalyser })
        break
      case 'input_audio_buffer.speech_stopped':
        own({ phase: 'thinking' })
        break
      case 'conversation.item.input_audio_transcription.completed':
      case 'response.audio_transcript.done':
        ping()
        break
      case 'response.done':
        if (!sources.size && state?.phase === 'thinking' && m.response?.status !== 'completed') own({ phase: 'listening', analyser: micAnalyser })
        break
      case 'transcript.corrected':
        if (typeof m.message_id === 'string' && typeof m.text === 'string') o.onTranscriptFix?.(m.message_id, m.text)
        break
      case 'tangu.run':
        own({ working: m.status === 'started' ? String(m.task || '') : null })
        ping(m.status === 'started' ? 300 : 800)
        break
      case 'live.state': {
        const a = m.availability
        const live = state?.live ?? LIVE_OFF
        own({ live: { ...live, availability: a === 'ready' || a === 'companion-off' || a === 'unavailable' ? a : null, on: m.on === true, ...(m.on === true ? {} : { acting: false }) } })
        break
      }
      case 'tangu.live': {
        const live = state?.live ?? LIVE_OFF
        if (m.state === 'acting') own({ live: { ...live, acting: true, justDone: false } })
        else if (m.state === 'done') own({ live: { ...live, acting: false, justDone: true } })
        else if (m.state === 'failed' || m.state === 'stopped' || m.state === 'unconfirmed') own({ live: { ...live, acting: false, justDone: false } })
        break
      }
      case 'error':
        console.warn('[realtime] upstream error:', m.error?.message || m.error)
        break
      case 'reconnecting': // 上游服务端出错断开,引擎正换一条。断在没答完的那句上(会重答)才掐掉半句;已生成完的回答照常放完
        if (m.replay) flush()
        own({ phase: 'reconnecting' })
        break
      case 'end':
        finish(m.reason && m.reason !== 'client closed' && m.reason !== CALL_HUNG_UP_ON_BAR ? String(m.reason) : undefined)
        break
    }
  }
}
