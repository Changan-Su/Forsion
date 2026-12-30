/**
 * 输入框上方的图片 / 视频设置(composer.make 点名的模式才有)。
 *   - 记住的选择:图片和视频各记各的,存在这台设备上,下一条对话接着用。只存用户点过的项;选过的模型不在目录里、
 *     或某一档这个模型不收时,发出的那份换成能用的,记住的值不动。
 *   - 图就是输入框的附件:图片模式是参考图,视频模式第一张是首帧、第二张是尾帧。
 *   - 别的界面要往输入框放图、切类型,用下面的 setComposerKind / putComposerImage / putFirstFrame。
 */
import type { Attachment } from '../../../../../tangu-agent/src/contracts/clientTypes'
import { normalizeMake, type ComposerMake, type ComposerMakeKind, type ComposerMakePicture, type ComposerMakeVideo } from '../../../../../tangu-agent/src/contracts/composerMake'
import type { StoryboardFilm } from '../../../../../tangu-agent/src/contracts/storyboard'
import { FOLLOW_FRAME, VIDEO_RESOLUTIONS, type VideoModel, type VideoParams, type VideoResolution } from '../../../../../tangu-agent/src/contracts/videoTickets'
import { addDraftFile } from './composerUploads'
import { setDraftField } from './composerDrafts'
import { kept } from './kept'

// ── 记住的选择 ──
export const MAKE_MEMORY_KEY = 'forsion.composerMake.v1'
const changed = kept<number>()

function stored(): { text: string | null; value: Record<string, unknown> | null } {
  let text: string | null = null
  try {
    text = localStorage.getItem(MAKE_MEMORY_KEY)
    const v = text ? JSON.parse(text) : {}
    return { text, value: v && typeof v === 'object' && !Array.isArray(v) ? v : null }
  } catch { return { text, value: null } }
}
export function remembered(): { picture: ComposerMakePicture; video: ComposerMakeVideo } {
  const { value } = stored()
  return {
    picture: normalizeMake({ kind: 'picture', picture: value?.picture })?.picture ?? {},
    video: normalizeMake({ kind: 'video', video: value?.video })?.video ?? {},
  }
}
/** 改一项就存一项,别的项原样留着(包括 normalizeMake 不认识的)。读不懂的旧内容先挪到一边再写。 */
export function remember<K extends ComposerMakeKind>(kind: K, patch: NonNullable<ComposerMake[K]>): void {
  const { text, value } = stored()
  try {
    if (text && !value) localStorage.setItem(`${MAKE_MEMORY_KEY}.unreadable`, text)
    const own = value?.[kind]
    localStorage.setItem(MAKE_MEMORY_KEY, JSON.stringify({ ...value, [kind]: { ...(own && typeof own === 'object' ? own : {}), ...patch } }))
  } catch (e) { console.warn('[composer make] could not remember the choice', e) }
  changed.set('', (changed.get('') ?? 0) + 1)
}
if (typeof window !== 'undefined') window.addEventListener?.('storage', (e) => { if (e.key === MAKE_MEMORY_KEY) changed.set('', (changed.get('') ?? 0) + 1) })
export const useMemoryVersion = (): number => changed.use('') ?? 0

// ── 这条对话此刻是哪一类、描述照不照原文(只在这次运行里记) ──
export const kindOf = kept<ComposerMakeKind>()
export const verbatimOf = kept<boolean>()

/** 模式声明的类型里,留下这条对话真拿到了工具的。没有授权记录的对话(还没读到配置)照声明画。 */
export function kindsGiven(declared: readonly ComposerMakeKind[] | undefined, host: readonly string[] | undefined): readonly ComposerMakeKind[] | undefined {
  if (!host) return declared
  return declared?.filter((k) => (k === 'video' ? host.includes('generate_video') : host.includes('generate_image') || host.includes('edit_image')))
}

// ── 算出要发的一份 ──
export interface VideoCatalog { models: VideoModel[]; defaultModelId: string | null }
const filmable = (m: VideoModel): boolean => !m.priced || m.priced.length > 0
export const resolutionsOf = (m: VideoModel): VideoResolution[] => m.capabilities.resolutions.filter((r) => !m.priced || m.priced.includes(r))
const nearest = (want: string, have: VideoResolution[]): VideoResolution | undefined => {
  const at = VIDEO_RESOLUTIONS.indexOf(want as VideoResolution)
  return at < 0 ? undefined : [...have].sort((a, b) => Math.abs(VIDEO_RESOLUTIONS.indexOf(a) - at) - Math.abs(VIDEO_RESOLUTIONS.indexOf(b) - at))[0]
}
export interface VideoSettings { model: string; seconds: number; ratio: string; resolution: VideoResolution; count: number }
/** 用户选过的 → 这条对话分镜的整片设置 → 模型的缺省;模型不收的那一档挪到最近的。目录里一个能拍的都没有 = null。 */
export function videoSettings(catalog: VideoCatalog, mine: ComposerMakeVideo, film: StoryboardFilm = {}): VideoSettings | null {
  const pick = (id?: string | null): VideoModel | undefined => catalog.models.find((m) => m.id === id && filmable(m))
  const model = pick(mine.model) ?? pick(film.model) ?? pick(catalog.defaultModelId) ?? catalog.models.find(filmable)
  if (!model) return null
  const { duration, ratios, defaultRatio, defaultResolution, maxCount } = model.capabilities
  const sharp = resolutionsOf(model)
  return {
    model: model.id,
    seconds: Math.min(duration.max, Math.max(duration.min, mine.seconds ?? duration.default)),
    ratio: [mine.ratio, film.ratio].find((r) => r && ratios.includes(r)) ?? defaultRatio,
    resolution: nearest(mine.resolution ?? film.resolution ?? defaultResolution, sharp) ?? defaultResolution,
    count: Math.min(Math.max(1, maxCount), mine.count ?? 1),
  }
}
/** 视频能放几张图:首帧、尾帧。目录还没读到按两张算。 */
export const frameRoom = (model: VideoModel | undefined): 0 | 1 | 2 => (!model ? 2 : !model.capabilities.firstFrame ? 0 : model.capabilities.lastFrame ? 2 : 1)
export const videoParams = (s: VideoSettings, frames: number): Partial<VideoParams> => ({
  model: s.model, duration: s.seconds, ratio: frames ? FOLLOW_FRAME : s.ratio, resolution: s.resolution, count: s.count,
})

// ── 给别的界面用 ──
/** 「作品」画布放进输入框的那一张(worksPick.ts 管进出,磁贴照它标「改这张」)。 */
export const placedImage = kept<Attachment>()
export function setComposerKind(sessionId: string, kind: ComposerMakeKind): void { kindOf.set(sessionId, kind) }
/** 往这条对话的输入框放一张图:图片模式当参考图,视频模式依次是首帧、尾帧。字和别的图不动。 */
export function putComposerImage(sessionId: string, image: File | Attachment): void { addDraftFile(sessionId, 'attachments', image, null) }
/** 切到视频,并把这张图放在首帧;原来的图往后排一位。 */
export function putFirstFrame(sessionId: string, image: File | Attachment): void {
  setComposerKind(sessionId, 'video')
  addDraftFile(sessionId, 'attachments', image, null)
  setDraftField(sessionId, 'attachments', (all) => (all.length > 1 ? [all[all.length - 1], ...all.slice(0, -1)] : all))
}
