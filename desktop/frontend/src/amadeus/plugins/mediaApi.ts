/**
 * 插件的 ctx.media:查视频模型、在自己模式的会话里建单 / 改单、看进度和作品、看 Agent 画过的图,以及把宿主画的生成单挂进自己的界面。
 *
 * 必须一直成立:
 * - 这里没有开拍,也没有报价。拍不拍只看用户在宿主按钮上的那一下(views/chat2/VideoCards.tsx);建单、改单都不会触发它。
 * - 给插件的单子和模型另拼一份(forPlugin / modelForPlugin),只抄列出来的字段:价格、扣费来源、被拒和没拍成的原因(额度不够、扣法变了)
 *   都不在里面。加字段前先想它会不会说出用户花的是什么。
 * - 画图也一样:插件只能放一张宿主画的图片单子(mountPicture),发不发看用户在「画 N 张」上按的那一下。插件只能给参考图。
 * - 归属在引擎侧核:每个请求带上本包引擎插件的 id,那条会话不是它们的模式就 403(routes/videoTickets.ts forPlugin)。
 */
import type { VideoClipView, VideoModel, VideoParams, VideoTicket } from '../../../../../tangu-agent/src/contracts/videoTickets'
import type { Attachment } from '../../../../../tangu-agent/src/contracts/clientTypes'
import type { SessionPictureBatch } from '../../../../../tangu-agent/src/contracts/sessionPictures'
import { createVideoTicket, listSessionPictures, listVideoModels, listVideoTickets, sessionPictureFile, videoTicketFile } from '../../services/backendService'
import type { EngineTarget } from '../../services/engine/target'
import type { TanguVideoCards } from './tanguSeam'
import type { PictureAsk } from '@tangu/ui/views/chat2/PictureForm'
import type { PluginMediaApi, PluginPictureBatch, PluginVideo, PluginVideoFrame, PluginVideoModel } from './types'

export const mediaError = (code: string, message: string): Error & { code: string } => Object.assign(new Error(message), { code })

const clipForPlugin = (c: VideoClipView): PluginVideo['clips'][number] => ({
  index: c.index, state: c.state, ...(c.startedAt ? { startedAt: c.startedAt } : {}),
  ...(c.file ? { file: { name: c.file.name, path: c.file.path, bytes: c.file.bytes } } : {}),
})
export function forPlugin(t: VideoTicket): PluginVideo {
  const { model, duration, ratio, resolution, count, audio } = t.params
  return {
    id: t.id, sessionId: t.sessionId, groupId: t.anchorId, state: t.state, prompt: t.prompt, modelName: t.modelName,
    params: { model, duration, ratio, resolution, count, audio },
    frames: { ...(t.frames.first ? { first: { name: t.frames.first.name, version: t.frames.first.version } } : {}), ...(t.frames.last ? { last: { name: t.frames.last.name, version: t.frames.last.version } } : {}) },
    clips: t.clips.map(clipForPlugin), createdAt: t.createdAt,
  }
}
/** 没定价的清晰度直接不列,不说原因;一档都用不了的模型返回 null。 */
export function modelForPlugin(m: VideoModel): PluginVideoModel | null {
  const c = m.capabilities
  const resolutions = m.priced ? c.resolutions.filter((r) => m.priced!.includes(r)) : [...c.resolutions]
  if (!resolutions.length) return null
  return {
    id: m.id, name: m.name, duration: { ...c.duration }, ratios: [...c.ratios], defaultRatio: c.defaultRatio,
    resolutions, defaultResolution: resolutions.includes(c.defaultResolution) ? c.defaultResolution : resolutions[0],
    maxCount: c.maxCount, firstFrame: c.firstFrame, lastFrame: c.lastFrame, audio: c.audio,
  }
}

const batchForPlugin = (b: SessionPictureBatch): PluginPictureBatch => ({
  id: b.id, createdAt: b.createdAt, prompt: b.prompt, edited: b.edited, ...(b.ratio ? { ratio: b.ratio } : {}), ...(b.model ? { model: b.model } : {}),
  pictures: b.pictures.map((p) => ({ id: p.id, name: p.name, mime: p.mime, ...(p.path ? { path: p.path } : {}) })),
})
/** 参考图 → 消息附件。口径同引擎的 decodeImage:PNG / JPEG / WebP,6 MB 以内。 */
function referenceIn(f: PluginVideoFrame): Attachment {
  const m = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(typeof f?.data === 'string' ? f.data : '')
  if (!m || f.data.length > 8_000_000) throw mediaError('bad_frame', 'A reference picture needs { data: "data:image/png;base64,…", name? }: PNG, JPEG or WebP, up to 6 MB')
  const ext = m[1] === 'image/jpeg' ? 'jpg' : m[1].slice(6)
  return { name: typeof f.name === 'string' && f.name.trim() ? f.name.trim() : `reference.${ext}`, mimeType: m[1], data: m[2], size: Math.floor(m[2].length * 3 / 4) - (m[2].endsWith('==') ? 2 : m[2].endsWith('=') ? 1 : 0) }
}

const KEYS = ['model', 'duration', 'ratio', 'resolution', 'count', 'audio'] as const
function paramsIn(given: unknown): Partial<VideoParams> {
  const g = (given && typeof given === 'object' ? given : {}) as Record<string, unknown>
  return Object.fromEntries(KEYS.filter((k) => g[k] !== undefined).map((k) => [k, g[k]])) as Partial<VideoParams>
}
const frameIn = (f: PluginVideoFrame | null | undefined): { data: string; name?: string } | null | undefined => {
  if (f === undefined || f === null) return f
  if (typeof f !== 'object' || typeof f.data !== 'string') throw mediaError('bad_frame', 'A frame needs { data: "data:image/…;base64,…", name? }')
  return { data: f.data, ...(typeof f.name === 'string' ? { name: f.name } : {}) }
}
const patchIn = (o: { prompt?: string; params?: unknown; firstFrame?: PluginVideoFrame | null; lastFrame?: PluginVideoFrame | null } = {}) => ({
  ...(typeof o?.prompt === 'string' ? { prompt: o.prompt } : {}), params: paramsIn(o?.params), first_frame: frameIn(o?.firstFrame), last_frame: frameIn(o?.lastFrame),
})

export function createMediaApi(o: {
  alive(): boolean
  /** 单子的共用状态和卡片,由 Tangu 界面经 tanguSeam 交出来。 */
  cards(): Promise<TanguVideoCards>
  /** 本包里的引擎插件 id(宿主从安装清单取,不听插件自己说)。 */
  engines(): string[]
  target(): Promise<EngineTarget | null>
  own(kind: 'mount' | 'subscription', off: () => void): (() => void)
  /** 认领挂载点:返回「还归不归这次」。 */
  claim(el: HTMLElement): () => boolean
}): PluginMediaApi {
  const store = o.cards
  const go = async <T>(fn: (t: EngineTarget, engines: string[]) => Promise<T>): Promise<T> => {
    if (!o.alive()) throw mediaError('closed', 'this plugin was stopped')
    const engines = o.engines()
    if (!engines.length) throw mediaError('no_mode', 'this plugin has no engine plugin that adds a chat mode')
    const t = await o.target()
    if (!t) throw mediaError('unavailable', 'the local engine is not running')
    if (!o.alive()) throw mediaError('closed', 'this plugin was stopped')
    const out = await fn(t, engines)
    if (!o.alive()) throw mediaError('closed', 'this plugin was stopped')
    return out
  }
  /** 引擎认过的会话。会话的模式不会变,认过一次就不用每次都先问一遍才画。 */
  const owned = new Set<string>()
  const list = async (sessionId: string) => { const got = await go((t, engines) => listVideoTickets(t, String(sessionId), engines)); owned.add(String(sessionId)); return got }
  /** 没读到就隔一阵再读,越隔越久;不是自己的会话、插件停了就不读了。返回「别读了」。 */
  const keepTrying = (what: string, read: () => Promise<void>, refused?: () => void): (() => void) => {
    let stopped = false, timer: ReturnType<typeof setTimeout> | undefined
    const run = (wait: number): void => { void read().catch((e) => {
      console.warn(`[amadeus] ctx.media.${what}:`, (e as Error)?.message || e)
      if (stopped || !o.alive()) return
      if (['not_your_mode', 'no_mode'].includes((e as { code?: string })?.code ?? '')) refused?.()
      else timer = setTimeout(() => { if (!stopped) run(Math.min(wait * 2, 30_000)) }, wait)
    }) }
    run(1000)
    return () => { stopped = true; clearTimeout(timer) }
  }
  return {
    videoModels: () => go(async (t) => {
      const { models, defaultModelId } = await listVideoModels(t)
      const usable = models.flatMap((m) => modelForPlugin(m) ?? [])
      return { models: usable, defaultModelId: usable.some((m) => m.id === defaultModelId) ? defaultModelId : null }
    }),
    listVideos: async (sessionId) => (await list(sessionId)).tickets.map(forPlugin),
    createVideo: (sessionId, draft) => go(async (t, engines) => {
      const { ticket } = await createVideoTicket(t, String(sessionId), engines, patchIn(draft))
      ;(await store()).takeTicket(ticket)
      return forPlugin(ticket)
    }),
    updateVideo: (sessionId, id, patch) => go(async (_t, engines) => forPlugin(await (await store()).quoteTicket(String(sessionId), String(id), patchIn(patch), engines))),
    dismissVideo: (sessionId, id) => go(async (_t, engines) => { await (await store()).actOnTicket(String(sessionId), String(id), 'dismiss', engines) }),
    videoFile: (id, what) => go((t, engines) => {
      const part = what && 'frame' in what ? (what.frame === 'last' ? 'frames/last' as const : 'frames/first' as const) : `clips/${Number((what as { clip: number })?.clip)}` as const
      return videoTicketFile(t, String(id), part, engines)
    }),
    listPictures: (sessionId) => go(async (t, engines) => (await listSessionPictures(t, String(sessionId), engines)).batches.map(batchForPlugin)),
    pictureFile: (sessionId, id) => go((t, engines) => sessionPictureFile(t, String(sessionId), String(id), engines)),
    subscribeVideos(sessionId, cb) {
      const sid = String(sessionId)
      let off: (() => void) | null = null, stopped = false, quit = (): void => {}
      const dispose = o.own('subscription', () => { stopped = true; quit(); off?.(); off = null })
      if (!stopped) quit = keepTrying('subscribeVideos', async () => {
        const first = await list(sid) // 不是自己的会话在这里被引擎拒掉,后面的都不接
        const s = await store()
        if (stopped || !o.alive()) return
        let seen: VideoTicket[] | null = null
        const tell = (): void => {
          const now = s.videosOf(sid).tickets.filter((x) => x.sessionId === sid)
          if (stopped || !o.alive() || (seen && seen.length === now.length && now.every((x, i) => x === seen![i]))) return
          seen = now
          try { cb(now.map(forPlugin)) } catch (e) { console.error('[amadeus] ctx.media subscriber threw', e) }
        }
        first.tickets.forEach((x) => s.takeTicket(x))
        const unwatch = s.watchVideos(sid, tell)
        off = unwatch
        tell()
      })
      return dispose
    },
    mountVideo(el, at, opts) {
      if (!(el instanceof HTMLElement)) throw new TypeError('mountVideo needs an HTMLElement')
      type At = { sessionId: string; id: string; hold: boolean }
      const check = (v: unknown): At => {
        const { sessionId, id, hold } = (v ?? {}) as Record<string, unknown>
        if (typeof sessionId !== 'string' || typeof id !== 'string') throw new TypeError('mountVideo needs { sessionId, id }')
        return { sessionId, id, hold: hold === true }
      }
      let now = check(at)
      if (!o.alive()) return { update() {}, dispose() {} }
      let mounted: { show(at: At | null): void; dispose(): void } | null = null, shown: string | null = null
      let cancelled = false, turn = 0, quit = (): void => {}
      const dispose = o.own('mount', () => { cancelled = true; quit(); mounted?.dispose(); mounted = null })
      const mine = cancelled ? () => false : o.claim(el)
      const show = async (): Promise<void> => {
        const want = now, mineTurn = ++turn, live = (): boolean => !cancelled && mineTurn === turn
        quit()
        const m = await store()
        if (!live()) return
        const here = (): boolean => m.videosOf(want.sessionId).tickets.some((x) => x.id === want.id)
        const paint = (at: At | null): void => {
          if (!mounted) { if (!mine()) { dispose(); return } mounted = m.mount(el, opts?.look === 'form' ? 'form' : 'card') }
          mounted.show(at); shown = at?.id ?? null
        }
        if (owned.has(want.sessionId) && here()) { paint(want); return }
        // 要换的那张还没读到:先不画。留着旧的那张,用户会以为「开拍」拍的是新的。同一张没读到不等于没有,照旧画着
        if (shown !== null && shown !== want.id) paint(null)
        quit = keepTrying('mountVideo', async () => {
          const { tickets } = await list(want.sessionId)
          if (!live()) return
          const it = tickets.find((x) => x.id === want.id)
          if (it && !here()) m.takeTicket(it)
          paint(it ? want : null) // 不是自己会话里的单子:什么都不画
        }, () => { if (live()) paint(null) })
      }
      void show()
      return { update(next) { if (cancelled) return; now = check(next); void show() }, dispose }
    },
    mountPicture(el, at) {
      if (!(el instanceof HTMLElement)) throw new TypeError('mountPicture needs an HTMLElement')
      type At = Parameters<PluginMediaApi['mountPicture']>[1]
      const check = (v: At): { sessionId: string; references: Attachment[]; onSent?: At['onSent'] } => {
        if (typeof v?.sessionId !== 'string') throw new TypeError('mountPicture needs { sessionId }')
        const refs = v.references ?? []
        if (!Array.isArray(refs) || refs.length > 4) throw mediaError('bad_frame', 'references must list up to 4 pictures')
        return { sessionId: v.sessionId, references: refs.map(referenceIn), ...(typeof v.onSent === 'function' ? { onSent: v.onSent } : {}) }
      }
      let now = check(at)
      if (!o.alive()) return { update() {}, dispose() {} }
      let mounted: ReturnType<TanguVideoCards['mountPicture']> | null = null, shown: string | null = null
      let cancelled = false, turn = 0, quit = (): void => {}
      const dispose = o.own('mount', () => { cancelled = true; quit(); mounted?.dispose(); mounted = null })
      const mine = cancelled ? () => false : o.claim(el)
      const show = async (): Promise<void> => {
        const want = now, mineTurn = ++turn, live = (): boolean => !cancelled && mineTurn === turn
        quit()
        const m = await store()
        if (!live()) return
        // 发的时候插件可能已经换到别的会话:叫的是按下去时那次给的 onSent
        const told = (ask: PictureAsk): void => { if (o.alive()) try { want.onSent?.(ask) } catch (e) { console.error('[amadeus] ctx.media.mountPicture onSent threw', e) } }
        const paint = (yes: boolean): void => {
          if (!mounted) { if (!mine()) { dispose(); return } mounted = m.mountPicture(el) }
          mounted.show(yes ? { sessionId: want.sessionId, references: want.references, onSent: told } : null); shown = yes ? want.sessionId : null
        }
        if (owned.has(want.sessionId)) { paint(true); return }
        if (shown !== null && shown !== want.sessionId) paint(false)
        quit = keepTrying('mountPicture', async () => { await list(want.sessionId); if (live()) paint(true) }, () => { if (live()) paint(false) })
      }
      void show()
      return { update(next) { if (cancelled) return; now = check(next); void show() }, dispose }
    },
  }
}
