/**
 * What the picture / video settings row above the composer's buttons was set to when a message was sent.
 * It travels with that message (`make` on POST /agent/runs and on a steer) and fills in the parameters the model
 * leaves out of generate_image, edit_image and generate_video. The model's own values always win, and nothing here
 * starts a clip.
 *
 * Every field is optional and every unknown value is dropped, so an older or newer client never breaks a turn.
 */
import { VIDEO_RESOLUTIONS } from './videoTickets.js'

export type ComposerMakeKind = 'picture' | 'video'
export interface ComposerMakePicture { model?: string; ratio?: string; quality?: string; count?: number }
export interface ComposerMakeVideo { model?: string; seconds?: number; ratio?: string; resolution?: string; count?: number }
export interface ComposerMake { kind: ComposerMakeKind; picture?: ComposerMakePicture; video?: ComposerMakeVideo }

/** The shapes the picture tools accept. */
export const MAKE_PICTURE_RATIOS = ['16:9', '1:1', '9:16', '3:2', '2:3'] as const
const QUALITIES = ['low', 'medium', 'high', 'xhigh', 'max', 'auto']

const record = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {})
// No line breaks or brackets: the id is quoted in a line the model reads.
const modelId = (v: unknown) => (typeof v === 'string' && /^[^\s[\]"`<>]{1,200}$/.test(v) ? v : undefined)
const oneOf = (v: unknown, list: readonly string[]) => (typeof v === 'string' && list.includes(v) ? v : undefined)
const whole = (v: unknown, max: number) => (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= max ? v : undefined)

function defined<T extends object>(o: T): T | undefined {
  const entries = Object.entries(o).filter(([, v]) => v !== undefined)
  return entries.length ? Object.fromEntries(entries) as T : undefined
}

export function normalizeMake(raw: unknown): ComposerMake | undefined {
  const r = record(raw)
  if (r.kind !== 'picture' && r.kind !== 'video') return undefined
  const p = record(r.picture), v = record(r.video)
  const picture = defined<ComposerMakePicture>({
    model: modelId(p.model), ratio: oneOf(p.ratio, MAKE_PICTURE_RATIOS), quality: oneOf(p.quality, QUALITIES), count: whole(p.count, 4),
  })
  const video = defined<ComposerMakeVideo>({
    model: modelId(v.model), seconds: whole(v.seconds, 600),
    ratio: typeof v.ratio === 'string' && /^\d{1,2}:\d{1,2}$/.test(v.ratio) ? v.ratio : undefined,
    resolution: oneOf(v.resolution, VIDEO_RESOLUTIONS), count: whole(v.count, 4),
  })
  return { kind: r.kind, ...(picture ? { picture } : {}), ...(video ? { video } : {}) }
}

/** The settings only count in a chat mode that actually hands the model the matching tool. */
export function makeForTools(raw: unknown, tools: ReadonlySet<string> | undefined): ComposerMake | undefined {
  const make = tools ? normalizeMake(raw) : undefined
  if (!make) return undefined
  const has = make.kind === 'video' ? tools!.has('generate_video') : tools!.has('generate_image') || tools!.has('edit_image')
  return has ? make : undefined
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

/** One line at the end of the user's message. It never asks for anything to be made. */
export function makeNote(make: ComposerMake, images = 0, given?: ReadonlySet<string>): string {
  const video = make.kind === 'video'
  const p = make.picture ?? {}, v = make.video ?? {}
  const settings = video
    ? [v.model && `model ${v.model}`, v.seconds && plural(v.seconds, 'second'), v.ratio, v.resolution, v.count && plural(v.count, 'clip')]
    : [p.model && `model ${p.model}`, p.ratio, p.quality && `${p.quality} quality`, p.count && plural(p.count, 'image')]
  const list = settings.filter(Boolean).join(', ')
  const tools = video ? 'generate_video' : ['generate_image', 'edit_image'].filter((t) => !given || given.has(t)).join(' and ')
  const attached = !images ? ''
    : video ? ` The attached image${images > 1 ? 's are the first and last frame, in that order' : ' is the first frame'} (attached:1${images > 1 ? ', attached:2' : ''}).`
    : ` The attached image${images > 1 ? 's are references' : ' is a reference'} for the picture.`
  return `[Composer set to ${make.kind}${list ? `: ${list}` : ''}.${attached} ${list ? `The app fills these in for ${tools}, so leave those parameters out; where the user's words ask for something else, pass what the user asked for. ` : ''}${!video && (p.count ?? 1) > 1 ? `The count is the total for this message: one call without n draws them all. When each image needs its own prompt or its own source, call once per image with n: 1. ` : ''}These are settings, not a request: when the message does not ask for a ${make.kind}, just reply.]`
}

/**
 * Parameters for generate_image / edit_image. The count covers the whole message, so `made` (pictures already drawn for it)
 * comes off. While the composer is on video, a picture drawn for it takes the clip's shape.
 */
export function fillPictureArgs(args: Record<string, any>, make: ComposerMake | undefined, made = 0): Record<string, any> {
  if (!make) return args
  const gif = args.output_format === 'gif'
  const fill: Record<string, unknown> = make.kind === 'picture'
    ? { model: make.picture?.model, size: gif ? undefined : make.picture?.ratio, quality: make.picture?.quality, n: make.picture?.count && Math.max(1, make.picture.count - made) }
    : { size: gif ? undefined : oneOf(make.video?.ratio, MAKE_PICTURE_RATIOS) }
  return withDefaults(args, fill)
}

/**
 * Closes the result of a picture tool when the call asked for fewer pictures than were still missing. An explicit `n: 1` does not
 * say whether the user wants a single picture, so the model is told the number and decides from the user's words.
 * Pictures the service failed to return are never asked for again here: another call may cost again.
 */
export function pictureCountNote(make: ComposerMake | undefined, before: number, asked: number, shown: number): string {
  const count = make?.kind === 'picture' ? make.picture?.count ?? 0 : 0, left = count - before - asked
  if (left <= 0 || shown < asked) return ''
  return ` That is ${count - left} of the ${plural(count, 'image')} the user chose for this message. Unless they asked for fewer or want to see this first, call again for the other ${left} before you reply.`
}

/** Parameters for a new generate_video card. With a first frame the picture decides the shape. */
export function fillVideoArgs(args: Record<string, any>, make: ComposerMake | undefined, hasFirstFrame: boolean): Record<string, any> {
  if (make?.kind !== 'video' || !make.video || args.ticket_id) return args
  const v = make.video
  return withDefaults(args, { model: v.model, duration: v.seconds, aspect_ratio: hasFirstFrame ? undefined : v.ratio, resolution: v.resolution, count: v.count })
}

function withDefaults(args: Record<string, any>, fill: Record<string, unknown>): Record<string, any> {
  const out = { ...args }
  for (const [k, v] of Object.entries(fill)) if (v !== undefined && (out[k] === undefined || out[k] === null || out[k] === '')) out[k] = v
  return out
}
