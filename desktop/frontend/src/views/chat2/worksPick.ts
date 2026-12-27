/**
 * 「作品」画布和旁边输入框、分镜之间的几件事。前两样要模式声明 composer.make,「放进分镜」要 surround.desk.storyboard:
 *   - 点一张图 → 放进输入框(图片模式是「改这张」,视频模式是首帧);点别的图换掉它,点空白拿走它。
 *     只管自己放的那一张:用户加的图、已经发出去或被用户拿掉的,都不碰。
 *   - 「做成视频」:切到视频,图放首帧。「放进分镜」:加一个镜头,首帧是这张图。都只摆好,不开拍。
 */
import { useMemo, type ReactElement } from 'react'
import type { Attachment } from '../../../../../tangu-agent/src/contracts/clientTypes'
import type { Storyboard } from '../../../../../tangu-agent/src/contracts/storyboard'
import { creationTools } from '../../components/InlineFiles'
import { registerMessages, translate } from '../../i18n'
import { changeStoryboard } from '../../services/backendService'
import { targetForSession } from '../../services/engine/targets'
import { notifyApp } from '../../stores/notificationStore'
import { placedImage, putComposerImage, setComposerKind } from './composerMake'
import { removeDraftFile } from './composerUploads'
import { setDraftField, useComposerDrafts } from './composerDrafts'
import { useMakeKind } from './MakeRow'
import { useModeRender } from './useModeRender'
import { say } from './VideoCards'
import { freshVideoTickets, quoteTicket, takeBoard, videosOf } from './videoTickets'

registerMessages({
  'works.toStoryboard.done': { zh: '已放进分镜，成为最后一个镜头。', en: 'Added to the storyboard as the last shot.' },
  'works.toStoryboard.already': { zh: '这张图已经在分镜里了。', en: 'This image is already in the storyboard.' },
})

type StudioImage = Parameters<typeof creationTools.imageAttachment>[0]
/** 画布替输入框放进去的那一张。`attachment` 已经不在草稿里 = 用户发了它或拿掉了它,不再管。 */
interface Placed { attachment: Attachment; id: string; look: string }
const placed = new Map<string, Placed>()
const managed = (sid: string): Placed | undefined => {
  const p = placed.get(sid)
  return p && useComposerDrafts.getState()[sid]?.attachments.includes(p.attachment) ? p : undefined
}
/** 同一张图、同样的裁切和调整。 */
const lookOf = (i: StudioImage): string => JSON.stringify([i.id, i.crop ?? null, i.rotation || 0, !!i.flipX, !!i.flipY, i.brightness, i.contrast, i.saturation])

/** 每次点选加一:图还在编码时又点了别的,先点的那张作废。 */
const turns = new Map<string, number>()
const nextTurn = (sid: string): number => { const n = (turns.get(sid) ?? 0) + 1; turns.set(sid, n); return n }

const at = (sid: string, attachment: Attachment, index: number): void => setDraftField(sid, 'attachments', (all) => {
  if (all.indexOf(attachment) === index) return all
  const rest = all.filter((a) => a !== attachment)
  return [...rest.slice(0, index), attachment, ...rest.slice(index)]
})

/** 放进输入框。false = 这期间又点了别的。`first`:放到最前(首帧)。换掉旧的那张时坐它的位置。 */
export async function placeImage(sid: string, image: StudioImage, first: boolean): Promise<boolean> {
  const turn = nextTurn(sid), have = managed(sid)
  if (have?.look === lookOf(image)) { if (first) at(sid, have.attachment, 0); return true }
  const attachment = await creationTools.imageAttachment(image)
  if (turns.get(sid) !== turn) return false
  swapIn(sid, image, attachment, first)
  return true
}
function swapIn(sid: string, image: StudioImage, attachment: Attachment, first: boolean): void {
  const old = managed(sid)
  const where = old ? useComposerDrafts.getState()[sid].attachments.indexOf(old.attachment) : -1
  putComposerImage(sid, attachment)
  placed.set(sid, { attachment, id: image.id, look: lookOf(image) })
  placedImage.set(sid, attachment)
  if (old) removeDraftFile(sid, 'attachments', old.attachment)
  if (first) at(sid, attachment, 0)
  else if (old) at(sid, attachment, where)
}
export function takeBack(sid: string): void {
  nextTurn(sid)
  const old = managed(sid)
  placed.delete(sid)
  placedImage.set(sid, undefined)
  if (old) removeDraftFile(sid, 'attachments', old.attachment)
}
/** 画布上改了裁切这类:输入框里那张跟着换,位置不变。不算一次点选。 */
export async function followImage(sid: string, images: readonly StudioImage[]): Promise<void> {
  const have = managed(sid), now = have && images.find((i) => i.id === have.id)
  if (!now || lookOf(now) === have.look) return
  const turn = turns.get(sid), before = have.look
  have.look = lookOf(now) // 同一次改动只编码一遍
  const attachment = await creationTools.imageAttachment(now).catch((e) => { if (have.look === lookOf(now)) have.look = before; throw e })
  if (turns.get(sid) === turn && managed(sid) === have && have.look === lookOf(now)) swapIn(sid, now, attachment, false)
}
export async function makeVideoOf(sid: string, image: StudioImage): Promise<void> {
  if (await placeImage(sid, image, true)) setComposerKind(sid, 'video')
}

/** 对话 + 图 → 它的镜头。连着点只加一个;那个镜头被删掉以后再点,照常再加。 */
const shots = new Map<string, string>()
const adding = new Set<string>()
const boardOf = (sid: string): Storyboard | null => { const { board } = videosOf(sid); return board && 'shots' in board ? board : null }
/** `adding` = 上一次点的还没加完,这一次什么都没做。 */
export async function addToStoryboard(sid: string, plugins: readonly string[], image: StudioImage): Promise<'added' | 'already' | 'adding'> {
  const key = `${sid}|${lookOf(image)}`
  if (adding.has(key)) return 'adding'
  const shot = shots.get(key)
  if (shot && boardOf(sid)?.shots.some((s) => s.id === shot)) return 'already'
  adding.add(key)
  try {
    const picture = await creationTools.imageAttachment(image)
    const target = targetForSession(sid)
    const change = (c: Parameters<typeof changeStoryboard>[3]): Promise<Storyboard> => changeStoryboard(target, sid, plugins, c).then((r) => r.storyboard, (e) => {
      const latest = (e as { storyboard?: Storyboard }).storyboard
      if (latest) takeBoard(sid, latest)
      throw e
    })
    // 和用户自己加一个空镜头是同一步,再把首帧放上去
    const board = await change({ do: 'add' })
    const added = board.shots[board.shots.length - 1]
    await freshVideoTickets(sid) // 单子和分镜一起读回来,别让它先当成一张零散的单子露一下
    takeBoard(sid, board)
    try {
      await quoteTicket(sid, added.cards[0], { first_frame: { data: `data:${picture.mimeType};base64,${picture.data}`, name: picture.name } })
    } catch (e) {
      // 没放上首帧:空镜头不留。用户在这期间给它起了名字或写了描述就留着
      await freshVideoTickets(sid).catch(() => {})
      const now = boardOf(sid)?.shots.find((s) => s.id === added.id)
      if (JSON.stringify(now) === JSON.stringify(added) && !videosOf(sid).tickets.find((x) => x.id === added.cards[0])?.prompt) {
        await change({ do: 'remove', shot: added.id, cards: added.cards }).then((b) => takeBoard(sid, b), () => {})
        await freshVideoTickets(sid).catch(() => {})
      }
      throw e
    }
    shots.set(key, added.id)
    return 'added'
  } finally { adding.delete(key) }
}

/** 「作品」画布拿到的几件事;模式没声明的那件没有。 */
export interface WorksPick {
  /** 单击选中了一张图;null = 点了空白。点视频和别的元素不调用。 */
  pick?(image: StudioImage | null): void
  follow?(images: readonly StudioImage[]): void
  film?(image: StudioImage): void
  toStoryboard?(image: StudioImage): Promise<void>
}
const failed = (e: unknown): void => { notifyApp({ text: say(e), level: 'error' }) }
function useWorksPick(sessionId: string): WorksPick | undefined {
  const { modeId, desk, composer } = useModeRender(sessionId)
  const { kinds, kind } = useMakeKind(sessionId, composer?.make)
  const film = !!kinds?.includes('video'), on = !!kinds?.length, storyboard = !!desk?.storyboard
  const plugin = /^plugin:([^/]+)\//.exec(modeId)?.[1]
  return useMemo(() => (!on && !storyboard ? undefined : {
    ...(on ? {
      pick: (image: StudioImage | null) => { if (image) void placeImage(sessionId, image, kind === 'video').catch(failed); else takeBack(sessionId) },
      follow: (images: readonly StudioImage[]) => { void followImage(sessionId, images).catch(failed) },
    } : {}),
    ...(film ? { film: (image: StudioImage) => { void makeVideoOf(sessionId, image).catch(failed) } } : {}),
    ...(storyboard && plugin ? {
      toStoryboard: async (image: StudioImage) => {
        try {
          const did = await addToStoryboard(sessionId, [plugin], image)
          if (did !== 'adding') notifyApp({ text: translate(`works.toStoryboard.${did === 'added' ? 'done' : 'already'}`), level: did === 'added' ? 'success' : 'info', dedupeKey: `works-storyboard:${sessionId}` })
        } catch (e) { failed(e) }
      },
    } : {}),
  }), [sessionId, on, kind, film, storyboard, plugin])
}
/** 宿主画「作品」时套在画布外面(tanguSeam 的 TanguChatViews)。 */
export function WorksPicking({ sessionId, children }: { sessionId: string; children(pick: WorksPick | undefined): ReactElement }): ReactElement {
  return children(useWorksPick(sessionId))
}
