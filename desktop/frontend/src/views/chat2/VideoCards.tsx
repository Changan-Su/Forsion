/**
 * 拍视频:对话末尾的确认卡(VideoTicketCard)、要片子的那条消息下面的在拍 / 拍好 / 没拍成(VideoTickets)、
 * 输入框上方「N 段视频在拍」(VideoStrip)。单子的真相在引擎,这里只画和转发点击。
 *
 * 「开拍」是唯一会花钱的按钮:
 *   - 左边写着预计,没报价、正在重新报、余额不够时按不动;换上来或预计变了的头 350ms 也按不动。
 *   - 回车不算点,脚本模拟的点击也不算(@lcl/components 的 userPress)。点下去时带着屏幕上那份报价的 id,云端发现扣法变了会拒绝并给新报价,卡更新后要再点一次。
 *   - 「再来一条」「改一改」「接着拍下一段」都只是再出一张卡。
 *
 * 分镜页里的两样(ctx.media):一个镜头(VideoShot,描述和下面那行由宿主画,画面和标题是插件的),
 * 和主按钮那一行(VideoBoardBar:整片设置、总预计、「先拍第 1 个」「拍剩下的 N 个」)。一次拍几张的规矩在 videoBoard.ts。
 */
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { ArrowDown, ChevronDown, CircleAlert, Clapperboard, Play, RefreshCw, RotateCcw, SlidersHorizontal, StepForward, X } from 'lucide-react'
import { openMenu, reducedMotion, type SheetMenu } from '@lcl/engine'
import { followsFilm, type StoryboardFilm, type StoryboardView } from '../../../../../tangu-agent/src/contracts/storyboard'
import { FOLLOW_FRAME, type VideoClipView, type VideoEstimate, type VideoOption, type VideoParams, type VideoQuote, type VideoTicket } from '../../../../../tangu-agent/src/contracts/videoTickets'
import { registerMessages, translate, useI18n } from '../../i18n'
import { ChoiceDeck } from '../../components/ChoiceRows'
import { saveVideoClip, videoTicketFile } from '../../services/backendService'
import { publishAccountQuota } from '../../services/accountQuota'
import { targetForSession } from '../../services/engine/targets'
import { notifyApp } from '../../stores/notificationStore'
import { useUserPress } from '@lcl/components'
import { useQuotaView } from '../../tangu/quotaCap'
import { pointsAutoDeductAvailable, recoverPointsState, setPointsAutoDeduct } from '../../tangu/pointsAutoDeduct'
import {
  actOnTicket, deriveTicket, isOpen, isChanging, isShooting, keepMine, mineOf, mineSees, mineUnsaved, quoteFailed, quoteFreshMs, quoteOf, quoteTicket, refreshVideoTickets, saveMine, shootTicket, shotOnScreen, startsChanging, takePress, takeTheirs,
  takeWriteFirst, useSessionVideos, useTicketQuote, useVideosVersion, videosOf, writeMine, type Press,
} from './videoTickets'
import { batchOf, boardShots, planBoard, pressed, shootBoard, totalOf, type Batch } from './videoBoard'
import './videoCards.css'

registerMessages({
  'video.kind': { zh: '拍视频', en: 'Video' },
  'video.why': { zh: '你点开拍才开始', en: 'Nothing is filmed until you press Film' },
  'video.revised': { zh: '按你说的改了{what}', en: 'Changed as you asked: {what}' },
  'video.list.sep': { zh: '、', en: ', ' },
  'video.list.and': { zh: '和', en: ' and ' },
  'video.field.prompt': { zh: '描述', en: 'description' },
  'video.field.model': { zh: '模型', en: 'model' },
  'video.field.duration': { zh: '时长', en: 'length' },
  'video.field.ratio': { zh: '画幅', en: 'aspect ratio' },
  'video.field.resolution': { zh: '清晰度', en: 'resolution' },
  'video.field.count': { zh: '条数', en: 'number of clips' },
  'video.field.audio': { zh: '声音', en: 'sound' },
  'video.field.firstFrame': { zh: '首帧', en: 'first frame' },
  'video.field.lastFrame': { zh: '尾帧', en: 'last frame' },
  'video.fromChild': { zh: '「{title}」要的', en: 'Requested by “{title}”' },
  'video.fromChildUntitled': { zh: '子会话要的', en: 'Requested by a side conversation' },
  'video.shoot': { zh: '开拍', en: 'Film' },
  'video.starting': { zh: '正在开拍…', en: 'Starting…' },
  'video.dismiss': { zh: '不拍了', en: 'Not now' },
  'video.editPrompt': { zh: '改描述', en: 'Edit the description' },
  'video.theirs': { zh: 'Agent 把描述改成了：', en: 'The agent changed the description to:' },
  'video.theirs.use': { zh: '换成这个', en: 'Use this' },
  'video.theirs.keep': { zh: '留着我写的', en: 'Keep mine' },
  'video.formEmpty': { zh: '描述画面和镜头怎么动', en: 'Describe the scene and how the camera moves' },
  'video.inStoryboard': { zh: '视频卡 · 在分镜里', en: 'Video card · in the storyboard' },
  'video.inView': { zh: '视频卡 · 在右边', en: 'Video card · on the right' },
  'video.promptEmpty': { zh: '写一写画面和镜头怎么动', en: 'Describe the scene and how the camera moves' },
  'video.frame.first': { zh: '首帧', en: 'First frame' },
  'video.param.lastFrame': { zh: '尾帧', en: 'Last frame' },
  'video.frame.alt': { zh: '首帧画面', en: 'First frame of the video' },
  'video.param.model': { zh: '模型', en: 'Model' },
  'video.param.duration': { zh: '时长', en: 'Length' },
  'video.param.ratio': { zh: '画幅', en: 'Aspect ratio' },
  'video.param.resolution': { zh: '清晰度', en: 'Resolution' },
  'video.param.count': { zh: '条数', en: 'Number of clips' },
  'video.val.seconds': { zh: '{n} 秒', en: '{n} s' },
  'video.val.count': { zh: '{n} 条', en: '{n} clips' },
  'video.val.countOne': { zh: '1 条', en: '1 clip' },
  'video.val.follow': { zh: '画幅跟首帧', en: 'Same shape as the frame' },
  'video.est.loading': { zh: '正在算预计…', en: 'Working out the cost…' },
  'video.est.weekly': { zh: '预计用本周额度的 {p}', en: 'About {p} of your weekly quota' },
  'video.est.daily': { zh: '预计用今天额度的 {p}', en: 'About {p} of today’s quota' },
  'video.est.weeklyLow': { zh: '预计占本周额度不到 1%', en: 'Less than 1% of your weekly quota' },
  'video.est.dailyLow': { zh: '预计占今天额度不到 1%', en: 'Less than 1% of today’s quota' },
  'video.est.brief': { zh: '预计 {p}', en: 'About {p}' },
  'video.est.briefLow': { zh: '预计不到 1%', en: 'Under 1%' },
  'video.est.briefPoints': { zh: '预计 {n} 积分', en: 'About {n} points' },
  'video.est.briefBoth': { zh: '预计额度 + {n} 积分', en: 'Quota + {n} points' },
  'video.est.split': { zh: '预计用{list}', en: 'About {list}' },
  'video.est.splitWeekly': { zh: '本周额度的 {p}', en: '{p} of your weekly quota' },
  'video.est.splitDaily': { zh: '今天额度的 {p}', en: '{p} of today’s quota' },
  'video.menu.low': { zh: '不到 1%', en: 'under 1%' },
  'video.est.points': { zh: '预计 {n} 积分', en: 'About {n} points' },
  'video.est.both': { zh: '预计用完剩下的额度，再扣 {n} 积分', en: 'Uses the rest of your quota, then {n} points' },
  'video.est.short': { zh: '额度不够拍这一条', en: 'Not enough quota for this video' },
  'video.est.unpriced': { zh: '这个模型还没有定价，暂时不能拍', en: 'This model has no price yet, so it can’t be used' },
  'video.menu.points': { zh: '{n} 积分', en: '{n} points' },
  'video.menu.both': { zh: '额度 + {n} 积分', en: 'quota + {n} points' },
  'video.menu.short': { zh: '额度不够', en: 'not enough quota' },
  'video.menu.unpriced': { zh: '没有定价', en: 'no price' },
  'video.usePoints': { zh: '用积分继续', en: 'Continue with points' },
  'video.usePointsConfirm': { zh: '确认用积分继续', en: 'Confirm: continue with points' },
  'video.usePointsFail': { zh: '没能打开「用积分继续」，请稍后再试。', en: 'Couldn’t turn on “Continue with points”. Try again later.' },
  'video.viewOnly': { zh: '登录了同一个 Forsion 账号的设备才能改和开拍', en: 'Only devices signed in to the same Forsion account can change or film this' },
  'video.retryQuote': { zh: '再算一次', en: 'Try again' },
  'video.inDeck': { zh: '视频卡 · 在对话最下面', en: 'Video card · at the end of the chat' },
  'video.dismissed': { zh: '视频卡 · 不拍了', en: 'Video card · dismissed' },
  'video.cancelled': { zh: '视频已取消，没有扣', en: 'Video cancelled. Nothing was charged' },
  'video.cancelledOwn': { zh: '视频已取消', en: 'Video cancelled' },
  'video.expired': { zh: '这张视频卡放了 7 天', en: 'This video card is over 7 days old' },
  'video.putBack': { zh: '放回来', en: 'Bring it back' },
  'video.requote': { zh: '重新报价', en: 'Get a new estimate' },
  'video.wait.queued': { zh: '排队中', en: 'In line' },
  'video.wait.running': { zh: '正在拍 · {time}', en: 'Filming · {time}' },
  'video.wait.filming': { zh: '正在拍', en: 'Filming' },
  'video.wait.saving': { zh: '拍好了，正在存', en: 'Finished, saving' },
  'video.wait.many': { zh: '{n} 条 · {state}', en: '{n} clips · {state}' },
  'video.wait.trouble': { zh: '暂时联系不上，会自动接着等', en: 'Can’t reach the service right now. Still waiting' },
  'video.wait.letGo': { zh: '拍完会存在这里，照样会扣', en: 'It will be saved here when it’s done, and still counts' },
  'video.wait.letGoOwn': { zh: '拍完会存在这里', en: 'It will be saved here when it’s done' },
  'video.time.s': { zh: '{s} 秒', en: '{s}s' },
  'video.time.ms': { zh: '{m} 分 {s} 秒', en: '{m}m {s}s' },
  'video.cancel': { zh: '取消', en: 'Cancel' },
  'video.letGo': { zh: '不等了', en: 'Stop waiting' },
  'video.play': { zh: '播放', en: 'Play' },
  'video.pick': { zh: '看第 {n} 条', en: 'Show clip {n}' },
  'video.reveal': { zh: '在文件夹里显示', en: 'Show in folder' },
  'video.download': { zh: '下载', en: 'Download' },
  'video.edit': { zh: '改一改', en: 'Change it' },
  'video.next': { zh: '接着拍下一段', en: 'Film the next part' },
  'video.again': { zh: '再来一条', en: 'Another take' },
  'video.cantPlay': { zh: '这台设备放不了这段视频，点文件名打开它。', en: 'This device can’t play the video. Select the file name to open it.' },
  'video.gone': { zh: '视频文件已经不在电脑上了。', en: 'The video file is no longer on the computer.' },
  'video.notLoaded': { zh: '没读到这段视频。', en: 'Couldn’t load the video.' },
  'video.noLastFrame': { zh: '没取到最后一帧，再试一次。', en: 'Couldn’t read the last frame. Try again.' },
  'video.failed': { zh: '没拍成：{reason}', en: 'Not filmed: {reason}' },
  'video.failedOne': { zh: '有 {n} 条没拍成：{reason}', en: '{n} not filmed: {reason}' },
  'video.notCharged': { zh: '没有扣。', en: ' Nothing was charged.' },
  'video.tryAgain': { zh: '再试一次', en: 'Try again' },
  // 分镜页
  'video.only': { zh: '只拍这个', en: 'Film just this one' },
  'video.follow': { zh: '跟整片一致', en: 'Same as the film' },
  'video.film': { zh: '整片设置', en: 'Film settings' },
  'video.board.first': { zh: '先拍第 {n} 个', en: 'Film shot {n} first' },
  'video.board.rest': { zh: '拍剩下的 {n} 个', en: 'Film the other {n}' },
  'video.board.last': { zh: '拍剩下的 1 个', en: 'Film the last one' },
  'video.board.wait': { zh: '第一个拍好再拍剩下的', en: 'The rest can follow once the first is done' },
  'video.board.each': { zh: '预计写在每个镜头旁边', en: 'The cost is next to each shot' },
  'video.board.noPrice': { zh: '有 {n} 个镜头没算出预计', en: 'No estimate yet for {n} of the shots' },
  'video.board.short': { zh: '另有 {n} 个现在拍不了', en: '{n} more can’t be filmed now' },
  'video.board.unsaved': { zh: '有改动还没存好', en: 'A change is not saved yet' },
  'video.board.choose': { zh: '有描述要你选一版', en: 'Choose which description to keep first' },
  'video.board.holding': { zh: '首帧还在放上去', en: 'A first frame is still being added' },
  'video.board.hidden': { zh: '有镜头没显示出来', en: 'Some shots are not on the page' },
  'video.board.overWeekly': { zh: '预计超过本周额度的 100%，可能拍不完这 {n} 个', en: 'Estimated at over 100% of this week’s quota, so all {n} may not fit' },
  'video.board.overDaily': { zh: '预计超过今天额度的 100%，可能拍不完这 {n} 个', en: 'Estimated at over 100% of today’s quota, so all {n} may not fit' },
  'video.board.sent': { zh: '先拍了 {n} 个，还剩 {m} 个。', en: '{n} started, {m} left. ' },
  'video.board.none': { zh: '还没开拍，{m} 个都留着。', en: 'Nothing was filmed. All {m} are still here. ' },
  'video.board.why': { zh: '第 {list} 个：{why}', en: 'Shot {list}: {why}' },
  'video.board.started': { zh: '先拍了 {n} 个。', en: '{n} started. ' },
  'video.board.unsure': { zh: '第 {n} 个还没得到回音，正在接着问；后面的先没拍。', en: 'No reply yet for shot {n}. Still asking; the ones after it were not filmed. ' },
  'video.err.shotChanged': { zh: '刚被改过，看一眼再拍。', en: 'It just changed. Check it before filming.' },
  'video.err.away': { zh: '你离开了这条对话，没有接着拍。', en: 'You left this chat, so it was not filmed.' },
  'video.err.hidden': { zh: '有镜头没显示出来，先不拍。', en: 'Some shots are not on the page, so nothing was filmed.' },
  'video.err.params_gone': { zh: '这一档现在拍不了，展开这个镜头换一个。', en: 'This setting isn’t available now. Open the shot to pick another.' },
  'video.err.late': { zh: '等得太久，没有接着拍。', en: 'It took too long, so it was not filmed.' },
  'video.strip': { zh: '{n} 段视频在拍', en: '{n} videos filming' },
  'video.stripOne': { zh: '1 段视频在拍', en: '1 video filming' },
  // 原因:引擎 / 云端给的机器码 → 一句人话。没列的用对方的原话
  'video.why.content_rejected': { zh: '内容没有通过模型厂商的审核。', en: 'the model provider rejected the content.' },
  'video.why.upstream_busy': { zh: '模型厂商现在太忙。', en: 'the model provider is busy.' },
  'video.why.upstream_failed': { zh: '模型厂商那边出错了。', en: 'the model provider ran into an error.' },
  'video.why.timeout': { zh: '等太久，厂商一直没拍完。', en: 'the provider took too long.' },
  'video.why.submit_unknown': { zh: '开拍时断线了，不确定厂商有没有收到。', en: 'the connection dropped while starting, so it’s unclear whether the provider received it.' },
  'video.why.storage_failed': { zh: '片子没能存到云端。', en: 'the video couldn’t be stored in the cloud.' },
  'video.why.save_failed': { zh: '片子没能存到这台电脑。', en: 'the video couldn’t be saved to this computer.' },
  'video.why.withDetail': { zh: '{reason}（{detail}）', en: '{reason} ({detail})' },
  'video.err.quote_expired': { zh: '预计已经更新，看一眼再拍。', en: 'The estimate was updated. Check it before filming.' },
  'video.err.quote_changed': { zh: '这一条的扣法变了，看一眼新的预计再拍。', en: 'This will be charged differently now. Check the new estimate before filming.' },
  'video.err.changed': { zh: '这张卡刚被改过，看一眼再拍。', en: 'The card just changed. Check it before filming.' },
  'video.err.not_draft': { zh: '这张卡已经处理过了。', en: 'This card has already been handled.' },
  'video.err.model_unavailable': { zh: '这个模型现在用不了，换一个。', en: 'This model isn’t available right now. Pick another one.' },
  'video.err.too_many_active': { zh: '同时在拍的太多了，等拍好几条再来。', en: 'Too many videos are filming. Wait for some to finish.' },
  'video.err.quota_unknown': { zh: '读不到额度，先不拍。稍后再试。', en: 'Couldn’t read your quota, so nothing was filmed. Try again later.' },
  'video.err.storage_unavailable': { zh: '云端现在存不了视频，先不拍。', en: 'The cloud can’t store videos right now, so nothing was filmed.' },
  'video.err.signed_out': { zh: '登录 Forsion 账号后才能拍。', en: 'Sign in to your Forsion account to film.' },
  'video.err.press_required': { zh: '没收到你按的这一下，没有拍，也没有扣。再按一次，还不行就重新打开 Forsion。', en: 'Your press didn’t get through, so nothing was filmed or charged. Press again. If it keeps happening, reopen Forsion.' },
  'video.err.app_outdated': { zh: '电脑上的 Forsion 太旧，拍不了视频。在电脑上更新后再拍。', en: 'Forsion on the computer is too old to film videos. Update it there first.' },
  'video.err.frame_missing': { zh: '首帧或尾帧的图读不到了，让 Agent 换一张。', en: 'The first or last frame can’t be read. Ask the agent for another one.' },
  'video.err.bad_frame': { zh: '这个模型收不了首帧或尾帧的图，换一张 10 MB 以内的 PNG 或 JPEG。', en: 'This model can’t use the first or last frame. Pick a PNG or JPEG of 10 MB or less.' },
  'video.err.unreachable': { zh: '连不上视频服务，检查网络后再试。', en: 'Couldn’t reach the video service. Check your connection and try again.' },
  'video.err.prompt_too_long': { zh: '描述太长了。', en: 'The description is too long.' },
  'video.err.busy': { zh: '这张卡正在被改，再试一次。', en: 'The card is being changed. Try again.' },
})
const ALIAS: Record<string, string> = { quote_mismatch: 'quote_expired', price_missing: 'model_unavailable', forbidden: 'signed_out', stale: 'busy' }

type Tr = (k: string, v?: Record<string, unknown>) => string
const known = (key: string): string | null => { const s = translate(key); return s !== key ? s : null }
export const say = (e: unknown): string => {
  const { code, message } = e as { code?: string; message?: string }
  return (code && known(`video.err.${ALIAS[code] ?? code}`)) || message || String(e)
}
/** 没拍成的原因。厂商拒了 / 出错时把它的原话带上,用户才知道改哪里。 */
function reasonOf(e: { code: string; message: string } | undefined): string {
  const s = e && known(`video.why.${e.code}`)
  if (!e || !s) return e?.message || known('video.why.upstream_failed') || ''
  return e.message && (e.code === 'content_rejected' || e.code === 'upstream_failed') ? translate('video.why.withDetail', { reason: s, detail: e.message.slice(0, 160) }) : s
}
const surface = (e: unknown): void => { notifyApp({ text: say(e), level: 'error' }) }

export const seconds = (n: number, t: Tr): string => t('video.val.seconds', { n })
export const clips = (n: number, t: Tr): string => (n === 1 ? t('video.val.countOne') : t('video.val.count', { n }))
export const sharpness = (r: string): string => r.replace(/k$/, 'K')
const percent = (e: { percent: number; underOne: boolean }, t: Tr): string => (e.underOne ? t('video.menu.low') : `${e.percent}%`)
/** 卡左下那句。不限额度、用自己的 Key:不写。 */
export function estimateText(e: VideoEstimate, t: Tr): string {
  switch (e.source) {
    case 'quota': return t(`video.est.${e.period}${e.underOne ? 'Low' : ''}`, { p: percent(e, t) })
    case 'points': return t('video.est.points', { n: e.points })
    case 'quota_points': return t('video.est.both', { n: e.points })
    case 'insufficient': return t('video.est.short')
    case 'unpriced': return t('video.est.unpriced')
    default: return ''
  }
}
/** 镜头卡上的短写法:一排镜头各写各的,周期只写在最上面那句总预计里。全句在 title。 */
function estimateBrief(e: VideoEstimate, t: Tr): string {
  switch (e.source) {
    case 'quota': return e.underOne ? t('video.est.briefLow') : t('video.est.brief', { p: `${e.percent}%` })
    case 'points': return t('video.est.briefPoints', { n: e.points })
    case 'quota_points': return t('video.est.briefBoth', { n: e.points })
    default: return estimateText(e, t)
  }
}
/** 总预计。扣法或周期不同的分开写,不合成一个数。 */
export function totalText(all: VideoEstimate[], t: Tr): string {
  const total = totalOf(all)
  if ('each' in total) return t('video.board.each')
  const over = total.parts.find((e) => e.source === 'quota' && e.percent > 100) // 每张各自按同一份额度问的价,加起来可能放不下
  if (over?.source === 'quota') return t(over.period === 'weekly' ? 'video.board.overWeekly' : 'video.board.overDaily', { n: all.length })
  if (total.parts.length < 2) return total.parts.map((e) => estimateText(e, t)).join('')
  return t('video.est.split', { list: total.parts.map((e) => (e.source === 'quota' ? t(e.period === 'weekly' ? 'video.est.splitWeekly' : 'video.est.splitDaily', { p: percent(e, t) }) : estimateShort(e, t))).join(' + ') })
}
/** 菜单每一档行尾的短写法。 */
export function estimateShort(e: VideoEstimate | null, t: Tr): string {
  switch (e?.source) {
    case 'quota': return percent(e, t)
    case 'points': return t('video.menu.points', { n: e.points })
    case 'quota_points': return t('video.menu.both', { n: e.points })
    case 'insufficient': return t('video.menu.short')
    case 'unpriced': return t('video.menu.unpriced')
    default: return ''
  }
}
/** 用自己的 Key 拍的:厂商收没收他的钱我们不知道,不写「没有扣」。价目表里没有价格 = 自带 Key;模型不在表里 = 不知道,也不写。 */
const billedByUs = (sessionId: string, ticket: VideoTicket): boolean => !!videosOf(sessionId).models.find((m) => m.id === ticket.params.model)?.priced

/** 单子的图 / 片子 → blob 地址。换图时旧的先留着,新的到了再换。 */
function useTicketFile(sessionId: string, id: string, file: Parameters<typeof videoTicketFile>[2] | null, version = ''): { src: string | null; error: unknown } {
  const [got, setGot] = useState<{ src: string | null; error: unknown }>({ src: null, error: null })
  useEffect(() => {
    if (!file) { setGot({ src: null, error: null }); return }
    let on = true
    let src: string | null = null
    void (async () => {
      try {
        const blob = await videoTicketFile(targetForSession(sessionId), id, file)
        if (!on) return
        src = URL.createObjectURL(blob)
        setGot({ src, error: null })
      } catch (error) { if (on) setGot({ src: null, error }) }
    })()
    return () => { on = false; if (src) URL.revokeObjectURL(src) }
  }, [sessionId, id, file, version])
  return got
}

// ── 确认卡 ──

/** 卡头「拍视频 ·」后面那句:Agent 刚改过就写改了哪几项。 */
export function videoWhy(ticket: VideoTicket, t: Tr): string {
  const parts = (ticket.revised ?? []).map((f) => t(`video.field.${f}`))
  if (!parts.length) return t('video.why')
  return t('video.revised', { what: parts.length === 1 ? parts[0] : parts.slice(0, -1).join(t('video.list.sep')) + t('video.list.and') + parts[parts.length - 1] })
}

export function Chip({ label, name, id, disabled, menu }: { label: string; name: string; id: string; disabled?: boolean; menu?: () => SheetMenu }) {
  const [open, setOpen] = useState(false)
  const dismiss = useRef<(() => void) | null>(null)
  useEffect(() => () => dismiss.current?.(), [])
  if (!menu) return <button type="button" className="t2v-btn soft" data-video-param={id} data-fixed="" disabled title={name}><span>{label}</span></button>
  return (
    <button
      type="button" className="t2v-btn soft" data-video-param={id} disabled={disabled} title={name} aria-label={`${name}: ${label}`} aria-haspopup="menu" aria-expanded={open}
      onClick={(e) => {
        if (open) { dismiss.current?.(); return }
        const el = e.currentTarget, r = el.getBoundingClientRect()
        setOpen(true)
        dismiss.current = openMenu({ menu: menu(), x: r.left, y: r.bottom + 4, trigger: el, align: 'start', prefer: 'above', className: 'ctx-video-param', onClose: () => { dismiss.current = null; setOpen(false) } })
      }}
    ><span>{label}</span><ChevronDown size={12} aria-hidden="true" /></button>
  )
}

const HOT_MS = 350
/** 描述停笔多久就存一次(form 样式)。 */
const SAVE_MS = 600
/** look 'form':摆在插件视图里的那种(ctx.media.mountVideo)。描述一直可写、边写边存,没有卡底、缩略图和「不拍了」;
 *  'shot':分镜里的一个镜头,分成描述和下面那行两块,插件用自己的格子摆;open = 展开着,描述和参数能改,收起时只读。
 *  报价、开拍和卡是同一份代码。hold:插件还在往这张单子上放东西(首帧在上传),放好之前不能拍。 */
export function VideoTicketCard({ ticket, sessionId, look = 'card', open = false, hold = false }: { ticket: VideoTicket; sessionId: string; look?: 'card' | 'form' | 'shot'; open?: boolean; hold?: boolean }) {
  const form = look !== 'card' // 用户写的字记在组件外、边写边存
  const { t } = useI18n()
  const { armed } = useContext(ChoiceDeck)
  const { models, canShoot, board } = useSessionVideos(sessionId)
  const quote = useTicketQuote(ticket)
  const frame = useTicketFile(sessionId, ticket.id, ticket.frames.first && !form ? 'frames/first' : null, ticket.frames.first?.version)
  const draft = ticket.state === 'draft' // form 里刚开拍、插件还没换上新单子的那一下不是

  // 改动排队发:连点两档时后一次在前一次的结果上改
  const chain = useRef<Promise<unknown>>(Promise.resolve())
  const [pending, setPending] = useState<Partial<VideoParams> | null>(null)
  const [asking, setAsking] = useState(0)
  const [error, setError] = useState<unknown>(null)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  // quiet = 不动预计那句(改描述、到点换报价):预计没变就什么都看不出来
  const ask = (patch: Parameters<typeof quoteTicket>[2] = {}, quiet = false): Promise<boolean> => {
    if (!quiet) setAsking((n) => n + 1)
    const settled = Object.keys(patch).length ? startsChanging(ticket.id) : null
    const run = chain.current.then(() => quoteTicket(sessionId, ticket.id, patch, undefined, look === 'shot' && !open)).then(() => { if (alive.current) setError(null); return true }, (e) => {
      if (alive.current) setError(e)
      if (['not_draft', 'ticket_not_found'].includes((e as { code?: string }).code ?? '')) void refreshVideoTickets(sessionId)
      return false
    })
    chain.current = run
    void run.then(() => { settled?.(); if (alive.current && !quiet) setAsking((n) => n - 1) })
    return run
  }
  useEffect(() => { if (!asking) setPending(null) }, [asking])
  const askNow = useRef(ask)
  askNow.current = ask
  // 没有对得上这个版本的报价(刚出卡、别处改过):自己去报。失败停在原地给「再算一次」,不循环
  const needsQuote = draft && canShoot && !quote
  useEffect(() => { if (needsQuote) void askNow.current() }, [needsQuote, ticket.rev, open])
  useEffect(() => {
    if (!quote?.quote) return
    const renew = (): void => { if (document.visibilityState === 'hidden') document.addEventListener('visibilitychange', renew, { once: true }); else void askNow.current({}, true) }
    const timer = setTimeout(renew, quoteFreshMs(ticket))
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', renew) }
  }, [quote]) // eslint-disable-line react-hooks/exhaustive-deps

  // ── 描述 ──
  const [local, setText] = useState<string | null>(() => (!form && canShoot && takeWriteFirst(ticket.id) ? ticket.prompt : null))
  useEffect(() => { if (look === 'shot' && open && canShoot && takeWriteFirst(ticket.id)) area.current?.focus({ preventScroll: true }) }, [look, open, canShoot, ticket.id])
  useEffect(() => { if (look === 'shot' && !open && mineOf.get(ticket.id)?.theirs === null) void saveNow.current() }, [look, open, ticket.id]) // 收起时正写着:存下,拍的就是收起后看见的这版
  // form:一直可写,边写边存。写的字记在组件外(videoTickets.ts 的 mineOf)
  const mine = mineOf.use(ticket.id)
  const theirs = form ? mine?.theirs ?? null : null
  const text = form ? mine?.text ?? ticket.prompt : local
  const [saving, setSaving] = useState<string | null>(null)
  const area = useRef<HTMLTextAreaElement>(null)
  const editing = text !== null
  const prompt = (editing ? text : saving ?? ticket.prompt).trim()
  useLayoutEffect(() => {
    const el = area.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [text, open])
  useEffect(() => {
    const el = area.current
    if (form || !editing || !el) return
    el.focus({ preventScroll: true })
    el.setSelectionRange(el.value.length, el.value.length)
  }, [editing]) // eslint-disable-line react-hooks/exhaustive-deps
  const save = (): Promise<boolean> => saveMine(sessionId, ticket.id, (next) => ask({ prompt: next }, true))
  const saveNow = useRef(save)
  saveNow.current = save
  useEffect(() => { if (form) mineSees(ticket) }, [form, ticket.id, ticket.prompt]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!form || !draft || theirs !== null || !mineUnsaved(mine, ticket.prompt)) return
    const timer = setTimeout(() => void saveNow.current(), SAVE_MS)
    return () => clearTimeout(timer)
  }, [form, draft, mine?.text, theirs]) // eslint-disable-line react-hooks/exhaustive-deps -- 没存上不自己重试,再写一个字、离开输入框、点开拍时再存
  useEffect(() => { if (form && !draft) mineOf.set(ticket.id, undefined) }, [form, draft, ticket.id])
  const commit = (): void => {
    if (text === null) return
    if (form) { if (theirs === null) void save(); return }
    const next = text.trim()
    setText(null)
    if (next === ticket.prompt || !next) return
    setSaving(next)
    // 没存上就把写的字放回编辑框,别丢
    void ask({ prompt: next }, true).then((ok) => { if (!alive.current) return; setSaving(null); if (!ok) setText((now) => now ?? next) })
  }
  const unsaved = useRef<string | null>(null)
  unsaved.current = !form && draft && editing && prompt && prompt !== ticket.prompt ? prompt : null
  useEffect(() => () => { // 翻到别的卡、换会话时正写着:照存
    const put = (next: string): Promise<boolean> => quoteTicket(sessionId, ticket.id, { prompt: next }).then(() => true, (e) => { surface(e); return false })
    if (unsaved.current) void put(unsaved.current)
    // Agent 的那版还没选就不替用户定,两版都记着,回来接着选
    else if (form && mineOf.get(ticket.id)?.theirs === null && videosOf(sessionId).tickets.some((x) => x.id === ticket.id && x.state === 'draft')) void saveMine(sessionId, ticket.id, put)
  }, [form, sessionId, ticket.id])

  // ── 参数 ──
  const params: VideoParams = { ...ticket.params, ...pending }
  const model = models.find((m) => m.id === params.model)
  const change = (patch: Partial<VideoParams>): void => { setPending((p) => ({ ...p, ...patch })); void ask({ params: patch }) }
  const menuOf = <T extends string | number>(title: string, options: VideoOption<T>[], label: (v: T) => string, key: keyof VideoParams) => (): SheetMenu => ({
    title,
    sections: [{ items: options.map((o) => ({
      id: String(o.value), label: label(o.value), checked: o.value === params[key], disabled: o.estimate?.source === 'unpriced', aside: estimateShort(o.estimate, t) || undefined,
      run: () => { if (o.value !== params[key]) change({ [key]: o.value }) },
    })) }],
  })
  const film: StoryboardFilm = board && 'film' in board ? board.film : {}
  const going = batchOf.use(sessionId)?.at === ticket.id // 「拍剩下的」正在交这一张:先别改
  const off = !draft || !canShoot || !quote || going
  const modelName = (id: string): string => models.find((m) => m.id === id)?.name ?? (id === ticket.params.model ? ticket.modelName : id)

  // ── 预计与开拍 ──
  const settling = asking > 0 || !!pending
  const est = !settling && quote ? quote.estimate : null
  const estKey = est ? JSON.stringify(est) : ''
  const [hotKey, setHotKey] = useState('')
  useEffect(() => { const timer = setTimeout(() => setHotKey(estKey), HOT_MS); return () => clearTimeout(timer) }, [estKey]) // 预计刚变:先让人看见,再收点击
  const [starting, setStarting] = useState(false)
  const payable = !!est && (est.source === 'own_key' || !!quote?.quote)
  const ready = draft && canShoot && armed && payable && hotKey === estKey && !!prompt && !starting && !going && !hold && theirs === null
  const shoot = async (press: Press): Promise<void> => {
    setStarting(true)
    const onScreen = JSON.stringify([prompt, ticket.params, ticket.frames])
    try {
      if (form && !(await save())) return // 没存上:不拿旧的描述去拍,原因已经写在卡上
      await chain.current // 刚写完描述就点:等它存上(描述不影响预计)
      const now = videosOf(sessionId).tickets.find((x) => x.id === ticket.id)
      const paid = now && quoteOf(now)
      if (!now || !paid || JSON.stringify(paid.estimate) !== estKey) return // 等的工夫预计变了:不算点过
      if (JSON.stringify([now.prompt, now.params, now.frames]) !== onScreen) throw Object.assign(new Error('changed'), { code: 'changed' }) // 拍的必须是点下去时屏幕上那一版
      await shootTicket(press, sessionId, now.id, now.rev, paid.quote?.id ?? null)
      if (alive.current) setError(null)
    } catch (e) {
      if (alive.current) setError(e); else surface(e)
      void refreshVideoTickets(sessionId)
    } finally { if (alive.current) setStarting(false) }
  }
  const shootButton = useUserPress(() => { if (ready) void shoot(takePress()) })
  const [leaving, setLeaving] = useState(false)
  const dismiss = (): void => { setLeaving(true); actOnTicket(sessionId, ticket.id, 'dismiss').catch((e) => { setLeaving(false); setError(e) }) }

  const refused = error ? say(error) : ticket.notice ? say(ticket.notice) : ''
  const chip = (id: 'duration' | 'count') => (id === 'duration'
    ? <Chip id="duration" name={t('video.param.duration')} label={seconds(params.duration, t)} disabled={off} menu={menuOf(t('video.param.duration'), quote?.options.duration ?? [], (n) => seconds(n, t), 'duration')} />
    : <Chip id="count" name={t('video.param.count')} label={clips(params.count, t)} disabled={off} menu={menuOf(t('video.param.count'), quote?.options.count ?? [], (n) => clips(n, t), 'count')} />)
  const chips = (
    <div className="t2v-chips">
      <Chip id="model" name={t('video.param.model')} label={modelName(params.model)} disabled={off} menu={menuOf(t('video.param.model'), quote?.options.model ?? [], modelName, 'model')} />
      {chip('duration')}
      {params.ratio === FOLLOW_FRAME
        ? <Chip id="ratio" name={t('video.param.ratio')} label={t('video.val.follow')} />
        : <Chip id="ratio" name={t('video.param.ratio')} label={params.ratio} disabled={off || !model} menu={menuOf(t('video.param.ratio'), (model?.capabilities.ratios ?? []).map((value) => ({ value, estimate: null })), (r) => r, 'ratio')} />}
      <Chip id="resolution" name={t('video.param.resolution')} label={sharpness(params.resolution)} disabled={off} menu={menuOf(t('video.param.resolution'), quote?.options.resolution ?? [], sharpness, 'resolution')} />
      {chip('count')}
    </div>
  )
  const cost = (
    <span className="t2v-est" title={look === 'shot' && est ? estimateText(est, t) : undefined} data-video-estimate={est?.source ?? ''} data-short={est?.source === 'insufficient' || undefined}>
      {!canShoot ? t('video.viewOnly') : est ? (look === 'shot' ? estimateBrief(est, t) : estimateText(est, t)) : settling || needsQuote && !error ? t('video.est.loading') : ''}
    </span>
  )
  const press = <>
    {est?.source === 'insufficient' && est.canEnablePoints && <UsePoints onOn={() => void ask()} onError={setError} />}
    {draft && !settling && !quote && !!error && <button type="button" className="t2v-btn soft" onClick={() => void ask()} data-video-requote="">{t('video.retryQuote')}</button>}
    <button
      ref={shootButton} type="button" className={look === 'shot' ? 't2v-btn soft' : 't2v-btn fill'} data-video-shoot="" disabled={!ready}
      onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault() }} // 回车不开拍(空格和鼠标算)
    >{t(starting || going ? 'video.starting' : look === 'shot' ? 'video.only' : 'video.shoot')}</button>
  </>
  const write = (
    <textarea
      ref={area} className="t2v-write" rows={2} value={text ?? ''} maxLength={5000} disabled={!draft || !canShoot || starting || going} aria-label={t('video.field.prompt')} placeholder={t('video.formEmpty')} data-video-prompt="editing"
      onChange={(e) => writeMine(ticket, e.target.value)} onBlur={commit}
      onKeyDown={(e) => { if (!e.nativeEvent.isComposing && e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); commit() } }}
    />
  )
  const twoVersions = theirs !== null && (
    <div className="t2v-theirs" role="status" data-motion="enter" data-video-theirs="">
      <span>{t('video.theirs')}</span><p>{theirs}</p>
      <button type="button" className="t2v-btn soft" onClick={() => takeTheirs(ticket.id)} data-video-theirs-use="">{t('video.theirs.use')}</button>
      <button type="button" className="t2v-btn" onClick={() => keepMine(ticket.id)} data-video-theirs-keep="">{t('video.theirs.keep')}</button>
    </div>
  )
  const why = refused && <div className="t2v-note" role="alert" data-video-note="">{refused}</div>
  const pay = <span className="t2v-pay">{prompt || est?.source === 'insufficient' || est?.source === 'unpriced' ? cost : null}{canShoot && press}</span>
  if (look === 'shot') return <>
    <ShotText why={ticket.revised?.length ? videoWhy(ticket, t) : ''} text={open ? null : prompt}>{open && write}{twoVersions}</ShotText>
    <div className="t2v-shot-foot" data-part="foot">
      {why}
      <div className="t2v-foot">
        {open
          ? <div className="t2v-chips"><FollowFilm film={film} ticket={ticket} params={params} quote={quote} disabled={off} modelName={modelName} onChange={change} />{chip('duration')}{chip('count')}</div>
          : <span className="t2v-shot-meta">{shotMeta({ ...ticket, params }, film, modelName, t)}</span>}
        {pay}
      </div>
    </div>
  </>
  if (form) return (
    <div className="t2v-form" data-video-form={ticket.id}>
      {write}
      {twoVersions}
      {why}
      <div className="t2v-foot">{chips}{pay}</div>
    </div>
  )
  return (
    <div className="t2v-card" data-video-card={ticket.id}>
      <div className="t2v-main">
        {frame.src && <span className="t2v-thumb"><img src={frame.src} alt={t('video.frame.alt')} draggable={false} /><span className="t2v-badge">{t('video.frame.first')}</span></span>}
        {!frame.src && ticket.frames.first && <span className="t2v-thumb" />}
        <div className="t2v-col">
          {editing
            ? <textarea
                ref={area} className="t2v-prompt" rows={1} value={text} maxLength={5000} aria-label={t('video.editPrompt')} placeholder={t('video.promptEmpty')} data-video-prompt="editing"
                onChange={(e) => setText(e.target.value)} onBlur={commit}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return
                  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setText(null) }
                  else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); commit() }
                }}
              />
            : canShoot
              ? <button type="button" className="t2v-prompt" data-video-prompt="" data-empty={prompt ? undefined : ''} title={t('video.editPrompt')} onClick={() => setText(prompt)}>{prompt || t('video.promptEmpty')}</button>
              : <div className="t2v-prompt" data-video-prompt="">{prompt}</div>}
          {chips}
        </div>
      </div>
      {refused && <div className="t2v-note" role="alert" data-video-note="">{refused}</div>}
      <div className="t2v-foot">
        {cost}
        {canShoot && <>
          <button type="button" className="t2v-btn" disabled={starting || leaving} onClick={dismiss} data-video-dismiss="">{t('video.dismiss')}</button>
          {press}
        </>}
      </div>
    </div>
  )
}

/** 额度不够、又没开「用积分继续」:两下打开它(和额度提醒条同一姿势),然后重新报价。这台设备开不了就不给按钮。 */
function UsePoints({ onOn, onError }: { onOn: () => void; onError: (e: unknown) => void }) {
  const { t } = useI18n()
  const quota = useQuotaView(true)
  const [sure, setSure] = useState(false)
  const [busy, setBusy] = useState(false)
  const enable = async (): Promise<void> => {
    if (!sure) { setSure(true); return }
    setBusy(true)
    try {
      const r = await setPointsAutoDeduct(true, quota)
      const on = r.ok ? r : r.reason === 'unknown' ? await recoverPointsState() : null
      if (on?.ok) { publishAccountQuota(on.quota); onOn() }
      else if (r.ok || (r.reason !== 'busy' && r.reason !== 'stale')) onError(new Error((!r.ok && r.reason === 'failed' && r.detail) || t('video.usePointsFail')))
    } catch (e) { onError(e) } finally { setBusy(false); setSure(false) }
  }
  const press = useUserPress(() => void enable())
  if (!pointsAutoDeductAvailable(quota)) return null
  return <button ref={press} type="button" className="t2v-btn soft" disabled={busy} data-video-points={sure ? 'confirm' : ''}>{t(sure ? 'video.usePointsConfirm' : 'video.usePoints')}</button>
}

// ── 消息里 ──

/** 没拍的单子这会儿摆在模式自己的视图里(`composer.ticket: 'view'`,而且那个视图正看得见):消息里那一行改写「在右边」。ChatView 给。 */
export const TicketsInModeView = createContext(false)
/** 模式把分镜放在 Agent Desk 上(surround.desk.storyboard):排进分镜的没拍的单子不在对话末尾,消息里那一行点了打开分镜。ChatView 给。 */
export const TicketsInStoryboard = createContext<{ cards: ReadonlySet<string>; open(): void } | null>(null)

/** 这条消息下面的单子(videosOf(sid).places 指到它的那几张)。没有就什么都不画。 */
export function VideoTickets({ messageId, sessionId, onJump }: { messageId: string; sessionId: string; onJump?: () => void }) {
  const { tickets, places } = useSessionVideos(sessionId)
  const storyboard = useContext(TicketsInStoryboard)
  const mine = tickets.filter((x) => places.get(x.id) === messageId)
  if (!mine.length) return null
  return <div className="t2v">{mine.map((x) => <VideoTicketView key={x.id} ticket={x} sessionId={sessionId} onJump={onJump} inStoryboard={storyboard?.cards.has(x.id) ? storyboard.open : undefined} />)}</div>
}

/** 一张单子此刻的样子:没拍 = 确认卡(给了 onJump 就只画一行、指到卡片堆),在拍 / 拍好 / 没拍成各画各的。 */
export function VideoTicketView({ ticket, sessionId, onJump, inStoryboard }: { ticket: VideoTicket; sessionId: string; onJump?: () => void; inStoryboard?: () => void }) {
  const { t } = useI18n()
  const { canShoot } = useSessionVideos(sessionId)
  const elsewhere = useContext(TicketsInModeView)
  const watched = useRef(false) // 这张单子在这里画过「在拍」:拍好时才有显影那一下
  if (isShooting(ticket)) watched.current = true
  const frame = useFirstFrame(ticket, sessionId, watched.current)
  const [busy, setBusy] = useState(false)
  const act = (what: () => Promise<void>, then?: () => void): void => {
    if (busy) return
    setBusy(true)
    void what().then(then, (e) => { surface(e); void refreshVideoTickets(sessionId) }).finally(() => setBusy(false))
  }
  const back = (label: string) => canShoot && <button type="button" className="t2-taskcard-toggle" disabled={busy} data-video-reopen="" onClick={() => act(() => actOnTicket(sessionId, ticket.id, 'reopen'), onJump)}>{t(label)}</button>
  const trace = (state: string, text: string, label?: string) => (
    <div className="t2-dim t2-tasktrace" data-video-ticket={ticket.id} data-video-state={state}><Clapperboard size={13} /><span title={text}>{text}</span>{label && back(label)}</div>
  )
  switch (ticket.state) {
    case 'draft':
      if (!isOpen(ticket)) return trace('expired', [t('video.expired'), ticket.prompt].filter(Boolean).join(' · '), 'video.requote')
      if (inStoryboard) return <button type="button" className="t2-dim t2-tasktrace t2-tasktrace-jump" data-video-ticket={ticket.id} data-video-state="draft" onClick={inStoryboard}><Clapperboard size={13} /><span>{t('video.inStoryboard')}</span></button>
      if (onJump && elsewhere) return trace('draft', t('video.inView'))
      return onJump
        ? <button type="button" className="t2-dim t2-tasktrace t2-tasktrace-jump" data-video-ticket={ticket.id} data-video-state="draft" onClick={onJump}><Clapperboard size={13} /><span>{t('video.inDeck')}</span><ArrowDown size={12} /></button>
        : <VideoTicketCard ticket={ticket} sessionId={sessionId} />
    case 'dismissed': {
      if (ticket.clips.length) return trace('cancelled', t(billedByUs(sessionId, ticket) ? 'video.cancelled' : 'video.cancelledOwn'), 'video.putBack')
      return ticket.id === ticket.anchorId ? trace('dismissed', t('video.dismissed'), 'video.putBack') : null // 派生的新卡点了不拍了:片子还在上面,不留痕
    }
    case 'failed': return (
      <div data-video-ticket={ticket.id} data-video-state="failed">
        <Failed ticket={ticket} sessionId={sessionId} />
        {canShoot && <div className="inline-set-meta"><button type="button" className="inline-set-link" disabled={busy} data-video-reopen="" onClick={() => act(() => actOnTicket(sessionId, ticket.id, 'reopen'), onJump)}><RotateCcw size={12} />{t('video.tryAgain')}</button></div>}
      </div>
    )
    default: return (
      <div className="t2v" data-video-ticket={ticket.id} data-video-state={ticket.state}>
        {ticket.clips.some((c) => c.state === 'ready') && <Finished ticket={ticket} sessionId={sessionId} canShoot={canShoot} busy={busy} act={act} onJump={onJump} frame={frame} fresh={watched.current} />}
        {isShooting(ticket) && <Waiting ticket={ticket} sessionId={sessionId} canShoot={canShoot} busy={busy} frame={frame} onLetGo={() => act(() => actOnTicket(sessionId, ticket.id, 'cancel'))} />}
        {ticket.clips.some((c) => c.state === 'failed') && <Failed ticket={ticket} sessionId={sessionId} />}
      </div>
    )
  }
}

function Failed({ ticket, sessionId }: { ticket: VideoTicket; sessionId: string }) {
  const { t } = useI18n()
  const bad = ticket.clips.filter((c) => c.state === 'failed')
  const reason = reasonOf(bad[0]?.error)
  // 存不下来 = 云端已经拍好、扣过了
  const free = billedByUs(sessionId, ticket) && bad.every((c) => c.error?.code !== 'save_failed')
  return (
    <div className="t2v-fail" role="status">
      <CircleAlert size={14} aria-hidden="true" />
      <span>{bad.length < ticket.clips.length ? t('video.failedOne', { n: bad.length, reason }) : t('video.failed', { reason })}{free ? t('video.notCharged') : ''}</span>
    </div>
  )
}

const LONG_SIDE = 372
/** 「16:9」→ 16/9;跟首帧的先按 16:9 占位,图到了按图。 */
function shapeOf(ratio: string): number {
  const [w, h] = ratio.split(':').map(Number)
  return w > 0 && h > 0 ? w / h : 16 / 9
}
// 写成 min() 而不是固定宽 + max-width:后者会把窄列的外层撑宽,画面右边被切掉
const screenStyle = (shape: number): CSSProperties => ({ width: `min(${shape >= 1 ? LONG_SIDE : Math.round(LONG_SIDE * shape)}px, 100%)`, aspectRatio: String(shape) })

function elapsed(ms: number, t: Tr): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  return s < 60 ? t('video.time.s', { s }) : t('video.time.ms', { m: Math.floor(s / 60), s: s % 60 })
}
const unfinished = (c: VideoClipView): boolean => c.state === 'queued' || c.state === 'running' || c.state === 'saving'

/** 圈里的时间:1:20。 */
const clockText = (ms: number): string => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` }
type WaitStage = 'queued' | 'running' | 'saving'

type FirstFrame = { img: HTMLImageElement; shape: number } | null
/** 在拍的单子的首帧。元素留在单子这一层:从等待换成成片时挪的是同一个元素,重新建一个会空一帧。打不开的图当没有。 */
function useFirstFrame(ticket: VideoTicket, sessionId: string, on: boolean): FirstFrame {
  const { src } = useTicketFile(sessionId, ticket.id, on && ticket.frames.first ? 'frames/first' : null, ticket.frames.first?.version)
  const [frame, setFrame] = useState<FirstFrame>(null)
  useEffect(() => {
    setFrame(null)
    if (!src) return
    const img = new Image()
    img.alt = ''
    img.draggable = false
    img.onload = () => { if (img.naturalWidth && img.naturalHeight) setFrame({ img, shape: img.naturalWidth / img.naturalHeight }) }
    img.src = src
    return () => { img.onload = null }
  }, [src])
  return frame
}

/** 在拍的单子此刻走到哪一步,一秒走一次字。says 是一行话(带时间),stage / label / clock 是进度圈用的三样。 */
function useWaiting(ticket: VideoTicket): { says: string; more: string; letGo: string | null; stage: WaitStage; label: string; clock: string } {
  const { t } = useI18n()
  const [, tick] = useState(0)
  useEffect(() => { const timer = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(timer) }, [])
  const left = ticket.clips.filter(unfinished)
  const running = left.filter((c) => c.state === 'running')
  // 从最早开始的那条算,拍完的也算在内:一条先拍好时,时间不往回跳
  const since = Math.min(...ticket.clips.map((c) => Date.parse(c.startedAt ?? '')).filter(Number.isFinite), Date.now())
  const stage: WaitStage = running.length ? 'running' : left.some((c) => c.state === 'saving') ? 'saving' : 'queued'
  const all = (state: string): string => (left.length > 1 ? t('video.wait.many', { n: left.length, state }) : state)
  return {
    says: all(stage === 'running' ? t('video.wait.running', { time: elapsed(Date.now() - since, t) }) : t(`video.wait.${stage}`)),
    stage,
    label: all(t(stage === 'running' ? 'video.wait.filming' : `video.wait.${stage}`)),
    clock: stage === 'running' ? clockText(Date.now() - since) : '',
    more: ticket.trouble ? t('video.wait.trouble') : '',
    letGo: left.some((c) => c.state !== 'saving') ? t(left.some((c) => c.state === 'queued') && !running.length ? 'video.cancel' : 'video.letGo') : null,
  }
}

/** 等片子时的画面:首帧压暗铺满(没有首帧时是两团淡光),中间一个圈。圈不代表进度,云端没有给;里面写的是已经拍了多久。 */
function Filming({ stage, label, clock = '', frame }: { stage: WaitStage; label: string; clock?: string; frame: FirstFrame }) {
  // 底下的慢动作按页面时钟对齐:等待换成成片时重新挂上,位置接着走
  const [at] = useState(() => ({ '--t2v-at': `${-Math.round(performance.now())}ms` }) as CSSProperties)
  const back = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => { if (frame) back.current?.replaceChildren(frame.img) }, [frame])
  return <>
    {frame ? <span className="t2v-frame" style={at} ref={back} aria-hidden="true" /> : <i className="t2v-mist" style={at} aria-hidden="true" />}
    <div className="t2v-filming" data-stage={stage} data-frame={frame ? '' : undefined} data-still={reducedMotion() || undefined}>
      <span className="t2v-ring">
        <svg viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="30" /><circle className="t2v-arc" cx="32" cy="32" r="30" pathLength={100} /></svg>
        {clock && <time>{clock}</time>}
      </span>
      <span role="status">{label}</span>
    </div>
  </>
}

function Waiting({ ticket, sessionId, canShoot, busy, frame, onLetGo }: { ticket: VideoTicket; sessionId: string; canShoot: boolean; busy: boolean; frame: FirstFrame; onLetGo: () => void }) {
  const { t } = useI18n()
  const { more, letGo, stage, label, clock } = useWaiting(ticket)
  return (
    <div>
      <div className="t2v-screen t2v-wait" style={screenStyle(frame?.shape ?? shapeOf(ticket.params.ratio))}>
        <Filming stage={stage} label={label} clock={clock} frame={frame} />
      </div>
      <div className="inline-set-meta">
        {more && <span>{more}</span>}
        {ticket.notWaiting
          ? <span data-video-letgo="">{t(billedByUs(sessionId, ticket) ? 'video.wait.letGo' : 'video.wait.letGoOwn')}</span>
          : canShoot && letGo && <button type="button" className="inline-set-link" disabled={busy} onClick={onLetGo} data-video-cancel=""><X size={12} />{letGo}</button>}
      </div>
    </div>
  )
}

type Loaded = { src: string | null; error: unknown }
/** 一条片子的字节。单独一个组件,条数不固定时钩子也不会错位。 */
function ClipBytes({ ticket, clip, sessionId, onLoaded }: { ticket: VideoTicket; clip: VideoClipView; sessionId: string; onLoaded: (index: number, l: Loaded) => void }) {
  const got = useTicketFile(sessionId, ticket.id, `clips/${clip.index}`, clip.file?.name)
  useEffect(() => { onLoaded(clip.index, got) }, [got]) // eslint-disable-line react-hooks/exhaustive-deps
  return null
}

function Finished({ ticket, sessionId, canShoot, busy, act, onJump, frame, fresh }: { ticket: VideoTicket; sessionId: string; frame: FirstFrame; fresh: boolean; canShoot: boolean; busy: boolean; act: (what: () => Promise<void>, then?: () => void) => void; onJump?: () => void }) {
  const { t } = useI18n()
  const ready = ticket.clips.filter((c) => c.state === 'ready')
  const [picked, setPicked] = useState<number | null>(null)
  const cur = ready.find((c) => c.index === picked) ?? ready[0]
  const [loaded, setLoaded] = useState<Record<number, Loaded>>({})
  // 显影只有一次,给整张单子拍完时露面的那条。还有别的在拍就先不来:那边的等待画面正用着首帧
  const shown = useRef(!fresh || isShooting(ticket))
  // 进了视口才取字节:翻老对话时别一口气下一串片子
  const box = useRef<HTMLDivElement>(null)
  const [seen, setSeen] = useState(false)
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined' || !box.current) { setSeen(true); return }
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setSeen(true); io.disconnect() } })
    io.observe(box.current)
    return () => io.disconnect()
  }, [])
  const { src, error } = loaded[cur.index] ?? { src: null, error: null }
  const name = cur.file?.name ?? ''
  // 成片就在这台电脑的盘上:点文件名在文件管理器里显示;别处存一份下来
  const reveal = window.tangu?.revealHostPath && targetForSession(sessionId).via === 'local' ? window.tangu.revealHostPath : undefined
  const open = (): void => {
    if (!cur.file) return
    void Promise.resolve(reveal ? reveal(cur.file.path) : saveVideoClip(targetForSession(sessionId), ticket.id, cur.index, name)).catch(surface)
  }
  const derive = (kind: 'again' | 'edit' | 'next') => act(async () => {
    if (kind !== 'next') return deriveTicket(sessionId, ticket.id, kind)
    const last = src && await lastFrameOf(src).catch(() => null)
    if (!last) throw new Error(t('video.noLastFrame'))
    return deriveTicket(sessionId, ticket.id, 'next', last)
  }, onJump)
  return (
    <div className="inline-set" ref={box}>
      {seen && ready.map((c) => <ClipBytes key={c.index} ticket={ticket} clip={c} sessionId={sessionId} onLoaded={(i, l) => setLoaded((all) => ({ ...all, [i]: l }))} />)}
      <div className="inline-set-row">
        <div className="inline-set-main"><Screen key={cur.index} ticket={ticket} sessionId={sessionId} src={src} error={error} name={name} frame={frame} fresh={!shown.current} onShown={() => { shown.current = true }} /></div>
        {ready.length > 1 && (
          <div className="inline-set-strip" role="group">
            {ready.map((c, i) => (
              <button key={c.index} type="button" className={`inline-set-thumb${c === cur ? ' is-on' : ''}`} aria-pressed={c === cur} aria-label={t('video.pick', { n: i + 1 })} onClick={() => setPicked(c.index)}>
                {loaded[c.index]?.src ? <video className="t2v-thumbvid" src={loaded[c.index].src!} muted playsInline preload="metadata" tabIndex={-1} /> : <span className="inline-set-thumb-empty" />}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="inline-set-meta">
        {ready.length > 1 && <span className="inline-set-count">{ready.indexOf(cur) + 1} / {ready.length}</span>}
        <button type="button" className="inline-set-name" title={`${name} · ${t(reveal ? 'video.reveal' : 'video.download')}`} onClick={open}>{name}</button>
        {canShoot && !isShooting(ticket) && <>
          <button type="button" className="inline-set-link" disabled={busy} data-video-derive="edit" onClick={() => derive('edit')}><SlidersHorizontal size={12} />{t('video.edit')}</button>
          <button type="button" className="inline-set-link" disabled={busy || !src} data-video-derive="next" onClick={() => derive('next')}><StepForward size={12} />{t('video.next')}</button>
          <button type="button" className="inline-set-link" disabled={busy} data-video-derive="again" onClick={() => derive('again')}><RefreshCw size={12} />{t('video.again')}</button>
        </>}
      </div>
    </div>
  )
}

/** fresh = 刚在这里画过等待的画面:字节取到之前接着画它,第一帧到了再由虚变清。翻老对话时没有这一下。 */
function Screen({ ticket, sessionId, src, error, name, frame, fresh, onShown }: { ticket: VideoTicket; sessionId: string; src: string | null; error: unknown; name: string; frame: FirstFrame; fresh: boolean; onShown: () => void }) {
  const { t } = useI18n()
  const [reveal, setReveal] = useState<'wait' | 'play' | null>(() => (fresh ? 'wait' : null))
  const poster = useTicketFile(sessionId, ticket.id, ticket.frames.first && !reveal && !src ? 'frames/first' : null, ticket.frames.first?.version)
  const [shape, setShape] = useState(() => (fresh && frame?.shape) || shapeOf(ticket.params.ratio))
  const [length, setLength] = useState(ticket.params.duration)
  const [started, setStarted] = useState(false)
  const [broken, setBroken] = useState(false)
  const video = useRef<HTMLVideoElement>(null)
  const settle = (): void => { setReveal(null); onShown() }
  // 片子到手了,第一帧的事件却一直没来:直接露出来,别让它和播放按钮一直藏着
  useEffect(() => {
    if (!reveal || !src) return
    const timer = setTimeout(settle, 4000)
    return () => clearTimeout(timer)
  }, [reveal, src]) // eslint-disable-line react-hooks/exhaustive-deps
  if (error || broken) return <div className="t2v-fail"><CircleAlert size={14} aria-hidden="true" /><span>{broken ? t('video.cantPlay') : (error as { status?: number })?.status === 404 ? t('video.gone') : t('video.notLoaded')}</span></div>
  return (
    <div className={`t2v-screen${reveal ? ' t2v-wait' : ''}`} style={screenStyle(shape)}>
      {reveal && <Filming stage="saving" label={t('video.wait.saving')} frame={frame} />}
      {src
        ? <video
            ref={video} src={src} playsInline controls={started} preload={reveal ? 'auto' : 'metadata'} aria-label={name} data-video-player="" data-reveal={reveal ?? undefined}
            onLoadedData={() => setReveal((r) => (r === 'wait' ? 'play' : r))}
            onAnimationEnd={settle}
            onLoadedMetadata={(e) => { const v = e.currentTarget; if (v.videoWidth && v.videoHeight) setShape(v.videoWidth / v.videoHeight); if (Number.isFinite(v.duration)) setLength(v.duration) }}
            onError={() => setBroken(true)}
          />
        : !reveal && poster.src && <img src={poster.src} alt="" draggable={false} onLoad={(e) => { const { naturalWidth: w, naturalHeight: h } = e.currentTarget; if (w && h) setShape(w / h) }} />}
      {src && !started && !reveal && <>
        <button type="button" className="t2v-play" aria-label={t('video.play')} data-video-play="" onClick={() => { setStarted(true); void video.current?.play().catch(() => { /* 浏览器不让自动放:控件已经露出来了 */ }) }}><Play size={16} /></button>
        <span className="t2v-badge">{`${Math.floor(Math.round(length) / 60)}:${String(Math.round(length) % 60).padStart(2, '0')}`}</span>
      </>}
    </div>
  )
}

/** 片子的最后一帧,当下一段的首帧。 */
async function lastFrameOf(src: string): Promise<string> {
  const v = document.createElement('video')
  const on = (type: string): Promise<void> => new Promise((ok, no) => {
    const timer = setTimeout(() => no(new Error('timeout')), 10_000)
    v.addEventListener(type, () => { clearTimeout(timer); ok() }, { once: true })
    v.addEventListener('error', () => { clearTimeout(timer); no(new Error('decode')) }, { once: true })
  })
  v.muted = true
  v.preload = 'auto'
  const data = on('loadeddata')
  v.src = src
  await data
  const seeked = on('seeked')
  v.currentTime = Math.max(0, v.duration - 0.05)
  await seeked
  const c = document.createElement('canvas')
  c.width = v.videoWidth
  c.height = v.videoHeight
  c.getContext('2d')!.drawImage(v, 0, 0)
  v.removeAttribute('src')
  return c.toDataURL('image/jpeg', 0.92)
}

// ── 分镜页 ──

/** 镜头的描述那一块。text = 收起时只读的那版(拍的就是它);展开时里面是能写的框。 */
function ShotText({ why, text, children }: { why: string; text: string | null; children?: ReactNode }) {
  const { t } = useI18n()
  return (
    <div className="t2v-shot-text" data-part="text">
      {why && <div className="t2v-placed-why">{why}</div>}
      {text !== null && <p className="t2v-shot-prompt" data-video-prompt="" data-empty={text ? undefined : ''} title={text || undefined}>{text || t('video.promptEmpty')}</p>}
      {children}
    </div>
  )
}
/** 这张单子和整片不一样的那几项。整片的设置写在页顶;页顶没写画幅(整片的画幅跟首帧走)时,镜头自己的画幅也算。 */
function ownSettings({ params }: Pick<VideoTicket, 'params'>, film: StoryboardFilm, modelName: (id: string) => string): string[] {
  return [
    ...(params.model !== film.model ? [modelName(params.model)] : []),
    ...(params.ratio !== FOLLOW_FRAME && params.ratio !== film.ratio ? [params.ratio] : []),
    ...(params.resolution !== film.resolution ? [sharpness(params.resolution)] : []),
  ]
}
/** 收起时那行小字:「5 秒 · 首帧」,几条、和整片不一样的也写。 */
function shotMeta(ticket: Pick<VideoTicket, 'params' | 'frames'>, film: StoryboardFilm, modelName: (id: string) => string, t: Tr): string {
  const { params, frames } = ticket
  return [
    seconds(params.duration, t), ...(params.count > 1 ? [clips(params.count, t)] : []),
    ...(frames.first ? [t('video.frame.first')] : []), ...(frames.last ? [t('video.param.lastFrame')] : []), ...ownSettings(ticket, film, modelName),
  ].join(' · ')
}
const filmText = (film: StoryboardFilm, modelName: (id: string) => string): string => [film.model && modelName(film.model), film.ratio, film.resolution && sharpness(film.resolution)].filter(Boolean).join(' · ')

/** 「跟整片一致」:这个镜头的模型、画幅、清晰度跟着页顶那份走,也能单独挑。 */
function FollowFilm({ film, ticket, params, quote, disabled, modelName, onChange }: { film: StoryboardFilm; ticket: VideoTicket; params: VideoParams; quote: VideoQuote | null; disabled: boolean; modelName: (id: string) => string; onChange: (patch: Partial<VideoParams>) => void }) {
  const { t } = useI18n()
  const { models } = useSessionVideos(ticket.sessionId)
  const follows = followsFilm(params, film), own = ownSettings({ params }, film, modelName)
  const rows = <T extends string>(title: string, key: 'model' | 'ratio' | 'resolution', options: VideoOption<T>[], label: (v: T) => string): SheetMenu['sections'][number] => ({
    title, items: options.map((o) => ({
      id: `${key}:${o.value}`, label: label(o.value), checked: !follows && o.value === params[key], disabled: o.estimate?.source === 'unpriced', aside: estimateShort(o.estimate, t) || undefined,
      run: () => { if (o.value !== params[key]) onChange({ [key]: o.value }) },
    })),
  })
  const ratios = params.ratio === FOLLOW_FRAME ? [] : (models.find((m) => m.id === params.model)?.capabilities.ratios ?? []).map((value) => ({ value, estimate: null }))
  return <Chip id="follow" name={t('video.film')} disabled={disabled} label={own.length ? own.join(' · ') : t('video.follow')} menu={() => ({
    title: t('video.film'),
    sections: [
      { items: film.model ? [{ id: 'follow', label: t('video.follow'), detail: filmText(film, modelName), checked: follows, run: () => { if (!follows) onChange({ model: film.model, ...(film.ratio && params.ratio !== FOLLOW_FRAME ? { ratio: film.ratio } : {}), ...(film.resolution ? { resolution: film.resolution } : {}) }) } }] : [] },
      rows(t('video.param.model'), 'model', quote?.options.model ?? [], modelName),
      rows(t('video.param.ratio'), 'ratio', ratios, (r) => r),
      rows(t('video.param.resolution'), 'resolution', quote?.options.resolution ?? [], sharpness),
    ],
  })} />
}

/** 分镜里的一个镜头此刻的样子(ctx.media.mountVideo 的 look: 'shot')。没拍 = 能开拍的单子;其余各画各的。外面没有卡底,两块摆在哪归插件。 */
export function VideoShot({ ticket, sessionId, open, hold }: { ticket: VideoTicket; sessionId: string; open: boolean; hold: boolean }) {
  return ticket.state === 'draft' ? <VideoTicketCard ticket={ticket} sessionId={sessionId} look="shot" open={open} hold={hold} /> : <ShotFilmed ticket={ticket} sessionId={sessionId} open={open} />
}
function ShotFilmed({ ticket, sessionId, open }: { ticket: VideoTicket; sessionId: string; open: boolean }) {
  const { t } = useI18n()
  const { canShoot, models, board } = useSessionVideos(sessionId)
  const [busy, setBusy] = useState(false)
  useEffect(() => { mineOf.set(ticket.id, undefined) }, [ticket.id]) // 拍掉或收掉了,写的字不再记着
  const act = (what: () => Promise<void>): void => {
    if (busy) return
    setBusy(true)
    void what().catch((e) => { surface(e); void refreshVideoTickets(sessionId) }).finally(() => setBusy(false))
  }
  const button = (id: string, label: string, what: () => Promise<void>, soft = false) => canShoot && <button type="button" className={soft ? 't2v-btn soft' : 't2v-btn'} disabled={busy} data-video-shot-act={id} onClick={() => act(what)}>{label}</button>
  const again = (label: string) => button('reopen', label, () => actOnTicket(sessionId, ticket.id, 'reopen'))
  const failed = ticket.clips.some((c) => c.state === 'failed')
  const modelName = (id: string): string => models.find((m) => m.id === id)?.name ?? (id === ticket.params.model ? ticket.modelName : id)
  return <>
    <ShotText why="" text={ticket.prompt} />
    <div className="t2v-shot-foot" data-part="foot" data-video-state={ticket.state}>
      {failed && <Failed ticket={ticket} sessionId={sessionId} />}
      <div className="t2v-foot">
        {isShooting(ticket)
          ? <ShotWaiting ticket={ticket} sessionId={sessionId} button={(label) => button('cancel', label, () => actOnTicket(sessionId, ticket.id, 'cancel'))} />
          : <>
              <span className="t2v-shot-meta">{ticket.state === 'dismissed' ? t(ticket.clips.length ? billedByUs(sessionId, ticket) ? 'video.cancelled' : 'video.cancelledOwn' : 'video.dismissed') : shotMeta(ticket, board && 'film' in board ? board.film : {}, modelName, t)}</span>
              <span className="t2v-pay">
                {ticket.state === 'dismissed' ? again(t('video.putBack')) : ticket.state === 'failed' ? again(t('video.tryAgain')) : <>
                  {open && button('edit', t('video.edit'), () => deriveTicket(sessionId, ticket.id, 'edit'))}
                  {button('again', t('video.again'), () => deriveTicket(sessionId, ticket.id, 'again'))}
                </>}
              </span>
            </>}
      </div>
    </div>
  </>
}
function ShotWaiting({ ticket, sessionId, button }: { ticket: VideoTicket; sessionId: string; button: (label: string) => ReactNode }) {
  const { t } = useI18n()
  const { says, more, letGo } = useWaiting(ticket)
  const note = more || (ticket.notWaiting ? t(billedByUs(sessionId, ticket) ? 'video.wait.letGo' : 'video.wait.letGoOwn') : '')
  return <>
    <span className="t2v-shot-meta" role="status"><i className="t2v-dot" />{says}{note && ` · ${note}`}</span>
    <span className="t2v-pay">{!ticket.notWaiting && letGo && button(letGo)}</span>
  </>
}

/** 这块此刻真的摊在页面上(滚到外面算,藏起来的不算)。 */
const laidOut = (el: HTMLElement): boolean => (typeof el.checkVisibility === 'function' ? el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) : el.isConnected)

/** 分镜页的主按钮那一行(ctx.media.mountStoryboardBar)。拍哪几张由宿主从自己手上的分镜算,插件只定摆在哪。
 *  按不动的时候:有镜头宿主没画出来或首帧还在放、有改动没存好、有一张没算出预计、预计刚变、上一轮还在交。前几种把原因写在预计的位置。 */
export function VideoBoardBar({ sessionId, changeFilm }: { sessionId: string; changeFilm: (set: StoryboardFilm, was: StoryboardFilm) => Promise<void> }) {
  const { t } = useI18n()
  useVideosVersion()
  const { tickets, models, canShoot, board } = videosOf(sessionId)
  const batch = batchOf.use(sessionId)
  const film: StoryboardFilm = board && 'film' in board ? board.film : {}
  const modelName = (id: string): string => models.find((m) => m.id === id)?.name ?? tickets.find((x) => x.params.model === id)?.modelName ?? id

  // ── 整片设置 ──
  const [saving, setSaving] = useState<StoryboardFilm | null>(null)
  const [error, setError] = useState<unknown>(null)
  const shownFilm = saving ?? film
  const set = (patch: StoryboardFilm): void => {
    setError(null); setSaving({ ...film, ...patch })
    void changeFilm(patch, film).catch(setError).finally(() => setSaving(null))
  }
  const model = models.find((m) => m.id === film.model)
  const pickRow = <T extends string>(title: string, key: keyof StoryboardFilm, options: readonly T[], label: (v: T) => string): SheetMenu['sections'][number] => ({
    title, items: options.map((v) => ({ id: `${key}:${v}`, label: label(v), checked: film[key] === v, run: () => { if (film[key] !== v) set({ [key]: v }) } })),
  })
  const filmMenu = (): SheetMenu => ({
    title: t('video.film'),
    sections: [
      pickRow(t('video.param.model'), 'model', models.filter((m) => !m.priced || m.priced.length).map((m) => m.id), modelName),
      pickRow(t('video.param.ratio'), 'ratio', model?.capabilities.ratios ?? [], (r) => r),
      pickRow(t('video.param.resolution'), 'resolution', (model?.capabilities.resolutions ?? []).filter((r) => !model?.priced || model.priced.includes(r)), sharpness),
    ],
  })

  // ── 总预计和主按钮 ──
  const plan = planBoard(board, tickets)
  const all = plan?.shots ?? []
  const priced = all.map((s) => ({ ...s, quote: quoteOf(s.ticket) }))
  const canPay = (q: VideoQuote | null): boolean => !!q && (q.estimate.source === 'own_key' || !!q.quote)
  const go = priced.filter((s) => canPay(s.quote)), blocked = priced.filter((s) => s.quote && !canPay(s.quote))
  const missing = priced.filter((s) => !s.quote)
  const drawn = all.every((s) => shotOnScreen(s.ticket.id)), holding = all.some((s) => shotOnScreen(s.ticket.id)?.hold)
  const choose = mineOf.pick(() => all.some((s) => mineOf.get(s.ticket.id)?.theirs != null))
  const unsaved = mineOf.pick(() => all.some(({ ticket }) => { const m = mineOf.get(ticket.id); return !!m && (m.flying.length > 0 || mineUnsaved(m, ticket.prompt)) })) || all.some((s) => isChanging(s.ticket.id))
  const key = JSON.stringify([plan?.kind, go.map((s) => [s.ticket.id, s.ticket.rev, s.quote!.estimate])])
  const [hotKey, setHotKey] = useState('')
  useEffect(() => { const timer = setTimeout(() => setHotKey(key), HOT_MS); return () => clearTimeout(timer) }, [key]) // 刚变:先让人看见,再收点击
  const ready = canShoot && !!plan && plan.kind !== 'wait' && go.length > 0 && !missing.length && drawn && !holding && !choose && !unsaved && !saving && !batch?.running && hotKey === key
  const shoot = useUserPress(() => {
    if (!ready) return
    if (!go.every((s) => shotOnScreen(s.ticket.id)?.els.some(laidOut))) { setError(Object.assign(new Error('hidden'), { code: 'hidden' })); return }
    setError(null)
    void shootBoard(takePress(), sessionId, go.map(pressed))
  })
  const says = !canShoot ? t('video.viewOnly')
    : !plan ? ''
    : plan.kind === 'wait' ? t('video.board.wait')
    : !drawn ? t('video.board.hidden')
    : missing.length ? (missing.some((s) => quoteFailed(s.ticket)) ? t('video.board.noPrice', { n: missing.length }) : t('video.est.loading'))
    : choose ? t('video.board.choose')
    : unsaved ? t('video.board.unsaved')
    : holding ? t('video.board.holding')
    : go.length ? [totalText(go.map((s) => s.quote!.estimate), t), blocked.length ? t('video.board.short', { n: blocked.length }) : ''].filter(Boolean).join(' · ')
    : estimateText(blocked[0].quote!.estimate, t)
  const count = missing.length ? all.length : go.length || all.length
  const label = !plan ? '' : plan.kind === 'first' ? t('video.board.first', { n: all[0].n }) : count === 1 ? t('video.board.last') : t('video.board.rest', { n: count })
  const note = error ? say(error) : batch && !batch.running ? batchText(batch, board, tickets, t) : ''
  return <>
    {film.model && <div className="t2v-chips" data-part="film"><Chip id="film" name={t('video.film')} label={filmText(shownFilm, modelName)} disabled={!canShoot || !!saving || batch?.running} menu={filmMenu} /></div>}
    <div className="t2v-pay" data-part="pay">
      {says && <span className="t2v-est" data-video-board-estimate="">{says}</span>}
      {plan && canShoot && (
        <button
          ref={shoot} type="button" className="t2v-btn fill" data-video-shoot-board={plan.kind} disabled={!ready}
          onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault() }} // 回车不开拍(空格和鼠标算)
        >{batch?.running ? t('video.starting') : label}</button>
      )}
    </div>
    {note && <div className="t2v-note" role="status" data-part="note" data-motion="enter" data-video-board-note="">{note}</div>}
  </>
}
/** 上一轮没全拍成时那句:拍了几个、还剩几个、各是为什么。照单子现在的样子写:后来拍掉、收掉的不再提,都有着落了就什么都不写。 */
function batchText(b: Batch, board: StoryboardView | null, tickets: VideoTicket[], t: Tr): string {
  const at = new Map(boardShots(board).flatMap((s, i) => s.cards.map((id) => [id, i + 1] as const))), now = (id: string) => tickets.find((x) => x.id === id)
  const left = b.left.filter((l) => at.has(l.id) && now(l.id)?.state === 'draft')
  const card = b.unsure ? now(b.unsure) : undefined, unsure = card && isShooting(card) && card.unconfirmed ? at.get(card.id) : undefined
  if (!left.length && unsure === undefined) return ''
  const why = new Map<string, number[]>()
  for (const l of left) if (l.code !== 'unsure') { const s = l.code === 'changed' ? t('video.err.shotChanged') : say(l); why.set(s, [...(why.get(s) ?? []), at.get(l.id)!]) }
  const head = unsure !== undefined ? (b.sent ? t('video.board.started', { n: b.sent }) : '') + t('video.board.unsure', { n: unsure }) : b.sent ? t('video.board.sent', { n: b.sent, m: left.length }) : t('video.board.none', { m: left.length })
  return (head + [...why].map(([s, ns]) => t('video.board.why', { list: ns.join(t('video.list.sep')), why: s })).join(' ')).trim()
}

/** 输入框上方「N 段视频在拍」,点了滚到那一条。点过「不等了」的不算。 */
export function VideoStrip({ sessionId }: { sessionId: string | null | undefined }) {
  const { t } = useI18n()
  const { tickets } = useSessionVideos(sessionId)
  const busy = tickets.filter((x) => isShooting(x) && !x.notWaiting)
  const n = busy.reduce((sum, x) => sum + x.clips.filter(unfinished).length, 0)
  if (!n) return null
  return (
    <button
      type="button" className="t2v-strip" data-video-strip={n}
      onClick={(e) => { e.currentTarget.closest('.t2-chat-view')?.querySelector(`[data-video-ticket="${busy[0].id}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }) }}
    ><i className="t2v-dot" />{n === 1 ? t('video.stripOne') : t('video.strip', { n })}</button>
  )
}
