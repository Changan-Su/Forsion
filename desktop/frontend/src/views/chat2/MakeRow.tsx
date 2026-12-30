/**
 * 输入卡上方的图片 / 视频参数行(composer.make 点名的模式才有),和卡里文字上方的参考图 / 首尾帧。
 * 选项、菜单和报价跟图片单、视频单是同一套;价钱只写在菜单每一档后面。这里不会开始拍任何东西:
 * 「描述照原文」只建一张没拍的视频单,开拍仍要用户在单子上按。
 */
import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { ArrowLeftRight, Plus } from 'lucide-react'
import type { SheetMenu } from '@lcl/engine'
import type { Attachment } from '../../../../../tangu-agent/src/contracts/clientTypes'
import type { ComposerMake, ComposerMakeKind, ComposerMakePicture, ComposerMakeVideo } from '../../../../../tangu-agent/src/contracts/composerMake'
import type { VideoOption, VideoQuote } from '../../../../../tangu-agent/src/contracts/videoTickets'
import { AttachmentTile, isLeaving, tileKey } from '../../components/AttachmentTile'
import { useCapsuleSlide } from '../../components/capsuleTabs'
import { registerMessages, translate, useI18n } from '../../i18n'
import { createVideoTicket, listVideoModels, quoteVideoParams } from '../../services/backendService'
import { targetForSession, targetKeyOf } from '../../services/engine/targets'
import { useApp } from '../../stores/appStore'
import { MAX_REFERENCES, PICTURE_COUNTS, PICTURE_RATIOS, pictures, usePictureModels } from './PictureForm'
import { Chip, clips, estimateShort, seconds, sharpness } from './VideoCards'
import { frameRoom, kindOf, kindsGiven, placedImage, remember, remembered, resolutionsOf, useMemoryVersion, verbatimOf, videoParams, videoSettings, type VideoCatalog } from './composerMake'
import { setDraftField } from './composerDrafts'
import { previewOf, removeDraftFile, uploadIdOf } from './composerUploads'
import { kept } from './kept'
import { takeTicket, useSessionVideos } from './videoTickets'
import './makeRow.css'
import '../../tangu/messages'

registerMessages({
  'make.kind': { zh: '做图片还是视频', en: 'Picture or video' },
  'make.kind.picture': { zh: '图片', en: 'Picture' },
  'make.kind.video': { zh: '视频', en: 'Video' },
  'make.quality': { zh: '清晰度', en: 'Quality' },
  'make.quality.auto': { zh: '清晰度自动', en: 'Auto quality' },
  'make.quality.low': { zh: '草稿', en: 'Draft' },
  'make.quality.medium': { zh: '标准', en: 'Standard' },
  'make.quality.high': { zh: '精细', en: 'High quality' },
  'make.reference': { zh: '参考图', en: 'Reference' },
  'make.edit': { zh: '改这张', en: 'Edit this' },
  'make.first': { zh: '首帧', en: 'First' },
  'make.last': { zh: '尾帧', en: 'Last' },
  'make.add.reference': { zh: '添加参考图', en: 'Add a reference image' },
  'make.add.first': { zh: '添加首帧', en: 'Add a first frame' },
  'make.add.last': { zh: '添加尾帧', en: 'Add a last frame' },
  'make.lastNeedsFirst': { zh: '先放首帧，才能放尾帧', en: 'Add a first frame before the last one' },
  'make.swap': { zh: '对调首帧和尾帧', en: 'Swap first and last frame' },
  'make.out': { zh: '放不下', en: 'Left out' },
  'make.room.picture': { zh: '参考图最多 {n} 张，后面 {k} 张发送时会拿掉。', en: 'Up to {n} reference images. The last {k} will be removed when you send.' },
  'make.room.two': { zh: '视频只用首帧和尾帧，后面 {k} 张发送时会拿掉。', en: 'A video uses a first and a last frame. The last {k} will be removed when you send.' },
  'make.room.one': { zh: '这个模型只用首帧，后面 {k} 张发送时会拿掉。', en: 'This model only uses a first frame. The last {k} will be removed when you send.' },
  'make.room.none': { zh: '这个模型不用图，放进来的 {k} 张发送时会拿掉。', en: 'This model doesn’t use images. The {k} you added will be removed when you send.' },
  'make.verbatim': { zh: '描述照原文', en: 'Use my words as is' },
  'make.verbatimHint': { zh: '发送时不经过 AI，直接用你写的话出一张视频单；开拍仍要你点。', en: 'Send skips the AI and puts your exact words on a video card. You still press Film.' },
  'make.noPictureModel': { zh: '还没有能用的绘图模型。', en: 'No image model is available yet.' },
  'make.noVideoModel': { zh: '暂无视频模型。', en: 'No video model is available.' },
  'make.noVideoWithPictures': { zh: '暂无视频模型，图片照常能画。', en: 'No video model is available. You can still draw pictures.' },
  'make.addVideoModel': {
    zh: '{status}要拍视频，请在「设置 → 模型 → 模型与服务 → 添加服务商」填入自己的 API Key，添加视频模型。',
    en: '{status} For video, go to Settings → Models → Models & services → Add provider, enter your API key and add a video model.',
  },
  'make.verbatimExtras': { zh: '描述照原文时只用文字和首尾帧。先拿掉引用、文件和技能，或关掉「描述照原文」。', en: 'Using your words as is only takes text and frames. Remove references, files and skills, or turn it off.' },
})

const videoHint = (t: typeof translate, hasPictures: boolean) =>
  t('make.addVideoModel', { status: t(hasPictures ? 'make.noVideoWithPictures' : 'make.noVideoModel') })

const QUALITIES = ['auto', 'low', 'medium', 'high'] as const
const quotes = kept<{ at: number; quote: VideoQuote }>()
const QUOTE_FRESH_MS = 9 * 60_000

export interface ComposerMakeState {
  sessionId: string
  kinds: readonly ComposerMakeKind[]
  kind: ComposerMakeKind
  /** 这一类放得下几张图。 */
  room: number
  /** 发送这一刻的设置,跟着消息走。 */
  make: ComposerMake
  verbatim: boolean
  /** 直接按这段字和这几张图出一张没拍的视频单。失败时抛出原因。 */
  createCard(prompt: string, frames: Attachment[]): Promise<void>
  row: Omit<RowProps, 'off' | 'perched'>
}

/** 这条对话的输入框有哪几类、此刻是哪一类。 */
export function useMakeKind(sessionId: string | null, declared: readonly ComposerMakeKind[] | undefined): { kinds: readonly ComposerMakeKind[] | undefined; kind: ComposerMakeKind } {
  // 模式没拿到对应工具的那一类不画:引擎不会用它的设置,视频那类还能照原文建单
  const grant = useApp((s) => (sessionId ? (s.configBySession[sessionId] as { modeGrant?: { host?: string[] } } | undefined)?.modeGrant?.host : undefined))
  const kinds = useMemo(() => kindsGiven(declared, grant), [declared, grant])
  const on = !!sessionId && !!kinds?.length
  const id = sessionId ?? ''
  // 重新打开对话时,接着上一条消息的那一类
  const last = useApp((s) => {
    if (!on) return undefined
    const all = s.messagesBySession[id] ?? []
    for (let i = all.length - 1; i >= 0; i--) if (all[i].role === 'user' && all[i].make) return all[i].make!.kind
    return undefined
  })
  const picked = [kindOf.use(id), last].find((k) => k && kinds?.includes(k))
  const kind: ComposerMakeKind = picked ?? kinds?.[0] ?? 'picture'
  return { kinds, kind }
}

/** 没点名 composer.make 的模式、还没有会话的新对话:null,输入框一处不变。 */
export function useComposerMake(sessionId: string | null, declared: readonly ComposerMakeKind[] | undefined, modeId: string, attachments: Attachment[]): ComposerMakeState | null {
  const { kinds, kind } = useMakeKind(sessionId, declared)
  const on = !!sessionId && !!kinds?.length
  const id = sessionId ?? ''
  const videoSession = kinds?.includes('video') ? sessionId : null
  const memoryVersion = useMemoryVersion()
  const mine = useMemo(() => (on ? remembered() : { picture: {}, video: {} } as ReturnType<typeof remembered>), [memoryVersion, on])
  const { catalog: modelsResp, models: pictureModels, usual } = usePictureModels(sessionId)
  const home = videoSession ? targetKeyOf(targetForSession(videoSession).ref) : ''
  const [loaded, setLoaded] = useState<{ home: string; id: string; catalog: VideoCatalog }>()
  const catalog = videoSession && loaded?.home === home && loaded.id === videoSession ? loaded.catalog : undefined
  const { board } = useSessionVideos(videoSession)
  const film = board && 'film' in board ? board.film : undefined

  useEffect(() => { if (!videoSession && loaded) setLoaded(undefined) }, [videoSession, loaded])
  useEffect(() => {
    if (!videoSession) return
    // 登录和服务商变更都会更新 modelsResp。只接受当前会话和这次刷新对应的结果。
    let current = true
    listVideoModels(targetForSession(videoSession)).then((got) => {
      if (!current) return
      setLoaded(Array.isArray(got?.models) ? { home, id: videoSession, catalog: got } : undefined)
    }, (e) => {
      if (!current) return
      setLoaded(undefined)
      console.warn('[composer make] video models', e)
    })
    return () => { current = false }
  }, [videoSession, home, modelsResp])

  const settings = catalog ? videoSettings(catalog, mine.video, film) : null
  const noVideoModel = !!catalog && !settings
  useEffect(() => {
    if (noVideoModel) verbatimOf.set(id, undefined)
  }, [id, noVideoModel])
  const verbatim = !!verbatimOf.use(id) && kind === 'video' && !noVideoModel
  const model = catalog?.models.find((m) => m.id === settings?.model)
  const room = kind === 'picture' ? MAX_REFERENCES : frameRoom(model)
  const frames = kind === 'video' ? Math.min(room, attachments.filter((a) => !isLeaving(a)).length) : 0

  // 菜单里的价钱:按现在这几项问一次。问不到就不写。
  const params = settings && videoParams(settings, frames)
  const quoteKey = on && kind === 'video' && params ? JSON.stringify([home, params, frames]) : ''
  const priced = quotes.use(quoteKey)
  const [asked, ask] = useState(0)
  useEffect(() => {
    if (!quoteKey || !params || Date.now() - (quotes.get(quoteKey)?.at ?? 0) < QUOTE_FRESH_MS) return
    const timer = setTimeout(() => {
      quoteVideoParams(targetForSession(id), params, { first: frames > 0, last: frames > 1 }).then(({ quote }) => quotes.set(quoteKey, { at: Date.now(), quote }), () => {})
    }, 250)
    return () => clearTimeout(timer)
  }, [quoteKey, asked]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!on || !kinds) return null
  const pictureModel = pictureModels.find((m) => m.id === mine.picture.model) ?? usual
  const picture: ComposerMakePicture = {
    // 目录还没读到:照记住的发,引擎认不出就用它自己的缺省
    ...(pictureModel ? { model: pictureModel.id } : !modelsResp && mine.picture.model ? { model: mine.picture.model } : {}),
    ratio: mine.picture.ratio ?? '16:9',
    ...(mine.picture.quality && mine.picture.quality !== 'auto' ? { quality: mine.picture.quality } : {}),
    count: mine.picture.count ?? 1,
  }
  const video: ComposerMakeVideo = settings
    ? { model: settings.model, seconds: settings.seconds, ...(frames ? {} : { ratio: settings.ratio }), resolution: settings.resolution, count: settings.count }
    : mine.video
  return {
    sessionId: id, kinds, kind, room, verbatim,
    make: { kind, ...(kind === 'picture' ? { picture } : { video }) },
    createCard: async (prompt, images) => {
      if (noVideoModel) throw new Error(videoHint(translate, pictureModels.length > 0))
      const plugin = /^plugin:([^/]+)\//.exec(modeId)?.[1]
      const url = (a: Attachment): { data: string; name: string } => ({ data: `data:${a.mimeType};base64,${a.data}`, name: a.name })
      const { ticket } = await createVideoTicket(targetForSession(id), id, plugin ? [plugin] : [], {
        prompt, params: settings ? videoParams(settings, images.length) : {},
        ...(images[0] ? { first_frame: url(images[0]) } : {}), ...(images[1] ? { last_frame: url(images[1]) } : {}),
      })
      takeTicket(ticket)
    },
    row: {
      sessionId: id, kinds, kind, picture, pictureModels, noPictureModel: !!modelsResp && !pictureModel,
      settings, catalog, frames, quote: priced && Date.now() - priced.at < QUOTE_FRESH_MS ? priced.quote : null, verbatim,
      extra: Math.max(0, attachments.filter((a) => !isLeaving(a)).length - room), room, refreshPrices: () => { if (quoteKey) ask((n) => n + 1) },
    },
  }
}

interface RowProps {
  sessionId: string
  kinds: readonly ComposerMakeKind[]
  kind: ComposerMakeKind
  picture: ComposerMakePicture
  pictureModels: Array<{ id: string; name?: string }>
  noPictureModel: boolean
  settings: ReturnType<typeof videoSettings>
  catalog: VideoCatalog | undefined
  frames: number
  quote: VideoQuote | null
  verbatim: boolean
  extra: number
  room: number
  off: boolean
  /** 卡沿右端站着小人:这一行右边给它让位。 */
  perched: boolean
  refreshPrices(): void
}

export function MakeRow({ sessionId, kinds, kind, picture, pictureModels, noPictureModel, settings, catalog, frames, quote, verbatim, extra, room, off, perched, refreshPrices }: RowProps): ReactElement {
  const { t, locale } = useI18n()
  const slide = useCapsuleSlide<HTMLDivElement>(kind, `${kinds.join()} ${locale}`)
  const menu = <T extends string | number>(title: string, options: Array<Omit<VideoOption<T>, 'estimate'> & Partial<VideoOption<T>>>, label: (v: T) => string, now: T, pick: (v: T) => void) => (): SheetMenu => ({
    title,
    sections: [{ items: options.map((o) => ({
      id: String(o.value), label: label(o.value), checked: o.value === now, disabled: o.estimate?.source === 'unpriced', aside: estimateShort(o.estimate ?? null, t) || undefined,
      run: () => pick(o.value),
    })) }],
  })
  const plain = <T,>(values: readonly T[]): Array<{ value: T }> => values.map((value) => ({ value }))
  const model = catalog?.models.find((m) => m.id === settings?.model)
  const modelName = (id: string): string => catalog?.models.find((m) => m.id === id)?.name ?? id
  const pictureName = (id: string): string => pictureModels.find((m) => m.id === id)?.name || id
  const quality = (picture.quality ?? 'auto') as string
  const noVideoModel = kind === 'video' && !!catalog && !settings
  const verbatimHint = noVideoModel ? videoHint(t, pictureModels.length > 0) : t('make.verbatimHint')
  const roomNote = extra
    ? t(kind === 'picture' ? 'make.room.picture' : room === 2 ? 'make.room.two' : room === 1 ? 'make.room.one' : 'make.room.none', { n: room, k: extra })
    : ''
  const note = noVideoModel ? [roomNote, verbatimHint].filter(Boolean).join(' ') : roomNote || (kind === 'picture' && noPictureModel ? t('make.noPictureModel') : '')
  const move = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    const next = kinds[(kinds.indexOf(kind) + (e.key === 'ArrowRight' ? 1 : -1) + kinds.length) % kinds.length]
    e.preventDefault()
    kindOf.set(sessionId, next)
    e.currentTarget.querySelector<HTMLElement>(`[data-make-kind="${next}"]`)?.focus()
  }
  return (
    <div className="mk-row" data-composer-make={kind} data-perch={perched || undefined} onPointerEnter={refreshPrices} onFocus={refreshPrices}>
      {kinds.length > 1 && (
        <div className="mk-kinds cap-tabs" role="tablist" aria-label={t('make.kind')} ref={slide} onKeyDown={move}>
          {kinds.map((k) => (
            <button key={k} type="button" role="tab" aria-selected={k === kind} tabIndex={k === kind ? 0 : -1} disabled={off} data-make-kind={k} onClick={() => kindOf.set(sessionId, k)}>{t(`make.kind.${k}`)}</button>
          ))}
        </div>
      )}
      <div className="t2v-chips">
        {kind === 'picture' ? <>
          {picture.model && <Chip id="model" name={t('picture.param.model')} label={pictureName(picture.model)} disabled={off} menu={menu(t('picture.param.model'), plain(pictureModels.map((m) => m.id)), pictureName, picture.model, (v) => remember('picture', { model: v }))} />}
          <Chip id="ratio" name={t('picture.param.ratio')} label={picture.ratio!} disabled={off} menu={menu<string>(t('picture.param.ratio'), plain(PICTURE_RATIOS), (r) => r, picture.ratio!, (v) => remember('picture', { ratio: v }))} />
          <Chip id="quality" name={t('make.quality')} label={t(`make.quality.${quality}`)} disabled={off} menu={menu<string>(t('make.quality'), plain(QUALITIES), (q) => t(`make.quality.${q}`), quality, (v) => remember('picture', { quality: v }))} />
          <Chip id="count" name={t('picture.param.count')} label={pictures(picture.count!, t)} disabled={off} menu={menu(t('picture.param.count'), plain(PICTURE_COUNTS), (n) => pictures(n, t), picture.count!, (v) => remember('picture', { count: v }))} />
        </> : settings && model && <>
          <Chip id="model" name={t('video.param.model')} label={modelName(settings.model)} disabled={off} menu={menu(t('video.param.model'), quote?.options.model ?? plain(catalog!.models.filter((m) => !m.priced || m.priced.length).map((m) => m.id)), modelName, settings.model, (v) => remember('video', { model: v }))} />
          <Chip id="duration" name={t('video.param.duration')} label={seconds(settings.seconds, t)} disabled={off} menu={menu(t('video.param.duration'), quote?.options.duration ?? plain(Array.from({ length: model.capabilities.duration.max - model.capabilities.duration.min + 1 }, (_, i) => model.capabilities.duration.min + i)), (n) => seconds(n, t), settings.seconds, (v) => remember('video', { seconds: v }))} />
          {frames
            ? <Chip id="ratio" name={t('video.param.ratio')} label={t('video.val.follow')} />
            : <Chip id="ratio" name={t('video.param.ratio')} label={settings.ratio} disabled={off} menu={menu(t('video.param.ratio'), plain(model.capabilities.ratios), (r) => r, settings.ratio, (v) => remember('video', { ratio: v }))} />}
          <Chip id="resolution" name={t('video.param.resolution')} label={sharpness(settings.resolution)} disabled={off} menu={menu<string>(t('video.param.resolution'), quote?.options.resolution ?? plain(resolutionsOf(model)), sharpness, settings.resolution, (v) => remember('video', { resolution: v }))} />
          <Chip id="count" name={t('video.param.count')} label={clips(settings.count, t)} disabled={off} menu={menu(t('video.param.count'), quote?.options.count ?? plain(Array.from({ length: model.capabilities.maxCount }, (_, i) => i + 1)), (n) => clips(n, t), settings.count, (v) => remember('video', { count: v }))} />
        </>}
      </div>
      {kind === 'video' && (
        <label className="mk-verbatim" title={verbatimHint}>
          <span>{t('make.verbatim')}</span>
          <button type="button" className="mk-switch" role="switch" aria-checked={verbatim} aria-label={t('make.verbatim')} aria-description={verbatimHint} disabled={off || noVideoModel} data-make-verbatim="" onClick={() => verbatimOf.set(sessionId, !verbatim)}><span /></button>
        </label>
      )}
      {note && <div className="mk-note" role="status" data-make-note="">{note}</div>}
    </div>
  )
}

/** 文字上方那一排里的图:参考图,或首帧、尾帧两个位置。空位点一下选图。 */
export function MakeTiles({ kind, room, draftKey, attachments, off, onFiles }: { kind: ComposerMakeKind; room: number; draftKey: string; attachments: Attachment[]; off: boolean; onFiles(files: FileList): void }): ReactElement {
  const { t } = useI18n()
  const input = useRef<HTMLInputElement>(null)
  const fromWorks = placedImage.use(draftKey)
  const tagOf = (a: Attachment, i: number): string => (i >= room ? t('make.out') : kind === 'picture' ? t(a === fromWorks ? 'make.edit' : 'make.reference') : t(i ? 'make.last' : 'make.first'))
  const add = (what: 'reference' | 'first' | 'last', locked = false): ReactElement => (
    <button key={`add-${what}`} type="button" className="mk-add" disabled={off || locked} title={t(locked ? 'make.lastNeedsFirst' : `make.add.${what}`)} aria-label={t(`make.add.${what}`)} data-make-add={what} onClick={() => input.current?.click()}>
      <Plus size={12} aria-hidden="true" /><span>{t(`make.${what}`)}</span>
    </button>
  )
  const tile = (a: Attachment, i: number): ReactElement => (
    <span key={tileKey(a)} className="mk-tile" data-from-works={a === fromWorks || undefined} data-make-slot={i >= room ? 'out' : kind === 'picture' ? 'reference' : i ? 'last' : 'first'}>
      <AttachmentTile file={a} uploadId={uploadIdOf(a)} preview={previewOf(a)} removeTitle={t('input.remove')} onRemove={() => removeDraftFile(draftKey, 'attachments', a)} />
      <span className="mk-tag">{tagOf(a, i)}</span>
    </span>
  )
  const swap = kind === 'video' && room === 2 && attachments.length >= 2
  return <>
    {attachments.flatMap((a, i) => [
      ...(swap && i === 1 ? [<button key="swap" type="button" className="mk-swap" disabled={off} title={t('make.swap')} aria-label={t('make.swap')} data-make-swap="" onClick={() => setDraftField(draftKey, 'attachments', ([x, y, ...rest]) => (y ? [y, x, ...rest] : [x]))}><ArrowLeftRight size={14} aria-hidden="true" /></button>] : []),
      tile(a, i),
    ])}
    {kind === 'picture'
      ? attachments.length > 0 && attachments.length < room && add('reference')
      : <>{room > 0 && !attachments.length && add('first')}{room > 1 && attachments.length < 2 && add('last', !attachments.length)}</>}
    <input ref={input} type="file" accept="image/*" multiple={kind === 'picture'} hidden onChange={(e) => { if (e.target.files?.length) onFiles(e.target.files); e.target.value = '' }} />
  </>
}
