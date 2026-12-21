/**
 * 语音通话的「主模型语音」模式:听写 → 输入框药丸上的主模型(正常 agent 循环)→ 回复边生成边按句朗读。和 realtimeCall.ts 的实时语音并列,
 * 同一张通话卡、同一份通话状态(claimCall),界面按 state.mode 区分。
 *
 * 全在通话小窗(Mini)这个渲染进程里串:
 * - 听写:window.tangu.openVoiceInput(主进程 asr:streamStart,百炼直连已开 server_vad;本机 SenseVoice 同一套事件但没有 speech_started)。
 *   一条连接连续出多段,每段定稿(…transcription.completed)交给 TurnRouter。
 * - TurnRouter:整句停止词 → abort 这一轮(不排队);有在跑的 run → steer + expedite(409 = 正在收尾,等它结束再发);
 *   否则 POST /agent/runs,带 ephemeral_hint(voiceCascadeHint.ts)。不传 user_message_id:用户这句由引擎照常插入。
 * - 主窗:每轮出了第一个事件(这时引擎已插好用户那行)就发 activity,主窗 pollSession 接上这一轮的流;插话的用户行由主窗的
 *   turn_boundary 处理插进对话。通话中在主窗打字照常发出(登记的通话模式是 chat,主窗不把字送进电话),主窗拿到 run id 就发
 *   run-started 叫这边接上并念;另有 listActiveRuns 轮询兜底。
 * - 朗读:token → speechChunker → /agent/tts 逐句合成(放一句时合成下一句)→ 本文件自己的 WebAudio 输出(不用 ttsService 的
 *   单例 <audio>:麦克风回声消除认 WebAudio 外放,口型 / 光环也读这里的电平)。进度句、审批句、「好，停了」接通时预合成。
 * - 打断:speech_started → 音量压到三成;听写出了 ≥ 2 个字 → 停当前这句(队里的留着);定稿只有语气词 → 恢复,从下一句接着念;
 *   定稿是真话 → 清掉队列,run 不停。插进去的话在引擎读到它(turn_boundary 里带着它的 id)之前,这一轮的 token 是旧话,不念。
 * - 挂断 / 关窗:停放音、关听写、退订;撤销未完成的启动并制动本机会话的电脑输入，已有任务的结果仍留在主窗。
 */
import { createInputBrake } from './inputBrake'
import type { EngineTarget } from './engine/target'
import type { AgentConfig, AgentRunEvent } from '../types'
import type { OpenVoiceInput, VoiceInputConnection } from '../../../shared/voiceInputStream'
import { VOICE_INPUT_RATE } from '../../../shared/voiceInputStream'
import { abortRunAndWait, expediteSteer, listActiveRuns, interruptComputerInput, startVoiceRun, steerRun, subscribeRunEvents } from './agentRunService'
import { synthesizeTts } from './backendService'
import { BARGE_IN_RMS, claimCall, getCall as currentState, onCallEvent, type CallState } from './realtimeCall'
import { CALL_VOICE_BEAT_MS, CALL_VOICE_TICK_MS, postCallVoice } from './callVoice'
import { createSpeechChunker, type SpeechChunker } from './speechChunker'
import { createProgressGate, voiceProgressKey, VOICE_PROGRESS_KEYS, type VoiceProgressKey } from './voiceProgress'
import { interruptChars, isFillerUtterance, isStopUtterance } from './voiceStopWords'
import { CASCADE_VOICE_HINT } from './voiceCascadeHint'
import { registerMessages, translate } from '../i18n'

registerMessages({
  'livecall.progress.openApp': { zh: '正在打开应用…', en: 'Opening the app…' },
  'livecall.progress.lookScreen': { zh: '正在看屏幕…', en: 'Looking at the screen…' },
  'livecall.progress.waitScreen': { zh: '等画面加载…', en: 'Waiting for the screen…' },
  'livecall.progress.openPage': { zh: '正在打开网页…', en: 'Opening a web page…' },
  'livecall.progress.readPage': { zh: '正在读取网页…', en: 'Reading the page…' },
  'livecall.progress.click': { zh: '正在点击…', en: 'Clicking…' },
  'livecall.progress.type': { zh: '正在输入…', en: 'Typing…' },
  'livecall.progress.key': { zh: '正在按键…', en: 'Pressing keys…' },
  'livecall.progress.scroll': { zh: '正在滚动…', en: 'Scrolling…' },
  'livecall.progress.drag': { zh: '正在拖动…', en: 'Dragging…' },
  'livecall.progress.search': { zh: '正在查资料…', en: 'Looking it up…' },
  'livecall.progress.readFile': { zh: '正在读文件…', en: 'Reading files…' },
  'livecall.progress.writeFile': { zh: '正在改文件…', en: 'Editing files…' },
  'livecall.progress.command': { zh: '正在跑命令…', en: 'Running a command…' },
  'livecall.progress.delegate': { zh: '正在分头去做…', en: 'Splitting up the work…' },
  'livecall.progress.working': { zh: '正在处理…', en: 'Working…' },
  'livecall.approvalSpoken': { zh: '有一步要你在屏幕上确认。', en: 'One step needs your OK on screen.' },
  'livecall.stoppedSpoken': { zh: '好，停了。', en: 'OK, stopped.' },
  'livecall.dictationLost': { zh: '听写连接断了', en: 'dictation disconnected' },
  'livecall.stopUnconfirmed': { zh: '我发了停，还没确认停下，看一下屏幕。', en: 'I asked it to stop but could not confirm it. Check the screen.' },
  'livecall.sendFailed': { zh: '没发出去：{text}', en: 'Not sent: {text}' },
  'livecall.sendFailedPlain': { zh: '有一句没发出去', en: 'A message was not sent' },
  'livecall.notHeard': { zh: '没听清，再说一遍', en: 'Didn\'t catch that, please say it again' },
  'livecall.chatNeedsSetup': { zh: '先在设置里配好听写和朗读', en: 'Set up dictation and read-aloud in Settings first' },
})

// ── 插话路由(纯逻辑,单测见 cascadeCall.test.ts) ─────────────────────────────

export interface TurnPort {
  /** 这个会话此刻在跑的 run(running / queued);读失败抛错。 */
  activeRun(): Promise<string | null>
  start(text: string, signal: AbortSignal): Promise<string>
  /** 收下了 → 引擎给的这条用户消息 id(老引擎不给时是 '');null = 这一轮已经在收尾,收不下插话。 */
  steer(runId: string, text: string, signal: AbortSignal): Promise<string | null>
  expedite(runId: string): Promise<void>
  /** true = 引擎确认这一轮停下了。 */
  abort(runId: string): Promise<boolean>
}

export type TurnOutcome =
  | { kind: 'ignored' }
  | { kind: 'stopped'; runId: string | null; confirmed: boolean }
  | { kind: 'steered'; runId: string; messageId: string }
  | { kind: 'started'; runId: string }
  /** steer 被拒:等 runId 收尾后再发(调用方在那一轮结束时调 TurnRouter.runEnded)。 */
  | { kind: 'deferred'; runId: string }

export interface TurnRouter {
  /** 撤销在途请求，清空旧指令及等待补发的话。已接收的任务另行制动。 */
  interrupt(): void
  /** 一段听写定稿。串行处理:上一段还没路由完,这一段排在它后面(不并发起两轮)。整句停止词不排队,当场停。 */
  final(text: string): Promise<TurnOutcome>
  /** 某一轮确实结束了:之前因为它在收尾而没插进去的话,现在照常路由(那时又有别的在跑就插进那一轮)。
   *  发送失败时抛错,话留在等待里,下次这一轮结束(或再调一次)还会发。 */
  runEnded(runId: string): Promise<TurnOutcome | null>
}

export function createTurnRouter(port: TurnPort): TurnRouter {
  let chain: Promise<unknown> = Promise.resolve()
  const deferred = new Map<string, string[]>() // 在收尾的 runId → 等它结束再发的话(按先后)
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = chain.then(fn, fn)
    chain = next.catch(() => {})
    return next
  }
  let turn = new AbortController()
  const starting = new Set<AbortSignal>()
  const ignored = { kind: 'ignored' } as const
  const interrupt = () => {
    turn.abort()
    turn = new AbortController()
    deferred.clear()
  }
  const route = async (text: string, signal: AbortSignal): Promise<TurnOutcome> => {
    if (signal.aborted) return ignored
    try {
      const active = await port.activeRun()
      if (signal.aborted) return ignored
      if (active) {
        const queued = deferred.get(active)
        if (queued) { queued.push(text); return { kind: 'deferred', runId: active } }
        const id = await port.steer(active, text, signal)
        if (signal.aborted) return ignored
        if (id !== null) {
          await port.expedite(active).catch(() => {})
          return signal.aborted ? ignored : { kind: 'steered', runId: active, messageId: id }
        }
        deferred.set(active, [text])
        return { kind: 'deferred', runId: active }
      }
      starting.add(signal)
      try {
        const runId = await port.start(text, signal)
        if (!signal.aborted) return { kind: 'started', runId }
        await port.abort(runId)
        return ignored
      } finally { starting.delete(signal) }
    } catch (error) {
      if (signal.aborted) return ignored
      throw error
    }
  }
  return {
    interrupt,
    final: (raw) => {
      const text = raw.trim()
      if (!text || isFillerUtterance(text)) return Promise.resolve(ignored)
      if (isStopUtterance(text)) {
        interrupt()
        const pending = starting.size > 0
        const stop = (async (): Promise<TurnOutcome> => {
          const active = await port.activeRun()
          const aborted = active ? await port.abort(active) : true
          return { kind: 'stopped', runId: active, confirmed: !pending && aborted }
        })()
        // New speech cannot overtake the active-run lookup for this stop.
        chain = stop.catch(() => {})
        return stop
      }
      const { signal } = turn
      return serial(() => route(text, signal))
    },
    runEnded: (runId) => {
      const { signal } = turn
      return serial(async () => {
        const queued = deferred.get(runId)
        if (signal.aborted || !queued) return null
        deferred.delete(runId)
        try { return await route(queued.join('\n'), signal) }
        catch (e) {
          if (!signal.aborted) deferred.set(runId, queued)
          throw e
        }
      })
    },
  }
}

// ── 通话本体 ─────────────────────────────────────────────────────────────────

export interface CascadeCallOptions {
  target: EngineTarget
  sessionId: string
  run: { model_id: string; agent_config: object }
  micId?: string
  speakerId?: string
  /** 朗读:设置 → 语音朗读 的模型 / 音色 / 语速(effectiveTtsConfig 之后的)。 */
  tts: { model: string; voice?: string; speed?: number }
  /** 听写用的模型;不给 = 主进程按「设置 → 听写」选。 */
  asrModelId?: string
  locale?: 'zh' | 'en'
  onActivity?: () => void
  /** 通话中从实时语音换过来:计时接着算。 */
  connectedAt?: number | null
  /** 通话中换模式:静音状态跟着走,不因为换连接就把麦克风打开。 */
  muted?: boolean
  /** 测试 / 台架注入;缺省 window.tangu.openVoiceInput。 */
  openVoiceInput?: OpenVoiceInput
}

/** 朗读时用户开口:先压到这个音量,听写出了 ≥ 2 个字才停。 */
export const DUCK_GAIN = 0.3
/** 没在等哪一轮时,隔多久问一次引擎这个会话有没有新起的 run(主窗打字起的那一轮也要念)。 */
const DISCOVER_MS = 1500
/** 听写连接断了重连的次数上限(每通;连上并出过字就清零)。 */
const ASR_RETRIES = 3
/** 听写连上后多久还没就绪算失败;开口出了字之后多久还没定稿就不再压着朗读。 */
const ASR_READY_MS = 8000
const UTTERANCE_MS = 8000

interface Clip { text: string; buffer?: Promise<AudioBuffer | null> }

export async function startCascadeCall(o: CascadeCallOptions): Promise<void> {
  const t = (key: string): string => translate(key)
  let ended = false
  const finish = (error?: string): void => {
    if (ended) return
    ended = true
    router.interrupt()
    if (o.target.via === 'local') brakeSession()
    window.clearInterval(tickTimer)
    window.clearInterval(voiceTimer)
    window.clearInterval(discoverTimer)
    window.clearTimeout(unduck)
    window.clearTimeout(utteranceTimer)
    offRunEvents()
    window.removeEventListener('pagehide', voiceBye)
    subs.forEach((ac) => ac.abort())
    subs.clear()
    synthAbort.abort()
    stopPlayback(true)
    asr?.close()
    asr = null
    capture?.disconnect()
    stream?.getTracks().forEach((tr) => tr.stop())
    void inCtx.close().catch(() => {})
    void outCtx.close().catch(() => {})
    if (handle.current()) voiceBye()
    handle.release(error)
    ping(300)
  }
  const init: CallState = {
    sessionId: o.sessionId, phase: 'connecting', muted: !!o.muted, working: null, analyser: null,
    connectedAt: o.connectedAt ?? null, live: { availability: null, on: false, acting: false, justDone: false },
    mode: 'chat', line: null, acting: false, waiting: false,
  }
  let run = o.run
  // 音频上下文先建:建不起来就只登记一通报错的电话,不留半截状态
  let inCtx: AudioContext
  let outCtx: AudioContext
  try {
    inCtx = new AudioContext({ sampleRate: VOICE_INPUT_RATE })
    outCtx = new AudioContext()
  } catch (e: any) {
    claimCall(init, () => {}, { mic: async () => {}, speaker: async () => {}, run: () => {}, text: () => false, live: () => {}, liveCheck: () => {} }).release(e?.message || String(e))
    return
  }
  const handle = claimCall(init, finish, {
    mic: async (id) => {
      const next = await navigator.mediaDevices.getUserMedia({ audio: micConstraints(id) })
      if (ended) { next.getTracks().forEach((tr) => tr.stop()); return }
      micSrc?.disconnect()
      stream?.getTracks().forEach((tr) => tr.stop())
      stream = next
      attachMic()
    },
    speaker: (id) => setSink(id),
    run: (next) => { run = next },
    text: () => false, // 这个模式下主窗打的字照常发出,不进电话
    live: () => {},
    liveCheck: () => {},
  })
  const own = handle.own
  const ping = (delay = 500): void => { if (o.onActivity) window.setTimeout(o.onActivity, delay) }

  // ── 音频 ──
  const micAnalyser = inCtx.createAnalyser()
  const outGain = outCtx.createGain()
  const outAnalyser = outCtx.createAnalyser()
  outGain.connect(outAnalyser)
  const input = createInputBrake(outCtx, outAnalyser)
  let stream: MediaStream | null = null
  let micSrc: MediaStreamAudioSourceNode | null = null
  let capture: ScriptProcessorNode | null = null
  const micConstraints = (id?: string): MediaTrackConstraints => ({
    echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1, ...(id ? { deviceId: id } : {}),
  })
  const attachMic = (): void => {
    if (!stream) return
    input.reset()
    micSrc = inCtx.createMediaStreamSource(stream)
    micSrc.connect(micAnalyser)
    if (capture) micSrc.connect(capture)
  }
  const setSink = (id: string): Promise<void> =>
    ((outCtx as unknown as { setSinkId?: (id: string) => Promise<void> }).setSinkId?.(id) ?? Promise.resolve())
      .catch((e: unknown) => console.warn('[cascade] setSinkId failed:', e))

  // ── 放音队列 ──
  const synthAbort = new AbortController()
  const queue: Clip[] = [] // 待念(第一项可能正在合成)
  let playing: { clip: Clip; src: AudioBufferSourceNode } | null = null
  let paused = false // 被开口打断:停在这里,定稿出来再定是接着念还是清掉
  let generation = 0
  let lastSpokeAt = 0
  const synth = (text: string): Promise<AudioBuffer | null> =>
    synthesizeTts(o.target, { text, model: o.tts.model, ...(o.tts.voice ? { voice: o.tts.voice } : {}), ...(o.tts.speed && o.tts.speed !== 1 ? { speed: o.tts.speed } : {}) }, synthAbort.signal)
      .then((blob) => blob.arrayBuffer())
      .then((buf) => outCtx.decodeAudioData(buf))
      .catch((e) => { if (!ended && e?.name !== 'AbortError') console.warn('[cascade] tts failed:', e); return null })
  /** 合成按需起:只给队首两句起合成(放一句时合成下一句),被打断清掉的后几句不花钱。 */
  const ensure = (clip: Clip | undefined): void => { if (clip && !clip.buffer) clip.buffer = synth(clip.text) }
  const enqueue = (text: string): void => {
    if (ended) return
    queue.push({ text })
    pump()
  }
  const pump = (): void => {
    ensure(queue[0]); ensure(queue[1])
    if (ended || playing || paused || !queue.length) return
    const clip = queue[0]
    const gen = generation
    void clip.buffer!.then((buffer) => {
      if (ended || gen !== generation || playing || paused || queue[0] !== clip) return
      queue.shift()
      if (!buffer) { // 这句合成失败:跳过;队里没别的了就回到空闲
        if (!queue.length) settleIdle()
        pump()
        return
      }
      const src = outCtx.createBufferSource()
      src.buffer = buffer
      src.connect(outGain)
      if (userSpeaking) outGain.gain.value = DUCK_GAIN // 用户正说着话时冒出来的新句子也压着
      playing = { clip, src }
      src.onended = () => {
        if (playing?.src !== src) return
        playing = null
        lastSpokeAt = Date.now()
        if (!queue.length) settleIdle()
        pump()
      }
      src.start()
      lastSpokeAt = Date.now()
      ensure(queue[0]); ensure(queue[1])
      own({ phase: 'speaking', analyser: outAnalyser, line: clip.text })
    })
  }
  /** 没在放、队里也空了:界面回到在想(这一轮还在跑)或在听,正在念的那句清掉。 */
  function settleIdle(): void {
    if (playing || queue.length) return
    own({ phase: watched ? 'thinking' : 'listening', analyser: micAnalyser, line: null })
  }
  /** 停放音。clear = 连待念的一起清掉;否则只停当前这句(被打断的那句不重念),队里的留着等定稿。 */
  function stopPlayback(clear: boolean): void {
    generation++
    if (playing) { const p = playing; playing = null; try { p.src.onended = null; p.src.stop() } catch { /* 已停 */ } }
    if (clear) queue.length = 0
    outGain.gain.value = 1
  }

  // 预合成:进度句十来句、审批句、「好，停了」(接通就合,用时零等待)
  const cached = new Map<string, Clip>()
  const cachedClip = (key: string): Clip => {
    let c = cached.get(key)
    if (!c) {
      const made: Clip = { text: t(key) }
      ensure(made)
      void made.buffer!.then((b) => { if (!b && cached.get(key) === made) cached.delete(key) }) // 合成失败的不缓存,下次重合
      cached.set(key, made)
      c = made
    }
    return c
  }
  const speakCached = (key: string): void => {
    if (ended) return
    const c = cachedClip(key)
    queue.push({ text: c.text, buffer: c.buffer }) // 同一句可以念多次:队里放一份引用,不动缓存那份
    pump()
  }

  // ── 口型 / 电平上报(同 realtimeCall)──
  const lvl = new Uint8Array(outAnalyser.fftSize)
  let saidPhase = ''
  let saidAt = 0
  const voiceTimer = window.setInterval(() => {
    const s = getState()
    if (ended || !s) return
    const speaking = !!playing
    const phase = speaking ? 'speaking' : s.phase
    const now = Date.now()
    if (!speaking && phase === saidPhase && now - saidAt < CALL_VOICE_BEAT_MS) return
    let level = 0
    if (speaking) {
      outAnalyser.getByteTimeDomainData(lvl)
      const from = lvl.length >> 1
      let sum = 0
      for (let i = from; i < lvl.length; i++) { const v = (lvl[i] - 128) / 128; sum += v * v }
      level = Math.min(1, Math.sqrt(sum / (lvl.length - from)) * 4)
    }
    saidPhase = phase
    saidAt = now
    postCallVoice({ sessionId: o.sessionId, phase, level })
  }, CALL_VOICE_TICK_MS)
  const voiceBye = (): void => postCallVoice(null)
  window.addEventListener('pagehide', voiceBye)

  // ── run 订阅 ──
  interface Watched {
    runId: string
    chunker: SpeechChunker
    /** 用户刚说了一句真话、还没路由完:这段时间的 token 先不念。 */
    interrupting: boolean
    /** 插进来还没被引擎读到的话(引擎给的消息 id;'' = 老引擎没给 id,下一个 turn_boundary 就算读到)。 */
    steers: Set<string>
    /** 这一轮剩下的都是旧话(喊停了 / 插话没插进去、要另起一轮)。 */
    dead: boolean
    tools: Map<string, { key: VoiceProgressKey; at: number }>
    approvals: Set<string>
    announced: boolean
    gate: ReturnType<typeof createProgressGate>
  }
  const muted_ = (w: Watched): boolean => w.interrupting || w.dead || w.steers.size > 0
  const subs = new Map<string, AbortController>()
  const seen = new Set<string>() // 念过 / 在念的 run(发现时跳过);接通前就在跑的也记进来,不从头念
  let watched: Watched | null = null

  const takeSentences = (w: Watched, list: string[]): void => {
    if (muted_(w) || watched !== w) return
    for (const s of list) enqueue(s)
  }
  const watch = (runId: string): void => {
    if (ended || subs.has(runId)) return
    seen.add(runId)
    const w: Watched = { runId, chunker: createSpeechChunker(), interrupting: false, steers: new Set(), dead: false, tools: new Map(), approvals: new Set(), announced: false, gate: createProgressGate() }
    watched = w
    const ac = new AbortController()
    subs.set(runId, ac)
    own({ phase: playing ? 'speaking' : 'thinking', acting: false, waiting: false })
    let terminal = false
    const onEvent = (ev: AgentRunEvent): void => {
      if (ended || ac.signal.aborted) return
      const p = ev.payload || {}
      if (!w.announced) { w.announced = true; ping(0) } // 引擎已插好用户那行:叫主窗接上这一轮的流
      switch (ev.type) {
        case 'token':
          if (typeof p.delta === 'string') takeSentences(w, w.chunker.push(p.delta, Date.now()))
          break
        case 'tool_call':
          if (p.id) w.tools.set(String(p.id), { key: voiceProgressKey(String(p.name || ''), p.arguments), at: Date.now() })
          if (watched === w) own({ acting: true })
          break
        case 'tool_result':
          if (p.id) w.tools.delete(String(p.id))
          if (watched === w && !w.tools.size) own({ acting: false })
          break
        case 'approval_request': {
          const id = String(p.approvalId || p.id || p.approval_id || '')
          if (id && !w.approvals.has(id)) {
            w.approvals.add(id)
            if (watched === w) { own({ waiting: true }); if (!muted_(w)) speakCached('livecall.approvalSpoken') }
          }
          break
        }
        case 'approval_result': {
          const id = String(p.approvalId || p.id || p.approval_id || '')
          if (id) w.approvals.delete(id); else w.approvals.clear()
          if (watched === w) own({ waiting: w.approvals.size > 0 })
          break
        }
        case 'turn_boundary': {
          // 引擎读到了插话:那一段的尾巴照常交出(没插话时)或丢掉(插话后的旧话);只认自己插的那几句,别的边界不解禁
          if (!muted_(w)) takeSentences(w, w.chunker.flush())
          w.chunker = createSpeechChunker()
          const users: Array<{ id?: string }> = Array.isArray(p.userMessages) ? p.userMessages : []
          for (const u of users) { if (u.id && w.steers.has(u.id)) w.steers.delete(u.id); else if (w.steers.has('')) w.steers.delete('') }
          w.tools.clear()
          if (watched === w) own({ acting: false })
          break
        }
        case 'error':
          terminal = true
          // 停下的一轮(主窗按了停 / 喊停)引擎报成 error{aborted}:剩下的不念
          ended_(w, p.aborted ? 'aborted' : 'error')
          break
        case 'done': case 'aborted': case 'interrupted':
          terminal = true
          ended_(w, ev.type)
          break
      }
    }
    void subscribeRunEvents(o.target, runId, onEvent, ac.signal).catch((e) => {
      if (!ac.signal.aborted) console.warn('[cascade] run events failed:', e)
    }).finally(() => {
      if (terminal || ended || ac.signal.aborted) return
      // 断流不等于这一轮结束:问一下引擎。还在跑就放开,让发现那条线重新接上;确实没了才算结束
      subs.delete(runId)
      if (watched === w) watched = null
      void listActiveRuns(o.target, o.sessionId).then((list) => {
        if (list.some((r) => r.id === runId && (r.status === 'running' || r.status === 'queued'))) seen.delete(runId)
        else ended_(w, 'done', true)
      }).catch(() => seen.delete(runId))
    })
  }
  const ended_ = (w: Watched, how: string, unsubscribed = false): void => {
    const ac = subs.get(w.runId)
    if (!ac && !unsubscribed) return
    subs.delete(w.runId)
    ac?.abort()
    if (how === 'aborted') {
      // 别处停掉的:这一轮还排着的话不念(喊停时已经清过、并排上了「好，停了」,别把它也清掉)
      if (watched === w && !muted_(w)) stopPlayback(true)
    } else takeSentences(w, w.chunker.flush())
    if (watched === w) {
      watched = null
      own({ acting: false, waiting: false })
      settleIdle()
    }
    ping(300)
    void router.runEnded(w.runId).then((out) => { if (out?.kind === 'started') watch(out.runId) }).catch((e) => sendFailed(e))
  }

  // ── 定稿 → 路由 ──
  const router = createTurnRouter({
    activeRun: async () => {
      if (watched) return watched.runId
      const list = await listActiveRuns(o.target, o.sessionId)
      return list.find((r) => r.status === 'running' || r.status === 'queued')?.id ?? null
    },
    start: async (text, signal) => {
      if (ended) throw new Error('call ended') // 挂断之后排着的话不再发
      const r = await startVoiceRun(o.target, { sessionId: o.sessionId, message: text, modelId: run.model_id || undefined, agentConfig: run.agent_config as AgentConfig, ephemeralHint: CASCADE_VOICE_HINT }, signal)
      if (!signal.aborted) watch(r.runId)
      return r.runId
    },
    steer: async (runId, text, signal) => {
      let voiceBrake: string | undefined
      if (o.target.via === 'local') {
        const pending = brake?.runId === runId ? brake.receipt : interruptComputerInput(o.target, runId)
        brake = undefined
        const receipt = await pending
        signal.throwIfAborted()
        if (receipt === null) return null
        if (!receipt) throw new Error('Input interruption was not confirmed')
        voiceBrake = receipt
      }
      if (ended) throw new Error('call ended')
      const r = await steerRun(o.target, runId, { message: text, voiceBrake })
      return r.ok ? r.userMessageId || '' : null
    },
    expedite: async (runId) => { await expediteSteer(o.target, runId) },
    abort: async (runId) => (await abortRunAndWait(o.target, runId, o.sessionId).catch(() => null)) === 'aborted',
  })

  /** 没交出去的话:正在念的那一行写明,不悄悄丢掉。 */
  const sendFailed = (e: unknown, text?: string): void => {
    console.warn('[cascade] send failed:', e)
    if (ended) return
    own({ phase: watched ? 'thinking' : 'listening', line: text ? translate('livecall.sendFailed', { text }) : t('livecall.sendFailedPlain') })
  }
  let braking = false
  // The recognizer can report the beginning of a word before its first
  // voiced vowel. Only coalesce the next onset on that same audio stream.
  let asrLead = 0
  let brake: { runId: string; receipt: Promise<string | null | undefined> } | undefined
  // A run that predates the call is deliberately not read aloud. It still
  // owns computer input until the engine acknowledges the interruption.
  const preexisting = new Set<string>()
  const brakeSession = (): void => {
    const ids = new Set([...preexisting, ...subs.keys()])
    if (watched) ids.add(watched.runId)
    for (const id of ids) {
      const receipt = interruptComputerInput(o.target, id).catch(() => {
        if (!ended) own({ line: t('livecall.stopUnconfirmed') })
        return undefined
      })
      if (watched?.runId === id || !watched) brake = { runId: id, receipt }
    }
  }
  const freeze = (newSpeech = false): void => {
    if ((braking && !newSpeech) || ended || o.target.via !== 'local') return
    braking = true
    router.interrupt()
    brakeSession()
  }
  const onFinal = (text: string): void => {
    input.reset()
    braking = false
    asrLead = 0
    heardChars = 0
    userSpeaking = false
    window.clearTimeout(utteranceTimer)
    const real = !!text.trim() && !isFillerUtterance(text)
    if (!real) {
      // 只是「嗯 / 啊」或咳嗽:恢复音量,从下一句接着念
      outGain.gain.value = 1
      if (paused) { paused = false; pump() }
      settleIdle()
      return
    }
    paused = false
    stopPlayback(true)
    const w = watched
    if (w) w.interrupting = true // 引擎读到这句之前的 token 是旧话
    own({ phase: 'thinking', analyser: micAnalyser, line: null })
    void router.final(text).then((out) => {
      if (w) {
        w.interrupting = false
        if (out.kind === 'steered' && out.runId === w.runId) w.steers.add(out.messageId) // 等引擎读到它(turn_boundary)再念
        else if (out.kind === 'stopped' || out.kind === 'deferred') w.dead = true // 这一轮剩下的都是旧话
      }
      if (out.kind === 'stopped') speakCached(out.confirmed ? 'livecall.stoppedSpoken' : 'livecall.stopUnconfirmed')
      settleIdle()
    }).catch((e) => {
      if (w) w.interrupting = false // 没交出去:这一轮后面的话照常念
      sendFailed(e, text)
    })
  }
  let heardChars = 0
  let userSpeaking = false
  let unduck = 0
  let utteranceTimer = 0
  const onSpeechStarted = (): void => {
    freeze(true)
    userSpeaking = true
    if (playing || queue.length) {
      outGain.gain.value = DUCK_GAIN
      // 开了口却一直没出字也没定稿(咳嗽、关门声):别一直压着
      window.clearTimeout(unduck)
      unduck = window.setTimeout(() => { if (!paused && heardChars < 2) { userSpeaking = false; outGain.gain.value = 1 } }, 5000)
    }
    own({ phase: 'hearing', analyser: micAnalyser })
  }
  const onPartial = (text: string): void => {
    heardChars = interruptChars(text)
    if (heardChars) freeze()
    if (heardChars >= 2 && !isFillerUtterance(text) && (playing || queue.length) && !paused) {
      paused = true
      stopPlayback(false) // 停当前这句,队里的等定稿再定
      // 出了字却一直等不到定稿(听写卡住):别一直停着
      window.clearTimeout(utteranceTimer)
      utteranceTimer = window.setTimeout(() => { if (paused) { paused = false; userSpeaking = false; pump(); settleIdle() } }, UTTERANCE_MS)
    }
    if (getState()?.phase !== 'hearing') own({ phase: 'hearing', analyser: micAnalyser })
  }
  /** 听写连接断了:正打断着的那句听不完了,朗读恢复。 */
  const resetHearing = (): void => {
    heardChars = 0
    userSpeaking = false
    window.clearTimeout(utteranceTimer)
    outGain.gain.value = 1
    if (paused) { paused = false; pump() }
  }

  // ── 听写 ──
  const open = o.openVoiceInput ?? window.tangu?.openVoiceInput
  let asr: VoiceInputConnection | null = null
  let asrReady = false
  let asrFails = 0
  const asrBuffered: ArrayBuffer[] = []
  const partials = new Map<string, string>()
  const doneItems = new Set<string>() // 已定稿的听写段:同一段的定稿重复来不再发第二遍
  const supersede = (current?: string): void => {
    for (const id of partials.keys()) if (id !== current) {
      doneItems.add(id)
      partials.delete(id)
    }
  }
  const connectAsr = (): void => {
    if (ended || !open) return
    asrReady = false
    partials.clear()
    let conn: VoiceInputConnection | null = null
    const lost = (): void => {
      if (ended || asr !== conn) return
      window.clearTimeout(readyTimer)
      freeze()
      asr?.close()
      asr = null
      resetHearing()
      if (++asrFails > ASR_RETRIES) { finish(t('livecall.dictationLost')); return }
      own({ phase: 'reconnecting' })
      window.setTimeout(connectAsr, 300 * asrFails)
    }
    // 连上了却一直不就绪:当断了处理
    const readyTimer = window.setTimeout(() => { if (!asrReady) lost() }, ASR_READY_MS)
    conn = open(o.asrModelId, (event) => queueMicrotask(() => {
      if (ended || asr !== conn) return
      if (event.type === 'closed') { lost(); return }
      if (event.type !== 'message') return
      let m: any
      try { m = JSON.parse(event.data) } catch { return }
      if (m.type === 'session.updated') {
        if (!asrReady) {
          asrReady = true
          window.clearTimeout(readyTimer)
          for (const pcm of asrBuffered.splice(0)) { try { conn?.write(pcm) } catch { lost(); return } }
          if (!getState()?.connectedAt) own({ connectedAt: Date.now() })
          const ph = getState()?.phase
          if (ph === 'connecting' || ph === 'reconnecting') { own({ phase: 'listening', analyser: micAnalyser }); settleIdle() }
        }
      } else if (m.type === 'input_audio_buffer.speech_started') {
        if (typeof m.item_id === 'string') {
          if (doneItems.has(m.item_id)) return
          supersede(m.item_id)
          partials.set(m.item_id, '')
          asrLead = 0.2 * VOICE_INPUT_RATE
        }
        onSpeechStarted()
      } else if (m.type === 'conversation.item.input_audio_transcription.text' && typeof m.item_id === 'string') {
        if (doneItems.has(m.item_id)) return
        const text = String(m.text || '') + (typeof m.stash === 'string' ? m.stash : '')
        if (!partials.has(m.item_id)) { supersede(m.item_id); freeze(true); asrLead = 0.2 * VOICE_INPUT_RATE }
        partials.set(m.item_id, text)
        onPartial(text)
      } else if (m.type === 'conversation.item.input_audio_transcription.completed' && typeof m.item_id === 'string') {
        if (doneItems.has(m.item_id)) return
        doneItems.add(m.item_id)
        asrFails = 0
        partials.delete(m.item_id)
        const transcript = String(m.transcript || '')
        if (isStopUtterance(transcript)) {
          for (const id of partials.keys()) doneItems.add(id)
          partials.clear()
        }
        onFinal(transcript)
      } else if (m.type === 'conversation.item.input_audio_transcription.failed') {
        if (doneItems.has(m.item_id)) return
        // 这一段没听出来:和「只有语气词」分开 —— 写明没听清,朗读照常接着
        if (typeof m.item_id === 'string') { doneItems.add(m.item_id); partials.delete(m.item_id) }
        console.warn('[cascade] dictation failed:', m.error?.message || m.type)
        onFinal('')
        own({ line: t('livecall.notHeard') })
      } else if (m.type === 'error') {
        console.warn('[cascade] dictation error:', m.error?.message || m.type)
        lost()
      }
    }))
    asr = conn
    if (!conn) lost()
  }

  // ── 定时:切句器首句 600 ms、进度句、发现主窗打字起的 run ──
  const tickTimer = window.setInterval(() => {
    const w = watched
    if (ended || !w) return
    takeSentences(w, w.chunker.tick(Date.now()))
    // 等用户批的那一步还没开跑:不念「正在…」
    if (muted_(w) || w.approvals.size || paused || playing || queue.length || !w.tools.size) return
    const now = Date.now()
    for (const tool of w.tools.values()) {
      if (w.gate.shouldSpeak(tool.key, now - tool.at, now, lastSpokeAt)) {
        w.gate.spoke(tool.key, now)
        speakCached(tool.key)
        break
      }
    }
  }, 100)
  // 主窗打字起的一轮:主窗一拿到 run id 就告诉这边(短回复可能在下一次轮询前就结束了;轮询留着兜底)
  const offRunEvents = onCallEvent((e) => {
    if (e.kind === 'run-started' && e.sessionId === o.sessionId && !seen.has(e.runId) && !ended) watch(e.runId)
  })
  let discovering = false
  const discoverTimer = window.setInterval(() => {
    if (ended || watched || discovering) return
    discovering = true
    void listActiveRuns(o.target, o.sessionId).then((list) => {
      if (watched) return // 等回复期间语音已经起了一轮:以那一轮为准
      for (const r of list) if ((r.status === 'running' || r.status === 'queued') && !seen.has(r.id)) { watch(r.id); break }
    }).catch(() => {}).finally(() => { discovering = false })
  }, DISCOVER_MS)

  // ── 接通 ──
  try {
    if (!open) throw new Error(t('livecall.chatNeedsSetup'))
    // 接通前就在跑的 run 不从头念(那是打电话之前的事)
    try {
      for (const r of await listActiveRuns(o.target, o.sessionId)) {
        seen.add(r.id)
        if (r.status === 'running' || r.status === 'queued') preexisting.add(r.id)
      }
    } catch { /* discovery retries while connected */ }
    stream = await navigator.mediaDevices.getUserMedia({ audio: micConstraints(o.micId) })
    if (ended) { stream.getTracks().forEach((tr) => tr.stop()); return }
    if (o.speakerId) await setSink(o.speakerId)
    capture = inCtx.createScriptProcessor(1024, 1, 1)
    capture.connect(inCtx.destination)
    capture.onaudioprocess = (e) => {
      const s = getState()
      if (ended || !s) return
      const f = e.inputBuffer.getChannelData(0)
      if (s.muted) input.reset()
      const { pcm, onset } = s.muted
        ? { pcm: new Int16Array(f.length), onset: false }
        : input.read(f, !!playing, BARGE_IN_RMS)
      if (onset) {
        if (braking && !asrLead) supersede()
        asrLead = 0
        freeze(true)
      }
      asrLead = s.muted ? 0 : Math.max(0, asrLead - f.length)
      if (asr && asrReady) { try { asr.write(pcm.buffer) } catch { /* 连接正断,lost 会重连 */ } }
      else if (asrBuffered.length < 256) asrBuffered.push(pcm.buffer) // 约 16 s:本机模型加载慢时开头的话也留着
    }
    attachMic()
    connectAsr()
    void inCtx.resume().catch(() => {})
    void outCtx.resume().catch(() => {})
    // 预合成固定句(两个一组,别一下子打出十几个请求)
    void (async () => {
      const keys = ['livecall.approvalSpoken', 'livecall.stoppedSpoken', ...VOICE_PROGRESS_KEYS]
      for (let i = 0; i < keys.length && !ended; i += 2) await Promise.all(keys.slice(i, i + 2).map((k) => cachedClip(k).buffer!))
    })()
  } catch (e: any) {
    finish(e?.message || String(e))
  }

  function getState(): CallState | null {
    return handle.current() ? currentState() : null
  }
}
